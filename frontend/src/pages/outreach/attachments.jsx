// Files on outreach emails: the picker each composer uses (Send Emails, Templates, a cadence email's versions,
// a lead's one-off email), the strip under a preview that shows them the way Gmail does, and the file library
// on the Templates tab. Files are PDFs and pictures (JPEG, PNG, GIF, WebP), checked by the server when they're
// added (src/email/attachments.js) and kept there; an email names them by id.
import { useEffect, useRef, useState } from 'react';
import { api, get, patch, SLOW } from '../../api.js';
import { IconFile, IconPaperclip } from '../../components/Icons.jsx';
import { panelLabel } from './parts.jsx';

const MB = 1024 * 1024;
// Until the library has loaded (the server's numbers win once it has).
const LIMITS = { max_file_bytes: 10 * MB, max_email_bytes: 10 * MB, max_files: 5, heavy_bytes: 5 * MB };
const ACCEPT = '.pdf,.jpg,.jpeg,.png,.gif,.webp,application/pdf,image/jpeg,image/png,image/gif,image/webp';

export function formatBytes(n) {
  const size = Number(n) || 0;
  if (size >= MB) return `${(size / MB).toFixed(size >= 10 * MB ? 0 : 1).replace(/\.0$/, '')} MB`;
  if (size >= 1024) return `${Math.round(size / 1024)} KB`;
  return `${size} bytes`;
}

export const fileUrl = (f, { download = false } = {}) => `/api/attachments/${f.id}/file${download ? '?download=1' : ''}`;
export const attachmentIds = (files) => (files || []).map((f) => f.id);

// ---------------------------------------------------------------------------
// The library, loaded once and shared by every picker on the page
// ---------------------------------------------------------------------------
let library = null;
let loading = null;
let asked = 0; // only the latest answer counts: an older one may not have a file that was added since
const listeners = new Set();
// When the page learned that a file exists (it was just added), against when each answer was asked for: an answer
// asked for before a file was added says nothing about it, even if it arrives after (see the picker's clean-up).
let clock = 0;
const addedAt = new Map();

export function refreshLibrary() {
  const n = ++asked;
  const at = ++clock;
  const p = get('/attachments')
    .then((d) => {
      if (n === asked) {
        library = { ...d, askedAt: at };
        listeners.forEach((fn) => fn(library));
      }
      return d;
    })
    .finally(() => { if (loading === p) loading = null; });
  loading = p;
  return p;
}

export function useFileLibrary() {
  const [state, setState] = useState(library);
  useEffect(() => {
    listeners.add(setState);
    if (library) setState(library);
    else if (!loading) refreshLibrary().catch(() => {});
    return () => { listeners.delete(setState); };
  }, []);
  return state;
}

async function uploadFile(file) {
  const form = new FormData();
  form.append('file', file, file.name);
  const r = await api('/attachments', { method: 'POST', form, ...SLOW });
  addedAt.set(r.file.id, ++clock);
  refreshLibrary().catch(() => {});
  return r.file;
}

function FileGlyph({ file, size = 15 }) {
  return file.kind === 'pdf' || file.content_type === 'application/pdf' || file.type === 'application/pdf'
    ? <IconFile size={size} />
    : <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="1" /><circle cx="8.5" cy="8.5" r="1.5" /><path d="m21 15-5-5L5 21" /></svg>;
}

// ---------------------------------------------------------------------------
// The picker
// ---------------------------------------------------------------------------

/**
 * The files on one email: chips (each opens the file; × takes it off), "Attach a file" (or drop one here),
 * and "From the library". files: [{ id, filename, size, content_type, kind }]; onChange gets the new list.
 * firstEmail: the email starts the conversation, so the hint says what files do to a cold email.
 */
