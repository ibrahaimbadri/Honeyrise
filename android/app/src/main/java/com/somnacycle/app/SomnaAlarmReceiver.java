package com.somnacycle.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.util.Log;
import androidx.core.content.ContextCompat;

/**
 * Entry point for everything the OS wakes us up for:
 *
 * <ul>
 *   <li>{@link SomnaAlarmScheduler#ACTION_FIRE_ALARM} – the wake alarm fired. Mark a pending launch,
 *       start {@link SomnaAlarmService} and bring {@link MainActivity} to the front so the React
 *       PVT gate can dismiss it.</li>
 *   <li>{@code BOOT_COMPLETED} / {@code MY_PACKAGE_REPLACED} – restore the persisted alarm (or fire
 *       it right away when its time passed while the device was off).</li>
 *   <li>{@link SomnaNotificationHelper#ACTION_SHOW_NOTIFICATION} – a one-shot scheduled
 *       notification.</li>
 * </ul>
 *
 * <p>Declared with {@code android:exported="false"} in the manifest: the alarm is sent as an
 * explicit broadcast to our own component, and system broadcasts (BOOT_COMPLETED etc.) are still
 * delivered to non-exported receivers.</p>
 */
public class SomnaAlarmReceiver extends BroadcastReceiver {

    private static final String TAG = "SomnaAlarmReceiver";

    /** Treat an alarm "up to 1s in the past" as still schedulable instead of firing at boot. */
    private static final long BOOT_SCHEDULE_SLACK_MILLIS = 1000L;

