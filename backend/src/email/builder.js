// The RawLeads block builder's email, rendered on the server: same blocks, zones, card and styling
// controls as kodiakskode/rawleads (renderBuilderHtml), made safe to send:
//  - every piece of text and every merged value is HTML-escaped (lead data comes from websites),
//  - links and images must be http(s) (mailto for links), colours must be colours, sizes are clamped,
//  - a plain-text part is always included, and the signature, the Spam Act opt-out line and a working
//    unsubscribe link are added under the card. No tracking pixels, no rewritten links.
import { htmlEscape, renderMergeTags, listMergeTags } from '../utils/text.js';
import { withSignature, withBookingLine, splitSignOff, hasLink } from './signature.js';

export const BUILDER_FONTS = [
  'Helvetica, Arial, sans-serif',
  'Arial, sans-serif',
  'Georgia, serif',
  "'Times New Roman', serif",
  'Verdana, sans-serif',
  "'Courier New', monospace",
];

export const DEFAULT_STYLE = {
  font: 'Helvetica, Arial, sans-serif', textColor: '#e8edf2', bgColor: '#0b0f1a', cardColor: '#111827', accentColor: '#D86C2D',
  cardEnabled: true, cardPadding: 32, cardRadius: 12, cardMarginTop: 0,
};

const BLOCK_TYPES = new Set(['text', 'button', 'image', 'divider', 'spacer']);
const TEXT_TYPES = new Set(['h1', 'h2', 'h3', 'p']);
const ALIGN = new Set(['left', 'center', 'right']);

