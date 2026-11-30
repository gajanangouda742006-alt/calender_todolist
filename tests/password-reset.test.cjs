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
    assert.equal(transportOptions.auth.pass, 'testapppassword');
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
