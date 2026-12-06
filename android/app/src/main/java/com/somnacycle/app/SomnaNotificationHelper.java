package com.somnacycle.app;

import android.app.AlarmManager;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.util.Log;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;

/**
 * Plain (non-alarm) notifications used by the JS layer, plus one-shot scheduled notifications.
 *
 * <p>The wake alarm itself does NOT use this class: {@link SomnaAlarmService} owns the alarm
 * channel ({@code somna_alarm}), the full-screen intent and the sound. This helper only exists so
 * {@code notifyNow()} / {@code scheduleNotification()} share one code path.</p>
 */
public final class SomnaNotificationHelper {

    private static final String TAG = "SomnaNotifications";

    /** Default-importance channel for reminders / summaries. */
    public static final String CHANNEL_ID = "somna_generic";
    private static final String CHANNEL_NAME = "Honeyrise notifications";

    /** Action handled by {@link SomnaAlarmReceiver} to post a previously scheduled notification. */
    public static final String ACTION_SHOW_NOTIFICATION = "com.somnacycle.app.ACTION_SHOW_NOTIFICATION";

    public static final String EXTRA_NOTIFICATION_ID = "somna_notification_id";
    public static final String EXTRA_NOTIFICATION_TITLE = "somna_notification_title";
    public static final String EXTRA_NOTIFICATION_BODY = "somna_notification_body";
    public static final String EXTRA_NOTIFICATION_AT = "somna_notification_at";
    /** JSON array of weekdays (0 = Sunday) the reminder may show on; absent or empty = every day. */
    public static final String EXTRA_NOTIFICATION_DAYS = "somna_notification_days";
    private static final String REMINDER_PREFS = "somna_reminders";

    private static android.content.SharedPreferences reminders(Context app) {
        return app.getSharedPreferences(REMINDER_PREFS, Context.MODE_PRIVATE);
    }

    public static boolean allowsToday(String daysJson) {
        if (daysJson == null || daysJson.isEmpty()) {
            return true;
        }
        try {
            org.json.JSONArray days = new org.json.JSONArray(daysJson);
            if (days.length() == 0) {
                return true;
            }
            int today = java.util.Calendar.getInstance().get(java.util.Calendar.DAY_OF_WEEK) - 1;
            for (int i = 0; i < days.length(); i++) {
                if (days.optInt(i, -1) == today) {
                    return true;
                }
            }
            return false;
        } catch (Exception e) {
            return true;
        }
    }

    /** AlarmManager forgets everything on reboot; put the daily reminders back. */
    public static void restoreAll(Context context) {
        final Context app = appContext(context);
        try {
            final long now = System.currentTimeMillis();
            for (java.util.Map.Entry<String, ?> entry : reminders(app).getAll().entrySet()) {
                org.json.JSONObject reminder = new org.json.JSONObject(String.valueOf(entry.getValue()));
                long at = reminder.optLong("at", 0L);
                if (at <= 0L) {
                    continue;
                }
                while (at <= now) {
                    at += 24L * 60L * 60L * 1000L;
                }
                schedule(
                    app,
                    Integer.parseInt(entry.getKey()),
                    reminder.optString("title"),
                    reminder.optString("body"),
                    at,
                    reminder.isNull("days") ? null : reminder.optString("days")
                );
            }
        } catch (Exception e) {
            Log.w(TAG, "Unable to restore reminders", e);
        }
    }

    /** Request-code base; distinct from the alarm (4242) and the service intents (4243/4244). */
    private static final int REQUEST_BASE = 60000;
    private static final int CONTENT_REQUEST_BASE = 70000;

    private SomnaNotificationHelper() {
        // static helpers only
    }