const colour = (c, fallback) => (/^#[0-9a-f]{3,8}$/i.test(String(c || '').trim()) ? String(c).trim() : fallback);
const clamp = (v, lo, hi, d) => {
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
};

// A colour's relative luminance (WCAG 2), or null if it isn't #rgb, #rgba, #rrggbb or #rrggbbaa.
function luminance(hex) {
  let h = String(hex || '').trim().replace(/^#/, '');
  if (h.length === 3 || h.length === 4) h = h.slice(0, 3).split('').map((c) => c + c).join('');
  const [r, g, b] = [0, 2, 4].map((i) => Number.parseInt(h.slice(i, i + 2), 16) / 255);
  if (![r, g, b].every(Number.isFinite)) return null;
  const lin = (c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** Black or white, whichever reads better on this background colour (white when it isn't one). */
export function readableOn(hex) {
  const l = luminance(hex);
  return l !== null && (l + 0.05) / 0.05 > 1.05 / (l + 0.05) ? '#000000' : '#ffffff';
}

const contrast = (a, b) => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};
// Small print on the email's own background (the opt-out line and the Unsubscribe link): the quietest of these greys
// that still reads at 4.5:1, WCAG's minimum for text. The last of each list always does. The preview in the
// dashboard's Builder (frontend/src/pages/outreach/builder.jsx) keeps the same lists.
const SMALL_PRINT = { light: ['#6e675d', '#4f4a43', '#2e2b27', '#000000'], dark: ['#a39d93', '#c9c4bb', '#e8e4dc', '#ffffff'] };
export function smallPrintOn(bg) {
  if (luminance(bg) === null) return SMALL_PRINT.light[0];
  const list = contrast('#ffffff', bg) > contrast('#000000', bg) ? SMALL_PRINT.dark : SMALL_PRINT.light;
  return list.find((c) => contrast(c, bg) >= 4.5) || list[list.length - 1];
}

/**
 * Links: http(s) or mailto only. Images: https only (Gmail proxies them; http images look broken).
 * Anything else (javascript:, data:, relative paths) comes back as '' and isn't rendered.
 */
export function safeUrl(u, { images = false } = {}) {
  const s = String(u || '').trim();
  if (!s) return '';
  try {
    const url = new URL(s);
    if (url.protocol === 'https:') return url.href;
    if (!images && (url.protocol === 'http:' || url.protocol === 'mailto:')) return url.href;
  } catch { /* not a URL */ }
  return '';
}

/** Keeps only what the builder makes, with sane bounds. Returns null for anything unusable. */
export function cleanBuilder(raw) {
  let data = raw;
  if (typeof data === 'string') {
    try { data = JSON.parse(data); } catch { return null; }
  }
  if (!data || typeof data !== 'object' || data.rawMode) return null;
  const blocks = (Array.isArray(data.blocks) ? data.blocks : []).slice(0, 60).filter((b) => b && BLOCK_TYPES.has(b.type)).map((b, i) => {
    const out = { id: String(b.id || `b${i}`).slice(0, 24), type: b.type, zone: ['above', 'inside', 'below'].includes(b.zone) ? b.zone : 'inside' };
    if (b.type === 'text') {
      Object.assign(out, {
        content: String(b.content || '').slice(0, 8000),
        textType: TEXT_TYPES.has(b.textType) ? b.textType : 'p',
        align: ALIGN.has(b.align) ? b.align : 'left',
        color: colour(b.color, ''),
      });
    } else if (b.type === 'button') {
      Object.assign(out, {
        content: String(b.content || 'Button').slice(0, 120),
        url: String(b.url || '').slice(0, 2000),
        align: ALIGN.has(b.align) ? b.align : 'center',
        bgColor: colour(b.bgColor, ''),
        textColor: colour(b.textColor, '#ffffff'),
        radius: clamp(b.radius, 0, 40, 10),
        paddingX: clamp(b.paddingX, 4, 80, 24),
        paddingY: clamp(b.paddingY, 4, 40, 14),
      });
    } else if (b.type === 'image') {
      Object.assign(out, { src: String(b.src || '').slice(0, 2000), alt: String(b.alt || '').slice(0, 200), align: ALIGN.has(b.align) ? b.align : 'center' });
    } else if (b.type === 'spacer') {
      out.height = clamp(b.height, 4, 160, 24);
    }
    return out;
  });
  const s = { ...DEFAULT_STYLE, ...(data.style && typeof data.style === 'object' ? data.style : {}) };
  const style = {
    font: BUILDER_FONTS.includes(s.font) ? s.font : DEFAULT_STYLE.font,
    textColor: colour(s.textColor, DEFAULT_STYLE.textColor),
    bgColor: colour(s.bgColor, DEFAULT_STYLE.bgColor),
    cardColor: colour(s.cardColor, DEFAULT_STYLE.cardColor),
    accentColor: colour(s.accentColor, DEFAULT_STYLE.accentColor),
    cardEnabled: s.cardEnabled !== false,
    cardPadding: clamp(s.cardPadding, 0, 80, 32),
    cardRadius: clamp(s.cardRadius, 0, 32, 12),
    cardMarginTop: clamp(s.cardMarginTop, 0, 120, 0),
  };
  const logo = { enabled: Boolean(data.logo?.enabled), src: String(data.logo?.src || '').slice(0, 2000), alt: String(data.logo?.alt || 'Logo').slice(0, 120) };
  const footer = { enabled: Boolean(data.footer?.enabled), content: String(data.footer?.content || '').slice(0, 2000) };
  return { rawMode: false, subject: String(data.subject || '').slice(0, 200), blocks, style, logo, footer };
}

/** Every string in a builder email that can hold {{merge_tags}}. */
export function builderTemplates(data) {
  const d = cleanBuilder(data);
  if (!d) return [];
  return [
    ...d.blocks.flatMap((b) => [b.content, b.url, b.alt].filter(Boolean)),
    d.footer.enabled ? d.footer.content : '',
  ].filter(Boolean);
}

export function builderMergeTags(data) {
  return builderTemplates(data).flatMap((t) => listMergeTags(t));
}

/**
 * Renders a builder email for one lead.
 * opts: { mergeData, onMissing, signature, optOut, unsubscribeUrl, booking }
 * booking: { url, label } for the "Book a call" button above the closing line (email/signature.js).
 * Returns { html, text, images, links } (images/links are counts, for the pre-send checks).
 */
export function renderBuilderEmail(raw, { mergeData = {}, onMissing, signature = '', optOut = '', unsubscribeUrl = '', booking = null } = {}) {
  const d = cleanBuilder(raw);
  if (!d) return null;
  const s = d.style;
  const merge = (t) => renderMergeTags(t || '', mergeData, { onMissing });
  const esc = (t) => htmlEscape(merge(t));
  let images = 0;
  let links = 0;
  const textParts = [];

  function renderBlock(b, collectText) {
    const al = b.align || 'left';
    if (b.type === 'text') {
      const content = merge(b.content);
      if (collectText && content.trim()) textParts.push(content.trim());
      const body = htmlEscape(content).replace(/\n/g, '<br>');
      if (b.textType !== 'p') {
        const size = b.textType === 'h1' ? '28px' : b.textType === 'h3' ? '16px' : '22px';
        return `<div style="text-align:${al};margin:0 0 12px"><${b.textType} style="font-family:${s.font};color:${b.color || s.textColor};font-size:${size};font-weight:700;margin:0;line-height:1.3">${body}</${b.textType}></div>`;
      }
      return `<div style="text-align:${al};margin:0 0 14px"><p style="font-family:${s.font};color:${b.color || s.textColor};font-size:15px;line-height:1.7;margin:0">${body}</p></div>`;
    }
    if (b.type === 'button') {
      const url = safeUrl(merge(b.url));
      const label = merge(b.content || 'Button');
      if (!url) {
        if (collectText && label.trim()) textParts.push(label.trim());
        return '';
      }
      links += 1;
      if (collectText) textParts.push(`${label.trim()}: ${url}`);
      return `<div style="text-align:${al};margin:8px 0 20px"><a href="${htmlEscape(url)}" style="display:inline-block;background:${b.bgColor || s.accentColor};color:${b.textColor || '#fff'};font-family:${s.font};font-size:14px;font-weight:600;padding:${b.paddingY}px ${b.paddingX}px;border-radius:${b.radius}px;text-decoration:none;line-height:1">${htmlEscape(label)}</a></div>`;
    }
    if (b.type === 'image') {
      const src = safeUrl(merge(b.src), { images: true });
      if (!src) return '';
      images += 1;
      return `<div style="text-align:${al};margin:8px 0 16px"><img src="${htmlEscape(src)}" alt="${esc(b.alt)}" style="max-width:100%;border-radius:6px;display:inline-block"></div>`;
    }
    if (b.type === 'divider') return '<hr style="border:none;border-top:1px solid rgba(255,255,255,0.1);margin:14px 0">';
    if (b.type === 'spacer') return `<div style="height:${b.height}px"></div>`;
    return '';
  }

  const above = d.blocks.filter((b) => b.zone === 'above');
  const inside = d.blocks.filter((b) => b.zone === 'inside');
  const below = d.blocks.filter((b) => b.zone === 'below');
  const aboveHtml = above.map((b) => renderBlock(b, true)).join('');
  let innerHtml = '';
  const logoSrc = d.logo.enabled ? safeUrl(d.logo.src, { images: true }) : '';
  if (logoSrc) {
    images += 1;
    innerHtml += `<div style="text-align:center;padding:16px 0 8px"><img src="${htmlEscape(logoSrc)}" alt="${htmlEscape(d.logo.alt || 'Logo')}" style="max-height:60px;max-width:220px;display:inline-block"></div>`;
  }
  // The booking button goes above the closing line ("Best,") when the last block ends with one, otherwise
  // after the blocks, so it sits just above the signature either way. Not when the email links to it already.
  const bookingUrl = booking?.url && !d.blocks.some((b) => hasLink(`${b.content || ''} ${b.url || ''}`, booking.url)) ? safeUrl(booking.url) : '';
  const cta = bookingUrl ? { url: bookingUrl, label: String(booking.label || '').trim() || 'Book a call' } : null;
  const ctaHtml = cta
    ? `<div style="text-align:left;margin:8px 0 20px"><a href="${htmlEscape(cta.url)}" style="display:inline-block;background:${s.accentColor};color:${readableOn(s.accentColor)};font-family:${s.font};font-size:14px;font-weight:600;padding:12px 22px;border-radius:4px;text-decoration:none;line-height:1">${htmlEscape(cta.label)}</a></div>`
    : '';
  if (cta) links += 1;
  let last = inside.length - 1;
  while (last >= 0 && (inside[last].type === 'spacer' || inside[last].type === 'divider')) last -= 1;
  const ending = cta && inside[last]?.type === 'text' ? splitSignOff(inside[last].content) : null;
  const insideFrom = textParts.length;
  innerHtml += inside.map((b, i) => {
    if (!ending?.signOff || i !== last) return renderBlock(b, true);
    const whole = merge(b.content).trim();
    if (whole) textParts.push(whole);
    return `${ending.main ? renderBlock({ ...b, content: ending.main }, false) : ''}${ctaHtml}${renderBlock({ ...b, content: ending.signOff }, false)}`;
  }).join('');
  if (cta && !ending?.signOff) innerHtml += ctaHtml;
  // The plain-text part gets the same line, in the same place.
  if (cta) textParts.splice(insideFrom, textParts.length - insideFrom, ...[withBookingLine(textParts.slice(insideFrom).join('\n\n'), cta)].filter(Boolean));
  // The sign-off sits in the card, like the end of a letter.
  if (signature.trim()) {
    innerHtml += `<div style="margin-top:18px;font-family:${s.font};font-size:14px;line-height:1.6;color:${s.textColor};opacity:.85">${htmlEscape(signature.trim()).replace(/\n/g, '<br>')}</div>`;
  }
  if (d.footer.enabled && d.footer.content.trim()) {
    const f = merge(d.footer.content);
    textParts.push(f.trim());
    // In a grey that reads on what's behind it: the card, or the email's background when the card is off.
    const footInk = smallPrintOn(s.cardEnabled ? s.cardColor : s.bgColor);
    innerHtml += `<div style="margin-top:20px;padding-top:14px;border-top:1px solid rgba(127,127,127,0.18);text-align:center;font-family:${s.font};font-size:12px;color:${footInk};line-height:1.6">${htmlEscape(f).replace(/\n/g, '<br>')}</div>`;
  }
  const belowHtml = below.map((b) => renderBlock(b, true)).join('');
  const cp = s.cardPadding;
  const aboveSection = aboveHtml ? `<div style="max-width:600px;margin:0 auto">${aboveHtml}</div>` : '';
  const belowSection = belowHtml ? `<div style="max-width:600px;margin:0 auto">${belowHtml}</div>` : '';
  const cardDiv = s.cardEnabled
    ? `<div style="max-width:600px;margin:${s.cardMarginTop}px auto 0;background:${s.cardColor};border-radius:${s.cardRadius}px;padding:${cp}px ${Math.round(cp * 1.1)}px">${innerHtml}</div>`
    : `<div style="max-width:600px;margin:${s.cardMarginTop}px auto 0">${innerHtml}</div>`;
  // Spam Act 2003: who it's from (the signature) and a working way to opt out, in every email, readable on the
  // email's background.
  const small = smallPrintOn(s.bgColor);
  const compliance = [
    optOut ? htmlEscape(optOut) : '',
    unsubscribeUrl ? `<a href="${htmlEscape(unsubscribeUrl)}" style="color:${small};text-decoration:underline">Unsubscribe</a>` : '',
  ].filter(Boolean).join(' &middot; ');
  const complianceHtml = compliance
    ? `<div style="max-width:600px;margin:0 auto;padding:18px 8px 0;text-align:center;font-family:Arial,sans-serif;font-size:11px;line-height:1.5;color:${small}">${compliance}</div>`
    : '';
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title></title></head><body style="margin:0;padding:24px;background:${s.bgColor}">${aboveSection}${cardDiv}${belowSection}${complianceHtml}</body></html>`;

  const text = [withSignature(textParts.join('\n\n'), signature), optOut || ''].filter(Boolean).join('\n\n');
  return { html, text, images, links, body: textParts.join('\n\n') };
}
