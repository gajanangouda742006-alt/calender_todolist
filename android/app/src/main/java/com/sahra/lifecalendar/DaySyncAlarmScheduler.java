package com.sahra.lifecalendar;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Calendar;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;

final class DaySyncAlarmScheduler {
    static final String EXTRA_ID = "daysync_alarm_id";
    static final String EXTRA_LABEL = "daysync_alarm_label";
    static final String EXTRA_TIME = "daysync_alarm_time";
    static final String EXTRA_DAILY = "daysync_alarm_daily";
    static final String EXTRA_SNOOZED = "daysync_alarm_snoozed";
    static final String EXTRA_OCCURRENCE_ID = "daysync_alarm_occurrence_id";
    static final String EXTRA_RING_DURATION_MS = "daysync_alarm_ring_duration_ms";
    static final String EXTRA_FOCUS_TIMER = "daysync_focus_timer";
    static final String EXTRA_FOCUS_SESSION_ID = "daysync_focus_session_id";
    static final String EXTRA_FOCUS_DURATION_SECONDS = "daysync_focus_duration_seconds";
    static final String EXTRA_FOCUS_ALERT_DURATION_MS = "daysync_focus_alert_duration_ms";
    private static final String PREFS = "daysync_native_alarms";
    private static final String ALARM_PREFIX = "alarm_";
    private static final String SNOOZE_PREFIX = "snooze_";
    private static final String DISMISSED_PREFIX = "dismissed_";
    private static final String FOCUS_TIMER_PREFIX = "focus_timer_";
    private static final String PENDING_FOCUS_ALERT = "pending_focus_alert";
    private static final String FOCUS_DISMISSED_PREFIX = "focus_dismissed_";
    private static final String FOCUS_FIRED_PREFIX = "focus_fired_";
    private static final String ACTIVE_OCCURRENCE = "active_occurrence";
    private static final String ACTIVE_FOCUS_OCCURRENCE = "active_focus_occurrence";

    private DaySyncAlarmScheduler() {}

    static boolean hasExactAlarmAccess(Context context) {
        AlarmManager manager = context.getSystemService(AlarmManager.class);
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.S || manager.canScheduleExactAlarms();
    }

    static void schedule(Context context, JSONObject alarm) throws JSONException {
        long id = Long.parseLong(alarm.getString("id"));
        String time = alarm.getString("time");
        String label = alarm.optString("label", "Alarm");
        boolean daily = alarm.optBoolean("daily", false);
        scheduleAt(context, id, label, time, daily, nextTrigger(time), false, null);
        preferences(context).edit().putString(ALARM_PREFIX + id, alarm.toString()).apply();
    }

    static void scheduleSnooze(Context context, long id, String label, String time,
                               boolean daily, String occurrenceId) throws JSONException {
        if (!hasExactAlarmAccess(context)) {
            throw new SecurityException("Allow Alarms & reminders to schedule an exact snooze.");
        }
        if (hasPendingSnooze(context, id, occurrenceId)) {
            throw new IllegalStateException("A snooze is already scheduled for this alarm occurrence.");
        }
        long triggerAt = DaySyncAlarmRingPolicy.snoozeAt(System.currentTimeMillis());
        JSONObject snooze = new JSONObject()
            .put("id", String.valueOf(id))
            .put("label", label)
            .put("time", time)
            .put("daily", daily)
            .put("occurrenceId", occurrenceId)
            .put("triggerAt", triggerAt);
        scheduleSnoozeAt(context, snooze, triggerAt);
        preferences(context).edit().putString(snoozeKey(id, occurrenceId), snooze.toString()).apply();
    }