    /** Matches CATCH_UP_LIMIT_MINUTES in alarmService.ts: later than this, skip instead of ringing. */
    private static final long MAX_LATE_RING_MILLIS = 90L * 60L * 1000L;

    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null) {
            Log.w(TAG, "Ignoring broadcast with null context/intent");
            return;
        }
        final Context app = appContext(context);
        final String action = intent.getAction();
        if (action == null) {
            Log.w(TAG, "Ignoring broadcast without action");
            return;
        }

        if (Intent.ACTION_BOOT_COMPLETED.equals(action) || Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) {
            restoreAfterBoot(app, action);
        } else if (SomnaAlarmScheduler.ACTION_FIRE_ALARM.equals(action)) {
            fireAlarm(app);
        } else if (SomnaNotificationHelper.ACTION_SHOW_NOTIFICATION.equals(action)) {
            showScheduledNotification(app, intent);
        } else {
            Log.w(TAG, "Unhandled broadcast action: " + action);
        }
    }

    // ---------------------------------------------------------------------------------------------
    // alarm delivery
    // ---------------------------------------------------------------------------------------------

    /** The alarm is due now: ring + surface the UI. */
    private void fireAlarm(Context app) {
        final long now = System.currentTimeMillis();
        long dueAt = SomnaAlarmScheduler.getStoredTriggerAtMillis(app);
        if (dueAt <= 0L) {
            dueAt = now;
        }
        final String label = SomnaAlarmScheduler.getStoredLabel(app);
        final boolean vibrate = SomnaAlarmScheduler.getStoredVibrate(app);

        // 1. Let the plugin layer know an alarm is being delivered.
        SomnaAlarmState.markPendingLaunch(dueAt);

        // 2. Start the ringing foreground service. Config travels as extras so the service does not
        //    have to race against the schedule being cleared below.
        Intent serviceIntent = new Intent(app, SomnaAlarmService.class);
        serviceIntent.setAction(SomnaAlarmService.ACTION_START_ALARM);
        serviceIntent.putExtra(SomnaAlarmService.EXTRA_LABEL, label);
        serviceIntent.putExtra(SomnaAlarmService.EXTRA_VIBRATE, vibrate);
        serviceIntent.putExtra(SomnaAlarmService.EXTRA_PROFILE, SomnaAlarmScheduler.getStoredProfile(app));
        serviceIntent.putExtra(SomnaAlarmService.EXTRA_SILENT, SomnaAlarmScheduler.getStoredSilent(app));
        serviceIntent.putExtra(SomnaAlarmService.EXTRA_RAMP_SECONDS, SomnaAlarmScheduler.getStoredRampSeconds(app));
        serviceIntent.putExtra(SomnaAlarmService.EXTRA_TRIGGER_AT, dueAt);

        boolean serviceStarted = false;
        try {
            ContextCompat.startForegroundService(app, serviceIntent);
            serviceStarted = true;
        } catch (Exception e) {
            Log.e(TAG, "startForegroundService() failed, retrying with startService()", e);
            try {
                app.startService(serviceIntent);
                serviceStarted = true;
            } catch (Exception legacyError) {
                Log.e(TAG, "startService() also failed; the alarm may be silent", legacyError);
            }
        }
        if (!serviceStarted) {
            Log.e(TAG, "Unable to start SomnaAlarmService for alarm due at " + dueAt);
        }

        // 3. The schedule has been delivered – clear it so a later boot does not re-fire it.
        //    Then register the next occurrence here, natively: the user may dismiss from the
        //    notification and never open the app, and a repeating alarm must still repeat.
        SomnaAlarmScheduler.markFired(app, dueAt);
        if (!SomnaAlarmScheduler.scheduleNextRecurring(app)) {
            SomnaAlarmScheduler.clearStoredAlarm(app);
        }

        // 4. Bring the UI up (React PVT gate is the dismiss surface). Android 10+ may block
        //    background activity starts; the service's full-screen-intent notification covers that.
        Intent launchIntent = new Intent(app, SomnaRingActivity.class);
        launchIntent.putExtra(SomnaAlarmService.EXTRA_LABEL, label);
        launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        try {
            app.startActivity(launchIntent);
        } catch (Exception e) {
            Log.w(TAG, "Background activity launch blocked; relying on the full-screen intent", e);
        }
    }

    // ---------------------------------------------------------------------------------------------
    // boot / update restore
    // ---------------------------------------------------------------------------------------------

    private void restoreAfterBoot(Context app, String action) {
        SomnaNotificationHelper.restoreAll(app);
        final long storedAt = SomnaAlarmScheduler.getStoredTriggerAtMillis(app);
        if (storedAt <= 0L) {
            Log.i(TAG, "Nothing to restore after " + action);
            return;
        }
        final long now = System.currentTimeMillis();

        if (storedAt > now + BOOT_SCHEDULE_SLACK_MILLIS) {
            SomnaAlarmScheduler.ScheduleResult result = SomnaAlarmScheduler.rescheduleStored(
                app,
                storedAt,
                SomnaAlarmScheduler.getStoredLabel(app)
            );
            Log.i(TAG, "Restored alarm after " + action + " scheduled=" + result.scheduled + " exact=" + result.exact);
        } else if (now - storedAt <= MAX_LATE_RING_MILLIS) {
            // The device was off when the alarm was due - ring immediately instead of silently
            // skipping the wake-up.
            Log.i(TAG, "Alarm due at " + storedAt + " passed while powered off; firing now");
            fireAlarm(app);
        } else if (!SomnaAlarmScheduler.scheduleNextRecurring(app)) {
            // Hours late: ringing now would be worse than skipping. Just move on to the next one.
            SomnaAlarmScheduler.clearStoredAlarm(app);
        }
    }

    // ---------------------------------------------------------------------------------------------
    // scheduled notification
    // ---------------------------------------------------------------------------------------------

    private void showScheduledNotification(Context app, Intent intent) {
        final int id = intent.getIntExtra(SomnaNotificationHelper.EXTRA_NOTIFICATION_ID, 0);
        final String title = intent.getStringExtra(SomnaNotificationHelper.EXTRA_NOTIFICATION_TITLE);
        final String body = intent.getStringExtra(SomnaNotificationHelper.EXTRA_NOTIFICATION_BODY);
        final String days = intent.getStringExtra(SomnaNotificationHelper.EXTRA_NOTIFICATION_DAYS);
        if (SomnaNotificationHelper.allowsToday(days)) {
            SomnaNotificationHelper.show(app, id, title, body);
        }

        // Every scheduled notification is a daily reminder (wind-down, morning light). Re-register
        // it from its planned time, otherwise it fires once and then waits for the app to be opened.
        long at = intent.getLongExtra(SomnaNotificationHelper.EXTRA_NOTIFICATION_AT, 0L);
        long next = (at > 0L ? at : System.currentTimeMillis()) + 24L * 60L * 60L * 1000L;
        SomnaNotificationHelper.schedule(app, id, title, body, next, days);
    }

    private static Context appContext(Context context) {
        Context app = context.getApplicationContext();
        return app != null ? app : context;
    }
}
