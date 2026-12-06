package com.somnacycle.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.util.Log;
import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;

/**
 * Foreground service that keeps sleep tracking (and the microphone session owned by the JS layer)
 * alive while the screen is off.
 *
 * <p>Lifecycle rules:</p>
 * <ul>
 *   <li>{@link #ACTION_START_TRACKING} starts a session and promotes the service to foreground with
 *       the {@code microphone} FGS type.</li>
 *   <li>{@link #ACTION_STOP_TRACKING} ends it.</li>
 *   <li>A null {@code Intent} (system restart) must never resurrect a session: it only keeps the
 *       service alive when a session is genuinely live in this process.</li>
 * </ul>
 */
public class SomnaForegroundService extends Service implements SensorEventListener {

    public static final String EXTRA_MICROPHONE = "microphone";
    public static final String EXTRA_MOTION = "motion";

    /** Receives the mean accelerometer jerk (m/s^2) once a second; set by the bridge plugin. */
    @Nullable
    public static volatile java.util.function.DoubleConsumer motionSink;

    private boolean useMicrophone = true;
    private float lastMagnitude = -1f;
    private double jerkSum = 0;
    private int jerkCount = 0;
    private long windowStartNanos = 0;

    private static final String TAG = "SomnaForegroundSvc";

    public static final String ACTION_START_TRACKING = "ACTION_START_TRACKING";
    public static final String ACTION_STOP_TRACKING = "ACTION_STOP_TRACKING";
    public static final String CHANNEL_ID = "somna_sleep_tracking";
    public static final int NOTIFICATION_ID = 1001;

    /**
     * The wake lock is capped instead of held indefinitely: a leaked lock would drain the battery for
     * as long as the process lives. 12 hours covers a long night including time awake in bed.
     */
    private static final long WAKE_LOCK_TIMEOUT_MILLIS = 12L * 60L * 60L * 1000L;

    @Nullable
    private PowerManager.WakeLock wakeLock;

    /** True only while a tracking session is live in this process. */
    private boolean tracking = false;

    @Override
    public void onCreate() {
        super.onCreate();
        createNotificationChannel();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        final String action = intent == null ? null : intent.getAction();

        if (ACTION_STOP_TRACKING.equals(action)) {
            stopTracking();
            return START_NOT_STICKY;
        }

        if (intent == null) {
            // The OS restarted us without a command. Do not start tracking "just because": we have
            // no idea whether the user still wants a session, and a silent mic session is worse than
            // no session at all.
            if (!tracking) {
                Log.i(TAG, "Restarted without an Intent and no live session; staying stopped");
                stopSelf();
                return START_NOT_STICKY;
            }
            Log.i(TAG, "Restarted without an Intent but a session is live; re-promoting to foreground");
            if (!promoteToForeground()) {
                stopTracking();
                return START_NOT_STICKY;
            }
            return START_STICKY;
        }

        useMicrophone = intent.getBooleanExtra(EXTRA_MICROPHONE, true);
        if (!startTracking()) {
            return START_NOT_STICKY;
        }
        setMotionSampling(intent.getBooleanExtra(EXTRA_MOTION, false));
        return START_STICKY;
    }

    private boolean startTracking() {
        tracking = true;
        acquireWakeLock();

        if (!promoteToForeground()) {
            // Reported honestly instead of silently running without the required FGS type.
            Log.e(TAG, "Unable to become a microphone foreground service; stopping tracking");
            tracking = false;
            releaseWakeLock();
            stopSelf();
            return false;
        }
        return true;
    }

    /** The accelerometer keeps reporting with the screen off; the WebView's devicemotion does not. */
    private void setMotionSampling(boolean on) {
        SensorManager manager = (SensorManager) getSystemService(Context.SENSOR_SERVICE);
        if (manager == null) {
            return;
        }
        manager.unregisterListener(this);
        lastMagnitude = -1f;
        jerkSum = 0;
        jerkCount = 0;
        windowStartNanos = 0;
        Sensor accelerometer = manager.getDefaultSensor(Sensor.TYPE_ACCELEROMETER);
        if (on && accelerometer != null) {
            manager.registerListener(this, accelerometer, 50_000); // 20 Hz
        }
    }