    static void scheduleFocusTimer(Context context, String sessionId, String occurrenceId,
                                   String label, long triggerAt, long durationSeconds) throws JSONException {
        if (!hasExactAlarmAccess(context)) {
            throw new SecurityException("Allow Alarms & reminders to schedule the Focus Timer.");
        }
        DaySyncAlarmRingPolicy.validatedFocusDurationSeconds(durationSeconds);
        if (sessionId == null || sessionId.isEmpty() || occurrenceId == null || occurrenceId.isEmpty()) {
            throw new IllegalArgumentException("Focus Timer session and occurrence IDs are required.");
        }
        if (triggerAt <= System.currentTimeMillis()) {
            throw new IllegalArgumentException("Focus Timer deadline must be in the future.");
        }
        if (isFocusDismissed(context, occurrenceId)) {
            throw new IllegalStateException("This Focus Timer occurrence has already been dismissed.");
        }
        JSONObject timer = new JSONObject()
            .put("sessionId", sessionId)
            .put("occurrenceId", occurrenceId)
            .put("label", label == null || label.isEmpty() ? "Focus session" : label)
            .put("triggerAt", triggerAt)
            .put("durationSeconds", durationSeconds)
            .put("alertDurationMs", DaySyncAlarmRingPolicy.FOCUS_ALERT_DURATION_MS);
        scheduleFocusAt(context, timer, triggerAt);
        preferences(context).edit()
            .putString(focusTimerKey(occurrenceId), timer.toString())
            .apply();
    }

    static void cancelScheduledFocusTimer(Context context, String occurrenceId) {
        if (occurrenceId == null || occurrenceId.isEmpty()) return;
        PendingIntent timer = focusPendingIntent(context, occurrenceId, false);
        if (timer != null) context.getSystemService(AlarmManager.class).cancel(timer);
        android.content.SharedPreferences prefs = preferences(context);
        long now = System.currentTimeMillis();
        android.content.SharedPreferences.Editor edit = prefs.edit();
        JSONObject pending = getPendingFocusTimer(context);
        if (pending != null && occurrenceId.equals(pending.optString("occurrenceId", ""))) {
            edit.remove(PENDING_FOCUS_ALERT);
        }
        for (Map.Entry<String, ?> entry : prefs.getAll().entrySet()) {
            if ((entry.getKey().startsWith(FOCUS_DISMISSED_PREFIX)
                || entry.getKey().startsWith(FOCUS_FIRED_PREFIX))
                && entry.getValue() instanceof Long
                && now - (Long) entry.getValue() > 7L * 24L * 60L * 60L * 1000L) {
                edit.remove(entry.getKey());
            }
        }
        edit
            .remove(focusTimerKey(occurrenceId))
            .putLong(FOCUS_DISMISSED_PREFIX + occurrenceId, now)
            .apply();
    }

    static JSONObject getScheduledFocusTimer(Context context) {
        Map<String, ?> records = preferences(context).getAll();
        JSONObject scheduled = null;
        for (Map.Entry<String, ?> entry : records.entrySet()) {
            if (!entry.getKey().startsWith(FOCUS_TIMER_PREFIX)) continue;
            try {
                JSONObject timer = new JSONObject(String.valueOf(entry.getValue()));
                String occurrenceId = timer.optString("occurrenceId", "");
                if (occurrenceId.isEmpty() || timer.optBoolean("alertOnly", false)
                    || isFocusDismissed(context, occurrenceId)) continue;
                if (scheduled == null || timer.optLong("triggerAt") > scheduled.optLong("triggerAt")) {
                    scheduled = timer;
                }
            } catch (JSONException error) {
                preferences(context).edit().remove(entry.getKey()).apply();
            }
        }
        return scheduled;
    }

    static boolean queueFocusTimer(Context context, JSONObject timer) {
        String occurrenceId = timer.optString("occurrenceId", "");
        if (occurrenceId.isEmpty() || isFocusDismissed(context, occurrenceId)) return false;
        JSONObject pending = getPendingFocusTimer(context);
        if (pending != null) {
            return occurrenceId.equals(pending.optString("occurrenceId", ""));
        }
        preferences(context).edit().putString(PENDING_FOCUS_ALERT, timer.toString()).apply();
        return true;
    }

    static JSONObject getPendingFocusTimer(Context context) {
        String value = preferences(context).getString(PENDING_FOCUS_ALERT, null);
        if (value == null) return null;
        try {
            return new JSONObject(value);
        } catch (JSONException error) {
            preferences(context).edit().remove(PENDING_FOCUS_ALERT).apply();
            return null;
        }
    }

