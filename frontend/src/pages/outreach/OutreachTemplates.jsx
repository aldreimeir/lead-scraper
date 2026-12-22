// Outreach → Templates: RawLeads' template list and full-page editor (Builder or plain text), and the
// library of files that emails can carry.
import { useRef, useState } from 'react';
import { api, get } from '../../api.js';
import {
  BUILDER_FONTS, DFLT_STYLE, DFLT_OUTREACH, MERGE_TAGS, LiveEmailPreview, ColorInput, BlockEditor, insertAtCaret, mkBlock,
} from './builder.jsx';

// A new design starts from the same quiet, light layout as Send's builder.
const starterBlocks = () => DFLT_OUTREACH.blocks.map((b) => ({ ...b, id: Math.random().toString(36).slice(2, 10) }));
import { ModeToggle, ReadingPane, FILL_BG } from './parts.jsx';
import { AttachmentPicker, AttachmentStrip, FileLibrary, FileMark, attachmentIds } from './attachments.jsx';

function TemplateEditor({ initial, meta, onSave, onCancel }) {
  const initData = (() => { try { return initial?.builder_json ? JSON.parse(initial.builder_json) : null; } catch { return null; } })();

  const [tmplName, setTmplName] = useState(initial?.name || '');
  // New templates start as plain text (it lands in Primary); a saved one opens the way it was made.
  const [rawMode, setRawMode] = useState(initial?.id ? !initData || Boolean(initData.rawMode) : true);
  const [subject, setSubject] = useState(initData?.subject || initial?.subject || '');
  const [rawBody, setRawBody] = useState(initial?.body || '');
  const [blocks, setBlocks] = useState(() => initData?.blocks || starterBlocks());
  const [style, setStyle] = useState({ ...DFLT_STYLE, ...(initData?.style || DFLT_OUTREACH.style) });
  const [logo, setLogo] = useState(initData?.logo || { enabled: false, src: '', alt: 'Logo' });
  const [footer, setFooter] = useState(initData?.footer || { enabled: false, content: 'Human Studios · Sydney' });
  const [attachments, setAttachments] = useState(initial?.attachments || []);
  const [editingIdx, setEditingIdx] = useState(null);
  const [cardFolderOpen, setCardFolderOpen] = useState(true);
  const [addZone, setAddZone] = useState('inside');
  const [dragIdx, setDragIdx] = useState(null);
  const [dropIdx, setDropIdx] = useState(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const [copied, setCopied] = useState('');
  const bodyRef = useRef(null);

  const editingId = editingIdx !== null ? (blocks[editingIdx]?.id || null) : null;

  function addBlock(type) {
    const nb = mkBlock(type, addZone);
    setBlocks((bs) => {
      if (addZone === 'above') {
        let pos = 0; bs.forEach((b, i) => { if (b.zone === 'above') pos = i + 1; });
        return [...bs.slice(0, pos), nb, ...bs.slice(pos)];
      }
      if (addZone === 'below') return [...bs, nb];
      const fp = bs.findIndex((b) => b.zone === 'below');
      return fp === -1 ? [...bs, nb] : [...bs.slice(0, fp), nb, ...bs.slice(fp)];
    });
    setEditingIdx(null);
  }
  function updateBlock(upd) { setBlocks((bs) => bs.map((b) => (b.id === upd.id ? upd : b))); }
  function moveBlock(from, to) {
    if (to < 0 || to >= blocks.length) return;
    setBlocks((bs) => { const n = [...bs]; const [it] = n.splice(from, 1); n.splice(to, 0, it); return n; });
    setEditingIdx(to);
  }
  function deleteBlock(idx) { setBlocks((bs) => bs.filter((_, i) => i !== idx)); setEditingIdx(null); }
  function handleDrop(targetIdx) {
    if (dragIdx === null || dragIdx === targetIdx) return;
    moveBlock(dragIdx, targetIdx);
    setDragIdx(null); setDropIdx(null);
  }

  async function save() {
    if (!tmplName.trim()) { setErr('Enter a template name'); return; }
    if (!subject.trim()) { setErr('Enter a subject line'); return; }
    setErr(''); setLoading(true);
    const body = rawMode ? rawBody : '';
    const builder_json = rawMode ? null : JSON.stringify({ rawMode: false, subject, blocks, style, logo, footer });
    const attachment_ids = attachmentIds(attachments);
    try {
      const saved = initial?.id
        ? await api(`/outreach/templates/${initial.id}`, { method: 'PUT', body: { name: tmplName.trim(), subject, body, builder_json, attachment_ids } })
        : await api('/outreach/templates', { method: 'POST', body: { name: tmplName.trim(), subject, body, builder_json, attachment_ids } });
      onSave(saved);
    } catch (e) { setErr(e.message); } finally { setLoading(false); }
  }

  function copyTag(tag) {
    navigator.clipboard?.writeText(tag).then(() => { setCopied(tag); setTimeout(() => setCopied(''), 1500); }).catch(() => {});
  }

  const typeColors = { heading: 'var(--signal-glow)', text: 'var(--text)', button: 'var(--done)', image: 'var(--cream-300)', divider: 'var(--muted)', spacer: 'var(--muted)' };
  const compliance = { signature: meta?.signature || '', optOut: meta?.opt_out || '', unsubscribe: meta?.unsubscribe_link, booking: meta?.booking || null };

  return (
    <div>
      {/* Header */}
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 16, flexWrap: 'wrap' }}>
        <button type="button" className="btn btn-sm" onClick={onCancel}>&larr; Back</button>
        <input value={tmplName} onChange={(e) => setTmplName(e.target.value)} placeholder="Template name" aria-label="Template name"
          style={{ flex: 1, minWidth: 150, maxWidth: 220 }} />
        <ModeToggle boxed rawMode={rawMode} onChange={setRawMode} />
        <button type="button" className="btn-teal" onClick={save} disabled={loading} style={{ padding: '7px 20px' }}>
          {loading ? <span className="spin" /> : 'Save template'}
        </button>
      </div>
      {err && <div className="err-bar" style={{ marginBottom: 12 }}>{err}</div>}

      {/* Subject */}
      <div style={{ marginBottom: 14 }}>
        <div style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 4 }}>Subject line</div>
        <input value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="e.g. A thought for {{business}}" aria-label="Subject line"
          style={{ width: '100%', maxWidth: rawMode ? 600 : 520 }} />
      </div>

      {rawMode ? (
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 6, flexWrap: 'wrap', gap: 6 }}>
            <div style={{ fontSize: 11, color: 'var(--muted)' }}>Email body (plain text)</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
              {MERGE_TAGS.map((tag) => (
                <button key={tag} type="button" className="chip" style={{ cursor: 'pointer', fontSize: 10 }}
                  onClick={() => insertAtCaret(bodyRef.current, rawBody, setRawBody, tag)}>{tag}</button>
              ))}
            </div>
          </div>
          <textarea ref={bodyRef} value={rawBody} onChange={(e) => setRawBody(e.target.value)} aria-label="Email body"
            placeholder={'Hi {{first_name|there}},\n\nI’m with Human Studios…'}
            style={{ width: '100%', minHeight: 300, fontFamily: 'inherit', fontSize: 13, lineHeight: 1.6, resize: 'vertical' }} />
          <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 6 }}>{meta?.booking ? `Your booking line (“${meta.booking.label}: …”) goes above “Best,”; your signature and an opt-out line are added below every email.` : 'Your signature and an opt-out line are added below every email.'}</div>
          <div style={{ maxWidth: 600, marginTop: 14 }}>
            <AttachmentPicker files={attachments} onChange={setAttachments} />
          </div>
        </div>
      ) : (
        <div className="builder-grid" style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) minmax(0,540px)', gap: 18, alignItems: 'start' }}>

          {/* ── Left: compose ── */}
          <div>
            {/* ADD BLOCK toolbar */}
            <div style={{ marginBottom: 12, padding: '8px 12px', background: 'var(--glass)', border: '1px solid var(--border)', borderRadius: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                <span style={{ fontSize: 10, fontWeight: 700, color: 'var(--muted)', letterSpacing: '.08em' }}>ADD BLOCK</span>
                <div style={{ display: 'flex', gap: 4 }}>
                  {[['above', '↑ Above'], ['inside', '■ Card'], ['below', '↓ Below']].map(([z, lbl]) => (
                    <button key={z} type="button" onClick={() => setAddZone(z)} style={{
                      padding: '3px 8px', fontSize: 9, fontWeight: 700, borderRadius: 4, cursor: 'pointer',
                      border: '1px solid', borderColor: addZone === z ? 'var(--solid-edge)' : 'var(--border)',
                      background: addZone === z ? FILL_BG : 'var(--glass)',
                      color: addZone === z ? 'var(--on-solid)' : 'var(--muted)',
                    }}>{lbl}</button>
                  ))}
                </div>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {[
                  { type: 'text', icon: 'T', label: 'Text' },
                  { type: 'image', icon: 'img', label: 'Image' },
                  { type: 'button', icon: 'btn', label: 'Button' },
                  { type: 'divider', icon: '—', label: 'Divider' },
                  { type: 'spacer', icon: '+', label: 'Spacer' },
                ].map((bt) => (
                  <button key={bt.type} type="button" onClick={() => addBlock(bt.type)} title={`Add ${bt.label.toLowerCase()}`}
                    style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '5px 10px', borderRadius: 0, background: 'var(--glass)', border: '1px solid var(--border)', cursor: 'pointer', fontSize: 12, color: 'var(--text)', transition: 'border-color .12s' }}
                    onMouseEnter={(e) => { e.currentTarget.style.borderColor = 'var(--teal)'; }}
                    onMouseLeave={(e) => { e.currentTarget.style.borderColor = 'var(--border)'; }}>
                    {bt.icon === 'btn'
                      ? <span style={{ background: 'var(--solid)', color: 'var(--on-solid)', borderRadius: 3, padding: '1px 6px', fontSize: 9, fontWeight: 800, letterSpacing: '.04em', lineHeight: '14px', textShadow: 'none', boxShadow: 'var(--solid-shadow)' }}>BUTTON</span>
                      : bt.icon === 'img'
                        ? <svg width="15" height="13" viewBox="0 0 15 13" fill="none" style={{ display: 'block', flexShrink: 0 }} aria-label="Image"><rect x="0.75" y="0.75" width="13.5" height="11.5" rx="1.5" stroke="currentColor" strokeWidth="1.4" /><circle cx="5" cy="4.5" r="1.5" fill="currentColor" /><path d="M1 11 5 7 8 10 10.5 7.5 14 11" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" /></svg>
                        : <><span style={{ fontWeight: 700, fontSize: 11, color: 'var(--teal)' }}>{bt.icon}</span>{' '}{bt.label}</>}
                  </button>
                ))}
              </div>
            </div>

            {/* Block list */}
            <div style={{ marginBottom: 14 }}>
              {blocks.length === 0 && (
                <div style={{ textAlign: 'center', color: 'var(--muted)', fontSize: 13, padding: '20px 0', border: '1px dashed var(--border)', borderRadius: 0 }}>
                  Click blocks above to add content
                </div>
              )}
              {(() => {
                const useCard = style.cardEnabled !== false;
                const withIdx = blocks.map((b, i) => ({ b, i }));
                const aboveBlocks = withIdx.filter(({ b }) => b.zone === 'above');
                const insideBlocks = withIdx.filter(({ b }) => !b.zone || b.zone === 'inside');
                const belowBlocks = withIdx.filter(({ b }) => b.zone === 'below');
                const renderRow = (block, idx) => (
                  <div key={block.id}
                    style={{
                      borderRadius: editingIdx === idx ? '8px 8px 0 0' : 8, marginBottom: editingIdx === idx ? 0 : 4,
                      border: `1px solid ${editingIdx === idx ? 'var(--teal)' : dropIdx === idx ? 'rgba(var(--accent-rgb),.45)' : 'var(--border)'}`,
                      background: editingIdx === idx ? 'rgba(var(--accent-rgb),.04)' : 'var(--glass)',
                      transition: 'border-color .1s', overflow: 'hidden',
                    }}
                    onDragOver={(e) => { e.preventDefault(); setDropIdx(idx); }}
                    onDrop={() => handleDrop(idx)}
                    onDragLeave={() => setDropIdx(null)}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', cursor: 'pointer' }}
                      onClick={() => setEditingIdx(editingIdx === idx ? null : idx)}>
                      <span draggable
                        onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; setDragIdx(idx); }}
                        onDragEnd={() => { setDragIdx(null); setDropIdx(null); }}
                        onClick={(e) => e.stopPropagation()}
                        style={{ cursor: 'grab', color: 'var(--muted)', fontSize: 15, padding: '0 2px', userSelect: 'none' }}>⠿</span>
                      <span style={{ fontSize: 10, fontWeight: 700, letterSpacing: '.07em', color: typeColors[block.type] || 'var(--muted)', minWidth: 50 }}>
                        {block.type.toUpperCase()}
                      </span>
                      <span style={{ flex: 1, fontSize: 12, color: 'var(--muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {block.type === 'divider' ? '────────' : block.type === 'spacer' ? `${block.height || 24}px` : block.type === 'image' ? (block.src ? 'Image' : 'No image set') : block.type === 'button' ? `${block.content || 'Button'} → ${block.url || ''}` : (block.content || '').slice(0, 55)}
                      </span>
                      <button type="button" aria-label="Move up" onClick={(e) => { e.stopPropagation(); moveBlock(idx, idx - 1); }} disabled={idx === 0}
                        style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--muted)', fontSize: 13, padding: '0 3px', opacity: idx === 0 ? 0.25 : 1 }}>↑</button>
                      <button type="button" aria-label="Move down" onClick={(e) => { e.stopPropagation(); moveBlock(idx, idx + 1); }} disabled={idx === blocks.length - 1}
                        style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--muted)', fontSize: 13, padding: '0 3px', opacity: idx === blocks.length - 1 ? 0.25 : 1 }}>↓</button>
                      <button type="button" aria-label="Delete block" onClick={(e) => { e.stopPropagation(); deleteBlock(idx); }}
                        style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--err-ink)', fontSize: 16, padding: '0 3px' }}>×</button>
                    </div>
                    {editingIdx === idx && <BlockEditor block={block} onChange={updateBlock} accent={style.accentColor} />}
                  </div>
                );
                if (!useCard) return blocks.map((b, i) => renderRow(b, i));
                const folderOpen = cardFolderOpen && insideBlocks.length > 0;
                return (
                  <>
                    {aboveBlocks.map(({ b, i }) => renderRow(b, i))}
                    <div style={{ marginBottom: 4 }}>
                      <div onClick={() => setCardFolderOpen((o) => !o)} style={{
                        display: 'flex', alignItems: 'center', gap: 6, padding: '5px 10px',
                        borderRadius: folderOpen ? '7px 7px 0 0' : 7,
                        border: '1px solid var(--border)', background: 'var(--glass)', cursor: 'pointer',
                      }}>
                        <span style={{ fontSize: 9, color: 'var(--muted)', display: 'inline-block', transition: 'transform .15s', transform: cardFolderOpen ? 'rotate(90deg)' : 'none' }}>▶</span>
                        <span style={{ fontSize: 9, fontWeight: 700, letterSpacing: '.12em', color: 'var(--muted)' }}>CARD</span>
                        {insideBlocks.length > 0 && <span style={{ fontSize: 10, color: 'var(--muted)', marginLeft: 2 }}>{insideBlocks.length}</span>}
                        <div style={{ flex: 1 }} />
                        {insideBlocks.length === 0 && <span style={{ fontSize: 10, color: 'var(--muted)' }}>empty</span>}
                      </div>
                      {folderOpen && (
                        <div style={{ borderLeft: '1px solid var(--border)', borderRight: '1px solid var(--border)', borderBottom: '1px solid var(--border)', borderRadius: '0 0 7px 7px', padding: '4px 4px 0' }}>
                          {insideBlocks.map(({ b, i }) => renderRow(b, i))}
                        </div>
                      )}
                    </div>
                    {belowBlocks.length > 0 && <div style={{ height: 1, background: 'var(--border)', opacity: 0.3, margin: '2px 0 4px' }} />}
                    {belowBlocks.map(({ b, i }) => renderRow(b, i))}
                  </>
                );
              })()}
            </div>

            {/* EMAIL STYLING */}
            <div style={{ background: 'var(--glass)', border: '1px solid var(--border)', borderRadius: 0, padding: '14px 16px', marginBottom: 10 }}>
              <div style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.1em', color: 'var(--muted)', marginBottom: 12 }}>Email Styling</div>
              <div style={{ marginBottom: 12 }}>
                <div style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 5 }}>Font</div>
                <select value={style.font} onChange={(e) => setStyle((s) => ({ ...s, font: e.target.value }))} style={{ width: '100%' }} aria-label="Font">
                  {BUILDER_FONTS.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
                </select>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 12 }}>
                <ColorInput label="Text color" value={style.textColor} onChange={(v) => setStyle((s) => ({ ...s, textColor: v }))} />
                <ColorInput label="Background" value={style.bgColor} onChange={(v) => setStyle((s) => ({ ...s, bgColor: v }))} />
                <ColorInput label="Accent / link" value={style.accentColor} onChange={(v) => setStyle((s) => ({ ...s, accentColor: v }))} />
              </div>
              <div style={{ paddingTop: 10, marginBottom: 12, borderTop: '1px solid var(--border)' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                  <span style={{ fontSize: 11, color: 'var(--muted)' }}>Card</span>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                    <input type="checkbox" checked={style.cardEnabled !== false} onChange={(e) => setStyle((s) => ({ ...s, cardEnabled: e.target.checked }))} style={{ accentColor: 'var(--teal)', width: 14, height: 14 }} />
                    <span style={{ fontSize: 11, color: 'var(--muted)' }}>{style.cardEnabled !== false ? 'On' : 'Off'}</span>
                  </label>
                </div>
                {style.cardEnabled !== false && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <ColorInput label="Card color" value={style.cardColor} onChange={(v) => setStyle((s) => ({ ...s, cardColor: v }))} />
                    <Range label="Padding" value={style.cardPadding ?? 32} max={80} step={4} onChange={(v) => setStyle((s) => ({ ...s, cardPadding: v }))} />
                    <Range label="Radius" value={style.cardRadius ?? 12} max={32} step={2} onChange={(v) => setStyle((s) => ({ ...s, cardRadius: v }))} />
                  </div>
                )}
                <div style={{ marginTop: 8 }}>
                  <Range label="Space above card" value={style.cardMarginTop ?? 0} max={120} step={4} onChange={(v) => setStyle((s) => ({ ...s, cardMarginTop: v }))} />
                </div>
              </div>
              <div style={{ display: 'flex', gap: 20 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 13, cursor: 'pointer' }}>
                  <input type="checkbox" checked={logo.enabled} onChange={(e) => setLogo((l) => ({ ...l, enabled: e.target.checked }))} style={{ accentColor: 'var(--teal)', width: 14, height: 14 }} />
                  Show logo
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 13, cursor: 'pointer' }}>
                  <input type="checkbox" checked={footer.enabled} onChange={(e) => setFooter((f) => ({ ...f, enabled: e.target.checked }))} style={{ accentColor: 'var(--teal)', width: 14, height: 14 }} />
                  Show footer
                </label>
              </div>
            </div>

            {/* Logo panel */}
            {logo.enabled && (
              <div style={{ background: 'var(--glass)', border: '1px solid var(--border)', borderRadius: 0, padding: '14px 16px', marginBottom: 10 }}>
                <div style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.1em', color: 'var(--muted)', marginBottom: 10 }}>Logo</div>
                {/^https:\/\//i.test(logo.src || '') && <img src={logo.src} alt="Logo" style={{ maxHeight: 48, maxWidth: 160, marginBottom: 10, display: 'block', borderRadius: 4 }} />}
                <input value={logo.src || ''} onChange={(e) => setLogo((l) => ({ ...l, src: e.target.value }))} placeholder="https://…" style={{ width: '100%', marginBottom: 4 }} aria-label="Logo link" />
                <div style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 8 }}>An https:// link to the logo on your website.</div>
                <div style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 4 }}>Alt text</div>
                <input value={logo.alt || ''} onChange={(e) => setLogo((l) => ({ ...l, alt: e.target.value }))} style={{ width: '100%' }} aria-label="Logo alt text" />
              </div>
            )}

            {/* Footer panel */}
            {footer.enabled && (
              <div style={{ background: 'var(--glass)', border: '1px solid var(--border)', borderRadius: 0, padding: '14px 16px', marginBottom: 10 }}>
                <div style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.1em', color: 'var(--muted)', marginBottom: 10 }}>Footer</div>
                <textarea value={footer.content || ''} onChange={(e) => setFooter((f) => ({ ...f, content: e.target.value }))} aria-label="Footer text"
                  placeholder={'Human Studios\nSydney'}
                  style={{ width: '100%', minHeight: 72, fontFamily: 'inherit', fontSize: 12, lineHeight: 1.6, resize: 'vertical' }} />
              </div>
            )}

            {/* Files */}
            <div style={{ marginBottom: 10 }}>
              <AttachmentPicker files={attachments} onChange={setAttachments} />
            </div>

            {/* Merge tags */}
            <div style={{ marginTop: 6 }}>
              <div style={{ fontSize: 10, color: 'var(--muted)', marginBottom: 5 }}>Merge tags — {copied ? `copied ${copied}` : 'click to copy'}</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                {MERGE_TAGS.map((tag) => (
                  <button key={tag} type="button" className="chip" style={{ cursor: 'pointer', fontSize: 10 }} onClick={() => copyTag(tag)}>{tag}</button>
                ))}
              </div>
            </div>
          </div>

          {/* ── Right: preview ── */}
          <div style={{ position: 'sticky', top: 16 }}>
            <div style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.08em', color: 'var(--muted)', marginBottom: 8, display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--signal-glow)', display: 'inline-block' }} />
              Preview — <span style={{ fontWeight: 400, textTransform: 'none', letterSpacing: 0 }}>click to select · type to edit</span>
            </div>
            <ReadingPane compact subject="Email Preview" fromName={meta?.sender?.name} fromEmail={meta?.sender?.email}
              bodyStyle={{ maxHeight: 'calc(100vh - 320px)', minHeight: 380 }} onBodyClick={() => setEditingIdx(null)}>
              <LiveEmailPreview
                blocks={blocks} style={style} logo={logo} footer={footer}
                editId={editingId}
                onSelectBlock={(id) => setEditingIdx(blocks.findIndex((b) => b.id === id))}
                onUpdateBlock={(upd) => updateBlock(upd)}
                compliance={compliance}
              />
              {attachments.length > 0 && <div style={{ background: '#fff', padding: '0 24px 24px' }}><AttachmentStrip files={attachments} /></div>}
            </ReadingPane>
          </div>
        </div>
      )}
    </div>
  );
}

