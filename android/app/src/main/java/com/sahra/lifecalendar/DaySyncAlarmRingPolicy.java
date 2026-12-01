package com.sahra.lifecalendar;

final class DaySyncAlarmRingPolicy {
    static final long MAX_RING_DURATION_MS = 60_000L;
    static final long SNOOZE_DURATION_MS = 60_000L;
    static final long FOCUS_ALERT_DURATION_MS = 20_000L;

    static long snoozeAt(long requestedAt) {
        return requestedAt + SNOOZE_DURATION_MS;
    }

    static long focusTimerAt(long requestedAt, long seconds) {
        return requestedAt + Math.max(1L, seconds) * 1_000L;
    }

    private long activeAlarmId = -1L;
    private String activeOccurrenceId = "";
    private long deadline = 0L;

    boolean start(long alarmId, String occurrenceId, long now) {
        return start(alarmId, occurrenceId, now, MAX_RING_DURATION_MS);
    }

    boolean start(long alarmId, String occurrenceId, long now, long durationMs) {
        if (activeAlarmId == alarmId && activeOccurrenceId.equals(occurrenceId)
            && now < deadline) return false;
        activeAlarmId = alarmId;
        activeOccurrenceId = occurrenceId;
        deadline = now + Math.max(1L, durationMs);
        return true;
    }

    boolean shouldStop(long alarmId, String occurrenceId, long now) {
        return activeAlarmId == alarmId && activeOccurrenceId.equals(occurrenceId) && now >= deadline;
    }

    boolean stop(long alarmId, String occurrenceId) {
        if (activeAlarmId != alarmId || !activeOccurrenceId.equals(occurrenceId)) return false;
        activeAlarmId = -1L;
        activeOccurrenceId = "";
        deadline = 0L;
        return true;
    }
}
