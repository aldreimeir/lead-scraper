// Reputation guards: checks the sender runs before an email goes out. Each one holds or pauses
// sending when carrying on would hurt hello@humanstudios.co's standing with Gmail and Outlook.
//  - Domain authentication: on hold until SPF and DKIM pass. Google requires senders to authenticate,
//    and mail without it goes to spam. The hold lifts by itself once the records are fixed.
//  - Bounces and opt-outs: sending pauses when either climbs. Opt-outs, "not interested" replies and
//    replies calling the email spam stand in for spam reports, which Gmail never shows to senders one
//    by one. (The spam-rate brakes built on them and on Google Postmaster Tools are in reputation.js.)
//  - Blocklist: sending pauses if the domain is on the Spamhaus domain blocklist.
import { config } from '../config.js';
import { one } from '../db.js';
import { getSettings, updateSettings, getState, setState } from '../settings.js';
import { checkSenderDomain, checkBlocklist } from './dns.js';
import { dnsWorks } from './verify.js';
import { raiseAlert } from '../alerts.js';

const OUT_KINDS = "('campaign', 'direct')";
const WEEK_MS = 7 * 86400000;
export const MIN_SENT = 20; // below this many emails a rate means little
export const MIN_OPT_OUTS = 3; // and one or two opt-outs are normal

const pct = (x) => `${(Math.round(x * 1000) / 10).toString()}%`;

/** Should a rate pause sending? { sent, events, limit, minEvents } */
export function rateTrips({ sent, events, limit, minEvents = 1 }) {
  return sent >= MIN_SENT && events >= minEvents && events / sent >= limit;
}

// After an automatic pause the cause has been looked at, so once sending resumes the rates count
// from the pause: last week's bounces don't pause it again straight away.
export async function countFrom(now) {
  const reset = await getState('sender:guard_reset_at');
  const weekAgo = new Date(now.getTime() - WEEK_MS);
  return reset && new Date(reset) > weekAgo ? new Date(reset) : weekAgo;
}

export async function autoPause(reason) {
  await updateSettings({ sending: { paused: true, auto_paused_reason: reason } });
  await setState('sender:guard_reset_at', new Date().toISOString());
  console.warn(`[sender] ${reason}`);
  await alertPaused(reason);
}

/** Emails the owner that sending paused itself, and why (src/alerts.js). */
export function alertPaused(reason) {
  return raiseAlert('sending_paused', {
    title: 'Sending paused itself',
    lines: [String(reason).replace(/^Paused automatically:\s*/, ''), '', 'Nothing more goes out until you resume sending in Outreach.'],
    path: '/outreach',
  });
}

export async function bounceGuard(settings, now = new Date()) {
  const from = await countFrom(now);
  const row = await one(
    `SELECT COUNT(*) FILTER (WHERE kind = 'bounce') AS bounces,
            COUNT(*) FILTER (WHERE direction = 'out' AND kind IN ${OUT_KINDS}) AS sent
     FROM messages WHERE created_at > $1`,
    [from],
  );
  const sent = Number(row.sent);
  const bounces = Number(row.bounces);
  const limit = settings.sending.bounce_pause_rate;
  if (!rateTrips({ sent, events: bounces, limit })) return false;
  await autoPause(`Paused automatically: ${bounces} of the last ${sent} emails bounced (${pct(bounces / sent)}; the limit is ${pct(limit)}). High bounce rates damage the domain’s reputation. Remove or fix the bad addresses, then resume.`);
  return true;
}

export async function complaintGuard(settings, now = new Date()) {
  const from = await countFrom(now);
  const row = await one(
    `SELECT (SELECT COUNT(*) FROM messages WHERE direction = 'out' AND kind IN ${OUT_KINDS} AND created_at > $1) AS sent,
            (SELECT COUNT(*) FROM suppressions WHERE reason IN ('unsubscribed', 'not_interested') AND created_at > $1)
              + (SELECT COUNT(*) FROM messages WHERE direction = 'in' AND kind = 'complaint' AND created_at > $1) AS opt_outs`,
    [from],
  );
  const sent = Number(row.sent);
  const optOuts = Number(row.opt_outs);
  const limit = settings.sending.complaint_pause_rate;
  if (!rateTrips({ sent, events: optOuts, limit, minEvents: MIN_OPT_OUTS })) return false;
  await autoPause(`Paused automatically: ${optOuts} people opted out or replied “not interested” to the last ${sent} emails (${pct(optOuts / sent)}; the limit is ${pct(limit)}). Gmail never tells senders about spam reports, and this is the nearest warning sign that the emails feel unwanted. Check who you’re emailing and what the email says, then resume.`);
  return true;
}

