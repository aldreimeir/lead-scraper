// Pre-send content checks. Errors block sending; warnings lower the "inbox readiness" score.
import { listMergeTags } from '../utils/text.js';
import { hasLink } from './signature.js';
import { formatBytes, HEAVY_EMAIL_BYTES } from './attachments.js';

// Phrases that spam filters and Gmail's Promotions classifier associate with marketing mail.
const SPAM_PHRASES = [
  'act now', 'act fast', 'limited time', 'limited offer', 'offer expires', 'buy now', 'order now', 'shop now', 'click here',
  'click below', 'free', 'free trial', '100% free', 'risk-free', 'risk free', 'no obligation', 'no cost', 'guarantee',
  'guaranteed', 'winner', 'congratulations', 'you have been selected', 'cash', 'cheap', 'discount', 'lowest price',
  'best price', 'special promotion', 'exclusive deal', 'save big', 'double your', 'increase sales', 'increase traffic',
  'earn money', 'make money', 'urgent', 'once in a lifetime', 'dear friend', 'dear sir', 'dear madam', 'to whom it may concern',
  'unsubscribe here', 'this is not spam', 'not spam', 'opt in', 'subscribe now', 'sign up now', 'call now', 'apply now',
  'get started now', 'don\'t miss', 'last chance', 'what are you waiting for', 'incredible deal', 'miracle',
  'seo services', 'rank #1', 'first page of google', 'boost your', 'skyrocket', '10x', 'crypto', 'investment opportunity',
  'per cent off', '% off', 'sale ends', 'bonus', 'prize', 'gift card', 'voucher', 'promo code', 'coupon',
];
const SHORTENERS = /\b(bit\.ly|tinyurl\.com|goo\.gl|ow\.ly|t\.co|buff\.ly|rebrand\.ly|cutt\.ly|is\.gd|shorturl\.at|tiny\.cc|lnkd\.in)\//i;
const PLACEHOLDER = /(\[(first ?name|name|company|brand|your name)\]|\{(first ?name|name|company)\}|<(first ?name|name|company)>|\bXXX\b|\bTODO\b|lorem ipsum)/i;

/** Removes {{merge_tags}} (including nested ones) so they aren't mistaken for placeholders. */
function withoutMergeTags(s) {
  let out = String(s || '');
  while (/\{\{[^{}]*\}\}/.test(out)) out = out.replace(/\{\{[^{}]*\}\}/g, ' ');
  return out;
}

/**
 * Spam Act 2003 s17: a commercial email must clearly identify who sent it. True when the text names
 * Human Studios (or the sending domain, e.g. in the website line of the signature).
 */
export function identifiesSender(text, domain = '') {
  const t = String(text || '');
  if (/human\s*studios/i.test(t)) return true;
  return Boolean(domain) && t.toLowerCase().includes(String(domain).toLowerCase());
}

