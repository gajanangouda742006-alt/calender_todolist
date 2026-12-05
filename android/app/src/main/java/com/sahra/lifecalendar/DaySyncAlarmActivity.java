package com.sahra.lifecalendar;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.view.WindowManager;
import android.content.BroadcastReceiver;
import android.content.IntentFilter;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.core.content.ContextCompat;

public class DaySyncAlarmActivity extends Activity {
    private long alarmId;
    private String occurrenceId;
    private String label;
    private String time;
    private String sessionId;
    private long focusDurationSeconds;
    private boolean focusTimer;
    private BroadcastReceiver stoppedReceiver;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        applyLockScreenFlags();
        showAlarm(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        showAlarm(intent);
    }

    @Override
    protected void onStart() {
        super.onStart();
        IntentFilter filter = new IntentFilter(DaySyncAlarmService.ACTION_STOPPED);
        filter.addAction(DaySyncAlarmService.ACTION_FOCUS_REPEATED);
        filter.addAction(DaySyncAlarmService.ACTION_FOCUS_REPEAT_FAILED);
        stoppedReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(android.content.Context context, Intent intent) {
                if (DaySyncAlarmService.ACTION_FOCUS_REPEATED.equals(intent.getAction())) {
                    finish();
                    return;
                }
                if (DaySyncAlarmService.ACTION_FOCUS_REPEAT_FAILED.equals(intent.getAction())) {
                    android.widget.Toast.makeText(DaySyncAlarmActivity.this,
                        "Could not repeat the Focus Timer.", android.widget.Toast.LENGTH_LONG).show();
                    return;
                }
                String stoppedOccurrence = intent.getStringExtra(DaySyncAlarmScheduler.EXTRA_OCCURRENCE_ID);
                if (occurrenceId != null && occurrenceId.equals(stoppedOccurrence)) finish();
            }
        };
        ContextCompat.registerReceiver(this, stoppedReceiver, filter,
            ContextCompat.RECEIVER_NOT_EXPORTED);
    }

    @Override
    protected void onStop() {
        if (stoppedReceiver != null) {
            try { unregisterReceiver(stoppedReceiver); }
            catch (IllegalArgumentException ignored) {}
            stoppedReceiver = null;
        }
        super.onStop();
    }

    private void applyLockScreenFlags() {
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
            | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
            | WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true);
            setTurnScreenOn(true);
        }
    }

    private void showAlarm(Intent intent) {
        alarmId = intent.getLongExtra(DaySyncAlarmScheduler.EXTRA_ID, -1L);
        occurrenceId = intent.getStringExtra(DaySyncAlarmScheduler.EXTRA_OCCURRENCE_ID);
        focusTimer = intent.getBooleanExtra(DaySyncAlarmScheduler.EXTRA_FOCUS_TIMER, false);
        sessionId = intent.getStringExtra(DaySyncAlarmScheduler.EXTRA_FOCUS_SESSION_ID);
        focusDurationSeconds = intent.getLongExtra(
            DaySyncAlarmScheduler.EXTRA_FOCUS_DURATION_SECONDS,
            DaySyncAlarmRingPolicy.DEFAULT_FOCUS_DURATION_SECONDS);
        label = intent.getStringExtra(DaySyncAlarmScheduler.EXTRA_LABEL);
        time = intent.getStringExtra(DaySyncAlarmScheduler.EXTRA_TIME);

        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        layout.setGravity(Gravity.CENTER);
        layout.setPadding(32, 32, 32, 32);
        layout.setBackgroundColor(Color.rgb(7, 17, 38));

        TextView brand = text(focusTimer ? "DAYSYNC FOCUS" : "DAYSYNC ALARM",
            18, Color.rgb(131, 175, 255));
        brand.setLetterSpacing(0.12f);
        layout.addView(brand);
        TextView alarmTime = text(focusTimer ? "SESSION COMPLETE"
            : time == null || time.isEmpty() ? "Alarm" : time, focusTimer ? 28 : 54, Color.WHITE);
        alarmTime.setPadding(0, 24, 0, 8);
        layout.addView(alarmTime);
        TextView alarmLabel = text(label == null || label.isEmpty() ? "Alarm" : label, 24, Color.WHITE);
        alarmLabel.setPadding(0, 0, 0, 38);
        layout.addView(alarmLabel);

        Button stop = new Button(this);
        stop.setText("Stop");
        stop.setTextSize(22);
        stop.setMinHeight(dp(76));
        stop.setOnClickListener(view -> finishAlarm(false));
        layout.addView(stop, new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));

        if (focusTimer) {
            Button repeat = new Button(this);
            repeat.setText("Repeat");
            repeat.setTextSize(20);
            repeat.setMinHeight(dp(76));
            repeat.setOnClickListener(view -> repeatFocusTimer());
            LinearLayout.LayoutParams repeatParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            repeatParams.topMargin = 12;
            layout.addView(repeat, repeatParams);
        } else {
            Button snooze = new Button(this);
            snooze.setText("Snooze 1 minute");
            snooze.setTextSize(20);
            snooze.setMinHeight(dp(76));
            snooze.setOnClickListener(view -> finishAlarm(true));
            LinearLayout.LayoutParams snoozeParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            snoozeParams.topMargin = 12;
            layout.addView(snooze, snoozeParams);
        }
        setContentView(layout);
    }

    private TextView text(String value, int size, int color) {
        TextView view = new TextView(this);
        view.setText(value);
        view.setTextSize(size);
        view.setTextColor(color);
        view.setGravity(Gravity.CENTER);
        return view;
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private void finishAlarm(boolean snooze) {
        if (focusTimer && occurrenceId != null) {
            DaySyncAlarmService.stopFocusTimer(this, occurrenceId);
            return;
        }
        if (alarmId >= 0L && occurrenceId != null) {
            if (snooze) DaySyncAlarmService.snooze(this, alarmId, occurrenceId, false);
            else DaySyncAlarmService.stop(this, alarmId, occurrenceId);
        }
    }

    private void repeatFocusTimer() {
        try {
            DaySyncAlarmService.repeatFocusTimer(this, sessionId, occurrenceId,
                label == null ? "Focus session" : label, focusDurationSeconds);
        } catch (RuntimeException error) {
            android.widget.Toast.makeText(this, "Could not repeat the Focus Timer.",
                android.widget.Toast.LENGTH_LONG).show();
        }
    }
}
