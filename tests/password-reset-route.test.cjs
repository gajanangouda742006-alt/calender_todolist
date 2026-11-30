const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { User, PasswordReset } = require('../backend/models');
const nodemailer = require('nodemailer');
const authRoutes = require('../backend/routes/auth');

async function withAuthServer(callback) {
  const app = express();
  app.use(express.json());
  app.use('/api/auth', authRoutes);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));

  try {
    const { port } = server.address();
    await callback(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
}

function setGmailEnvironment(t) {
  const originalUser = process.env.GMAIL_USER;
  const originalPassword = process.env.GMAIL_APP_PASSWORD;
  process.env.GMAIL_USER = 'daysync-test@example.com';
  process.env.GMAIL_APP_PASSWORD = 'test-app-password';
  t.after(() => {
    if (originalUser === undefined) delete process.env.GMAIL_USER;
    else process.env.GMAIL_USER = originalUser;
    if (originalPassword === undefined) delete process.env.GMAIL_APP_PASSWORD;
    else process.env.GMAIL_APP_PASSWORD = originalPassword;
  });
}

function mockResetRequest(t, { sendMail, email }) {
  t.mock.method(User, 'findOne', () => ({
    select: async () => ({ _id: 'test-user-id', email }),
  }));
  t.mock.method(PasswordReset, 'updateOne', async () => ({ matchedCount: 1 }));
  t.mock.method(PasswordReset, 'findOneAndUpdate', async () => ({ _id: 'test-reset-id' }));
  t.mock.method(nodemailer, 'createTransport', () => ({ sendMail }));
}

test('does not acknowledge an OTP request until Gmail accepts the email', async (t) => {
  setGmailEnvironment(t);
  const email = 'registered-test@example.com';
  let releaseDelivery;
  let deliveryStarted;
  const started = new Promise((resolve) => { deliveryStarted = resolve; });
  mockResetRequest(t, {
    email,
    sendMail: () => {
      deliveryStarted();
      return new Promise((resolve) => { releaseDelivery = resolve; });
    },
  });

  await withAuthServer(async (baseUrl) => {
    let responseReceived = false;
    const responsePromise = fetch(`${baseUrl}/api/auth/password-reset/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    }).then((response) => {
      responseReceived = true;
      return response;
    });

    await started;
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(responseReceived, false);

    releaseDelivery({ accepted: [email] });
    const response = await responsePromise;
    assert.equal(response.status, 200);
    assert.match((await response.json()).message, /verification code has been sent/i);
  });
});

test('returns a safe failure and invalidates the OTP when Gmail delivery fails', async (t) => {
  setGmailEnvironment(t);
  const email = 'registered-test@example.com';
  let updateCount = 0;
  let cleanupUpdate;
  t.mock.method(User, 'findOne', () => ({
    select: async () => ({ _id: 'test-user-id', email }),
  }));
  t.mock.method(PasswordReset, 'updateOne', async (filter, update) => {
    updateCount += 1;
    if (filter._id) cleanupUpdate = update;
    return { matchedCount: 1 };
  });
  t.mock.method(PasswordReset, 'findOneAndUpdate', async () => ({ _id: 'test-reset-id' }));
  t.mock.method(nodemailer, 'createTransport', () => ({
    sendMail: async () => {
      throw Object.assign(new Error('private SMTP response'), {
        code: 'EAUTH',
        responseCode: 535,
      });
    },
  }));

  const originalConsoleError = console.error;
  const logLines = [];
  console.error = (...parts) => logLines.push(parts.join(' '));
  t.after(() => { console.error = originalConsoleError; });

  await withAuthServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/auth/password-reset/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    const body = await response.json();

    assert.equal(response.status, 503);
    assert.equal(body.code, 'PASSWORD_RESET_UNAVAILABLE');
    assert.equal(body.message.includes('private SMTP response'), false);
    assert.equal(updateCount, 2);
    assert.equal(cleanupUpdate.$set.otpHash, null);
    assert.ok(logLines.some((line) => line.includes('EAUTH') && line.includes('535')));
    assert.equal(logLines.join(' ').includes('private SMTP response'), false);
    assert.equal(logLines.join(' ').includes(email), false);
  });
});

test('rejects resend requests during the atomic cooldown without sending another email', async (t) => {
  setGmailEnvironment(t);
  const email = 'registered-test@example.com';
  let sendAttempted = false;
  t.mock.method(User, 'findOne', () => ({
    select: async () => ({ _id: 'test-user-id', email }),
  }));
  t.mock.method(PasswordReset, 'updateOne', async () => ({ matchedCount: 1 }));
  t.mock.method(PasswordReset, 'findOneAndUpdate', async () => null);
  t.mock.method(nodemailer, 'createTransport', () => {
    sendAttempted = true;
    return { sendMail: async () => {} };
  });

  await withAuthServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/auth/password-reset/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    const body = await response.json();

    assert.equal(response.status, 429);
    assert.equal(body.code, 'PASSWORD_RESET_COOLDOWN');
    assert.equal(sendAttempted, false);
  });
});
