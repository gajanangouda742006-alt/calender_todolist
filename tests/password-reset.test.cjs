const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createOtp,
  isSixDigitOtp,
  hashOtp,
  createResetToken,
  hashResetToken,
  isResetToken,
} = require('../backend/services/password-reset');
const { PasswordReset } = require('../backend/models');
const {
  isGmailConfigured,
  sendPasswordResetEmail,
} = require('../backend/services/password-reset-email');
const {
  serializeApiDiagnostic,
  createNetworkError,
  createHttpError,
} = require('../frontend/api-diagnostics');
const { createRequestClient } = require('../frontend/auth-api');

test('serializes safe HTTP diagnostics without logging personal or secret values', () => {
  const email = 'person@example.com';
  const otp = '093810';
  const resetToken = 'a'.repeat(43);
  const password = 'private-password-value';
  const serialized = serializeApiDiagnostic({
    kind: 'http',
    path: `/api/auth/password-reset/verify?email=${encodeURIComponent(email)}`,
    status: 400,
    code: 'INVALID_OTP',
    message: `Invalid OTP ${otp} for ${email}; resetToken=${resetToken}; password=${password}`,
    timedOut: false,
  }, [email, otp, resetToken, password]);
  const diagnostic = JSON.parse(serialized);

  assert.equal(diagnostic.path, '/api/auth/password-reset/verify');
  assert.equal(diagnostic.status, 400);
  assert.equal(diagnostic.code, 'INVALID_OTP');
  assert.equal(diagnostic.timedOut, false);
  for (const sensitiveValue of [email, otp, resetToken, password]) {
    assert.equal(serialized.includes(sensitiveValue), false);
  }

  const gmailCredential = 'private-gmail-app-credential';
  const credentialLog = serializeApiDiagnostic({
    kind: 'server',
    path: '/api/auth/password-reset/request',
    message: `GMAIL_APP_PASSWORD=${gmailCredential}`,
  });
  assert.equal(credentialLog.includes(gmailCredential), false);
});

test('distinguishes network errors, timeouts, and HTTP server errors', () => {
  const email = 'person@example.com';
  const networkToken = 'n'.repeat(43);
  const networkError = createNetworkError(
    { name: 'TypeError', message: `Failed to fetch https://api.example.test/api/auth?email=${email}&token=${networkToken}` },
    false,
  );
  const timeoutError = createNetworkError({ name: 'AbortError', message: 'The operation was aborted.' }, true);
  const serverError = createHttpError(503, { code: 'MAIL_UNAVAILABLE', message: 'SMTP failed' });
  const networkLog = JSON.parse(serializeApiDiagnostic({
    kind: networkError.kind,
    path: '/api/auth/password-reset/request',
    status: null,
    errorName: networkError.errorName,
    errorMessage: networkError.errorMessage,
    timedOut: networkError.timedOut,
  }, [email, networkToken]));
  const timeoutLog = JSON.parse(serializeApiDiagnostic({
    kind: timeoutError.kind,
    path: '/api/auth/password-reset/request',
    status: null,
    errorName: timeoutError.errorName,
    errorMessage: timeoutError.errorMessage,
    timedOut: timeoutError.timedOut,
  }));

  assert.equal(networkError.kind, 'network');
  assert.equal(networkError.errorName, 'TypeError');
  assert.equal(networkLog.errorName, 'TypeError');
  assert.equal(networkLog.errorMessage.includes(email), false);
  assert.equal(networkLog.errorMessage.includes(networkToken), false);
  assert.equal(networkLog.errorMessage.includes('api.example.test'), false);
  assert.equal(timeoutError.kind, 'timeout');
  assert.equal(timeoutError.timedOut, true);
  assert.equal(timeoutLog.timedOut, true);
  assert.equal(timeoutLog.status, null);
  assert.equal(serverError.kind, 'server');
  assert.equal(serverError.status, 503);
  assert.equal(serverError.message, 'DaySync server error (HTTP 503). Please try again later.');
  assert.equal(createHttpError(502, null).message, 'DaySync server error (HTTP 502). Please try again later.');
  assert.equal(createHttpError(503, { code: 'GMAIL_AUTH_FAILED' }).message,
    'Password reset could not authenticate with the email service. Please try again later.');
});

