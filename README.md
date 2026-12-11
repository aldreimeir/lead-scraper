# Human Studios Outreach

Finds high-end brands and institutions **you can meet in Sydney**, then emails them from
**hello@humanstudios.co** through your own Google Workspace Gmail. Emails are written and sent like
a person writes them: plain text, one at a time, inside Sydney business hours.

```
backend/    Express API · Postgres · lead finder · Gmail API sender · inbox sync
frontend/   React + Vite + Tailwind dashboard (served by the backend in production)
```

It's modelled on [ddeonmadeit/Website-Leads](https://github.com/ddeonmadeit/Website-Leads), rebuilt
for a different job. The reference finds businesses *without* websites and sends through Resend.
This version finds premium Sydney brands *with* websites, reads their sites for the right contact,
and sends through Gmail so emails come from your real mailbox. The dashboard's layout and
orange-and-black instrument-panel look follow [kodiakskode/rawleads](https://github.com/kodiakskode/rawleads),
and the lead finder borrows ideas from [ddeonmadeit/Helix-Estimator-Emails](https://github.com/ddeonmadeit/Helix-Estimator-Emails)
(team pages, founder names, backing off busy sites).

---

## What it does

### Finds Sydney leads

- **Sectors:** fashion & accessories, beauty & skincare, perfume & fragrance, jewellery, watches &
  luxury lifestyle, consumer tech, outdoor apparel & footwear, government & civic.
- **Lead types:** indie & emerging brands, established luxury houses (with a Sydney boutique or
  office), concept stores & stockists, government & cultural institutions.
- **Sydney only.** Every website is checked for a Sydney head office, studio, store or registered
  address: footers, contact and about pages, store locators, Google Maps listings, (02) numbers and
  Greater Sydney postcodes. Brands run from Melbourne, Byron Bay or overseas are dropped. You can
  narrow a search to areas such as Surry Hills & Darlinghurst, Paddington & Woollahra, the CBD,
  Alexandria & Waterloo or the Northern Beaches.
- **The right person.** Every page's emails are collected (including obfuscated and
  Cloudflare-protected ones), then ranked for a creative and branding pitch:
  marketing/PR/brand inboxes first, then a named person, then hello@/info@. Sales and customer-care
  inboxes come last, and no-reply, careers, privacy and accounts inboxes are never used.
- **Who runs the brand.** Founders, owners and creative or marketing leads are read from the site
  ("founded by Nicky and Simone Zimmermann", "Jane Smith, Founder", team pages and structured data)
  and shown as the lead's contact. An inbox that belongs to one of them (nicky@…) counts as that
  person's. `{{first_name}}` is still only filled when the address is the person's own, so a generic
  hello@ inbox gets "Hi there"; the lead panel offers a one-click "greet them by name" when you know
  the inbox reaches them. Web-design credits, sponsors and former staff are ignored.
- **Quality score (0–100)** with reasons you can read: published email and its role, Sydney evidence,
  price point (from the brand's own product data), luxury or premium language, Instagram, Google
  rating. Discount and mass-market sites are rejected, and so are sites outside the chosen sectors.
- **Fast.** 12 websites are read at once (2 per host), with 9-second timeouts, at most 8 pages per
  site, and a 30-day cache so repeat searches don't re-crawl. Sources are queried in parallel, and the crawl
  stops early on a site once a good contact is found. Progress, a live log and the reasons sites were
  skipped are shown as it runs.
- **Polite.** A site that answers "too many requests" is paused (honouring its Retry-After) and asked
  once more; one that keeps refusing is left alone for ten minutes instead of being hammered.
- **Spam Act aware.** Sites that say they don't want unsolicited email are skipped automatically.
- Leads page: search, quick views (ready to contact, contacted, replied), filters (sector, type, tier,
  Sydney check, tag), your own tags (bulk add or remove), bulk add to a campaign, CSV import and export,
  a detail panel with the Sydney evidence, a personal line per lead, and a one-off plain-text email.

### Sends outreach that reads like a person wrote it

- **Plain text is the default.** It's a single `text/plain` part, exactly like an email typed in
  Gmail: no HTML, no images, no tracking pixel and no link tracking. A "Designed" format exists, but
  the editor warns that it leans towards the Promotions tab.
- **Sent through the Gmail API as hello@humanstudios.co**, so emails are signed with your domain's
  DKIM key, sit in your Sent folder, and replies arrive in your normal inbox.
- **Sequences:** a first email plus follow-ups. Each follow-up is a real reply in the same Gmail thread
  ("Re: your first subject", with In-Reply-To/References set to the real Message-ID), quoting the earlier
  email the way Gmail does.
- **Replies are handled automatically.** The inbox is checked every 3 minutes. A reply stops that lead's
  sequence, "not interested" stops it, "unsubscribe" suppresses the address, bounces suppress it, and
  out-of-office replies are noted. New mail that isn't on a campaign thread or from one of your leads is
  skipped and never stored.
- Ready-made sequences for luxury & lifestyle brands, concept stores, and government & cultural
  institutions. All are plain text, short, and built around meeting in person in Sydney.
- Merge tags with fallbacks (`{{first_name|there}}`, `{{company}}`, `{{suburb}}`, `{{personal_line}}` …),
  a live inbox-style preview per lead (desktop or phone), an inbox readiness check, and a test send.

### The dashboard

- An orange-and-black instrument panel: keycap navigation, lamps showing whether a search is running
  and whether Gmail is sending, a live console while leads are being found, and 14-day sparklines on
  the overview. Dark is the default; switch to the light panel, or turn animations off, in the top bar
  or Settings → Display.
- The typeface list starts with **Braun Linear**, so computers that have it installed show it. It is
  a private typeface made for Braun, so it isn't bundled; everywhere else the app uses Figtree, an
  open-licence typeface with similar proportions.

---

## How it keeps emails out of spam (and out of Promotions)

Nobody can guarantee inbox placement: Gmail decides per recipient, mostly from how people react to your
mail. What this app does is remove every avoidable risk and enforce the habits that keep a domain's
reputation clean.

**Authentication** (the biggest single factor)
- Checks humanstudios.co's **SPF, DKIM and DMARC** in Settings → Email connection, and tells you exactly
  which DNS record to add if something's missing.
- Sends through Google's own servers as your Workspace mailbox, so SPF and DKIM align with your domain.

**Format and content**
- Plain text, one part, no tracking, `quoted-printable` or 7-bit encoding, no `X-Mailer` or bulk headers.
- An **inbox readiness check** on every email. These **block** sending: unfilled merge tags, leftover
  placeholders like `[Name]`, link shorteners, and a fake "Re:" on a first email. These **lower the score**:
  marketing phrases ("free", "act now", "% off"…), exclamation marks in the subject, ALL CAPS, more than
  two links, utm tracking, very long emails, images and HTML.
- Subjects are kept in plain ASCII punctuation, like a typed email.

**Sending behaviour**
- **Sydney business hours only** (default Mon–Fri, 8:30am–5pm), one email at a time.
- **Warm-up:** 10 emails on day one, plus 3 per sending day, up to 40 a day (all adjustable). Gmail itself
  allows about 2,000 a day for Workspace. This app stays far below that on purpose.
- **Natural spacing:** emails are spread evenly over the day with random gaps (75 s – 15 min), capped
  at 12 an hour and 2 a day to any one company.
- **Follow-ups** go out on the next sending day at a random time within hours.

**List hygiene**
- Every address's domain is checked for working mail servers (MX) before the first email.
- Unsubscribes, bounces, "not interested" replies and your do-not-contact list are re-checked
  **right before every send**.
- A lead can only be in one active campaign at a time, and anyone who has replied is never auto-emailed again.
- **Auto-pause:** sending stops if bounces reach 5% (over the last 7 days, after 20+ emails) or if Gmail
  access breaks. If Gmail's own daily limit is ever hit, sending waits until the next day instead of failing.

**Unsubscribing** (also required by Australia's Spam Act)
- Every email ends with an opt-out line ("just reply 'unsubscribe'"). It can be reworded but not turned off.
- **`List-Unsubscribe` + `List-Unsubscribe-Post` headers (RFC 8058)** give Gmail's own "Unsubscribe"
  button, so people unsubscribe instead of pressing "Report spam". They need `PUBLIC_BASE_URL` on https.
  There's a toggle in Settings → Compliance if you ever want to test without them.

**Your part.** Write to the right person, keep emails short and specific to them, and stop when they ask.
Keep spam complaints under 0.1% in [Google Postmaster Tools](https://postmaster.google.com). Never let
them reach 0.3%. Test with a personal Gmail account. A test to yourself in the same Workspace
doesn't show which tab or folder real recipients will see.

### Australian Spam Act 2003, built in

- **Consent:** cold email relies on *inferred consent*: the address is conspicuously published by the
  business and the email relates to its role. The finder prefers marketing and general inboxes, and skips
  sites that say they don't want unsolicited email.
- **Identify:** emails come from hello@humanstudios.co and carry your signature (Settings → Sender).
- **Unsubscribe:** a working opt-out in every email, honoured immediately and permanently (the law allows
  5 working days).

This is a summary, not legal advice. ACMA's guidance is at
[acma.gov.au/avoid-sending-spam](https://www.acma.gov.au/avoid-sending-spam).

---

## Deploy on Railway (one service)

The dashboard, the API, the scraper queue, the sender and the inbox sync all run in one service. It's built
from the `Dockerfile` in this repo, and `railway.json` already selects it.

1. **Create the project.** In Railway: **New Project → Deploy from GitHub repo** → choose this repo.
   Railway deploys `main` and redeploys by itself whenever `main` changes. You can check the branch under the
   service's **Settings → Source**.
2. **Add Postgres.** In the project: **+ New → Database → PostgreSQL**.
3. **Set variables** on the app service (**Variables** tab). See [`.env.example`](.env.example):

   | Variable | Value |
   |---|---|
   | `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` |
   | `AUTH_USER` | your login name, e.g. `admin` |
   | `AUTH_PASSWORD` | a strong password (10+ characters) |
   | `SESSION_SECRET` | output of `openssl rand -hex 32` |
   | `ENCRYPTION_KEY` | a *different* `openssl rand -hex 32` |
   | `PUBLIC_BASE_URL` | your app's https address (step 4), no trailing slash |
   | `SENDER_EMAIL` | `hello@humanstudios.co` (the default) |
   | `GOOGLE_MAPS_API_KEY`, `SERPAPI_KEY`, `BRAVE_SEARCH_API_KEY` | optional, see [Data sources](#data-sources) |

   In production the app refuses to start if `SESSION_SECRET`, `ENCRYPTION_KEY` or a 10+ character
   `AUTH_PASSWORD` is missing, and the deploy log says which one.
4. **Give it an address.** **Settings → Networking → Generate Domain** (`…up.railway.app`), or better, add a
   **custom domain** such as `outreach.humanstudios.co` (Railway shows the CNAME record to add). Unsubscribe
   links on your own domain look more trustworthy. Put the final https address in `PUBLIC_BASE_URL` and redeploy.
5. **Sign in** at that address and open **Settings → Email connection** to connect Gmail (next section).

Keep **one replica**: the sender takes a database lock so two copies can't double-send, but there's no
benefit to running more. On start the container runs `node src/migrate.js` (creates or updates the tables)
and then the app. `/healthz` is the health check.

### How changes go live

Every change deploys itself. Nothing needs merging or redeploying by hand.

1. Claude Code pushes changes to a `claude/…` branch.
2. GitHub Actions runs the full test suite and builds the dashboard ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)).
3. If everything passes, `main` moves to that commit automatically. If anything fails, `main` stays as it is,
   and the live site keeps running the previous version.
4. Railway sees the change to `main` and redeploys. A new version only takes over once its health check passes,
   so a version that fails to start never replaces the running one.

Edits made directly on `main` (for example on github.com) deploy straight away. The tests still run on them.

---

## Connect Gmail (hello@humanstudios.co)

The same walkthrough is built into the app under **Settings → Email connection**. It fills in your exact
redirect address, checks your DNS live, and ticks off each step. It takes about 10 minutes, once.

Because humanstudios.co is on **Google Workspace**, the app is registered as an **Internal** Google app.
Only accounts on your domain can use it, and Google doesn't need to review or verify it, even with Gmail
access.

**1. Check SPF, DKIM and DMARC for humanstudios.co.** The app checks these for you. What it looks for:

| Record | Where | Value |
|---|---|---|
| SPF | TXT on `humanstudios.co` | `v=spf1 include:_spf.google.com ~all` (one SPF record only; merge if you have others) |
| DKIM | TXT on `google._domainkey.humanstudios.co` | Generate it in **[Google Admin](https://admin.google.com) → Apps → Google Workspace → Gmail → Authenticate email** (2048-bit), add the TXT record at your DNS host, then click **Start authentication** |
| DMARC | TXT on `_dmarc.humanstudios.co` | `v=DMARC1; p=none; rua=mailto:hello@humanstudios.co; adkim=r; aspf=r` (move to `p=quarantine` once SPF and DKIM pass) |

Without DKIM, Gmail signs your mail as `gappssmtp.com` and your domain builds no reputation. Fix this first.

**2. Create a Google Cloud project.** Open [Google Cloud → New project](https://console.cloud.google.com/projectcreate)
signed in as **hello@humanstudios.co**. Name it *Human Studios Outreach*, and under **Organisation / Location**
choose **humanstudios.co**. This is what makes "Internal" available in step 4. No billing account is needed
for the Gmail API.

**3. Turn on the Gmail API.** [APIs & Services → Gmail API](https://console.cloud.google.com/apis/library/gmail.googleapis.com) → **Enable**.

**4. Set up the consent screen as "Internal".** Open [Google Auth Platform](https://console.cloud.google.com/auth/overview)
→ **Get started** (older consoles call it "OAuth consent screen"):
- App name *Human Studios Outreach*, support email hello@humanstudios.co
- **Audience: Internal**
- Contact email hello@humanstudios.co, agree, **Create**

*Is "Internal" greyed out?* The project isn't inside the humanstudios.co organisation. Create it again while
signed in as hello@ and choose humanstudios.co as the location. Don't pick "External": Gmail access would
then need Google's security review.

**5. Create the OAuth client.** [Google Auth Platform → Clients](https://console.cloud.google.com/auth/clients) → **Create client**:
- Application type **Web application**, name *Outreach app*
- **Authorised JavaScript origins:** `https://YOUR-APP-ADDRESS`
- **Authorised redirect URIs:** `https://YOUR-APP-ADDRESS/api/gmail/oauth/callback`. The app shows the exact
  value with a copy button. It must match character for character.
- **Create**, then paste the **Client ID** and **Client secret** into the app (stored encrypted). You can also
  set them as the `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` variables.

**6. Connect hello@humanstudios.co.** Click **Connect** in the app, choose hello@humanstudios.co (any other
account is refused and its access revoked), and allow both permissions:
- *Send email on your behalf* (`gmail.send`): to send campaigns.
- *Read your email* (`gmail.readonly`): only to spot replies, bounces and unsubscribe requests on campaign
  threads. Other mail is ignored and never stored. The app can't delete or change anything in your mailbox.

*Seeing "Access blocked: this app is blocked by your admin"?* In
[Google Admin → Security → API controls](https://admin.google.com/ac/owl/list?tab=configuredApps), find
*Human Studios Outreach* and set it to **Trusted**, then connect again.

**7. Send a test.** Use **Send test** to a personal Gmail address. Open it → **⋮ → Show original**: SPF, DKIM and DMARC
should all say **PASS**, and it should be in **Primary**. For a second opinion, send a test to the address
[mail-tester.com](https://www.mail-tester.com) gives you and aim for 9/10 or better.

**8. Watch your reputation (optional, recommended).** Add humanstudios.co to
[Google Postmaster Tools](https://postmaster.google.com) (one TXT record) to see spam-complaint rate and
domain reputation once you're sending regularly.

To disconnect, use **Disconnect** in the app (the access is revoked at Google), or remove the app at
[myaccount.google.com/permissions](https://myaccount.google.com/permissions).

---

## Data sources

Free sources work with no setup. Each search key adds a source and finds noticeably more brands.

| Source | Key | Notes |
|---|---|---|
| Curated Sydney list | none | Hand-picked Sydney brands, stockists and cultural institutions. Each one is still verified by reading its site |
| Sydney editorial | none | Brand round-ups from Sydney fashion, beauty and lifestyle publications |
| OpenStreetMap | none | Shops and venues tagged inside Greater Sydney |
| DuckDuckGo | none | Free web search fallback. Often rate-limited, so treat it as a bonus |
| **Google Places** | `GOOGLE_MAPS_API_KEY` | Best for stores, showrooms and institutions. In the same Google Cloud project, enable **Places API (New)**, create an API key (**APIs & Services → Credentials**) and restrict it to Places API (New). Needs billing on the project; Google includes a monthly free allowance. |
| **SerpAPI** | `SERPAPI_KEY` | Google Maps and Google web results. [serpapi.com](https://serpapi.com) |
| **Brave Search** | `BRAVE_SEARCH_API_KEY` | Independent web index, good for indie labels. [api-dashboard.search.brave.com](https://api-dashboard.search.brave.com) |

Keys are read from the server's environment, so they never pass through the browser. Settings → Data sources
shows which are active. You can also add domains you never want to contact (existing clients, competitors),
and choose whether to follow robots.txt (off by default; when on, it reads fewer pages and finds slightly fewer emails).

---

## Local development

You need Node 22+ and Postgres.

```bash
cp .env.example backend/.env     # fill in DATABASE_URL, AUTH_PASSWORD (and the rest as needed)
npm run setup                    # installs backend + frontend
npm run migrate                  # creates the tables
npm run dev:api                  # API on http://localhost:4000
npm run dev:web                  # dashboard on http://localhost:5173 (proxies /api to :4000)
```

Google only accepts https redirect addresses, except `http://localhost`. To test the Gmail connection
locally, use `http://localhost:4000` (run `npm run build` first so the API serves the dashboard) and add
that origin and `http://localhost:4000/api/gmail/oauth/callback` to the OAuth client.
One-click unsubscribe headers are only added when `PUBLIC_BASE_URL` is https.

Production-style run: `npm run build && npm start`, which serves everything on one port.

## Tests

GitHub Actions runs the full suite on every push. To run it yourself:

```bash
npm test
```

- **Unit tests** (no database needed): the readiness check, Sydney sending hours, warm-up and spacing,
  follow-up timing, reply sorting (bounces, out-of-office, unsubscribe, "not interested"), the plain-text
  MIME, Sydney location checks, email extraction and ranking, lead scoring, tokens and encryption.
- **End-to-end tests** against a fake Google (OAuth, Gmail send, history and inbox). They run when
  `TEST_DATABASE_URL` points at a throwaway Postgres database whose name contains `test`:

```bash
TEST_DATABASE_URL=postgres://postgres@localhost:5432/hs_test npm test
```

They cover: the connect flow refusing a wrong account; a plain single-part email from hello@; one email
per tick with unsubscribe headers; follow-ups threading with the real Gmail Message-ID; replies stopping
sequences; bounces suppressing addresses; one-click unsubscribe; and holding (not failing) when Gmail's
daily limit is hit.

---

## Environment variables

| Name | Required | Purpose |
|---|---|---|
| `DATABASE_URL` | yes | Postgres connection string |
| `AUTH_USER` / `AUTH_PASSWORD` | yes | Dashboard login (password 10+ characters in production) |
| `SESSION_SECRET` | yes | Signs logins and unsubscribe links. Keep it stable |
| `ENCRYPTION_KEY` | yes | Encrypts the Gmail connection at rest |
| `PUBLIC_BASE_URL` | yes for sending | Public https address: OAuth redirect and unsubscribe links |
| `SENDER_EMAIL` | no | Mailbox to send from. Default `hello@humanstudios.co` |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | no | OAuth client (or paste it in the app) |
| `GOOGLE_MAPS_API_KEY` | no | Google Places (New) lead source |
| `SERPAPI_KEY` | no | SerpAPI lead source |
| `BRAVE_SEARCH_API_KEY` | no | Brave Search lead source |
| `SCRAPER_CONCURRENCY` | no | Websites checked at once. Default 12, max 32 |
| `SCRAPER_MAX_PAGES` / `SCRAPER_TIMEOUT_MS` / `SCRAPER_CACHE_DAYS` | no | Crawl depth, timeout, cache |
| `SENDER_TICK_MS` / `INBOX_SYNC_MS` | no | Sender and inbox-check intervals |
| `DISABLE_WORKERS` | no | `true` turns off the background loops (read-only copy) |

## Deliberate differences from the reference

- **No open or click tracking.** Tracking pixels and rewritten links are among the strongest
  Promotions and spam signals, and Apple Mail's privacy protection makes open rates meaningless anyway.
  Replies are the metric that matters, and they're tracked automatically.
- **No Puppeteer.** Brand sites are read with fast HTTP requests and HTML parsing, plus the structured
  data most shops publish (JSON-LD, Shopify product data). This is several times faster and keeps the
  container small.
- **Gmail instead of Resend,** so mail comes from your real mailbox and replies land where you already work.
- **One service instead of two,** so the OAuth callback, login cookie and unsubscribe links share one address.
