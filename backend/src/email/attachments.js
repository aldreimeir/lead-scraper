// Files attached to outreach emails: PDFs and pictures (JPEG, PNG, GIF, WebP).
//
// A file makes a cold email riskier: attachments are how most phishing and malware arrives, so Gmail and
// company mail filters look hard at them (the inbox check says so, and careful mode holds first emails that
// carry one). The files allowed are the ones a studio sends, a deck, a one-pager or a picture of the work,
// judged by what's in them rather than by their name. A PDF with scripts, a launch action or files inside it
// is refused, and so is a password-protected one (no filter can look inside it, which they treat as a warning
// sign); anything else is refused with what to save it as instead.
//
// Files are kept in Postgres, not on the server's disk (a deploy starts that empty). An email names its files
// by id: a template, a step of a send, a version of a cadence email. Every email sent records which files went
// with it, by name and size, so History still shows them after a file is deleted from the library.
import { createHash } from 'node:crypto';
import zlib from 'node:zlib';
import { query } from '../db.js';
import { httpError, toId } from '../utils/input.js';

export const MAX_FILE_BYTES = 10 * 1024 * 1024; // one file
export const MAX_EMAIL_BYTES = 10 * 1024 * 1024; // all of one email's files together
export const HEAVY_EMAIL_BYTES = 5 * 1024 * 1024; // the inbox check warns above this
export const MAX_FILES_PER_EMAIL = 5;
export const MAX_LIBRARY_BYTES = 100 * 1024 * 1024; // every file kept, together

// The types allowed, with the extensions their names end in (the first is used when the name has none).
export const FILE_TYPES = {
  'application/pdf': { exts: ['pdf'], label: 'PDF' },
  'image/jpeg': { exts: ['jpg', 'jpeg'], label: 'JPEG' },
  'image/png': { exts: ['png'], label: 'PNG' },
  'image/gif': { exts: ['gif'], label: 'GIF' },
  'image/webp': { exts: ['webp'], label: 'WebP' },
};

// File extensions a name can end in that aren't part of its name (so "Deck v1.2" keeps its ".2").
const KNOWN_EXTS = new Set([
  'pdf', 'jpg', 'jpeg', 'jpe', 'jfif', 'png', 'gif', 'webp', 'heic', 'heif', 'avif', 'tif', 'tiff', 'bmp', 'svg', 'psd', 'ai',
  'eps', 'ps', 'indd', 'key', 'pages', 'numbers', 'doc', 'docx', 'ppt', 'pptx', 'xls', 'xlsx', 'odt', 'odp', 'rtf', 'txt',
  'zip', 'fig', 'sketch', 'xd', 'html', 'htm', 'mov', 'mp4', 'm4v', ...'exe scr bat cmd com js jse vbs vbe wsf msi jar ps1 sh app dmg lnk hta cpl reg'.split(' '),
]);
// A program's extension inside a name ("deck.exe.pdf") is a trick filters look for: it's taken out.
const PROGRAM_EXT = /\.(exe|scr|bat|cmd|com|js|jse|vbs|vbe|wsf|msi|jar|ps1|sh|app|dmg|lnk|hta|cpl|reg)(?=\.|\s|$)/gi;

const SAVE_AS_PDF = 'Save it as a PDF and attach that.';
const NOT_ALLOWED = 'This kind of file can’t be attached. Attach a PDF, or a JPEG, PNG, GIF or WebP picture.';

const startsWith = (buf, bytes, at = 0) => buf.length >= at + bytes.length && bytes.every((b, i) => buf[at + i] === b);
const ascii = (buf, at, len) => buf.subarray(at, at + len).toString('latin1');

// ---------------------------------------------------------------------------
// What a file is, from its first bytes
// ---------------------------------------------------------------------------

