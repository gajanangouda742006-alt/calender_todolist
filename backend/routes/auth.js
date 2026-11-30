const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { getJwtSecret } = require('../config/jwt');
const { rateLimit } = require('express-rate-limit');
const { verifyToken } = require('../middleware/auth');
const { User, PasswordReset } = require('../models');
const {
  createOtp,
  isSixDigitOtp,
  hashOtp,
  createResetToken,
  hashResetToken,
  isResetToken,
} = require('../services/password-reset');
const { isGmailConfigured, sendPasswordResetEmail } = require('../services/password-reset-email');

const router = express.Router();

const authRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => res.status(429).json({ message: 'Too many attempts. Please wait a few minutes and try again.' }),
});

const passwordResetRequestRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => res.status(429).json({ message: 'Password reset is temporarily unavailable. Please try again later.' }),
});

const passwordResetVerifyRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => res.status(429).json({ message: 'The verification code is invalid or expired.' }),
});

const OTP_TTL_MS = 5 * 60 * 1000;
const RESET_TOKEN_TTL_MS = 10 * 60 * 1000;
const RESET_REQUEST_COOLDOWN_MS = 60 * 1000;
const RESET_REQUEST_WINDOW_MS = 60 * 60 * 1000;
const MAX_RESET_REQUESTS_PER_WINDOW = 5;
const MAX_OTP_ATTEMPTS = 5;
const RESET_RECORD_TTL_MS = 24 * 60 * 60 * 1000;

function normalizeEmail(email) {
  return typeof email === 'string' ? email.trim().toLowerCase() : '';
}

function hasValidEmailShape(email) {
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function validatePassword(password) {
  return typeof password === 'string' && password.length >= 8 && Buffer.byteLength(password, 'utf8') <= 72;
}

function getSafeErrorName(error) {
  const name = typeof error?.name === 'string' ? error.name : '';
  return /^[A-Za-z][A-Za-z0-9]{0,39}$/.test(name) ? name : 'Error';
}

function logPasswordResetEmailFailure(error) {
  const code = typeof error?.code === 'string' && /^[A-Z0-9_]{1,32}$/.test(error.code)
    ? error.code
    : 'UNKNOWN';
  const responseCode = Number.isInteger(error?.responseCode) ? error.responseCode : null;
  console.error('Password reset email delivery failed:', JSON.stringify({
    errorName: getSafeErrorName(error),
    code,
    responseCode,
    googleStatus: typeof error?.googleStatus === 'string' ? error.googleStatus : null,
    googleReason: typeof error?.googleReason === 'string' ? error.googleReason : null,
    googleMessage: typeof error?.googleMessage === 'string' ? error.googleMessage.slice(0, 500) : null,
  }));
}

function getPasswordResetDeliveryCode(error) {
  const code = typeof error?.code === 'string' ? error.code : '';
  const responseCode = Number.isInteger(error?.responseCode) ? error.responseCode : null;
  if (
    code === 'GMAIL_OAUTH_REJECTED'
    || code === 'GMAIL_OAUTH_INVALID_RESPONSE'
    || (code === 'GMAIL_API_REJECTED' && [401, 403].includes(responseCode))
  ) {
    return 'GMAIL_AUTH_FAILED';
  }
  if ([
    'GMAIL_OAUTH_TIMEOUT',
    'GMAIL_OAUTH_CONNECTION_FAILED',
    'GMAIL_API_TIMEOUT',
    'GMAIL_API_CONNECTION_FAILED',
  ].includes(code)) {
    return 'GMAIL_CONNECTION_FAILED';
  }
  if (responseCode !== null && responseCode >= 500) return 'GMAIL_TEMPORARY_FAILURE';
  return 'GMAIL_DELIVERY_FAILED';
}

function generateToken(user) {
  return jwt.sign(
    { id: user._id.toString(), email: user.email, name: user.name, emailVerified: true },
    getJwtSecret(),
    { expiresIn: '7d' }
  );
}

function publicUser(user) {
  return {
    id: user._id.toString(),
    name: user.name,
    email: user.email,
    emailVerified: true,
  };
}

async function prepareResetRequest(email, user, otpHash, now) {
  const expiry = new Date(now + OTP_TTL_MS);
  const deleteAt = new Date(now + RESET_RECORD_TTL_MS);
  const cooldownCutoff = new Date(now - RESET_REQUEST_COOLDOWN_MS);
  const windowCutoff = new Date(now - RESET_REQUEST_WINDOW_MS);

  try {
    await PasswordReset.updateOne(
      { email },
      {
        $setOnInsert: {
          email,
          requestCount: 0,
          requestWindowStartedAt: new Date(0),
          lastRequestedAt: new Date(0),
          attempts: 0,
          deleteAt,
        },
      },
      { upsert: true }
    );
  } catch (error) {
    if (error.code !== 11000) throw error;
  }

  const commonFields = {
    userId: user ? user._id : null,
    otpHash,
    expiresAt: expiry,
    attempts: 0,
    verifiedTokenHash: null,
    verifiedExpiresAt: null,
    lastRequestedAt: new Date(now),
    deleteAt,
  };

  const newWindow = await PasswordReset.findOneAndUpdate(
    { email, lastRequestedAt: { $lte: cooldownCutoff }, requestWindowStartedAt: { $lte: windowCutoff } },
    { $set: { ...commonFields, requestWindowStartedAt: new Date(now), requestCount: 1 } },
    { new: true }
  );
  if (newWindow) return newWindow;

  return PasswordReset.findOneAndUpdate(
    {
      email,
      lastRequestedAt: { $lte: cooldownCutoff },
      requestWindowStartedAt: { $gt: windowCutoff },
      requestCount: { $lt: MAX_RESET_REQUESTS_PER_WINDOW },
    },
    { $set: commonFields, $inc: { requestCount: 1 } },
    { new: true }
  );
}

router.post('/register', authRateLimit, async (req, res) => {
  try {
    const { name, email, password } = req.body;
    const cleanName = typeof name === 'string' ? name.trim() : '';
    const normalizedEmail = normalizeEmail(email);

    if (!cleanName || !normalizedEmail || !validatePassword(password)) {
      return res.status(400).json({ message: 'Enter a name, a valid email address, and a password of 8 to 72 bytes.' });
    }
    if (cleanName.length > 100 || !hasValidEmailShape(normalizedEmail)) {
      return res.status(400).json({ message: 'Enter a valid name and email address.' });
    }

    const existingUser = await User.findOne({ email: normalizedEmail });
    if (existingUser) {
      return res.status(409).json({ message: 'An account already exists for this email address.' });
    }

    const passwordHash = await bcrypt.hash(password, 12);
    const user = await User.create({
      name: cleanName,
      email: normalizedEmail,
      passwordHash,
      emailVerified: true,
      profile: {},
      preferences: { theme: 'light', goals: [], interests: [] },
    });

    return res.status(201).json({
      message: 'Account created successfully.',
      token: generateToken(user),
      user: publicUser(user),
    });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({ message: 'An account already exists for this email address.' });
    }
    console.error('Registration failed:', error.message);
    return res.status(500).json({ message: 'Registration could not be completed.' });
  }
});

