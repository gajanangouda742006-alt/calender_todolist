import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { renderAssistantPage } from '../pages/assistant.js';
import { getEntryModalTitle } from '../pages/notepad.js';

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

test('Notepad create and edit titles are distinct without changing event title', () => {
  assert.equal(getEntryModalTitle({ type: 'note' }), 'Add Note');
  assert.equal(getEntryModalTitle({ type: 'asset', id: 'existing-note-id' }), 'Edit Notepad');
  assert.equal(getEntryModalTitle({ type: 'event' }), 'Add Event');
});