export function AttachmentPicker({ files = [], onChange, disabled = false, firstEmail = true, boxed = true, label = 'FILES' }) {
  const lib = useFileLibrary();
  const limits = lib?.limits || LIMITS;
  const [busy, setBusy] = useState([]);
  const [err, setErr] = useState('');
  const [over, setOver] = useState(false);
  const input = useRef(null);
  const current = useRef(files);
  current.current = files;
  const total = files.reduce((n, f) => n + (Number(f.size) || 0), 0);

  // Files deleted from the library since this email was written are taken off it, and it says so. Only an answer
  // asked for after a file was added can say it's gone.
  useEffect(() => {
    if (!lib || disabled) return;
    const have = new Set(lib.files.map((f) => f.id));
    const now = current.current;
    const gone = now.filter((f) => !have.has(f.id) && (addedAt.get(f.id) || 0) < lib.askedAt);
    if (!gone.length) return;
    const kept = now.filter((f) => have.has(f.id));
    current.current = kept;
    onChange(kept);
    setErr(`${gone.map((f) => `“${f.filename}”`).join(', ')} ${gone.length === 1 ? 'is' : 'are'} no longer in the file library, so ${gone.length === 1 ? 'it was' : 'they were'} taken off this email.`);
  }, [lib]); // eslint-disable-line react-hooks/exhaustive-deps

  function fits(f, list) {
    if (list.some((x) => x.id === f.id)) return '';
    if (list.length >= limits.max_files) return `An email can carry up to ${limits.max_files} files.`;
    const sum = list.reduce((n, x) => n + (Number(x.size) || 0), 0) + (Number(f.size) || 0);
    if (sum > limits.max_email_bytes) {
      return `With “${f.filename || f.name}” the files would come to ${formatBytes(sum)}, more than one email can carry (${formatBytes(limits.max_email_bytes)}).`;
    }
    return null;
  }

  async function addFiles(list) {
    setErr('');
    for (const f of [...list]) {
      if (f.size > limits.max_file_bytes) {
        setErr(`“${f.name}” is ${formatBytes(f.size)}. Files can be up to ${formatBytes(limits.max_file_bytes)}: export the PDF for screen (not print), or save a smaller picture.`);
        continue;
      }
      const problem = fits({ name: f.name, size: f.size }, current.current);
      if (problem) { setErr(problem); continue; }
      setBusy((b) => [...b, f.name]);
      try {
        // eslint-disable-next-line no-await-in-loop
        const saved = await uploadFile(f);
        const now = current.current;
        if (!now.some((x) => x.id === saved.id)) {
          const next = [...now, saved];
          current.current = next;
          onChange(next);
        }
      } catch (e) {
        setErr(e.message);
      } finally {
        setBusy((b) => b.filter((n) => n !== f.name));
      }
    }
  }

  function addFromLibrary(id) {
    const f = lib?.files.find((x) => String(x.id) === String(id));
    if (!f) return;
    const problem = fits(f, files);
    if (problem) { setErr(problem); return; }
    setErr('');
    if (problem === null) onChange([...files, f]);
  }

  const others = (lib?.files || []).filter((f) => !files.some((x) => x.id === f.id));
  const full = files.length >= limits.max_files;
  const body = (
    <div
      onDragOver={(e) => { if (disabled || full) return; e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { if (disabled || full) return; e.preventDefault(); setOver(false); addFiles(e.dataTransfer.files); }}
      className={`att-drop${over ? ' over' : ''}`}
    >
      {files.length > 0 && (
        <div className="att-list">
          {files.map((f) => (
            <div key={f.id} className="att-chip" title={`${f.filename}, ${formatBytes(f.size)}`}>
              <FileGlyph file={f} size={14} />
              <a href={fileUrl(f)} target="_blank" rel="noreferrer" className="att-name">{f.filename}</a>
              <span className="att-size">{formatBytes(f.size)}</span>
              {!disabled && (
                <button type="button" className="chip-x" aria-label={`Take ${f.filename} off this email`}
                  onClick={() => { setErr(''); onChange(files.filter((x) => x.id !== f.id)); }}>×</button>
              )}
            </div>
          ))}
        </div>
      )}
      {busy.map((name) => (
        <div key={name} className="att-chip att-busy"><span className="spin" style={{ width: 11, height: 11 }} /> <span className="att-name">Adding {name}…</span></div>
      ))}
      {!disabled && (
        <div className="att-actions">
          <button type="button" className="btn btn-sm" disabled={full} onClick={() => input.current?.click()}>
            <IconPaperclip size={13} /> Attach a file
          </button>
          {others.length > 0 && (
            <select aria-label="Attach a file from the library" value="" disabled={full} onChange={(e) => addFromLibrary(e.target.value)} style={{ fontSize: 12, maxWidth: 200 }}>
              <option value="" disabled>From the library…</option>
              {others.map((f) => <option key={f.id} value={f.id}>{f.filename} ({formatBytes(f.size)})</option>)}
            </select>
          )}
          <input ref={input} type="file" accept={ACCEPT} multiple hidden aria-label="Choose files to attach" onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }} />
        </div>
      )}
      {err && <div className="att-err" role="alert">{err}</div>}
      <div className="att-hint">
        {files.length
          ? `${files.length} of ${limits.max_files} files · ${formatBytes(total)} of ${formatBytes(limits.max_email_bytes)}${total > limits.heavy_bytes ? '. Over 5 MB is slow on a phone and some company servers refuse big emails.' : '.'} `
          : 'PDF, JPEG, PNG, GIF or WebP, up to 10 MB in all. '}
        {firstEmail
          ? 'A file on a first email is a spam signal (it’s how most phishing arrives): a link to the work on humanstudios.co often does better.'
          : 'Sent as attachments; the email itself stays plain text.'}
      </div>
    </div>
  );
  if (!boxed) return body;
  return (
    <div className="glass" style={{ padding: 14 }}>
      <div style={{ ...panelLabel, marginBottom: 8, display: 'flex', alignItems: 'center', gap: 6 }}>{label}{files.length > 0 && <span style={{ fontWeight: 400 }}>{files.length}</span>}</div>
      {body}
    </div>
  );
}