// ---------------------------------------------------------------------------
// Domain authentication (SPF and DKIM)
// ---------------------------------------------------------------------------
const AUTH_TTL_MS = 6 * 3600e3; // re-checked every 6 hours,
const AUTH_HELD_TTL_MS = 15 * 60e3; // and every 15 minutes while it's holding sending, so a fix is picked up fast

/** From a checkSenderDomain result: why sending is on hold (SPF or DKIM definitely failing), or null. */
export function authHoldFrom(check) {
  const failing = (check?.checks || []).filter((c) => (c.key === 'spf' || c.key === 'dkim') && c.status === 'fail');
  if (!failing.length) return null;
  const names = failing.map((c) => c.label).join(' and ');
  return {
    reason: `On hold until ${names} ${failing.length > 1 ? 'are' : 'is'} set up for ${check.domain}. Gmail requires senders to authenticate their domain, and email without it lands in spam or is refused. Outreach → Settings shows the record to add; sending starts again by itself once it’s in place.`,
    failing: failing.map((c) => ({ key: c.key, label: c.label, message: c.message, fix: c.fix })),
  };
}

/** Stores a DNS check for the sender and the Outreach → Settings panel. Returns the sender's view. */
async function recordDomainAuth(check) {
  let hold = authHoldFrom(check);
  // A server that can't look anything up sees every record as missing: never hold on that.
  if (hold && !(await dnsWorks())) hold = null;
  const state = {
    domain: check.domain,
    checkedAt: check.checkedAt,
    hold,
    spf: check.checks.find((c) => c.key === 'spf')?.status || 'unknown',
    dkim: check.checks.find((c) => c.key === 'dkim')?.status || 'unknown',
  };
  await setState('sender:domain_auth', state);
  await setState('dns_check', check);
  return state;
}

/** Runs the DNS check now. Returns { check (full result), auth (the sender's view) }. */
export async function refreshDomainAuth(settings = null) {
  const s = settings || await getSettings();
  const check = await checkSenderDomain(config.sender.domain, undefined, { dkimSelector: s.sender?.dkim_selector });
  return { check, auth: await recordDomainAuth(check) };
}

/** The sender's view of SPF/DKIM, from the last check if it's recent enough. */
export async function domainAuth({ settings = null, now = new Date(), fresh = false } = {}) {
  const cached = await getState('sender:domain_auth');
  if (!fresh && cached?.checkedAt && cached.domain === config.sender.domain) {
    const age = now - new Date(cached.checkedAt);
    if (age >= 0 && age < (cached.hold ? AUTH_HELD_TTL_MS : AUTH_TTL_MS)) return cached;
  }
  return (await refreshDomainAuth(settings)).auth;
}

// ---------------------------------------------------------------------------
// Spamhaus domain blocklist
// ---------------------------------------------------------------------------
const BL_TTL_MS = { clear: 24 * 3600e3, listed: 3600e3, unknown: 6 * 3600e3 };

/** humanstudios.co on the Spamhaus DBL? Checked once a day (hourly while listed). */
export async function blocklistStatus({ now = new Date(), fresh = false } = {}) {
  const cached = await getState('sender:blocklist');
  if (!fresh && cached?.checkedAt && cached.domain === config.sender.domain) {
    const age = now - new Date(cached.checkedAt);
    if (age >= 0 && age < (BL_TTL_MS[cached.status] || BL_TTL_MS.unknown)) return cached;
  }
  const result = await checkBlocklist(config.sender.domain, { dnsOk: dnsWorks });
  await setState('sender:blocklist', result);
  return result;
}

export async function blocklistGuard(now = new Date()) {
  const bl = await blocklistStatus({ now });
  if (bl.status !== 'listed') return false;
  await autoPause(`Paused automatically: ${bl.domain} is on the Spamhaus domain blocklist (${bl.detail}). Most mail servers refuse or junk email from a listed domain. Look the domain up at check.spamhaus.org, fix the cause and request removal there (it’s free; never pay anyone for it). Then click Check again in Outreach → Settings and resume.`);
  return true;
}
