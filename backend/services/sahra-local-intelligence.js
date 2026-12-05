'use strict';

// Deterministic, account-scoped Sahra intelligence. No external model/API is used.
const money = (value) => `₹${Number(value || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const doneTask = (task) => task.completed === true || /^completed$/i.test(String(task.status || ''));
const dateKey = (date, timeZone) => new Intl.DateTimeFormat('en-CA', {
  timeZone, year: 'numeric', month: '2-digit', day: '2-digit'
}).format(date);
const startOfWeek = (key) => {
  const d = new Date(`${key}T12:00:00`);
  const day = (d.getDay() + 6) % 7;
  d.setDate(d.getDate() - day);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const endOfWeek = (key) => {
  const d = new Date(`${startOfWeek(key)}T12:00:00`);
  d.setDate(d.getDate() + 6);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const APP_KNOWLEDGE = [
  {
    id: 'daysync',
    patterns: [/\b(daysync|this app|the app|planner)\b/],
    answer: 'DaySync is a personal planner for keeping tasks, calendar events, goals, habits, moods, finances, notes, focus sessions, and reminders together. Home shows a daily overview; use the Menu to open Tasks, Goal & Achievements, Notepad (Vault), Expense Tracker, Focus Timer, Progress & Stats, and Settings. Sahra can answer from your signed-in records and handle only its listed supported actions.',
  },
  {
    id: 'tasks',
    patterns: [/\b(tasks?|to-?dos?|checklist|work items?)\b/],
    answer: 'Tasks are dated to-dos with a title, optional description, time, and priority. The Tasks page lets you create, edit, complete, and delete them; Home also shows today’s tasks. Sahra can create a task from a clear request, while other changes use the app’s controls and confirmation flow.',
  },
  {
    id: 'calendar',
    patterns: [/\b(calendar|events?|appointments?|meetings?)\b/],
    answer: 'Calendar displays dated tasks and events. Events can include optional start/end times, location, category, and reminders. Open Calendar from the Home calendar area to browse dates and manage events. Sahra can create an event when it has a title, date, and start time, and checks for time conflicts before saving.',
  },
  {
    id: 'goals',
    patterns: [/\b(goals?|achievements?|targets?)\b/],
    answer: 'Goal & Achievements lets you set targets, record progress, and view goal logs and earned achievement information. Open it from Menu. Sahra can report the goals and progress saved to your account, but does not award achievements or change goals through chat.',
  },
  {
    id: 'habits',
    patterns: [/\b(habits?|routines?|streaks?|habit tracking)\b/],
    answer: 'Habits are recurring routines. The Habits page stores the routines and their frequency/goal; daily check-ins are saved separately as habit logs. Sahra can summarize recorded check-ins, but a missed or unrecorded check-in is not inferred.',
  },
  {
    id: 'mood',
    patterns: [/\b(moods?|mood tracking|feelings?|energy check)\b/],
    answer: 'Mood tracking lets you save a mood check-in, with an optional energy rating and note. Sahra can report the mood entries you have saved; it does not diagnose health conditions or infer how you feel.',
  },
  {
    id: 'finance',
    patterns: [/\b(finance|expenses?|spending|transactions?|income|budget|budgets|subscriptions?)\b/],
    answer: 'Expense Tracker records income and expenses, and includes transactions, subscriptions, budgets, and finance summaries. The figures Sahra reports come from transactions saved in DaySync; they are not bank balances or live account data. Open Expense Tracker from Menu.',
  },
  {
    id: 'reminders',
    patterns: [/\b(reminders?|notifications?)\b/],
    answer: 'DaySync stores reminders and can notify you about supported task/event reminders. Notification delivery depends on the app/device permissions and Android settings. Sahra can read saved reminders, but does not claim a notification was delivered unless the app confirms it.',
  },
  {
    id: 'alarm',
    patterns: [/\b(alarms?|alarm clock|wake[- ]?up alarm)\b/],
    answer: 'Alarm Clock is a device-side DaySync feature for scheduled alarms. On Android, exact alarm and notification behavior depends on the required device permissions/settings. Manage alarms in the Alarm Clock page; Sahra chat does not create or change alarms.',
  },
  {
    id: 'focus',
    patterns: [/\b(focus|pomodoro|timer|deep work|study session)\b/],
    answer: 'Focus Timer runs a timed work session and records session history/statistics. On Android, DaySync uses its native completion alarm when available. Open Focus Timer from Menu; Sahra can summarize saved focus sessions but does not start or alter a timer through chat.',
  },
  {
    id: 'notes',
    patterns: [/\b(notes?|notepad|vault|personal vault)\b/],
    answer: 'Notepad (Vault) is where DaySync keeps saved notes and vault entries. Open it from Menu to create or edit an entry. Sahra can save a note when you explicitly ask, and can report saved notes; do not assume an entry is encrypted or use the feature as a password manager unless the app documents that protection.',
  },
  {
    id: 'progress',
    patterns: [/\b(progress|analytics|statistics|stats|productivity report)\b/],
    answer: 'Progress & Stats summarizes activity recorded in DaySync, such as tasks and other saved activity over the selected period. Sahra’s summaries are calculated from your account records; they can omit anything you did not log and should not be read as a judgment of your productivity.',
  },
  {
    id: 'profile',
    patterns: [/\b(profile|settings|preferences|theme|time zone|timezone)\b/],
    answer: 'Settings contains account/device preferences such as theme, time zone, notification permissions, and privacy options. Profile details are managed from the profile controls. Open Settings from Menu; the exact options depend on your device and account.',
  },
  {
    id: 'authentication',
    patterns: [/\b(authentication|auth|sign in|sign-in|login|log in|password recovery|forgot password|password reset)\b/],
    answer: 'DaySync uses account sign-in. Registration and password recovery are handled by the account screens; a password reset requires the project’s configured recovery flow. Sahra cannot view or reveal passwords, reset tokens, or credentials.',
  },
  {
    id: 'offline',
    patterns: [/\b(offline|sync|synchroni[sz]ation|synchroni[sz]e|local storage|local data|sqlite|cache)\b/],
    answer: 'DaySync stores server records in the authenticated backend and keeps an account-scoped device cache for supported records: native Android uses SQLite, while the browser uses localStorage. Supported edits made offline are queued and replayed when connectivity returns; the server validates them, so a rejected change may need attention. Sahra chat requires a connection and does not answer from the offline cache.',
  },
  {
    id: 'backup',
    patterns: [/\b(backups?|backup|restore|export|import)\b/],
    answer: 'DaySync provides account-authenticated backup export and restore. Restore adds records as new entries rather than replacing existing ones, so review a backup before restoring to avoid duplicates. Sahra cannot perform backup or restore in chat.',
  },
  {
    id: 'android',
    patterns: [/\b(android|mobile app|capacitor|device permissions?|safe area)\b/],
    answer: 'The Android app wraps DaySync with Capacitor and uses device features for supported alarms, notifications, speech input, and native focus completion. Access depends on Android permissions and settings. Sahra cannot change system permissions for you.',
  },
  {
    id: 'weather',
    patterns: [/\b(weather|forecast|temperature|rain)\b/],
    answer: 'DaySync Weather can show local conditions after location is allowed or a city is selected. Sahra uses only a recent weather reading already available in the app; if it is missing or stale, refresh Weather rather than relying on a guess.',
  },
  {
    id: 'assistant',
    patterns: [/\b(sahra|assistant|chatbot|what can you do|help me)\b/],
    answer: 'I’m Sahra, DaySync’s built-in local assistant. I can answer feature questions, summarize records belonging to your signed-in account, and handle supported chat actions such as adding tasks, events, notes, and income/expense transactions. I do not use an external AI service, and I will say when I cannot answer reliably. Destructive or consequential changes are not performed without the app’s confirmation.',
  },
];

const COMMON_CONCEPTS = [
  {
    patterns: [/\b(pomodoro technique|what is pomodoro|pomodoro method)\b/],
    answer: 'The Pomodoro Technique is a way to focus in short timed work blocks, with brief breaks between blocks. It can help structure a session, but the best duration depends on the person and task.',
  },
  {
    patterns: [/\b(time blocking|time block)\b/],
    answer: 'Time blocking means reserving a period on your calendar for a specific task or activity. It gives the task a planned time, but you may need to adjust the block when priorities change.',
  },
  {
    patterns: [/\b(prioriti[sz]ation|prioriti[sz]e|setting priorities)\b/],
    answer: 'Prioritization is choosing what needs attention first. A simple approach is to separate urgent deadlines from important longer-term work, then pick one realistic next action.',
  },
];

function normalizeQuestion(value) {
  return String(value || '').toLowerCase().replace(/[’']/g, '').replace(/\s+/g, ' ').trim();
}

function topicFor(value) {
  const text = normalizeQuestion(value);
  const matches = APP_KNOWLEDGE.filter((item) => item.patterns.some((pattern) => pattern.test(text)));
  return matches.find((item) => item.id !== 'daysync') || matches[0] || null;
}

function answerSmallTalk(message) {
  const q = normalizeQuestion(message).replace(/[.!?,]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (/^(hi|hello|hey|good morning|good afternoon|good evening|howdy)( there)?(?: sahra)?$/.test(q)) {
    return { action: 'respond', message: "Hi! I'm Sahra. How can I help you today?" };
  }
  if (/^(how are you|how are you doing|how is it going)( today)?(?: sahra)?$/.test(q)) {
    return { action: 'respond', message: "I'm doing well, thanks for asking! I'm ready to help with DaySync or a question I can answer reliably." };
  }
  if (/^(thanks|thank you|thx|appreciate it)( so much)?$/.test(q)) {
    return { action: 'respond', message: "You're welcome! Let me know if you'd like help with anything else." };
  }
  if (/^(bye|goodbye|see you|talk to you later)( sahra)?$/.test(q)) {
    return { action: 'respond', message: 'Take care! I’ll be here when you need help with DaySync.' };
  }
  if (/^(what can you do|how can you help|help|help me)$/.test(q)) {
    return { action: 'respond', message: 'I can explain DaySync features, answer questions using your signed-in records, and help with supported actions: adding a task, event, note, or income/expense transaction. Ask naturally, and I’ll tell you if I need a detail or cannot answer reliably.' };
  }
  return null;
}

function answerFeatureQuestion(message, conversationHistory = []) {
  const q = normalizeQuestion(message);
  const isDirectActionRequest = /^(?:please\s+)?(?:(?:can|could|would)\s+you\s+)?(?:add|create|save|record|schedule|log|delete|remove|edit|update|complete|mark|finish)\b/.test(q);
  if (isDirectActionRequest) return null;
  if (/^(?:how many|count of|number of|list my|show (?:me )?my)\b/.test(q)) {
    return null;
  }
  const isFollowUp = /\b(it|that|this|those|them|more|again|there)\b/.test(q) &&
    /\b(and|but|can|could|does|do|how|tell|explain|where|what|work|mean|use|find|offline|sync)\b/.test(q);
  let topic = topicFor(q);
  if (!topic && isFollowUp && Array.isArray(conversationHistory)) {
    for (const entry of [...conversationHistory].reverse()) {
      if (entry?.role !== 'user' && entry?.role !== 'assistant') continue;
      topic = topicFor(entry.text);
      if (topic) break;
    }
  }

  if (topic && (
    /\b(what|how|where|why|explain|tell me|help|use|find|work|mean|about|can|does|do i)\b/.test(q) ||
    isFollowUp
  )) {
    return { action: 'appHelp', message: topic.answer };
  }

  const concept = COMMON_CONCEPTS.find((item) => item.patterns.some((pattern) => pattern.test(q)));
  if (concept) return { action: 'respond', message: concept.answer };
  return null;
}

async function answerWithLocalIntelligence({
  userId,
  message,
  models,
  timeZone = 'Asia/Kolkata',
  conversationHistory = [],
}) {
  const smallTalk = answerSmallTalk(message);
  if (smallTalk) return smallTalk;
  const q = String(message || '').toLowerCase().replace(/[’']/g, '');
  const today = dateKey(new Date(), timeZone);
  const month = today.slice(0, 7);
  const weekStart = startOfWeek(today);
  const weekEnd = endOfWeek(today);
  const { Task, Event, Goal, GoalAchievement, Habit, HabitLog, Mood, Reminder, Note, Asset, Transaction, FocusSession } = models;
  const wantsSummary = /\b(summary|report|overview|how am i doing|my progress|productivity|performance)\b/.test(q);
  const period = /\b(weekly|this week|week)\b/.test(q) ? 'week' : /\b(monthly|this month|month)\b/.test(q) ? 'month' : /\b(all time|overall|ever|since i started|lifetime)\b/.test(q) ? 'all' : 'today';
  const range = period === 'week' ? { $gte: weekStart, $lte: weekEnd } : period === 'month' ? { $gte: `${month}-01`, $lte: today } : period === 'today' ? today : null;

  if (wantsSummary) {
    const taskQuery = range ? { userId, date: range } : { userId };
    const txQuery = range ? { userId, date: range } : { userId };
    const [tasks, events, goals, habits, logs, transactions, sessions, moods] = await Promise.all([
      Task.find(taskQuery).select('title date completed status'),
      Event.find(range ? { userId, date: range } : { userId }).select('title date'),
      Goal.find({ userId }).select('title current target progress status'),
      Habit.find({ userId }).select('name'),
      HabitLog.find(range ? { userId, date: range } : { userId }).select('habitId completed date'),
      Transaction.find(txQuery).select('type amount date category'),
      FocusSession.find({ userId }).select('startedAt endedAt plannedMinutes completed'),
      Mood.find(range ? { userId, date: range } : { userId }).sort({ date: -1, createdAt: -1 }).limit(1).select('mood energy date')
    ]);
    const completed = tasks.filter(doneTask).length;
    const pending = tasks.length - completed;
    const overdue = tasks.filter(t => !doneTask(t) && t.date && t.date < today).length;
    const income = transactions.filter(t => t.type === 'income').reduce((s, t) => s + Number(t.amount || 0), 0);
    const expenses = transactions.filter(t => t.type === 'expense').reduce((s, t) => s + Number(t.amount || 0), 0);
    const focus = sessions.filter(s => s.startedAt && (!range || (period === 'all' || (dateKey(new Date(s.startedAt), timeZone) >= (period === 'week' ? weekStart : period === 'month' ? `${month}-01` : today) && dateKey(new Date(s.startedAt), timeZone) <= (period === 'week' ? weekEnd : today)))));
    const focusMinutes = focus.reduce((s, f) => s + Math.max(0, Number(f.plannedMinutes) || 0), 0);
    const completedHabits = logs.filter(l => l.completed).length;
    const avgGoal = goals.length ? Math.round(goals.reduce((s, g) => s + Math.max(0, Math.min(100, Number(g.progress) || (Number(g.target) > 0 ? Number(g.current || 0) / Number(g.target) * 100 : 0))), 0) / goals.length) : 0;
    const label = period === 'week' ? `this week (${weekStart} to ${weekEnd})` : period === 'month' ? `this month (${month})` : period === 'all' ? 'across all saved records' : `today (${today})`;
    const parts = [
      `${completed}/${tasks.length} tasks completed, ${pending} pending${overdue ? `, ${overdue} overdue` : ''}`,
      `${events.length} calendar events`,
      `${completedHabits}/${logs.length} habit check-ins completed`,
      `${focusMinutes} focus minutes across ${focus.length} sessions`,
      `${goals.length} goals with ${avgGoal}% average recorded progress`,
      `income ${money(income)}, expenses ${money(expenses)}, net ${money(income - expenses)}`
    ];
    if (moods[0]) parts.push(`latest recorded mood: ${moods[0].mood}${moods[0].energy ? ` (energy ${moods[0].energy}/10)` : ''}`);
    return { action: 'getProgressSummary', message: `Your DaySync ${period} summary for ${label}: ${parts.join('; ')}. These figures are calculated from records saved in your account; finance totals are not a live bank balance.` };
  }

  if (/\b(overdue|late|past due)\b/.test(q) && /\b(task|todo|work|items?)\b/.test(q)) {
    const tasks = await Task.find({ userId, date: { $lt: today }, completed: { $ne: true }, status: { $ne: 'Completed' } }).sort({ date: 1 }).limit(20).select('title date priority');
    return { action: 'getOverdueTasks', message: tasks.length ? `You have ${tasks.length} overdue tasks: ${tasks.map(t => `${t.title} (due ${t.date})`).join('; ')}.` : 'You have no overdue tasks in your saved DaySync records.' };
  }

  if (/\b(list|show|which|what are|name)\b/.test(q) && /\b(my )?(goals|achievements)\b/.test(q)) {
    const [goals, achievements] = await Promise.all([
      Goal.find({ userId }).sort({ createdAt: -1 }).limit(30).select('title current target progress status'),
      GoalAchievement.find({ userId }).sort({ updatedAt: -1 }).limit(30).select('goalId payload updatedAt')
    ]);
    if (!goals.length && !achievements.length) return { action: 'getGoals', message: 'There are no saved goals or achievements in your account yet.' };
    const lines = goals.map(g => `${g.title}: ${g.status || 'Active'}, ${Math.round(Number(g.progress) || (Number(g.target) > 0 ? Number(g.current || 0) / Number(g.target) * 100 : 0))}%`);
    return { action: 'getGoals', message: `Your saved goals: ${lines.join('; ') || 'No active goal records'}. I also found ${achievements.length} achievement record(s).` };
  }

  if (/\b(which|what|show|list|how many|count)\b/.test(q) && /\b(notes?|notepad)\b/.test(q)) {
    const [notes, assets] = await Promise.all([
      Note.find({ userId }).sort({ updatedAt: -1 }).limit(8).select('title content'),
      Asset.find({ userId }).sort({ updatedAt: -1 }).limit(8).select('title content tags')
    ]);
    const items = [...notes, ...assets].slice(0, 8);
    return { action: 'getNotes', message: items.length ? `Here are some of your saved notes: ${items.map(n => `${n.title || 'Untitled'}${n.content ? ` — ${String(n.content).slice(0, 100)}` : ''}`).join('; ')}.` : 'You have no saved notes.' };
  }

  if (/\b(upcoming|next|tomorrow)\b/.test(q) && /\b(event|schedule|calendar|appointment)\b/.test(q)) {
    const tomorrowDate = new Date(); tomorrowDate.setDate(tomorrowDate.getDate() + 1);
    const tomorrow = dateKey(tomorrowDate, timeZone);
    const from = /\btomorrow\b/.test(q) ? tomorrow : today;
    const [events, reminders] = await Promise.all([
      Event.find({ userId, date: { $gte: from } }).sort({ date: 1, startTime: 1 }).limit(12).select('title date startTime'),
      Reminder.find({ userId, date: { $gte: from }, enabled: { $ne: false } }).sort({ date: 1, time: 1 }).limit(12).select('title date time')
    ]);
    const items = [...events.map(e => `${e.title} on ${e.date}${e.startTime ? ` at ${e.startTime}` : ''}`), ...reminders.map(r => `${r.title} reminder on ${r.date}${r.time ? ` at ${r.time}` : ''}`)];
    return { action: 'getUpcoming', message: items.length ? `Your upcoming schedule: ${items.join('; ')}.` : 'No upcoming events or enabled reminders were found in your saved records.' };
  }

  const knowledgeAnswer = answerFeatureQuestion(message, conversationHistory);
  if (knowledgeAnswer) return knowledgeAnswer;

  if (/^(what|why|when|where|who|which|how|can|could|would|is|are|do|does|explain|define|tell me)\b/i.test(q) &&
      !/\b(add|create|save|record|schedule|log|delete|remove|complete|mark)\b/i.test(q) &&
      !/\b(my|how many|count|list|show|today|upcoming|overdue)\b/i.test(q)) {
    return {
      action: 'respond',
      message: 'I don’t have reliable local information to answer that yet, and I don’t want to guess. Could you clarify what you mean? I can explain DaySync features or answer from the records saved in your account.',
    };
  }

  return null;
}

module.exports = {
  answerWithLocalIntelligence,
  answerFeatureQuestion,
  answerSmallTalk,
};