    static JSONObject takePendingFocusTimer(Context context) {
        JSONObject pending = getPendingFocusTimer(context);
        preferences(context).edit().remove(PENDING_FOCUS_ALERT).apply();
        return pending;
    }

    static JSONObject consumeFocusTimer(Context context, String occurrenceId) {
        if (occurrenceId == null || occurrenceId.isEmpty() || isFocusDismissed(context, occurrenceId)) return null;
        android.content.SharedPreferences prefs = preferences(context);
        String key = focusTimerKey(occurrenceId);
        String value = prefs.getString(key, null);
        if (value == null || prefs.contains(FOCUS_FIRED_PREFIX + occurrenceId)) return null;
        try {
            JSONObject timer = new JSONObject(value);
            if (!occurrenceId.equals(timer.optString("occurrenceId", ""))) return null;
            prefs.edit()
                .putLong(FOCUS_FIRED_PREFIX + occurrenceId, System.currentTimeMillis())
                .remove(key)
                .apply();
            return timer;
        } catch (JSONException error) {
            prefs.edit().remove(key).apply();
            return null;
        }
    }

    static boolean isFocusDismissed(Context context, String occurrenceId) {
        return occurrenceId != null && !occurrenceId.isEmpty()
            && preferences(context).getLong(FOCUS_DISMISSED_PREFIX + occurrenceId, 0L) > 0L;
    }

    static void setActiveFocusOccurrence(Context context, JSONObject occurrence) {
        try {
            occurrence.put("deadlineAt", System.currentTimeMillis()
                + occurrence.optLong("alertDurationMs",
                    DaySyncAlarmRingPolicy.FOCUS_ALERT_DURATION_MS));
            preferences(context).edit().putString(ACTIVE_FOCUS_OCCURRENCE, occurrence.toString()).apply();
        } catch (JSONException error) {
            throw new IllegalArgumentException("Invalid Focus Timer occurrence.", error);
        }
    }

    static JSONObject getActiveFocusOccurrence(Context context) {
        String value = preferences(context).getString(ACTIVE_FOCUS_OCCURRENCE, null);
        if (value == null) return null;
        try {
            JSONObject occurrence = new JSONObject(value);
            if (System.currentTimeMillis() >= occurrence.optLong("deadlineAt", Long.MAX_VALUE)) {
                dismissFocusOccurrence(context, occurrence.optString("occurrenceId", ""));
                return null;
            }
            return occurrence;
        } catch (JSONException error) {
            preferences(context).edit().remove(ACTIVE_FOCUS_OCCURRENCE).apply();
            return null;
        }
    }

    static void dismissFocusOccurrence(Context context, String occurrenceId) {
        if (occurrenceId == null || occurrenceId.isEmpty()) return;
        android.content.SharedPreferences prefs = preferences(context);
        long now = System.currentTimeMillis();
        android.content.SharedPreferences.Editor edit = prefs.edit()
            .putLong(FOCUS_DISMISSED_PREFIX + occurrenceId, now);
        for (Map.Entry<String, ?> entry : prefs.getAll().entrySet()) {
            if ((entry.getKey().startsWith(FOCUS_DISMISSED_PREFIX)
                || entry.getKey().startsWith(FOCUS_FIRED_PREFIX))
                && entry.getValue() instanceof Long
                && now - (Long) entry.getValue() > 7L * 24L * 60L * 60L * 1000L) {
                edit.remove(entry.getKey());
            }
        }
        edit.apply();
        cancelScheduledFocusTimer(context, occurrenceId);
        clearActiveFocusOccurrence(context, occurrenceId);
    }

    static void clearActiveFocusOccurrence(Context context, String occurrenceId) {
        JSONObject active = getActiveFocusOccurrenceWithoutExpiry(context);
        if (active == null) return;
        if (occurrenceId == null || occurrenceId.isEmpty()
            || occurrenceId.equals(active.optString("occurrenceId", ""))) {
            preferences(context).edit().remove(ACTIVE_FOCUS_OCCURRENCE).apply();
        }
    }

