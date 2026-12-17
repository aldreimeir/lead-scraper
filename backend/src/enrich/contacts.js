// The people at each lead's business (the contacts table): who they are, their title, their LinkedIn page and
// their work email, each with where it came from. Three sources only: the brand's own website (our crawler), a CSV
// imported on the Leads page, and Hunter when it's switched on (src/enrich/hunter.js). A LinkedIn URL is only ever
// read from one of those, never fetched.
//
// published_url is a page on the brand's own site where our crawler saw the address. That's the Spam Act basis for
// emailing it (a conspicuously published address), so an address without one is never made a lead's main email by
// finding people (src/enrich/runner.js).
import { query } from '../db.js';
import { cleanEmail, linkedinPersonUrl } from '../scraper/crawl/extract.js';
import { titleWeight, personForEmail } from '../scraper/crawl/people.js';
import { classifyEmail } from '../scraper/score.js';
import { getState, setState } from '../settings.js';

export const CONTACT_SOURCES = ['website', 'apollo', 'import', 'hunter'];
const MAX_SEEN_ON = 5;

const clip = (v, n) => {
  const s = String(v ?? '').replace(/\s+/g, ' ').trim();
  return s ? s.slice(0, n) : null;
};

/** A person's name as saved: two to five words with letters in them, or null. */
export function cleanPersonName(v) {
  const s = clip(v, 80);
  if (!s || !/\p{L}{2,}/u.test(s) || s.includes('@') || /https?:/i.test(s)) return null;
  return s;
}

/** A page address worth keeping as a source: http(s) only. */
function cleanUrl(v) {
  const s = clip(v, 500);
  if (!s) return null;
  try {
    const u = new URL(s);
    return ['http:', 'https:'].includes(u.protocol) ? u.toString() : null;
  } catch { return null; }
}

const pickSource = (s) => (CONTACT_SOURCES.includes(s) ? s : 'import');

/** An address that's the business's own (its domain, or a free webmail a small brand publishes), never no-reply. */
export function ownAddress(email, domain) {
  if (!email || !domain) return false;
  const k = classifyEmail(email, domain);
  return k.role !== 'blocked' && (k.sameDomain || k.freemail);
}

/**
 * Saves what one source says about a person at a lead. It fills in what's missing and never overwrites what's
 * there, except that a newer verifier answer for the same address replaces an older one, and the brand's own site
 * showing the address is recorded once. Returns the saved row, or null for a nameless person.
 */
