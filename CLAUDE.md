# Notes for Claude

Human Studios Outreach finds high-end brands and institutions that can be met in Sydney, and emails them in
plain text from hello@humanstudios.co through Google Workspace Gmail. README.md covers the features, the
Railway deploy and the Gmail walkthrough.

## Standing instruction from the owner: ship every change

The owner doesn't want to do anything by hand to see a change live. When you've made a change they asked for:

1. Check it: `cd backend && npm test` (unit tests; the end-to-end tests also run when `TEST_DATABASE_URL`
   points at a throwaway Postgres database whose name contains "test"), and `cd frontend && npm run build`.
2. Commit and push to your session's `claude/...` branch. You don't need to ask first, and no pull request
   is needed.

The rest is automatic (`.github/workflows/ci.yml`). GitHub Actions runs the full test suite and builds the
dashboard. When that passes on a `claude/*` branch, `main` moves to the tested commit (or the branch is
merged, if `main` has moved on). Railway deploys `claude/sleepy-cori-ymo29z` (the repository's default branch), and
the same release moves that branch to `main` (`DEPLOY_BRANCH` in ci.yml), so the live site updates a few minutes
after the push. Don't commit to that branch yourself.

If the release fails (failing tests, or a merge conflict with `main`), the site keeps running the previous
version. Fix it on your branch and push again. For a conflict, merge `origin/main` into your branch first.

## Layout

- `backend/`: Express 5 API on Node 22 (ESM) and Postgres. `src/schema.sql` is applied by `src/migrate.js`
  on every start. Lead finder in `src/scraper/`, sending, inbox sync and spam checks in `src/email/`.
  The finder's main free source is the Sydney business directory (`src/scraper/directory.js`): the Sydney part
  of Overture Maps' open places data, downloaded at runtime in a small child process into the `place_index`
  table, mapped onto our sectors by `places-map.js`. Sectors are defined in `taxonomy.js`; `sector-rules.js` keeps
  the broad map categories high-end (by name in the directory, by website text in `evaluate.js`). Bump
  `MAP_VERSION` in `places-map.js` when the mapping changes, so the directory rebuilds once after the deploy.
  `refresh.js` reads the "why now" signs (a brand due for new branding) from the pages the crawler already fetched;
  the Find page's "Only brands due for a refresh" switch (`refresh_only` on a search) keeps only leads with a sign.
  `timing.js` turns the signs into up to 10 score points and holds the seasons (the `seasons` settings; the Overview's
  "Good time to email" only shows them, it starts nothing). `src/email/first-line.js` suggests a personal line from the
  strongest sign and the owner's project line for the sector (the `first_lines` settings); `leads.personal_line_source`
  says whether a line was the suggestion ('drafted') or typed ('written'), and the Admin page's "What works"
  (`/admin/segments`) compares replies and booked calls per 100 emailed by it, the sector, the email kind, the source,
  the lead type and the sign.
  The nightly search (`src/jobs/nightly.js`, started by `fireNightly` in `src/jobs/runner.js`, times in the `nightly`
  settings) runs once a night with its own settings (`nightly.search`, chosen with Change on the Find page's Nightly
  search card and checked by `cleanNightlySearch`: a new search's choices less the number of leads, hand-added
  websites and the repeat), or, while that's null, copies the latest search started by hand (`origin = 'manual'`,
  without its hand-added websites). It keeps going until its `deadline_at`: a search with a `deadline_at` has no number
  of leads to reach (`searchPlan` in `src/scraper/pipeline.js`). A search's `origin`, `deadline_at` and first log lines
  are set by `enqueueJob`'s options, never copied from another search's row.
  CSV imports go through `src/lead-import.js`: it recognises Apollo exports by their columns, and a row for a business
  that's already a lead merges into it (new people and blank fields only; never notes, personal lines or statuses). Only
  addresses the file marks verified (a status column saying verified, valid or deliverable; a file without one marks
  none) become a lead's main email, and only on a lead that hasn't been emailed.
  The people at each lead are in the `contacts` table (`src/enrich/contacts.js`): name, title, LinkedIn URL, email, the
  verifier's answer, and where each came from. Three sources only: the brand's own website (a search saves everyone
  `people.js` names, with the LinkedIn links on its own pages), CSV imports (`saveImportedPerson`), and Hunter when it's
  switched on (`src/enrich/hunter.js`, `HUNTER_API_KEY`, capped per month through `quota.js`). "Find people" (the lead
  panel, the Leads page's selection, a search's `find_people`) queues leads in the `enrichment` table, and
  `src/enrich/runner.js` works through it in a loop of its own beside the sender: one server (advisory lock), one lead
  at a time, holding back while a search is queued or running, the directory downloads or memory is tight. Each paid
  Hunter request is recorded before it's sent and after it answers, and one whose answer was lost is never sent again.
  Agencies and distributors (lead types 'agency' and 'distributor', `src/scraper/partners.js`) are kept only when
  their own site names at least two brands from `PARTNER_BRANDS` in `taxonomy.js`, and only a search whose lead types
  pick them judges a site as one (`partnerTypesOf`); other searches reject an agency (`off_type`) and judge a
  distributor as the business it is. A cached rejection records how the site reads (`partner`) and how it was judged
  (`as`), and `rejectStillApplies` (`cache-rules.js`) checks it again when a search would judge it differently.
  `src/watch/` reads saved leads' websites again (`runner.js`, a loop of its own like the people finder: one server,
  one lead at a time, holding back for searches, the directory and tight memory; `watch` settings), keeps a snapshot
  (`snapshot.js`) and records what changed in `lead_changes`, and `press.js` reads the trade press feeds (`press`
  settings) for job moves (`moves.js`) at saved leads, also into `lead_changes` (source 'press'). Both feed the
  "why now" signs, so the score and suggested first line follow. `src/alerts.js` emails the owner (search failed,
  sending paused, careful mode, calendar lost; `alerts` settings): only the owner's own address, never a lead, so not
  through the paced sender, at most one per kind every 12 hours and 6 a day, each recorded before it's sent.
  `.github/workflows/uptime.yml` checks `/healthz` from outside every 15 minutes and opens an issue when it's down.
  `src/email/mailbox.js` is the only way to the mailbox: an app password (SMTP smtp.gmail.com:587 to send,
  IMAP imap.gmail.com:993 to read) by default, or the Gmail API ("Sign in with Google"). `src/routes/outreach.js`
  is the Outreach tab's API; "Send to N leads" fills the paced sender's queue (campaigns with origin 'outreach').
  Files on emails are in `src/email/attachments.js` (the library in the `attachments` table, API in
  `src/routes/attachments.js`): an email names them by id (`attachment_ids` on a template, a send's step, a cadence
  email's version) and each email sent records the files it went with (`messages.attachments`). Through the Gmail API,
  an email over `JSON_SEND_MAX` (3 MB) goes to Gmail's upload address (`uploadBody` in `gmail.js`).
  The booking page's scheduler is in `src/booking/`: `calendar.js` talks to Google Calendar (the same OAuth client
  as Gmail; purpose 'calendar' in the shared callback in `src/routes/gmail.js`), `slots.js` works out free times,
  `bookings.js` books, moves, cancels and keeps up with changes made in the calendar (it asks Google for busy times
  in parts of at most 90 days, Google's limit), and `widget/widget.js` is the browser script humanstudios.co loads
  from `/book/widget.js` (`page.js` is the app's own `/book` page). By the owner's choice, every weekday (Monday to
  Friday, Sydney dates) is open up to the end of the month a year ahead, except past dates, NSW public holidays and
  dates with every time taken (booked or busy in Google Calendar); Saturdays and Sundays are closed. There are no
  weekday, notice, days-ahead or calls-a-day settings. Its public
  API is `/api/public/booking` (`src/routes/booking.js`, before the login, for allowed origins only); settings are
  the `booking` section. The free times are kept ready (`keepTimesReady` reads the calendar every minute; a visitor
  gets the last answer, never waits for Google) and shared: every visitor gets the same answer, worked out once
  (`sharedAvailability`), never the year's times worked out per visitor, the theme's `sections/hs-booking.liquid` asks for them while the
  script loads (`window.hsBookingTimes`, read by `earlyTimes` in widget.js), and the script shows the calendar's
  frame until they come; keep the page free of a "loading" line. A booking marks its lead `booked` (`booked_at`), which stops queued emails like a reply.
  `src/routes/admin.js` feeds the Admin page (`/admin`). Ids and numbers from a request go through `src/utils/input.js`
  (`idParam`, `toId`, `pageNumber`, `intInRange`; `parseIds` for lists), so bad input is a 400 or a 404, never a server error.
  In production it also serves `frontend/dist`.
- `frontend/`: React 19, Vite, Tailwind 3. `npm run dev` proxies `/api` to `localhost:4000`. The look follows
  humanstudios.co's flat style: `src/instrument.css` (the base; it keeps RawLeads' class names and layout) and
  `src/studio.css` (additions in the same style); `components/ui.jsx` wraps them. Tailwind colours map to the panel's
  CSS variables. Helvetica (Arial where it's missing); black, white and greys, with sage (#eef1ea) as the only tint;
  square corners, hairline borders, no shadows, glows or raised keys; motion is only short fades and slides. Selected
  things (lit keys, tabs, pills, the main button) are filled white on the dark panel and black on the light one, and
  red, green, gold and blue are kept for status. Don't bring back RawLeads' orange or its instrument-panel effects.
  Helvetica comes from the computer: don't commit Helvetica, Braun Linear or any other font files that aren't openly
  licensed, as this repository is public.
  Nav: Overview, Find, Leads, Outreach, Reputation, Admin, Settings. A search's choices (sectors, areas, quality bar…)
  are in `pages/find/SearchFields.jsx`, shared by the Find page's new search and the nightly search's settings
  (`pages/find/NightlySearch.jsx`). `pages/Outreach.jsx` and `pages/outreach/` follow
  RawLeads' Outreach tab (Send Emails, Templates, History, Settings with the email setup) closely; keep them that way.
  The Cadences tab between them is this app's own (`pages/outreach/OutreachCadences.jsx`, `CadencePage.jsx`; API in
  `src/routes/cadences.js`): Salesloft-style sequences of email steps, sent by the paced sender, with A/B versions
  (`step_variants`, picked evenly by `src/email/variants.js`), and tasks done by hand (calls, LinkedIn and Instagram
  messages). Someone at a task step isn't sendable (`SENDABLE` in `sender.js`), and History's "Cancel queued" leaves
  cadences alone. A/B results count replies, never opens or clicks. `components/PersonProgress.jsx` is one person's
  progress (from History rows, a cadence's People and the lead panel).
  `pages/outreach/attachments.jsx` is the file picker every composer uses, the preview's attachment strip and the
  file library (Templates → Files).
  `pages/Reputation.jsx` charts Google Postmaster Tools' spam rate (`src/email/postmaster.js` reads it, with the same
  Google OAuth client as Gmail) and shows the brakes from `src/email/reputation.js`; `components/ReputationAlert.jsx`
  is the warning pop-up on every other page.
  `pages/Admin.jsx` tracks leads to booked calls (weekly charts in `components/WeeklyCharts.jsx`, one small chart per
  measure); Settings → Booking connects Google Calendar and sets the hours.
- Tests: `backend/test/unit.test.js` (no database) and `backend/test/integration.test.js` (fakes Google's
  OAuth, Gmail and Postmaster Tools APIs, plus a local SMTP and IMAP server from `test/helpers/mockMail.js`).

## Things to keep true

- Leads must be meetable in Sydney.
- Leads stay high-end. Wine & spirits means wine bars, wineries, distilleries and wine merchants only, never a
  general bottle shop or liquor chain; hotels, clubs, cars and yachting skip budget chains, licensed gaming clubs,
  mainstream dealers and small-boat hire (`src/scraper/sector-rules.js`).
- Don't fetch Instagram, LinkedIn or Facebook pages for leads, "why now" signs or people: they need a login and
  forbid scraping. Reading the links to them on a brand's own website is fine, and so is a LinkedIn URL from an
  imported CSV or from Hunter; the pages Hunter names are fetched only when they're on the brand's own site
  (`ownSiteUrl` in `src/enrich/hunter.js`).
- The crawler only reaches public addresses: `fetchText` follows redirects itself and checks each one first
  (`addressProblem` in `src/scraper/crawl/fetcher.js`). Tests name their stand-in websites with `allowTestOrigin`.
- Email goes out from hello@humanstudios.co only, in plain text by default (a single text/plain part).
  Don't add open or click tracking or link shorteners: they push cold email into Promotions or spam.
  Images and HTML belong only in the opt-in Builder, which always sends a plain-text part too.
- Files are opt-in, and always attachments after the words (`multipart/mixed`), never inline images or part of the
  body; an email without files stays a single text/plain part. Only PDFs, JPEGs, PNGs, GIFs and WebPs, judged by
  their contents (`checkFile`), never by name: PDFs with scripts, launch actions, embedded files or a password are
  refused, and so is everything else, with what to attach instead. Files live in Postgres, not on the server's disk.
  Careful mode holds first emails that carry files (and picks a version without them), the inbox check warns about
  files on a first email, and a file can't be deleted while a cadence that hasn't ended or a send still to reach that
  step names it (`deleteAttachment`). An email whose file has gone fails; it never goes without it. Gmail's upload send
  is `retry: false` like the JSON one.
- Outreach queues, it never blasts: every email goes through the paced sender (Sydney hours, warm-up, caps).
  A lead's one-off "Send now" (`POST /leads/:id/send`) sends at once only when `sendNowBlocker` allows it, under
  the sender's lock; otherwise it's queued as a campaign with origin 'direct', which goes first.
- A send is never repeated blind. `messages/send` is never retried automatically (`retry: false` in `gmail.js`);
  the sender stores what it's about to send (`campaign_leads.send_attempt`) before handing it over, and a later
  try looks in Sent first (`findSentCopy` in `mailbox.js`) and records a copy it finds instead of sending again.
- Searches survive restarts (every push to `main` restarts the server): the server running a search renews a
  lease on it (`src/jobs/lease.js`); on SIGTERM it hands the search back ('queued' with a `paused_reason`), and a
  search whose lease runs out is taken over by the next server, which carries it on with its counts and leads
  (`runScrapeJob(job, { resumed })`). Never mark running searches as failed at startup again, and keep
  `drainingSeconds` in `railway.json` (a number) so a stopping server has time to hand over.
- Keep TLS certificate checks on for SMTP and IMAP (RawLeads turns them off; don't copy that).
- Keep the Spam Act safeguards: an opt-out in every email, honoured at once, no emailing sites that ask
  not to be contacted (this can't be switched off), and every email naming Human Studios.
- Keep the reputation guards (`src/email/guards.js` and `policy.js`): sending holds until SPF and DKIM pass;
  it pauses itself on bounces (3%), on opt-outs and "not interested" replies (5%) and on a Spamhaus listing;
  a day never sends more than 100, or much more than the busiest recent day; the warm-up restarts after 2 weeks
  off; NSW public holidays and the Christmas break are days off; two soft bounces stop an address; and the
  Reply-To stays on humanstudios.co.
- Keep the spam rate under Google's 0.1% (`src/email/reputation.js`): careful mode (half the day's limit, follow-ups
  wait, only first emails with the lead's own personal line) from Google's spam rate at 0.05% or one reply calling
  an email spam; sending pauses at 0.08% or a second such reply; replies calling an email spam stop that address;
  and Gmail's one-click Unsubscribe headers are always on.
- Never commit secrets. Configuration lives in Railway variables; `.env.example` lists them.
- A sign-in ends on every device with "Sign out everywhere" or a new `AUTH_PASSWORD` (`src/auth.js`), never by
  changing `SESSION_SECRET`. Unsubscribe links are signed with their own key (`state:unsubscribe_key`, made once in
  `src/email/unsubscribe.js`); links signed with `SESSION_SECRET` before it existed still count.
- Never commit the sender's own name or mobile number (this repository is public): they live in the signature in
  Settings. The signature goes straight under the closing "Best," with no "-- " line (`src/email/signature.js`),
  so emails end at "Best," rather than with `{{sender_first_name}}`.
- The booking link ("Book a call: <full link>", `booking_url` in the sender settings) is a plain-text line above
  "Best," (`withBookingLine` in `src/email/signature.js`), never an HTML button in a plain email; only the Builder and
  the designed format show it as a button. It starts as the cal.com link and moves to the booking page on
  humanstudios.co, once, the first time Google Calendar works for it (`useBookingPageLink` in `src/settings.js`). Keep it the full link, with no shortener or tracking parameters, added
  once. First emails can leave it out (`booking_first_emails`), and careful mode leaves it out of first emails.
- The booking page carries no booking service's name, logo or link: it's this app's own scheduler, in the site's
  look. Don't bring back an embedded third-party scheduler. Booking tokens are stored only as hashes, the public
  booking API answers only allowed origins (`BOOKING_ORIGINS`), and a booked lead is never emailed by a sequence.
  Google emails the invitation to whatever address is typed in, so it carries nothing the visitor typed as a link or
  address, and only a short note (`invitationDetails` in `bookings.js`); the page takes at most `MAX_BOOKINGS_PER_DAY`
  bookings in 24 hours. A booking's event has a fixed id (`eventIdFor`), so a try whose answer from Google got lost
  is found again, never added twice.
- The Admin page and everything else count replies and booked calls, never opens or clicks.
- A suggested first line is only shown: it becomes a lead's personal line only when the owner chooses it, so careful mode
  counts only lines the owner approved. Project lines stay within humanstudios.co's published credits and carry no link,
  and a suggestion never mentions a dated website.
- Don't commit Overture (or other map) data extracts: the directory is built at runtime, and keeps no emails
  or phone numbers. Contact details come only from each brand's own website, a CSV the owner imports, or Hunter.
- A name read from the trade press or a brand's news page is only a "why now" sign and a greeting the owner can
  choose: it never makes someone one of a lead's people (those come from the site's homepage, team and about pages,
  imports and Hunter) or an email address, and a feed item's article is never fetched.
- Hunter only suggests. Finding people makes an address a lead's main email only when our crawler has seen it on a
  public page of the brand's own site with no "don't contact" note (`published_url`) and Hunter's verifier says
  'valid', and only on a lead that's never been emailed, booked or marked "don't contact" and whose address is empty
  or a shared inbox (`promotionChoice` in `src/enrich/runner.js`). Everything else is kept as a suggestion.
