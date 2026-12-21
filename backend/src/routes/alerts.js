// Settings → Alerts: where alert emails go, the last ones, and a test (src/alerts.js).
import { Router } from 'express';
import { getSettings } from '../settings.js';
import { getMailbox } from '../email/mailbox.js';
import { ALERT_KINDS, DAILY_MAX, REPEAT_HOURS, alertAddress, raiseAlert, recentAlerts } from '../alerts.js';

const r = Router();

r.get('/alerts', async (_req, res) => {
  const [settings, mailbox, recent] = await Promise.all([getSettings(), getMailbox(), recentAlerts()]);
  res.json({
    enabled: Boolean(settings.alerts?.enabled),
    email: settings.alerts?.email || '',
    to: alertAddress(settings, mailbox),
    connected: Boolean(mailbox.kind && mailbox.connected),
    kinds: ALERT_KINDS,
    repeatHours: REPEAT_HOURS,
    dailyMax: DAILY_MAX,
    recent,
  });
});

// A test goes even with alerts switched off, at most once a minute.
r.post('/alerts/test', async (_req, res) => {
  const entry = await raiseAlert('test', {
    title: 'Test alert',
    lines: [
      'This is what an alert from Human Studios Outreach looks like.',
      'You’ll get one when a search fails, when sending pauses itself, when careful mode starts, or when the booking page can’t reach the calendar.',
    ],
    path: '/settings/alerts',
  }, { test: true });
  if (!entry) return res.status(500).json({ message: 'The test alert couldn’t be recorded. Try again in a minute.' });
  res.json(entry);
});

export default r;
