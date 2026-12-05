'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  answerFeatureQuestion,
  answerSmallTalk,
  answerWithLocalIntelligence,
} = require('../backend/services/sahra-local-intelligence');

test('responds naturally to greetings, thanks, and everyday conversation', () => {
  assert.match(answerSmallTalk('How are you today? Sahra').message, /thanks for asking/i);
  assert.match(answerSmallTalk('Thank you!').message, /welcome/i);
  assert.equal(answerSmallTalk('Good evening').message, "Hi! I'm Sahra. How can I help you today?");
});

test('explains DaySync features with local project-grounded knowledge', () => {
  const examples = [
    ['How do I manage my to-dos?', 'Tasks page'],
    ['What is the calendar for?', 'dated tasks and events'],
    ['How do goals work?', 'Goal & Achievements'],
    ['What about habit streaks?', 'habit logs'],
    ['Can you tell me about mood tracking?', 'does not diagnose'],
    ['How do I track expenses and subscriptions?', 'not bank balances'],
    ['What do reminders do?', 'device permissions'],
    ['Can you set an alarm?', 'does not create or change alarms'],
    ['How does the Pomodoro timer work?', 'Focus Timer'],
    ['What is the personal vault?', 'do not assume an entry is encrypted'],
    ['Where are my progress statistics?', 'saved activity'],
    ['How do I change settings?', 'theme, time zone'],
    ['How does password recovery work?', 'passwords'],
    ['Does DaySync sync offline?', 'account-scoped device cache'],
    ['How do I restore a backup?', 'adds records as new entries'],
    ['What can Android do?', 'Capacitor'],
    ['Can Sahra tell the weather?', 'recent weather reading'],
  ];

  for (const [question, expected] of examples) {
    const response = answerFeatureQuestion(question);
    assert.ok(response, `Expected a local answer for: ${question}`);
    assert.match(response.message, new RegExp(expected, 'i'), question);
  }
});

test('uses recent conversation topic for a relevant follow-up', () => {
  const answer = answerFeatureQuestion('How does that work?', [
    { role: 'user', text: 'Tell me about goals.' },
    { role: 'assistant', text: 'Goal & Achievements contains your targets.' },
  ]);
  assert.match(answer.message, /Goal & Achievements/);
});

test('does not replace personal record questions with feature descriptions', () => {
  assert.equal(answerFeatureQuestion('How many tasks do I have?'), null);
  assert.equal(answerFeatureQuestion('List my upcoming events.'), null);
  assert.equal(answerFeatureQuestion('Could you create a task to call Alex?'), null);
  assert.equal(answerFeatureQuestion('Can you mark my task complete?'), null);
  assert.equal(answerFeatureQuestion('Delete the task called draft.'), null);
});

test('leaves personal-data questions and supported action requests for their existing handlers', async () => {
  const personalQuestion = await answerWithLocalIntelligence({
    userId: 'account-1',
    message: 'How many tasks do I have?',
    models: {},
  });
  assert.equal(personalQuestion, null);

  const actionRequest = await answerWithLocalIntelligence({
    userId: 'account-1',
    message: 'Could you create a task to call Alex?',
    models: {},
  });
  assert.equal(actionRequest, null);
});

test('builds personal summaries only from the authenticated account records', async () => {
  const ownerId = 'signed-in-account';
  const calls = [];
  const rows = {
    Task: [{ completed: true, status: 'Completed' }, { completed: false, status: 'Pending' }],
    Event: [],
    Goal: [],
    Habit: [],
    HabitLog: [],
    Transaction: [{ type: 'income', amount: 75 }],
    FocusSession: [],
    Mood: [],
  };
  const models = Object.fromEntries(Object.entries(rows).map(([name, records]) => [name, {
    find(filter) {
      calls.push({ model: name, filter });
      return {
        select: async () => records,
        sort() { return this; },
        limit() { return this; },
      };
    },
  }]));

  const answer = await answerWithLocalIntelligence({
    userId: ownerId,
    message: 'Give me a summary',
    models,
  });

  assert.equal(calls.length, Object.keys(rows).length);
  assert.ok(calls.every(({ filter }) => filter.userId === ownerId));
  assert.match(answer.message, /1\/2 tasks completed/);
  assert.match(answer.message, /income ₹75/);
});

test('admits when local knowledge cannot answer a general question', async () => {
  const response = await answerWithLocalIntelligence({
    userId: 'account-1',
    message: 'What is photosynthesis?',
    models: {},
  });
  assert.match(response.message, /don’t have reliable local information/i);
  assert.equal(response.action, 'respond');
});