// ---------------------------------------------------------------------------
// In a preview: the files at the bottom of the email, as Gmail shows them
// ---------------------------------------------------------------------------
export function AttachmentStrip({ files }) {
  if (!files?.length) return null;
  return (
    <div className="att-strip" aria-label="Attachments">
      <div className="att-strip-head">{files.length === 1 ? 'One attachment' : `${files.length} attachments`}</div>
      <div className="att-cards">
        {files.map((f) => (
          <a key={f.id} href={fileUrl(f)} target="_blank" rel="noreferrer" className="att-card" title={`${f.filename}, ${formatBytes(f.size)}`}>
            {f.kind === 'image'
              ? <img src={fileUrl(f)} alt="" loading="lazy" />
              : <span className="att-card-pdf">PDF</span>}
            <span className="att-card-name"><FileGlyph file={f} size={12} /><span>{f.filename}</span></span>
          </a>
        ))}
      </div>
    </div>
  );
}

/** A small "paperclip 2" mark, for lists (History, a lead's emails, a template). names: shown on hover. */
export function FileMark({ count, names }) {
  if (!count) return null;
  return (
    <span className="att-mark" title={names?.length ? names.join(', ') : `${count} file${count === 1 ? '' : 's'} attached`}
      aria-label={`${count} file${count === 1 ? '' : 's'} attached`}>
      <IconPaperclip size={12} />{count > 1 ? count : ''}
    </span>
  );
}

