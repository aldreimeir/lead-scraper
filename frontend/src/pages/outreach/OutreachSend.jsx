// Outreach → Send Emails: RawLeads' composer (template bar, subject + Builder / Plain Text, two-panel editor
// with a live preview, recipients table, Send / Send Test) on the Human Studios engine. Plain text is the
// default. "Send to N leads" queues the emails; they go out one at a time in Sydney business hours.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, qs, SLOW } from '../../api.js';
import {
  BUILDER_FONTS, DFLT_STYLE, DFLT_OUTREACH, MERGE_TAGS, mkBlock, LiveEmailPreview, ColorInput, BlockEditor,
  loadOutreachDraft, saveOutreachDraft, clearOutreachDraft, insertAtCaret,
} from './builder.jsx';
import {
  SRC_ICON, srcCellClass, ModeToggle, MergeTag, panelLabel, ReadingPane, PlainEmailBody, InboxCheck, FILL_BG, fmtWhen,
} from './parts.jsx';
import { AttachmentPicker, AttachmentStrip, attachmentIds, formatBytes } from './attachments.jsx';

const TIER_LABEL = { luxury: 'Luxury', premium: 'Premium', mid: 'Mid-market', civic: 'Civic' };
const blockLabels = { text: 'Text', button: 'Button', image: 'Image', divider: 'Divider', spacer: 'Spacer' };

