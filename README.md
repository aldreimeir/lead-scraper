# Human Studios Outreach

Finds high-end brands and institutions **you can meet in Sydney**, then emails them from
**hello@humanstudios.co** through your own Google Workspace Gmail. Emails are written and sent like
a person writes them: plain text, one at a time, inside Sydney business hours.

```
backend/    Express API · Postgres · lead finder · paced Gmail sender (app password or Gmail API) · inbox sync
frontend/   React + Vite + Tailwind dashboard (served by the backend in production)
```

It's modelled on [ddeonmadeit/Website-Leads](https://github.com/ddeonmadeit/Website-Leads), rebuilt
for a different job. The reference finds businesses *without* websites and sends through Resend.
This version finds premium Sydney brands *with* websites, reads their sites for the right contact,
and sends through Gmail so emails come from your real mailbox. The dashboard follows
[kodiakskode/rawleads](https://github.com/kodiakskode/rawleads): its layout and its Outreach tab (Send Emails, Templates,
History, and Settings with the app-password email setup), restyled in the flat black, white and grey of humanstudios.co,
plus a Cadences tab: Salesloft-style sequences of emails, calls and messages, with A/B tests.
Behind it sits this app's own engine: Sydney lead finding, paced sending and reply handling.
The lead finder borrows ideas from [ddeonmadeit/Helix-Estimator-Emails](https://github.com/ddeonmadeit/Helix-Estimator-Emails)
(team pages, founder names, backing off busy sites).

---

## What it does

### Finds Sydney leads

- **Sectors:** fashion; leather goods & accessories; beauty & skincare; perfume & fragrance; jewellery,
  watches & luxury lifestyle; designer furniture & lighting; art & collectibles; wine & spirits; hotels &
  resorts; private clubs & sport; yachting; prestige automotive; consumer tech; outdoor apparel & footwear;
  government & civic.
- **The newer sectors stay high-end.** Map categories are broad, so the business's name and then its
  website decide (`backend/src/scraper/sector-rules.js`):
  - **Wine & spirits** is wine bars, wineries, distilleries and wine merchants only. Bottle shops and
    liquor chains (Dan Murphy's, BWS, Liquorland and the like) are skipped, and so are breweries.
  - **Hotels & resorts** skips budget and mid-range chains, motels, hostels, and pubs whose website has no
    rooms.
  - **Private clubs & sport** is members', golf, tennis, yacht and racing clubs; RSL, leagues, bowling and
    other licensed gaming clubs are skipped.
  - **Prestige automotive** is prestige, exotic and classic cars, restorers and motorsport; mainstream
    dealers and repair, tyre and parts shops are skipped.
  - **Yachting** is yacht sales and charter, marinas and sailing; fishing, ferries, jet-ski and tinny hire
    are skipped.
  - **Art & collectibles** has the commercial galleries, auction houses and antique dealers. Public museums
    and galleries stay in Government & civic.
  - Handbags, leather goods and eyewear moved from Fashion to Leather goods & accessories, and furniture and
    lighting from Jewellery, watches & luxury lifestyle to Designer furniture & lighting. Leads you already
    have keep the sector they were found under.
- **Lead types:** indie & emerging brands, established luxury houses (with a Sydney boutique or
  office), concept stores & stockists, venues & showrooms (hotels, clubs, galleries, marinas, car
  showrooms and wine bars), government & cultural institutions, and two kinds of business that hire a
  studio for someone else (`backend/src/scraper/partners.js`):
  - **Agencies:** PR, talent, influencer and creative agencies. One is kept only when its own website names
    at least two luxury brands as clients (`PARTNER_BRANDS` in `backend/src/scraper/taxonomy.js`); the lead's
    panel lists them ("Luxury brands named on their site: …"), and each one adds to its score.
  - **Distributors:** Australian distributors of luxury brands, kept on the same terms with the brands they
    carry. When a brand's own site names its Australian distributor, the search checks that distributor's
    site too.
  - Both are found only by a search that picks them on the Find page. Other searches leave agencies out, and
    judge a distributor that also sells to the public (a wine importer with a shop, say) as the shop it is. To
    follow the distributors that brands name, pick **Distributors** together with the brand types. The
    **Agencies & distributors** starter email and sequence pitch Human Studios as a production partner.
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
  and shown as the lead's contact. So are the people who commission content: heads of content, social,
  influencer, digital, PR and communications, e-commerce and events, and titles like "Marketing &
  Communications Manager". A winery's or a music producer, and a photo or film credit, aren't taken for one. An inbox that belongs to one of them (nicky@…) counts as that
  person's. `{{first_name}}` is still only filled when the address is the person's own, so a generic
  hello@ inbox gets "Hi there"; the lead panel offers a one-click "greet them by name" when you know
  the inbox reaches them. Web-design credits, sponsors and former staff are ignored.
- **Quality score (0–100)** with reasons you can read: published email and its role, Sydney evidence,
  price point (from the brand's own product data), luxury or premium language, Instagram, Google
  rating. Discount and mass-market sites are rejected, and so are sites outside the chosen sectors.
- **Why now: signs a brand is due for a refresh.** Every website the finder reads is also checked for
  signs that it's time for new branding (`backend/src/scraper/refresh.js`): a holding page instead of a
  full site, a site that isn't secure (no https) or isn't built for phones, a site made with a builder
  that's no longer supported (Adobe Muse, iWeb, FrontPage, Flash), a copyright line 3 or more years old,
  new owners or management, a recent name change or rebrand, an anniversary this year or next ("since
  2001", "celebrating 25 years"), and a new location opening or a move. The signs found are listed under
  **Why now** in the lead's panel, as a badge on the Leads page, as a Leads filter and as a column in the
  CSV export.
  - The **Only brands due for a refresh** switch on the Find page (under Timing) keeps only the good leads
    that show at least one sign. It's off by default. With it on, searches take longer and find fewer
    leads, because most good sites show no sign.
  - Instagram activity isn't checked: Instagram only shows a profile's posts to signed-in users and doesn't
    allow automated reading, so a quiet account can't be detected reliably.
  - The signs count in the quality score (`backend/src/scraper/timing.js`), up to 10 points: a new location 8,
    new owners, a new name or a holding page 7, an anniversary 6, and a dated website 1 or 2. Leads found
    before this got their points once, with the reasons.
- **What's changed since we last looked.** Each saved lead's own website is read again about once a month
  (`backend/src/watch/`): the homepage and its team, about, stockists, careers and news pages. What's new since
  the last visit becomes a dated why-now sign: a new marketing, brand or content lead (8 points), job ads for
  marketing or content roles (6), a new head of the business (5), a new collection (4), a new store or stockist
  (3), a new website (2), and news such as a new location. The first visit only notes what's there, so changes
  show from the second. A page that was rebuilt wholesale records nothing rather than a list of "new" things that
  were always there. It runs on the server one lead at a time and waits while a search runs. The lead's panel
  says when its site was last read, with **Check now**; Settings → Data sources → **Website changes** switches it
  off, sets how often (7 to 90 days, 30 to start) and lists the newest changes. Leads that unsubscribed, bounced
  or ask not to be contacted are left out, and a site that now asks not to be contacted is marked so on the lead.
- **Job moves in the trade press.** Free news feeds from marketing, media and retail titles (Mumbrella, B&T,
  Campaign Brief, Mediaweek, Inside Retail and Marketing Mag) are read every 6 hours for appointments ("Jane Smith
  joins Zimmermann as marketing director"). One at a saved lead becomes a dated why-now sign on it, with a link
  to the item. Only headlines and summaries are read, never the article. A name from the press is offered as the
  greeting (**Greet Jane by name**), never used to find or guess an email address, and never added to the lead's
  people. Settings → Data sources → **Trade press** switches it off, edits the feeds (up to 12) and shows
  whether each one answers. Check each title's terms before relying on its feed.
- **Seasons: when to email each sector.** The Overview's **Good time to email** card shows the sectors whose
  campaign planning is under way (Mother's Day, Australian Fashion Week, the collections, Father's Day,
  Sydney Contemporary, Christmas, the summer season, Valentine's Day), with their leads ready to email, and the
  next season coming. It only shows them: nothing starts or sends by itself. The dates are starting points:
  check and change them in Settings → Sending → Seasons, or switch the card off.
- **A suggested first line.** When a lead's website shows a strong sign (a new space, new owners, a new
  name, a launch or an anniversary), its panel suggests a personal line: a few words about that, then a
  published project close to its sector ("I saw the news about your new boutique. We shot campaign and
  website photography for Kulan Beauty."). A dated website is never mentioned. It's only a suggestion: it
  becomes the lead's personal line when you choose **Use this line** (or **Edit first**), so careful mode
  still counts only lines you approved. The project lines are in Settings → Sender & signature: keep them to
  what the credits on humanstudios.co say, with no links.
- **Fresh leads on every search.** The Sydney business directory (about 18,000 Sydney shops, studios,
  venues and institutions with a website in these sectors, from Overture Maps' open data) gives every
  search a deep pool to draw from, best prospects first. Places already in your leads are skipped, and so
  are sites checked recently for a reason that still applies (no email: 3 weeks; not in Sydney: a month; a
  different sector: only while you search the same sectors; below your quality bar: only while the bar is
  as high; no sign of a refresh: 3 weeks, and only while the switch is on; an agency or distributor naming
  fewer than two luxury brands: 45 days; an agency found by a search that didn't pick agencies: only while
  you leave them out). When everything a search can reach has been checked, it says so and suggests how to
  widen it.
- **Fast, up to 500 leads a search.** 24 websites are read at once (2 per host), with 9-second timeouts and
  at most 8 pages per site. Sources are queried in parallel, and the crawl stops early on a site once a good
  contact is found. Big searches get more time (45 minutes for 500). Progress, a live log, each source's
  numbers and the reasons sites were skipped are shown as it runs.
- **Carries on after a restart.** A new version going live, Railway restarting the server, a crash or the
  server running out of memory no longer stops a search. A stopping server hands its search over (it shows as
  **Paused** for a moment), and the next one carries it on from where it stopped: the leads already found stay,
  sites already checked aren't fetched again, and the time limit counts only searching time. If the server
  vanishes without handing over (killed, or out of memory), its search is picked up about 45 seconds later.
  The search log says what happened ("The app was updated to a new version…", "The server ran out of
  memory…"). A search that takes the server down three times in a row is stopped, with its leads kept. When
  memory gets tight, a search checks fewer websites at once instead.
- **Searches every night.** Between 1:30am and 7am Sydney time the server runs a search, so new leads are
  waiting in the morning and your computer can be off. **Change** on the **Nightly search** card (Find page)
  sets what it looks for, with the same choices as a new search: sectors, type of lead, areas, the quality bar,
  keywords, sources, and the switches for brands due for a refresh, leads with an email, a Sydney head office
  and finding people. Those settings stay as they are whatever you search for during the day, and apply from the
  next night (a search already running carries on as it started). Until you choose any, it repeats your most
  recent search with the same settings: the latest search started from the Find page (a **Run again** counts),
  except the websites you added by hand, which aren't checked again every night. **Repeat my latest search
  instead**, in the same window, goes back to that. It has no number of leads: it keeps finding leads until 7am,
  or until every place it can reach has been checked, and it starts once a night however often the server
  restarts. Its bar on the Find page shows how much of the night it has used. If the server comes up late in the
  night, it starts then; if another search is still running at 7am, that night's is skipped. The card also
  switches it on or off (it's on), changes the times and shows how the last one went; nightly searches are
  tagged **Nightly** in the list. On Railway, leave Serverless (app sleeping) switched off, or the server may be
  asleep at 1:30am.
- **Polite.** A site that answers "too many requests" is paused (honouring its Retry-After) and asked
  once more; one that keeps refusing is left alone for ten minutes instead of being hammered.
- **Spam Act aware.** Sites that say they don't want unsolicited email are always skipped (this can't be
  switched off).
- Leads page: search, quick views (ready to contact, contacted, replied), filters (sector, type, the kind
  of email: a person, marketing / PR, general inbox, sales / wholesale, customer care, other or none; tier,
  Sydney check, why now, tag), your own tags (bulk add or remove), **Email selected** (opens Outreach with
  those leads picked), CSV import and export (text that would start a spreadsheet formula, such as `=`, `+`
  or `@`, gets an apostrophe in front, so text from a website can't run as a formula; phone numbers stay as they
  are), a detail panel with the Sydney evidence and the why-now signs,
  a personal line per lead, and a one-off plain-text email. The one-off keeps to the same sending hours and
  limits as everything else: when it can't go straight away (outside sending hours, a day off, today's,
  this hour's or the company's limit used up), it waits in the queue and goes first at the next chance.
- **CSV import that fills in what you have.** Apollo exports work as they are, recognised by their columns:
  each person's name, job title, verified email and LinkedIn, and the company's phone, address, LinkedIn,
  Facebook and industry (matched to a sector where it clearly fits) go into the right fields, tagged `apollo`.
  Other files are matched by column name (company, email, website, first_name, suburb, vertical, instagram,
  notes and common variants). A row for a business that's already a lead (the same website, or the same
  company email domain, .com and .com.au alike) adds its new people and details to that lead instead of
  being skipped; notes, personal lines, statuses and details already there are never overwritten. A lead
  that hasn't been emailed yet moves from a general inbox (hello@, info@) to the named person; one that has
  keeps its address. Only addresses the file marks verified are emailed (an `email_status` column saying
  verified, valid or deliverable; a file without one marks none, and Apollo's "likely to engage" isn't a
  check): the rest are saved on the lead, to pick by hand. Addresses that bounced, opted out or are no-reply
  are left out, rows outside Sydney are skipped, and importing the same file again changes nothing. The dialog
  then lists what happened. Each row's person also goes on the lead's **People** list, with the file's own
  verdict on their address.
- **The people at each lead.** Each lead's panel has a **People** list: name, job title, LinkedIn page and work
  email, each with where it came from. It fills from three places only: the brand's own website (every search
  keeps everyone the site names, with the LinkedIn links on its own pages), CSV imports (Apollo's columns), and
  Hunter when it's switched on (see [Data sources](#data-sources)). LinkedIn, Instagram and Facebook pages are
  never fetched: a LinkedIn link is only ever read from the brand's own site, a file you import, or Hunter.
  - **Find people** in a lead's panel, or on the leads you've selected on the Leads page, reads the brand's
    homepage and its team, about, contact and press pages again, then asks Hunter who works there (when it's on).
    The Find page's **Also find people** switch does the same for each new lead once the search is over.
  - Hunter only suggests. An address becomes one the app emails only when the crawler finds it on a public page
    of the brand's own site (with no "don't contact us" note) and Hunter's verifier says it's valid. Then, on a
    lead that's never been emailed, booked or marked "don't contact", whose address is empty or a shared inbox
    (hello@, info@, press@), emails move to that person; the shared inbox stays on the list. A lead that's been
    emailed keeps its address, and an address Hunter only saw on LinkedIn or another site is never emailed.
  - It runs on the server, one lead at a time: it waits while a search runs, the business directory downloads or
    memory is tight, and carries on after a restart without paying for a Hunter request twice. Asking again
    within 30 days reuses Hunter's earlier answer, and a check from the last 90 days is used as it is.
  - The Leads page's **People** filter shows leads with someone named, a verified address, a LinkedIn page, no one
    yet, or being looked into now, and the export adds the person's name, title, LinkedIn, email, check, the
    page it was seen on and its source.

### Outreach: sends email that reads like a person wrote it

The **Outreach** tab is laid out like RawLeads' and has five parts.

- **Send Emails.** Pick a template (or write one), set the subject, and choose **Plain Text** (the default)
  or **Builder**. Recipients lists your leads that are ready to email (or all leads with an email), with
  search, source and sector filters. Leads that can't be emailed right now (opted out, bouncing, already
  replied, already queued, or their site asks for no cold email) are greyed out with the reason. A live
  preview shows the email exactly as each selected lead will get it (‹ › steps through them), with the
  inbox check and a **Send test** to any address below it. **Send to N leads** queues the emails. Nothing
  is blasted: the paced sender works through the queue inside Sydney sending hours, and the result says
  when it should be done.
  - **Follow-up** (optional, off by default): one plain-text reply in the same thread, 1 to 30 days later.
    It's skipped if they reply, opt out or bounce, and it waits until the inbox has been checked.
  - **Files** (optional): attach PDFs and pictures (JPEG, PNG, GIF or WebP) to the first email, up to 5 files and
    10 MB in all. Drop them on the email or pick them from the file library; the preview shows them under the email
    the way Gmail does. The follow-up goes without them. Files from someone new are how most phishing arrives, so
    Gmail and company filters look hard at a cold email that carries one: the inbox check says so, careful mode holds
    first emails with files, and a link to the work on humanstudios.co often does better.
- **Cadences.** Sequences like Salesloft's: emails sent by the paced sender, and tasks you do yourself (a call, a
  LinkedIn or Instagram message, or anything else) on set days. Start from one of the three Human Studios sequences or
  from scratch, add steps, set the days between them, and move or remove them. Later emails reply in the same Gmail
  thread, or start a new one with their own subject. Each person moves through on their own clock and stops as soon
  as they reply, opt out or bounce. Changes to a running cadence apply to everyone in it from their next step.
  - **A/B tests.** Up to four versions (A to D) of any email. Each person gets one, split evenly between the versions
    switched on. **Results** counts, for each step and version, the emails sent, the replies, the "no thanks" (not
    interested, unsubscribe or a spam report) and the bounces, each credited to the last email the person got before
    it. Once every version has 30 emails sent, it names the version ahead and how sure that is (a two-proportion test).
    **Pick** keeps one version and switches the others off. Opens and clicks aren't tracked (see
    [Deliberate differences](#deliberate-differences-from-the-reference)), so replies decide a test. Each version
    carries its own files, so a test can try the deck attached against a link to the work.
  - **Tasks due today** lists the calls and messages due, with the lead's phone, Instagram and LinkedIn links from
    their website. **Done** (with a note, if you like) or **Skip** moves the person on to the next step.
  - **People** shows everyone in the cadence, where they're up to and what's next. Add people from the cadence, or
    select leads on the Leads page and press **Add to cadence**. A cadence starts as a draft and does nothing until
    you press **Start**. It can be paused, ended (everyone in it stops) or copied.
  - Emails from a cadence follow every rule below: Sydney hours, warm-up and caps, careful mode (which sends only first
    emails with the lead's own personal line, from the versions that use it and carry no files), the opt-out line and
    the reputation brakes.
- **Templates.** Save, edit and reuse plain-text or Builder emails, with their files. Three plain-text starters are
  included: luxury & lifestyle brands, concept stores & stockists, and government & cultural institutions.
  - **Files** lists the file library: every PDF and picture added, how much of its 100 MB it uses, and where each is
    attached. Open, download or rename one (the name it goes out under), or delete it. A file can't be deleted while a
    cadence that hasn't ended, or emails still to send, carry it; a template just loses it, and emails already sent
    keep a note of the files they went with.
- **History.** One row per recipient: queued, sent, follow-up due, replied, bounced, opted out, problems
  or cancelled, with a paperclip on emails that carry files. A queue strip shows what's waiting, today's count and the expected finish, with
  **Pause sending**, **Resume sending** and **Cancel queued** (which leaves cadences alone: pause or end those in
  Cadences). Single sends can be cancelled, and a pending follow-up can be stopped.
- **Each person's progress.** Click a row in History, a person in a cadence, or a send on a lead's panel to see
  every email they got (the exact words, which A/B version and the files it carried), their replies, the tasks done (with your notes) and
  what happens next, with **Pause**, **Skip**, **Mark done** and **Remove**.
- **Settings.** The email setup (see [Connect Gmail](#connect-gmail-hellohumanstudiosco)), with a live
  SPF, DKIM and DMARC check for humanstudios.co.

How it sends:

- **Plain text is the default.** It's a single `text/plain` part, exactly like an email typed in
  Gmail: no HTML, no images, no tracking pixel and no link tracking.
- **Builder** is RawLeads' block editor (text, button, image, divider, spacer, with card and colour
  controls). It sends a designed HTML email *with* a plain-text part. Designed email is more likely to
  land in **Promotions**, and the editor says so. Images are links to https files (nothing is uploaded or
  tracked), and every piece of lead data is escaped before it goes into the HTML.
- **Files are attachments, never part of the email's body.** An email with files is `multipart/mixed`: the same
  plain-text part (or Builder's parts), then each file as an attachment; an email without them stays a single
  `text/plain` part. Only PDFs and pictures (JPEG, PNG, GIF, WebP) can go, judged by what's in the file rather than
  its name. Word, PowerPoint, Keynote and Pages files, zips, programs, SVGs, web pages, TIFFs and iPhone HEIC photos
  are turned away with what to save them as instead, and so are PDFs with scripts, launch actions, files inside them
  or a password (filters treat all of these as threats). A file goes out under a clean name that ends in what it
  really is ("deck.exe.pdf" goes as "deck.pdf"). Files are kept in the database, not on the server's disk (a deploy
  starts that empty): up to 10 MB each, and 100 MB in all. Through the Gmail API, an email over 3 MB goes to Gmail's
  upload address as the email itself (Gmail takes up to 35 MB that way); like every send, it's never retried blind.
- **Sent from hello@humanstudios.co through Google's own servers** (SMTP with an app password, or the
  Gmail API), so emails are signed with your domain's DKIM key, sit in your Sent folder, and replies
  arrive in your normal inbox.
- **Follow-ups are real replies** in the same Gmail thread ("Re: your first subject", with
  In-Reply-To/References set to the real Message-ID), quoting the earlier email the way Gmail does.
- **Replies are handled automatically.** The inbox is checked every 3 minutes. A reply stops that lead's
  follow-up, "not interested" stops it, "unsubscribe" suppresses the address, bounces suppress it, and
  out-of-office replies push the follow-up back a few days. Mail that isn't from one of your leads, or on
  one of your threads, is skipped and never stored. Over IMAP the inbox is opened read-only, so nothing
  is marked read, moved or deleted.
- Merge tags with fallbacks (`{{first_name|there}}`, `{{business}}`, `{{location}}`, `{{industry}}`,
  `{{website}}`, `{{ig_handle}}`, `{{personal_line}}`, `{{sender_first_name}}` …), filled per lead from
  what the finder learned.
- **The signature** (Settings → Sender & signature) goes straight under the closing "Best,", so it starts with
  your name: name, TEL., EMAIL. and WEB. lines, then "human studios". It's plain text: email apps turn the
  written-out email and web addresses into links by themselves (phones make the number tap-to-call), and
  there are no fonts, pictures or hidden links to push an email into Promotions. Your name and mobile number
  live in Settings, not in this public repository.
- **The booking link** (Settings → Sender & signature) goes in every email as a plain line above "Best,":
  `Book a call: https://www.humanstudios.co/pages/book-a-call`. Email apps turn it into a link, so it's one tap
  on a phone. It starts as the cal.com calendar, and moves to the booking page on humanstudios.co by itself the first
  time Google Calendar works for it (connected and checked in Settings → Booking), so no email links to a booking page
  that can't take bookings yet. That happens once, and a link you chose yourself stays. It's a line rather than a designed button on purpose: a button needs HTML, and HTML is what moves cold
  email into Promotions. Follow-ups carry it just above the signature. Only the opt-in Builder (and the designed
  format) show it as a flat button, with the same line in their plain-text part. It's always the full link, never
  shortened and without tracking parameters (Settings refuses a shortener and strips `utm_` tags), and it's added
  once: an email that already links to the booking page keeps its own wording. A switch leaves it out of first
  emails, since a first cold email with fewer links reads more like a personal note, and careful mode does that by
  itself. Change the link or the words before it in Settings, or empty the link to drop the line.

### Booking calls: the scheduler on humanstudios.co

- The booking page (humanstudios.co/pages/book-a-call) runs this app's own scheduler, drawn in the site's look: a
  month calendar, the free times, and a short form (name, email, company, website, a note, and a video or phone
  call). No booking service's name, logo or link appears on it. The page loads one small script from this app
  (`/book/widget.js`); the app also serves its own copy of the page at `/book`.
- The times are there as soon as the page is: the app keeps them ready (it reads the calendar every minute, so a
  visitor never waits for Google), and the page asks for them while the script loads. Until they arrive, the
  calendar's frame shows, never a "loading" line. A booking always checks the calendar afresh first.
- Every weekday (Monday to Friday, Sydney time) can be picked, up to the end of the month a year ahead, except dates
  that have passed, NSW public holidays and dates with no time left. Saturdays and Sundays are closed. A date is only
  full when every one of its times is booked or busy in Google Calendar; today's times that haven't started can be
  booked. The times on a date are the hours in Settings → Booking, minus anything busy in the connected calendar (and
  any other calendars you list) and the gap kept around meetings. To keep a day free, put an event marked Busy on it
  in Google Calendar. Visitors see times in their own time zone, with Sydney time one click away.
- A booking goes straight into the calendar with a Google Meet link (or their phone number), and Google sends the
  invitation. People get a private link to move or cancel the call, and the invitation carries it too.
- The invitation goes to whatever address is typed in, so it never carries links or email addresses from the form
  (they show as "[link removed]"), nor the website, and only the first 280 characters of a note. Admin shows
  everything they typed.
- It works from the keyboard: the month's days are one stop for the Tab key, the arrow keys move between free days,
  and choosing a day moves to its first time. Fields that need fixing are marked for screen readers.
- If Google's answer to a booking gets lost on the way back, the booking finds the call by its id rather than
  adding it twice, so there's one event and one invitation. A call Google adds after the page has said it didn't go
  through is taken off again at the next calendar check (Google tells the person).
- The page takes at most 10 bookings in any 24 hours. Past that it asks people to email hello@humanstudios.co, and
  Admin and Settings → Booking say it has stopped and when it takes bookings again: check the latest calls for fakes.
- Each booking is matched to its lead by email address, or by website domain: the lead shows as **Booked a call**,
  emails still queued for them stop (as a reply would stop them), and new campaigns skip them.
- Every ten minutes the app checks the calendar for calls deleted or moved there, or declined by the guest.
- Only humanstudios.co, the shop's own Shopify address (where its theme editor shows the page) and the app itself
  can use the booking API: not other Shopify stores, nor Shopify's shareable preview links. It's rate-limited
  (each visitor can try to book 6 times an hour), has a hidden field that catches bots, and only takes email
  addresses whose domain receives email. Booking tries, like wrong passwords at the sign-in (8 per 10 minutes),
  are counted in the database, so a restart or a deploy doesn't start the count again.

### Admin: from lead to booked call

`/admin` puts it all in one place: leads found, people emailed, replies and calls booked (all time, and week by week
for 12 weeks), the path from a lead to a call, upcoming, held and cancelled calls (cancel one from here), what
happened lately, and every lead with where they're up to. **What works** compares replies and booked calls per
100 leads emailed by sector, kind of email, source, lead type, why-now sign, first line (suggested, written
by hand or none), where the address came from (the brand's own website, Hunter then seen on their site, an
imported list, or typed by hand) and whether an email carried a file, for all time or the last 90 days. Each split also counts bounces per 100 (a
hard bounce, or two soft ones in a month), so a source that brings bad addresses shows. Groups with fewer than
20 emailed are greyed, as too few to compare yet. Opens aren't counted: the hidden image that counts opens is
one of the things that sends cold email to Promotions or spam, so replies and booked calls are the signals.

### The dashboard

- A flat panel in the style of humanstudios.co: black, white and grey, square corners, thin lines and no shadows,
  set in Helvetica (Arial on computers without it). The navigation is a row of plain words: **Overview, Find, Leads,
  Outreach, Reputation, Admin** and Settings (⚙), with the current page underlined. A dot shows above Find while a search is
  running, and a gold dot above Reputation while careful mode is on. There's a live console while leads are
  being found, and 14-day sparklines on the overview. Dark is the default; switch to the light panel, or
  turn the fades and slides off, in the top bar or Settings → Display.
- No font files are bundled: Helvetica and Arial come with the computer.

### Reputation: Google's spam rate, with brakes before 0.1%

Google wants the share of your email that Gmail users report as spam kept under 0.1%, and never at 0.3%. The
**Reputation** page tracks it and slows or stops sending before it gets there.

- **The chart:** Google Postmaster Tools' spam rate for humanstudios.co over the last 90 days, read every 6 hours, with
  dashed lines at 0.05% (careful mode), 0.08% (sending pauses), 0.1% (Google's limit) and, once the numbers come
  near it, 0.3%. The emails sent each day run underneath. Hover or use the arrow keys to read a day, or switch to
  the table. Google leaves out days with too little Gmail traffic, so blank days are normal at low volume, and its
  numbers arrive a day or two late.
- **Early warning from replies:** replies like "this is spam" or "how did you get my email?" are recognised, listed on
  the page and never emailed again. People who feel that way also press "Report spam", so these show up days before
  Google's numbers do. If one wasn't really a complaint, **Not a complaint** puts it back.
- **Google's checklist:** Postmaster Tools' own verdict on SPF, DKIM, DMARC, formatting, encryption, the spam rate and
  unsubscribing.
- **The pop-up:** when the spam rate reaches 0.05%, a reply calls an email spam, or opt-outs jump, a warning pops up on
  any page saying what happened and what the app is doing about it. Dismissing it hides that warning until something
  new happens (a new day from Google, a higher level, another complaint).

**The brakes**

| Sign | Careful mode | Sending pauses |
|---|---|---|
| Google's spam rate | 0.05% on any day in Google's last week | 0.08% on the newest day |
| Replies calling the email spam (last 7 days) | 1 | 2 |
| Opt-outs, "not interested" and complaint replies (last 7 days, after 20+ emails) | half the pause level (2.5%) | 5% (Settings → Sending) |

While careful mode is on, the day's limit is halved, follow-ups wait, and first emails only go to leads that have
their own personal line (when the first email uses `{{personal_line}}`), without files and without the booking link. It lifts by itself once the signs are more
than a week old. A pause waits for you to press Resume. The Overview, Outreach → History and Settings say which brake
is on and why.

---

### Alerts: an email when something needs you

The app emails you when a search fails, sending pauses itself, careful mode starts, or the booking page loses
Google Calendar (`backend/src/alerts.js`). Alerts are plain text from the connected mailbox to hello@ itself, or
to another address you give in Settings → Alerts, which also has **Send a test alert** and the last 25 alerts
(including any held back or that couldn't go). They go only to you, never to a lead, so they don't go through
the paced sender or count towards its limits. At most one of each kind goes every 12 hours, and 6 a day in all,
and each is recorded before it's sent, so a lost answer never sends it twice. Alerts need the mailbox: while it's
disconnected they're listed in Settings → Alerts but can't be emailed.

A stopped app can't send its own alerts, so GitHub checks it from outside (`.github/workflows/uptime.yml`): every
15 minutes it asks the live app's `/healthz`. After three failed tries a minute apart, it opens an issue called
**The app is down**, which GitHub emails to whoever watches the repository, and closes it once the app answers
again. A repository variable named `APP_URL` (Settings → Secrets and variables → Actions → Variables) changes the
address it checks. Scheduled checks run from the default branch only, and GitHub pauses them in a public
repository after 60 days without a commit; a free service such as UptimeRobot does the same job without that
limit.

## How it keeps emails out of spam (and out of Promotions)

Nobody can guarantee inbox placement: Gmail decides per recipient, mostly from how people react to your
mail. What this app does is remove every avoidable risk and enforce the habits that keep a domain's
reputation clean.

**Authentication** (the biggest single factor)
- Checks humanstudios.co's **SPF, DKIM and DMARC** in Outreach → Settings, and tells you exactly
  which DNS record to add if something's missing.
- Sends through Google's own servers as your Workspace mailbox, so SPF and DKIM align with your domain.
- **Sending waits for SPF and DKIM.** The sender checks humanstudios.co's DNS before it sends (every 6 hours,
  and every 15 minutes while it's waiting). If SPF or DKIM is missing, emails stay queued, the dashboard says
  **On hold** and Outreach → Settings shows the record to add. Sending starts again by itself once both pass.
  A server that can't look up DNS at all never holds. DKIM is looked up under Google's default selector
  (`google`); if you chose another one in Google Admin, enter it in Outreach → Settings.

**Format and content**
- Plain text, one part, no tracking, `quoted-printable` or 7-bit encoding, no `X-Mailer` or bulk headers.
  Builder emails are opt-in and always carry a plain-text part alongside the HTML.
- An **inbox readiness check** on every email. These **block** sending: unfilled merge tags, leftover
  placeholders like `[Name]`, link shorteners, and a fake "Re:" on a first email. These **lower the score**:
  marketing phrases ("free", "act now", "% off"…), exclamation marks in the subject, ALL CAPS (in what you write,
  not your signature's lettering), more than two links, utm tracking, very long emails, images and HTML (Builder
  emails). Links are counted the way spam filters see them, the booking link and the signature's included; two
  in a first email get a note. It also warns about files on a first email, files over 5 MB in all, and an email
  that mentions an attachment without one.
- Subjects are kept in plain ASCII punctuation, like a typed email.
- **Every email names Human Studios** (in the email or its signature), as the Spam Act requires. Sending is
  blocked if it doesn't.
- **Reply-To stays on humanstudios.co:** a Reply-To on another domain looks like spoofing to spam filters, so
  only an @humanstudios.co address (or none) is accepted.
- **Near-identical emails:** when 10 or more of a send (and at least half of it) would get the same wording,
  because the email has no `{{personal_line}}` or those leads have none, the Send page warns before you queue
  them. Lots of identical emails from one address look like bulk mail.

**Sending behaviour**
- **Sydney business hours only** (default Mon–Fri, 8:30am–5pm), one email at a time.
- **Warm-up:** 10 emails on day one, plus 3 per sending day, up to 40 a day (all adjustable, but never more
  than 100 a day). Gmail itself allows about 2,000 a day for Workspace. This app stays far below that on
  purpose. After 2 weeks or more without sending, the warm-up starts again from day one.
- **No sudden jumps:** a day never sends more than about 20% above the busiest day of the last 2 weeks (or
  that day plus the warm-up step, if that's more), so raising the daily limit takes effect gradually.
- **Days off:** nothing goes out on NSW public holidays or over the Christmas break (22 December to 5 January
  by default). Both can be changed in Settings → Sending.
- **Natural spacing:** emails are spread evenly over the day with random gaps (75 s – 15 min), capped
  at 12 an hour and 2 a day to any one company.
- **Follow-ups** go out on the next sending day at a random time within hours.

**List hygiene**
- Every address's domain is checked for working mail servers (MX) before the first email.
- Unsubscribes, bounces, "not interested" replies and your do-not-contact list are re-checked
  **right before every send**.
- A lead can't be queued twice, and anyone who has replied is never auto-emailed again. The same goes for an
  email address two leads share (brands of one group, say): while one lead with it is queued, has been emailed
  in the last 30 days, replied or booked a call, the other isn't emailed, and the sender checks the address
  again right before a first email goes.
- **Never the same email twice by accident.** If Gmail (or the mail server) takes an email but its answer
  never arrives, or the server stops mid-send, the app doesn't send it again blind: the next try looks in
  Sent first and, if it went, records it instead. With an app password this needs Sent Mail shown in IMAP
  (Gmail's default).
- **Soft bounces** ("mailbox full", "not accepting mail"): the first one pushes that person's follow-up back
  4 days; a second within a month stops emailing the address for good.
- **Auto-pause:** sending stops, with the reason on the dashboard, if:
  - bounces reach 3% of the emails sent in the last 7 days (after 20+ emails);
  - opt-outs, "not interested" replies and replies calling the email spam reach 5% of them (at least 3);
  - Google Postmaster Tools says 0.08% or more of a day's email to Gmail users was reported as spam;
  - a second reply calls the email spam or asks how you got the address;
  - humanstudios.co appears on the Spamhaus domain blocklist (checked once a day while there's something to
    send; see `SPAMHAUS_DQS_KEY` below);
  - the connection to Gmail breaks (for example, the app password was revoked).

  After you resume, the counting starts again from that moment. Both rates can be changed in Settings →
  Sending. If Gmail's own daily limit is ever hit, sending waits until the next day instead of failing.

**Unsubscribing** (also required by Australia's Spam Act)
- Every email ends with an opt-out line ("just reply 'unsubscribe'"). It can be reworded but not turned off.
- **`List-Unsubscribe` + `List-Unsubscribe-Post` headers (RFC 8058)** give Gmail's own "Unsubscribe"
  button, so people unsubscribe instead of pressing "Report spam". They're always on. The links use
  `PUBLIC_BASE_URL` (https), or on Railway the address Railway gives the service when that's empty.

**Your part.** Write to the right person, keep emails short and specific to them, and stop when they ask.
Keep spam complaints under 0.1% (the Reputation page tracks it once Google Postmaster Tools is connected, below).
Never let them reach 0.3%. Test with a personal Gmail account. A test to yourself in the same Workspace
doesn't show which tab or folder real recipients will see.

### Australian Spam Act 2003, built in

- **Consent:** cold email relies on *inferred consent*: the address is conspicuously published by the
  business and the email relates to its role. The finder prefers marketing and general inboxes, and always
  skips sites that say they don't want unsolicited email.
- **Identify:** emails come from hello@humanstudios.co and carry your signature (Settings → Sender & signature). Every
  email has to name Human Studios; sending is blocked if it doesn't.
- **Unsubscribe:** a working opt-out in every email, honoured immediately and permanently (the law allows
  5 working days).

This is a summary, not legal advice. ACMA's guidance is at
[acma.gov.au/avoid-sending-spam](https://www.acma.gov.au/avoid-sending-spam).

---

## Deploy on Railway (one service)

The dashboard, the API, the scraper queue, the sender and the inbox sync all run in one service. It's built
from the `Dockerfile` in this repo, and `railway.json` already selects it.

1. **Create the project.** In Railway: **New Project → Deploy from GitHub repo** → choose this repo.
   Railway redeploys by itself whenever the branch it deploys changes. This project's service deploys
   `claude/sleepy-cori-ymo29z` (the repository's default branch), and every release moves that branch to `main`
   (`DEPLOY_BRANCH` in [`.github/workflows/ci.yml`](.github/workflows/ci.yml)), so the live site follows `main`.
   You can check the branch under the service's **Settings → Source**.
2. **Add Postgres.** In the project: **+ New → Database → PostgreSQL**.
3. **Set variables** on the app service (**Variables** tab). See [`.env.example`](.env.example):

   | Variable | Value |
   |---|---|
   | `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` (the private network; not `DATABASE_PUBLIC_URL`) |
   | `AUTH_USER` | your login name, e.g. `admin` |
   | `AUTH_PASSWORD` | a strong password (10+ characters) |
   | `SESSION_SECRET` | output of `openssl rand -hex 32` |
   | `ENCRYPTION_KEY` | a *different* `openssl rand -hex 32` |
   | `PUBLIC_BASE_URL` | your app's https address (step 4), no trailing slash |
   | `SENDER_EMAIL` | `hello@humanstudios.co` (the default) |
   | `GOOGLE_MAPS_API_KEY`, `SERPAPI_KEY`, `BRAVE_SEARCH_API_KEY` | optional, see [Data sources](#data-sources) |

   In production the app refuses to start if `SESSION_SECRET`, `ENCRYPTION_KEY` or a 10+ character
   `AUTH_PASSWORD` is missing, and the deploy log says which one.

   Each computer or phone stays signed in for 30 days. **Settings → Display & sign-in → Sign out everywhere**
   ends every sign-in at once, and so does a new `AUTH_PASSWORD`; `SESSION_SECRET` never needs changing for it.
4. **Give it an address.** **Settings → Networking → Generate Domain** (`…up.railway.app`), or better, add a
   **custom domain** such as `outreach.humanstudios.co` (Railway shows the CNAME record to add). Unsubscribe
   links on your own domain look more trustworthy. Put the final https address in `PUBLIC_BASE_URL` and redeploy.
5. **Sign in** at that address and open **Outreach → Settings** to connect Gmail (next section). On Railway's
   Free, Trial or Hobby plan, use **Sign in with Google**: Railway blocks outgoing email ports (SMTP) below its
   Pro plan, so an app password can't send from there.

Keep **one replica**: the sender takes a database lock so two copies can't double-send, but there's no
benefit to running more. On start the container runs `node src/migrate.js` (creates or updates the tables)
and then the app. `/healthz` is the health check. `railway.json` gives a stopping server 30 seconds
(`drainingSeconds`) to hand its search over and finish an email it's sending.

### How changes go live

Every change deploys itself. Nothing needs merging or redeploying by hand.

1. Claude Code pushes changes to a `claude/…` branch.
2. GitHub Actions runs the full test suite and builds the dashboard ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)).
3. If everything passes, `main` moves to that commit automatically, and so does the branch Railway deploys. If
   anything fails, `main` stays as it is, and the live site keeps running the previous version.
4. Railway sees the change and redeploys. A new version only takes over once its health check passes,
   so a version that fails to start never replaces the running one. A search running at the time carries on
   in the new version.

Edits made directly on `main` (for example on github.com) reach the live site with the next release, when
Railway's branch moves to `main` again. The tests still run on them.

---

## Connect Gmail (hello@humanstudios.co)

The same walkthrough is built into the app under **Outreach → Settings**. There are two ways to connect:

- **Gmail with an app password** (the RawLeads way). About two minutes, no Google Cloud project.
  The app sends through `smtp.gmail.com` and reads replies through `imap.gmail.com`. It needs a host that
  allows outgoing email ports (SMTP 587).
- **Sign in with Google (Gmail API).** About 10 minutes, once. Everything goes over HTTPS, so it works on any
  host. Use it when app passwords are switched off for the Workspace, or when the host blocks email ports.

> **On Railway's Free, Trial or Hobby plan, use Sign in with Google.** Railway blocks outgoing email ports
> (SMTP) below its Pro plan, so an app password can't send from there, however correct it is: the check just
> times out. Outreach → Settings checks for this when it opens, says so, and recommends Sign in with Google.
> If a connection test can't reach `smtp.gmail.com`, it says that instead of blaming the password, and uses
> the IMAP check to tell you whether the password itself is right. Railway's Pro plan allows email ports.

Either way, the app only connects as hello@humanstudios.co. Any other address is refused.

### 1. Check SPF, DKIM and DMARC for humanstudios.co

The app checks these live in Outreach → Settings. What it looks for:

| Record | Where | Value |
|---|---|---|
| SPF | TXT on `humanstudios.co` | `v=spf1 include:_spf.google.com ~all` (one SPF record only; merge if you have others) |
| DKIM | TXT on `google._domainkey.humanstudios.co` | Generate it in **[Google Admin](https://admin.google.com) → Apps → Google Workspace → Gmail → Authenticate email** (2048-bit), add the TXT record at your DNS host, then click **Start authentication** |
| DMARC | TXT on `_dmarc.humanstudios.co` | `v=DMARC1; p=none; rua=mailto:hello@humanstudios.co; adkim=r; aspf=r` (move to `p=quarantine` once SPF and DKIM pass) |

Without DKIM, Gmail signs your mail as `gappssmtp.com` and your domain builds no reputation. Fix this first.

### 2a. Connect with an app password (hosts that allow email ports)

1. Sign in to Google as **hello@humanstudios.co** and open
   [myaccount.google.com → Security](https://myaccount.google.com/security).
2. Under **How you sign in to Google**, make sure **2-Step Verification** is on (app passwords need it).
3. Open [App passwords](https://myaccount.google.com/apppasswords) (or search for "App passwords" in the
   search bar).
4. Name it *Human Studios Outreach* and click **Create**.
5. Copy the 16-character password, paste it into **App password** in Outreach → Settings, and click
   **Save Settings**.

The settings are already filled in for Gmail: `smtp.gmail.com`, port 587 (STARTTLS), your address, and
IMAP at `imap.gmail.com:993`. Before saving, the app signs in to both. A password that can't send is never
saved; if only IMAP fails, it saves and warns that replies can't be read yet. The app password is stored
encrypted (with `ENCRYPTION_KEY`). **Test Connection** checks the details without sending anything.

*Test says this server can't connect to Gmail's sending server?* The host is blocking email ports (Railway
does below Pro). Nothing is wrong with the password; use **Sign in with Google** instead (2b).
*No "App passwords" option?* A Workspace admin needs to allow 2-Step Verification
([Admin console → Security → 2-Step Verification](https://admin.google.com/ac/security/2sv)), or use
**Sign in with Google** instead (2b).
*Test says replies can't be read?* Turn IMAP on in
[Admin console → Apps → Gmail → End user access](https://admin.google.com/ac/apps/gmail/enduseraccess).

To disconnect, click **Disconnect** in Outreach → Settings (the password is deleted from the app), and
revoke the app password at [myaccount.google.com/apppasswords](https://myaccount.google.com/apppasswords).

### 2b. Or: Sign in with Google (Gmail API)

Choose **Gmail — sign in with Google** in the provider list. Because humanstudios.co is on **Google
Workspace**, the app is registered as an **Internal** Google app. Only accounts on your domain can use it,
and Google doesn't need to review or verify it, even with Gmail access.

1. **Create a Google Cloud project.** Open [Google Cloud → New project](https://console.cloud.google.com/projectcreate)
   signed in as **hello@humanstudios.co**. Name it *Human Studios Outreach*, and under **Organisation / Location**
   choose **humanstudios.co**. This is what makes "Internal" available in step 3. No billing account is needed
   for the Gmail API.
2. **Turn on the Gmail API.** [APIs & Services → Gmail API](https://console.cloud.google.com/apis/library/gmail.googleapis.com) → **Enable**.
3. **Set up the consent screen as "Internal".** Open [Google Auth Platform](https://console.cloud.google.com/auth/overview)
   → **Get started** (older consoles call it "OAuth consent screen"):
   - App name *Human Studios Outreach*, support email hello@humanstudios.co
   - **Audience: Internal**
   - Contact email hello@humanstudios.co, agree, **Create**

   *Is "Internal" greyed out?* The project isn't inside the humanstudios.co organisation. Create it again while
   signed in as hello@ and choose humanstudios.co as the location. Don't pick "External": Gmail access would
   then need Google's security review.
4. **Create the OAuth client.** [Google Auth Platform → Clients](https://console.cloud.google.com/auth/clients) → **Create client**:
   - Application type **Web application**, name *Outreach app*
   - **Authorised JavaScript origins:** `https://YOUR-APP-ADDRESS`
   - **Authorised redirect URIs:** `https://YOUR-APP-ADDRESS/api/gmail/oauth/callback`. The app shows the exact
     value with a copy button. It must match character for character.
   - **Create**, then paste the **Client ID** and **Client secret** into the app (stored encrypted). You can also
     set them as the `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` variables.
5. **Connect hello@humanstudios.co.** Click **Connect** in the app, choose hello@humanstudios.co (any other
   account is refused and its access revoked), and allow both permissions:
   - *Send email on your behalf* (`gmail.send`): to send your outreach.
   - *Read your email* (`gmail.readonly`): only to spot replies, bounces and unsubscribe requests from your
     leads. Other mail is ignored and never stored. The app can't delete or change anything in your mailbox.

   *Seeing "Access blocked: this app is blocked by your admin"?* In
   [Google Admin → Security → API controls](https://admin.google.com/ac/owl/list?tab=configuredApps), find
   *Human Studios Outreach* and set it to **Trusted**, then connect again.

To disconnect, use **Disconnect** in the app (the access is revoked at Google), or remove the app at
[myaccount.google.com/permissions](https://myaccount.google.com/permissions). If both are set up, the most
recently connected one is used.

### 3. Send a test

Use **Send test** (Outreach → Send Emails) to a personal Gmail address. Open it → **⋮ → Show original**:
SPF, DKIM and DMARC should all say **PASS**, and a plain-text email should be in **Primary**. For a second
opinion, send a test to the address [mail-tester.com](https://www.mail-tester.com) gives you and aim for
9/10 or better.

### 4. Connect Google Postmaster Tools (recommended)

The Reputation page reads humanstudios.co's spam rate from [Google Postmaster Tools](https://postmaster.google.com).
It only reads: the app can't change anything there.

1. Add humanstudios.co to Postmaster Tools (one TXT record).
2. Set up **Sign in with Google** first (section 2b, steps 2 to 5). Postmaster Tools uses the same OAuth client and the
   same redirect address, so there's nothing to add to the client. You don't have to send through it.
3. In the same Google Cloud project, open **APIs & Services → Library**, find **Gmail Postmaster Tools API** and click
   **Enable**.
4. On the Reputation page, click **Connect Postmaster Tools** and sign in with the Google account that can see the
   domain in Postmaster Tools. If you added the domain with a personal Gmail account, first add
   hello@humanstudios.co as a user of the domain there.

The app reads Google's numbers every 6 hours, or when you click Refresh. Google only reports days with enough email
to Gmail addresses, so the chart can stay empty for a while; an empty chart doesn't mean all is well. The early
warning from replies works from the first email. Google's API doesn't say whether it gives the spam rate as a
fraction or a percentage, so the app works that out from the authentication rates that come with it.

Outreach → Settings also checks the **Spamhaus domain blocklist** and pauses sending if humanstudios.co is ever
listed. Spamhaus refuses lookups that come through big public DNS providers, which cloud hosts often use; the
check then says it couldn't check (it never reads that as a listing). A
[Spamhaus Data Query Service](https://www.spamhaus.com/data-access/free-data-query-service/) key in the
`SPAMHAUS_DQS_KEY` variable makes it work from any server. Spamhaus gives these keys free to non-commercial
and some small, low-volume users; its terms decide who qualifies. Without one, look humanstudios.co up at
[check.spamhaus.org](https://check.spamhaus.org) now and then.

### 5. Connect Google Calendar (for the booking page)

1. Set up **Sign in with Google** first (section 2b, steps 2 to 5). The calendar uses the same OAuth client and the
   same redirect address. You don't have to send through it.
2. In the same Google Cloud project, open **APIs & Services → Library**, find **Google Calendar API** and click
   **Enable**.
3. In Settings → Booking, click **Connect Google Calendar** and sign in with the humanstudios.co account whose
   calendar takes the calls. Google asks for two permissions: to see when you're busy, and to add and change the
   events the app makes.
4. Set the days and hours people can book, how long a call is and how you'd like to meet, and save.
5. The booking page on humanstudios.co loads the scheduler with the two lines under **On your website** in
   Settings → Booking. Set `PUBLIC_BASE_URL` first, so those lines use this app's public address.

Until the calendar is connected the booking page shows no times and asks people to email hello@humanstudios.co.

---

## Data sources

Free sources work with no setup, led by the Sydney business directory. Each search key adds another source.

| Source | Key | Notes |
|---|---|---|
| **Sydney business directory** | none | Every Greater Sydney place with a website in Overture Maps' open places data, filtered to these sectors (fashion boutiques, leather goods and eyewear stores, jewellers, cosmetics and fragrance stores, homewares, furniture and lighting showrooms, commercial galleries and auction houses, wineries, distilleries, wine bars and wine merchants, hotels and resorts, golf, tennis, yacht and racing clubs, marinas and yacht brokers, prestige car dealers, outdoor and surf stores, audio and camera stores, museums, councils and more): about 18,000 websites. Downloaded when the server starts or on the first search (about a minute, ~60 MB), and refreshed when Overture publishes a new monthly release, only while no search is running (the download briefly needs about 250 MB, a lot on Railway's Trial plan). When an update changes which places count for which sector, it's rebuilt once on its own after the update, and the old one is used until then. Settings → Data sources shows its size and has a **Refresh now** button |
| Curated Sydney list | none | Hand-picked Sydney brands, stockists and cultural institutions. Each one is still verified by reading its site |
| Sydney editorial | none | Brand round-ups from Sydney fashion, beauty and lifestyle publications |
| OpenStreetMap | none | Shops and venues with a website inside Greater Sydney |
| DuckDuckGo | none | Free web search fallback. Often rate-limited, so treat it as a bonus |
| **Google Places** | `GOOGLE_MAPS_API_KEY` | Best for stores, showrooms and institutions. In the same Google Cloud project, enable **Places API (New)**, create an API key (**APIs & Services → Credentials**) and restrict it to Places API (New). Needs billing on the project; Google includes a monthly free allowance. |
| **SerpAPI** | `SERPAPI_KEY` | Google Maps and Google web results. [serpapi.com](https://serpapi.com) |
| **Brave Search** | `BRAVE_SEARCH_API_KEY` | Independent web index, good for indie labels. [api-dashboard.search.brave.com](https://api-dashboard.search.brave.com) |
| Website changes | none | Not a lead source: reads each saved lead's own website again about once a month for what's new (see [What's changed since we last looked](#finds-sydney-leads)). Settings → Data sources → **Website changes** |
| Trade press | none | Not a lead source: free news feeds from marketing, media and retail titles, read every 6 hours for job moves at saved leads. Headlines and summaries only. Settings → Data sources → **Trade press** edits the feeds; check each title's terms |
| **Hunter** | `HUNTER_API_KEY` | Not a lead source: finds the people at a lead's business (Domain Search) and checks their addresses (Email Verifier) for **Find people**. Off until switched on in Settings → Data sources. Create a key at [hunter.io](https://hunter.io) (API → API key); check its pricing page for what your plan includes. |

Business directory data © Overture Maps Foundation and contributors, under CDLA-Permissive-2.0, Apache-2.0 and
CC0 ([overturemaps.org](https://overturemaps.org)). Only names, websites, categories and locations are kept from
it, in the app's own database; contact details always come from each brand's own website. The data isn't stored
in this repository.

Keys are read from the server's environment, so they never pass through the browser. Settings → Data sources
shows which are active. Google Places and Brave Search cost money past their free amounts, so each has a limit
of requests a month (1,000 each to start, about their free amounts; months in Pacific time, as Google bills).
Once a limit is used up, searches carry on without that source and say so in the search log; Settings → Data
sources shows this month's use, and 0 switches a source off. Hunter has two limits of its own, for its searches and
its address checks (25 and 50 a month to start, meant to match its free plan: check hunter.io's pricing page); once one
is used up, Find people carries on with the brand's own website and the lead's panel says why. You can also add domains you never want to contact (existing clients, competitors),
and choose whether to follow robots.txt (off by default; when on, it reads fewer pages and finds slightly fewer emails).

The crawler only visits public websites. It follows each redirect itself and checks every address first, so a
website can't point it at this server, its database, Railway's private network or the cloud's internal addresses.
Cookies and API keys never follow a redirect to another website.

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

The app-password connection works the same locally. For **Sign in with Google**: Google only accepts https
redirect addresses, except `http://localhost`. Use `http://localhost:4000` (run `npm run build` first so the
API serves the dashboard) and add that origin and `http://localhost:4000/api/gmail/oauth/callback` to the
OAuth client.
One-click unsubscribe headers are only added when `PUBLIC_BASE_URL` is https.

Production-style run: `npm run build && npm start`, which serves everything on one port.

## Tests

GitHub Actions runs the full suite on every push. To run it yourself:

```bash
npm test
```

- **Unit tests** (no database needed): the readiness check, Sydney sending hours, NSW public holidays and the
  Christmas break, warm-up (and its restart after a break), the 100-a-day ceiling and gradual increases,
  spacing, follow-up timing, reply sorting (bounces, out-of-office, unsubscribe, "not interested"), naming
  Human Studios, the Reply-To domain, the same-wording warning, the SPF/DKIM hold, Spamhaus answers, replies calling
  the email spam, the spam-rate levels and careful mode's half limit, reading Postmaster Tools' numbers and errors, the
  plain-text MIME (and files as attachments after it), the file checks (types by their contents, risky and
  password-protected PDFs, clean file names), Gmail's upload body for big emails, Sydney location checks, email extraction and ranking, lead scoring, tokens and encryption.
- **End-to-end tests** against a fake Google (OAuth, Gmail send, history and inbox) and a local SMTP and IMAP
  server standing in for smtp.gmail.com and imap.gmail.com. They run when `TEST_DATABASE_URL` points at a
  throwaway Postgres database whose name contains `test`:

```bash
TEST_DATABASE_URL=postgres://postgres@localhost:5432/hs_test npm test
```

They cover: both connect flows refusing a wrong account (and a bad app password never being saved); a
sending server that can't be reached at all being reported as blocked email ports, not a wrong password; a plain
single-part email from hello@; one email per tick with unsubscribe headers; Send to N leads queuing with the
reasons leads were skipped; follow-ups threading with the real Message-ID and waiting for a fresh inbox;
replies read over IMAP stopping follow-ups; bounces suppressing addresses; Builder emails being multipart and
escaped; cancelling; one-click unsubscribe; holding (not failing) when Gmail's daily limit is hit; the
reputation guards (no-solicit locked on, the 100 ceiling, Reply-To on the domain, blocking an email that
doesn't name Human Studios, the SPF/DKIM hold, the blocklist pause, two soft bounces stopping an address, the
opt-out pause and its reset on resume, and moving existing installs to the 3% bounce limit); Google Postmaster
Tools (connecting, reading its numbers in either unit, careful mode halving the limit and sending only emails with a
personal line, the pause at 0.08%, replies calling the email spam and "Not a complaint", two of them pausing
sending, the pop-up and dismissing it, and disconnecting); cadences (starting from a sequence, A/B versions split
evenly and recorded on each email, calls waiting for you while emails carry on, threaded follow-ups and a new thread,
pausing and skipping one person, a reply stopping them and counting for the version they got, steps changed while
people are mid-way, picking a winner, a removed version keeping its results, "Cancel queued" leaving cadences alone,
and ending, copying and deleting); files on emails (checked when added, sent as attachments over SMTP and through the
Gmail API, big emails through Gmail's upload address, careful mode holding first emails with files while a version
without them goes, a file that's gone stopping its email, and deletes refused while a due email names the file); and the
Sydney business directory being built from a stand-in for Overture's bucket (only the Sydney part downloaded),
then a search crawling its places and the next search skipping the ones just checked. Finding people runs against a
stand-in brand website and a stand-in Hunter: the people and LinkedIn links on the site's own pages, Hunter off and on,
an address moving to the lead only once it's on the brand's site and valid, a lead already emailed keeping its address,
a site asking not to be contacted, nothing paid for twice after a restart or within 30 days, the monthly limits, and
waiting while a search runs.

---

## Environment variables

| Name | Required | Purpose |
|---|---|---|
| `DATABASE_URL` | yes | Postgres connection string. On Railway use the private one (`${{Postgres.DATABASE_URL}}`, on `*.railway.internal`): Settings warns when the connection crosses the internet without checking the database's certificate |
| `DATABASE_CA_CERT` | no | For a database reached over the internet: its CA certificate (PEM), so the app checks it's talking to the real database. `sslmode=verify-full` in `DATABASE_URL` does the same with the usual public certificates |
| `AUTH_USER` / `AUTH_PASSWORD` | yes | Dashboard login (password 10+ characters in production). A new password signs out every device |
| `SESSION_SECRET` | yes | Signs logins. Keep it stable: unsubscribe links have their own key in the database, but links sent before it existed still use this one |
| `ENCRYPTION_KEY` | yes | Encrypts the app password and Gmail connection at rest |
| `PUBLIC_BASE_URL` | yes for sending | Public https address: unsubscribe links (and the Sign in with Google redirect). On Railway, unsubscribe links fall back to the address Railway gives the service |
| `SENDER_EMAIL` | no | Mailbox to send from. Default `hello@humanstudios.co` |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | no | Only for Sign in with Google: the OAuth client (or paste it in the app) |
| `GOOGLE_MAPS_API_KEY` | no | Google Places (New) lead source |
| `SERPAPI_KEY` | no | SerpAPI lead source |
| `BRAVE_SEARCH_API_KEY` | no | Brave Search lead source |
| `HUNTER_API_KEY` | no | Hunter, for **Find people**: the people at a lead's business and checks on their addresses. Switched on in Settings → Data sources |
| `SPAMHAUS_DQS_KEY` | no | Spamhaus Data Query Service key, so the daily blocklist check works from any server |
| `SCRAPER_CONCURRENCY` | no | Websites checked at once. Default 24, max 48 |
| `SCRAPER_MAX_PAGES` / `SCRAPER_TIMEOUT_MS` / `SCRAPER_CACHE_DAYS` | no | Crawl depth, timeout, cache |
| `SCRAPER_JOB_TIMEOUT_MIN` | no | Longest a search may run. Default 25 minutes; bigger targets get more (45 for 500) |
| `OVERTURE_RELEASE` | no | Pin the business directory to one Overture release (e.g. `2026-11-18.0`). Default: the newest |
| `DIRECTORY_DISABLED` | no | `true` switches the Sydney business directory off |
| `DIRECTORY_REFRESH_DAYS` | no | How often to check for a new Overture release. Default 7 |
| `SENDER_TICK_MS` / `INBOX_SYNC_MS` | no | Sender and inbox-check intervals |
| `POSTMASTER_SYNC_MS` | no | How often Google Postmaster Tools is read. Default 6 hours (Google updates once a day) |
| `DISABLE_WORKERS` | no | `true` turns off the background loops (read-only copy) |
| `BOOKING_ORIGINS` | no | Websites allowed to show the booking page, comma-separated. Default: humanstudios.co, www.humanstudios.co, the shop's own Shopify address (7rmvf0-kh.myshopify.com) and the app itself |

## Deliberate differences from the reference

- **No open or click tracking.** Tracking pixels and rewritten links are among the strongest
  Promotions and spam signals, and Apple Mail's privacy protection makes open rates meaningless anyway.
  Replies are the metric that matters, and they're tracked automatically. Cadence A/B tests are decided by
  replies for the same reason.
- **No Puppeteer.** Brand sites are read with fast HTTP requests and HTML parsing, plus the structured
  data most shops publish (JSON-LD, Shopify product data). This is several times faster and keeps the
  container small.
- **Gmail instead of Resend,** so mail comes from your real mailbox and replies land where you already work.
- **Queued, not blasted.** RawLeads' "Send to N leads" sends straight away; here it fills a queue that
  goes out one email at a time inside Sydney sending hours, with warm-up and daily caps.
- **Plain text by default, and really plain.** RawLeads opens on the Builder, and its plain-text mode still
  adds an HTML copy. Here plain text is the default and goes out as a single `text/plain` part; the Builder
  is opt-in, because designed email leans towards Promotions.
- **TLS certificates are always checked** when connecting to smtp.gmail.com and imap.gmail.com.
- **One service instead of two,** so the login cookie, unsubscribe links and Google sign-in share one address.
