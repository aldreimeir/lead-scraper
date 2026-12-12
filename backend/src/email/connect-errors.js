// Telling "couldn't reach the mail server at all" apart from every other mail error. Then the
// password was never checked, and the usual cause is a host that blocks outgoing email ports
// (Railway does on its Free, Trial and Hobby plans).

const CONNECT_ERRORS = { ECONNREFUSED: 'refused', ENETUNREACH: 'unreachable', EHOSTUNREACH: 'unreachable', ETIMEDOUT: 'timeout', EACCES: 'denied', EPERM: 'denied' };
export const CONNECT_TEXT = {
  timeout: 'the connection timed out',
  refused: 'the connection was refused',
  unreachable: 'the network couldn’t reach it',
  denied: 'the connection wasn’t allowed',
};

/**
 * Why a mail server (SMTP or IMAP) couldn't be reached at all, before it said anything:
 * 'timeout', 'refused', 'unreachable' or 'denied'; null for anything else (a wrong password,
 * a refusal, a timeout after connecting). Then the password was never checked, and the usual
 * cause is a host that blocks email ports (Railway does, below its Pro plan).
 */
export function connectFailure(err) {
  if (!err || err.responseCode || err.response || err.authenticationFailed) return null;
  if (err.timeoutType === 'CONNECT_TIMEOUT' || err.code === 'CONNECT_TIMEOUT') return 'timeout';
  if (err.timeoutType) return null; // nodemailer: connected, then the greeting or a reply timed out
  const sys = err.code === 'ESOCKET' ? err.originalCode : err.code;
  return CONNECT_ERRORS[sys] || null;
}
