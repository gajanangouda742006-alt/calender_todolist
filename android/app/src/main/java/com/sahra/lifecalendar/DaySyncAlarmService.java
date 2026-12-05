package com.sahra.lifecalendar;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.content.res.AssetFileDescriptor;
import android.media.AudioAttributes;
import android.media.MediaPlayer;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.util.Log;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.UUID;

public class DaySyncAlarmService extends Service {
    static final String ACTION_START = "com.sahra.lifecalendar.DAYSYNC_ALARM_START";
    static final String ACTION_START_FOCUS = "com.sahra.lifecalendar.DAYSYNC_FOCUS_TIMER_START";
    static final String ACTION_STOP = "com.sahra.lifecalendar.DAYSYNC_ALARM_STOP";
    static final String ACTION_STOP_FOCUS = "com.sahra.lifecalendar.DAYSYNC_FOCUS_TIMER_STOP";
    static final String ACTION_REPEAT_FOCUS = "com.sahra.lifecalendar.DAYSYNC_FOCUS_TIMER_REPEAT";
    static final String ACTION_SNOOZE = "com.sahra.lifecalendar.DAYSYNC_ALARM_SNOOZE";
    static final String ACTION_TRIGGERED = "com.sahra.lifecalendar.DAYSYNC_ALARM_TRIGGERED";
    static final String ACTION_STOPPED = "com.sahra.lifecalendar.DAYSYNC_ALARM_STOPPED";
    static final String ACTION_FOCUS_REPEATED = "com.sahra.lifecalendar.DAYSYNC_FOCUS_TIMER_REPEATED";
    static final String ACTION_FOCUS_REPEAT_FAILED = "com.sahra.lifecalendar.DAYSYNC_FOCUS_TIMER_REPEAT_FAILED";
    private static final String EXTRA_SNOOZE_SCHEDULED = "daysync_snooze_pre_scheduled";
    static final long MAX_RING_DURATION_MS = DaySyncAlarmRingPolicy.MAX_RING_DURATION_MS;
    private static final String CHANNEL_ID = "daysync-native-alarm-v1";
    private static final String TAG = "DaySyncAlarm";
    private static final long FOCUS_ALARM_ID = -2L;
    private static final String STOP_STATE = "dismissed";
    private static final String SNOOZE_STATE = "snoozed";
    private static final String QUEUED_STATE = "queued";

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final DaySyncAlarmRingPolicy ringPolicy = new DaySyncAlarmRingPolicy();
    private final Runnable timeout = this::stopAtDeadline;
    private MediaPlayer player;
    private PowerManager.WakeLock wakeLock;
    private long activeAlarmId = -1L;
    private String activeOccurrenceId = "";
    private String activeLabel = "Alarm";
    private String activeTime = "";
    private String activeFocusSessionId = "";
    private long activeRingDurationMs = MAX_RING_DURATION_MS;
    private long activeFocusDurationSeconds = DaySyncAlarmRingPolicy.DEFAULT_FOCUS_DURATION_SECONDS;
    private boolean activeDaily;
    private boolean activeSnoozed;
    private boolean activeFocusTimer;

    @Override
    public void onCreate() {
        super.onCreate();
        createNotificationChannel();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) return START_NOT_STICKY;
        String action = intent.getAction();
        long id = intent.getLongExtra(DaySyncAlarmScheduler.EXTRA_ID, -1L);
        String occurrenceId = intent.getStringExtra(DaySyncAlarmScheduler.EXTRA_OCCURRENCE_ID);