export async function upsertContact(leadId, p, db = { query }) {
  const name = cleanPersonName(p.full_name);
  if (!name || !leadId) return null;
  const email = p.email ? cleanEmail(p.email) : null;
  const linkedin = linkedinPersonUrl(p.linkedin_url);
  const source = pickSource(p.source);
  const seenOn = [...new Set((p.email_seen_on || []).map(cleanUrl).filter(Boolean))].slice(0, MAX_SEEN_ON);
  const published = email ? cleanUrl(p.published_url) : null;
  const verification = email && p.verification ? clip(p.verification, 20).toLowerCase() : null;
  const { rows } = await db.query(
    `INSERT INTO contacts (lead_id, full_name, title, weight, source, source_url, linkedin_url, linkedin_source,
       linkedin_source_url, email, email_source, email_source_url, email_seen_on, published_url, published_at,
       verification, verified_by, verified_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, $14, CASE WHEN $14::text IS NULL THEN NULL ELSE NOW() END,
       $15, $16, $17)
     ON CONFLICT (lead_id, LOWER(full_name)) DO UPDATE SET
       title = COALESCE(contacts.title, EXCLUDED.title),
       weight = GREATEST(contacts.weight, EXCLUDED.weight),
       source_url = COALESCE(contacts.source_url, EXCLUDED.source_url),
       linkedin_source = CASE WHEN contacts.linkedin_url IS NULL THEN EXCLUDED.linkedin_source ELSE contacts.linkedin_source END,
       linkedin_source_url = CASE WHEN contacts.linkedin_url IS NULL THEN EXCLUDED.linkedin_source_url ELSE contacts.linkedin_source_url END,
       linkedin_url = COALESCE(contacts.linkedin_url, EXCLUDED.linkedin_url),
       email_source = CASE WHEN contacts.email IS NULL THEN EXCLUDED.email_source ELSE contacts.email_source END,
       email_source_url = CASE WHEN contacts.email IS NULL THEN EXCLUDED.email_source_url ELSE contacts.email_source_url END,
       email_seen_on = CASE WHEN contacts.email IS NULL OR contacts.email = EXCLUDED.email
         THEN (SELECT COALESCE(jsonb_agg(DISTINCT v), '[]'::jsonb) FROM jsonb_array_elements(contacts.email_seen_on || EXCLUDED.email_seen_on) v)
         ELSE contacts.email_seen_on END,
       published_at = CASE WHEN contacts.published_url IS NULL AND (contacts.email IS NULL OR contacts.email = EXCLUDED.email)
         THEN EXCLUDED.published_at ELSE contacts.published_at END,
       published_url = CASE WHEN contacts.published_url IS NULL AND (contacts.email IS NULL OR contacts.email = EXCLUDED.email)
         THEN EXCLUDED.published_url ELSE contacts.published_url END,
       verification = CASE WHEN EXCLUDED.verification IS NOT NULL AND (contacts.email IS NULL OR contacts.email = EXCLUDED.email)
         AND (contacts.verified_at IS NULL OR EXCLUDED.verified_at >= contacts.verified_at) THEN EXCLUDED.verification ELSE contacts.verification END,
       verified_by = CASE WHEN EXCLUDED.verification IS NOT NULL AND (contacts.email IS NULL OR contacts.email = EXCLUDED.email)
         AND (contacts.verified_at IS NULL OR EXCLUDED.verified_at >= contacts.verified_at) THEN EXCLUDED.verified_by ELSE contacts.verified_by END,
       verified_at = CASE WHEN EXCLUDED.verification IS NOT NULL AND (contacts.email IS NULL OR contacts.email = EXCLUDED.email)
         AND (contacts.verified_at IS NULL OR EXCLUDED.verified_at >= contacts.verified_at) THEN EXCLUDED.verified_at ELSE contacts.verified_at END,
       email = COALESCE(contacts.email, EXCLUDED.email),
       updated_at = NOW()
     RETURNING *`,
    [
      leadId, name, clip(p.title, 120), Number.isFinite(p.weight) ? p.weight : titleWeight(p.title), source, cleanUrl(p.source_url),
      linkedin, linkedin ? pickSource(p.linkedin_source || source) : null, linkedin ? cleanUrl(p.linkedin_source_url) : null,
      email, email ? pickSource(p.email_source || source) : null, email ? cleanUrl(p.email_source_url) : null,
      JSON.stringify(email ? seenOn : []), published, verification,
      verification ? clip(p.verified_by, 20) : null, verification ? (p.verified_at ? new Date(p.verified_at) : new Date()) : null,
    ],
  );
  return rows[0] || null;
}

/** Records that our crawler saw a person's address on a page of the brand's own site (the Spam Act basis). */
export async function markPublished(contactId, url, db = { query }) {
  const u = cleanUrl(url);
  if (!u) return;
  await db.query(
    'UPDATE contacts SET published_url = $2, published_at = NOW(), updated_at = NOW() WHERE id = $1 AND published_url IS NULL',
    [contactId, u],
  );
}

/** Records a verifier's answer for a person's address. */
export async function setVerification(contactId, { verification, verifiedBy = 'hunter', at = new Date() }, db = { query }) {
  await db.query(
    'UPDATE contacts SET verification = $2, verified_by = $3, verified_at = $4, updated_at = NOW() WHERE id = $1',
    [contactId, clip(verification, 20)?.toLowerCase() || null, verifiedBy, at],
  );
}

/**
 * The people a search's crawl found on the brand's own website: everyone it named, with the page that named them,
 * the LinkedIn link that page gave, and their own address when the site shows one (published there).
 */
export async function saveWebsitePeople(leadId, crawl, db = { query }) {
  let saved = 0;
  // Only the business's own addresses: not a partner's or an agency's that the same page lists.
  const own = (crawl?.emails || []).filter((e) => ownAddress(e.email, crawl.domain));
  for (const p of crawl?.people || []) {
    const mine = own.find((e) => e.person?.name === p.name) || own.find((e) => personForEmail(e.email, [p]));
    const theirs = p.email && ownAddress(p.email, crawl.domain) ? p.email : null;
    // eslint-disable-next-line no-await-in-loop
    const row = await upsertContact(leadId, {
      full_name: p.name,
      title: p.title,
      weight: p.weight,
      source: 'website',
      source_url: p.source_url,
      linkedin_url: p.linkedin,
      linkedin_source: 'website',
      linkedin_source_url: p.linkedin_source_url || p.source_url,
      email: mine?.email || theirs,
      email_source: 'website',
      email_source_url: mine ? mine.source_url : (theirs ? p.email_source_url : null),
      published_url: mine ? mine.source_url : (theirs ? p.email_source_url : null),
    }, db);
    if (row) saved += 1;
  }
  return saved;
}

