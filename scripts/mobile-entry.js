import './mobile-auth-storage.js';
import './mobile-notifications.js';
import '../app.js';
import { App } from '@capacitor/app';
import { Keyboard, KeyboardResize } from '@capacitor/keyboard';
import { StatusBar, Style } from '@capacitor/status-bar';
import { SpeechRecognition } from '@capacitor-community/speech-recognition';

// The web app reads this bridge at mic-button press time, after Capacitor is ready.
window.SAHRA_SPEECH_RECOGNITION = SpeechRecognition;

async function configureNativeShell() {
  const capacitor = window.Capacitor;
  if (!capacitor?.isNativePlatform()) return;

  const platform = capacitor.getPlatform();
  let lastAppliedStatusBarTheme = null;
  if (platform === 'android') {
    const alarmPlugin = capacitor.Plugins?.DaySyncAlarm;
    if (alarmPlugin?.addListener) {
      void alarmPlugin.addListener('alarmTriggered', (alarm) => {
        try {
          localStorage.setItem('daysyncPendingAlarmOpen', JSON.stringify({
            id: String(alarm.id || ''),
            occurrenceId: String(alarm.occurrenceId || ''),
            time: alarm.time || '',
            label: alarm.label || 'DaySync Alarm',
          }));
        } catch (error) {
          console.warn('Could not persist the active DaySync alarm:', error);
        }
        window.dispatchEvent(new Event('daysync:native-alarm-triggered'));
      }).catch((error) => console.warn('Native alarm listener registration failed:', error));
      void alarmPlugin.addListener('alarmStopped', (alarm) => {
        try {
          const pending = JSON.parse(localStorage.getItem('daysyncPendingAlarmOpen') || 'null');
          const matches = pending && (alarm.occurrenceId
            ? String(pending.occurrenceId) === String(alarm.occurrenceId)
            : String(pending.id) === String(alarm.id));
          if (matches) {
            localStorage.removeItem('daysyncPendingAlarmOpen');
          }
        } catch (error) {
          console.warn('Could not clear the active DaySync alarm:', error);
        }
        window.dispatchEvent(new Event('daysync:native-alarm-stopped'));
      }).catch((error) => console.warn('Native alarm stop listener registration failed:', error));
      void alarmPlugin.addListener('focusAlarmTriggered', (timer) => {
        window.dispatchEvent(new CustomEvent('daysync:native-focus-triggered', {
          detail: timer,
        }));
      }).catch((error) => console.warn('Native Focus Timer listener registration failed:', error));
      void alarmPlugin.addListener('focusAlarmStopped', (timer) => {
        window.dispatchEvent(new CustomEvent('daysync:native-focus-stopped', {
          detail: timer,
        }));
      }).catch((error) => console.warn('Native Focus Timer stop listener registration failed:', error));
      void alarmPlugin.addListener('focusTimerRepeated', (timer) => {
        window.dispatchEvent(new CustomEvent('daysync:native-focus-repeated', {
          detail: timer,
        }));
      }).catch((error) => console.warn('Native Focus Timer repeat listener registration failed:', error));
      void alarmPlugin.addListener('focusTimerRepeatFailed', (error) => {
        window.dispatchEvent(new CustomEvent('daysync:native-focus-repeat-failed', {
          detail: error,
        }));
      }).catch((error) => console.warn('Native Focus Timer repeat error listener registration failed:', error));
    }
  }

  // Register Android Back first and independently. A status-bar or keyboard
  // plugin failure must never prevent the native Back listener from working.
  try {
    await App.addListener('backButton', () => {
      // Ignore presses during the brief authentication/database bootstrap.
      if (window.SAHRA_APP_READY !== true) return;
      if (window.sahraHandleNativeBack?.()) return;
      // Home is the root. Never let stale WebView history navigate to Login.
      if (platform === 'android' && window.sahraIsHome?.()) {
        void App.exitApp();
      }
    });
  } catch (error) {
    console.error('Native Back listener registration failed:', error);
  }

  // Draw Android edge-to-edge so the page scrolls behind the real system bar.
  // CSS safe-area offsets keep fixed headers and controls clear of its icons.
  try {
    await StatusBar.setOverlaysWebView({ overlay: platform === 'android' });
    await StatusBar.show();
  } catch (error) {
    console.warn('Native status-bar visibility configuration failed:', error);
  }

  try {
    const getEffectiveAppTheme = () => {
      const current = document.documentElement.getAttribute('data-theme');
      if (current === 'light' || current === 'dark') return current;
      return window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    };
    const applyNativeStatusBarTheme = async (theme = getEffectiveAppTheme()) => {
      if (theme === lastAppliedStatusBarTheme) return;
      const lightApp = theme === 'light';
      lastAppliedStatusBarTheme = theme;
      try {
        // Capacitor Style.Light means dark icons on a light bar;
        // Style.Dark means white icons on a dark bar.
        await StatusBar.setStyle({ style: lightApp ? Style.Light : Style.Dark });
        if (platform === 'android') {
          await StatusBar.setBackgroundColor({ color: lightApp ? '#f8faff' : '#071126' });
        }
        const themeColor = document.querySelector('meta[name="theme-color"]');
        if (themeColor) themeColor.setAttribute('content', lightApp ? '#f8faff' : '#071126');
      } catch (error) {
        lastAppliedStatusBarTheme = null;
        throw error;
      }
    };
    await applyNativeStatusBarTheme();
    window.addEventListener('daysync:theme-changed', (event) => {
      void applyNativeStatusBarTheme(event.detail?.theme || getEffectiveAppTheme())
        .catch((error) => console.warn('Status bar theme update failed:', error));
    });
    // Re-apply after the native app returns from the background in case the
    // phone's system appearance changed while DaySync was suspended.
    window.addEventListener('daysync:resume', () => {
      void applyNativeStatusBarTheme().catch((error) => console.warn('Status bar resume theme update failed:', error));
    });
    // Re-apply after WebView page restoration as well; Android can restore a
    // cached WebView without firing the appStateChange callback.
    window.addEventListener('pageshow', () => {
      void applyNativeStatusBarTheme().catch((error) => console.warn('Status bar pageshow theme update failed:', error));
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        void applyNativeStatusBarTheme().catch((error) => console.warn('Status bar visibility theme update failed:', error));
      }
    });
  } catch (error) {
    console.warn('Native status-bar theme configuration failed:', error);
  }

  try {
    await Keyboard.setResizeMode({ mode: KeyboardResize.Body });
    await Keyboard.addListener('keyboardDidShow', (info = {}) => {
      window.SAHRA_NATIVE_KEYBOARD_OPEN = true;
      document.documentElement.classList.add('keyboard-open');
      document.body.classList.add('keyboard-open');
      document.querySelector('.bottom-nav')?.classList.add('keyboard-hidden');
      const height = Number(info.keyboardHeight) || 0;
      if (height > 0) document.documentElement.style.setProperty('--sahra-keyboard-height', `${height}px`);
      window.dispatchEvent(new Event('daysync:keyboard-change'));
      requestAnimationFrame(() => {
        const active = document.activeElement;
        if (active?.matches?.('input, textarea, select, [contenteditable=\"true\"]')) {
          active.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
        }
      });
    });
    await Keyboard.addListener('keyboardDidHide', () => {
      window.SAHRA_NATIVE_KEYBOARD_OPEN = false;
      document.documentElement.classList.remove('keyboard-open');
      document.body.classList.remove('keyboard-open');
      document.querySelector('.bottom-nav')?.classList.remove('keyboard-hidden');
      document.documentElement.style.removeProperty('--sahra-keyboard-height');
      window.dispatchEvent(new Event('daysync:keyboard-change'));
    });
  } catch (error) {
    console.warn('Native keyboard configuration failed:', error);
  }

  try {
    await App.addListener('appStateChange', ({ isActive }) => {
      if (isActive) window.dispatchEvent(new Event('daysync:resume'));
    });
  } catch (error) {
    console.warn('Native app-resume listener registration failed:', error);
  }
}

void configureNativeShell();