/** For a file that isn't allowed: why, and what to attach instead. */
function refusal(buf) {
  const head = buf.subarray(0, 4096).toString('latin1');
  const text = head.replace(/^\uFEFF/, '').replace(/^\xEF\xBB\xBF/, '').trimStart().slice(0, 1024).toLowerCase();
  if (ascii(buf, 4, 4) === 'ftyp') {
    const brand = ascii(buf, 8, 4).toLowerCase();
    if (/^(heic|heix|hevc|hevx|heim|heis|hevm|hevs|mif1|msf1)$/.test(brand)) {
      return 'iPhone photos (HEIC) don’t open on many computers and phones. Save it as a JPEG and attach that (on a Mac, open it in Preview, then File → Export → JPEG).';
    }
    if (/^avi[fs]$/.test(brand)) return 'AVIF pictures don’t open in every email app. Save it as a JPEG or PNG and attach that.';
    return 'Videos and sound files are too big for an email, and filters often hold emails that carry them. Put it on humanstudios.co (or Vimeo) and add the link instead.';
  }
  if (startsWith(buf, [0x50, 0x4b, 0x03, 0x04]) || startsWith(buf, [0x50, 0x4b, 0x05, 0x06])) {
    const names = buf.subarray(0, 256 * 1024).toString('latin1');
    if (/\[Content_Types\]\.xml|(^|[\x00-\x1f])(word|ppt|xl)\//.test(names)) {
      return `Word, PowerPoint and Excel files can carry macros, so many company filters hold them from someone new, and they look different on every phone. ${SAVE_AS_PDF}`;
    }
    if (/Index\/Document\.iwa|Index\.zip|Metadata\/Properties\.plist/.test(names)) {
      return 'Keynote, Pages and Numbers files only open on Apple devices. Export it as a PDF (File → Export To → PDF) and attach that.';
    }
    if (/mimetypeapplication\/vnd\.oasis\.opendocument/.test(names)) return `Documents from LibreOffice or OpenOffice don’t open everywhere. ${SAVE_AS_PDF}`;
    return 'Zipped files are a favourite way to hide malware, so Gmail and company filters often block them. Attach the PDF or pictures themselves.';
  }
  if (startsWith(buf, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) {
    return `Older Word, PowerPoint and Excel files can carry macros, so many company filters hold them from someone new. ${SAVE_AS_PDF}`;
  }
  if (startsWith(buf, [0x4d, 0x5a]) || startsWith(buf, [0x7f, 0x45, 0x4c, 0x46]) || [[0xfe, 0xed, 0xfa, 0xce], [0xfe, 0xed, 0xfa, 0xcf],
    [0xce, 0xfa, 0xed, 0xfe], [0xcf, 0xfa, 0xed, 0xfe], [0xca, 0xfe, 0xba, 0xbe]].some((m) => startsWith(buf, m)) || head.startsWith('#!')) {
    return 'Programs and scripts can’t be attached: Gmail blocks them.';
  }
  if (head.startsWith('Rar!') || startsWith(buf, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]) || startsWith(buf, [0x1f, 0x8b])
    || head.startsWith('BZh') || startsWith(buf, [0xfd, 0x37, 0x7a, 0x58, 0x5a]) || ascii(buf, 257, 5) === 'ustar') {
    return 'Archives (zip, rar, 7z) are a favourite way to hide malware, so Gmail and company filters often block them. Attach the PDF or pictures themselves.';
  }
  if (startsWith(buf, [0x49, 0x49, 0x2a, 0x00]) || startsWith(buf, [0x4d, 0x4d, 0x00, 0x2a])) {
    return 'TIFF pictures are big and many phones and email apps won’t show them. Save it as a JPEG or PNG and attach that.';
  }
  if (head.startsWith('BM')) return 'BMP pictures are big and don’t show in every email app. Save it as a PNG or JPEG and attach that.';
  if (head.startsWith('8BPS')) return 'Photoshop files only open in Photoshop. Export a JPEG or PNG (File → Export) and attach that.';
  if (head.startsWith('fig-kiwi')) return 'Figma files only open in Figma. Export the frames as a PDF or PNG and attach that.';
  if (head.startsWith('%!PS')) return `PostScript and EPS files don’t open on most phones. ${SAVE_AS_PDF}`;
  if (head.startsWith('{\\rtf')) return `Rich text files look different in every app. ${SAVE_AS_PDF}`;
  if (/^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!doctype svg[^>]*>\s*)?<svg[\s>]/.test(text)) {
    return 'SVG pictures can carry scripts, so filters treat them as a phishing trick. Export it as a PNG and attach that.';
  }
  if (/^(<!doctype html|<html|<head|<body|<script|<meta|<iframe)/.test(text) || /<html[\s>]/.test(text.slice(0, 512))) {
    return 'Web pages sent as attachments are a classic phishing trick. Put the page on humanstudios.co and add the link instead.';
  }
  if (head.startsWith('ID3') || startsWith(buf, [0xff, 0xfb]) || head.startsWith('OggS') || (head.startsWith('RIFF') && ascii(buf, 8, 4) === 'WAVE')) {
    return 'Sound files are too big for an email. Put it online and add the link instead.';
  }
  return NOT_ALLOWED;
}

