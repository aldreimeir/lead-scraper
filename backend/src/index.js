import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { config } from './config.js';
import { pool } from './db.js';
import { login, logout, logoutEverywhere, currentUser, requireAuth, authConfigured } from './auth.js';
import scrapeRoutes from './routes/scrape.js';
import leadRoutes from './routes/leads.js';
import campaignRoutes from './routes/campaigns.js';
import gmailRoutes, { gmailPublic } from './routes/gmail.js';
import settingsRoutes from './routes/settings.js';
import outreachRoutes from './routes/outreach.js';
import cadenceRoutes from './routes/cadences.js';
import attachmentRoutes from './routes/attachments.js';
import reputationRoutes from './routes/reputation.js';
import bookingRoutes, { bookingPublic } from './routes/booking.js';
import adminRoutes from './routes/admin.js';
import alertRoutes from './routes/alerts.js';
import watchRoutes from './routes/watch.js';
import { bookingPage } from './booking/page.js';
import { startBookingSync, stopBookingSync } from './booking/bookings.js';
import { readUnsubscribeToken, unsubscribeEmail, unsubscribePage, loadLinkKey } from './email/unsubscribe.js';
import { getSettings } from './settings.js';
import { getMailbox } from './email/mailbox.js';
import { startJobRunner, stopJobRunner } from './jobs/runner.js';
import { warmDirectory } from './scraper/directory.js';
import { startSender, stopSender } from './email/sender.js';
import { startInboxSync, stopInboxSync } from './email/inbox.js';
import { startEnricher, stopEnricher } from './enrich/runner.js';
import { startWatcher, stopWatcher } from './watch/runner.js';
import { startPressReader, stopPressReader } from './watch/press.js';
import { backfillContacts } from './enrich/contacts.js';
import { startPostmasterSync, stopPostmasterSync } from './email/postmaster.js';
import { googleSpamGuard } from './email/reputation.js';
import { isBadValueError } from './utils/input.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const distDir = process.env.FRONTEND_DIST || path.resolve(here, '../../frontend/dist');
const widgetFile = path.join(here, 'booking/widget/widget.js');