test('constructs the OTP request and uses mocked success and delivery-failure responses', async () => {
  const calls = [];
  const responses = [
    new Response(JSON.stringify({ message: 'If an account exists, a code has been sent.' }), { status: 200 }),
    new Response(JSON.stringify({ code: 'GMAIL_AUTH_FAILED', message: 'private server detail' }), { status: 503 }),
  ];
  const client = createRequestClient({
    baseUrl: 'https://calender-todolist.onrender.com/',
    diagnostics: { ...require('../frontend/api-diagnostics') },
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return responses.shift();
    },
    timeoutMs: 1000,
  });
  const requestBody = { email: 'daysync-test@example.invalid' };

  const success = await client.request('/api/auth/password-reset/request', requestBody);
  assert.match(success.message, /code has been sent/);
  assert.equal(calls[0].url, 'https://calender-todolist.onrender.com/api/auth/password-reset/request');
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(calls[0].options.headers['Content-Type'], 'application/json');
  assert.equal(calls[0].options.body, JSON.stringify(requestBody));
  assert.ok(calls[0].options.signal instanceof AbortSignal);

  await assert.rejects(
    client.request('/api/auth/password-reset/request', requestBody),
    (error) => {
      assert.equal(error.status, 503);
      assert.equal(error.code, 'GMAIL_AUTH_FAILED');
      assert.equal(error.message, 'Password reset could not authenticate with the email service. Please try again later.');
      assert.equal(error.message.includes('private server detail'), false);
      return true;
    }
  );
});

test('creates six-digit OTPs and stores a one-way keyed digest', () => {
  for (let index = 0; index < 100; index += 1) {
    const otp = createOtp();
    assert.equal(isSixDigitOtp(otp), true);
    assert.notEqual(hashOtp(otp), otp);
    assert.equal(hashOtp(otp), hashOtp(otp));
  }
  assert.equal(isSixDigitOtp('12345'), false);
  assert.equal(isSixDigitOtp('12x456'), false);
});

test('creates random reset tokens that are stored only as a digest', () => {
  const first = createResetToken();
  const second = createResetToken();
  assert.equal(isResetToken(first), true);
  assert.equal(isResetToken(second), true);
  assert.notEqual(first, second);
  assert.notEqual(hashResetToken(first), first);
  assert.equal(isResetToken(`${first}x`), false);
});

test('expires reset records and excludes OTP hashes from normal queries', () => {
  const indexes = PasswordReset.schema.indexes();
  assert.ok(indexes.some(([keys, options]) => keys.deleteAt === 1 && options.expireAfterSeconds === 0));
  assert.equal(PasswordReset.schema.path('otpHash').options.select, false);
});

function setGmailEnvironment(t) {
  const keys = [
    'GMAIL_USER',
    'GMAIL_OAUTH_CLIENT_ID',
    'GMAIL_OAUTH_CLIENT_SECRET',
    'GMAIL_OAUTH_REFRESH_TOKEN',
  ];
  const originalValues = new Map(keys.map((key) => [key, process.env[key]]));
  process.env.GMAIL_USER = 'daysync-test@gmail.com';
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

function decodeMimePart(message, contentType) {
  const marker = `Content-Type: ${contentType}; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n`;
  const bodyStart = message.indexOf(marker);
  assert.notEqual(bodyStart, -1);
  const encodedStart = bodyStart + marker.length;
  const bodyEnd = message.indexOf('\r\n--', encodedStart);
  assert.notEqual(bodyEnd, -1);
  return Buffer.from(message.slice(encodedStart, bodyEnd).replace(/\r\n/g, ''), 'base64').toString('utf8');
}

test('sends the existing branded OTP email through Gmail API over HTTPS', async (t) => {
  setGmailEnvironment(t);
  const requests = [];
  t.mock.method(global, 'fetch', async (url, options) => {
    requests.push({ url: String(url), options });
    if (url === 'https://oauth2.googleapis.com/token') {
      return new Response(JSON.stringify({ access_token: 'test-access-token' }), { status: 200 });
    }
    return new Response(JSON.stringify({ id: 'accepted-message-id' }), { status: 200 });
  });

  await sendPasswordResetEmail({ to: 'user@example.com', otp: '012345' });

  assert.equal(isGmailConfigured(), true);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].url, 'https://oauth2.googleapis.com/token');
  assert.equal(requests[0].options.method, 'POST');
  assert.equal(requests[0].options.headers['Content-Type'], 'application/x-www-form-urlencoded');
  const oauthBody = new URLSearchParams(requests[0].options.body);
  assert.equal(oauthBody.get('grant_type'), 'refresh_token');
  assert.equal(oauthBody.get('client_id'), 'test-client-id');
  assert.equal(oauthBody.get('client_secret'), 'test-client-secret');
  assert.equal(oauthBody.get('refresh_token'), 'test-refresh-token');

  assert.equal(requests[1].url, 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send');
  assert.equal(requests[1].options.method, 'POST');
  assert.equal(requests[1].options.headers.Authorization, 'Bearer test-access-token');
  assert.equal(requests[1].options.headers['Content-Type'], 'application/json');
  const { raw } = JSON.parse(requests[1].options.body);
  const mimeMessage = Buffer.from(raw, 'base64url').toString('utf8');
  assert.match(mimeMessage, /From: "DaySync" <daysync-test@gmail\.com>/);
  assert.match(mimeMessage, /To: user@example\.com/);
  const text = decodeMimePart(mimeMessage, 'text/plain');
  const html = decodeMimePart(mimeMessage, 'text/html');
  assert.match(text, /012345/);
  assert.match(text, /5 minutes/);
  assert.match(text, /Do not share this code/);
  assert.match(html, /DaySync/);
  assert.match(html, /012345/);
  assert.match(html, /5 minutes/);
});