/**
 * The person on one imported row (a CSV from Apollo or similar): their name, title, LinkedIn page and the address the
 * file gives as theirs, with the file's own verdict on it. Nothing here is published evidence, so it's never the
 * basis for emailing on its own; the import's own rules decide the lead's main address.
 */
export async function saveImportedPerson(leadId, c, entries, sourceTag, db = { query }) {
  if (!cleanPersonName(c?.name)) return null;
  const theirs = entries.find((e) => e.name && e.verified) || entries.find((e) => e.name) || null;
  const source = sourceTag === 'apollo' ? 'apollo' : 'import';
  return upsertContact(leadId, {
    full_name: c.name,
    title: c.title,
    source,
    linkedin_url: c.personLinkedin,
    linkedin_source: source,
    email: theirs?.email || null,
    email_source: source,
    verification: theirs ? (theirs.verified ? 'verified' : 'unverified') : null,
    verified_by: theirs ? 'file' : null,
  }, db);
}

/** A lead's people, most senior first. */
export async function listContacts(leadId) {
  const { rows } = await query(
    `SELECT id, full_name, title, weight, source, source_url, linkedin_url, linkedin_source, linkedin_source_url, email, email_source,
       email_source_url, published_url, published_at, verification, verified_by, verified_at, created_at, updated_at
     FROM contacts WHERE lead_id = $1 ORDER BY weight DESC, (verification = 'valid' OR verification = 'verified') DESC NULLS LAST, id`,
    [leadId],
  );
  return rows;
}

const BACKFILL_KEY = 'contacts:backfill'; // stored as state:contacts:backfill

/**
 * Once, after the contacts table arrives: the people already saved on leads before it existed. Imported addresses
 * that name their person (the `emails` list), and a "Name, Title" contact the crawler found. Safe to run twice.
 */
export async function backfillContacts({ log = (m) => console.log(`[contacts] ${m}`) } = {}) {
  if (await getState(BACKFILL_KEY, null)) return 0;
  let lastId = 0;
  let saved = 0;
  for (;;) {
    // eslint-disable-next-line no-await-in-loop
    const { rows } = await query(
      `SELECT id, domain, email, email_source_url, contact_name, first_name, source, emails FROM leads
       WHERE id > $1 AND (contact_name IS NOT NULL OR emails @> '[{"role": "personal"}]'::jsonb OR jsonb_path_exists(emails, '$[*].name'))
       ORDER BY id LIMIT 500`,
      [lastId],
    );
    if (!rows.length) break;
    for (const l of rows) {
      lastId = l.id;
      const named = (Array.isArray(l.emails) ? l.emails : []).filter((e) => e && e.name && e.email);
      for (const e of named) {
        const source = e.source === 'apollo' ? 'apollo' : 'import';
        // eslint-disable-next-line no-await-in-loop
        if (await upsertContact(l.id, {
          full_name: e.name,
          title: e.title,
          source,
          linkedin_url: e.linkedin,
          linkedin_source: source,
          email: e.email,
          email_source: source,
          verification: typeof e.verified === 'boolean' ? (e.verified ? 'verified' : 'unverified') : null,
          verified_by: typeof e.verified === 'boolean' ? 'file' : null,
        })) saved += 1;
      }
      // "Jane Smith, Founder" found by the crawler (an import's contact is in its emails list above).
      if (l.contact_name && !named.length && !['import', 'apollo'].includes(l.source)) {
        const [name, ...rest] = String(l.contact_name).split(', ');
        const own = l.email && l.first_name && name.toLowerCase().startsWith(`${l.first_name.toLowerCase()} `);
        // eslint-disable-next-line no-await-in-loop
        if (await upsertContact(l.id, {
          full_name: name,
          title: rest.join(', ') || null,
          source: 'website',
          email: own ? l.email : null,
          email_source: 'website',
          email_source_url: own ? l.email_source_url : null,
          published_url: own ? l.email_source_url : null,
        })) saved += 1;
      }
    }
  }
  await setState(BACKFILL_KEY, { at: new Date().toISOString(), saved });
  if (saved) log(`saved ${saved} people already on leads`);
  return saved;
}