export default function OutreachSend({ smtp, meta, templates, setTemplates }) {
  // ── Builder state — initialised from the localStorage draft, else the default email ──
  const init = useMemo(loadOutreachDraft, []);
  const [blocks, setBlocks] = useState(() => (init.blocks || DFLT_OUTREACH.blocks).map((b) => ({ ...b })));
  const [editId, setEditId] = useState(null);
  const [dragIdx, setDragIdx] = useState(null);
  const [cardFolderOpen, setCardFolderOpen] = useState(true);
  const [addZone, setAddZone] = useState('inside');
  const [rawMode, setRawMode] = useState(init.rawMode ?? true);
  const [rawBody, setRawBody] = useState(init.rawBody ?? DFLT_OUTREACH.rawBody);
  const [subject, setSubject] = useState(init.subject ?? DFLT_OUTREACH.subject);
  const [style, setStyle] = useState({ ...DFLT_STYLE, ...(init.style || DFLT_OUTREACH.style) });
  const [logo, setLogo] = useState(init.logo || DFLT_OUTREACH.logo);
  const [footer, setFooter] = useState(init.footer || DFLT_OUTREACH.footer);
  const [followUp, setFollowUp] = useState({ ...DFLT_OUTREACH.followUp, ...(init.followUp || {}) });
  // Files on the first email (the follow-up is a short reply in the same thread, without them).
  const [attachments, setAttachments] = useState(() => (Array.isArray(init.attachments) ? init.attachments : []));
  const bodyRef = useRef(null);

  // Auto-save the draft (debounced 600 ms, and once more when leaving the tab).
  const draft = { subject, rawMode, rawBody, blocks, style, logo, footer, followUp, attachments };
  const draftRef = useRef(draft);
  draftRef.current = draft;
  useEffect(() => {
    const t = setTimeout(() => saveOutreachDraft(draftRef.current), 600);
    return () => clearTimeout(t);
  }, [subject, rawMode, rawBody, blocks, style, logo, footer, followUp, attachments]);
  useEffect(() => () => saveOutreachDraft(draftRef.current), []);

  function loadTemplate(tmpl) {
    if (!tmpl) return;
    try {
      const data = tmpl.builder_json ? JSON.parse(tmpl.builder_json) : null;
      if (data && !data.rawMode) {
        setSubject(data.subject || tmpl.subject || '');
        setRawMode(false);
        setBlocks((data.blocks || []).map((b) => ({ ...b })));
        setStyle({ ...DFLT_STYLE, ...(data.style || {}) });
        setLogo(data.logo || { enabled: false, src: '', alt: 'Logo' });
        setFooter(data.footer || { enabled: false, content: '' });
      } else {
        setSubject(tmpl.subject || '');
        setRawMode(true);
        setRawBody(tmpl.body || '');
      }
      setAttachments(tmpl.attachments || []);
      setEditId(null);
    } catch { /* unreadable template: leave the composer as it is */ }
  }
  function resetDraft() {
    setBlocks(DFLT_OUTREACH.blocks.map((b) => ({ ...b })));
    setSubject(DFLT_OUTREACH.subject);
    setRawBody(DFLT_OUTREACH.rawBody);
    setStyle({ ...DFLT_STYLE, ...DFLT_OUTREACH.style });
    setLogo(DFLT_OUTREACH.logo);
    setFooter(DFLT_OUTREACH.footer);
    setFollowUp(DFLT_OUTREACH.followUp);
    setAttachments([]);
    setRawMode(true);
    setEditId(null);
    clearOutreachDraft();
  }

  function updBlock(id, patch) { setBlocks((bs) => bs.map((b) => (b.id === id ? { ...b, ...patch } : b))); }
  function delBlock(id) { setBlocks((bs) => bs.filter((b) => b.id !== id)); if (editId === id) setEditId(null); }
  function addBlock(type) {
    const b = mkBlock(type, addZone);
    setBlocks((bs) => {
      if (addZone === 'above') {
        let pos = 0; bs.forEach((x, i) => { if (x.zone === 'above') pos = i + 1; });
        return [...bs.slice(0, pos), b, ...bs.slice(pos)];
      }
      if (addZone === 'below') return [...bs, b];
      const fp = bs.findIndex((x) => x.zone === 'below');
      return fp === -1 ? [...bs, b] : [...bs.slice(0, fp), b, ...bs.slice(fp)];
    });
    setEditId(b.id);
  }
  function onDragStart(e, i) { setDragIdx(i); e.dataTransfer.effectAllowed = 'move'; }
  function onDragOver(e, i) {
    e.preventDefault();
    if (dragIdx === null || dragIdx === i) return;
    const bs = [...blocks]; const [r] = bs.splice(dragIdx, 1); bs.splice(i, 0, r);
    setBlocks(bs); setDragIdx(i);
  }
  function onDragEnd() { setDragIdx(null); }

  function insertTag(tag) {
    if (rawMode) { insertAtCaret(bodyRef.current, rawBody, setRawBody, tag); return; }
    if (editId) {
      const b = blocks.find((x) => x.id === editId);
      if (b && (b.type === 'text' || b.type === 'button')) updBlock(editId, { content: (b.content || '') + tag });
    }
  }

  // ── Leads ─────────────────────────────────────────────────────────
  const [params, setParams] = useSearchParams();
  const [includeIds, setIncludeIds] = useState(() => (params.get('leads') || '').split(',').map(Number).filter((n) => n > 0));
  const [leads, setLeads] = useState([]);
  const [counts, setCounts] = useState({ total: 0, ready: 0 });
  const [loadingLeads, setLoadingLeads] = useState(false);
  const [search, setSearch] = useState('');
  const [source, setSource] = useState('all');
  const [sector, setSector] = useState('');
  const [show, setShow] = useState('ready');
  const [selectedIds, setSelectedIds] = useState(() => new Set(includeIds));
  const [handoffNote, setHandoffNote] = useState('');
  const handoffPending = useRef(includeIds.length > 0);
  const timer = useRef(null);
  const seq = useRef(0);
  const seen = useRef(new Map()); // every lead the list has shown, so picks stay known after a new search

  // Leads picked on the Leads page arrive as ?leads=1,2,3: select them, then tidy the address bar.
  useEffect(() => {
    if (params.get('leads')) setParams((p) => { p.delete('leads'); return p; }, { replace: true });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const fetchLeads = useCallback((s = search, src = source, sec = sector, sh = show, inc = includeIds) => {
    const id = ++seq.current;
    setLoadingLeads(true);
    api(`/outreach/recipients${qs({ search: s.trim(), source: src === 'all' ? '' : src, sector: sec, show: sh === 'all' ? 'all' : '', include: inc })}`)
      .then((d) => {
        if (id !== seq.current) return;
        (d.leads || []).forEach((l) => seen.current.set(l.id, l));
        setLeads(d.leads || []);
        setCounts({ total: d.total || 0, ready: d.ready || 0 });
        // Leads picked on the Leads page: keep the ones that can be emailed, and say why the rest were left out.
        if (handoffPending.current) {
          handoffPending.current = false;
          const found = new Map((d.leads || []).map((l) => [l.id, l]));
          const keep = includeIds.filter((x) => found.get(x)?.ready);
          const why = {};
          includeIds.forEach((x) => { if (!found.get(x)?.ready) { const r = found.get(x)?.blocked || 'Lead not found'; why[r] = (why[r] || 0) + 1; } });
          const left = includeIds.length - keep.length;
          setSelectedIds(new Set(keep));
          if (left) setHandoffNote(`${left} of the ${includeIds.length} leads you picked can’t be emailed right now, so they aren’t selected: ${Object.entries(why).map(([r, c]) => `${c} × ${r.toLowerCase()}`).join(', ')}.`);
        }
      })
      .catch(() => {})
      .finally(() => { if (id === seq.current) setLoadingLeads(false); });
  }, [search, source, sector, show, includeIds]);
  useEffect(() => { fetchLeads(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  function onSearch(v) {
    setSearch(v); clearTimeout(timer.current);
    timer.current = setTimeout(() => fetchLeads(v), 350);
  }
  const byId = useMemo(() => new Map(leads.map((l) => [l.id, l])), [leads]);
  const selectable = leads.filter((l) => l.ready);
  const allSelected = selectable.length > 0 && selectable.every((l) => selectedIds.has(l.id));
  function toggleLead(l) {
    if (!l.ready && !selectedIds.has(l.id)) return;
    setSelectedIds((s) => { const n = new Set(s); if (n.has(l.id)) n.delete(l.id); else n.add(l.id); return n; });
  }
  function toggleAll() {
    setSelectedIds((s) => {
      const n = new Set(s);
      if (allSelected) selectable.forEach((l) => n.delete(l.id)); else selectable.forEach((l) => n.add(l.id));
      return n;
    });
  }

  // ── Preview: the server renders the email exactly as one lead will get it ──
  const selectedList = [...selectedIds];
  const [previewIdx, setPreviewIdx] = useState(0);
  const previewLeadId = selectedList.length ? selectedList[Math.min(previewIdx, selectedList.length - 1)] : null;
  const [previewStep, setPreviewStep] = useState(1);
  const [preview, setPreview] = useState(null);
  const [previewErr, setPreviewErr] = useState('');
  const [previewing, setPreviewing] = useState(false);
  const previewSeq = useRef(0);

  const payload = useCallback(() => ({
    subject,
    mode: rawMode ? 'plain' : 'builder',
    body: rawMode ? rawBody : '',
    builder: rawMode ? null : { rawMode: false, subject, blocks, style, logo, footer },
    follow_up: followUp.enabled ? { enabled: true, delay_days: followUp.delay_days, body: followUp.body } : { enabled: false },
    attachment_ids: attachmentIds(attachments),
  }), [subject, rawMode, rawBody, blocks, style, logo, footer, followUp, attachments]);

  const step = followUp.enabled ? previewStep : 1;
  useEffect(() => {
    const id = ++previewSeq.current;
    setPreviewing(true);
    const t = setTimeout(() => {
      api('/outreach/preview', { method: 'POST', body: { ...payload(), lead_id: previewLeadId, step } })
        .then((p) => { if (id === previewSeq.current) { setPreview(p); setPreviewErr(''); } })
        .catch((e) => { if (id === previewSeq.current) { setPreviewErr(e.message); } })
        .finally(() => { if (id === previewSeq.current) setPreviewing(false); });
    }, 450);
    return () => clearTimeout(t);
  }, [payload, previewLeadId, step]);

  // ── Send ──────────────────────────────────────────────────────────
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState(null);
  const [err, setErr] = useState('');
  const [showSave, setShowSave] = useState(false);
  const [tmplName, setTmplName] = useState('');
  const [savingTmpl, setSavingTmpl] = useState(false);
  const [showTest, setShowTest] = useState(false);
  const [testEmail, setTestEmail] = useState('');
  const [sendingTest, setSendingTest] = useState(false);
  const [testOk, setTestOk] = useState(null);
  const fromEmail = smtp?.mailbox_email || smtp?.from_email || meta?.sender?.email || 'hello@humanstudios.co';
  const fromName = meta?.sender?.name || smtp?.from_name || 'Human Studios';

  const sameWording = sameWordingWarning(`${subject}\n${rawMode ? rawBody : JSON.stringify(blocks)}`,
    selectedList.map((id) => seen.current.get(id)).filter(Boolean), selectedList.length);

  async function send() {
    if (!smtp?.ready) { setErr(`Connect ${fromEmail} first (Outreach → Settings).`); return; }
    if (!selectedIds.size) { setErr('Select at least one lead'); return; }
    if (!subject.trim()) { setErr('Add a subject line'); return; }
    const n = selectedIds.size;
    const files = attachments.length
      ? `\n\nEach first email carries ${attachments.length === 1 ? `“${attachments[0].filename}”` : `${attachments.length} files`} (${formatBytes(attachments.reduce((t, f) => t + f.size, 0))}).`
      : '';
    if (!window.confirm(`Queue ${n} email${n !== 1 ? 's' : ''} from ${fromEmail}?\n\nThey go out one at a time during sending hours. You can cancel any that haven't gone yet from History.${files}${sameWording ? `\n\n⚠ ${sameWording}` : ''}`)) return;
    setErr(''); setSending(true); setResult(null);
    try {
      const r = await api('/outreach/send', { method: 'POST', body: { lead_ids: selectedList, ...payload() }, ...SLOW });
      setResult(r);
      setSelectedIds(new Set()); setIncludeIds([]); setPreviewIdx(0); setHandoffNote('');
      fetchLeads(search, source, sector, show, []);
    } catch (e) {
      setErr(e.message);
      if (e.data?.skipped?.length) setResult({ queued: 0, skipped: e.data.skipped, skipped_total: e.data.skipped.reduce((s, x) => s + x.count, 0) });
    } finally { setSending(false); }
  }

  async function saveTemplate(e) {
    e.preventDefault();
    if (!tmplName.trim()) return;
    setSavingTmpl(true);
    try {
      const builder_json = rawMode ? null : JSON.stringify({ rawMode: false, subject, blocks, style, logo, footer });
      const saved = await api('/outreach/templates', {
        method: 'POST', body: { name: tmplName.trim(), subject, body: rawMode ? rawBody : '', builder_json, attachment_ids: attachmentIds(attachments) },
      });
      setTemplates((ts) => [saved, ...ts]);
      setTmplName(''); setShowSave(false);
    } catch (ex) { setErr(ex.message); } finally { setSavingTmpl(false); }
  }

  async function sendTest(e) {
    e.preventDefault();
    if (!smtp?.ready) { setErr(`Connect ${fromEmail} first (Outreach → Settings).`); return; }
    if (!testEmail.trim()) return;
    setSendingTest(true); setTestOk(null); setErr('');
    try {
      const r = await api('/outreach/send-test', { method: 'POST', body: { to_email: testEmail.trim(), ...payload(), lead_id: previewLeadId }, ...SLOW });
      setTestOk(r);
      setTimeout(() => setTestOk(null), 6000);
    } catch (ex) { setErr(ex.message); } finally { setSendingTest(false); }
  }

  const compliance = { signature: meta?.signature || '', optOut: meta?.opt_out || '', unsubscribe: meta?.unsubscribe_link, booking: meta?.booking || null };
  const previewLead = previewLeadId ? byId.get(previewLeadId) : null;
  const previewName = preview?.lead?.business_name || previewLead?.business_name || meta?.sample_lead?.company || 'a sample lead';
  const showServerText = rawMode || step === 2;

  return (
    <div>
      {/* ── Template selector + Save ── */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 10, fontWeight: 700, letterSpacing: '.12em', color: 'var(--muted)', flexShrink: 0 }}>TEMPLATE</span>
        {templates.length > 0 && (
          <select style={{ maxWidth: 240, fontSize: 13 }} defaultValue="" aria-label="Load a template"
            onChange={(e) => { const t = templates.find((x) => String(x.id) === e.target.value); loadTemplate(t); e.target.value = ''; }}>
            <option value="" disabled>Load a template…</option>
            {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        )}
        <button type="button" className="btn btn-sm" style={{ fontSize: 11, opacity: 0.65 }} onClick={resetDraft}>Reset</button>
        <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 8 }}>
          {!showSave ? (
            <button type="button" className="btn btn-sm" onClick={() => setShowSave(true)}>Save as Template</button>
          ) : (
            <form onSubmit={saveTemplate} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input style={{ fontSize: 13, maxWidth: 200 }} placeholder="Template name…" value={tmplName} onChange={(e) => setTmplName(e.target.value)} autoFocus />
              <button type="submit" className="btn btn-sm btn-teal" disabled={savingTmpl}>{savingTmpl ? '…' : 'Save'}</button>
              <button type="button" className="btn btn-sm" onClick={() => setShowSave(false)}>✕</button>
            </form>
          )}
        </div>
      </div>

      {/* ── Subject + mode toggle ── */}
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 16, flexWrap: 'wrap' }}>
        <input placeholder="Subject line…" value={subject} onChange={(e) => setSubject(e.target.value)} style={{ flex: 1, minWidth: 240, fontSize: 14 }} aria-label="Subject line" />
        <ModeToggle rawMode={rawMode} onChange={(raw) => { setRawMode(raw); setPreviewStep(1); }} />
      </div>
      {!rawMode && (
        <div style={{ fontSize: 12, color: 'var(--muted)', margin: '-6px 0 14px', lineHeight: 1.5 }}>
          Designed emails are more likely to land in Gmail’s Promotions tab than plain text. Plain text is recommended for first contact.
        </div>
      )}

      {/* ── Two-panel builder ── */}
      <div className="builder-grid" style={{ display: 'grid', gridTemplateColumns: '260px 1fr', gap: 16, marginBottom: 20, alignItems: 'start' }}>

        {/* Left: controls */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0 }}>
          {!rawMode && (
            <div className="glass" style={{ padding: 14 }}>
              <div style={{ ...panelLabel, marginBottom: 8 }}>ADD BLOCK</div>
              <div style={{ display: 'flex', gap: 4, marginBottom: 10 }}>
                {[['above', '↑ Above'], ['inside', '■ Card'], ['below', '↓ Below']].map(([z, lbl]) => (
                  <button key={z} type="button" onClick={() => setAddZone(z)} style={{
                    flex: 1, padding: '4px 0', fontSize: 10, fontWeight: 700, borderRadius: 0, cursor: 'pointer',
                    border: '1px solid', borderColor: addZone === z ? 'var(--solid-edge)' : 'var(--border)',
                    background: addZone === z ? FILL_BG : 'var(--glass)',
                    color: addZone === z ? 'var(--on-solid)' : 'var(--muted)',
                    textShadow: 'none',
                    boxShadow: addZone === z ? 'var(--solid-shadow)' : 'none',
                  }}>{lbl}</button>
                ))}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: 6 }}>
                {Object.entries(blockLabels).map(([type, label]) => (
                  <button key={type} type="button" className="btn btn-sm" onClick={() => addBlock(type)} title={`Add ${label.toLowerCase()}`}
                    style={{ fontSize: 11, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4 }}>
                    {type === 'image'
                      ? <svg width="15" height="13" viewBox="0 0 15 13" fill="none" style={{ display: 'block', flexShrink: 0 }} aria-label="Image"><rect x="0.75" y="0.75" width="13.5" height="11.5" rx="1.5" stroke="currentColor" strokeWidth="1.4" /><circle cx="5" cy="4.5" r="1.5" fill="currentColor" /><path d="M1 11 5 7 8 10 10.5 7.5 14 11" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" /></svg>
                      : type === 'button'
                        ? <span style={{ background: 'var(--solid)', color: 'var(--on-solid)', borderRadius: 3, padding: '1px 6px', fontSize: 9, fontWeight: 800, letterSpacing: '.04em', lineHeight: '14px', textShadow: 'none', boxShadow: 'var(--solid-shadow)' }}>BUTTON</span>
                        : label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {rawMode ? (
            <div className="glass" style={{ padding: 14 }}>
              <div style={{ ...panelLabel, marginBottom: 8 }}>EMAIL BODY</div>
              <textarea ref={bodyRef} value={rawBody} onChange={(e) => setRawBody(e.target.value)} placeholder="Write your email…" rows={14}
                aria-label="Email body" style={{ width: '100%', marginBottom: 8, resize: 'vertical', fontFamily: 'monospace', fontSize: 12, lineHeight: 1.55 }} />
              <div style={{ ...panelLabel, marginBottom: 6 }}>MERGE TAGS</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                {MERGE_TAGS.map((tag) => <MergeTag key={tag} tag={tag} onClick={() => insertTag(tag)} title="Insert at the cursor" />)}
              </div>
              <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 8, lineHeight: 1.5 }}>
                {'{{first_name|there}}'} uses “there” when a lead has no first name. {meta?.booking ? `“${meta.booking.label}” and your booking link go above “Best,”; your signature and an opt-out line below it.` : 'Your signature and an opt-out line are added below the email.'}
              </div>
            </div>
          ) : (
            <>
              {/* Block list */}
              <div className="glass" style={{ padding: 14 }}>
                <div style={{ ...panelLabel, marginBottom: 8 }}>BLOCKS</div>
                {blocks.length === 0 && <div style={{ fontSize: 12, color: 'var(--muted)', textAlign: 'center', padding: 12 }}>Add a block above</div>}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {(() => {
                    const useCard = style.cardEnabled !== false;
                    const withIdx = blocks.map((b, i) => ({ b, i }));
                    const aboveBlocks = withIdx.filter(({ b }) => b.zone === 'above');
                    const insideBlocks = withIdx.filter(({ b }) => !b.zone || b.zone === 'inside');
                    const belowBlocks = withIdx.filter(({ b }) => b.zone === 'below');
                    const renderRow = (b, i) => (
                      <div key={b.id} draggable
                        onDragStart={(e) => onDragStart(e, i)} onDragOver={(e) => onDragOver(e, i)} onDragEnd={onDragEnd}
                        onClick={() => setEditId((id) => (id === b.id ? null : b.id))}
                        style={{
                          display: 'flex', alignItems: 'center', gap: 8, padding: '7px 10px', borderRadius: 7,
                          cursor: 'pointer', border: '1px solid', transition: 'all .1s',
                          borderColor: editId === b.id ? 'var(--teal)' : 'var(--border)',
                          background: editId === b.id ? 'rgba(var(--accent-rgb),.06)' : 'transparent',
                        }}>
                        <span style={{ color: 'var(--muted)', fontSize: 13, cursor: 'grab' }}>⠿</span>
                        <span style={{ flex: 1, fontSize: 12, fontWeight: 600, color: 'var(--text)', textTransform: 'capitalize' }}>{b.type}</span>
                        <button type="button" aria-label={`Delete ${b.type}`} onClick={(e) => { e.stopPropagation(); delBlock(b.id); }}
                          style={{ background: 'none', border: 'none', color: 'var(--muted)', cursor: 'pointer', fontSize: 15, padding: 0, lineHeight: 1 }}>×</button>
                      </div>
                    );
                    if (!useCard) return blocks.map((b, i) => renderRow(b, i));
                    const folderOpen = cardFolderOpen && insideBlocks.length > 0;
                    return (
                      <>
                        {aboveBlocks.map(({ b, i }) => renderRow(b, i))}
                        <div>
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
                            <div style={{ borderLeft: '1px solid var(--border)', borderRight: '1px solid var(--border)', borderBottom: '1px solid var(--border)', borderRadius: '0 0 7px 7px', padding: '4px 4px 0', display: 'flex', flexDirection: 'column', gap: 4 }}>
                              {insideBlocks.map(({ b, i }) => renderRow(b, i))}
                            </div>
                          )}
                        </div>
                        {belowBlocks.length > 0 && <div style={{ height: 1, background: 'var(--border)', opacity: 0.3, margin: '0 0 2px' }} />}
                        {belowBlocks.map(({ b, i }) => renderRow(b, i))}
                      </>
                    );
                  })()}
                </div>
              </div>

              {/* Block editor */}
              {editId && blocks.find((b) => b.id === editId) && (
                <div className="glass" style={{ padding: 14 }}>
                  <div style={{ ...panelLabel, marginBottom: 10 }}>EDIT BLOCK</div>
                  <BlockEditor block={blocks.find((b) => b.id === editId)} onChange={(p) => updBlock(editId, p)} accent={style.accentColor} />
                </div>
              )}

              {/* Email styling */}
              <div className="glass" style={{ padding: 14 }}>
                <div style={{ ...panelLabel, marginBottom: 10 }}>EMAIL STYLING</div>
                <label style={{ fontSize: 11, color: 'var(--muted)', display: 'block', marginBottom: 4 }}>Font</label>
                <select style={{ width: '100%', marginBottom: 10, fontSize: 12 }} value={style.font} aria-label="Font" onChange={(e) => setStyle((s) => ({ ...s, font: e.target.value }))}>
                  {BUILDER_FONTS.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
                </select>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                  <ColorInput label="Background" value={style.bgColor} onChange={(v) => setStyle((s) => ({ ...s, bgColor: v }))} />
                  <ColorInput label="Text" value={style.textColor} onChange={(v) => setStyle((s) => ({ ...s, textColor: v }))} />
                  <ColorInput label="Accent" value={style.accentColor} onChange={(v) => setStyle((s) => ({ ...s, accentColor: v }))} />
                </div>
                <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px solid var(--border)' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                    <span style={{ fontSize: 11, color: 'var(--muted)' }}>Card</span>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                      <input type="checkbox" checked={style.cardEnabled !== false} onChange={(e) => setStyle((s) => ({ ...s, cardEnabled: e.target.checked }))} style={{ accentColor: 'var(--teal)' }} />
                      <span style={{ fontSize: 11, color: 'var(--muted)' }}>{style.cardEnabled !== false ? 'On' : 'Off'}</span>
                    </label>
                  </div>
                  {style.cardEnabled !== false && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <ColorInput label="Card color" value={style.cardColor} onChange={(v) => setStyle((s) => ({ ...s, cardColor: v }))} />
                      <RangeRow label="Padding" value={style.cardPadding ?? 32} max={80} step={4} onChange={(v) => setStyle((s) => ({ ...s, cardPadding: v }))} />
                      <RangeRow label="Radius" value={style.cardRadius ?? 12} max={32} step={2} onChange={(v) => setStyle((s) => ({ ...s, cardRadius: v }))} />
                    </div>
                  )}
                  <div style={{ marginTop: 8 }}>
                    <RangeRow label="Space above card" value={style.cardMarginTop ?? 0} max={120} step={4} onChange={(v) => setStyle((s) => ({ ...s, cardMarginTop: v }))} />
                  </div>
                </div>
              </div>

              {/* Logo */}
              <div className="glass" style={{ padding: 14 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: logo.enabled ? 10 : 0 }}>
                  <span style={panelLabel}>LOGO</span>
                  <input type="checkbox" aria-label="Show logo" checked={logo.enabled} onChange={(e) => setLogo((l) => ({ ...l, enabled: e.target.checked }))} style={{ accentColor: 'var(--teal)' }} />
                </div>
                {logo.enabled && <>
                  <input style={{ width: '100%', marginBottom: 6, fontSize: 12 }} placeholder="https://… link to your logo" value={logo.src} onChange={(e) => setLogo((l) => ({ ...l, src: e.target.value }))} />
                  <input style={{ width: '100%', fontSize: 12 }} placeholder="Alt text" value={logo.alt} onChange={(e) => setLogo((l) => ({ ...l, alt: e.target.value }))} />
                  <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 6, lineHeight: 1.5 }}>Use an https:// link to an image on your website.</div>
                </>}
              </div>

              {/* Footer */}
              <div className="glass" style={{ padding: 14 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: footer.enabled ? 10 : 0 }}>
                  <span style={panelLabel}>FOOTER</span>
                  <input type="checkbox" aria-label="Show footer" checked={footer.enabled} onChange={(e) => setFooter((f) => ({ ...f, enabled: e.target.checked }))} style={{ accentColor: 'var(--teal)' }} />
                </div>
                {footer.enabled && (
                  <textarea style={{ width: '100%', fontSize: 12, resize: 'vertical' }} rows={2}
                    value={footer.content} onChange={(e) => setFooter((f) => ({ ...f, content: e.target.value }))} placeholder="Footer text…" />
                )}
              </div>

              {/* Merge tags */}
              <div className="glass" style={{ padding: 14 }}>
                <div style={{ ...panelLabel, marginBottom: 8 }}>MERGE TAGS</div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                  {MERGE_TAGS.map((tag) => <MergeTag key={tag} tag={tag} onClick={() => insertTag(tag)} />)}
                </div>
                <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 6 }}>Select a block, then click a tag to insert</div>
              </div>
            </>
          )}

          {/* Files on the first email */}
          <AttachmentPicker files={attachments} onChange={setAttachments} />

          {/* Follow-up (off by default) */}
          <div className="glass" style={{ padding: 14 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: followUp.enabled ? 10 : 0 }}>
              <span style={panelLabel}>FOLLOW-UP</span>
              <input type="checkbox" aria-label="Send a follow-up" checked={followUp.enabled}
                onChange={(e) => { setFollowUp((f) => ({ ...f, enabled: e.target.checked })); if (!e.target.checked) setPreviewStep(1); }} style={{ accentColor: 'var(--teal)' }} />
            </div>
            {!followUp.enabled && <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 6, lineHeight: 1.5 }}>Off. Tick to send one short reminder to anyone who doesn’t reply.</div>}
            {followUp.enabled && <>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--muted)', marginBottom: 8, flexWrap: 'wrap' }}>
                Send after
                <input type="number" min={1} max={30} value={followUp.delay_days} aria-label="Days before the follow-up"
                  onChange={(e) => setFollowUp((f) => ({ ...f, delay_days: Math.min(30, Math.max(1, parseInt(e.target.value, 10) || 1)) }))} style={{ width: 56, fontSize: 12 }} />
                days if no reply
              </div>
              <textarea value={followUp.body} onChange={(e) => setFollowUp((f) => ({ ...f, body: e.target.value }))} rows={7} aria-label="Follow-up email"
                style={{ width: '100%', resize: 'vertical', fontFamily: 'monospace', fontSize: 12, lineHeight: 1.55 }} />
              <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 6, lineHeight: 1.5 }}>
                Goes as a plain-text reply in the same thread, with your first email quoted. It’s cancelled if they reply, bounce or opt out.
              </div>
            </>}
          </div>
        </div>

        {/* Right: live preview */}
        <div style={{ position: 'sticky', top: 80, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
            <div style={{ ...panelLabel, flex: 1, minWidth: 200 }}>
              LIVE PREVIEW — <span style={{ fontWeight: 400, textTransform: 'none', letterSpacing: 0 }}>
                {showServerText ? `as ${previewName}${preview?.lead?.sample ? ' (sample)' : ''} will get it` : 'click to select · type to edit'}
              </span>
            </div>
            {selectedList.length > 1 && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <button type="button" className="btn btn-sm" aria-label="Previous lead" onClick={() => setPreviewIdx((i) => (i - 1 + selectedList.length) % selectedList.length)}>‹</button>
                <span style={{ fontSize: 11, color: 'var(--muted)', fontVariantNumeric: 'tabular-nums' }}>{Math.min(previewIdx, selectedList.length - 1) + 1}/{selectedList.length}</span>
                <button type="button" className="btn btn-sm" aria-label="Next lead" onClick={() => setPreviewIdx((i) => (i + 1) % selectedList.length)}>›</button>
              </div>
            )}
            {followUp.enabled && (
              <div style={{ display: 'flex', gap: 4 }}>
                {[[1, 'First email'], [2, 'Follow-up']].map(([k, l]) => (
                  <button key={k} type="button" className={`pill${step === k ? ' active' : ''}`} onClick={() => setPreviewStep(k)}>{l}</button>
                ))}
              </div>
            )}
          </div>
          <ReadingPane
            subject={showServerText ? (preview?.subject ?? subject) : subject}
            fromName={fromName}
            fromEmail={fromEmail}
            to={showServerText && preview ? `${preview.lead?.business_name || 'recipient'}${preview.to ? ` <${preview.to}>` : ''}` : 'recipient'}
            onBodyClick={() => setEditId(null)}
          >
            {showServerText
              ? (
                <PlainEmailBody text={previewErr ? '' : preview?.text} placeholder={previewErr || 'Your email will appear here…'}>
                  <AttachmentStrip files={step === 1 ? preview?.attachments : []} />
                </PlainEmailBody>
              )
              : (
                <>
                  <LiveEmailPreview
                    blocks={blocks} style={style} logo={logo} footer={footer}
                    editId={editId}
                    onSelectBlock={(id) => setEditId(id)}
                    onUpdateBlock={(upd) => updBlock(upd.id, upd)}
                    compliance={compliance}
                  />
                  {attachments.length > 0 && <div style={{ background: '#fff', padding: '0 24px 24px' }}><AttachmentStrip files={attachments} /></div>}
                </>
              )}
          </ReadingPane>
          <InboxCheck lint={previewErr ? null : preview?.lint} issues={previewErr ? [] : preview?.template_issues} loading={previewing} error={previewErr} />
        </div>
      </div>

      {/* ── Recipients ── */}
      <div className="glass" style={{ padding: 16, marginBottom: 16 }}>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12, flexWrap: 'wrap' }}>
          <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: '.1em', color: 'var(--muted)' }}>RECIPIENTS</div>
          <input style={{ maxWidth: 200, fontSize: 13 }} placeholder="Search…" value={search} onChange={(e) => onSearch(e.target.value)} aria-label="Search leads" />
          <select style={{ maxWidth: 160, fontSize: 13 }} value={source} aria-label="Source"
            onChange={(e) => { setSource(e.target.value); fetchLeads(search, e.target.value); }}>
            <option value="all">All sources</option>
            {(meta?.sources || []).map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
          </select>
          <select style={{ maxWidth: 180, fontSize: 13 }} value={sector} aria-label="Sector"
            onChange={(e) => { setSector(e.target.value); fetchLeads(search, source, e.target.value); }}>
            <option value="">All sectors</option>
            {(meta?.sectors || []).map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
          </select>
          <select style={{ maxWidth: 150, fontSize: 13 }} value={show} aria-label="Show"
            onChange={(e) => { setShow(e.target.value); fetchLeads(search, source, sector, e.target.value); }}>
            <option value="ready">Ready to email</option>
            <option value="all">All with email</option>
          </select>
          <span style={{ fontSize: 12, color: 'var(--muted)' }}>{counts.total.toLocaleString()} with email · {counts.ready.toLocaleString()} ready</span>
          {selectedIds.size > 0 && <span style={{ fontSize: 12, color: 'var(--teal)', fontWeight: 600 }}>{selectedIds.size} selected</span>}
        </div>
        {handoffNote && <div style={{ fontSize: 12, color: 'var(--warn-ink)', margin: '-4px 0 10px', lineHeight: 1.5 }}>⚠ {handoffNote}</div>}
        <div className="table-wrap" style={{ maxHeight: 240, overflowY: 'auto' }}>
          <table>
            <thead>
              <tr>
                <th style={{ width: 34 }}><input type="checkbox" aria-label="Select all ready leads" checked={allSelected} onChange={toggleAll} style={{ accentColor: 'var(--teal)' }} /></th>
                <th>Name / Account</th><th>Email</th><th>Src</th><th>Location</th>
              </tr>
            </thead>
            <tbody>
              {loadingLeads && !leads.length
                ? <tr><td colSpan={5} style={{ textAlign: 'center', padding: 20 }}><span className="spin" /></td></tr>
                : !leads.length
                  ? <tr><td colSpan={5} style={{ textAlign: 'center', color: 'var(--muted)', padding: 16 }}>
                    {counts.total ? 'No leads match. Try another filter, or show all with email.' : <>No leads with email found. <Link to="/find" className="link">Find leads →</Link></>}
                  </td></tr>
                  : leads.map((l) => {
                    const on = selectedIds.has(l.id);
                    return (
                      <tr key={l.id} onClick={() => toggleLead(l)} title={l.blocked || undefined}
                        style={{ cursor: l.ready || on ? 'pointer' : 'not-allowed', background: on ? 'var(--select-bg)' : '', opacity: l.ready || on ? 1 : 0.55 }}>
                        <td><input type="checkbox" checked={on} disabled={!l.ready && !on} onChange={() => toggleLead(l)} onClick={(e) => e.stopPropagation()} style={{ accentColor: 'var(--teal)' }} aria-label={`Select ${l.business_name}`} /></td>
                        <td className="td-main">
                          <div style={{ fontWeight: 600 }}>{l.business_name || '—'}</div>
                          <div style={{ fontSize: 11, color: l.blocked ? 'var(--yellow)' : 'var(--muted)' }}>
                            {l.blocked || [l.sector_label, TIER_LABEL[l.tier], l.contact_name].filter(Boolean).join(' · ')}
                          </div>
                        </td>
                        <td style={{ fontSize: 12, color: 'var(--teal)' }}>{l.email}</td>
                        <td><span className={`src-cell sm ${srcCellClass(l.source)}`} title={l.source_label}>{SRC_ICON[l.source] || SRC_ICON.google_search}</span></td>
                        <td style={{ fontSize: 12, color: 'var(--muted)' }}>{l.location || '—'}</td>
                      </tr>
                    );
                  })}
            </tbody>
          </table>
        </div>
      </div>

      {/* ── Status + Actions ── */}
      {result && <SendResult result={result} />}
      {err && <div className="err-bar" style={{ marginBottom: 12 }}>{err}</div>}
      {smtp && !smtp.ready && !err && (
        <div className="err-bar" style={{ marginBottom: 12 }}>
          {fromEmail} isn’t connected yet, so nothing can be sent. <Link to="/outreach/settings" className="link">Connect it in Settings →</Link>
        </div>
      )}

      {sameWording && <div style={{ fontSize: 12, color: 'var(--warn-ink)', lineHeight: 1.5, marginBottom: 10 }}>⚠ {sameWording}</div>}

      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <button type="button" className="btn btn-teal" disabled={sending || !selectedIds.size} onClick={send} style={{ minWidth: 180 }}>
          {sending ? <span className="spin" /> : `Send to ${selectedIds.size || 0} lead${selectedIds.size !== 1 ? 's' : ''}`}
        </button>
        {!showTest ? (
          <button type="button" className="btn btn-sm" onClick={() => { setShowTest(true); setTestEmail((v) => v || fromEmail); }}>Send Test Email</button>
        ) : (
          <form onSubmit={sendTest} style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <input type="email" style={{ fontSize: 13, maxWidth: 220 }} placeholder="test@example.com" value={testEmail} onChange={(e) => setTestEmail(e.target.value)} autoFocus aria-label="Send the test to" />
            <button type="submit" className="btn btn-sm btn-teal" disabled={sendingTest}>
              {sendingTest ? <span className="spin" /> : testOk ? '✓ Sent!' : 'Send'}
            </button>
            <button type="button" className="btn btn-sm" onClick={() => setShowTest(false)}>✕</button>
            {testOk && <span style={{ fontSize: 12, color: 'var(--muted)' }}>Sent to {testOk.to}, filled in for {testOk.as}.</span>}
          </form>
        )}
      </div>
    </div>
  );
}

