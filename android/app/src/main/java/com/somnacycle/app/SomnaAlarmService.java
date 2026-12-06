package com.somnacycle.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.content.res.AssetFileDescriptor;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.MediaPlayer;
import android.media.ToneGenerator;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;
import android.provider.Settings;
import android.util.Log;
import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;

/**
 * The ringing wake alarm.
 *
 * <p>Started by {@link SomnaAlarmReceiver} with an exact-alarm (or boot) broadcast. Runs as a
 * {@code mediaPlayback} foreground service so Android lets it keep running with the screen off,
 * plays the system alarm sound on the alarm stream (looping), vibrates, keeps a partial wake lock
 * and posts a high-importance notification with a full-screen intent so the React PVT gate is
 * reachable even when the app was closed.</p>
 *
 * <p>Everything is self-limiting: the sound stops after 15 minutes (and on dismiss); the wake lock
 * is capped at 20 minutes.</p>
 */
public class SomnaAlarmService extends Service {

    private static final String TAG = "SomnaAlarmService";

    /** Start (or re-start) ringing. */
    public static final String ACTION_START_ALARM = "com.somnacycle.app.ACTION_START_ALARM";
    /** Dismiss the ringing alarm (notification action, or the PVT gate via the plugin). */
    public static final String ACTION_DISMISS = "com.somnacycle.app.ACTION_DISMISS_ALARM";
    /** Alias of {@link #ACTION_DISMISS}, kept for symmetry with the JS contract. */
    public static final String ACTION_STOP = "com.somnacycle.app.ACTION_STOP_ALARM";
    /** From the ringing screen: stop, and ring again after the snooze length. */
    public static final String ACTION_SNOOZE = "com.somnacycle.app.ACTION_SNOOZE_ALARM";
    /** From the ringing screen: stop the sound but let the app open on the morning check-in. */
    public static final String ACTION_SILENCE = "com.somnacycle.app.ACTION_SILENCE_ALARM";

    /** High-importance, silent (audio is owned by this service) alarm channel. */
    public static final String CHANNEL_ID = "somna_alarm";
    public static final int NOTIFICATION_ID = 2001;

    // Intent extra keys (the label/vibrate keys intentionally mirror the SharedPreferences keys).
    public static final String EXTRA_LABEL = SomnaAlarmScheduler.KEY_ALARM_LABEL;
    public static final String EXTRA_VIBRATE = SomnaAlarmScheduler.KEY_ALARM_VIBRATE;
    /** Which rendered tone to play (res/raw/alarm_<profile>), empty for the system sound. */
    public static final String EXTRA_PROFILE = SomnaAlarmScheduler.KEY_ALARM_PROFILE;
    public static final String EXTRA_SILENT = SomnaAlarmScheduler.KEY_ALARM_SILENT;
    public static final String EXTRA_RAMP_SECONDS = SomnaAlarmScheduler.KEY_ALARM_RAMP_SECONDS;
    public static final String EXTRA_TRIGGER_AT = "alarm_trigger_at_millis";

    private static final int DISMISS_REQUEST_CODE = 4243;
    private static final int FULL_SCREEN_REQUEST_CODE = 4244;

    /** Ringing is force-stopped after 15 minutes so a forgotten phone cannot ring forever. */
    private static final long AUTO_STOP_MILLIS = 15L * 60L * 1000L;
    /** The wake lock outlives the auto-stop with a small margin. */
    private static final long WAKE_LOCK_TIMEOUT_MILLIS = 20L * 60L * 1000L;

    /** on/off/morse-style pattern; even indexes are "wait", odd indexes are "vibrate". */
    private static final long[] VIBRATION_PATTERN = { 0L, 800L, 500L, 800L, 500L };
    private static final int VIBRATION_REPEAT_INDEX = 0;

