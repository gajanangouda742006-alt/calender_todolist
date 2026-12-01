package com.sahra.lifecalendar;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.util.Log;

public class DaySyncAlarmBootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (!Intent.ACTION_BOOT_COMPLETED.equals(intent.getAction())) return;
        try {
            DaySyncAlarmScheduler.restoreAfterBoot(context);
        } catch (RuntimeException error) {
            Log.e("DaySyncAlarm", "Could not restore alarms after device reboot.", error);
        }
    }
}
