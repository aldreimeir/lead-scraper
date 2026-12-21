import 'dotenv/config';

const num = (v, d) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : d;
};

const trimSlash = (s) => String(s || '').trim().replace(/\/+$/, '');

export const config = {
  port: num(process.env.PORT, 4000),
  nodeEnv: process.env.NODE_ENV || 'development',
  isProd: process.env.NODE_ENV === 'production',
  databaseUrl: process.env.DATABASE_URL || '',

  auth: {
    user: process.env.AUTH_USER || 'admin',
    password: process.env.AUTH_PASSWORD || '',
  },
  sessionSecret: process.env.SESSION_SECRET || '',
  encryptionKey: process.env.ENCRYPTION_KEY || '',

  // Public URL of this deployment, e.g. https://outreach.humanstudios.co
  // Used for the Google OAuth redirect URI and one-click unsubscribe links.
  publicBaseUrl: trimSlash(process.env.PUBLIC_BASE_URL),
  // Unsubscribe links fall back to the address Railway gives the service, so every email keeps Gmail's
  // one-click Unsubscribe button (people who can unsubscribe don't press "Report spam").
  unsubscribeBaseUrl: trimSlash(process.env.PUBLIC_BASE_URL)
    || (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${trimSlash(process.env.RAILWAY_PUBLIC_DOMAIN.replace(/^https?:\/\//, ''))}` : ''),

  // Where the app is hosted. Railway sets these on every deployment; it blocks outgoing email
  // ports (SMTP) on its Free, Trial and Hobby plans, which the email setup explains.
  platform: {
    railway: Boolean(process.env.RAILWAY_ENVIRONMENT_ID || process.env.RAILWAY_PROJECT_ID || process.env.RAILWAY_SERVICE_ID),
  },

  sender: {
    // The mailbox campaigns must be sent from. The connect flow refuses any other account.
    expectedEmail: (process.env.SENDER_EMAIL || 'hello@humanstudios.co').toLowerCase(),
    domain: ((process.env.SENDER_EMAIL || 'hello@humanstudios.co').split('@')[1] || '').toLowerCase(),
  },

  google: {
    clientId: process.env.GOOGLE_CLIENT_ID || '',
    clientSecret: process.env.GOOGLE_CLIENT_SECRET || '',
    // Overridable only so the test-suite can point at a local mock server.
    gmailApiBase: trimSlash(process.env.GMAIL_API_BASE) || 'https://gmail.googleapis.com',
    tokenUrl: process.env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token',
    authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    revokeUrl: process.env.GOOGLE_REVOKE_URL || 'https://oauth2.googleapis.com/revoke',
    postmasterBase: trimSlash(process.env.POSTMASTER_API_BASE) || 'https://gmailpostmastertools.googleapis.com',
    calendarBase: trimSlash(process.env.CALENDAR_API_BASE) || 'https://www.googleapis.com',
    placesApiKey: process.env.GOOGLE_MAPS_API_KEY || process.env.GOOGLE_PLACES_API_KEY || '',
    placesBase: trimSlash(process.env.PLACES_API_BASE) || 'https://places.googleapis.com',
  },

  // The booking page (src/booking/): websites allowed to show the scheduler and take bookings through
  // this server. Empty = the sending domain (https://humanstudios.co and https://www.humanstudios.co)
  // plus the shop's own Shopify address, where its theme editor shows the page. Not other Shopify stores, nor
  // Shopify's shareable preview links: anyone can make those. List one in BOOKING_ORIGINS to allow it.
  booking: {
    origins: String(process.env.BOOKING_ORIGINS || '').split(',').map((s) => trimSlash(s).toLowerCase()).filter(Boolean),
    shopOrigin: 'https://7rmvf0-kh.myshopify.com',
  },

  sources: {
    serpApiKey: process.env.SERPAPI_KEY || '',
    serpApiBase: trimSlash(process.env.SERPAPI_BASE) || 'https://serpapi.com',
    braveKey: process.env.BRAVE_SEARCH_API_KEY || '',
    braveBase: trimSlash(process.env.BRAVE_API_BASE) || 'https://api.search.brave.com',
    overpassUrls: (process.env.OVERPASS_URLS || 'https://overpass-api.de/api/interpreter,https://overpass.kumi.systems/api/interpreter')
      .split(',').map((s) => s.trim()).filter(Boolean),
    duckDuckGoUrl: process.env.DUCKDUCKGO_URL || 'https://html.duckduckgo.com/html/',
    // The Sydney business directory (Overture Maps open data, free). OVERTURE_RELEASE pins a release.
    overtureBase: trimSlash(process.env.OVERTURE_BASE) || 'https://overturemaps-us-west-2.s3.us-west-2.amazonaws.com',
    overtureRelease: (process.env.OVERTURE_RELEASE || '').trim(),
    directoryDisabled: process.env.DIRECTORY_DISABLED === 'true',
    directoryRefreshDays: num(process.env.DIRECTORY_REFRESH_DAYS, 7),
  },

  // Finding the people at each lead's business (src/enrich/). Hunter is optional and paid: it's only used once
  // HUNTER_API_KEY is set and it's switched on in Settings → Data sources.
  enrich: {
    hunterKey: process.env.HUNTER_API_KEY || '',
    hunterBase: trimSlash(process.env.HUNTER_API_BASE) || 'https://api.hunter.io/v2',
    tickMs: num(process.env.ENRICH_TICK_MS, 15000),
  },

  // Change tracking (src/watch/): each saved lead's own website read again about once a month, a few at a time.
  watch: {
    tickMs: num(process.env.WATCH_TICK_MS, 60000),
  },

  scraper: {
    // Websites checked at once. Each one is a different site, so this is gentle on every host.
    concurrency: Math.min(48, num(process.env.SCRAPER_CONCURRENCY, 24)),
    perHostConcurrency: 2,
    requestTimeoutMs: num(process.env.SCRAPER_TIMEOUT_MS, 9000),
    maxPagesPerSite: num(process.env.SCRAPER_MAX_PAGES, 8),
    userAgent: process.env.SCRAPER_USER_AGENT
      || 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    cacheDays: num(process.env.SCRAPER_CACHE_DAYS, 30),
    // Longest one search may run; big targets get longer (see pipeline.js).
    jobTimeoutMs: num(process.env.SCRAPER_JOB_TIMEOUT_MIN, 25) * 60 * 1000,
  },

  workers: {
    // Lets tests or a read-only replica switch the background loops off.
    disabled: process.env.DISABLE_WORKERS === 'true',
    senderTickMs: num(process.env.SENDER_TICK_MS, 20000),
    inboxSyncMs: num(process.env.INBOX_SYNC_MS, 180000),
    postmasterSyncMs: num(process.env.POSTMASTER_SYNC_MS, 6 * 3600 * 1000), // Google updates once a day
  },
};

export function publicBaseUrl(req) {
  if (config.publicBaseUrl) return config.publicBaseUrl;
  if (!req) return '';
  const proto = req.headers['x-forwarded-proto']?.split(',')[0] || req.protocol || 'https';
  return `${proto}://${req.get('host')}`;
}