/** The files an email went with (names and sizes, as recorded when it went), for a person's timeline. */
export function SentFiles({ files }) {
  if (!files?.length) return null;
  return (
    <div className="att-sent">
      {files.map((f, i) => (
        <span key={`${f.id}-${i}`} className="att-chip" title={formatBytes(f.size)}>
          <FileGlyph file={f} size={12} /> <span className="att-name">{f.name || f.filename}</span> <span className="att-size">{formatBytes(f.size)}</span>
        </span>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// The library itself (Templates → Files)
// ---------------------------------------------------------------------------
// As the server words it (usageLabel in src/email/attachments.js).
function usedLabel(u) {
  if (u.kind === 'template') return `Template “${u.name}”`;
  if (u.kind === 'cadence') return `Cadence “${u.name}” (step ${u.step}${u.version ? `, version ${u.version}` : ''})`;
  return `Emails still to send: “${u.name}”`;
}

export function FileLibrary({ onTemplatesChanged }) {
  const lib = useFileLibrary();
  const [err, setErr] = useState('');
  const [note, setNote] = useState('');
  const [renaming, setRenaming] = useState(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState([]);
  const input = useRef(null);

  async function add(list) {
    setErr(''); setNote('');
    for (const f of [...list]) {
      if (f.size > (lib?.limits?.max_file_bytes || LIMITS.max_file_bytes)) {
        setErr(`“${f.name}” is ${formatBytes(f.size)}. Files can be up to ${formatBytes(lib?.limits?.max_file_bytes || LIMITS.max_file_bytes)}.`);
        continue;
      }
      setBusy((b) => [...b, f.name]);
      try {
        // eslint-disable-next-line no-await-in-loop
        await uploadFile(f);
      } catch (e) { setErr(e.message); } finally { setBusy((b) => b.filter((n) => n !== f.name)); }
    }
  }

  async function rename(f) {
    setErr('');
    try {
      await patch(`/attachments/${f.id}`, { filename: name });
      setRenaming(null);
      await refreshLibrary();
      onTemplatesChanged?.();
    } catch (e) { setErr(e.message); }
  }

  async function remove(f) {
    const inTemplates = f.used_in.filter((u) => u.kind === 'template').length;
    if (!window.confirm(`Delete “${f.filename}” from the library?${inTemplates ? `\n\nIt’s attached to ${inTemplates} template${inTemplates === 1 ? '' : 's'}, which will no longer carry it.` : ''}\n\nEmails that already went keep it.`)) return;
    setErr(''); setNote('');
    try {
      await api(`/attachments/${f.id}`, { method: 'DELETE' });
      await refreshLibrary();
      if (inTemplates) onTemplatesChanged?.();
      setNote(`Deleted “${f.filename}”.`);
    } catch (e) { setErr(e.message); }
  }

  const files = lib?.files || [];
  const used = lib?.library?.used_bytes || 0;
  const max = lib?.library?.max_bytes || 100 * MB;
  return (
    <div className="glass" style={{ padding: '16px 18px', marginTop: 20 }}
      onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); add(e.dataTransfer.files); }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 6 }}>
        <span style={panelLabel}>FILES</span>
        <span style={{ fontSize: 12, color: 'var(--muted)' }}>{files.length} file{files.length === 1 ? '' : 's'} · {formatBytes(used)} of {formatBytes(max)}</span>
        <button type="button" className="btn btn-sm" style={{ marginLeft: 'auto' }} onClick={() => input.current?.click()}><IconPaperclip size={13} /> Add a file</button>
        <input ref={input} type="file" accept={ACCEPT} multiple hidden aria-label="Choose files to add to the library" onChange={(e) => { add(e.target.files); e.target.value = ''; }} />
      </div>
      <p style={{ fontSize: 12, color: 'var(--muted)', lineHeight: 1.55, margin: '0 0 10px' }}>
        PDFs and pictures to attach to emails: a deck, a one-pager, a picture of the work. Each is checked when it’s added (a PDF with scripts or a password,
        Word or PowerPoint files, zips and iPhone HEIC photos are turned away, with what to save them as instead), and goes out under the name shown here.
      </p>
      {err && <div className="err-bar" style={{ marginBottom: 10 }}>{err}</div>}
      {note && !err && <div style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 10 }}>{note}</div>}
      {busy.map((n) => <div key={n} style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 6 }}><span className="spin" style={{ width: 11, height: 11 }} /> Adding {n}…</div>)}
      {!lib && <div style={{ padding: 12, textAlign: 'center' }}><span className="spin" /></div>}
      {lib && !files.length && <div style={{ fontSize: 12, color: 'var(--muted)', padding: '6px 0' }}>No files yet. Add one here, or attach one while you write an email.</div>}
      {files.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead><tr><th>File</th><th>Size</th><th>Attached to</th><th aria-label="Actions" /></tr></thead>
            <tbody>
              {files.map((f) => (
                <tr key={f.id}>
                  <td className="td-main" style={{ minWidth: 220 }}>
                    {renaming === f.id ? (
                      <form onSubmit={(e) => { e.preventDefault(); rename(f); }} style={{ display: 'flex', gap: 6 }}>
                        <input value={name} onChange={(e) => setName(e.target.value)} aria-label="File name" autoFocus style={{ fontSize: 12, flex: 1 }} />
                        <button type="submit" className="btn btn-sm btn-teal">Save</button>
                        <button type="button" className="btn btn-sm" onClick={() => setRenaming(null)}>✕</button>
                      </form>
                    ) : (
                      <a href={fileUrl(f)} target="_blank" rel="noreferrer" className="link" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        <FileGlyph file={f} size={14} /> {f.filename}
                      </a>
                    )}
                  </td>
                  <td style={{ fontSize: 12, color: 'var(--muted)', whiteSpace: 'nowrap' }}>{formatBytes(f.size)}</td>
                  <td style={{ fontSize: 12, color: 'var(--muted)' }}>
                    {f.used_in.length ? f.used_in.map((u) => <div key={`${u.kind}${u.id}${u.step}${u.version}`}>{usedLabel(u)}</div>) : '—'}
                  </td>
                  <td style={{ whiteSpace: 'nowrap', textAlign: 'right' }}>
                    <a className="btn btn-sm" href={fileUrl(f, { download: true })}>Download</a>{' '}
                    <button type="button" className="btn btn-sm" onClick={() => { setRenaming(f.id); setName(f.filename); }}>Rename</button>{' '}
                    <button type="button" className="btn btn-sm" style={{ color: 'var(--red)' }} onClick={() => remove(f)}>Delete</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
