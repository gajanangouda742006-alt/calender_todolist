import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { renderAssistantPage } from '../pages/assistant.js';
import { getEntryModalTitle } from '../pages/notepad.js';
import { renderCalendarDetailModal, renderCalendarPage } from '../pages/calendar.js';

const defaultGreeting = "Hi! I'm Sahra. How can I help you today?";

test('always renders the exact Sahra greeting first', () => {
  const html = renderAssistantPage({
    assistantMessages: [],
    assistantInitialGreetingHidden: true,
  });

  assert.match(html, /<div class="assistant-chat">[\s\S]*Hi! I&#039;m Sahra\. How can I help you today\?/);
  assert.equal((html.match(/Hi! I&#039;m Sahra\. How can I help you today\?/g) || []).length, 1);
});

test('keeps one greeting before existing conversation messages', () => {
  const html = renderAssistantPage({
    assistantMessages: [
      { role: 'user', text: 'Show my next event.' },
      { role: 'assistant', text: defaultGreeting },
      { role: 'assistant', text: defaultGreeting },
      { role: 'assistant', text: 'Your next event is tomorrow.' },
    ],
  });
  const greeting = 'Hi! I&#039;m Sahra. How can I help you today?';
  assert.equal((html.match(new RegExp(greeting, 'g')) || []).length, 1);
  assert.ok(html.indexOf(greeting) < html.indexOf('Show my next event.'));
  assert.match(html, /Your next event is tomorrow\./);
});

test('renders real user and assistant messages normally', () => {
  const html = renderAssistantPage({
    assistantMessages: [
      { role: 'user', text: 'Show my next event.' },
      { role: 'assistant', text: 'Your next event is tomorrow.' },
    ],
  });

  assert.match(html, /Show my next event\./);
  assert.match(html, /Your next event is tomorrow\./);
});

test('keeps the greeting below the Assistant header without changing other pages', async () => {
  const source = await readFile(new URL('../style.css', import.meta.url), 'utf8');
  assert.match(source, /@media\s*\(max-width:\s*1024px\)\s*\{\s*#app > \.assistant-screen > \.assistant-chat\s*\{\s*padding-top:\s*16px\s*!important;/);
});

test('Clear Chat restores the default greeting without sending it as a user message', async () => {
  const source = await readFile(new URL('../app.js', import.meta.url), 'utf8');
  assert.match(source, /clearAssistantButton[\s\S]*?state\.assistantMessages\s*=\s*\[\s*\{\s*role:\s*'assistant',\s*text:\s*"Hi! I'm Sahra\. How can I help you today\?"\s*\}/);
  assert.match(source, /JSON\.stringify\(\{\s*message,\s*requestId,\s*conversationHistory\s*\}\)/);
});

test('Focus Timer uses the native Android completion service and a one-second UI ticker', async () => {
  const [app, mobileEntry] = await Promise.all([
    readFile(new URL('../app.js', import.meta.url), 'utf8'),
    readFile(new URL('../scripts/mobile-entry.js', import.meta.url), 'utf8'),
  ]);
  assert.match(app, /FOCUS_ALERT_DURATION_MS\s*=\s*20_000/);
  assert.match(app, /setInterval\(focusTick,\s*1000\)/);
  assert.match(app, /plugin\.scheduleFocusTimer/);
  assert.match(app, /plugin\.triggerFocusTimer/);
  assert.match(mobileEntry, /daysync:native-focus-triggered/);
});

test('Reset Options no longer includes the removed subtitle', async () => {
  const source = await readFile(new URL('../app.js', import.meta.url), 'utf8');
  assert.equal(source.includes('Choose which sections of saved information to remove.'), false);
});

test('entry form titles distinguish new and existing events', () => {
  assert.equal(getEntryModalTitle({ type: 'note' }), 'Add Note');
  assert.equal(getEntryModalTitle({ type: 'asset', id: 'existing-note-id' }), 'Edit Notepad');
  assert.equal(getEntryModalTitle({ type: 'event' }), 'Add Event');
  assert.equal(getEntryModalTitle({ type: 'event', id: 'existing-event-id' }), 'Edit Event');
});

test('event details keeps edit, delete, and close actions in the popup footer', () => {
  const html = renderCalendarDetailModal({
    calendarDetail: {
      type: 'event',
      item: {
        id: 'existing-event-id',
        title: 'Planning session',
        date: '2026-12-07',
        startTime: '09:00',
        endTime: '10:00',
        category: 'Work',
        description: 'Weekly planning',
      },
    },
  });

  const footer = html.slice(html.indexOf('calendar-detail-footer'));
  assert.match(footer, /Edit Event[\s\S]*Delete Event[\s\S]*Close/);
  assert.match(footer, /data-action="edit-calendar-event"/);
  assert.match(footer, /data-action="delete-calendar-event"/);
});

test('calendar selected-day rows show only names and open details without row delete actions', () => {
  const html = renderCalendarPage({
    currentMonth: 11,
    currentYear: 2026,
    selectedDate: '2026-12-07',
    moodPickerOpen: false,
    data: {
      moods: [],
      events: [{
        id: 'event-1',
        title: 'Planning session',
        date: '2026-12-07',
        startTime: '09:00',
        category: 'General',
        description: 'Private event details',
      }],
      tasks: [{
        id: 'task-1',
        title: 'Prepare notes',
        date: '2026-12-07',
        status: 'Completed',
        category: 'General',
        priority: 'High',
      }],
    },
  });
  const eventRows = html.slice(html.indexOf('<!-- EVENTS -->'), html.indexOf('<!-- TASKS -->'));
  const taskRows = html.slice(html.indexOf('<!-- TASKS -->'), html.indexOf('<!-- DETAIL POPUP -->'));

  assert.match(eventRows, /Planning session/);
  assert.match(eventRows, /data-action="show-calendar-event"/);
  assert.match(eventRows, /class="calendar-list-count">1/);
  assert.doesNotMatch(eventRows, /09:00|General|Private event details|calendar-delete-btn|delete-calendar-event/);
  assert.match(taskRows, /Prepare notes/);
  assert.match(taskRows, /data-action="show-calendar-task"/);
  assert.match(taskRows, /class="calendar-list-count">1/);
  assert.doesNotMatch(taskRows, /Completed|General|High|calendar-delete-btn|delete-calendar-task/);
});

test('mobile calendar details are centered with internal scrolling', async () => {
  const source = await readFile(new URL('../style.css', import.meta.url), 'utf8');
  assert.match(source, /@media\s*\(max-width:\s*500px\)\s*\{[\s\S]*?\.calendar-detail-backdrop\s*\{[^}]*min-height:\s*100vh;[^}]*min-height:\s*100dvh;[^}]*align-items:\s*center;[^}]*justify-content:\s*center;/);
  assert.match(source, /\.calendar-detail-body\s*\{[^}]*overflow-y:\s*auto;/);
});

test('alarm time selection uses custom in-flow options and preserves submitted field names', async () => {
  const source = await readFile(new URL('../app.js', import.meta.url), 'utf8');
  const renderer = source.slice(source.indexOf('function renderAlarmClockPage()'), source.indexOf('function renderAlarmRingingOverlay()'));
  assert.match(renderer, /name="hour12" value="7"/);
  assert.match(renderer, /name="minute" value="00"/);
  assert.match(renderer, /name="ampm" value="AM"/);
  assert.match(renderer, /data-alarm-option-list="minute"/);
  assert.doesNotMatch(renderer, /<select\b/);
  assert.match(source, /data-action="alarm-picker-select"[\s\S]*?input\.value = value/);
  assert.match(source, /const hour12 = Number\(data\.get\('hour12'\)\)/);
});

test('dashboard event row uses a name-only detail button and a separate edit action', async () => {
  const app = await readFile(new URL('../app.js', import.meta.url), 'utf8');
  assert.match(app, /daily-event-row"><button class="daily-event-title"[^`]*show-dashboard-event/);
  assert.match(app, /data-action="edit-dashboard-event"/);
  assert.match(app, /api\/events\/\$\{encodeURIComponent\(draft\.id\)\}[\s\S]*?method: 'PUT'/);
});
