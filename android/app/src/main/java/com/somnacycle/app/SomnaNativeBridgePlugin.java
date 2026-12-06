package com.somnacycle.app;

import android.Manifest;
import android.app.Activity;
import android.app.NotificationManager;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;
import android.provider.Settings;
import android.util.Log;
import android.view.WindowManager;
import androidx.annotation.Nullable;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

/**
 * Honeyrise native bridge: foreground sleep tracking, the AlarmManager wake alarm, notification
 * helpers and the small device APIs the React layer needs.
 *
 * <p>Alarm plumbing lives in {@link SomnaAlarmScheduler} (scheduling/persistence),
 * {@link SomnaAlarmReceiver} (broadcast entry point) and {@link SomnaAlarmService} (the ringing
 * foreground service). This class only translates the JS contract onto them.</p>
 */
@CapacitorPlugin(
    name = "SomnaNativeBridge",
    permissions = {
        @Permission(
            alias = "microphone",
            strings = { Manifest.permission.RECORD_AUDIO }
        ),
        @Permission(
            alias = "notifications",
            strings = { Manifest.permission.POST_NOTIFICATIONS }
        )
    }
)
public class SomnaNativeBridgePlugin extends Plugin {

    private static final String TAG = "SomnaNativeBridge";

    // ---------------------------------------------------------------------------------------------
    // permissions
    // ---------------------------------------------------------------------------------------------

