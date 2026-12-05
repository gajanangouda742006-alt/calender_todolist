package com.sahra.lifecalendar;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class DaySyncAlarmRingPolicyTest {
    @Test
    public void stopsAutomaticallyAtSixtySeconds() {
        DaySyncAlarmRingPolicy policy = new DaySyncAlarmRingPolicy();
        assertTrue(policy.start(42L, "occurrence", 1_000L));
        assertFalse(policy.shouldStop(42L, "occurrence", 60_999L));
        assertTrue(policy.shouldStop(42L, "occurrence", 61_000L));
    }

    @Test
    public void stopsImmediatelyWhenDismissed() {
        DaySyncAlarmRingPolicy policy = new DaySyncAlarmRingPolicy();
        assertTrue(policy.start(42L, "occurrence", 1_000L));
        assertTrue(policy.stop(42L, "occurrence"));
        assertFalse(policy.shouldStop(42L, "occurrence", 1_001L));
        assertTrue(policy.start(42L, "occurrence", 1_002L));
    }

    @Test
    public void doesNotStartDuplicatePlaybackForActiveAlarm() {
        DaySyncAlarmRingPolicy policy = new DaySyncAlarmRingPolicy();
        assertTrue(policy.start(42L, "occurrence", 1_000L));
        assertFalse(policy.start(42L, "occurrence", 2_000L));
        assertTrue(policy.start(42L, "next-occurrence", 2_000L));
    }

    @Test
    public void schedulesOneMinuteSnoozeFromRequestTime() {
        assertEquals(60_000L, DaySyncAlarmRingPolicy.snoozeAt(12_345L) - 12_345L);
    }

    @Test
    public void focusAlertStopsAtTwentySeconds() {
        DaySyncAlarmRingPolicy policy = new DaySyncAlarmRingPolicy();
        assertTrue(policy.start(7L, "focus-occurrence", 1_000L,
            DaySyncAlarmRingPolicy.FOCUS_ALERT_DURATION_MS));
        assertFalse(policy.shouldStop(7L, "focus-occurrence", 20_999L));
        assertTrue(policy.shouldStop(7L, "focus-occurrence", 21_000L));
    }

    @Test
    public void doesNotStartDuplicateFocusPlaybackForTheSameOccurrence() {
        DaySyncAlarmRingPolicy policy = new DaySyncAlarmRingPolicy();
        assertTrue(policy.start(-2L, "focus-occurrence", 1_000L,
            DaySyncAlarmRingPolicy.FOCUS_ALERT_DURATION_MS));
        assertFalse(policy.start(-2L, "focus-occurrence", 2_000L,
            DaySyncAlarmRingPolicy.FOCUS_ALERT_DURATION_MS));
    }

    @Test
    public void preservesOnlyTheRemainingFocusAlertWhenAnAlarmTakesPriority() {
        DaySyncAlarmRingPolicy policy = new DaySyncAlarmRingPolicy();
        assertTrue(policy.start(-2L, "focus-occurrence", 1_000L,
            DaySyncAlarmRingPolicy.FOCUS_ALERT_DURATION_MS));
        assertEquals(12_000L, policy.remaining(-2L, "focus-occurrence", 9_000L));
        assertEquals(0L, policy.remaining(-2L, "focus-occurrence", 21_000L));
    }

    @Test
    public void schedulesFocusTimerFromItsAbsoluteDeadline() {
        assertEquals(31_000L, DaySyncAlarmRingPolicy.focusTimerAt(1_000L, 30L));
    }

    @Test
    public void preservesConfiguredFocusDurationForARepeatedSession() {
        long configuredDuration = 45L * 60L;
        assertEquals(configuredDuration,
            DaySyncAlarmRingPolicy.validatedFocusDurationSeconds(configuredDuration));
        assertEquals(2_701_000L,
            DaySyncAlarmRingPolicy.focusTimerAt(1_000L, configuredDuration));
    }

    @Test
    public void rejectsFocusDurationsOutsideTheAppRange() {
        assertThrows(IllegalArgumentException.class,
            () -> DaySyncAlarmRingPolicy.validatedFocusDurationSeconds(59L));
        assertThrows(IllegalArgumentException.class,
            () -> DaySyncAlarmRingPolicy.validatedFocusDurationSeconds(10_801L));
    }
}
