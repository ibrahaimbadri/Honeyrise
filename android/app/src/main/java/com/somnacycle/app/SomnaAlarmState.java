package com.somnacycle.app;

import android.os.SystemClock;

/**
 * Process-local holder for the "an alarm just fired, the UI should know about it" state.
 *
 * <p>This intentionally lives in memory only: a pending launch is only meaningful while the
 * process that received the alarm broadcast is still alive. The *schedule* itself is persisted
 * in SharedPreferences by {@link SomnaAlarmScheduler} so it survives reboots.</p>
 *
 * <p>Written by {@link SomnaAlarmReceiver} (and {@link MainActivity} when it is launched by the
 * alarm), read + cleared by {@code SomnaNativeBridgePlugin.consumePendingAlarmLaunch()}.</p>
 */
public final class SomnaAlarmState {

    /** Boolean extra set on MainActivity launches that originate from a ringing alarm. */
    public static final String EXTRA_ALARM_LAUNCH = "somna_alarm_launch";

    /** Long extra carrying the epoch-millis time the alarm was due. */
    public static final String EXTRA_ALARM_AT = "somna_alarm_at";

    /** Action used when MainActivity is started from the alarm receiver. */
    public static final String ACTION_ALARM_LAUNCH = "com.somnacycle.app.ACTION_ALARM_LAUNCH";

    private static final Object LOCK = new Object();

    private static volatile boolean pendingLaunch = false;
    private static volatile long pendingLaunchAt = 0L;
    private static volatile long pendingLaunchElapsed = 0L;

    private SomnaAlarmState() {
        // no instances
    }

    /**
     * Records that an alarm fired and the UI has not consumed that fact yet.
     *
     * @param epochMillis wall-clock time the alarm was due (0 or negative means "now")
     */
    public static void markPendingLaunch(long epochMillis) {
        synchronized (LOCK) {
            pendingLaunch = true;
            pendingLaunchAt = epochMillis > 0L ? epochMillis : System.currentTimeMillis();
            pendingLaunchElapsed = SystemClock.elapsedRealtime();
        }
    }

    /** True while an unconsumed alarm launch is pending. */
    public static boolean hasPendingLaunch() {
        return pendingLaunch;
    }

    /** Epoch millis of the pending launch, or 0 when nothing is pending. Does not clear. */
    public static long peekPendingLaunchAt() {
        return pendingLaunch ? pendingLaunchAt : 0L;
    }

    /** Monotonic timestamp of the pending launch, or 0 when nothing is pending. Does not clear. */
    public static long peekPendingLaunchElapsed() {
        return pendingLaunch ? pendingLaunchElapsed : 0L;
    }

    /**
     * Returns the epoch-millis time of the pending launch and clears the flag.
     *
     * @return 0 when nothing was pending
     */
    public static long consumePendingLaunchAt() {
        synchronized (LOCK) {
            if (!pendingLaunch) {
                return 0L;
            }
            long at = pendingLaunchAt;
            pendingLaunch = false;
            pendingLaunchAt = 0L;
            pendingLaunchElapsed = 0L;
            return at;
        }
    }

    /** Drops the pending launch without reporting it (alarm dismissed before the UI asked). */
    public static void clearPendingLaunch() {
        synchronized (LOCK) {
            pendingLaunch = false;
            pendingLaunchAt = 0L;
            pendingLaunchElapsed = 0L;
        }
    }
}