router.post('/password-reset/request', passwordResetRequestRateLimit, async (req, res) => {
  const email = normalizeEmail(req.body?.email);
  if (!hasValidEmailShape(email)) {
    return res.status(400).json({ message: 'Enter a valid email address.' });
  }
  if (!isGmailConfigured()) {
    return res.status(503).json({
      message: 'Password reset is temporarily unavailable. Please try again later.',
      code: 'PASSWORD_RESET_UNAVAILABLE',
    });
  }

  try {
    const now = Date.now();
    const user = await User.findOne({ email }).select('_id');
    const otp = createOtp();
    const record = await prepareResetRequest(email, user, hashOtp(otp), now);
    if (!record) {
      return res.status(429).json({
        message: 'Please wait before requesting another verification code.',
        code: 'PASSWORD_RESET_COOLDOWN',
      });
    }

    if (user) {
      try {
        await sendPasswordResetEmail({ to: email, otp });
      } catch (error) {
        logPasswordResetEmailFailure(error);
        try {
          await PasswordReset.updateOne(
            { _id: record._id, otpHash: hashOtp(otp) },
            { $set: { otpHash: null, expiresAt: new Date(now) } }
          );
        } catch (cleanupError) {
          console.error('Password reset cleanup failed:', getSafeErrorName(cleanupError));
        }
        return res.status(503).json({
          message: 'Password reset is temporarily unavailable. Please try again later.',
          code: getPasswordResetDeliveryCode(error),
        });
      }
    }

    return res.status(200).json({
      message: 'If an account exists for that email, a verification code has been sent.',
    });
  } catch (error) {
    console.error('Password reset request failed:', getSafeErrorName(error));
    return res.status(500).json({
      message: 'Password reset could not be started. Please try again later.',
      code: 'PASSWORD_RESET_FAILED',
    });
  }
});