/** The type of an allowed file from its first bytes, or null. */
function allowedType(buf) {
  if (startsWith(buf, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWith(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (['GIF87a', 'GIF89a'].includes(ascii(buf, 0, 6))) return 'image/gif';
  if (ascii(buf, 0, 4) === 'RIFF' && ascii(buf, 8, 4) === 'WEBP') return 'image/webp';
  // Readers accept a PDF whose "%PDF-" comes within its first kilobyte (but not one dressed up as a web page).
  const at = buf.subarray(0, 1024).indexOf('%PDF-', 0, 'latin1');
  if (at === 0 || (at > 0 && !buf.subarray(0, at).includes('<', 0, 'latin1'))) return 'application/pdf';
  return null;
}

// Things in a PDF that filters treat as a threat: scripts, actions that open a program, files inside it,
// embedded media, and encryption (a password-protected PDF can't be looked inside).
const PDF_RISKS = {
  JavaScript: 'scripts', JS: 'scripts', Launch: 'an action that opens a program', EmbeddedFile: 'other files inside it',
  EmbeddedFiles: 'other files inside it', RichMedia: 'embedded media', Encrypt: 'a password',
};

/** The risky names a stretch of PDF uses ("/J#61vaScript" is "/JavaScript" too). */
function riskyNames(latin1, found) {
  const re = /\/([^\s()<>[\]{}/%]{1,40})/g;
  let m;
  while ((m = re.exec(latin1))) {
    let name = m[1];
    if (name.includes('#')) name = name.replace(/#([0-9a-fA-F]{2})/g, (_x, h) => String.fromCharCode(Number.parseInt(h, 16)));
    if (Object.hasOwn(PDF_RISKS, name)) found.add(name);
  }
}

/**
 * The risky things in a PDF (an empty list when there are none), looking in its plain parts and in the
 * compressed object streams that newer PDFs keep most of their objects in.
 */
export function pdfRisks(buf) {
  const found = new Set();
  const text = buf.toString('latin1');
  riskyNames(text, found);
  let budget = 64 * 1024 * 1024; // the most it inflates, all streams together
  const re = /\/Type\s*\/ObjStm\b/g;
  let m;
  while ((m = re.exec(text)) && budget > 0) {
    const start = text.indexOf('stream', m.index);
    if (start < 0 || start - m.index > 4096) continue;
    let from = start + 'stream'.length;
    if (text[from] === '\r') from += 1;
    if (text[from] === '\n') from += 1;
    const end = text.indexOf('endstream', from);
    if (end < 0) continue;
    try {
      const out = zlib.inflateSync(buf.subarray(from, end), { maxOutputLength: Math.min(budget, 16 * 1024 * 1024), finishFlush: zlib.constants.Z_SYNC_FLUSH });
      budget -= out.length;
      riskyNames(out.toString('latin1'), found);
    } catch { /* not deflated, or not whole: what can be read has been */ }
    re.lastIndex = end;
  }
  return [...found];
}

/**
 * Checks an uploaded file by what's in it. Returns { type } for a file that can be attached, or throws a
 * 413 (too big) or 415 (a type that can't go) with what to attach instead.
 */
export function checkFile(buf) {
  if (!buf?.length) throw httpError(400, 'That file is empty.');
  if (buf.length > MAX_FILE_BYTES) {
    throw httpError(413, `That file is ${formatBytes(buf.length)}. Files can be up to ${formatBytes(MAX_FILE_BYTES)}: export the PDF for screen (not print), or save a smaller picture.`);
  }
  const type = allowedType(buf);
  if (!type) throw httpError(415, refusal(buf));
  if (type === 'application/pdf') {
    const risks = pdfRisks(buf);
    if (risks.includes('Encrypt')) {
      throw httpError(415, 'This PDF is password-protected. Filters can’t look inside it, so they treat it as a warning sign, and the person would need the password. Save a copy without the password and attach that.');
    }
    if (risks.length) {
      const what = [...new Set(risks.map((r) => PDF_RISKS[r]))].join(' and ');
      throw httpError(415, `This PDF has ${what}, which Gmail and company filters treat as a threat. Export it again as a plain PDF (File → Export → PDF, or Print → Save as PDF) and attach that.`);
    }
  }
  return { type };
}

/**
 * The name the file goes out under: no folders, invisible characters or characters mail apps trip on, at most
 * 100 characters, ending in the extension of what it really is ("logo.ai" that's a PDF goes as "logo.pdf").
 */
export function cleanFilename(name, type) {
  const exts = FILE_TYPES[type]?.exts || ['bin'];
  let base = String(name || '').normalize('NFC').split(/[\\/]/).pop();
  base = base
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
    // Direction marks can make "fdp.exe" read as "exe.pdf"; zero-width characters hide in names.
    .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '')
    .replace(/["<>|:*?]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  let stem = base;
  let ext = exts[0];
  const m = base.match(/^(.*)\.([A-Za-z0-9]{1,8})$/);
  if (m && KNOWN_EXTS.has(m[2].toLowerCase())) {
    stem = m[1];
    if (exts.includes(m[2].toLowerCase())) ext = m[2].toLowerCase();
  }
  // No hidden files (".deck"), and no dots or spaces left before the extension.
  stem = [...stem.replace(PROGRAM_EXT, '').replace(/^[.\s]+/, '').replace(/[.\s]+$/, '')].slice(0, 100).join('').trim() || 'Attachment';
  return `${stem}.${ext}`;
}

export function formatBytes(n) {
  const size = Number(n) || 0;
  if (size >= 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(size >= 10 * 1024 * 1024 ? 0 : 1).replace(/\.0$/, '')} MB`;
  if (size >= 1024) return `${Math.round(size / 1024)} KB`;
  return `${size} bytes`;
}

// ---------------------------------------------------------------------------
// The library
// ---------------------------------------------------------------------------

const META_COLS = 'id, filename, content_type, size, created_at';

export const attachmentOut = (row) => ({
  id: row.id,
  filename: row.filename,
  content_type: row.content_type,
  kind: row.content_type === 'application/pdf' ? 'pdf' : 'image',
  size: Number(row.size),
  created_at: row.created_at,
});

// What an email records about the files that went with it.
export const sentSnapshot = (files) => files.map((f) => ({ id: f.id, name: f.filename, size: Number(f.size), type: f.content_type }));

/**
 * Adds an uploaded file to the library, after checking it (checkFile). The same file under the same name is
 * the one already there. Returns { file, existing }.
 */
export async function saveAttachment(buf, originalName, db = { query }) {
  const { type } = checkFile(buf);
  const filename = cleanFilename(originalName, type);
  const sha256 = createHash('sha256').update(buf).digest('hex');
  const { rows: [had] } = await db.query(`SELECT ${META_COLS} FROM attachments WHERE sha256 = $1 AND filename = $2`, [sha256, filename]);
  if (had) return { file: attachmentOut(had), existing: true };
  const { rows: [{ total }] } = await db.query('SELECT COALESCE(SUM(size), 0)::bigint AS total FROM attachments');
  if (Number(total) + buf.length > MAX_LIBRARY_BYTES) {
    throw httpError(413, `The file library is full (${formatBytes(MAX_LIBRARY_BYTES)}). Delete files you no longer send (Outreach → Templates → Files), then add this one.`);
  }
  const { rows: [row] } = await db.query(
    `INSERT INTO attachments (filename, content_type, size, sha256, data) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (sha256, filename) DO UPDATE SET filename = EXCLUDED.filename RETURNING ${META_COLS}`,
    [filename, type, buf.length, sha256, buf],
  );
  return { file: attachmentOut(row), existing: false };
}

/** Renames a file in the library (the name it goes out under). Emails already sent keep the name they went with. */
export async function renameAttachment(id, name, db = { query }) {
  const { rows: [cur] } = await db.query('SELECT id, content_type FROM attachments WHERE id = $1', [id]);
  if (!cur) throw httpError(404, 'That file is no longer in the library.');
  if (!String(name || '').trim()) throw httpError(400, 'Give the file a name.');
  try {
    const { rows: [row] } = await db.query(`UPDATE attachments SET filename = $2 WHERE id = $1 RETURNING ${META_COLS}`, [id, cleanFilename(name, cur.content_type)]);
    return attachmentOut(row);
  } catch (err) {
    if (err.code === '23505') throw httpError(409, 'The library already has this file under that name.');
    throw err;
  }
}

/**
 * Reads the files an email names ([ids], in the order they're attached). Returns { ids } or { error }:
 * at most MAX_FILES_PER_EMAIL, each a file id. Whether they're in the library is checked by filesFor.
 */
export function readAttachmentIds(value) {
  if (value === undefined || value === null || value === '') return { ids: [] };
  const list = Array.isArray(value) ? value : [value];
  const ids = [];
  for (const v of list) {
    const id = toId(v);
    if (!id) return { error: 'One of the files attached isn’t in the library. Attach it again.' };
    if (!ids.includes(id)) ids.push(id);
  }
  if (ids.length > MAX_FILES_PER_EMAIL) return { error: `An email can carry up to ${MAX_FILES_PER_EMAIL} files.` };
  return { ids };
}

/**
 * The library's details of these files, in the order given (no contents). Throws a 400 when one is no
 * longer in the library or they come to more than one email can carry. With `lock` (inside a transaction
 * that saves the ids), the files can't be deleted until it ends.
 */
export async function filesFor(ids, db = { query }, { lock = false, where = '' } = {}) {
  if (!ids?.length) return [];
  const { rows } = await db.query(
    `SELECT ${META_COLS} FROM attachments WHERE id = ANY($1) ORDER BY id ${lock ? 'FOR KEY SHARE' : ''}`,
    [ids],
  );
  return checkEmailFiles(ids, new Map(rows.map((r) => [r.id, attachmentOut(r)])), where);
}

/**
 * The details of one email's files from a map of id → details, in order. Throws a 400 when one is missing
 * (deleted from the library) or they come to more than one email can carry.
 */
export function checkEmailFiles(ids, byId, where = '') {
  const at = where ? `${where}: ` : '';
  if ((ids || []).some((id) => !byId.has(id))) {
    throw httpError(400, `${at}a file attached here has been deleted from the library. Take it out, or attach it again.`);
  }
  const files = (ids || []).map((id) => byId.get(id));
  const total = files.reduce((n, f) => n + f.size, 0);
  if (total > MAX_EMAIL_BYTES) {
    throw httpError(400, `${at}the files come to ${formatBytes(total)}. One email can carry up to ${formatBytes(MAX_EMAIL_BYTES)} of files: take one out, or attach smaller versions.`);
  }
  return files;
}

/** A map of id → file details for every id in these lists (for showing what's attached). */
export async function fileDetails(lists, db = { query }) {
  const ids = [...new Set(lists.flat().filter(Boolean))];
  if (!ids.length) return new Map();
  const { rows } = await db.query(`SELECT ${META_COLS} FROM attachments WHERE id = ANY($1)`, [ids]);
  return new Map(rows.map((r) => [r.id, attachmentOut(r)]));
}

/**
 * The files to send with an email, contents and all, in the order attached. A file that's gone (it can't be
 * deleted while an email that's due names it, so this means something went wrong) stops the email: it never
 * goes without a file it was written with.
 */
export async function loadAttachmentFiles(ids, db = { query }) {
  if (!ids?.length) return [];
  const { rows } = await db.query(`SELECT ${META_COLS}, data FROM attachments WHERE id = ANY($1)`, [ids]);
  const byId = new Map(rows.map((r) => [r.id, r]));
  if (ids.some((id) => !byId.has(id))) {
    const err = new Error('A file attached to this email has been deleted from the library, so it wasn’t sent. Attach the file again (or take it out of the email), then add the lead again.');
    err.contentError = true;
    throw err;
  }
  return ids.map((id) => {
    const r = byId.get(id);
    return { ...attachmentOut(r), content: r.data };
  });
}

/**
 * Where these files are attached: templates, cadences that haven't ended (every version, switched on or not),
 * and sends still to reach the step that carries them. Returns a map of id → [{ kind: 'template' | 'cadence' |
 * 'send', id, name, step, version, blocking }]; a file can't be deleted while anything blocking names it.
 */
export async function usageOf(ids, db = { query }) {
  const out = new Map();
  if (!ids?.length) return out;
  const { rows } = await db.query(
    `SELECT a.file_id, 'template' AS kind, t.id AS ref_id, t.name, NULL::int AS step, NULL::text AS version, FALSE AS blocking
       FROM outreach_templates t CROSS JOIN LATERAL UNNEST(t.attachment_ids) AS a(file_id) WHERE a.file_id = ANY($1)
     UNION ALL
     SELECT a.file_id, 'cadence', c.id, c.name, s.step_order, v.label, TRUE
       FROM step_variants v JOIN campaign_steps s ON s.id = v.step_id JOIN campaigns c ON c.id = s.campaign_id
       CROSS JOIN LATERAL UNNEST(v.attachment_ids) AS a(file_id)
       WHERE a.file_id = ANY($1) AND v.removed_at IS NULL AND c.origin = 'cadence' AND c.status <> 'completed'
     UNION ALL
     SELECT a.file_id, 'send', c.id, c.name, s.step_order, NULL, TRUE
       FROM campaign_steps s JOIN campaigns c ON c.id = s.campaign_id CROSS JOIN LATERAL UNNEST(s.attachment_ids) AS a(file_id)
       WHERE a.file_id = ANY($1) AND c.origin <> 'cadence' AND c.status <> 'completed'
         AND EXISTS (SELECT 1 FROM campaign_leads cl WHERE cl.campaign_id = c.id AND cl.status IN ('pending', 'in_progress')
           AND cl.next_step <= s.step_order)
     ORDER BY 1, 2, 4, 5, 6`,
    [ids],
  );
  for (const r of rows) {
    if (!out.has(r.file_id)) out.set(r.file_id, []);
    out.get(r.file_id).push({ kind: r.kind, id: r.ref_id, name: r.name, step: r.step, version: r.version, blocking: r.blocking });
  }
  return out;
}

/** "Cadence “Hotels” (step 2, version B)", for the reasons a file can't be deleted. */
export function usageLabel(u) {
  if (u.kind === 'template') return `Template “${u.name}”`;
  if (u.kind === 'cadence') return `Cadence “${u.name}” (step ${u.step}${u.version ? `, version ${u.version}` : ''})`;
  return `Emails still to send: “${u.name}”`;
}

/**
 * Deletes a file from the library, inside the caller's transaction. Refused (409, with `used_in`) while a
 * cadence or a send still to go names it; templates and finished sends simply lose it. Returns
 * { templates: how many templates it was taken out of }.
 */
export async function deleteAttachment(db, id) {
  const { rows: [file] } = await db.query('SELECT id, filename FROM attachments WHERE id = $1 FOR UPDATE', [id]);
  if (!file) throw httpError(404, 'That file is no longer in the library.');
  const used = ((await usageOf([id], db)).get(id) || []).filter((u) => u.blocking);
  if (used.length) {
    const names = used.slice(0, 3).map(usageLabel).join('; ');
    throw Object.assign(
      httpError(409, `“${file.filename}” is still attached to emails that are due to go: ${names}${used.length > 3 ? ` and ${used.length - 3} more` : ''}. Take it out of them (or end those sends) first.`),
      { used_in: used },
    );
  }
  const t = await db.query('UPDATE outreach_templates SET attachment_ids = array_remove(attachment_ids, $1) WHERE $1 = ANY(attachment_ids)', [id]);
  await db.query('UPDATE campaign_steps SET attachment_ids = array_remove(attachment_ids, $1) WHERE $1 = ANY(attachment_ids)', [id]);
  await db.query('UPDATE step_variants SET attachment_ids = array_remove(attachment_ids, $1) WHERE $1 = ANY(attachment_ids)', [id]);
  await db.query('DELETE FROM attachments WHERE id = $1', [id]);
  return { templates: t.rowCount };
}

/** The library: every file (newest first) with where it's attached, and how full it is. */
export async function listAttachments() {
  const { rows } = await query(`SELECT ${META_COLS} FROM attachments ORDER BY created_at DESC, id DESC`);
  const usage = await usageOf(rows.map((r) => r.id));
  const used = rows.reduce((n, r) => n + Number(r.size), 0);
  return {
    files: rows.map((r) => ({ ...attachmentOut(r), used_in: usage.get(r.id) || [] })),
    library: { used_bytes: used, max_bytes: MAX_LIBRARY_BYTES },
    limits: { max_file_bytes: MAX_FILE_BYTES, max_email_bytes: MAX_EMAIL_BYTES, max_files: MAX_FILES_PER_EMAIL, heavy_bytes: HEAVY_EMAIL_BYTES },
    types: Object.entries(FILE_TYPES).map(([type, t]) => ({ type, label: t.label, exts: t.exts })),
  };
}
