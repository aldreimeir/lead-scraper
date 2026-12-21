// Change tracking (src/watch/): how it stands and the newest changes (Settings → Data sources), "Check now" on one
// lead (the lead panel), and the trade press reader's feeds and the job moves it found.
import { Router } from 'express';
import { getSettings } from '../settings.js';
import { idParam } from '../utils/input.js';
import { watchStatus, recentChanges, checkLeadNow, watchFor } from '../watch/runner.js';
import { CHANGE_KINDS } from '../watch/snapshot.js';
import { pressStatus, readPressNow } from '../watch/press.js';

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

r.get('/press', async (_req, res) => {
  const settings = await getSettings({ fresh: true });
  res.json({ ...settings.press, status: await pressStatus(settings) });
});

r.post('/press/read', async (_req, res) => {
  if (!(await readPressNow())) return res.status(409).json({ message: 'Switch the trade press on and add a feed first.' });
  res.status(202).json({ ok: true, started: true });
});

export default r;