export function createApp() {
  const app = express();
  app.set('trust proxy', 1); // Railway / Render terminate TLS in front of the app
  app.disable('x-powered-by');
  app.use(helmet({
    contentSecurityPolicy: {
      useDefaults: true,
      directives: {
        'img-src': ["'self'", 'data:'],
        'style-src': ["'self'", "'unsafe-inline'"],
        'connect-src': ["'self'"],
        'form-action': ["'self'"],
        'frame-ancestors': ["'none'"],
      },
    },
    crossOriginEmbedderPolicy: false,
    referrerPolicy: { policy: 'same-origin' },
  }));
  app.use(cookieParser());
  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: false, limit: '64kb' }));

  // Public, for Railway's health check: says whether the database answers, never why not (the error can
  // name hosts and users). The reason goes to the server's log.
  app.get('/healthz', async (_req, res) => {
    try {
      await pool.query('SELECT 1');
      res.json({ ok: true });
    } catch (err) {
      console.error('[healthz] database check failed:', err.message);
      res.status(503).json({ ok: false, error: 'database_unavailable' });
    }
  });

  // ---- One-click unsubscribe (public). GET shows a confirm page; POST unsubscribes.
  // RFC 8058: mailbox providers POST "List-Unsubscribe=One-Click" to the same URL.
  const senderName = async () => {
    const [settings, mailbox] = await Promise.all([getSettings(), getMailbox().catch(() => null)]);
    return settings.sender.from_name || mailbox?.displayName || 'Human Studios';
  };
  app.get('/u/:token', async (req, res) => {
    await loadLinkKey().catch(() => null);
    const t = readUnsubscribeToken(req.params.token);
    res.set('Cache-Control', 'no-store').set('X-Robots-Tag', 'noindex');
    res.type('html').send(unsubscribePage({ email: t?.email, state: t ? 'confirm' : 'invalid', token: req.params.token, senderName: await senderName() }));
  });
  app.post('/u/:token', async (req, res) => {
    await loadLinkKey().catch(() => null);
    const t = readUnsubscribeToken(req.params.token);
    res.set('Cache-Control', 'no-store');
    if (!t) return res.status(400).type('html').send(unsubscribePage({ state: 'invalid', senderName: await senderName() }));
    await unsubscribeEmail(t.email, { source: req.body?.['List-Unsubscribe'] === 'One-Click' ? 'one_click' : 'link' });
    return res.type('html').send(unsubscribePage({ email: t.email, state: 'done', senderName: await senderName() }));
  });

  // ---- The booking scheduler (public): the script the booking page on humanstudios.co loads, and the
  // app's own copy of the page. Another website may load the script, so it's marked cross-origin.
  app.get('/book/widget.js', (_req, res) => {
    res.set('Cross-Origin-Resource-Policy', 'cross-origin');
    res.set('Access-Control-Allow-Origin', '*');
    res.set('Cache-Control', 'public, max-age=300');
    res.type('application/javascript');
    res.sendFile(widgetFile);
  });
  app.get('/book', async (_req, res) => {
    res.set('Cache-Control', 'no-cache').set('X-Robots-Tag', 'noindex');
    res.type('html').send(bookingPage(await getSettings()));
  });

  // ---- Auth
  app.get('/api/auth/me', async (req, res) => {
    res.json({ user: await currentUser(req), authConfigured: authConfigured() });
  });
  app.post('/api/auth/login', login);
  app.post('/api/auth/logout', logout);
  app.post('/api/auth/logout-everywhere', requireAuth, logoutEverywhere);

  // ---- API
  app.use('/api', gmailPublic); // OAuth callback (validated by signed state + cookie)
  app.use('/api/public/booking', bookingPublic); // the booking page on humanstudios.co (src/routes/booking.js)
  app.use('/api', requireAuth);
  app.use('/api', scrapeRoutes);
  app.use('/api', leadRoutes);
  app.use('/api', campaignRoutes);
  app.use('/api', gmailRoutes);
  app.use('/api', settingsRoutes);
  app.use('/api', outreachRoutes);
  app.use('/api', cadenceRoutes);
  app.use('/api', attachmentRoutes);
  app.use('/api', reputationRoutes);
  app.use('/api', bookingRoutes);
  app.use('/api', adminRoutes);
  app.use('/api', alertRoutes);
  app.use('/api', watchRoutes);
  app.use('/api', (_req, res) => res.status(404).json({ message: 'Not found' }));

  // ---- Frontend (built React app) with SPA fallback
  if (fs.existsSync(path.join(distDir, 'index.html'))) {
    app.use(express.static(distDir, { index: false, maxAge: '1h', setHeaders: (res, file) => {
      if (/\/assets\//.test(file)) res.set('Cache-Control', 'public, max-age=31536000, immutable');
    } }));
    app.use((req, res, next) => {
      if (!['GET', 'HEAD'].includes(req.method) || req.path.startsWith('/api/')) return next();
      res.set('Cache-Control', 'no-cache');
      return res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    app.get('/', (_req, res) => res.type('text').send('API is running. Build the frontend (npm run build) to use the app.'));
  }

  // ---- Errors
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, _next) => {
    // A value the database couldn't take (text where a number or date goes, a number out of range) came from the
    // request: say so with a 400. It's still logged, in case a page sent it.
    if (!err.status && !err.statusCode && isBadValueError(err)) {
      console.warn(`[api] ${req.method} ${req.path}: value refused by the database (${err.code}): ${err.message}`);
      if (res.headersSent) return;
      return res.status(400).json({ message: 'One of the values sent isn’t valid. Check it and try again.' });
    }
    // The database's time limits (db.js): it took too long, or couldn't be reached. Worth trying again.
    if (!err.status && (err.code === '57014' || /timeout exceeded when trying to connect|connection timeout/i.test(err.message || ''))) {
      console.error(`[api] ${req.method} ${req.path}: database too slow or unreachable:`, err.message);
      if (res.headersSent) return;
      const slow = err.code === '57014';
      return res.status(503).json({ message: slow ? 'The database took too long to answer. Try again in a moment.' : 'The database isn’t answering right now. Try again in a minute.' });
    }
    const status = err.status || err.statusCode || 500;
    if (status >= 500) console.error(`[api] ${req.method} ${req.path}:`, err);
    if (res.headersSent) return;
    res.status(status).json({ message: status >= 500 ? 'Something went wrong on the server.' : err.message });
  });
  return app;
}

