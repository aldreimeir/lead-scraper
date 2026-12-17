// The RawLeads email builder (kodiakskode/rawleads, src/OutreachTab.jsx), ported for Human Studios:
// blocks in three zones (above / card / below), styling, logo and footer, and the click-to-edit preview.
// The server renders the email again before sending it (backend/src/email/builder.js): every value is
// escaped, only https images and http(s) links are kept, and the signature, the opt-out line and an
// unsubscribe link are always added under the card. Plain text stays the default; this is opt-in.

export const BUILDER_FONTS = [
  { label: 'Helvetica (default)', value: 'Helvetica, Arial, sans-serif' },
  { label: 'Arial', value: 'Arial, sans-serif' },
  { label: 'Georgia', value: 'Georgia, serif' },
  { label: 'Times New Roman', value: "'Times New Roman', serif" },
  { label: 'Verdana', value: 'Verdana, sans-serif' },
  { label: 'Courier New', value: "'Courier New', monospace" },
];
export const DFLT_STYLE = { font: 'Helvetica, Arial, sans-serif', textColor: '#e8edf2', bgColor: '#0b0f1a', cardColor: '#111827', accentColor: '#D86C2D', cardEnabled: true, cardPadding: 32, cardRadius: 12, cardMarginTop: 0 };

// First open: plain text (it reads like a person typed it, which keeps cold email in Primary), written for
// Human Studios' leads. Switching to Builder starts from a quiet, light, editorial layout.
export const PLAIN_BODY = `Hi {{first_name|there}},

I'm with Human Studios, a creative and brand studio here in Sydney. We make campaign imagery, content and brand work for fashion, beauty and lifestyle labels.

{{personal_line|I've been following what you've been putting out lately and had a couple of ideas for your next campaign.}}

Would you be up for a coffee in the next few weeks? I'd bring a few ideas made for {{business}} rather than a generic deck.

Best,`;

export const DFLT_FOLLOW_UP = `Hi {{first_name|there}},

Just bringing this back to the top of your inbox. If it's easier, I can send two or three recent projects first so you can see if our style fits {{business}}.`;

export const DFLT_OUTREACH = {
  subject: 'A thought for {{business}}',
  rawMode: true,
  rawBody: PLAIN_BODY,
  blocks: [
    { id: 'hs000001', type: 'text', content: 'Hi {{first_name|there}},', textType: 'p', align: 'left', color: '' },
    { id: 'hs000002', type: 'text', content: "I'm with Human Studios, a creative and brand studio here in Sydney. We make campaign imagery, content and brand work for fashion, beauty and lifestyle labels.", textType: 'p', align: 'left', color: '' },
    { id: 'hs000003', type: 'text', content: "I had a couple of ideas for {{business}}'s next campaign. Would you be up for a coffee in the next few weeks?", textType: 'p', align: 'left', color: '' },
    { id: 'hs000004', type: 'button', content: 'See our work', url: 'https://humanstudios.co', align: 'left', bgColor: '#1a1a1a', textColor: '#ffffff', radius: 4, paddingX: 22, paddingY: 12 },
  ],
  style: { font: 'Helvetica, Arial, sans-serif', textColor: '#1f1f1f', bgColor: '#f5f2ec', cardColor: '#ffffff', accentColor: '#1a1a1a', cardEnabled: true, cardPadding: 32, cardRadius: 4, cardMarginTop: 0 },
  logo: { enabled: false, src: '', alt: 'Human Studios' },
  footer: { enabled: false, content: 'Human Studios · Sydney' },
  followUp: { enabled: false, delay_days: 3, body: DFLT_FOLLOW_UP },
};