test('logs safe structured Gmail 403 details and redacts sensitive values', async (t) => {
  setGmailEnvironment(t);
  const recipient = 'user@example.com';
  const otp = '012345';
  let rawMessage;
  t.mock.method(global, 'fetch', async (url, options) => {
    if (url === 'https://oauth2.googleapis.com/token') {
      return new Response(JSON.stringify({ access_token: 'test-access-token' }), { status: 200 });
    }
    rawMessage = JSON.parse(options.body).raw;
    return new Response(JSON.stringify({
      error: {
        code: 403,
        status: 'PERMISSION_DENIED',
        message: `Denied recipient ${recipient}; OTP ${otp}; access_token=test-access-token; refresh_token=test-refresh-token; client_secret=test-client-secret; Authorization: Bearer test-access-token; password=private-password; body=${rawMessage}`,
        errors: [{ reason: 'insufficientPermissions' }],
      },
    }), { status: 403 });
  });

  await assert.rejects(
    sendPasswordResetEmail({ to: recipient, otp }),
    (error) => {
      assert.equal(error.code, 'GMAIL_API_REJECTED');
      assert.equal(error.responseCode, 403);
      assert.equal(error.googleStatus, 'PERMISSION_DENIED');
      assert.equal(error.googleReason, 'insufficientPermissions');
      assert.match(error.googleMessage, /Denied recipient \[redacted email\]/);
      assert.match(error.googleMessage, /OTP \[redacted code\]/);
      for (const sensitiveValue of [
        recipient,
        otp,
        'test-access-token',
        'test-refresh-token',
        'test-client-secret',
        'private-password',
        rawMessage,
      ]) {
        assert.equal(error.googleMessage.includes(sensitiveValue), false);
      }
      assert.doesNotMatch(error.googleMessage, /Authorization:/i);
      return true;
    }
  );
});

test('does not send an email when Gmail OAuth rejects the refresh token', async (t) => {
  setGmailEnvironment(t);
  let requestCount = 0;
  t.mock.method(global, 'fetch', async () => {
    requestCount += 1;
    return new Response(JSON.stringify({ error: 'private OAuth response' }), { status: 400 });
  });

  await assert.rejects(
    sendPasswordResetEmail({ to: 'user@example.com', otp: '012345' }),
    (error) => {
      assert.equal(error.code, 'GMAIL_OAUTH_REJECTED');
      assert.equal(error.responseCode, 400);
      assert.equal(error.message.includes('private OAuth response'), false);
      return true;
    }
  );
  assert.equal(requestCount, 1);
});

test('reports Gmail API timeouts without exposing raw network errors', async (t) => {
  setGmailEnvironment(t);
  t.mock.method(global, 'fetch', async (url) => {
    if (url === 'https://oauth2.googleapis.com/token') {
      return new Response(JSON.stringify({ access_token: 'test-access-token' }), { status: 200 });
    }
    throw Object.assign(new Error('private network details'), { name: 'TimeoutError' });
  });

  await assert.rejects(
    sendPasswordResetEmail({ to: 'user@example.com', otp: '012345' }),
    (error) => {
      assert.equal(error.code, 'GMAIL_API_TIMEOUT');
      assert.equal(error.message.includes('private network details'), false);
      return true;
    }
  );
});

test('requires complete server-side Gmail OAuth configuration', async (t) => {
  const keys = [
    'GMAIL_USER',
    'GMAIL_OAUTH_CLIENT_ID',
    'GMAIL_OAUTH_CLIENT_SECRET',
    'GMAIL_OAUTH_REFRESH_TOKEN',
  ];
  const originalValues = new Map(keys.map((key) => [key, process.env[key]]));
  for (const key of keys) delete process.env[key];
  t.after(() => {
    for (const [key, value] of originalValues) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  let fetchAttempted = false;
  t.mock.method(global, 'fetch', async () => {
    fetchAttempted = true;
    return new Response('{}', { status: 200 });
  });

  assert.equal(isGmailConfigured(), false);
  await assert.rejects(
    sendPasswordResetEmail({ to: 'user@example.com', otp: '012345' }),
    { code: 'GMAIL_NOT_CONFIGURED' }
  );
  assert.equal(fetchAttempted, false);
});