    @Override
    public void onSensorChanged(SensorEvent event) {
        float x = event.values[0];
        float y = event.values[1];
        float z = event.values[2];
        float magnitude = (float) Math.sqrt(x * x + y * y + z * z);
        if (lastMagnitude >= 0f) {
            jerkSum += Math.abs(magnitude - lastMagnitude);
            jerkCount++;
        }
        lastMagnitude = magnitude;

        if (windowStartNanos == 0) {
            windowStartNanos = event.timestamp;
        } else if (event.timestamp - windowStartNanos >= 1_000_000_000L && jerkCount > 0) {
            java.util.function.DoubleConsumer sink = motionSink;
            if (sink != null) {
                try {
                    sink.accept(jerkSum / jerkCount);
                } catch (Exception e) {
                    Log.w(TAG, "Motion listener failed", e);
                }
            }
            jerkSum = 0;
            jerkCount = 0;
            windowStartNanos = event.timestamp;
        }
    }

    @Override
    public void onAccuracyChanged(Sensor sensor, int accuracy) {}

    private void stopTracking() {
        tracking = false;
        setMotionSampling(false);
        releaseWakeLock();
        try {
            // STOP_FOREGROUND_REMOVE is API 24+, and minSdk is 24.
            stopForeground(STOP_FOREGROUND_REMOVE);
        } catch (Exception e) {
            Log.w(TAG, "stopForeground() failed", e);
        }
        stopSelf();
    }

    /**
     * Promotes the service to foreground with the microphone FGS type.
     *
     * @return true when the OS accepted the promotion
     */
    private boolean promoteToForeground() {
        Notification notification = buildNotification();
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                // The microphone type is required: without it Android 14+ kills a service that
                // records audio as soon as the app leaves the foreground.
                // Movement-only sessions hold no microphone permission, so they must not claim
                // the microphone type (Android 14+ refuses it). Before 14 no type is required.
                int type = useMicrophone
                    ? ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
                    : Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE
                        ? ServiceInfo.FOREGROUND_SERVICE_TYPE_HEALTH
                        : 0;
                startForeground(NOTIFICATION_ID, notification, type);
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
            return true;
        } catch (Exception e) {
            // Never silently retry without a type - that hides missing permissions/manifest bits.
            Log.e(TAG, "startForeground(FOREGROUND_SERVICE_TYPE_MICROPHONE) failed", e);
            return false;
        }
    }

    private Notification buildNotification() {
        Intent notificationIntent = new Intent(this, MainActivity.class);
        notificationIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent pendingIntent = PendingIntent.getActivity(
            this,
            0,
            notificationIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        return new NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("Honeyrise · Sleep Tracking Active")
            .setContentText("Monitoring sleep cycles & contactless acoustics. Tap to view nightstand.")
            .setSmallIcon(R.mipmap.ic_launcher)
            .setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setContentIntent(pendingIntent)
            .build();
    }

    private void acquireWakeLock() {
        if (wakeLock != null && wakeLock.isHeld()) {
            return;
        }
        try {
            PowerManager powerManager = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (powerManager == null) {
                return;
            }
            PowerManager.WakeLock lock = powerManager.newWakeLock(
                PowerManager.PARTIAL_WAKE_LOCK,
                "Honeyrise::SleepTrackingWakeLock"
            );
            lock.setReferenceCounted(false);
            lock.acquire(WAKE_LOCK_TIMEOUT_MILLIS);
            wakeLock = lock;
        } catch (Exception e) {
            Log.w(TAG, "Unable to acquire the sleep tracking wake lock", e);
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
            Log.w(TAG, "Unable to release the sleep tracking wake lock", e);
        }
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                "Honeyrise Sleep Tracking",
                NotificationManager.IMPORTANCE_LOW
            );
            channel.setDescription("Shows active sleep cycle tracking and acoustic monitoring in background");
            channel.setShowBadge(false);
            channel.enableVibration(false);
            channel.enableLights(false);

            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager != null) {
                manager.createNotificationChannel(channel);
            }
        }
    }

    @Override
    public void onDestroy() {
        // Make sure a destroyed service never leaves a held wake lock or a stale session behind.
        tracking = false;
        setMotionSampling(false);
        releaseWakeLock();
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
