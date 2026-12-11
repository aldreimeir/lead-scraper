export function htmlEscape(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);
}

const ENTITIES = {
  nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'",
  rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', ndash: '–', mdash: '—',
  hellip: '…', copy: '©', reg: '®', trade: '™',
};

export function decodeEntities(s) {
  return String(s ?? '')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z0-9#]+);/gi, (m, n) => (ENTITIES[n.toLowerCase()] ?? m));
}

export function htmlToText(html) {
  if (!html) return '';
  let s = String(html);
  s = s.replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, '');
  s = s.replace(/<\s*br\s*\/?\s*>/gi, '\n');
  s = s.replace(/<\/\s*(p|div|h[1-6]|li|tr|table|blockquote)\s*>/gi, '\n\n');
  s = s.replace(/<a[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href, inner) => {
    const label = inner.replace(/<[^>]+>/g, '').trim();
    if (!label || label.toLowerCase() === href.toLowerCase() || href.startsWith('mailto:')) return label || href;
    return `${label} (${href})`;
  });
  s = s.replace(/<li[^>]*>/gi, '- ');
  s = s.replace(/<[^>]+>/g, '');
  s = decodeEntities(s);
  s = s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return s;
}

// Plain text -> minimal, client-safe HTML (used for the optional designed format).
export function textToHtml(text) {
  const paras = String(text || '').replace(/\r\n/g, '\n').split(/\n{2,}/);
  return paras
    .map((p) => `<p style="margin:0 0 14px">${htmlEscape(p).replace(/\n/g, '<br>')
      .replace(/(https?:\/\/[^\s<]+)/g, (u) => `<a href="${u}" style="color:inherit">${u}</a>`)}</p>`)
    .join('\n');
}

// {{tag}} and {{tag|fallback}} merge tags. Simple tags are filled first, so a fallback may
// itself contain simple tags: {{personal_line|Loved the new {{company}} campaign.}}
const SIMPLE_RE = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;
const TAG_RE = /\{\{\s*([a-zA-Z0-9_]+)\s*(?:\|\s*([^{}]*?)\s*)?\}\}/g;

export function renderMergeTags(template, data, { onMissing } = {}) {
  if (!template) return '';
  const value = (key) => {
    const v = data?.[key];
    return v != null && String(v).trim() !== '' ? String(v).trim() : null;
  };
  const simple = String(template).replace(SIMPLE_RE, (_, key) => {
    const v = value(key);
    if (v === null) onMissing?.(key);
    return v ?? '';
  });
  return simple.replace(TAG_RE, (_, key, fallback) => {
    const v = value(key);
    if (v !== null) return v;
    if (fallback !== undefined) return fallback;
    onMissing?.(key);
    return '';
  });
}

export function listMergeTags(template) {
  const out = [];
  const t = String(template || '');
  t.replace(SIMPLE_RE, (_, key) => { out.push({ key, hasFallback: false }); return ''; });
  t.replace(SIMPLE_RE, 'x').replace(TAG_RE, (_, key, fallback) => {
    if (fallback !== undefined) out.push({ key, hasFallback: true });
    return '';
  });
  return out;
}

const LEGAL_SUFFIX = /[,\s]+(pty\.?\s*ltd\.?|pty\.?\s*limited|pty|ltd\.?|limited|inc\.?|llc|co\.)\s*$/i;
const TITLE_NOISE = /\s*[|–—:-]\s*(official\s+(site|website|store|online store)|online\s+store|shop\s+online|home(page)?|welcome).*$/i;
const OFFICIAL_SUFFIX = /\s+official\s+(site|website|store|online\s+store|online\s+boutique|e-?store)\s*$/i;
const SMALL_WORDS = new Set(['and', 'of', 'the', 'for', 'de', 'la', 'le', 'du', 'des', 'et', 'by', 'in', 'on', 'at', 'a', 'an']);

// "CAMILLA AND MARC Official Site" -> "Camilla and Marc". Shouty all-caps names read as spam.
export function cleanCompanyName(name) {
  if (!name) return '';
  let s = decodeEntities(String(name)).replace(/\s+/g, ' ').trim();
  s = s.replace(TITLE_NOISE, '').replace(OFFICIAL_SUFFIX, '').replace(LEGAL_SUFFIX, '').trim();
  const letters = s.replace(/[^A-Za-z]/g, '');
  if (letters.length > 4 && letters === letters.toUpperCase()) {
    s = s.toLowerCase().split(' ').map((w, i) => {
      if (i > 0 && SMALL_WORDS.has(w)) return w;
      return w.charAt(0).toUpperCase() + w.slice(1);
    }).join(' ');
  }
  return s;
}

export function truncate(s, n) {
  const str = String(s ?? '');
  return str.length > n ? `${str.slice(0, n - 1)}…` : str;
}

export function firstWord(s) {
  return String(s || '').trim().split(/\s+/)[0] || '';
}

/** Tags are short labels you add yourself ("pitch in March", "met at event"): trimmed, lower-case, 40 chars max. */
export function cleanTag(t) {
  return String(t ?? '').replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 40);
}

/** A tag list without blanks or repeats. */
export function cleanTags(list) {
  return [...new Set((Array.isArray(list) ? list : [list]).map(cleanTag).filter(Boolean))];
}
