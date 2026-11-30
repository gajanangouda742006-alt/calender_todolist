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
const nodemailer = require('nodemailer');
const { sendPasswordResetEmail } = require('../backend/services/password-reset-email');
const {
  serializeApiDiagnostic,
  createNetworkError,
  createHttpError,
} = require('../frontend/api-diagnostics');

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
  assert.equal(serverError.message, 'DaySync is temporarily unavailable. Please try again later.');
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

test('sends branded OTP email through Gmail SMTP with five-minute expiry details', async () => {
  const originalCreateTransport = nodemailer.createTransport;
  const originalUser = process.env.GMAIL_USER;
  const originalPassword = process.env.GMAIL_APP_PASSWORD;
  let transportOptions;
  let sentMessage;
  process.env.GMAIL_USER = 'daysync-test@gmail.com';
  process.env.GMAIL_APP_PASSWORD = 'test app password';
  nodemailer.createTransport = (options) => {
    transportOptions = options;
    return { sendMail: async (message) => { sentMessage = message; } };
  };

  try {
    await sendPasswordResetEmail({ to: 'user@example.com', otp: '012345' });
    assert.equal(transportOptions.host, 'smtp.gmail.com');
    assert.equal(transportOptions.port, 587);
    assert.equal(transportOptions.secure, false);
    assert.equal(transportOptions.requireTLS, true);
    assert.equal(transportOptions.auth.pass, 'testapppassword');
    assert.equal(transportOptions.connectionTimeout, 10000);
    assert.equal(transportOptions.greetingTimeout, 10000);
    assert.equal(transportOptions.socketTimeout, 20000);
    assert.match(sentMessage.html, /DaySync/);
    assert.match(sentMessage.html, /012345/);
    assert.match(sentMessage.html, /5 minutes/);
    assert.match(sentMessage.text, /Do not share this code/);
  } finally {
    nodemailer.createTransport = originalCreateTransport;
    if (originalUser === undefined) delete process.env.GMAIL_USER;
    else process.env.GMAIL_USER = originalUser;
    if (originalPassword === undefined) delete process.env.GMAIL_APP_PASSWORD;
    else process.env.GMAIL_APP_PASSWORD = originalPassword;
  }
});