    /** Creates the notification channel on API 26+. Safe to call repeatedly. */
    public static void ensureChannel(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return;
        }
        try {
            NotificationManager manager = (NotificationManager) appContext(context).getSystemService(Context.NOTIFICATION_SERVICE);
            if (manager == null || manager.getNotificationChannel(CHANNEL_ID) != null) {
                return;
            }
            NotificationChannel channel = new NotificationChannel(CHANNEL_ID, CHANNEL_NAME, NotificationManager.IMPORTANCE_DEFAULT);
            channel.setDescription("Sleep reminders and nightly summaries");
            channel.setShowBadge(true);
            manager.createNotificationChannel(channel);
        } catch (Exception e) {
            Log.w(TAG, "Unable to create notification channel", e);
        }
    }

    /**
     * Posts a notification immediately.
     *
     * @return false when notifications are disabled or the post failed
     */
    public static boolean show(Context context, int id, String title, String body) {
        final Context app = appContext(context);
        try {
            ensureChannel(app);
            NotificationManagerCompat compat = NotificationManagerCompat.from(app);
            if (!compat.areNotificationsEnabled()) {
                Log.w(TAG, "Notifications are disabled, dropping notification " + id);
                return false;
            }
            NotificationCompat.Builder builder = new NotificationCompat.Builder(app, CHANNEL_ID)
                .setContentTitle(title == null ? "" : title)
                .setContentText(body == null ? "" : body)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(body == null ? "" : body))
                .setSmallIcon(R.mipmap.ic_launcher)
                .setAutoCancel(true)
                .setContentIntent(contentIntent(app, id));
            compat.notify(id, builder.build());
            return true;
        } catch (Exception e) {
            Log.e(TAG, "Unable to post notification " + id, e);
            return false;
        }
    }

    /** Cancels a posted notification and any pending scheduled copy of it. */
    public static boolean cancel(Context context, int id) {
        final Context app = appContext(context);
        boolean ok = true;
        try {
            AlarmManager alarmManager = (AlarmManager) app.getSystemService(Context.ALARM_SERVICE);
            if (alarmManager != null) {
                PendingIntent operation = buildFireIntent(app, id, null, null, 0L, null, PendingIntent.FLAG_UPDATE_CURRENT);
                reminders(app).edit().remove(String.valueOf(id)).apply();
                alarmManager.cancel(operation);
                operation.cancel();
            }
        } catch (Exception e) {
            Log.w(TAG, "Unable to cancel scheduled notification " + id, e);
            ok = false;
        }
        try {
            NotificationManagerCompat.from(app).cancel(id);
        } catch (Exception e) {
            Log.w(TAG, "Unable to cancel notification " + id, e);
            ok = false;
        }
        return ok;
    }

    /**
     * Schedules a notification for {@code triggerAtMillis} via a broadcast alarm.
     *
     * <p>{@code setAndAllowWhileIdle} (API 23+, so always available at minSdk 24) is used: reminders
     * do not need alarm-clock precision, but they should still arrive in Doze.</p>
     */
    public static boolean schedule(Context context, int id, String title, String body, long triggerAtMillis, String daysJson) {
        final Context app = appContext(context);
        try {
            AlarmManager alarmManager = (AlarmManager) app.getSystemService(Context.ALARM_SERVICE);
            if (alarmManager == null) {
                Log.e(TAG, "AlarmManager unavailable, notification not scheduled");
                return false;
            }
            ensureChannel(app);
            long triggerAt = Math.max(triggerAtMillis, System.currentTimeMillis() + 1000L);
            PendingIntent operation = buildFireIntent(app, id, title, body, triggerAt, daysJson, PendingIntent.FLAG_UPDATE_CURRENT);
            org.json.JSONObject stored = new org.json.JSONObject();
            stored.put("title", title).put("body", body).put("at", triggerAt);
            if (daysJson != null) {
                stored.put("days", daysJson);
            }
            reminders(app).edit().putString(String.valueOf(id), stored.toString()).apply();
            alarmManager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, operation);
            return true;
        } catch (Exception e) {
            Log.e(TAG, "Unable to schedule notification " + id, e);
            return false;
        }
    }

    // ---------------------------------------------------------------------------------------------
    // internals
    // ---------------------------------------------------------------------------------------------

    private static PendingIntent buildFireIntent(Context app, int id, String title, String body, long at, String days, int baseFlags) {
        Intent intent = new Intent(app, SomnaAlarmReceiver.class);
        intent.setAction(ACTION_SHOW_NOTIFICATION);
        intent.putExtra(EXTRA_NOTIFICATION_ID, id);
        intent.putExtra(EXTRA_NOTIFICATION_AT, at);
        if (days != null) {
            intent.putExtra(EXTRA_NOTIFICATION_DAYS, days);
        }
        if (title != null) {
            intent.putExtra(EXTRA_NOTIFICATION_TITLE, title);
        }
        if (body != null) {
            intent.putExtra(EXTRA_NOTIFICATION_BODY, body);
        }
        return PendingIntent.getBroadcast(
            app,
            REQUEST_BASE + Math.abs(id % 10000),
            intent,
            baseFlags | PendingIntent.FLAG_IMMUTABLE
        );
    }

    private static PendingIntent contentIntent(Context app, int id) {
        Intent intent = new Intent(app, MainActivity.class);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(
            app,
            CONTENT_REQUEST_BASE + Math.abs(id % 10000),
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
    }

    private static Context appContext(Context context) {
        Context app = context.getApplicationContext();
        return app != null ? app : context;
    }
}