// Settings the app must never run without once it's on the internet.
function fatalConfigProblems() {
  if (!config.isProd) return [];
  const problems = [];
  if (!config.databaseUrl) problems.push('DATABASE_URL is not set.');
  if (String(config.sessionSecret).length < 24) problems.push('SESSION_SECRET must be a random value of at least 24 characters (e.g. `openssl rand -hex 32`).');
  if (String(config.encryptionKey).length < 24) problems.push('ENCRYPTION_KEY must be a random value of at least 24 characters, different from SESSION_SECRET.');
  if (config.encryptionKey && config.encryptionKey === config.sessionSecret) problems.push('ENCRYPTION_KEY must be different from SESSION_SECRET.');
  if (String(config.auth.password).length < 10) problems.push('AUTH_PASSWORD must be at least 10 characters: this app can send email as your domain.');
  return problems;
}

function checkConfig() {
  const warnings = [];
  if (!config.databaseUrl) warnings.push('DATABASE_URL is not set.');
  if (!config.auth.password) warnings.push('AUTH_PASSWORD is not set: nobody can log in.');
  if (!process.env.SESSION_SECRET) warnings.push('SESSION_SECRET is not set: sessions and links reset on every restart.');
  if (!process.env.ENCRYPTION_KEY) warnings.push('ENCRYPTION_KEY is not set: the Gmail connection will be lost on restart.');
  if (!config.unsubscribeBaseUrl) warnings.push('PUBLIC_BASE_URL is not set: one-click unsubscribe links are disabled until it is.');
  for (const w of warnings) console.warn(`[config] ${w}`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const fatal = fatalConfigProblems();
  if (fatal.length) {
    for (const f of fatal) console.error(`[config] ${f}`);
    console.error('[config] Refusing to start. Add the missing variables (see .env.example and the README), then redeploy.');
    process.exit(1);
  }
  checkConfig();
  const app = createApp();
  const server = app.listen(config.port, () => {
    console.log(`[server] listening on :${config.port}`);
    loadLinkKey().catch((err) => console.error('[unsubscribe] link key not loaded yet:', err.message));
    if (!config.workers.disabled) {
      startJobRunner().catch((err) => console.error('[jobs] failed to start:', err.message));
      warmDirectory();
      startSender();
      startInboxSync();
      // "Find people": one lead at a time, while no search runs. The people already on leads are listed once.
      backfillContacts().catch((err) => console.error('[contacts] listing the people already on leads failed:', err.message));
      startEnricher();
      // Change tracking: each saved lead's own website read again about once a month, while no search runs.
      startWatcher();
      startPressReader();
      // Google's spam rate for the domain, a few times a day; a high number pauses sending straight away.
      startPostmasterSync({ afterSync: () => googleSpamGuard() });
      // Calls moved, deleted or declined in Google Calendar, every 10 minutes.
      startBookingSync();
    }
  });
  // Railway sends SIGTERM when it replaces or restarts the server (railway.json gives it 30 seconds
  // before SIGKILL). A running search is handed back for the next server to carry on, and an email
  // being sent is let finish, before the database connection closes.
  let shuttingDown = false;
  const shutdown = async (why, code = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[server] shutting down (${why})`);
    setTimeout(() => process.exit(code), 25000).unref();
    server.close();
    stopInboxSync();
    stopPostmasterSync();
    stopBookingSync();
    await Promise.allSettled([
      stopJobRunner({ reason: why === 'crash' ? 'crash' : 'shutdown', waitMs: 15000 }),
      stopSender({ waitMs: 15000 }),
      stopEnricher({ waitMs: 10000 }),
      stopWatcher({ waitMs: 10000 }),
      stopPressReader({ waitMs: 5000 }),
    ]);
    await pool.end().catch(() => {});
    process.exit(code);
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  // A stray rejected promise (a dropped connection, say) is logged rather than taking the server down.
  process.on('unhandledRejection', (reason) => {
    console.error('[server] unhandled promise rejection (the server keeps running):', reason);
  });
  // A real crash: hand the search back, then exit so Railway restarts the server, which carries it on.
  process.on('uncaughtException', (err) => {
    console.error('[server] crashed:', err);
    shutdown('crash', 1);
  });
}
