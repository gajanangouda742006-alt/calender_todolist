package com.sahra.lifecalendar;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.app.NotificationManager;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

import java.util.HashSet;
import java.util.Map;
import java.util.Set;

@CapacitorPlugin(name = "DaySyncAlarm")
public class DaySyncAlarmPlugin extends Plugin {
    private BroadcastReceiver alarmReceiver;

    @Override
    public void load() {
        IntentFilter filter = new IntentFilter(DaySyncAlarmService.ACTION_TRIGGERED);
        filter.addAction(DaySyncAlarmService.ACTION_STOPPED);
        filter.addAction(DaySyncAlarmService.ACTION_FOCUS_REPEATED);
        filter.addAction(DaySyncAlarmService.ACTION_FOCUS_REPEAT_FAILED);
        alarmReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                JSObject event = new JSObject();
                if (DaySyncAlarmService.ACTION_FOCUS_REPEAT_FAILED.equals(intent.getAction())) {
                    event.put("message", intent.getStringExtra("daysync_focus_error"));
                    notifyListeners("focusTimerRepeatFailed", event);
                    return;
                }
                if (DaySyncAlarmService.ACTION_FOCUS_REPEATED.equals(intent.getAction())) {
                    event.put("sessionId", intent.getStringExtra(DaySyncAlarmScheduler.EXTRA_FOCUS_SESSION_ID));
                    event.put("durationSeconds", intent.getLongExtra(
                        DaySyncAlarmScheduler.EXTRA_FOCUS_DURATION_SECONDS,
                        DaySyncAlarmRingPolicy.DEFAULT_FOCUS_DURATION_SECONDS));
                    event.put("occurrenceId", intent.getStringExtra(DaySyncAlarmScheduler.EXTRA_OCCURRENCE_ID));
                    event.put("label", intent.getStringExtra(DaySyncAlarmScheduler.EXTRA_LABEL));
                    event.put("triggerAt", intent.getLongExtra("daysync_focus_trigger_at", 0L));
                    notifyListeners("focusTimerRepeated", event);
                    return;
                }
                event.put("id", intent.getLongExtra(DaySyncAlarmScheduler.EXTRA_ID, -1L));
                event.put("occurrenceId", intent.getStringExtra(DaySyncAlarmScheduler.EXTRA_OCCURRENCE_ID));
                boolean focusTimer = intent.getBooleanExtra(DaySyncAlarmScheduler.EXTRA_FOCUS_TIMER, false);
                event.put("sessionId", intent.getStringExtra(DaySyncAlarmScheduler.EXTRA_FOCUS_SESSION_ID));
                event.put("durationSeconds", intent.getLongExtra(
                    DaySyncAlarmScheduler.EXTRA_FOCUS_DURATION_SECONDS,
                    DaySyncAlarmRingPolicy.DEFAULT_FOCUS_DURATION_SECONDS));
                if (DaySyncAlarmService.ACTION_STOPPED.equals(intent.getAction())) {
                    event.put("state", intent.getStringExtra("daysync_alarm_state"));
                    notifyListeners(focusTimer ? "focusAlarmStopped" : "alarmStopped", event);
                    return;
                }
                event.put("label", intent.getStringExtra(DaySyncAlarmScheduler.EXTRA_LABEL));
                event.put("time", intent.getStringExtra(DaySyncAlarmScheduler.EXTRA_TIME));
                event.put("daily", intent.getBooleanExtra(DaySyncAlarmScheduler.EXTRA_DAILY, false));
                event.put("snoozed", intent.getBooleanExtra(DaySyncAlarmScheduler.EXTRA_SNOOZED, false));
                notifyListeners(focusTimer ? "focusAlarmTriggered" : "alarmTriggered", event);
            }
        };
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            ContextCompat.registerReceiver(getContext(), alarmReceiver, filter,
                ContextCompat.RECEIVER_NOT_EXPORTED);
        } else {
            getContext().registerReceiver(alarmReceiver, filter);
        }
    }

    @PluginMethod
    public void scheduleAlarm(PluginCall call) {
        if (!requireExactAlarmAccess(call)) return;
        try {
            DaySyncAlarmScheduler.schedule(getContext(), new JSONObject(call.getObject("alarm").toString()));
            call.resolve();
        } catch (Exception error) {
            call.reject("Unable to schedule the DaySync alarm", error);
        }
    }

    @PluginMethod
    public void syncAlarms(PluginCall call) {
        if (!requireExactAlarmAccess(call)) return;
        JSArray alarms = call.getArray("alarms");
        if (alarms == null) {
            call.reject("Alarm list is required");
            return;
        }
        Set<Long> retainedIds = new HashSet<>();
        try {
            for (int index = 0; index < alarms.length(); index++) {
                JSONObject alarm = alarms.getJSONObject(index);
                long id = Long.parseLong(alarm.getString("id"));
                if (!DaySyncAlarmScheduler.wasTriggered(getContext(), id)) {
                    DaySyncAlarmScheduler.schedule(getContext(), alarm);
                }
                retainedIds.add(id);
            }
            Map<String, ?> records = getContext()
                .getSharedPreferences("daysync_native_alarms", Context.MODE_PRIVATE).getAll();
            for (String key : records.keySet()) {
                if (!key.startsWith("alarm_")) continue;
                long id = Long.parseLong(key.substring("alarm_".length()));
                if (!retainedIds.contains(id)) DaySyncAlarmScheduler.cancel(getContext(), id);
            }
            call.resolve();
        } catch (Exception error) {
            call.reject("Unable to synchronize DaySync alarms", error);
        }
    }

    @PluginMethod
    public void cancelAlarm(PluginCall call) {
        try {
            long id = Long.parseLong(call.getString("id"));
            JSONObject active = DaySyncAlarmScheduler.getActiveOccurrence(getContext());
            String occurrenceId = active != null && active.optLong("id", -1L) == id
                ? active.optString("occurrenceId", "")
                : null;
            DaySyncAlarmScheduler.cancel(getContext(), id);
            DaySyncAlarmService.stop(getContext(), id, occurrenceId);
            call.resolve();
        } catch (Exception error) {
            call.reject("Unable to cancel the DaySync alarm", error);
        }
    }

    @PluginMethod
    public void cancelAllAlarms(PluginCall call) {
        try {
            DaySyncAlarmScheduler.cancelAll(getContext());
            DaySyncAlarmService.stop(getContext(), -1L, null);
            call.resolve();
        } catch (Exception error) {
            call.reject("Unable to cancel DaySync alarms", error);
        }
    }

    @PluginMethod
    public void stopAlarm(PluginCall call) {
        try {
            long id = call.getLong("id", -1L);
            String occurrenceId = call.getString("occurrenceId", "");
            DaySyncAlarmService.stop(getContext(), id, occurrenceId);
            call.resolve();
        } catch (Exception error) {
            call.reject("Unable to stop the DaySync alarm", error);
        }
    }

    @PluginMethod
    public void snoozeAlarm(PluginCall call) {
        try {
            long id = call.getLong("id", -1L);
            String occurrenceId = call.getString("occurrenceId", "");
            if (id < 0L || occurrenceId.isEmpty()) throw new IllegalArgumentException("Alarm occurrence is required.");
            if (!DaySyncAlarmScheduler.hasExactAlarmAccess(getContext())) {
                throw new SecurityException("Allow Alarms & reminders to schedule a one-minute snooze.");
            }
            if (DaySyncAlarmScheduler.isDismissed(getContext(), occurrenceId)) {
                throw new IllegalStateException("This alarm occurrence has already been dismissed.");
            }
            JSONObject active = DaySyncAlarmScheduler.getActiveOccurrence(getContext());
            if (active == null || active.optLong("id", -1L) != id
                || !occurrenceId.equals(active.optString("occurrenceId", ""))) {
                throw new IllegalStateException("This alarm occurrence is no longer ringing.");
            }
            if (DaySyncAlarmScheduler.hasPendingSnooze(getContext(), id, occurrenceId)) {
                throw new IllegalStateException("A snooze is already scheduled for this alarm occurrence.");
            }
            DaySyncAlarmScheduler.scheduleSnooze(getContext(), id,
                active.optString("label", "Alarm"), active.optString("time", ""),
                active.optBoolean("daily", false), occurrenceId);
            DaySyncAlarmService.snooze(getContext(), id, occurrenceId, true);
            call.resolve();
        } catch (Exception error) {
            call.reject("Unable to snooze the DaySync alarm", error);
        }
    }

    @PluginMethod
    public void getActiveAlarm(PluginCall call) {
        try {
            JSONObject active = DaySyncAlarmScheduler.getActiveOccurrence(getContext());
            JSObject result = new JSObject();
            result.put("alarm", active == null ? JSONObject.NULL : new JSObject(active.toString()));
            call.resolve(result);
        } catch (Exception error) {
            call.reject("Unable to read the active DaySync alarm", error);
        }
    }

    @PluginMethod
    public void scheduleFocusTimer(PluginCall call) {
        if (!requireExactAlarmAccess(call)) return;
        try {
            DaySyncAlarmScheduler.scheduleFocusTimer(getContext(),
                call.getString("sessionId"),
                call.getString("occurrenceId"),
                call.getString("label", "Focus session"),
                call.getLong("triggerAt", 0L),
                call.getLong("durationSeconds",
                    DaySyncAlarmRingPolicy.DEFAULT_FOCUS_DURATION_SECONDS));
            call.resolve();
        } catch (Exception error) {
            call.reject("Unable to schedule the Focus Timer completion alarm", error);
        }
    }

    @PluginMethod
    public void cancelFocusTimer(PluginCall call) {
        String occurrenceId = call.getString("occurrenceId", "");
        if (occurrenceId.isEmpty()) {
            call.reject("Focus Timer occurrence is required.");
            return;
        }
        try {
            DaySyncAlarmScheduler.cancelScheduledFocusTimer(getContext(), occurrenceId);
            JSONObject active = DaySyncAlarmScheduler.getActiveFocusOccurrence(getContext());
            if (active != null && occurrenceId.equals(active.optString("occurrenceId", ""))) {
                DaySyncAlarmService.stopFocusTimer(getContext(), occurrenceId);
            }
            call.resolve();
        } catch (Exception error) {
            call.reject("Unable to cancel the Focus Timer completion alarm", error);
        }
    }

    @PluginMethod
    public void getActiveFocusTimer(PluginCall call) {
        try {
            JSONObject active = DaySyncAlarmScheduler.getActiveFocusOccurrence(getContext());
            JSONObject scheduled = DaySyncAlarmScheduler.getScheduledFocusTimer(getContext());
            JSObject result = new JSObject();
            result.put("timer", active == null ? JSONObject.NULL : new JSObject(active.toString()));
            result.put("scheduledTimer", scheduled == null
                ? JSONObject.NULL : new JSObject(scheduled.toString()));
            call.resolve(result);
        } catch (Exception error) {
            call.reject("Unable to read the active Focus Timer alert", error);
        }
    }

    @PluginMethod
    public void triggerFocusTimer(PluginCall call) {
        String sessionId = call.getString("sessionId", "");
        String occurrenceId = call.getString("occurrenceId", "");
        if (sessionId.isEmpty() || occurrenceId.isEmpty()) {
            call.reject("Focus Timer session and occurrence IDs are required.");
            return;
        }
        try {
            if (DaySyncAlarmScheduler.isFocusDismissed(getContext(), occurrenceId)) {
                DaySyncAlarmService.stopFocusTimer(getContext(), occurrenceId);
                call.resolve();
                return;
            }
            DaySyncAlarmService.startFocusTimer(getContext(), sessionId, occurrenceId,
                call.getString("label", "Focus session"),
                call.getLong("durationSeconds",
                    DaySyncAlarmRingPolicy.DEFAULT_FOCUS_DURATION_SECONDS));
            call.resolve();
        } catch (Exception error) {
            call.reject("Unable to present the Focus Timer completion alert", error);
        }
    }

    @PluginMethod
    public void hasExactAlarmAccess(PluginCall call) {
        JSObject result = new JSObject();
        result.put("granted", DaySyncAlarmScheduler.hasExactAlarmAccess(getContext()));
        boolean fullScreenAllowed = Build.VERSION.SDK_INT < 34
            || getContext().getSystemService(NotificationManager.class).canUseFullScreenIntent();
        result.put("fullScreenAllowed", fullScreenAllowed);
        call.resolve(result);
    }

    @PluginMethod
    public void openExactAlarmSettings(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
            call.resolve();
            return;
        }
        openSettings(call, new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM,
            Uri.parse("package:" + getContext().getPackageName())));
    }

    @PluginMethod
    public void openFullScreenIntentSettings(PluginCall call) {
        if (Build.VERSION.SDK_INT < 34) {
            call.resolve();
            return;
        }
        openSettings(call, new Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT,
            Uri.parse("package:" + getContext().getPackageName())));
    }

    private boolean requireExactAlarmAccess(PluginCall call) {
        if (DaySyncAlarmScheduler.hasExactAlarmAccess(getContext())) return true;
        JSObject result = new JSObject();
        result.put("needsExactAlarmAccess", true);
        call.resolve(result);
        return false;
    }

    private void openSettings(PluginCall call, Intent intent) {
        try {
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception error) {
            call.reject("Unable to open Android alarm settings", error);
        }
    }

    @Override
    protected void handleOnDestroy() {
        if (alarmReceiver != null) {
            try {
                getContext().unregisterReceiver(alarmReceiver);
            } catch (IllegalArgumentException ignored) {
                // The receiver may already have been unregistered with the activity.
            }
        }
        super.handleOnDestroy();
    }
}
