package com.sahra.lifecalendar;

import com.getcapacitor.BridgeActivity;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import android.graphics.Color;
import android.view.Window;

public class MainActivity extends BridgeActivity {
    private static boolean appInProcess;
    private static boolean appResumed;

    public static boolean isAppInProcess() {
        return appInProcess;
    }

    public static boolean isAppResumed() {
        return appResumed;
    }

    @Override
    public void onCreate(android.os.Bundle savedInstanceState) {
        appInProcess = true;
        registerPlugin(DaySyncSettingsPlugin.class);
        registerPlugin(DaySyncAlarmPlugin.class);
        super.onCreate(savedInstanceState);

        // Keep Android's real status bar visible. Capacitor applies the
        // edge-to-edge overlay and theme-specific icon contrast at runtime.
        Window window = getWindow();
        window.clearFlags(android.view.WindowManager.LayoutParams.FLAG_FULLSCREEN);
        WindowCompat.setDecorFitsSystemWindows(window, true);
        window.setStatusBarColor(Color.rgb(7, 17, 38));
        WindowInsetsControllerCompat insetsController =
            WindowCompat.getInsetsController(window, window.getDecorView());
        if (insetsController != null) {
            insetsController.setAppearanceLightStatusBars(false);
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        appResumed = true;
    }

    @Override
    public void onPause() {
        appResumed = false;
        super.onPause();
    }

    @Override
    public void onDestroy() {
        appResumed = false;
        appInProcess = false;
        super.onDestroy();
    }
}
