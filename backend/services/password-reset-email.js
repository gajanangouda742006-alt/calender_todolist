const nodemailer = require('nodemailer');

function getGmailCredentials() {
  const user = String(process.env.GMAIL_USER || '').trim();
  const appPassword = String(process.env.GMAIL_APP_PASSWORD || '').replace(/\s+/g, '');
  return { user, appPassword };
}

function isGmailConfigured() {
  const { user, appPassword } = getGmailCredentials();
  return Boolean(user && appPassword);
}

async function sendPasswordResetEmail({ to, otp }) {
  const { user, appPassword } = getGmailCredentials();
  if (!user || !appPassword) {
    const error = new Error('Gmail SMTP is not configured.');
    error.code = 'GMAIL_NOT_CONFIGURED';
    throw error;
  }

  const transporter = nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 587,
    secure: false,
    requireTLS: true,
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 20000,
    auth: { user, pass: appPassword },
  });

  await transporter.sendMail({
    from: { name: 'DaySync', address: user },
    to,
    subject: 'Your DaySync password reset code',
    text: `DaySync password reset\n\nYour verification code is ${otp}. It expires in 5 minutes.\n\nIf you did not request a password reset, you can safely ignore this email. Do not share this code with anyone.`,
    html: `
      <div style="margin:0;padding:32px 16px;background:#f5f7ff;color:#17203b;font-family:Arial,sans-serif;line-height:1.5">
        <div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #dbe3f5;border-radius:20px;padding:32px">
          <div style="font-size:24px;font-weight:800;letter-spacing:-.4px;color:#6255e8">DaySync</div>
          <h1 style="margin:20px 0 8px;font-size:24px;color:#17203b">Reset your password</h1>
          <p style="margin:0 0 24px;color:#617092">Use this verification code to reset your DaySync password:</p>
          <div style="margin:20px 0;padding:18px;border-radius:14px;background:#f1efff;color:#4436ba;font-size:30px;font-weight:800;letter-spacing:8px;text-align:center">${otp}</div>
          <p style="margin:24px 0 0;color:#617092">This code expires in <strong style="color:#17203b">5 minutes</strong>.</p>
          <p style="margin:12px 0 0;color:#617092">If you did not request a password reset, you can safely ignore this email. Do not share this code with anyone.</p>
        </div>
      </div>`,
  });
}

module.exports = { isGmailConfigured, sendPasswordResetEmail };
