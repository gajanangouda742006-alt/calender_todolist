package com.sahra.lifecalendar;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.util.Log;

import java.util.UUID;

public class DaySyncAlarmReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent.getBooleanExtra(DaySyncAlarmScheduler.EXTRA_FOCUS_TIMER, false)) {
            String occurrenceId = intent.getStringExtra(DaySyncAlarmScheduler.EXTRA_OCCURRENCE_ID);
            android.util.Log.i("DaySyncAlarm", "Focus Timer completion alarm received.");
            org.json.JSONObject timer = DaySyncAlarmScheduler.consumeFocusTimer(context, occurrenceId);
            if (timer == null) return;
            try {
                DaySyncAlarmService.startFocusTimer(context,
                    timer.optString("sessionId", ""),
                    timer.optString("occurrenceId", ""),
                    timer.optString("label", "Focus session"),
                    timer.optLong("durationSeconds",
                        DaySyncAlarmRingPolicy.DEFAULT_FOCUS_DURATION_SECONDS));
            } catch (RuntimeException error) {
                android.util.Log.e("DaySyncAlarm", "Could not start Focus Timer completion service.", error);
            }
            return;
        }

        long id = intent.getLongExtra(DaySyncAlarmScheduler.EXTRA_ID, -1L);
        if (id < 0) return;

        String label = intent.getStringExtra(DaySyncAlarmScheduler.EXTRA_LABEL);
        String time = intent.getStringExtra(DaySyncAlarmScheduler.EXTRA_TIME);
        boolean daily = intent.getBooleanExtra(DaySyncAlarmScheduler.EXTRA_DAILY, false);
        boolean snoozed = intent.getBooleanExtra(DaySyncAlarmScheduler.EXTRA_SNOOZED, false);
        String occurrenceId = intent.getStringExtra(DaySyncAlarmScheduler.EXTRA_OCCURRENCE_ID);
        if (occurrenceId == null || occurrenceId.isEmpty()) occurrenceId = UUID.randomUUID().toString();
        if (DaySyncAlarmScheduler.isDismissed(context, occurrenceId)) {
            if (snoozed) DaySyncAlarmScheduler.removeSnooze(context, id, occurrenceId);
            return;
        }

        if (!snoozed && daily) {
            try {
                DaySyncAlarmScheduler.scheduleNextDaily(context, id, label, time);
            } catch (SecurityException error) {
                Log.e("DaySyncAlarm", "Exact-alarm access was revoked; the repeating alarm could not be rescheduled.", error);
            }
        } else if (!snoozed) {
            DaySyncAlarmScheduler.markTriggered(context, id);
            DaySyncAlarmScheduler.removeRecord(context, id);
        } else {
            DaySyncAlarmScheduler.removeSnooze(context, id, occurrenceId);
        }

        Intent service = new Intent(context, DaySyncAlarmService.class)
            .setAction(DaySyncAlarmService.ACTION_START)
            .putExtra(DaySyncAlarmScheduler.EXTRA_ID, id)
            .putExtra(DaySyncAlarmScheduler.EXTRA_LABEL, label)
            .putExtra(DaySyncAlarmScheduler.EXTRA_TIME, time)
            .putExtra(DaySyncAlarmScheduler.EXTRA_DAILY, daily)
            .putExtra(DaySyncAlarmScheduler.EXTRA_SNOOZED, snoozed)
            .putExtra(DaySyncAlarmScheduler.EXTRA_RING_DURATION_MS,
                intent.getLongExtra(DaySyncAlarmScheduler.EXTRA_RING_DURATION_MS,
                    DaySyncAlarmService.MAX_RING_DURATION_MS))
            .putExtra(DaySyncAlarmScheduler.EXTRA_OCCURRENCE_ID, occurrenceId);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            context.startForegroundService(service);
        } else {
            context.startService(service);
        }
    }
}
