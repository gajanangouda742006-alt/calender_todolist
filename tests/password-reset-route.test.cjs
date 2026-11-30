const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { User, PasswordReset } = require('../backend/models');
const authRoutes = require('../backend/routes/auth');
const OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GMAIL_SEND_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';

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
  const keys = [
    'GMAIL_USER',
    'GMAIL_OAUTH_CLIENT_ID',
    'GMAIL_OAUTH_CLIENT_SECRET',
    'GMAIL_OAUTH_REFRESH_TOKEN',
  ];
  const originalValues = new Map(keys.map((key) => [key, process.env[key]]));
  process.env.GMAIL_USER = 'daysync-test@example.com';
  process.env.GMAIL_OAUTH_CLIENT_ID = 'test-client-id';
  process.env.GMAIL_OAUTH_CLIENT_SECRET = 'test-client-secret';
  process.env.GMAIL_OAUTH_REFRESH_TOKEN = 'test-refresh-token';
  t.after(() => {
    for (const [key, value] of originalValues) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

function mockResetRequest(t, {
  sendGmailResponse,
  email,
  updateOne = async () => ({ matchedCount: 1 }),
  findOneAndUpdate = async () => ({ _id: 'test-reset-id' }),
}) {
  t.mock.method(User, 'findOne', () => ({
    select: async () => ({ _id: 'test-user-id', email }),
  }));
  t.mock.method(PasswordReset, 'updateOne', updateOne);
  t.mock.method(PasswordReset, 'findOneAndUpdate', findOneAndUpdate);
  const originalFetch = global.fetch;
  t.mock.method(global, 'fetch', async (url, options) => {
    if (url === OAUTH_TOKEN_URL) {
      return new Response(JSON.stringify({ access_token: 'test-access-token' }), { status: 200 });
    }
    if (url === GMAIL_SEND_URL) return sendGmailResponse(options);
    return originalFetch(url, options);
  });
}

test('does not acknowledge an OTP request until Gmail accepts the email', async (t) => {
  setGmailEnvironment(t);
  const email = 'registered-test@example.com';
  let releaseDelivery;
  let deliveryStarted;
  const started = new Promise((resolve) => { deliveryStarted = resolve; });
  mockResetRequest(t, {
    email,
    sendGmailResponse: () => {
      deliveryStarted();
      return new Promise((resolve) => {
        releaseDelivery = () => resolve(new Response(JSON.stringify({ id: 'accepted-message-id' }), { status: 200 }));
      });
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

    releaseDelivery();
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
  let rawMessage;
  mockResetRequest(t, {
    email,
    sendGmailResponse: async (options) => {
      rawMessage = JSON.parse(options.body).raw;
      return new Response(JSON.stringify({
        error: {
          code: 403,
          status: 'PERMISSION_DENIED',
          message: `Denied recipient ${email}; OTP 654321; access_token=test-access-token; refresh_token=test-refresh-token; client_secret=test-client-secret; Authorization: Bearer test-access-token; password=private-password; body=${rawMessage}`,
          errors: [{ reason: 'insufficientPermissions' }],
        },
      }), { status: 403 });
    },
    updateOne: async (filter, update) => {
      updateCount += 1;
      if (filter._id) cleanupUpdate = update;
      return { matchedCount: 1 };
    },
  });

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
    assert.equal(body.code, 'GMAIL_AUTH_FAILED');
    assert.equal(body.message.includes('private Gmail response'), false);
    assert.equal(updateCount, 2);
    assert.equal(cleanupUpdate.$set.otpHash, null);
    assert.ok(logLines.some((line) => line.includes('GMAIL_API_REJECTED') && line.includes('403')));
    const logs = logLines.join(' ');
    assert.match(logs, /"googleStatus":"PERMISSION_DENIED"/);
    assert.match(logs, /"googleReason":"insufficientPermissions"/);
    assert.match(logs, /Denied recipient \[redacted email\]/);
    assert.match(logs, /OTP \[redacted code\]/);
    for (const sensitiveValue of [
      email,
      '654321',
      'test-access-token',
      'test-refresh-token',
      'test-client-secret',
      'private-password',
      rawMessage,
    ]) {
      assert.equal(logs.includes(sensitiveValue), false);
    }
    assert.doesNotMatch(logs, /Authorization:/i);
  });
});

test('rejects resend requests during the atomic cooldown without sending another email', async (t) => {
  setGmailEnvironment(t);
  const email = 'registered-test@example.com';
  let sendAttempted = false;
  mockResetRequest(t, {
    email,
    findOneAndUpdate: async () => null,
    sendGmailResponse: async () => {
      sendAttempted = true;
      return new Response(JSON.stringify({ id: 'accepted-message-id' }), { status: 200 });
    },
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
