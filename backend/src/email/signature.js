// Where the signature goes in a plain-text email.
//
// The signature starts with the sender's name, so it sits straight under a closing line like "Best,"
// (no "-- " line between them), the way the Human Studios signature is laid out. An email that ends
// any other way gets the signature after a blank line.

// A closing line waiting for a name: "Best,", "Kind regards,", "Thanks again,".
const SIGN_OFF = /(?:^|\n)[ \t]*\p{L}[\p{L} '’-]{0,24},[ \t]*$/u;

/** The email's own text with the signature under it. */
export function withSignature(body, signature) {
  const text = String(body ?? '').replace(/\s+$/, '');
  const sig = String(signature ?? '').trim();
  if (!sig) return text;
  if (!text) return sig;
  return `${text}${SIGN_OFF.test(text) ? '\n' : '\n\n'}${sig}`;
}

// Emails used to end with the sender's first name ("Best,\n{{sender_first_name|…}}"). The signature
// starts with the full name now, so that line would repeat it.
const TRAILING_SENDER_NAME = /\n[ \t]*\{\{\s*sender_first_name\s*(?:\|[^{}]*)?\}\}\s*$/;

/** The text without a last line that is only the {{sender_first_name}} tag. */
export function dropSignoffName(text) {
  const s = String(text ?? '');
  return TRAILING_SENDER_NAME.test(s) ? s.replace(TRAILING_SENDER_NAME, '').replace(/\s+$/, '') : s;
}

/** The same for a saved design: its plain body, its text blocks and its follow-up. */
export function dropSignoffNameInDesign(design) {
  if (!design || typeof design !== 'object') return design;
  const out = { ...design };
  if (typeof out.rawBody === 'string') out.rawBody = dropSignoffName(out.rawBody);
  if (Array.isArray(out.blocks)) {
    out.blocks = out.blocks.map((b) => (b && b.type === 'text' && typeof b.content === 'string'
      ? { ...b, content: dropSignoffName(b.content) } : b));
  }
  if (out.followUp && typeof out.followUp.body === 'string') out.followUp = { ...out.followUp, body: dropSignoffName(out.followUp.body) };
  return out;
}

// ---- The booking link ("Book a call") ----
// A plain line above the closing line: "Book a call: https://www.humanstudios.co/pages/book-a-call".
// Email apps turn a written-out address into a link by themselves, so it's one tap on a phone. A real
// button needs HTML, and HTML is what moves cold email into Gmail's Promotions tab, so only the opt-in
// HTML emails (the Builder and the designed format) show it as a button, with this same line in their
// plain-text part.

/** The link without https://, www. or a trailing slash, lower-cased, to spot it already in an email. */
const bareLink = (url) => String(url || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/+$/, '');

/** Does this text already carry the link? */
export function hasLink(text, url) {
  const bare = bareLink(url);
  return Boolean(bare) && String(text || '').toLowerCase().includes(bare);
}

/**
 * The booking link for one email, from Settings → Sender & signature: { url, label } or null. None when
 * no link is set or the signature already has it; none on a first email when it's set for follow-ups
 * only, or in careful mode (a first email with fewer links reads more like a personal note).
 */
export function bookingFor(sender, { firstEmail = true, careful = false } = {}) {
  const url = String(sender?.booking_url || '').trim();
  if (!url || hasLink(sender?.signature, url)) return null;
  if (firstEmail && (sender.booking_first_emails === false || careful)) return null;
  return { url, label: String(sender.booking_label || '').trim() || 'Book a call' };
}

/** "Book a call: https://…" */
export function bookingLine(booking) {
  if (!booking?.url) return '';
  const label = String(booking.label || '').trim() || 'Book a call';
  return `${label}${/[:?!.…]$/.test(label) ? ' ' : ': '}${booking.url}`;
}

/** The email split at its closing line ("Best,"): { main, signOff }, with signOff '' when it has none. */
export function splitSignOff(body) {
  const text = String(body ?? '').replace(/\s+$/, '');
  const m = SIGN_OFF.exec(text);
  if (!m) return { main: text, signOff: '' };
  return { main: text.slice(0, m.index).replace(/\s+$/, ''), signOff: m[0].trim() };
}

/** The email's own words with the booking line above the closing line, or at the end without one. */
export function withBookingLine(body, booking) {
  const text = String(body ?? '').replace(/\s+$/, '');
  if (!booking?.url || hasLink(text, booking.url)) return text;
  const { main, signOff } = splitSignOff(text);
  return [main, bookingLine(booking), signOff].filter(Boolean).join('\n\n');
}