        if (ACTION_START_FOCUS.equals(action)) {
            startFocusTimer(intent);
            return START_NOT_STICKY;
        }
        if (ACTION_STOP_FOCUS.equals(action)) {
            stopFocusTimer(occurrenceId);
            if (activeAlarmId == -1L) stopSelf();
            return START_NOT_STICKY;
        }
        if (ACTION_REPEAT_FOCUS.equals(action)) {
            repeatFocusTimer(intent);
            return START_NOT_STICKY;
        }
        if (ACTION_STOP.equals(action)) {
            stopOccurrence(id, occurrenceId);
            if (activeAlarmId == -1L) stopSelf();
            return START_NOT_STICKY;
        }
        if (ACTION_SNOOZE.equals(action)) {
            snoozeOccurrence(id, occurrenceId,
                intent.getBooleanExtra(EXTRA_SNOOZE_SCHEDULED, false));
            if (activeAlarmId == -1L) stopSelf();
            return START_NOT_STICKY;
        }
        if (!ACTION_START.equals(action) || id < 0L || occurrenceId == null || occurrenceId.isEmpty()) {
            return START_NOT_STICKY;
        }
        if (DaySyncAlarmScheduler.isDismissed(this, occurrenceId)) {
            broadcastStopped(id, occurrenceId, STOP_STATE);
            stopSelf();
            return START_NOT_STICKY;
        }
        if (activeAlarmId == id && activeOccurrenceId.equals(occurrenceId)) return START_NOT_STICKY;
        if (activeAlarmId != -1L) {
            boolean focusWasQueued = activeFocusTimer && queueActiveFocusTimer();
            stopCurrentAlarm(focusWasQueued ? QUEUED_STATE : STOP_STATE, false);
        }
        activeRingDurationMs = Math.max(1L, Math.min(MAX_RING_DURATION_MS,
            intent.getLongExtra(DaySyncAlarmScheduler.EXTRA_RING_DURATION_MS,
                MAX_RING_DURATION_MS)));
        if (!ringPolicy.start(id, occurrenceId, SystemClock.elapsedRealtime(), activeRingDurationMs)) {
            if (activeAlarmId == -1L) stopSelf();
            return START_NOT_STICKY;
        }

        activeAlarmId = id;
        activeFocusTimer = false;
        activeFocusSessionId = "";
        activeOccurrenceId = occurrenceId;
        activeLabel = intent.getStringExtra(DaySyncAlarmScheduler.EXTRA_LABEL);
        if (activeLabel == null || activeLabel.isEmpty()) activeLabel = "Alarm";
        activeTime = intent.getStringExtra(DaySyncAlarmScheduler.EXTRA_TIME);
        if (activeTime == null) activeTime = "";
        activeDaily = intent.getBooleanExtra(DaySyncAlarmScheduler.EXTRA_DAILY, false);
        activeSnoozed = intent.getBooleanExtra(DaySyncAlarmScheduler.EXTRA_SNOOZED, false);
        persistActiveOccurrence();

