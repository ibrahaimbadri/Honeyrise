package com.somnacycle.app;

import android.app.Activity;
import android.app.KeyguardManager;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextClock;
import android.widget.TextView;

/**
 * The ringing screen. Plain Android views, no WebView: it must appear instantly over the lock
 * screen even when the app's web layer has been frozen all night.
 *
 * <p>Snooze re-schedules natively. "I'm up" silences the alarm and opens the app on the morning
 * check-in.</p>
 */
public class SomnaRingActivity extends Activity {

    private final Handler handler = new Handler(Looper.getMainLooper());

    /** Close by ourselves when the alarm stops some other way (auto-stop, notification). */
    private final Runnable watchRinging = new Runnable() {
        @Override
        public void run() {
            if (!SomnaAlarmService.isRinging()) {
                finish();
                return;
            }
            handler.postDelayed(this, 2000);
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        showOverLockScreen();

        final float dp = getResources().getDisplayMetrics().density;
        final int pad = (int) (28 * dp);

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER_HORIZONTAL);
        root.setBackgroundColor(Color.parseColor("#070605"));
        root.setPadding(pad, pad * 3, pad, pad * 2);

        TextClock clock = new TextClock(this);
        clock.setTextColor(Color.parseColor("#E0893F"));
        clock.setTextSize(72);
        clock.setTypeface(Typeface.create("sans-serif-light", Typeface.NORMAL));
        clock.setGravity(Gravity.CENTER);
        root.addView(clock, wrap());

        TextView label = new TextView(this);
        String text = getIntent() == null ? null : getIntent().getStringExtra(SomnaAlarmService.EXTRA_LABEL);
        label.setText(text == null || text.trim().isEmpty() ? "Time to wake up" : text.trim());
        label.setTextColor(Color.parseColor("#A69680"));
        label.setTextSize(16);
        label.setGravity(Gravity.CENTER);
        root.addView(label, wrap());

        View spacer = new View(this);
        root.addView(spacer, new LinearLayout.LayoutParams(1, 0, 1f));

        final int snoozesLeft = SomnaAlarmScheduler.getSnoozesLeft(this);
        if (snoozesLeft > 0) {
            Button snooze = button(
                "Snooze " + SomnaAlarmScheduler.getSnoozeMinutes(this) + " min",
                "#161310",
                "#A69680",
                dp
            );
            snooze.setOnClickListener(v -> {
                sendToService(SomnaAlarmService.ACTION_SNOOZE);
                finish();
            });
            root.addView(snooze, row(dp, 0));
        }

        Button up = button("I'm up", "#E0893F", "#070605", dp);
        up.setOnClickListener(v -> {
            sendToService(SomnaAlarmService.ACTION_SILENCE);
            Intent app = new Intent(this, MainActivity.class);
            app.setAction(SomnaAlarmState.ACTION_ALARM_LAUNCH);
            app.putExtra(SomnaAlarmState.EXTRA_ALARM_LAUNCH, true);
            app.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            startActivity(app);
            finish();
        });
        root.addView(up, row(dp, (int) (12 * dp)));

        setContentView(root);
    }

    @Override
    protected void onResume() {
        super.onResume();
        handler.removeCallbacks(watchRinging);
        handler.postDelayed(watchRinging, 2000);
    }

    @Override
    protected void onPause() {
        handler.removeCallbacks(watchRinging);
        super.onPause();
    }

    /** Back must not silently hide a ringing alarm; the two buttons are the only ways out. */
    @Override
    public void onBackPressed() {}

    private void sendToService(String action) {
        Intent intent = new Intent(this, SomnaAlarmService.class);
        intent.setAction(action);
        try {
            startService(intent);
        } catch (Exception e) {
            android.util.Log.e("SomnaRingActivity", "Unable to reach the alarm service", e);
        }
    }

    private void showOverLockScreen() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true);
            setTurnScreenOn(true);
            KeyguardManager keyguard = (KeyguardManager) getSystemService(Context.KEYGUARD_SERVICE);
            if (keyguard != null) {
                keyguard.requestDismissKeyguard(this, null);
            }
        } else {
            getWindow().addFlags(
                WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED
                    | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
                    | WindowManager.LayoutParams.FLAG_DISMISS_KEYGUARD
            );
        }
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    }

    private Button button(String text, String background, String foreground, float dp) {
        Button button = new Button(this);
        button.setText(text);
        button.setAllCaps(false);
        button.setTextSize(18);
        button.setTextColor(Color.parseColor(foreground));
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(Color.parseColor(background));
        shape.setCornerRadius(18 * dp);
        shape.setStroke((int) dp, Color.parseColor("#26211C"));
        button.setBackground(shape);
        button.setStateListAnimator(null);
        return button;
    }

    private LinearLayout.LayoutParams wrap() {
        return new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        );
    }

    private LinearLayout.LayoutParams row(float dp, int topMargin) {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            (int) (64 * dp)
        );
        params.topMargin = topMargin;
        return params;
    }
}