    static boolean hasPendingSnooze(Context context, long id, String occurrenceId) {
        return preferences(context).contains(snoozeKey(id, occurrenceId));
    }

    static void scheduleNextDaily(Context context, long id, String label, String time) {
        scheduleAt(context, id, label, time, true, nextTrigger(time), false, null);
    }

    static void cancel(Context context, long id) {
        AlarmManager manager = context.getSystemService(AlarmManager.class);
        PendingIntent alarm = pendingIntent(context, id, false, null, false);
        if (alarm != null) manager.cancel(alarm);
        cancelSnoozesForAlarm(context, id);
        preferences(context).edit()
            .remove(ALARM_PREFIX + id)
            .remove("triggered_" + id)
            .apply();
        JSONObject active = getActiveOccurrence(context);
        if (active != null && active.optLong("id", -1L) == id) {
            clearActiveOccurrence(context, active.optString("occurrenceId", ""));
        }
    }

    static void cancelAll(Context context) {
        Map<String, ?> records = preferences(context).getAll();
        Set<String> keys = new HashSet<>(records.keySet());
        for (String key : keys) {
            if (key.startsWith(ALARM_PREFIX) || key.startsWith("triggered_")) {
                String prefix = key.startsWith(ALARM_PREFIX) ? ALARM_PREFIX : "triggered_";
                try {
                    cancel(context, Long.parseLong(key.substring(prefix.length())));
                } catch (NumberFormatException ignored) {
                    preferences(context).edit().remove(key).apply();
                }
            } else if (key.startsWith(SNOOZE_PREFIX)) {
                try {
                    JSONObject snooze = new JSONObject(String.valueOf(records.get(key)));
                    removeSnooze(context, Long.parseLong(snooze.getString("id")),
                        snooze.optString("occurrenceId", ""));
                } catch (Exception ignored) {
                    preferences(context).edit().remove(key).apply();
                }
            } else if (key.startsWith(DISMISSED_PREFIX)) {
                preferences(context).edit().remove(key).apply();
            }
        }
        preferences(context).edit().remove(ACTIVE_OCCURRENCE).apply();
    }

    static void cancelSnooze(Context context, long id, String occurrenceId) {
        removeSnooze(context, id, occurrenceId);
    }

    static void removeSnooze(Context context, long id, String occurrenceId) {
        AlarmManager manager = context.getSystemService(AlarmManager.class);
        PendingIntent snooze = pendingIntent(context, id, true, occurrenceId, false);
        if (snooze != null) manager.cancel(snooze);
        preferences(context).edit().remove(snoozeKey(id, occurrenceId)).apply();
    }

    static boolean wasTriggered(Context context, long id) {
        return preferences(context).getBoolean("triggered_" + id, false);
    }

    static void removeRecord(Context context, long id) {
        preferences(context).edit().remove(ALARM_PREFIX + id).apply();
    }

    static void markTriggered(Context context, long id) {
        preferences(context).edit().putBoolean("triggered_" + id, true).apply();
    }

    static boolean isDismissed(Context context, String occurrenceId) {
        if (occurrenceId == null || occurrenceId.isEmpty()) return false;
        long dismissedAt = preferences(context).getLong(DISMISSED_PREFIX + occurrenceId, 0L);
        return dismissedAt > 0L;
    }

    static void dismissOccurrence(Context context, long id, String occurrenceId) {
        if (occurrenceId == null || occurrenceId.isEmpty()) return;
        long now = System.currentTimeMillis();
        android.content.SharedPreferences prefs = preferences(context);
        android.content.SharedPreferences.Editor edit = prefs.edit()
            .putLong(DISMISSED_PREFIX + occurrenceId, now);
        for (Map.Entry<String, ?> entry : prefs.getAll().entrySet()) {
            if (entry.getKey().startsWith(DISMISSED_PREFIX)
                && entry.getValue() instanceof Long
                && now - (Long) entry.getValue() > 7L * 24L * 60L * 60L * 1000L) {
                edit.remove(entry.getKey());
            }
        }
        edit.apply();
        cancelSnooze(context, id, occurrenceId);
        clearActiveOccurrence(context, occurrenceId);
    }