const DRAFT_KEY = 'hs_outreach_draft';
// 2: emails end at "Best," because the signature under it starts with the sender's name. An older draft
// loses its last line when that line is only {{sender_first_name}} (as the server does for saved emails).
const DRAFT_VERSION = 2;
const TRAILING_SENDER_NAME = /\n[ \t]*\{\{\s*sender_first_name\s*(?:\|[^{}]*)?\}\}\s*$/;
const dropSignoffName = (t) => (typeof t === 'string' && TRAILING_SENDER_NAME.test(t) ? t.replace(TRAILING_SENDER_NAME, '').replace(/\s+$/, '') : t);
function upgradeDraft(d) {
  if (!d || typeof d !== 'object' || (d.v || 1) >= DRAFT_VERSION) return d;
  return {
    ...d,
    rawBody: dropSignoffName(d.rawBody),
    blocks: Array.isArray(d.blocks) ? d.blocks.map((b) => (b?.type === 'text' ? { ...b, content: dropSignoffName(b.content) } : b)) : d.blocks,
    followUp: d.followUp ? { ...d.followUp, body: dropSignoffName(d.followUp.body) } : d.followUp,
    v: DRAFT_VERSION,
  };
}
export function loadOutreachDraft() {
  try { const s = localStorage.getItem(DRAFT_KEY); if (s) return { ...DFLT_OUTREACH, ...upgradeDraft(JSON.parse(s)) }; } catch { /* private mode */ }
  return DFLT_OUTREACH;
}
export function saveOutreachDraft(d) {
  try { localStorage.setItem(DRAFT_KEY, JSON.stringify({ ...d, v: DRAFT_VERSION })); } catch { /* private mode */ }
}
export function clearOutreachDraft() {
  try { localStorage.removeItem(DRAFT_KEY); } catch { /* private mode */ }
}

// The chips under the editors. Every tag takes a fallback: {{first_name|there}}.
export const MERGE_TAGS = ['{{first_name|there}}', '{{name}}', '{{business}}', '{{location}}', '{{industry}}', '{{niche}}', '{{website}}', '{{ig_handle}}', '{{personal_line}}', '{{sender_first_name}}'];

export function mkBlock(type, zone) {
  const id = Math.random().toString(36).slice(2, 10);
  const z = zone || 'inside';
  if (type === 'heading') return { id, type: 'text', content: 'Hi {{name}},', textType: 'h2', align: 'left', color: '', zone: z };
  if (type === 'text') return { id, type: 'text', content: 'Write your message here.', textType: 'p', align: 'left', color: '', zone: z };
  if (type === 'button') return { id, type, content: 'See our work', url: 'https://', align: 'center', bgColor: '#1a1a1a', textColor: '#ffffff', radius: 10, paddingX: 24, paddingY: 14, zone: z };
  if (type === 'image') return { id, type, src: '', alt: '', align: 'center', zone: z };
  if (type === 'divider') return { id, type, zone: z };
  if (type === 'spacer') return { id, type, height: 24, zone: z };
  return { id, type, zone: z };
}

