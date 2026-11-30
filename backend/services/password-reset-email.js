const { randomBytes } = require('node:crypto');

const OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GMAIL_SEND_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';
const OAUTH_TIMEOUT_MS = 10000;
const GMAIL_SEND_TIMEOUT_MS = 15000;

function getGmailCredentials() {
  return {
    user: String(process.env.GMAIL_USER || '').trim(),
    clientId: String(process.env.GMAIL_OAUTH_CLIENT_ID || '').trim(),
    clientSecret: String(process.env.GMAIL_OAUTH_CLIENT_SECRET || '').trim(),
    refreshToken: String(process.env.GMAIL_OAUTH_REFRESH_TOKEN || '').trim(),
  };
}

function isGmailConfigured() {
  const { user, clientId, clientSecret, refreshToken } = getGmailCredentials();
  return Boolean(user && clientId && clientSecret && refreshToken);
}

function createGmailError(message, code, responseCode) {
  const error = new Error(message);
  error.code = code;
  if (Number.isInteger(responseCode)) error.responseCode = responseCode;
  return error;
}

function sanitizeGoogleEnum(value, expression, sensitiveValues) {
  if (typeof value !== 'string' || !expression.test(value) || /\b\d{6}\b/.test(value)) return null;
  if (/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(value)) return null;
  if (sensitiveValues.some((secret) => typeof secret === 'string' && secret && (secret.includes(value) || value.includes(secret)))) {
    return null;
  }
  return value;
}

function sanitizeGoogleMessage(value, sensitiveValues) {
  if (typeof value !== 'string') return null;

  let message = value
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[redacted email]')
    .replace(/\b\d{6}\b/g, '[redacted code]');
  for (const sensitiveValue of sensitiveValues) {
    if (typeof sensitiveValue === 'string' && sensitiveValue) {
      message = message.split(sensitiveValue).join('[redacted]');
    }
  }

  return message
    .replace(/\bauthorization\s*[:=]\s*(?:Bearer\s+)?[^\s,;]+/gi, 'authorization=[redacted]')
    .replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer [redacted]')
    .replace(/\b(access[_ -]?token|refresh[_ -]?token|client[_ -]?secret|password)\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, '$1=[redacted]')
    .replace(/\s{2,}/g, ' ')
    .slice(0, 500);
}

async function getGoogleErrorDetails(response, sensitiveValues) {
  let payload;
  try {
    payload = await response.json();
  } catch {
    return {
      googleStatus: null,
      googleReason: null,
      googleMessage: null,
    };
  }

  const googleError = payload?.error;
  const reason = Array.isArray(googleError?.errors)
    ? googleError.errors.find((item) => typeof item?.reason === 'string')?.reason
    : null;

  return {
    googleStatus: sanitizeGoogleEnum(googleError?.status, /^[A-Z][A-Z0-9_]{0,63}$/, sensitiveValues),
    googleReason: sanitizeGoogleEnum(reason, /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/, sensitiveValues),
    googleMessage: sanitizeGoogleMessage(googleError?.message, sensitiveValues),
  };
}

async function postGoogleJson(url, options, timeoutMs, errorPrefix, sensitiveValues = []) {
  let response;
  try {
    response = await fetch(url, {
      ...options,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (cause) {
    const timedOut = cause?.name === 'TimeoutError' || cause?.name === 'AbortError';
    throw createGmailError(
      'Gmail request could not be completed.',
      `${errorPrefix}_${timedOut ? 'TIMEOUT' : 'CONNECTION_FAILED'}`
    );
  }

  if (!response.ok) {
    const error = createGmailError(
      'Gmail rejected the request.',
      `${errorPrefix}_REJECTED`,
      response.status
    );
    if (errorPrefix === 'GMAIL_API' && response.status === 403) {
      Object.assign(error, await getGoogleErrorDetails(response, sensitiveValues));
    }
    throw error;
  }

  return response;
}

async function getAccessToken({ clientId, clientSecret, refreshToken }) {
  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  });
  const response = await postGoogleJson(
    OAUTH_TOKEN_URL,
    {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body,
    },
    OAUTH_TIMEOUT_MS,
    'GMAIL_OAUTH'
  );

  let tokenResponse;
  try {
    tokenResponse = await response.json();
  } catch {
    throw createGmailError('Gmail authorization response was invalid.', 'GMAIL_OAUTH_INVALID_RESPONSE');
  }

  if (typeof tokenResponse?.access_token !== 'string' || !tokenResponse.access_token) {
    throw createGmailError('Gmail authorization response was invalid.', 'GMAIL_OAUTH_INVALID_RESPONSE');
  }

  return tokenResponse.access_token;
}

function encodeMimeBody(body) {
  return Buffer.from(body, 'utf8').toString('base64').replace(/.{1,76}/g, '$&\r\n').trimEnd();
}

function createRawEmail({ from, to, otp }) {
  const boundary = `daysync_${randomBytes(16).toString('hex')}`;
  const text = `DaySync password reset\n\nYour verification code is ${otp}. It expires in 5 minutes.\n\nIf you did not request a password reset, you can safely ignore this email. Do not share this code with anyone.`;
  const html = `
      <div style="margin:0;padding:32px 16px;background:#f5f7ff;color:#17203b;font-family:Arial,sans-serif;line-height:1.5">
        <div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #dbe3f5;border-radius:20px;padding:32px">
          <div style="font-size:24px;font-weight:800;letter-spacing:-.4px;color:#6255e8">DaySync</div>
          <h1 style="margin:20px 0 8px;font-size:24px;color:#17203b">Reset your password</h1>
          <p style="margin:0 0 24px;color:#617092">Use this verification code to reset your DaySync password:</p>
          <div style="margin:20px 0;padding:18px;border-radius:14px;background:#f1efff;color:#4436ba;font-size:30px;font-weight:800;letter-spacing:8px;text-align:center">${otp}</div>
          <p style="margin:24px 0 0;color:#617092">This code expires in <strong style="color:#17203b">5 minutes</strong>.</p>
          <p style="margin:12px 0 0;color:#617092">If you did not request a password reset, you can safely ignore this email. Do not share this code with anyone.</p>
        </div>
      </div>`;

  const message = [
    `From: "DaySync" <${from}>`,
    `To: ${to}`,
    'Subject: Your DaySync password reset code',
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    encodeMimeBody(text),
    `--${boundary}`,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    encodeMimeBody(html),
    `--${boundary}--`,
    '',
  ].join('\r\n');

  return Buffer.from(message, 'utf8').toString('base64url');
}

async function sendPasswordResetEmail({ to, otp }) {
  const credentials = getGmailCredentials();
  if (!isGmailConfigured()) {
    throw createGmailError('Gmail API is not configured.', 'GMAIL_NOT_CONFIGURED');
  }
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(credentials.user)
    || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(to)
    || !/^\d{6}$/.test(otp)) {
    throw createGmailError('Gmail message configuration is invalid.', 'GMAIL_MESSAGE_INVALID');
  }

  const accessToken = await getAccessToken(credentials);
  const raw = createRawEmail({ from: credentials.user, to, otp });
  await postGoogleJson(
    GMAIL_SEND_URL,
    {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ raw }),
    },
    GMAIL_SEND_TIMEOUT_MS,
    'GMAIL_API',
    [credentials.user, credentials.clientId, credentials.clientSecret, credentials.refreshToken, accessToken, to, otp, raw]
  );
}

module.exports = { isGmailConfigured, sendPasswordResetEmail };
