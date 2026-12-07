// frontend/app.js
import { renderCalendarDetailModal, renderCalendarPage } from './pages/calendar.js';
import { renderMoodPage } from './pages/mood.js';
import { renderTasksPage } from './pages/tasks.js';
import { renderHabitsPage } from './pages/habits.js';
import { renderGoalsPage } from './pages/goals.js';
import { renderAssistantPage } from './pages/assistant.js';
import { getEntryModalTitle, renderVaultPage } from './pages/notepad.js';
import { renderFinancePage } from './pages/finance.js';
import {
  initializeLocalDatabase,
  getCollection,
  saveRecord,
  deleteRecord,
  getLocalProfile,
  saveLocalProfile,
} from './scripts/local-database.js';
import { OfflineSync } from './scripts/offline-sync.js';
import { LocalNotifications } from '@capacitor/local-notifications';
import { Geolocation } from '@capacitor/geolocation';



const EMPTY_DATA = {
  events: [],
  tasks: [],
  moods: [],
  habits: [],
  goals: [],
  reminders: [],
  notes: [],
  habitLogs: [],
  goalAchievements: [],
  expenses: [],
  subscriptions: [],
  assets: [],
};

let notepadEventsBound = false;
// Delegated document listeners must be installed only once. renderLayout()
// runs on every page interaction, so an unguarded listener there multiplies
// handlers and causes accordions/theme changes to toggle repeatedly.
let menuActionListenerBound = false;
let financeSearchListenersBound = false;
let lastRenderedView = null;
window.SAHRA_APP_READY = false;
let renderQueued = false;
const inflightGetRequests = new Map();
let dashboardLoadPromise = null;
let financeLoadPromise = null;
const progressLoadPromises = new Map();
const calendarLoadPromises = new Map();

function formatDateKey(date) {
  const normalized = new Date(date.getTime() - (date.getTimezoneOffset() * 60000));
  return normalized.toISOString().slice(0, 10);
}
function escapeHtml(value = '') {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}
function escapeAttribute(value = '') {
  return escapeHtml(value);
}

function getRecordDateKey(value) {
  if (!value) return '';
  const raw = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? '' : formatDateKey(parsed);
}

function normalizeTaskTitle(value = '') {
  return String(value)
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLocaleLowerCase('en');
}

function isJunkTask(task) {
  const title = task?.title ?? task?.name ?? task?.text ?? '';
  // Remove only the explicitly identified test entries, not similarly named tasks.
  return normalizeTaskTitle(title) === 'tytyty';
}

function formatINR(value) {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number(value) || 0);
}
function formatFriendlyDate(dateString) {
  if (!dateString) return 'This month';
  const date = new Date(`${String(dateString).slice(0, 10)}T00:00:00`);
  if (Number.isNaN(date.getTime())) return String(dateString);
  return date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}
function formatActivityTime(value) {
  const time = new Date(value);
  if (Number.isNaN(time.getTime())) return 'This month';
  const elapsed = Date.now() - time.getTime();
  if (elapsed >= 0 && elapsed < 60 * 60 * 1000) return `${Math.max(1, Math.floor(elapsed / 60000))} min ago`;
  if (elapsed >= 0 && elapsed < 24 * 60 * 60 * 1000) return `${Math.floor(elapsed / 3600000)} hours ago`;
  return time.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}
const notificationTargetDate = new URLSearchParams(window.location.search).get('date');
const hasNotificationTarget = /^\d{4}-\d{2}-\d{2}$/.test(notificationTargetDate || '');

const state = {
  view: hasNotificationTarget ? 'calendar' : 'home',
  currentMonth: new Date().getMonth(),
  currentYear: new Date().getFullYear(),
  selectedDate: hasNotificationTarget ? notificationTargetDate : formatDateKey(new Date()),
  authenticated: false,
  localDatabaseReady: false,
  data: { ...EMPTY_DATA },
  user: JSON.parse(localStorage.getItem('sahraUser') || 'null') || { name: 'DaySync User' },
  // System is the default appearance. An explicit Light/Dark choice is
  // stored separately so the app can follow later OS theme changes.
  themePreference: ['system', 'light', 'dark'].includes(localStorage.getItem('themePreference'))
    ? localStorage.getItem('themePreference')
    : 'system',
  theme: (() => {
    const preference = localStorage.getItem('themePreference');
    if (preference === 'light' || preference === 'dark') return preference;
    return window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  })(),
  goalAchievementItems: [],
  goalAchievementFilter: 'All',
  goalAchievementEditingId: null,
  alarmItems: (() => { try { const v = JSON.parse(localStorage.getItem('daysyncAlarmItems') || '[]'); return Array.isArray(v) ? v : []; } catch (_) { return []; } })(),
  focusSeconds: 25 * 60,
  focusInitialSeconds: 25 * 60,
  focusRunning: false,
  focusStartedAt: null,
  focusEndsAt: null,
  focusAlarmActive: false,
  focusAlarmStartedAt: null,
  focusSessionId: null,
  focusOccurrenceId: null,
  focusLastCompletedId: null,
  focusSessions: JSON.parse(localStorage.getItem('sahraFocusSessions') || '[]'),
  focusStatsData: null,
  focusLabel: 'Study session',
  menuOpen: false,
  profileEditing: false,
  profileDraft: null,
  moreMenuOpen: false,
  entryModalOpen: false,
  notepadSearchOpen: false,
noteSearchQuery: '',
  entryDraft: null,
  todoFilter: 'All',
  moodPickerOpen: false,
  navigationHistory: [],
  assistantMessages: [
    { role: 'assistant', text: "Hi! I'm Sahra. How can I help you today?" },
  ],
  assistantLoading: false,
  assistantForceScroll: false,
  assistantGeneration: 0,
  assistantDraft: '',
  voiceListening: false,
  progressPickerOpen: false,
  progressData: null,
  progressLoading: false,
  showAllActivity: false,
  calendarCache: new Set(),
    financeView: 'dashboard',
  financeData: [],
  financeFilter: 'week',
  financeSearchQuery: '',
  financeTypeFilter: 'all',
  financeDetail: null,
  showFinanceResetConfirm: false,
  financeResetLoading: false,
  tempFinanceType: null,
  resetOptionsSelected: { tasks: false, notepad: false, expenses: false, calendar: false, progress: false, goalAchievements: false, focus: false, alarms: false },
  resetConfirmOpen: false,
  resetOptionsBusy: false,
  settingsInfoPanel: '',
  weather: { status: 'idle', data: null, locationLabel: '', error: '', updatedAt: null, requestId: 0 },
};
state.goalAchievementItems = loadGoalAchievements();

let activeRecognition = null;
let speechSilenceTimer = null;
let notificationInterval = null;
const offlineSync = new OfflineSync({ getToken: getAuthToken, baseUrl: () => String(window.SAHRA_API_BASE_URL || '').replace(/\/+$/, '') });


function applyTheme(preference = 'system', options = {}) {
  const requestedPreference = ['system', 'light', 'dark'].includes(preference) ? preference : 'system';
  const followsSystem = requestedPreference === 'system';
  const systemPrefersLight = Boolean(window.matchMedia?.('(prefers-color-scheme: light)').matches);
  const nextTheme = followsSystem ? (systemPrefersLight ? 'light' : 'dark') : requestedPreference;

  state.themePreference = requestedPreference;
  state.theme = nextTheme;
  document.documentElement.setAttribute('data-theme', nextTheme);
  document.documentElement.style.colorScheme = nextTheme;
  document.body.setAttribute('data-theme', nextTheme);
  document.body.style.colorScheme = nextTheme;
  document.body.classList.toggle('theme-light', nextTheme === 'light');
  document.body.classList.toggle('theme-dark', nextTheme === 'dark');

  // Keep the legacy effective-theme key for older app modules, while the
  // preference key records whether the user chose System, Light or Dark.
  localStorage.setItem('theme', nextTheme);
  if (options.persistPreference !== false) {
    localStorage.setItem('themePreference', requestedPreference);
  }

  const themeColor = document.querySelector('meta[name="theme-color"]');
  if (themeColor) themeColor.setAttribute('content', nextTheme === 'light' ? '#f8faff' : '#071126');
  window.dispatchEvent(new CustomEvent('daysync:theme-changed', {
    detail: { theme: nextTheme, preference: requestedPreference, followsSystem },
  }));
}

// ==========================================
// 📱 NATIVE APP UI UTILS (Replaces window.*)
// ==========================================
function showToast(message) {
  const existing = document.querySelector('.app-toast');
  if (existing) existing.remove();

  const toast = document.createElement('div');
  toast.className = 'app-toast';
  toast.textContent = message;
  document.body.appendChild(toast);

  setTimeout(() => toast.classList.add('show'), 10);
  
  setTimeout(() => {
    toast.classList.remove('show');
    setTimeout(() => toast.remove(), 300);
  }, 3000);
}

// 🚀 ADD THIS RIGHT BELOW IT: 
// This forces all default browser popups to use your custom banner instead!
window.alert = function(message) {
  showToast(message);
};

function showAppConfirm(message, onConfirm, confirmLabel = 'Delete') {
  const overlay = document.createElement('div');
  overlay.className = 'sahra-confirm-overlay';
  overlay.style.cssText = 'position:fixed; inset:0; background:rgba(0,0,0,0.7); z-index:9999; display:flex; align-items:center; justify-content:center; backdrop-filter: blur(4px);';
  
  const box = document.createElement('div');
  box.className = 'sahra-confirm-box';
  box.style.cssText = 'background:var(--panel-bg, #1a1a2e); padding:24px; border-radius:16px; width:80%; max-width:320px; text-align:center; border:1px solid rgba(255,255,255,0.1); box-shadow: 0 10px 40px rgba(0,0,0,0.5);';
  
  const text = document.createElement('p');
  text.className = 'sahra-confirm-message';
  text.textContent = message;
  text.style.cssText = 'color:white; margin-bottom:24px; font-size:1.05rem; font-weight: 500;';
  
  const btnRow = document.createElement('div');
  btnRow.style.cssText = 'display:flex; gap:12px; justify-content:center;';
  
  const cancelBtn = document.createElement('button');
  cancelBtn.textContent = 'Cancel';
  cancelBtn.type = 'button';
  cancelBtn.className = 'secondary-btn sahra-confirm-cancel';
  cancelBtn.style.flex = '1';
  
  const confirmBtn = document.createElement('button');
  confirmBtn.textContent = confirmLabel;
  confirmBtn.className = 'primary-btn compact-btn';
  confirmBtn.classList.add('sahra-confirm-submit');
  confirmBtn.style.cssText = 'flex: 1; background: #ff4757; color: white; border: none; font-weight: bold;'; 
  
  let confirmed = false;

  cancelBtn.onclick = () => overlay.remove();

confirmBtn.onclick = async () => {
  if (confirmed) return;

  confirmed = true;
  confirmBtn.disabled = true;
  confirmBtn.textContent = `${confirmLabel}…`;
  confirmBtn.style.opacity = '0.6';
  confirmBtn.style.pointerEvents = 'none';

  overlay.remove();

  await onConfirm();
};
  
  btnRow.append(cancelBtn, confirmBtn);
  box.append(text, btnRow);
  overlay.append(box);
  document.body.appendChild(overlay);
}
// ==========================================

function getStoredTheme() {
  const preference = localStorage.getItem('themePreference');
  return ['system', 'light', 'dark'].includes(preference) ? preference : 'system';
}

function bindSystemThemeUpdates() {
  const media = window.matchMedia?.('(prefers-color-scheme: light)');
  if (!media || window.__daysyncSystemThemeListenerBound) return;
  const handleSystemThemeChange = () => {
    if (state.themePreference === 'system') applyTheme('system', { persistPreference: false });
  };
  if (typeof media.addEventListener === 'function') media.addEventListener('change', handleSystemThemeChange);
  else if (typeof media.addListener === 'function') media.addListener(handleSystemThemeChange);
  window.__daysyncSystemThemeListenerBound = true;
}

function getLoginPath() {
  return window.SAHRA_IS_NATIVE ? '/login.html' : '/login';
}

function getApiUrl(path) {
  const baseUrl = String(window.SAHRA_API_BASE_URL || '').replace(/\/+$/, '');
  return baseUrl ? `${baseUrl}/${String(path).replace(/^\/+/, '')}` : path;
}

async function getAuthToken() {
  if (window.SAHRA_IS_NATIVE) {
    if (!window.SAHRA_AUTH_STORAGE) {
      throw new Error('Secure native sign-in storage is unavailable.');
    }
    return await window.SAHRA_AUTH_STORAGE.get('sahraToken');
  }
  return localStorage.getItem('sahraToken');
}

async function removeAuthToken() {
  if (window.SAHRA_IS_NATIVE) {
    if (!window.SAHRA_AUTH_STORAGE) {
      throw new Error('Secure native sign-in storage is unavailable.');
    }
    await window.SAHRA_AUTH_STORAGE.remove('sahraToken');
    return;
  }
  localStorage.removeItem('sahraToken');
}

async function apiRequestInternal(path, options = {}) {
  const token = await getAuthToken();
  const method = String(options.method || 'GET').toUpperCase();
  const isWrite = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);
  const idempotencyKey = isWrite ? (options.headers?.['Idempotency-Key'] || globalThis.crypto?.randomUUID?.() || `sahra-${Date.now()}-${Math.random().toString(36).slice(2)}`) : null;
  let response;
  let requestTimeoutId = null;
  let requestController = null;
  try {
    // GET requests must not leave a page waiting forever when a hosted API is
    // cold-starting or a mobile connection stalls. Mutations are deliberately
    // not timed out here to avoid queuing a duplicate write after an uncertain
    // server commit; writes retain their idempotency key.
    let requestSignal = options.signal;
    if (method === 'GET' && !requestSignal && typeof AbortController !== 'undefined') {
      requestController = new AbortController();
      requestSignal = requestController.signal;
      requestTimeoutId = window.setTimeout(() => requestController.abort(), 12000);
    }
    response = await fetch(getApiUrl(path), {
      ...options,
      ...(requestSignal ? { signal: requestSignal } : {}),
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {}),
        ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
  } catch (networkError) {
    if (token && state.localDatabaseReady && method === 'GET' && cleanApiPath(path) === 'api/dashboard') {
      const cached = await offlineSync.dashboardFallback(token);
      if (cached.user || Object.values(cached.data || {}).some((rows) => rows.length)) {
        showOfflineBannerOnce();
        return cached;
      }
    }

    if (token && state.localDatabaseReady && method === 'GET' && cleanApiPath(path) === 'api/transactions') {
      const cached = await offlineSync.transactionFallback(token);
      if (cached.length) { showOfflineBannerOnce(); return cached; }
    }
    if (token && isWrite && state.localDatabaseReady) {
      try {
        const queued = await offlineSync.enqueueAndApply(token, path, { ...options, method, idempotencyKey });
        showOfflineBannerOnce();
        return queued;
      } catch (queueError) {
        console.warn('Offline save could not be queued:', queueError.message);
      }
    }
    throw networkError;
  } finally {
    if (requestTimeoutId !== null) window.clearTimeout(requestTimeoutId);
  }

  const contentType = response.headers.get('content-type') || '';
  const payload = contentType.includes('application/json') ? await response.json() : await response.text();

  if (!response.ok) {
    let message = typeof payload === 'string' ? payload : payload?.message || 'Request failed';
    if (typeof message === 'string' && /<\s*(?:!doctype|html|head|body|pre)\b/i.test(message)) {
      const routeMatch = message.match(/Cannot\s+(GET|POST|PUT|PATCH|DELETE)\s+([^<\s]+)/i);
      if (routeMatch && /reset-data/i.test(routeMatch[2])) {
        message = 'The DaySync reset API is not deployed on the server yet. Push backend/routes/dashboard.js from the project root and wait for the hosted API to redeploy, then try again.';
      } else {
        message = `The server returned an unexpected HTML error (HTTP ${response.status}). Check the API deployment and try again.`;
      }
    } else if (typeof message === 'string') {
      message = message.trim().slice(0, 600);
    }
    if ([502, 503, 504].includes(response.status) && token) {
      try {
        if (state.localDatabaseReady && method === 'GET' && cleanApiPath(path) === 'api/dashboard') {
          const cached = await offlineSync.dashboardFallback(token);
          if (cached.user || Object.values(cached.data || {}).some((rows) => rows.length)) { showOfflineBannerOnce(); return cached; }
        }
        if (state.localDatabaseReady && method === 'GET' && cleanApiPath(path) === 'api/transactions') {
          const cached = await offlineSync.transactionFallback(token);
          if (cached.length) { showOfflineBannerOnce(); return cached; }
        }
        if (isWrite && state.localDatabaseReady) {
          const queued = await offlineSync.enqueueAndApply(token, path, { ...options, method, idempotencyKey });
          showOfflineBannerOnce();
          return queued;
        }
      } catch (offlineError) { console.warn('Offline fallback unavailable:', offlineError.message); }
    }
    const isExpiredSession = response.status === 401 || (
      response.status === 404 && message.toLowerCase().includes('user not found')
    );

    if (isExpiredSession) {
      await removeAuthToken();
      localStorage.removeItem('sahraUser');
      state.authenticated = false;

      if (!window.location.pathname.endsWith('/login') && !window.location.pathname.endsWith('/login.html')) {
        window.location.href = getLoginPath();
      }
    }

    const error = new Error(message);
    error.status = response.status;
    throw error;
  }

  if (token) {
    if (state.localDatabaseReady && method === 'GET' && cleanApiPath(path) === 'api/dashboard') {
      // Dashboard cache replacement can involve many SQLite records. Do not
      // hold the visible page open while refreshing this offline snapshot.
      void offlineSync.cacheDashboard(token, payload)
        .catch((cacheError) => console.warn('Dashboard cache update failed:', cacheError.message));
    } else if (state.localDatabaseReady && method === 'GET' && cleanApiPath(path) === 'api/transactions') {
      void offlineSync.cacheTransactions(token, Array.isArray(payload) ? payload : (payload.transactions || []))
        .catch((cacheError) => console.warn('Transaction cache update failed:', cacheError.message));
    } else if (isWrite && state.localDatabaseReady) {
      // The server has already committed the operation. Keep the UI responsive
      // by updating the local mirror and retrying the outbox after returning it.
      void offlineSync.cacheSuccessfulMutation(token, path, { ...options, method }, payload)
        .then(() => {
          if (globalThis.navigator?.onLine) {
            void offlineSync.flush(token).catch((error) => console.warn('Offline sync retry failed:', error.message));
          }
        })
        .catch((cacheError) => console.warn('Local cache update failed:', cacheError.message));
    }
  }
  return payload;
}

async function apiRequest(path, options = {}) {
  const method = String(options.method || 'GET').toUpperCase();
  if (method !== 'GET' || options.signal) return apiRequestInternal(path, options);

  const token = await getAuthToken();
  const key = `${token || 'anonymous'}:${cleanApiPath(path)}:${String(path)}`;
  const existing = inflightGetRequests.get(key);
  if (existing) return existing;

  const request = apiRequestInternal(path, options)
    .finally(() => {
      if (inflightGetRequests.get(key) === request) {
        inflightGetRequests.delete(key);
      }
    });
  inflightGetRequests.set(key, request);
  return request;
}

function cleanApiPath(path) { return String(path || '').split('?')[0].replace(/^\/+/, ''); }
let offlineBannerShown = false;
function showOfflineBannerOnce() {
  // Keep connectivity handling silent; normal save confirmations remain visible.
}
window.addEventListener('online', async () => {
  offlineBannerShown = false;
  try {
    const token = await getAuthToken();
    if (state.localDatabaseReady && token) await offlineSync.flush(token);
    await loadDashboardData({ skipLocalSync: !state.localDatabaseReady });
    if (state.localDatabaseReady) await fetchFinanceData();
  } catch (error) { console.warn('Reconnect sync failed:', error.message); }
});

function goalReminderId(goalId) {
  let hash=2166136261; for (const ch of String(goalId||'')) { hash^=ch.charCodeAt(0); hash=Math.imul(hash,16777619); }
  return 200000 + (hash >>> 0) % 500000;
}
async function syncGoalReminder(goal) {
  if (!window.Capacitor?.isNativePlatform?.()) return;
  const id=goalReminderId(goal.id);
  try {
    await LocalNotifications.cancel({ notifications:[{ id }] });
    if (!goal.reminderTime || goal.status==='Completed') return;
    let permission=await LocalNotifications.checkPermissions();
    if (permission.display!=='granted') permission=await LocalNotifications.requestPermissions();
    if (permission.display!=='granted') { showToast('Goal saved. Enable notifications to receive reminders.'); return; }
    const [hour,minute]=String(goal.reminderTime).split(':').map(Number);
    if (!Number.isInteger(hour)||!Number.isInteger(minute)) return;
    const schedule={ on:{hour,minute}, every: goal.frequency==='Weekly'?'week':goal.frequency==='Monthly'?'month':'day', allowWhileIdle:true };
    if (goal.frequency==='Weekly') schedule.on.weekday=(new Date(`${goal.targetDate}T12:00:00`).getDay()+1);
    if (goal.frequency==='Monthly') schedule.on.day=Math.min(28,Number(String(goal.targetDate).slice(8,10))||1);
    await LocalNotifications.schedule({ notifications:[{ id,title:`Goal reminder: ${goal.title}`,body:`Take one small step toward your ${goal.frequency.toLowerCase()} goal.`,schedule,extra:{type:'goal-reminder',goalId:goal.id} }] });
  } catch (error) { console.warn('Could not schedule goal reminder:',error.message); }
}

function normalizeGoalAchievementIdentity(value) {
  return String(value || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_');
}

// Earlier app versions could save this page's goals using a username or email
// before the server supplied the stable Mongo account ID. Read every identity
// key belonging to the current signed-in profile and migrate those rows to the
// canonical account-ID key. This prevents existing goals disappearing from
// Settings/Reset after the profile gains a server ID.
function goalAchievementStorageKeys() {
  const users = [state.user || {}];
  try {
    const storedUser = JSON.parse(localStorage.getItem('sahraUser') || 'null');
    if (storedUser && typeof storedUser === 'object') users.push(storedUser);
  } catch (_) {}

  const identities = [];
  for (const user of users) {
    for (const field of ['id', '_id', 'email', 'username', 'name']) {
      const value = normalizeGoalAchievementIdentity(user?.[field]);
      if (value && !identities.includes(value)) identities.push(value);
    }
  }
  if (!identities.length && !state.authenticated) identities.push('guest');
  const keys = identities.map((identity) => `daysyncGoalAchievements:${identity}`);
  return [...new Set(keys)];
}

function goalAchievementStorageKey() {
  const user = state.user || {};
  let identity = user.id || user._id || user.email || user.username || user.name;
  if (!identity) {
    try {
      const storedUser = JSON.parse(localStorage.getItem('sahraUser') || 'null');
      identity = storedUser?.id || storedUser?._id || storedUser?.email || storedUser?.username || storedUser?.name;
    } catch (_) {}
  }
  return `daysyncGoalAchievements:${normalizeGoalAchievementIdentity(identity || 'guest')}`;
}

function loadGoalAchievements() {
  const keys = goalAchievementStorageKeys();
  const rows = [];
  for (const key of keys) {
    try {
      const value = JSON.parse(localStorage.getItem(key) || '[]');
      if (Array.isArray(value)) rows.push(...value);
    } catch (error) {
      console.warn(`Could not read saved Goal & Achievements data from ${key}:`, error.message);
    }
  }
  const merged = typeof mergeGoalAchievementRecords === 'function'
    ? mergeGoalAchievementRecords(rows, [])
    : [...new Map(rows.filter((row) => row?.id != null).map((row) => [String(row.id), row])).values()];

  // Migrate all legacy user-name/email keys to the current canonical key.
  if (keys.length && rows.length) {
    const primaryKey = goalAchievementStorageKey();
    try {
      localStorage.setItem(primaryKey, JSON.stringify(merged));
      for (const key of keys) if (key !== primaryKey) localStorage.removeItem(key);
    } catch (error) {
      console.warn('Could not migrate legacy Goal & Achievements storage:', error.message);
    }
  }
  return merged;
}
function writeGoalAchievementsLocally(items) {
  state.goalAchievementItems = Array.isArray(items) ? items : [];
  state.data.goalAchievements = state.goalAchievementItems;
  try {
    localStorage.setItem(goalAchievementStorageKey(), JSON.stringify(state.goalAchievementItems));
    return true;
  } catch (_) {
    showToast('Could not save goals on this device. Check available storage.');
    return false;
  }
}

function saveGoalAchievements(items) {
  // Read the last persisted snapshot, rather than the in-memory objects: progress
  // logging updates a goal object in place before this function is called.
  const previous = loadGoalAchievements();
  const previousById = new Map(previous.filter((goal) => goal?.id).map((goal) => [String(goal.id), goal]));
  const stamp = new Date().toISOString();
  const stripSyncFields = (goal) => {
    const copy = { ...(goal || {}) };
    delete copy.updatedAt;
    delete copy._offlinePending;
    return copy;
  };
  const next = (Array.isArray(items) ? items : []).map((goal) => {
    const before = previousById.get(String(goal?.id || ''));
    const changed = !before || JSON.stringify(stripSyncFields(before)) !== JSON.stringify(stripSyncFields(goal));
    return { ...goal, updatedAt: changed ? stamp : (goal.updatedAt || before?.updatedAt || stamp) };
  });
  if (!writeGoalAchievementsLocally(next)) return false;

  // Goal & Achievements is a separate account-scoped collection. PUT uses the
  // stable client goal ID so online and offline edits update one record rather
  // than creating duplicates. apiRequest queues writes when the device is offline.
  if (state.authenticated) {
    const nextIds = new Set(next.map((goal) => String(goal.id)));
    for (const goal of next) {
      if (!goal?.id) continue;
      const before = previousById.get(String(goal.id));
      if (before && JSON.stringify(stripSyncFields(before)) === JSON.stringify(stripSyncFields(goal))) continue;
      void apiRequest(`/api/goal-achievements/${encodeURIComponent(goal.id)}`, {
        method: 'PUT',
        body: JSON.stringify(goal),
      }).catch((error) => console.warn('Goal & Achievements sync is pending:', error.message));
    }
    for (const oldGoal of previous) {
      if (!oldGoal?.id || nextIds.has(String(oldGoal.id))) continue;
      void apiRequest(`/api/goal-achievements/${encodeURIComponent(oldGoal.id)}`, { method: 'DELETE' })
        .catch((error) => console.warn('Goal deletion sync is pending:', error.message));
    }
  }
  return true;
}

function mergeGoalAchievementRecords(localRows, serverRows) {
  const byId = new Map();
  const timestamp = (row) => {
    const parsed = Date.parse(row?.updatedAt || row?.createdAt || 0);
    return Number.isFinite(parsed) ? parsed : 0;
  };
  for (const row of [...(Array.isArray(localRows) ? localRows : []), ...(Array.isArray(serverRows) ? serverRows : [])]) {
    if (!row || row.id == null) continue;
    const id = String(row.id);
    const existing = byId.get(id);
    if (!existing) { byId.set(id, { ...row, id }); continue; }
    const localIsNewer = timestamp(row) >= timestamp(existing);
    const newer = localIsNewer ? row : existing;
    const older = localIsNewer ? existing : row;
    const logs = new Map();
    for (const log of [...(Array.isArray(older.logs) ? older.logs : []), ...(Array.isArray(newer.logs) ? newer.logs : [])]) {
      const logId = String(log?.id || `${log?.date || ''}:${log?.amount || ''}:${log?.createdAt || ''}`);
      logs.set(logId, { ...(logs.get(logId) || {}), ...log });
    }
    byId.set(id, {
      ...older,
      ...newer,
      id,
      createdAt: [older.createdAt, newer.createdAt].filter(Boolean).sort()[0] || newer.createdAt,
      updatedAt: new Date(Math.max(timestamp(older), timestamp(newer)) || Date.now()).toISOString(),
      current: Math.max(Number(older.current) || 0, Number(newer.current) || 0),
      xp: Math.max(Number(older.xp) || 0, Number(newer.xp) || 0),
      currentStreak: Number(newer.currentStreak ?? older.currentStreak) || 0,
      bestStreak: Math.max(Number(older.bestStreak) || 0, Number(newer.bestStreak) || 0),
      logs: [...logs.values()].sort((a, b) => String(a.createdAt || a.date || '').localeCompare(String(b.createdAt || b.date || ''))),
    });
  }
  return [...byId.values()].sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}

async function syncGoalAchievementsWithServer(serverRows = []) {
  const localRows = loadGoalAchievements();
  const merged = mergeGoalAchievementRecords(localRows, serverRows);
  if (!writeGoalAchievementsLocally(merged)) return { synced: 0, pending: true };
  if (!state.authenticated) return { synced: 0, pending: false };

  let synced = 0;
  for (const goal of merged) {
    if (!goal?.id) continue;
    try {
      await apiRequest(`/api/goal-achievements/${encodeURIComponent(goal.id)}`, {
        method: 'PUT',
        body: JSON.stringify(goal),
      });
      synced += 1;
    } catch (error) {
      console.warn('Goal & Achievements sync will retry:', error.message);
    }
  }
  return { synced, pending: !globalThis.navigator?.onLine };
}
function goalPeriodKey(dateValue, frequency) {
  const d = new Date(`${String(dateValue || formatDateKey(new Date())).slice(0,10)}T12:00:00`);
  if (Number.isNaN(d.getTime())) return formatDateKey(new Date());
  if (frequency === 'Weekly') { const day=(d.getDay()+6)%7; d.setDate(d.getDate()-day); return `W:${formatDateKey(d)}`; }
  if (frequency === 'Monthly') return `M:${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;
  return `D:${formatDateKey(d)}`;
}
function goalPeriodOrdinal(key, frequency) {
  const value=String(key||'').slice(2);
  if (frequency==='Monthly') { const [year,month]=value.split('-').map(Number); return year*12+(month||1)-1; }
  const date=new Date(`${value}T12:00:00`);
  if (Number.isNaN(date.getTime())) return -1;
  return Math.floor(Date.UTC(date.getFullYear(),date.getMonth(),date.getDate())/86400000);
}
function refreshGoalStreak(goal) {
  const keys=[...new Set((goal.logs||[]).map(log=>goalPeriodKey(log.date,goal.frequency)))].sort((a,b)=>goalPeriodOrdinal(a,goal.frequency)-goalPeriodOrdinal(b,goal.frequency));
  const ordinals=[...new Set(keys.map(key=>goalPeriodOrdinal(key,goal.frequency)))].sort((a,b)=>a-b);
  let best=0,run=0,prior=null;
  for (const ordinal of ordinals) { run=prior!==null && ordinal===prior+1 ? run+1 : 1; best=Math.max(best,run); prior=ordinal; }
  const current=goalPeriodOrdinal(goalPeriodKey(formatDateKey(new Date()),goal.frequency),goal.frequency);
  const previous=current-1;
  let streak=0,expected=ordinals.includes(current)?current:previous;
  if (ordinals.includes(expected)) { for(let i=ordinals.length-1;i>=0;i--) { if(ordinals[i]===expected){streak++;expected--;} else if(ordinals[i]<expected) break; } }
  goal.currentStreak=streak; goal.bestStreak=Math.max(Number(goal.bestStreak)||0,best,streak);
}
function goalAchievementProgress(goal) { return Math.max(0, Math.min(100, Math.round((Number(goal.current)||0) / Math.max(1, Number(goal.target)||1) * 100))); }
function renderGoalAchievementsPage() {
  const goals = Array.isArray(state.goalAchievementItems) ? state.goalAchievementItems : [];
  const filter = state.goalAchievementFilter || 'All';
  const effectiveStatus = (g) => g.status === 'Completed' ? 'Completed' : (g.targetDate < formatDateKey(new Date()) ? 'Overdue' : 'Active');
  const visible = goals.filter((g) => filter === 'All' || effectiveStatus(g) === filter);
  const totalXp = goals.reduce((n,g)=>n+(Number(g.xp)||0),0);
  const completed = goals.filter(g=>g.status==='Completed').length;
  const bestStreak = goals.reduce((n,g)=>Math.max(n,Number(g.bestStreak)||0),0);
  const esc = escapeHtml;
  return `<section class="screen ga-screen" aria-label="Goal and Achievements">
    <header class="ga-header daysync-common-header"><button type="button" class="daysync-page-back-button" data-action="ga-back" aria-label="Back" title="Back">‹</button><div class="ga-heading"><p class="ga-eyebrow">PLAN · PROGRESS · ACHIEVE</p><h1>Goal &amp; Achievements</h1><p>Small steps, meaningful progress.</p></div><span class="ga-header-icon" aria-hidden="true">✦</span></header>
    <div class="ga-summary-grid"><article class="ga-summary-card"><span>Goals completed</span><strong>${completed}</strong></article><article class="ga-summary-card"><span>Total XP</span><strong>${totalXp.toLocaleString()}</strong></article><article class="ga-summary-card"><span>Best streak</span><strong>🔥 ${bestStreak}</strong></article></div>
    <section class="ga-panel ga-add-goal-panel">
      <div class="ga-section-heading"><div><h2>Set a new goal</h2><p>Create a goal, choose a target and build a routine that works for you.</p></div><span class="ga-panel-symbol" aria-hidden="true">＋</span></div>
      <button type="button" class="ga-button ga-button-primary ga-add-goal-button" data-action="ga-open-create">＋ Add Goal</button>
    </section>
    <section class="ga-goals-section"><div class="ga-section-heading"><div><h2>Your goals</h2><p>${goals.length} saved ${goals.length===1?'goal':'goals'}</p></div></div><div class="ga-filters" role="group" aria-label="Filter goals">${['All','Active','Completed','Overdue'].map(f=>`<button type="button" data-action="ga-filter" data-filter="${f}" class="ga-filter ${filter===f?'active':''}" aria-pressed="${filter===f}">${f}</button>`).join('')}</div>
      ${visible.length ? `<div class="ga-goal-list">${visible.map(goal=>{ const progress=goalAchievementProgress(goal); const overdue=goal.status!=='Completed'&&goal.targetDate<formatDateKey(new Date()); const status=goal.status==='Completed'?'Completed':overdue?'Overdue':'Active'; const days=Math.ceil((new Date(`${goal.targetDate}T23:59:59`).getTime()-Date.now())/86400000); const logs=Array.isArray(goal.logs)?goal.logs:[]; return `<article class="ga-goal-card ${status==='Completed'?'is-complete':''}"><div class="ga-goal-top"><span class="ga-category-chip">${esc(goal.category||'Personal')}</span><span class="ga-status-chip ${status.toLowerCase()}">${status}</span></div><h3>${esc(goal.title)}</h3>${goal.description?`<p class="ga-goal-description">${esc(goal.description)}</p>`:''}<div class="ga-progress-row"><div class="ga-progress-ring" style="--ga-progress:${progress}%" role="img" aria-label="${progress}% complete"><div><strong>${progress}%</strong></div></div><div class="ga-progress-copy"><strong>${Number(goal.current)||0} / ${Number(goal.target)||1} ${esc(goal.unit||'items')}</strong><span>${status==='Completed'?'Goal achieved!':days<0?`${Math.abs(days)} days overdue`:days===0?'Due today':`${days} days left`}</span><div class="ga-progress-track"><span style="width:${progress}%"></span></div></div></div><div class="ga-goal-stats"><span>🔥 <strong>${Number(goal.currentStreak)||0}</strong> streak</span><span>🏆 <strong>${Number(goal.bestStreak)||0}</strong> best</span><span>✨ <strong>${Number(goal.xp)||0}</strong> XP</span><span>📅 ${esc(goal.frequency)}</span></div>${status!=='Completed'?`<form class="ga-log-form" data-form="goal-progress" data-goal-id="${esc(goal.id)}"><label><span class="sr-only">Progress to add</span><input type="number" name="amount" min="1" max="1000000" value="1" required aria-label="Progress amount" /></label><button class="ga-button ga-button-primary" type="submit">＋ Add progress</button></form>`:'<p class="ga-complete-note">✓ Completed — keep this achievement as a reminder of what you can do.</p>'}<div class="ga-card-actions"><button type="button" data-action="ga-edit" data-goal-id="${esc(goal.id)}">Edit</button><button type="button" data-action="ga-delete" data-goal-id="${esc(goal.id)}">Delete</button></div></article>`;}).join('')}</div>` : `<div class="ga-empty-state"><span>✦</span><h3>${goals.length?'No goals in this filter yet':'Your next achievement starts here'}</h3><p>${goals.length?'Choose another filter to see your goals.':'Create a goal above, then record small steps to watch your progress ring grow.'}</p></div>`}
    </section></section>`;
}


function renderGoalCreatePage() {
  const today = formatDateKey(new Date());
  const defaultTargetDate = formatDateKey(new Date(Date.now() + 30 * 86400000));
  return `<section class="screen ga-screen ga-create-screen" aria-label="Create a Goal">
    <header class="ga-header daysync-common-header"><button type="button" class="daysync-page-back-button" data-action="ga-back" aria-label="Back" title="Back">‹</button><div class="ga-heading"><p class="ga-eyebrow">PLAN · PROGRESS · ACHIEVE</p><h1>Create a Goal</h1><p>Turn a small intention into a meaningful achievement.</p></div><span class="ga-header-icon" aria-hidden="true">＋</span></header>
    <section class="ga-panel ga-create-panel"><div class="ga-section-heading"><div><h2>Create a goal</h2><p>Choose a target and build a routine that works for you.</p></div><span class="ga-panel-symbol" aria-hidden="true">✦</span></div>
      <form class="ga-form" data-form="goal-achievement">
        <label class="ga-field ga-field-wide"><span>Goal name *</span><input name="title" maxlength="90" required placeholder="e.g. Learn Java programming" /></label>
        <label class="ga-field ga-field-wide"><span>Description <small>Optional</small></span><textarea name="description" maxlength="240" rows="2" placeholder="Why does this goal matter?"></textarea></label>
        <div class="ga-field-row"><label class="ga-field"><span>Target amount *</span><input name="target" type="number" min="1" max="1000000" required value="30" /></label><label class="ga-field"><span>Unit</span><select name="unit"><option value="sessions">Sessions</option><option value="minutes">Minutes</option><option value="pages">Pages</option><option value="tasks">Tasks</option><option value="items">Items</option></select></label></div>
        <div class="ga-field-row"><label class="ga-field"><span>Target date *</span><input name="targetDate" type="date" required min="${today}" value="${defaultTargetDate}" /></label><label class="ga-field"><span>Frequency</span><select name="frequency"><option>Daily</option><option>Weekly</option><option>Monthly</option></select></label></div>
        <div class="ga-field-row"><label class="ga-field"><span>Reminder time <small>Optional</small></span><input name="reminderTime" type="time" /></label><label class="ga-field"><span>Category</span><select name="category"><option>Learning</option><option>Health</option><option>Career</option><option>Personal</option><option>Finance</option></select></label></div>
        <div class="ga-form-actions"><button type="button" class="ga-button ga-button-quiet" data-action="ga-cancel-create">Cancel</button><button type="submit" class="ga-button ga-button-primary">＋ Save goal</button></div>
      </form><p class="ga-helper">Progress logs earn 10 XP each. Repeated logs in the same period earn XP, but only one period counts toward a streak.</p>
    </section>
  </section>`;
}

function renderGoalEditPage() {
  const goals = Array.isArray(state.goalAchievementItems) ? state.goalAchievementItems : [];
  const goal = goals.find((item) => String(item.id) === String(state.goalAchievementEditingId));
  if (!goal) return '';
  const esc = escapeHtml;
  const units = ['sessions', 'minutes', 'pages', 'tasks', 'items'];
  const categories = ['Learning', 'Health', 'Career', 'Personal', 'Finance'];
  const selectedUnit = units.includes(goal.unit) ? goal.unit : 'items';
  const selectedCategory = categories.includes(goal.category) ? goal.category : 'Personal';
  const frequency = ['Daily', 'Weekly', 'Monthly'].includes(goal.frequency) ? goal.frequency : 'Daily';
  return `<section class="screen ga-screen ga-edit-screen" aria-label="Edit Goal">
    <header class="ga-header daysync-common-header"><button type="button" class="daysync-page-back-button" data-action="ga-back" aria-label="Back" title="Back">‹</button><div class="ga-heading"><p class="ga-eyebrow">PLAN · PROGRESS · ACHIEVE</p><h1>Edit Goal</h1><p>Update your goal details and keep your progress.</p></div><span class="ga-header-icon" aria-hidden="true">✦</span></header>
    <section class="ga-panel ga-edit-panel"><div class="ga-section-heading"><div><h2>Update goal details</h2><p>Progress, logs, XP, streaks and achievement history stay unchanged.</p></div><span class="ga-panel-symbol" aria-hidden="true">✎</span></div>
      <form class="ga-form" data-form="goal-achievement-edit">
        <label class="ga-field ga-field-wide"><span>Goal name *</span><input name="title" maxlength="90" required value="${esc(goal.title || '')}" placeholder="e.g. Learn Java programming" /></label>
        <label class="ga-field ga-field-wide"><span>Description <small>Optional</small></span><textarea name="description" maxlength="240" rows="2" placeholder="Why does this goal matter?">${esc(goal.description || '')}</textarea></label>
        <div class="ga-field-row"><label class="ga-field"><span>Target amount *</span><input name="target" type="number" min="1" max="1000000" required value="${Math.max(1, Number(goal.target) || 1)}" /></label><label class="ga-field"><span>Unit</span><select name="unit">${units.map((unit) => `<option value="${unit}" ${unit === selectedUnit ? 'selected' : ''}>${unit.charAt(0).toUpperCase() + unit.slice(1)}</option>`).join('')}</select></label></div>
        <div class="ga-field-row"><label class="ga-field"><span>Target date *</span><input name="targetDate" type="date" required value="${esc(goal.targetDate || '')}" /></label><label class="ga-field"><span>Frequency</span><select name="frequency">${['Daily', 'Weekly', 'Monthly'].map((value) => `<option ${value === frequency ? 'selected' : ''}>${value}</option>`).join('')}</select></label></div>
        <div class="ga-field-row"><label class="ga-field"><span>Reminder time <small>Optional</small></span><input name="reminderTime" type="time" value="${esc(goal.reminderTime || '')}" /></label><label class="ga-field"><span>Category</span><select name="category">${categories.map((value) => `<option ${value === selectedCategory ? 'selected' : ''}>${value}</option>`).join('')}</select></label></div>
        <div class="ga-form-actions"><button type="button" class="ga-button ga-button-quiet" data-action="ga-cancel-edit">Cancel</button><button type="submit" class="ga-button ga-button-primary">Save Changes</button></div>
      </form>
    </section>
  </section>`;
}

function renderMenuPage() {
  return `
    <section class="screen menu-screen" aria-label="Menu">
      <header class="menu-page-heading">
        <h1>Menu</h1>
        <p>Choose a feature</p>
      </header>
      <div class="more-menu-panel menu-page-options" role="navigation" aria-label="Menu options">
        <button class="menu-item" type="button" data-view="goal-achievements">🎯 Goal &amp; Achievements</button>
        <button class="menu-item" type="button" data-view="tasks">✅ To Do List</button>
        <button class="menu-item" type="button" data-view="vault">📝 Notepad (Vault)</button>
        <button class="menu-item" type="button" data-view="finance">💰 Expense Tracker</button>
        <button class="menu-item" type="button" data-view="focus">⏱️ Focus Timer</button>
        <button class="menu-item" type="button" data-view="alarm">⏰ Alarm Clock</button>
        <button class="menu-item" type="button" data-view="progress">📈 Progress &amp; Stats</button>
        <button class="menu-item" type="button" data-view="settings">⚙️ Settings</button>
      </div>
    </section>
  `;
}

function renderAlarmClockPage() {
  const alarms = Array.isArray(state.alarmItems) ? [...state.alarmItems].sort((a, b) => Number(b.id) - Number(a.id)).slice(0, 10) : [];
  const escAlarm = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const formatAlarm12 = (value) => { const [h,m] = String(value || '07:00').split(':').map(Number); return `${String((h % 12) || 12).padStart(2,'0')}:${String(m || 0).padStart(2,'0')} ${h >= 12 ? 'PM' : 'AM'}`; };
  const renderPickerOptions = (picker, values, selected) => values.map((value) => {
    const option = String(value);
    const active = option === String(selected);
    const label = picker === 'hour' ? option.padStart(2, '0') : option;
    return `<button type="button" class="daysync-alarm-option${active ? ' is-selected' : ''}" data-action="alarm-picker-select" data-picker="${picker}" data-value="${option}" aria-pressed="${active}">${label}</button>`;
  }).join('');
  return `
    <section class="screen daysync-alarm-screen" aria-label="Alarm Clock">
      <header class="daysync-alarm-header daysync-common-header">
        <button type="button" class="daysync-page-back-button" data-action="alarm-back" aria-label="Back">‹</button>
        <div><p class="daysync-eyebrow">WAKE UP · STAY ON TIME</p><h1>Alarm Clock</h1></div><span aria-hidden="true">⏰</span>
      </header>
      <section class="daysync-alarm-panel">
        <h2>Create an alarm</h2>
        <form id="daysync-alarm-form" class="daysync-alarm-form">
          <fieldset class="daysync-alarm-time-picker">
            <legend>Alarm time</legend>
            <div class="daysync-alarm-time-field daysync-alarm-hour-field"><span>HOUR</span><button type="button" class="daysync-alarm-time-value" data-action="alarm-picker-toggle" data-picker="hour" aria-label="Alarm hour, 07" aria-expanded="false" aria-controls="daysync-alarm-picker-options">07</button><input type="hidden" name="hour12" value="7"></div>
            <span class="daysync-alarm-time-colon" aria-hidden="true">:</span>
            <div class="daysync-alarm-time-field daysync-alarm-minute-field"><span>MINUTE</span><button type="button" class="daysync-alarm-time-value" data-action="alarm-picker-toggle" data-picker="minute" aria-label="Alarm minute, 00" aria-expanded="false" aria-controls="daysync-alarm-picker-options">00</button><input type="hidden" name="minute" value="00"></div>
            <div class="daysync-alarm-time-field daysync-alarm-period-field"><span>PERIOD</span><button type="button" class="daysync-alarm-time-value" data-action="alarm-picker-toggle" data-picker="ampm" aria-label="AM or PM, AM" aria-expanded="false" aria-controls="daysync-alarm-picker-options">AM</button><input type="hidden" name="ampm" value="AM"></div>
            <div id="daysync-alarm-picker-options" class="daysync-alarm-picker-options" data-alarm-options hidden>
              <div class="daysync-alarm-option-grid" data-alarm-option-list="hour" role="group" aria-label="Select hour" hidden>${renderPickerOptions('hour', Array.from({length:12}, (_, index) => index + 1), 7)}</div>
              <div class="daysync-alarm-option-grid daysync-alarm-minute-options" data-alarm-option-list="minute" role="group" aria-label="Select minute" hidden>${renderPickerOptions('minute', Array.from({length:60}, (_, index) => String(index).padStart(2, '0')), '00')}</div>
              <div class="daysync-alarm-option-grid daysync-alarm-period-options" data-alarm-option-list="ampm" role="group" aria-label="Select AM or PM" hidden>${renderPickerOptions('ampm', ['AM', 'PM'], 'AM')}</div>
            </div>
          </fieldset>
          <label>Label<input name="label" type="text" maxlength="48" placeholder="Wake up" value="Wake up"></label>
          <label class="daysync-alarm-repeat"><input name="daily" type="checkbox"> Repeat every day</label>
          <button class="daysync-alarm-save" type="submit">＋ Save alarm</button>
        </form>
      </section>
      <section class="daysync-alarm-panel"><div class="daysync-alarm-list-heading"><h2>Your alarms</h2><span>Latest ${alarms.length} alarms</span></div>
        ${alarms.length ? `<div class="daysync-alarm-list">${alarms.map((a) => `<article class="daysync-alarm-row"><div><strong>${escAlarm(formatAlarm12(a.time))}</strong><span>${escAlarm(a.label || 'Alarm')} · ${a.daily ? 'Every day' : 'Once'}</span></div><button type="button" data-action="alarm-delete" data-alarm-id="${escAlarm(a.id)}" aria-label="Delete alarm">Delete</button></article>`).join('')}</div>` : '<p class="daysync-alarm-empty">No alarms yet. Create one above.</p>'}
      </section>
    </section>`;
}

function renderAlarmRingingOverlay() {
  let alarm = null;
  try { alarm = JSON.parse(localStorage.getItem('daysyncPendingAlarmOpen') || 'null'); } catch (_) {}
  if (!alarm) return '';
  const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const [hour, minute] = String(alarm.time || '07:00').split(':').map(Number);
  const time = `${String((hour % 12) || 12).padStart(2, '0')}:${String(minute || 0).padStart(2, '0')} ${hour >= 12 ? 'PM' : 'AM'}`;
  return `<div class="daysync-alarm-ringing-backdrop" role="alertdialog" aria-modal="true" aria-label="Alarm ringing"><section class="daysync-alarm-ringing-card"><p class="daysync-alarm-ringing-brand">DAYSYNC ALARM</p><strong class="daysync-alarm-ringing-time">${escape(time)}</strong><h2>${escape(alarm.label || 'Alarm')}</h2><p>Your scheduled alarm is ringing</p><div class="daysync-alarm-ringing-actions"><button type="button" data-action="alarm-dismiss" aria-label="Stop alarm">■<span>Stop</span></button><button type="button" data-action="alarm-snooze" aria-label="Snooze for one minute">◷<span>Snooze 1 min</span></button></div></section></div>`;
}

function renderSettingsPage() {
  const isLightTheme = state.theme === 'light';
  const themePreference = ['system', 'light', 'dark'].includes(state.themePreference) ? state.themePreference : 'system';
  const appearanceIcon = themePreference === 'system' ? '📱' : (isLightTheme ? '☀️' : '🌙');
  const appearanceLabel = themePreference === 'system'
    ? `System theme · follows device (${isLightTheme ? 'Light' : 'Dark'})`
    : `${isLightTheme ? 'Light' : 'Dark'} theme enabled`;
  const notificationsEnabled = areDeviceNotificationsEnabled();
  const tasksCount = Array.isArray(state.data?.tasks) ? state.data.tasks.length : 0;
  const notesCount = (Array.isArray(state.data?.assets) && state.data.assets.length)
    ? state.data.assets.length : (Array.isArray(state.data?.notes) ? state.data.notes.length : 0);
  const eventsCount = (state.data?.events?.length || 0) + (state.data?.reminders?.length || 0);
  const expensesCount = (Array.isArray(state.financeData) && state.financeData.length)
    ? state.financeData.length : ((state.data?.expenses?.length || 0) + (state.data?.subscriptions?.length || 0));
  const progressCount = (state.data?.goals?.length || 0) + (state.data?.habits?.length || 0) + (state.data?.habitLogs?.length || 0) + (state.data?.moods?.length || 0);
  const goalAchievementRecords = getGoalAchievementRecordsForReset();
  const goalAchievementCount = goalAchievementRecords.length;
  const achievementCount = goalAchievementRecords.filter((goal) => goal.status === 'Completed' || Number(goal.current || 0) >= Number(goal.target || 1)).length;
  const focusCount = Array.isArray(state.focusSessions) ? state.focusSessions.length : 0;
  return `
    <section class="screen daysync-settings-screen" aria-label="DaySync settings">
      <header class="daysync-settings-header daysync-common-header">
        <button class="daysync-settings-back daysync-page-back-button" type="button" data-action="settings-back" aria-label="Back">‹</button>
        <div class="daysync-settings-mark" aria-hidden="true">☷</div>
        <div class="daysync-settings-title"><h1>Settings</h1><p>Personalize your DaySync experience</p></div>
      </header>
      <section class="daysync-settings-group" aria-labelledby="settings-personalization-heading">
        <p class="daysync-settings-section-label" id="settings-personalization-heading">PERSONALIZATION</p>
        <div class="daysync-settings-list">
          <button class="daysync-setting-row" type="button" data-menu-action="toggle-theme">
            <span class="daysync-setting-icon">${appearanceIcon}</span><span class="daysync-setting-copy"><strong>Appearance</strong><small>${appearanceLabel} · Tap to change</small></span>
          </button>
          <button class="daysync-setting-row" type="button" data-menu-action="profile">
            <span class="daysync-setting-icon">♙</span><span class="daysync-setting-copy"><strong>Profile</strong><small>${escapeHtml(state.user?.name || 'Your personal information')}</small></span><span class="daysync-setting-trail">›</span>
          </button>
          <button class="daysync-setting-row" type="button" data-menu-action="notifications" role="switch" aria-checked="${notificationsEnabled}" aria-label="Notifications ${notificationsEnabled ? 'on' : 'off'}">
            <span class="daysync-setting-icon">♧</span><span class="daysync-setting-copy"><strong>Notifications</strong><small>${notificationsEnabled ? 'Device permission granted' : 'Manage task, event and focus reminders'}</small></span><span class="daysync-settings-switch ${notificationsEnabled ? 'is-on' : ''}" aria-hidden="true"><span></span></span>
          </button>
        </div>
      </section>
      <section class="daysync-settings-group" aria-labelledby="settings-data-heading">
        <p class="daysync-settings-section-label" id="settings-data-heading">APP &amp; DATA</p>
        <div class="daysync-settings-list">
          <button class="daysync-setting-row" type="button" data-menu-action="sync-now">
            <span class="daysync-setting-icon">⟳</span><span class="daysync-setting-copy"><strong>Data &amp; Sync</strong><small>${tasksCount} tasks · ${notesCount} notes · ${expensesCount} transactions · ${eventsCount} calendar items</small><small class="daysync-setting-subline">${progressCount} progress records · ${goalAchievementCount} goals · ${achievementCount} achievements · ${focusCount} focus sessions · Tap to sync now</small></span><span class="daysync-setting-trail">›</span>
          </button>
          <button class="daysync-setting-row" type="button" data-menu-action="privacy-security" aria-expanded="${state.settingsInfoPanel === 'privacy' ? 'true' : 'false'}">
            <span class="daysync-setting-icon">◇</span><span class="daysync-setting-copy"><strong>Privacy &amp; Security</strong><small>Account-scoped data and device permissions</small></span><span class="daysync-setting-trail">${state.settingsInfoPanel === 'privacy' ? '⌄' : '›'}</span>
          </button>
          ${state.settingsInfoPanel === 'privacy' ? `<div class="daysync-settings-detail-panel" role="group" aria-label="Privacy and device permissions"><strong>Your account and device</strong><p>DaySync requests access only when a feature needs it. Location is used to find local weather. Your saved records are associated with your signed-in account; sign out on shared devices.</p><div class="daysync-settings-detail-actions"><button class="daysync-settings-detail-action" type="button" data-action="open-location-permission-settings"><strong>Location permissions</strong><small>Manage location access for local weather</small></button><button class="daysync-settings-detail-action" type="button" data-action="open-notification-permission-settings"><strong>Notification permissions</strong><small>Manage task, event and focus reminders</small></button><button class="daysync-settings-detail-action" type="button" data-menu-action="exact-alarms"><strong>Timer alarms</strong><small>Manage precise Focus Timer alarms on Android</small></button></div></div>` : ''}
          <button class="daysync-setting-row daysync-setting-row-danger" type="button" data-action="open-reset-options">
            <span class="daysync-setting-icon daysync-danger-icon">⚠</span><span class="daysync-setting-copy"><strong>Reset Options</strong><small>Review saved data by section and date before deleting</small></span><span class="daysync-setting-trail">›</span>
          </button>
        </div>
      </section>
      <p class="daysync-settings-section-label">ABOUT DAYSYNC</p>
      <section class="daysync-about-card"><div class="daysync-about-top"><img class="daysync-about-logo" src="/images/DaySync.png" alt="DaySync logo" width="42" height="42" /><div><strong>DaySync</strong><p>Your personal planner for tasks, calendar, expenses, goals, and focus sessions.</p></div></div><span class="daysync-about-version">DaySync · Version 1.0 · AI assistant: Sahra</span></section>
      <button class="daysync-signout-row" type="button" data-menu-action="logout"><span>↪</span> Sign out</button>
    </section>`;
}

const RESET_CATEGORY_META = {
  tasks: { title: 'To Do List', icon: '✅', description: 'Saved tasks and their completion status', collections: ['tasks'] },
  notepad: { title: 'Notepad', icon: '📝', description: 'Saved notes and vault entries', collections: ['notes', 'assets'] },
  expenses: { title: 'Expense Tracker', icon: '💰', description: 'Income, expenses and transactions', collections: ['transactions', 'expenses', 'subscriptions'] },
  calendar: { title: 'Calendar Data', icon: '🗓️', description: 'Calendar events and reminders', collections: ['events', 'reminders'] },
  progress: { title: 'Progress Tracker', icon: '📈', description: 'Goals, habits, mood entries and habit logs', collections: ['goals', 'habits', 'habitLogs', 'moods'] },
  goalAchievements: { title: 'Goal & Achievements', icon: '🏆', description: 'Your personal goals, progress logs, XP and achievement history', collections: ['goalAchievements'] },
  focus: { title: 'Focus Timer', icon: '⏱️', description: 'Saved focus sessions and timer history', collections: [] },
  alarms: { title: 'Alarm Clock', icon: '⏰', description: 'Saved alarms and repeat schedules', collections: [] },
};

function getGoalAchievementRecordsForReset() {
  // The page's current state, dashboard response, and browser storage can each
  // contain a snapshot. Merge by stable goal ID so Reset always previews every
  // record visible on the Goal & Achievements page exactly once.
  const rows = [
    ...(Array.isArray(state.goalAchievementItems) ? state.goalAchievementItems : []),
    ...(Array.isArray(state.data?.goalAchievements) ? state.data.goalAchievements : []),
    ...loadGoalAchievements(),
  ];
  return mergeGoalAchievementRecords(rows, []);
}

function getResetCategoryRecords(category) {
  const data = state.data || {};
  const tag = (rows, kind) => (Array.isArray(rows) ? rows : []).map((record) => ({ ...record, _resetKind: kind }));
  if (category === 'tasks') return tag(data.tasks, 'Task');
  if (category === 'notepad') {
    const rows = (data.assets?.length ? data.assets : data.notes) || [];
    return tag(rows, 'Note');
  }
  if (category === 'expenses') {
    const rows = state.financeData?.length ? state.financeData : [...(data.expenses || []), ...(data.subscriptions || [])];
    return tag(rows, 'Transaction');
  }
  if (category === 'calendar') return [...tag(data.events, 'Event'), ...tag(data.reminders, 'Reminder')];
  if (category === 'progress') return [
    ...tag(data.goals, 'Goal'), ...tag(data.habits, 'Habit'), ...tag(data.habitLogs, 'Habit log'), ...tag(data.moods, 'Mood entry'),
  ];
  if (category === 'goalAchievements') return tag(getGoalAchievementRecordsForReset(), 'Goal & achievement');
  if (category === 'focus') return tag(state.focusSessions, 'Focus session');
  if (category === 'alarms') return tag(state.alarmItems, 'Alarm');
  return [];
}

function renderResetOptionsPage() {
  const selected = state.resetOptionsSelected || {};
  const selectedCategories = Object.keys(RESET_CATEGORY_META).filter((key) => selected[key]);
  const selectedCount = selectedCategories.reduce((sum, key) => sum + getResetCategoryRecords(key).length, 0);
  const summary = selectedCategories.map((key) => `<li>${escapeHtml(RESET_CATEGORY_META[key].title)} <strong>${getResetCategoryRecords(key).length}</strong></li>`).join('');
  return `
    <section class="screen daysync-reset-screen" aria-label="Reset options">
      <header class="daysync-reset-header daysync-common-header"><button type="button" class="daysync-page-back-button" data-action="reset-back-settings" aria-label="Back to Settings" title="Back to Settings">‹</button><div class="daysync-reset-header-copy"><p class="daysync-eyebrow">APP &amp; DATA</p><h1>Reset Options</h1></div></header>
      <div class="daysync-reset-warning"><span>⚠</span><div><strong>Permanent deletion</strong><p>Select only the sections you want to permanently delete. This action cannot be undone.</p></div></div>
      <div class="daysync-reset-category-list">
        ${Object.entries(RESET_CATEGORY_META).map(([key, meta]) => {
          const records = getResetCategoryRecords(key);
          const isSelected = Boolean(selected[key]);
          return `<button type="button" class="daysync-reset-category ${isSelected ? 'is-selected' : ''}" data-action="reset-toggle-category" data-category="${key}" aria-pressed="${isSelected}"><span class="daysync-reset-category-check">${isSelected ? '✓' : ''}</span><span class="daysync-reset-category-icon">${meta.icon}</span><span class="daysync-reset-category-copy"><strong>${meta.title}</strong><small>${meta.description}</small><small>${records.length} saved ${records.length === 1 ? 'item' : 'items'} · ${isSelected ? 'Included in reset' : 'Tap to select'}</small></span><span class="daysync-setting-trail">${isSelected ? '✓' : '›'}</span></button>`;
        }).join('')}
      </div>
      <div class="daysync-reset-select-actions"><button type="button" data-action="reset-select-all">${selectedCategories.length === Object.keys(RESET_CATEGORY_META).length ? 'Deselect all sections' : 'Select all sections'}</button><span>${selectedCategories.length} sections · ${selectedCount} records selected</span></div>
      <div class="daysync-reset-review-bar"><button type="button" class="daysync-reset-cancel" data-action="reset-back-settings">Cancel</button><button type="button" class="daysync-reset-review-button" data-action="reset-review" ${!selectedCategories.length || state.resetOptionsBusy ? 'disabled' : ''}>Review reset <span>(${selectedCategories.length})</span></button></div>
      ${state.resetConfirmOpen ? `<div class="daysync-reset-modal-backdrop" role="presentation"><section class="daysync-reset-confirm-modal" role="dialog" aria-modal="true" aria-labelledby="reset-confirm-title"><div class="daysync-reset-danger-symbol">⚠️</div><p class="daysync-eyebrow">FINAL REVIEW</p><h2 id="reset-confirm-title">Delete selected data?</h2><p class="daysync-reset-confirm-copy">This permanently deletes <strong>${selectedCount} saved records</strong> across the selected sections. Your account will not be deleted, but this data cannot be recovered.</p><ul class="daysync-reset-confirm-list">${summary}</ul><label class="daysync-reset-ack"><input type="checkbox" data-reset-acknowledge> <span>I understand this deletion is permanent.</span></label><label class="daysync-reset-phrase-label" for="reset-confirm-phrase">Type <strong>DELETE</strong> to confirm</label><input id="reset-confirm-phrase" class="daysync-reset-phrase" type="text" autocomplete="off" autocapitalize="characters" placeholder="Type DELETE" aria-label="Type DELETE to confirm"><div class="daysync-reset-modal-actions"><button type="button" class="daysync-reset-cancel" data-action="reset-cancel">Go back</button><button type="button" class="daysync-reset-confirm-button" data-action="reset-confirm" ${state.resetOptionsBusy ? 'disabled' : ''}>${state.resetOptionsBusy ? 'Deleting…' : 'Permanently delete'}</button></div></section></div>` : ''}
    </section>`;
}

function renderMoreMenu() {
  if (!state.moreMenuOpen) return '';
  
  return `
    <div class="more-menu-backdrop" data-action="close-more-menu" style="position: fixed; inset: 0; z-index: 1000;"></div>
    
    <!-- Added height: fit-content; and min-height: 0; to remove the empty space -->
    <div class="more-menu-panel" style="position: fixed; bottom: 80px; left: 50%; transform: translateX(-50%); background: var(--panel-bg); border: 1px solid var(--panel-border); border-radius: 16px; padding: 12px; display: flex; flex-direction: column; gap: 8px; z-index: 1001; width: 220px; box-shadow: 0 10px 30px rgba(0,0,0,0.6); height: fit-content; min-height: 0;">
      
      <button class="menu-item" type="button" data-view="tasks" style="text-align: left; padding: 12px; border-radius: 8px; background: rgba(255,255,255,0.05); color: white; border: none; cursor: pointer; display: flex; gap: 10px; font-size: 1rem;">
        ✅ To Do List
      </button>

      <button class="menu-item" type="button" data-view="vault" style="text-align: left; padding: 12px; border-radius: 8px; background: rgba(255,255,255,0.05); color: white; border: none; cursor: pointer; display: flex; gap: 10px; font-size: 1rem;">
        📝 Notepad (Vault)
      </button>
      
      <button class="menu-item" type="button" data-view="finance" style="text-align: left; padding: 12px; border-radius: 8px; background: rgba(255,255,255,0.05); color: white; border: none; cursor: pointer; display: flex; gap: 10px; font-size: 1rem;">
        💰 Expense Tracker
      </button>
      
      <button class="menu-item" type="button" data-view="focus" style="text-align: left; padding: 12px; border-radius: 8px; background: rgba(255,255,255,0.05); color: white; border: none; cursor: pointer; display: flex; gap: 10px; font-size: 1rem;">
        ⏱️ Focus Timer
      </button>
      <button class="menu-item" type="button" data-view="progress" style="text-align: left; padding: 12px; border-radius: 8px; background: rgba(255,255,255,0.05); color: white; border: none; cursor: pointer; display: flex; gap: 10px; font-size: 1rem;">
        📈 Progress &amp; Stats
      </button>
      <button class="menu-item" type="button" data-view="settings" style="text-align: left; padding: 12px; border-radius: 8px; background: rgba(255,255,255,0.05); color: white; border: none; cursor: pointer; display: flex; gap: 10px; font-size: 1rem;">
        ⚙️ Settings
      </button>
      
    </div>
  `;
}

async function updateThemeInDatabase(theme) {
  // Theme changes are local-first. A sleeping/unavailable API must never make
  // the Settings screen feel frozen while the preference is already applied.
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timeoutId = controller ? window.setTimeout(() => controller.abort(), 4500) : null;
  try {
    await apiRequest('/api/profile/theme', {
      method: 'PUT',
      body: JSON.stringify({ theme }),
      ...(controller ? { signal: controller.signal } : {}),
    });
  } catch (error) {
    console.warn('Theme sync deferred; the device preference remains active:', error.message);
  } finally {
    if (timeoutId !== null) window.clearTimeout(timeoutId);
  }
}

async function saveReminderSettings(settings) {
  const current = state.user?.preferences?.reminderSettings || {};
  const response = await apiRequest('/api/profile/preferences', {
    method: 'PUT',
    body: JSON.stringify({
      preferences: {
        reminderSettings: { ...current, ...settings },
      },
    }),
  });
  state.user = response.user || {
    ...state.user,
    preferences: {
      ...(state.user?.preferences || {}),
      reminderSettings: { ...current, ...settings },
    },
  };
  localStorage.setItem('sahraUser', JSON.stringify(state.user));
}

function areDeviceNotificationsEnabled() {
  if (state.user?.preferences?.reminderSettings?.enabled === false) return false;
  if (window.SAHRA_NOTIFICATIONS?.isNative?.()) {
    return window.SAHRA_NOTIFICATIONS.getCachedPermission?.() === 'granted';
  }
  return 'Notification' in window && Notification.permission === 'granted';
}

async function toggleDeviceNotifications() {
  const current = state.user?.preferences?.reminderSettings || {};
  const enabled = areDeviceNotificationsEnabled();
  if (enabled) {
    try {
      await saveReminderSettings({ enabled: false });
      if (window.SAHRA_NOTIFICATIONS?.isNative?.()) {
        await reconcileNativeNotifications();
      }
      showToast('Device notifications are off.');
    } catch (error) {
      showToast(error.message || 'Unable to turn notifications off.');
    }
    return;
  }

  try {
    if (window.SAHRA_NOTIFICATIONS?.isNative?.()) {
      const permission = await window.SAHRA_NOTIFICATIONS.reconcile([], { requestPermission: true });
      if (permission.permission !== 'granted') {
        showToast('Notification permission was not granted. Enable it in device settings to continue.');
        return;
      }
    } else {
      if (!('Notification' in window)) {
        showToast('Notifications are not supported in this browser.');
        return;
      }
      const permission = Notification.permission === 'granted'
        ? 'granted'
        : await Notification.requestPermission();
      if (permission !== 'granted') {
        showToast('Notification permission was not granted.');
        return;
      }
    }

    await saveReminderSettings({ enabled: true });
    if (window.SAHRA_NOTIFICATIONS?.isNative?.()) {
      await reconcileNativeNotifications();
    } else {
      await checkDueNotifications();
    }
    showToast('Device notifications are on for task and event reminders.');
  } catch (error) {
    showToast(error.message || 'Unable to turn notifications on.');
  }
}

async function loadDashboardDataImpl({ loadFinanceInBackground = false, skipLocalSync = false } = {}) {
  const token = await getAuthToken();

  if (!token) {
    state.authenticated = false;
    window.location.href = getLoginPath();
    return;
  }
  state.authenticated = true;

  // Hydrate the last account-scoped local snapshot first. This makes the app
  // useful immediately while the hosted API wakes up or the network responds.
  if (!skipLocalSync && state.localDatabaseReady) {
    try {
      const cached = await offlineSync.dashboardFallback(token);
      const cachedRows = Object.values(cached.data || {}).some((rows) => Array.isArray(rows) && rows.length);
      if (cachedRows) {
        state.data = { ...EMPTY_DATA, ...(cached.data || {}) };
        if (cached.user) state.user = cached.user;
        state.goalAchievementItems = loadGoalAchievements();
        renderLayout();
      }
    } catch (cacheError) {
      console.warn('Local dashboard snapshot is unavailable:', cacheError.message);
    }
  }

  // Apply queued offline changes before reading the server snapshot. Do not
  // touch SQLite while the native database is still opening.
  let goalSyncStillPending = skipLocalSync || !state.localDatabaseReady || !globalThis.navigator?.onLine;
  if (!skipLocalSync && state.localDatabaseReady && globalThis.navigator?.onLine) {
    try { goalSyncStillPending = Boolean((await offlineSync.flush(token))?.pending); }
    catch (syncError) { console.warn('Pending offline changes could not be flushed before dashboard load:', syncError.message); goalSyncStillPending = true; }
  }

  // Transactions are independent of the dashboard snapshot. Start their
  // request after queued offline writes have been flushed, without serially
  // delaying the Home page's main dashboard request.
  if (loadFinanceInBackground && !goalSyncStillPending) void fetchFinanceData();

  try {
    const payload = await apiRequest('/api/dashboard');

    state.data = {
      ...EMPTY_DATA,
      ...(payload.data || {}),
    };

    // Hide and remove the two explicitly identified test task names from all app views.
    const loadedTasks = Array.isArray(state.data.tasks) ? state.data.tasks : [];
    const junkTasks = loadedTasks.filter(isJunkTask);
    if (junkTasks.length) {
      state.data.tasks = loadedTasks.filter((task) => !isJunkTask(task));
      void Promise.all(junkTasks.map((task) => {
        const id = task?.id || task?._id;
        if (!id) return Promise.resolve();
        return apiRequest(`/api/tasks/${encodeURIComponent(id)}`, { method: 'DELETE' })
          .catch((deleteError) => console.warn('Could not permanently remove a test task:', deleteError.message));
      }));
    }

    state.user = payload.user || state.user;
    state.goalAchievementItems = loadGoalAchievements();
    let serverGoalRows = Array.isArray(state.data.goalAchievements) ? state.data.goalAchievements : [];
    if (goalSyncStillPending && state.localDatabaseReady) {
      try {
        const cachedGoalRows = await offlineSync.read(token, 'goalAchievements');
        serverGoalRows = mergeGoalAchievementRecords(serverGoalRows, cachedGoalRows);
      } catch (cacheError) {
        console.warn('Unable to read the local Goal & Achievements sync cache:', cacheError.message);
      }
    }
    // Merge and persist local/server goal records synchronously, then sync
    // remote goal rows in the background instead of serially blocking startup.
    const mergedGoalRows = mergeGoalAchievementRecords(loadGoalAchievements(), serverGoalRows);
    writeGoalAchievementsLocally(mergedGoalRows);
    if (state.localDatabaseReady) {
      void syncGoalAchievementsWithServer(serverGoalRows)
        .catch((syncError) => console.warn('Goal & Achievements sync will retry:', syncError.message));
    }

    localStorage.setItem(
      'sahraUser',
      JSON.stringify(state.user)
    );

    // Appearance is device-specific by default. Do not let an older
    // server-side Light/Dark value override System mode on this phone.
    applyTheme(getStoredTheme());

    checkDueNotifications();
    if (!notificationInterval) {
      notificationInterval = setInterval(checkDueNotifications, 30_000);
    }
    renderLayout();
    // Progress and focus statistics are useful but not required to display
    // Home. Load them after the first fully-populated dashboard paint.
    void loadProgressData(true).catch((progressError) => console.warn('Background progress refresh failed:', progressError.message));

 } catch (error) {
  console.error('Dashboard load failed:', error);

  /*
   * apiRequest() already handles HTTP 401
   * by clearing authentication and redirecting
   * to /login.
   *
   * Other server/network errors should NOT
   * destroy the user's authentication session.
   */

  if (state.data && !state.data.events) {
    state.data = { ...EMPTY_DATA };
  }

  renderLayout();
 }}

 async function loadDashboardData(options = {}) {
   if (dashboardLoadPromise) return dashboardLoadPromise;
   dashboardLoadPromise = loadDashboardDataImpl(options)
     .finally(() => {
       dashboardLoadPromise = null;
     });
   return dashboardLoadPromise;
 }


async function loadProgressDataImpl(renderWhenDone = true) {
  const year = Number(state.currentYear);
  const month = Number(state.currentMonth) + 1;
  if (!Number.isInteger(year) || !Number.isInteger(month)) return;
  state.progressLoading = true;
  const [progressResult, focusResult] = await Promise.allSettled([
    apiRequest(`/api/progress?year=${year}&month=${month}`),
    apiRequest(`/api/focus/stats?year=${year}&month=${month}`),
  ]);
  if (progressResult.status === 'fulfilled') {
    state.progressData = progressResult.value;
  } else {
    console.warn('Progress load failed:', progressResult.reason?.message || progressResult.reason);
    state.progressData = null;
  }
  if (focusResult.status === 'fulfilled') {
    state.focusStatsData = focusResult.value;
  } else {
    // Focus history remains visible from this device's local session history.
    console.warn('Monthly focus history could not be loaded from the server:', focusResult.reason?.message || focusResult.reason);
    state.focusStatsData = null;
  }
  state.progressLoading = false;
  if (renderWhenDone && state.view === 'progress') renderLayout();
}

async function loadProgressData(renderWhenDone = true) {
  const key = `${state.currentYear}-${state.currentMonth + 1}`;
  const existing = progressLoadPromises.get(key);
  if (existing) return existing;
  const promise = loadProgressDataImpl(renderWhenDone)
    .finally(() => progressLoadPromises.delete(key));
  progressLoadPromises.set(key, promise);
  return promise;
}

async function createResource(type, body) {
  const endpoints = {
    event: '/api/events', task: '/api/tasks', mood: '/api/moods', habit: '/api/habits',
    goal: '/api/goals', expense: '/api/expenses', subscription: '/api/subscriptions', asset: '/api/assets',
  };
  const endpoint = endpoints[type];
  if (!endpoint) return null;

  let payload = body;
  if (type === 'expense' || type === 'subscription') {
    payload = {
      ...body, type: 'expense', amount: Number(body.amount),
      note: String(body.title || body.note || '').trim(),
      category: String(body.category || 'General').trim() || 'General',
      date: body.date || state.selectedDate, paymentMethod: body.paymentMethod || 'Cash',
    };
  }

  const result = await apiRequest(endpoint, { method: 'POST', body: JSON.stringify(payload) });
  const resultKeys = { event: 'event', task: 'task', mood: 'mood', habit: 'habit', goal: 'goal', asset: 'data', expense: 'transaction', subscription: 'transaction' };
  const key = resultKeys[type];
  const record = (key && result?.[key]) || (result?.offline ? result?.[type === 'asset' ? 'asset' : (type === 'subscription' || type === 'expense' ? 'transaction' : type)] : null) || null;

  if (type === 'expense' || type === 'subscription') {
    if (record) {
      if (!Array.isArray(state.financeData)) state.financeData = [];
      state.financeData = [record, ...state.financeData.filter((row) => String(row.id || row._id) !== String(record.id || record._id))];
    }
  } else {
    const collection = type === 'asset' ? 'assets' : ({ event: 'events', task: 'tasks', mood: 'moods', habit: 'habits', goal: 'goals' }[type]);
    if (collection) {
      if (!Array.isArray(state.data[collection])) state.data[collection] = [];
      if (record) state.data[collection] = [record, ...state.data[collection].filter((row) => String(row.id || row._id) !== String(record.id || record._id))];
    }
  }

  if ((type === 'event' || type === 'task') && payload.reminder && state.user?.preferences?.reminderSettings?.enabled !== false) {
    // Notification reconciliation is secondary work; don't hold a successful save open for it.
    void reconcileNativeNotifications().catch((error) => console.warn('Reminder reconciliation deferred:', error.message));
  }
  if (!state.entryModalOpen) renderLayout();
  return result;
}

async function addQuickTaskFromInput(input) {
  if (!input) return;

  const title = input.value.trim();
  if (!title) {
    showToast('Please enter a task title.');
    input.focus();
    return;
  }
  if (isJunkTask({ title })) {
    showToast('Please choose a meaningful task title.');
    input.focus();
    return;
  }

  try {
    await createResource('task', {
      title,
      description: '',
      date: state.selectedDate,
      time: null,
      priority: 'Normal',
      status: 'Pending',
      completed: false,
      reminder: '',
      category: 'General',
    });
    input.value = '';
    showToast('Task added');
  } catch (error) {
    showToast(error.message || 'Unable to add task');
  }
}
function getReminderOffsetMs(reminder) {
  const match = String(reminder || '').toLowerCase().match(/(\d+)\s*(min(?:ute)?s?|hours?|days?)/);
  if (!match) return 0;
  const amount = Number(match[1]);
  const unit = match[2];
  if (unit.startsWith('day')) return amount * 24 * 60 * 60 * 1000;
  if (unit.startsWith('hour')) return amount * 60 * 60 * 1000;
  return amount * 60 * 1000;
}
function getReminderMoment(item, resource) {
  const time = resource === 'event' ? item.startTime : item.time;
  if (!item?.date || !time || !/^\d{2}:\d{2}$/.test(time)) return null;
  const scheduled = new Date(`${item.date}T${time}:00`);
  if (Number.isNaN(scheduled.getTime())) return null;
  return new Date(scheduled.getTime() - getReminderOffsetMs(item.reminder));
}
function stableNotificationId(resource, itemId) {
  const source = `${resource}:${itemId || ''}`;
  let hash = resource === 'event' ? 17 : 23;
  for (let index = 0; index < source.length; index += 1) {
    hash = ((hash * 31) + source.charCodeAt(index)) | 0;
  }
  return (Math.abs(hash) % 2_147_483_646) + 1;
}
function nativeReminderPayload(resource, item) {
  const scheduledAt = getReminderMoment(item, resource);
  const itemId = item.id || item._id;
  if (!scheduledAt || !itemId || scheduledAt.getTime() <= Date.now()) return null;
  const time = resource === 'event' ? item.startTime : item.time;
  return {
    id: stableNotificationId(resource, itemId),
    title: 'DaySync reminder',
    body: `${resource === 'event' ? 'Event' : 'Task'}: ${item.title}${time ? ` • ${time}` : ''}`,
    schedule: { at: scheduledAt, allowWhileIdle: true },
    channelId: 'daysync-reminders',
    sound: 'default',
    extra: { date: item.date, resource, id: String(itemId) },
  };
}
async function reconcileNativeNotifications({ requestPermission = false } = {}) {
  const bridge = window.SAHRA_NOTIFICATIONS;
  if (!bridge?.isNative?.()) return { native: false };

  const preferences = state.user?.preferences?.reminderSettings || {};
  const remindersEnabled = preferences.enabled !== false;
  const notifications = remindersEnabled
    ? [
      ...(preferences.tasksEnabled === false ? [] : state.data.tasks.filter((task) => !task.completed && task.status !== 'Completed').map((item) => nativeReminderPayload('task', item))),
      ...(preferences.eventsEnabled === false ? [] : state.data.events.map((item) => nativeReminderPayload('event', item))),
    ].filter(Boolean)
    : [];

  try {
    const result = await bridge.reconcile(notifications, { requestPermission });
    if (requestPermission && result.permission !== 'granted') {
      showToast('Notifications are disabled. You can enable them in your device settings.');
    } else if (requestPermission && result.scheduled) {
      showToast(`${result.scheduled} reminder${result.scheduled === 1 ? '' : 's'} registered on this device.`);
    }
    return result;
  } catch (error) {
    console.warn('Native reminder reconciliation failed:', error.message);
    if (requestPermission) showToast('DaySync could not register this device reminder.');
    return { native: true, error };
  }
}
async function showSahraNotification(resource, item) {
  const registration = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : null;
  const time = resource === 'event' ? item.startTime : item.time;
  const options = {
    body: `${resource === 'event' ? 'Event' : 'Task'}: ${item.title}${time ? ` • ${time}` : ''}`,
    icon: '/images/sahra.png',
    badge: '/images/sahra.png',
    tag: `sahra-${resource}-${item.id || item._id}`,
    data: { date: item.date, resource, id: item.id || item._id },
  };
  if (registration?.showNotification) {
    await registration.showNotification('DaySync reminder', options);
    return;
  }
  const notification = new Notification('DaySync reminder', options);
  notification.onclick = () => {
    window.focus();
    window.location.href = `/dashboard?date=${encodeURIComponent(item.date)}`;
  };
}
async function checkDueNotifications() {
  const preferences = state.user?.preferences?.reminderSettings || {};
  if (preferences.enabled === false) return;
  if (window.SAHRA_NOTIFICATIONS?.isNative?.()) {
    await reconcileNativeNotifications();
    return;
  }
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  const now = Date.now();
  const resources = [
    ...(preferences.tasksEnabled === false ? [] : state.data.tasks.map((item) => ({ resource: 'task', item }))),
    ...(preferences.eventsEnabled === false ? [] : state.data.events.map((item) => ({ resource: 'event', item }))),
  ];
  for (const { resource, item } of resources) {
    if (item.reminderNotifiedAt) continue;
    const dueAt = getReminderMoment(item, resource);
    if (!dueAt || now < dueAt.getTime() || now - dueAt.getTime() > 2 * 60 * 1000) continue;
    try {
      const response = await apiRequest('/api/notifications/mark-sent', {
        method: 'POST',
        body: JSON.stringify({ resource, id: item.id || item._id }),
      });
      if (response.sent) await showSahraNotification(resource, item);
    } catch (error) {
      console.warn('Reminder notification failed:', error.message);
    }
  }
}
async function loadSelectedDateData(dateString) {
  if (!state.authenticated || state.calendarCache.has(dateString)) return;

  const existing = calendarLoadPromises.get(dateString);
  if (existing) return existing;

  const promise = (async () => {
    try {
      const payload = await apiRequest(`/api/calendar/${dateString}`);
      state.calendarCache.add(dateString);
      const nextTasks = payload.tasks || [];
      const nextEvents = payload.events || [];
      const nextMoods = payload.moods || [];

      state.data.tasks = [
        ...state.data.tasks.filter((task) => task.date !== dateString),
        ...nextTasks,
      ];
      state.data.events = [
        ...state.data.events.filter((event) => event.date !== dateString),
        ...nextEvents,
      ];
      state.data.moods = [
        ...state.data.moods.filter((mood) => mood.date !== dateString),
        ...nextMoods,
      ];
    } catch (error) {
      console.warn('Selected day data refresh failed:', error.message);
    } finally {
      calendarLoadPromises.delete(dateString);
    }
  })();
  calendarLoadPromises.set(dateString, promise);
  return promise;
}

async function setSelectedDate(dateString) {
  state.selectedDate = dateString;
  const [year, month, day] = dateString.split('-').map(Number);
  state.currentYear = year;
  state.currentMonth = month - 1;
  await loadSelectedDateData(dateString);
  renderLayout();
}

function shiftMonth(offset) {
  const nextDate = new Date(state.currentYear, state.currentMonth + offset, 1);
  state.currentYear = nextDate.getFullYear();
  state.currentMonth = nextDate.getMonth();
  renderLayout();
}

function getTodayLabel() {
  const today = new Date();
  return today.toLocaleDateString('en-IN', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

function getProgress(tasks = []) {
  const total = tasks.length;
  if (!total) return 0;
  const completed = tasks.filter((task) => task.status === 'Completed').length;
  return Math.round((completed / total) * 100);
}

function isFutureDate(dateString) {
  if (!dateString) return false;

  try {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const target = new Date(`${dateString}T00:00:00`);
    return target > today;
  } catch (error) {
    return false;
  }
}

function isPastDate(dateString) {
  if (!dateString) return false;

  try {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const target = new Date(`${dateString}T00:00:00`);
    return target < today;
  } catch (error) {
    return false;
  }
}

function renderSahraLogo(size = 52) {
  return `
    <img
      class="sahra-logo"
      src="/images/DaySync.png"
      alt="DaySync logo"
      width="${size}"
      height="${size}"
    />
  `;
}

function openEntryModal(type = 'event') {
  if (type === 'mood' && isFutureDate(state.selectedDate)) {
    window.alert('Future dates cannot have a mood.');
    return;
  }

  // Block both events and tasks for past dates
  if ((type === 'event' || type === 'task') && isPastDate(state.selectedDate)) {
    window.alert('Tasks and events can only be added for today or future dates.');
    return;
  }

  const previousPageScrollTop = document.getElementById('app')?.scrollTop || 0;
  state.entryModalOpen = true;
  state.entryDraft = {
    type,
    title: '',
    description: '',
    date: state.selectedDate,
    startTime: '09:00',
    endTime: '10:00',
    category: 'General',
    reminder: '',
    priority: 'Normal',
    status: 'Pending',
    mood: '😊',
    note: '',
    goal: 1,
    frequency: 'Daily',
    target: 30,
    current: 0,
    duration: '30 days',
    time: '19:00',
    amount: '',
    renewalDate: state.selectedDate,
    content: '',
    tags: '',
  };
  renderLayout();
  requestAnimationFrame(() => {
    const appRoot = document.getElementById('app');
    if (appRoot) appRoot.scrollTop = previousPageScrollTop;
    const backdrop = document.querySelector('.entry-modal-backdrop');
    const formScroll = backdrop?.querySelector('.entry-modal-scroll');
    if (formScroll) formScroll.scrollTop = 0;
  });
}

function openEventEditModal(event) {
  const id = event?.id || event?._id;
  if (!id) {
    showToast('This event cannot be edited because it has no ID.');
    return;
  }

  state.calendarDetail = null;
  state.entryModalOpen = true;
  state.entryDraft = {
    type: 'event',
    id,
    title: event.title || event.name || '',
    description: event.description || '',
    date: event.date || state.selectedDate,
    startTime: event.startTime || '09:00',
    endTime: event.endTime || '10:00',
    category: event.category || 'General',
    location: event.location || '',
    reminder: event.reminder || '',
    repeat: event.repeat || 'none',
    repeatUntil: event.repeatUntil || '',
  };
  renderLayout();
}

function setView(nextView) {
  // Prevent pushing duplicate consecutive views onto history
  if (state.view !== nextView) {
    if (state.view && state.view !== 'home') {
      state.navigationHistory.push(state.view);
    }
    state.view = nextView;
  }
  renderLayout();
}

function goBackFromView() {
  if (state.view === 'goal-create') {
    const history = state.navigationHistory || [];
    if (history[history.length - 1] === 'goal-achievements') history.pop();
    state.view = 'goal-achievements';
    renderLayout();
    return;
  }
  if (state.view === 'goal-edit') {
    state.goalAchievementEditingId = null;
    const history = state.navigationHistory || [];
    if (history[history.length - 1] === 'goal-achievements') history.pop();
    state.view = 'goal-achievements';
    renderLayout();
    return;
  }
  // Calendar is opened from Home's date/event overview; Back must return to Home,
  // rather than popping a stale Menu entry left from an earlier navigation.
  if (state.view === 'calendar') {
    state.view = 'home';
    state.navigationHistory = (state.navigationHistory || []).filter((view) => view !== 'menu' && view !== 'calendar');
    state.moreMenuOpen = false;
    state.menuOpen = false;
    renderLayout();
    return;
  }
  if (state.navigationHistory.length > 0) {
    state.view = state.navigationHistory.pop();
  } else {
    state.view = 'home';
  }
  renderLayout();
}

function closeEntryModal() {
  state.entryModalOpen = false;
  state.entryDraft = null;
  renderLayout();
}

window.sahraIsHome = () => state.view === 'home' && !state.entryModalOpen && !state.profileModalOpen && !state.moreMenuOpen && !state.menuOpen && !state.moodPickerOpen && !state.progressPickerOpen && !state.resetConfirmOpen;

window.sahraHandleNativeBack = () => {
  // Close the top-most transient UI before navigating away from its page.
  if (state.progressPickerOpen) {
    state.progressPickerOpen = false;
    renderLayout();
    return true;
  }
  if (state.resetConfirmOpen) {
    state.resetConfirmOpen = false;
    renderLayout();
    return true;
  }
  if (state.focusAlarmActive) {
    focusDismissAlarm();
    return true;
  }
  if (state.entryModalOpen) {
    closeEntryModal();
    return true;
  }
  if (state.profileModalOpen) {
    state.profileModalOpen = false;
    state.profileEditing = false;
    renderLayout();
    return true;
  }
  if (state.showFinanceResetConfirm) {
    state.showFinanceResetConfirm = false;
    renderLayout();
    return true;
  }
  if (state.financeDetail) {
    state.financeDetail = null;
    renderLayout();
    return true;
  }
  if (state.calendarDetail) {
    state.calendarDetail = null;
    renderLayout();
    return true;
  }
  if (state.moreMenuOpen || state.menuOpen || state.moodPickerOpen) {
    state.moreMenuOpen = false;
    state.menuOpen = false;
    state.moodPickerOpen = false;
    renderLayout();
    return true;
  }
  if (state.view !== 'home') {
    goBackFromView();
    return true;
  }
  return false;
};

function renderProfileModal() {
  if (!state.profileModalOpen) return '';
  const user = state.user || {};
  const profile = user.profile || {};
  const draft = state.profileDraft || {
    name: user.name || '',
    dateOfBirth: profile.dateOfBirth ? new Date(profile.dateOfBirth).toISOString().slice(0, 10) : '',
  };
  const isEditing = Boolean(state.profileEditing);
  const successMessage = state.profileSuccessMessage || '';

  const formattedDob = profile.dateOfBirth
    ? new Date(profile.dateOfBirth).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })
    : 'Not set';

  const hasPhone = Boolean(profile.phone);

  return `
    <div class="entry-modal-backdrop visible" style="z-index: 2000;">
      <div class="entry-modal" style="width: min(100%, 390px); background: var(--panel-bg); border-color: var(--panel-border); padding: 20px;">
        <div class="entry-modal-header" style="margin-bottom: 14px;">
          <h3 style="font-size: 1.2rem; color: var(--text);">User Profile</h3>
          <button class="entry-close" type="button" data-action="close-profile-modal">✕</button>
        </div>

        ${successMessage ? `<div style="background: rgba(97, 245, 176, 0.15); color: #61f5b0; padding: 8px 12px; border-radius: 10px; font-size: 0.85rem; margin-bottom: 12px; text-align: center;">${successMessage}</div>` : ''}

        <div style="display: flex; align-items: center; gap: 14px; margin-bottom: 18px; padding-bottom: 14px; border-bottom: 1px solid rgba(255,255,255,0.08);">
          <div class="profile-avatar large" style="width: 64px; height: 64px; font-size: 1.8rem; margin: 0; background: linear-gradient(135deg, var(--purple), var(--cyan)); color: white; display: grid; place-items: center; border-radius: 20px; font-weight: 800;">
            ${(user.name || 'S').charAt(0).toUpperCase()}
          </div>
          <div style="overflow: hidden;">
            <strong style="display: block; font-size: 1.2rem; color: var(--text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${user.name || 'DaySync User'}</strong>
            <span style="color: var(--muted); font-size: 0.82rem; word-break: break-all;">${user.email || ''}</span>
          </div>
        </div>

        ${isEditing ? `
          <div style="display: grid; gap: 12px;">
            <label style="color: var(--muted); font-size: 0.82rem; display: grid; gap: 6px;">
              Full Name
              <input class="profile-input" data-field="name" value="${(draft.name || '').replace(/"/g, '&quot;')}" style="width: 100%; border: 1px solid rgba(160, 177, 255, 0.2); background: rgba(255,255,255,0.04); border-radius: 12px; padding: 11px 12px; color: var(--text);" />
            </label>

            <label style="color: var(--muted); font-size: 0.82rem; display: grid; gap: 6px;">
              Date of Birth
              <input class="profile-input" data-field="dateOfBirth" type="date" value="${draft.dateOfBirth || ''}" style="width: 100%; border: 1px solid rgba(160, 177, 255, 0.2); background: rgba(255,255,255,0.04); border-radius: 12px; padding: 11px 12px; color: var(--text);" />
            </label>

            <label style="color: var(--muted); font-size: 0.82rem; display: grid; gap: 6px; opacity: 0.75;">
              Email (Cannot be edited)
              <input type="email" disabled value="${user.email || ''}" style="width: 100%; border: 1px solid rgba(160, 177, 255, 0.1); background: rgba(255,255,255,0.02); border-radius: 12px; padding: 11px 12px; color: var(--muted); cursor: not-allowed;" />
            </label>

            ${hasPhone ? `
              <label style="color: var(--muted); font-size: 0.82rem; display: grid; gap: 6px; opacity: 0.75;">
                Phone Number (Cannot be edited)
                <input type="text" disabled value="${profile.phone}" style="width: 100%; border: 1px solid rgba(160, 177, 255, 0.1); background: rgba(255,255,255,0.02); border-radius: 12px; padding: 11px 12px; color: var(--muted); cursor: not-allowed;" />
              </label>
            ` : ''}

            <div style="display: flex; gap: 10px; justify-content: flex-end; margin-top: 10px;">
              <button class="secondary-btn" type="button" data-action="profile-cancel-edit" style="padding: 10px 14px; border-radius: 12px; border: none; background: rgba(255,255,255,0.06); color: var(--text); cursor: pointer;">Cancel</button>
              <button class="primary-btn compact-btn" type="button" data-action="profile-save" style="padding: 10px 16px; border-radius: 12px; border: none; background: linear-gradient(135deg, #9d82ff, #68d5ff); color: white; font-weight: 700; cursor: pointer;">Save</button>
            </div>
          </div>
        ` : `
          <div style="display: grid; gap: 8px; margin-bottom: 16px;">
            <div class="profile-row" style="display: flex; justify-content: space-between; padding: 10px 12px; background: rgba(255,255,255,0.03); border-radius: 12px; color: var(--muted); font-size: 0.88rem;">
              <span>Date of Birth</span>
              <strong style="color: var(--text);">${formattedDob}</strong>
            </div>

            <div class="profile-row" style="display: flex; justify-content: space-between; padding: 10px 12px; background: rgba(255,255,255,0.03); border-radius: 12px; color: var(--muted); font-size: 0.88rem;">
              <span>Email</span>
              <strong style="color: var(--text);">${user.email || 'Not set'}</strong>
            </div>

            ${hasPhone ? `
              <div class="profile-row" style="display: flex; justify-content: space-between; padding: 10px 12px; background: rgba(255,255,255,0.03); border-radius: 12px; color: var(--muted); font-size: 0.88rem;">
                <span>Phone</span>
                <strong style="color: var(--text);">${profile.phone}</strong>
              </div>
            ` : ''}
          </div>

          <div style="display: flex; gap: 10px; justify-content: flex-end;">
            <button class="secondary-btn" type="button" data-action="close-profile-modal" style="padding: 10px 14px; border-radius: 12px; border: none; background: rgba(255,255,255,0.06); color: var(--text); cursor: pointer;">Close</button>
            <button class="primary-btn compact-btn" type="button" data-action="profile-start-edit" style="padding: 10px 16px; border-radius: 12px; border: none; background: linear-gradient(135deg, #9d82ff, #68d5ff); color: white; font-weight: 700; cursor: pointer;">Edit Profile</button>
          </div>
        `}
      </div>
    </div>
  `;
}
function renderEntryModal() {
  if (!state.entryModalOpen || !state.entryDraft) return '';

  const moodOptions = ['😊', '😐', '😢', '😡', '😴', '🔥', '😍'];
  const draft = state.entryDraft;
  const modalTitle = getEntryModalTitle(draft);

  return `
    <div class="entry-modal-backdrop visible">
      <div class="entry-modal" role="dialog" aria-modal="true" aria-labelledby="entry-modal-title">
        <div class="entry-modal-header">
          <h3 id="entry-modal-title">${modalTitle}</h3>
          <button class="entry-close" type="button" data-action="close-entry-modal" aria-label="Close form">✕</button>
        </div>

        <div class="entry-modal-scroll">
          <div class="entry-form">

          <!-- 1. STRICTLY NOTE FORM (Only Title & Description) -->
          ${draft.type === 'note' ? `
            <label class="entry-field">
              <span>Title</span>
              <input type="text" data-entry-field="title" value="${(draft.title || '').replace(/"/g, '&quot;')}" placeholder="e.g., My Grocery List" />
            </label>
            <label class="entry-field">
              <span>Description</span>
              <textarea rows="6" data-entry-field="description" placeholder="Type your note, password, or list here...">${(draft.description || draft.content || '').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</textarea>
            </label>
          ` : ''}

          <!-- 2. TASK FORM -->
          ${draft.type === 'task' ? `
            <label class="entry-field">
              <span>Task Name</span>
              <input type="text" data-entry-field="title" value="${(draft.title || '').replace(/"/g, '&quot;')}" placeholder="Study JavaScript" />
            </label>
            <label class="entry-field">
              <span>Date</span>
              <input type="date" data-entry-field="date" min="${formatDateKey(new Date())}" value="${draft.date || state.selectedDate}" />
            </label>
            <div class="entry-inline-grid">
              <label class="entry-field">
                <span>Time</span>
                <input type="time" data-entry-field="time" value="${draft.time || '19:00'}" />
              </label>
              <label class="entry-field">
                <span>Priority</span>
                <select data-entry-field="priority">
                  <option value="Low" ${draft.priority === 'Low' ? 'selected' : ''}>Low</option>
                  <option value="Normal" ${draft.priority === 'Normal' ? 'selected' : ''}>Normal</option>
                  <option value="High" ${draft.priority === 'High' ? 'selected' : ''}>High</option>
                </select>
              </label>
            </div>
            <label class="entry-field">
              <span>Repeat</span>
              <select data-entry-field="repeat">
                <option value="none" ${draft.repeat !== 'daily' ? 'selected' : ''}>Does not repeat</option>
                <option value="daily" ${draft.repeat === 'daily' ? 'selected' : ''}>Every day</option>
              </select>
            </label>
            <label class="entry-field">
              <span>Repeat until (optional)</span>
              <input type="date" data-entry-field="repeatUntil" min="${draft.date || state.selectedDate}" value="${draft.repeatUntil || ''}" />
            </label>
            <label class="entry-field">
              <span>Reminder</span>
              <select data-entry-field="reminder">
                <option value="" ${!draft.reminder ? 'selected' : ''}>No reminder</option>
                <option value="5 minutes before" ${draft.reminder === '5 minutes before' ? 'selected' : ''}>5 minutes before</option>
                <option value="10 minutes before" ${draft.reminder === '10 minutes before' ? 'selected' : ''}>10 minutes before</option>
                <option value="15 minutes before" ${draft.reminder === '15 minutes before' ? 'selected' : ''}>15 minutes before</option>
                <option value="30 minutes before" ${draft.reminder === '30 minutes before' ? 'selected' : ''}>30 minutes before</option>
                <option value="1 hour before" ${draft.reminder === '1 hour before' ? 'selected' : ''}>1 hour before</option>
              </select>
            </label>
          ` : ''}

          <!-- 3. EVENT FORM -->
          ${draft.type === 'event' ? `
            <label class="entry-field">
              <span>Date</span>
              <input type="date" data-entry-field="date" min="${formatDateKey(new Date())}" value="${draft.date || state.selectedDate}" />
            </label>
            <label class="entry-field">
              <span>Title</span>
              <input type="text" data-entry-field="title" value="${escapeAttribute(draft.title || '')}" placeholder="Enter title here" />
            </label>
            <div class="entry-inline-grid">
              <label class="entry-field">
                <span>Start</span>
                <input type="time" data-entry-field="startTime" value="${draft.startTime || '09:00'}" />
              </label>
              <label class="entry-field">
                <span>End</span>
                <input type="time" data-entry-field="endTime" value="${draft.endTime || '10:00'}" />
              </label>
            </div>
            <label class="entry-field">
              <span>Category</span>
              <input type="text" data-entry-field="category" value="${escapeAttribute(draft.category || 'General')}" placeholder="General" />
            </label>
            ${draft.id ? `
              <label class="entry-field">
                <span>Location</span>
                <input type="text" data-entry-field="location" value="${escapeAttribute(draft.location || '')}" placeholder="Add a location" />
              </label>
            ` : ''}
            <label class="entry-field">
              <span>Repeat until (optional)</span>
              <input type="date" data-entry-field="repeatUntil" min="${draft.date || state.selectedDate}" value="${draft.repeatUntil || ''}" />
            </label>
            <label class="entry-field">
              <span>Reminder</span>
              <select data-entry-field="reminder">
                <option value="" ${!draft.reminder ? 'selected' : ''}>No reminder</option>
                <option value="5 minutes before" ${draft.reminder === '5 minutes before' ? 'selected' : ''}>5 minutes before</option>
                <option value="10 minutes before" ${draft.reminder === '10 minutes before' ? 'selected' : ''}>10 minutes before</option>
                <option value="15 minutes before" ${draft.reminder === '15 minutes before' ? 'selected' : ''}>15 minutes before</option>
                <option value="30 minutes before" ${draft.reminder === '30 minutes before' ? 'selected' : ''}>30 minutes before</option>
                <option value="1 hour before" ${draft.reminder === '1 hour before' ? 'selected' : ''}>1 hour before</option>
              </select>
            </label>
            <label class="entry-field">
              <span>Description</span>
              <textarea rows="3" data-entry-field="description" placeholder="Add details">${escapeHtml(draft.description || '')}</textarea>
            </label>
          ` : ''}

          <!-- 4. ASSET FORM -->
          ${draft.type === 'asset' ? `
            <label class="entry-field">
              <span>Title / Name</span>
              <input type="text" data-entry-field="title" value="${(draft.title || '').replace(/"/g, '&quot;')}" placeholder="e.g., Round Robin Snippet" />
            </label>
            <label class="entry-field">
              <span>Content / Code / Prompt</span>
              <textarea rows="6" data-entry-field="content" placeholder="Paste your reference material here...">${(draft.content || '').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</textarea>
            </label>
          ` : ''}

          <!-- 5. EXPENSE FORM -->
          ${draft.type === 'expense' || draft.type === 'subscription' ? `
            <label class="entry-field">
              <span>${draft.type === 'expense' ? 'Expense Name' : 'Service Name'}</span>
              <input type="text" data-entry-field="title" value="${(draft.title || '').replace(/"/g, '&quot;')}" placeholder="e.g., Server Hosting" />
            </label>
            <div class="entry-inline-grid">
              <label class="entry-field">
                <span>Amount ($)</span>
                <input type="number" step="0.01" min="0" data-entry-field="amount" value="${draft.amount || ''}" placeholder="0.00" />
              </label>
              <label class="entry-field">
                <span>${draft.type === 'expense' ? 'Date' : 'Next Renewal'}</span>
                <input type="date" data-entry-field="${draft.type === 'expense' ? 'date' : 'renewalDate'}" value="${draft.type === 'expense' ? (draft.date || state.selectedDate) : (draft.renewalDate || state.selectedDate)}" />
              </label>
            </div>
            <label class="entry-field">
              <span>Category</span>
              <input type="text" data-entry-field="category" value="${(draft.category || '').replace(/"/g, '&quot;')}" placeholder="e.g., Software" />
            </label>
            <label class="entry-field">
              <span>Description</span>
              <textarea rows="3" data-entry-field="description" placeholder="Add details">${(draft.description || '').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</textarea>
            </label>
          ` : ''}

          <!-- 6. MOOD & HABIT & GOALS (Abbreviated to keep it clean) -->
          ${draft.type === 'mood' ? `
            <div class="mood-picker-wrap">
              <span class="mood-picker-label">Mood</span>
              <div class="mood-picker-grid">
                ${moodOptions.map((mood) => `
                  <button type="button" class="mood-option ${draft.mood === mood ? 'selected' : ''}" data-entry-field="mood" data-entry-value="${mood}">${mood}</button>
                `).join('')}
              </div>
            </div>
            <label class="entry-field">
              <span>Note</span>
              <textarea rows="3" data-entry-field="note" placeholder="Add a quick note">${(draft.note || '').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</textarea>
            </label>
          ` : ''}

          </div>
        </div>

        <div class="entry-form-actions">
          <button class="secondary-btn" type="button" data-action="close-entry-modal">Cancel</button>
          <button class="primary-btn compact-btn" type="button" data-action="save-entry">${draft.type === 'event' && draft.id ? 'Update Event' : (draft.type === 'task' ? 'Add Task' : 'Save')}</button>
        </div>
      </div>
    </div>
  `;
}

function renderProfilePage() {
  const user = state.user || {};
  const profile = user.profile || {};
  const draft = state.profileDraft || {
    name: user.name || '',
    email: user.email || '',
    dateOfBirth: profile.dateOfBirth ? new Date(profile.dateOfBirth).toISOString().slice(0, 10) : '',
    location: profile.location || '',
    gender: profile.gender || '',
  };

  if (state.profileEditing) {
    return `
      

        <div class="glass-card profile-panel">
          <div class="profile-avatar large">${(user.name || 'S').charAt(0).toUpperCase()}</div>
          <div class="profile-form-grid">
            <label>
              Full Name
              <input class="profile-input" data-field="name" value="${(draft.name || '').replace(/"/g, '&quot;')}" />
            </label>
            <label>
              Email
              <input class="profile-input" data-field="email" type="email" value="${(draft.email || '').replace(/"/g, '&quot;')}" />
            </label>
            <label>
              Date of Birth
              <input class="profile-input" data-field="dateOfBirth" type="date" value="${draft.dateOfBirth || ''}" />
            </label>
            <label>
              Location
              <input class="profile-input" data-field="location" value="${(draft.location || '').replace(/"/g, '&quot;')}" />
            </label>
            <label>
              Gender
              <input class="profile-input" data-field="gender" value="${(draft.gender || '').replace(/"/g, '&quot;')}" />
            </label>
          </div>

          <div class="profile-actions">
            <button class="secondary-btn" type="button" data-action="profile-cancel">Cancel</button>
            <button class="primary-btn compact-btn" type="button" data-action="profile-save">Save Changes</button>
          </div>
        </div>
      </section>
    `;
  }

  return `
   <div class="page-header profile-header">
  <h2>Profile</h2>
</div>

      <div class="glass-card profile-panel">
        <div class="profile-avatar large">${(user.name || 'S').charAt(0).toUpperCase()}</div>
        <div class="profile-name">${user.name || 'DaySync User'}</div>
        <div class="profile-email">${user.email || 'No email'}</div>

        <div class="profile-details">
          <div class="profile-row"><span>Date of Birth</span><strong>${profile.dateOfBirth ? new Date(profile.dateOfBirth).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' }) : 'Not set'}</strong></div>
          <div class="profile-row"><span>Location</span><strong>${profile.location || 'Not set'}</strong></div>
          <div class="profile-row"><span>Gender</span><strong>${profile.gender || 'Not set'}</strong></div>
          <div class="profile-row"><span>Theme</span><strong>${state.theme === 'light' ? 'Light Mode' : 'Dark Mode'}</strong></div>
        </div>

        <button class="primary-btn compact-btn" type="button" data-action="profile-edit">Edit Profile</button>
      </div>
    </section>
  `;
}

function renderHomePage() {
  const today = new Date();
  const todayKey = formatDateKey(today);
  const monthLabel = new Date(state.currentYear, state.currentMonth, 1).toLocaleDateString('en-IN', {
    month: 'long', year: 'numeric',
  });
  const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const firstDayOfMonth = new Date(state.currentYear, state.currentMonth, 1);
  const offset = firstDayOfMonth.getDay();
  const totalDaysInMonth = new Date(state.currentYear, state.currentMonth + 1, 0).getDate();
  const totalDaysInPrevMonth = new Date(state.currentYear, state.currentMonth, 0).getDate();
  const entriesByDate = {
    events: new Set((state.data.events || []).map((event) => getRecordDateKey(event.date))),
    tasks: new Set((state.data.tasks || []).filter((task) => !isJunkTask(task)).map((task) => getRecordDateKey(task.date))),
    moods: new Set((state.data.moods || []).map((mood) => getRecordDateKey(mood.date))),
  };
  const calendarDays = [];
  for (let i = 0; i < offset; i += 1) {
    calendarDays.push({ value: totalDaysInPrevMonth - offset + i + 1, empty: true });
  }
  for (let day = 1; day <= totalDaysInMonth; day += 1) {
    const iso = formatDateKey(new Date(state.currentYear, state.currentMonth, day));
    calendarDays.push({
      value: day, empty: false, active: iso === state.selectedDate, iso,
      hasEvent: entriesByDate.events.has(iso), hasTask: entriesByDate.tasks.has(iso), hasMood: entriesByDate.moods.has(iso),
    });
  }
  while (calendarDays.length % 7 !== 0) {
    calendarDays.push({ value: calendarDays.length - totalDaysInMonth - offset + 1, empty: true });
  }

  const allTasks = (Array.isArray(state.data.tasks) ? state.data.tasks : []).filter((task) => !isJunkTask(task));
  const todaysTasks = allTasks.filter((task) => getRecordDateKey(task.date) === todayKey)
    .sort((a, b) => Number(Boolean(a.completed || a.status === 'Completed')) - Number(Boolean(b.completed || b.status === 'Completed')));
  const completedToday = todaysTasks.filter((task) => task.completed || task.status === 'Completed').length;
  const totalToday = todaysTasks.length;
  const progressPercent = totalToday ? Math.round((completedToday / totalToday) * 100) : 0;
  const todaysEvents = (Array.isArray(state.data.events) ? state.data.events : [])
    .filter((event) => getRecordDateKey(event.date) === todayKey)
    .sort((a, b) => String(a.time || '').localeCompare(String(b.time || '')));
  const transactions = Array.isArray(state.financeData) ? state.financeData : [];
  const todaysTransactions = transactions.filter((transaction) => getRecordDateKey(transaction.date) === todayKey);
  const incomeOf = (rows) => rows.filter((row) => String(row.type || '').toLowerCase() === 'income')
    .reduce((sum, row) => sum + (Number(row.amount) || 0), 0);
  const expenseOf = (rows) => rows.filter((row) => String(row.type || '').toLowerCase() === 'expense')
    .reduce((sum, row) => sum + (Number(row.amount) || 0), 0);
  const todaysIncome = incomeOf(todaysTransactions);
  const todaysExpense = expenseOf(todaysTransactions);
  const totalBalance = incomeOf(transactions) - expenseOf(transactions);
  const deviceNotificationsEnabled = areDeviceNotificationsEnabled();
  const isLightTheme = state.theme === 'light';
  const weather = state.weather || {};
  const liveCurrent = weather.data?.current;
  const liveDaily = weather.data?.daily;
  const weatherCode = liveCurrent?.weather_code;
  const weatherText = liveCurrent ? weatherConditionText(weatherCode) : 'Tap View Weather for live conditions';
  const weatherIcon = liveCurrent ? weatherConditionIcon(weatherCode, liveCurrent.is_day) : '☁️';
  const eventCountForSelectedDay = state.data.events.filter((event) => getRecordDateKey(event.date) === state.selectedDate).length;
  const selectedWeatherLocation = weather.locationLabel ? escapeHtml(weather.locationLabel) : 'Local forecast';

  return `
    <section class="screen home-screen" aria-label="DaySync home">
      <section class="hero glass-card page-fixed-header home-hero">
        <div class="hero-top">
          <div class="brand">
            <div class="brand-mark">${renderSahraLogo(52)}</div>
            <div class="brand-text"><h1>DaySync</h1><p>DAILY PLANNER</p></div>
          </div>
        </div>
      </section>

      <section class="glass-card layout-card date-weather-card home-weather-card" aria-label="Weather overview">
        <div class="weather-topline">
          <div class="weather-date-copy">
            <div class="date-weather-day">${today.toLocaleDateString('en-IN', { weekday: 'long' })}</div>
            <div class="date-weather-date">${today.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })}</div>
          </div>
          <button class="weather-view-button" type="button" data-action="open-weather"><span>View Weather</span><span aria-hidden="true">↗</span></button>
        </div>
        <div class="weather-overview-row">
          <div class="date-weather-temp-wrap">
            <div class="temp-value">${liveCurrent ? `${Math.round(Number(liveCurrent.temperature_2m))}°` : '—°'}<span>C</span></div>
            <div class="weather-meta">${escapeHtml(weatherText)}</div>
            ${liveCurrent && liveDaily ? `<div class="weather-range">H ${Math.round(Number(liveDaily.temperature_2m_max?.[0]))}° · L ${Math.round(Number(liveDaily.temperature_2m_min?.[0]))}°</div>` : `<div class="weather-range">${weather.status === 'error' ? 'Weather unavailable' : 'Live data · no sample values'}</div>`}
          </div>
          <div class="weather-icon" aria-hidden="true">${weatherIcon}</div>
        </div>
        <div class="weather-live-footer"><span class="weather-live-dot ${liveCurrent ? 'is-live' : ''}"></span><span>${liveCurrent ? `Live · ${selectedWeatherLocation}` : (weather.status === 'loading' ? 'Loading live weather…' : 'Real weather appears after you open View Weather')}</span></div>
      </section>

      <section class="glass-card layout-card calendar-card">
        <div class="calendar-header"><h3>${monthLabel}</h3><div class="calendar-actions">
          <button class="calendar-arrow" type="button" data-action="prev-month" aria-label="Previous month">‹</button>
          <button class="calendar-arrow" type="button" data-action="next-month" aria-label="Next month">›</button>
          <button class="today-button" type="button" data-action="today">Today</button>
        </div></div>
        <div class="calendar-grid">
          ${weekdays.map((day) => `<div class="calendar-weekday">${day}</div>`).join('')}
          ${calendarDays.map((day) => {
            const indicators = [];
            if (day.hasEvent) indicators.push('<span class="mini-indicator event"></span>');
            if (day.hasTask) indicators.push('<span class="mini-indicator task"></span>');
            if (day.hasMood) indicators.push('<span class="mini-indicator mood"></span>');
            return `<button class="calendar-day ${day.empty ? 'dim' : ''} ${day.active ? 'selected' : ''}" type="button" data-date="${day.iso || ''}" ${day.empty ? 'disabled' : ''}><span>${day.value}</span>${indicators.length ? `<span class="calendar-indicators">${indicators.join('')}</span>` : ''}</button>`;
          }).join('')}
        </div>
        <div class="event-row">
          <div class="event-status"><span class="status-dot"></span><span>${eventCountForSelectedDay ? `Selected day has ${eventCountForSelectedDay} event(s)` : 'No events on this day'}</span></div>
          <div class="event-actions"><button class="show-event" type="button" data-action="show-selected-day">Show</button><button class="add-event" type="button" data-action="open-add-entry" data-type="event">+ Add Event</button></div>
        </div>
      </section>

      <section class="glass-card layout-card progress-card">
        <div class="card-header compact"><h3>Today's Progress</h3><span class="chip">${progressPercent}%</span></div>
        <div class="progress-block"><div class="progress-row"><div class="progress-label"><span>Today's task completion</span><strong>${progressPercent}%</strong></div><div class="progress-bar"><div class="progress-fill" style="width:${progressPercent}%"></div></div></div></div>
        <div class="progress-footer">${completedToday} / ${totalToday} tasks complete today</div>
      </section>

      <section class="daily-programs-section" aria-label="Today's Programs">
        <header class="daily-programs-heading"><div><p class="daily-programs-eyebrow">YOUR DAY AT A GLANCE</p><h2>Today's Programs</h2><p>Everything planned and recorded for today.</p></div><span class="daily-date-pill">${today.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })}</span></header>

        <section class="glass-card daily-program-card daily-tasks-panel">
          <div class="daily-program-card-header"><div class="daily-program-title"><span class="daily-program-icon">✓</span><div><h3>Today's Tasks</h3><p>${completedToday} of ${totalToday} complete</p></div></div><button class="daily-view-link" type="button" data-view="tasks">View all <span>↗</span></button></div>
          ${todaysTasks.length ? `<div class="daily-task-list">${todaysTasks.map((task) => {
            const done = Boolean(task.completed || task.status === 'Completed');
            const priority = String(task.priority || 'Normal');
            const priorityClass = priority.toLowerCase().replace(/[^a-z0-9]+/g, '-');
            const time = task.time ? new Date(`2000-01-01T${String(task.time).slice(0,5)}:00`).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }) : '';
            const id = task.id || task._id || '';
            return `<article class="daily-task-row ${done ? 'is-complete' : ''}"><button type="button" class="daily-task-check ${done ? 'is-checked' : ''}" data-action="toggle-task" data-task-id="${escapeAttribute(id)}" aria-label="${done ? 'Mark incomplete' : 'Complete'} ${escapeAttribute(task.title || task.name || 'task')}">${done ? '✓' : ''}</button><div class="daily-task-copy"><strong>${escapeHtml(task.title || task.name || 'Untitled task')}</strong><span>${time ? `${escapeHtml(time)} · ` : ''}${escapeHtml(task.category || 'Task')}</span></div><span class="daily-priority priority-${priorityClass}">${escapeHtml(priority)}</span></article>`;
          }).join('')}</div>` : `<div class="daily-empty-state"><span class="daily-empty-icon">✓</span><div><strong>No tasks for today</strong><p>Add a task with today's date to plan your day.</p></div><button type="button" class="daily-add-button" data-action="open-add-entry" data-type="task">+ Add Task</button></div>`}
        </section>

        <section class="glass-card daily-program-card daily-events-panel">
          <div class="daily-program-card-header"><div class="daily-program-title"><span class="daily-program-icon">▦</span><div><h3>Today's Events</h3><p>${todaysEvents.length} scheduled</p></div></div><button class="daily-view-link" type="button" data-action="view-today-events">View all <span>↗</span></button></div>
          ${todaysEvents.length ? `<div class="daily-event-list">${todaysEvents.map((event) => {
            const id = event.id || event._id || '';
            const title = event.title || event.name || 'Untitled event';
            return `<article class="daily-event-row"><button class="daily-event-title" type="button" data-action="show-dashboard-event" data-event-id="${escapeAttribute(id)}">${escapeHtml(title)}</button><button class="daily-event-edit" type="button" data-action="edit-dashboard-event" data-event-id="${escapeAttribute(id)}" aria-label="Edit ${escapeAttribute(title)}" title="Edit event">Edit</button></article>`;
          }).join('')}</div>` : `<div class="daily-empty-state"><span class="daily-empty-icon">▦</span><div><strong>No events for today</strong><p>Your saved events for today will appear here.</p></div><button type="button" class="daily-add-button" data-action="open-add-entry" data-type="event">+ Add Event</button></div>`}
        </section>

        <section class="glass-card daily-program-card daily-finance-panel">
          <div class="daily-program-card-header"><div class="daily-program-title"><span class="daily-program-icon">₹</span><div><h3>Income &amp; Expenses</h3><p>From your saved transactions</p></div></div><button class="daily-view-link" type="button" data-view="finance">Finance <span>↗</span></button></div>
          <div class="daily-money-grid">
            <article class="daily-money-card income"><span>Today's income</span><strong>${formatINR(todaysIncome)}</strong></article>
            <article class="daily-money-card expense"><span>Today's expenses</span><strong>${formatINR(todaysExpense)}</strong></article>
            <article class="daily-money-card net"><span>Today's net</span><strong>${formatINR(todaysIncome - todaysExpense)}</strong><small>Income minus expenses today</small></article>
            <article class="daily-money-card balance"><span>Total balance</span><strong>${formatINR(totalBalance)}</strong><small>All saved income minus expenses</small></article>
          </div>
          ${todaysTransactions.length ? `<div class="daily-transactions-list"><h4>Today's transactions</h4>${todaysTransactions.slice().sort((a,b)=>new Date(b.date)-new Date(a.date)).map((transaction) => {
            const isIncome = String(transaction.type || '').toLowerCase() === 'income';
            return `<div class="daily-transaction-row"><span class="daily-transaction-type ${isIncome ? 'is-income' : 'is-expense'}">${isIncome ? '↙' : '↗'}</span><span class="daily-transaction-name">${escapeHtml(transaction.category || transaction.title || transaction.note || (isIncome ? 'Income' : 'Expense'))}<small>${escapeHtml(transaction.note || transaction.description || transaction.paymentMethod || transaction.payment_method || '')}</small></span><strong class="${isIncome ? 'money-positive' : 'money-negative'}">${isIncome ? '+' : '−'}${formatINR(transaction.amount).replace(/^₹\s?/, '₹')}</strong></div>`;
          }).join('')}</div>` : `<p class="daily-finance-empty">No income or expense transactions recorded today.</p>`}
        </section>
      </section>
    </section>
  `;
}

function weatherConditionText(code) {
  const c = Number(code);
  if (c === 0) return 'Clear sky';
  if (c === 1) return 'Mainly clear';
  if (c === 2) return 'Partly cloudy';
  if (c === 3) return 'Overcast';
  if (c === 45 || c === 48) return 'Foggy';
  if ([51, 53, 55].includes(c)) return 'Drizzle';
  if ([56, 57].includes(c)) return 'Freezing drizzle';
  if ([61, 63, 65].includes(c)) return 'Rain';
  if ([66, 67].includes(c)) return 'Freezing rain';
  if ([71, 73, 75, 77].includes(c)) return 'Snow';
  if ([80, 81, 82].includes(c)) return 'Rain showers';
  if ([85, 86].includes(c)) return 'Snow showers';
  if (c === 95) return 'Thunderstorm';
  if ([96, 99].includes(c)) return 'Thunderstorm with hail';
  return 'Conditions unavailable';
}

function weatherConditionIcon(code, isDay = 1) {
  const c = Number(code);
  if (c === 0) return Number(isDay) ? '☀️' : '🌙';
  if ([1, 2].includes(c)) return Number(isDay) ? '🌤️' : '☁️';
  if (c === 3) return '☁️';
  if ([45, 48].includes(c)) return '🌫️';
  if ([51,53,55,56,57,61,63,65,66,67,80,81,82].includes(c)) return '🌧️';
  if ([71,73,75,77,85,86].includes(c)) return '🌨️';
  if ([95,96,99].includes(c)) return '⛈️';
  return '🌦️';
}

function formatWeatherTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value).slice(-5) : date.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
}

function renderWeatherPage() {
  const weather = state.weather || {};
  const data = weather.data;
  const current = data?.current;
  const daily = data?.daily;
  const hourly = data?.hourly;
  const currentHour = current && hourly?.time?.length ? Math.max(0, hourly.time.reduce((best, value, index) => {
    const target = Date.parse(current.time || '');
    const candidate = Date.parse(value || '');
    if (!Number.isFinite(candidate) || !Number.isFinite(target)) return best;
    return Math.abs(candidate - target) < Math.abs(Date.parse(hourly.time[best] || '') - target) ? index : best;
  }, 0)) : 0;
  const light = state.theme === 'light';
  const safeLocation = escapeHtml(weather.locationLabel || 'Current location');
  const metric = (label, value, hint = '', icon = '•') => `<article class="weather-metric-card"><span class="weather-metric-icon" aria-hidden="true">${icon}</span><div class="weather-metric-copy"><span>${label}</span><strong>${value}</strong>${hint ? `<small>${hint}</small>` : ''}</div></article>`;
  const statusContent = weather.status === 'loading'
    ? `<div class="weather-status-panel is-loading"><span class="weather-spinner"></span><div><strong>Getting real weather…</strong><p>Fetching current conditions and the forecast.</p></div></div>`
    : weather.status === 'error'
      ? `<div class="weather-status-panel is-error"><span class="weather-status-symbol">!</span><div><strong>Weather unavailable</strong><p>${escapeHtml(weather.error || 'Could not fetch weather data.')}</p><p>Allow location access or search for a city below.</p>${window.Capacitor?.isNativePlatform?.() && /location|permission|gps|services|denied/i.test(weather.error || '') ? `<div class="weather-permission-actions">${/device location is turned off|location services|provider disabled/i.test(weather.error || '') ? `<button type="button" data-action="open-device-location-settings">Enable device location</button>` : `<button type="button" data-action="open-location-permission-settings">Enable DaySync location permission</button>`}</div>` : ''}</div></div>`
      : !current
        ? `<div class="weather-status-panel"><span class="weather-status-symbol">☁</span><div><strong>Live weather, not estimates</strong><p>Use your device location or search a city to load current weather from the forecast service.</p></div></div>`
        : '';
  return `
    <section class="screen weather-page" aria-label="Detailed weather">
      <header class="weather-page-header daysync-common-header"><button type="button" class="daysync-page-back-button weather-back-button" data-action="weather-back" aria-label="Back to home" title="Back to Home">‹</button><div class="weather-page-heading"><p>DAYSYNC • LIVE FORECAST</p><h1>Weather</h1><span>${safeLocation}</span></div><button type="button" class="weather-refresh-button" data-action="weather-refresh" ${weather.status === 'loading' ? 'disabled' : ''} aria-label="Refresh weather">↻</button></header>
      ${statusContent}
      ${current && data ? `
        <section class="weather-hero-panel">
          <div class="weather-hero-top"><span class="weather-live-label"><i></i> LIVE DATA</span><span class="weather-updated">Updated ${escapeHtml(formatWeatherTime(weather.updatedAt))}</span></div>
          <div class="weather-hero-main"><div><p class="weather-condition-label">${escapeHtml(weatherConditionText(current.weather_code))}</p><div class="weather-hero-temperature">${Math.round(Number(current.temperature_2m))}<span>°C</span></div><p class="weather-feels-like">Feels like ${Math.round(Number(current.apparent_temperature))}°C</p></div><div class="weather-hero-icon" aria-hidden="true">${weatherConditionIcon(current.weather_code, current.is_day)}</div></div>
          <div class="weather-hero-range"><span>Today’s high <strong>${Math.round(Number(daily?.temperature_2m_max?.[0]))}°</strong></span><span>Today’s low <strong>${Math.round(Number(daily?.temperature_2m_min?.[0]))}°</strong></span></div>
        </section>
        <section class="weather-detail-section"><div class="weather-section-heading"><div><p>RIGHT NOW</p><h2>Weather details</h2></div><span>Real-time forecast</span></div>
          <div class="weather-metrics-grid">
            ${metric('Humidity', `${Math.round(Number(current.relative_humidity_2m))}%`, 'Relative humidity', '◌')}
            ${metric('Wind speed', `${Math.round(Number(current.wind_speed_10m))} km/h`, `Direction ${Math.round(Number(current.wind_direction_10m))}°`, '↗')}
            ${metric('Wind gusts', `${Math.round(Number(current.wind_gusts_10m))} km/h`, 'Peak wind gust', '≋')}
            ${metric('Pressure', `${Math.round(Number(current.pressure_msl))} hPa`, 'Sea-level pressure', '⌁')}
            ${metric('Visibility', Number.isFinite(Number(hourly?.visibility?.[currentHour])) ? `${(Number(hourly.visibility[currentHour]) / 1000).toFixed(1)} km` : '—', 'Forecast estimate', '◉')}
            ${metric('Dew point', Number.isFinite(Number(hourly?.dew_point_2m?.[currentHour])) ? `${Math.round(Number(hourly.dew_point_2m[currentHour]))}°C` : '—', 'Moisture in the air', '❄')}
            ${metric('UV index', Number.isFinite(Number(hourly?.uv_index?.[currentHour])) ? Number(hourly.uv_index[currentHour]).toFixed(1) : (Number.isFinite(Number(daily?.uv_index_max?.[0])) ? `Max ${Number(daily.uv_index_max[0]).toFixed(1)}` : '—'), 'Sun exposure level', '☼')}
            ${metric('Precipitation', `${Number(current.precipitation || 0).toFixed(1)} mm`, `Rain ${Number(current.rain || 0).toFixed(1)} mm · Showers ${Number(current.showers || 0).toFixed(1)} mm`, '☂')}
            ${metric('Cloud cover', `${Math.round(Number(current.cloud_cover))}%`, 'Sky covered by clouds', '☁')}
            ${metric('Rain chance', Number.isFinite(Number(hourly?.precipitation_probability?.[currentHour])) ? `${Math.round(Number(hourly.precipitation_probability[currentHour]))}%` : (Number.isFinite(Number(daily?.precipitation_probability_max?.[0])) ? `${Math.round(Number(daily.precipitation_probability_max[0]))}% max today` : '—'), 'Probability of precipitation', '◒')}
          </div>
        </section>
        <section class="weather-sun-grid"><article class="weather-sun-card sunrise"><span>☀</span><div><small>Sunrise</small><strong>${escapeHtml(formatWeatherTime(daily?.sunrise?.[0]))}</strong></div></article><article class="weather-sun-card sunset"><span>☾</span><div><small>Sunset</small><strong>${escapeHtml(formatWeatherTime(daily?.sunset?.[0]))}</strong></div></article></section>
        <section class="weather-detail-section"><div class="weather-section-heading"><div><p>COMING UP</p><h2>Hourly forecast</h2></div><span>Next 6 hours</span></div><div class="weather-hourly-strip">${(hourly?.time || []).slice(currentHour, currentHour + 6).map((time, idx) => { const i = currentHour + idx; return `<article class="weather-hour-card"><span>${idx === 0 ? 'Now' : escapeHtml(formatWeatherTime(time))}</span><span class="weather-hour-icon">${weatherConditionIcon(hourly.weather_code?.[i], 1)}</span><strong>${Math.round(Number(hourly.temperature_2m?.[i]))}°</strong><small>${Number.isFinite(Number(hourly.precipitation_probability?.[i])) ? `${Math.round(Number(hourly.precipitation_probability[i]))}% rain` : escapeHtml(weatherConditionText(hourly.weather_code?.[i]))}</small></article>`; }).join('')}</div></section>
        <section class="weather-detail-section"><div class="weather-section-heading"><div><p>PLAN AHEAD</p><h2>7-day forecast</h2></div><span>Daily outlook</span></div><div class="weather-daily-list">${(daily?.time || []).map((date, i) => `<article class="weather-daily-row"><div class="weather-daily-day"><strong>${i === 0 ? 'Today' : escapeHtml(new Date(`${date}T12:00:00`).toLocaleDateString('en-IN', { weekday: 'short' }))}</strong><small>${escapeHtml(new Date(`${date}T12:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }))}</small></div><span class="weather-daily-icon">${weatherConditionIcon(daily.weather_code?.[i], 1)}</span><span class="weather-daily-condition">${escapeHtml(weatherConditionText(daily.weather_code?.[i]))}</span><div class="weather-daily-temps"><span>${Math.round(Number(daily.temperature_2m_min?.[i]))}°</span><i><b style="width:${Math.max(8, Math.min(100, (Number(daily.temperature_2m_max?.[i]) - Number(daily.temperature_2m_min?.[i]) + 8) * 5))}%"></b></i><strong>${Math.round(Number(daily.temperature_2m_max?.[i]))}°</strong></div></article>`).join('')}</div></section>
      ` : ''}
      <section class="weather-search-panel"><div><p>LOCATION</p><h2>Check another city</h2><span>Search a city to load its real forecast.</span></div><form data-weather-search-form class="weather-search-form"><input name="city" type="search" placeholder="Enter city or town" autocomplete="off" required minlength="2" aria-label="City for weather forecast"><button type="submit" ${weather.status === 'loading' ? 'disabled' : ''}>Search</button></form><button type="button" class="weather-use-location" data-action="weather-refresh" ${weather.status === 'loading' ? 'disabled' : ''}>↗ Use my current location</button></section>
      <p class="weather-source-note">Weather and forecast provided by Open-Meteo. Location access is used only to find local forecast coordinates.</p>
    </section>`;
}

async function openDaySyncNativeSettings(method) {
  const plugin = window.Capacitor?.Plugins?.DaySyncSettings;
  if (!window.Capacitor?.isNativePlatform?.() || typeof plugin?.[method] !== 'function') {
    showToast('Open your device Settings and select DaySync permissions.');
    return;
  }
  try { await plugin[method](); }
  catch (error) { showToast(error.message || 'Could not open device settings.'); }
}

async function geocodeWeatherCity(city) {
  const url = `https://geocoding-api.open-meteo.com/v1/search?${new URLSearchParams({ name: city, count: '1', language: 'en', format: 'json' })}`;
  const response = await fetch(url);
  if (!response.ok) throw new Error('City search failed. Please try again.');
  const payload = await response.json();
  const place = payload.results?.[0];
  if (!place) throw new Error(`No location found for “${city}”. Check the spelling and try again.`);
  return { latitude: place.latitude, longitude: place.longitude, label: [place.name, place.admin1, place.country].filter(Boolean).filter((x, i, arr) => arr.indexOf(x) === i).join(', ') };
}

async function getBrowserCoordinates() {
  const isNative = Boolean(window.Capacitor?.isNativePlatform?.());
  if (isNative) {
    try {
      let permissions = await Geolocation.checkPermissions();
      const allowed = () => permissions.location === 'granted' || permissions.coarseLocation === 'granted';
      if (!allowed()) {
        permissions = await Geolocation.requestPermissions({ permissions: ['location', 'coarseLocation'] });
      }
      if (!allowed()) {
        throw new Error('DaySync does not have location permission. Enable Location permission for DaySync in App settings, or search for a city below.');
      }
      const position = await Geolocation.getCurrentPosition({
        enableHighAccuracy: permissions.location === 'granted',
        timeout: 15000,
        maximumAge: 0,
      });
      return {
        latitude: position.coords.latitude,
        longitude: position.coords.longitude,
        label: 'Your current location',
      };
    } catch (error) {
      const message = String(error?.message || '');
      if (/denied|permission/i.test(message)) {
        throw new Error('DaySync location permission is off. Enable Location permission for DaySync in App settings, or search for a city below.');
      }
      if (/disabled|services|location provider/i.test(message)) {
        throw new Error('Device location is turned off. Turn on Location in your phone quick settings, then try again.');
      }
      throw new Error(`${message || 'Could not determine your device location.'} You can also search for a city below.`);
    }
  }

  if (!navigator.geolocation) throw new Error('This browser does not support location access. Search for a city below.');
  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(
      (position) => resolve({ latitude: position.coords.latitude, longitude: position.coords.longitude, label: 'Your current location' }),
      (error) => reject(new Error(error.code === 1
        ? 'Location permission was denied. Allow location access in browser settings, or search for a city below.'
        : error.code === 2
          ? 'Your location is unavailable. Turn on location services or search for a city below.'
          : 'Location lookup timed out. Try again or search for a city below.')),
      { enableHighAccuracy: false, timeout: 15000, maximumAge: 0 },
    );
  });
}

async function fetchLiveWeather(location, requestId) {
  const params = new URLSearchParams({
    latitude: String(location.latitude), longitude: String(location.longitude),
    current: 'temperature_2m,relative_humidity_2m,apparent_temperature,is_day,precipitation,rain,showers,weather_code,cloud_cover,pressure_msl,wind_speed_10m,wind_direction_10m,wind_gusts_10m',
    hourly: 'temperature_2m,precipitation_probability,weather_code,visibility,dew_point_2m,uv_index',
    daily: 'weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset,uv_index_max,precipitation_probability_max',
    timezone: 'auto', forecast_days: '7', wind_speed_unit: 'kmh', temperature_unit: 'celsius', precipitation_unit: 'mm',
  });
  const response = await fetch(`https://api.open-meteo.com/v1/forecast?${params.toString()}`, { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`Weather service returned ${response.status}. Please try again.`);
  const data = await response.json();
  if (!data.current || !data.daily || !data.hourly) throw new Error('The weather service returned incomplete data. Please refresh.');
  if (state.weather.requestId !== requestId) return;
  state.weather = { ...state.weather, status: 'success', data, locationLabel: location.label, error: '', updatedAt: new Date().toISOString() };
}

async function loadWeatherForCurrentLocation(city = '') {
  const requestId = Number(state.weather.requestId || 0) + 1;
  state.weather = { ...state.weather, requestId, status: 'loading', error: '', data: null, locationLabel: city ? '' : 'Your current location' };
  if (state.view === 'weather') renderLayout();
  try {
    let location;
    if (city) {
      location = await geocodeWeatherCity(city);
    } else {
      // A refresh without a city search must always use a fresh device fix.
      // Never silently substitute a previously selected or profile city.
      location = await getBrowserCoordinates();
    }
    await fetchLiveWeather(location, requestId);
  } catch (error) {
    if (state.weather.requestId === requestId) {
      state.weather = { ...state.weather, status: 'error', error: error.message || 'Unable to load weather data.' };
    }
  } finally {
    if (state.view === 'weather' && state.weather.requestId === requestId) renderLayout();
  }
}


function renderFocusPage() {
  const total = Math.max(1, Number(state.focusInitialSeconds) || 1500);
  const left = Math.max(0, Number(state.focusSeconds) || 0);
  const progress = Math.min(100, Math.max(0, ((total - left) / total) * 100));
  const mm = String(Math.floor(left / 60)).padStart(2, '0');
  const ss = String(left % 60).padStart(2, '0');
  const light = state.theme === 'light';
  const sessions = Array.isArray(state.focusSessions) ? state.focusSessions : [];
  const todayKey = formatDateKey(new Date());
  const todaySessions = sessions.filter((x) => x.date === todayKey && x.completed);
  const todayMinutes = todaySessions.reduce((sum, x) => sum + (Number(x.minutes) || 0), 0);
  return `
    <section class="screen focus-screen" aria-label="Focus Timer">
      <header class="focus-header">
        <button class="focus-back" type="button" data-action="focus-back" aria-label="Back">‹</button>
        <div class="focus-title-copy"><p class="focus-eyebrow">DAYSYNC • FOCUS SESSION</p><h1>Focus Timer</h1></div>
        <span class="focus-mode-pill">${state.focusRunning ? 'FOCUSING' : state.focusAlarmActive ? 'COMPLETE' : 'READY'}</span>
      </header>
      <div class="focus-card glass-card">
        <div class="focus-label-row"><label for="focus-label">Session</label><input id="focus-label" maxlength="60" value="${escapeAttribute(state.focusLabel || 'Study session')}" placeholder="Study session" /></div>
        <div class="focus-ring-wrap">
          <svg class="focus-ring" viewBox="0 0 240 240" role="img" aria-label="Timer progress">
            <defs><linearGradient id="focusGradient" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#38bdf8"/><stop offset="52%" stop-color="#22d3a6"/><stop offset="100%" stop-color="#4ade80"/></linearGradient></defs>
            <g class="focus-ring-ticks">${Array.from({length:60},(_,i)=>`<line x1="120" y1="7" x2="120" y2="${i%5===0?16:11}" transform="rotate(${i*6} 120 120)" />`).join('')}</g>
            <circle class="focus-ring-track" cx="120" cy="120" r="101"></circle>
            <circle class="focus-ring-progress" cx="120" cy="120" r="101" style="stroke-dasharray: ${2*Math.PI*101}; stroke-dashoffset: ${(2*Math.PI*101)*(1-progress/100)}"></circle>
          </svg>
          <div class="focus-clock"><strong id="focus-clock">${mm}:${ss}</strong><span id="focus-status">${state.focusRunning ? 'STAY IN THE FLOW' : state.focusAlarmActive ? 'SESSION COMPLETE' : 'READY WHEN YOU ARE'}</span></div>
        </div>
        <div class="focus-controls">
          <button type="button" class="focus-control secondary" data-action="focus-reset" aria-label="Reset timer" title="Reset">↺</button>
          <button type="button" class="focus-control primary" data-action="focus-start" aria-label="Start timer" title="Start">▶</button>
          <button type="button" class="focus-control secondary" data-action="focus-pause" aria-label="Pause timer" title="Pause">⬜</button>
        </div>
        <div class="focus-custom"><label for="focus-minutes">Session length</label><div class="focus-custom-row"><input id="focus-minutes" type="number" min="1" max="180" value="${Math.max(1, Math.round((state.focusSeconds > 0 ? state.focusSeconds : total)/60))}" ${state.focusRunning ? 'disabled' : ''}/><span>minutes</span><button type="button" data-action="focus-set" ${state.focusRunning ? 'disabled' : ''}>Set time</button></div></div>
        <div class="focus-presets"><button type="button" data-focus-minutes="15" ${state.focusRunning ? 'disabled' : ''}>15 min</button><button type="button" data-focus-minutes="25" ${state.focusRunning ? 'disabled' : ''}>25 min</button><button type="button" data-focus-minutes="45" ${state.focusRunning ? 'disabled' : ''}>45 min</button><button type="button" data-focus-minutes="60" ${state.focusRunning ? 'disabled' : ''}>60 min</button></div>
        <p class="focus-tip">${light ? 'A clear mind starts with one focused session.' : 'One session. One goal. Keep your momentum.'}</p>
      </div>
      <div class="focus-stats"><div class="focus-stat glass-card"><span>Today’s focus</span><strong>${todayMinutes} <small>min</small></strong></div><div class="focus-stat glass-card"><span>Sessions completed</span><strong>${todaySessions.length}</strong></div><div class="focus-stat glass-card"><span>Total sessions</span><strong>${sessions.filter((x)=>x.completed).length}</strong></div></div>
    </section>`;
}

let focusTicker = null;
const focusCompletionNotificationId = 941207;
const FOCUS_ALERT_DURATION_MS = 20_000;
let focusAudioContext = null;
let focusAudioNodes = [];
let focusAudioInterval = null;
let focusAudioStopTimeout = null;
let lastFocusPersistedSecond = -1;
const FOCUS_TIMER_STORAGE_KEY = 'daysyncFocusTimerState';
let nativeFocusRestorePromise = null;

function focusCreateSessionId() {
  return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}
function persistFocusTimerState() {
  try {
    localStorage.setItem(FOCUS_TIMER_STORAGE_KEY, JSON.stringify({
      focusSeconds: Number(state.focusSeconds) || 0,
      focusInitialSeconds: Number(state.focusInitialSeconds) || 1500,
      focusRunning: Boolean(state.focusRunning),
      focusEndsAt: Number(state.focusEndsAt) || null,
      focusLabel: String(state.focusLabel || 'Study session').slice(0, 60),
      focusAlarmActive: Boolean(state.focusAlarmActive),
      focusAlarmStartedAt: Number(state.focusAlarmStartedAt) || null,
      focusSessionId: state.focusSessionId || null,
      focusOccurrenceId: state.focusOccurrenceId || null,
      focusLastCompletedId: state.focusLastCompletedId || null,
    }));
  } catch (error) { console.warn('Could not persist Focus Timer state:', error); }
}
function focusStopAudio({ closeContext = true } = {}) {
  if (focusAudioInterval) clearInterval(focusAudioInterval);
  if (focusAudioStopTimeout) clearTimeout(focusAudioStopTimeout);
  focusAudioInterval = null;
  focusAudioStopTimeout = null;
  focusAudioNodes.forEach((node) => { try { node.stop(); } catch (_) {} });
  focusAudioNodes = [];
  if (closeContext && focusAudioContext) {
    const context = focusAudioContext;
    focusAudioContext = null;
    try { void context.close(); } catch (_) {}
  }
}
function focusPrimeAudio() {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return;
  try {
    if (!focusAudioContext || focusAudioContext.state === 'closed') focusAudioContext = new AudioCtx();
    if (focusAudioContext.state === 'suspended') void focusAudioContext.resume().catch(() => {});
  } catch (error) { console.warn('Focus alarm audio could not be prepared:', error); }
}
function focusStartAlarmTone(durationMs = FOCUS_ALERT_DURATION_MS) {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx || durationMs <= 0) return;
  focusStopAudio({ closeContext: false });
  try {
    if (!focusAudioContext || focusAudioContext.state === 'closed') focusAudioContext = new AudioCtx();
    const context = focusAudioContext;
    if (context.state === 'suspended') void context.resume().catch(() => {});
    const startedAt = Date.now();
    const pulse = () => {
      if (!focusAudioContext || focusAudioContext !== context || Date.now() - startedAt >= durationMs) return;
      const now = context.currentTime;
      [0, 0.18].forEach((delay, index) => {
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        oscillator.type = 'sine';
        oscillator.frequency.value = index ? 1046.5 : 880;
        gain.gain.setValueAtTime(0.0001, now + delay);
        gain.gain.exponentialRampToValueAtTime(0.2, now + delay + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + delay + 0.15);
        oscillator.connect(gain);
        gain.connect(context.destination);
        oscillator.start(now + delay);
        oscillator.stop(now + delay + 0.17);
        focusAudioNodes.push(oscillator);
        oscillator.onended = () => { focusAudioNodes = focusAudioNodes.filter((node) => node !== oscillator); try { oscillator.disconnect(); gain.disconnect(); } catch (_) {} };
      });
    };
    pulse();
    focusAudioInterval = setInterval(pulse, 650);
    focusAudioStopTimeout = setTimeout(() => focusStopAudio({ closeContext: true }), durationMs);
  } catch (error) {
    console.warn('Focus alarm audio is unavailable on this device:', error);
    focusStopAudio();
  }
}
async function focusCancelNotification({
  removeDelivered = false,
  occurrenceId = state.focusOccurrenceId,
} = {}) {
  if (!window.Capacitor?.isNativePlatform?.()) return;
  if (window.Capacitor?.getPlatform?.() === 'android') {
    const plugin = window.Capacitor.Plugins?.DaySyncAlarm;
    try {
      if (plugin?.cancelFocusTimer && occurrenceId) {
        await plugin.cancelFocusTimer({ occurrenceId: String(occurrenceId) });
      }
      await LocalNotifications.cancel({
        notifications: [{ id: focusCompletionNotificationId }],
      });
      if (removeDelivered) {
        await LocalNotifications.removeDeliveredNotifications({
          notifications: [{ id: focusCompletionNotificationId }],
        });
      }
    } catch (error) {
      console.warn('Could not cancel the native Focus Timer alert:', error.message);
      showToast(error.message || 'Could not cancel the Focus Timer alarm.');
    }
    return;
  }
  try {
    await LocalNotifications.cancel({ notifications: [{ id: focusCompletionNotificationId }] });
    if (removeDelivered) await LocalNotifications.removeDeliveredNotifications({ notifications: [{ id: focusCompletionNotificationId }] });
  } catch (error) { console.warn('Could not cancel Focus Timer notification:', error.message); }
}
async function focusScheduleNotification(seconds) {
  if (!window.Capacitor?.isNativePlatform?.()) {
    if ('Notification' in window && Notification.permission === 'default') {
      try { await Notification.requestPermission(); } catch (_) {}
    }
    return;
  }
  try {
    if (window.SAHRA_NOTIFICATIONS?.ready) await window.SAHRA_NOTIFICATIONS.ready;
    if (window.Capacitor?.getPlatform?.() === 'android') {
      const plugin = window.Capacitor.Plugins?.DaySyncAlarm;
      if (!plugin?.scheduleFocusTimer || !state.focusSessionId || !state.focusOccurrenceId) {
        throw new Error('The native Focus Timer service is unavailable. Update DaySync to schedule background completion alerts.');
      }
      await LocalNotifications.cancel({
        notifications: [{ id: focusCompletionNotificationId }],
      });
      await LocalNotifications.removeDeliveredNotifications({
        notifications: [{ id: focusCompletionNotificationId }],
      });
      let permission = await LocalNotifications.checkPermissions();
      if (permission.display !== 'granted') permission = await LocalNotifications.requestPermissions();
      if (permission.display !== 'granted') {
        showToast('Enable DaySync notifications to receive Focus Timer completion alerts in the background.');
        return;
      }
      const access = await plugin.hasExactAlarmAccess();
      if (!access.granted) {
        showToast('Allow DaySync Alarms & reminders to schedule the Focus Timer exactly.');
        await plugin.openExactAlarmSettings();
        return;
      }
      if (!access.fullScreenAllowed) {
        showToast('Allow DaySync full-screen alarms for a lock-screen Focus Timer alert.');
        await plugin.openFullScreenIntentSettings();
      }
      const result = await plugin.scheduleFocusTimer({
        sessionId: String(state.focusSessionId),
        occurrenceId: String(state.focusOccurrenceId),
        label: String(state.focusLabel || 'Focus session'),
        triggerAt: Number(state.focusEndsAt) || Date.now() + Math.max(1, seconds) * 1000,
        durationSeconds: Number(state.focusInitialSeconds) || 1500,
      });
      if (result?.needsExactAlarmAccess) {
        showToast('Allow DaySync Alarms & reminders, then resume the Focus Timer.');
      }
      return;
    }
    let permission = await LocalNotifications.checkPermissions();
    if (permission.display !== 'granted' && ['prompt', 'prompt-with-rationale', 'unknown'].includes(permission.display)) {
      permission = await LocalNotifications.requestPermissions();
    }
    if (permission.display !== 'granted') {
      showToast('Enable DaySync notifications in Android Settings to receive timer alerts while the app is in the background.');
      return;
    }
    const platform = window.Capacitor?.getPlatform?.() || 'web';
    const alarmSound = platform === 'ios' ? 'daysync_alarm.caf'
      : platform === 'android' ? 'daysync_focus.wav' : 'daysync_alarm.wav';
    await LocalNotifications.schedule({ notifications: [{
      id: focusCompletionNotificationId,
      title: 'Focus session complete',
      body: `${state.focusLabel || 'Your focus session'} is finished. Tap Repeat to start another session.`,
      schedule: { at: new Date(Date.now() + Math.max(1, seconds) * 1000), allowWhileIdle: true },
      sound: alarmSound,
      channelId: platform === 'android' ? 'daysync-focus-alarm-v3' : undefined,
      actionTypeId: 'daysync-focus-alarm-v2',
      autoCancel: false,
      ongoing: true,
      foreground: true,
      isExactNotification: true,
      isExactMandatory: true,
      extra: { type: 'focus-alarm', sessionId: String(state.focusSessionId || '') },
    }] });
  } catch (error) {
    console.warn('Could not schedule background Focus Timer alert:', error.message);
    showToast('Android could not schedule the exact Focus alarm. Allow DaySync notifications and Alarms & reminders in Settings, then start the timer again.');
  }
}
function focusUpdateClock() {
  const clock = document.getElementById('focus-clock');
  if (clock) clock.textContent = `${String(Math.floor(state.focusSeconds / 60)).padStart(2, '0')}:${String(state.focusSeconds % 60).padStart(2, '0')}`;
  const progress = document.querySelector('.focus-ring-progress');
  if (progress) progress.style.strokeDashoffset = `${(2 * Math.PI * 101) * (1 - (state.focusInitialSeconds - state.focusSeconds) / Math.max(1, state.focusInitialSeconds))}`;
}
function focusFinish({ nativeTriggered = false } = {}) {
  if (state.focusAlarmActive || (!state.focusRunning && state.focusSeconds === 0 && state.focusLastCompletedId === state.focusSessionId)) return;
  clearInterval(focusTicker); focusTicker = null;
  state.focusRunning = false;
  state.focusStartedAt = null;
  state.focusEndsAt = null;
  state.focusSeconds = 0;
  if (!state.focusSessionId) state.focusSessionId = focusCreateSessionId();
  if (state.focusLastCompletedId !== state.focusSessionId) {
    const minutes = Math.max(1, Math.round((state.focusInitialSeconds || 1500) / 60));
    const endedAt = new Date();
    // The Focus Timer records only fully completed sessions. Use the timer's
    // planned focus duration for its start boundary so pause time is not counted.
    const startedAt = new Date(endedAt.getTime() - minutes * 60 * 1000);
    const session = {
      date: formatDateKey(endedAt),
      sessionDate: formatDateKey(endedAt),
      minutes,
      plannedMinutes: minutes,
      label: state.focusLabel || 'Study session',
      completed: true,
      startedAt: startedAt.toISOString(),
      endedAt: endedAt.toISOString(),
      completedAt: endedAt.toISOString(),
      sessionId: state.focusSessionId,
    };
    const sessions = Array.isArray(state.focusSessions) ? state.focusSessions : [];
    sessions.unshift(session);
    state.focusSessions = sessions.slice(0, 500);
    state.focusLastCompletedId = state.focusSessionId;
    try { localStorage.setItem('sahraFocusSessions', JSON.stringify(state.focusSessions)); } catch (_) {}
    if (state.authenticated) {
      void apiRequest('/api/focus/sessions', {
        method: 'POST',
        headers: { 'Idempotency-Key': `focus-${state.focusSessionId}` },
        body: JSON.stringify({
          sessionId: state.focusSessionId,
          sessionDate: session.sessionDate,
          plannedMinutes: minutes,
          startedAt: session.startedAt,
          endedAt: session.endedAt,
          completed: true,
          label: session.label,
        }),
      }).catch((error) => console.warn('Focus session will remain in local history until it can sync:', error.message));
    }
  }
  state.focusAlarmActive = true;
  state.focusAlarmStartedAt = Date.now();
  persistFocusTimerState();
  const nativeAndroid = window.Capacitor?.getPlatform?.() === 'android';
  if (nativeAndroid && !nativeTriggered) {
    const plugin = window.Capacitor.Plugins?.DaySyncAlarm;
    if (plugin?.triggerFocusTimer && state.focusSessionId && state.focusOccurrenceId) {
      void plugin.triggerFocusTimer({
        sessionId: String(state.focusSessionId),
        occurrenceId: String(state.focusOccurrenceId),
        label: String(state.focusLabel || 'Focus session'),
      }).catch((error) => {
        console.error('Native Focus Timer completion could not be presented:', error);
        showToast('Focus session completed, but Android could not open its alarm screen.');
      });
    } else {
      console.error('The native Focus Timer completion service is unavailable.');
      showToast('Focus session completed, but the native alarm service is unavailable.');
    }
  } else if (!nativeAndroid && document.visibilityState !== 'hidden') {
    focusStartAlarmTone(FOCUS_ALERT_DURATION_MS);
  }
  if ('Notification' in window && Notification.permission === 'granted' && !window.Capacitor?.isNativePlatform?.() && document.visibilityState === 'hidden') {
    try { new Notification('DaySync Focus Timer', { body: `${state.focusLabel || 'Focus session'} is complete.`, icon: './image-192.png', tag: 'daysync-focus-complete' }); } catch (_) {}
  }
  if (!nativeAndroid && document.visibilityState === 'visible') {
    void focusCancelNotification({ removeDelivered: true });
  }
  showToast('Focus session complete! Your alarm will stop after 20 seconds.');
  renderLayout();
}
function focusTick() {
  if (!state.focusRunning || !state.focusEndsAt) return;
  state.focusSeconds = Math.max(0, Math.ceil((state.focusEndsAt - Date.now()) / 1000));
  if (state.focusSeconds !== lastFocusPersistedSecond) {
    lastFocusPersistedSecond = state.focusSeconds;
    persistFocusTimerState();
  }
  focusUpdateClock();
  if (state.focusSeconds <= 0) focusFinish();
}
function focusStartTicker({ resume = false, scheduleNotification = true } = {}) {
  clearInterval(focusTicker);
  state.focusRunning = true;
  if (!resume || !state.focusEndsAt) state.focusEndsAt = Date.now() + Math.max(1, state.focusSeconds) * 1000;
  state.focusStartedAt = Date.now();
  if (!state.focusSessionId || state.focusLastCompletedId === state.focusSessionId) state.focusSessionId = focusCreateSessionId();
  if (!resume || !state.focusOccurrenceId) state.focusOccurrenceId = focusCreateSessionId();
  state.focusAlarmActive = false;
  state.focusAlarmStartedAt = null;
  lastFocusPersistedSecond = -1;
  persistFocusTimerState();
  if (scheduleNotification) void focusScheduleNotification(state.focusSeconds);
  focusTick();
  if (state.focusRunning) focusTicker = setInterval(focusTick, 1000);
  renderLayout();
}
function focusPause() {
  if (!state.focusRunning) return;
  state.focusSeconds = Math.max(0, Math.ceil(((state.focusEndsAt || Date.now()) - Date.now()) / 1000));
  state.focusRunning = false;
  state.focusStartedAt = null;
  state.focusEndsAt = null;
  clearInterval(focusTicker); focusTicker = null;
  const occurrenceId = state.focusOccurrenceId;
  state.focusOccurrenceId = null;
  void focusCancelNotification({ occurrenceId });
  persistFocusTimerState();
  renderLayout();
}
function focusDismissAlarm({
  reset = false,
  expectedSessionId = null,
  nativeAlreadyStopped = false,
} = {}) {
  if (expectedSessionId && state.focusSessionId && expectedSessionId !== state.focusSessionId) return;
  const occurrenceId = state.focusOccurrenceId;
  focusStopAudio();
  if (!nativeAlreadyStopped && occurrenceId) {
    void focusCancelNotification({ removeDelivered: true, occurrenceId });
  }
  state.focusAlarmActive = false;
  state.focusAlarmStartedAt = null;
  state.focusRunning = false;
  state.focusEndsAt = null;
  state.focusOccurrenceId = null;
  clearInterval(focusTicker); focusTicker = null;
  if (reset) {
    state.view = 'focus';
    state.focusSeconds = Math.max(1, Number(state.focusInitialSeconds) || 1500);
    state.focusSessionId = null;
  }
  persistFocusTimerState();
  renderLayout();
}
async function repeatFocusFromCompletion(expectedSessionId = null) {
  if (expectedSessionId && state.focusSessionId
    && expectedSessionId !== String(state.focusSessionId)) return;
  const occurrenceId = state.focusOccurrenceId;
  focusStopAudio();
  await focusCancelNotification({ removeDelivered: true, occurrenceId });
  state.focusAlarmActive = false;
  state.focusAlarmStartedAt = null;
  state.focusRunning = false;
  state.focusEndsAt = null;
  state.focusOccurrenceId = null;
  state.focusSeconds = Math.max(1, Number(state.focusInitialSeconds) || 1500);
  state.focusSessionId = null;
  state.view = 'focus';
  clearInterval(focusTicker); focusTicker = null;
  persistFocusTimerState();
  focusStartTicker();
}
function renderFocusAlarmOverlay() {
  document.getElementById('daysync-focus-alarm-overlay')?.remove();
  if (!state.focusAlarmActive) return;
  const banner = document.createElement('section');
  banner.id = 'daysync-focus-alarm-overlay';
  banner.className = 'daysync-focus-alarm';
  banner.setAttribute('role', 'alertdialog');
  banner.setAttribute('aria-live', 'assertive');
  banner.innerHTML = `
    <div class="daysync-focus-alarm-copy"><span class="daysync-focus-alarm-icon" aria-hidden="true">⏱</span><div><strong>Focus session completed</strong><p>${escapeHtml(state.focusLabel || 'Your focus session')} is finished.</p></div></div>
    <div class="daysync-focus-alarm-actions"><button type="button" data-focus-alarm-action="stop">Stop</button><button type="button" data-focus-alarm-action="repeat">Repeat</button></div>`;
  document.body.appendChild(banner);
}
function handleFocusAlarmAction({ actionId, sessionId } = {}) {
  const expected = sessionId ? String(sessionId) : null;
  if (expected && state.focusSessionId && expected !== String(state.focusSessionId)) return;
  if (state.focusRunning && state.focusEndsAt && state.focusEndsAt <= Date.now()) focusFinish();
  if (actionId === 'stop') focusDismissAlarm({ expectedSessionId: expected });
  if (actionId === 'repeat') void repeatFocusFromCompletion(expected);
  if (actionId === 'reset') focusDismissAlarm({ reset: true, expectedSessionId: expected });
  if (actionId === 'open') { state.view = 'focus'; renderLayout(); }
}
window.SAHRA_HANDLE_FOCUS_ALARM_ACTION = handleFocusAlarmAction;

function applyNativeFocusTimerSchedule(timer = {}) {
  const sessionId = String(timer.sessionId || '');
  const occurrenceId = String(timer.occurrenceId || '');
  const triggerAt = Number(timer.triggerAt) || 0;
  if (!sessionId || !occurrenceId || triggerAt <= 0) return false;
  const duration = Math.max(60, Math.min(180 * 60, Number(timer.durationSeconds) || 1500));
  state.focusInitialSeconds = duration;
  state.focusLabel = String(timer.label || state.focusLabel || 'Focus session');
  state.focusSessionId = sessionId;
  state.focusOccurrenceId = occurrenceId;
  state.focusRunning = true;
  state.focusEndsAt = triggerAt;
  state.focusSeconds = Math.max(0, Math.ceil((triggerAt - Date.now()) / 1000));
  state.focusAlarmActive = false;
  state.focusAlarmStartedAt = null;
  persistFocusTimerState();
  focusStartTicker({ resume: true, scheduleNotification: false });
  return true;
}

function applyNativeFocusCompletion(timer = {}) {
  const sessionId = String(timer.sessionId || '');
  const occurrenceId = String(timer.occurrenceId || '');
  if (!sessionId || !occurrenceId) return false;
  const localSessionId = String(state.focusSessionId || '');
  const localSessionUnfinished = Boolean(localSessionId
    && state.focusLastCompletedId !== localSessionId
    && !state.focusAlarmActive
    && (state.focusRunning
      ? Number(state.focusEndsAt) > Date.now()
      : Number(state.focusSeconds) > 0));
  if (localSessionId && localSessionId !== sessionId && localSessionUnfinished) return false;

  const duration = Math.max(60, Math.min(180 * 60,
    Number(timer.durationSeconds) || state.focusInitialSeconds || 1500));
  state.focusSessionId = sessionId;
  state.focusInitialSeconds = duration;
  state.focusLabel = String(timer.label || state.focusLabel || 'Focus session');
  if (state.focusLastCompletedId !== sessionId) {
    state.focusOccurrenceId = occurrenceId;
    state.focusRunning = false;
    state.focusEndsAt = null;
    state.focusSeconds = 0;
    state.focusAlarmActive = false;
    focusFinish({ nativeTriggered: true });
  }
  state.focusSessionId = sessionId;
  state.focusOccurrenceId = occurrenceId;
  state.focusLabel = String(timer.label || state.focusLabel || 'Focus session');
  state.focusRunning = false;
  state.focusEndsAt = null;
  state.focusSeconds = 0;
  state.focusAlarmActive = true;
  state.focusAlarmStartedAt = Number(timer.startedAt) || Date.now();
  persistFocusTimerState();
  return true;
}

window.addEventListener('daysync:native-focus-repeated', (event) => {
  applyNativeFocusTimerSchedule(event.detail || {});
});

window.addEventListener('daysync:native-focus-repeat-failed', (event) => {
  showToast(event.detail?.message || 'Could not repeat the Focus Timer.');
});

window.addEventListener('daysync:native-focus-triggered', (event) => {
  const timer = event.detail || {};
  if (!applyNativeFocusCompletion(timer)) {
    void window.Capacitor?.Plugins?.DaySyncAlarm?.cancelFocusTimer?.({
      occurrenceId: String(timer.occurrenceId || ''),
    });
    return;
  }
  renderLayout();
});

window.addEventListener('daysync:native-focus-stopped', (event) => {
  const timer = event.detail || {};
  if (!state.focusOccurrenceId
    || String(state.focusOccurrenceId) !== String(timer.occurrenceId || '')) return;
  focusDismissAlarm({
    nativeAlreadyStopped: true,
    expectedSessionId: timer.sessionId ? String(timer.sessionId) : null,
  });
});

function processPendingFocusAlarmAction() {
  try {
    const raw = localStorage.getItem('daysyncPendingFocusAlarmAction');
    if (!raw) return;
    localStorage.removeItem('daysyncPendingFocusAlarmAction');
    handleFocusAlarmAction(JSON.parse(raw));
  } catch (error) { console.warn('Could not restore Focus Timer notification action:', error); }
}
function restorePersistedFocusTimer() {
  try {
    const saved = JSON.parse(localStorage.getItem(FOCUS_TIMER_STORAGE_KEY) || 'null');
    if (!saved || typeof saved !== 'object') return;
    state.focusInitialSeconds = Math.max(60, Math.min(180 * 60, Number(saved.focusInitialSeconds) || 1500));
    state.focusSeconds = Math.max(0, Math.min(state.focusInitialSeconds, Number(saved.focusSeconds) || 0));
    state.focusLabel = String(saved.focusLabel || 'Study session').slice(0, 60);
    state.focusSessionId = saved.focusSessionId || null;
    state.focusOccurrenceId = saved.focusOccurrenceId || null;
    state.focusLastCompletedId = saved.focusLastCompletedId || null;
    state.focusAlarmActive = Boolean(saved.focusAlarmActive);
    state.focusAlarmStartedAt = Number(saved.focusAlarmStartedAt) || null;
    if (saved.focusRunning && Number(saved.focusEndsAt) > 0) {
      state.focusRunning = true;
      state.focusEndsAt = Number(saved.focusEndsAt);
      state.focusSeconds = Math.max(0, Math.ceil((state.focusEndsAt - Date.now()) / 1000));
      if (state.focusSeconds <= 0) {
        focusFinish({ nativeTriggered: window.Capacitor?.getPlatform?.() === 'android' });
      }
      else focusStartTicker({ resume: true });
    } else {
      state.focusRunning = false;
      state.focusEndsAt = null;
      if (state.focusAlarmActive) {
        const alarmAge = state.focusAlarmStartedAt ? Date.now() - state.focusAlarmStartedAt : FOCUS_ALERT_DURATION_MS;
        if (window.Capacitor?.getPlatform?.() !== 'android'
          && alarmAge >= 0 && alarmAge < FOCUS_ALERT_DURATION_MS && document.visibilityState !== 'hidden') {
          focusStartAlarmTone(FOCUS_ALERT_DURATION_MS - alarmAge);
        }
      }
      persistFocusTimerState();
    }
  } catch (error) { console.warn('Could not restore Focus Timer state:', error); }
  renderLayout();
}
function bindFocusTimer() {
  const app = document.getElementById('app');
  if (!app || state.view !== 'focus') return;
  const label = app.querySelector('#focus-label');
  label?.addEventListener('change', () => { state.focusLabel = label.value.trim() || 'Study session'; persistFocusTimerState(); });
  app.querySelectorAll('[data-focus-minutes]').forEach((button) => button.addEventListener('click', () => {
    if (state.focusRunning) return;
    const occurrenceId = state.focusOccurrenceId;
    void focusCancelNotification({ occurrenceId });
    const minutes = Math.max(1, Math.min(180, Number(button.dataset.focusMinutes) || 25));
    state.focusSeconds = state.focusInitialSeconds = minutes * 60;
    state.focusSessionId = null;
    state.focusOccurrenceId = null;
    state.focusAlarmActive = false;
    persistFocusTimerState();
    renderLayout();
  }));
  app.querySelectorAll('[data-action^="focus-"]').forEach((button) => button.addEventListener('click', () => {
    const action = button.dataset.action;
    if (action === 'focus-back') { goBackFromView(); }
    if (action === 'focus-start') {
      if (state.focusRunning) return;
      const labelInput = document.getElementById('focus-label');
      state.focusLabel = labelInput?.value?.trim() || state.focusLabel || 'Study session';
      if (state.focusSeconds <= 0) state.focusSeconds = state.focusInitialSeconds;
      if (!state.focusSessionId || state.focusLastCompletedId === state.focusSessionId) state.focusSessionId = focusCreateSessionId();
      focusStopAudio();
      if (window.Capacitor?.getPlatform?.() !== 'android') focusPrimeAudio();
      focusStartTicker();
    }
    if (action === 'focus-reset') {
      const occurrenceId = state.focusOccurrenceId;
      state.focusRunning = false; state.focusEndsAt = null; clearInterval(focusTicker); focusTicker = null;
      focusStopAudio(); void focusCancelNotification({ removeDelivered: true, occurrenceId });
      state.focusAlarmActive = false; state.focusAlarmStartedAt = null; state.focusSeconds = state.focusInitialSeconds; state.focusSessionId = null; state.focusOccurrenceId = null;
      persistFocusTimerState(); renderLayout();
    }
    if (action === 'focus-pause') { if (state.focusRunning) focusPause(); }
    if (action === 'focus-set') {
      const occurrenceId = state.focusOccurrenceId;
      const input = document.getElementById('focus-minutes');
      const minutes = Math.max(1, Math.min(180, Number(input?.value) || 25));
      void focusCancelNotification({ occurrenceId });
      state.focusSeconds = state.focusInitialSeconds = minutes*60; state.focusSessionId = null; state.focusOccurrenceId = null; state.focusAlarmActive = false;
      persistFocusTimerState(); renderLayout();
    }
  }));
}

document.addEventListener('click', (event) => {
  const alarmAction = event.target.closest('[data-focus-alarm-action]');
  if (!alarmAction) return;
  handleFocusAlarmAction({ actionId: alarmAction.dataset.focusAlarmAction, sessionId: state.focusSessionId });
});

function refreshFocusTimerAfterResume() {
  if (window.Capacitor?.getPlatform?.() === 'android') {
    void daysyncRestoreNativeFocusOccurrence().then(() => {
      if (state.focusRunning) {
        focusTick();
        if (state.focusRunning) void focusScheduleNotification(state.focusSeconds);
      }
      if (state.focusAlarmActive) renderFocusAlarmOverlay();
      renderLayout();
    }).catch((error) => {
      console.warn('Active Focus Timer alert could not be restored after resume:', error);
    });
    return;
  }
  if (state.focusRunning) focusTick();
  if (state.focusAlarmActive) renderFocusAlarmOverlay();
}
window.addEventListener('daysync:resume', refreshFocusTimerAfterResume);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  refreshFocusTimerAfterResume();
});

function renderProgressPage() {
  const tasks = Array.isArray(state.data.tasks) ? state.data.tasks : [];
  const events = Array.isArray(state.data.events) ? state.data.events : [];
  const habits = Array.isArray(state.data.habits) ? state.data.habits : [];
  const goals = Array.isArray(state.data.goals) ? state.data.goals : [];

  const months = [
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December'
  ];

  const currentMonthName =
    months[state.currentMonth] || months[new Date().getMonth()];

  const todayIso = formatDateKey(new Date());
    /* ---------------------------------------------------------
   * MONTHLY FINANCE SUMMARY
   * --------------------------------------------------------- */

  const monthlyTransactions = (Array.isArray(state.financeData)
    ? state.financeData
    : []
  ).filter((transaction) => {
    if (!transaction?.date) return false;

    const transactionDate = new Date(transaction.date);

    if (Number.isNaN(transactionDate.getTime())) return false;

    return (
      transactionDate.getFullYear() === Number(state.currentYear) &&
      transactionDate.getMonth() === Number(state.currentMonth)
    );
  });

  const monthlyIncome = monthlyTransactions
    .filter(
      (transaction) =>
        String(transaction.type || '').toLowerCase() === 'income'
    )
    .reduce(
      (total, transaction) =>
        total + Number(transaction.amount || 0),
      0
    );

  const monthlyExpense = monthlyTransactions
    .filter(
      (transaction) =>
        String(transaction.type || '').toLowerCase() === 'expense'
    )
    .reduce(
      (total, transaction) =>
        total + Number(transaction.amount || 0),
      0
    );

  const monthlyBalance = monthlyIncome - monthlyExpense;

  /*
   * ---------------------------------------------------------
   * MONTH TASKS
   * ---------------------------------------------------------
   */

  const monthTasks = tasks.filter((task) => {
    if (!task.date) return false;

    const parts = String(task.date)
      .slice(0, 10)
      .split('-');

    if (parts.length < 3) return false;

    const taskYear = Number(parts[0]);
    const taskMonth = Number(parts[1]) - 1;

    return (
      taskYear === Number(state.currentYear) &&
      taskMonth === Number(state.currentMonth)
    );
  });

  const fallbackCompletedTasks = monthTasks.filter(
    (task) =>
      task.completed ||
      task.status === 'Completed'
  ).length;

  const fallbackOverdueTasks = monthTasks.filter((task) => {
    const completed = task.completed || task.status === 'Completed';
    if (completed) return false;
    return task.status === 'Overdue' || (task.date && String(task.date).slice(0, 10) < todayIso);
  }).length;

  const fallbackPendingTasks = monthTasks.filter((task) => {
    const completed = task.completed || task.status === 'Completed';
    const overdue = task.status === 'Overdue' || (task.date && String(task.date).slice(0, 10) < todayIso);
    return !completed && !overdue;
  }).length;

  const fallbackTotalTasks = monthTasks.length;

  /*
   * ---------------------------------------------------------
   * MONTH EVENTS
   * ---------------------------------------------------------
   */

  const monthEvents = events.filter((event) => {
    if (!event.date) return false;

    const parts = String(event.date)
      .slice(0, 10)
      .split('-');

    if (parts.length < 3) return false;

    const eventYear = Number(parts[0]);
    const eventMonth = Number(parts[1]) - 1;

    return (
      eventYear === Number(state.currentYear) &&
      eventMonth === Number(state.currentMonth)
    );
  });

  /*
   * ---------------------------------------------------------
   * FALLBACK ACTIVITY
   * ---------------------------------------------------------
   */

  const fallbackActivity = [
    ...monthTasks.map((task) => ({
      type:
        task.completed || task.status === 'Completed'
          ? 'task-complete'
          : 'task-pending',

      label:
        task.completed || task.status === 'Completed'
          ? `Completed task “${task.title}”`
          : `Task “${task.title}”`,

      timeLabel: task.date
        ? formatFriendlyDate(task.date)
        : 'This month'
    })),

    ...monthEvents.map((event) => ({
      type: 'event',
      label: `Event “${event.title}”`,
      timeLabel: event.date
        ? formatFriendlyDate(event.date)
        : 'This month'
    })),

    ...habits.slice(0, 2).map((habit) => ({
      type: 'habit',
      label: `Habit “${habit.name}”`,
      timeLabel: habit.frequency || 'Daily'
    })),

    ...goals.slice(0, 2).map((goal) => ({
      type: 'goal',
      label: `Goal “${goal.title}”`,
      timeLabel: goal.status || 'Active'
    }))
  ];

  /*
   * ---------------------------------------------------------
   * USE REAL BACKEND PROGRESS DATA WHEN AVAILABLE
   * ---------------------------------------------------------
   */

  const selectedProgress =
    state.progressData?.period?.year === Number(state.currentYear) &&
    state.progressData?.period?.month === Number(state.currentMonth) + 1
      ? state.progressData
      : null;

  // Use the current task records as the source of truth so completing a task
  // immediately updates the dashboard, even if cached progress API data is stale.
  const stats = {
    totalTasks: fallbackTotalTasks,
    completedTasks: fallbackCompletedTasks,
    pendingTasks: fallbackPendingTasks,
    overdueTasks: fallbackOverdueTasks,
    completionPercent: fallbackTotalTasks
      ? Math.round((fallbackCompletedTasks / fallbackTotalTasks) * 100)
      : 0
  };

  const totalTasks = Math.max(0, Number(stats.totalTasks ?? monthTasks.length) || 0);
  const completedTasks = Math.min(totalTasks, Math.max(0, Number(stats.completedTasks) || 0));
  const overdueTasks = Math.min(Math.max(0, totalTasks - completedTasks), Math.max(0, Number(stats.overdueTasks) || 0));
  // The API's pendingTasks historically includes overdue tasks. Present the
  // three categories as mutually exclusive so their counts add up to total.
  const pendingTasks = Math.max(0, totalTasks - completedTasks - overdueTasks);

  const completionPercent = totalTasks
    ? Math.max(0, Math.min(100, Math.round((completedTasks / totalTasks) * 100)))
    : 0;

  const selectedMonthKey = `${Number(state.currentYear)}-${String(Number(state.currentMonth) + 1).padStart(2, '0')}`;
  const isSelectedMonth = (value) => {
    const key = getRecordDateKey(value);
    return Boolean(key && key.slice(0, 7) === selectedMonthKey);
  };

  const noteRows = (Array.isArray(state.data.assets) && state.data.assets.length)
    ? state.data.assets
    : (Array.isArray(state.data.notes) ? state.data.notes : []);
  const monthlyNotes = noteRows.filter((note) => isSelectedMonth(note.createdAt || note.date));

  const goalAchievementRows = mergeGoalAchievementRecords(
    [...(Array.isArray(state.goalAchievementItems) ? state.goalAchievementItems : []), ...(Array.isArray(state.data.goalAchievements) ? state.data.goalAchievements : [])],
    []
  );
  const monthlyGoalsAdded = goalAchievementRows.filter((goal) => isSelectedMonth(goal.createdAt || goal.createdOn));
  const monthlyGoalsCompleted = goalAchievementRows.filter((goal) => {
    const completed = goal.status === 'Completed' || Number(goal.current || 0) >= Number(goal.target || 1);
    return completed && isSelectedMonth(goal.completedAt || goal.updatedAt || goal.createdAt);
  });

  const monthMoods = (Array.isArray(state.data.moods) ? state.data.moods : [])
    .filter((mood) => isSelectedMonth(mood.date || mood.createdAt));
  const moodNames = { '😊': 'Happy', '😐': 'Normal', '😢': 'Sad', '😡': 'Angry', '😴': 'Tired', '🔥': 'Motivated', '😍': 'Excited' };
  const moodCounts = monthMoods.reduce((counts, entry) => {
    const emoji = String(entry.mood || '').trim();
    if (emoji) counts[emoji] = (counts[emoji] || 0) + 1;
    return counts;
  }, {});
  const rankedMoods = Object.entries(moodCounts)
    .map(([emoji, count]) => ({ emoji, count, label: moodNames[emoji] || 'Mood' }))
    .sort((a, b) => b.count - a.count || a.emoji.localeCompare(b.emoji));
  const topMood = rankedMoods[0] || null;

  const serverFocusRows = Array.isArray(state.focusStatsData?.records) ? state.focusStatsData.records : [];
  const localFocusRows = Array.isArray(state.focusSessions) ? state.focusSessions : [];
  const focusById = new Map();
  [...serverFocusRows, ...localFocusRows].forEach((session, index) => {
    if (!session || session.completed === false) return;
    const dateValue = session.sessionDate || session.date || session.endedAt || session.completedAt || session.startedAt || session.createdAt;
    if (!isSelectedMonth(dateValue)) return;
    const fallbackId = `${getRecordDateKey(dateValue)}|${Number(session.minutes ?? session.plannedMinutes) || 0}|${String(session.label || '')}|${index}`;
    const key = String(session.sessionId || session._id || session.id || fallbackId);
    const existing = focusById.get(key);
    // Server rows are listed before local rows; retain the server copy when a
    // session has synced, otherwise retain the local offline copy.
    if (!existing || (!existing._id && (session._id || session.id))) focusById.set(key, session);
  });
  const monthlyFocusSessions = [...focusById.values()];
  const monthlyFocusMinutes = monthlyFocusSessions.reduce((sum, session) => sum + Math.max(0, Number(session.minutes ?? session.plannedMinutes) || 0), 0);
  const focusDurationLabel = monthlyFocusMinutes >= 60
    ? `${Math.floor(monthlyFocusMinutes / 60)}h ${monthlyFocusMinutes % 60}m`
    : `${monthlyFocusMinutes} min`;

  const upcomingEvents = monthEvents.filter((event) => String(event.date || '').slice(0, 10) >= todayIso).length;
  const earlierEvents = Math.max(0, monthEvents.length - upcomingEvents);
  const completedPercent = totalTasks ? Math.round((completedTasks / totalTasks) * 100) : 0;
  const pendingPercent = totalTasks ? Math.round((pendingTasks / totalTasks) * 100) : 0;
  const overduePercent = totalTasks ? Math.max(0, 100 - completedPercent - pendingPercent) : 0;

  // ---------------------------------------------------------
  // DETAILED MONTHLY PERFORMANCE ANALYSIS
  // Every insight below is calculated from the selected month's
  // existing records. No synthetic activity or combined score.
  // ---------------------------------------------------------
  const monthDayCount = new Date(Number(state.currentYear), Number(state.currentMonth) + 1, 0).getDate();
  const monthFirstDay = new Date(Number(state.currentYear), Number(state.currentMonth), 1);
  const previousMonthDate = new Date(Number(state.currentYear), Number(state.currentMonth) - 1, 1);
  const previousMonthKey = `${previousMonthDate.getFullYear()}-${String(previousMonthDate.getMonth() + 1).padStart(2, '0')}`;
  const previousMonthTasks = tasks.filter((task) => {
    const key = getRecordDateKey(task.date);
    return Boolean(key && key.slice(0, 7) === previousMonthKey);
  });
  const previousCompletedTasks = previousMonthTasks.filter((task) => task.completed || task.status === 'Completed').length;
  const previousCompletionPercent = previousMonthTasks.length
    ? Math.round((previousCompletedTasks / previousMonthTasks.length) * 100)
    : null;
  const completionRateChange = previousCompletionPercent === null ? null : completionPercent - previousCompletionPercent;

  const taskPriorityStats = ['High', 'Normal', 'Low'].map((priority) => {
    const matching = monthTasks.filter((task) => String(task.priority || 'Normal').toLowerCase() === priority.toLowerCase());
    const done = matching.filter((task) => task.completed || task.status === 'Completed').length;
    return { priority, total: matching.length, completed: done, open: matching.length - done, percent: matching.length ? Math.round(done / matching.length * 100) : 0 };
  }).filter((entry) => entry.total > 0);
  const highPriorityOpen = taskPriorityStats.find((entry) => entry.priority === 'High')?.open || 0;

  const taskCategoryMap = new Map();
  monthTasks.forEach((task) => {
    const category = String(task.category || 'General').trim() || 'General';
    const row = taskCategoryMap.get(category) || { category, total: 0, completed: 0 };
    row.total += 1;
    if (task.completed || task.status === 'Completed') row.completed += 1;
    taskCategoryMap.set(category, row);
  });
  const taskCategoryStats = [...taskCategoryMap.values()]
    .map((row) => ({ ...row, percent: row.total ? Math.round(row.completed / row.total * 100) : 0 }))
    .sort((a, b) => b.total - a.total || a.category.localeCompare(b.category))
    .slice(0, 4);

  const weeklyTaskStats = [
    { label: 'Week 1', start: 1, end: 7 },
    { label: 'Week 2', start: 8, end: 14 },
    { label: 'Week 3', start: 15, end: 21 },
    { label: 'Week 4', start: 22, end: Math.min(28, monthDayCount) },
    { label: 'Week 5', start: 29, end: monthDayCount },
  ].filter((week) => week.start <= monthDayCount).map((week) => {
    const rows = monthTasks.filter((task) => {
      const key = getRecordDateKey(task.date);
      if (!key) return false;
      const day = Number(key.slice(8, 10));
      return day >= week.start && day <= week.end;
    });
    const completed = rows.filter((task) => task.completed || task.status === 'Completed').length;
    return { ...week, total: rows.length, completed, open: rows.length - completed, percent: rows.length ? Math.round(completed / rows.length * 100) : 0 };
  });

  const focusDayMap = new Map();
  monthlyFocusSessions.forEach((session) => {
    const dateValue = session.sessionDate || session.date || session.endedAt || session.completedAt || session.startedAt || session.createdAt;
    const dateKey = getRecordDateKey(dateValue);
    if (!dateKey) return;
    const minutes = Math.max(0, Number(session.minutes ?? session.plannedMinutes) || 0);
    focusDayMap.set(dateKey, (focusDayMap.get(dateKey) || 0) + minutes);
  });
  const focusDays = [...focusDayMap.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  const focusActiveDays = focusDays.length;
  const averageFocusMinutes = monthlyFocusSessions.length ? Math.round(monthlyFocusMinutes / monthlyFocusSessions.length) : 0;
  const averageFocusPerActiveDay = focusActiveDays ? Math.round(monthlyFocusMinutes / focusActiveDays) : 0;
  const bestFocusDay = [...focusDays].sort((a, b) => b[1] - a[1])[0] || null;
  const focusWeeklyStats = [
    { label: 'W1', start: 1, end: 7 }, { label: 'W2', start: 8, end: 14 },
    { label: 'W3', start: 15, end: 21 }, { label: 'W4', start: 22, end: 28 },
    { label: 'W5', start: 29, end: monthDayCount },
  ].filter((week) => week.start <= monthDayCount).map((week) => {
    const minutes = focusDays.filter(([dateKey]) => {
      const day = Number(dateKey.slice(8, 10));
      return day >= week.start && day <= week.end;
    }).reduce((sum, row) => sum + row[1], 0);
    return { ...week, minutes };
  });
  const maxWeeklyFocusMinutes = Math.max(1, ...focusWeeklyStats.map((week) => week.minutes));

  const goalProgressRows = goalAchievementRows.map((goal) => {
    const target = Math.max(0, Number(goal.target) || 0);
    const current = Math.max(0, Number(goal.current) || 0);
    const completed = goal.status === 'Completed' || (target > 0 && current >= target);
    return { ...goal, _target: target, _current: current, _completed: completed, _percent: target > 0 ? Math.max(0, Math.min(100, Math.round(current / target * 100))) : null };
  });
  const activeGoalRows = goalProgressRows.filter((goal) => !goal._completed);
  const validGoalProgressRows = goalProgressRows.filter((goal) => goal._percent !== null);
  const averageGoalProgress = validGoalProgressRows.length
    ? Math.round(validGoalProgressRows.reduce((sum, goal) => sum + goal._percent, 0) / validGoalProgressRows.length)
    : null;
  const monthlyGoalAddCount = monthlyGoalsAdded.length;
  const monthlyGoalCompleteCount = monthlyGoalsCompleted.length;

  const moodDays = new Set(monthMoods.map((mood) => getRecordDateKey(mood.date || mood.createdAt)).filter(Boolean));
  const moodCoveragePercent = Math.round(moodDays.size / Math.max(1, monthDayCount) * 100);
  const energyRows = monthMoods.map((mood) => Number(mood.energy)).filter((value) => Number.isFinite(value) && value > 0);
  const averageMoodEnergy = energyRows.length ? (energyRows.reduce((sum, value) => sum + value, 0) / energyRows.length) : null;

  const expenseByCategory = new Map();
  monthlyTransactions.filter((transaction) => String(transaction.type || '').toLowerCase() === 'expense').forEach((transaction) => {
    const category = String(transaction.category || 'General').trim() || 'General';
    expenseByCategory.set(category, (expenseByCategory.get(category) || 0) + Math.max(0, Number(transaction.amount) || 0));
  });
  const topExpenseCategory = [...expenseByCategory.entries()].sort((a, b) => b[1] - a[1])[0] || null;
  const expenseTransactionCount = monthlyTransactions.filter((transaction) => String(transaction.type || '').toLowerCase() === 'expense').length;
  const incomeTransactionCount = monthlyTransactions.filter((transaction) => String(transaction.type || '').toLowerCase() === 'income').length;
  const savingsRate = monthlyIncome > 0 ? Math.round((monthlyBalance / monthlyIncome) * 100) : null;

  const eventCategoryMap = new Map();
  monthEvents.forEach((event) => {
    const category = String(event.category || 'General').trim() || 'General';
    eventCategoryMap.set(category, (eventCategoryMap.get(category) || 0) + 1);
  });
  const topEventCategory = [...eventCategoryMap.entries()].sort((a, b) => b[1] - a[1])[0] || null;
  const monthlyHabitLogs = (Array.isArray(state.data.habitLogs) ? state.data.habitLogs : [])
    .filter((log) => isSelectedMonth(log.date || log.createdAt));
  const completedHabitLogs = monthlyHabitLogs.filter((log) => log.completed);
  const habitLogDays = new Set(monthlyHabitLogs.map((log) => getRecordDateKey(log.date || log.createdAt)).filter(Boolean));
  const activeHabitIds = new Set(monthlyHabitLogs.map((log) => String(log.habitId || log.habit || '')).filter(Boolean));

  const analysisInsights = [];
  if (totalTasks > 0) {
    if (completionPercent >= 80) analysisInsights.push({ icon: '🏆', title: 'Strong task follow-through', text: `You completed ${completedTasks} of ${totalTasks} scheduled tasks (${completionPercent}%). Keep using the same planning rhythm.` });
    else if (completionPercent >= 50) analysisInsights.push({ icon: '📈', title: 'Good progress with room to improve', text: `${completedTasks} tasks are complete. ${pendingTasks + overdueTasks} remain open; choose a small number to finish first.` });
    else analysisInsights.push({ icon: '🎯', title: 'Make the task list more manageable', text: `${completedTasks} of ${totalTasks} tasks are complete. Consider splitting larger tasks into smaller steps and reviewing due dates.` });
    if (overdueTasks > 0) analysisInsights.push({ icon: '⏰', title: 'Overdue tasks need attention', text: `${overdueTasks} task${overdueTasks === 1 ? '' : 's'} are overdue. Review whether to complete, reschedule or remove each one.` });
    else if (highPriorityOpen > 0) analysisInsights.push({ icon: '⚡', title: 'High-priority work is still open', text: `${highPriorityOpen} high-priority task${highPriorityOpen === 1 ? '' : 's'} remain open. Consider addressing these before lower-priority work.` });
  } else {
    analysisInsights.push({ icon: '📝', title: 'No tasks scheduled in this month', text: 'Add a few realistic tasks to create a useful completion trend for this month.' });
  }
  if (completionRateChange !== null) {
    const direction = completionRateChange > 0 ? 'higher' : completionRateChange < 0 ? 'lower' : 'the same';
    analysisInsights.push({ icon: completionRateChange > 0 ? '↗️' : completionRateChange < 0 ? '↘️' : '↔️', title: 'Compared with last month', text: `Your task completion rate is ${Math.abs(completionRateChange)} percentage point${Math.abs(completionRateChange) === 1 ? '' : 's'} ${direction} than last month (${previousCompletionPercent}% previously).` });
  }
  if (monthlyFocusSessions.length) {
    analysisInsights.push({ icon: '⏱️', title: 'Focus time recorded', text: `${monthlyFocusMinutes} minutes across ${monthlyFocusSessions.length} completed sessions and ${focusActiveDays} active focus day${focusActiveDays === 1 ? '' : 's'}. Your average session was ${averageFocusMinutes} minutes.` });
  } else {
    analysisInsights.push({ icon: '⏱️', title: 'No completed focus sessions yet', text: 'Completed Focus Timer sessions will appear here. Paused or unfinished sessions are not counted as completed focus time.' });
  }
  if (monthlyGoalAddCount || monthlyGoalCompleteCount) {
    analysisInsights.push({ icon: '🏅', title: 'Goal activity', text: `${monthlyGoalAddCount} goal${monthlyGoalAddCount === 1 ? '' : 's'} added and ${monthlyGoalCompleteCount} completed during this month.` });
  }
  if (monthMoods.length) {
    analysisInsights.push({ icon: '💛', title: 'Mood check-ins', text: `You recorded ${monthMoods.length} mood check-in${monthMoods.length === 1 ? '' : 's'} across ${moodDays.size} day${moodDays.size === 1 ? '' : 's'}. Your most selected mood was ${topMood ? `${topMood.emoji} ${topMood.label}` : 'not available'}.` });
  }
  if (monthlyTransactions.length) {
    analysisInsights.push({ icon: '💰', title: 'Monthly money overview', text: monthlyBalance >= 0 ? `Recorded income exceeded expenses by ₹${monthlyBalance.toLocaleString('en-IN', { maximumFractionDigits: 2 })}. This is based only on transactions entered in DaySync.` : `Recorded expenses exceeded income by ₹${Math.abs(monthlyBalance).toLocaleString('en-IN', { maximumFractionDigits: 2 })}. This is based only on transactions entered in DaySync.` });
  }
  const visibleInsights = analysisInsights.slice(0, 6);

  const analysisFormatPercent = (value) => `${Math.max(0, Math.min(100, Number(value) || 0))}%`;
  const analysisMoney = (value) => `₹${Math.max(0, Number(value) || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
  const analysisShortDate = (dateKey) => {
    const parts = String(dateKey || '').split('-');
    return parts.length === 3 ? `${parts[2]} ${months[Math.max(0, Number(parts[1]) - 1)].slice(0, 3)}` : '—';
  };

  const activityItems = (
    selectedProgress?.activity || fallbackActivity
  )
    .map((item) => ({
      ...item,
      timeLabel:
        item.timeLabel ||
        formatActivityTime(item.occurredAt)
    }))
    .slice(0, 10);

  /*
   * ---------------------------------------------------------
   * MONTH PICKER
   * ---------------------------------------------------------
   */

  const pickerOpenClass =
    state.progressPickerOpen ? 'open' : '';

  return `
    <section class="screen dashboard-screen">

      <!-- TOP BAR -->

      <header class="dashboard-topbar page-fixed-header">

        <button
          class="back-button"
          type="button"
          data-action="back-home"
        >
          ← Back
        </button>

        <!-- MONTH SELECTOR -->

        <div class="month-picker-wrapper ${pickerOpenClass}">

          <button
            class="month-picker"
            type="button"
            data-action="toggle-progress-picker"
            aria-label="Select month and year"
            aria-expanded="${
              state.progressPickerOpen
                ? 'true'
                : 'false'
            }"
          >

            <span class="picker-icon">
              🗓️
            </span>

            <span class="picker-label">

              <span class="picker-month">
                ${currentMonthName}
              </span>

              <span class="picker-year">
                ${state.currentYear}
              </span>

            </span>

            <span class="caret">
              ⌄
            </span>

          </button>

          <!-- BACKDROP -->

          <div
            class="month-picker-backdrop ${pickerOpenClass}"
            data-action="close-progress-picker"
          ></div>

          <!-- PICKER -->

          <div
            class="month-picker-popover ${pickerOpenClass}"
            role="dialog"
            aria-modal="true"
            aria-label="Month and year picker"
          >

            <div class="month-picker-header">

              <button
                class="month-picker-nav"
                type="button"
                data-action="progress-year-change"
                data-direction="-1"
                aria-label="Previous year"
              >
                ‹
              </button>

              <div class="year-selector-row">

                <button
                  class="year-chip"
                  type="button"
                  data-action="progress-year-set"
                  data-year="${state.currentYear - 1}"
                >
                  ${state.currentYear - 1}
                </button>

                <span
                  class="year-chip active"
                  aria-current="true"
                >
                  ${state.currentYear}
                </span>

                <button
                  class="year-chip"
                  type="button"
                  data-action="progress-year-set"
                  data-year="${state.currentYear + 1}"
                >
                  ${state.currentYear + 1}
                </button>

              </div>

              <button
                class="month-picker-nav"
                type="button"
                data-action="progress-year-change"
                data-direction="1"
                aria-label="Next year"
              >
                ›
              </button>

            </div>

            <div class="month-picker-grid">

              ${months
                .map(
                  (month, index) => `
                    <button
                      class="month-option ${
                        index === state.currentMonth
                          ? 'active'
                          : ''
                      }"
                      type="button"
                      data-progress-month="${index}"
                      aria-pressed="${
                        index === state.currentMonth
                          ? 'true'
                          : 'false'
                      }"
                    >
                      ${month}
                    </button>
                  `
                )
                .join('')}

            </div>

          </div>

        </div>

      </header>

      <!-- HERO -->

      <section class="glass-card dashboard-hero">

        <div class="hero-copy-block">

          <h2>
            ${
              totalTasks > 0
                ? completionPercent >= 80
                  ? `You're doing great! <span class="rocket">🚀</span>`
                  : completionPercent >= 50
                    ? `Steady progress! <span class="rocket">✨</span>`
                    : `Keep going! <span class="rocket">💪</span>`
                : `Ready for ${currentMonthName}! <span class="rocket">🎯</span>`
            }
          </h2>

          <p>
            ${
              totalTasks > 0
                ? `${completionPercent}% of your tasks are complete.`
                : `No tasks logged for ${currentMonthName} ${state.currentYear} yet.`
            }
          </p>

        </div>

        <div class="hero-quote">
          “Small steps<br>
          every day lead<br>
          to big results.”
        </div>

      </section>

      <!-- TO-DO LIST PROGRESS -->
      <section class="glass-card todo-progress-panel" aria-label="To-Do List monthly progress">
        <div class="todo-progress-heading">
          <div class="todo-progress-title">
            <p class="dashboard-section-kicker">TASK PERFORMANCE</p>
            <h3>To-Do List Progress</h3>
            <p>Tasks scheduled for ${currentMonthName} ${state.currentYear}</p>
          </div>
          <div class="todo-progress-score" aria-label="${completionPercent}% completed">
            <strong>${completionPercent}%</strong>
            <span>completed</span>
          </div>
        </div>
        <div class="todo-progress-track" role="img" aria-label="${completedTasks} completed, ${pendingTasks} pending and ${overdueTasks} overdue tasks">
          <span class="todo-progress-segment is-completed" style="width:${completedPercent}%"></span>
          <span class="todo-progress-segment is-pending" style="width:${pendingPercent}%"></span>
          <span class="todo-progress-segment is-overdue" style="width:${overduePercent}%"></span>
        </div>
        <div class="todo-progress-legend">
          <div class="todo-progress-stat"><span class="todo-progress-stat-label"><i class="is-completed"></i>Completed</span><strong>${completedTasks}</strong><small>${completedPercent}% of tasks</small></div>
          <div class="todo-progress-stat"><span class="todo-progress-stat-label"><i class="is-pending"></i>Pending</span><strong>${pendingTasks}</strong><small>${pendingPercent}% of tasks</small></div>
          <div class="todo-progress-stat"><span class="todo-progress-stat-label"><i class="is-overdue"></i>Overdue</span><strong>${overdueTasks}</strong><small>${overduePercent}% of tasks</small></div>
        </div>
        <div class="todo-progress-footer"><span>${totalTasks} ${totalTasks === 1 ? 'task' : 'tasks'} in this month</span><span>${completedTasks} of ${totalTasks} completed</span></div>
      </section>

      <!-- MONTHLY APP USAGE -->
      <section class="monthly-highlights-section" aria-label="Monthly app activity">
        <div class="monthly-highlights-heading">
          <div><p class="dashboard-section-kicker">YOUR MONTH IN REVIEW</p><h3>App activity</h3></div>
          <span>${currentMonthName} ${state.currentYear}</span>
        </div>
        <div class="monthly-highlights-grid">
          <article class="monthly-highlight-card events-highlight-card">
            <div class="monthly-highlight-top"><span class="monthly-highlight-icon">🗓️</span><span class="monthly-highlight-label">Events</span></div>
            <strong class="monthly-highlight-value">${monthEvents.length}</strong>
            <span class="monthly-highlight-caption">Scheduled this month</span>
            <div class="monthly-highlight-foot"><span>${upcomingEvents} upcoming</span><span>${earlierEvents} earlier</span></div>
          </article>
          <article class="monthly-highlight-card notes-highlight-card">
            <div class="monthly-highlight-top"><span class="monthly-highlight-icon">📝</span><span class="monthly-highlight-label">Notes</span></div>
            <strong class="monthly-highlight-value">${monthlyNotes.length}</strong>
            <span class="monthly-highlight-caption">Created this month</span>
            <div class="monthly-highlight-foot"><span>${noteRows.length} total saved</span></div>
          </article>
          <article class="monthly-highlight-card goals-highlight-card">
            <div class="monthly-highlight-top"><span class="monthly-highlight-icon">🏆</span><span class="monthly-highlight-label">Goal &amp; Achievements</span></div>
            <strong class="monthly-highlight-value">${monthlyGoalsCompleted.length}</strong>
            <span class="monthly-highlight-caption">Completed this month</span>
            <div class="monthly-highlight-foot"><span>${monthlyGoalsAdded.length} added</span><span>${goalAchievementRows.length} total</span></div>
          </article>
          <article class="monthly-highlight-card focus-highlight-card">
            <div class="monthly-highlight-top"><span class="monthly-highlight-icon">⏱️</span><span class="monthly-highlight-label">Focus Timer</span></div>
            <strong class="monthly-highlight-value">${monthlyFocusSessions.length}</strong>
            <span class="monthly-highlight-caption">Completed sessions</span>
            <div class="monthly-highlight-foot"><span>${focusDurationLabel} focused</span><span>${monthlyFocusMinutes} min</span></div>
          </article>
          <article class="monthly-highlight-card mood-highlight-card">
            <div class="monthly-highlight-top"><span class="monthly-highlight-icon">💛</span><span class="monthly-highlight-label">This month’s mood</span></div>
            <div class="mood-highlight-body">
              <div class="mood-highlight-feature">
                <span class="mood-highlight-emoji">${topMood ? escapeHtml(topMood.emoji) : '—'}</span>
                <div><strong>${topMood ? escapeHtml(topMood.label) : 'No mood logged'}</strong><span>${topMood ? `${topMood.count} of ${monthMoods.length} check-ins` : 'Record a mood to see your pattern'}</span></div>
              </div>
              <div class="mood-highlight-distribution">${rankedMoods.length ? rankedMoods.slice(0, 4).map((mood) => `<span title="${escapeHtml(mood.label)}: ${mood.count}"><b>${escapeHtml(mood.emoji)}</b><small>${mood.count}</small></span>`).join('') : '<span class="mood-no-data">No check-ins for this month</span>'}</div>
            </div>
          </article>
        </div>
      </section>

      <!-- DETAILED MONTHLY PERFORMANCE ANALYSIS -->
      <section class="performance-analysis-section" aria-label="Detailed monthly performance analysis">
        <div class="performance-analysis-heading">
          <div><p class="dashboard-section-kicker">UNDERSTAND YOUR PROGRESS</p><h3>Detailed performance analysis</h3><p>What your activity says about this month</p></div>
          <span class="analysis-period-chip">${currentMonthName.slice(0, 3)} ${state.currentYear}</span>
        </div>

        <div class="analysis-scorecards">
          <article class="analysis-score-card analysis-score-task"><span class="analysis-score-icon">✓</span><small>Task completion</small><strong>${completionPercent}%</strong><span>${completedTasks} of ${totalTasks} tasks</span></article>
          <article class="analysis-score-card analysis-score-focus"><span class="analysis-score-icon">⏱</span><small>Focus time</small><strong>${focusDurationLabel}</strong><span>${monthlyFocusSessions.length} completed sessions</span></article>
          <article class="analysis-score-card analysis-score-goal"><span class="analysis-score-icon">🏆</span><small>Goals completed</small><strong>${monthlyGoalCompleteCount}</strong><span>${monthlyGoalAddCount} added this month</span></article>
          <article class="analysis-score-card analysis-score-mood"><span class="analysis-score-icon">${topMood ? escapeHtml(topMood.emoji) : '💛'}</span><small>Top mood</small><strong>${topMood ? escapeHtml(topMood.label) : 'No data'}</strong><span>${monthMoods.length} mood check-ins</span></article>
        </div>

        <div class="performance-analysis-grid">
          <article class="analysis-detail-card analysis-task-detail">
            <div class="analysis-card-heading"><span class="analysis-card-icon">📋</span><div><h4>Task performance</h4><p>How well you followed through on planned work</p></div></div>
            <div class="analysis-comparison-row">
              <div><small>This month</small><strong>${completionPercent}%</strong></div>
              <div class="analysis-comparison-divider"></div>
              <div><small>Previous month</small><strong>${previousCompletionPercent === null ? '—' : `${previousCompletionPercent}%`}</strong></div>
              <span class="analysis-change-pill ${completionRateChange === null ? 'is-neutral' : completionRateChange > 0 ? 'is-up' : completionRateChange < 0 ? 'is-down' : 'is-neutral'}">${completionRateChange === null ? 'No baseline' : `${completionRateChange > 0 ? '+' : ''}${completionRateChange} pts`}</span>
            </div>
            <div class="analysis-subheading">Completion by priority</div>
            ${taskPriorityStats.length ? taskPriorityStats.map((row) => `<div class="analysis-bar-row"><div class="analysis-bar-label"><span>${escapeHtml(row.priority)} priority</span><strong>${row.completed}/${row.total}</strong></div><div class="analysis-bar-track"><i class="${row.priority.toLowerCase()}" style="width:${row.percent}%"></i></div><small>${row.open} still open · ${row.percent}% completed</small></div>`).join('') : '<p class="analysis-no-data">No priority information recorded for this month.</p>'}
            ${taskCategoryStats.length ? `<div class="analysis-subheading">Task categories</div><div class="analysis-chip-list">${taskCategoryStats.map((row) => `<span>${escapeHtml(row.category)} <b>${row.completed}/${row.total}</b></span>`).join('')}</div>` : ''}
            <p class="analysis-explainer">Completion rate = completed tasks ÷ tasks scheduled for the selected month. Overdue tasks are counted separately from pending tasks.</p>
          </article>

          <article class="analysis-detail-card analysis-weekly-detail">
            <div class="analysis-card-heading"><span class="analysis-card-icon">📅</span><div><h4>Weekly task rhythm</h4><p>When your tasks were scheduled, and how many you finished</p></div></div>
            <div class="analysis-week-list">${weeklyTaskStats.map((week) => `<div class="analysis-week-row"><div class="analysis-week-meta"><span>${week.label}</span><b>${week.completed}/${week.total} done</b></div><div class="analysis-bar-track"><i class="weekly" style="width:${week.percent}%"></i></div><small>${week.total ? `${week.percent}% complete · ${week.open} open` : 'No tasks scheduled'}</small></div>`).join('')}</div>
            <p class="analysis-explainer">Weeks are grouped by calendar date (1–7, 8–14, and so on), not by the day a task was edited.</p>
          </article>

          <article class="analysis-detail-card analysis-planning-detail">
            <div class="analysis-card-heading"><span class="analysis-card-icon">🗓️</span><div><h4>Planning &amp; app activity</h4><p>How you used DaySync to organise the month</p></div></div>
            <div class="analysis-mini-stats"><div><strong>${monthEvents.length}</strong><small>Events scheduled</small></div><div><strong>${monthlyNotes.length}</strong><small>Notes created</small></div><div><strong>${completedHabitLogs.length}</strong><small>Habit check-ins done</small></div></div>
            <div class="analysis-planning-lines">
              <div><span>Habit-tracking days</span><strong>${habitLogDays.size}</strong></div>
              <div><span>Different habits tracked</span><strong>${activeHabitIds.size}</strong></div>
              <div><span>Notes saved overall</span><strong>${noteRows.length}</strong></div>
              ${topEventCategory ? `<div><span>Most common event category</span><strong>${escapeHtml(topEventCategory[0])} · ${topEventCategory[1]}</strong></div>` : ''}
            </div>
            <p class="analysis-explainer">Events are counted by their scheduled date. Notes are counted by creation date. Habit check-ins use their recorded date and completed flag.</p>
          </article>

          <article class="analysis-detail-card analysis-focus-detail">
            <div class="analysis-card-heading"><span class="analysis-card-icon">🎧</span><div><h4>Focus &amp; concentration</h4><p>Your completed Focus Timer sessions</p></div></div>
            <div class="analysis-mini-stats"><div><strong>${monthlyFocusSessions.length}</strong><small>Sessions</small></div><div><strong>${focusActiveDays}</strong><small>Focus days</small></div><div><strong>${averageFocusMinutes}m</strong><small>Avg. session</small></div></div>
            <div class="analysis-subheading">Focus time by week</div>
            <div class="analysis-focus-weeks">${focusWeeklyStats.map((week) => `<div class="analysis-focus-week"><div class="analysis-focus-column"><i style="height:${Math.max(week.minutes ? 6 : 0, Math.round(week.minutes / maxWeeklyFocusMinutes * 100))}%"></i></div><span>${week.label}</span><small>${week.minutes}m</small></div>`).join('')}</div>
            <p class="analysis-focus-note">${monthlyFocusSessions.length ? `You averaged ${averageFocusPerActiveDay} minutes on days when you completed at least one focus session${bestFocusDay ? `. Your highest focus day was ${analysisShortDate(bestFocusDay[0])} (${bestFocusDay[1]} minutes)` : ''}.` : 'Complete a Focus Timer session to start building your focus history.'}</p>
            <p class="analysis-explainer">Only completed sessions are counted. A session synced to the server and saved locally is counted once by its session ID.</p>
          </article>

          <article class="analysis-detail-card analysis-goal-detail">
            <div class="analysis-card-heading"><span class="analysis-card-icon">🎯</span><div><h4>Goal follow-through</h4><p>Monthly goal activity and your current goal snapshot</p></div></div>
            <div class="analysis-mini-stats"><div><strong>${monthlyGoalAddCount}</strong><small>Added this month</small></div><div><strong>${monthlyGoalCompleteCount}</strong><small>Completed this month</small></div><div><strong>${activeGoalRows.length}</strong><small>Currently active</small></div></div>
            ${averageGoalProgress === null ? '<p class="analysis-no-data">Add a target to your goals to see a measurable progress average.</p>' : `<div class="analysis-goal-average"><div><span>Average progress across saved goals</span><strong>${averageGoalProgress}%</strong></div><div class="analysis-bar-track"><i class="goal" style="width:${averageGoalProgress}%"></i></div></div>`}
            <p class="analysis-explainer">The monthly added/completed counts use goal creation and completion dates. The average progress is a current snapshot of saved goals, not a month-only change.</p>
          </article>

          <article class="analysis-detail-card analysis-mood-detail">
            <div class="analysis-card-heading"><span class="analysis-card-icon">💛</span><div><h4>Mood &amp; check-in pattern</h4><p>Your mood entries during the selected month</p></div></div>
            ${topMood ? `<div class="analysis-top-mood"><span>${escapeHtml(topMood.emoji)}</span><div><strong>${escapeHtml(topMood.label)}</strong><small>Most selected · ${topMood.count} check-ins</small></div></div>` : '<p class="analysis-no-data">No mood check-ins are recorded for this month yet.</p>'}
            <div class="analysis-mood-bars">${rankedMoods.length ? rankedMoods.map((mood) => `<div class="analysis-mood-row"><span>${escapeHtml(mood.emoji)} ${escapeHtml(mood.label)}</span><div class="analysis-bar-track"><i class="mood" style="width:${Math.round(mood.count / Math.max(1, monthMoods.length) * 100)}%"></i></div><b>${mood.count}</b></div>`).join('') : ''}</div>
            <div class="analysis-mood-footer"><span>${moodDays.size} of ${monthDayCount} days with check-ins</span><strong>${moodCoveragePercent}% coverage</strong></div>
            ${averageMoodEnergy === null ? '' : `<p class="analysis-explainer">Average recorded energy level: ${averageMoodEnergy.toFixed(1)}. This is based only on check-ins where an energy value was saved.</p>`}
          </article>

          <article class="analysis-detail-card analysis-finance-detail">
            <div class="analysis-card-heading"><span class="analysis-card-icon">💳</span><div><h4>Money activity</h4><p>Recorded income and spending pattern</p></div></div>
            <div class="analysis-money-result ${monthlyBalance >= 0 ? 'is-positive' : 'is-negative'}"><small>Net balance</small><strong>${monthlyBalance < 0 ? '−' : '+'}${analysisMoney(Math.abs(monthlyBalance))}</strong><span>${monthlyBalance >= 0 ? 'Income is higher than recorded expenses' : 'Expenses are higher than recorded income'}</span></div>
            <div class="analysis-money-counts"><span>${incomeTransactionCount} income entries</span><span>${expenseTransactionCount} expense entries</span></div>
            ${topExpenseCategory ? `<div class="analysis-top-category"><small>Largest expense category</small><strong>${escapeHtml(topExpenseCategory[0])}</strong><span>${analysisMoney(topExpenseCategory[1])} · ${monthlyExpense ? Math.round(topExpenseCategory[1] / monthlyExpense * 100) : 0}% of expenses</span></div>` : '<p class="analysis-no-data">No expense category data recorded this month.</p>'}
            ${savingsRate === null ? '<p class="analysis-explainer">Savings percentage is unavailable because no income has been recorded for this month.</p>' : `<p class="analysis-explainer">Net balance is ${savingsRate}% of recorded income. This is a summary of entries in DaySync, not a bank balance.</p>`}
          </article>
        </div>

        <section class="analysis-insights-card" aria-label="Personalized monthly insights">
          <div class="analysis-insights-heading"><span>🧭</span><div><h4>What this means for you</h4><p>Simple takeaways based on your recorded activity</p></div></div>
          <div class="analysis-insights-list">${visibleInsights.map((insight, index) => `<article class="analysis-insight-item"><span>${insight.icon}</span><div><strong>${escapeHtml(insight.title)}</strong><p>${escapeHtml(insight.text)}</p></div></article>`).join('')}</div>
          <div class="analysis-insights-footnote">This analysis uses records available in DaySync for ${currentMonthName} ${state.currentYear}. Missing or unsynced records may change the totals. It describes recorded activity and does not judge your personal worth or health.</div>
        </section>
      </section>

            <!-- MONTHLY FINANCE -->

      <section class="glass-card monthly-finance-panel">

        <div class="panel-header">
          <h3>Monthly Finance</h3>

          <span class="finance-month-label">
            ${currentMonthName} ${state.currentYear}
          </span>
        </div>

        <div class="monthly-finance-grid">

          <div class="finance-summary-card income-card">

            <div class="finance-summary-icon">
              ↗
            </div>

            <div class="finance-summary-label">
              Income
            </div>

            <strong>
              ₹${monthlyIncome.toLocaleString('en-IN', {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2
              })}
            </strong>

          </div>

          <div class="finance-summary-card expense-card">

            <div class="finance-summary-icon">
              ↘
            </div>

            <div class="finance-summary-label">
              Expense
            </div>

            <strong>
              ₹${monthlyExpense.toLocaleString('en-IN', {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2
              })}
            </strong>

          </div>

        </div>

        <div class="finance-net-row">

          <span>Net Balance</span>

          <strong class="${monthlyBalance >= 0 ? 'positive' : 'negative'}">
            ${monthlyBalance >= 0 ? '+' : '-'}₹${Math.abs(monthlyBalance).toLocaleString('en-IN', {
              minimumFractionDigits: 2,
              maximumFractionDigits: 2
            })}
          </strong>

        </div>

      </section>

      <!-- RECENT ACTIVITY -->

      <section class="glass-card activity-panel">

        <div class="panel-header">

          <h3>
            Recent Activity
          </h3>

        </div>

        <div class="activity-list">

          ${
            activityItems.length
              ? activityItems
                  .map(
                    (item) => `
                      <div class="activity-item">

                        <span
                          class="
                            activity-dot
                            ${
                              item.type.includes('task')
                                ? 'blue'
                                : item.type === 'event'
                                  ? 'purple'
                                  : item.type === 'habit'
                                    ? 'green'
                                    : 'red'
                            }
                          "
                        >
                          ${
                            item.type === 'task-complete'
                              ? '✓'
                              : item.type === 'event'
                                ? '▣'
                                : item.type === 'habit'
                                  ? '◌'
                                  : '◎'
                          }
                        </span>

                        <span class="activity-text">
                          ${escapeHtml(item.label)}
                        </span>

                        <span class="activity-time">
                          ${escapeHtml(item.timeLabel)}
                        </span>

                      </div>
                    `
                  )
                  .join('')
              : `
                <div class="activity-item activity-empty-item">

                  <span class="activity-text">
                    No activity recorded for
                    ${currentMonthName}
                    ${state.currentYear} yet.
                  </span>

                </div>
              `
          }

        </div>

      </section>

    </section>
  `;
}
let isRendering = false;
let lastAssistantMessageCount = null;
let lastAssistantLoadingState = null;

function applySharedPageBackButton() {
  // Home, Assistant and the main feature menu intentionally have no shared page-back control.
  if (['home', 'assistant', 'menu', 'calendar'].includes(state.view)) return;
  // Finance subpages render their own context-specific back button. Do not inject a second one.
  if (state.view === 'finance' && ['transactions', 'add-choice', 'add-expense'].includes(state.financeView)) return;
  const app = document.getElementById('app');
  if (!app) return;
  const selectors = {
    tasks: '.todo-header', vault: '.notepad-page-header',
    finance: '.finance-dashboard-header, .finance-transactions-header', calendar: '.page-header', mood: '.page-header',
    habits: '.page-header', goals: '.page-header', progress: '.dashboard-topbar',
    focus: '.focus-header', weather: '.weather-page-header', settings: '.daysync-settings-header', 'goal-achievements': '.ga-header', 'goal-create': '.ga-header', 'goal-edit': '.ga-header',
    'reset-options': '.daysync-reset-header',
  };
  let header = app.querySelector(selectors[state.view] || '.screen > header, .screen > .page-header');
  if (!header && state.view === 'finance') header = app.querySelector('.finance-transactions-header');
  if (!header) {
    const root = app.querySelector('.screen, .finance-dashboard-page, .notepad-container') || app.firstElementChild;
    if (!root) return;
    header = document.createElement('header');
    header.className = 'daysync-generated-page-header daysync-common-header';
    root.prepend(header);
  }
  header.classList.add('daysync-common-header');
  let button = header.querySelector('.daysync-page-back-button, .weather-back-button, .focus-back, .daysync-settings-back, .back-button');
  if (!button) {
    button = document.createElement('button');
    button.type = 'button';
    button.className = 'daysync-page-back-button';
    button.dataset.action = 'shared-page-back';
    button.setAttribute('aria-label', 'Back');
    button.title = 'Back';
    button.textContent = '‹';
    header.prepend(button);
  } else {
    button.classList.add('daysync-page-back-button');
    button.setAttribute('aria-label', 'Back');
    button.title = 'Back';
    if (button.classList.contains('back-button')) button.textContent = '‹';
  }
  if (header.classList.contains('menu-page-heading')) header.classList.add('daysync-menu-header');
}

function promoteFloatingActionsToViewport() {
  const appRoot = document.getElementById('app');
  if (!appRoot) return;
  const selectors = [
    '.task-create-action',
    '.notepad-floating-add-wrap',
    '.finance-floating-add-wrap'
  ];
  selectors.forEach((selector) => {
    const wrapper = appRoot.querySelector(selector);
    if (!wrapper) return;
    wrapper.classList.add('daysync-viewport-floating-action');
    document.body.appendChild(wrapper);
  });
}

if (!window.__daysyncEntryFieldScrollBound) {
  window.__daysyncEntryFieldScrollBound = true;
  document.addEventListener('focusin', (event) => {
    const field = event.target.closest('.entry-modal [data-entry-field]');
    if (!field) return;
    const modal = field.closest('.entry-modal');
    const formScroll = modal?.querySelector('.entry-modal-scroll') || modal;
    if (!modal || !formScroll) return;
    window.setTimeout(() => {
      if (!field.isConnected || !formScroll.isConnected) return;
      const fieldRect = field.getBoundingClientRect();
      const scrollRect = formScroll.getBoundingClientRect();
      const keyboardInset = Math.max(0, window.innerHeight - (window.visualViewport?.height || window.innerHeight));
      const visibleBottom = Math.min(scrollRect.bottom, window.innerHeight - keyboardInset - 18);
      const visibleTop = scrollRect.top + 12;
      if (fieldRect.bottom > visibleBottom) {
        formScroll.scrollBy({ top: fieldRect.bottom - visibleBottom + 18, behavior: 'smooth' });
      } else if (fieldRect.top < visibleTop) {
        formScroll.scrollBy({ top: fieldRect.top - visibleTop - 12, behavior: 'smooth' });
      }
    }, 100);
  }, true);
}

function renderLayout() {
  if (isRendering) {
    renderQueued = true;
    return;
  }
  isRendering = true;
  try {
  const app = document.getElementById('app');
  const viewChanged = state.view !== lastRenderedView;
  const oldChat = document.querySelector('.assistant-chat');
  const assistantWasNearBottom = oldChat ? oldChat.scrollHeight - oldChat.scrollTop - oldChat.clientHeight < 100 : true;
  const assistantForceScroll = Boolean(state.assistantForceScroll);
  state.assistantForceScroll = false;
  lastRenderedView = state.view;

  if (state.view === 'calendar' && state.authenticated && !state.calendarCache.has(state.selectedDate)) {
    loadSelectedDateData(state.selectedDate);
  }

  let content = '';

 if (state.view === 'calendar') {
  content = renderCalendarPage(state);

} else if (state.view === 'finance') {
  content = renderFinancePage(state);

} else if (state.view === 'vault') {
  content = renderVaultPage(state);

} else if (state.view === 'mood') {
  content = renderMoodPage(state);

} else if (state.view === 'tasks') {
  content = renderTasksPage(state);

} else if (state.view === 'habits') {
  content = renderHabitsPage(state);

} else if (state.view === 'goals') {
  content = renderGoalsPage(state);

} else if (state.view === 'goal-achievements') {
  content = renderGoalAchievementsPage();

} else if (state.view === 'goal-create') {
  content = renderGoalCreatePage();

} else if (state.view === 'goal-edit') {
  const editingGoalExists = (state.goalAchievementItems || []).some((goal) => String(goal.id) === String(state.goalAchievementEditingId));
  if (!editingGoalExists) {
    state.goalAchievementEditingId = null;
    const history = state.navigationHistory || [];
    if (history[history.length - 1] === 'goal-achievements') history.pop();
    state.view = 'goal-achievements';
    content = renderGoalAchievementsPage();
    showToast('This goal is no longer available.');
  } else {
    content = renderGoalEditPage();
  }

} else if (state.view === 'assistant') {
  content = renderAssistantPage(state);

} else if (state.view === 'menu') {
  content = renderMenuPage();
} else if (state.view === 'settings') {
  content = renderSettingsPage();
} else if (state.view === 'reset-options') {
  content = renderResetOptionsPage();
} else if (state.view === 'alarm') {
  content = renderAlarmClockPage();

} else if (state.view === 'focus') {
  content = renderFocusPage();

} else if (state.view === 'weather') {
  content = renderWeatherPage();

} else if (state.view === 'progress' || state.view === 'more') {
  content = renderProgressPage();
} else {
  // Build Home only when Home is the active page. Previously renderHomePage()
  // ran before every branch, doing a large amount of unused DOM work on swipes.
  content = renderHomePage();
}

  // Appends active modals and menus over the main content.
  // Remove the previous body-level entry modal before replacing the app DOM.
  document.querySelectorAll('.entry-modal-backdrop[data-entry-modal-portal="true"]').forEach((node) => node.remove());
  document.querySelectorAll('.daysync-alarm-ringing-backdrop[data-alarm-overlay-portal="true"]').forEach((node) => node.remove());
  document.body.classList.toggle('daysync-entry-modal-open', Boolean(state.entryModalOpen && state.entryDraft));
  document.querySelectorAll('.daysync-viewport-floating-action').forEach((node) => node.remove());
  app.innerHTML = content + (state.view === 'home' ? renderCalendarDetailModal(state) : '') + renderEntryModal() + renderProfileModal() + renderAlarmRingingOverlay();

  const alarmOverlay = app.querySelector('.daysync-alarm-ringing-backdrop');
  if (alarmOverlay) {
    alarmOverlay.dataset.alarmOverlayPortal = 'true';
    document.body.appendChild(alarmOverlay);
  }

  // Keep the entry dialog outside the contained #app stacking context so it
  // overlays the fixed bottom navigation and remains fully interactive.
  const entryModalBackdrop = app.querySelector('.entry-modal-backdrop');
  if (entryModalBackdrop) {
    entryModalBackdrop.dataset.entryModalPortal = 'true';
    document.body.appendChild(entryModalBackdrop);
  }

  renderFocusAlarmOverlay();
  promoteFloatingActionsToViewport();
  applySharedPageBackButton();

  // Follow the newest assistant conversation message after a chat update,
  // without stealing scroll when the user first opens the Assistant page.
  const assistantMessageCount = Array.isArray(state.assistantMessages) ? state.assistantMessages.length : 0;
  const assistantLoadingNow = Boolean(state.assistantLoading);
  const assistantConversationChanged = state.view === 'assistant' && !viewChanged && (
    assistantMessageCount !== lastAssistantMessageCount ||
    assistantLoadingNow !== lastAssistantLoadingState
  );
  lastAssistantMessageCount = assistantMessageCount;
  lastAssistantLoadingState = assistantLoadingNow;
  if (state.view === 'assistant' && (viewChanged || assistantConversationChanged)) {
    requestAnimationFrame(() => {
      if (state.view !== 'assistant') return;
      const currentApp = document.getElementById('app');
      if (!currentApp) return;
      const chat = currentApp.querySelector('.assistant-chat');
      const shouldScroll = viewChanged || assistantWasNearBottom || assistantForceScroll;
      if (chat && shouldScroll) {
        const scrollToLatest = () => {
          if (!chat.isConnected) return;
          // Instant positioning is more reliable for long responses and avoids
          // restarting several overlapping smooth-scroll animations.
          chat.scrollTop = chat.scrollHeight;
        };
        scrollToLatest();
        requestAnimationFrame(scrollToLatest);
        requestAnimationFrame(() => requestAnimationFrame(scrollToLatest));
        window.setTimeout(scrollToLatest, 90);
        document.querySelector('.bottom-nav')?.classList.remove('scroll-hidden');
      }
    });
  }

  // Every real page change starts at the top; re-renders within the same page
  // preserve scroll so form edits and data refreshes do not jump unexpectedly.
  if (viewChanged) {
    app.scrollTop = 0;
    window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
    const nav = document.querySelector('.bottom-nav');
    nav?.classList.remove('scroll-hidden');
  }
  syncKeyboardViewport();

  // Highlight active bottom navigation button
  const menuSubPages = ['menu', 'tasks', 'vault', 'finance', 'progress', 'habits', 'goals', 'goal-achievements', 'goal-create', 'goal-edit', 'focus', 'alarm', 'weather', 'settings', 'reset-options'];



  document.querySelectorAll('.bottom-nav .nav-item').forEach((button) => {
    const isMenuButton = button.dataset.action === 'toggle-more-menu';

    if (isMenuButton) {
      button.classList.toggle('active', state.moreMenuOpen || menuSubPages.includes(state.view));
    } else {
      button.classList.toggle('active', button.dataset.view === state.view && !state.moreMenuOpen);
    }
  });

  // --- NEW: Hardware-accelerated smooth slide ---
  requestAnimationFrame(() => {
    const indicator = document.querySelector('.nav-indicator');
    const activeBtn = document.querySelector('.bottom-nav .nav-item.active');
    
    if (indicator && activeBtn) {
      indicator.style.width = `${activeBtn.offsetWidth}px`;
      indicator.style.transform = `translateX(${activeBtn.offsetLeft}px)`;
    }
  }); // Small delay ensures DOM calculates sizes correctly

  app.querySelectorAll('[data-view]').forEach((button) => {
    if (!button.dataset.view) return;
    button.addEventListener('click', () => {
      if (['home', 'calendar', 'assistant', 'more', 'progress', 'tasks', 'habits', 'goals', 'goal-achievements', 'mood', 'finance', 'vault', 'focus', 'alarm', 'weather', 'settings', 'reset-options'].includes(button.dataset.view)) {
        if (state.view !== button.dataset.view && state.view !== 'home' && state.view !== 'assistant') state.navigationHistory.push(state.view);
        state.view = button.dataset.view;
        state.entryModalOpen = false;
        state.entryDraft = null;
        state.moreMenuOpen = false;
        renderLayout();
      }
    });
  });

  // --- NATIVE APP & BROWSER SMART MICROPHONE ---
let webRecognition;
let idleTimer;
let pauseTimer;

// Detect if the app is running as a compiled Native APK/iOS app via Capacitor
const isNativeApp = Boolean(window.Capacitor?.isNativePlatform?.());
const getNativeSpeechRecognition = () =>
  window.SAHRA_SPEECH_RECOGNITION || window.Capacitor?.Plugins?.SpeechRecognition || null;

// Setup Web Fallback (For when you test on your computer browser)
const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
if (SpeechRecognition && !isNativeApp) {
  webRecognition = new SpeechRecognition();
  webRecognition.continuous = true;      
  webRecognition.interimResults = true;  
}

document.querySelectorAll('[data-action="toggle-mic"]').forEach((button) => {
  button.addEventListener('click', async () => {
    const micImg = document.getElementById('chat-mic-img');
    const chatInput = document.querySelector('input[placeholder*="speak"]'); 
    
    if (!micImg) return;

    if (!isNativeApp && !webRecognition) {
      showToast("Voice recognition isn't supported on this browser.");
      return;
    }

    const isListening = micImg.classList.contains('listening');

    if (isListening) {
      stopListening();
    } else {
      // If Native App, we must ask the phone for microphone permission first
      try {
        if (isNativeApp) {
          const nativeSpeech = getNativeSpeechRecognition();
          if (!nativeSpeech) {
            showToast('Voice input is unavailable in this mobile build. Please update the app.');
            return;
          }

          let permissions = await nativeSpeech.checkPermissions();
          if (permissions.speechRecognition !== 'granted') {
            permissions = await nativeSpeech.requestPermissions();
          }
          if (permissions.speechRecognition !== 'granted') {
            showToast('Microphone permission is required for voice input.');
            return;
          }
        }
        await startListening(micImg, chatInput);
      } catch (error) {
        console.error('Unable to start voice input:', error);
        showToast('Voice input could not be started.');
      }
    }
  });
});

async function startListening(micImg, chatInput) {
  if (!micImg) return;

  micImg.classList.add('listening');
  if (chatInput) chatInput.value = ''; 

  // 1. RULE: Turn off if NO input after 5 seconds
  idleTimer = setTimeout(() => {
    stopListening();
    showToast("Microphone turned off (no speech detected)");
  }, 5000);

  if (isNativeApp) {
    // --- NATIVE APP LOGIC (Capacitor Plugin) ---
    const nativeSpeech = getNativeSpeechRecognition();
    if (!nativeSpeech) throw new Error('Native speech recognition plugin is unavailable.');

    await nativeSpeech.start({
      language: "en-US",
      partialResults: true,
      popup: false
    });

    await nativeSpeech.addListener('partialResults', (data) => {
      if (data.matches?.[0]) handleSpeechResult(data.matches[0], chatInput);
    });
  } else {
    if (webRecognition && webRecognition.state === 'listening') {
      return;
    }

    // --- WEB BROWSER LOGIC ---
    try {
      webRecognition.start();
      webRecognition.onresult = (event) => {
        let transcript = '';
        for (let i = event.resultIndex; i < event.results.length; ++i) {
          transcript += event.results[i][0].transcript;
        }
        handleSpeechResult(transcript, chatInput);
      };
      webRecognition.onend = () => {
        const micImgEl = document.getElementById('chat-mic-img');
        if (micImgEl) micImgEl.classList.remove('listening');
      };
    } catch (error) {
      if (error && error.name !== 'InvalidStateError') {
        throw error;
      }
      // Another start attempt already happened; keep the current listening state stable.
      if (webRecognition && webRecognition.state === 'listening') {
        return;
      }
      console.warn('Speech recognition already active; ignoring duplicate start request.');
    }
  }
}

function handleSpeechResult(transcript, chatInput) {
  clearTimeout(idleTimer);  
  clearTimeout(pauseTimer); 

  if (chatInput) chatInput.value = transcript;

  // 2. RULE: Auto-send if they pause for 3 seconds
  pauseTimer = setTimeout(() => {
    stopListening(); 
  }, 3000);
}

async function stopListening() {
  clearTimeout(idleTimer);
  clearTimeout(pauseTimer);
  
  const micImg = document.getElementById('chat-mic-img');
  if (micImg) micImg.classList.remove('listening');

  if (isNativeApp) {
    const nativeSpeech = getNativeSpeechRecognition();
    if (nativeSpeech) {
      await nativeSpeech.stop();
      await nativeSpeech.removeAllListeners();
    }
  } else if (webRecognition) {
    if (webRecognition.state === 'listening') {
      webRecognition.stop();
    }
  }

  // Automatically trigger the SEND button
  const chatInput = document.querySelector('input[placeholder*="speak"]');
  if (chatInput && chatInput.value.trim() !== '') {
    const sendBtn = chatInput.nextElementSibling; 
    if (sendBtn) sendBtn.click();
  }
}

  // Month Picker toggle
  document.querySelectorAll('[data-action="toggle-progress-picker"]').forEach((button) => {
    button.addEventListener('click', (e) => {
      e.stopPropagation(); 
      state.progressPickerOpen = !state.progressPickerOpen;
      renderLayout();
    });
  });

  // Profile Modal Event Bindings
  document.querySelectorAll('[data-action="close-profile-modal"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.profileModalOpen = false;
      state.profileEditing = false;
      state.profileDraft = null;
      state.profileSuccessMessage = '';
      renderLayout();
    });
  });

  document.querySelectorAll('[data-action="profile-start-edit"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.profileEditing = true;
      state.profileSuccessMessage = '';
      const profile = state.user?.profile || {};
      state.profileDraft = {
        name: state.user?.name || '',
        dateOfBirth: profile.dateOfBirth ? new Date(profile.dateOfBirth).toISOString().slice(0, 10) : '',
      };
      renderLayout();
    });
  });

  document.querySelectorAll('[data-action="profile-cancel-edit"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.profileEditing = false;
      state.profileSuccessMessage = '';
      renderLayout();
    });
  });

  document.querySelectorAll('[data-action="profile-save"]').forEach((button) => {
    button.addEventListener('click', async () => {
      const draft = state.profileDraft || {};
      const payload = {
        name: draft.name,
        dateOfBirth: draft.dateOfBirth || null,
      };

      try {
        const response = await apiRequest('/api/profile', {
          method: 'PUT',
          body: JSON.stringify(payload),
        });

        state.user = response.user || state.user;
        state.goalAchievementItems = loadGoalAchievements();
        localStorage.setItem('sahraUser', JSON.stringify(state.user));
        state.profileEditing = false;
        state.profileSuccessMessage = 'Profile updated successfully!';
        renderLayout();

        setTimeout(() => {
          if (state.profileSuccessMessage) {
            state.profileSuccessMessage = '';
            renderLayout();
          }
        }, 3000);
      } catch (error) {
        window.alert(error.message || 'Unable to save profile');
      }
    });
  });

  document.querySelectorAll('.profile-input').forEach((input) => {
    input.addEventListener('input', (event) => {
      const field = event.target.dataset.field;
      const value = event.target.value;
      state.profileDraft = state.profileDraft || {};
      state.profileDraft[field] = value;
    });
  });

  document.querySelectorAll('[data-action="prev-month"]').forEach((button) => {
    button.addEventListener('click', () => shiftMonth(-1));
  });

  document.querySelectorAll('[data-action="next-month"]').forEach((button) => {
    button.addEventListener('click', () => shiftMonth(1));
  });

  document.querySelectorAll('[data-action="today"]').forEach((button) => {
    button.addEventListener('click', () => {
      const today = new Date();
      state.currentMonth = today.getMonth();
      state.currentYear = today.getFullYear();
      state.selectedDate = formatDateKey(today);
      renderLayout();
    });
  });

  document.querySelectorAll('[data-date]').forEach((button) => {
    const dateValue = button.dataset.date;
    if (!dateValue) return;
    button.addEventListener('click', () => setSelectedDate(dateValue));
  });

  /* =====================================================
   CALENDAR ITEM DETAILS
===================================================== */

document.querySelectorAll('[data-action="show-calendar-event"]').forEach((row) => {

  row.addEventListener('click', (event) => {

    // Don't open details when clicking the trash button
    if (event.target.closest('[data-action="delete-calendar-event"]')) {
      return;
    }

    const eventId = row.dataset.eventId;

    const calendarEvent = state.data.events.find(
      (item) =>
        String(item.id || item._id) === String(eventId)
    );

    if (!calendarEvent) return;

    state.calendarDetail = {
      type: 'event',
      item: calendarEvent,
    };

    renderLayout();
  });


  row.addEventListener('keydown', (event) => {

    if (
      event.key !== 'Enter' &&
      event.key !== ' '
    ) {
      return;
    }

    event.preventDefault();

    const eventId = row.dataset.eventId;

    const calendarEvent = state.data.events.find(
      (item) =>
        String(item.id || item._id) === String(eventId)
    );

    if (!calendarEvent) return;

    state.calendarDetail = {
      type: 'event',
      item: calendarEvent,
    };

    renderLayout();

  });

});

document.querySelectorAll('[data-action="show-dashboard-event"]').forEach((button) => {
  button.addEventListener('click', () => {
    const event = (state.data.events || []).find(
      (item) => String(item.id || item._id) === String(button.dataset.eventId)
    );
    if (!event) return;
    state.calendarDetail = { type: 'event', item: event };
    renderLayout();
  });
});

document.querySelectorAll('[data-action="edit-dashboard-event"], [data-action="edit-calendar-event"]').forEach((button) => {
  button.addEventListener('click', (event) => {
    event.stopPropagation();
    const itemId = button.dataset.eventId;
    const calendarEvent = (state.data.events || []).find(
      (item) => String(item.id || item._id) === String(itemId)
    );
    if (!calendarEvent) {
      showToast('This event is no longer available.');
      return;
    }
    openEventEditModal(calendarEvent);
  });
});


document.querySelectorAll('[data-action="show-calendar-task"]').forEach((row) => {

  row.addEventListener('click', (event) => {

    // Don't open details when clicking the trash button
    if (event.target.closest('[data-action="delete-calendar-task"]')) {
      return;
    }

    const taskId = row.dataset.taskId;

    const task = state.data.tasks.find(
      (item) =>
        String(item.id || item._id) === String(taskId)
    );

    if (!task) return;

    state.calendarDetail = {
      type: 'task',
      item: task,
    };

    renderLayout();
  });


  row.addEventListener('keydown', (event) => {

    if (
      event.key !== 'Enter' &&
      event.key !== ' '
    ) {
      return;
    }

    event.preventDefault();

    const taskId = row.dataset.taskId;

    const task = state.data.tasks.find(
      (item) =>
        String(item.id || item._id) === String(taskId)
    );

    if (!task) return;

    state.calendarDetail = {
      type: 'task',
      item: task,
    };

    renderLayout();

  });

});

  /* =====================================================
   DELETE CALENDAR TASK
===================================================== */

document.querySelectorAll(
  '[data-action="delete-calendar-task"]'
).forEach((button) => {

  button.addEventListener('click', (event) => {

    event.stopPropagation();

    const taskId = button.dataset.taskId;

    if (!taskId) return;


    showAppConfirm(
      'Are you sure you want to delete this task?',
      async () => {

        try {

          await apiRequest(
            `/api/tasks/${taskId}`,
            {
              method: 'DELETE',
            }
          );


          // Remove from current frontend state
          state.data.tasks =
            state.data.tasks.filter(
              (task) =>
                String(task.id || task._id) !==
                String(taskId)
            );


          // Allow selected date to reload
          state.calendarCache.delete(
            state.selectedDate
          );


          // Close details if open
          state.calendarDetail = null;


          showToast(
            'Task deleted successfully'
          );


          renderLayout();

        } catch (error) {

          showToast(
            error.message ||
            'Unable to delete task'
          );

        }

      }
    );

  });

});



/* =====================================================
   DELETE CALENDAR EVENT
===================================================== */

document.querySelectorAll(
  '[data-action="delete-calendar-event"]'
).forEach((button) => {

  button.addEventListener('click', (event) => {

    event.stopPropagation();

    const eventId = button.dataset.eventId;

    if (!eventId) return;


    showAppConfirm(
      'Are you sure you want to delete this event?',
      async () => {

        try {

          await apiRequest(
            `/api/events/${eventId}`,
            {
              method: 'DELETE',
            }
          );


          // Remove from current frontend state
          state.data.events =
            state.data.events.filter(
              (calendarEvent) =>
                String(
                  calendarEvent.id ||
                  calendarEvent._id
                ) !== String(eventId)
            );


          // Allow selected date to reload
          state.calendarCache.delete(
            state.selectedDate
          );


          // Close details if open
          state.calendarDetail = null;


          showToast(
            'Event deleted successfully'
          );


          renderLayout();

        } catch (error) {

          showToast(
            error.message ||
            'Unable to delete event'
          );

        }

      }
    );

  });

});

    /* =====================================================
   CLOSE CALENDAR DETAIL
===================================================== */

document.querySelectorAll(
  '[data-action="close-calendar-detail"]'
).forEach((button) => {

  button.addEventListener('click', (event) => {

    /*
      If the click happened inside the modal,
      don't close unless it is an actual close button.
    */
    if (
      event.target.closest(
        '[data-calendar-detail-content]'
      ) &&
      !event.target.closest(
        '[data-action="close-calendar-detail"]'
      )
    ) {
      return;
    }

    state.calendarDetail = null;

    renderLayout();

  });

});

  document.querySelectorAll('[data-action="open-add-entry"]').forEach((button) => {
    button.addEventListener('click', () => {
      if (button.dataset.type === 'task' && button.classList.contains('daily-add-button')) {
        state.navigationHistory.push(state.view);
        state.view = 'tasks';
        state.entryModalOpen = false;
        state.entryDraft = null;
        renderLayout();
        return;
      }
      openEntryModal(button.dataset.type || 'event');
    });
  });

  document.querySelectorAll('.task-input').forEach((input) => {
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        addQuickTaskFromInput(input);
      }
    });
  });

  document.querySelectorAll('[data-action="quick-task-add"]').forEach((button) => {
    button.addEventListener('click', () => {
      const input = document.querySelector('.task-input');
      addQuickTaskFromInput(input);
    });
  });

  document.querySelectorAll('[data-action="show-selected-day"]').forEach((button) => {
    button.addEventListener('click', () => {
      setView('calendar');
    });
  });

  document.querySelectorAll('[data-task-filter]').forEach((button) => {
    button.addEventListener('click', () => {
      state.todoFilter = button.dataset.taskFilter || 'All';
      renderLayout();
    });
  });

  document.querySelectorAll('[data-action="toggle-mood-picker"]').forEach((button) => {
    button.addEventListener('click', () => {
      state.moodPickerOpen = !state.moodPickerOpen;
      renderLayout();
    });
  });

  document.querySelectorAll('[data-mood-value]').forEach((button) => {
    button.addEventListener('click', async () => {
      const mood = button.dataset.moodValue;
      if (!mood) return;

      state.moodPickerOpen = false;
      renderLayout(); 

      const existingMood = state.data.moods.find((m) => m.date === state.selectedDate);

      try {
        if (existingMood) {
          await apiRequest(`/api/moods/${existingMood.id || existingMood._id}`, {
            method: 'PUT',
            body: JSON.stringify({ mood, energy: 80, note: existingMood.note || '' }),
          });
          await loadDashboardData();
        } else {
          await createResource('mood', {
            date: state.selectedDate,
            mood,
            energy: 80,
            note: '',
          });
        }
      } catch (error) {
        window.alert(error.message || 'Unable to save mood');
      }
    });
  });



// ==========================================
// FINANCE SEARCH AND FILTER LISTENERS
// ==========================================

if (!financeSearchListenersBound) {
  financeSearchListenersBound = true;
// Handle dropdown filter change
document.addEventListener('change', (e) => {
    const target = e.target;
    if (target.getAttribute('data-action') === 'finance-filter') {
        state.financeTypeFilter = target.value;
        triggerAppRender(); 
    }
});

// Handle text typing (with cursor position fix so the keyboard doesn't close)
document.addEventListener('input', (e) => {
    const searchInput = e.target.closest('[data-action="finance-search"]');
    
    if (searchInput) {
        // 1. Remember where the cursor was before rendering
        const cursorPosition = searchInput.selectionStart ?? searchInput.value.length;
        
        // 2. Save the search text to state
        state.financeSearchQuery = searchInput.value;
        if (window.__daysyncFinanceSearchTimer) {
          clearTimeout(window.__daysyncFinanceSearchTimer);
        }
        window.__daysyncFinanceSearchTimer = setTimeout(() => {
          triggerAppRender();
          requestAnimationFrame(() => {
            const newInput = document.querySelector('[data-action="finance-search"]');
            if (newInput) {
              newInput.focus();
              const position = Math.min(cursorPosition, newInput.value.length);
              newInput.setSelectionRange(position, position);
            }
          });
        }, 160);
    }
});
}
  document.querySelectorAll('[data-action="edit-task"]').forEach((button) => {
    button.addEventListener('click', () => {
      const task = state.data.tasks.find((item) => String(item.id || item._id) === String(button.dataset.taskId));
      if (!task) return;
      state.entryModalOpen = true;
      state.entryDraft = {
        type: 'task',
        id: task.id || task._id,
        title: task.title || '',
        description: task.description || '',
        date: task.date || state.selectedDate,
        time: task.time || '19:00',
        priority: task.priority || 'Normal',
        status: task.status || 'Pending',
        reminder: task.reminder || '',
        category: task.category || 'General',
      };
      renderLayout();
    });
  });

 document.querySelectorAll('[data-action="delete-task"]').forEach((button) => {
    button.addEventListener('click', () => {
      const taskId = button.dataset.taskId;
      if (!taskId) return;
      
      // Replaces window.confirm with our custom Native App Modal
      showAppConfirm('Are you sure you want to delete this task?', async () => {
        const previous = (state.data.tasks || []).slice();
        state.data.tasks = previous.filter((task) => String(task.id || task._id) !== String(taskId));
        renderLayout();
        try {
          await apiRequest(`/api/tasks/${taskId}`, { method: 'DELETE' });
          showToast('Task deleted successfully');
        } catch (error) {
          state.data.tasks = previous;
          renderLayout();
          showToast(error.message || 'Unable to delete task');
        }
      });
    });
  });

  document.querySelectorAll('[data-action="toggle-task"]').forEach((button) => {
    button.addEventListener('click', async () => {
      const taskId = button.dataset.taskId;
      const task = state.data.tasks.find((item) => String(item.id || item._id) === String(taskId));
      if (!task) return;
      const nextCompleted = !(task.completed || task.status === 'Completed');
      const previousTask = { ...task };
      task.completed = nextCompleted;
      task.status = nextCompleted ? 'Completed' : 'Pending';
      renderLayout();
      try {
        await apiRequest(`/api/tasks/${taskId}`, {
          method: 'PUT',
          body: JSON.stringify({
            title: task.title,
            description: task.description || '',
            date: task.date || state.selectedDate,
            time: task.time || null,
            priority: task.priority || 'Normal',
            status: nextCompleted ? 'Completed' : 'Pending',
            completed: nextCompleted,
            reminder: task.reminder || '',
            category: task.category || 'General',
          }),
        });
      } catch (error) {
        Object.assign(task, previousTask);
        renderLayout();
        window.alert(error.message || 'Unable to update task');
      }
    });
  });

  document.querySelectorAll('[data-action="copy-asset"]').forEach((button) => {
    button.addEventListener('click', (e) => {
      const content = button.dataset.content || '';
      navigator.clipboard.writeText(content);
      button.textContent = 'Copied!';
      setTimeout(() => { button.textContent = 'Copy'; }, 2000);
    });
  });

  document.querySelectorAll('[data-action="close-entry-modal"]').forEach((button) => {
    button.addEventListener('click', () => {
      closeEntryModal();
    });
  });

  document.querySelectorAll('[data-action="save-entry"]').forEach((button) => {
  button.addEventListener('click', async () => {
    if (button.dataset.submitting === 'true') return;
    button.dataset.originalLabel = button.dataset.originalLabel || button.textContent;
    button.dataset.submitting = 'true';
    button.disabled = true;
    button.textContent = 'Saving…';
    const releaseSaveButton = () => {
      button.dataset.submitting = 'false';
      button.disabled = false;
      button.textContent = button.dataset.originalLabel || 'Save';
    };

    // Collect all form values before saving
    document.querySelectorAll('[data-entry-field]').forEach((field) => {
      const fieldName = field.dataset.entryField;

      if (fieldName) {
        state.entryDraft = state.entryDraft || {};
        state.entryDraft[fieldName] =
          field.type === 'checkbox' ? field.checked : field.value;
      }
    });

    const draft = state.entryDraft || {};
    const type = draft.type || 'event';
    const date = draft.date || state.selectedDate;
    if (type === 'task' && isJunkTask({ title: draft.title || draft.name || '' })) {
      showToast('That test task name has been removed. Please enter a meaningful task title.');
      releaseSaveButton();
      return;
    }

    // Tasks and events cannot be added to past dates
    if ((type === 'event' || type === 'task') && isPastDate(date)) {
      window.alert(
        'Tasks and events can only be added for today or future dates.'
      );
      releaseSaveButton();
      return;
    }

    try {

      // ==========================================
      // EVENT
      // ==========================================
      if (type === 'event') {
        const title = (draft.title || '').trim();
        if (!title) {
          window.alert('Please enter an event title.');
          releaseSaveButton();
          return;
        }
        const eventPayload = {
          title,
          description: draft.description || '',
          date,
          startTime: draft.startTime || '09:00',
          endTime: draft.endTime || '10:00',
          category: draft.category || 'General',
          location: draft.location || '',
          reminder: draft.reminder || '',
          repeat: draft.repeat || 'none',
          repeatUntil: draft.repeat === 'daily' ? (draft.repeatUntil || '') : '',
        };
        if (draft.id) {
          const updated = await apiRequest(`/api/events/${encodeURIComponent(draft.id)}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(eventPayload),
          });
          if (!updated?.event) throw new Error('The server did not return the updated event.');
          const existingEvent = (state.data.events || []).find(
            (item) => String(item.id || item._id) === String(draft.id)
          );
          if (existingEvent) Object.assign(existingEvent, updated.event);
          else state.data.events = [updated.event, ...(state.data.events || [])];
          state.calendarDetail = { type: 'event', item: updated.event };
          void reconcileNativeNotifications().catch((error) => console.warn('Reminder reconciliation deferred:', error.message));
        } else {
          await createResource('event', eventPayload);
        }

      // ==========================================
      // TASK
      // ==========================================
      } else if (type === 'task') {
        const title = (draft.title || '').trim();
        if (!title) {
          window.alert('Please enter a task title.');
          releaseSaveButton();
          return;
        }
        const taskPayload = {
          title,
          description: draft.description || '',
          date,
          time: draft.time || null,
          priority: draft.priority || 'Normal',
          status: draft.status || 'Pending',
          completed: draft.completed || false,
          reminder: draft.reminder || '',
          category: draft.category || 'General',
          repeat: draft.repeat || 'none',
          repeatUntil: draft.repeat === 'daily' ? (draft.repeatUntil || '') : '',
        };

        if (draft.id) {
          const updated = await apiRequest(`/api/tasks/${draft.id}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(taskPayload),
          });
          const existingTask = (state.data.tasks || []).find((item) => String(item.id || item._id) === String(draft.id));
          if (existingTask) Object.assign(existingTask, updated?.task || taskPayload);
        } else {
          await createResource('task', taskPayload);
        }

      // ==========================================
      // HABIT
      // ==========================================
      } else if (type === 'habit') {
        const name = (draft.title || '').trim();
        if (!name) {
          window.alert('Please enter a habit name.');
          releaseSaveButton();
          return;
        }
        await createResource('habit', {
          name,
          description: draft.description || '',
          goal: Number(draft.goal || 1),
          progress: 0,
          frequency: draft.frequency || 'Daily',
        });

      // ==========================================
      // GOAL
      // ==========================================
      } else if (type === 'goal') {
        const title = (draft.title || '').trim();
        if (!title) {
          window.alert('Please enter a goal title.');
          releaseSaveButton();
          return;
        }
        const current = Number(draft.current || 0);
        const target = Math.max(Number(draft.target || 30), 1);
        await createResource('goal', {
          title,
          description: draft.description || '',
          duration: draft.duration || '30 days',
          current,
          target,
          progress: Math.min(100, Math.round((current / target) * 100)),
          status: 'Active',
        });

      // ==========================================
      // MOOD
      // ==========================================
      } else if (type === 'mood') {
        const mood = draft.mood || '😊';
        await createResource('mood', {
          date,
          mood,
          energy: 80,
          note: draft.note || '',
        });

      // ==========================================
      // ASSET / NOTEPAD
      // ==========================================
      } else if (type === 'asset' || type === 'note') {
        const title = (draft.title || '').trim();
        const description = (draft.description || draft.content || '').trim();

        if (!title || !description) {
          window.alert('Please enter a title and description.');
          releaseSaveButton();
          return;
        }

        const payload = { title: title, content: description, tags: draft.tags || 'Note' };

        if (draft.id) {
          // 🔴 ADDED HEADERS HERE SO THE BACKEND CAN READ THE JSON 🔴
          const updated = await apiRequest(`/api/assets/${draft.id}`, {
            method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
          });
          const existingNote = (state.data.assets || []).find((item) => String(item.id || item._id) === String(draft.id));
          if (existingNote) Object.assign(existingNote, updated?.data || payload);
        } else {
          // Creates a brand new note
          await createResource('asset', payload);
        }

      // ==========================================
      // EXPENSE / SUBSCRIPTION
      // ==========================================
      } else if (type === 'expense' || type === 'subscription') {
        const title = (draft.title || '').trim();
        const amount = Number(draft.amount);

        if (!title) {
          window.alert('Please enter a title.');
          releaseSaveButton();
          return;
        }
        if (!Number.isFinite(amount) || amount <= 0) {
          window.alert('Please enter a valid amount.');
          releaseSaveButton();
          return;
        }
        await createResource(type, {
          title,
          amount,
          date: draft.date || state.selectedDate,
          renewalDate: draft.renewalDate || state.selectedDate,
          category: draft.category || 'General',
        });
      }

      // Close modal after successful save (placed only once at the end)
      closeEntryModal();

      // Show success message
      if (typeof showToast === 'function') {
        showToast(type === 'event' && draft.id ? 'Event updated successfully.' : 'Saved successfully!');
      } else {
        window.alert('Saved successfully!');
      }

    } catch (error) {
      console.error('Save entry failed:', error);
      releaseSaveButton();
      if (typeof showToast === 'function') {
        showToast(error.message || 'Unable to save item');
      } else {
        window.alert(error.message || 'Unable to save item');
      }
    }
  });
});

  document.querySelectorAll('[data-entry-field]').forEach((field) => {
    const fieldName = field.dataset.entryField;
    if (!fieldName) return;

    const updateDraft = (element) => {
      const value = element.type === 'checkbox' ? element.checked : element.value;
      state.entryDraft = {
        ...(state.entryDraft || {}),
        [fieldName]: value,
      };

      if (fieldName === 'type') {
        renderLayout();
      }
    };

    field.addEventListener('input', () => updateDraft(field));
    field.addEventListener('change', () => updateDraft(field));
  });

  const menuButton = document.querySelector('.menu-button');
  const menuPanel = document.querySelector('.menu-panel');

  if (menuButton && menuPanel) {
    menuButton.addEventListener('click', (event) => {
      event.stopPropagation();
      state.menuOpen = !state.menuOpen;
      menuPanel.classList.toggle('hidden', !state.menuOpen);
      menuPanel.classList.toggle('open', state.menuOpen);
    });
  }

  if (!menuActionListenerBound) {
    menuActionListenerBound = true;
  document.addEventListener('click', async (event) => {
    const button = event.target.closest?.('[data-menu-action]');
    if (!button) return;
      const action = button.dataset.menuAction;

      if (action === 'toggle-theme') {
        const nextPreference = state.themePreference === 'system'
          ? 'light'
          : state.themePreference === 'light'
            ? 'dark'
            : 'system';
        state.menuOpen = false;
        applyTheme(nextPreference);
        renderLayout();
        // The API stores an effective color theme; the System preference stays
        // local so each device can follow its own operating-system appearance.
        void updateThemeInDatabase(state.theme);
        return;
      }

      state.menuOpen = false;

      if (action === 'profile') {
        state.profileModalOpen = true; 
        state.profileEditing = false;
        state.profileSuccessMessage = '';
        state.profileDraft = {
          name: state.user?.name || '',
          dateOfBirth: state.user?.profile?.dateOfBirth ? new Date(state.user.profile.dateOfBirth).toISOString().slice(0, 10) : '',
        };
        renderLayout();
        return;
      }

      if (action === 'notifications') {
        state.menuOpen = false;
        renderLayout();
        await toggleDeviceNotifications();
        renderLayout();
        return;
      }

      if (action === 'privacy-security') {
        state.settingsInfoPanel = state.settingsInfoPanel === 'privacy' ? '' : 'privacy';
        renderLayout();
        return;
      }

      if (action === 'sync-now') {
        try {
          const token = await getAuthToken();
          if (!state.localDatabaseReady) {
            await loadDashboardData({ skipLocalSync: true });
            showToast('Online data refreshed. Local storage is still initializing.');
            return;
          }
          if (token && globalThis.navigator?.onLine) await offlineSync.flush(token);
          await loadDashboardData();
          if (token && globalThis.navigator?.onLine) await offlineSync.flush(token);
          await fetchFinanceData();
          showToast('DaySync data sync finished.');
        } catch (error) { showToast(error.message || 'Unable to sync DaySync data.'); }
        return;
      }

      if (action === 'exact-alarms') {
        try {
          if (!window.Capacitor?.isNativePlatform?.()) { showToast('Timer alarm settings are available in the installed mobile app.'); return; }
          const permission = await LocalNotifications.checkExactNotificationSetting();
          if (permission.exact_alarm !== 'granted') {
            await LocalNotifications.changeExactNotificationSetting();
            showToast('Check Android alarm access, then return to DaySync.');
          } else showToast('Precise timer alarms are already allowed.');
        } catch (error) { showToast(error.message || 'Unable to open Android alarm settings.'); }
        return;
      }

      if (action === 'logout') {
        focusStopAudio();
        state.focusRunning = false; state.focusEndsAt = null; clearInterval(focusTicker); focusTicker = null;
        persistFocusTimerState();
        await removeAuthToken();
        localStorage.removeItem('sahraUser');
        state.authenticated = false;
        state.user = { name: 'DaySync User' };
        state.goalAchievementItems = loadGoalAchievements();
        state.view = 'home';
        window.location.href = getLoginPath();
      }
  });
  }

  if (!notepadEventsBound) {
  notepadEventsBound = true;

  // ==========================================
// NOTEPAD: SEARCH, EDIT & DELETE ACTIONS
// ==========================================


// 1. Toggle Search
document.addEventListener('click', (e) => {
  const toggleBtn = e.target.closest('[data-action="toggle-notepad-search"]');

  if (!toggleBtn) return;

  // Remember current page position
  const app = document.querySelector('#app');
  const currentScroll = app ? app.scrollTop : 0;

  state.notepadSearchOpen = !state.notepadSearchOpen;

  renderLayout();

  // Restore position after render
  requestAnimationFrame(() => {
    const newApp = document.querySelector('#app');

    if (newApp) {
      newApp.scrollTop = currentScroll;
    }

    if (state.notepadSearchOpen) {
      const searchInput = document.querySelector(
        '[data-action="notepad-search-input"]'
      );

      if (searchInput) {
        searchInput.focus();
      }
    }
  });
});


// Search notes in place instead of re-rendering the app on every keystroke.
// Replacing the input node during typing causes Android/iOS keyboards to flicker.
document.addEventListener('input', (e) => {
  const input = e.target.closest('[data-action="notepad-search-input"]');
  if (!input) return;

  state.noteSearchQuery = input.value;
  const query = input.value.trim().toLocaleLowerCase();
  const list = document.querySelector('.notepad-notes');
  if (!list) return;

  let visible = 0;
  list.querySelectorAll('[data-notepad-note-card]').forEach((card) => {
    const matches = !query || (card.textContent || '').toLocaleLowerCase().includes(query);
    card.hidden = !matches;
    if (matches) visible += 1;
  });

  let empty = list.querySelector('[data-notepad-search-empty]');
  if (!empty) {
    empty = document.createElement('div');
    empty.dataset.notepadSearchEmpty = 'true';
    empty.className = 'notepad-search-empty';
    empty.textContent = 'No notes found.';
    list.appendChild(empty);
  }
  empty.hidden = visible > 0;
  if (!list.querySelector('[data-notepad-note-card]')) {
    empty.hidden = false;
  }
});

// 2. Open Edit inside Native App Modal (Replaces prompt)
document.addEventListener('click', (e) => {
  const editBtn = e.target.closest('[data-action="edit-note"]');
  if (editBtn) {
    const noteId = editBtn.dataset.noteId;
    const notes = state.data.assets || state.data.notes || [];
    const note = notes.find(n => String(n.id || n._id) === String(noteId));
    if (!note) return;

    state.entryModalOpen = true;
    state.entryDraft = {
  type: 'asset',
  id: note.id || note._id,
  title: note.title || '',
  content: note.content || note.description || '',
  description: note.content || note.description || '',
  tags: note.tags || 'Note'
};
    renderLayout();
  }
});

// 3. Delete Note with Beautiful Custom UI Modal
function showCustomNotepadConfirm(message, onConfirm) {
  const overlay = document.createElement('div');
  overlay.className = 'notepad-confirm-overlay';
  overlay.style.cssText = 'position: fixed; top: 0; left: 0; width: 100vw; height: 100vh; background: rgba(0,0,0,0.6); z-index: 10000; display: flex; align-items: center; justify-content: center; backdrop-filter: blur(3px);';
  
  const box = document.createElement('div');
  box.className = 'notepad-confirm-box';
  box.style.cssText = 'background: #1e293b; padding: 24px; border-radius: 16px; width: 85%; max-width: 320px; box-shadow: 0 10px 25px rgba(0,0,0,0.5); text-align: center; border: 1px solid rgba(255,255,255,0.1);';
  
  const text = document.createElement('p');
  text.className = 'notepad-confirm-message';
  text.style.cssText = 'margin: 0 0 24px 0; font-size: 1.1rem; line-height: 1.5; color: #f8fafc; font-weight: 500;';
  text.innerText = message;
  
  const btnContainer = document.createElement('div');
  btnContainer.style.cssText = 'display: flex; gap: 12px; justify-content: center;';
  
  const cancelBtn = document.createElement('button');
  cancelBtn.innerText = 'Cancel';
  cancelBtn.type = 'button';
  cancelBtn.style.cssText = 'padding: 12px; border-radius: 10px; border: none; background: #334155; color: white; font-weight: 600; cursor: pointer; flex: 1;';
  
  const confirmBtn = document.createElement('button');
  confirmBtn.innerText = 'Delete';
  confirmBtn.style.cssText = 'padding: 12px; border-radius: 10px; border: none; background: #ef4444; color: white; font-weight: 600; cursor: pointer; flex: 1; box-shadow: 0 4px 10px rgba(239,68,68,0.3);';
  
  cancelBtn.onclick = () => document.body.removeChild(overlay); 
  let confirmed = false;

confirmBtn.onclick = async () => {
  if (confirmed) return;

  confirmed = true;

  confirmBtn.disabled = true;
  confirmBtn.textContent = 'Deleting...';
  confirmBtn.style.opacity = '0.6';
  confirmBtn.style.pointerEvents = 'none';

  overlay.remove();

  await onConfirm();
};
  
  btnContainer.appendChild(cancelBtn);
  btnContainer.appendChild(confirmBtn);
  box.appendChild(text);
  box.appendChild(btnContainer);
  overlay.appendChild(box);
  document.body.appendChild(overlay);
}

document.addEventListener('click', (e) => {
  const delBtn = e.target.closest('[data-action="delete-note"]');
  if (delBtn) {
    e.preventDefault();
    e.stopPropagation();
    const noteId = delBtn.dataset.noteId;
    
    showCustomNotepadConfirm('Are you sure you want to delete this note?', async () => {
      const previousAssets = (state.data.assets || []).slice();
      const previousNotes = (state.data.notes || []).slice();
      state.data.assets = previousAssets.filter((note) => String(note.id || note._id) !== String(noteId));
      state.data.notes = previousNotes.filter((note) => String(note.id || note._id) !== String(noteId));
      renderLayout();
      try {
        await apiRequest(`/api/assets/${noteId}`, { method: 'DELETE' });
        if (typeof showToast === 'function') showToast('Note deleted');
      } catch (error) {
        state.data.assets = previousAssets;
        state.data.notes = previousNotes;
        renderLayout();
        if (typeof showToast === 'function') showToast(error.message || 'Failed to delete note');
      }
    });
  }
});
  }


// DaySync: handle page back buttons once, using delegated click handling.
if (!window.__daysyncUnifiedBackFixBound) {
  window.__daysyncUnifiedBackFixBound = true;

  document.addEventListener('click', (event) => {
    const target = event.target instanceof Element
      ? event.target
      : event.target?.parentElement;

    if (!target) return;

    const backButton = target.closest(
  '.dashboard-topbar > .back-button[data-action="back-home"],' +
  '.assistant-back-button.daysync-page-back-button[data-action="back-home"],' +
  '.calendar-header-back,' +
  'button.daysync-page-back-button[data-action="back-home"],' +
  '.daysync-settings-back,' +
  '[data-action="settings-back"]'
);

    if (!backButton) return;

    event.preventDefault();
    event.stopImmediatePropagation();

    // Close any open modal or temporary menu.
    state.profileModalOpen = false;
    state.profileDraft = null;
    state.entryModalOpen = false;
    state.entryDraft = null;
    state.moreMenuOpen = false;
    state.menuOpen = false;

    if (backButton.matches('.assistant-back-button')) {
      // Assistant → Home
      state.view = 'home';
    } else if (backButton.matches('.calendar-header-back')) {
      // Calendar → Home
      state.view = 'home';
    } else if (backButton.matches('.daysync-settings-back, [data-action="settings-back"]')) {
      // Settings → Feature Menu
      state.view = 'menu';
    } else if (state.view === 'progress' || state.view === 'more') {
      // Progress / More → Feature Menu
      state.view = 'menu';
    } else {
      // Other pages use their existing navigation history.
      goBackFromView();
      return;
    }

    // Remove stale navigation entries for the page we just left.
    state.navigationHistory = (state.navigationHistory || []).filter(
      (view) => ![
        'assistant',
        'calendar',
        'settings',
        'progress',
        'more'
      ].includes(view)
    );

    renderLayout();
  }, true);
}


  const submitAssistantMessage = async (message, requestId, addUserMessage = true) => {
    if (state.assistantLoading) return;
    if (navigator.onLine === false) {
      if (addUserMessage) state.assistantMessages.push({ role: 'user', text: message });
      state.assistantMessages.push({ role: 'system', text: 'You are offline. Please check your internet connection and try again.' });
      state.assistantForceScroll = true;
      state.assistantLoading = false;
      renderLayout();
      return;
    }
    const generation = state.assistantGeneration;
    if (addUserMessage) state.assistantMessages.push({ role: 'user', text: message });
    let currentMessageIndex = state.assistantMessages.length - 1;
    for (let index = state.assistantMessages.length - 1; index >= 0; index -= 1) {
      if (state.assistantMessages[index]?.role === 'user' && state.assistantMessages[index]?.text === message) {
        currentMessageIndex = index;
        break;
      }
    }
    const conversationHistory = state.assistantMessages
      .slice(0, currentMessageIndex)
      .filter((entry) => ['user', 'assistant'].includes(entry?.role) && typeof entry.text === 'string')
      .slice(-8)
      .map((entry) => ({ role: entry.role, text: entry.text.slice(0, 500) }));
    state.assistantForceScroll = true;
    state.assistantLoading = true;
    renderLayout();

    try {
      let response;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 15_000);
        try {
          response = await apiRequest('/api/assistant/chat', {
            method: 'POST',
            signal: controller.signal,
            body: JSON.stringify({ message, requestId, conversationHistory }),
          });
          break;
        } catch (error) {
          const retryable = !Number.isInteger(error.status) || error.status >= 500 || error.status === 408;
          if (attempt === 0 && retryable) {
            await new Promise((resolve) => setTimeout(resolve, 250));
            continue;
          }
          throw error;
        } finally {
          clearTimeout(timeout);
        }
      }

      if (generation === state.assistantGeneration) {
        state.assistantMessages.push({ role: 'assistant', text: response.message || 'Sahra is temporarily unavailable.' });
      }

      if (generation === state.assistantGeneration && response.action === 'requiresConfirmation' && response.confirmationToken) {
        const label = /delete/i.test(response.message || '') ? 'Delete task' : /complete/i.test(response.message || '') ? 'Mark complete' : /event/i.test(response.message || '') ? 'Add event' : 'Add task';
        showAppConfirm('Do you want Sahra to perform this change?', async () => {
          state.assistantLoading = true;
          renderLayout();
          try {
            const execution = await apiRequest('/api/assistant/execute', {
              method: 'POST',
              body: JSON.stringify({ confirmationToken: response.confirmationToken }),
            });
            state.assistantMessages.push({ role: 'assistant', text: execution.message || 'The change was completed.' });
            await loadDashboardData();
          } catch (error) {
            state.assistantMessages.push({ role: 'assistant', text: error.message || 'Sahra could not complete that change.' });
          } finally {
            state.assistantLoading = false;
            renderLayout();
          }
        }, label);
      } else if (['createdTask', 'createdEvent', 'createdNote', 'createdTransaction'].includes(response.action)) {
        await loadDashboardData();
        if (response.action === 'createdTransaction') await fetchFinanceData();
      }
    } catch (error) {
      const messageText = error.message || 'Sahra is temporarily unavailable.';
      const canRetry = !Number.isInteger(error.status) || error.status >= 500 || error.status === 408;
      const isOffline = navigator.onLine === false || (!Number.isInteger(error.status) && /failed to fetch|networkerror|network request failed|load failed/i.test(messageText));
      if (generation === state.assistantGeneration) {
        if (isOffline) {
          state.assistantMessages.push({ role: 'system', text: 'You are offline. Please check your internet connection and try again.' });
        } else {
          state.assistantMessages.push({
            role: 'assistant',
            text: canRetry ? `${messageText} You can retry safely.` : messageText,
            ...(canRetry ? { retryRequestId: requestId, retryMessage: message } : {}),
          });
        }
      }
    } finally {
      state.assistantLoading = false;
      if (state.view === 'assistant') state.assistantForceScroll = true;
      renderLayout();
    }
  };

  document.querySelectorAll('.composer-send').forEach((button) => {
    button.addEventListener('click', async () => {
      const input = document.querySelector('.assistant-input');
      const message = input?.value?.trim();
      if (!message || state.assistantLoading) return;
      if (input) input.value = '';
      const requestId = window.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      await submitAssistantMessage(message, requestId);
    });
  });

  document.querySelectorAll('[data-assistant-retry]').forEach((button) => {
    button.addEventListener('click', async () => {
      const message = button.dataset.retryMessage || '';
      const requestId = button.dataset.assistantRetry || '';
      if (message && requestId) await submitAssistantMessage(message, requestId, false);
    });
  });

  document.querySelectorAll('[data-progress-month]').forEach((button) => {
    button.addEventListener('click', async (event) => {
      event.stopPropagation();
      const month = Number(button.dataset.progressMonth);
      if (!Number.isInteger(month) || month < 0 || month > 11) return;

      state.currentMonth = month;
      state.progressPickerOpen = false;
      state.progressLoading = true;
      renderLayout();
      await loadProgressData(true);
    });
  });

  document.querySelectorAll('[data-action="close-progress-picker"]').forEach((button) => {
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      state.progressPickerOpen = false;
      renderLayout();
    });
  });

  document.querySelectorAll('[data-action="progress-year-change"]').forEach((button) => {
    button.addEventListener('click', async (event) => {
      event.stopPropagation();
      const direction = Number(button.dataset.direction || 0);
      if (!direction) return;

      state.currentYear += direction;
      state.progressData = null;
      renderLayout();
      await loadProgressData(true);
    });
  });

  document.querySelectorAll('[data-action="progress-year-set"]').forEach((button) => {
    button.addEventListener('click', async (event) => {
      event.stopPropagation();
      const targetYear = Number(button.dataset.year);
      if (!Number.isInteger(targetYear) || targetYear < 1900 || targetYear > 2200) return;

      state.currentYear = targetYear;
      state.progressData = null;
      renderLayout();
      await loadProgressData(true);
    });
  });

  document.querySelectorAll('.assistant-input').forEach((input) => {
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        const sendButton = document.querySelector('.composer-send');
        sendButton?.click();
      }
    });
  });

  document.querySelectorAll('.composer-mic').forEach((button) => {
    button.addEventListener('click', () => {
      const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!SpeechRecognition) {
        window.alert('Voice input is not supported in this browser.');
        return;
      }

      button.style.color = '#ff4757'; 

      const recognition = new SpeechRecognition();
      recognition.lang = 'en-US';
      recognition.interimResults = false;

      recognition.onresult = (event) => {
        const transcript = event.results[0][0].transcript;
        const input = document.querySelector('.assistant-input');
        const sendButton = document.querySelector('.composer-send');
        
        if (input) {
          input.value = transcript; 
        }

        if (sendButton) {
          sendButton.click(); 
        }
      };

      recognition.onend = () => {
        button.style.color = ''; 
      };

      recognition.start();
    });
  });

  app.querySelectorAll('[data-action="close-more-menu"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.moreMenuOpen = false;
      renderLayout();
    });
  });

  bindFocusTimer();
  } finally {
    // Always release the render lock. A one-off rendering exception must not
    // leave Home and subsequent navigation permanently frozen.
    isRendering = false;
    if (renderQueued) {
      renderQueued = false;
      requestAnimationFrame(() => renderLayout());
    }
  }
}


function bindBottomNav() {
  document.querySelectorAll('.bottom-nav .nav-item').forEach((button) => {
    button.addEventListener('click', async (e) => {
      // The Menu button opens a dedicated page instead of a popup over the current page.
      if (button.dataset.action === 'toggle-more-menu') {
        e.stopPropagation();
        state.entryModalOpen = false;
        state.entryDraft = null;
        state.progressPickerOpen = false;
        state.profileModalOpen = false;
        state.moreMenuOpen = false;
        state.menuOpen = false;
        state.moodPickerOpen = false;
        state.view = 'menu';
        renderLayout();
        return;
      }

      // 2. If it's Home or Assistant
      const view = button.dataset.view;
      if (!view) return;

      // 3. Force close ALL popups before switching pages (Fixes the highlight bug)
      state.entryModalOpen = false;
      state.entryDraft = null;
      state.progressPickerOpen = false;
      state.profileModalOpen = false; 
      state.moreMenuOpen = false; 

      if (state.view !== view && state.view !== 'home' && state.view !== 'assistant') state.navigationHistory.push(state.view);
      state.view = view;
      renderLayout();

      if (view === 'progress') {
        await loadProgressData(true);
      }
    });
  });
}
let globalListenersBound = false;
let lastAppScrollTop = 0;
let smartNavBound = false;

function isEditableControl(element) {
  return Boolean(element?.matches?.('input:not([type="button"]):not([type="submit"]), textarea, select, [contenteditable="true"]'));
}

function syncKeyboardViewport() {
  const viewport = window.visualViewport;
  const activeEditable = isEditableControl(document.activeElement);
  const isSmallScreen = window.matchMedia?.('(max-width: 760px)').matches || window.innerWidth <= 760;
  const viewportReduced = Boolean(viewport && (window.innerHeight - viewport.height > 120 || viewport.height < window.innerHeight * 0.76));
  const keyboardOpen = Boolean(isSmallScreen && activeEditable && (viewportReduced || document.activeElement));
  document.body.classList.toggle('keyboard-open', keyboardOpen);
  document.documentElement.classList.toggle('keyboard-open', keyboardOpen);
  document.querySelector('.bottom-nav')?.classList.toggle('keyboard-hidden', keyboardOpen);
  if (viewport) {
    document.documentElement.style.setProperty('--sahra-visual-height', `${Math.max(220, viewport.height)}px`);
  }
}

function revealFocusedControl(element) {
  if (!isEditableControl(element)) return;
  const target = element;
  [100, 320, 520].forEach((delay) => {
    window.setTimeout(() => {
      if (!target.isConnected || document.activeElement !== target) return;
      syncKeyboardViewport();
      const viewportHeight = window.visualViewport?.height || window.innerHeight;
      const rect = target.getBoundingClientRect();
      if (rect.bottom > viewportHeight - 26 || rect.top < 10) {
        target.scrollIntoView({ block: 'center', behavior: delay > 100 ? 'smooth' : 'auto' });
      }
    }, delay);
  });
}

function bindSmartNavigationAndKeyboard() {
  if (smartNavBound) return;
  smartNavBound = true;
  const app = document.getElementById('app');
  const nav = document.querySelector('.bottom-nav');
  if (app && nav) {
    lastAppScrollTop = app.scrollTop;
    app.addEventListener('scroll', () => {
      const currentTop = app.scrollTop;
      if (document.body.classList.contains('keyboard-open')) {
        nav.classList.add('keyboard-hidden');
        lastAppScrollTop = currentTop;
        return;
      }
      const delta = currentTop - lastAppScrollTop;
      if (currentTop <= 8) {
        nav.classList.remove('scroll-hidden');
      } else if (delta > 5) {
        nav.classList.add('scroll-hidden');
      } else if (delta < -5) {
        nav.classList.remove('scroll-hidden');
      }
      lastAppScrollTop = currentTop;
    }, { passive: true });
  }

  // Assistant chat owns its own scroll area. Hide the bottom tray while the
  // reader is away from the latest message, then restore it near the bottom.
  document.addEventListener('scroll', (event) => {
    const chat = event.target;
    if (!chat?.classList?.contains('assistant-chat')) return;
    const nav = document.querySelector('.bottom-nav');
    if (!nav || document.body.classList.contains('keyboard-open')) return;
    const remaining = chat.scrollHeight - chat.scrollTop - chat.clientHeight;
    nav.classList.toggle('scroll-hidden', remaining > 72);
  }, true);

  // Fast Home <-> Assistant <-> Menu gestures. Interactive controls keep
  // their own behavior, and vertical scrolling wins when its direction is clear.
  let primarySwipeStart = null;
  let lastPrimarySwipeAt = 0;
  let suppressClickUntil = 0;
  const swipeIgnoreSelector = 'input, textarea, select, button, a, [role="button"], [contenteditable="true"], [role="slider"], input[type="range"], .assistant-fixed-composer, .bottom-nav, .month-picker-wrapper, .month-picker-popover, .focus-ring-wrap, .entry-modal-backdrop, .daysync-reset-modal-backdrop, .sahra-confirm-overlay, [data-no-swipe]';

  const beginPrimarySwipe = (source, identifier, x, y, target) => {
    primarySwipeStart = null;
    if (!['home', 'assistant', 'menu'].includes(state.view)) return;
    if (document.body.classList.contains('keyboard-open') || state.entryModalOpen || state.profileModalOpen || state.moreMenuOpen || state.menuOpen) return;
    const gestureTarget = target instanceof Element ? target : target?.parentElement;
    if (gestureTarget?.closest?.(swipeIgnoreSelector)) return;
    primarySwipeStart = {
      source,
      identifier,
      x,
      y,
      startedAt: performance.now(),
      axis: null,
    };
  };

  const trackPrimarySwipe = (source, identifier, x, y) => {
    if (!primarySwipeStart || primarySwipeStart.source !== source || primarySwipeStart.identifier !== identifier) return;
    const dx = Math.abs(x - primarySwipeStart.x);
    const dy = Math.abs(y - primarySwipeStart.y);
    if (dx < 9 && dy < 9) return;
    if (dx > dy * 1.12) primarySwipeStart.axis = 'horizontal';
    else if (dy > dx * 1.05) primarySwipeStart.axis = 'vertical';
  };

  const finishPrimarySwipe = (source, identifier, x, y) => {
    if (!primarySwipeStart || primarySwipeStart.source !== source || primarySwipeStart.identifier !== identifier) {
      if (primarySwipeStart?.source === source) primarySwipeStart = null;
      return;
    }
    const dx = x - primarySwipeStart.x;
    const dy = y - primarySwipeStart.y;
    const elapsed = Math.max(1, performance.now() - primarySwipeStart.startedAt);
    const startAxis = primarySwipeStart.axis;
    primarySwipeStart = null;

    if (startAxis === 'vertical' || Math.abs(dx) <= Math.abs(dy) * 1.15 || Math.abs(dy) > 76) return;
    const distance = Math.abs(dx);
    const velocity = distance / elapsed;
    const regularSwipe = distance >= Math.max(34, Math.min(46, window.innerWidth * 0.105));
    const quickFlick = distance >= 25 && elapsed <= 260 && velocity >= 0.34;
    if (!regularSwipe && !quickFlick) return;

    const now = performance.now();
    if (now - lastPrimarySwipeAt < 320) return;
    lastPrimarySwipeAt = now;

    let nextView = null;
    if (state.view === 'home' && dx < 0) nextView = 'assistant';
    else if (state.view === 'assistant' && dx < 0) nextView = 'menu';
    else if (state.view === 'menu' && dx > 0) nextView = 'assistant';
    else if (state.view === 'assistant' && dx > 0) nextView = 'home';
    if (!nextView) return;

    suppressClickUntil = Date.now() + 280;
    state.entryModalOpen = false;
    state.entryDraft = null;
    state.moreMenuOpen = false;
    state.menuOpen = false;
    state.view = nextView;
    renderLayout();
  };

  document.addEventListener('touchstart', (event) => {
    if (event.touches?.length !== 1) {
      primarySwipeStart = null;
      return;
    }
    const touch = event.touches[0];
    beginPrimarySwipe('touch', touch.identifier, touch.clientX, touch.clientY, event.target);
  }, { passive: true, capture: true });

  document.addEventListener('touchmove', (event) => {
    if (!primarySwipeStart || event.touches?.length !== 1) return;
    const touch = event.touches[0];
    trackPrimarySwipe('touch', touch.identifier, touch.clientX, touch.clientY);
  }, { passive: true, capture: true });

  document.addEventListener('touchend', (event) => {
    if (event.changedTouches?.length !== 1) { primarySwipeStart = null; return; }
    const touch = event.changedTouches[0];
    finishPrimarySwipe('touch', touch.identifier, touch.clientX, touch.clientY);
  }, { passive: true, capture: true });

  document.addEventListener('touchcancel', () => {
    if (primarySwipeStart?.source === 'touch') primarySwipeStart = null;
  }, { passive: true, capture: true });
  document.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'touch' || !event.isPrimary || event.button !== 0) return;
    beginPrimarySwipe('pointer', event.pointerId, event.clientX, event.clientY, event.target);
  }, { passive: true, capture: true });
  document.addEventListener('pointermove', (event) => {
    if (event.pointerType === 'touch' || !event.isPrimary) return;
    trackPrimarySwipe('pointer', event.pointerId, event.clientX, event.clientY);
  }, { passive: true, capture: true });
  document.addEventListener('pointerup', (event) => {
    if (event.pointerType === 'touch' || !event.isPrimary) return;
    finishPrimarySwipe('pointer', event.pointerId, event.clientX, event.clientY);
  }, { passive: true, capture: true });
  document.addEventListener('pointercancel', (event) => {
    if (primarySwipeStart?.source === 'pointer' && primarySwipeStart.identifier === event.pointerId) primarySwipeStart = null;
  }, { passive: true, capture: true });
  document.addEventListener('click', (event) => {
    if (Date.now() >= suppressClickUntil) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);

  document.addEventListener('focusin', (event) => {
    if (!isEditableControl(event.target)) return;
    syncKeyboardViewport();
    revealFocusedControl(event.target);
  });
  document.addEventListener('focusout', () => {
    window.setTimeout(() => {
      syncKeyboardViewport();
      if (!document.body.classList.contains('keyboard-open')) {
        document.querySelector('.bottom-nav')?.classList.remove('keyboard-hidden');
      }
    }, 180);
  });
  window.addEventListener('resize', syncKeyboardViewport, { passive: true });
  window.visualViewport?.addEventListener('resize', syncKeyboardViewport, { passive: true });
  window.visualViewport?.addEventListener('scroll', syncKeyboardViewport, { passive: true });
}

async function clearResetCategoryLocalCache(token, category) {
  const collections = RESET_CATEGORY_META[category]?.collections || [];
  const names = new Set(collections);
  if (category === 'notepad') { names.add('notes'); names.add('assets'); }
  if (category === 'expenses') { names.add('transactions'); names.add('expenses'); names.add('subscriptions'); }
  if (category === 'calendar') { names.add('events'); names.add('reminders'); }
  if (category === 'progress') { names.add('goals'); names.add('habits'); names.add('habitLogs'); names.add('moods'); }
  if (category === 'goalAchievements') names.add('goalAchievements');
  for (const collection of names) {
    try {
      const cached = await offlineSync.read(token, collection);
      for (const row of cached) await offlineSync.remove(token, collection, row.id || row._id);
    } catch (error) { console.warn(`Could not clear ${collection} local cache after reset:`, error.message); }
  }
  try {
    const outbox = await offlineSync.read(token, 'syncOutbox');
    const roots = category === 'tasks' ? ['tasks']
      : category === 'notepad' ? ['assets', 'notes']
      : category === 'expenses' ? ['transactions', 'expenses', 'subscriptions']
      : category === 'calendar' ? ['events', 'reminders']
      : category === 'progress' ? ['goals', 'habits', 'habitlogs', 'habit-logs', 'moods']
      : category === 'goalAchievements' ? ['goal-achievements', 'goalachievements', 'goal_achievements'] : [];
    for (const op of outbox) {
      const resourceName = String(op?.resource?.collection || op?.resource || op?.root || op?.collection || '').toLowerCase();
      const isGoalAchievementOperation = category === 'goalAchievements' && (
        resourceName === 'goalachievements' ||
        String(op?.path || '').toLowerCase().includes('/goal-achievements')
      );
      if (roots.includes(resourceName) || isGoalAchievementOperation) {
        await offlineSync.remove(token, 'syncOutbox', op.id || op._id);
      }
    }
  } catch (error) { console.warn('Could not reconcile reset queue:', error.message); }
}

async function performSelectedDataReset() {
  const selected = Object.keys(RESET_CATEGORY_META).filter((key) => state.resetOptionsSelected?.[key]);
  if (!selected.length) { showToast('Select at least one data section to reset.'); return; }
  const requiresServerReset = selected.some((category) => category !== 'alarms');
  const token = requiresServerReset ? await getAuthToken() : '';
  if (requiresServerReset && !token) { showToast('Sign in again to reset synced data.'); return; }
  if (requiresServerReset && !globalThis.navigator?.onLine) { showToast('Connect to the internet before resetting synced data.'); return; }
  if (requiresServerReset && !state.localDatabaseReady) { showToast('Local storage is still initializing. Please try again in a moment.'); return; }
  state.resetOptionsBusy = true;
  renderLayout();
  try {
    if (requiresServerReset) {
      const syncStatus = await offlineSync.flush(token);
      if (syncStatus?.pending) {
        throw new Error('Some offline changes are still waiting to sync. Reconnect and try again before resetting so deleted data cannot return.');
      }
    }
    const results = [];
    for (const category of selected) {
      const visibleCountBeforeReset = getResetCategoryRecords(category).length;
      if (category === 'alarms') {
        const savedAlarms = Array.isArray(state.alarmItems) ? [...state.alarmItems] : [];
        if (window.Capacitor?.getPlatform?.() === 'android' && window.Capacitor.Plugins?.DaySyncAlarm) {
          try { await window.Capacitor.Plugins.DaySyncAlarm.cancelAllAlarms(); }
          catch (error) {
            console.warn('Could not cancel native alarms during reset:', error);
            throw new Error('DaySync could not cancel the scheduled alarms. No saved alarms were deleted; please try again.');
          }
        }
        if (window.SAHRA_NOTIFICATIONS?.isNative?.() && savedAlarms.length) {
          const notificationIds = [...new Set(savedAlarms.flatMap(daysyncLegacyAlarmNotificationIds))];
          try {
            await LocalNotifications.cancel({ notifications: notificationIds.map((id) => ({ id: Number(id) })) });
          } catch (error) {
            console.warn('Could not cancel every scheduled alarm notification during reset:', error);
            throw new Error('DaySync could not cancel the scheduled alarm notifications. No saved alarms were deleted; please try again.');
          }
        }
        state.alarmItems = [];
        try { localStorage.removeItem('daysyncAlarmItems'); } catch (_) { localStorage.setItem('daysyncAlarmItems', '[]'); }
        try { localStorage.removeItem('daysyncPendingAlarmOpen'); } catch (_) {}
        results.push({ category, count: visibleCountBeforeReset });
        continue;
      }
      const previousGoals = category === 'goalAchievements' ? getGoalAchievementRecordsForReset() : [];
      const apiCategory = category === 'goalAchievements' ? 'goal-achievements' : category;
      const response = await apiRequest(`/api/reset-data/${encodeURIComponent(apiCategory)}`, { method: 'DELETE' });
      await clearResetCategoryLocalCache(token, category);
      results.push({ category, count: Math.max(Number(response.deletedCount || 0), visibleCountBeforeReset) });
      if (category === 'goalAchievements') {
        await Promise.all(previousGoals.map((goal) => syncGoalReminder({ ...goal, status: 'Completed', reminderTime: '' })));
        state.goalAchievementItems = [];
        state.data.goalAchievements = [];
        // Clear canonical and legacy identity keys, not just the current ID key.
        for (const key of goalAchievementStorageKeys()) {
          try { localStorage.removeItem(key); } catch (_) {}
        }
        try { localStorage.removeItem(goalAchievementStorageKey()); } catch (_) {}
      }
      if (category === 'focus') {
        const focusOccurrenceId = state.focusOccurrenceId;
        if (window.Capacitor?.getPlatform?.() === 'android' && focusOccurrenceId) {
          try {
            await window.Capacitor.Plugins.DaySyncAlarm.cancelFocusTimer({
              occurrenceId: String(focusOccurrenceId),
            });
          } catch (error) {
            console.warn('Could not cancel the native Focus Timer during reset:', error);
            throw new Error('DaySync could not stop the Focus Timer alarm. No Focus Timer data was deleted; please try again.');
          }
        }
        focusStopAudio();
        await focusCancelNotification({ removeDelivered: true, occurrenceId: null });
        state.focusRunning = false; state.focusEndsAt = null; state.focusStartedAt = null;
        state.focusAlarmActive = false; state.focusAlarmStartedAt = null; state.focusSessionId = null; state.focusOccurrenceId = null;
        state.focusSeconds = state.focusInitialSeconds || 25 * 60;
        state.focusSessions = [];
        state.focusStatsData = null;
        try { localStorage.removeItem('sahraFocusSessions'); localStorage.removeItem(FOCUS_TIMER_STORAGE_KEY); } catch (_) {}
        try { await LocalNotifications.cancel({ notifications: [{ id: 7001 }] }); } catch (_) {}
      }
    }
    if (selected.includes('tasks')) state.data.tasks = [];
    if (selected.includes('notepad')) { state.data.assets = []; state.data.notes = []; }
    if (selected.includes('expenses')) { state.financeData = []; state.data.expenses = []; state.data.subscriptions = []; }
    if (selected.includes('calendar')) { state.data.events = []; state.data.reminders = []; state.calendarCache = new Set(); }
    if (selected.includes('progress')) { state.data.goals = []; state.data.habits = []; state.data.habitLogs = []; state.data.moods = []; state.progressData = null; }
    state.resetConfirmOpen = false;
    state.resetOptionsSelected = { tasks: false, notepad: false, expenses: false, calendar: false, progress: false, goalAchievements: false, focus: false, alarms: false };
    if (requiresServerReset) {
      await loadDashboardData();
      await fetchFinanceData();
      await loadProgressData(false);
    }
    try { await reconcileNativeNotifications(); } catch (error) { console.warn('Notification reconciliation after reset failed:', error.message); }
    const summary = results.map((row) => `${RESET_CATEGORY_META[row.category].title}: ${row.count}`).join(' · ');
    showToast(`Selected data reset. ${summary}`);
    state.view = 'settings';
    renderLayout();
  } catch (error) {
    console.error('DaySync reset operation failed:', error);
    showToast(error.message || 'The reset could not finish. Check your connection and review the selected data.');
    if (requiresServerReset) {
      try { await loadDashboardData(); await fetchFinanceData(); await loadProgressData(false); }
      catch (refreshError) { console.warn('Unable to refresh after a partial reset:', refreshError.message); }
    }
    state.resetConfirmOpen = true;
    renderLayout();
  } finally {
    state.resetOptionsBusy = false;
    renderLayout();
  }
}

function bindGlobalListeners() {
  if (globalListenersBound) return;
  globalListenersBound = true;
  bindSmartNavigationAndKeyboard();

  document.addEventListener('submit', (event) => {
    const form = event.target.closest('form[data-form="goal-achievement"], form[data-form="goal-achievement-edit"], form[data-form="goal-progress"]');
    if (!form) return;
    event.preventDefault();
    const items = [...(state.goalAchievementItems || [])];
    if (form.dataset.form === 'goal-achievement' || form.dataset.form === 'goal-achievement-edit') {
      const fd = new FormData(form);
      const title = String(fd.get('title') || '').trim();
      const target = Number(fd.get('target'));
      const targetDate = String(fd.get('targetDate') || '');
      if (!title || !Number.isFinite(target) || target <= 0 || target > 1000000 || !/^\d{4}-\d{2}-\d{2}$/.test(targetDate)) { showToast('Enter a goal name, positive target, and valid target date.'); return; }
      const editableFields = {
        title,
        description: String(fd.get('description') || '').trim(),
        target,
        targetDate,
        unit: String(fd.get('unit') || 'items'),
        frequency: String(fd.get('frequency') || 'Daily'),
        reminderTime: String(fd.get('reminderTime') || ''),
        category: String(fd.get('category') || 'Personal'),
      };

      if (form.dataset.form === 'goal-achievement-edit') {
        const editingId = state.goalAchievementEditingId;
        const existingIndex = items.findIndex((goal) => String(goal.id) === String(editingId));
        if (existingIndex < 0) {
          state.goalAchievementEditingId = null;
          state.view = 'goal-achievements';
          const history = state.navigationHistory || [];
          if (history[history.length - 1] === 'goal-achievements') history.pop();
          showToast('This goal is no longer available.');
          renderLayout();
          return;
        }
        const previous = items[existingIndex];
        const updatedGoal = { ...previous, ...editableFields };
        const today = formatDateKey(new Date());
        updatedGoal.status = Number(updatedGoal.current || 0) >= target ? 'Completed' : (targetDate < today ? 'Overdue' : 'Active');
        if (previous.status !== 'Completed' && updatedGoal.status === 'Completed') updatedGoal.completedAt = new Date().toISOString();
        const updatedItems = [...items];
        updatedItems[existingIndex] = updatedGoal;
        if (!saveGoalAchievements(updatedItems)) {
          state.goalAchievementItems = items;
          renderLayout();
          return;
        }
        state.goalAchievementEditingId = null;
        state.goalAchievementFilter = 'All';
        state.view = 'goal-achievements';
        const history = state.navigationHistory || [];
        if (history[history.length - 1] === 'goal-achievements') history.pop();
        void syncGoalReminder(updatedGoal);
        showToast('Goal updated. Existing progress and achievements were preserved.');
        renderLayout();
        return;
      }

      const id = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const goal = { id, current: 0, xp: 0, logs: [], currentStreak: 0, bestStreak: 0, status: 'Active', createdAt: new Date().toISOString(), ...editableFields };
      goal.status = Number(goal.current) >= goal.target ? 'Completed' : (goal.targetDate < formatDateKey(new Date()) ? 'Overdue' : 'Active');
      const updatedItems = [goal, ...items];
      if (!saveGoalAchievements(updatedItems)) { state.goalAchievementItems = items; renderLayout(); return; }
      state.goalAchievementEditingId = null;
      state.goalAchievementFilter = 'All';
      state.view = 'goal-achievements';
      const history = state.navigationHistory || [];
      if (history[history.length - 1] === 'goal-achievements') history.pop();
      void syncGoalReminder(goal);
      showToast('Goal saved');
      renderLayout();
      return;
    }
    const goal = items.find(g=>g.id===form.dataset.goalId); if (!goal || goal.status==='Completed') return;
    const amount = Number(new FormData(form).get('amount'));
    if (!Number.isFinite(amount) || amount <= 0) { showToast('Enter a positive progress amount.'); return; }
    const today = formatDateKey(new Date()); goal.logs = Array.isArray(goal.logs) ? goal.logs : [];
    const logId = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const lastLog=goal.logs[goal.logs.length-1];
    if (lastLog && lastLog.date===today && Number(lastLog.amount)===amount && Date.now()-new Date(lastLog.createdAt||0).getTime()<8000) { showToast('That progress entry was just saved. Wait before submitting it again.'); return; }
    goal.logs.push({ id:logId, date:today, amount, xp:10, createdAt:new Date().toISOString() });
    goal.current = Math.min(Number(goal.target)||1, (Number(goal.current)||0) + amount); goal.xp = (Number(goal.xp)||0) + 10;
    refreshGoalStreak(goal);
    const wasCompleted = goal.status === 'Completed';
    goal.status = goal.current >= goal.target ? 'Completed' : (goal.targetDate < today ? 'Overdue' : 'Active');
    if (!wasCompleted && goal.status === 'Completed') goal.completedAt = new Date().toISOString();
    saveGoalAchievements(items); showToast(goal.status==='Completed'?'Goal completed! Achievement unlocked.':'+10 XP · Progress saved'); renderLayout();
  });

  document.addEventListener('click', async (event) => {
    const gaAction = event.target.closest('[data-action^="ga-"]');
    if (gaAction) {
      const action = gaAction.dataset.action;
      if (action === 'ga-back') { goBackFromView(); return; }
      if (action === 'ga-filter') { state.goalAchievementFilter = gaAction.dataset.filter || 'All'; renderLayout(); return; }
      if (action === 'ga-cancel-create') { goBackFromView(); return; }
      if (action === 'ga-open-create') {
        if (state.view !== 'goal-create') {
          state.navigationHistory = Array.isArray(state.navigationHistory) ? state.navigationHistory : [];
          state.navigationHistory.push(state.view || 'goal-achievements');
          state.view = 'goal-create';
        }
        renderLayout();
        return;
      }
      if (action === 'ga-cancel-edit') { goBackFromView(); return; }
      if (action === 'ga-edit') {
        const selectedGoal = (state.goalAchievementItems || []).find((goal) => String(goal.id) === String(gaAction.dataset.goalId));
        if (!selectedGoal) { showToast('This goal is no longer available.'); renderLayout(); return; }
        state.goalAchievementEditingId = selectedGoal.id;
        if (state.view !== 'goal-edit') {
          state.navigationHistory.push(state.view || 'goal-achievements');
          state.view = 'goal-edit';
        }
        renderLayout();
        return;
      }
      if (action === 'ga-delete') {
        const goal = (state.goalAchievementItems || []).find(g => g.id === gaAction.dataset.goalId);
        if (!goal) return;
        showAppConfirm(`Delete the goal “${goal.title}” and its progress history?`, () => {
          saveGoalAchievements((state.goalAchievementItems || []).filter(g => g.id !== goal.id));
          if (window.Capacitor?.isNativePlatform?.()) void LocalNotifications.cancel({ notifications:[{id:goalReminderId(goal.id)}] }).catch(()=>{});
          state.goalAchievementEditingId = null;
          showToast('Goal deleted');
          renderLayout();
        }, 'Delete');
        return;
      }
    }
    const sharedBack = event.target.closest('[data-action="shared-page-back"]');
    if (sharedBack) { goBackFromView(); return; }
    const openReset = event.target.closest('[data-action="open-reset-options"]');
    if (openReset) {
      state.resetOptionsSelected = { tasks: false, notepad: false, expenses: false, calendar: false, progress: false, goalAchievements: false, focus: false, alarms: false };
      state.resetConfirmOpen = false;
      setView('reset-options');
      return;
    }
    const resetBack = event.target.closest('[data-action="reset-back-settings"]');
    if (resetBack) { state.resetConfirmOpen = false; state.view = 'settings'; renderLayout(); return; }
    const toggleResetCategory = event.target.closest('[data-action="reset-toggle-category"]');
    if (toggleResetCategory) {
      const category = toggleResetCategory.dataset.category;
      if (Object.prototype.hasOwnProperty.call(RESET_CATEGORY_META, category)) {
        state.resetOptionsSelected = { ...state.resetOptionsSelected, [category]: !state.resetOptionsSelected[category] };
        renderLayout();
      }
      return;
    }
    const selectAllReset = event.target.closest('[data-action="reset-select-all"]');
    if (selectAllReset) {
      const allSelected = Object.keys(RESET_CATEGORY_META).every((key) => state.resetOptionsSelected?.[key]);
      state.resetOptionsSelected = Object.fromEntries(Object.keys(RESET_CATEGORY_META).map((key) => [key, !allSelected]));
      renderLayout();
      return;
    }
    const reviewReset = event.target.closest('[data-action="reset-review"]');
    if (reviewReset) {
      const anySelected = Object.keys(RESET_CATEGORY_META).some((key) => state.resetOptionsSelected?.[key]);
      if (!anySelected) { showToast('Select at least one data section to reset.'); return; }
      state.resetConfirmOpen = true;
      renderLayout();
      return;
    }
    const cancelReset = event.target.closest('[data-action="reset-cancel"]');
    if (cancelReset) {
      state.resetConfirmOpen = false;
      renderLayout();
      return;
    }
    const confirmReset = event.target.closest('[data-action="reset-confirm"]');
    if (confirmReset) {
      if (state.resetOptionsBusy) return;
      const phrase = String(document.getElementById('reset-confirm-phrase')?.value || '').trim();
      const acknowledged = Boolean(document.querySelector('[data-reset-acknowledge]')?.checked);
      if (phrase !== 'DELETE' || !acknowledged) {
        showToast('Check the permanent deletion acknowledgment and type DELETE to continue.');
        return;
      }
      await performSelectedDataReset();
      return;
    }

    const locationSettingsButton = event.target.closest('[data-action="open-location-permission-settings"]');
    if (locationSettingsButton) { void openDaySyncNativeSettings('openAppSettings'); return; }
    const deviceLocationSettingsButton = event.target.closest('[data-action="open-device-location-settings"]');
    if (deviceLocationSettingsButton) { void openDaySyncNativeSettings('openLocationSettings'); return; }
    const notificationSettingsButton = event.target.closest('[data-action="open-notification-permission-settings"]');
    if (notificationSettingsButton) { void openDaySyncNativeSettings('openNotificationSettings'); return; }
    const openSettingsButton = event.target.closest('[data-action="open-settings"]');
    if (openSettingsButton) {
      state.menuOpen = false; state.moreMenuOpen = false; state.entryModalOpen = false; state.entryDraft = null;
      setView('settings'); return;
    }
    const settingsBackButton = event.target.closest('[data-action="settings-back"]');
    if (settingsBackButton) { goBackFromView(); return; }
    const clearAssistantButton = event.target.closest('[data-action="clear-assistant-chat"]');
    if (clearAssistantButton) {
      state.assistantGeneration += 1;
      state.assistantMessages = [
        { role: 'assistant', text: "Hi! I'm Sahra. How can I help you today?" },
      ];
      renderLayout();
      return;
    }

    const clickedMonthPicker = event.target.closest('.month-picker-wrapper');
    const clickedMenu = event.target.closest('.menu-panel, .menu-button');
    const clickedMoodPicker = event.target.closest('.mood-selector-wrap');
    const clickedMoreMenu = event.target.closest('.more-menu-panel');
    const clickedMoreMenuToggle = event.target.closest('[data-action="toggle-more-menu"]');

    let needsRender = false;

    if (!clickedMenu && state.menuOpen) {
      state.menuOpen = false;
      needsRender = true;
    }

    if (state.progressPickerOpen && !clickedMonthPicker) {
      state.progressPickerOpen = false;
      needsRender = true;
    }

    if (state.moodPickerOpen && !clickedMoodPicker) {
      state.moodPickerOpen = false;
      needsRender = true;
    }

    if (state.moreMenuOpen && !clickedMoreMenu && !clickedMoreMenuToggle) {
      state.moreMenuOpen = false;
      needsRender = true;
    }

    if (needsRender) {
      renderLayout();
    }
  });

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;

    let changed = false;
    if (state.resetConfirmOpen) { state.resetConfirmOpen = false; changed = true; }

    if (state.progressPickerOpen) {
      state.progressPickerOpen = false;
      changed = true;
    }

    if (state.menuOpen) {
      state.menuOpen = false;
      changed = true;
    }

    if (state.moodPickerOpen) {
      state.moodPickerOpen = false;
      changed = true;
    }

    if (state.moreMenuOpen) {
      state.moreMenuOpen = false;
      changed = true;
    }

    if (changed) {
      renderLayout();
    }
  });
}

// ==========================================
// FINANCE MODULE
// ==========================================

function triggerAppRender() {
  renderLayout();
}

async function fetchFinanceDataImpl() {
  if (!state.authenticated) return;

  try {
    const payload = await apiRequest('/api/transactions');

    state.financeData = Array.isArray(payload)
      ? payload
      : (payload.transactions || []);

    renderLayout();
  } catch (error) {
    console.error('Failed to load finance data:', error);
    if (state.localDatabaseReady) {
      try {
        const cached = await offlineSync.transactionFallback(await getAuthToken());
        if (cached.length) { state.financeData = cached; showOfflineBannerOnce(); renderLayout(); }
      } catch (cacheError) { console.warn('Finance cache unavailable:', cacheError.message); }
    }
  }
}

async function fetchFinanceData() {
  if (financeLoadPromise) return financeLoadPromise;
  financeLoadPromise = fetchFinanceDataImpl()
    .finally(() => {
      financeLoadPromise = null;
    });
  return financeLoadPromise;
}

let financeListenersBound = false;

function bindFinanceListeners() {
  if (financeListenersBound) return;
  financeListenersBound = true;

  document.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-action]');
    if (!button) return;

    const action = button.dataset.action;

    // Quick amount chips add their value to the current amount.
    // This handler supports both income and expense forms because they share the same input.
    if (action === 'quick-amount') {
      event.preventDefault();
      const amountInput = document.getElementById('finance-amount');
      const increment = Number(button.dataset.val);
      if (!amountInput || !Number.isFinite(increment) || increment <= 0) return;
      const currentAmount = Number.parseFloat(amountInput.value);
      const current = Number.isFinite(currentAmount) && currentAmount > 0 ? currentAmount : 0;
      amountInput.value = String(Number((current + increment).toFixed(2)));
      amountInput.dispatchEvent(new Event('input', { bubbles: true }));
      amountInput.dispatchEvent(new Event('change', { bubbles: true }));
      button.classList.add('quick-amount-applied');
      window.setTimeout(() => button.classList.remove('quick-amount-applied'), 240);
      return;
    }

    // -------------------------------
    // CHANGE FINANCE VIEW
    // -------------------------------
    if (action === 'set-finance-view') {
      state.financeView = button.dataset.view || 'dashboard';
      renderLayout();
      return;
    }

    // -------------------------------
    // WEEK / MONTH / YEAR
    // -------------------------------
    if (action === 'set-finance-filter') {
      state.financeFilter = button.dataset.filter || 'week';
      renderLayout();
      return;
    }

    // -------------------------------
    // SELECT INCOME / EXPENSE
    // -------------------------------
    if (action === 'select-finance-type') {
      state.tempFinanceType = button.dataset.type || 'expense';
      state.financeView = 'add-expense';
      renderLayout();
      return;
    }

    // -------------------------------
    // SHOW RESET MODAL
    // -------------------------------
    if (action === 'show-finance-reset-confirm') {
      state.showFinanceResetConfirm = true;
      renderLayout();
      return;
    }

    // -------------------------------
    // CANCEL RESET
    // -------------------------------
    if (action === 'cancel-finance-reset') {
      state.showFinanceResetConfirm = false;
      renderLayout();
      return;
    }

    // -------------------------------
    // DELETE ALL TRANSACTIONS
    // -------------------------------
    if (action === 'confirm-finance-reset') {
      if (state.financeResetLoading) return;
      state.financeResetLoading = true;
      renderLayout();
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15_000);
      try {
        const response = await apiRequest('/api/transactions', {
          method: 'DELETE',
          signal: controller.signal,
        });

        state.financeData = [];
        state.financeDetail = null;
        state.showFinanceResetConfirm = false;
        state.tempFinanceType = null;
        state.financeView = 'dashboard';

        showToast(
          `${response.deletedCount || 0} transactions deleted`
        );

        renderLayout();

      } catch (error) {
        console.error('Reset transactions error:', error);
        showToast(error.name === 'AbortError'
          ? 'Reset timed out. Check your connection and retry.'
          : error.message || 'Unable to reset transactions');
      } finally {
        clearTimeout(timeout);
        state.financeResetLoading = false;
        renderLayout();
      }

      return;
    }

    // -------------------------------
    // OPEN TRANSACTION DETAIL
    // -------------------------------
    if (action === 'show-transaction-detail') {
      const id = button.dataset.id;

      const transaction = state.financeData.find(
        (item) =>
          String(item._id || item.id) === String(id)
      );

      if (!transaction) return;

      state.financeDetail = transaction;
      renderLayout();
      return;
    }

    // -------------------------------
    // CLOSE DETAIL
    // -------------------------------
    if (action === 'close-transaction-detail') {
      state.financeDetail = null;
      renderLayout();
      return;
    }

    // -------------------------------
    // DELETE ONE TRANSACTION
    // -------------------------------
   // -------------------------------
// DELETE ONE TRANSACTION
// -------------------------------
// -------------------------------
// DELETE ONE TRANSACTION
// -------------------------------
if (action === 'delete-finance-transaction') {
  const id = button.dataset.id;

  if (!id) {
    showToast('Transaction ID is missing');
    return;
  }

  // Prevent multiple taps
  if (button.dataset.deleting === 'true') {
    return;
  }

  const index = state.financeData.findIndex(
    (item) => String(item._id || item.id) === String(id)
  );

  if (index === -1) {
    showToast('Transaction not found');
    return;
  }

  const deletedTransaction = state.financeData[index];

  // Lock button immediately
  button.dataset.deleting = 'true';
  button.disabled = true;

  // --------------------------------
  // REMOVE FROM UI IMMEDIATELY
  // --------------------------------
  state.financeData.splice(index, 1);
  state.financeDetail = null;

  renderLayout();

  // --------------------------------
  // DELETE FROM MONGODB
  // --------------------------------
  try {
    await apiRequest(`/api/transactions/${id}`, {
      method: 'DELETE'
    });

    showToast('Transaction deleted successfully');

  } catch (error) {
    console.error('Delete transaction error:', error);

    // --------------------------------
    // RESTORE IF SERVER DELETE FAILED
    // --------------------------------
    state.financeData.splice(index, 0, deletedTransaction);

    state.financeDetail = deletedTransaction;

    renderLayout();

    showToast(
      error.message || 'Unable to delete transaction'
    );
  }

  return;
}

    // -------------------------------
    // SAVE TRANSACTION
    // -------------------------------
    if (action === 'save-finance-transaction') {
      if (button.dataset.submitting === 'true') return;

      button.dataset.submitting = 'true';
      button.textContent = 'Saving...';

      const amount = document.getElementById('finance-amount')?.value;
      const category = document.getElementById('finance-category')?.value;
      const date = document.getElementById('finance-date')?.value;
      const note = document.getElementById('finance-note')?.value;
      
      // 👈 1. ADD THIS LINE to grab the payment method from your form
      const paymentMethod = document.getElementById('finance-payment-method')?.value || 'Cash';

      const type = button.dataset.type || state.tempFinanceType || 'expense';

      if (!amount || Number(amount) <= 0) {
        showToast('Please enter a valid amount.');

        button.dataset.submitting = 'false';
        button.textContent = 'Save Transaction';
        return;
      }

      try {
        const saved = await apiRequest('/api/transactions', {
          method: 'POST',
          body: JSON.stringify({ amount: Number(amount), category: category || 'Other', date: date || new Date().toISOString(), note: note || '', type, paymentMethod })
        });
        if (saved?.transaction) state.financeData = [saved.transaction, ...(state.financeData || []).filter((row) => String(row.id || row._id) !== String(saved.transaction.id || saved.transaction._id))];
        state.financeView = 'dashboard';
        state.tempFinanceType = null;
        renderLayout();
        showToast('Transaction saved successfully');

      } catch (error) {
        console.error(error);

        showToast(
          error.message || 'Unable to save transaction'
        );

        button.dataset.submitting = 'false';
        button.textContent = 'Save Transaction';
      }

      return;
    }
  });
}

// Weather actions are delegated at document level so they continue working after re-renders.
document.addEventListener('click', (event) => {
  const button = event.target.closest('[data-action="open-weather"], [data-action="weather-back"], [data-action="weather-refresh"], [data-action="view-today-events"]');
  if (!button) return;
  const action = button.dataset.action;
  if (action === 'open-weather') {
    state.view = 'weather';
    state.entryModalOpen = false;
    state.entryDraft = null;
    renderLayout();
    void loadWeatherForCurrentLocation();
  } else if (action === 'weather-back') {
    state.view = 'home';
    renderLayout();
  } else if (action === 'weather-refresh') {
    void loadWeatherForCurrentLocation();
  } else if (action === 'view-today-events') {
    state.selectedDate = formatDateKey(new Date());
    state.currentMonth = new Date().getMonth();
    state.currentYear = new Date().getFullYear();
    state.view = 'calendar';
    renderLayout();
  }
});

document.addEventListener('submit', (event) => {
  const form = event.target.closest('[data-weather-search-form]');
  if (!form) return;
  event.preventDefault();
  const city = String(new FormData(form).get('city') || '').trim();
  if (city.length >= 2) void loadWeatherForCurrentLocation(city);
});

async function initializeApp() {
  // Apply the theme and bind long-lived listeners before any native plugin or
  // secure-storage waits. index.html keeps a lightweight boot placeholder
  // visible until the first authenticated render replaces it.
  applyTheme(getStoredTheme());
  bindSystemThemeUpdates();
  bindBottomNav();
  bindGlobalListeners();
  bindFinanceListeners();
  window.addEventListener('daysync:native-alarm-triggered', () => renderLayout());
  window.addEventListener('daysync:native-alarm-stopped', () => renderLayout());
  window.addEventListener('daysync:permissions-updated', () => { if (state.view === 'settings') renderLayout(); });

  // Begin SQLite initialization immediately, but do not hold the first screen
  // behind native database startup. Secure token retrieval is the only required
  // prerequisite for showing the signed-in app shell.
  const databasePromise = initializeLocalDatabase();
  let token;
  try {
    token = await getAuthToken();
  } catch (tokenError) {
    void databasePromise.catch(() => {});
    throw tokenError;
  }
  state.authenticated = Boolean(token);
  if (!token) {
    void databasePromise.catch(() => {});
    window.location.href = getLoginPath();
    return;
  }

  state.authenticated = true;
  window.SAHRA_APP_READY = true;
  renderLayout();
  restorePersistedFocusTimer();
  window.SAHRA_FOCUS_TIMER_READY = true;
  processPendingFocusAlarmAction();
  void daysyncRestoreNativeAlarmOccurrence().then(() => renderLayout()).catch((error) => {
    console.warn('Active alarm occurrence could not be restored:', error);
    try { localStorage.removeItem('daysyncPendingAlarmOpen'); } catch (_) {}
  });
  void daysyncRestoreNativeFocusOccurrence().then(() => renderLayout()).catch((error) => {
    console.warn('Active Focus Timer alert could not be restored:', error);
  });

  // Give the first screen a short SQLite startup budget. If the DB is slower,
  // load online dashboard data without waiting, then reconcile offline changes
  // when the database becomes available.
  const databaseStartupBudgetMs = 500;
  let databaseTimer = null;
  const databaseOutcome = await Promise.race([
    databasePromise.then(() => 'ready').catch((error) => ({ error })),
    new Promise((resolve) => {
      databaseTimer = window.setTimeout(() => resolve('timeout'), databaseStartupBudgetMs);
    }),
  ]);
  if (databaseTimer !== null) window.clearTimeout(databaseTimer);

  if (databaseOutcome === 'ready') {
    state.localDatabaseReady = true;
    await loadDashboardData({ loadFinanceInBackground: true });
  } else {
    state.localDatabaseReady = false;
    if (databaseOutcome === 'timeout') {
      console.warn('Local database is taking longer than expected; opening DaySync in online mode first.');
      await loadDashboardData({ skipLocalSync: true });
      void databasePromise.then(() => {
        state.localDatabaseReady = true;
        return loadDashboardData({ loadFinanceInBackground: true });
      }).catch((databaseError) => {
        console.warn('Offline storage is unavailable; online DaySync remains usable:', databaseError.message);
      });
    } else {
      console.warn('Local database could not be initialized; continuing in online mode:', databaseOutcome.error?.message || databaseOutcome.error);
      await loadDashboardData({ skipLocalSync: true });
    }
  }
  if (window.SAHRA_NOTIFICATIONS?.isNative?.()) {
    void window.SAHRA_NOTIFICATIONS.permissionStatus().then(() => {
      if (state.view === 'settings') renderLayout();
    }).catch((error) => console.warn('Notification permission status unavailable:', error.message));
  }
  if (window.Capacitor?.getPlatform?.() === 'android') {
    void daysyncSyncAndroidAlarms().catch((error) => {
      console.warn('Native alarms could not be synchronized:', error);
    });
    window.addEventListener('daysync:resume', () => {
      void daysyncRestoreNativeAlarmOccurrence().then(() => renderLayout()).catch((error) => {
        console.warn('Active alarm occurrence could not be restored after resume:', error);
      });
      void daysyncSyncAndroidAlarms().catch((error) => {
        console.warn('Native alarms could not be synchronized after resume:', error);
      });
    });
  }

  // OTA readiness is not part of the interactive startup path.
  if (window.Capacitor?.isNativePlatform()) {
    void import('./scripts/mobile-ota.js')
      .then(({ markSahraOtaReady }) => markSahraOtaReady())
      .catch((error) => console.warn('Sahra OTA readiness could not be updated:', error.message));
  }
}

initializeApp().catch((error) => {
  console.error('App initialization failed:', error);
  showToast(error.message || 'Unable to initialize DaySync.');
  renderLayout();
});


// DaySync Alarm Clock: independent saved alarms with native local-notification scheduling.
function daysyncAlarmNextDate(time) {
  const [hours, minutes] = String(time || '07:00').split(':').map(Number);
  const date = new Date();
  date.setHours(hours || 0, minutes || 0, 0, 0);
  if (date.getTime() <= Date.now()) date.setDate(date.getDate() + 1);
  return date;
}
// Capacitor notification IDs must fit signed 32-bit integers. A stable per-alarm
// ID lets delete cancel exactly the notification that was scheduled.
function daysyncAlarmNotificationId(alarm) {
  return Number(alarm.notificationId) || (Number(alarm.id) % 2000000000) + 100000;
}
function daysyncLegacyAlarmNotificationIds(alarm) {
  const first = daysyncAlarmNotificationId(alarm);
  const legacy = alarm.daily
    ? Array.from({ length: 14 }, (_, index) => Number(alarm.id) + index)
    : [];
  return [...new Set([first, ...legacy].filter((id) =>
    Number.isInteger(Number(id)) && Number(id) > 0 && Number(id) <= 2147483647))];
}
async function daysyncCancelLegacyAlarmNotifications(alarms) {
  const ids = [...new Set(alarms.flatMap(daysyncLegacyAlarmNotificationIds))];
  if (!ids.length || !window.Capacitor?.Plugins?.LocalNotifications) return;
  await window.Capacitor.Plugins.LocalNotifications.cancel({
    notifications: ids.map((id) => ({ id: Number(id) })),
  });
}
async function daysyncSyncAndroidAlarms() {
  if (window.Capacitor?.getPlatform?.() !== 'android') return false;
  const plugin = window.Capacitor.Plugins?.DaySyncAlarm;
  if (!plugin) throw new Error('The native DaySync alarm service is unavailable. Update the installed app.');
  await window.SAHRA_NOTIFICATIONS?.ready;
  const alarms = (state.alarmItems || []).map((alarm) => ({
    id: String(alarm.id),
    time: alarm.time,
    label: alarm.label || 'Alarm',
    daily: Boolean(alarm.daily),
  }));
  const result = await plugin.syncAlarms({ alarms });
  if (result?.needsExactAlarmAccess) return false;
  await daysyncCancelLegacyAlarmNotifications(state.alarmItems || []);
  return true;
}
async function daysyncRestoreNativeAlarmOccurrence() {
  if (window.Capacitor?.getPlatform?.() !== 'android') return;
  const plugin = window.Capacitor.Plugins?.DaySyncAlarm;
  if (!plugin) throw new Error('The native DaySync alarm service is unavailable. Update the installed app.');
  const result = await plugin.getActiveAlarm();
  if (result?.alarm?.occurrenceId) {
    localStorage.setItem('daysyncPendingAlarmOpen', JSON.stringify({
      id: String(result.alarm.id),
      occurrenceId: String(result.alarm.occurrenceId),
      time: result.alarm.time || '',
      label: result.alarm.label || 'DaySync Alarm',
    }));
  } else {
    let pending = null;
    try { pending = JSON.parse(localStorage.getItem('daysyncPendingAlarmOpen') || 'null'); } catch (_) {}
    if (!pending?.notificationId) localStorage.removeItem('daysyncPendingAlarmOpen');
  }
}
function daysyncRestoreNativeFocusOccurrence() {
  if (window.Capacitor?.getPlatform?.() !== 'android') return Promise.resolve();
  if (nativeFocusRestorePromise) return nativeFocusRestorePromise;
  nativeFocusRestorePromise = (async () => {
    const plugin = window.Capacitor.Plugins?.DaySyncAlarm;
    if (!plugin?.getActiveFocusTimer) {
      throw new Error('The native Focus Timer service is unavailable. Update the installed app.');
    }
    const result = await plugin.getActiveFocusTimer();
    const scheduledTimer = result?.scheduledTimer;
    if (scheduledTimer?.occurrenceId && Number(scheduledTimer.triggerAt) > 0) {
      applyNativeFocusTimerSchedule(scheduledTimer);
      return;
    }
    const timer = result?.timer;
    if (timer?.occurrenceId) {
      if (!applyNativeFocusCompletion(timer)) {
        await plugin.cancelFocusTimer({ occurrenceId: String(timer.occurrenceId) });
        return;
      }
    } else if (state.focusAlarmActive) {
      focusDismissAlarm({ nativeAlreadyStopped: true });
    }
  })();
  const restore = nativeFocusRestorePromise;
  return restore.finally(() => {
    if (nativeFocusRestorePromise === restore) nativeFocusRestorePromise = null;
  });
}
async function daysyncScheduleAlarm(alarm) {
  const native = window.SAHRA_NOTIFICATIONS;
  if (!native?.isNative?.()) return false;
  await native.ready;
  const permission = await native.permissionStatus();
  if (permission.display !== 'granted') {
    const requested = await native.requestPermission();
    if (requested?.display !== 'granted') throw new Error('Notifications are disabled. Enable them in device settings.');
  }
  const platform = window.Capacitor?.getPlatform?.() || 'web';
  if (platform === 'android') {
    const plugin = window.Capacitor.Plugins?.DaySyncAlarm;
    if (!plugin) throw new Error('The native DaySync alarm service is unavailable. Update the installed app.');
    const access = await plugin.hasExactAlarmAccess();
    if (!access.granted) {
      await plugin.openExactAlarmSettings();
      return false;
    }
    if (!await daysyncSyncAndroidAlarms()) return false;
    if (!access.fullScreenAllowed) {
      await plugin.openFullScreenIntentSettings();
      return 'full-screen-required';
    }
    return true;
  }
  const [hour, minute] = alarm.time.split(':').map(Number);
  const alarmSound = platform === 'ios' ? 'daysync_alarm.caf' : 'daysync_alarm.wav';
  const schedule = alarm.daily
    ? { on: { hour, minute }, repeats: true, allowWhileIdle: true }
    : { at: daysyncAlarmNextDate(alarm.time), allowWhileIdle: true };
  await window.Capacitor.Plugins.LocalNotifications.schedule({ notifications: [{
    id: daysyncAlarmNotificationId(alarm),
    title: alarm.label || 'DaySync Alarm',
    body: 'Your alarm is ringing.',
    schedule,
    channelId: platform === 'android' ? 'daysync-clock-alarm-v3' : undefined,
    sound: alarmSound,
    extra: { type: 'daysync-alarm', alarmId: String(alarm.id) },
  }] });
  return true;
}
function closeAlarmPicker(form) {
  const options = form?.querySelector('[data-alarm-options]');
  if (!options) return;
  options.hidden = true;
  options.querySelectorAll('[data-alarm-option-list]').forEach((list) => { list.hidden = true; });
  form.querySelectorAll('[data-action="alarm-picker-toggle"]').forEach((button) => {
    button.setAttribute('aria-expanded', 'false');
  });
}
document.addEventListener('click', (event) => {
  const form = document.querySelector('#daysync-alarm-form');
  if (!form) return;
  const toggle = event.target.closest?.('[data-action="alarm-picker-toggle"]');
  const option = event.target.closest?.('[data-action="alarm-picker-select"]');
  const options = form.querySelector('[data-alarm-options]');

  if (toggle && form.contains(toggle)) {
    const picker = toggle.dataset.picker;
    const isOpen = !options.hidden && options.dataset.openPicker === picker;
    closeAlarmPicker(form);
    if (!isOpen) {
      options.hidden = false;
      options.dataset.openPicker = picker;
      const optionList = options.querySelector(`[data-alarm-option-list="${picker}"]`);
      if (optionList) optionList.hidden = false;
      toggle.setAttribute('aria-expanded', 'true');
      window.requestAnimationFrame(() => {
        const panelBottom = options.getBoundingClientRect().bottom;
        const navigation = document.querySelector('.bottom-nav');
        const viewportHeight = window.visualViewport?.height || window.innerHeight;
        const navigationTop = navigation?.getBoundingClientRect().top;
        const safeBottom = navigationTop > 0 && navigationTop < viewportHeight
          ? navigationTop - 12
          : viewportHeight - 16;
        if (panelBottom > safeBottom) {
          const app = document.getElementById('app');
          app?.scrollBy({ top: panelBottom - safeBottom, behavior: 'smooth' });
        }
      });
    } else {
      delete options.dataset.openPicker;
    }
    return;
  }

  if (option && form.contains(option)) {
    const picker = option.dataset.picker;
    const name = picker === 'ampm' ? 'ampm' : picker === 'hour' ? 'hour12' : 'minute';
    const value = option.dataset.value;
    const input = form.querySelector(`[name="${name}"]`);
    const display = form.querySelector(`[data-action="alarm-picker-toggle"][data-picker="${picker}"]`);
    if (!input || !display || !value) return;
    input.value = value;
    display.textContent = picker === 'hour' ? value.padStart(2, '0') : value;
    display.setAttribute('aria-label', picker === 'ampm' ? `AM or PM, ${value}` : `Alarm ${picker}, ${display.textContent}`);
    options.querySelectorAll(`[data-alarm-option-list="${picker}"] .daysync-alarm-option`).forEach((button) => {
      const selected = button.dataset.value === value;
      button.classList.toggle('is-selected', selected);
      button.setAttribute('aria-pressed', String(selected));
    });
    closeAlarmPicker(form);
    delete options.dataset.openPicker;
    display.focus({ preventScroll: true });
    return;
  }

  if (!form.contains(event.target)) {
    closeAlarmPicker(form);
  } else if (options && !options.hidden && !options.contains(event.target)) {
    closeAlarmPicker(form);
    delete options.dataset.openPicker;
  }
});
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  const form = document.querySelector('#daysync-alarm-form');
  const options = form?.querySelector('[data-alarm-options]');
  if (form && options && !options.hidden) {
    closeAlarmPicker(form);
    delete options.dataset.openPicker;
    form.querySelector('[data-action="alarm-picker-toggle"][aria-expanded="true"]')?.focus({ preventScroll: true });
  }
});
document.addEventListener('submit', async (event) => {
  const form = event.target.closest?.('#daysync-alarm-form');
  if (!form) return;
  event.preventDefault();
  const data = new FormData(form);
  const hour12 = Number(data.get('hour12'));
  const minute = String(data.get('minute') || '00');
  const ampm = String(data.get('ampm') || 'AM');
  if (!(hour12 >= 1 && hour12 <= 12) || !/^[0-5]\d$/.test(minute) || !['AM','PM'].includes(ampm)) { showToast('Choose a valid alarm time.'); return; }
  const hour24 = (hour12 % 12) + (ampm === 'PM' ? 12 : 0);
  const time = `${String(hour24).padStart(2,'0')}:${minute}`;
  const alarm = { id: Date.now(), notificationId: Math.floor(Math.random() * 1900000000) + 100000, time, label: String(data.get('label') || 'Alarm').trim() || 'Alarm', daily: data.get('daily') === 'on' };
  state.alarmItems = [...(state.alarmItems || []), alarm];
  localStorage.setItem('daysyncAlarmItems', JSON.stringify(state.alarmItems));
  try {
    const scheduled = await daysyncScheduleAlarm(alarm);
    if (scheduled === 'full-screen-required') {
      showToast('Alarm scheduled. Allow DaySync full-screen alarms in Android settings for lock-screen controls.');
    } else if (scheduled) showToast('Alarm saved and scheduled.');
    else if (window.Capacitor?.getPlatform?.() === 'android') {
      showToast('Alarm saved. Allow Alarms & reminders, then return to DaySync to schedule it.');
    } else showToast('Alarm saved. Background alerts require the installed mobile app.');
  }
  catch (error) { console.warn('Alarm notification scheduling failed:', error); showToast(error.message || 'Alarm saved, but notification scheduling failed. Check permissions.'); }
  renderLayout();
});
document.addEventListener('click', async (event) => {
  const dismissAlarm = event.target.closest?.('[data-action="alarm-dismiss"]');
  const snoozeAlarm = event.target.closest?.('[data-action="alarm-snooze"]');
  if (dismissAlarm || snoozeAlarm) {
    let pending = null;
    try { pending = JSON.parse(localStorage.getItem('daysyncPendingAlarmOpen') || 'null'); } catch (_) {}
    const alarmPlugin = window.Capacitor?.getPlatform?.() === 'android'
      ? window.Capacitor.Plugins?.DaySyncAlarm
      : null;
    if (alarmPlugin && pending?.id) {
      try {
        if (snoozeAlarm) {
          await alarmPlugin.snoozeAlarm({
            id: Number(pending.id),
            occurrenceId: String(pending.occurrenceId || ''),
          });
        } else {
          await alarmPlugin.stopAlarm({
            id: Number(pending.id),
            occurrenceId: String(pending.occurrenceId || ''),
          });
        }
      } catch (error) {
        console.warn('Could not control the native DaySync alarm:', error);
        showToast(error.message || 'Could not stop the alarm.');
        return;
      }
    }
    if (pending?.notificationId && window.Capacitor?.Plugins?.LocalNotifications) {
      try { await window.Capacitor.Plugins.LocalNotifications.cancel({ notifications: [{ id: Number(pending.notificationId) }] }); } catch (error) { console.warn('Could not dismiss alarm notification', error); }
    }
    if (snoozeAlarm && !alarmPlugin && window.Capacitor?.Plugins?.LocalNotifications) {
      try {
        const platform = window.Capacitor?.getPlatform?.() || 'web';
        await window.Capacitor.Plugins.LocalNotifications.schedule({ notifications: [{
          id: Math.floor(Math.random() * 1900000000) + 100000,
          title: pending?.label || 'DaySync Alarm',
          body: 'Your one-minute snoozed alarm is ringing.',
          schedule: { at: new Date(Date.now() + 60 * 1000), allowWhileIdle: true },
          sound: platform === 'ios' ? 'daysync_alarm.caf' : 'daysync_alarm.wav',
          channelId: platform === 'android' ? 'daysync-clock-alarm-v3' : undefined,
          extra: { type: 'daysync-alarm', alarmId: String(pending?.id || '') }
        }] });
      } catch (error) { console.warn('Could not snooze alarm', error); showToast('Could not schedule snooze. Check notification permissions.'); }
    }
    try { localStorage.removeItem('daysyncPendingAlarmOpen'); } catch (_) {}
    renderLayout();
    return;
  }
  const back = event.target.closest?.('[data-action="alarm-back"]');
  if (back) { state.view = 'menu'; renderLayout(); return; }
  const remove = event.target.closest?.('[data-action="alarm-delete"]');
  if (!remove) return;
  const id = String(remove.dataset.alarmId || '');
  const alarm = (state.alarmItems || []).find((item) => String(item.id) === id);
  if (!alarm) return;
  if (window.SAHRA_NOTIFICATIONS?.isNative?.()) {
    if (window.Capacitor?.getPlatform?.() === 'android') {
      try { await window.Capacitor.Plugins.DaySyncAlarm.cancelAlarm({ id }); }
      catch (error) {
        console.warn('Could not cancel the native alarm:', error);
        showToast(error.message || 'Could not cancel the alarm.');
        return;
      }
    }
    const ids = daysyncLegacyAlarmNotificationIds(alarm).map((notificationId) => ({ id: notificationId }));
    try { await window.Capacitor.Plugins.LocalNotifications.cancel({ notifications: ids }); } catch (error) { console.warn('Could not cancel alarm notifications:', error); }
  }
  state.alarmItems = (state.alarmItems || []).filter((item) => String(item.id) !== id);
  localStorage.setItem('daysyncAlarmItems', JSON.stringify(state.alarmItems));
  renderLayout();
});