    static void setActiveOccurrence(Context context, JSONObject occurrence) {
        try {
            occurrence.put("deadlineAt", System.currentTimeMillis()
                + occurrence.optLong("ringDurationMs", DaySyncAlarmService.MAX_RING_DURATION_MS));
            preferences(context).edit().putString(ACTIVE_OCCURRENCE, occurrence.toString()).apply();
        } catch (JSONException error) {
            throw new IllegalArgumentException("Invalid alarm occurrence.", error);
        }
    }

    static JSONObject getActiveOccurrence(Context context) {
        String value = preferences(context).getString(ACTIVE_OCCURRENCE, null);
        if (value == null) return null;
        try {
            JSONObject occurrence = new JSONObject(value);
            if (System.currentTimeMillis() >= occurrence.optLong("deadlineAt", Long.MAX_VALUE)) {
                long id = occurrence.optLong("id", -1L);
                String occurrenceId = occurrence.optString("occurrenceId", "");
                dismissOccurrence(context, id, occurrenceId);
                return null;
            }
            return occurrence;
        } catch (JSONException error) {
            preferences(context).edit().remove(ACTIVE_OCCURRENCE).apply();
            return null;
        }
    }

    static void clearActiveOccurrence(Context context, String occurrenceId) {
        JSONObject active = getActiveOccurrenceWithoutExpiry(context);
        if (active == null) return;
        if (occurrenceId == null || occurrenceId.isEmpty()
            || occurrenceId.equals(active.optString("occurrenceId", ""))) {
            preferences(context).edit().remove(ACTIVE_OCCURRENCE).apply();
        }
    }

