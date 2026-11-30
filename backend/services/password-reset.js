const crypto = require('node:crypto');
const { getJwtSecret } = require('../config/jwt');

const OTP_LENGTH = 6;
const RESET_TOKEN_BYTES = 32;

function createOtp() {
  // crypto.randomInt uses a cryptographically secure source and avoids modulo bias.
  return crypto.randomInt(0, 10 ** OTP_LENGTH).toString().padStart(OTP_LENGTH, '0');
}

function isSixDigitOtp(value) {
  return typeof value === 'string' && /^\d{6}$/.test(value);
}

function hashOtp(otp) {
  return crypto.createHmac('sha256', getJwtSecret())
    .update('daysync-password-reset-otp\0', 'utf8')
    .update(otp, 'utf8')
    .digest('hex');
}

function createResetToken() {
  return crypto.randomBytes(RESET_TOKEN_BYTES).toString('base64url');
}

function hashResetToken(token) {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

function isResetToken(value) {
  // A 32-byte base64url value is 43 characters. Keep the upper bound narrow so
  // untrusted request bodies cannot become unexpectedly large hash inputs.
  return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
}

module.exports = {
  OTP_LENGTH,
  createOtp,
  isSixDigitOtp,
  hashOtp,
  createResetToken,
  hashResetToken,
  isResetToken,
};