/**
 * The server's same-wording check (email/lint.js), so it shows before sending: 10 or more of the leads
 * (and at least half) getting the same wording looks like bulk mail. picked: the selected leads this page
 * has loaded; total: how many are selected.
 */
function sameWordingWarning(text, picked, total, min = 10) {
  if (total < min) return '';
  const personal = /\{\{\s*personal_line\b/i.test(text);
  const same = personal ? picked.filter((l) => !l.has_personal_line).length : total;
  if (same < min || same * 2 < total) return '';
  return personal
    ? `${same} of these ${total} leads have no personal line, so they all get the same fallback sentence. Lots of near-identical emails from one address look like bulk mail to spam filters. Write a personal line for your best leads first (Leads → open a lead), or send to fewer at a time.`
    : `These ${total} emails are the same apart from names. Lots of near-identical emails from one address look like bulk mail to spam filters. Add {{personal_line}} to the email and write one for your best leads (Leads → open a lead), or send to fewer at a time.`;
}

function RangeRow({ label, value, max, step, onChange }) {
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
        <span style={{ fontSize: 11, color: 'var(--muted)' }}>{label}</span>
        <span style={{ fontSize: 11, color: 'var(--cream-100)', fontVariantNumeric: 'tabular-nums' }}>{value}px</span>
      </div>
      <input type="range" min={0} max={max} step={step} value={value} aria-label={label}
        style={{ '--fill': `${(value / max) * 100}%`, width: '100%' }}
        onChange={(e) => onChange(Number(e.target.value))} />
    </div>
  );
}

function SendResult({ result }) {
  const skipped = result.skipped_total || 0;
  const q = result.queue;
  return (
    <div style={{ background: 'rgba(var(--accent-rgb),.07)', border: '1px solid var(--border-teal)', borderRadius: 0, padding: '10px 14px', marginBottom: 12, fontSize: 13, lineHeight: 1.6 }}>
      <div>
        {result.queued > 0 ? '✓ ' : ''}Queued: <strong>{result.queued}</strong> &nbsp;|&nbsp; Skipped: <strong style={{ color: skipped ? 'var(--yellow)' : 'inherit' }}>{skipped}</strong>
        {result.queued > 0 && <> &nbsp;·&nbsp; <Link to="/outreach/history" className="link">View in History →</Link></>}
      </div>
      {result.queued > 0 && q && (
        <div style={{ fontSize: 12, color: 'var(--muted)' }}>
          They go out one at a time from hello@humanstudios.co, {q.daily_cap} a day at most
          {q.finish ? <>, all sent by <strong style={{ color: 'var(--text)' }}>{q.finish.label}</strong>{q.finish.days > 1 ? ` (${q.finish.days} sending days)` : ''}</> : ''}.
          {result.window_open === false && result.next_window_open && <> Sending hours start again {fmtWhen(result.next_window_open)} (Sydney time).</>}
          {result.follow_up && <> A follow-up goes {result.follow_up.delay_days} day{result.follow_up.delay_days !== 1 ? 's' : ''} later to anyone who hasn’t replied.</>}
        </div>
      )}
      {result.skipped?.length > 0 && (
        <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 2 }}>
          Skipped: {result.skipped.map((s) => `${s.count} × ${s.reason}`).join(' · ')}
        </div>
      )}
      {(result.warnings || []).map((w) => <div key={w} style={{ fontSize: 12, color: 'var(--warn-ink)', marginTop: 2 }}>⚠ {w}</div>)}
    </div>
  );
}
