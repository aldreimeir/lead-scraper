// Change tracking (src/watch/): how it stands and the newest changes (Settings → Data sources), and "Check now" on
// one lead (the lead panel).
import { Router } from 'express';
import { getSettings } from '../settings.js';
import { idParam } from '../utils/input.js';
import { watchStatus, recentChanges, checkLeadNow, watchFor } from '../watch/runner.js';
import { CHANGE_KINDS } from '../watch/snapshot.js';

const r = Router();
r.param('id', idParam);

r.get('/watch', async (_req, res) => {
  const [settings, status, recent] = await Promise.all([getSettings(), watchStatus(), recentChanges(12)]);
  res.json({ ...settings.watch, status, recent, kinds: CHANGE_KINDS });
});

r.post('/leads/:id/watch', async (req, res) => {
  const ok = await checkLeadNow(req.params.id);
  if (!ok) return res.status(400).json({ message: 'This lead has no website to check.' });
  res.json({ ok: true, watch: await watchFor(req.params.id) });
});

export default r;