function Range({ label, value, max, step, onChange }) {
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
        <span style={{ fontSize: 11, color: 'var(--muted)' }}>{label}</span>
        <span style={{ fontSize: 11, color: 'var(--cream-100)', fontVariantNumeric: 'tabular-nums' }}>{value}px</span>
      </div>
      <input type="range" min={0} max={max} step={step} value={value} aria-label={label}
        style={{ '--fill': `${(value / max) * 100}%`, width: '100%' }} onChange={(e) => onChange(Number(e.target.value))} />
    </div>
  );
}

export default function OutreachTemplates({ templates, setTemplates, meta }) {
  const [editing, setEditing] = useState(null);
  const [err, setErr] = useState('');
  // A file renamed or deleted in the library changes the templates that carry it.
  const reloadTemplates = () => get('/outreach/templates').then(setTemplates).catch(() => {});

  async function del(id) {
    if (!window.confirm('Delete this template?')) return;
    try {
      await api(`/outreach/templates/${id}`, { method: 'DELETE' });
      setTemplates((ts) => ts.filter((t) => t.id !== id));
    } catch (e) { setErr(e.message); }
  }

  if (editing !== null) {
    return (
      <TemplateEditor
        initial={editing.id ? editing : null}
        meta={meta}
        onSave={(saved) => {
          if (editing.id) setTemplates((ts) => ts.map((t) => (t.id === saved.id ? saved : t)));
          else setTemplates((ts) => [saved, ...ts]);
          setEditing(null);
        }}
        onCancel={() => setEditing(null)}
      />
    );
  }

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
        <span style={{ color: 'var(--muted)', fontSize: 13 }}>{templates.length} template{templates.length !== 1 ? 's' : ''}</span>
        <button type="button" className="btn-teal" style={{ padding: '7px 18px' }} onClick={() => setEditing({})}>+ New template</button>
      </div>
      {err && <div className="err-bar">{err}</div>}
      {!templates.length
        ? <div className="empty"><p>No templates yet — create your first one.</p></div>
        : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {templates.map((t) => (
              <div key={t.id} className="glass" style={{ padding: '14px 18px', display: 'flex', alignItems: 'center', gap: 12 }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 600, marginBottom: 3, display: 'flex', alignItems: 'center', gap: 8 }}>
                    {t.name}
                    {t.builder_json
                      ? <span style={{ fontSize: 10, background: 'rgba(var(--accent-rgb),.08)', color: 'var(--teal)', padding: '1px 6px', borderRadius: 4, fontWeight: 700 }}>BUILDER</span>
                      : <span style={{ fontSize: 10, background: 'var(--glass)', color: 'var(--muted)', padding: '1px 6px', borderRadius: 4, fontWeight: 700 }}>PLAIN</span>}
                    <FileMark count={t.attachments?.length} names={t.attachments?.map((f) => f.filename)} />
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.subject}</div>
                </div>
                <button type="button" className="btn btn-sm" onClick={() => setEditing(t)}>Edit</button>
                <button type="button" className="btn btn-sm" style={{ color: 'var(--red)' }} onClick={() => del(t.id)}>Delete</button>
              </div>
            ))}
          </div>
        )}
      <FileLibrary onTemplatesChanged={reloadTemplates} />
    </div>
  );
}