        try {
            Notification notification = buildNotification();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(notificationId(id), notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            } else {
                startForeground(notificationId(id), notification);
            }
        } catch (RuntimeException error) {
            Log.e(TAG, "Unable to present the foreground alarm notification", error);
            stopCurrentAlarm(STOP_STATE, true);
            return START_NOT_STICKY;
        }
        if (!startPlayback() || activeAlarmId != id
            || !activeOccurrenceId.equals(occurrenceId)) return START_NOT_STICKY;
        handler.removeCallbacks(timeout);
        handler.postDelayed(timeout, activeRingDurationMs);
        notifyWebApp();
        return START_NOT_STICKY;
    }

    private void startFocusTimer(Intent intent) {
        String sessionId = intent.getStringExtra(DaySyncAlarmScheduler.EXTRA_FOCUS_SESSION_ID);
        String occurrenceId = intent.getStringExtra(DaySyncAlarmScheduler.EXTRA_OCCURRENCE_ID);
        if (sessionId == null || sessionId.isEmpty() || occurrenceId == null || occurrenceId.isEmpty()) {
            if (activeAlarmId == -1L) stopSelf();
            return;
        }
        if (DaySyncAlarmScheduler.isFocusDismissed(this, occurrenceId)) {
            broadcastStopped(FOCUS_ALARM_ID, occurrenceId, STOP_STATE, true);
            if (activeAlarmId == -1L) stopSelf();
            return;
        }
        if (activeFocusTimer && activeOccurrenceId.equals(occurrenceId)) return;
        if (activeAlarmId != -1L) {
            try {
                if (!DaySyncAlarmScheduler.queueFocusTimer(this, focusTimerRecord(intent))) {
                    Log.e(TAG, "A different Focus Timer alert is already queued; this occurrence was not started.");
                    DaySyncAlarmScheduler.dismissFocusOccurrence(this, occurrenceId);
                    broadcastStopped(FOCUS_ALARM_ID, occurrenceId, STOP_STATE, true);
                }
            } catch (IllegalArgumentException error) {
                Log.e(TAG, "Invalid Focus Timer alert could not be queued.", error);
                DaySyncAlarmScheduler.dismissFocusOccurrence(this, occurrenceId);
                broadcastStopped(FOCUS_ALARM_ID, occurrenceId, STOP_STATE, true);
            }
            return;
        }
        activeFocusDurationSeconds = intent.getLongExtra(
            DaySyncAlarmScheduler.EXTRA_FOCUS_DURATION_SECONDS,
            DaySyncAlarmRingPolicy.DEFAULT_FOCUS_DURATION_SECONDS);
        try {
            activeFocusDurationSeconds = DaySyncAlarmRingPolicy.validatedFocusDurationSeconds(
                activeFocusDurationSeconds);
        } catch (IllegalArgumentException error) {
            activeFocusDurationSeconds = DaySyncAlarmRingPolicy.DEFAULT_FOCUS_DURATION_SECONDS;
        }
        activeRingDurationMs = Math.max(1L, Math.min(
            DaySyncAlarmRingPolicy.FOCUS_ALERT_DURATION_MS,
            intent.getLongExtra(DaySyncAlarmScheduler.EXTRA_FOCUS_ALERT_DURATION_MS,
                DaySyncAlarmRingPolicy.FOCUS_ALERT_DURATION_MS)));
        if (!ringPolicy.start(FOCUS_ALARM_ID, occurrenceId, SystemClock.elapsedRealtime(),
            activeRingDurationMs)) {
            if (activeAlarmId == -1L) stopSelf();
            return;
        }

        activeAlarmId = FOCUS_ALARM_ID;
        activeOccurrenceId = occurrenceId;
        activeFocusSessionId = sessionId;
        activeFocusTimer = true;
        activeLabel = intent.getStringExtra(DaySyncAlarmScheduler.EXTRA_LABEL);
        if (activeLabel == null || activeLabel.isEmpty()) activeLabel = "Focus session";
        activeTime = "";
        activeDaily = false;
        activeSnoozed = false;
        persistActiveOccurrence();

        try {
            Notification notification = buildNotification();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(notificationId(activeAlarmId), notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            } else {
                startForeground(notificationId(activeAlarmId), notification);
            }
        } catch (RuntimeException error) {
            Log.e(TAG, "Unable to present the Focus Timer notification", error);
            stopCurrentAlarm(STOP_STATE, true);
            return;
        }
        if (!startPlayback() || activeAlarmId != FOCUS_ALARM_ID
            || !activeOccurrenceId.equals(occurrenceId)) return;
        handler.removeCallbacks(timeout);
        handler.postDelayed(timeout, activeRingDurationMs);
        notifyWebApp();
    }

    private void stopOccurrence(long id, String occurrenceId) {
        if (id < 0L) {
            if (activeAlarmId >= 0L) stopCurrentAlarm(STOP_STATE, true);
            return;
        }
        boolean matchesActive = activeAlarmId == id
            && (occurrenceId == null || occurrenceId.isEmpty()
                || activeOccurrenceId.equals(occurrenceId));
        if (matchesActive) {
            stopCurrentAlarm(STOP_STATE, true);
            return;
        }
        if (occurrenceId != null && !occurrenceId.isEmpty()) {
            DaySyncAlarmScheduler.dismissOccurrence(this, id, occurrenceId);
            broadcastStopped(id, occurrenceId, STOP_STATE);
        } else if (activeAlarmId == id) {
            stopCurrentAlarm(STOP_STATE, true);
        }
    }

    private void stopFocusTimer(String occurrenceId) {
        if (activeFocusTimer && activeOccurrenceId.equals(occurrenceId)) {
            stopCurrentAlarm(STOP_STATE, true);
            return;
        }
        if (occurrenceId != null && !occurrenceId.isEmpty()) {
            DaySyncAlarmScheduler.dismissFocusOccurrence(this, occurrenceId);
            broadcastStopped(FOCUS_ALARM_ID, occurrenceId, STOP_STATE, true);
        }
    }

    private void snoozeOccurrence(long id, String occurrenceId, boolean alreadyScheduled) {
        if (id != activeAlarmId || occurrenceId == null
            || !activeOccurrenceId.equals(occurrenceId)) return;
        if (alreadyScheduled) {
            if (!DaySyncAlarmScheduler.hasPendingSnooze(this, id, occurrenceId)) return;
        } else {
            try {
                DaySyncAlarmScheduler.scheduleSnooze(this, activeAlarmId, activeLabel,
                    activeTime, activeDaily, activeOccurrenceId);
            } catch (SecurityException | JSONException | IllegalStateException error) {
                Log.e(TAG, "Exact one-minute snooze could not be scheduled; alarm remains active.", error);
                return;
            }
        }
        stopCurrentAlarm(SNOOZE_STATE, true);
    }

    private void persistActiveOccurrence() {
        try {
            JSONObject occurrence = new JSONObject()
                .put("id", activeAlarmId)
                .put("occurrenceId", activeOccurrenceId)
                .put("label", activeLabel)
                .put("time", activeTime)
                .put("daily", activeDaily)
                .put("snoozed", activeSnoozed)
                .put("ringDurationMs", activeRingDurationMs);
            if (activeFocusTimer) {
                occurrence.put("sessionId", activeFocusSessionId)
                    .put("durationSeconds", activeFocusDurationSeconds)
                    .put("alertDurationMs", activeRingDurationMs)
                    .put("startedAt", System.currentTimeMillis());
                DaySyncAlarmScheduler.setActiveFocusOccurrence(this, occurrence);
            } else {
                DaySyncAlarmScheduler.setActiveOccurrence(this, occurrence);
            }
        } catch (JSONException error) {
            throw new IllegalStateException("Could not save the active alarm occurrence.", error);
        }
    }

    private boolean startPlayback() {
        try {
            PowerManager power = getSystemService(PowerManager.class);
            wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "DaySync:Alarm");
            wakeLock.acquire(activeRingDurationMs + 5_000L);

            MediaPlayer nextPlayer = new MediaPlayer();
            player = nextPlayer;
            nextPlayer.setAudioAttributes(new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_ALARM)
                .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                .build());
            int soundResource = activeFocusTimer ? R.raw.daysync_focus : R.raw.daysync_alarm;
            try (AssetFileDescriptor sound = getResources().openRawResourceFd(soundResource)) {
                if (sound == null) throw new IllegalStateException("Alarm sound could not be opened.");
                nextPlayer.setDataSource(sound.getFileDescriptor(), sound.getStartOffset(), sound.getLength());
            }
            nextPlayer.setVolume(0.9f, 0.9f);
            nextPlayer.setLooping(true);
            nextPlayer.setOnPreparedListener(prepared -> {
                if (player == prepared && activeAlarmId != -1L
                    && !ringPolicy.shouldStop(activeAlarmId, activeOccurrenceId,
                        SystemClock.elapsedRealtime())) {
                    prepared.start();
                }
            });
            nextPlayer.setOnErrorListener((failed, what, extra) -> {
                Log.e(TAG, "Alarm media playback failed: " + what + "/" + extra);
                stopCurrentAlarm(STOP_STATE, true);
                return true;
            });
            nextPlayer.prepareAsync();
            return true;
        } catch (Exception error) {
            Log.e(TAG, "Unable to start alarm playback", error);
            stopCurrentAlarm(STOP_STATE, true);
            return false;
        }
    }

    private Notification buildNotification() {
        Intent screen = new Intent(this, DaySyncAlarmActivity.class)
            .putExtra(DaySyncAlarmScheduler.EXTRA_ID, activeAlarmId)
            .putExtra(DaySyncAlarmScheduler.EXTRA_OCCURRENCE_ID, activeOccurrenceId)
            .putExtra(DaySyncAlarmScheduler.EXTRA_FOCUS_TIMER, activeFocusTimer)
            .putExtra(DaySyncAlarmScheduler.EXTRA_FOCUS_SESSION_ID, activeFocusSessionId)
            .putExtra(DaySyncAlarmScheduler.EXTRA_FOCUS_DURATION_SECONDS, activeFocusDurationSeconds)
            .putExtra(DaySyncAlarmScheduler.EXTRA_LABEL, activeLabel)
            .putExtra(DaySyncAlarmScheduler.EXTRA_TIME, activeTime)
            .putExtra(DaySyncAlarmScheduler.EXTRA_DAILY, activeDaily)
            .putExtra(DaySyncAlarmScheduler.EXTRA_SNOOZED, activeSnoozed)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent screenPending = PendingIntent.getActivity(this,
            notificationId(activeAlarmId), screen,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        PendingIntent stopPending = serviceAction(activeFocusTimer ? ACTION_STOP_FOCUS : ACTION_STOP, activeAlarmId,
            activeOccurrenceId, "stop");
        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
            .setContentTitle(activeFocusTimer ? "Focus session complete" : activeLabel)
            .setContentText(activeFocusTimer ? activeLabel + " is finished" : "DaySync alarm is ringing")
            .setCategory(NotificationCompat.CATEGORY_ALARM)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setOngoing(true)
            .setAutoCancel(false)
            .setSilent(true)
            .setContentIntent(screenPending);
        // Android presents heads-up while the device is in use and may launch
        // the full-screen Activity when the display is locked.
        if (!MainActivity.isAppResumed()) {
            builder.setFullScreenIntent(screenPending, true);
        }
        if (activeFocusTimer) {
            PendingIntent repeatPending = serviceAction(ACTION_REPEAT_FOCUS, activeAlarmId,
                activeOccurrenceId, "repeat");
            builder.addAction(0, "Repeat", repeatPending)
                .addAction(0, "Stop", stopPending);
        } else {
            PendingIntent snoozePending = serviceAction(ACTION_SNOOZE, activeAlarmId,
                activeOccurrenceId, "snooze");
            builder.addAction(0, "Snooze 1 min", snoozePending)
                .addAction(0, "Stop", stopPending);
        }
        return builder.build();
    }

    private PendingIntent serviceAction(String action, long id, String occurrenceId, String suffix) {
        Intent intent = new Intent(this, DaySyncAlarmService.class)
            .setAction(action)
            .setData(android.net.Uri.parse("daysync://alarm-action/" + id + "/" + occurrenceId + "/" + suffix))
            .putExtra(DaySyncAlarmScheduler.EXTRA_ID, id)
            .putExtra(DaySyncAlarmScheduler.EXTRA_OCCURRENCE_ID, occurrenceId);
        if ("repeat".equals(suffix) && activeFocusTimer) {
            intent.putExtra(DaySyncAlarmScheduler.EXTRA_FOCUS_SESSION_ID, activeFocusSessionId)
                .putExtra(DaySyncAlarmScheduler.EXTRA_LABEL, activeLabel)
                .putExtra(DaySyncAlarmScheduler.EXTRA_FOCUS_DURATION_SECONDS, activeFocusDurationSeconds);
        }
        return PendingIntent.getService(this,
            requestCode(id, occurrenceId, "snooze".equals(suffix)),
            intent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationChannel channel = new NotificationChannel(CHANNEL_ID, "DaySync alarms",
            NotificationManager.IMPORTANCE_HIGH);
        channel.setDescription("Full-screen alarm alerts with Stop and one-minute Snooze controls");
        channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        channel.setSound(null, null);
        channel.enableVibration(true);
        getSystemService(NotificationManager.class).createNotificationChannel(channel);
    }

    private void notifyWebApp() {
        Intent event = new Intent(ACTION_TRIGGERED)
            .setPackage(getPackageName())
            .putExtra(DaySyncAlarmScheduler.EXTRA_ID, activeAlarmId)
            .putExtra(DaySyncAlarmScheduler.EXTRA_OCCURRENCE_ID, activeOccurrenceId)
            .putExtra(DaySyncAlarmScheduler.EXTRA_FOCUS_TIMER, activeFocusTimer)
            .putExtra(DaySyncAlarmScheduler.EXTRA_FOCUS_SESSION_ID, activeFocusSessionId)
            .putExtra(DaySyncAlarmScheduler.EXTRA_FOCUS_DURATION_SECONDS, activeFocusDurationSeconds)
            .putExtra(DaySyncAlarmScheduler.EXTRA_LABEL, activeLabel)
            .putExtra(DaySyncAlarmScheduler.EXTRA_TIME, activeTime)
            .putExtra(DaySyncAlarmScheduler.EXTRA_DAILY, activeDaily)
            .putExtra(DaySyncAlarmScheduler.EXTRA_SNOOZED, activeSnoozed);
        sendBroadcast(event);
    }

    private void stopAtDeadline() {
        if (ringPolicy.shouldStop(activeAlarmId, activeOccurrenceId,
            SystemClock.elapsedRealtime())) {
            stopCurrentAlarm(STOP_STATE, true);
        } else if (activeAlarmId != -1L) {
            handler.postDelayed(timeout, 250L);
        }
    }

    private void stopCurrentAlarm(String finalState, boolean stopService) {
        handler.removeCallbacks(timeout);
        if (player != null) {
            try {
                if (player.isPlaying()) player.stop();
            } catch (IllegalStateException error) {
                Log.w(TAG, "Alarm player was already stopped", error);
            }
            player.release();
            player = null;
        }
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        wakeLock = null;
        if (activeAlarmId != -1L) {
            long stoppedId = activeAlarmId;
            String stoppedOccurrence = activeOccurrenceId;
            boolean wasFocusTimer = activeFocusTimer;
            ringPolicy.stop(stoppedId, stoppedOccurrence);
            if (wasFocusTimer) {
                if (STOP_STATE.equals(finalState)) {
                    DaySyncAlarmScheduler.dismissFocusOccurrence(this, stoppedOccurrence);
                } else {
                    DaySyncAlarmScheduler.clearActiveFocusOccurrence(this, stoppedOccurrence);
                }
            } else if (STOP_STATE.equals(finalState)) {
                DaySyncAlarmScheduler.dismissOccurrence(this, stoppedId, stoppedOccurrence);
            } else {
                DaySyncAlarmScheduler.clearActiveOccurrence(this, stoppedOccurrence);
            }
            NotificationManagerCompat.from(this).cancel(notificationId(stoppedId));
            broadcastStopped(stoppedId, stoppedOccurrence, finalState, wasFocusTimer);
        }
        activeAlarmId = -1L;
        activeOccurrenceId = "";
        activeFocusSessionId = "";
        activeFocusTimer = false;
        activeFocusDurationSeconds = DaySyncAlarmRingPolicy.DEFAULT_FOCUS_DURATION_SECONDS;
        activeRingDurationMs = MAX_RING_DURATION_MS;
        stopForeground(true);
        if (stopService) {
            JSONObject pendingFocus = DaySyncAlarmScheduler.takePendingFocusTimer(this);
            if (pendingFocus != null
                && !DaySyncAlarmScheduler.isFocusDismissed(this,
                    pendingFocus.optString("occurrenceId", ""))) {
                Intent pending = new Intent()
                    .putExtra(DaySyncAlarmScheduler.EXTRA_FOCUS_SESSION_ID,
                        pendingFocus.optString("sessionId", ""))
                    .putExtra(DaySyncAlarmScheduler.EXTRA_OCCURRENCE_ID,
                        pendingFocus.optString("occurrenceId", ""))
                    .putExtra(DaySyncAlarmScheduler.EXTRA_LABEL,
                        pendingFocus.optString("label", "Focus session"))
                    .putExtra(DaySyncAlarmScheduler.EXTRA_FOCUS_DURATION_SECONDS,
                        pendingFocus.optLong("durationSeconds",
                            DaySyncAlarmRingPolicy.DEFAULT_FOCUS_DURATION_SECONDS))
                    .putExtra(DaySyncAlarmScheduler.EXTRA_FOCUS_ALERT_DURATION_MS,
                        pendingFocus.optLong("alertDurationMs",
                            DaySyncAlarmRingPolicy.FOCUS_ALERT_DURATION_MS));
                startFocusTimer(pending);
                return;
            }
            stopSelf();
        }
    }

    private void broadcastStopped(long id, String occurrenceId, String finalState) {
        broadcastStopped(id, occurrenceId, finalState, false);
    }

    private void broadcastStopped(long id, String occurrenceId, String finalState, boolean focusTimer) {
        sendBroadcast(new Intent(ACTION_STOPPED)
            .setPackage(getPackageName())
            .putExtra(DaySyncAlarmScheduler.EXTRA_ID, id)
            .putExtra(DaySyncAlarmScheduler.EXTRA_OCCURRENCE_ID, occurrenceId)
            .putExtra(DaySyncAlarmScheduler.EXTRA_FOCUS_TIMER, focusTimer)
            .putExtra(DaySyncAlarmScheduler.EXTRA_FOCUS_SESSION_ID, activeFocusSessionId)
            .putExtra("daysync_alarm_state", finalState));
    }

    static void stop(Context context, long id, String occurrenceId) {
        Intent intent = new Intent(context, DaySyncAlarmService.class)
            .setAction(ACTION_STOP)
            .putExtra(DaySyncAlarmScheduler.EXTRA_ID, id)
            .putExtra(DaySyncAlarmScheduler.EXTRA_OCCURRENCE_ID, occurrenceId);
        context.startService(intent);
    }

    static void snooze(Context context, long id, String occurrenceId, boolean alreadyScheduled) {
        Intent intent = new Intent(context, DaySyncAlarmService.class)
            .setAction(ACTION_SNOOZE)
            .putExtra(DaySyncAlarmScheduler.EXTRA_ID, id)
            .putExtra(DaySyncAlarmScheduler.EXTRA_OCCURRENCE_ID, occurrenceId)
            .putExtra(EXTRA_SNOOZE_SCHEDULED, alreadyScheduled);
        context.startService(intent);
    }

    static void startFocusTimer(Context context, String sessionId, String occurrenceId,
                                String label, long durationSeconds) {
        Intent intent = new Intent(context, DaySyncAlarmService.class)
            .setAction(ACTION_START_FOCUS)
            .putExtra(DaySyncAlarmScheduler.EXTRA_FOCUS_SESSION_ID, sessionId)
            .putExtra(DaySyncAlarmScheduler.EXTRA_OCCURRENCE_ID, occurrenceId)
            .putExtra(DaySyncAlarmScheduler.EXTRA_FOCUS_DURATION_SECONDS, durationSeconds)
            .putExtra(DaySyncAlarmScheduler.EXTRA_LABEL, label);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) context.startForegroundService(intent);
        else context.startService(intent);
    }

    static void stopFocusTimer(Context context, String occurrenceId) {
        Intent intent = new Intent(context, DaySyncAlarmService.class)
            .setAction(ACTION_STOP_FOCUS)
            .putExtra(DaySyncAlarmScheduler.EXTRA_OCCURRENCE_ID, occurrenceId);
        context.startService(intent);
    }

    static void repeatFocusTimer(Context context, String sessionId, String occurrenceId,
                                 String label, long durationSeconds) {
        Intent intent = new Intent(context, DaySyncAlarmService.class)
            .setAction(ACTION_REPEAT_FOCUS)
            .putExtra(DaySyncAlarmScheduler.EXTRA_FOCUS_SESSION_ID, sessionId)
            .putExtra(DaySyncAlarmScheduler.EXTRA_OCCURRENCE_ID, occurrenceId)
            .putExtra(DaySyncAlarmScheduler.EXTRA_LABEL, label)
            .putExtra(DaySyncAlarmScheduler.EXTRA_FOCUS_DURATION_SECONDS, durationSeconds);
        context.startService(intent);
    }

    private JSONObject focusTimerRecord(Intent intent) {
        try {
            return new JSONObject()
                .put("sessionId", intent.getStringExtra(DaySyncAlarmScheduler.EXTRA_FOCUS_SESSION_ID))
                .put("occurrenceId", intent.getStringExtra(DaySyncAlarmScheduler.EXTRA_OCCURRENCE_ID))
                .put("label", intent.getStringExtra(DaySyncAlarmScheduler.EXTRA_LABEL))
                .put("durationSeconds", DaySyncAlarmRingPolicy.validatedFocusDurationSeconds(
                    intent.getLongExtra(DaySyncAlarmScheduler.EXTRA_FOCUS_DURATION_SECONDS,
                        DaySyncAlarmRingPolicy.DEFAULT_FOCUS_DURATION_SECONDS)))
                .put("alertDurationMs", intent.getLongExtra(
                    DaySyncAlarmScheduler.EXTRA_FOCUS_ALERT_DURATION_MS,
                    DaySyncAlarmRingPolicy.FOCUS_ALERT_DURATION_MS));
        } catch (JSONException | IllegalArgumentException error) {
            throw new IllegalArgumentException("Invalid Focus Timer alert.", error);
        }
    }

    private boolean queueActiveFocusTimer() {
        long remaining = ringPolicy.remaining(FOCUS_ALARM_ID, activeOccurrenceId,
            SystemClock.elapsedRealtime());
        if (remaining <= 0L) return false;
        try {
            JSONObject active = new JSONObject()
                .put("sessionId", activeFocusSessionId)
                .put("occurrenceId", activeOccurrenceId)
                .put("label", activeLabel)
                .put("durationSeconds", activeFocusDurationSeconds)
                .put("alertDurationMs", remaining);
            if (DaySyncAlarmScheduler.queueFocusTimer(this, active)) return true;
            Log.e(TAG, "Could not preserve the Focus Timer while an alarm takes priority.");
        } catch (JSONException error) {
            Log.e(TAG, "Could not preserve the Focus Timer while an alarm takes priority.", error);
        }
        return false;
    }

    private void repeatFocusTimer(Intent intent) {
        String oldOccurrenceId = intent.getStringExtra(DaySyncAlarmScheduler.EXTRA_OCCURRENCE_ID);
        String sessionId = UUID.randomUUID().toString();
        String occurrenceId = UUID.randomUUID().toString();
        String label = intent.getStringExtra(DaySyncAlarmScheduler.EXTRA_LABEL);
        if (label == null || label.isEmpty()) label = "Focus session";
        long durationSeconds;
        try {
            durationSeconds = DaySyncAlarmRingPolicy.validatedFocusDurationSeconds(
                intent.getLongExtra(DaySyncAlarmScheduler.EXTRA_FOCUS_DURATION_SECONDS,
                    DaySyncAlarmRingPolicy.DEFAULT_FOCUS_DURATION_SECONDS));
            long triggerAt = DaySyncAlarmRingPolicy.focusTimerAt(
                System.currentTimeMillis(), durationSeconds);
            DaySyncAlarmScheduler.scheduleFocusTimer(this, sessionId, occurrenceId, label,
                triggerAt, durationSeconds);
            if (activeFocusTimer && activeOccurrenceId.equals(oldOccurrenceId)) {
                stopCurrentAlarm(STOP_STATE, false);
            } else if (oldOccurrenceId != null && !oldOccurrenceId.isEmpty()) {
                DaySyncAlarmScheduler.dismissFocusOccurrence(this, oldOccurrenceId);
            }
            sendBroadcast(new Intent(ACTION_FOCUS_REPEATED)
                .setPackage(getPackageName())
                .putExtra(DaySyncAlarmScheduler.EXTRA_FOCUS_SESSION_ID, sessionId)
                .putExtra(DaySyncAlarmScheduler.EXTRA_OCCURRENCE_ID, occurrenceId)
                .putExtra(DaySyncAlarmScheduler.EXTRA_LABEL, label)
                .putExtra(DaySyncAlarmScheduler.EXTRA_FOCUS_DURATION_SECONDS, durationSeconds)
                .putExtra("daysync_focus_trigger_at", triggerAt));
        } catch (JSONException | SecurityException | IllegalArgumentException error) {
            Log.e(TAG, "Could not repeat the Focus Timer session.", error);
            sendBroadcast(new Intent(ACTION_FOCUS_REPEAT_FAILED)
                .setPackage(getPackageName())
                .putExtra("daysync_focus_error", error.getMessage()));
        }
        if (activeAlarmId == -1L) {
            stopForeground(true);
            stopSelf();
        }
    }

    private static int requestCode(long id, String occurrenceId, boolean snoozed) {
        int occurrenceHash = occurrenceId == null ? 0 : occurrenceId.hashCode();
        return (int) (id ^ (id >>> 32)) * 31 + occurrenceHash + (snoozed ? 1 : 0);
    }

    private static int notificationId(long id) {
        if (id == FOCUS_ALARM_ID) return Integer.MAX_VALUE - 1;
        return (int) (id ^ (id >>> 32)) & 0x7fffffff;
    }

    @Override
    public void onDestroy() {
        stopCurrentAlarm(STOP_STATE, false);
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
