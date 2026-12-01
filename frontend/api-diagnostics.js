(function attachApiDiagnostics(root, factory) {
  const diagnostics = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = diagnostics;
  } else {
    root.SAHRA_API_DIAGNOSTICS = diagnostics;
  }
})(globalThis, function createApiDiagnostics() {
  const MAX_TEXT_LENGTH = 200;

  function redactDiagnosticText(value, sensitiveValues = []) {
    if (typeof value !== 'string' && typeof value !== 'number') return '';
    let text = String(value);

    for (const sensitiveValue of sensitiveValues) {
      if (typeof sensitiveValue !== 'string' || !sensitiveValue) continue;
      if (sensitiveValue.length < 3) {
        if (text.includes(sensitiveValue)) return '[redacted]';
        continue;
      }
      text = text.split(sensitiveValue).join('[redacted]');
    }

    return text
      .replace(/https?:\/\/[^\s"'<>]+/gi, '[redacted-url]')
      .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[redacted-email]')
      .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [redacted]')
      .replace(/\beyJ[A-Za-z0-9_-]{10,}(?:\.[A-Za-z0-9_-]+){1,2}\b/g, '[redacted-token]')
      .replace(/\b[A-Za-z0-9_-]{40,}\b/g, '[redacted-token]')
      .replace(/\b\d{6}\b/g, '[redacted-otp]')
      .replace(/\b(password|passphrase|(?:reset|access|refresh)?[_-]?token|secret|(?:gmail[_\s-]*)?app[\s_-]*password|otp|authorization)\b\s*[:=]\s*("[^"]*"|'[^']*'|[^\s,;}]*)/gi, '$1=[redacted]')
      .slice(0, MAX_TEXT_LENGTH);
  }

  function safeApiPath(value, sensitiveValues) {
    let path = typeof value === 'string' ? value.split(/[?#]/, 1)[0] : '';
    if (/^https?:\/\//i.test(path)) {
      try {
        path = new URL(path).pathname;
      } catch {
        path = '';
      }
    }
    return redactDiagnosticText(path, sensitiveValues).slice(0, 160);
  }

  function serializeApiDiagnostic(details, sensitiveValues = []) {
    const kinds = new Set(['network', 'timeout', 'http', 'server']);
    const diagnostic = {
      kind: kinds.has(details.kind) ? details.kind : 'network',
      path: safeApiPath(details.path, sensitiveValues),
      status: Number.isInteger(details.status) ? details.status : null,
      code: redactDiagnosticText(details.code, sensitiveValues),
      message: redactDiagnosticText(details.message, sensitiveValues),
      errorName: redactDiagnosticText(details.errorName, sensitiveValues),
      errorMessage: redactDiagnosticText(details.errorMessage, sensitiveValues),
      timedOut: details.timedOut === true,
    };
    return JSON.stringify(diagnostic);
  }

  function createNetworkError(error, timedOut) {
    const kind = timedOut ? 'timeout' : 'network';
    const message = timedOut
      ? 'DaySync took too long to respond. Please try again.'
      : 'Could not connect to DaySync. Check your internet connection and try again.';
    const result = new Error(message);
    result.kind = kind;
    result.timedOut = timedOut === true;
    result.errorName = typeof error?.name === 'string' ? error.name : '';
    result.errorMessage = typeof error?.message === 'string' ? error.message : '';
    return result;
  }

  function createHttpError(status, data) {
    const responseData = data && typeof data === 'object' ? data : {};
    const kind = status >= 500 ? 'server' : 'http';
    const serverMessages = {
      PASSWORD_RESET_UNAVAILABLE: 'Password reset is not available right now. Please try again later.',
      PASSWORD_RESET_FAILED: 'Password reset could not be started. Please try again later.',
      GMAIL_AUTH_FAILED: 'Password reset could not authenticate with the email service. Please try again later.',
      GMAIL_CONNECTION_FAILED: 'Password reset could not connect to the email service. Please try again later.',
      GMAIL_TEMPORARY_FAILURE: 'The email service is temporarily unavailable. Please try again later.',
      GMAIL_DELIVERY_FAILED: 'The verification email could not be sent. Please try again later.',
    };
    const message = kind === 'server'
      ? serverMessages[responseData.code] || `DaySync server error (HTTP ${status}). Please try again later.`
      : responseData.message || 'Request failed. Please try again.';
    const result = new Error(message);
    result.code = responseData.code;
    result.kind = kind;
    result.status = status;
    return result;
  }

  return { serializeApiDiagnostic, createNetworkError, createHttpError };
});
