// Turns a campaign step + lead into the exact subject/text/html that will be sent.
import { VERTICALS } from '../scraper/taxonomy.js';
import { renderMergeTags, listMergeTags } from '../utils/text.js';
import { renderDesignedHtml } from './template.js';

export const MERGE_TAGS = [
  { key: 'first_name', label: 'First name (when the email is personal, e.g. sarah@)', example: 'Sarah' },
  { key: 'company', label: 'Company name', example: 'Goldfield & Banks' },
  { key: 'suburb', label: 'Suburb', example: 'Darlinghurst' },
  { key: 'category', label: 'Category', example: 'Perfume & fragrance' },
  { key: 'sector', label: 'Sector in plain words', example: 'perfume & fragrance' },
  { key: 'website', label: 'Website domain', example: 'goldfieldandbanks.com' },
  { key: 'personal_line', label: 'Your personal note for this lead', example: 'Loved the new Southern Bloom campaign.' },
  { key: 'sender_name', label: 'Your name', example: 'Human Studios' },
  { key: 'sender_first_name', label: 'Your first name (Settings → Sender)', example: 'Alex' },
];

// Typographic punctuation in subjects forces MIME encoded-words; plain ASCII reads like a typed email.
export function asciiPunctuation(s) {
  return String(s || '').replace(/[‘’‚′]/g, "'").replace(/[“”„″]/g, '"').replace(/[–—]/g, '-').replace(/…/g, '...')
    .replace(/ /g, ' ');
}

export function mergeData(lead, { senderName, senderFirstName } = {}) {
  const sector = VERTICALS[lead.vertical]?.label || lead.category || '';
  return {
    first_name: lead.first_name || null,
    company: lead.company || null,
    suburb: lead.suburb || null,
    category: lead.category || sector || null,
    sector: sector ? sector.toLowerCase() : null,
    website: lead.domain || null,
    personal_line: lead.personal_line || null,
    sender_name: senderName || null,
    sender_first_name: senderFirstName || null,
  };
}

// "On Tue, 9 Dec 2026 at 10:14, Human Studios <hello@humanstudios.co> wrote:" — Gmail's own format.
export function quoteHeader(date, fromName, fromEmail, timeZone = 'Australia/Sydney') {
  const d = new Date(date);
  const day = new Intl.DateTimeFormat('en-AU', { weekday: 'short', timeZone }).format(d);
  const dm = new Intl.DateTimeFormat('en-AU', { day: 'numeric', month: 'short', year: 'numeric', timeZone }).format(d);
  const time = new Intl.DateTimeFormat('en-AU', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone }).format(d);
  return `On ${day}, ${dm} at ${time}, ${fromName ? `${fromName} <${fromEmail}>` : fromEmail} wrote:`;
}

export function quoteText(text) {
  return String(text || '').replace(/\r\n/g, '\n').split('\n').map((l) => (l.startsWith('>') ? `>${l}` : `> ${l}`)).join('\n');
}

/**
 * Renders one step for one lead.
 * ctx: { step, lead, campaign, settings, sender: {name, email}, previous: {text, sentAt, subject}, unsubscribeUrl }
 * Returns { subject, text, html, missing: [tags without data or fallback] }.
 */
export function renderStep({ step, lead, campaign, settings, sender, previous, unsubscribeUrl }) {
  const data = mergeData(lead, { senderName: sender?.name, senderFirstName: sender?.firstName });
  const missing = new Set();
  const onMissing = (k) => missing.add(k);
  const isFollowUp = step.step_order > 1;

  let subject = renderMergeTags(step.subject || '', data, { onMissing }).trim();
  if (isFollowUp && !subject && previous?.subject) {
    subject = /^re:/i.test(previous.subject) ? previous.subject : `Re: ${previous.subject}`;
  }
  subject = asciiPunctuation(subject).replace(/\s+/g, ' ');

  const body = renderMergeTags(step.body_text || '', data, { onMissing }).replace(/\r\n/g, '\n').trim();
  const signature = String(settings.sender?.signature || '').trim();
  const optOut = settings.compliance?.include_opt_out !== false ? String(settings.compliance?.opt_out_text || '').trim() : '';

  const parts = [body];
  if (signature) parts.push(`-- \n${signature}`);
  if (optOut) parts.push(optOut);
  let text = parts.join('\n\n');
  if (isFollowUp && campaign.quote_previous !== false && previous?.text) {
    text += `\n\n${quoteHeader(previous.sentAt || new Date(), sender?.name, sender?.email, settings.sending?.timezone)}\n${quoteText(previous.text)}`;
  }

  let html = null;
  if (campaign.format === 'html') {
    const bodyHtml = step.body_html ? renderMergeTags(step.body_html, data, { onMissing }) : null;
    html = renderDesignedHtml({ bodyHtml, bodyText: body, signature, optOut, unsubscribeUrl, branding: campaign.branding || {} });
  }

  return { subject, text, html, missing: [...missing] };
}

/** Tags used in a step that this lead has no value for (and that have no |fallback). */
export function missingTagsFor(step, lead, sender = {}) {
  const data = mergeData(lead, { senderName: sender.name, senderFirstName: sender.firstName });
  const all = [...listMergeTags(step.subject), ...listMergeTags(step.body_text), ...listMergeTags(step.body_html)];
  return [...new Set(all.filter((t) => !t.hasFallback && (data[t.key] == null || String(data[t.key]).trim() === '')).map((t) => t.key))];
}