    static void restoreAfterBoot(Context context) {
        JSONObject activeAlarm = getActiveOccurrenceWithoutExpiry(context);
        JSONObject activeFocus = getActiveFocusOccurrenceWithoutExpiry(context);
        if (!hasExactAlarmAccess(context)) return;
        preferences(context).edit()
            .remove(ACTIVE_OCCURRENCE)
            .remove(ACTIVE_FOCUS_OCCURRENCE)
            .apply();
        long now = System.currentTimeMillis();
        Map<String, ?> records = preferences(context).getAll();
        ArrayList<JSONObject> alarms = new ArrayList<>();
        ArrayList<JSONObject> snoozes = new ArrayList<>();
        ArrayList<JSONObject> focusTimers = new ArrayList<>();
        for (Map.Entry<String, ?> entry : records.entrySet()) {
            try {
                if (entry.getKey().startsWith(ALARM_PREFIX)) {
                    alarms.add(new JSONObject(String.valueOf(entry.getValue())));
                } else if (entry.getKey().startsWith(SNOOZE_PREFIX)) {
                    snoozes.add(new JSONObject(String.valueOf(entry.getValue())));
                } else if (entry.getKey().startsWith(FOCUS_TIMER_PREFIX)) {
                    focusTimers.add(new JSONObject(String.valueOf(entry.getValue())));
                }
            } catch (JSONException error) {
                preferences(context).edit().remove(entry.getKey()).apply();
            }
        }
        for (JSONObject alarm : alarms) {
            long id = alarm.optLong("id", -1L);
            if (id >= 0L && !(wasTriggered(context, id) && !alarm.optBoolean("daily", false))) {
                try {
                    schedule(context, alarm);
                } catch (JSONException error) {
                    throw new IllegalStateException("Could not restore a saved DaySync alarm.", error);
                }
            }
        }
        for (JSONObject snooze : snoozes) {
            long id = snooze.optLong("id", -1L);
            String occurrenceId = snooze.optString("occurrenceId", "");
            if (id < 0L || isDismissed(context, occurrenceId)) {
                removeSnooze(context, id, occurrenceId);
                continue;
            }
            long triggerAt = Math.max(System.currentTimeMillis(), snooze.optLong("triggerAt"));
            scheduleSnoozeAt(context, snooze, triggerAt);
        }
        for (JSONObject timer : focusTimers) {
            String occurrenceId = timer.optString("occurrenceId", "");
            if (occurrenceId.isEmpty()) {
                preferences(context).edit()
                    .remove(FOCUS_TIMER_PREFIX + occurrenceId)
                    .apply();
                continue;
            }
            if (isFocusDismissed(context, occurrenceId)) {
                cancelScheduledFocusTimer(context, occurrenceId);
                continue;
            }
            long triggerAt = Math.max(System.currentTimeMillis(), timer.optLong("triggerAt"));
            scheduleFocusAt(context, timer, triggerAt);
        }
        if (activeAlarm != null) {
            long id = activeAlarm.optLong("id", -1L);
            String occurrenceId = activeAlarm.optString("occurrenceId", "");
            long remaining = activeAlarm.optLong("deadlineAt") - now;
            if (id >= 0L && !occurrenceId.isEmpty() && remaining > 0L
                && !isDismissed(context, occurrenceId)) {
                scheduleAt(context, id, activeAlarm.optString("label", "Alarm"),
                    activeAlarm.optString("time", ""), activeAlarm.optBoolean("daily", false),
                    now + 1_000L, activeAlarm.optBoolean("snoozed", false),
                    occurrenceId, remaining);
            } else if (id >= 0L && !occurrenceId.isEmpty()) {
                dismissOccurrence(context, id, occurrenceId);
            }
        }
        if (activeFocus != null) {
            String occurrenceId = activeFocus.optString("occurrenceId", "");
            long remaining = activeFocus.optLong("deadlineAt") - now;
            if (!occurrenceId.isEmpty() && remaining > 0L
                && !isFocusDismissed(context, occurrenceId)) {
                try {
                    JSONObject alert = new JSONObject()
                        .put("sessionId", activeFocus.optString("sessionId", ""))
                        .put("occurrenceId", occurrenceId)
                        .put("label", activeFocus.optString("label", "Focus session"))
                        .put("durationSeconds", activeFocus.optLong("durationSeconds",
                            DaySyncAlarmRingPolicy.DEFAULT_FOCUS_DURATION_SECONDS))
                        .put("alertDurationMs", remaining)
                        .put("triggerAt", now + 1_000L)
                        .put("alertOnly", true);
                    preferences(context).edit()
                        .remove(FOCUS_FIRED_PREFIX + occurrenceId)
                        .putString(focusTimerKey(occurrenceId), alert.toString())
                        .apply();
                    scheduleFocusAt(context, alert, alert.optLong("triggerAt"));
                } catch (JSONException error) {
                    throw new IllegalStateException("Could not restore a ringing Focus Timer alert.", error);
                }
            } else if (!occurrenceId.isEmpty()) {
                dismissFocusOccurrence(context, occurrenceId);
            }
        }
        JSONObject pendingFocus = takePendingFocusTimer(context);
        if (pendingFocus != null) {
            String occurrenceId = pendingFocus.optString("occurrenceId", "");
            if (!occurrenceId.isEmpty() && !isFocusDismissed(context, occurrenceId)) {
                long duration = pendingFocus.optLong("durationSeconds",
                    DaySyncAlarmRingPolicy.DEFAULT_FOCUS_DURATION_SECONDS);
                try {
                    DaySyncAlarmRingPolicy.validatedFocusDurationSeconds(duration);
                    pendingFocus.put("triggerAt", System.currentTimeMillis() + 1_000L);
                    pendingFocus.put("alertOnly", true);
                    preferences(context).edit()
                        .remove(FOCUS_FIRED_PREFIX + occurrenceId)
                        .putString(focusTimerKey(occurrenceId), pendingFocus.toString())
                        .apply();
                    scheduleFocusAt(context, pendingFocus, pendingFocus.optLong("triggerAt"));
                } catch (JSONException | IllegalArgumentException error) {
                    throw new IllegalStateException("Could not restore a queued Focus Timer alert.", error);
                }
            }
        }
    }

