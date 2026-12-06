package com.somnacycle.app;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.util.Log;
import androidx.annotation.Nullable;
import java.util.Calendar;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Scheduling / cancellation of the Honeyrise wake alarm.
 *
 * <p>Strategy, strongest primitive first:</p>
 * <ul>
 *   <li>API 31+ with {@code canScheduleExactAlarms()} == true, and every API level below 31:
 *       {@link AlarmManager#setAlarmClock}. This survives Doze, shows the system alarm icon and
 *       grants the app a temporary foreground-service-start exemption when it fires.</li>
 *   <li>API 31+ without the exact-alarm grant: {@link AlarmManager#setAndAllowWhileIdle} as a
 *       best-effort fallback. Callers are told {@code exact == false} so the UI can nudge the user
 *       into {@code ACTION_REQUEST_SCHEDULE_EXACT_ALARM}.</li>
 * </ul>
 *
 * <p>The trigger time, label and vibrate flag are mirrored into the {@code somna_native}
 * SharedPreferences so {@link SomnaAlarmReceiver} can restore the alarm after a reboot or an app
 * update. Cancelling clears them.</p>
 */
public final class SomnaAlarmScheduler {

    private static final String TAG = "SomnaAlarmScheduler";

    /** SharedPreferences file used by the whole native bridge. */
    public static final String PREFS_NAME = "somna_native";
    /** Epoch millis of the scheduled alarm. Presence means "an alarm is scheduled". */
    public static final String KEY_ALARM_TRIGGER_AT = "alarm_trigger_at";
    /** User-visible label (e.g. the alarm name) shown on the ringing notification. */
    public static final String KEY_ALARM_LABEL = "alarm_label";
    /** Whether the alarm should also vibrate. */
    public static final String KEY_ALARM_VIBRATE = "alarm_vibrate";
    /** Alarm voice the service should play (matches a res/raw alarm_* file). */
    public static final String KEY_ALARM_PROFILE = "alarm_profile";
    /** True for a vibrate-only alarm (no sound). */
    public static final String KEY_ALARM_SILENT = "alarm_silent";
    /** Length of the volume ramp chosen in the app. */
    public static final String KEY_ALARM_RAMP_SECONDS = "alarm_ramp_seconds";
    /**
     * The repeat schedule as JSON: [{"time24":"06:30","weekdays":[1,2],"label":"..."}], weekday
     * 0 = Sunday, empty = every day. Lets the next occurrence be scheduled without the WebView.
     */
    public static final String KEY_ALARM_SCHEDULE = "alarm_schedule";
    /** Due time of the alarm most recently delivered to the ringing service. */
    public static final String KEY_LAST_FIRED_AT = "alarm_last_fired_at";

    /** Broadcast action handled by {@link SomnaAlarmReceiver}. */
    public static final String ACTION_FIRE_ALARM = "com.somnacycle.app.ACTION_FIRE_ALARM";

    /** Request code of the single alarm PendingIntent (per the native contract). */
    public static final int ALARM_REQUEST_CODE = 4242;

    /** Separate request code so the "show alarm in system UI" intent cannot collide. */
    private static final int ALARM_SHOW_REQUEST_CODE = 4246;

    private SomnaAlarmScheduler() {
        // static helpers only
    }

    /** Outcome of a {@link #scheduleAlarm} call. */
    public static final class ScheduleResult {

        /** True when the OS accepted the request. */
        public final boolean scheduled;
        /** True only when the alarm was registered as an exact, alarm-clock alarm. */
        public final boolean exact;

        ScheduleResult(boolean scheduled, boolean exact) {
            this.scheduled = scheduled;
            this.exact = exact;
        }
    }

    /**
     * True when this app may currently schedule exact alarms.
     *
     * <p>{@code canScheduleExactAlarms()} only exists on API 31+; below that exact alarms are always
     * permitted.</p>
     */
    public static boolean canScheduleExactAlarms(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
            return true;
        }
        AlarmManager alarmManager = alarmManager(context);
        if (alarmManager == null) {
            return false;
        }
        try {
            return alarmManager.canScheduleExactAlarms();
        } catch (Exception e) {
            Log.w(TAG, "canScheduleExactAlarms() failed", e);
            return false;
        }
    }

    /**
     * Schedules (replacing any previous) the wake alarm.
     *
     * @param triggerAtMillis epoch millis; values in the past are clamped to "in a second"
     * @param label           optional label persisted for the ringing notification
     * @param vibrate         whether the alarm service should also vibrate
     */
    public static ScheduleResult scheduleAlarm(
        Context context,
        long triggerAtMillis,
        @Nullable String label,
        boolean vibrate,
        @Nullable String profile,
        boolean silent,
        int rampSeconds,
        @Nullable String scheduleJson
    ) {
        final Context app = appContext(context);
        final long now = System.currentTimeMillis();
        // AlarmManager accepts past times (fires immediately) but clamping keeps the persisted
        // value meaningful and avoids a zero-delay storm from test calls.
        final long triggerAt = Math.max(triggerAtMillis, now + 1000L);

        AlarmManager alarmManager = alarmManager(app);
        if (alarmManager == null) {
            Log.e(TAG, "AlarmManager unavailable, alarm not scheduled");
            return new ScheduleResult(false, false);
        }

        PendingIntent operation = buildAlarmPendingIntent(app);
        boolean exact = canScheduleExactAlarms(app);

        try {
            if (exact) {
                AlarmManager.AlarmClockInfo info = new AlarmManager.AlarmClockInfo(triggerAt, buildAlarmShowIntent(app));
                alarmManager.setAlarmClock(info, operation);
            } else {
                alarmManager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, operation);
            }
        } catch (SecurityException e) {
            // The exact-alarm grant can be revoked between the check above and this call.
            Log.w(TAG, "Exact alarm rejected, falling back to setAndAllowWhileIdle", e);
            exact = false;
            try {
                alarmManager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, operation);
            } catch (Exception fallbackError) {
                Log.e(TAG, "Unable to schedule alarm", fallbackError);
                return new ScheduleResult(false, false);
            }
        } catch (Exception e) {
            Log.e(TAG, "Unable to schedule alarm", e);
            return new ScheduleResult(false, false);
        }

        persist(app, triggerAt, label, vibrate, profile, silent, rampSeconds, scheduleJson);
        Log.i(TAG, "Alarm scheduled at " + triggerAt + " (exact=" + exact + ")");
        return new ScheduleResult(true, exact);
    }

    /**
     * Cancels the scheduled alarm and clears the persisted schedule.
     *
     * @return true when a schedule (or pending intent) existed
     */
    public static boolean cancelAlarm(Context context) {
        final Context app = appContext(context);
        final boolean hadSchedule = prefs(app).contains(KEY_ALARM_TRIGGER_AT);

        AlarmManager alarmManager = alarmManager(app);
        if (alarmManager != null) {
            try {
                // Same construction path as scheduleAlarm() so the PendingIntent record matches.
                PendingIntent operation = buildAlarmPendingIntent(app);
                alarmManager.cancel(operation);
                operation.cancel();
            } catch (Exception e) {
                Log.w(TAG, "Unable to cancel alarm PendingIntent", e);
            }
        } else {
            Log.w(TAG, "AlarmManager unavailable while cancelling");
        }

        clearStoredAlarm(app);
        // An explicit cancel also drops the repeat schedule; a delivered alarm keeps it.
        try {
            prefs(app).edit().remove(KEY_ALARM_SCHEDULE).commit();
        } catch (Exception e) {
            Log.w(TAG, "Unable to clear the repeat schedule", e);
        }
        Log.i(TAG, "Alarm cancelled (hadSchedule=" + hadSchedule + ")");
        return hadSchedule;
    }

    /** The single PendingIntent that fires the alarm broadcast. */
    public static PendingIntent buildAlarmPendingIntent(Context context) {
        final Context app = appContext(context);
        Intent intent = new Intent(app, SomnaAlarmReceiver.class);
        intent.setAction(ACTION_FIRE_ALARM);
        return PendingIntent.getBroadcast(
            app,
            ALARM_REQUEST_CODE,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
    }

    /**
     * Intent shown by the system alarm UI (status-bar alarm icon / clock app).
     *
     * <p>Deliberately carries no {@link SomnaAlarmState#EXTRA_ALARM_LAUNCH}: tapping "next alarm"
     * must not be mistaken for a ringing alarm by the React PVT gate.</p>
     */
    private static PendingIntent buildAlarmShowIntent(Context context) {
        final Context app = appContext(context);
        Intent intent = new Intent(app, MainActivity.class);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(
            app,
            ALARM_SHOW_REQUEST_CODE,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
    }

    /** Stored trigger time regardless of whether it is in the past. 0 when nothing is stored. */
    public static long getStoredTriggerAtMillis(Context context) {
        try {
            return prefs(appContext(context)).getLong(KEY_ALARM_TRIGGER_AT, 0L);
        } catch (Exception e) {
            Log.w(TAG, "Unable to read stored alarm", e);
            return 0L;
        }
    }

    /**
     * Trigger time of the currently *pending* alarm, or 0 when nothing is scheduled or the stored
     * time has already passed (a fired alarm is no longer pending).
     */
    public static long getPendingTriggerAtMillis(Context context) {
        long at = getStoredTriggerAtMillis(context);
        if (at <= 0L) {
            return 0L;
        }
        return at > System.currentTimeMillis() ? at : 0L;
    }

    /** Persisted label, never null ("" when unset). */
    public static String getStoredLabel(Context context) {
        try {
            String label = prefs(appContext(context)).getString(KEY_ALARM_LABEL, "");
            return label == null ? "" : label;
        } catch (Exception e) {
            Log.w(TAG, "Unable to read stored label", e);
            return "";
        }
    }

    /** Persisted vibrate flag; defaults to true (an alarm the user cannot miss). */
    public static boolean getStoredVibrate(Context context) {
        try {
            return prefs(appContext(context)).getBoolean(KEY_ALARM_VIBRATE, true);
        } catch (Exception e) {
            Log.w(TAG, "Unable to read stored vibrate flag", e);
            return true;
        }
    }

    /** Persisted alarm voice id; empty means "use the sound the app last chose". */
    public static String getStoredProfile(Context context) {
        try {
            String profile = prefs(appContext(context)).getString(KEY_ALARM_PROFILE, "");
            return profile == null ? "" : profile;
        } catch (Exception e) {
            Log.w(TAG, "Unable to read stored alarm profile", e);
            return "";
        }
    }

    public static boolean getStoredSilent(Context context) {
        try {
            return prefs(appContext(context)).getBoolean(KEY_ALARM_SILENT, false);
        } catch (Exception e) {
            return false;
        }
    }

    public static int getStoredRampSeconds(Context context) {
        try {
            return prefs(appContext(context)).getInt(KEY_ALARM_RAMP_SECONDS, 60);
        } catch (Exception e) {
            return 60;
        }
    }

    public static long getLastFiredAtMillis(Context context) {
        try {
            return prefs(appContext(context)).getLong(KEY_LAST_FIRED_AT, 0L);
        } catch (Exception e) {
            return 0L;
        }
    }

    public static void markFired(Context context, long dueAt) {
        try {
            SharedPreferences p = prefs(appContext(context));
            // A fresh alarm gets its full snooze allowance back; a snooze ringing again does not.
            boolean wasSnooze = Math.abs(dueAt - p.getLong(KEY_SNOOZED_UNTIL, 0L)) < 5000L;
            SharedPreferences.Editor editor = p.edit().putLong(KEY_LAST_FIRED_AT, dueAt).remove(KEY_SNOOZED_UNTIL);
            if (!wasSnooze) {
                editor.putInt(KEY_SNOOZES_LEFT, p.getInt(KEY_MAX_SNOOZES, 3));
            }
            editor.commit();
        } catch (Exception e) {
            Log.w(TAG, "Unable to record the delivered alarm", e);
        }
    }

    // ---------------------------------------------------------------------------------------------
    // snooze (used by the native ringing screen)
    // ---------------------------------------------------------------------------------------------

    public static final String KEY_SNOOZE_MINUTES = "alarm_snooze_minutes";
    public static final String KEY_MAX_SNOOZES = "alarm_max_snoozes";
    public static final String KEY_SNOOZES_LEFT = "alarm_snoozes_left";
    public static final String KEY_SNOOZED_UNTIL = "alarm_snoozed_until";

    /** Written with every schedule call from the app, so the native screen knows the rules. */
    public static void setSnoozeConfig(Context context, int minutes, int max, int left, long snoozedUntil) {
        try {
            prefs(appContext(context))
                .edit()
                .putInt(KEY_SNOOZE_MINUTES, Math.max(1, Math.min(30, minutes)))
                .putInt(KEY_MAX_SNOOZES, Math.max(0, max))
                .putInt(KEY_SNOOZES_LEFT, Math.max(0, left))
                .putLong(KEY_SNOOZED_UNTIL, snoozedUntil)
                .commit();
        } catch (Exception e) {
            Log.w(TAG, "Unable to store the snooze settings", e);
        }
    }

    public static int getSnoozeMinutes(Context context) {
        return prefs(appContext(context)).getInt(KEY_SNOOZE_MINUTES, 9);
    }

    public static int getSnoozesLeft(Context context) {
        return prefs(appContext(context)).getInt(KEY_SNOOZES_LEFT, 3);
    }

    public static long getSnoozedUntil(Context context) {
        return prefs(appContext(context)).getLong(KEY_SNOOZED_UNTIL, 0L);
    }

    /** Rings again in the stored snooze length. Returns false when no snoozes are left. */
    public static boolean snooze(Context context) {
        final Context app = appContext(context);
        try {
            final int left = getSnoozesLeft(app);
            if (left <= 0) {
                return false;
            }
            final long until = System.currentTimeMillis() + getSnoozeMinutes(app) * 60_000L;
            if (!rescheduleStored(app, until, "Snoozed alarm").scheduled) {
                return false;
            }
            prefs(app).edit().putLong(KEY_SNOOZED_UNTIL, until).putInt(KEY_SNOOZES_LEFT, left - 1).commit();
            return true;
        } catch (Exception e) {
            Log.e(TAG, "Unable to snooze", e);
            return false;
        }
    }

    /** Re-registers an alarm at {@code triggerAt} with the sound/vibration options already stored. */
    public static ScheduleResult rescheduleStored(Context context, long triggerAt, @Nullable String label) {
        return scheduleAlarm(
            context,
            triggerAt,
            label,
            getStoredVibrate(context),
            getStoredProfile(context),
            getStoredSilent(context),
            getStoredRampSeconds(context),
            null
        );
    }

    /**
     * Schedules the earliest upcoming occurrence of the stored repeat schedule. This is what keeps
     * a repeating alarm alive when it is dismissed from the notification (or auto-stops) and the
     * WebView never runs.
     *
     * @return false when there is no repeat schedule or nothing could be scheduled
     */
    public static boolean scheduleNextRecurring(Context context) {
        final Context app = appContext(context);
        long bestAt = 0L;
        String bestLabel = "";
        try {
            JSONArray entries = new JSONArray(prefs(app).getString(KEY_ALARM_SCHEDULE, "[]"));
            // Same rule as computeNextDeadline() in sleepMath.ts: at least a minute away, so the
            // alarm that just fired is never picked again.
            final long earliest = System.currentTimeMillis() + 60_000L;
            for (int i = 0; i < entries.length(); i++) {
                JSONObject entry = entries.getJSONObject(i);
                String time24 = entry.getString("time24");
                String[] parts = time24.split(":");
                int hour = Integer.parseInt(parts[0]);
                int minute = Integer.parseInt(parts[1]);
                JSONArray days = entry.optJSONArray("weekdays");
                for (int offset = 0; offset <= 7; offset++) {
                    Calendar candidate = Calendar.getInstance();
                    candidate.add(Calendar.DAY_OF_YEAR, offset);
                    candidate.set(Calendar.HOUR_OF_DAY, hour);
                    candidate.set(Calendar.MINUTE, minute);
                    candidate.set(Calendar.SECOND, 0);
                    candidate.set(Calendar.MILLISECOND, 0);
                    long at = candidate.getTimeInMillis();
                    if (at < earliest || !allowsDay(days, candidate.get(Calendar.DAY_OF_WEEK) - 1)) {
                        continue;
                    }
                    if (bestAt == 0L || at < bestAt) {
                        bestAt = at;
                        bestLabel = entry.optString("label", "Alarm") + " \u00b7 " + time24;
                    }
                    break;
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "Unable to read the repeat schedule", e);
        }
        if (bestAt == 0L) {
            return false;
        }
        return rescheduleStored(app, bestAt, bestLabel).scheduled;
    }

    /** Empty or missing weekday list means every day. */
    private static boolean allowsDay(@Nullable JSONArray days, int weekday) {
        if (days == null || days.length() == 0) {
            return true;
        }
        for (int i = 0; i < days.length(); i++) {
            if (days.optInt(i, -1) == weekday) {
                return true;
            }
        }
        return false;
    }

    /**
     * Removes the pending trigger (used when the alarm fires and when it is cancelled). The sound
     * options and repeat schedule are kept so the next occurrence can be scheduled from them.
     */
    public static void clearStoredAlarm(Context context) {
        try {
            prefs(appContext(context))
                .edit()
                .remove(KEY_ALARM_TRIGGER_AT)
                .remove(KEY_ALARM_LABEL)
                .commit();
        } catch (Exception e) {
            Log.w(TAG, "Unable to clear stored alarm", e);
        }
    }

    // ---------------------------------------------------------------------------------------------
    // internals
    // ---------------------------------------------------------------------------------------------

    private static void persist(
        Context app,
        long triggerAtMillis,
        @Nullable String label,
        boolean vibrate,
        @Nullable String profile,
        boolean silent,
        int rampSeconds,
        @Nullable String scheduleJson
    ) {
        // commit() (not apply()) on purpose: the alarm must survive the process being killed right
        // after scheduling, and the write is a few bytes.
        try {
            SharedPreferences.Editor editor = prefs(app)
                .edit()
                .putLong(KEY_ALARM_TRIGGER_AT, triggerAtMillis)
                .putString(KEY_ALARM_LABEL, label == null ? "" : label)
                .putBoolean(KEY_ALARM_VIBRATE, vibrate)
                .putString(KEY_ALARM_PROFILE, profile == null ? "" : profile)
                .putBoolean(KEY_ALARM_SILENT, silent)
                .putInt(KEY_ALARM_RAMP_SECONDS, rampSeconds);
            if (scheduleJson != null) {
                editor.putString(KEY_ALARM_SCHEDULE, scheduleJson);
            }
            editor.commit();
        } catch (Exception e) {
            Log.w(TAG, "Unable to persist alarm schedule", e);
        }
    }

    private static SharedPreferences prefs(Context app) {
        return app.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    @Nullable
    private static AlarmManager alarmManager(Context context) {
        try {
            return (AlarmManager) appContext(context).getSystemService(Context.ALARM_SERVICE);
        } catch (Exception e) {
            Log.w(TAG, "AlarmManager lookup failed", e);
            return null;
        }
    }

    /** Never returns null; falls back to the given context if it has no application context. */
    private static Context appContext(Context context) {
        Context app = context.getApplicationContext();
        return app != null ? app : context;
    }
}