router.post('/password-reset/verify', passwordResetVerifyRateLimit, async (req, res) => {
  const email = normalizeEmail(req.body?.email);
  const { otp } = req.body || {};
  if (!hasValidEmailShape(email) || !isSixDigitOtp(otp)) {
    return res.status(400).json({ message: 'The verification code is invalid or expired.' });
  }

  try {
    const now = Date.now();
    const otpHash = hashOtp(otp);
    const resetToken = createResetToken();
    const record = await PasswordReset.findOneAndUpdate(
      {
        email,
        userId: { $ne: null },
        otpHash,
        expiresAt: { $gt: new Date(now) },
        attempts: { $lt: MAX_OTP_ATTEMPTS },
      },
      {
        $set: {
          otpHash: null,
          expiresAt: new Date(now),
          verifiedTokenHash: hashResetToken(resetToken),
          verifiedExpiresAt: new Date(now + RESET_TOKEN_TTL_MS),
        },
      },
      { new: true }
    );

    if (!record) {
      await PasswordReset.updateOne(
        {
          email,
          userId: { $ne: null },
          otpHash: { $type: 'string', $ne: otpHash },
          expiresAt: { $gt: new Date(now) },
          attempts: { $lt: MAX_OTP_ATTEMPTS },
        },
        { $inc: { attempts: 1 } }
      );
      return res.status(400).json({ message: 'The verification code is invalid or expired.' });
    }

    return res.status(200).json({ message: 'Verification successful.', resetToken });
  } catch (error) {
    console.error('Password reset verification failed:', error.name);
    return res.status(500).json({ message: 'Could not verify the code. Please try again.' });
  }
});

router.post('/password-reset/complete', authRateLimit, async (req, res) => {
  const email = normalizeEmail(req.body?.email);
  const { resetToken, newPassword } = req.body || {};
  if (!hasValidEmailShape(email) || !isResetToken(resetToken)) {
    return res.status(400).json({ message: 'Password reset verification is invalid or expired.' });
  }
  if (!validatePassword(newPassword)) {
    return res.status(400).json({ message: 'Password must be 8 to 72 bytes.' });
  }

  try {
    const now = Date.now();
    const passwordHash = await bcrypt.hash(newPassword, 12);
    const record = await PasswordReset.findOneAndUpdate(
      {
        email,
        verifiedTokenHash: hashResetToken(resetToken),
        verifiedExpiresAt: { $gt: new Date(now) },
        userId: { $ne: null },
      },
      { $set: { verifiedTokenHash: null, verifiedExpiresAt: new Date(now) } },
      { new: true }
    );
    if (!record) {
      return res.status(400).json({ message: 'Password reset verification is invalid or expired.' });
    }

    const updateResult = await User.updateOne(
      { _id: record.userId },
      { $set: { passwordHash } }
    );
    if (!updateResult.matchedCount) {
      return res.status(400).json({ message: 'Password reset verification is invalid or expired.' });
    }

    await PasswordReset.updateMany(
      { userId: record.userId },
      {
        $set: {
          otpHash: null,
          expiresAt: new Date(0),
          verifiedTokenHash: null,
          verifiedExpiresAt: new Date(0),
        },
      }
    );
    return res.status(200).json({ message: 'Password reset successfully.' });
  } catch (error) {
    console.error('Password reset completion failed:', error.name);
    return res.status(500).json({ message: 'Could not reset the password. Please try again.' });
  }
});

router.post('/login', authRateLimit, async (req, res) => {
  try {
    const email = normalizeEmail(req.body?.email);
    const password = req.body?.password;
    if (!hasValidEmailShape(email) || typeof password !== 'string' || !password) {
      return res.status(400).json({ message: 'Email and password are required.' });
    }

    const user = await User.findOne({ email });
    if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
      return res.status(401).json({ message: 'Invalid email or password.' });
    }

    return res.status(200).json({ message: 'Login successful.', token: generateToken(user), user: publicUser(user) });
  } catch (error) {
    console.error('Login failed:', error.message);
    return res.status(500).json({ message: 'Login could not be completed.' });
  }
});

router.post('/password/change', verifyToken, authRateLimit, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body || {};
    if (!validatePassword(newPassword) || typeof currentPassword !== 'string' || !currentPassword) {
      return res.status(400).json({ message: 'Enter your current password and a new password of 8 to 72 bytes.' });
    }
    const user = await User.findById(req.user.id);
    if (!user) return res.status(401).json({ message: 'User not found.' });
    if (!(await bcrypt.compare(currentPassword, user.passwordHash))) {
      return res.status(400).json({ message: 'Your current password is incorrect.', code: 'CURRENT_PASSWORD_INVALID' });
    }
    if (currentPassword === newPassword) {
      return res.status(400).json({ message: 'Choose a new password different from your current password.' });
    }
    user.passwordHash = await bcrypt.hash(newPassword, 12);
    await user.save();
    return res.status(200).json({ message: 'Password changed successfully.' });
  } catch (error) {
    console.error('Password change failed:', error.message);
    return res.status(500).json({ message: 'Unable to change the password.' });
  }
});

router.get('/me', verifyToken, async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select('name email emailVerified profile preferences createdAt');
    if (!user) return res.status(401).json({ message: 'User not found.' });
    return res.status(200).json({ user: publicUser(user) });
  } catch (error) {
    console.error('Get user failed:', error.message);
    return res.status(500).json({ message: 'Could not load the account.' });
  }
});

module.exports = router;