    private static JSONObject getActiveFocusOccurrenceWithoutExpiry(Context context) {
        String value = preferences(context).getString(ACTIVE_FOCUS_OCCURRENCE, null);
        if (value == null) return null;
        try {
            return new JSONObject(value);
        } catch (JSONException error) {
            return null;
        }
    }

    private static JSONObject getActiveOccurrenceWithoutExpiry(Context context) {
        String value = preferences(context).getString(ACTIVE_OCCURRENCE, null);
        if (value == null) return null;
        try {
            return new JSONObject(value);
        } catch (JSONException error) {
            return null;
        }
    }

    private static void cancelSnoozesForAlarm(Context context, long id) {
        Map<String, ?> records = preferences(context).getAll();
        for (Map.Entry<String, ?> entry : records.entrySet()) {
            if (!entry.getKey().startsWith(SNOOZE_PREFIX)) continue;
            try {
                JSONObject snooze = new JSONObject(String.valueOf(entry.getValue()));
                if (snooze.optLong("id", -1L) == id) {
                    removeSnooze(context, id, snooze.optString("occurrenceId", ""));
                }
            } catch (JSONException error) {
                preferences(context).edit().remove(entry.getKey()).apply();
            }
        }
    }

    private static void scheduleSnoozeAt(Context context, JSONObject snooze, long triggerAt) {
        long id = snooze.optLong("id", -1L);
        String occurrenceId = snooze.optString("occurrenceId", "");
        Intent intent = alarmIntent(context, id, true, occurrenceId)
            .putExtra(EXTRA_LABEL, snooze.optString("label", "Alarm"))
            .putExtra(EXTRA_TIME, snooze.optString("time", ""))
            .putExtra(EXTRA_DAILY, snooze.optBoolean("daily", false))
            .putExtra(EXTRA_RING_DURATION_MS, DaySyncAlarmService.MAX_RING_DURATION_MS);
        PendingIntent receiver = PendingIntent.getBroadcast(context,
            requestCode(id, true, occurrenceId), intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        context.getSystemService(AlarmManager.class)
            .setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, receiver);
    }

    private static void scheduleFocusAt(Context context, JSONObject timer, long triggerAt) {
        String occurrenceId = timer.optString("occurrenceId", "");
        Intent intent = new Intent(context, DaySyncAlarmReceiver.class)
            .setAction("com.sahra.lifecalendar.DAYSYNC_FOCUS_TIMER_FIRE")
            .setData(Uri.parse("daysync://focus-timer/" + occurrenceId))
            .putExtra(EXTRA_FOCUS_TIMER, true)
            .putExtra(EXTRA_FOCUS_SESSION_ID, timer.optString("sessionId", ""))
            .putExtra(EXTRA_OCCURRENCE_ID, occurrenceId)
            .putExtra(EXTRA_FOCUS_DURATION_SECONDS, timer.optLong("durationSeconds",
                DaySyncAlarmRingPolicy.DEFAULT_FOCUS_DURATION_SECONDS))
            .putExtra(EXTRA_FOCUS_ALERT_DURATION_MS, timer.optLong("alertDurationMs",
                DaySyncAlarmRingPolicy.FOCUS_ALERT_DURATION_MS))
            .putExtra(EXTRA_LABEL, timer.optString("label", "Focus session"));
        PendingIntent receiver = PendingIntent.getBroadcast(context,
            occurrenceId.hashCode(), intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        context.getSystemService(AlarmManager.class)
            .setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, receiver);
    }

    private static PendingIntent focusPendingIntent(Context context, String occurrenceId, boolean create) {
        Intent intent = new Intent(context, DaySyncAlarmReceiver.class)
            .setAction("com.sahra.lifecalendar.DAYSYNC_FOCUS_TIMER_FIRE")
            .setData(Uri.parse("daysync://focus-timer/" + occurrenceId))
            .putExtra(EXTRA_FOCUS_TIMER, true)
            .putExtra(EXTRA_OCCURRENCE_ID, occurrenceId);
        int flags = PendingIntent.FLAG_IMMUTABLE
            | (create ? PendingIntent.FLAG_UPDATE_CURRENT : PendingIntent.FLAG_NO_CREATE);
        return PendingIntent.getBroadcast(context, occurrenceId.hashCode(), intent, flags);
    }

