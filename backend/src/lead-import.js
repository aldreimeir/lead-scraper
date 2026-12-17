// Imports leads from a CSV: a file with the app's own columns, or an export from Apollo (or a similar tool),
// recognised by its column names. A row for a business already in the leads adds what's new to that lead (the
// person, their title and LinkedIn, a phone number) instead of being skipped, so importing the same people again,
// or people at businesses the finder already found, never wastes the file. Notes, the personal line, status and
// existing tags are never overwritten.
import { query, one } from './db.js';
import { cleanEmail } from './scraper/crawl/extract.js';
import { classifyEmail } from './scraper/score.js';
import { hostOf, rootDomain, normalizeWebsite, isNonBrandHost } from './scraper/filters.js';
import { VERTICALS } from './scraper/taxonomy.js';
import { isSuppressed } from './email/suppress.js';
import { cleanCompanyName, cleanTags } from './utils/text.js';
import { saveImportedPerson } from './enrich/contacts.js';

/** A column name as the import matches it: "Company Name for Emails" -> "company_name_for_emails". */
const norm = (k) => String(k ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

// The column names each field is read from, first match wins (Apollo's, then other common exports' and ours).
const ALIASES = {
  company: ['company', 'company_name', 'company_name_for_emails', 'organization', 'organisation', 'organization_name',
    'organisation_name', 'account_name', 'business', 'business_name', 'brand'],
  website: ['website', 'website_url', 'company_website', 'url', 'domain', 'company_domain', 'web', 'homepage'],
  email: ['email', 'email_address', 'work_email', 'business_email', 'primary_email', 'e_mail', 'email_1'],
  email_status: ['email_status', 'primary_email_status', 'email_verification_status', 'verification_status'],
  email_bounced: ['email_bounced'],
  first_name: ['first_name', 'firstname', 'given_name'],
  last_name: ['last_name', 'lastname', 'surname', 'family_name'],
  full_name: ['full_name', 'contact_name', 'contact', 'person_name'],
  title: ['title', 'job_title', 'position', 'role'],
  company_phone: ['company_phone', 'corporate_phone', 'phone', 'phone_number', 'business_phone', 'office_phone', 'work_phone'],
  linkedin: ['person_linkedin_url', 'linkedin_profile', 'linkedin_profile_url', 'person_linkedin', 'company_linkedin_url',
    'company_linkedin', 'linkedin_url', 'linkedin'],
  facebook: ['facebook_url', 'facebook', 'company_facebook'],
  instagram: ['instagram', 'instagram_url', 'instagram_handle'],
  address: ['company_address', 'company_street', 'address', 'street_address'],
  suburb: ['suburb'],
  city: ['city', 'person_city'],
  company_city: ['company_city'],
  state: ['state', 'person_state', 'region'],
  company_state: ['company_state'],
  country: ['country', 'person_country'],
  company_country: ['company_country'],
  postcode: ['postcode', 'postal_code', 'zip', 'zip_code', 'company_postal_code'],
  category: ['category', 'industry'],
  vertical: ['vertical', 'sector'],
  notes: ['notes', 'note'],
  tags: ['tags', 'lists'],
};

// More addresses for the same person, with the column holding each one's status.
const EXTRA_EMAILS = [['secondary_email', 'secondary_email_status'], ['tertiary_email', 'tertiary_email_status'],
  ['email_2', 'email_2_status'], ['other_email', null]];

// Apollo's industries that map clearly onto one of the app's sectors (the rest leave the sector blank).
const INDUSTRY_TO_VERTICAL = {
  'apparel & fashion': 'fashion',
  'luxury goods & jewelry': 'luxury',
  cosmetics: 'beauty',
  'wine & spirits': 'wine',
  furniture: 'furniture',
  'fine art': 'art',
  'consumer electronics': 'consumer_tech',
  'museums & institutions': 'gov_civic',
  'government administration': 'gov_civic',
};

const FREEMAIL = /^(gmail|googlemail|outlook|hotmail|live|icloud|me|yahoo|bigpond|optusnet|iinet|proton|protonmail)\./;
const OTHER_CITIES = /^(melbourne|brisbane|perth|adelaide|hobart|darwin|canberra|gold coast|geelong|auckland|wellington|london|new york|los angeles|paris|milan|singapore|hong kong|tokyo|dubai)$/;
export const GENERIC_ROLES = ['general', 'marketing', 'sales', 'support', 'other', 'third_party'];
const MAX_EMAILS = 12;

const lc = (v) => String(v ?? '').trim().toLowerCase();
const sentence = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
const isTrue = (v) => /^(true|yes|y|1)$/i.test(String(v ?? '').trim());

/** Which tool made the file, from its column names. Apollo's exports are tagged "apollo" on import. */
export function detectSource(headers) {
  const h = new Set([...headers].map(norm));
  if (['apollo_contact_id', 'apollo_account_id', 'apollo_person_id'].some((k) => h.has(k))
    || (h.has('company_name_for_emails') && h.has('email_status'))) return { name: 'Apollo', tag: 'apollo' };
  return { name: null, tag: null };
}

/**
 * What a tool's email status means here: 'ok' to email, 'unverified' to keep on the lead without emailing it
 * (guessed addresses bounce, and bounces pause sending), 'bad' to leave out. A file with no status column is
 * taken as checked by whoever made it, as before.
 */
export function emailVerdict(status, { hasStatusColumn = false, bounced = false } = {}) {
  if (bounced) return 'bad';
  const s = lc(status);
  if (!s) return hasStatusColumn ? 'unverified' : 'ok';
  if (/bounc|invalid|undeliverable|do not (email|contact)|unsubscri|spam ?trap/.test(s)) return 'bad';
  if (/^(verified|valid|deliverable|safe|ok|good|likely to engage)$/.test(s)) return 'ok';
  return 'unverified';
}

/** Why a row isn't meetable in Sydney, from its own location columns (none at all: the person importing vouches). */
export function locationVerdict(c) {
  const cities = [c.companyCity, c.city].map(lc).filter(Boolean);
  const states = [c.companyState, c.state].map(lc).filter(Boolean);
  const countries = [c.companyCountry, c.country].map(lc).filter(Boolean);
  if (cities.some((x) => x.includes('sydney')) || states.some((x) => /^(nsw|new south wales)$/.test(x))) return null;
  if (countries.length && countries.every((x) => !/^(australia|au|aus)$/.test(x))) return 'outside Australia';
  if (states.length) return 'outside Sydney';
  if (cities.length && cities.every((x) => OTHER_CITIES.test(x))) return 'outside Sydney';
  return null;
}

/** One CSV row as the fields the import uses. */
export function readRow(raw, headers = new Set(Object.keys(raw || {}).map(norm))) {
  const row = {};
  for (const [k, v] of Object.entries(raw || {})) {
    const key = norm(k);
    const val = v == null ? '' : String(v).trim();
    if (val && !row[key]) row[key] = val;
  }
  const get = (field) => { for (const k of ALIASES[field]) if (row[k]) return row[k]; return ''; };
  const firstName = get('first_name');
  const lastName = get('last_name');
  let company = get('company');
  let name = get('full_name') || [firstName, lastName].filter(Boolean).join(' ');
  // A plain "name" column names the business, unless the file also has a company column.
  if (row.name && !company) company = row.name;
  else if (row.name && !name) name = row.name;

  // LinkedIn links say what they are: /in/ is a person, /company/ the business, whatever the column is called.
  const linkedins = ALIASES.linkedin.map((k) => row[k]).filter(Boolean);
  const personLinkedin = linkedins.find((u) => /linkedin\.com\/in\//i.test(u)) || null;
  const companyLinkedin = linkedins.find((u) => /linkedin\.com\/(company|school|showcase)\//i.test(u)) || null;

  const email = cleanEmail(get('email'));
  const hasStatusColumn = ALIASES.email_status.some((k) => headers.has(k));
  const emails = [];
  if (email) emails.push({ email, primary: true, verdict: emailVerdict(get('email_status'), { hasStatusColumn, bounced: isTrue(get('email_bounced')) }) });
  for (const [col, statusCol] of EXTRA_EMAILS) {
    const extra = cleanEmail(row[col]);
    if (extra && !emails.some((e) => e.email === extra)) {
      emails.push({ email: extra, verdict: emailVerdict(statusCol ? row[statusCol] : '', { hasStatusColumn: Boolean(statusCol && headers.has(statusCol)) }) });
    }
  }

  const city = get('city');
  const companyCity = get('company_city');
  const industry = lc(get('category'));
  const sector = lc(get('vertical'));
  const vertical = Object.keys(VERTICALS).find((k) => k === sector || lc(VERTICALS[k].label) === sector)
    || INDUSTRY_TO_VERTICAL[industry] || null;
  return {
    company,
    website: get('website'),
    emails,
    firstName: firstName || null,
    name: name || null,
    title: get('title') || null,
    companyPhone: get('company_phone') || null,
    personLinkedin,
    companyLinkedin,
    facebook: get('facebook') || null,
    instagram: get('instagram') || null,
    address: get('address') || null,
    // The suburb, if a city column holds one (Apollo's "Sydney" says nothing more than the city does).
    suburb: get('suburb') || [companyCity, city].find((x) => x && !/sydney/i.test(x) && !OTHER_CITIES.test(lc(x))) || null,
    postcode: get('postcode') || null,
    city,
    companyCity,
    state: get('state'),
    companyState: get('company_state'),
    country: get('country'),
    companyCountry: get('company_country'),
    category: sentence(get('category')) || null,
    vertical,
    notes: get('notes') || null,
    tags: cleanTags(get('tags').split(/[,;|]/)),
  };
}

/** "Sophie Lee, Founder": the lead panel's "Contact name / role". */
function personLabel(c) {
  return [c.name, c.title].filter(Boolean).join(', ') || null;
}

/** Whether an address is named after the person: sophie@, s.lee@, slee@, alex@ for Alexandra, sl@. */
function namedAfter(email, c) {
  const raw = email.split('@')[0];
  const local = raw.replace(/[^a-z]/g, '');
  const token = raw.split(/[^a-z]+/).filter(Boolean)[0] || '';
  const parts = lc(c.name).split(/\s+/).map((p) => p.replace(/[^a-z]/g, '')).filter(Boolean);
  const [first = '', last = ''] = [parts[0], parts.length > 1 ? parts[parts.length - 1] : ''];
  return (first.length >= 2 && local.includes(first)) || (last.length >= 3 && local.includes(last))
    || (token.length >= 3 && first.startsWith(token))
    || (Boolean(last) && (local === first[0] + last || local === first[0] + last[0]));
}

/** The greeting name and "Name, Role" for an address: the row's person if it's theirs, else a name in the address. */
function whoFor(entry, c) {
  if (entry.name) return { first_name: c.firstName || entry.name.split(/\s+/)[0], contact_name: personLabel(c) };
  const k = classifyEmail(entry.email);
  return { first_name: k.firstName || null, contact_name: k.firstName ? k.contactName : null };
}

export async function neverEmailed(lead) {
  if (lead.status !== 'new' || lead.last_contacted_at) return false;
  const used = await one(
    `SELECT 1 AS x FROM campaign_leads WHERE lead_id = $1 UNION ALL SELECT 1 FROM messages WHERE lead_id = $1 LIMIT 1`,
    [lead.id],
  );
  return !used;
}

// The lead an address belongs to: its main email or one of its other addresses. Both halves use an index
// (idx_leads_email, idx_leads_emails), so a big import doesn't read every lead for every row.
export const LEAD_BY_EMAIL = 'SELECT * FROM leads WHERE LOWER(email) = $1 OR emails @> $2::jsonb ORDER BY id LIMIT 1';

/** The lead a row belongs to: same website, same company email domain (.com and .com.au alike), or same address. */
async function findLead(domains, emails) {
  const candidates = [];
  for (const d of domains) {
    if (!d) continue;
    candidates.push(d);
    if (d.endsWith('.com.au')) candidates.push(d.slice(0, -3));
    else if (d.endsWith('.com')) candidates.push(`${d}.au`);
  }
  if (candidates.length) {
    const lead = await one(
      'SELECT * FROM leads WHERE domain = ANY($1::text[]) ORDER BY array_position($1::text[], domain) LIMIT 1',
      [[...new Set(candidates)]],
    );
    if (lead) return lead;
  }
  for (const email of emails) {
    // eslint-disable-next-line no-await-in-loop
    const lead = await one(LEAD_BY_EMAIL, [email, JSON.stringify([{ email }])]);
    if (lead) return lead;
  }
  return null;
}

/** Saves what's new about a row on a lead that's already there. Returns whether anything changed. */
async function mergeInto(lead, c, entries, { tag, createdHere, out }) {
  const set = {};
  const emails = Array.isArray(lead.emails) ? lead.emails.map((e) => ({ ...e })) : [];
  const byEmail = new Map(emails.map((e) => [lc(e.email), e]));
  const main = lead.email ? lc(lead.email) : null;
  let mainRole = lead.email_role || 'other';
  let mainIsPerson = mainRole === 'personal';

  for (const e of entries) {
    if (e.email === main) {
      // The address outreach already goes to: the file may say whose it is, and what kind it really is (a person's
      // address at the company's other domain isn't "another company").
      if (['other', 'third_party'].includes(mainRole) && e.role !== mainRole) { set.email_role = e.role; mainRole = e.role; }
      if (e.name && e.role === 'personal') mainIsPerson = true;
      if (e.name && !lead.first_name && c.firstName) set.first_name = c.firstName;
      // Name them, add their role to a name found earlier ("Sophie Lee" becomes "Sophie Lee, Founder"), or replace a
      // name only guessed from the address ("Tom" from tom@). A name typed by hand stays.
      const label = e.name ? personLabel(c) : null;
      if (label && label !== lead.contact_name && (!lead.contact_name || lc(label).startsWith(lc(lead.contact_name))
        || lead.contact_name === classifyEmail(lead.email).contactName)) set.contact_name = label;
    }
    const have = byEmail.get(e.email);
    if (have) {
      let more = false;
      for (const k of ['name', 'title', 'linkedin']) if (e[k] && !have[k]) { have[k] = e[k]; more = true; }
      if (e.verified && have.verified === false) { have.verified = true; more = true; }
      if (more) set.emails = emails;
      continue;
    }
    if (e.email === main) {
      // Keep the main address's person in the list too, so their details stay if outreach moves to someone else.
      emails.push(e);
      byEmail.set(e.email, e);
      set.emails = emails;
      continue;
    }
    if (emails.length >= MAX_EMAILS) continue;
    emails.push(e);
    byEmail.set(e.email, e);
    set.emails = emails;
    out.contacts_added += 1;
    if (!e.verified) out.unverified += 1;
  }

  // Who outreach goes to: a lead with no address gets this one, and a general inbox (hello@, info@) that's never
  // been emailed gives way to the named person. A lead that's been emailed, replied or opted out, or that already
  // goes to a person, stays as it is.
  const best = entries.find((e) => e.verified && e.email !== main && (!main || (e.role === 'personal' && e.name)));
  if (best && !lead.no_solicit && lead.status === 'new'
    && (!main || (!mainIsPerson && GENERIC_ROLES.includes(mainRole) && await neverEmailed(lead)))) {
    if (main && !byEmail.has(main)) emails.push({ email: main, role: mainRole, ...(lead.email_source_url ? { source_url: lead.email_source_url } : {}) });
    const who = whoFor(best, c);
    Object.assign(set, {
      emails,
      email: best.email,
      email_role: best.role,
      email_status: 'unchecked',
      email_source_url: null,
      // A person's name replaces the one on the lead only when this address is theirs.
      ...(best.name ? who : { first_name: lead.first_name || who.first_name, contact_name: lead.contact_name || who.contact_name }),
    });
    if (!createdHere) out.emails_set += 1;
  }

  // Fill in what the lead doesn't have; never overwrite what's there.
  const fill = { phone: c.companyPhone, linkedin: c.companyLinkedin, facebook: c.facebook, instagram: c.instagram, address: c.address,
    suburb: c.suburb, postcode: c.postcode, category: c.category, vertical: c.vertical };
  for (const [col, val] of Object.entries(fill)) if (val && !lead[col]) set[col] = val;
  // "Sydney" in the suburb (an earlier import read the city column) gives way to the real suburb.
  if (c.suburb && lc(lead.suburb) === 'sydney') set.suburb = c.suburb;
  const tags = cleanTags([...(lead.tags || []), ...c.tags, ...(tag ? [tag] : [])]).slice(0, 20);
  if (tags.some((t) => !(lead.tags || []).includes(t))) set.tags = tags;

  const cols = Object.keys(set);
  if (!cols.length) return false;
  await query(
    `UPDATE leads SET ${cols.map((k, i) => `${k} = $${i + 2}${k === 'emails' ? '::jsonb' : ''}`).join(', ')}, updated_at = NOW() WHERE id = $1`,
    [lead.id, ...cols.map((k) => (k === 'emails' ? JSON.stringify(set[k]) : set[k]))],
  );
  return true;
}

/**
 * Imports parsed CSV rows. Returns counts for the summary: new leads (`added`), leads that were already there and
 * gained something (`updated`), addresses saved (`contacts_added`), of them not verified by the tool that made the file
 * (`unverified`: saved on the lead, never made its main address), existing leads now emailed by name (`emails_set`),
 * rows with nothing new (`unchanged`), rows left out (`skipped`, by reason) and addresses left out (`held`, by reason).
 */
export async function importLeads(rows, { limit = 5000 } = {}) {
  const headers = new Set();
  for (const r of rows.slice(0, 50)) for (const k of Object.keys(r)) headers.add(norm(k));
  const source = detectSource(headers);
  const out = {
    total: rows.length, added: 0, updated: 0, unchanged: 0, contacts_added: 0, emails_set: 0, unverified: 0, skipped: {}, held: {}, source: source.name,
  };
  const count = (bucket, why) => { out[bucket][why] = (out[bucket][why] || 0) + 1; };
  const created = new Set();
  const updated = new Set();

  if (rows.length > limit) out.skipped[`over the ${limit.toLocaleString('en-AU')}-row limit`] = rows.length - limit;
  for (const raw of rows.slice(0, limit)) {
    const c = readRow(raw, headers);
    const away = locationVerdict(c);
    if (away) { count('skipped', away); continue; }

    const website = normalizeWebsite(c.website);
    const siteHost = website ? hostOf(website) : null;
    const siteRoot = siteHost && !isNonBrandHost(siteHost) ? rootDomain(siteHost) : null;
    // A website column holding their Instagram is their Instagram.
    if (siteHost && !siteRoot && /(^|\.)instagram\.com$/.test(siteHost) && !c.instagram) c.instagram = c.website;
    const workDomain = c.emails.map((e) => e.email.split('@')[1]).find((d) => !FREEMAIL.test(d));
    const emailRoot = workDomain ? rootDomain(workDomain) : null;

    // The person's addresses, minus ones that bounced, opted out, or never reach a person.
    const entries = [];
    for (const e of c.emails) {
      if (e.verdict === 'bad') { count('held', `bounced or invalid${source.name ? ` in ${source.name}` : ''}`); continue; }
      // eslint-disable-next-line no-await-in-loop
      if (await isSuppressed(e.email)) { count('held', 'unsubscribed or bounced here before'); continue; }
      const k = classifyEmail(e.email, siteRoot || emailRoot, emailRoot ? [emailRoot] : []);
      if (k.role === 'blocked') { count('held', 'no-reply or similar'); continue; }
      const mine = Boolean(c.name) && namedAfter(e.email, c);
      const role = k.role === 'other' && mine ? 'personal' : k.role;
      // The row's person: an address named after them, or the one the file gives as theirs (even a shared info@, or
      // tom@ for Thomas). A further address naming someone else (sophie@ on James's row) isn't theirs.
      const personal = Boolean(c.name) && (mine || e.primary || (role === 'personal' && !k.firstName));
      entries.push(Object.fromEntries(Object.entries({
        email: e.email,
        role,
        name: personal ? c.name : null,
        title: personal ? c.title : null,
        linkedin: personal ? c.personLinkedin : null,
        source: source.tag || 'import',
        verified: e.verdict === 'ok',
      }).filter(([, v]) => v !== null && v !== undefined)));
    }

    // eslint-disable-next-line no-await-in-loop
    let lead = await findLead([siteRoot, emailRoot], entries.map((e) => e.email));
    if (!lead) {
      const company = cleanCompanyName(c.company || (siteRoot || emailRoot || '').split('.')[0] || '');
      if (!company) { count('skipped', 'missing company name'); continue; }
      if (!siteRoot && !emailRoot && !entries.length) { count('skipped', 'needs an email or website'); continue; }
      const mainEntry = entries.find((e) => e.verified);
      const who = mainEntry ? whoFor(mainEntry, c) : { first_name: null, contact_name: null };
      const domain = siteRoot || emailRoot;
      // eslint-disable-next-line no-await-in-loop
      const { rows: ins } = await query(
        `INSERT INTO leads (company, domain, website_url, email, email_role, email_status, emails, first_name, contact_name, phone,
           address, suburb, postcode, linkedin, facebook, instagram, vertical, category, notes, tags, source, sydney_confidence, state, city)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, 'import', 'manual', 'NSW', 'Sydney')
         ON CONFLICT (domain) WHERE domain IS NOT NULL DO NOTHING RETURNING id`,
        [company, domain, (siteRoot ? website : null) || (domain ? `https://${domain}/` : null), mainEntry?.email || null,
          mainEntry?.role || null, mainEntry ? 'unchecked' : null, JSON.stringify(entries), who.first_name, who.contact_name,
          c.companyPhone, c.address, c.suburb, c.postcode, c.companyLinkedin, c.facebook, c.instagram, c.vertical, c.category, c.notes,
          cleanTags([...c.tags, ...(source.tag ? [source.tag] : [])]).slice(0, 20)],
      );
      if (ins[0]) {
        created.add(ins[0].id);
        // eslint-disable-next-line no-await-in-loop
        await saveImportedPerson(ins[0].id, c, entries, source.tag);
        out.added += 1;
        out.contacts_added += entries.length;
        out.unverified += entries.filter((e) => !e.verified).length;
        continue;
      }
      // Found by a search that started at the same moment: add to that lead instead.
      // eslint-disable-next-line no-await-in-loop
      lead = await findLead([domain], []);
      if (!lead) { count('skipped', 'already in your leads'); continue; }
    }

    // eslint-disable-next-line no-await-in-loop
    const changed = await mergeInto(lead, c, entries, { tag: source.tag, createdHere: created.has(lead.id), out });
    // The row's person (name, title, LinkedIn page and the address the file gives as theirs) on the lead's People list.
    // eslint-disable-next-line no-await-in-loop
    await saveImportedPerson(lead.id, c, entries, source.tag);
    if (changed && !created.has(lead.id)) updated.add(lead.id);
    if (!changed) out.unchanged += 1;
  }
  out.updated = updated.size;
  return out;
}
