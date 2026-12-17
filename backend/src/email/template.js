// Optional "Designed" format: a restrained branded layout with no images or tracking.
// Still multipart (text + HTML) so it degrades cleanly. Expect more Promotions placement.
import { htmlEscape, textToHtml } from '../utils/text.js';
import { splitSignOff, hasLink } from './signature.js';
import { readableOn, safeUrl } from './builder.js';

export const DEFAULT_BRANDING = {
  wordmark: 'HUMAN STUDIOS',
  accent: '#1a1a1a',
  background: '#f5f2ec',
};

// The opt-out line and Unsubscribe link: a quiet grey that still reads at 5.3:1 on the white card (#8a8a8a read at 3.45:1).
const SMALL_PRINT = '#6b6b6b';

const safeColor = (c, fallback) => (/^#[0-9a-f]{3,8}$/i.test(String(c || '')) ? c : fallback);

// booking: { url, label } for the "Book a call" button above the closing line (email/signature.js).
export function renderDesignedHtml({ bodyHtml, bodyText, signature, optOut, unsubscribeUrl, branding = {}, booking = null }) {
  const b = { ...DEFAULT_BRANDING, ...branding };
  const accent = safeColor(b.accent, DEFAULT_BRANDING.accent);
  const bg = safeColor(b.background, DEFAULT_BRANDING.background);
  const ownHtml = Boolean(bodyHtml && bodyHtml.trim());
  const url = booking?.url && !hasLink(ownHtml ? bodyHtml : bodyText, booking.url) ? safeUrl(booking.url) : '';
  const button = url
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 18px"><tr><td bgcolor="${accent}" style="background:${accent}"><a href="${htmlEscape(url)}" style="display:inline-block;padding:12px 22px;font-family:-apple-system,BlinkMacSystemFont,'Helvetica Neue',Arial,sans-serif;font-size:14px;line-height:1;color:${readableOn(accent)};text-decoration:none">${htmlEscape(String(booking.label || '').trim() || 'Book a call')}</a></td></tr></table>`
    : '';
  // The button sits above the closing line ("Best,"); after the email when it's HTML written by hand.
  const ending = ownHtml ? null : splitSignOff(bodyText);
  const body = ownHtml
    ? `${bodyHtml}${button}`
    : [ending.main ? textToHtml(ending.main) : '', button, ending.signOff ? textToHtml(ending.signOff) : ''].filter(Boolean).join('\n');
  const sig = htmlEscape(signature || '').replace(/\n/g, '<br>');
  const footer = [
    optOut ? htmlEscape(optOut) : '',
    unsubscribeUrl ? `<a href="${htmlEscape(unsubscribeUrl)}" style="color:${SMALL_PRINT}">Unsubscribe</a>` : '',
  ].filter(Boolean).join(' &middot; ');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title></title></head>
<body style="margin:0;padding:0;background:${bg}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${bg}"><tr><td align="center" style="padding:28px 12px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:#ffffff">
<tr><td style="padding:30px 36px 6px;font-family:Georgia,'Times New Roman',serif;font-size:15px;letter-spacing:4px;color:${accent}">${htmlEscape(b.wordmark || '')}</td></tr>
<tr><td style="padding:18px 36px 8px;font-family:-apple-system,BlinkMacSystemFont,'Helvetica Neue',Arial,sans-serif;font-size:15px;line-height:1.65;color:#1f1f1f">${body}</td></tr>
<tr><td style="padding:6px 36px 30px;font-family:-apple-system,BlinkMacSystemFont,'Helvetica Neue',Arial,sans-serif;font-size:13px;line-height:1.6;color:#555">${sig}</td></tr>
${footer ? `<tr><td style="padding:16px 36px 22px;border-top:1px solid #eeeae3;font-family:Arial,sans-serif;font-size:11px;line-height:1.5;color:${SMALL_PRINT}">${footer}</td></tr>` : ''}
</table></td></tr></table>
</body></html>`;
}
