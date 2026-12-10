// Optional "Designed" format: a restrained branded layout with no images or tracking.
// Still multipart (text + HTML) so it degrades cleanly. Expect more Promotions placement.
import { htmlEscape, textToHtml } from '../utils/text.js';

export const DEFAULT_BRANDING = {
  wordmark: 'HUMAN STUDIOS',
  accent: '#1a1a1a',
  background: '#f5f2ec',
};

const safeColor = (c, fallback) => (/^#[0-9a-f]{3,8}$/i.test(String(c || '')) ? c : fallback);

export function renderDesignedHtml({ bodyHtml, bodyText, signature, optOut, unsubscribeUrl, branding = {} }) {
  const b = { ...DEFAULT_BRANDING, ...branding };
  const accent = safeColor(b.accent, DEFAULT_BRANDING.accent);
  const bg = safeColor(b.background, DEFAULT_BRANDING.background);
  const body = bodyHtml && bodyHtml.trim() ? bodyHtml : textToHtml(bodyText);
  const sig = htmlEscape(signature || '').replace(/\n/g, '<br>');
  const footer = [
    optOut ? htmlEscape(optOut) : '',
    unsubscribeUrl ? `<a href="${htmlEscape(unsubscribeUrl)}" style="color:#8a8a8a">Unsubscribe</a>` : '',
  ].filter(Boolean).join(' &middot; ');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title></title></head>
<body style="margin:0;padding:0;background:${bg}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${bg}"><tr><td align="center" style="padding:28px 12px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:#ffffff">
<tr><td style="padding:30px 36px 6px;font-family:Georgia,'Times New Roman',serif;font-size:15px;letter-spacing:4px;color:${accent}">${htmlEscape(b.wordmark || '')}</td></tr>
<tr><td style="padding:18px 36px 8px;font-family:-apple-system,BlinkMacSystemFont,'Helvetica Neue',Arial,sans-serif;font-size:15px;line-height:1.65;color:#1f1f1f">${body}</td></tr>
<tr><td style="padding:6px 36px 30px;font-family:-apple-system,BlinkMacSystemFont,'Helvetica Neue',Arial,sans-serif;font-size:13px;line-height:1.6;color:#555">${sig}</td></tr>
${footer ? `<tr><td style="padding:16px 36px 22px;border-top:1px solid #eeeae3;font-family:Arial,sans-serif;font-size:11px;line-height:1.5;color:#8a8a8a">${footer}</td></tr>` : ''}
</table></td></tr></table>
</body></html>`;
}
