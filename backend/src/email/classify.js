// Classifies incoming mail on a campaign thread: bounce, auto-reply, complaint, unsubscribe, "not interested" or a real reply.

const BOUNCE_FROM = /(mailer-daemon|postmaster|mail delivery (subsystem|system)|microsoftexchange|no-?reply@.*(bounce|mailer))/i;
const BOUNCE_SUBJECT = /(delivery status notification|undeliverable|undelivered mail|delivery (has )?failed|delivery failure|returned mail|failure notice|mail delivery failed|could not be delivered|message not delivered|non-?delivery report|address not found|delivery incomplete)/i;
const SOFT = /(mailbox (is )?full|over (its )?quota|quota exceeded|insufficient storage|temporar(y|ily)|try again later|will (retry|keep trying)|delayed|deferred|\(delay\)|greylist)/i;
const HARD = /(does not exist|doesn['’]t exist|no such user|user unknown|unknown user|address not found|couldn['’]t be found|invalid (recipient|address|mailbox)|recipient (address )?rejected|mailbox unavailable|account (has been )?disabled|no longer (active|in use)|address rejected|not found|550[ -]|5\.1\.1|5\.1\.10|5\.2\.1|5\.4\.1)/i;

const AUTO_SUBJECT = /^(auto(matic)?[ -]?(reply|response)|out of (the )?office|ooo\b|away from (the )?office|on (annual |parental |maternity )?leave|i am (currently )?(away|out)|i['’]m (currently )?(away|out)|thank you for (your (email|message)|contacting|reaching out)|thanks for (your (email|message)|reaching out|contacting)|we (have )?received your (email|message|enquiry))/i;
const AUTO_BODY = /(i am (currently )?out of (the )?office|i['’]m (currently )?out of (the )?office|i am (currently )?away|i will be (out|away|back)|i['’]ll be (out|away|back)|limited access to (my )?email|will respond (to your (email|message) )?(on|when|upon) my return|this is an automated (reply|response|message)|we aim to respond within|our team will (get back|respond)|ticket (number|#|id))/i;

const UNSUB = /\b(unsubscribe|remove me|take me off|opt[- ]?out|stop (emailing|contacting|sending)|do not (email|contact|send)|don['’]t (email|contact|send)|no more emails|remove (us|this address|my (email|address))|please remove)\b/i;
// Annoyed replies: the email is called spam, they ask how we got the address, or threaten to report it.
// Someone this annoyed may also have pressed "Report spam", which Gmail never tells senders about, so
// these count towards the complaint brakes (email/reputation.js).
const COMPLAINT = new RegExp([
  String.raw`(this|that|it) (is|was|['’]s) (just )?spam\b`,
  String.raw`\bstop spamming\b`, String.raw`\bspamm(ing|ed) (me|us|our)\b`, String.raw`\bspammers?\b`,
  String.raw`\b(reported|reporting|report|marked|marking|flagged|flagging) (this|it|you|your (email|emails|message|company|domain))( as| for) spam\b`,
  String.raw`\b(report|reported|reporting) (you|this|it|your (email|emails|company)) to (the )?(acma|google|gmail|spamhaus)\b`,
  String.raw`\b(how|where) did you get (my|our|this) (email|e-mail|address|email address|details|contact)\b`,
  String.raw`\bwho gave you (my|our|this) (email|e-mail|address|email address|details)\b`,
  String.raw`\b(i|we) (never|did not|didn['’]t) (signed? up|subscribed?|opted? in|consent(ed)?|ask(ed)? (for|to receive) (this|these|your))\b`,
  String.raw`\bunsolicited (email|e-mail|emails|marketing|message|messages|commercial)\b`,
  String.raw`\bspam act\b`, String.raw`\bcease and desist\b`, String.raw`\bharass(ing|ment)\b`,
].join('|'), 'i');
const NOT_COMPLAINT = /\b(not|isn['’]t|wasn['’]t|never) (a |an )?spam\b|\bspam (folder|filter|box)\b|\bjunk folder\b/i;

const NEGATIVE = /\b(not interested|no thanks|no,? thank you|we['’]re (all )?(good|set|sorted|covered)|we are (all )?(good|set|sorted|covered)|not (looking|at this (time|stage)|right now|a (good )?fit)|we (already )?(have|work with) an? (agency|studio|in-house)|we handle (this|that|everything) in-house|not something we need|(we['’]ll|we will|i['’]ll|i will) pass( on this)?)\b/i;

/** Strips quoted history so we only judge what the person actually wrote. */
export function ownReplyText(text) {
  const s = String(text || '').replace(/\r\n/g, '\n');
  const cut = s.search(/\n?On [^\n]{4,160}(wrote|a écrit|schrieb):?\s*\n|\n-{2,}\s*Original Message\s*-{2,}|\nFrom: .*\nSent: |\n_{5,}\n/i);
  const head = cut >= 0 ? s.slice(0, cut) : s;
  return head.split('\n').filter((l) => !l.trim().startsWith('>')).join('\n').trim();
}

export function header(headers, name) {
  const h = (headers || []).find((x) => x.name.toLowerCase() === name.toLowerCase());
  return h ? h.value : '';
}

/**
 * Removes lines of our own outgoing email (e.g. the opt-out sentence) that a mail client quoted without
 * the usual "On … wrote:" marker, so "reply unsubscribe" in our own footer is never read as an opt-out.
 */
function withoutOwnLines(text, ignore = []) {
  const norm = (s) => String(s || '').toLowerCase().replace(/[“”"'’]/g, '').replace(/\s+/g, ' ').trim();
  const skip = ignore.flatMap((s) => String(s || '').split('\n')).map(norm).filter((s) => s.length >= 12);
  const instruction = /reply\s+[“"']?unsubscribe[”"']?\s+and\s+(i|we)\s+(won['’]t|will not)/i;
  return String(text || '').split('\n').filter((line) => {
    const l = norm(line);
    if (!l) return true;
    if (instruction.test(line)) return false;
    return !skip.some((s) => l === s || (l.length >= 24 && s.includes(l)));
  }).join('\n');
}

/**
 * input: { from, subject, text (own reply text or snippet), headers: [{name, value}], ignore: [our own lines] }
 * Returns { kind: 'bounce'|'soft_bounce'|'auto_reply'|'complaint'|'unsubscribe'|'negative'|'reply', failedRecipients: [] }
 */
export function classifyIncoming({ from = '', subject = '', text = '', headers = [], ignore = [] }) {
  const own = withoutOwnLines(ownReplyText(text), ignore);
  const failed = header(headers, 'X-Failed-Recipients').split(/[,\s]+/).map((e) => e.trim().toLowerCase()).filter((e) => e.includes('@'));
  const contentType = header(headers, 'Content-Type');
  const isDsn = /report-type=delivery-status/i.test(contentType);

  if (isDsn || failed.length || BOUNCE_FROM.test(from) || BOUNCE_SUBJECT.test(subject)) {
    const hay = `${subject}\n${text}`;
    const soft = SOFT.test(hay) && !HARD.test(hay);
    return { kind: soft ? 'soft_bounce' : 'bounce', failedRecipients: failed };
  }

  const autoSubmitted = header(headers, 'Auto-Submitted');
  const precedence = header(headers, 'Precedence');
  if ((autoSubmitted && !/^no$/i.test(autoSubmitted.trim()))
    || header(headers, 'X-Autoreply') || header(headers, 'X-Autorespond')
    || /auto[_-]?reply/i.test(precedence)
    || AUTO_SUBJECT.test(subject.replace(/^(re|aw|sv|antw):\s*/i, ''))
    || AUTO_BODY.test(own.slice(0, 600))) {
    return { kind: 'auto_reply', failedRecipients: [] };
  }

  const judged = `${subject.replace(/^(re|aw|fwd?):\s*/gi, '')}\n${own}`.slice(0, 1500);
  if (COMPLAINT.test(judged) && !NOT_COMPLAINT.test(judged)) return { kind: 'complaint', failedRecipients: [] };
  if (UNSUB.test(judged)) return { kind: 'unsubscribe', failedRecipients: [] };
  if (NEGATIVE.test(judged)) return { kind: 'negative', failedRecipients: [] };
  return { kind: 'reply', failedRecipients: [] };
}

/** Pulls the text/plain body out of a Gmail API message (format=full). */
export function plainTextFromPayload(payload) {
  if (!payload) return '';
  const decode = (data) => Buffer.from(String(data || '').replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
  const stack = [payload];
  let htmlFallback = '';
  while (stack.length) {
    const p = stack.shift();
    if (p.mimeType === 'text/plain' && p.body?.data) return decode(p.body.data);
    if (p.mimeType === 'text/html' && p.body?.data && !htmlFallback) htmlFallback = decode(p.body.data);
    if (p.mimeType === 'message/delivery-status' && p.body?.data) htmlFallback = htmlFallback || decode(p.body.data);
    for (const c of p.parts || []) stack.push(c);
  }
  return htmlFallback.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
}
