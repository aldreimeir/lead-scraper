// Turns a campaign step + lead into the exact subject/text/html that will be sent.
import { VERTICALS } from '../scraper/taxonomy.js';
import { renderMergeTags, listMergeTags } from '../utils/text.js';
import { renderDesignedHtml } from './template.js';
import { renderBuilderEmail, builderTemplates } from './builder.js';
import { withSignature, withBookingLine, bookingFor } from './signature.js';

// The RawLeads tags ({{name}}, {{business}}, {{location}}, {{industry}}, {{niche}}, {{ig_handle}} ...)
// plus the ones only Human Studios leads have (first names found on team pages, personal lines).
// Any tag can carry a fallback: {{first_name|there}}.
export const MERGE_TAGS = [
  { key: 'name', label: 'First name if we found one, otherwise the business name', example: 'Sarah' },
  { key: 'first_name', label: 'First name (when the email is personal, e.g. sarah@)', example: 'Sarah' },
  { key: 'business', label: 'Business name', example: 'Goldfield & Banks' },
  { key: 'company', label: 'Business name (older templates)', example: 'Goldfield & Banks' },
  { key: 'location', label: 'Suburb (or city)', example: 'Darlinghurst' },
  { key: 'suburb', label: 'Suburb', example: 'Darlinghurst' },
  { key: 'industry', label: 'Sector', example: 'Perfume & fragrance' },
  { key: 'sector', label: 'Sector in plain words', example: 'perfume & fragrance' },
  { key: 'niche', label: 'Category', example: 'Niche fragrance house' },
  { key: 'category', label: 'Category', example: 'Perfume & fragrance' },
  { key: 'website', label: 'Website domain', example: 'goldfieldandbanks.com' },
  { key: 'ig_handle', label: 'Instagram handle', example: '@goldfieldandbanks' },
  { key: 'phone', label: 'Phone', example: '(02) 9000 0000' },
  { key: 'address', label: 'Street address', example: '1 Oxford St, Darlinghurst' },
  { key: 'email', label: 'Their email address', example: 'info@goldfieldandbanks.com' },
  { key: 'personal_line', label: 'Your personal note for this lead', example: 'Loved the new Southern Bloom campaign.' },
  { key: 'sender_name', label: 'Your name', example: 'Human Studios' },
  { key: 'sender_first_name', label: 'Your first name (Settings → Sender)', example: 'Alex' },
];

/** Stand-in lead for previews and test sends when no real lead is picked. */
export const SAMPLE_LEAD = {
  id: null, company: 'Goldfield & Banks', domain: 'goldfieldandbanks.com', first_name: null, suburb: 'Darlinghurst', city: 'Sydney',
  vertical: 'fragrance', category: 'Perfume & fragrance', personal_line: null, email: 'info@goldfieldandbanks.com',
  instagram: 'https://www.instagram.com/goldfieldandbanks/', phone: null, address: null,
};

export function instagramHandle(v) {
  const s = String(v || '').trim();
  if (!s) return null;
  const m = s.match(/instagram\.com\/([A-Za-z0-9._]+)/i);
  const h = (m ? m[1] : s).replace(/^@/, '');
  return /^[A-Za-z0-9._]{1,30}$/.test(h) && !['p', 'reel', 'explore', 'stories'].includes(h.toLowerCase()) ? `@${h}` : null;
}

// Typographic punctuation in subjects forces MIME encoded-words; plain ASCII reads like a typed email.
export function asciiPunctuation(s) {
  return String(s || '').replace(/[‘’‚′]/g, "'").replace(/[“”„″]/g, '"').replace(/[–—]/g, '-').replace(/…/g, '...')
    .replace(/ /g, ' ');
}

export function mergeData(lead, { senderName, senderFirstName } = {}) {
  const sector = VERTICALS[lead.vertical]?.label || lead.category || '';
  const location = lead.suburb || lead.city || null;
  return {
    name: lead.first_name || lead.company || null,
    first_name: lead.first_name || null,
    business: lead.company || null,
    company: lead.company || null,
    location,
    suburb: lead.suburb || null,
    industry: sector || null,
    sector: sector ? sector.toLowerCase() : null,
    niche: lead.category || sector || null,
    category: lead.category || sector || null,
    website: lead.domain || null,
    ig_handle: instagramHandle(lead.instagram),
    phone: lead.phone || null,
    address: lead.address || null,
    email: lead.email || null,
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
 * ctx: { step, lead, campaign, settings, sender: {name, email}, previous: {text, sentAt, subject}, unsubscribeUrl, careful }
 * careful: the reputation brakes' careful mode is on (a first email then goes without the booking link).
 * Returns { subject, text, html, missing: [tags without data or fallback], booking: its booking link ({ url, label }) or null }.
 */
export function renderStep({ step, lead, campaign, settings, sender, previous, unsubscribeUrl, careful = false }) {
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

  // "Book a call: <link>" above the closing line (Settings → Sender & signature), unless the email has it.
  const booking = bookingFor(settings.sender, { firstEmail: !isFollowUp, careful });

  let text = [withSignature(withBookingLine(body, booking), signature), optOut].filter(Boolean).join('\n\n');
  if (isFollowUp && campaign.quote_previous !== false && previous?.text) {
    text += `\n\n${quoteHeader(previous.sentAt || new Date(), sender?.name, sender?.email, settings.sending?.timezone)}\n${quoteText(previous.text)}`;
  }

  // A RawLeads-style builder email (opt-in): its own HTML, with a plain-text part from the same blocks.
  const built = step.builder ? renderBuilderEmail(step.builder, { mergeData: data, onMissing, signature, optOut, unsubscribeUrl, booking }) : null;
  if (built) {
    if (!subject && step.builder.subject) subject = asciiPunctuation(renderMergeTags(step.builder.subject, data, { onMissing }).trim());
    return {
      subject, text: built.text, html: built.html, missing: [...missing], images: built.images, links: built.links, booking,
    };
  }

  let html = null;
  if (campaign.format === 'html') {
    const bodyHtml = step.body_html ? renderMergeTags(step.body_html, data, { onMissing }) : null;
    html = renderDesignedHtml({ bodyHtml, bodyText: body, signature, optOut, unsubscribeUrl, branding: campaign.branding || {}, booking });
  }

  return { subject, text, html, missing: [...missing], booking };
}

/** Tags used in a step that this lead has no value for (and that have no |fallback). */
export function missingTagsFor(step, lead, sender = {}) {
  const data = mergeData(lead, { senderName: sender.name, senderFirstName: sender.firstName });
  const all = [...listMergeTags(step.subject), ...listMergeTags(step.body_text), ...listMergeTags(step.body_html),
    ...(step.builder ? builderTemplates(step.builder).flatMap((t) => listMergeTags(t)) : [])];
  return [...new Set(all.filter((t) => !t.hasFallback && (data[t.key] == null || String(data[t.key]).trim() === '')).map((t) => t.key))];
}