    /** Alarm usage: routed through the alarm stream, never the media stream. */
    private static final AudioAttributes AUDIO_ATTRIBUTES = new AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_ALARM)
        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
        .build();

    /** Process-wide ringing flag, read by {@code getAlarmCapabilities()}. */
    private static volatile boolean ringing = false;

    @Nullable
    private MediaPlayer player;
    /** Which rendered tone to play; empty falls back to the system alarm sound. */
    private String profileId = "";
    private long rampMillis = 60_000L;
    private Handler rampHandler;
    @Nullable
    private ToneGenerator toneGenerator;
    @Nullable
    private Vibrator vibrator;
    @Nullable
    private PowerManager.WakeLock wakeLock;
    @Nullable
    private AudioManager audioManager;
    @Nullable
    private AudioFocusRequest audioFocusRequest;
    @Nullable
    private Handler handler;
    private boolean foregroundStarted = false;

    private final AudioManager.OnAudioFocusChangeListener focusChangeListener = focusChange ->
        Log.i(TAG, "Audio focus changed: " + focusChange);

    private final Runnable autoStopRunnable = () -> {
        Log.i(TAG, "Alarm auto-stopped after 15 minutes");
        dismissAlarm();
    };

    /** True while this service is actually making noise / vibrating. */
    public static boolean isRinging() {
        return ringing;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        createNotificationChannel();
        handler = new Handler(Looper.getMainLooper());
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) {
            // The system recreated us without a command. Never start ringing from nothing: an
            // alarm without a schedule has no wake-up time, no label and no dismissal pairing.
            Log.w(TAG, "Started with a null intent; not ringing");
            stopSelf();
            return START_NOT_STICKY;
        }

        final String action = intent.getAction();
        if (ACTION_DISMISS.equals(action) || ACTION_STOP.equals(action)) {
            dismissAlarm();
            return START_NOT_STICKY;
        }

        if (ACTION_SNOOZE.equals(action)) {
            dismissAlarm();
            SomnaAlarmScheduler.snooze(this);
            return START_NOT_STICKY;
        }
        if (ACTION_SILENCE.equals(action)) {
            long at = SomnaAlarmState.peekPendingLaunchAt();
            dismissAlarm();
            SomnaAlarmState.markPendingLaunch(at);
            return START_NOT_STICKY;
        }

        startRinging(intent);
        return START_NOT_STICKY;
    }

    // ---------------------------------------------------------------------------------------------
    // ringing lifecycle
    // ---------------------------------------------------------------------------------------------

    private void startRinging(Intent intent) {
        if (ringing) {
            Log.d(TAG, "Alarm already ringing; ignoring duplicate start");
            return;
        }

        final String label = resolveLabel(intent);
        // Vibrate-only mode: no sound, and vibration is then the whole alarm.
        final boolean silent = intent.getBooleanExtra(EXTRA_SILENT, SomnaAlarmScheduler.getStoredSilent(this));
        final boolean vibrate = silent || resolveVibrate(intent);
        final long triggerAt = resolveTriggerAt(intent);
        profileId = resolveProfile(intent);
        int rampSeconds = intent.getIntExtra(EXTRA_RAMP_SECONDS, SomnaAlarmScheduler.getStoredRampSeconds(this));
        rampMillis = Math.max(5, Math.min(600, rampSeconds)) * 1000L;

        // 1. Foreground first: the OS gives us only a few seconds after startForegroundService().
        Notification notification = buildNotification(label, triggerAt);
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
            foregroundStarted = true;
        } catch (Exception e) {
            // Do not silently retry without the type – that hides a manifest/permission problem.
            Log.e(TAG, "startForeground(mediaPlayback) failed; the OS may kill the alarm", e);
        }

        ringing = true;

        // 2. Keep the CPU alive while the sound loops with the screen off.
        acquireWakeLock();
        // 3. Claim the alarm stream.
        requestAudioFocus();
        // 4. Sound + haptics.
        if (!silent) {
            startPlayback();
        }
        if (vibrate) {
            startVibration();
        }
        // 5. Die on our own terms.
        scheduleAutoStop();

        Log.i(TAG, "Alarm ringing (label=\"" + label + "\", vibrate=" + vibrate + ")");
    }

    private void dismissAlarm() {
        final boolean wasRinging = ringing;
        ringing = false;

        if (handler != null) {
            handler.removeCallbacks(autoStopRunnable);
        }
        stopPlayback();
        stopVibration();
        abandonAudioFocus();
        releaseWakeLock();
        // The alarm is over; a stale launch flag must not re-open the PVT gate later.
        SomnaAlarmState.clearPendingLaunch();

        try {
            if (foregroundStarted) {
                // STOP_FOREGROUND_REMOVE is API 24+, and minSdk is 24.
                stopForeground(STOP_FOREGROUND_REMOVE);
            }
        } catch (Exception e) {
            Log.w(TAG, "stopForeground failed", e);
        }
        foregroundStarted = false;
        stopSelf();

        if (wasRinging) {
            Log.i(TAG, "Alarm dismissed");
        }
    }

    @Override
    public void onDestroy() {
        ringing = false;
        if (handler != null) {
            handler.removeCallbacks(autoStopRunnable);
        }
        // No SomnaAlarmState.clearPendingLaunch() here: if the OS kills us mid-ring the pending
        // launch is still the truth the UI needs to know about.
        stopPlayback();
        stopVibration();
        abandonAudioFocus();
        releaseWakeLock();
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    // ---------------------------------------------------------------------------------------------
    // notification
    // ---------------------------------------------------------------------------------------------

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return;
        }
        try {
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager == null) {
                return;
            }
            NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                "Honeyrise wake alarm",
                NotificationManager.IMPORTANCE_HIGH
            );
            channel.setDescription("Rings when your Honeyrise wake alarm is due");
            // This service owns the audio; the channel must not add a second sound.
            channel.setSound(null, null);
            channel.enableVibration(false);
            channel.enableLights(true);
            channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            // DND bypass requires the notification-policy grant; only request it when granted so
            // channel creation cannot fail on devices without it.
            try {
                if (manager.isNotificationPolicyAccessGranted()) {
                    channel.setBypassDnd(true);
                }
            } catch (Exception e) {
                Log.w(TAG, "Unable to enable DND bypass on the alarm channel", e);
            }
            manager.createNotificationChannel(channel);
        } catch (Exception e) {
            Log.e(TAG, "Unable to create the alarm notification channel", e);
        }
    }

    private Notification buildNotification(String label, long triggerAt) {
        Intent launchIntent = new Intent(this, SomnaRingActivity.class);
        launchIntent.putExtra(EXTRA_LABEL, label);
        launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent fullScreenIntent = PendingIntent.getActivity(
            this,
            FULL_SCREEN_REQUEST_CODE,
            launchIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        Intent dismissIntent = new Intent(this, SomnaAlarmService.class);
        dismissIntent.setAction(ACTION_DISMISS);
        PendingIntent dismissPendingIntent = PendingIntent.getService(
            this,
            DISMISS_REQUEST_CODE,
            dismissIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        final String text = (label == null || label.trim().isEmpty()) ? "Time to wake up" : label.trim();

        return new NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("Wake up")
            .setContentText(text)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setOngoing(true)
            .setAutoCancel(false)
            .setCategory(NotificationCompat.CATEGORY_ALARM)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setWhen(triggerAt)
            .setShowWhen(true)
            // The service plays the sound; the notification itself stays silent.
            .setSilent(true)
            .setContentIntent(fullScreenIntent)
            .setFullScreenIntent(fullScreenIntent, true)
            // If the platform lets the user swipe the FGS notification away, stop the sound too:
            // an alarm that keeps ringing with no visible way to stop it is the worst outcome.
            .setDeleteIntent(dismissPendingIntent)
            .addAction(new NotificationCompat.Action.Builder(0, "Dismiss", dismissPendingIntent).build())
            .build();
    }

    // ---------------------------------------------------------------------------------------------
    // audio
    // ---------------------------------------------------------------------------------------------

    private void startPlayback() {
        // 1. The tone the user actually chose in the app.
        final int resourceId = rawIdForProfile(profileId);
        if (resourceId != 0 && playAlarmResource(resourceId)) {
            return;
        }

        // 2. Fall back to the system alarm, then ringtone, then a generated tone.
        Uri alarmUri = null;
        try {
            alarmUri = Settings.System.DEFAULT_ALARM_ALERT_URI;
        } catch (Exception e) {
            Log.w(TAG, "Unable to read DEFAULT_ALARM_ALERT_URI", e);
        }
        if (playAlarmUri(alarmUri)) {
            return;
        }

        Uri ringtoneUri = null;
        try {
            ringtoneUri = Settings.System.DEFAULT_RINGTONE_URI;
        } catch (Exception e) {
            Log.w(TAG, "Unable to read DEFAULT_RINGTONE_URI", e);
        }
        if (playAlarmUri(ringtoneUri)) {
            return;
        }

        Log.w(TAG, "No usable system alarm/ringtone sound; using ToneGenerator fallback");
        startFallbackTone();
    }

    /** Maps an alarm profile id to its rendered res/raw file, or 0 when unknown. */
    private int rawIdForProfile(String profile) {
        if (profile == null || profile.isEmpty()) {
            return getResources().getIdentifier("alarm_stone_path", "raw", getPackageName());
        }
        String resourceName = "alarm_" + profile.replace('-', '_');
        int id = getResources().getIdentifier(resourceName, "raw", getPackageName());
        // A tone saved by an older version no longer exists: use the default, not the system alarm.
        return id != 0 ? id : getResources().getIdentifier("alarm_stone_path", "raw", getPackageName());
    }

    private boolean playAlarmResource(int resourceId) {
        MediaPlayer mediaPlayer = null;
        AssetFileDescriptor descriptor = null;
        try {
            mediaPlayer = new MediaPlayer();
            mediaPlayer.setAudioAttributes(AUDIO_ATTRIBUTES);
            mediaPlayer.setLooping(true);

            descriptor = getResources().openRawResourceFd(resourceId);
            if (descriptor == null) {
                mediaPlayer.release();
                return false;
            }
            mediaPlayer.setDataSource(
                descriptor.getFileDescriptor(),
                descriptor.getStartOffset(),
                descriptor.getLength()
            );

            // Start gentle and swell: the app promises a cortisol-safe ramp.
            mediaPlayer.setVolume(0.35f, 0.35f);
            mediaPlayer.prepare();
            mediaPlayer.start();

            player = mediaPlayer;
            startVolumeRamp(mediaPlayer);
            Log.i(TAG, "Playing the Honeyrise tone " + profileId);
            return true;
        } catch (Exception e) {
            Log.e(TAG, "Unable to play the bundled alarm tone " + profileId, e);
            if (mediaPlayer != null) {
                try {
                    mediaPlayer.release();
                } catch (Exception ignored) {
                    // nothing else to do
                }
            }
            return false;
        } finally {
            if (descriptor != null) {
                try {
                    descriptor.close();
                } catch (Exception ignored) {
                    // nothing else to do
                }
            }
        }
    }

    private void startVolumeRamp(final MediaPlayer active) {
        final Handler handler = new Handler(Looper.getMainLooper());
        rampHandler = handler;
        final long startedAt = SystemClock.elapsedRealtime();
        final long rampMs = rampMillis;

        handler.postDelayed(
            new Runnable() {
                @Override
                public void run() {
                    if (player != active) {
                        return;
                    }
                    float progress = Math.min(1f, (SystemClock.elapsedRealtime() - startedAt) / (float) rampMs);
                    float volume = 0.35f + 0.65f * progress;
                    try {
                        active.setVolume(volume, volume);
                    } catch (Exception ignored) {
                        // player already released
                    }
                    if (progress < 1f) {
                        handler.postDelayed(this, 2000);
                    }
                }
            },
            2000
        );
    }

    private String resolveProfile(Intent intent) {
        String fromIntent = intent.getStringExtra(EXTRA_PROFILE);
        if (fromIntent != null && !fromIntent.isEmpty()) {
            return fromIntent;
        }
        return SomnaAlarmScheduler.getStoredProfile(this);
    }

    private boolean playAlarmUri(@Nullable Uri uri) {
        if (uri == null) {
            return false;
        }
        MediaPlayer mediaPlayer = null;
        try {
            mediaPlayer = new MediaPlayer();
            mediaPlayer.setAudioAttributes(AUDIO_ATTRIBUTES);
            mediaPlayer.setLooping(true);
            mediaPlayer.setDataSource(this, uri);
            mediaPlayer.setOnErrorListener((mp, what, extra) -> {
                Log.e(TAG, "MediaPlayer error what=" + what + " extra=" + extra);
                releasePlayer();
                startFallbackTone();
                return true;
            });
            mediaPlayer.prepare();
            mediaPlayer.start();
            player = mediaPlayer;
            Log.i(TAG, "Playing the alarm sound from " + uri);
            return true;
        } catch (Exception e) {
            Log.e(TAG, "Unable to play the alarm sound from " + uri, e);
            if (mediaPlayer != null) {
                try {
                    mediaPlayer.release();
                } catch (Exception ignored) {
                    // nothing else to do
                }
            }
            return false;
        }
    }

    /** Last-resort sound when neither system URI is playable (e.g. an empty/removed sound). */
    private void startFallbackTone() {
        releasePlayer();
        try {
            ToneGenerator generator = new ToneGenerator(AudioManager.STREAM_ALARM, ToneGenerator.MAX_VOLUME);
            // -1 loops the tone until stopTone()/release().
            generator.startTone(ToneGenerator.TONE_CDMA_ALERT_CALL_GUARD, -1);
            toneGenerator = generator;
            Log.i(TAG, "Using the ToneGenerator fallback for the alarm sound");
        } catch (Exception e) {
            Log.e(TAG, "Unable to start the ToneGenerator fallback", e);
        }
    }

    private void stopPlayback() {
        releasePlayer();
        ToneGenerator generator = toneGenerator;
        toneGenerator = null;
        if (generator != null) {
            try {
                generator.stopTone();
            } catch (Exception ignored) {
                // already stopped
            }
            try {
                generator.release();
            } catch (Exception ignored) {
                // already released
            }
        }
    }

    private void releasePlayer() {
        if (rampHandler != null) {
            rampHandler.removeCallbacksAndMessages(null);
            rampHandler = null;
        }
        MediaPlayer mediaPlayer = player;
        player = null;
        if (mediaPlayer == null) {
            return;
        }
        try {
            if (mediaPlayer.isPlaying()) {
                mediaPlayer.stop();
            }
        } catch (Exception ignored) {
            // already stopped
        }
        try {
            mediaPlayer.release();
        } catch (Exception ignored) {
            // already released
        }
    }

    private void requestAudioFocus() {
        try {
            AudioManager manager = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
            if (manager == null) {
                return;
            }
            audioManager = manager;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                AudioFocusRequest request = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                    .setAudioAttributes(AUDIO_ATTRIBUTES)
                    .setAcceptsDelayedFocusGain(false)
                    .setWillPauseWhenDucked(false)
                    .setOnAudioFocusChangeListener(focusChangeListener)
                    .build();
                audioFocusRequest = request;
                manager.requestAudioFocus(request);
            } else {
                manager.requestAudioFocus(focusChangeListener, AudioManager.STREAM_ALARM, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT);
            }
        } catch (Exception e) {
            Log.e(TAG, "Unable to request audio focus for the alarm", e);
        }
    }

    private void abandonAudioFocus() {
        AudioManager manager = audioManager;
        AudioFocusRequest request = audioFocusRequest;
        audioManager = null;
        audioFocusRequest = null;
        if (manager == null) {
            return;
        }
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && request != null) {
                manager.abandonAudioFocusRequest(request);
            } else {
                manager.abandonAudioFocus(focusChangeListener);
            }
        } catch (Exception e) {
            Log.w(TAG, "Unable to abandon audio focus", e);
        }
    }

    // ---------------------------------------------------------------------------------------------
    // vibration
    // ---------------------------------------------------------------------------------------------

    private void startVibration() {
        Vibrator deviceVibrator = systemVibrator();
        if (deviceVibrator == null || !deviceVibrator.hasVibrator()) {
            Log.w(TAG, "No vibrator available for the alarm");
            return;
        }
        vibrator = deviceVibrator;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                VibrationEffect effect;
                if (deviceVibrator.hasAmplitudeControl()) {
                    int[] amplitudes = new int[VIBRATION_PATTERN.length];
                    for (int i = 0; i < amplitudes.length; i++) {
                        // Even indexes are the "off" slots of a waveform pattern.
                        amplitudes[i] = (i % 2 == 0) ? 0 : 255;
                    }
                    effect = VibrationEffect.createWaveform(VIBRATION_PATTERN, amplitudes, VIBRATION_REPEAT_INDEX);
                } else {
                    effect = VibrationEffect.createWaveform(VIBRATION_PATTERN, VIBRATION_REPEAT_INDEX);
                }
                deviceVibrator.vibrate(effect);
            } else {
                deviceVibrator.vibrate(VIBRATION_PATTERN, VIBRATION_REPEAT_INDEX);
            }
        } catch (Exception e) {
            Log.e(TAG, "Unable to start the alarm vibration", e);
        }
    }

    private void stopVibration() {
        Vibrator deviceVibrator = vibrator;
        vibrator = null;
        if (deviceVibrator == null) {
            return;
        }
        try {
            deviceVibrator.cancel();
        } catch (Exception e) {
            Log.w(TAG, "Unable to cancel the alarm vibration", e);
        }
    }

    @Nullable
    private Vibrator systemVibrator() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                VibratorManager manager = (VibratorManager) getSystemService(Context.VIBRATOR_MANAGER_SERVICE);
                return manager == null ? null : manager.getDefaultVibrator();
            }
            return (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
        } catch (Exception e) {
            Log.w(TAG, "Unable to obtain a Vibrator", e);
            return null;
        }
    }

    // ---------------------------------------------------------------------------------------------
    // power
    // ---------------------------------------------------------------------------------------------

    private void acquireWakeLock() {
        try {
            PowerManager powerManager = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (powerManager == null) {
                return;
            }
            PowerManager.WakeLock lock = powerManager.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Honeyrise::AlarmWakeLock");
            lock.setReferenceCounted(false);
            lock.acquire(WAKE_LOCK_TIMEOUT_MILLIS);
            wakeLock = lock;
        } catch (Exception e) {
            Log.e(TAG, "Unable to acquire the alarm wake lock", e);
        }
    }

    private void releaseWakeLock() {
        PowerManager.WakeLock lock = wakeLock;
        wakeLock = null;
        if (lock == null) {
            return;
        }
        try {
            if (lock.isHeld()) {
                lock.release();
            }
        } catch (Exception e) {
            Log.w(TAG, "Unable to release the alarm wake lock", e);
        }
    }

    // ---------------------------------------------------------------------------------------------
    // helpers
    // ---------------------------------------------------------------------------------------------

    private void scheduleAutoStop() {
        if (handler == null) {
            return;
        }
        handler.removeCallbacks(autoStopRunnable);
        handler.postDelayed(autoStopRunnable, AUTO_STOP_MILLIS);
    }

    private String resolveLabel(Intent intent) {
        String label = intent.getStringExtra(EXTRA_LABEL);
        if (label == null || label.trim().isEmpty()) {
            label = SomnaAlarmScheduler.getStoredLabel(this);
        }
        return label == null ? "" : label;
    }

    private boolean resolveVibrate(Intent intent) {
        if (intent.hasExtra(EXTRA_VIBRATE)) {
            return intent.getBooleanExtra(EXTRA_VIBRATE, true);
        }
        return SomnaAlarmScheduler.getStoredVibrate(this);
    }

    private long resolveTriggerAt(Intent intent) {
        long triggerAt = intent.getLongExtra(EXTRA_TRIGGER_AT, 0L);
        return triggerAt > 0L ? triggerAt : System.currentTimeMillis();
    }
}
