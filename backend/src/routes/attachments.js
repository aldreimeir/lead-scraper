// The file library for outreach emails (email/attachments.js): PDFs and pictures added once and attached to
// templates, sends, cadence emails and one-off emails by id.
import { Router } from 'express';
import multer from 'multer';
import { idParam } from '../utils/input.js';
import { one, tx } from '../db.js';
import {
  saveAttachment, renameAttachment, deleteAttachment, listAttachments, formatBytes, MAX_FILE_BYTES,
} from '../email/attachments.js';

const r = Router();
r.param('id', idParam);

// One file at a time, held in memory while it's checked (never written to the server's disk). Browsers send a
// file's name in UTF-8 without saying so.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_BYTES, files: 1, fields: 4, parts: 5 },
  defParamCharset: 'utf8',
});

function fileUpload(req, res, next) {
  upload.single('file')(req, res, (err) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ message: `That file is over ${formatBytes(MAX_FILE_BYTES)}. Export the PDF for screen (not print), or save a smaller picture.` });
    }
    if (err instanceof multer.MulterError) return res.status(400).json({ message: 'Add one file at a time.' });
    return next(err);
  });
}

r.get('/attachments', async (_req, res) => {
  res.json(await listAttachments());
});

r.post('/attachments', fileUpload, async (req, res) => {
  if (!req.file) return res.status(400).json({ message: 'Choose a file to add.' });
  const { file, existing } = await saveAttachment(req.file.buffer, req.file.originalname);
  res.status(existing ? 200 : 201).json({ file, existing });
});

// The file itself, to look at (a picture or PDF opens in the browser) or, with ?download=1, to save.
r.get('/attachments/:id/file', async (req, res) => {
  const row = await one('SELECT id, filename, content_type, size, data FROM attachments WHERE id = $1', [req.params.id]);
  if (!row) return res.status(404).json({ message: 'That file is no longer in the library.' });
  const fallback = row.filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(row.filename).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  res.set({
    'Content-Type': row.content_type,
    'Content-Length': String(row.data.length),
    'Content-Disposition': `${req.query.download ? 'attachment' : 'inline'}; filename="${fallback}"; filename*=UTF-8''${encoded}`,
    'Cache-Control': 'private, max-age=3600',
    'X-Content-Type-Options': 'nosniff',
  });
  // Browsers' PDF viewers don't open under the app's Content-Security-Policy (it allows no plugins). Only
  // checked PDFs and pictures are served here, and never as anything else (nosniff).
  if (row.content_type === 'application/pdf') res.removeHeader('Content-Security-Policy');
  res.end(row.data);
});

r.patch('/attachments/:id', async (req, res) => {
  res.json({ file: await renameAttachment(req.params.id, req.body?.filename) });
});

r.delete('/attachments/:id', async (req, res) => {
  try {
    const removed = await tx((db) => deleteAttachment(db, Number(req.params.id)));
    res.json({ ok: true, removed_from: removed });
  } catch (err) {
    if (err.status === 409) return res.status(409).json({ message: err.message, used_in: err.used_in });
    throw err;
  }
});

export default r;
