package com.somnacycle.app;

import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;
import com.getcapacitor.BridgeActivity;

/**
 * Capacitor host activity.
 *
 * <p>Besides registering the native bridge it is also the alarm UI entry point: when the alarm
 * receiver (or the alarm service's full-screen intent) launches it with
 * {@code somna_alarm_launch=true}, that fact is recorded in {@link SomnaAlarmState} so
 * {@code consumePendingAlarmLaunch()} can hand it to the React PVT gate.</p>
 *
 * <p>There is deliberately no separate ringing activity – the React gate is the dismiss UI.</p>
 */
public class MainActivity extends BridgeActivity {

    private static final String TAG = "SomnaMainActivity";

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Must run before super.onCreate() so the bridge registers the plugins.
        registerPlugin(SomnaNativeBridgePlugin.class);
        registerPlugin(SomnaHealthConnectPlugin.class);
        super.onCreate(savedInstanceState);

        // BridgeActivity.load() already forwards getIntent() to onNewIntent(), so the cold-start
        // alarm case is normally handled there. This is the belt-and-braces path (and it is a
        // no-op because onNewIntent() consumes the extra).
        handleAlarmIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (intent != null) {
            setIntent(intent);
        }
        handleAlarmIntent(intent);
    }

    /**
     * Records an alarm launch for the plugin layer and makes sure the activity can actually be seen
     * over the keyguard (the alarm must be impossible to miss).
     */
    private void handleAlarmIntent(Intent intent) {
        if (intent == null || !intent.getBooleanExtra(SomnaAlarmState.EXTRA_ALARM_LAUNCH, false)) {
            return;
        }

        long at = intent.getLongExtra(SomnaAlarmState.EXTRA_ALARM_AT, 0L);
        if (at <= 0L) {
            at = System.currentTimeMillis();
        }
        SomnaAlarmState.markPendingLaunch(at);

        try {
            // setShowWhenLocked/setTurnScreenOn are API 27+; below that the full-screen intent
            // still brings the activity forward.
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
                setShowWhenLocked(true);
                setTurnScreenOn(true);
            }
        } catch (Exception e) {
            Log.w(TAG, "Unable to show the alarm UI over the keyguard", e);
        }

        // Consume the extra so an activity re-creation cannot re-mark the same launch.
        intent.removeExtra(SomnaAlarmState.EXTRA_ALARM_LAUNCH);
        Log.i(TAG, "Alarm launch detected at " + at);
    }
}