    @PluginMethod
    public void requestTrackingPermissions(PluginCall call) {
        if (!Boolean.TRUE.equals(call.getBoolean("microphone", true))) {
            // Movement-only tracking: never ask for the microphone.
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                requestPermissionForAlias("notifications", call, "trackingPermissionsCallback");
            } else {
                call.resolve(buildPermissionSnapshot());
            }
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            // Android 13+: microphone and notifications are both runtime permissions.
            requestPermissionForAliases(new String[] { "microphone", "notifications" }, call, "trackingPermissionsCallback");
        } else {
            // Android 12 and below: only the microphone is a runtime permission.
            requestPermissionForAlias("microphone", call, "trackingPermissionsCallback");
        }
    }

    @PermissionCallback
    private void trackingPermissionsCallback(PluginCall call) {
        if (call == null) {
            Log.w(TAG, "Permission callback fired without a PluginCall");
            return;
        }
        // Report what the OS actually says, not an optimistic guess.
        call.resolve(buildPermissionSnapshot());
    }

    /** {granted, microphone, notifications} with the real per-permission state. */
    private JSObject buildPermissionSnapshot() {
        final String microphone = stateString("microphone");
        final String notifications = notificationsStateString();
        final boolean granted = PermissionState.GRANTED.toString().equals(microphone);

        JSObject ret = new JSObject();
        ret.put("granted", granted);
        ret.put("microphone", microphone);
        ret.put("notifications", notifications);
        return ret;
    }

    /** Capacitor permission state of an alias, "denied" when unknown. */
    private String stateString(String alias) {
        try {
            PermissionState state = getPermissionState(alias);
            return state == null ? PermissionState.DENIED.toString() : state.toString();
        } catch (Exception e) {
            Log.w(TAG, "Unable to read permission state for " + alias, e);
            return PermissionState.DENIED.toString();
        }
    }

    /**
     * Notification permission state. POST_NOTIFICATIONS only exists on API 33+, below that the real
     * state is the app-level notification switch (which Capacitor cannot see for this alias).
     */
    private String notificationsStateString() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return stateString("notifications");
        }
        return areNotificationsEnabled() ? PermissionState.GRANTED.toString() : PermissionState.DENIED.toString();
    }

    private boolean areNotificationsEnabled() {
        try {
            return NotificationManagerCompat.from(getContext()).areNotificationsEnabled();
        } catch (Exception e) {
            Log.w(TAG, "Unable to read notification enabled state", e);
            return false;
        }
    }

    // ---------------------------------------------------------------------------------------------
    // foreground sleep tracking
    // ---------------------------------------------------------------------------------------------

    @PluginMethod
    public void startForegroundTracking(PluginCall call) {
        JSObject ret = new JSObject();

        // Never claim success without the microphone permission: the service would be killed the
        // moment it tries to become a microphone foreground service on Android 14+.
        final boolean microphone = Boolean.TRUE.equals(call.getBoolean("microphone", true));
        final boolean motion = Boolean.TRUE.equals(call.getBoolean("motion", false));
        if (microphone && !PermissionState.GRANTED.toString().equals(stateString("microphone"))) {
            ret.put("success", false);
            ret.put("message", "Microphone permission is not granted; sleep tracking was not started");
            call.resolve(ret);
            return;
        }

        try {
            Intent intent = new Intent(getContext(), SomnaForegroundService.class);
            intent.setAction(SomnaForegroundService.ACTION_START_TRACKING);
            intent.putExtra(SomnaForegroundService.EXTRA_MICROPHONE, microphone);
            intent.putExtra(SomnaForegroundService.EXTRA_MOTION, motion);
            SomnaForegroundService.motionSink = jerk -> {
                JSObject event = new JSObject();
                event.put("jerk", jerk);
                notifyListeners("motion", event);
            };
            ContextCompat.startForegroundService(getContext(), intent);

            ret.put("success", true);
            ret.put(
                "message",
                areNotificationsEnabled()
                    ? "Foreground tracking service started"
                    : "Foreground tracking service started, but notifications are disabled so the ongoing notification may be hidden"
            );
        } catch (Exception e) {
            Log.e(TAG, "Unable to start the foreground tracking service", e);
            ret.put("success", false);
            ret.put("message", "Failed to start foreground tracking: " + describe(e));
        }
        call.resolve(ret);
    }

    @PluginMethod
    public void stopForegroundTracking(PluginCall call) {
        JSObject ret = new JSObject();
        try {
            Intent intent = new Intent(getContext(), SomnaForegroundService.class);
            intent.setAction(SomnaForegroundService.ACTION_STOP_TRACKING);
            // stopService (not startService): stopping must work even if the app is backgrounded.
            final boolean stopped = getContext().stopService(intent);
            ret.put("success", true);
            ret.put("message", stopped ? "Foreground tracking service stopped" : "Foreground tracking service was not running");
        } catch (Exception e) {
            Log.e(TAG, "Unable to stop the foreground tracking service", e);
            ret.put("success", false);
            ret.put("message", "Failed to stop foreground tracking: " + describe(e));
        }
        call.resolve(ret);
    }

    // ---------------------------------------------------------------------------------------------
    // wake alarm
    // ---------------------------------------------------------------------------------------------

    @PluginMethod
    public void scheduleAlarm(PluginCall call) {
        Long triggerAtMillis = optLong(call, "triggerAtMillis");
        if (triggerAtMillis == null || triggerAtMillis <= 0L) {
            call.reject("triggerAtMillis is required and must be an epoch-millis value in the future");
            return;
        }
        String label = call.getString("label");
        if (label == null) {
            label = "";
        }
        boolean vibrate = !Boolean.FALSE.equals(call.getBoolean("vibrate", Boolean.TRUE));
        String profile = call.getString("profile", "");
        boolean silent = Boolean.TRUE.equals(call.getBoolean("silent", Boolean.FALSE));
        Long ramp = optLong(call, "rampSeconds");
        int rampSeconds = ramp == null ? 60 : ramp.intValue();
        // null keeps whatever repeat schedule is already stored.
        String schedule = call.getString("schedule");

        SomnaAlarmScheduler.ScheduleResult result = SomnaAlarmScheduler.scheduleAlarm(
            getContext(),
            triggerAtMillis,
            label,
            vibrate,
            profile,
            silent,
            rampSeconds,
            schedule
        );

        int maxSnoozes = toInt(optLong(call, "maxSnoozes"), 3);
        SomnaAlarmScheduler.setSnoozeConfig(
            getContext(),
            toInt(optLong(call, "snoozeMinutes"), 9),
            maxSnoozes,
            toInt(optLong(call, "snoozesLeft"), maxSnoozes),
            Boolean.TRUE.equals(call.getBoolean("snooze", Boolean.FALSE)) ? triggerAtMillis : 0L
        );

        JSObject ret = new JSObject();
        ret.put("scheduled", result.scheduled);
        ret.put("exact", result.exact);
        call.resolve(ret);
    }

    @PluginMethod
    public void cancelAlarm(PluginCall call) {
        boolean cancelled = SomnaAlarmScheduler.cancelAlarm(getContext());

        // Defensive: turning the alarm off while it is ringing must actually silence it.
        if (SomnaAlarmService.isRinging()) {
            dismissRingingService();
            cancelled = true;
        }

        JSObject ret = new JSObject();
        ret.put("cancelled", cancelled);
        call.resolve(ret);
    }

    @PluginMethod
    public void getAlarmCapabilities(PluginCall call) {
        final Context context = getContext();
        JSObject ret = new JSObject();
        try {
            ret.put("canScheduleExactAlarms", SomnaAlarmScheduler.canScheduleExactAlarms(context));
            ret.put("ignoringBatteryOptimizations", isIgnoringBatteryOptimizations(context));
            ret.put("notificationsEnabled", areNotificationsEnabled());
            ret.put("dndAccessGranted", isDndAccessGranted(context));
            ret.put("alarmVolumePercent", getAlarmVolumePercent(context));
            ret.put("isRinging", SomnaAlarmService.isRinging());
            ret.put("pendingTriggerAtMillis", SomnaAlarmScheduler.getPendingTriggerAtMillis(context));
            ret.put("lastFiredAtMillis", SomnaAlarmScheduler.getLastFiredAtMillis(context));
            ret.put("snoozedUntilMillis", SomnaAlarmScheduler.getSnoozedUntil(context));
            ret.put("platform", "android");
        } catch (Exception e) {
            // Resolve with whatever we could read instead of leaking the call.
            Log.e(TAG, "Unable to read all alarm capabilities", e);
        }
        call.resolve(ret);
    }

    @PluginMethod
    public void openExactAlarmSettings(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            try {
                Intent intent = new Intent(
                    Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM,
                    Uri.parse("package:" + getContext().getPackageName())
                );
                openSettings(intent, null);
            } catch (Exception e) {
                Log.w(TAG, "Unable to open the exact alarm settings screen", e);
            }
        } else {
            Log.i(TAG, "Exact alarm settings do not exist below API 31; nothing to open");
        }
        call.resolve();
    }

    @PluginMethod
    public void openBatteryOptimizationSettings(PluginCall call) {
        try {
            Intent request = new Intent(
                Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                Uri.parse("package:" + getContext().getPackageName())
            );
            Intent list = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
            openSettings(request, list);
        } catch (Exception e) {
            Log.w(TAG, "Unable to open the battery optimization settings screen", e);
        }
        call.resolve();
    }

    @PluginMethod
    public void openNotificationSettings(PluginCall call) {
        try {
            Intent appNotifications;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                appNotifications = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
                appNotifications.putExtra(Settings.EXTRA_APP_PACKAGE, getContext().getPackageName());
            } else {
                appNotifications = new Intent(
                    Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                    Uri.parse("package:" + getContext().getPackageName())
                );
            }
            openSettings(appNotifications, null);
        } catch (Exception e) {
            Log.w(TAG, "Unable to open the notification settings screen", e);
        }
        call.resolve();
    }

    @PluginMethod
    public void openDndSettings(PluginCall call) {
        try {
            openSettings(new Intent(Settings.ACTION_NOTIFICATION_POLICY_ACCESS_SETTINGS), null);
        } catch (Exception e) {
            Log.w(TAG, "Unable to open the Do Not Disturb access screen", e);
        }
        call.resolve();
    }

    /**
     * Fires a real AlarmManager alarm {@code delaySeconds} from now so the overnight path can be
     * verified without waiting for the real wake time.
     */
    @PluginMethod
    public void fireTestAlarm(PluginCall call) {
        Long requested = optLong(call, "delaySeconds");
        int delaySeconds = requested == null ? 10 : requested.intValue();
        if (delaySeconds < 1) {
            delaySeconds = 1;
        }
        if (delaySeconds > 3600) {
            delaySeconds = 3600;
        }

        long triggerAt = System.currentTimeMillis() + delaySeconds * 1000L;
        String profile = call.getString("profile", SomnaAlarmScheduler.getStoredProfile(getContext()));
        // Same sound/vibration options as the real alarm, so the test is honest. The repeat
        // schedule is left alone: when the test fires, the receiver restores the real alarm.
        SomnaAlarmScheduler.ScheduleResult result = SomnaAlarmScheduler.scheduleAlarm(
            getContext(),
            triggerAt,
            "Test alarm",
            SomnaAlarmScheduler.getStoredVibrate(getContext()),
            profile,
            SomnaAlarmScheduler.getStoredSilent(getContext()),
            SomnaAlarmScheduler.getStoredRampSeconds(getContext()),
            null
        );
        if (!result.exact) {
            Log.w(TAG, "Test alarm scheduled inexactly; exact alarms are not permitted for this app");
        }

        JSObject ret = new JSObject();
        ret.put("scheduled", result.scheduled);
        call.resolve(ret);
    }

    @PluginMethod
    public void dismissRingingAlarm(PluginCall call) {
        final boolean wasRinging = SomnaAlarmService.isRinging();
        if (wasRinging) {
            dismissRingingService();
        } else {
            // Nothing is ringing; drop a stale launch flag so the PVT gate does not re-open.
            SomnaAlarmState.clearPendingLaunch();
        }

        JSObject ret = new JSObject();
        ret.put("dismissed", wasRinging);
        call.resolve(ret);
    }

    @PluginMethod
    public void consumePendingAlarmLaunch(PluginCall call) {
        long at = SomnaAlarmState.consumePendingLaunchAt();
        JSObject ret = new JSObject();
        ret.put("pending", at > 0L);
        ret.put("at", at);
        call.resolve(ret);
    }

    // ---------------------------------------------------------------------------------------------
    // screen / haptics
    // ---------------------------------------------------------------------------------------------

    @PluginMethod
    public void setKeepScreenOn(PluginCall call) {
        final boolean on = Boolean.TRUE.equals(call.getBoolean("on", Boolean.FALSE));
        final Activity activity = getActivity();
        final JSObject ret = new JSObject();

        if (activity == null) {
            ret.put("ok", false);
            call.resolve(ret);
            return;
        }

        activity.runOnUiThread(() -> {
            try {
                if (on) {
                    activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                } else {
                    activity.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                }
                ret.put("ok", true);
            } catch (Exception e) {
                Log.w(TAG, "Unable to change the keep-screen-on flag", e);
                ret.put("ok", false);
            }
            call.resolve(ret);
        });
    }

    /**
     * Overrides the window brightness (not the system setting).
     *
     * A phone screen is still far dimmer than daylight, but at full window
     * brightness the sunrise screen reads as light in the room rather than a
     * dim picture of one. Pass a negative value to restore the user's setting.
     */
    @PluginMethod
    public void setScreenBrightness(PluginCall call) {
        final float value = call.getFloat("value", -1f);
        final Activity activity = getActivity();
        final JSObject ret = new JSObject();

        if (activity == null) {
            ret.put("ok", false);
            call.resolve(ret);
            return;
        }

        activity.runOnUiThread(() -> {
            try {
                WindowManager.LayoutParams params = activity.getWindow().getAttributes();
                if (value < 0f) {
                    params.screenBrightness = WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE;
                } else {
                    params.screenBrightness = Math.max(0.01f, Math.min(1f, value));
                }
                activity.getWindow().setAttributes(params);
                ret.put("ok", true);
                ret.put("value", params.screenBrightness);
            } catch (Exception e) {
                Log.w(TAG, "Unable to change window brightness", e);
                ret.put("ok", false);
            }
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void vibratePattern(PluginCall call) {
        JSObject ret = new JSObject();
        try {
            long[] timings = toLongArray(call.getArray("pattern"));
            if (timings == null || timings.length == 0) {
                ret.put("ok", false);
                call.resolve(ret);
                return;
            }
            int[] amplitudes = toIntArray(call.getArray("amplitudes"));
            boolean repeat = Boolean.TRUE.equals(call.getBoolean("repeat", Boolean.FALSE));
            int repeatIndex = repeat ? 0 : -1;

            Vibrator vibrator = getVibrator();
            if (vibrator == null || !vibrator.hasVibrator()) {
                ret.put("ok", false);
                call.resolve(ret);
                return;
            }

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                VibrationEffect effect;
                if (amplitudes != null && amplitudes.length == timings.length && vibrator.hasAmplitudeControl()) {
                    effect = VibrationEffect.createWaveform(timings, amplitudes, repeatIndex);
                } else {
                    effect = VibrationEffect.createWaveform(timings, repeatIndex);
                }
                vibrator.vibrate(effect);
            } else {
                // Legacy API (24/25 only): no VibrationEffect available.
                vibrator.vibrate(timings, repeatIndex);
            }
            ret.put("ok", true);
        } catch (Exception e) {
            Log.e(TAG, "Unable to start the vibration pattern", e);
            ret.put("ok", false);
        }
        call.resolve(ret);
    }

    @PluginMethod
    public void cancelVibration(PluginCall call) {
        JSObject ret = new JSObject();
        try {
            Vibrator vibrator = getVibrator();
            if (vibrator != null) {
                vibrator.cancel();
            }
            ret.put("ok", vibrator != null);
        } catch (Exception e) {
            Log.e(TAG, "Unable to cancel the vibration", e);
            ret.put("ok", false);
        }
        call.resolve(ret);
    }

    // ---------------------------------------------------------------------------------------------
    // notifications
    // ---------------------------------------------------------------------------------------------

    @PluginMethod
    public void notifyNow(PluginCall call) {
        final int id = toInt(optLong(call, "id"), 0);
        final String title = safeString(call.getString("title"));
        final String body = safeString(call.getString("body"));

        JSObject ret = new JSObject();
        ret.put("ok", SomnaNotificationHelper.show(getContext(), id, title, body));
        call.resolve(ret);
    }

    @PluginMethod
    public void scheduleNotification(PluginCall call) {
        Long triggerAtMillis = optLong(call, "triggerAtMillis");
        if (triggerAtMillis == null || triggerAtMillis <= 0L) {
            call.reject("triggerAtMillis is required and must be an epoch-millis value");
            return;
        }
        final int id = toInt(optLong(call, "id"), 0);
        final String title = safeString(call.getString("title"));
        final String body = safeString(call.getString("body"));

        final JSArray weekdays = call.getArray("weekdays");
        boolean ok = SomnaNotificationHelper.schedule(
            getContext(),
            id,
            title,
            body,
            triggerAtMillis,
            weekdays == null ? null : weekdays.toString()
        );
        JSObject ret = new JSObject();
        ret.put("ok", ok);
        call.resolve(ret);
    }

    @PluginMethod
    public void cancelNotification(PluginCall call) {
        final int id = toInt(optLong(call, "id"), 0);
        JSObject ret = new JSObject();
        ret.put("ok", SomnaNotificationHelper.cancel(getContext(), id));
        call.resolve(ret);
    }

    // ---------------------------------------------------------------------------------------------
    // device state helpers
    // ---------------------------------------------------------------------------------------------

    private boolean isIgnoringBatteryOptimizations(Context context) {
        try {
            PowerManager powerManager = (PowerManager) context.getSystemService(Context.POWER_SERVICE);
            return powerManager != null && powerManager.isIgnoringBatteryOptimizations(context.getPackageName());
        } catch (Exception e) {
            Log.w(TAG, "Unable to read battery optimization state", e);
            return false;
        }
    }

    private boolean isDndAccessGranted(Context context) {
        try {
            NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            return manager != null && manager.isNotificationPolicyAccessGranted();
        } catch (Exception e) {
            Log.w(TAG, "Unable to read DND access state", e);
            return false;
        }
    }

    /** Alarm stream volume as 0-100, or -1 when unknown. */
    private int getAlarmVolumePercent(Context context) {
        try {
            AudioManager audioManager = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
            if (audioManager == null) {
                return -1;
            }
            int max = audioManager.getStreamMaxVolume(AudioManager.STREAM_ALARM);
            if (max <= 0) {
                return 0;
            }
            int current = audioManager.getStreamVolume(AudioManager.STREAM_ALARM);
            return Math.round(current * 100f / max);
        } catch (Exception e) {
            Log.w(TAG, "Unable to read the alarm volume", e);
            return -1;
        }
    }

    // ---------------------------------------------------------------------------------------------
    // intent / platform helpers
    // ---------------------------------------------------------------------------------------------

    /**
     * Tries {@code primary}, then {@code secondary}, then the app-details screen so the JS promise
     * always settles even when no activity handles a settings intent.
     */
    private void openSettings(@Nullable Intent primary, @Nullable Intent secondary) {
        if (primary != null) {
            primary.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            if (tryStartActivity(primary)) {
                return;
            }
        }
        if (secondary != null) {
            secondary.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            if (tryStartActivity(secondary)) {
                return;
            }
        }
        try {
            Intent details = new Intent(
                Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.parse("package:" + getContext().getPackageName())
            );
            details.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            tryStartActivity(details);
        } catch (Exception e) {
            Log.e(TAG, "Unable to open any settings screen", e);
        }
    }

    private boolean tryStartActivity(Intent intent) {
        try {
            getContext().startActivity(intent);
            return true;
        } catch (ActivityNotFoundException e) {
            Log.w(TAG, "No activity handles " + intent.getAction());
        } catch (Exception e) {
            Log.e(TAG, "Unable to launch " + intent.getAction(), e);
        }
        return false;
    }

    /** Asks the ringing service to dismiss itself, falling back to a hard stop. */
    private void dismissRingingService() {
        Intent intent = new Intent(getContext(), SomnaAlarmService.class);
        intent.setAction(SomnaAlarmService.ACTION_DISMISS);
        try {
            getContext().startService(intent);
        } catch (Exception e) {
            Log.w(TAG, "startService() failed while dismissing; stopping the service instead", e);
            try {
                // onDestroy() releases the player, vibration, focus and wake lock.
                getContext().stopService(intent);
            } catch (Exception stopError) {
                Log.e(TAG, "Unable to stop the ringing alarm service", stopError);
            }
        }
    }

    @Nullable
    private Vibrator getVibrator() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                VibratorManager manager = (VibratorManager) getContext().getSystemService(Context.VIBRATOR_MANAGER_SERVICE);
                return manager == null ? null : manager.getDefaultVibrator();
            }
            return (Vibrator) getContext().getSystemService(Context.VIBRATOR_SERVICE);
        } catch (Exception e) {
            Log.w(TAG, "Unable to obtain a Vibrator", e);
            return null;
        }
    }

    // ---------------------------------------------------------------------------------------------
    // primitive parsing (the bridge hands numbers over as Integer/Long/Double)
    // ---------------------------------------------------------------------------------------------

    /** Reads a numeric option regardless of the concrete JSON number type. */
    @Nullable
    private static Long optLong(PluginCall call, String name) {
        JSObject data = call.getData();
        Object raw = data == null ? null : data.opt(name);
        if (raw instanceof Number) {
            return ((Number) raw).longValue();
        }
        if (raw instanceof String) {
            try {
                return Long.parseLong((String) raw);
            } catch (NumberFormatException ignored) {
                return null;
            }
        }
        return null;
    }

    private static int toInt(@Nullable Long value, int fallback) {
        return value == null ? fallback : value.intValue();
    }

    private static String safeString(@Nullable String value) {
        return value == null ? "" : value;
    }

    @Nullable
    private static long[] toLongArray(@Nullable JSArray array) {
        if (array == null) {
            return null;
        }
        final int length = array.length();
        long[] values = new long[length];
        for (int i = 0; i < length; i++) {
            Object raw;
            try {
                raw = array.get(i);
            } catch (Exception e) {
                return null;
            }
            if (!(raw instanceof Number)) {
                return null;
            }
            values[i] = ((Number) raw).longValue();
        }
        return values;
    }

    @Nullable
    private static int[] toIntArray(@Nullable JSArray array) {
        if (array == null) {
            return null;
        }
        final int length = array.length();
        int[] values = new int[length];
        for (int i = 0; i < length; i++) {
            Object raw;
            try {
                raw = array.get(i);
            } catch (Exception e) {
                return null;
            }
            if (!(raw instanceof Number)) {
                return null;
            }
            // Vibration amplitudes are 0-255; clamp so VibrationEffect cannot throw.
            values[i] = Math.max(0, Math.min(255, ((Number) raw).intValue()));
        }
        return values;
    }

    private static String describe(Exception e) {
        String message = e.getMessage();
        return message == null ? e.getClass().getSimpleName() : e.getClass().getSimpleName() + ": " + message;
    }
}