// The "Book a call" button, placed as the server places it (backend/src/email/builder.js): above the
// closing line ("Best,") when the last block ends with one, otherwise after the blocks, above the signature.
const SIGN_OFF = /(?:^|\n)[ \t]*\p{L}[\p{L} '’-]{0,24},[ \t]*$/u;
function splitSignOff(t) {
  const text = String(t ?? '').replace(/\s+$/, '');
  const m = SIGN_OFF.exec(text);
  return m ? { main: text.slice(0, m.index).replace(/\s+$/, ''), signOff: m[0].trim() } : { main: text, signOff: '' };
}
const bareLink = (u) => String(u || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/+$/, '');
// The server's colour helpers (backend/src/email/builder.js), so the preview shows what's sent.
function luminance(hex) {
  let h = String(hex || '').trim().replace(/^#/, '');
  if (h.length === 3 || h.length === 4) h = h.slice(0, 3).split('').map((c) => c + c).join('');
  const rgb = [0, 2, 4].map((i) => Number.parseInt(h.slice(i, i + 2), 16) / 255);
  if (!rgb.every(Number.isFinite)) return null;
  const lin = (c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
}
function readableOn(hex) {
  const l = luminance(hex);
  return l !== null && (l + 0.05) / 0.05 > 1.05 / (l + 0.05) ? '#000000' : '#ffffff';
}
const contrast = (a, b) => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};
// Small print on the email's background (the opt-out line and Unsubscribe): the quietest grey that reads at 4.5:1.
const SMALL_PRINT = { light: ['#6e675d', '#4f4a43', '#2e2b27', '#000000'], dark: ['#a39d93', '#c9c4bb', '#e8e4dc', '#ffffff'] };
function smallPrintOn(bg) {
  if (luminance(bg) === null) return SMALL_PRINT.light[0];
  const list = contrast('#ffffff', bg) > contrast('#000000', bg) ? SMALL_PRINT.dark : SMALL_PRINT.light;
  return list.find((c) => contrast(c, bg) >= 4.5) || list[list.length - 1];
}
// The faint box behind a preview placeholder: 8% grey over the colour behind it.
function greyBox(hex) {
  let h = String(hex || '').trim().replace(/^#/, '');
  if (h.length === 3 || h.length === 4) h = h.slice(0, 3).split('').map((c) => c + c).join('');
  const rgb = [0, 2, 4].map((i) => Number.parseInt(h.slice(i, i + 2), 16));
  if (!rgb.every(Number.isFinite)) return hex;
  return `#${rgb.map((v) => Math.round(127 * 0.08 + v * 0.92).toString(16).padStart(2, '0')).join('')}`;
}
// A button's colours, or what it's drawn in when it has none of its own: the accent, with white text, as the email sends it.
function buttonColours(b, accent) {
  return { bg: b.bgColor || accent, text: b.textColor || '#ffffff' };
}
// A button's size as the email sends it: whole pixels within the server's limits (cleanBuilder), or the default.
const BUTTON_SIZE = { radius: [0, 40, 10], paddingX: [4, 80, 24], paddingY: [4, 40, 14] };
function buttonSize(b, key) {
  const [lo, hi, d] = BUTTON_SIZE[key];
  const n = Number.parseInt(b[key], 10);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
}

// ── LiveEmailPreview ──────────────────────────────────────────────
// React-rendered email preview with click-to-select and inline text editing
export function LiveEmailPreview({ blocks, style, logo, footer, editId, onSelectBlock, onUpdateBlock, compliance }) {
  const s = Object.assign({}, DFLT_STYLE, style || {});
  const useCard = s.cardEnabled !== false;
  const cp = Math.max(0, parseInt(s.cardPadding, 10) || 0);
  const cr = Math.max(0, parseInt(s.cardRadius, 10) || 0);
  const cmt = Math.max(0, parseInt(s.cardMarginTop, 10) || 0);
  const allBlocks = blocks || [];
  const aboveBlocks = allBlocks.filter((b) => b.zone === 'above');
  const insideBlocks = allBlocks.filter((b) => !b.zone || b.zone === 'inside');
  const belowBlocks = allBlocks.filter((b) => b.zone === 'below');

  function renderBlock(b, keySuffix = '') {
    const al = b.align || 'left';
    const isActive = editId === b.id;
    // What's behind the block: the card for one inside it, the email's background for one above or below it.
    const behind = useCard && (!b.zone || b.zone === 'inside') ? s.cardColor : s.bgColor;
    const baseWrap = {
      outline: isActive ? '2px solid rgba(128,128,128,.9)' : '1px dashed transparent',
      outlineOffset: 2, borderRadius: 3, cursor: 'pointer', transition: 'outline .1s',
    };
    function wrap(inner, extra) {
      return (
        <div key={b.id + keySuffix} style={{ ...baseWrap, ...extra }}
          onClick={(e) => {
            e.stopPropagation();
            if (!isActive) onSelectBlock(b.id); // already active → let click land in contentEditable
          }}
          onMouseEnter={(e) => { if (!isActive) e.currentTarget.style.outline = '1px dashed rgba(128,128,128,.45)'; }}
          onMouseLeave={(e) => { if (!isActive) e.currentTarget.style.outline = '1px dashed transparent'; }}
        >{inner}</div>
      );
    }
    if (b.type === 'text') {
      const tt = b.textType || 'p';
      const sz = tt === 'h1' ? '28px' : tt === 'h2' ? '22px' : tt === 'h3' ? '16px' : '15px';
      const fw = tt !== 'p' ? 700 : 400;
      const Tag = tt === 'p' ? 'p' : tt;
      return wrap(
        <Tag contentEditable={isActive} suppressContentEditableWarning
          onBlur={(e) => { if (isActive) onUpdateBlock({ ...b, content: e.currentTarget.innerText }); }}
          style={{ fontFamily: s.font, color: b.color || s.textColor, fontSize: sz, fontWeight: fw,
            lineHeight: tt !== 'p' ? 1.3 : 1.7, margin: tt !== 'p' ? '0 0 12px' : '0 0 14px',
            textAlign: al, outline: 'none', display: 'block', cursor: isActive ? 'text' : 'pointer', whiteSpace: 'pre-wrap' }}
        >{b.content || ''}</Tag>,
      );
    }
    if (b.type === 'button') {
      const c = buttonColours(b, s.accentColor);
      return wrap(
        <div style={{ textAlign: al, margin: '8px 0 20px' }}>
          <span contentEditable={isActive} suppressContentEditableWarning
            onBlur={(e) => { if (isActive) onUpdateBlock({ ...b, content: e.currentTarget.textContent }); }}
            style={{ display: 'inline-block', background: c.bg, color: c.text,
              fontFamily: s.font, fontSize: 14, fontWeight: 600,
              padding: `${buttonSize(b, 'paddingY')}px ${buttonSize(b, 'paddingX')}px`,
              borderRadius: `${buttonSize(b, 'radius')}px`,
              lineHeight: 1, outline: 'none', cursor: isActive ? 'text' : 'pointer' }}
          >{b.content || 'Button'}</span>
        </div>,
      );
    }
    if (b.type === 'image') {
      if (!b.src) {
        // In a grey that reads on its box, over what's behind the block.
        return wrap(
          <div style={{ textAlign: 'center', padding: '18px 0', background: 'rgba(127,127,127,.08)',
            borderRadius: 4, fontSize: 12, color: smallPrintOn(greyBox(behind)) }}>No image set</div>,
        );
      }
      return wrap(
        <div style={{ textAlign: al, margin: '8px 0 16px' }}>
          <img src={b.src} alt={b.alt || ''} style={{ maxWidth: '100%', borderRadius: 6, display: 'inline-block' }} />
        </div>,
      );
    }
    if (b.type === 'divider') return wrap(
      <hr style={{ border: 'none', borderTop: '1px solid rgba(127,127,127,.25)', margin: '14px 0' }} />,
    );
    if (b.type === 'spacer') return wrap(
      <div style={{ height: b.height || 24, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        {isActive && <span style={{ fontSize: 10, color: smallPrintOn(behind), fontFamily: 'sans-serif' }}>{b.height || 24}px spacer</span>}
      </div>,
    );
    return null;
  }

  const logoEl = logo?.enabled && logo.src
    ? (
      <div style={{ textAlign: 'center', padding: '16px 0 8px' }}>
        <img src={logo.src} alt={logo.alt || 'Logo'} style={{ maxHeight: 60, maxWidth: 220, display: 'inline-block' }} />
      </div>
    )
    : null;
  // The booking button (Settings → Sender & signature), unless the email links to the booking page already.
  const bk = compliance?.booking;
  const booking = bk?.url && !allBlocks.some((b) => `${b.content || ''} ${b.url || ''}`.toLowerCase().includes(bareLink(bk.url))) ? bk : null;
  const ctaEl = booking
    ? (
      <div key="booking" style={{ textAlign: 'left', margin: '8px 0 20px' }}>
        <span title={booking.url} style={{ display: 'inline-block', background: s.accentColor, color: readableOn(s.accentColor), fontFamily: s.font, fontSize: 14, fontWeight: 600, padding: '12px 22px', borderRadius: 4, lineHeight: 1 }}>{booking.label || 'Book a call'}</span>
      </div>
    )
    : null;
  let lastIdx = insideBlocks.length - 1;
  while (lastIdx >= 0 && ['spacer', 'divider'].includes(insideBlocks[lastIdx].type)) lastIdx -= 1;
  const lastBlock = insideBlocks[lastIdx];
  // While the last block is being edited it shows whole, with the button under it.
  const ending = booking && lastBlock?.type === 'text' && editId !== lastBlock.id ? splitSignOff(lastBlock.content) : null;
  const insideEls = insideBlocks.map((b, i) => (ending?.signOff && i === lastIdx
    ? [ending.main ? renderBlock({ ...b, content: ending.main }, ':main') : null, ctaEl, renderBlock({ ...b, content: ending.signOff }, ':signoff')]
    : renderBlock(b)));
  const afterInside = ending?.signOff ? null : ctaEl;
  // The sign-off and the Spam Act footer are added on the server; shown here exactly where they'll go.
  const signatureEl = compliance?.signature
    ? <div style={{ marginTop: 18, fontFamily: s.font, fontSize: 14, lineHeight: 1.6, color: s.textColor, opacity: 0.85, whiteSpace: 'pre-wrap' }}>{compliance.signature}</div>
    : null;
  const footerEl = footer?.enabled && footer.content
    ? (
      <div style={{ marginTop: 20, paddingTop: 14, borderTop: '1px solid rgba(127,127,127,.18)',
        textAlign: 'center', fontFamily: s.font, fontSize: 12, color: smallPrintOn(useCard ? s.cardColor : s.bgColor), lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>
        {footer.content}
      </div>
    )
    : null;

  return (
    <div style={{ margin: 0, padding: 24, background: s.bgColor, minHeight: 420, boxSizing: 'border-box' }}>
      {aboveBlocks.length > 0 && (
        <div style={{ maxWidth: 600, margin: '0 auto' }}>
          {aboveBlocks.map((b) => renderBlock(b))}
        </div>
      )}
      {useCard
        ? (
          <div style={{ maxWidth: 600, margin: `${cmt}px auto 0`, background: s.cardColor, borderRadius: cr, padding: `${cp}px ${Math.round(cp * 1.1)}px` }}>
            {logoEl}{insideEls}{afterInside}{signatureEl}{footerEl}
          </div>
        )
        : (
          <div style={{ maxWidth: 600, margin: `${cmt}px auto 0` }}>
            {logoEl}{insideEls}{afterInside}{signatureEl}{footerEl}
          </div>
        )}
      {belowBlocks.length > 0 && (
        <div style={{ maxWidth: 600, margin: '0 auto' }}>
          {belowBlocks.map((b) => renderBlock(b))}
        </div>
      )}
      {allBlocks.length === 0 && (
        <div style={{ maxWidth: 600, margin: '0 auto', textAlign: 'center', paddingTop: 40, fontFamily: 'sans-serif', fontSize: 13, color: smallPrintOn(s.bgColor) }}>
          Add blocks to see preview
        </div>
      )}
      {compliance && (compliance.optOut || compliance.unsubscribe) && (
        <div style={{ maxWidth: 600, margin: '0 auto', padding: '18px 8px 0', textAlign: 'center', fontFamily: 'Arial, sans-serif', fontSize: 11, lineHeight: 1.5, color: smallPrintOn(s.bgColor) }}>
          {compliance.optOut}
          {compliance.optOut && compliance.unsubscribe && ' · '}
          {compliance.unsubscribe && <span style={{ textDecoration: 'underline' }}>Unsubscribe</span>}
        </div>
      )}
    </div>
  );
}

// ── ColorInput ────────────────────────────────────────────────────
export function ColorInput({ label, value, onChange }) {
  return (
    <div>
      {label && <div style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 5 }}>{label}</div>}
      <div style={{ display: 'flex', alignItems: 'center', gap: 7, background: 'var(--glass)', border: '1px solid var(--border)', borderRadius: 0, padding: '4px 9px' }}>
        <input type="color" value={/^#[0-9a-f]{6}$/i.test(value || '') ? value : '#000000'} onChange={(e) => onChange(e.target.value)} aria-label={label || 'Colour'}
          style={{ width: 20, height: 20, border: 'none', background: 'none', cursor: 'pointer', padding: 0, borderRadius: 3 }} />
        <input type="text" value={value || ''} onChange={(e) => onChange(e.target.value)} aria-label={`${label || 'Colour'} (hex code)`}
          style={{ background: 'transparent', border: 'none', color: 'var(--text)', fontSize: 12, fontFamily: 'monospace', width: 66, outline: 'none', boxShadow: 'none', padding: 0 }} />
      </div>
    </div>
  );
}

// ── AlignButtons ──────────────────────────────────────────────────
export function AlignBtns({ value, onChange }) {
  return (
    <div style={{ display: 'flex', gap: 3 }}>
      {['left', 'center', 'right'].map((a) => (
        <button key={a} type="button" onClick={() => onChange(a)} style={{
          flex: 1, padding: '5px 0', fontSize: 11, borderRadius: 0, border: value === a ? '1px solid var(--solid-edge)' : '1px solid var(--border)', cursor: 'pointer',
          background: value === a ? 'var(--solid)' : 'var(--glass)',
          color: value === a ? 'var(--on-solid)' : 'var(--muted)',
          textShadow: 'none',
          boxShadow: value === a ? 'var(--solid-shadow)' : 'none',
        }}>{a}</button>
      ))}
    </div>
  );
}

// ── BlockEditor ───────────────────────────────────────────────────
export function BlockEditor({ block, onChange, accent = DFLT_STYLE.accentColor }) {
  const upd = (p) => onChange({ ...block, ...p });
  const panelStyle = { padding: '14px 16px', background: 'rgba(var(--accent-rgb),.04)', borderTop: '1px solid var(--border-teal)' };
  const lbl = (t) => <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--teal)', letterSpacing: '.1em', marginBottom: 10 }}>EDITING: {t}</div>;
  const fieldLbl = (t) => <div style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 4 }}>{t}</div>;
  // Two columns where there's room (Templates), stacked in Send's narrow side panel.
  const grid2 = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 10 };
  // A button's size box: any number while typing (the preview shows the size sent), then that size once the box is left.
  const sizeBox = (key, label) => (
    <div>{fieldLbl(label)}<input aria-label={label} type="number" min={BUTTON_SIZE[key][0]} max={BUTTON_SIZE[key][1]}
      value={block[key] != null ? block[key] : BUTTON_SIZE[key][2]}
      onChange={(e) => upd({ [key]: e.target.value === '' ? '' : Number.parseInt(e.target.value, 10) })}
      onBlur={() => { const v = buttonSize(block, key); if (block[key] !== v) upd({ [key]: v }); }} style={{ width: '100%' }} /></div>
  );

  if (block.type === 'text') return (
    <div style={panelStyle}>
      {lbl('TEXT')}
      <div style={{ marginBottom: 10 }}>
        {fieldLbl('Type')}
        <select value={block.textType || 'p'} onChange={(e) => upd({ textType: e.target.value })} style={{ width: '100%' }} aria-label="Type">
          <option value="p">Paragraph</option>
          <option value="h1">Heading — H1 (Large)</option>
          <option value="h2">Heading — H2 (Medium)</option>
          <option value="h3">Heading — H3 (Small)</option>
        </select>
      </div>
      <div style={{ marginBottom: 10 }}>
        {fieldLbl('Content')}
        <textarea value={block.content || ''} onChange={(e) => upd({ content: e.target.value })} aria-label="Content"
          style={{ width: '100%', minHeight: 80, fontFamily: 'inherit', fontSize: 13, lineHeight: 1.6, resize: 'vertical' }} />
      </div>
      <div style={{ ...grid2, marginBottom: 10 }}>
        <div>{fieldLbl('Alignment')}<AlignBtns value={block.align || 'left'} onChange={(v) => upd({ align: v })} /></div>
        <div><ColorInput label="Color (blank = default)" value={block.color || ''} onChange={(v) => upd({ color: v })} /></div>
      </div>
    </div>
  );

  if (block.type === 'button') return (
    <div style={panelStyle}>
      {lbl('BUTTON')}
      <div style={{ ...grid2, marginBottom: 10 }}>
        <div>{fieldLbl('Button label')}<input aria-label="Button label" value={block.content || ''} onChange={(e) => upd({ content: e.target.value })} style={{ width: '100%' }} /></div>
        <div>{fieldLbl('Link (https://…)')}<input aria-label="Link" value={block.url || ''} onChange={(e) => upd({ url: e.target.value })} style={{ width: '100%' }} /></div>
      </div>
      <div style={{ ...grid2, marginBottom: 10 }}>
        <ColorInput label="Background" value={buttonColours(block, accent).bg} onChange={(v) => upd({ bgColor: v })} />
        <ColorInput label="Text color" value={buttonColours(block, accent).text} onChange={(v) => upd({ textColor: v })} />
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(64px, 1fr))', gap: 8, marginBottom: 10 }}>
        {sizeBox('radius', 'Radius (px)')}
        {sizeBox('paddingX', 'Padding X')}
        {sizeBox('paddingY', 'Padding Y')}
      </div>
      {fieldLbl('Alignment')}
      <AlignBtns value={block.align || 'center'} onChange={(v) => upd({ align: v })} />
    </div>
  );

  if (block.type === 'image') return (
    <div style={panelStyle}>
      {lbl('IMAGE')}
      <div style={{ marginBottom: 10 }}>
        {fieldLbl('Image URL')}
        <input aria-label="Image URL" value={block.src || ''} onChange={(e) => upd({ src: e.target.value })} placeholder="https://…" style={{ width: '100%' }} />
        <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 5, lineHeight: 1.5 }}>
          Use an https:// link to an image on your site. Images push cold email towards Promotions, so use one at most.
        </div>
      </div>
      <div style={grid2}>
        <div>{fieldLbl('Alt text')}<input aria-label="Alt text" value={block.alt || ''} onChange={(e) => upd({ alt: e.target.value })} style={{ width: '100%' }} /></div>
        <div>{fieldLbl('Alignment')}<AlignBtns value={block.align || 'center'} onChange={(v) => upd({ align: v })} /></div>
      </div>
    </div>
  );

  if (block.type === 'spacer') return (
    <div style={panelStyle}>
      {lbl('SPACER')}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        {fieldLbl('Height (px)')}
        <input aria-label="Height (px)" type="number" value={block.height || 24} onChange={(e) => upd({ height: parseInt(e.target.value, 10) || 0 })} style={{ width: 90 }} />
      </div>
    </div>
  );

  return null;
}

/** Inserts a merge tag at the caret of a textarea (falls back to appending). */
export function insertAtCaret(textarea, value, setValue, tag) {
  if (!textarea) { setValue((value || '') + tag); return; }
  const start = textarea.selectionStart ?? value.length;
  const end = textarea.selectionEnd ?? value.length;
  const next = value.slice(0, start) + tag + value.slice(end);
  setValue(next);
  requestAnimationFrame(() => {
    textarea.focus();
    textarea.setSelectionRange(start + tag.length, start + tag.length);
  });
}
