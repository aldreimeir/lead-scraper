-- Human Studios Outreach schema. Idempotent: safe to run on every boot.

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Recent tries at things that are limited per visitor: signing in and, on the public booking page, booking
-- and changing a call. Kept here rather than in memory, so a restart or a second server doesn't start the
-- count again. A visitor is a keyed hash of their IP address, never the address. Cleared after a day.
CREATE TABLE IF NOT EXISTS rate_hits (
  bucket TEXT NOT NULL,
  key TEXT NOT NULL,
  at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_rate_hits ON rate_hits(bucket, key, at);

-- Single connected Gmail / Google Workspace mailbox.
CREATE TABLE IF NOT EXISTS gmail_account (
  id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  email TEXT,
  display_name TEXT,
  refresh_token_enc TEXT,
  access_token_enc TEXT,
  access_token_expires_at TIMESTAMPTZ,
  scopes TEXT,
  history_id TEXT,
  connected_at TIMESTAMPTZ,
  last_sync_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'disconnected', -- connected | error | disconnected
  last_error TEXT
);

CREATE TABLE IF NOT EXISTS scrape_jobs (
  id SERIAL PRIMARY KEY,
  verticals TEXT[] NOT NULL DEFAULT '{}',
  lead_types TEXT[] NOT NULL DEFAULT '{}',
  areas TEXT[] NOT NULL DEFAULT '{}',
  keywords TEXT,
  seed_urls TEXT[] NOT NULL DEFAULT '{}',
  sources TEXT[] NOT NULL DEFAULT '{}',
  target_count INTEGER NOT NULL DEFAULT 50,
  min_score INTEGER NOT NULL DEFAULT 40,
  require_email BOOLEAN NOT NULL DEFAULT TRUE,
  strict_hq BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'queued', -- queued | running | done | failed | cancelled
  stage TEXT,
  discovered INTEGER NOT NULL DEFAULT 0,
  crawled INTEGER NOT NULL DEFAULT 0,
  qualified INTEGER NOT NULL DEFAULT 0,
  emails_found INTEGER NOT NULL DEFAULT 0,
  rejected INTEGER NOT NULL DEFAULT 0,
  duplicates INTEGER NOT NULL DEFAULT 0,
  source_stats JSONB NOT NULL DEFAULT '{}'::JSONB,
  reject_stats JSONB NOT NULL DEFAULT '{}'::JSONB,
  log JSONB NOT NULL DEFAULT '[]'::JSONB,
  error TEXT,
  schedule TEXT, -- NULL | daily | weekly
  parent_id INTEGER, -- scheduled runs point at the job that holds the schedule
  next_run_at TIMESTAMPTZ,
  last_run_at TIMESTAMPTZ,
  cancel_requested BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_scrape_jobs_status ON scrape_jobs(status, created_at);
CREATE INDEX IF NOT EXISTS idx_scrape_jobs_schedule ON scrape_jobs(schedule, next_run_at);

CREATE TABLE IF NOT EXISTS leads (
  id SERIAL PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  company TEXT NOT NULL,
  domain TEXT,
  website_url TEXT,
  contact_url TEXT,
  contact_form_url TEXT,
  vertical TEXT,
  lead_type TEXT,
  category TEXT,
  description TEXT,
  email TEXT,
  email_role TEXT,
  email_source_url TEXT,
  email_status TEXT, -- mx_ok | no_mx | unchecked
  emails JSONB NOT NULL DEFAULT '[]'::JSONB,
  contact_name TEXT,
  first_name TEXT,
  phone TEXT,
  address TEXT,
  suburb TEXT,
  postcode TEXT,
  state TEXT,
  city TEXT,
  country TEXT NOT NULL DEFAULT 'Australia',
  lat DOUBLE PRECISION,
  lng DOUBLE PRECISION,
  sydney_confidence TEXT,
  sydney_evidence TEXT,
  instagram TEXT,
  linkedin TEXT,
  tiktok TEXT,
  facebook TEXT,
  platform TEXT,
  abn TEXT,
  vendors TEXT[] NOT NULL DEFAULT '{}',
  price_median NUMERIC,
  price_level TEXT,
  rating NUMERIC,
  rating_count INTEGER,
  products_count INTEGER,
  quality_score INTEGER,
  tier TEXT,
  signals JSONB NOT NULL DEFAULT '[]'::JSONB,
  no_solicit BOOLEAN NOT NULL DEFAULT FALSE,
  no_solicit_evidence TEXT,
  source TEXT NOT NULL DEFAULT 'manual',
  source_url TEXT,
  scrape_job_id INTEGER REFERENCES scrape_jobs(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'new', -- new | contacted | replied | bounced | unsubscribed
  last_contacted_at TIMESTAMPTZ,
  replied_at TIMESTAMPTZ,
  notes TEXT,
  personal_line TEXT,
  tags TEXT[] NOT NULL DEFAULT '{}'
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_leads_domain ON leads(domain) WHERE domain IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_leads_email ON leads(LOWER(email));
-- Finds the lead an address belongs to among each lead's other addresses (emails @> '[{"email": ...}]'), as the import does.
CREATE INDEX IF NOT EXISTS idx_leads_emails ON leads USING GIN (emails jsonb_path_ops);

-- Requests to the paid search APIs this month (src/scraper/sources/quota.js), so searches stop at the monthly limit.
CREATE TABLE IF NOT EXISTS api_usage (
  source TEXT NOT NULL,
  month TEXT NOT NULL, -- 'YYYY-MM', Pacific time (how Google bills)
  count INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (source, month)
);
CREATE INDEX IF NOT EXISTS idx_leads_status ON leads(status);
CREATE INDEX IF NOT EXISTS idx_leads_vertical ON leads(vertical);
CREATE INDEX IF NOT EXISTS idx_leads_score ON leads(quality_score DESC);
CREATE INDEX IF NOT EXISTS idx_leads_created ON leads(created_at DESC);

-- Remembers every crawled domain so repeat jobs skip known rejects and stay fast.
CREATE TABLE IF NOT EXISTS domain_cache (
  domain TEXT PRIMARY KEY,
  outcome TEXT NOT NULL, -- qualified | rejected | error
  reason TEXT,
  data JSONB,
  crawled_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS campaigns (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  format TEXT NOT NULL DEFAULT 'plain', -- plain | html
  status TEXT NOT NULL DEFAULT 'draft', -- draft | active | paused | completed
  daily_limit INTEGER,
  stop_on_reply BOOLEAN NOT NULL DEFAULT TRUE,
  quote_previous BOOLEAN NOT NULL DEFAULT TRUE,
  branding JSONB NOT NULL DEFAULT '{}'::JSONB,
  paused_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_campaigns_status ON campaigns(status);

CREATE TABLE IF NOT EXISTS campaign_steps (
  id SERIAL PRIMARY KEY,
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  step_order INTEGER NOT NULL,
  delay_days INTEGER NOT NULL DEFAULT 0,
  subject TEXT NOT NULL DEFAULT '',
  body_text TEXT NOT NULL DEFAULT '',
  body_html TEXT NOT NULL DEFAULT '',
  UNIQUE (campaign_id, step_order)
);

CREATE TABLE IF NOT EXISTS campaign_leads (
  id SERIAL PRIMARY KEY,
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', -- pending | in_progress | completed | replied | bounced | unsubscribed | skipped | failed
  next_step INTEGER NOT NULL DEFAULT 1,
  next_send_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  attempts INTEGER NOT NULL DEFAULT 0,
  thread_id TEXT,
  first_rfc_message_id TEXT,
  last_rfc_message_id TEXT,
  first_subject TEXT,
  last_body_text TEXT,
  last_sent_at TIMESTAMPTZ,
  error TEXT,
  added_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (campaign_id, lead_id)
);
CREATE INDEX IF NOT EXISTS idx_cl_due ON campaign_leads(status, next_send_at);
CREATE INDEX IF NOT EXISTS idx_cl_thread ON campaign_leads(thread_id);
CREATE INDEX IF NOT EXISTS idx_cl_lead ON campaign_leads(lead_id);

CREATE TABLE IF NOT EXISTS messages (
  id SERIAL PRIMARY KEY,
  campaign_id INTEGER REFERENCES campaigns(id) ON DELETE SET NULL,
  campaign_lead_id INTEGER REFERENCES campaign_leads(id) ON DELETE SET NULL,
  lead_id INTEGER REFERENCES leads(id) ON DELETE SET NULL,
  step_order INTEGER,
  direction TEXT NOT NULL DEFAULT 'out', -- out | in
  kind TEXT NOT NULL DEFAULT 'campaign', -- campaign | direct | test | reply | negative | unsubscribe | complaint | bounce | soft_bounce | auto_reply
  to_email TEXT,
  from_email TEXT,
  subject TEXT,
  snippet TEXT,
  gmail_message_id TEXT,
  gmail_thread_id TEXT,
  rfc_message_id TEXT,
  handled BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_messages_gmail_id ON messages(gmail_message_id) WHERE gmail_message_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_messages_thread ON messages(gmail_thread_id);
CREATE INDEX IF NOT EXISTS idx_messages_out ON messages(direction, kind, created_at);
CREATE INDEX IF NOT EXISTS idx_messages_lead ON messages(lead_id);

-- Do-not-contact list: unsubscribes, hard bounces, "not interested" replies, manual blocks.
CREATE TABLE IF NOT EXISTS suppressions (
  id SERIAL PRIMARY KEY,
  email TEXT,
  domain TEXT,
  reason TEXT NOT NULL,
  source TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_suppressions_email ON suppressions(email) WHERE email IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_suppressions_domain ON suppressions(domain) WHERE email IS NULL AND domain IS NOT NULL;

CREATE TABLE IF NOT EXISTS mx_cache (
  domain TEXT PRIMARY KEY,
  ok BOOLEAN NOT NULL,
  detail TEXT,
  checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- hello@'s Google Workspace mailbox reached with an app password, the way RawLeads connects email:
-- SMTP (smtp.gmail.com) sends, IMAP (imap.gmail.com) reads replies, bounces and opt-outs.
-- The app password is stored encrypted (AES-256-GCM with ENCRYPTION_KEY) and never sent back.
CREATE TABLE IF NOT EXISTS mail_account (
  id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  provider TEXT NOT NULL DEFAULT 'gmail',
  smtp_host TEXT NOT NULL DEFAULT 'smtp.gmail.com',
  smtp_port INTEGER NOT NULL DEFAULT 587,
  smtp_secure BOOLEAN NOT NULL DEFAULT FALSE,
  imap_host TEXT NOT NULL DEFAULT 'imap.gmail.com',
  imap_port INTEGER NOT NULL DEFAULT 993,
  username TEXT,
  password_enc TEXT,
  from_email TEXT,
  status TEXT NOT NULL DEFAULT 'disconnected', -- connected | error | disconnected
  last_error TEXT,
  imap_error TEXT,
  verified_at TIMESTAMPTZ,
  imap_uidvalidity TEXT,
  imap_last_uid BIGINT,
  last_sync_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Saved emails from the Outreach page (plain text, or the block builder's JSON).
CREATE TABLE IF NOT EXISTS outreach_templates (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  subject TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  builder_json JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- A send from the Outreach page is a small campaign (one email, optional follow-up) that the paced
-- sender works through. Designed emails keep the builder's blocks on the step.
ALTER TABLE campaign_steps ADD COLUMN IF NOT EXISTS builder JSONB;
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS origin TEXT NOT NULL DEFAULT 'campaign'; -- campaign | outreach
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS template_id INTEGER;
CREATE INDEX IF NOT EXISTS idx_messages_rfc ON messages(rfc_message_id) WHERE rfc_message_id IS NOT NULL;

-- "Only brands due for a refresh" on the Find page, and the signs found on each lead's website
-- (old copyright line, not built for phones, holding page, new owner or name, anniversary, new location).
ALTER TABLE scrape_jobs ADD COLUMN IF NOT EXISTS refresh_only BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS why_now JSONB NOT NULL DEFAULT '[]'::JSONB;

-- The Sydney business directory: places with a website from Overture Maps' open data, one row per
-- website domain, rebuilt when a new monthly release is out. Searches draw fresh candidates from it.
-- (No emails or phone numbers are stored here; contact details come from each brand's own site.)
CREATE TABLE IF NOT EXISTS place_index (
  domain TEXT PRIMARY KEY,
  place_id TEXT,
  name TEXT NOT NULL,
  website TEXT NOT NULL,
  category TEXT,
  label TEXT,
  verticals TEXT[] NOT NULL DEFAULT '{}',
  weight REAL NOT NULL DEFAULT 0,
  chain BOOLEAN NOT NULL DEFAULT FALSE,
  locations INTEGER NOT NULL DEFAULT 1,
  lat DOUBLE PRECISION,
  lng DOUBLE PRECISION,
  address TEXT,
  suburb TEXT,
  postcode TEXT,
  confidence REAL
);
CREATE INDEX IF NOT EXISTS idx_place_index_verticals ON place_index USING GIN (verticals);
CREATE INDEX IF NOT EXISTS idx_domain_cache_rejected ON domain_cache(crawled_at) WHERE outcome = 'rejected';

-- One-time: searches saved with a hand-picked list of sources before the business directory existed
-- (re-runs and schedules) use the directory too.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM settings WHERE key = 'state:migration:directory_source') THEN
    UPDATE scrape_jobs SET sources = array_append(sources, 'overture')
      WHERE cardinality(sources) > 0 AND NOT ('overture' = ANY(sources));
    INSERT INTO settings (key, value) VALUES ('state:migration:directory_source', 'true'::jsonb);
  END IF;
END $$;

-- Google Postmaster Tools: Gmail's own daily numbers for the sending domain, read with the owner's
-- permission. Rates are fractions (0.001 = 0.1%); a day Google has no numbers for has no row.
CREATE TABLE IF NOT EXISTS postmaster_stats (
  domain TEXT NOT NULL,
  date DATE NOT NULL,
  spam_rate DOUBLE PRECISION,
  spf_rate DOUBLE PRECISION,
  dkim_rate DOUBLE PRECISION,
  dmarc_rate DOUBLE PRECISION,
  delivery_error_rate DOUBLE PRECISION,
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (domain, date)
);
CREATE INDEX IF NOT EXISTS idx_messages_in_kind ON messages(kind, created_at) WHERE direction = 'in';

-- Searches survive restarts (src/jobs/lease.js). The server process running a search renews a lease
-- on it every couple of seconds; a search whose lease runs out, or that a stopping server handed back
-- ('queued' with a paused_reason), is taken over by the next server process and carries on.
ALTER TABLE scrape_jobs ADD COLUMN IF NOT EXISTS worker_id TEXT;
ALTER TABLE scrape_jobs ADD COLUMN IF NOT EXISTS heartbeat_at TIMESTAMPTZ;
ALTER TABLE scrape_jobs ADD COLUMN IF NOT EXISTS worker_rss_mb INTEGER; -- the server's last memory reading
ALTER TABLE scrape_jobs ADD COLUMN IF NOT EXISTS paused_reason TEXT; -- shutdown | crash, while handed back
ALTER TABLE scrape_jobs ADD COLUMN IF NOT EXISTS active_ms BIGINT NOT NULL DEFAULT 0; -- searching time so far
ALTER TABLE scrape_jobs ADD COLUMN IF NOT EXISTS resumes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE scrape_jobs ADD COLUMN IF NOT EXISTS crashes INTEGER NOT NULL DEFAULT 0;

-- The nightly search (src/jobs/nightly.js): who started a search ('manual' from the Find page,
-- 'schedule' for a daily/weekly re-run, 'nightly' for the night's search) and, for a nightly one, the
-- time it stops (the end of the night).
ALTER TABLE scrape_jobs ADD COLUMN IF NOT EXISTS origin TEXT NOT NULL DEFAULT 'manual';
ALTER TABLE scrape_jobs ADD COLUMN IF NOT EXISTS deadline_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_scrape_jobs_origin ON scrape_jobs(origin, created_at);

-- Cadences (Outreach → Cadences, src/routes/cadences.js): campaigns with origin 'cadence' that people
-- are added to over time. A step is an email the paced sender sends, or a task done by hand (a call,
-- a LinkedIn or Instagram message, anything else). A later email replies in the same thread unless
-- it's marked new_thread. An email step can have A/B variants: the sender splits people evenly
-- between the ones switched on, and the results credit each reply to the email it answered.
ALTER TABLE campaign_steps ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'email'; -- email | call | linkedin | instagram | task
ALTER TABLE campaign_steps ADD COLUMN IF NOT EXISTS new_thread BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE campaign_steps ADD COLUMN IF NOT EXISTS notes TEXT NOT NULL DEFAULT ''; -- what to do, for a task
CREATE TABLE IF NOT EXISTS step_variants (
  id SERIAL PRIMARY KEY,
  step_id INTEGER NOT NULL REFERENCES campaign_steps(id) ON DELETE CASCADE,
  label TEXT NOT NULL, -- A, B, C, D
  subject TEXT NOT NULL DEFAULT '',
  body_text TEXT NOT NULL DEFAULT '',
  active BOOLEAN NOT NULL DEFAULT TRUE, -- switched off: no longer sent
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), -- when it was last switched on: the even split counts from here
  removed_at TIMESTAMPTZ, -- taken out after it was sent: kept for the results
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_step_variants_step ON step_variants(step_id);
ALTER TABLE campaign_leads ADD COLUMN IF NOT EXISTS paused_at TIMESTAMPTZ; -- this person paused by hand
ALTER TABLE campaign_leads ADD COLUMN IF NOT EXISTS last_step_at TIMESTAMPTZ; -- when they last finished a step
-- An email handed to Gmail whose answer never came (or the server stopped mid-send): its Message-ID,
-- subject and text, so the next try looks in Sent before sending it again. Cleared once it's recorded.
ALTER TABLE campaign_leads ADD COLUMN IF NOT EXISTS send_attempt JSONB;
-- Addresses waiting for an email (or a follow-up): two leads can share one, and it's checked as an address.
CREATE INDEX IF NOT EXISTS idx_cl_active_email ON campaign_leads (LOWER(email)) WHERE status IN ('pending', 'in_progress');
ALTER TABLE messages ADD COLUMN IF NOT EXISTS variant_id INTEGER; -- the A/B variant sent (step_variants.id)
ALTER TABLE messages ADD COLUMN IF NOT EXISTS body_text TEXT; -- the whole email as sent, for the person's timeline
ALTER TABLE messages ADD COLUMN IF NOT EXISTS step_id INTEGER; -- the step it was sent for, whatever its number becomes
CREATE INDEX IF NOT EXISTS idx_messages_cl ON messages(campaign_lead_id, created_at);
CREATE INDEX IF NOT EXISTS idx_messages_variant ON messages(variant_id) WHERE variant_id IS NOT NULL;
-- What happened to a person in a cadence besides emails and replies: added, a task done or skipped,
-- a step skipped, paused, resumed, removed.
CREATE TABLE IF NOT EXISTS cadence_events (
  id SERIAL PRIMARY KEY,
  campaign_lead_id INTEGER NOT NULL REFERENCES campaign_leads(id) ON DELETE CASCADE,
  step_id INTEGER,
  step_order INTEGER,
  kind TEXT NOT NULL,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_cadence_events_cl ON cadence_events(campaign_lead_id, created_at);

-- The booking page (src/booking/): calls booked on humanstudios.co/pages/book-a-call, each one an event
-- on the connected Google Calendar with the person invited. token_hash is the SHA-256 of the private
-- link the person gets in their invitation to change or cancel the call (the link itself isn't kept).
-- lead_id is the lead it matched by email address or website, if any: a booking stops that lead's
-- sequences, like a reply does.
CREATE TABLE IF NOT EXISTS bookings (
  id SERIAL PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'confirmed', -- confirmed | cancelled
  start_at TIMESTAMPTZ NOT NULL,
  end_at TIMESTAMPTZ NOT NULL,
  title TEXT,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  company TEXT,
  website TEXT,
  phone TEXT,
  notes TEXT,
  location TEXT NOT NULL DEFAULT 'meet', -- meet | phone | in_person
  time_zone TEXT, -- the person's own, as their browser gave it
  lead_id INTEGER REFERENCES leads(id) ON DELETE SET NULL,
  calendar_id TEXT,
  calendar_event_id TEXT,
  meet_url TEXT,
  event_url TEXT,
  reschedules INTEGER NOT NULL DEFAULT 0,
  cancelled_at TIMESTAMPTZ,
  cancelled_by TEXT, -- booker | owner | calendar
  cancel_reason TEXT,
  source TEXT, -- the page it was booked on
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_bookings_start ON bookings(start_at) WHERE status = 'confirmed';
CREATE INDEX IF NOT EXISTS idx_bookings_lead ON bookings(lead_id);
CREATE INDEX IF NOT EXISTS idx_bookings_email ON bookings(LOWER(email));
CREATE INDEX IF NOT EXISTS idx_bookings_created ON bookings(created_at);
ALTER TABLE leads ADD COLUMN IF NOT EXISTS booked_at TIMESTAMPTZ; -- their latest call booked (status 'booked')

-- The people at each lead's business (src/enrich/): one row per person per lead, from three places only:
-- the brand's own website (our crawler), a CSV you import (Apollo or similar), and Hunter when it's switched
-- on. Each field keeps where it came from. A LinkedIn URL is only ever read from one of those three, never
-- fetched. published_url is a page on the brand's own site where our crawler saw the address: the Spam Act
-- basis (a conspicuously published address). verification is a verifier's answer (Hunter: valid, accept_all,
-- unknown, invalid, webmail, disposable) or a file's (verified, unverified).
CREATE TABLE IF NOT EXISTS contacts (
  id SERIAL PRIMARY KEY,
  lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  full_name TEXT NOT NULL,
  title TEXT,
  weight INTEGER NOT NULL DEFAULT 0, -- how senior and relevant the title is (people.js ROLES)
  source TEXT NOT NULL, -- where the name and title came from: website | apollo | import | hunter
  source_url TEXT, -- the page they were read on, or the page the provider cites
  linkedin_url TEXT, -- their /in/ page: a link, never fetched
  linkedin_source TEXT,
  linkedin_source_url TEXT,
  email TEXT,
  email_source TEXT,
  email_source_url TEXT, -- where the address was found (a provider may cite another site)
  email_seen_on JSONB NOT NULL DEFAULT '[]'::JSONB, -- every page the provider cites, for checking on the brand's site
  published_url TEXT,
  published_at TIMESTAMPTZ,
  verification TEXT,
  verified_by TEXT, -- hunter | file
  verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_contacts_person ON contacts(lead_id, LOWER(full_name));
CREATE INDEX IF NOT EXISTS idx_contacts_email ON contacts(LOWER(email)) WHERE email IS NOT NULL;

-- Finding people for a lead (src/enrich/runner.js): one row per lead, worked through one lead at a time by
-- a loop beside the sender. steps records each paid call before it's made and when it's answered, so a
-- server that stops mid-call never pays for it twice.
CREATE TABLE IF NOT EXISTS enrichment (
  lead_id INTEGER PRIMARY KEY REFERENCES leads(id) ON DELETE CASCADE,
  state TEXT NOT NULL DEFAULT 'queued', -- queued | working | done | failed
  priority INTEGER NOT NULL DEFAULT 0, -- 1: asked for from the lead panel, goes first
  requested_by TEXT, -- lead | bulk | search
  queued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  heartbeat_at TIMESTAMPTZ,
  worker_id TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  steps JSONB NOT NULL DEFAULT '{}'::JSONB,
  result JSONB,
  note TEXT
);
CREATE INDEX IF NOT EXISTS idx_enrichment_queue ON enrichment(priority DESC, queued_at) WHERE state = 'queued';
-- "Also find people" on the Find page: the search queues each new lead for finding people.
ALTER TABLE scrape_jobs ADD COLUMN IF NOT EXISTS find_people BOOLEAN NOT NULL DEFAULT FALSE;
-- Where a lead's personal line came from: 'drafted' (the suggestion in the lead panel, chosen by the owner,
-- src/email/first-line.js) or 'written' (typed by hand). The Admin page compares replies by it.
ALTER TABLE leads ADD COLUMN IF NOT EXISTS personal_line_source TEXT;
-- Change tracking (src/watch/): each saved lead's own website re-read about once a month. snapshot is what the last
-- visit saw (watch/snapshot.js); a lead being read has next_check_at pushed an hour ahead, so a server that stops
-- mid-visit leaves it to be read again then.
CREATE TABLE IF NOT EXISTS site_watch (
  lead_id INTEGER PRIMARY KEY REFERENCES leads(id) ON DELETE CASCADE,
  snapshot JSONB,
  checked_at TIMESTAMPTZ, -- the last visit that read the site
  next_check_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  attempts INTEGER NOT NULL DEFAULT 0, -- visits in a row that couldn't read the site
  error TEXT,
  pages_changed INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_site_watch_due ON site_watch(next_check_at);
-- Dated news about a lead: a change on its own website (source 'site') or an appointment in the trade press
-- (source 'press', src/watch/press.js). Names are kept for timing and greetings, never to find an address.
CREATE TABLE IF NOT EXISTS lead_changes (
  id SERIAL PRIMARY KEY,
  lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  kind TEXT NOT NULL, -- new_marketing_lead | new_leader | hiring_content | new_collection | new_stockist | new_website | a business sign
  dedupe TEXT NOT NULL, -- the same change is recorded once
  title TEXT NOT NULL,
  detail JSONB,
  evidence TEXT,
  url TEXT, -- the page it was read on: their own site, or the article
  source TEXT NOT NULL DEFAULT 'site', -- site | press
  seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_lead_changes ON lead_changes(lead_id, kind, dedupe);
CREATE INDEX IF NOT EXISTS idx_lead_changes_seen ON lead_changes(seen_at DESC);

-- Files attached to outreach emails (src/email/attachments.js): PDFs and images, checked by what's in them when
-- they're added. Kept in the database, not on the server's disk, which a new deploy starts empty. An email names
-- its files by id (a template, a send's step, a cadence email's version); each email sent records which files went
-- with it, by name, so a person's timeline still shows them after a file is taken out of the library. The same
-- file added again under the same name is the same row.
CREATE TABLE IF NOT EXISTS attachments (
  id SERIAL PRIMARY KEY,
  filename TEXT NOT NULL,
  content_type TEXT NOT NULL, -- application/pdf | image/jpeg | image/png | image/gif | image/webp
  size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  data BYTEA NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_attachments_file ON attachments(sha256, filename);
ALTER TABLE outreach_templates ADD COLUMN IF NOT EXISTS attachment_ids INTEGER[] NOT NULL DEFAULT '{}';
ALTER TABLE campaign_steps ADD COLUMN IF NOT EXISTS attachment_ids INTEGER[] NOT NULL DEFAULT '{}';
ALTER TABLE step_variants ADD COLUMN IF NOT EXISTS attachment_ids INTEGER[] NOT NULL DEFAULT '{}';
ALTER TABLE messages ADD COLUMN IF NOT EXISTS attachments JSONB; -- [{ id, name, size, type }]: the files that went with it