function countWords(s) {
  return (String(s || '').match(/[A-Za-z0-9'’]+/g) || []).length;
}

/**
 * input: { subject, text, html, format, isFollowUp, missingTags? , templateMode?, identity?, booking? }
 * templateMode = true when linting a template (merge tags unrendered) rather than a final email.
 * identity = { domain, signature? }: check the email says who it's from (Spam Act). A template is
 * judged with the signature that will be added to it; the signature's own capitals aren't the writer's.
 * booking = the "Book a call" link the email gets (Settings → Sender & signature): a template's links
 * are counted with it and the signature's, as spam filters will see them.
 * attachments = the files it carries ([{ filename, size, content_type }]).
 * Returns { score, level: 'good'|'ok'|'risky', issues: [{ level, code, message }] }.
 */
export function lintEmail({
  subject = '', text = '', html = '', format = 'plain', isFollowUp = false, missingTags = [], templateMode = false, identity = null, booking = '',
  attachments = [],
}) {
  const issues = [];
  const add = (level, code, message) => issues.push({ level, code, message });
  const subj = String(subject || '');
  const body = String(text || '');
  // Judge only what the writer wrote: drop the quoted previous email and the opt-out line.
  const ownText = body.split(/\nOn [^\n]{5,120} wrote:\n/)[0];
  const lower = `${subj}\n${ownText}`.toLowerCase();

  if (!subj.trim() && !isFollowUp) add('error', 'empty_subject', 'Add a subject line.');
  if (!ownText.trim()) add('error', 'empty_body', 'The email has no text.');
  if (!templateMode && /\{\{[^}]*\}\}/.test(`${subj}${body}`)) add('error', 'unrendered_tag', 'A merge tag was not filled in.');
  for (const t of missingTags) add('error', 'missing_tag', `No value for {{${t}}} on this lead. Add a fallback like {{${t}|there}}.`);
  if (PLACEHOLDER.test(withoutMergeTags(`${subj}\n${ownText}`))) add('error', 'placeholder', 'Looks like a placeholder was left in (e.g. [Name]).');
  if (!isFollowUp && /^\s*(re|fwd?|fw)\s*:/i.test(subj)) {
    add('error', 'fake_reply', 'A first email can’t start with “Re:” or “Fwd:”. It’s misleading (Spam Act) and a spam signal.');
  }
  if (identity && ownText.trim() && !identifiesSender(`${ownText}\n${templateMode ? identity.signature || '' : ''}`, identity.domain)) {
    add('error', 'no_sender_id', `${isFollowUp ? 'The follow-up' : 'The email'} doesn’t say it’s from Human Studios. The Spam Act requires every email to name who sent it: keep “Human Studios” in the signature (Settings → Sender & signature) or write it into the email.`);
  }
  if (templateMode) {
    for (const t of listMergeTags(`${subj}\n${body}`)) {
      if (t.key === 'first_name' && !t.hasFallback) {
        add('warn', 'first_name_fallback', 'Most leads have a generic inbox (hello@, pr@). Use {{first_name|there}} so every email reads naturally.');
      }
    }
  }

  // ---- Subject line
  if (subj.length > 70) add('warn', 'long_subject', 'Subject is long. 3–7 words reads like a personal email.');
  if (/[!?]{2,}|!/.test(subj)) add('warn', 'subject_punctuation', 'Avoid exclamation marks in the subject.');
  // The signature is a design the sender chose once ("JANE CITIZEN", "EMAIL."), not shouting.
  const signature = String(identity?.signature || '').trim();
  const written = signature ? ownText.split(signature).join(' ') : ownText;
  const capsWords = (`${subj} ${written}`.match(/\b[A-Z]{4,}\b/g) || []).filter((w) => !['HUMAN', 'STUDIOS', 'NSW', 'CBD', 'ASAP', 'NYFW', 'AFW', 'RSVP'].includes(w));
  if (capsWords.length >= 2) add('warn', 'caps', `Avoid ALL-CAPS words (${capsWords.slice(0, 3).join(', ')}).`);
  if (/\$\d|\d+\s?%|\bAUD\b/.test(subj)) add('warn', 'subject_money', 'Prices or percentages in the subject look promotional.');

  // ---- Wording
  const phraseText = lower.replace(/feel free|free to|free time|cruelty[- ]free|paraben[- ]free|plastic[- ]free/g, ' ');
  const hits = SPAM_PHRASES.filter((p) => new RegExp(`(^|[^a-z])${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z]|$)`, 'i').test(phraseText));
  if (hits.length) add('warn', 'spam_words', `Marketing-style phrases: ${hits.slice(0, 5).map((h) => `“${h}”`).join(', ')}. Say it the way you’d say it in person.`);
  if ((ownText.match(/!/g) || []).length > 2) add('warn', 'exclamations', 'Too many exclamation marks.');

  // ---- Links: spam filters count every one, so a template's are counted with the signature's and the
  // booking link that will be added to it.
  const LINK = /https?:\/\/[^\s)>\]]+|www\.[^\s)>\]]+/gi;
  const sigAll = signature.match(LINK) || [];
  // The signature's links: added to a template's; already in a finished email (counted once, named here).
  const sigLinks = templateMode ? sigAll : sigAll.filter((l) => ownText.includes(l));
  const addedBooking = templateMode && booking && !hasLink(ownText, booking) ? [booking] : [];
  const links = [...(ownText.match(LINK) || []), ...(templateMode ? sigAll : []), ...addedBooking];
  const counting = [
    booking && links.some((l) => hasLink(l, booking)) ? 'the booking link' : '',
    sigLinks.length ? `the ${sigLinks.length > 1 ? 'links' : 'link'} in your signature` : '',
  ].filter(Boolean).join(' and ');
  if (links.some((l) => SHORTENERS.test(l))) add('error', 'shortener', 'Link shorteners (bit.ly etc.) are a strong spam signal. Use the full link.');
  if (links.length > 2) add('warn', 'many_links', `${links.length} links${counting ? `, counting ${counting}` : ''}. One link (or none) in a first email is best for the Primary inbox.`);
  else if (links.length === 2 && !isFollowUp) {
    add('info', 'two_links', counting.includes('booking')
      ? `Two links, counting ${counting}. That’s fine, though a first email with one does a little better: Settings → Sender & signature can leave the booking link out of first emails.`
      : 'Two links is fine, but one is better for a first email.');
  }
  if (links.some((l) => /[?&]utm_/i.test(l))) add('info', 'utm', 'Tracking parameters (utm_) make links look like marketing.');

  // ---- Length
  const words = countWords(ownText);
  if (words > 220) add('warn', 'long', `${words} words. Short emails (50–150 words) get more replies and land in Primary more often.`);
  else if (words > 0 && words < 25 && !isFollowUp) add('info', 'short', 'Very short. Make sure it says who you are and why you’re writing.');

  // ---- Files: attachments from someone new are how most phishing arrives, so filters look hard at them.
  const files = Array.isArray(attachments) ? attachments : [];
  if (files.length) {
    const total = files.reduce((n, f) => n + (Number(f.size) || 0), 0);
    if (!isFollowUp) {
      add('warn', 'attachments', `${files.length === 1 ? 'A file' : `${files.length} files`} on a first email. Attachments from someone new are how most phishing arrives, so Gmail and company filters look hard at them and many hold them back. A link to the work on humanstudios.co usually does better, or offer to send the deck.`);
    } else {
      add('info', 'attachments_follow_up', `${files.length === 1 ? 'A file is' : `${files.length} files are`} attached. Fine for someone who asked for it; keep it small.`);
    }
    if (total > HEAVY_EMAIL_BYTES) {
      add('warn', 'heavy_attachments', `The files come to ${formatBytes(total)}. Some company mail servers turn away emails over 10 MB, and big emails are slow on a phone: keep them under ${formatBytes(HEAVY_EMAIL_BYTES)} (export the PDF for screen, or save smaller pictures).`);
    }
  } else if (/\b(attached|attachments?|enclosed)\b/i.test(ownText)) {
    add('warn', 'no_attachment', 'The email mentions an attachment, but no file is attached.');
  }

  // ---- Format
  if (format === 'html') {
    add('info', 'html', 'Designed (HTML) emails are more likely to land in Gmail’s Promotions tab. Plain text is recommended.');
    if (/<img/i.test(html || '')) add('warn', 'images', 'Images in a cold email push it towards Promotions/spam.');
  }

  const penalty = issues.reduce((s, i) => s + ({ error: 30, warn: 8, info: 2 }[i.level] || 0), 0);
  const score = Math.max(0, 100 - penalty);
  const level = issues.some((i) => i.level === 'error') ? 'risky' : (score >= 85 ? 'good' : (score >= 65 ? 'ok' : 'risky'));
  return { score, level, issues };
}

/**
 * Lots of emails that read the same apart from names look like bulk mail to spam filters. Returns a
 * warning when 10 or more of the leads (and at least half) would get the same wording: the email has
 * no {{personal_line}}, or those leads have none, so they all get its fallback. Otherwise null.
 * text: the first email as written (subject and body, merge tags and all); leads: [{ personal_line }].
 */
export function sameWordingWarning(text, leads, { min = 10 } = {}) {
  const total = (leads || []).length;
  if (total < min) return null;
  const personal = /\{\{\s*personal_line\b/i.test(String(text || ''));
  const same = personal ? leads.filter((l) => !String(l.personal_line || '').trim()).length : total;
  if (same < min || same * 2 < total) return null;
  return personal
    ? `${same} of these ${total} leads have no personal line, so they all get the same fallback sentence. Lots of near-identical emails from one address look like bulk mail to spam filters. Write a personal line for your best leads first (Leads → open a lead), or send to fewer at a time.`
    : `These ${total} emails are the same apart from names. Lots of near-identical emails from one address look like bulk mail to spam filters. Add {{personal_line}} to the email and write one for your best leads (Leads → open a lead), or send to fewer at a time.`;
}