    private static void scheduleAt(Context context, long id, String label, String time,
                                   boolean daily, long triggerAt, boolean snoozed,
                                   String occurrenceId) {
        scheduleAt(context, id, label, time, daily, triggerAt, snoozed,
            occurrenceId, DaySyncAlarmService.MAX_RING_DURATION_MS);
    }

    private static void scheduleAt(Context context, long id, String label, String time,
                                   boolean daily, long triggerAt, boolean snoozed,
                                   String occurrenceId, long ringDurationMs) {
        Intent intent = alarmIntent(context, id, snoozed, occurrenceId)
            .putExtra(EXTRA_LABEL, label)
            .putExtra(EXTRA_TIME, time)
            .putExtra(EXTRA_DAILY, daily)
            .putExtra(EXTRA_RING_DURATION_MS, ringDurationMs);
        PendingIntent receiver = PendingIntent.getBroadcast(context,
            requestCode(id, snoozed, occurrenceId), intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        context.getSystemService(AlarmManager.class)
            .setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, receiver);
    }

    private static Intent alarmIntent(Context context, long id, boolean snoozed, String occurrenceId) {
        return new Intent(context, DaySyncAlarmReceiver.class)
            .setAction("com.sahra.lifecalendar.DAYSYNC_ALARM_FIRE")
            .setData(alarmUri(id, snoozed, occurrenceId))
            .putExtra(EXTRA_ID, id)
            .putExtra(EXTRA_OCCURRENCE_ID, occurrenceId)
            .putExtra(EXTRA_SNOOZED, snoozed);
    }

    private static PendingIntent pendingIntent(Context context, long id, boolean snoozed,
                                               String occurrenceId, boolean create) {
        Intent intent = alarmIntent(context, id, snoozed, occurrenceId);
        int flags = PendingIntent.FLAG_IMMUTABLE
            | (create ? PendingIntent.FLAG_UPDATE_CURRENT : PendingIntent.FLAG_NO_CREATE);
        return PendingIntent.getBroadcast(context, requestCode(id, snoozed, occurrenceId), intent, flags);
    }

    private static Uri alarmUri(long id, boolean snoozed, String occurrenceId) {
        String uri = "daysync://alarm/" + id + (snoozed ? "/snooze/" : "/main/");
        return Uri.parse(uri + (occurrenceId == null ? "" : occurrenceId));
    }

    private static String snoozeKey(long id, String occurrenceId) {
        return SNOOZE_PREFIX + id + "_" + occurrenceId;
    }

    private static String focusTimerKey(String occurrenceId) {
        return FOCUS_TIMER_PREFIX + occurrenceId;
    }

    private static int requestCode(long id, boolean snoozed, String occurrenceId) {
        int occurrenceHash = occurrenceId == null ? 0 : occurrenceId.hashCode();
        return (int) (id ^ (id >>> 32)) * 31 + (snoozed ? 1 : 0) + occurrenceHash;
    }

    private static android.content.SharedPreferences preferences(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private static long nextTrigger(String time) {
        String[] parts = time.split(":");
        int hour = Integer.parseInt(parts[0]);
        int minute = Integer.parseInt(parts[1]);
        Calendar calendar = Calendar.getInstance();
        calendar.set(Calendar.HOUR_OF_DAY, hour);
        calendar.set(Calendar.MINUTE, minute);
        calendar.set(Calendar.SECOND, 0);
        calendar.set(Calendar.MILLISECOND, 0);
        if (calendar.getTimeInMillis() <= System.currentTimeMillis()) {
            calendar.add(Calendar.DAY_OF_YEAR, 1);
        }
        return calendar.getTimeInMillis();
    }
}
