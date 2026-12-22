// Unit tests for the pure parts of the app: spam lint, sending rules, reply sorting, email
// building, Sydney checks, contact extraction, lead scoring and the lead finder's directory and
// queue. No database or network needed.
//   node --test test/unit.test.js
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

process.env.SESSION_SECRET ||= 'unit-test-session-secret-0123456789';
process.env.ENCRYPTION_KEY ||= 'unit-test-encryption-key-0123456789';

const { lintEmail, identifiesSender, sameWordingWarning } = await import('../src/email/lint.js');
const policy = await import('../src/email/policy.js');
const { classifyIncoming, ownReplyText } = await import('../src/email/classify.js');
const { renderStep, missingTagsFor, asciiPunctuation } = await import('../src/email/compose.js');
const { withSignature, dropSignoffName, dropSignoffNameInDesign, withBookingLine, bookingFor, splitSignOff } = await import('../src/email/signature.js');
const { renderDesignedHtml } = await import('../src/email/template.js');
const { TEMPLATES } = await import('../src/email/templates.js');
const { buildMime } = await import('../src/email/mime.js');
const sydney = await import('../src/scraper/sydney.js');
const extract = await import('../src/scraper/crawl/extract.js');
const score = await import('../src/scraper/score.js');
const filters = await import('../src/scraper/filters.js');
const people = await import('../src/scraper/crawl/people.js');
const fetcher = await import('../src/scraper/crawl/fetcher.js');
const text = await import('../src/utils/text.js');
const crypto = await import('../src/crypto.js');
const unsub = await import('../src/email/unsubscribe.js');
const { DEFAULT_SETTINGS, onSenderDomain, validMonthDay, cleanBookingUrl } = await import('../src/settings.js');
const dnsCheck = await import('../src/email/dns.js');
const guards = await import('../src/email/guards.js');
const reputation = await import('../src/email/reputation.js');
const postmaster = await import('../src/email/postmaster.js');
const placesMap = await import('../src/scraper/places-map.js');
const overture = await import('../src/scraper/sources/overture.js');
const cacheRules = await import('../src/scraper/cache-rules.js');
const { PriorityQueue, jobTimeoutMs } = await import('../src/scraper/pipeline.js');
const { buildOverpassQuery } = await import('../src/scraper/sources/osm.js');
const { VERTICALS } = await import('../src/scraper/taxonomy.js');
const sectorRules = await import('../src/scraper/sector-rules.js');
const refresh = await import('../src/scraper/refresh.js');
const { evaluateCrawl, Rejection } = await import('../src/scraper/evaluate.js');
const leadImport = await import('../src/lead-import.js');

const codes = (r) => r.issues.map((i) => i.code);
const SENDING = { days: [1, 2, 3, 4, 5], start_time: '08:30', end_time: '17:00', timezone: 'Australia/Sydney' };
const sydneyParts = (d) => policy.zonedParts(d, 'Australia/Sydney');

describe('spam and Promotions lint', () => {
  it('passes a short, personal plain-text email', () => {
    const r = lintEmail({
      subject: 'Quick idea for Goldfield & Banks',
      text: "Hi there,\n\nI'm with Human Studios, a creative studio in Sydney. We make campaign imagery and content for fragrance and fashion labels.\n\nWould you be up for a coffee in the next few weeks?\n\nBest,\nAlex",
    });
    assert.equal(r.level, 'good');
    assert.ok(r.score >= 85, `score ${r.score}`);
    assert.deepEqual(r.issues.filter((i) => i.level === 'error'), []);
  });

  it('blocks link shorteners and flags marketing language', () => {
    const r = lintEmail({ subject: 'FREE offer!!! Act now', text: 'Click here for 100% free content: https://bit.ly/abc123 — limited time only.' });
    assert.equal(r.level, 'risky');
    for (const c of ['shortener', 'spam_words', 'subject_punctuation']) assert.ok(codes(r).includes(c), `missing ${c}`);
  });

  it('refuses a fake "Re:" on a first email but allows it on a follow-up', () => {
    assert.ok(codes(lintEmail({ subject: 'Re: our chat', text: 'Hi there, following up on our chat about content.' })).includes('fake_reply'));
    assert.ok(!codes(lintEmail({ subject: 'Re: our chat', text: 'Hi there, just bringing this back up.', isFollowUp: true })).includes('fake_reply'));
  });

  it('catches unfilled merge tags and placeholders, but not merge tags in a template', () => {
    assert.ok(codes(lintEmail({ subject: 'Idea for {{company}}', text: 'Hi there, a quick idea for your next campaign.' })).includes('unrendered_tag'));
    assert.ok(codes(lintEmail({ subject: 'Idea for you', text: 'Hi [Name], a quick idea for your next campaign.' })).includes('placeholder'));
    const tpl = lintEmail({ subject: 'Idea for {{company}}', text: 'Hi {{first_name|there}}, a quick idea for {{company}}.', templateMode: true });
    assert.ok(!codes(tpl).includes('placeholder'));
    assert.ok(!codes(tpl).includes('unrendered_tag'));
    assert.ok(codes(lintEmail({ subject: 'Hi', text: 'Hi {{first_name}}, a quick idea.', templateMode: true })).includes('first_name_fallback'));
  });

  it('ignores the quoted earlier email and harmless uses of "free"', () => {
    const r = lintEmail({
      subject: 'Re: Quick idea',
      isFollowUp: true,
      text: 'Hi there, feel free to ignore this if the timing is off. Our clients are paraben-free skincare labels.\n\nOn Fri, 11 Dec 2026 at 10:00, Human Studios <hello@humanstudios.co> wrote:\n> Click here for a free trial',
    });
    assert.ok(!codes(r).includes('spam_words'), JSON.stringify(r.issues));
  });

  it('notes that designed emails lean towards Promotions', () => {
    assert.ok(codes(lintEmail({ subject: 'Hello', text: 'Hi there, a quick note about your next campaign.', format: 'html' })).includes('html'));
  });
});

describe('sending window, warm-up and pacing (Sydney time)', () => {
  it('converts Sydney wall-clock time to UTC across daylight saving', () => {
    assert.equal(policy.zonedTimeToUtc(2026, 12, 11, 8, 30, 'Australia/Sydney').toISOString(), '2026-12-10T21:30:00.000Z'); // AEDT +11
    assert.equal(policy.zonedTimeToUtc(2026, 7, 10, 8, 30, 'Australia/Sydney').toISOString(), '2026-07-09T22:30:00.000Z'); // AEST +10
  });

  it('is open on a weekday morning and closed on the weekend', () => {
    const fri = policy.windowInfo(new Date('2026-12-10T23:00:00Z'), SENDING); // Fri 11 Dec, 10:00
    assert.equal(fri.open, true);
    assert.equal(fri.minutesLeft, 7 * 60);
    const sat = policy.windowInfo(new Date('2026-12-12T00:00:00Z'), SENDING); // Sat 12 Dec, 11:00
    assert.equal(sat.open, false);
    assert.equal(sat.nextOpen.toISOString(), '2026-12-13T21:30:00.000Z'); // Mon 14 Dec, 08:30
    const early = policy.windowInfo(new Date('2026-12-10T20:00:00Z'), SENDING); // Fri 07:00
    assert.equal(early.open, false);
    assert.equal(early.nextOpen.toISOString(), '2026-12-10T21:30:00.000Z');
  });

  it('ramps the daily cap during warm-up', () => {
    const s = { daily_cap: 40, warmup_enabled: true, warmup_start_cap: 10, warmup_increment: 3 };
    assert.equal(policy.effectiveDailyCap(s, 0), 10);
    assert.equal(policy.effectiveDailyCap(s, 5), 25);
    assert.equal(policy.effectiveDailyCap(s, 30), 40);
    assert.equal(policy.effectiveDailyCap({ ...s, warmup_enabled: false }, 0), 40);
    assert.equal(policy.effectiveDailyCap({ ...s, warmup_enabled: false }, 0, 15), 15);
  });

  it('keeps gaps between the minimum and maximum', () => {
    const s = { min_delay_sec: 75, max_delay_sec: 900, spread_evenly: true };
    assert.equal(policy.nextGapSeconds(s, { remainingToday: 10, minutesLeft: 300 }, () => 0.5), 900);
    assert.equal(policy.nextGapSeconds(s, { remainingToday: 100, minutesLeft: 60 }, () => 0.5), 75);
    for (let i = 0; i < 200; i += 1) {
      const g = policy.nextGapSeconds({ ...s, spread_evenly: false }, { remainingToday: 5, minutesLeft: 200 });
      assert.ok(g >= 75 && g <= 900, `gap ${g}`);
    }
  });

  it('schedules follow-ups on a sending day, inside business hours', () => {
    const from = new Date('2026-12-10T23:00:00Z'); // Fri 10:00
    for (const [delay, weekday] of [[3, 1], [1, 1], [5, 3]]) {
      for (let i = 0; i < 25; i += 1) {
        const at = policy.followUpTime(from, delay, SENDING);
        const p = sydneyParts(at);
        assert.equal(p.weekday, weekday, `delay ${delay} -> ${at.toISOString()}`);
        assert.ok(p.minutes >= 8 * 60 + 30 && p.minutes < 17 * 60, `outside hours: ${p.hour}:${p.minute}`);
      }
    }
  });
});

describe('reply sorting', () => {
  const ignore = [DEFAULT_SETTINGS.compliance.opt_out_text, DEFAULT_SETTINGS.sender.signature];

  it('spots hard and soft bounces', () => {
    const hard = classifyIncoming({ from: 'Mail Delivery Subsystem <mailer-daemon@googlemail.com>', subject: 'Delivery Status Notification (Failure)', text: "Address not found. Your message wasn't delivered to press@brand.com because the address couldn't be found.", headers: [{ name: 'X-Failed-Recipients', value: 'press@brand.com' }] });
    assert.equal(hard.kind, 'bounce');
    assert.deepEqual(hard.failedRecipients, ['press@brand.com']);
    const soft = classifyIncoming({ from: 'mailer-daemon@googlemail.com', subject: 'Delivery Status Notification (Delay)', text: 'The recipient mailbox is full. Gmail will retry for 46 more hours.' });
    assert.equal(soft.kind, 'soft_bounce');
  });

  it('spots out-of-office replies', () => {
    assert.equal(classifyIncoming({ from: 'Sarah <sarah@brand.com>', subject: 'Re: Quick idea', text: 'Hi', headers: [{ name: 'Auto-Submitted', value: 'auto-replied' }] }).kind, 'auto_reply');
    assert.equal(classifyIncoming({ from: 'sarah@brand.com', subject: 'Out of Office: Quick idea', text: 'I am currently out of the office until Monday.' }).kind, 'auto_reply');
  });

  it('separates opt-outs, polite noes and real replies', () => {
    assert.equal(classifyIncoming({ from: 'a@b.com', subject: 'Re: Quick idea', text: 'Please remove me from your list.' }).kind, 'unsubscribe');
    assert.equal(classifyIncoming({ from: 'a@b.com', subject: 'Re: Quick idea', text: 'Unsubscribe' }).kind, 'unsubscribe');
    assert.equal(classifyIncoming({ from: 'a@b.com', subject: 'Re: Quick idea', text: "Thanks, but we're all set with our agency." }).kind, 'negative');
    assert.equal(classifyIncoming({ from: 'a@b.com', subject: 'Re: Quick idea', text: 'Love this. Could you do coffee in Surry Hills on Tuesday?' }).kind, 'reply');
  });

  it('never reads our own quoted opt-out line as an opt-out', () => {
    const quoted = 'Sounds great, Tuesday works.\n\nOn Fri, 11 Dec 2026 at 10:00, Human Studios <hello@humanstudios.co> wrote:\n> Hi there,\n> If this isn\'t relevant, just reply "unsubscribe" and I won\'t contact you again.';
    assert.equal(ownReplyText(quoted), 'Sounds great, Tuesday works.');
    assert.equal(classifyIncoming({ from: 'a@b.com', subject: 'Re: Quick idea', text: quoted, ignore }).kind, 'reply');
    // Some clients paste the earlier email in without any "wrote:" marker or ">" quoting.
    const unmarked = 'Yes please, send the projects over.\n\nHuman Studios\nCreative & brand studio, Sydney\nhumanstudios.co\n\nIf this isn\'t relevant, just reply "unsubscribe" and I won\'t contact you again.';
    assert.equal(classifyIncoming({ from: 'a@b.com', subject: 'Re: Quick idea', text: unmarked, ignore }).kind, 'reply');
  });
});

describe('composing plain-text emails', () => {
  const settings = DEFAULT_SETTINGS;
  const lead = { company: 'Goldfield & Banks', domain: 'goldfieldandbanks.com', vertical: 'fragrance', first_name: null };
  const sender = { name: 'Human Studios', email: 'hello@humanstudios.co', firstName: 'Alex' };
  const campaign = { format: 'plain', quote_previous: true };

  it('fills merge tags with fallbacks and adds the signature and opt-out', () => {
    const r = renderStep({ step: { step_order: 1, subject: 'Quick idea for {{company}}', body_text: 'Hi {{first_name|there}},\n\nA thought on {{company}}, from {{sender_first_name|the team}}.\n\nBest,' }, lead, campaign, settings, sender });
    assert.equal(r.subject, 'Quick idea for Goldfield & Banks');
    // The booking line sits above "Best,"; the signature starts with a name, so it goes straight under
    // "Best,", with no "-- " line.
    const booking = `Book a call: ${settings.sender.booking_url}`;
    assert.ok(r.text.startsWith(`Hi there,\n\nA thought on Goldfield & Banks, from Alex.\n\n${booking}\n\nBest,\n${settings.sender.signature}\n\n`), r.text);
    assert.ok(!r.text.includes('-- '));
    assert.ok(r.text.trim().endsWith(settings.compliance.opt_out_text));
    assert.equal(r.html, null);
    assert.deepEqual(r.missing, []);
  });

  it('replies in the same thread with a quoted earlier email', () => {
    const r = renderStep({
      step: { step_order: 2, subject: '', body_text: 'Hi there, just bringing this back up.' },
      lead, campaign, settings, sender,
      previous: { subject: 'Quick idea for Goldfield & Banks', text: 'Hi there,\nA thought.', sentAt: new Date('2026-12-10T23:00:00Z') },
    });
    assert.equal(r.subject, 'Re: Quick idea for Goldfield & Banks');
    assert.match(r.text, /\nOn Fri, 11 Dec 2026 at 10:00, Human Studios <hello@humanstudios\.co> wrote:\n> Hi there,\n> A thought\./);
  });

  it('reports tags with no value and keeps subjects in plain ASCII', () => {
    assert.deepEqual(missingTagsFor({ subject: 'Hi {{first_name}}', body_text: '{{company}} {{suburb|Sydney}}' }, lead), ['first_name']);
    assert.equal(asciiPunctuation('It’s – “great”…'), 'It\'s - "great"...');
  });
});

describe('the signature: straight under “Best,”, starting with the sender’s name', () => {
  const sig = 'ALEX MORGAN\nTEL. +61 400 000 000\nEMAIL. hello@humanstudios.co\nWEB. www.humanstudios.co\n\nhuman studios';

  it('sits under a closing line, and after a blank line when the email ends any other way', () => {
    assert.equal(withSignature('Hi there,\n\nA thought.\n\nBest,', sig), `Hi there,\n\nA thought.\n\nBest,\n${sig}`);
    assert.equal(withSignature('Hi there,\n\nA thought.\n\nKind regards, \n\n', sig), `Hi there,\n\nA thought.\n\nKind regards,\n${sig}`);
    assert.equal(withSignature('Hi there,\n\nJust bringing this back up.', sig), `Hi there,\n\nJust bringing this back up.\n\n${sig}`);
    // A long sentence that happens to end with a comma isn't a sign-off.
    assert.equal(withSignature('Hi there,\n\nI wanted to share a few ideas from our chat,', sig), `Hi there,\n\nI wanted to share a few ideas from our chat,\n\n${sig}`);
    assert.equal(withSignature('Hi there,\n\nBest,', '  '), 'Hi there,\n\nBest,');
  });

  it('drops a last line that only holds the sender’s first name, and nothing else', () => {
    assert.equal(dropSignoffName('Hi,\n\nA thought.\n\nBest,\n{{sender_first_name|The Human Studios team}}'), 'Hi,\n\nA thought.\n\nBest,');
    assert.equal(dropSignoffName('Hi,\n\nFollowing up.\n\n{{ sender_first_name }}\n'), 'Hi,\n\nFollowing up.');
    assert.equal(dropSignoffName("Hi, I'm {{sender_first_name}}.\n\nBest,"), "Hi, I'm {{sender_first_name}}.\n\nBest,");
    assert.equal(dropSignoffName('Best,\nAlex'), 'Best,\nAlex');
    const design = dropSignoffNameInDesign({
      rawBody: 'Hi\n\nBest,\n{{sender_first_name}}',
      blocks: [{ type: 'text', content: 'Best,\n{{sender_first_name|Alex}}' }, { type: 'button', content: 'See our work' }],
      followUp: { enabled: true, body: 'Hi\n\n{{sender_first_name}}' },
    });
    assert.equal(design.rawBody, 'Hi\n\nBest,');
    assert.equal(design.blocks[0].content, 'Best,');
    assert.equal(design.blocks[1].content, 'See our work');
    assert.equal(design.followUp.body, 'Hi');
  });

  it('starter emails end at the sign-off; the default signature names Human Studios and holds no phone number', () => {
    for (const t of TEMPLATES) {
      for (const st of t.steps) assert.ok(!/sender_first_name/.test(st.body_text), `${t.key}: ${st.body_text.slice(-50)}`);
    }
    assert.match(DEFAULT_SETTINGS.sender.signature, /human\s*studios/i);
    // The repository is public: the sender's own name and mobile number live in Settings, not in the code.
    assert.ok(!/\+61|\b04\d{2}\b|\d{3} \d{3} \d{3}/.test(DEFAULT_SETTINGS.sender.signature));
  });
});

describe('the booking link: a plain line above “Best,”, never an HTML button in a plain email', () => {
  const url = 'https://cal.com/human.studios/initial-consultation';
  const booking = { url, label: 'Book a call' };
  const sig = 'ALEX MORGAN\nTEL. +61 400 000 000\nEMAIL. hello@humanstudios.co\nWEB. www.humanstudios.co\n\nhuman studios';
  const sender = { ...DEFAULT_SETTINGS.sender, signature: sig };
  const settings = { ...DEFAULT_SETTINGS, sender };
  const lead = { company: 'Goldfield & Banks', domain: 'goldfieldandbanks.com', vertical: 'fragrance', first_name: null };
  const from = { name: 'Human Studios', email: 'hello@humanstudios.co', firstName: 'Alex' };
  const campaign = { format: 'plain', quote_previous: true };

  it('goes above the closing line, or at the end of an email without one', () => {
    assert.equal(withBookingLine('Hi there,\n\nA thought.\n\nBest,', booking), `Hi there,\n\nA thought.\n\nBook a call: ${url}\n\nBest,`);
    assert.equal(withBookingLine('Hi there,\n\nJust bringing this back up.\n', booking), `Hi there,\n\nJust bringing this back up.\n\nBook a call: ${url}`);
    assert.equal(withBookingLine('Best,', booking), `Book a call: ${url}\n\nBest,`);
    assert.equal(withBookingLine('Hi,\n\nBest,', { url, label: 'Pick a time:' }), `Hi,\n\nPick a time: ${url}\n\nBest,`);
    // Not twice: an email that already links to the booking page keeps its own wording.
    assert.equal(withBookingLine('Grab a time at cal.com/human.studios/initial-consultation/\n\nBest,', booking), 'Grab a time at cal.com/human.studios/initial-consultation/\n\nBest,');
    // With or without www.
    const page = { url: 'https://www.humanstudios.co/pages/book-a-call', label: 'Book a call' };
    assert.equal(withBookingLine('Grab a time at humanstudios.co/pages/book-a-call/\n\nBest,', page), 'Grab a time at humanstudios.co/pages/book-a-call/\n\nBest,');
    assert.equal(withBookingLine('Grab a time: HTTPS://WWW.humanstudios.co/pages/book-a-call\n\nBest,', { ...page, url: 'https://humanstudios.co/pages/book-a-call' }), 'Grab a time: HTTPS://WWW.humanstudios.co/pages/book-a-call\n\nBest,');
    assert.equal(withBookingLine('Hi,\n\nBest,', null), 'Hi,\n\nBest,');
    assert.deepEqual(splitSignOff('Hi,\n\nThanks again,'), { main: 'Hi,', signOff: 'Thanks again,' });
  });

  it('follows Settings: off without a link, optional on first emails, left off first emails in careful mode', () => {
    assert.deepEqual(bookingFor(sender), booking);
    assert.equal(bookingFor({ ...sender, booking_url: '' }), null);
    assert.equal(bookingFor({ ...sender, booking_first_emails: false }), null);
    assert.deepEqual(bookingFor({ ...sender, booking_first_emails: false }, { firstEmail: false }), booking);
    assert.equal(bookingFor(sender, { careful: true }), null);
    assert.deepEqual(bookingFor(sender, { firstEmail: false, careful: true }), booking);
    assert.equal(bookingFor({ ...sender, signature: `${sig}\nBOOK. ${url}` }), null, 'already in the signature');
    assert.deepEqual(bookingFor({ ...sender, booking_label: '  ' }), booking);
  });

  it('is in every plain email: first emails, follow-ups and the quoted thread, with no HTML part', () => {
    const first = renderStep({ step: { step_order: 1, subject: 'A thought', body_text: 'Hi {{first_name|there}},\n\nA thought.\n\nBest,' }, lead, campaign, settings, sender: from });
    assert.ok(first.text.startsWith(`Hi there,\n\nA thought.\n\nBook a call: ${url}\n\nBest,\n${sig}\n\n`), first.text);
    assert.equal(first.html, null);
    assert.deepEqual(first.booking, booking);
    const follow = renderStep({
      step: { step_order: 2, subject: '', body_text: 'Hi there, just bringing this back up.' }, lead, campaign, settings, sender: from,
      previous: { subject: 'A thought', text: first.text, sentAt: new Date('2026-12-10T23:00:00Z') },
    });
    assert.ok(follow.text.startsWith(`Hi there, just bringing this back up.\n\nBook a call: ${url}\n\n${sig}\n\n`), follow.text);
    // Careful mode: the first email goes without it; follow-ups keep it.
    const careful = renderStep({ step: { step_order: 1, subject: 'A thought', body_text: 'Hi,\n\nBest,' }, lead, campaign, settings, sender: from, careful: true });
    assert.ok(!careful.text.includes('cal.com'));
    assert.equal(careful.booking, null);
    const none = renderStep({ step: { step_order: 1, subject: 'A thought', body_text: 'Hi,\n\nBest,' }, lead, campaign, settings: { ...settings, sender: { ...sender, booking_url: '' } }, sender: from });
    assert.ok(none.text.startsWith(`Hi,\n\nBest,\n${sig}`));
  });

  it('is a flat button above “Best,” in the opt-in HTML emails, with the same line in their plain-text part', () => {
    const design = { blocks: [{ type: 'text', content: 'Hi {{name}},' }, { type: 'text', content: 'A thought.\n\nBest,' }], style: { accentColor: '#1a1a1a' } };
    const built = renderStep({ step: { step_order: 1, subject: 'x', body_text: '', builder: design }, lead, campaign, settings, sender: from });
    const order = ['A thought.', `href="${url}"`, '>Book a call</a>', '>Best,</p>', 'ALEX MORGAN'].map((t) => built.html.indexOf(t));
    assert.ok(order.every((i, k) => i > -1 && (k === 0 || i > order[k - 1])), built.html);
    assert.match(built.html, /background:#1a1a1a;color:#ffffff/);
    assert.ok(built.text.includes(`A thought.\n\nBook a call: ${url}\n\nBest,\n${sig}`), built.text);
    assert.equal(built.links, 1);
    // Without a closing line it goes after the blocks, just above the signature; never twice.
    const plainEnd = renderStep({ step: { step_order: 1, subject: 'x', body_text: '', builder: { blocks: [{ type: 'text', content: 'Hi,' }] } }, lead, campaign, settings, sender: from });
    assert.ok(plainEnd.html.indexOf('>Book a call</a>') < plainEnd.html.indexOf('ALEX MORGAN'));
    const linked = renderStep({ step: { step_order: 1, subject: 'x', body_text: '', builder: { blocks: [{ type: 'button', content: 'Book', url }] } }, lead, campaign, settings, sender: from });
    assert.equal(linked.html.split(`href="${url}"`).length, 2);
    // The designed format too.
    const html = renderDesignedHtml({ bodyText: 'Hi,\n\nA thought.\n\nBest,', signature: sig, optOut: 'x', booking });
    assert.ok(html.indexOf('>Book a call</a>') > html.indexOf('A thought.') && html.indexOf('>Book a call</a>') < html.indexOf('>Best,</p>'));
  });

  it('gives the button’s text black or white, whichever reads better on its colour', () => {
    // A cut-off at 40% brightness put white on mid tones: 3.44:1 on RawLeads' old orange accent, #D86C2D.
    const lum = (h) => [0, 2, 4].map((i) => parseInt(h.replace('#', '').slice(i, i + 2), 16) / 255)
      .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
    const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
    for (const accent of ['#D86C2D', '#1a1a1a', '#808080', '#2a6df4', '#c0392b', '#6e675d', '#eef1ea', '#ffffff']) {
      const design = { blocks: [{ type: 'text', content: 'Hi,\n\nA thought.\n\nBest,' }], style: { accentColor: accent } };
      const built = renderStep({ step: { step_order: 1, subject: 'x', body_text: '', builder: design }, lead, campaign, settings, sender: from });
      const designed = renderDesignedHtml({ bodyText: 'Hi,\n\nA thought.\n\nBest,', signature: sig, optOut: 'x', booking, branding: { accent } });
      const inks = {
        Builder: (built.html.match(new RegExp(`background:${accent};color:(#[0-9a-f]{6})`, 'i')) || [])[1],
        designed: (designed.match(/color:(#[0-9a-f]{6});text-decoration:none">Book a call/i) || [])[1],
      };
      const best = Math.max(ratio('#000000', accent), ratio('#ffffff', accent));
      for (const [format, ink] of Object.entries(inks)) {
        assert.ok(ink, `the ${format} button's text on ${accent}`);
        assert.ok(ratio(ink, accent) >= best - 1e-9, `${format}: ${ink} on ${accent} reads at ${ratio(ink, accent).toFixed(2)}:1, the better one at ${best.toFixed(2)}:1`);
      }
    }
    assert.equal(builderMod.readableOn('#D86C2D'), '#000000', 'black on the old orange: 6.1:1');
    assert.equal(builderMod.readableOn('#1a1a1a'), '#ffffff', 'white on the Human Studios black, as before');
  });

  it('counts towards the links the inbox checks see, and the signature’s capitals aren’t flagged', () => {
    const codes = (r) => r.issues.map((i) => i.code);
    const identity = { domain: 'humanstudios.co', signature: sig };
    const sent = `Hi there,\n\nA thought for your next campaign.\n\nBook a call: ${url}\n\nBest,\n${sig}\n\nReply "unsubscribe" to opt out.`;
    const r = lintEmail({ subject: 'A thought', text: sent, identity, booking: url });
    assert.deepEqual(codes(r), ['two_links']);
    assert.match(r.issues[0].message, /booking link/);
    // A template is counted with what gets added to it: its own link, the signature's and the booking link.
    const t = lintEmail({ subject: 'A thought', text: 'Hi {{first_name|there}},\n\nOur work: https://humanstudios.co/work\n\nBest,', templateMode: true, identity, booking: url });
    assert.ok(t.issues.some((i) => i.code === 'many_links' && /^3 links, counting the booking link and the link in your signature/.test(i.message)), JSON.stringify(t.issues));
    // Capitals written in the email itself are still flagged.
    assert.ok(codes(lintEmail({ subject: 'A thought', text: `Hi there, AMAZING WORK lately.\n\nBest,\n${sig}`, identity })).includes('caps'));
  });

  it('is saved as a full https link, without tracking, and never shortened', () => {
    assert.equal(cleanBookingUrl(''), '');
    assert.equal(cleanBookingUrl('cal.com/human.studios/initial-consultation'), url);
    assert.equal(cleanBookingUrl(`${url}?utm_source=email&month=2026-12#x`), `${url}?month=2026-12`);
    assert.equal(cleanBookingUrl('http://calendly.com/human-studios'), 'https://calendly.com/human-studios');
    assert.throws(() => cleanBookingUrl('https://bit.ly/abc'), /shortened/);
    assert.throws(() => cleanBookingUrl('javascript:alert(1)'), /whole booking link/);
    assert.equal(DEFAULT_SETTINGS.sender.booking_url, url);
    assert.equal(DEFAULT_SETTINGS.sender.booking_first_emails, true);
  });
});

describe('MIME: a single text/plain part, like an email typed in Gmail', () => {
  it('has no HTML, no X-Mailer and both unsubscribe headers', async () => {
    const raw = (await buildMime({
      from: { name: 'Human Studios', address: 'hello@humanstudios.co' },
      to: 'press@brand.com',
      subject: 'Quick idea for Brand',
      text: 'Hi there,\n\nA thought.\n\n-- \nHuman Studios',
      listUnsubscribe: { url: 'https://outreach.humanstudios.co/u/abc', mailto: 'hello@humanstudios.co' },
      inReplyTo: '<CAGmail123@mail.gmail.com>',
      references: '<CAGmail123@mail.gmail.com>',
    })).toString();
    const head = raw.split('\r\n\r\n')[0].replace(/\r\n[ \t]+/g, ' '); // unfold long headers
    assert.match(head, /^Content-Type: text\/plain; charset=utf-8$/m);
    assert.match(head, /^Content-Transfer-Encoding: (7bit|quoted-printable)$/m);
    assert.doesNotMatch(raw, /multipart|text\/html|X-Mailer/i);
    assert.match(head, /^List-Unsubscribe: <https:\/\/outreach\.humanstudios\.co\/u\/abc>, <mailto:hello@humanstudios\.co\?subject=unsubscribe>$/m);
    assert.match(head, /^List-Unsubscribe-Post: List-Unsubscribe=One-Click$/m);
    assert.match(head, /^In-Reply-To: <CAGmail123@mail\.gmail\.com>$/m);
    assert.match(head, /^Message-ID: <[^@\s]+@humanstudios\.co>$/m);
  });

  it('only offers one-click unsubscribe over https', async () => {
    const raw = (await buildMime({ from: { address: 'hello@humanstudios.co' }, to: 'a@b.com', subject: 'Hi', text: 'Hi', listUnsubscribe: { mailto: 'hello@humanstudios.co' } })).toString();
    assert.match(raw, /List-Unsubscribe: <mailto:/);
    assert.doesNotMatch(raw, /List-Unsubscribe-Post/);
  });
});

describe('Sydney-only checks', () => {
  it('knows Greater Sydney postcodes and landlines', () => {
    assert.equal(sydney.postcodeIsSydney('2010'), true);
    assert.equal(sydney.postcodeIsSydney('2101'), true);
    assert.equal(sydney.postcodeIsSydney('3000'), false); // Melbourne
    assert.equal(sydney.postcodeIsSydney('2300'), false); // Newcastle
    assert.equal(sydney.isSydneyLandline('(02) 9332 1234'), true);
    assert.equal(sydney.isSydneyLandline('+61 2 8123 4567'), true);
    assert.equal(sydney.isSydneyLandline('(02) 4950 1234'), false);
  });

  it('reads addresses and "based in Sydney" statements', () => {
    const [a] = sydney.parseAuAddresses('Visit our studio at 12 Foveaux St, Surry Hills NSW 2010.');
    assert.deepEqual([a.suburb, a.state, a.postcode], ['Surry Hills', 'NSW', '2010']);
    assert.ok(sydney.sydneyStatement('Proudly designed and made in Sydney since 2009.'));
    assert.ok(sydney.otherCityStatement('A Melbourne-based label making knitwear.'));
  });

  it('only rates a lead "high" with Sydney HQ evidence', () => {
    const syd = sydney.parseAuAddresses('Head office: 12 Foveaux St, Surry Hills NSW 2010');
    assert.equal(sydney.assessSydney({ textAddresses: syd }).confidence, 'high');
    const mel = sydney.parseAuAddresses('Head office: 1 Collins St, Melbourne VIC 3000');
    assert.equal(sydney.assessSydney({ textAddresses: mel }).confidence, 'low');
    assert.equal(sydney.assessSydney({ statement: 'designed in Sydney' }).confidence, 'high');
    assert.equal(sydney.assessSydney({ otherCity: 'Melbourne-based', sydneyMentions: 1 }).confidence, 'low');
    // A global house with a Sydney boutique: meetable in Sydney, but not a Sydney HQ.
    const store = [{ suburb: 'Sydney', state: 'NSW', postcode: '2000' }];
    assert.equal(sydney.assessSydney({ storeAddresses: store, otherCity: 'headquartered in Paris', ignoreOtherCity: true }).confidence, 'medium');
  });
});

describe('contact extraction', () => {
  it('cleans and de-obfuscates emails', () => {
    assert.equal(extract.cleanEmail('mailto:Hello@Brand.com.au?subject=Hi'), 'hello@brand.com.au');
    assert.equal(extract.cleanEmail('logo@2x.png'), null);
    assert.equal(extract.cleanEmail('john.doe@gmail.com'), null);
    assert.equal(extract.cleanEmail('hello@brand.com'), null); // template placeholder domain
    const found = extract.emailsFromText('Press: press [at] maisonlabel [dot] com.au. Everything else: hello@maisonlabel.com.au');
    assert.ok(found.includes('press@maisonlabel.com.au'), found.join(', '));
    assert.ok(found.includes('hello@maisonlabel.com.au'));
    assert.ok(!found.some((e) => /everything/.test(e)), found.join(', '));
  });

  it('decodes Cloudflare-protected emails', () => {
    const key = 0x42;
    const hex = key.toString(16) + [...'press@maisonlabel.com'].map((c) => (c.charCodeAt(0) ^ key).toString(16).padStart(2, '0')).join('');
    assert.equal(extract.decodeCfEmail(hex), 'press@maisonlabel.com');
  });

  it('formats Australian phone numbers', () => {
    assert.equal(extract.normalizeAuPhone('+61 2 9332 1234'), '(02) 9332 1234');
    assert.equal(extract.normalizeAuPhone('0412345678'), '0412 345 678');
    assert.equal(extract.normalizeAuPhone('1300 123 456'), '1300 123 456');
    assert.equal(extract.normalizeAuPhone('12345'), null);
  });
});

describe('choosing who to email', () => {
  it('classifies inboxes for a creative and branding pitch', () => {
    const c = (e, site = 'brand.com.au') => score.classifyEmail(e, site);
    assert.equal(c('press@brand.com.au').role, 'marketing');
    assert.equal(c('marketing@brand.com').sameDomain, true); // brand.com and brand.com.au are one business
    assert.deepEqual([c('sarah@brand.com.au').role, c('sarah@brand.com.au').firstName], ['personal', 'Sarah']);
    assert.equal(c('hello@brand.com.au').role, 'general');
    assert.equal(c('customercare@brand.com.au').role, 'support');
    assert.equal(c('noreply@brand.com.au').role, 'blocked');
    assert.equal(c('careers@brand.com.au').role, 'blocked');
    assert.equal(c('jane@someagency.com').role, 'third_party');
  });

  it('ranks marketing above general above support, and drops blocked and glued addresses', () => {
    const ranked = score.rankEmails([
      { email: 'customercare@brand.com', via: 'mailto' },
      { email: 'hello@brand.com', via: 'text' },
      { email: 'pr@brand.com', via: 'text' },
      { email: 'privacy@brand.com', via: 'mailto' },
      { email: 'phonehello@brand.com', via: 'text' },
    ], 'brand.com');
    assert.deepEqual(ranked.map((e) => e.email), ['pr@brand.com', 'hello@brand.com', 'customercare@brand.com']);
  });

  it('scores luxury brands, civic bodies and no-solicit sites sensibly', () => {
    const lux = score.scoreLead({ primaryEmail: { role: 'marketing' }, sydney: 'high', vertical: 'fashion', luxuryHouse: true, lux: { luxury: ['couture', 'atelier', 'bespoke'], premium: [], mass: [] }, instagram: 'brand' });
    assert.equal(lux.tier, 'luxury');
    assert.ok(lux.score >= 75, `score ${lux.score}`);
    const civic = score.scoreLead({ primaryEmail: { role: 'marketing' }, sydney: 'high', vertical: 'gov_civic', domain: 'artgallery.nsw.gov.au', name: 'Art Gallery of NSW', lux: { luxury: [], premium: [], mass: [] } });
    assert.equal(civic.tier, 'civic');
    const noSolicit = score.scoreLead({ primaryEmail: { role: 'marketing' }, sydney: 'high', vertical: 'fashion', noSolicit: true, lux: { luxury: [], premium: [], mass: [] } });
    assert.ok(noSolicit.score < lux.score - 30);
  });
});

describe('domains and filters', () => {
  it('groups a brand’s hosts and normalises websites', () => {
    assert.equal(filters.rootDomain('shop.brand.com.au'), 'brand.com.au');
    assert.equal(filters.rootDomain('au.louisvuitton.com'), 'louisvuitton.com');
    assert.equal(filters.mainLabel('www.zimmermann.com.au'), 'zimmermann');
    assert.equal(filters.normalizeWebsite('brand.com/about?utm_source=x'), 'https://brand.com/');
    assert.equal(filters.normalizeWebsite('mailto:a@b.com'), null);
  });

  it('honours "no unsolicited email" notices (Spam Act)', () => {
    assert.ok(filters.detectNoSolicit('Please note: we do not accept unsolicited emails from agencies or suppliers.'));
    assert.equal(filters.detectNoSolicit('Say hello: hello@brand.com'), null);
  });

  it('unwraps search-engine redirect links', () => {
    assert.equal(filters.unwrapUrl('https://duckduckgo.com/l/?uddg=https%3A%2F%2Fbrand.com.au%2F&rut=abc'), 'https://brand.com.au/');
  });
});

describe('text helpers', () => {
  it('renders merge tags with fallbacks and reports missing ones', () => {
    const missing = [];
    const out = text.renderMergeTags('Hi {{first_name|there}} at {{ company }} in {{suburb}}', { company: 'Bassike' }, { onMissing: (k) => missing.push(k) });
    assert.equal(out, 'Hi there at Bassike in ');
    assert.deepEqual(missing, ['suburb']);
  });

  it('cleans tags you add to leads', () => {
    assert.equal(text.cleanTag('  Pitch   in MARCH '), 'pitch in march');
    assert.equal(text.cleanTag('x'.repeat(60)).length, 40);
    assert.deepEqual(text.cleanTags(['VIP', 'vip ', '', null, 'Met at event']), ['vip', 'met at event']);
    assert.deepEqual(text.cleanTags('Solo'), ['solo']);
  });

  it('tidies shouty company names', () => {
    assert.equal(text.cleanCompanyName('CAMILLA AND MARC | Official Site'), 'Camilla and Marc');
    assert.equal(text.cleanCompanyName('ZIMMERMANN Official Site'), 'Zimmermann');
    assert.equal(text.cleanCompanyName('Goldfield & Banks Pty Ltd'), 'Goldfield & Banks');
  });
});

describe('tokens and encryption', () => {
  it('signs tokens per purpose and rejects tampering or expiry', () => {
    const t = crypto.makeToken({ u: 'admin' }, 'session', 60);
    assert.equal(crypto.readToken(t, 'session').u, 'admin');
    assert.equal(crypto.readToken(t, 'gmail_oauth'), null);
    assert.equal(crypto.readToken(`${t.slice(0, -2)}xx`, 'session'), null);
    assert.equal(crypto.readToken(crypto.makeToken({ u: 'admin' }, 'session', -5), 'session'), null);
  });

  it('compares secrets in a time that gives away neither their content nor their length', async (t) => {
    const nodeCrypto = (await import('node:crypto')).default;
    const compare = t.mock.method(nodeCrypto, 'timingSafeEqual');
    assert.equal(crypto.safeEqual('correct horse battery', 'correct horse battery'), true);
    assert.equal(crypto.safeEqual('correct horse battery', 'x'), false);
    assert.equal(crypto.safeEqual('', 'correct horse battery'), false);
    assert.equal(compare.mock.callCount(), 3, 'compared even when the lengths differ');
    for (const call of compare.mock.calls) assert.deepEqual(call.arguments.map((b) => b.length), [32, 32]);
  });

  it('encrypts secrets at rest', () => {
    const blob = crypto.encrypt('1//refresh-token-value');
    assert.ok(!String(blob).includes('refresh-token-value'));
    assert.equal(crypto.decrypt(blob), '1//refresh-token-value');
  });

  it('builds unsubscribe links only for public https addresses', () => {
    assert.equal(unsub.unsubscribeUrl('http://localhost:4000', 'a@b.com', 1), null);
    const url = unsub.unsubscribeUrl('https://outreach.humanstudios.co', 'Press@Brand.com', 7);
    const token = url.split('/u/')[1];
    assert.deepEqual(unsub.readUnsubscribeToken(token), { email: 'press@brand.com', campaignLeadId: 7 });
  });
});

describe('naming the people behind a brand', () => {
  const names = (t, ld) => people.findPeople(t, ld).map((p) => `${p.name}, ${p.title}`);

  it('reads founders from “founded by”, captions, team lists and JSON-LD', () => {
    assert.deepEqual(names('Founded in Sydney in 1991 by sisters Clara and Sophie Vellacourt, the label is known for prints.'),
      ['Clara Vellacourt, Founder', 'Sophie Vellacourt, Founder']);
    assert.deepEqual(names('Our Team Jane Smith Founder & Creative Director Tom Lee Head of Marketing Ana Ng Marketing Manager'),
      ['Jane Smith, Founder', 'Tom Lee, Head of Marketing', 'Ana Ng, Marketing Manager']);
    assert.deepEqual(names('Contact our Creative Director, Lucy Harwood, for collaborations.'), ['Lucy Harwood, Creative Director']);
    assert.deepEqual(names('OUR FOUNDER JANE SMITH'), ['Jane Smith, Founder']);
    assert.deepEqual(names('Joris van Wellinghoven, Founder'), ['Joris van Wellinghoven, Founder']);
    assert.deepEqual(names('Vellacourt’s founder Clara Vellacourt says the collection is about joy.'), ['Clara Vellacourt, Founder']);
    assert.deepEqual(names('', [{ name: 'Ruth Ellingham', title: 'Founder' }, { name: 'Shop Admin', title: 'Owner' }, { name: 'Tom Lee', title: 'Editor' }]),
      ['Ruth Ellingham, Founder']);
  });

  it('ignores credits, sponsors, products and people who have moved on', () => {
    for (const t of [
      'Website designed and developed by Jane Doe Design. Powered by Shopify.',
      'Site by Studio Pip. Photography by Tom Lee.',
      'Principal Sponsor Louis Vuitton. Major Partners Qantas.',
      'Shop the Designer Kids Wear collection now.',
      'The late founder John Citizen established the house in 1950.',
      'Established by an Act of Parliament in 1871, the Gallery holds...',
      'Art Director Jane Doe and stylist Tom Lee shot the campaign.',
      'Founders Circle Gift Membership',
      'Spring Summer 2024 Collection Designer Edit',
    ]) assert.deepEqual(names(t), [], t);
  });

  it('reads the people who commission content: content, social, influencer, digital, PR and events leads', () => {
    assert.deepEqual(names('Our Team. Jane Smith, Head of Content. Tom Lee, Social Media Manager. Sam Wu, Influencer Marketing Manager. '
      + 'Kate Bell, Head of PR. Chloe Adams, E-commerce Manager. Ben Ford, Chief Marketing Officer. Ella Grant, Events Manager. '
      + 'Lucy Harwood, Creative Producer.'), ['Jane Smith, Head of Content', 'Tom Lee, Social Media Manager',
      'Sam Wu, Influencer Marketing Manager', 'Kate Bell, Head of PR', 'Chloe Adams, E-commerce Manager',
      'Ben Ford, Chief Marketing Officer', 'Ella Grant, Events Manager', 'Lucy Harwood, Creative Producer']);
    assert.deepEqual(names('Head of Digital Marketing Chloe Adams leads our online store.'), ['Chloe Adams, Head of Digital Marketing']);
    // One title shared by two or three departments.
    assert.deepEqual(names('Ana Ng, Marketing & Communications Manager'), ['Ana Ng, Marketing & Communications Manager']);
    assert.deepEqual(names('Mia Rossi, Sales and Marketing Manager'), ['Mia Rossi, Sales & Marketing Manager']);
    assert.deepEqual(names('Mia Rossi, Marketing, PR & Events Manager'), ['Mia Rossi, Marketing, PR & Events Manager']);
    assert.deepEqual(names('Mia Rossi — Marketing / PR Manager'), ['Mia Rossi, Marketing & PR Manager']);
    assert.deepEqual(names('Jane Smith, Founder & Creative Director'), ['Jane Smith, Founder']); // unchanged
  });

  it('leaves out wine and music producers, and producers named in a shoot’s credits', () => {
    for (const t of [
      'Jane Smith, Wine Producer at our cellar door.',
      'Tom Lee, Music Producer',
      'Photographer Ana Ng. Stylist Tom Lee. Creative Producer Sam Wu.',
      'Credits: Creative Producer Sam Wu, Photography Tom Lee',
    ]) assert.deepEqual(names(t), [], t);
    assert.equal(people.titleWeight('Wine Producer'), 0);
    assert.equal(people.titleWeight('Music Producer'), 0);
    assert.ok(people.titleWeight('Social Media Manager') > 0);
    assert.ok(people.titleWeight('Head of Content') > people.titleWeight('Social Media Coordinator'));
    assert.ok(people.titleWeight('Marketing & Communications Manager') > 0);
  });

  it('keeps confident names only, most senior first', () => {
    const merged = people.mergePeople([
      people.findPeople('Meet Ksenia Novak, our founder.'), // unknown first name, loosely worded: not enough alone
      people.findPeople('Tom Lee, Marketing Manager. Jane Smith, Founder.'),
    ]);
    assert.deepEqual(merged.map((p) => p.name), ['Jane Smith', 'Tom Lee']);
    const withInbox = people.mergePeople([people.findPeople('Meet Ksenia Novak, our founder.')], [{ email: 'ksenia@novak.com.au' }]);
    assert.deepEqual(withInbox.map((p) => p.name), ['Ksenia Novak']);
  });

  it('matches inboxes to the people they belong to', () => {
    const team = [{ name: 'Jane Smith', title: 'Founder', weight: 100 }, { name: 'Clara Vellacourt', title: 'Founder', weight: 100 }];
    assert.equal(people.personForEmail('jane@brand.com', team)?.name, 'Jane Smith');
    assert.equal(people.personForEmail('jsmith@brand.com', team)?.name, 'Jane Smith');
    assert.equal(people.personForEmail('jane.smith@brand.com', team)?.name, 'Jane Smith');
    assert.equal(people.personForEmail('clara@vellacourt.com', team)?.name, 'Clara Vellacourt');
    assert.equal(people.personForEmail('hello@brand.com', team), null);
    assert.equal(people.personForEmail('janet@brand.com', team), null);
  });

  it('prefers a named person’s own inbox over a generic one, and keeps greetings to the inbox owner', () => {
    const team = people.mergePeople([people.findPeople('Clara Vellacourt, Founder')]);
    const ranked = score.rankEmails([
      { email: 'info@vellacourt.com', via: 'mailto' },
      { email: 'clara@vellacourt.com', via: 'text' },
    ], 'vellacourt.com', [], team);
    assert.equal(ranked[0].email, 'clara@vellacourt.com');
    assert.equal(ranked[0].role, 'personal');
    assert.equal(ranked[0].firstName, 'Clara');
    assert.equal(ranked[0].person.title, 'Founder');
    assert.equal(ranked[1].firstName, null); // info@ is never greeted by the founder's name
    const scored = score.scoreLead({ primaryEmail: ranked[0], sydney: 'high', vertical: 'fashion', keyPerson: team[0], lux: { luxury: [], premium: [], mass: [] } });
    assert.ok(scored.signals.some((s) => /names Clara Vellacourt \(Founder\)/.test(s)), scored.signals.join('; '));
  });
});

describe('backing off busy websites', () => {
  it('pauses a host that rate-limits, honouring Retry-After, and clears it after a success', () => {
    fetcher.resetHostBackoff();
    const t0 = 1_000_000;
    assert.equal(fetcher.noteHostResponse('shop.example', 429, '3', t0), 3000);
    assert.equal(fetcher.hostWaitMs('shop.example', t0 + 1000), 2000);
    assert.equal(fetcher.hostWaitMs('other.example', t0), 0);
    fetcher.noteHostResponse('shop.example', 200, null, t0 + 4000);
    assert.equal(fetcher.hostWaitMs('shop.example', t0 + 4000), 0);
  });

  it('backs off further on repeated 429s and caps the pause', () => {
    fetcher.resetHostBackoff();
    const t0 = 2_000_000;
    const first = fetcher.noteHostResponse('busy.example', 503, null, t0);
    const second = fetcher.noteHostResponse('busy.example', 503, null, t0);
    assert.ok(second > first, `${second} > ${first}`);
    assert.equal(fetcher.noteHostResponse('busy.example', 429, '86400', t0), 120_000);
  });

  it('leaves a host alone for a while after it keeps refusing', () => {
    fetcher.resetHostBackoff();
    const t0 = 3_000_000;
    fetcher.noteHostResponse('waf.example', 403, null, t0);
    fetcher.noteHostResponse('waf.example', 403, null, t0);
    assert.equal(fetcher.hostWaitMs('waf.example', t0), 0); // one or two refusals can be a single page
    fetcher.noteHostResponse('waf.example', 403, null, t0);
    assert.equal(fetcher.hostWaitMs('waf.example', t0), 10 * 60_000);
    fetcher.resetHostBackoff();
  });
});

describe('the public repository', () => {
  it("doesn't name the sender or give their mobile number (they live in Settings)", async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const nodeCrypto = await import('node:crypto');
    const hash = (v) => nodeCrypto.createHash('sha256').update(v).digest('hex');
    // Hashes, so this test doesn't name them either: the surname, and the mobile number in its three usual forms.
    const surname = '078fae80f30dc8c8a0c522f9c1db06059212785e24b5f8637be91dc9ee0d2fcd';
    const mobile = new Set(['4df8144965de26f4d3b23db3071d5aa6c52369935e7a9cbfbb329e0b9ff4aa2c',
      'c36d500cb5a380cf31834c8313a46581181fa7816775ed057596346309475fb3', 'd221f2fd3e59acf85b68808f51c15ad8d05bb867e289b9d3211a7134dbacd16c']);
    const root = path.resolve(import.meta.dirname, '..', '..');
    const files = [];
    const walk = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (['node_modules', 'dist', '.git'].includes(e.name)) continue;
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full);
        else if (/\.(js|jsx|mjs|cjs|json|md|sql|css|html|liquid|example|ya?ml|txt)$/.test(e.name)) files.push(full);
      }
    };
    for (const d of ['backend/src', 'backend/test', 'frontend/src', 'docs', '.github']) if (fs.existsSync(path.join(root, d))) walk(path.join(root, d));
    for (const f of ['README.md', 'CLAUDE.md', '.env.example']) if (fs.existsSync(path.join(root, f))) files.push(path.join(root, f));
    assert.ok(files.length > 50, `${files.length} files`);
    const found = [];
    for (const file of files) {
      const text = fs.readFileSync(file, 'utf8');
      for (const w of new Set(text.toLowerCase().match(/[a-z]{6,12}/g) || [])) if (hash(w) === surname) found.push(`${path.relative(root, file)}: the sender's surname`);
      for (const run of text.replace(/(?<=\d)[\s().-]+(?=\d)/g, '').match(/\d{9,}/g) || []) {
        for (let len = 9; len <= 11; len += 1) {
          for (let i = 0; i + len <= run.length; i += 1) if (mobile.has(hash(run.slice(i, i + len)))) found.push(`${path.relative(root, file)}: the sender's mobile`);
        }
      }
    }
    assert.deepEqual([...new Set(found)], []);
  });

  it('tests name invented people, not real ones', async () => {
    const fs = await import('node:fs');
    const nodeCrypto = await import('node:crypto');
    const hash = (v) => nodeCrypto.createHash('sha256').update(v).digest('hex');
    // Real founders, and a made-up address for one of them, that these tests once used (as hashes).
    const real = new Set(['3325bde124f5bff7bb1ba879319b9b3887b3f1c4c39fcaf5d0b8371348609e69', '437ab743a3bbe00949f67c9779002b21d2bf19b109bd78cc120c556a11dd7f99',
      '10b612b3d44bcccf410a083cb18c20e004a126d7e17812f95cb32c91b7630399', 'ada70da60846b70fe7ed346084e973e16988bd741392d16253f37f8bdea5e0c0',
      'd9469151e2695aabd5c487541f4b781af967055fc9fddf86e014418a59221b2e', '9eeab1625355400079bb687668fefcc21687146d9b53e8684e98c0911e6e34a3']);
    for (const file of ['unit.test.js', 'integration.test.js']) {
      const text = fs.readFileSync(new URL(file, import.meta.url), 'utf8').toLowerCase();
      const words = text.match(/[a-z0-9.@-]+/g) || [];
      let hits = 0;
      words.forEach((w, i) => {
        for (const v of [w, `${w} ${words[i + 1]}`, `${w} ${words[i + 1]} ${words[i + 2]}`]) if (real.has(hash(v))) hits += 1;
      });
      assert.equal(hits, 0, `${file} names a real person`);
    }
  });
});

describe('CSV exports', () => {
  it("can't carry spreadsheet formulas, but keep phone numbers as they are", async () => {
    const { stringifyCsv } = await import('../src/utils/csv.js');
    const risky = ['=HYPERLINK("https://evil.example","Click")', '@SUM(A1:A2)', "+cmd|' /C calc'!A0", "-2+3+cmd|' /C calc'!A0",
      '\t=1+1', '\r=1+1', ' =IMPORTXML("https://evil.example","//a")'];
    const plain = ['+61 2 9000 0000', '(02) 9000 0000', '-', 'Maison Aurelle', 'Jo-Anne', 'hello@brand.com.au', ''];
    const csv = stringifyCsv([...risky, ...plain].map((v) => ({ value: v, score: -3 })), ['value', 'score']);
    const { parseCsv } = await import('../src/utils/csv.js');
    const back = parseCsv(Buffer.from(csv)).map((r) => r.value);
    risky.forEach((v, i) => assert.equal(back[i], `'${v}`.trim(), JSON.stringify(v)));
    plain.forEach((v, i) => assert.equal(back[risky.length + i], v, v));
    assert.match(csv, /,-3\n/, 'numbers stay numbers');
  });

  it('write dates as a readable time in Sydney, not milliseconds since 1970', async () => {
    const { stringifyCsv } = await import('../src/utils/csv.js');
    const rows = [
      { company: 'Summer', created_at: new Date('2026-12-17T07:30:00+11:00') }, // daylight saving (+11)
      { company: 'Winter', created_at: new Date('2026-07-01T09:05:00+10:00') }, // standard time (+10)
      { company: 'Unknown', created_at: null },
    ];
    assert.equal(stringifyCsv(rows, ['company', 'created_at']),
      'company,created_at\nSummer,2026-12-17 07:30\nWinter,2026-07-01 09:05\nUnknown,\n');
    assert.equal(stringifyCsv(rows.slice(0, 1), ['created_at'], { header: false, timeZone: 'UTC' }), '2026-12-16 20:30\n',
      'the studio can choose another time zone in Settings');
  });
});

describe('the crawler only reaches public websites', () => {
  it('knows private, loopback, link-local and reserved addresses', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0',
      '224.0.0.1', '255.255.255.255', '::1', '::', '::ffff:127.0.0.1', '::ffff:7f00:1', 'fd12:3456::1', 'fe80::1',
      '64:ff9b::127.0.0.1', '64:ff9b::a00:5', '[::1]', 'not-an-ip']) assert.equal(fetcher.isPrivateAddress(ip), true, ip);
    for (const ip of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '100.128.0.1', '::ffff:8.8.8.8', '2606:4700::6810:84e5', '64:ff9b::8.8.8.8']) {
      assert.equal(fetcher.isPrivateAddress(ip), false, ip);
    }
  });

  it('refuses internal names and addresses, and names that resolve to them', async () => {
    const lookup = async (host) => {
      const table = { 'brand.example.com': ['93.184.216.34'], 'rebound.example.com': ['10.0.0.5'], 'mixed.example.com': ['93.184.216.34', '127.0.0.1'], 'v6.example.com': ['2606:4700::1'] };
      if (!table[host]) throw Object.assign(new Error('not found'), { code: 'ENOTFOUND' });
      return table[host].map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
    };
    const problem = (url) => fetcher.addressProblem(url, { lookup });
    assert.equal(await problem('https://brand.example.com/about'), null);
    assert.equal(await problem('https://v6.example.com/'), null);
    for (const url of ['http://rebound.example.com/', 'http://mixed.example.com/', 'http://localhost:4000/', 'http://LOCALHOST./',
      'http://postgres:5432/', 'http://api.railway.internal/', 'http://printer.local/', 'http://127.1/', 'http://0x7f.1/',
      'http://2130706433/', 'http://[::1]:8080/', 'http://[::ffff:127.0.0.1]/', 'http://169.254.169.254/latest/meta-data/']) {
      assert.equal(await problem(url), 'blocked_address', url);
    }
    assert.equal(await problem('https://nowhere.example.com/'), 'enotfound');
    for (const url of ['ftp://brand.example.com/', 'data:text/html,hi', 'file:///etc/passwd', 'not a url']) assert.equal(await problem(url), 'bad_url', url);
  });

  it('checks every redirect, and keeps cookies and API keys on the site they were meant for', async () => {
    const http = await import('node:http');
    const serve = (handler) => new Promise((resolve) => {
      const s = { hits: [], server: null };
      s.server = http.createServer((req, res) => {
        let body = '';
        req.on('data', (d) => { body += d; });
        req.on('end', () => { s.hits.push({ method: req.method, url: req.url, headers: req.headers, body }); handler(req, res); });
      });
      s.server.listen(0, '127.0.0.1', () => { s.origin = `http://127.0.0.1:${s.server.address().port}`; resolve(s); });
    });
    const page = (res, title) => res.writeHead(200, { 'content-type': 'text/html' }).end(`<title>${title}</title>`);
    // Something on this machine that no website should be able to reach, like the database or Railway's network.
    const internal = await serve((_req, res) => page(res, 'internal'));
    const other = await serve((_req, res) => page(res, 'other brand'));
    const brand = await serve((req, res) => {
      const go = (status, to) => res.writeHead(status, { location: to }).end();
      if (req.url === '/') return go(301, '/home');
      if (req.url === '/home') return page(res, 'brand home');
      if (req.url === '/to-internal') return go(302, `${internal.origin}/admin`);
      if (req.url === '/to-metadata') return go(302, 'http://169.254.169.254/latest/meta-data/');
      if (req.url === '/to-other') return go(307, `${other.origin}/landing`);
      if (req.url === '/form') return go(303, '/thanks');
      if (req.url === '/thanks') return page(res, 'thanks');
      if (req.url.startsWith('/loop')) return go(302, `/loop${Number(req.url.slice(5) || 0) + 1}`);
      return res.writeHead(404).end();
    });
    fetcher.allowTestOrigin(brand.origin);
    fetcher.allowTestOrigin(other.origin);
    try {
      const home = await fetcher.fetchText(`${brand.origin}/`);
      assert.equal(home.ok, true, home.error);
      assert.equal(home.url, `${brand.origin}/home`, 'the final address is the page the redirect led to');
      assert.match(home.text, /brand home/);

      for (const path of ['/to-internal', '/to-metadata']) {
        const r = await fetcher.fetchText(`${brand.origin}${path}`);
        assert.equal(r.ok, false, path);
        assert.equal(r.error, 'blocked_address', path);
      }
      const direct = await fetcher.fetchText(`${internal.origin}/admin`);
      assert.equal(direct.error, 'blocked_address');
      assert.equal(internal.hits.length, 0, 'nothing on this machine was asked for anything');

      const secret = { Cookie: 'session=abc', 'X-Goog-Api-Key': 'key-123', 'X-Subscription-Token': 'tok-456' };
      const moved = await fetcher.fetchText(`${brand.origin}/to-other`, { headers: secret });
      assert.equal(moved.ok, true, moved.error);
      assert.equal(moved.url, `${other.origin}/landing`);
      assert.equal(brand.hits.at(-1).headers.cookie, 'session=abc', 'the site the headers were meant for gets them');
      const sent = other.hits.at(-1).headers;
      assert.equal(sent.cookie, undefined);
      assert.equal(sent['x-goog-api-key'], undefined);
      assert.equal(sent['x-subscription-token'], undefined);
      assert.match(sent['user-agent'], /\S/, 'ordinary browser headers still go');

      const posted = await fetcher.fetchText(`${brand.origin}/form`, { method: 'POST', body: 'a=1', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
      assert.equal(posted.ok, true, posted.error);
      assert.deepEqual([brand.hits.at(-1).method, brand.hits.at(-1).body], ['GET', ''], 'a 303 carries on as a GET without the form');

      const loop = await fetcher.fetchText(`${brand.origin}/loop`);
      assert.equal(loop.error, 'too_many_redirects');
      assert.ok(brand.hits.filter((h) => h.url.startsWith('/loop')).length <= 11);
    } finally {
      for (const s of [brand, other, internal]) s.server.close();
    }
  });
});

const builderMod = await import('../src/email/builder.js');
const compose = await import('../src/email/compose.js');
const mailbox = await import('../src/email/mailbox.js');

describe('RawLeads-style builder emails, made safe to send', () => {
  const settings = { sender: { signature: 'Alex\nHuman Studios' }, compliance: { include_opt_out: true, opt_out_text: 'Not for you? Reply "unsubscribe".' } };
  const design = {
    subject: 'For {{business}}',
    blocks: [
      { type: 'text', textType: 'h2', content: 'Hi {{name}}' },
      { type: 'text', content: 'We loved <b>this</b> & that.' },
      { type: 'button', content: 'Bad', url: 'javascript:alert(1)' },
      { type: 'button', content: 'See our work', url: 'https://humanstudios.co/work' },
      { type: 'image', src: 'http://example.com/x.png' },
      { type: 'spacer', height: 9999 },
      { type: 'script', content: '<script>' },
    ],
    style: { textColor: 'red;background:url(x)', font: 'Comic Sans' },
    logo: { enabled: true, src: 'https://humanstudios.co/logo.png' },
    footer: { enabled: true, content: '{{company}} · Sydney' },
  };
  const lead = { ...compose.SAMPLE_LEAD, company: 'Oud & <Ember>', first_name: null };
  const out = compose.renderStep({
    step: { step_order: 1, subject: '', body_text: '', builder: design }, lead, campaign: { format: 'plain' }, settings,
    sender: { name: 'Human Studios' }, unsubscribeUrl: 'https://outreach.example.test/u/tok',
  });

  it('escapes text and merged lead data, and drops unknown blocks', () => {
    assert.match(out.html, /We loved &lt;b&gt;this&lt;\/b&gt; &amp; that\./);
    assert.match(out.html, /Hi Oud &amp; &lt;Ember&gt;/);
    assert.ok(!out.html.includes('<script'));
    assert.equal(out.subject, 'For Oud & <Ember>');
  });
  it('keeps only safe links and https images, and clamps styles', () => {
    assert.ok(!out.html.includes('javascript:'));
    assert.ok(out.html.includes('href="https://humanstudios.co/work"'));
    assert.ok(!out.html.includes('http://example.com/x.png'), 'http images are dropped');
    assert.ok(out.html.includes('https://humanstudios.co/logo.png'));
    assert.equal(out.images, 1);
    assert.ok(!out.html.includes('url(x)'));
    assert.ok(out.html.includes('height:160px'), 'spacer height is clamped');
    assert.ok(out.html.includes('Helvetica, Arial, sans-serif'), 'unknown fonts fall back');
  });
  it('always adds the signature, the opt-out and a working unsubscribe link, never a RawLeads footer', () => {
    assert.ok(out.html.includes('Alex<br>Human Studios'));
    assert.ok(out.html.includes('Not for you? Reply &quot;unsubscribe&quot;.'));
    assert.ok(out.html.includes('href="https://outreach.example.test/u/tok"'));
    assert.ok(!/rawleads/i.test(out.html));
    assert.match(out.text, /See our work: https:\/\/humanstudios\.co\/work/);
    assert.match(out.text, /See our work: https:\/\/humanstudios\.co\/work/);
    assert.match(out.text, /· Sydney\n\nAlex\nHuman Studios\n\nNot for you/);
    assert.ok(!out.text.includes('-- '));
    assert.match(out.text, /Not for you\? Reply "unsubscribe"\.$/);
  });
  const lum = (h) => {
    const x = h.replace('#', '').length === 3 ? h.replace('#', '').split('').map((c) => c + c).join('') : h.replace('#', '');
    return [0, 2, 4].map((i) => parseInt(x.slice(i, i + 2), 16) / 255)
      .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  it('keeps the opt-out line and the Unsubscribe link readable (4.5:1) on the email’s own background', () => {
    // They were #8a8378 whatever the background: 3.35:1 on the Human Studios cream. Now the quietest grey that reads.
    for (const bgColor of ['#f5f2ec', '#ffffff', '#eef1ea', '#0b0f1a', '#000', '#555555', '#808080', '#d86c2d']) {
      const mail = compose.renderStep({
        step: { step_order: 1, subject: '', body_text: '', builder: { ...design, style: { ...design.style, bgColor } } }, lead, campaign: { format: 'plain' }, settings,
        sender: { name: 'Human Studios' }, unsubscribeUrl: 'https://outreach.example.test/u/tok',
      });
      assert.ok(mail.html.includes(`background:${bgColor}"`), `the email's background is ${bgColor}`);
      const line = (mail.html.match(/font-size:11px;line-height:1\.5;color:(#[0-9a-f]{3,6})">Not for you/i) || [])[1];
      const link = (mail.html.match(/u\/tok" style="color:(#[0-9a-f]{3,6});/i) || [])[1];
      assert.ok(line && link, `the opt-out line and the link on ${bgColor}`);
      for (const [what, ink] of [['opt-out line', line], ['Unsubscribe link', link]]) {
        assert.ok(ratio(ink, bgColor) >= 4.5, `${what} ${ink} on ${bgColor}: ${ratio(ink, bgColor).toFixed(2)}:1`);
      }
    }
    assert.equal(builderMod.smallPrintOn('#f5f2ec'), '#6e675d', 'a warm grey on the cream, not black');
  });
  it('keeps the Builder’s own footer line readable (4.5:1) on the card, or on the background when the card is off', () => {
    // It was white at 35% on any card: invisible on the Human Studios design's white card.
    const solid = (ink, ground) => {
      const m = /^rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)$/.exec(ink);
      if (!m) return ink;
      const g = ground.replace('#', '');
      const back = [0, 2, 4].map((i) => parseInt(g.slice(i, i + 2), 16));
      return `#${[1, 2, 3].map((k, i) => Math.round(Number(m[k]) * Number(m[4]) + back[i] * (1 - Number(m[4]))).toString(16).padStart(2, '0')).join('')}`;
    };
    const cases = [
      [true, '#ffffff', '#f5f2ec'], [true, '#111827', '#0b0f1a'], [true, '#eef1ea', '#000000'], [true, '#d86c2d', '#ffffff'],
      [false, '#ffffff', '#f5f2ec'], [false, '#111827', '#ffffff'], [false, '#ffffff', '#0b0f1a'],
    ];
    for (const [cardEnabled, cardColor, bgColor] of cases) {
      const mail = compose.renderStep({
        step: { step_order: 1, subject: '', body_text: '', builder: { ...design, style: { ...design.style, cardEnabled, cardColor, bgColor } } }, lead, campaign: { format: 'plain' }, settings,
        sender: { name: 'Human Studios' }, unsubscribeUrl: 'https://outreach.example.test/u/tok',
      });
      const ground = cardEnabled ? cardColor : bgColor;
      const line = mail.html.match(/padding-top:14px;[^"]*font-size:12px;color:([^;"]+);line-height:1\.6">Oud &amp; &lt;Ember&gt; · Sydney</);
      assert.ok(line, `the footer line on ${ground}`);
      const ink = solid(line[1], ground);
      assert.ok(ratio(ink, ground) >= 4.5, `footer line ${line[1]} on ${ground}: ${ratio(ink, ground).toFixed(2)}:1`);
    }
  });
  it('reports merge tags with no value, including tags inside blocks', () => {
    const step = { step_order: 1, subject: 'x', body_text: '', builder: { blocks: [{ type: 'text', content: 'Hi {{first_name}}' }] } };
    assert.deepEqual(compose.missingTagsFor(step, lead), ['first_name']);
    assert.equal(builderMod.cleanBuilder('not json'), null);
    assert.equal(builderMod.cleanBuilder({ rawMode: true }), null);
  });
  it('fills the RawLeads merge tags from Human Studios leads', () => {
    const d = compose.mergeData({ company: 'Goldfield & Banks', suburb: 'Darlinghurst', vertical: 'fragrance', category: 'Niche fragrance house', instagram: 'https://www.instagram.com/goldfieldandbanks/' });
    assert.equal(d.name, 'Goldfield & Banks');
    assert.equal(d.business, 'Goldfield & Banks');
    assert.equal(d.location, 'Darlinghurst');
    assert.equal(d.niche, 'Niche fragrance house');
    assert.equal(d.ig_handle, '@goldfieldandbanks');
    assert.equal(compose.mergeData({ company: 'X', first_name: 'Sarah' }).name, 'Sarah');
    assert.equal(compose.instagramHandle('https://instagram.com/p/abc123'), null);
  });
});

describe('the designed email format', () => {
  const lum = (h) => {
    const x = h.replace('#', '').length === 3 ? h.replace('#', '').split('').map((c) => c + c).join('') : h.replace('#', '');
    return [0, 2, 4].map((i) => parseInt(x.slice(i, i + 2), 16) / 255)
      .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

  it('keeps its footer and Unsubscribe link readable (4.5:1) on its white card', () => {
    // Both were #8a8a8a: 3.45:1, at 11px.
    const html = renderDesignedHtml({
      bodyText: 'Hi,\n\nA thought.\n\nBest,', signature: 'Alex\nHuman Studios',
      optOut: 'Not for you? Reply "unsubscribe".', unsubscribeUrl: 'https://outreach.example.test/u/tok',
    });
    const card = (html.match(/max-width:600px;background:(#[0-9a-f]{3,6})"/i) || [])[1];
    const footer = (html.match(/font-size:11px;line-height:1\.5;color:(#[0-9a-f]{3,6})">Not for you/i) || [])[1];
    const link = (html.match(/u\/tok" style="color:(#[0-9a-f]{3,6})"/i) || [])[1];
    assert.ok(card && footer && link, 'the card, the footer and the link have colours');
    for (const [what, ink] of [['footer', footer], ['Unsubscribe link', link]]) {
      assert.ok(ratio(ink, card) >= 4.5, `${what} ${ink} on ${card}: ${ratio(ink, card).toFixed(2)}:1`);
    }
    // And every other text on the card: the wordmark, the email and the signature.
    const inks = [...html.matchAll(/[;"]color:(#[0-9a-f]{3,6})/gi)].map((m) => m[1]);
    assert.ok(inks.length >= 5, inks.join(' '));
    for (const ink of inks) assert.ok(ratio(ink, card) >= 4.5, `${ink} on ${card}: ${ratio(ink, card).toFixed(2)}:1`);
  });
});

describe('Gmail app-password connection', () => {
  const form = { smtp_host: 'smtp.gmail.com', smtp_port: 587, smtp_user: 'Hello@HumanStudios.co', smtp_from_email: 'hello@humanstudios.co', smtp_pass: 'abcd efgh ijkl mnop' };

  it('only accepts hello@humanstudios.co, and strips the spaces Google shows in app passwords', () => {
    const ok = mailbox.readMailForm(form);
    assert.equal(ok.error, undefined);
    assert.equal(ok.values.username, 'hello@humanstudios.co');
    assert.equal(ok.values.password, 'abcdefghijklmnop');
    assert.equal(ok.values.imap_host, 'imap.gmail.com');
    assert.equal(ok.values.imap_port, 993);
    assert.equal(ok.values.smtp_secure, false);
    assert.match(mailbox.readMailForm({ ...form, smtp_user: 'me@gmail.com' }).error, /only go out from hello@humanstudios\.co/);
    assert.match(mailbox.readMailForm({ ...form, smtp_from_email: 'other@humanstudios.co' }).error, /only go out from/);
    assert.match(mailbox.readMailForm({ ...form, smtp_pass: '' }).error, /app password/);
    assert.equal(mailbox.readMailForm({ ...form, smtp_port: 465 }).values.smtp_secure, true);
  });
  it('a blank password keeps the saved one', () => {
    const existing = { password_enc: crypto.encrypt('savedpassword123') };
    assert.equal(mailbox.readMailForm({ ...form, smtp_pass: '' }, existing).values.password, 'savedpassword123');
  });
  it('never sends the password without TLS to a remote server', () => {
    const o = mailbox.smtpOptions({ smtp_host: 'smtp.gmail.com', smtp_port: 587, smtp_secure: false, username: 'hello@humanstudios.co' }, 'x');
    assert.equal(o.requireTLS, true);
    assert.equal(o.tls, undefined, 'certificates are always checked');
    assert.equal(mailbox.smtpOptions({ smtp_host: 'smtp.gmail.com', smtp_port: 465, smtp_secure: true }, 'x').secure, true);
  });
  it('explains Google’s errors in plain words', () => {
    const e534 = mailbox.mailErrorFrom({ responseCode: 534, response: '534-5.7.9 Application-specific password required.' });
    assert.ok(e534.reconnect);
    assert.match(e534.message, /app password/);
    assert.ok(mailbox.mailErrorFrom({ code: 'EAUTH', responseCode: 535, response: '535-5.7.8 Username and Password not accepted.' }).reconnect);
    assert.ok(mailbox.mailErrorFrom({ responseCode: 550, response: '550 5.4.5 Daily user sending limit exceeded.' }).dailyLimit);
    assert.ok(mailbox.mailErrorFrom({ code: 'ETIMEDOUT', message: 'Connection timeout' }).retryable);
    assert.ok(mailbox.mailErrorFrom({ responseCode: 421, response: '421 Try again later' }).retryable);
  });
  it('tells a mail server that can’t be reached at all apart from a wrong password', () => {
    // nodemailer's shapes: a connect timeout, a refused port, a silent server, a refused login.
    const connectTimeout = Object.assign(new Error('Connection timeout'), { code: 'ETIMEDOUT', timeoutType: 'CONNECT_TIMEOUT', command: 'CONN' });
    assert.equal(mailbox.connectFailure(connectTimeout), 'timeout');
    assert.equal(mailbox.connectFailure({ code: 'ESOCKET', originalCode: 'ECONNREFUSED', message: 'connect ECONNREFUSED' }), 'refused');
    assert.equal(mailbox.connectFailure({ code: 'ESOCKET', originalCode: 'ENETUNREACH' }), 'unreachable');
    assert.equal(mailbox.connectFailure({ code: 'ETIMEDOUT', timeoutType: 'GREETING_TIMEOUT', message: 'Greeting never received' }), null);
    assert.equal(mailbox.connectFailure({ code: 'EAUTH', responseCode: 535, response: '535 not accepted' }), null);
    assert.equal(mailbox.connectFailure({ code: 'ESOCKET', originalCode: 'ECONNRESET' }), null);
    // imapflow's shapes.
    assert.equal(mailbox.connectFailure({ code: 'CONNECT_TIMEOUT', message: 'Failed to establish connection in required time' }), 'timeout');
    assert.equal(mailbox.connectFailure({ authenticationFailed: true, responseText: 'Invalid credentials' }), null);

    const e = mailbox.mailErrorFrom(connectTimeout);
    assert.equal(e.blocked, 'timeout');
    assert.ok(e.retryable);
    assert.match(e.message, /blocking outgoing email ports/);
  });
  it('explains blocked email ports, and whether the app password itself is right', () => {
    const acct = { smtp_host: 'smtp.gmail.com', smtp_port: 587, imap_host: 'imap.gmail.com', imap_port: 993 };
    const blocked = { ok: false, error: 'Couldn’t connect to the mail server: Connection timeout.', blocked: 'timeout' };
    // Railway, IMAP fine: the password is right, only sending is blocked.
    let m = mailbox.explainFailedCheck({ smtp: blocked, imap: { ok: true } }, acct, { railway: true });
    assert.match(m, /^Your app password is right: Gmail accepted it for reading the inbox\./);
    assert.match(m, /smtp\.gmail\.com, port 587\): the connection timed out/);
    assert.match(m, /Railway blocks outgoing email ports on its Free, Trial and Hobby plans/);
    assert.match(m, /Sign in with Google/);
    assert.match(m, /Pro plan/);
    // Elsewhere, both servers unreachable: Google never saw the password.
    m = mailbox.explainFailedCheck({ smtp: { ...blocked, blocked: 'refused' }, imap: { ok: false, blocked: 'refused', error: 'x' } }, acct, { railway: false });
    assert.match(m, /can’t connect to Gmail’s mail servers \(smtp\.gmail\.com, port 587, and imap\.gmail\.com, port 993\): the connection was refused\. Google never saw the password\./);
    assert.match(m, /blocking outgoing email \(SMTP\) connections\. Use “Sign in with Google” instead/);
    assert.doesNotMatch(m, /Railway/);
    // A wrong password shows up on the IMAP side.
    m = mailbox.explainFailedCheck({ smtp: blocked, imap: { ok: false, authFailed: true, error: 'no' } }, acct, { railway: true });
    assert.match(m, /Separately, Google didn’t accept this app password for reading the inbox/);
    // Not a connection problem: Google's own answer, unchanged.
    const auth = { ok: false, error: 'Google didn’t accept the app password.', blocked: null };
    assert.equal(mailbox.explainFailedCheck({ smtp: auth, imap: { ok: false } }, acct, { railway: true }), auth.error);
  });
  it('checks whether the sending server can be reached at all, without sending anything', async () => {
    const net = await import('node:net');
    const { smtpReachability } = await import('../src/email/reachability.js');
    let received = '';
    const server = net.createServer((s) => { s.on('data', (d) => { received += d; }); s.end(); });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const open = server.address().port;
    const closed = await new Promise((r) => { const t = net.createServer().listen(0, '127.0.0.1', () => { const p = t.address().port; t.close(() => r(p)); }); });
    try {
      const ok = await smtpReachability({ host: '127.0.0.1', ports: [closed, open], fresh: true });
      assert.equal(ok.reachable, true);
      assert.deepEqual(ok.ports.map((p) => p.ok), [false, true]);
      const no = await smtpReachability({ host: '127.0.0.1', ports: [closed], fresh: true });
      assert.equal(no.reachable, false);
      assert.equal(no.reason, 'refused');
      assert.equal(no.reasonText, 'the connection was refused');
      assert.equal(received, '', 'nothing is sent');
    } finally {
      server.close();
    }
  });
  it('trusts "no reply yet" only when the inbox was read in the last 3 hours', () => {
    const now = new Date('2026-12-11T00:00:00Z');
    assert.equal(mailbox.inboxFresh({ lastSyncAt: null }, now), false);
    assert.equal(mailbox.inboxFresh({ lastSyncAt: new Date(now - 3600e3) }, now), true);
    assert.equal(mailbox.inboxFresh({ lastSyncAt: new Date(now - 4 * 3600e3) }, now), false);
  });
});

describe('send queue estimate', () => {
  const s = { ...SENDING, daily_cap: 40, warmup_enabled: true, warmup_start_cap: 10, warmup_increment: 3 };
  it('walks forward through sending days with the warm-up ramp', () => {
    const fri11am = new Date('2026-12-11T00:00:00Z');
    assert.deepEqual(policy.estimateFinish(5, s, { sentToday: 0, sendingDays: 0 }, fri11am), { date: '2026-12-11', days: 1, startsToday: true });
    // 10 today, then Mon 13, Tue 16, Wed 19, Thu 22.
    assert.deepEqual(policy.estimateFinish(60, s, { sentToday: 0, sendingDays: 0 }, fri11am), { date: '2026-12-17', days: 5, startsToday: true });
    const fri6pm = new Date('2026-12-11T07:00:00Z');
    assert.equal(policy.estimateFinish(5, s, { sentToday: 10, sendingDays: 0 }, fri6pm).date, '2026-12-14');
    assert.equal(policy.estimateFinish(0, s, {}, fri11am), null);
  });
});

describe('days off: NSW public holidays and the Christmas break', () => {
  const OFF = { ...SENDING, skip_public_holidays: true, quiet_enabled: true, quiet_start: '12-22', quiet_end: '01-05' };
  const HOLIDAYS_ONLY = { ...OFF, quiet_enabled: false };
  const dates = (y) => [...policy.nswPublicHolidays(y).keys()];

  it('works out Easter', () => {
    assert.deepEqual(policy.easterSunday(2026), { month: 4, day: 5 });
    assert.deepEqual(policy.easterSunday(2027), { month: 3, day: 28 });
    assert.deepEqual(policy.easterSunday(2025), { month: 4, day: 20 });
  });

  it('lists the NSW public holidays, with the extra weekday when one falls on a weekend', () => {
    assert.deepEqual(dates(2026), [
      '2026-01-01', '2026-01-26', '2026-04-03', '2026-04-04', '2026-04-05', '2026-04-06', '2026-04-25',
      '2026-06-08', '2026-10-05', '2026-12-25', '2026-12-26', '2026-12-28',
    ]);
    // Christmas on a Saturday: Monday 27 and Tuesday 28 are holidays too.
    assert.ok(['2027-12-25', '2027-12-26', '2027-12-27', '2027-12-28'].every((d) => dates(2027).includes(d)));
    // Christmas on a Sunday: Boxing Day is the Monday, and Tuesday 27 is added.
    assert.ok(['2022-12-26', '2022-12-27'].every((d) => dates(2022).includes(d)));
    assert.ok(dates(2022).includes('2022-01-03'), 'New Year’s Day on a Saturday adds the Monday');
    assert.ok(dates(2023).includes('2023-01-02'), 'New Year’s Day on a Sunday adds the Monday');
    assert.ok(dates(2025).includes('2025-01-27') && !dates(2025).includes('2025-01-26'), 'Australia Day moves to the Monday');
    assert.ok(!dates(2026).includes('2026-04-27'), 'no substitute for Anzac Day in NSW');
    assert.ok(!dates(2026).some((d) => d.startsWith('2026-08')), 'the August Bank Holiday only closes banks');
  });

  it('treats the Christmas break as one period across the new year', () => {
    assert.equal(policy.inQuietPeriod(12, 22, OFF), true);
    assert.equal(policy.inQuietPeriod(1, 5, OFF), true);
    assert.equal(policy.inQuietPeriod(12, 21, OFF), false);
    assert.equal(policy.inQuietPeriod(1, 6, OFF), false);
    assert.equal(policy.inQuietPeriod(7, 8, { quiet_enabled: true, quiet_start: '07-01', quiet_end: '07-14' }), true);
    assert.equal(policy.inQuietPeriod(12, 25, { ...OFF, quiet_enabled: false }), false);
    assert.equal(policy.monthDayLabel('01-05'), '5 Jan');
  });

  it('keeps the window shut on days off and opens it on the next working day', () => {
    const xmasBreak = policy.windowInfo(new Date('2026-12-22T00:00:00Z'), OFF); // Tue 22 Dec, 11:00
    assert.equal(xmasBreak.open, false);
    assert.equal(xmasBreak.dayOff, 'Christmas break (no sending 22 Dec – 5 Jan)');
    assert.equal(xmasBreak.nextOpen.toISOString(), '2027-01-05T21:30:00.000Z'); // Wed 6 Jan, 08:30
    const boxing = policy.windowInfo(new Date('2026-12-27T23:00:00Z'), HOLIDAYS_ONLY); // Mon 28 Dec, 10:00
    assert.equal(boxing.open, false);
    assert.equal(boxing.dayOff, 'Boxing Day (additional day) (NSW public holiday)');
    assert.equal(boxing.nextOpen.toISOString(), '2026-12-28T21:30:00.000Z'); // Tue 29 Dec
    const workday = policy.windowInfo(new Date('2026-12-20T23:00:00Z'), OFF); // Mon 21 Dec, 10:00
    assert.equal(workday.open, true);
    assert.equal(workday.dayOff, null);
    assert.equal(policy.windowInfo(new Date('2026-04-05T23:00:00Z'), HOLIDAYS_ONLY).dayOff, 'Easter Monday (NSW public holiday)');
  });

  it('moves follow-ups past holidays and the break', () => {
    const at = policy.followUpTime(new Date('2026-12-20T23:00:00Z'), 3, OFF); // due Thu 24 Dec
    assert.equal(sydneyParts(at).dateKey, '2027-01-06');
    const easter = policy.followUpTime(new Date('2026-03-31T23:00:00Z'), 2, HOLIDAYS_ONLY); // due Fri 3 Apr (Good Friday)
    assert.equal(sydneyParts(easter).dateKey, '2026-04-07'); // Easter Monday is off too
  });

  it('leaves days off out of the queue estimate', () => {
    const s = { ...OFF, daily_cap: 40, warmup_enabled: false, warmup_start_cap: 10, warmup_increment: 3 };
    // Fri 18 Dec, 11:00: 40 today, 40 on Mon 21, then nothing until Wed 6 Jan.
    assert.deepEqual(policy.estimateFinish(100, s, { sentToday: 0, warmDays: 10 }, new Date('2026-12-18T00:00:00Z')), { date: '2027-01-06', days: 3, startsToday: true });
  });
});

describe('volume only rises gradually', () => {
  const s = { daily_cap: 40, warmup_enabled: true, warmup_start_cap: 10, warmup_increment: 3 };

  it('restarts the warm-up after two weeks or more without sending', () => {
    const days = [{ date: '2026-11-01', n: 30 }, { date: '2026-11-20', n: 12 }, { date: '2026-11-23', n: 15 }, { date: '2026-12-01', n: 9 }];
    assert.deepEqual(policy.sendingHistory(days, '2026-12-10'), { warmDays: 3, recentPeak: 9, restarted: true, lastSentDate: '2026-12-01' });
    // 14 days off is fine; from the 15th the ramp starts again.
    assert.equal(policy.sendingHistory([{ date: '2026-12-01', n: 40 }], '2026-12-15').warmDays, 1);
    assert.equal(policy.sendingHistory([{ date: '2026-12-01', n: 40 }], '2026-12-16').warmDays, 0);
    assert.equal(policy.sendingHistory([{ date: '2026-12-10', n: 5 }, { date: '2026-12-12', n: 50 }], '2026-12-12').recentPeak, 5, 'today doesn’t count');
    assert.deepEqual(policy.sendingHistory([], '2026-12-12'), { warmDays: 0, recentPeak: 0, restarted: false, lastSentDate: null });
  });

  it('never goes far above the busiest recent day, or above 100', () => {
    assert.equal(policy.effectiveDailyCap(s, { warmDays: 10, recentPeak: 40 }), 40);
    assert.equal(policy.effectiveDailyCap(s, { warmDays: 10, recentPeak: 5 }), 10, 'quiet lately: back to the Day 1 limit');
    assert.equal(policy.effectiveDailyCap(s, { warmDays: 10, recentPeak: 20 }), 24, '20% above the busiest recent day');
    const noWarmup = { ...s, warmup_enabled: false, daily_cap: 500 };
    assert.equal(policy.effectiveDailyCap(noWarmup, { warmDays: 0, recentPeak: 0 }), 10);
    assert.equal(policy.effectiveDailyCap(noWarmup, { warmDays: 0, recentPeak: 90 }), 100, 'never above 100 a day');
    assert.equal(policy.effectiveDailyCap(noWarmup, 0), 100, 'a bare number is the warm-up day, without the recent-volume limit');
    assert.equal(policy.rampLimit({ warmup_start_cap: 10, warmup_increment: 0 }, 12), 15);
  });

  it('follows the ramp in the queue estimate', () => {
    const fri11am = new Date('2026-12-11T00:00:00Z');
    const flat = { ...SENDING, ...s, warmup_enabled: false };
    // Without the limit, 40 a day clears 100 by Tuesday. A mailbox that hasn't sent lately rises from
    // 10: 10, 13, 16, 20, 24, then 29 on Friday.
    assert.equal(policy.estimateFinish(100, flat, { sentToday: 0, warmDays: 0 }, fri11am).date, '2026-12-15');
    assert.deepEqual(policy.estimateFinish(100, flat, { sentToday: 0, warmDays: 0, recentPeak: 0 }, fri11am), { date: '2026-12-18', days: 6, startsToday: true });
  });
});

describe('Spam Act sender identification and same-wording warning', () => {
  const codes = (r) => r.issues.map((i) => i.code);
  const identity = { domain: 'humanstudios.co' };

  it('blocks an email that doesn’t say it’s from Human Studios', () => {
    assert.equal(identifiesSender('Alex\nhumanstudios.co', 'humanstudios.co'), true);
    assert.equal(identifiesSender('Alex at Human  Studios'), true);
    assert.equal(identifiesSender('Alex'), false);
    const body = 'Hi there,\n\nA quick idea for your next campaign. Would next week suit for a coffee?\n\nAlex';
    assert.ok(codes(lintEmail({ subject: 'A quick idea', text: body, identity })).includes('no_sender_id'));
    assert.ok(!codes(lintEmail({ subject: 'A quick idea', text: `${body}\n\n-- \nHuman Studios`, identity })).includes('no_sender_id'));
    // A template is judged with the signature it will get.
    assert.ok(!codes(lintEmail({ subject: 'A quick idea', text: body, templateMode: true, identity: { ...identity, signature: 'Human Studios\nhumanstudios.co' } })).includes('no_sender_id'));
    // A follow-up has to say so itself: the quoted first email doesn't count.
    const follow = 'Just checking this reached you.\n\nOn Tue, 1 Dec 2026 at 10:02, Human Studios <hello@humanstudios.co> wrote:\n> Hi';
    assert.ok(codes(lintEmail({ subject: '', text: follow, isFollowUp: true, identity })).includes('no_sender_id'));
    assert.ok(!codes(lintEmail({ subject: 'A quick idea', text: body })).includes('no_sender_id'), 'only checked when asked');
  });

  it('warns when many emails would read the same', () => {
    const leads = (withLine, without) => [
      ...Array.from({ length: withLine }, () => ({ personal_line: 'Loved the new campaign.' })),
      ...Array.from({ length: without }, () => ({ personal_line: null })),
    ];
    assert.match(sameWordingWarning('Hi {{first_name|there}}, an idea for {{business}}', leads(0, 12)), /^These 12 emails are the same apart from names/);
    assert.match(sameWordingWarning('Hi,\n{{personal_line|I love your work.}}', leads(3, 12)), /^12 of these 15 leads have no personal line/);
    assert.equal(sameWordingWarning('Hi,\n{{personal_line|I love your work.}}', leads(12, 3)), null);
    assert.equal(sameWordingWarning('Hi there', leads(0, 9)), null, 'a handful is fine');
  });
});

describe('reputation guards', () => {
  it('reads Spamhaus answers, never taking an error code for a listing', () => {
    assert.equal(dnsCheck.readDblAnswer([]).status, 'clear');
    assert.deepEqual(dnsCheck.readDblAnswer(['127.0.1.2']), { status: 'listed', code: '127.0.1.2', detail: 'listed as a spam domain' });
    assert.equal(dnsCheck.readDblAnswer(['127.0.1.102']).status, 'listed');
    for (const code of ['127.255.255.252', '127.255.255.254', '127.255.255.255']) assert.equal(dnsCheck.readDblAnswer([code]).status, 'unknown', code);
    assert.match(dnsCheck.readDblAnswer(['127.255.255.254']).detail, /SPAMHAUS_DQS_KEY/);
  });

  it('looks the domain up on the public mirror, or through DQS with a key it never shows', async () => {
    const asked = [];
    const lookup = async (name) => { asked.push(name); return []; };
    assert.equal((await dnsCheck.checkBlocklist('humanstudios.co', { lookup, dqsKey: '' })).status, 'clear');
    assert.equal((await dnsCheck.checkBlocklist('humanstudios.co', { lookup, dqsKey: 'abc123' })).via, 'dqs');
    assert.deepEqual(asked, ['humanstudios.co.dbl.spamhaus.org', 'humanstudios.co.abc123.dbl.dq.spamhaus.net']);
    const failed = await dnsCheck.checkBlocklist('humanstudios.co', { lookup: async (n) => { throw new Error(`queryA ESERVFAIL ${n}`); }, dqsKey: 'abc123' });
    assert.equal(failed.status, 'unknown');
    assert.ok(!failed.detail.includes('abc123'), failed.detail);
    const noDns = await dnsCheck.checkBlocklist('humanstudios.co', { lookup, dqsKey: '', dnsOk: async () => false });
    assert.equal(noDns.status, 'unknown', '"not listed" only counts when DNS works');
  });

  it('holds sending only when SPF or DKIM definitely fails', () => {
    const check = (spf, dkim, dmarc = 'fail') => ({ domain: 'humanstudios.co', checks: [{ key: 'spf', label: 'SPF', status: spf }, { key: 'dkim', label: 'DKIM', status: dkim }, { key: 'dmarc', label: 'DMARC', status: dmarc }] });
    assert.equal(guards.authHoldFrom(check('pass', 'pass')), null);
    assert.equal(guards.authHoldFrom(check('unknown', 'unknown')), null, 'a failed lookup is not a missing record');
    assert.match(guards.authHoldFrom(check('fail', 'pass')).reason, /^On hold until SPF is set up for humanstudios\.co/);
    assert.match(guards.authHoldFrom(check('fail', 'fail')).reason, /^On hold until SPF and DKIM are set up/);
  });

  it('needs 20 emails before a rate counts', () => {
    assert.equal(guards.rateTrips({ sent: 19, events: 5, limit: 0.03 }), false);
    assert.equal(guards.rateTrips({ sent: 30, events: 1, limit: 0.03 }), true);
    assert.equal(guards.rateTrips({ sent: 40, events: 2, limit: 0.05, minEvents: 3 }), false);
    assert.equal(guards.rateTrips({ sent: 40, events: 3, limit: 0.05, minEvents: 3 }), true);
  });

  it('keeps the Reply-To on the sending domain and checks the Christmas break dates', () => {
    assert.equal(onSenderDomain('studio@humanstudios.co', 'humanstudios.co'), true);
    assert.equal(onSenderDomain('studio@mail.humanstudios.co', 'humanstudios.co'), true);
    assert.equal(onSenderDomain('alex@gmail.com', 'humanstudios.co'), false);
    assert.equal(onSenderDomain('x@nothumanstudios.co', 'humanstudios.co'), false);
    assert.equal(validMonthDay('12-22'), true);
    assert.equal(validMonthDay('02-29'), true);
    assert.equal(validMonthDay('02-30'), false);
    assert.equal(validMonthDay('22/12'), false);
    assert.equal(DEFAULT_SETTINGS.sending.bounce_pause_rate, 0.03);
    assert.equal(DEFAULT_SETTINGS.compliance.skip_no_solicit, true);
  });
});

describe('Sydney business directory (Overture Maps places)', () => {
  const row = (over = {}) => ({
    id: 'p1',
    names: { primary: 'Maison Test Atelier' },
    websites: ['https://www.maisontestatelier.com.au/collections?ref=map'],
    basic_category: 'designer_clothing',
    taxonomy: { primary: 'designer_clothing', hierarchy: ['shopping', 'designer_clothing'], alternates: [] },
    addresses: [{ freeform: '12 Oxford St', locality: 'Paddington', postcode: '2021', region: 'NSW', country: 'AU' }],
    bbox: { xmin: 151.229, xmax: 151.229, ymin: -33.8847, ymax: -33.8847 },
    operating_status: 'open',
    confidence: 0.9,
    brand: null,
    ...over,
  });

  it('labels every category with a word the sector classifier knows', () => {
    for (const [key, c] of Object.entries(placesMap.CATEGORY_MAP)) {
      if (key === 'shopping') continue; // deliberately neutral: the website decides
      const { scores } = score.classifyVertical(c.label);
      for (const v of c.verticals) {
        assert.ok(VERTICALS[v], `${key}: unknown sector ${v}`);
        assert.ok(scores[v] >= 1, `${key}: "${c.label}" doesn't read as ${v}`);
      }
    }
  });

  it('maps categories, falling back to a specific parent but never to "shopping"', () => {
    assert.deepEqual(placesMap.mapCategory({ primary: 'jewelry_store' }), { category: 'jewelry_store', label: 'Jewellery store', verticals: ['luxury'], weight: 22 });
    const kimono = placesMap.mapCategory({ primary: 'kimono_store', hierarchy: ['shopping', 'fashion_and_apparel_store', 'clothing_store', 'kimono_store'] });
    assert.deepEqual(kimono, { category: 'kimono_store', label: 'Kimono store (clothing store)', verticals: ['fashion'], weight: 10 });
    assert.equal(placesMap.mapCategory({ primary: 'auto_parts_store', hierarchy: ['shopping', 'auto_parts_store'] }), null);
    assert.equal(placesMap.mapCategory({ primary: 'cafe' }), null);
    const withAlt = placesMap.mapCategory({ primary: 'home_goods_store', alternates: ['candle_store'] });
    assert.deepEqual(withAlt.verticals.sort(), ['fragrance', 'luxury']);
    assert.equal(withAlt.weight, 18);
  });

  it('turns a place into a directory record', () => {
    const r = placesMap.placeToRecord(row());
    assert.equal(r.domain, 'maisontestatelier.com.au');
    assert.equal(r.website, 'https://www.maisontestatelier.com.au/');
    assert.deepEqual(r.verticals, ['fashion']);
    assert.equal(r.label, 'Designer clothing label');
    assert.equal(r.suburb, 'Paddington');
    assert.equal(r.postcode, '2021');
    assert.equal(r.address, '12 Oxford St, Paddington, NSW, 2021');
    assert.equal(r.chain, false);
    // Category 30, close to the CBD, a premium postcode and a confident match all add up.
    assert.ok(r.weight > 45 && r.weight < 52, `weight ${r.weight}`);
    assert.ok(placesMap.placeToRecord(row({ addresses: [], bbox: { xmin: 150.95, xmax: 150.95, ymin: -33.75, ymax: -33.75 } })).weight < r.weight);
  });

  it('skips places that cannot be leads', () => {
    assert.equal(placesMap.placeToRecord(row({ operating_status: 'permanently_closed' })), null);
    assert.equal(placesMap.placeToRecord(row({ websites: ['https://instagram.com/maisontest'] })), null);
    assert.equal(placesMap.placeToRecord(row({ websites: ['https://www.fresha.com/a/maison-test'] })), null);
    assert.equal(placesMap.placeToRecord(row({ websites: ['https://www.kmart.com.au/store/12'] })), null);
    assert.equal(placesMap.placeToRecord(row({ websites: [] })), null);
    assert.equal(placesMap.placeToRecord(row({ taxonomy: { primary: 'cafe' }, basic_category: 'cafe' })), null);
    assert.equal(placesMap.placeToRecord(row({ bbox: { xmin: 144.96, xmax: 144.96, ymin: -37.81, ymax: -37.81 } })), null);
    assert.equal(placesMap.placeToRecord(row({ addresses: [{ locality: 'Wollongong', postcode: '2500' }] })), null);
    // A social link first, then the real site: use the real site.
    assert.equal(placesMap.placeToRecord(row({ websites: ['https://facebook.com/x', 'maisontest.com.au'] })).domain, 'maisontest.com.au');
  });

  it('keeps one record per website and tries chains last', () => {
    const byDomain = new Map();
    for (let i = 0; i < 7; i += 1) {
      placesMap.mergeRecord(byDomain, placesMap.placeToRecord(row({ id: `c${i}`, websites: [`https://testchain.com.au/stores/${i}`], taxonomy: { primary: 'clothing_store' } })));
    }
    placesMap.mergeRecord(byDomain, placesMap.placeToRecord(row()));
    placesMap.mergeRecord(byDomain, placesMap.placeToRecord(row({ names: { primary: 'Zimmermann' }, websites: ['https://www.zimmermann.com/'], brand: { wikidata: 'Q1', names: { primary: 'Zimmermann' } } })));
    const recs = Object.fromEntries(placesMap.finishRecords(byDomain).map((r) => [r.domain, r]));
    assert.equal(recs['testchain.com.au'].locations, 7);
    assert.equal(recs['testchain.com.au'].chain, true);
    assert.ok(recs['testchain.com.au'].weight < recs['maisontestatelier.com.au'].weight - 25);
    assert.equal(recs['zimmermann.com'].chain, false, 'luxury houses are not chains');
    assert.ok(recs['zimmermann.com'].weight > recs['maisontestatelier.com.au'].weight);
  });

  it('reads S3 listings and picks the row groups that cover Sydney', () => {
    const xml = `<?xml version="1.0"?><ListBucketResult><Contents><Key>release/2026-11-18.0/theme=places/type=place/part-00013-a&amp;b.zstd.parquet</Key><LastModified>x</LastModified><Size>812345</Size></Contents>
      <CommonPrefixes><Prefix>release/2026-10-21.0/</Prefix></CommonPrefixes><CommonPrefixes><Prefix>release/2026-11-18.0/</Prefix></CommonPrefixes>
      <NextContinuationToken>tok&amp;en</NextContinuationToken></ListBucketResult>`;
    const l = overture.parseListing(xml);
    assert.deepEqual(l.files, [{ key: 'release/2026-11-18.0/theme=places/type=place/part-00013-a&b.zstd.parquet', size: 812345 }]);
    assert.deepEqual(l.prefixes, ['release/2026-10-21.0/', 'release/2026-11-18.0/']);
    assert.equal(l.next, 'tok&en');

    const col = (path, min, max) => ({ meta_data: { path_in_schema: path.split('.'), statistics: { min_value: min, max_value: max } } });
    const group = (n, x0, x1, y0, y1) => ({ num_rows: BigInt(n), columns: [col('id', 'a', 'z'), col('bbox.xmin', x0, x1), col('bbox.xmax', x0, x1), col('bbox.ymin', y0, y1), col('bbox.ymax', y0, y1)] });
    const md = { row_groups: [group(10, 144.9, 145.1, -37.9, -37.7), group(20, 151.0, 151.3, -33.95, -33.8), group(5, 150.0, 150.7, -34.5, -34.0)] };
    assert.deepEqual(overture.rowGroupsInBbox(md, sydney.GREATER_SYDNEY_BBOX), [{ rowStart: 10, rowEnd: 30 }, { rowStart: 30, rowEnd: 35 }]);
    assert.throws(() => overture.rowGroupsInBbox({ row_groups: [{ num_rows: 3, columns: [col('id', 'a', 'z')] }] }, sydney.GREATER_SYDNEY_BBOX), /statistics/);
  });
});

describe('lead finder queue and repeat searches', () => {
  it('serves the highest priority first, in arrival order within a priority', () => {
    const q = new PriorityQueue();
    const order = [['a', 50], ['b', 80], ['c', 50], ['d', 99, true], ['e', 80, true], ['f', 10]];
    for (const [name, priority, bulk] of order) q.push({ name, priority, bulk });
    assert.equal(q.size, 6);
    assert.equal(q.bulk, 2);
    const out = [];
    while (q.size) out.push(q.shift().name);
    assert.deepEqual(out, ['d', 'b', 'e', 'a', 'c', 'f']);
    assert.equal(q.bulk, 0);
    assert.equal(q.shift(), undefined);
    const big = new PriorityQueue();
    for (let i = 0; i < 5000; i += 1) big.push({ priority: (i * 7919) % 1000 });
    let prev = Infinity;
    while (big.size) { const p = big.shift().priority; assert.ok(p <= prev); prev = p; }
  });

  it('gives big searches more time', () => {
    assert.equal(jobTimeoutMs(50), 25 * 60000);
    assert.equal(jobTimeoutMs(500), 45 * 60000);
  });

  it('skips sites rejected recently only while the reason still applies', () => {
    const now = Date.parse('2026-12-11T00:00:00Z');
    const at = (days) => new Date(now - days * 86400000).toISOString();
    const job = { verticals: ['fashion'], lead_types: [], min_score: 40, require_email: true, strict_hq: false };
    const applies = (reason, data, days = 1, j = job) => cacheRules.rejectStillApplies({ reason, data, crawled_at: at(days) }, j, now);
    assert.equal(applies('not_sydney', {}), true);
    assert.equal(applies('not_sydney', {}, 31), false, 'expired');
    assert.equal(applies('unreachable', {}, 2), true);
    assert.equal(applies('unreachable', {}, 4), false);
    assert.equal(applies('busy', {}), false, 'never remembered');
    assert.equal(applies('off_vertical', { verticals: ['fashion', 'beauty'] }), true);
    assert.equal(applies('off_vertical', { verticals: ['beauty'] }), false, 'a different sector gets a fresh look');
    assert.equal(applies('off_type', { leadType: 'concept_store' }, 1, { ...job, lead_types: ['indie_brand'] }), true);
    assert.equal(applies('off_type', { leadType: 'concept_store' }, 1, { ...job, lead_types: [] }), false);
    assert.equal(applies('low_score', { score: 30 }), true);
    assert.equal(applies('low_score', { score: 30 }, 1, { ...job, min_score: 20 }), false, 'a lower bar re-checks it');
    assert.equal(applies('not_sydney_hq', {}), false);
    assert.equal(applies('not_sydney_hq', {}, 1, { ...job, strict_hq: true }), true);
    assert.equal(applies('no_email', {}), true);
    assert.equal(applies('no_email', {}, 1, { ...job, require_email: false }), false);
    assert.equal(applies('no_refresh_sign', {}), false, 'a search without the switch keeps it');
    assert.equal(applies('no_refresh_sign', {}, 1, { ...job, refresh_only: true }), true);
    assert.equal(applies('no_refresh_sign', {}, 22, { ...job, refresh_only: true }), false, 'looked at again after 3 weeks');
  });

  it('asks OpenStreetMap only for places with a website', () => {
    const q = buildOverpassQuery([['shop', 'clothes']], sydney.GREATER_SYDNEY_BBOX);
    assert.match(q, /nwr\["shop"="clothes"\]\["name"\]\[~"\^\(website\|contact:website\|url\)\$"~"\."\]\(-34\.12,150\.6,-33\.55,151\.35\);/);
    assert.match(q, /out center tags 3000;/);
  });
});

describe('spam-rate brakes and Google Postmaster Tools', () => {
  const kind = (text) => classifyIncoming({ from: 'Sarah <sarah@brand.com>', subject: 'Re: A thought for Brand', text }).kind;

  it('spots replies that call the email spam', () => {
    for (const text of [
      'This is spam.',
      'How did you get my email address?',
      'Who gave you my details?',
      'I never signed up for this.',
      'Stop spamming us please.',
      'I have reported this as spam.',
      'We will report you to the ACMA.',
      'This is unsolicited marketing and breaches the Spam Act.',
    ]) assert.equal(kind(text), 'complaint', text);
  });

  it('leaves ordinary mentions of spam folders alone', () => {
    assert.equal(kind('Found this in my spam folder, but yes, let’s talk next week.'), 'reply');
    assert.equal(kind('Not spam at all, I’m just busy. Call me Monday?'), 'reply');
    assert.equal(kind('Please unsubscribe me.'), 'unsubscribe');
    assert.equal(kind('Thanks, but we’re not interested.'), 'negative');
  });

  it('reads the levels: careful at 0.05%, pause at 0.08%, Google’s lines at 0.1% and 0.3%', () => {
    assert.equal(reputation.spamLevel(null), 'none');
    assert.equal(reputation.spamLevel(0.0004), 'ok');
    assert.equal(reputation.spamLevel(0.0005), 'watch');
    assert.equal(reputation.spamLevel(0.0008), 'near');
    assert.equal(reputation.spamLevel(0.001), 'over');
    assert.equal(reputation.spamLevel(0.003), 'critical');
    assert.equal(reputation.formatRate(0.0008), '0.08%');
    assert.equal(reputation.formatRate(0.001), '0.1%');
    assert.equal(reputation.formatRate(0.025), '2.5%');
    assert.equal(reputation.formatRate(0.05), '5%');
    assert.equal(reputation.formatRate(0), '0%');
  });

  it('acts on Google’s last week of numbers only, and finds the worst day in it', () => {
    const now = new Date('2026-12-12T00:00:00Z');
    const rows = [
      { date: '2026-11-20', spam: 0.002 }, // too old to count
      { date: '2026-12-05', spam: 0.0006 },
      { date: '2026-12-09', spam: null },
      { date: '2026-12-10', spam: 0.0001 },
    ];
    const g = reputation.googleSignal(rows, now);
    assert.equal(g.current.date, '2026-12-10');
    assert.equal(g.worst.date, '2026-12-05');
    assert.equal(g.careful, true);
    assert.equal(g.level, 'ok');
    const stale = reputation.googleSignal([{ date: '2026-11-20', spam: 0.002 }], now);
    assert.equal(stale.current, null);
    assert.equal(stale.careful, false);
    assert.equal(stale.latest.date, '2026-11-20');
  });

  it('halves the day’s limit in careful mode', () => {
    const s = { ...DEFAULT_SETTINGS.sending, warmup_enabled: false, daily_cap: 40 };
    assert.equal(policy.effectiveDailyCap(s, { warmDays: 30, recentPeak: 40 }), 40);
    assert.equal(policy.effectiveDailyCap(s, { warmDays: 30, recentPeak: 40, careful: { on: true } }), 20);
    assert.equal(policy.effectiveDailyCap({ ...s, daily_cap: 1 }, { warmDays: 30, recentPeak: 40, careful: { on: true } }), 1, 'never below one');
  });

  it('reads Google’s rates as fractions or percentages', () => {
    const fraction = postmaster.normaliseRates([{ date: '2026-12-10', spam: 0.0006, spf: 1, dkim: 0.99 }]);
    assert.equal(fraction.scale, 'fraction');
    assert.equal(fraction.rows[0].spam, 0.0006);
    const percent = postmaster.normaliseRates([{ date: '2026-12-10', spam: 0.06, spf: 100, dkim: 99 }]);
    assert.equal(percent.scale, 'percent');
    assert.ok(Math.abs(percent.rows[0].spam - 0.0006) < 1e-12);
    assert.equal(percent.rows[0].date, '2026-12-10');
    assert.equal(postmaster.numberValue({ intValue: '3' }), 3);
    assert.equal(postmaster.numberValue({ doubleValue: 0.5 }), 0.5);
    assert.equal(postmaster.numberValue(null), null);
  });

  it('turns Google’s errors into ones the owner can act on', () => {
    assert.equal(postmaster.readPostmasterError(401, {}).kind, 'reconnect');
    assert.equal(postmaster.readPostmasterError(403, { error: { status: 'PERMISSION_DENIED', message: 'Gmail Postmaster Tools API has not been used in project 123 before or it is disabled.' } }).kind, 'api_disabled');
    const noAccess = postmaster.readPostmasterError(403, { error: { status: 'PERMISSION_DENIED', message: 'The caller does not have permission' } }, 'humanstudios.co');
    assert.equal(noAccess.kind, 'no_access');
    assert.match(noAccess.message, /humanstudios\.co/);
    assert.equal(postmaster.readPostmasterError(429, {}).kind, 'rate_limited');
    assert.equal(postmaster.emailFromIdToken(`e30.${Buffer.from(JSON.stringify({ email: 'Hello@HumanStudios.co' })).toString('base64url')}.x`), 'hello@humanstudios.co');
    assert.equal(postmaster.emailFromIdToken('nonsense'), null);
  });
});

describe('the newer sectors: wine, hotels, clubs, yachting, cars, art, furniture and leather', () => {
  const place = (name, category, over = {}) => placesMap.placeToRecord({
    id: name,
    names: { primary: name },
    websites: [`https://${name.toLowerCase().replace(/[^a-z0-9]/g, '')}.com.au`],
    basic_category: category,
    taxonomy: { primary: category, hierarchy: [category], alternates: [] },
    addresses: [{ locality: 'Paddington', postcode: '2021' }],
    bbox: { xmin: 151.22, xmax: 151.22, ymin: -33.88, ymax: -33.88 },
    operating_status: 'open',
    confidence: 0.9,
    ...over,
  });
  const sectors = (name, category) => place(name, category)?.verticals || null;

  it('moves leather goods, furniture, lighting and antiques into their own sectors', () => {
    assert.deepEqual(sectors('Status Anxiety', 'handbag_store'), ['leather']);
    assert.deepEqual(sectors('Bright Eyes Optical', 'sunglasses_store').sort(), ['fashion', 'leather']);
    assert.deepEqual(sectors('Jardan', 'furniture_store'), ['furniture']);
    assert.deepEqual(sectors('Lights Studio', 'lighting_store'), ['furniture']);
    assert.deepEqual(sectors('Leski Auctions', 'auction_house'), ['art']);
    assert.deepEqual(sectors('Old Wares Antiques', 'antique_store'), ['art']);
    // Galleries can be either: the website decides between a commercial gallery and a public one.
    assert.deepEqual(sectors('Roslyn Oxley9 Gallery', 'art_gallery').sort(), ['art', 'gov_civic']);
    assert.deepEqual(sectors('Museum of Test Art', 'art_museum'), ['gov_civic']);
    assert.ok(Number.isInteger(placesMap.MAP_VERSION) && placesMap.MAP_VERSION >= 2);
  });

  it('keeps wine bars, wineries, distilleries and merchants, never a bottle-shop chain', () => {
    assert.deepEqual(sectors('P&V Wine + Liquor Merchants', 'liquor_store'), ['wine']);
    assert.equal(sectors("Dan Murphy's Bondi", 'liquor_store'), null);
    assert.equal(sectors('Vintage Cellars Double Bay', 'beer_wine_spirits_store'), null);
    assert.equal(sectors("Kemeny's Food & Liquor", 'liquor_store'), null, 'a liquor store must say it is a merchant');
    assert.deepEqual(sectors('Archie Rose Distilling Co.', 'distillery'), ['wine']);
    assert.deepEqual(sectors('Bar Test Wine Bar', 'restaurant'), ['wine'], 'a wine bar filed as a restaurant');
    assert.equal(sectors('Test Brewing Co', 'brewery'), null);
  });

  it('keeps prestige and classic car businesses only', () => {
    assert.deepEqual(sectors('Porsche Centre Sydney South', 'auto_dealer'), ['auto']);
    assert.deepEqual(sectors('Classic Throttle Shop', 'used_auto_dealer'), ['auto']);
    assert.equal(sectors('Sydney City Toyota', 'auto_dealer'), null);
    assert.equal(sectors('Toyota & Lexus Parramatta', 'auto_dealer'), null);
    assert.equal(sectors('Prestige Smash Repairs', 'auto_dealer'), null);
  });

  it('leaves out budget hotel chains, motels, hostels, pubs by name and masonic lodges', () => {
    assert.deepEqual(sectors('Park Hyatt Sydney', 'hotel'), ['hotels']);
    assert.equal(sectors('ibis Sydney King Street Wharf', 'hotel'), null);
    assert.equal(sectors('Kings Cross Backpackers', 'hotel'), null);
    assert.equal(sectors('Lodge No. 666', 'lodge'), null);
    assert.equal(sectors('Board My Paws', 'hotel'), null);
  });

  it('keeps private, golf, tennis and yacht clubs, not licensed or community clubs', () => {
    assert.deepEqual(sectors('Royal Sydney Golf Club', 'golf_course'), ['clubs']);
    assert.deepEqual(sectors('Royal Sydney Yacht Squadron', 'social_club').sort(), ['clubs', 'yachting']);
    assert.equal(sectors('Belfield RSL Club', 'social_club'), null);
    assert.equal(sectors('Wests Leagues Club', 'private_association'), null);
    assert.equal(sectors('Holey Moley Mini Golf', 'golf_course'), null);
    assert.equal(sectors('Voyager Tennis Court Hire', 'tennis_court'), null);
    assert.deepEqual(sectors('White City Tennis Club', 'tennis_court'), ['clubs']);
  });

  it('keeps yachts, charters, marinas and sailing, not tinnies, fishing or whale watching', () => {
    assert.deepEqual(sectors('Sydney Harbour Exclusive', 'boat_charter'), ['yachting']);
    assert.deepEqual(sectors('Burraneer Bay Marina', 'marina'), ['yachting']);
    assert.deepEqual(sectors('XTsea Catamaran Charter', 'boat_tour'), ['yachting']);
    assert.equal(sectors('Cronulla Whale Watching', 'boat_tour'), null);
    assert.equal(sectors('Port Hacking Boat Hire', 'boat_rental_and_training'), null);
  });

  it('checks the website too: bottle shops, pubs, mainstream dealers, gaming clubs, public galleries', () => {
    const m = sectorRules.sectorMismatch;
    assert.match(m('wine', { name: 'Corner Cellars', text: 'Bottle shop open late. Drive thru. Cold beer, slabs and premix RTDs.' }), /bottle shop/);
    assert.equal(m('wine', { name: 'The Test Wine Room', text: 'Natural wine bar with a long wine list and wines by the glass from small producers.' }), null);
    assert.match(m('hotels', { name: 'The Royal Hotel', text: 'Bistro, beer garden, TAB and live music every Friday.' }), /no rooms/);
    assert.equal(m('hotels', { name: 'The Test House', text: 'Thirty-two rooms and suites. Book your stay.' }), null);
    assert.match(m('auto', { name: 'Parramatta Test Motors', text: 'New and used Toyota, Kia and Mazda. Book a service.' }), /not a prestige/);
    assert.equal(m('auto', { name: 'Test Autohaus', text: 'Official Porsche partner since 1998.' }), null);
    assert.match(m('clubs', { name: 'Test Club', text: 'Gaming room with 200 pokies, keno and TAB. Courtesy bus.' }), /gaming/);
    assert.match(m('art', { name: 'Test Regional Gallery', domain: 'testgallery.nsw.gov.au', text: 'Free entry. Public programs.' }), /public gallery/);
    assert.equal(m('art', { name: 'Test Contemporary', domain: 'testcontemporary.com', text: 'Represented artists. Available works. Enquire about this work.' }), null);
    assert.match(m('gov_civic', { name: 'Test Contemporary', domain: 'testcontemporary.com', text: 'Represented artists and available works.' }), /commercial gallery/);
    assert.equal(m('gov_civic', { name: 'Test Museum', domain: 'testmuseum.org.au', text: 'A museum with free entry.' }), null);
  });

  // A crawled site, as crawlSite returns it, with only what evaluateCrawl reads.
  const crawl = (over = {}) => ({
    ok: true,
    domain: 'thetesthouse.com.au',
    url: 'https://thetesthouse.com.au/',
    name: 'The Test House',
    description: '',
    title: 'The Test House',
    platform: null,
    emails: [{ email: 'hello@thetesthouse.com.au', role: 'general', score: 70, sameDomain: true, source_url: 'https://thetesthouse.com.au/contact' }],
    phones: [],
    socials: { instagram: 'https://instagram.com/thetesthouse' },
    people: [],
    contactUrl: null,
    contactFormUrl: null,
    shopify: {},
    priceMedian: null,
    productsCount: null,
    multiBrand: false,
    topVendors: [],
    structuredAddresses: [],
    textAddresses: [],
    storeAddresses: [],
    statement: null,
    otherCity: null,
    sydneyPhone: false,
    sydneyMentions: 3,
    noSolicit: null,
    whyNow: [],
    classifyText: 'A boutique hotel in Paddington. Thirty-two rooms and suites, a rooftop bar and concierge. Book your stay.',
    ...over,
  });
  const candidate = { name: 'The Test House', website: 'https://thetesthouse.com.au/', source: 'overture', vertical: 'hotels', maps: { inSydney: true, suburb: 'Paddington', postcode: '2021', address: '1 Test St, Paddington, NSW, 2021' } };
  const job = (over = {}) => ({ verticals: ['hotels', 'wine'], lead_types: [], min_score: 40, require_email: true, ...over });
  const evaluate = (c, j, cand = candidate) => evaluateCrawl(cand, c, { job: j, checkMx: false });

  it('files hotels, clubs, galleries, marinas and car showrooms as venues', async () => {
    const lead = await evaluate(crawl(), job());
    assert.equal(lead.vertical, 'hotels');
    assert.equal(lead.lead_type, 'venue');
    assert.deepEqual(lead.why_now, []);
    // A brand-type filter doesn't drop the venues of a sector the search picked.
    assert.equal((await evaluate(crawl(), job({ lead_types: ['indie_brand'] }))).lead_type, 'venue');
  });

  it('rejects a pub filed as a hotel, and tries the next sector the site fits', async () => {
    const pub = crawl({ classifyText: 'The Test Hotel. Bistro, beer garden and TAB. Hotel trivia on Tuesdays.' });
    await assert.rejects(evaluate(pub, job({ verticals: ['hotels'] })), (e) => e instanceof Rejection && e.reason === 'off_vertical' && /no rooms/.test(e.detail));
    // Reads as a hotel first (the search's hint), fails the rooms rule, and fits Wine & spirits.
    const bar = crawl({ classifyText: 'The Test Hotel. Hotel bar and bistro with wines by the glass.' });
    const { vertical: first } = score.classifyVertical(`${bar.classifyText} 1 Test St`, 'hotels');
    assert.equal(first, 'hotels');
    assert.equal((await evaluate(bar, job())).vertical, 'wine');
  });

  it('keeps only brands due for a refresh when the switch is on, and records the signs on every lead', async () => {
    await assert.rejects(evaluate(crawl(), job({ refresh_only: true })), (e) => e instanceof Rejection && e.reason === 'no_refresh_sign');
    const signs = [{ key: 'old_copyright', label: 'Copyright line last updated 2019' }];
    const lead = await evaluate(crawl({ whyNow: signs }), job({ refresh_only: true }));
    assert.deepEqual(lead.why_now, signs);
    assert.deepEqual((await evaluate(crawl({ whyNow: signs }), job())).why_now, signs);
  });
});

describe('signs a brand is due for a refresh ("why now")', () => {
  const now = new Date('2026-12-12T00:00:00Z');
  const keys = (f) => refresh.refreshSigns(f, now).map((s) => s.key);

  it('reads the newest year in copyright lines', () => {
    assert.equal(refresh.copyrightYear('© 2012–2019 Test Pty Ltd. All rights reserved.', now), 2019);
    assert.equal(refresh.copyrightYear('Copyright © Test Studio 2024', now), 2024);
    assert.equal(refresh.copyrightYear('Since 2015, no notice', now), null);
    assert.equal(refresh.copyrightYear('© 2031', now), null, 'a typo in the future is ignored');
  });

  it('spots a dated website', () => {
    assert.deepEqual(keys({ secure: false, viewport: false, builder: 'Adobe Muse', copyrightYear: 2017, homeText: 'Welcome' }), ['not_secure', 'not_mobile', 'old_builder', 'old_copyright']);
    assert.deepEqual(keys({ secure: true, viewport: true, copyrightYear: 2024, homeText: 'Welcome' }), [], 'two years old is fine');
    assert.deepEqual(keys({ secure: null, viewport: true, homeText: 'Welcome' }), [], 'https not checked: no sign');
    assert.equal(refresh.oldBuilder({ generator: 'Adobe Muse CC 2018.1.1.386' }), 'Adobe Muse');
    assert.equal(refresh.oldBuilder({ generator: 'WordPress 6.4' }), null);
    assert.equal(refresh.oldBuilder({ flash: true }), 'Flash');
    const page = extract.extractPage('<html><head><meta name="Generator" content="iWeb 3.0.4"></head><body><embed src="intro.swf"><footer>© 2011 Test</footer></body></html>', 'https://test.com.au/');
    assert.equal(page.viewport, false);
    assert.equal(page.generator, 'iWeb 3.0.4');
    assert.equal(page.flash, true);
    assert.equal(extract.extractPage('<html><head><meta name="viewport" content="width=device-width"></head><body></body></html>', 'https://test.com.au/').viewport, true);
  });

  it('spots a holding page, but not a newsletter box on a full site', () => {
    assert.deepEqual(keys({ viewport: false, homeText: 'Test Studio. Our new website is coming soon. hello@teststudio.com.au' }), ['holding_page']);
    const full = `${'Shop the collection. '.repeat(100)} Join our newsletter and be the first to know.`;
    assert.deepEqual(keys({ homeText: full }), []);
  });

  it('spots new owners, a new name, an anniversary this year or next, and a new location', () => {
    const all = 'Under new ownership from March. Formerly known as The Wine Room. Family owned since 2002. Our new showroom in Alexandria opens in February 2027.';
    const signs = refresh.refreshSigns({ homeText: 'Welcome', allText: all }, now);
    assert.deepEqual(signs.map((s) => s.key), ['new_owner', 'new_name', 'anniversary', 'new_location']);
    assert.equal(signs[2].label, '25 years in 2027 (since 2002)');
    assert.match(signs[0].evidence, /Under new ownership/);
    assert.deepEqual(keys({ homeText: 'x', allText: 'We have moved to a new studio at 12 Smith St.' }), ['new_location']);
    assert.deepEqual(keys({ homeText: 'x', allText: 'Celebrating 30 years of craft.' }), ['anniversary']);
    assert.deepEqual(keys({ homeText: 'x', allText: 'Established in 2019.' }), [], 'seven years is no milestone');
  });

  it('ignores the usual look-alikes', () => {
    const text = 'Shop new arrivals. A new home for your plants, in stock now. Formerly a warehouse, the hotel opened in 2019. Work acquired by the National Gallery. Stay in touch.';
    assert.deepEqual(keys({ homeText: text.repeat(20), allText: text }), []);
  });
});

describe('timing: "why now" in the score, and the seasons to email each sector', async () => {
  const timing = await import('../src/scraper/timing.js');
  const settingsMod = await import('../src/settings.js');
  const base = { primaryEmail: { email: 'hello@test.com.au', role: 'general' }, sydney: 'high', vertical: 'fashion', lux: { luxury: [], premium: [], mass: [] } };

  it('gives a change in the business plenty of points and a dated website a few, up to 10 in all', () => {
    const plain = score.scoreLead(base).score;
    const opening = score.scoreLead({ ...base, whyNow: [{ key: 'new_location', label: 'Opening a new location' }] });
    assert.equal(opening.score, plain + 8);
    assert.ok(opening.signals.includes('+8 why now: opening a new location'));
    assert.equal(score.scoreLead({ ...base, whyNow: [{ key: 'old_copyright', label: 'Copyright line last updated 2019' }] }).score, plain + 1);
    // Several signs together stop at 10, strongest first.
    const many = timing.timingPoints([
      { key: 'old_copyright', label: 'Copyright line last updated 2019' }, { key: 'anniversary', label: 'Celebrating 25 years' },
      { key: 'new_location', label: 'Opening a new location' }, { key: 'new_location', label: 'Moving to a new location' },
    ]);
    assert.deepEqual(many.map((p) => [p.key, p.points]), [['new_location', 8], ['anniversary', 2]]);
    assert.equal(score.scoreLead({ ...base, whyNow: [{ key: 'new_location', label: 'x' }, { key: 'new_owner', label: 'y' }] }).score, plain + 10);
    assert.deepEqual(timing.timingPoints(null), []);
    assert.deepEqual(timing.timingPoints([{ key: 'made_up', label: 'z' }]), []);
    // Never above 100.
    const top = score.scoreLead({ ...base, primaryEmail: { email: 'press@test.com.au', role: 'marketing' }, luxuryHouse: true, priceMedian: 5000,
      lux: { luxury: ['bespoke', 'atelier', 'couture'], premium: [], mass: [] }, instagram: 'x', keyPerson: { name: 'A B', title: 'Founder' },
      ratingCount: 99, rating: 4.9, productsCount: 50, description: 'x', priceLevel: 'PRICE_LEVEL_VERY_EXPENSIVE',
      whyNow: [{ key: 'new_location', label: 'x' }, { key: 'new_owner', label: 'y' }] });
    assert.equal(top.score, 100);
  });

  it('knows which seasons are on, by the Sydney date, including ones over the new year', () => {
    const windows = [
      { label: 'Mother’s Day', from: '01-15', to: '03-15', sectors: ['fragrance'] },
      { label: 'Summer', from: '12-01', to: '01-31', sectors: ['hotels'] },
      { label: 'Christmas', from: '08-01', to: '09-30', sectors: ['luxury'] },
    ];
    // 14 Jan 2027 at 11pm UTC is already 15 Jan in Sydney.
    const jan15 = timing.seasonsAt(windows, new Date('2027-01-14T23:00:00Z'));
    assert.equal(jan15.today, '2027-01-15');
    assert.deepEqual(jan15.active.map((w) => [w.label, w.ends, w.days_left]), [['Summer', '2027-01-31', 16], ['Mother’s Day', '2027-03-15', 59]]);
    assert.deepEqual(jan15.upcoming.map((w) => [w.label, w.starts, w.starts_in]), [['Christmas', '2027-08-01', 198]]);
    const dec17 = timing.seasonsAt(windows, new Date('2026-12-17T01:00:00Z'));
    assert.deepEqual(dec17.active.map((w) => w.label), ['Summer']);
    assert.deepEqual(dec17.upcoming.map((w) => [w.label, w.starts_in]), [['Mother’s Day', 29], ['Christmas', 227]]);
    // The last day counts; the day after doesn't.
    assert.deepEqual(timing.seasonsAt(windows, new Date('2027-03-15T02:00:00Z')).active.map((w) => w.label), ['Mother’s Day']);
    assert.deepEqual(timing.seasonsAt(windows, new Date('2027-03-16T02:00:00Z')).active.map((w) => w.label), []);
  });

  it('keeps the seasons the owner saves tidy, and says what a season is missing', () => {
    assert.ok(settingsMod.DEFAULT_SETTINGS.seasons.enabled);
    assert.ok(settingsMod.DEFAULT_SETTINGS.seasons.windows.length >= 8);
    for (const w of settingsMod.DEFAULT_SETTINGS.seasons.windows) {
      assert.ok(validMonthDay(w.from) && validMonthDay(w.to), w.label);
      assert.ok(w.sectors.length && w.sectors.every((k) => k in VERTICALS), w.label);
    }
    const ok = timing.cleanSeasons({ windows: [{ label: ' Show <season> ', from: '02-01', to: '03-31', sectors: ['fashion', 'fashion', 'made_up'], extra: 1 }] }, { strict: true });
    assert.deepEqual(ok, { enabled: true, windows: [{ label: 'Show season', note: '', from: '02-01', to: '03-31', sectors: ['fashion'] }] });
    assert.throws(() => timing.cleanSeasons({ windows: [{ label: 'Show', from: '02-30', to: '03-31', sectors: ['fashion'] }] }, { strict: true }), /Season 1 \(Show\) needs a first and a last day/);
    assert.throws(() => timing.cleanSeasons({ windows: [{ label: 'Show', from: '02-01', to: '03-31', sectors: [] }] }, { strict: true }), /needs at least one sector/);
    assert.throws(() => timing.cleanSeasons({ windows: [{ label: '', from: '02-01', to: '03-31', sectors: ['art'] }] }, { strict: true }), /Season 1 needs a name/);
    // What was stored before keeps its good seasons and leaves out the rest; an empty list stays empty.
    assert.equal(timing.cleanSeasons({ windows: [{ label: 'x' }, { label: 'Art fair', from: '06-01', to: '07-31', sectors: ['art'] }] }).windows.length, 1);
    assert.deepEqual(timing.cleanSeasons({ enabled: false, windows: [] }), { enabled: false, windows: [] });
  });
});

describe('suggested first lines: what’s new at the brand, then a published project close to theirs', async () => {
  const fl = await import('../src/email/first-line.js');
  const now = new Date('2026-12-17T01:00:00Z');
  const lead = (sign, extra = {}) => ({ company: 'Maison Test', vertical: 'fragrance', why_now: [sign], ...extra });
  const opening = (sign, extra) => fl.draftFirstLine(lead(sign, extra), fl.DEFAULT_FIRST_LINES, now)?.opening ?? null;

  it('opens with the strongest sign that has something to say, and never with a dated website', () => {
    assert.equal(opening({ key: 'new_location', label: 'Opening a new location', evidence: 'our second boutique opens in Paddington' }), 'I saw the news about your second boutique.');
    assert.equal(opening({ key: 'new_location', label: 'Opening a new location', evidence: 'Another store coming to Mosman' }), 'I saw the news about your new store.');
    assert.equal(opening({ key: 'new_location', label: 'Opening a new location', evidence: 'Opening March 2027' }), 'I saw the news about your new space.');
    assert.equal(opening({ key: 'new_location', label: 'Moving to a new location', evidence: 'we have moved to Surry Hills' }), 'I saw the news about your move.');
    assert.equal(opening({ key: 'new_owner', label: 'New owners or management', evidence: 'under new ownership' }), 'I saw there’s a new chapter underway at Maison Test.');
    assert.equal(opening({ key: 'new_name', label: 'Recently changed its name or look', evidence: 'formerly known as Test & Co' }), 'I saw the news about the new name.');
    assert.equal(opening({ key: 'new_name', label: 'Recently changed its name or look', evidence: 'our new look is here' }), 'I saw the news about the new look.');
    assert.equal(opening({ key: 'holding_page', label: 'Holding page instead of a full website', evidence: 'Launching soon. Join the waitlist' }), 'I saw Maison Test is launching soon.');
    assert.equal(opening({ key: 'holding_page', label: 'Holding page instead of a full website', evidence: 'Website under construction' }), null);
    assert.equal(opening({ key: 'anniversary', label: 'Celebrating 25 years', evidence: 'celebrating 25 years' }), 'I saw Maison Test is celebrating 25 years.');
    assert.equal(opening({ key: 'anniversary', label: '10 years in 2027 (since 2017)', evidence: 'Since 2017' }), 'I saw Maison Test turns 10 in 2027.');
    assert.equal(fl.draftFirstLine(lead({ key: 'anniversary', label: '10 years in 2027 (since 2017)' }), fl.DEFAULT_FIRST_LINES, new Date('2027-05-01T01:00:00Z')).opening, 'I saw Maison Test is celebrating 10 years.');
    // Only a dated website, or nothing at all: no suggestion.
    for (const key of ['old_copyright', 'not_secure', 'not_mobile', 'old_builder']) assert.equal(opening({ key, label: 'x', evidence: 'x' }), null, key);
    assert.equal(fl.draftFirstLine({ company: 'x', vertical: 'art', why_now: [] }), null);
    assert.equal(fl.draftFirstLine({ company: 'x', vertical: 'art' }), null);
    // Strongest first; a sign with nothing to say gives way to the next.
    const both = fl.draftFirstLine({ company: 'Maison Test', vertical: 'fragrance', why_now: [
      { key: 'anniversary', label: 'Celebrating 25 years' }, { key: 'old_copyright', label: 'Copyright line last updated 2019' },
      { key: 'new_location', label: 'Opening a new location', evidence: 'new flagship' },
    ] }, fl.DEFAULT_FIRST_LINES, now);
    assert.equal(both.sign.key, 'new_location');
    assert.equal(both.opening, 'I saw the news about your new flagship.');
    const fallsBack = fl.draftFirstLine({ company: 'Maison Test', vertical: 'fragrance', why_now: [
      { key: 'holding_page', label: 'Holding page instead of a full website', evidence: 'Coming soon' }, { key: 'anniversary', label: 'Celebrating 20 years' },
    ] }, fl.DEFAULT_FIRST_LINES, now);
    assert.equal(fallsBack.sign.key, 'anniversary');
    // A company name can't bring markup or merge tags into the line.
    assert.equal(opening({ key: 'new_owner', label: 'x' }, { company: 'Shop {{first_name}} <b>' }), 'I saw there’s a new chapter underway at Shop first_name b.');
  });

  it('ends with the line for the lead’s sector, or the line for every other sector', () => {
    const sign = { key: 'new_owner', label: 'New owners or management' };
    const fragrance = fl.draftFirstLine(lead(sign), fl.DEFAULT_FIRST_LINES, now);
    assert.equal(fragrance.project_from, 'sector');
    assert.equal(fragrance.text, `I saw there’s a new chapter underway at Maison Test. ${fl.DEFAULT_FIRST_LINES.projects.fragrance}`);
    assert.deepEqual(fragrance.sign, { key: 'new_owner', label: 'New owners or management', evidence: null });
    const art = fl.draftFirstLine(lead(sign, { vertical: 'art' }), fl.DEFAULT_FIRST_LINES, now);
    assert.deepEqual([art.project_from, art.project], ['general', fl.DEFAULT_FIRST_LINES.general]);
    const own = { general: 'We make films in Sydney.', projects: { art: 'We filmed a gallery opening.' } };
    assert.equal(fl.draftFirstLine(lead(sign, { vertical: 'art' }), own, now).project, 'We filmed a gallery opening.');
    assert.equal(fl.draftFirstLine(lead(sign), own, now).project, 'We make films in Sydney.', 'no fragrance line of their own');
    // Every default suggestion passes the spam check's wording and capitals checks.
    for (const project of [fl.DEFAULT_FIRST_LINES.general, ...Object.values(fl.DEFAULT_FIRST_LINES.projects)]) {
      for (const s of [
        { key: 'new_location', label: 'Opening a new location', evidence: 'new gallery' }, { key: 'new_owner', label: 'New owners' },
        { key: 'new_name', label: 'x', evidence: 'renamed' }, { key: 'holding_page', label: 'x', evidence: 'launching soon' }, { key: 'anniversary', label: 'Celebrating 30 years' },
      ]) {
        const text = fl.draftFirstLine({ company: 'Maison Test', vertical: 'art', why_now: [s] }, { general: project, projects: {} }, now).text;
        const codes = lintEmail({ subject: 'Films for Maison Test', text: `Hi there,\n\n${text}\n\nBest,\nHuman Studios` }).issues.map((i) => i.code);
        assert.ok(!codes.some((c) => ['spam_words', 'caps', 'exclamations', 'placeholder'].includes(c)), `${text}: ${codes.join(', ')}`);
      }
    }
  });

  it('keeps the owner’s lines plain, short and free of links', () => {
    const clean = fl.cleanFirstLines({ general: ' We make <b>films</b>\nin Sydney. ', projects: { art: 'We filmed {{a}} gallery opening.', made_up: 'x', fashion: '  ' } }, { strict: true });
    assert.deepEqual(clean, { general: 'We make b films /b in Sydney.', projects: { art: 'We filmed a gallery opening.' } });
    assert.equal(fl.cleanFirstLines({ general: 'x'.repeat(500) }).general.length, fl.FIRST_LINE_MAX);
    for (const link of ['See https://humanstudios.co/work', 'See www.humanstudios.co', 'See humanstudios.co', 'See our site at example.com.au']) {
      assert.throws(() => fl.cleanFirstLines({ general: link }, { strict: true }), /Leave the link out of the line for every other sector/, link);
    }
    assert.throws(() => fl.cleanFirstLines({ projects: { art: 'see example.com' } }, { strict: true }), /line for Art/);
    // An empty general line goes back to the default; no list of sector lines means the defaults; an emptied list stays empty.
    assert.equal(fl.cleanFirstLines({ general: '' }).general, fl.DEFAULT_FIRST_LINES.general);
    assert.deepEqual(fl.cleanFirstLines({}).projects, fl.DEFAULT_FIRST_LINES.projects);
    assert.deepEqual(fl.cleanFirstLines({ projects: {} }).projects, {});
    assert.deepEqual(DEFAULT_SETTINGS.first_lines, fl.DEFAULT_FIRST_LINES);
  });
});

describe('searches carry on after a restart', async () => {
  const lease = await import('../src/jobs/lease.js');
  const { mergeResumedStats } = await import('../src/scraper/pipeline.js');
  const { isMemoryTight } = await import('../src/utils/memory.js');
  const me = 'dep-2|bbbbbbb|host-2|1|aaaaaa';
  const why = (prev, opts = {}) => lease.describeInterruption(prev, { me, ...opts });

  it('names this server process by deployment, version and host', () => {
    const w = lease.parseWorker(lease.WORKER_ID);
    assert.ok(w.deployment && w.host && w.nonce, lease.WORKER_ID);
    assert.deepEqual(lease.parseWorker('dep-1|-|h|7|abc'), { deployment: 'dep-1', commit: null, host: 'h', pid: '7', nonce: 'abc' });
  });

  it('says why a search stopped, and only counts crashes towards the limit', () => {
    // A new version: whether the old server handed the search back or was stopped before it could.
    for (const status of ['queued', 'running']) {
      const r = why({ status, worker: 'dep-1|aaaaaaa|host-1|1|x', paused: status === 'queued' ? 'shutdown' : null });
      assert.equal(r.kind, 'update');
      assert.equal(r.crash, false);
      assert.match(r.message, /updated to a new version/);
    }
    assert.equal(why({ status: 'running', worker: 'dep-1|bbbbbbb|host-1|1|x' }).kind, 'redeploy');
    // The same deployment restarted: handed back cleanly, after an error, or gone without a word.
    assert.deepEqual(
      [why({ status: 'queued', worker: 'dep-2|bbbbbbb|host-2|1|old', paused: 'shutdown' })].map((r) => [r.kind, r.crash]),
      [['restart', false]],
    );
    assert.equal(why({ status: 'queued', worker: 'dep-2|bbbbbbb|host-2|1|old', paused: 'crash' }).crash, true);
    const oom = why({ status: 'running', worker: 'dep-2|bbbbbbb|host-2|1|old', rssMb: 470 }, { memoryLimitMb: 512 });
    assert.equal(oom.kind, 'memory');
    assert.match(oom.message, /ran out of memory .*470 of 512 MB/);
    const sudden = why({ status: 'running', worker: 'dep-2|bbbbbbb|host-2|1|old', rssMb: 200 }, { memoryLimitMb: 512 });
    assert.equal(sudden.kind, 'sudden');
    assert.equal(sudden.crash, true);
    // A search started before this existed has no server name on it.
    assert.equal(why({ status: 'running', worker: null }).kind, 'restart');
  });

  it('keeps the counts of the first run without counting the same places twice', () => {
    const base = {
      stats: { discovered: 400, crawled: 120, qualified: 0, emails_found: 60, rejected: 100, duplicates: 30 },
      rejectStats: { no_email: 50, unreachable: 20, seen_recently: 30 },
      sourceStats: { overture: { found: 400, new: 300, checked: 120, qualified: 20, errors: 1 } },
    };
    // Since the restart: discovery found 380 again (plus the 25 places the search had dealt with).
    const fresh = {
      stats: { discovered: 405, crawled: 40, qualified: 28, emails_found: 15, rejected: 45, duplicates: 29 },
      rejectStats: { no_email: 10, seen_recently: 35 },
      sourceStats: { overture: { found: 380, new: 280, checked: 40, qualified: 8 }, editorial: { found: 5, new: 5, checked: 2, qualified: 0 } },
    };
    const m = mergeResumedStats(base, fresh);
    assert.deepEqual(m.stats, { discovered: 405, crawled: 160, qualified: 28, emails_found: 75, duplicates: 30, rejected: 115 });
    assert.deepEqual(m.rejectStats, { no_email: 60, unreachable: 20, seen_recently: 35 });
    assert.deepEqual(m.sourceStats.overture, { found: 400, new: 300, checked: 160, qualified: 28, errors: 1 });
    assert.deepEqual(m.sourceStats.editorial, { found: 5, new: 5, checked: 2, qualified: 0 });
    // A search that wasn't interrupted is saved as it is.
    assert.equal(mergeResumedStats(null, fresh), fresh);
  });

  it('slows a search down only when memory is close to a known limit', () => {
    const mb = 1048576;
    assert.equal(isMemoryTight({ rss: 400 * mb, limit: 512 * mb }), true);
    assert.equal(isMemoryTight({ rss: 300 * mb, limit: 512 * mb }), false);
    assert.equal(isMemoryTight({ rss: 4000 * mb, limit: 0 }), false, 'no known limit, no slowing down');
  });
});

describe('the nightly search', async () => {
  const nightly = await import('../src/jobs/nightly.js');
  const sydney = { start: '01:30', end: '07:00', timeZone: 'Australia/Sydney' };
  const at = (iso, o = sydney) => nightly.nightlyWindow(new Date(iso), o);
  const hours = (w) => (w.endAt - w.startAt) / 3600000;

  it('opens at 1:30am and closes at 7am Sydney time, one window a night', () => {
    const before = at('2026-12-13T13:08:00Z'); // Mon 14 Dec, 12:08am in Sydney
    assert.equal(before.open, false);
    assert.equal(before.key, '2026-12-14');
    assert.equal(before.startAt.toISOString(), '2026-12-13T14:30:00.000Z'); // 1:30am AEDT
    assert.equal(before.endAt.toISOString(), '2026-12-13T20:00:00.000Z'); // 7:00am AEDT
    const opening = at('2026-12-13T14:30:00Z');
    assert.equal(opening.open, true);
    assert.equal(opening.key, '2026-12-14');
    assert.equal(at('2026-12-13T19:59:59Z').open, true);
    const closed = at('2026-12-13T20:00:00Z');
    assert.equal(closed.open, false, '7:00am is the end');
    assert.equal(closed.key, '2026-12-15', 'the next window is the following night');
    assert.equal(closed.startAt.toISOString(), '2026-12-14T14:30:00.000Z');
  });

  it('follows daylight saving', () => {
    // Clocks go forward at 2am on Sunday 4 October 2026: 1:30am AEST to 7:00am AEDT is 4.5 hours.
    const spring = at('2026-10-03T16:00:00Z');
    assert.equal(spring.open, true);
    assert.equal(spring.startAt.toISOString(), '2026-10-03T15:30:00.000Z');
    assert.equal(spring.endAt.toISOString(), '2026-10-03T20:00:00.000Z');
    assert.equal(hours(spring), 4.5);
    // Clocks go back at 3am on Sunday 5 April 2026: that night is 6.5 hours.
    const autumn = at('2026-04-04T15:00:00Z');
    assert.equal(autumn.endAt.toISOString(), '2026-04-04T21:00:00.000Z');
    assert.equal(hours(autumn), 6.5);
  });

  it('handles a window that runs past midnight', () => {
    const late = { start: '22:00', end: '06:00', timeZone: 'Australia/Sydney' };
    const evening = at('2026-12-14T12:00:00Z', late); // 11pm Mon
    const small = at('2026-12-14T16:00:00Z', late); // 3am Tue
    assert.equal(evening.open, true);
    assert.equal(small.open, true);
    assert.equal(evening.key, '2026-12-14');
    assert.equal(small.key, '2026-12-14', 'the same night, so one search');
    assert.equal(hours(evening), 8);
    const midday = at('2026-12-15T01:00:00Z', late); // 12pm Tue
    assert.equal(midday.open, false);
    assert.equal(midday.key, '2026-12-15');
  });

  it('writes times the way people say them', () => {
    assert.equal(nightly.clockLabel(new Date('2026-12-13T20:00:00Z')), '7:00am');
    assert.equal(nightly.clockLabel(new Date('2026-12-14T01:05:00Z')), '12:05pm');
    assert.equal(nightly.whenLabel(new Date('2026-12-13T10:15:00Z')), 'Sun 13 Dec, 9:15pm');
    assert.deepEqual(['01:30', '07:00', '00:00', '12:00', '23:30'].map(nightly.clockText), ['1:30am', '7:00am', '12:00am', '12:00pm', '11:30pm']);
  });

  it('copies every setting of the search it repeats except websites added by hand', () => {
    const src = {
      id: 7, verticals: ['fashion', 'beauty'], lead_types: ['brand'], areas: ['eastern'], keywords: 'bridal', target_count: 500,
      min_score: 60, require_email: false, strict_hq: true, refresh_only: true, find_people: true, schedule: 'daily', parent_id: 3,
      seed_urls: ['https://a.example'], sources: ['manual', 'osm', 'overture'], log: [{ msg: 'old' }], status: 'done', origin: 'manual',
    };
    assert.deepEqual(nightly.nightlyFields(src), {
      verticals: ['fashion', 'beauty'], lead_types: ['brand'], areas: ['eastern'], keywords: 'bridal', target_count: 500,
      min_score: 60, require_email: false, strict_hq: true, refresh_only: true, find_people: true, sources: ['osm', 'overture'],
      seed_urls: [], schedule: null, parent_id: null,
    });
    assert.deepEqual(nightly.nightlyFields({ ...src, sources: ['manual'] }).sources, [], 'only hand-added websites: the recommended sources');
  });

  it('keeps its own settings to the choices the Find page offers, and needs a sector', () => {
    const clean = nightly.cleanNightlySearch;
    assert.equal(clean(null), null, 'none: it repeats your latest search');
    assert.equal(clean(undefined), null);
    assert.deepEqual(clean({
      verticals: ['fashion', 'nope', 'fashion', 'toString', 7], lead_types: ['indie_brand', 'constructor'], areas: ['east', 'mars'],
      keywords: '  bridal, resort wear  ', sources: ['osm', 'manual', 'overture', 'Bad key!'], min_score: '60', require_email: false,
      strict_hq: 1, refresh_only: true, find_people: true, target_count: 500, seed_urls: ['https://a.example'], schedule: 'daily',
    }), {
      verticals: ['fashion'], lead_types: ['indie_brand'], areas: ['east'], keywords: 'bridal, resort wear', sources: ['osm', 'overture'],
      min_score: 60, require_email: false, strict_hq: true, refresh_only: true, find_people: true,
    }, 'no number of leads, websites or repeat: it runs until the end of the night');
    assert.deepEqual(clean({ verticals: ['wine'] }), {
      verticals: ['wine'], lead_types: [], areas: [], keywords: '', sources: [], min_score: 40,
      require_email: true, strict_hq: false, refresh_only: false, find_people: false,
    }, 'the Find page’s defaults for anything not chosen');
    assert.deepEqual(clean({ verticals: ['art'], areas: ['all', 'east'] }).areas, [], 'all of Greater Sydney');
    assert.deepEqual([250, -5, 'lots', 62.6].map((min_score) => clean({ verticals: ['art'], min_score }).min_score), [100, 0, 40, 63]);
    assert.equal(clean({ verticals: ['art'], keywords: 'x'.repeat(400) }).keywords.length, 300);
    assert.equal(clean({ verticals: ['art'], keywords: { a: 1 } }).keywords, '');
    assert.deepEqual(clean({ verticals: ['art'], sources: ['osm', 'gone'] }, { sources: ['osm', 'overture'] }).sources, ['osm'], 'only sources there are');
    const refused = (value) => assert.throws(() => clean(value, { strict: true }), (err) => err.status === 400, JSON.stringify(value));
    refused({ verticals: [] });
    refused({ verticals: ['nope'] });
    refused({});
    refused('fashion');
    refused(['fashion']);
    assert.equal(clean({ verticals: ['nope'] }), null, 'stored settings with no sector left: none, so it repeats your latest search');
    assert.equal(clean('fashion'), null);
    // A nightly search started from its own settings: no websites added by hand, no repeat, no parent.
    assert.deepEqual(nightly.nightlyFields(clean({ verticals: ['hotels'], sources: ['starter'] })), {
      verticals: ['hotels'], lead_types: [], areas: [], keywords: '', sources: ['starter'], target_count: undefined, min_score: 40,
      require_email: true, strict_hq: false, refresh_only: false, find_people: false, seed_urls: [], schedule: null, parent_id: null,
    });
  });

  it('keeps going until the end of the night, whatever the number of leads', async () => {
    const { searchPlan } = await import('../src/scraper/pipeline.js');
    const now = Date.parse('2026-12-13T15:00:00Z'); // 2am in Sydney
    const nightly = searchPlan({ target_count: 50, deadline_at: '2026-12-13T20:00:00.000Z' }, now);
    assert.equal(nightly.target, Infinity, 'no number of leads stops it');
    assert.equal(nightly.timeoutMs, 5 * 3600000, 'it runs until 7am');
    assert.equal(nightly.directoryLimit, 15000, 'and draws on as many directory places as any search can');
    assert.equal(searchPlan({ target_count: 50, deadline_at: '2026-12-13T14:00:00.000Z' }, now).timeoutMs, 0, 'a night already over stops at once');
    // Other searches stop at their number of leads, within their time limit.
    assert.deepEqual(searchPlan({ target_count: 500 }, now), { target: 500, deadline: null, timeoutMs: 45 * 60000, directoryLimit: 12500 });
    const resumed = searchPlan({ target_count: 20, active_ms: '600000' }, now);
    assert.equal(resumed.timeoutMs, 15 * 60000, 'a search carried on after a restart keeps the time it had used');
    assert.equal(resumed.directoryLimit, 1500);
  });

  it('is on by default, from 1:30am to 7:00am, repeating your latest search until it has settings of its own', () => {
    assert.deepEqual(DEFAULT_SETTINGS.nightly, { enabled: true, start: '01:30', end: '07:00', search: null });
  });
});

describe('cadences: steps, versions and A/B results', async () => {
  const { readSteps, lintCadence, abVerdict } = await import('../src/routes/cadences.js');
  const { usesPersonalLine, stepWithVariant } = await import('../src/email/variants.js');
  const email = (subject, body, extra = {}) => ({ kind: 'email', variants: [{ subject, body_text: body }], ...extra });

  it('starts with an email, keeps waits sensible and reads up to four versions', () => {
    assert.match(readSteps([]).error, /at least one step/);
    assert.match(readSteps([{ kind: 'call' }]).error, /first step has to be an email/);
    const { steps } = readSteps([
      email('Hello {{company}}', 'Hi'),
      { kind: 'call', delay_days: 0, notes: '  Ring them  ' },
      email('ignored: it replies in the thread', 'Following up', { delay_days: 0 }),
      email('A fresh start', 'New thread', { delay_days: 99, new_thread: true }),
      { kind: 'nonsense', variants: [{ subject: 'x', body_text: 'y' }] },
    ]);
    assert.deepEqual(steps.map((s) => [s.step_order, s.kind, s.delay_days, s.new_thread]), [
      [1, 'email', 0, false], [2, 'call', 0, false], [3, 'email', 1, false], [4, 'email', 60, true], [5, 'email', 3, false],
    ]);
    assert.equal(steps[1].notes, 'Ring them');
    assert.equal(steps[2].variants[0].subject, '', 'a reply in the thread has no subject of its own');
    assert.equal(steps[3].variants[0].subject, 'A fresh start');
    assert.match(readSteps([{ kind: 'email', variants: [] }]).error, /write the email/);
    const five = Array.from({ length: 5 }, () => ({ subject: 's', body_text: 'b' }));
    assert.match(readSteps([{ kind: 'email', variants: five }]).error, /up to 4 versions/);
    assert.match(readSteps([{ kind: 'email', variants: [{ subject: 's', body_text: 'b', active: false }] }]).error, /switch on at least one/);
    assert.match(readSteps(Array.from({ length: 13 }, () => email('s', 'b'))).error, /up to 12 steps/);
  });

  it('checks every version switched on, and warns about too many emails', () => {
    const settings = { sender: { signature: 'Alex\nHuman Studios' } };
    const steps = [
      { kind: 'email', variants: [{ label: 'A', subject: 'Hello', body_text: 'Hi there', active: true }, { label: 'B', subject: 'Re: hello', body_text: 'Hi', active: true }] },
      { kind: 'email', variants: [{ label: 'A', subject: '', body_text: '', active: true }] },
      { kind: 'email', new_thread: true, variants: [{ label: 'A', subject: '', body_text: 'New thread', active: true }] },
    ];
    const errors = lintCadence(steps, settings).filter((i) => i.level === 'error').map((i) => [i.step, i.version, i.code]);
    assert.deepEqual(errors, [[1, 'B', 'fake_reply'], [2, 'A', 'empty_body'], [3, 'A', 'empty_subject']]);
    const many = Array.from({ length: 5 }, () => ({ kind: 'email', variants: [{ label: 'A', subject: 'Hi', body_text: 'Hello', active: true }] }));
    assert.ok(lintCadence(many, settings).some((i) => i.code === 'many_emails'));
  });

  it('gives each person a version’s own words, with a subject only where the email starts a thread', () => {
    const v = { id: 9, subject: 'Version subject', body_text: 'Version words' };
    assert.deepEqual(stepWithVariant({ step_order: 1, subject: 'old', body_text: 'old', builder: { x: 1 }, attachment_ids: [4] }, v),
      { step_order: 1, subject: 'Version subject', body_text: 'Version words', body_html: '', builder: null, attachment_ids: [] });
    assert.deepEqual(stepWithVariant({ step_order: 1, attachment_ids: [] }, { ...v, attachment_ids: [3, 7] }).attachment_ids, [3, 7],
      'each version carries its own files');
    assert.equal(stepWithVariant({ step_order: 2 }, v).subject, '');
    assert.equal(stepWithVariant({ step_order: 2, new_thread: true }, v).subject, 'Version subject');
    assert.equal(stepWithVariant({ step_order: 1, subject: 's' }, null).subject, 's', 'a step without versions sends as written');
    assert.equal(usesPersonalLine({ subject: '', body_text: '{{ personal_line|Fallback}}' }), true);
    assert.equal(usesPersonalLine({ subject: 'Hi', body_text: 'Hello' }), false);
  });

  it('names a winner only with enough emails and a real difference', () => {
    assert.equal(abVerdict([{ label: 'A', sent: 50, replies: 5, live: true }]), null, 'one version: nothing to compare');
    let v = abVerdict([{ label: 'A', sent: 29, replies: 9, live: true }, { label: 'B', sent: 40, replies: 0, live: true }]);
    assert.equal(v.state, 'too_early');
    assert.match(v.message, /A has 29/);
    // 30% against 5% of 60 each: clearly better.
    v = abVerdict([{ label: 'A', sent: 60, replies: 3, live: true }, { label: 'B', sent: 60, replies: 18, live: true }]);
    assert.equal(v.state, 'winner');
    assert.equal(v.leader, 'B');
    assert.ok(v.confidence > 0.99);
    // 10% against 7% of 40 each: could be chance.
    v = abVerdict([{ label: 'A', sent: 40, replies: 4, live: true }, { label: 'B', sent: 40, replies: 3, live: true }]);
    assert.equal(v.state, 'no_difference');
    assert.equal(v.leader, 'A');
    assert.ok(v.confidence < 0.95);
    v = abVerdict([{ label: 'A', sent: 40, replies: 0, live: true }, { label: 'B', sent: 40, replies: 0, live: true }]);
    assert.equal(v.state, 'no_difference');
    assert.equal(v.leader, null);
    // A version switched off doesn't take part.
    v = abVerdict([{ label: 'A', sent: 5, replies: 0, live: false }, { label: 'B', sent: 40, replies: 1, live: true }, { label: 'C', sent: 40, replies: 9, live: true }]);
    assert.equal(v.state, 'winner');
    assert.equal(v.leader, 'C');
  });
});

describe('importing leads: Apollo exports and other CSVs', () => {
  // Made-up people and businesses, laid out the way Apollo exports them.
  const apolloRow = {
    'First Name': 'Sophie', 'Last Name': 'Lee', Title: 'Founder & Creative Director', 'Company Name': 'Maison Testlabel',
    'Company Name for Emails': 'Maison Testlabel', Email: 's.lee@maisontestlabel.com.au', 'Email Status': 'Verified',
    'Primary Email Catch-all Status': 'Not Catch-all', 'Corporate Phone': '+61 2 9000 0000',
    'Person Linkedin Url': 'http://www.linkedin.com/in/sophie-lee-testlabel', Website: 'http://www.maisontestlabel.com',
    'Company Linkedin Url': 'http://www.linkedin.com/company/maison-testlabel', 'Facebook Url': 'https://facebook.com/maisontestlabel',
    City: 'Sydney', State: 'New South Wales', Country: 'Australia', 'Company Address': '1 Test Lane, Alexandria NSW 2015',
    'Company City': 'Alexandria', 'Company State': 'New South Wales', 'Company Country': 'Australia', Industry: 'apparel & fashion',
    'Email Bounced': 'false', Lists: 'Spring list; Sydney', 'Apollo Contact Id': 'c1', 'Apollo Account Id': 'a1',
    'Secondary Email': 'hello@maisontestlabel.com.au', 'Secondary Email Status': 'Unverified',
  };

  it('recognises an Apollo export by its columns, and nothing else', () => {
    assert.deepEqual(leadImport.detectSource(Object.keys(apolloRow)), { name: 'Apollo', tag: 'apollo' });
    assert.deepEqual(leadImport.detectSource(['Company Name for Emails', 'Email Status', 'Email']), { name: 'Apollo', tag: 'apollo' });
    assert.deepEqual(leadImport.detectSource(['company', 'email', 'website']), { name: null, tag: null });
  });

  it('reads the person, the business and each address from an Apollo row', () => {
    const c = leadImport.readRow(apolloRow);
    assert.equal(c.company, 'Maison Testlabel');
    assert.equal(c.website, 'http://www.maisontestlabel.com');
    assert.equal(c.firstName, 'Sophie');
    assert.equal(c.name, 'Sophie Lee');
    assert.equal(c.title, 'Founder & Creative Director');
    assert.equal(c.companyPhone, '+61 2 9000 0000');
    assert.equal(c.personLinkedin, 'http://www.linkedin.com/in/sophie-lee-testlabel');
    assert.equal(c.companyLinkedin, 'http://www.linkedin.com/company/maison-testlabel');
    assert.equal(c.facebook, 'https://facebook.com/maisontestlabel');
    assert.equal(c.address, '1 Test Lane, Alexandria NSW 2015');
    assert.equal(c.suburb, 'Alexandria', 'a suburb in the city column, not "Sydney"');
    assert.equal(c.category, 'Apparel & fashion');
    assert.equal(c.vertical, 'fashion');
    assert.deepEqual(c.tags, ['spring list', 'sydney']);
    assert.deepEqual(c.emails, [
      { email: 's.lee@maisontestlabel.com.au', primary: true, verdict: 'ok' },
      { email: 'hello@maisontestlabel.com.au', verdict: 'unverified' },
    ]);
  });

  it('reads the app’s own columns as before, and tells a company "name" from a person’s', () => {
    const own = leadImport.readRow({ company: 'Atelier Test', email: 'hello@ateliertest.com.au', website: 'ateliertest.com.au', first_name: 'Mia', suburb: 'Surry Hills', vertical: 'Beauty', notes: 'From the fair' });
    assert.equal(own.company, 'Atelier Test');
    assert.equal(own.firstName, 'Mia');
    assert.equal(own.suburb, 'Surry Hills');
    assert.equal(own.vertical, 'beauty', 'a sector by its name, any case');
    assert.equal(own.notes, 'From the fair');
    assert.deepEqual(own.emails, [{ email: 'hello@ateliertest.com.au', primary: true, verdict: 'unverified' }], 'no status column: nothing marked verified');
    assert.equal(leadImport.readRow({ name: 'Studio Test', email: 'hi@studiotest.com.au' }).company, 'Studio Test');
    const both = leadImport.readRow({ name: 'Mia Chen', company: 'Studio Test', email: 'mia@studiotest.com.au' });
    assert.equal(both.company, 'Studio Test');
    assert.equal(both.name, 'Mia Chen');
  });

  it('emails only addresses the file marks verified', () => {
    const v = (s, o) => leadImport.emailVerdict(s, o);
    for (const s of ['Verified', 'valid', 'Deliverable']) assert.equal(v(s), 'ok', s);
    // Apollo's "likely to engage" is a guess about the person, not a check of the address.
    for (const s of ['Unverified', 'Guessed', 'Unavailable', 'Catch-all', 'Likely to engage', '']) assert.equal(v(s), 'unverified', s || '(blank)');
    for (const s of ['Bounced', 'Invalid', 'Undeliverable', 'Unsubscribed']) assert.equal(v(s), 'bad', s);
    assert.equal(v('Verified', { bounced: true }), 'bad', 'Apollo’s "Email Bounced" wins');
    assert.equal(v(''), 'unverified', 'a file with no status column marks nothing verified');
    assert.equal(v(undefined), 'unverified');
  });

  it('keeps leads meetable in Sydney, going by the row’s own location columns', () => {
    const where = (c) => leadImport.locationVerdict(c);
    assert.equal(where({ city: 'Sydney', state: 'New South Wales', country: 'Australia' }), null);
    assert.equal(where({ companyCity: 'Alexandria', companyState: 'NSW' }), null);
    assert.equal(where({ city: 'Sydney', companyCity: 'Melbourne', companyState: 'Victoria' }), null, 'the person is in Sydney');
    assert.equal(where({ city: 'Melbourne', state: 'Victoria', companyCity: 'Melbourne', companyState: 'Victoria' }), 'outside Sydney');
    assert.equal(where({ city: 'Brisbane' }), 'outside Sydney');
    assert.equal(where({ city: 'London', country: 'United Kingdom' }), 'outside Australia');
    assert.equal(where({}), null, 'no location: the person importing vouches for it');
  });
});

// ---------------------------------------------------------------------------
// The booking page (src/booking/): free times, the booking form, which websites may use it
// ---------------------------------------------------------------------------
const slotsMod = await import('../src/booking/slots.js');
const bookingsMod = await import('../src/booking/bookings.js');
const { bookingOriginAllowed } = await import('../src/routes/booking.js');

describe('booking page: free times', () => {
  const hours = { ...DEFAULT_SETTINGS.booking }; // 9am-4pm Sydney, a 30-minute call every half hour
  const sydney = (d) => policy.zonedParts(d, 'Australia/Sydney');
  const hhmm = (d) => `${sydney(d).hour}:${String(sydney(d).minute).padStart(2, '0')}`;
  const HOLIDAYS_2027 = ['2027-01-01', '2027-01-26', '2027-03-26', '2027-03-27', '2027-03-28', '2027-03-29', '2027-04-25', '2027-06-14',
    '2027-10-04', '2027-12-25', '2027-12-26', '2027-12-27', '2027-12-28'];

  it('opens every weekday up to the end of the month a year ahead, except NSW public holidays', () => {
    const now = new Date('2026-12-14T00:00:00Z'); // Monday 11am in Sydney
    const slots = slotsMod.candidateSlots(hours, now);
    // Today, from the next time that hasn't started: 11am is starting, so 11:30.
    assert.equal(slots[0].start.toISOString(), '2026-12-14T00:30:00.000Z');
    assert.equal(slots[0].dateKey, '2026-12-14');
    const days = [...new Set(slots.map((s) => s.dateKey))];
    // Saturdays and Sundays are closed, and so are Christmas Day (Friday), Boxing Day's extra day (Monday 28th,
    // as Boxing Day is a Saturday) and New Year's Day (Friday).
    assert.deepEqual(days.filter((k) => k < '2027-01-04'), ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18',
      '2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-29', '2026-12-30', '2026-12-31']);
    const weekdays = [];
    for (let t = Date.UTC(2026, 11, 14); t <= Date.UTC(2027, 11, 31); t += 86400000) {
      const d = new Date(t);
      if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) weekdays.push(d.toISOString().slice(0, 10));
    }
    const holidays = ['2026-12-25', '2026-12-26', '2026-12-28', ...HOLIDAYS_2027];
    assert.deepEqual(days, weekdays.filter((k) => !holidays.includes(k)), 'Monday to Friday, 14 December 2026 to 31 December 2027, but the holidays');
    assert.equal(days.length, 265);
    assert.equal(days.at(-1), '2027-12-31', 'up to the end of the month a year ahead');
    assert.deepEqual([slotsMod.bookingRange(hours, now).from, slotsMod.bookingRange(hours, now).until], ['2026-12-14', '2027-12-31']);
    assert.equal(slots.filter((s) => s.dateKey === '2026-12-17').length, 14, 'fourteen half-hours on a Thursday: 9am to the 3:30pm start that ends at 4pm');
    const last = slots.filter((s) => s.dateKey === '2026-12-15').at(-1);
    assert.deepEqual([sydney(last.start).hour, sydney(last.start).minute, sydney(last.end).hour], [15, 30, 16]);
    assert.ok(slots.every((s) => s.end - s.start === 30 * 60000));
    // On the hour and half hour in Sydney time, inside the hours, all year: across both changes of the clocks.
    assert.ok(slots.every((s) => sydney(s.start).minute % 30 === 0 && sydney(s.start).hour >= 9 && sydney(s.end).hour * 60 + sydney(s.end).minute <= 16 * 60));
    assert.ok(slots.every((s, i) => i === 0 || s.start > slots[i - 1].start), 'in order, none twice');
  });

  it('offers today’s times that haven’t started, and none once the day is over', () => {
    assert.equal(hhmm(slotsMod.candidateSlots(hours, new Date('2026-12-14T03:00:00Z'))[0].start), '14:30', 'at 2pm, 2pm has started');
    assert.equal(hhmm(slotsMod.candidateSlots(hours, new Date('2026-12-14T03:00:01Z'))[0].start), '14:30');
    const evening = slotsMod.candidateSlots(hours, new Date('2026-12-14T06:00:00Z')); // Monday 5pm in Sydney
    assert.deepEqual([evening[0].dateKey, hhmm(evening[0].start)], ['2026-12-15', '9:00'], 'after the last time, the next morning');
    const friday = slotsMod.candidateSlots(hours, new Date('2026-12-18T06:00:00Z')); // Friday 5pm in Sydney
    assert.deepEqual([friday[0].dateKey, hhmm(friday[0].start)], ['2026-12-21', '9:00'], 'after Friday, Monday morning');
  });

  it('checks one date at a time (for a booking)', () => {
    const now = new Date('2026-12-14T00:00:00Z');
    const day = (key) => slotsMod.candidateSlots(hours, now, { day: key });
    assert.equal(day('2026-12-14')[0].start.toISOString(), '2026-12-14T00:30:00.000Z');
    assert.equal(day('2026-12-19').length, 0, 'a Saturday');
    assert.equal(day('2026-12-20').length, 0, 'a Sunday');
    assert.equal(day('2026-12-21').length, 14, 'a Monday');
    assert.equal(day('2027-12-31').length, 14, 'the last date');
    assert.equal(day('2028-01-01').length, 0, 'past the end');
    assert.equal(day('2026-12-13').length, 0, 'passed');
    assert.equal(day('2026-12-25').length, 0, 'Christmas Day');
    assert.equal(day('not a date').length, 0);
    assert.equal(day('2026-12').length, 0);
  });

  it('keeps to Sydney time when daylight saving ends and starts', () => {
    const now = new Date('2027-04-01T00:00:00Z'); // Thursday 11am AEDT; daylight saving ends on Sunday 4 April
    const slots = slotsMod.candidateSlots(hours, now);
    const nineAm = (list) => list.filter((s) => hhmm(s.start) === '9:00').map((s) => s.start.toISOString());
    assert.deepEqual(nineAm(slots).slice(0, 4), ['2027-04-01T22:00:00.000Z', '2027-04-04T23:00:00.000Z', '2027-04-05T23:00:00.000Z', '2027-04-06T23:00:00.000Z'],
      'Friday 9am AEDT (UTC+11); from Monday, 9am AEST (UTC+10)');
    // Daylight saving starts on Sunday 3 October: Friday 1st is AEST, Tuesday 5th AEDT (Monday 4th is Labour Day).
    assert.deepEqual(nineAm(slots.filter((s) => s.dateKey >= '2027-10-01' && s.dateKey <= '2027-10-05')), ['2027-09-30T23:00:00.000Z', '2027-10-04T22:00:00.000Z']);
    // Hours across a change of the clocks. Sydney's clocks change on a Sunday, which is closed, but the booking
    // time zone is a setting: Jerusalem's go from 2am to 3am on a Friday. No time is offered twice.
    const jerusalem = { ...hours, timezone: 'Asia/Jerusalem', start_time: '00:00', end_time: '06:00' };
    const night = slotsMod.candidateSlots(jerusalem, now, { day: '2028-03-24' });
    const local = (d) => new Intl.DateTimeFormat('en-AU', { timeZone: 'Asia/Jerusalem', hour: 'numeric', minute: '2-digit', hourCycle: 'h23' }).format(d);
    assert.deepEqual(night.map((s) => local(s.start)), ['00:00', '00:30', '01:00', '01:30', '03:00', '03:30', '04:00', '04:30', '05:00', '05:30']);
    assert.ok(night.every((s, i) => i === 0 || s.start - night[i - 1].start === 30 * 60000), 'half an hour apart in real time');
  });

  it('takes out busy times with the buffer around them; a date is full only when every time is taken', () => {
    const now = new Date('2026-12-14T00:00:00Z');
    const slots = slotsMod.candidateSlots(hours, now).filter((s) => s.dateKey <= '2026-12-16');
    const busy = [{ start: '2026-12-14T23:00:00Z', end: '2026-12-14T23:45:00Z' }]; // Tuesday 10am to 10:45am
    let free = slotsMod.freeSlots(slots, { busy });
    const tuesday = (list) => list.filter((s) => s.dateKey === '2026-12-15').map((s) => hhmm(s.start));
    assert.deepEqual(tuesday(free).slice(0, 4), ['9:00', '9:30', '11:00', '11:30'], '10:00 and 10:30 overlap the busy time');
    free = slotsMod.freeSlots(slots, { busy, buffer_minutes: 15 });
    assert.deepEqual(tuesday(free).slice(0, 3), ['9:00', '11:00', '11:30'], '9:45 to 11:00 kept free: the busy time and 15 minutes either side');
    // Calls booked here take only their own times: the rest of the date stays open.
    const bookings = [{ start: '2026-12-14T22:00:00Z', end: '2026-12-14T22:30:00Z' }, { start: '2026-12-15T03:00:00Z', end: '2026-12-15T03:30:00Z' }];
    free = slotsMod.freeSlots(slots, { bookings });
    assert.equal(tuesday(free).length, 12, 'two calls booked, twelve times left');
    assert.ok(!tuesday(free).includes('9:00') && !tuesday(free).includes('14:00'));
    // Busy from 8am to 4pm, in pieces that overlap and come in no order: Tuesday has nothing left.
    const allDay = [{ start: '2026-12-15T01:00:00Z', end: '2026-12-15T05:00:00Z' }, { start: '2026-12-14T21:00:00Z', end: '2026-12-15T00:00:00Z' },
      { start: '2026-12-14T23:30:00Z', end: '2026-12-15T02:00:00Z' }];
    free = slotsMod.freeSlots(slots, { busy: allDay });
    assert.equal(tuesday(free).length, 0);
    assert.equal(free.filter((s) => s.dateKey === '2026-12-16').length, 14, 'Wednesday is open');
    // Busy from 8am to 3:30pm leaves the last time, 3:30pm to 4pm.
    free = slotsMod.freeSlots(slots, { busy: [...allDay.slice(1), { start: '2026-12-15T01:00:00Z', end: '2026-12-15T04:30:00Z' }] });
    assert.deepEqual(tuesday(free), ['15:30']);
  });

  it('a call being moved doesn’t stand in its own way', () => {
    const busy = [{ start: '2026-12-15T00:00:00Z', end: '2026-12-15T01:30:00Z' }];
    assert.deepEqual(slotsMod.withoutInterval(busy, '2026-12-15T00:30:00Z', '2026-12-15T01:00:00Z'), [
      { start: '2026-12-15T00:00:00.000Z', end: '2026-12-15T00:30:00.000Z' },
      { start: '2026-12-15T01:00:00.000Z', end: '2026-12-15T01:30:00.000Z' },
    ]);
    assert.deepEqual(slotsMod.withoutInterval(busy, '2026-12-16T00:00:00Z', '2026-12-16T00:30:00Z'), busy);
  });
});

describe('booking page: the form and who may use it', () => {
  const b = DEFAULT_SETTINGS.booking;
  const ok = { name: '  Jane   Doe ', email: ' Jane@Brand.com.au ', start: '2026-12-15T00:00:00.000Z', location: 'meet', time_zone: 'Australia/Sydney' };

  it('tidies the form and names the field to fix', () => {
    const data = bookingsMod.cleanBookingInput({ ...ok, notes: 'Hello <b>there</b>', website: 'https://www.brand.com.au/about' }, b);
    assert.equal(data.name, 'Jane Doe');
    assert.equal(data.email, 'jane@brand.com.au');
    assert.equal(data.notes, 'Hello bthere/b');
    assert.equal(data.website, 'https://www.brand.com.au/about');
    assert.equal(data.timeZone, 'Australia/Sydney');
    const code = (input) => { try { bookingsMod.cleanBookingInput(input, b); return null; } catch (err) { return err.code; } };
    assert.equal(code({ ...ok, name: ' ' }), 'name');
    assert.equal(code({ ...ok, email: 'jane@brand' }), 'email');
    assert.equal(code({ ...ok, location: 'phone' }), 'phone', 'a phone call needs a number');
    assert.equal(code({ ...ok, location: 'phone', phone: '+61 2 9000 0000' }), null);
    assert.equal(code({ ...ok, start: 'soon' }), 'start');
    assert.equal(bookingsMod.cleanBookingInput({ ...ok, location: 'teleport' }, b).location, 'meet', 'an unknown way to meet becomes the first one offered');
    assert.equal(bookingsMod.cleanBookingInput({ ...ok, website: 'not a site', time_zone: 'Mars/Base' }, b).website, '');
    assert.equal(bookingsMod.cleanBookingInput({ ...ok, time_zone: 'Mars/Base' }, b).timeZone, null);
  });

  it('answers humanstudios.co, the shop’s own Shopify address and the app itself, not other websites or stores', () => {
    const req = { protocol: 'https', headers: {}, get: () => 'outreach.example.test' };
    for (const o of ['https://www.humanstudios.co', 'https://humanstudios.co', 'https://7rmvf0-kh.myshopify.com', 'https://outreach.example.test', undefined]) {
      assert.equal(bookingOriginAllowed(o, req), true, String(o));
    }
    // Anyone can open a Shopify store or make a shareable preview link, so those aren't let in.
    for (const o of ['https://evil.example', 'http://www.humanstudios.co', 'https://humanstudios.co.evil.example', 'https://x.myshopify.com.evil.example',
      'https://human-studios.myshopify.com', 'https://abc123.shopifypreview.com']) {
      assert.equal(bookingOriginAllowed(o, req), false, o);
    }
  });

  it('the private link goes to the booking page with the booking’s key', () => {
    assert.equal(bookingsMod.manageUrl(b, 'abc_DEF-123'), 'https://www.humanstudios.co/pages/book-a-call?booking=abc_DEF-123');
    assert.equal(bookingsMod.hashToken('x').length, 64);
  });
});

describe('database time limits', () => {
  it('every connection has a limit for connecting, for one statement and for a transaction left open', async () => {
    const { poolConfig } = await import('../src/db.js');
    const c = poolConfig('postgres://u:p@db.example:5432/app');
    assert.equal(c.connectionTimeoutMillis, 15_000);
    assert.equal(c.statement_timeout, 120_000);
    assert.equal(c.idle_in_transaction_session_timeout, 300_000);
    assert.equal(c.keepAlive, true);
  });

  it('a database that never answers gives an error instead of a request that waits for ever', async () => {
    const net = await import('node:net');
    const pg = (await import('pg')).default;
    const { poolConfig } = await import('../src/db.js');
    const sockets = [];
    const server = net.createServer((s) => sockets.push(s)); // accepts, then says nothing
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const pool = new pg.Pool(poolConfig(`postgres://u:p@127.0.0.1:${server.address().port}/app`, { connectionTimeoutMillis: 300 }));
    const started = Date.now();
    try {
      await assert.rejects(pool.query('SELECT 1'), /timeout/i);
      assert.ok(Date.now() - started < 5000, `gave up after ${Date.now() - started} ms`);
    } finally {
      await pool.end().catch(() => {});
      for (const s of sockets) s.destroy();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

describe('the link to the database', () => {
  it('knows a private or checked link from one that crosses the internet unchecked', async () => {
    const { databaseLink, poolConfig } = await import('../src/db.js');
    const d = (url, ca = '') => {
      const l = databaseLink(url, ca);
      return [l.kind, l.ssl, Boolean(l.warning)];
    };
    // Railway's private network, and a database on this machine: as before, no warning.
    assert.deepEqual(d('postgres://u:p@postgres.railway.internal:5432/railway'), ['private', { rejectUnauthorized: false }, false]);
    assert.deepEqual(d('postgres://u:p@127.0.0.1:5432/app'), ['local', undefined, false]);
    assert.deepEqual(d('postgres://u:p@localhost/app'), ['local', undefined, false]);
    // Railway's public address: still connects as before (TLS, certificate not checked), with a warning saying what to do.
    const pub = databaseLink('postgres://u:p@roundhouse.proxy.rlwy.net:41234/railway', '');
    assert.deepEqual([pub.kind, pub.ssl], ['unverified', { rejectUnauthorized: false }]);
    assert.match(pub.warning, /\$\{\{Postgres\.DATABASE_URL\}\}.*private network/);
    assert.match(databaseLink('postgres://u:p@db.example.com/app', '').warning, /unencrypted/);
    assert.deepEqual(d('postgres://u:p@db.example.com/app?sslmode=no-verify'), ['unverified', { rejectUnauthorized: false }, true]);
    // Checked: by pg (sslmode=verify-full), or against a CA certificate given in DATABASE_CA_CERT.
    assert.deepEqual(d('postgres://u:p@db.example.com/app?sslmode=verify-full'), ['verified', undefined, false]);
    const pem = '-----BEGIN CERTIFICATE-----\\nMIIB\\n-----END CERTIFICATE-----';
    const viaCa = databaseLink('postgres://u:p@db.example.com:5432/app?sslmode=require', pem);
    assert.deepEqual([viaCa.kind, viaCa.ssl, viaCa.warning], ['verified', { ca: '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----', rejectUnauthorized: true }, null]);
    assert.equal(viaCa.url, 'postgres://u:p@db.example.com:5432/app', 'the URL’s own ssl setting would replace the check, so it goes');
    assert.equal(d('not a url')[0], 'unknown');
    // The pool connects the way the link says.
    const c = poolConfig('postgres://u:p@roundhouse.proxy.rlwy.net:41234/railway');
    assert.deepEqual([c.connectionString, c.ssl], ['postgres://u:p@roundhouse.proxy.rlwy.net:41234/railway', { rejectUnauthorized: false }]);
  });
});

describe('monthly limits on the paid search APIs', () => {
  it('count months the way Google bills them, in Pacific time', async () => {
    const { billingMonth } = await import('../src/scraper/sources/quota.js');
    assert.equal(billingMonth(new Date('2026-12-01T05:00:00Z')), '2026-11', 'still 30 November in California');
    assert.equal(billingMonth(new Date('2026-12-01T09:00:00Z')), '2026-12');
    assert.equal(billingMonth(new Date('2027-01-01T07:59:00Z')), '2026-12');
    assert.equal(billingMonth(new Date('2027-01-01T08:00:00Z')), '2027-01');
  });
});

describe('finding the people at a lead', async () => {
  const hunter = await import('../src/enrich/hunter.js');
  const { ownAddress, cleanPersonName } = await import('../src/enrich/contacts.js');
  const { promotionChoice } = await import('../src/enrich/runner.js');
  const { config } = await import('../src/config.js');

  it('reads a person’s LinkedIn page from a link, and nothing else on LinkedIn', () => {
    assert.equal(extract.linkedinPersonUrl('https://www.linkedin.com/in/Jane-Smith-123/'), 'https://www.linkedin.com/in/jane-smith-123');
    assert.equal(extract.linkedinPersonUrl('http://au.linkedin.com/in/jane-smith?trk=profile'), 'https://www.linkedin.com/in/jane-smith');
    assert.equal(extract.linkedinPersonUrl('https://linkedin.com/in/tom_baker#about'), 'https://www.linkedin.com/in/tom_baker');
    for (const bad of [
      'https://www.linkedin.com/company/vellatest', 'https://www.linkedin.com/posts/jane-smith_activity-1', 'https://www.linkedin.com/in/',
      'https://evillinkedin.com/in/jane-smith', 'https://linkedin.com.evil.example/in/jane-smith', 'https://www.linkedin.com/in/jane-smith/details/experience/',
      'javascript:alert(1)//linkedin.com/in/jane-smith', 'ftp://linkedin.com/in/jane-smith', 'https://www.instagram.com/jane.smith', '', null,
    ]) assert.equal(extract.linkedinPersonUrl(bad), null, String(bad));
  });

  it('works out whose LinkedIn link is whose on a team page, and leaves out a link that could be anyone’s', () => {
    const html = `<html><body><h2>Our Team</h2>
      <div class="card"><p>Jane Smith</p><p>Founder &amp; Creative Director</p><a href="https://www.linkedin.com/in/jsmith-sydney">LinkedIn</a></div>
      <div class="card"><p>Tom Baker</p><p>Head of Marketing</p><a href="https://au.linkedin.com/in/tom-baker-42?trk=x" aria-label="Tom Baker on LinkedIn"><svg></svg></a></div>
      <div class="card"><p>Jane Smith and Tom Baker at the studio</p><a href="https://www.linkedin.com/in/studio-feed">Follow</a></div>
      <footer><a href="https://www.linkedin.com/company/vellatest">Follow us</a> <a href="https://www.linkedin.com/in/someone-else">Our agency</a></footer>
      <script type="application/ld+json">{"@type":"Person","name":"Ana Ng","jobTitle":"Marketing Manager","sameAs":["https://www.instagram.com/anang","https://www.linkedin.com/in/ana-ng"]}</script>
      </body></html>`;
    const page = extract.extractPage(html, 'https://vellatest.com.au/team');
    assert.deepEqual(page.personLinks.map((l) => l.url), [
      'https://www.linkedin.com/in/jsmith-sydney', 'https://www.linkedin.com/in/tom-baker-42', 'https://www.linkedin.com/in/studio-feed',
      'https://www.linkedin.com/in/someone-else', 'https://www.linkedin.com/in/ana-ng',
    ], 'people’s pages only: never the company page or Instagram');
    const linked = people.linkPeople(page.people, page.personLinks);
    assert.deepEqual(Object.fromEntries(linked.map((p) => [p.name, p.linkedin || null])), {
      'Ana Ng': 'https://www.linkedin.com/in/ana-ng', // from the page's JSON-LD
      'Jane Smith': 'https://www.linkedin.com/in/jsmith-sydney', // the card that names only her
      'Tom Baker': 'https://www.linkedin.com/in/tom-baker-42', // the link's own address
    });
    // A link in a card naming two people, or naming nobody, is nobody's; a link is used once; a known link is kept.
    const two = people.linkPeople([{ name: 'Jane Smith' }, { name: 'Tom Baker' }], [{ url: 'https://www.linkedin.com/in/x-1', label: '', context: 'Jane Smith and Tom Baker' }]);
    assert.deepEqual(two.map((p) => p.linkedin || null), [null, null]);
    const once = people.linkPeople([{ name: 'Jane Smith' }, { name: 'Tom Baker' }], [
      { url: 'https://www.linkedin.com/in/x-2', label: 'Jane Smith on LinkedIn', context: '' },
      { url: 'https://www.linkedin.com/in/x-2', label: '', context: 'Tom Baker, Head of Marketing' },
    ]);
    assert.deepEqual(once.map((p) => p.linkedin || null), ['https://www.linkedin.com/in/x-2', null], 'the surer match wins, and only once');
    const kept = people.linkPeople([{ name: 'Jane Smith', linkedin: 'https://www.linkedin.com/in/jane-s' }], [{ url: 'https://www.linkedin.com/in/jane-smith', label: '', context: '' }]);
    assert.equal(kept[0].linkedin, 'https://www.linkedin.com/in/jane-s');
    assert.ok(people.titleWeight('Founder & Creative Director') > people.titleWeight('Marketing Manager'));
    assert.ok(people.titleWeight('Marketing Manager') > 0);
    assert.equal(people.titleWeight('Barista'), 0);
    assert.equal(people.titleWeight(null), 0);
  });

  it('keeps only named people at the brand’s own domain from Hunter, and only the brand’s own pages as where they were seen', () => {
    const json = { data: { domain: 'vellatest.com.au', emails: [
      { value: 'Jane@Vellatest.com.au', type: 'personal', confidence: 94, first_name: 'Jane', last_name: 'Smith', position: 'Founder',
        linkedin: 'https://www.linkedin.com/in/jane-smith', verification: { date: '2026-11-02', status: 'valid' },
        sources: [
          { domain: 'vellatest.com.au', uri: 'https://www.vellatest.com.au/team', still_on_page: true },
          { domain: 'linkedin.com', uri: 'https://www.linkedin.com/in/jane-smith', still_on_page: true },
          { domain: 'vellatest.com.au', uri: 'https://vellatest.com.au/old-page', still_on_page: false },
          { domain: 'news.com.au', uri: 'https://news.com.au/vellatest-story', still_on_page: true },
        ] },
      { value: 'tom@vellatest.com.au', first_name: 'Tom', last_name: 'Baker', position: 'Head of Marketing', linkedin: 'tom-baker-42',
        sources: [{ uri: 'http://127.0.0.1:8080/journal', still_on_page: true }], verification: { date: null, status: null } },
      { value: 'info@vellatest.com.au', first_name: null, last_name: null, sources: [] },
      { value: 'gus@vellatest.com.au', first_name: 'Gus', last_name: null },
      { value: 'sam@agencytest.com.au', first_name: 'Sam', last_name: 'Lee' },
      { value: 'not an address', first_name: 'Not', last_name: 'Real' },
    ] } };
    const got = hunter.parseDomainSearch(json, 'vellatest.com.au', { siteHosts: ['127.0.0.1:8080'] });
    assert.deepEqual(got.map((p) => p.email), ['jane@vellatest.com.au', 'tom@vellatest.com.au']);
    assert.deepEqual(got[0], {
      full_name: 'Jane Smith', title: 'Founder', email: 'jane@vellatest.com.au', linkedin_url: 'https://www.linkedin.com/in/jane-smith',
      confidence: 94, seen_on: ['https://www.vellatest.com.au/team'], verification: 'valid', verified_at: '2026-11-02',
    });
    assert.equal(got[1].linkedin_url, 'https://www.linkedin.com/in/tom-baker-42', 'Hunter can give just the name in the address');
    assert.deepEqual(got[1].seen_on, ['http://127.0.0.1:8080/journal'], 'the host the brand’s website answered on');
    assert.equal(got[1].verification, null);
    assert.equal(got[1].verified_at, null);
    assert.deepEqual(hunter.parseDomainSearch(null, 'vellatest.com.au'), []);
    assert.deepEqual(hunter.parseDomainSearch({ data: { emails: 'nope' } }, 'vellatest.com.au'), []);

    assert.equal(hunter.parseVerifier({ data: { status: 'valid', result: 'deliverable' } }, 200), 'valid');
    assert.equal(hunter.parseVerifier({ data: { status: 'accept_all' } }, 200), 'accept_all');
    assert.equal(hunter.parseVerifier({ data: { status: 'valid' } }, 202), 'unknown', 'Hunter is still checking');
    assert.equal(hunter.parseVerifier({ data: { status: 'something new' } }, 200), 'unknown');
    assert.equal(hunter.parseVerifier(null, 200), 'unknown');
  });

  it('counts a page as the brand’s own only on its domain or the host its website answered on', () => {
    const own = ['vellatest.com.au', '127.0.0.1:8080'];
    for (const ok of ['https://vellatest.com.au/contact', 'https://www.vellatest.com.au/contact', 'http://shop.vellatest.com.au/a?b=1', 'http://127.0.0.1:8080/journal']) {
      assert.equal(hunter.ownSiteUrl(ok, own), new URL(ok).toString(), ok);
    }
    for (const bad of [
      'http://127.0.0.1:9090/journal', 'https://vellatest.com.au.evil.example/', 'https://notvellatest.com.au/', 'https://www.linkedin.com/in/jane-smith',
      'https://www.instagram.com/vellatest', 'https://www.facebook.com/vellatest', 'ftp://vellatest.com.au/x', 'https://user:pw@vellatest.com.au/',
      'javascript:alert(1)', 'not a url', '',
    ]) assert.equal(hunter.ownSiteUrl(bad, own), null, bad);

    assert.equal(ownAddress('jane@vellatest.com.au', 'vellatest.com.au'), true);
    assert.equal(ownAddress('jane@vellatest.com', 'vellatest.com.au'), true, 'the .com of the same business');
    assert.equal(ownAddress('vellatest.studio@gmail.com', 'vellatest.com.au'), true, 'a small brand’s webmail');
    assert.equal(ownAddress('noreply@vellatest.com.au', 'vellatest.com.au'), false);
    assert.equal(ownAddress('sam@agencytest.com.au', 'vellatest.com.au'), false, 'another company’s');
    assert.equal(ownAddress('jane@vellatest.com.au', null), false);
    assert.equal(cleanPersonName('  Jane   Smith '), 'Jane Smith');
    for (const bad of ['jane@vellatest.com.au', 'https://vellatest.com.au', 'J.', '', null]) assert.equal(cleanPersonName(bad), null, String(bad));
  });

  it('moves a lead’s emails to a person only when it’s safe to', () => {
    const lead = { id: 1, domain: 'vellatest.com.au', status: 'new', email: 'hello@vellatest.com.au', email_role: 'general', no_solicit: false, booked_at: null };
    const jane = { id: 10, email: 'jane@vellatest.com.au', published_url: 'https://vellatest.com.au/team', verification: 'valid', verified_by: 'hunter', weight: 100 };
    const tom = { id: 11, email: 'tom@vellatest.com.au', published_url: 'https://vellatest.com.au/journal', verification: 'valid', verified_by: 'hunter', weight: 90 };
    const fresh = { neverEmailed: true };
    assert.equal(promotionChoice(lead, [tom, jane], fresh)?.email, 'jane@vellatest.com.au', 'the most senior');
    assert.equal(promotionChoice({ ...lead, email: null, email_role: null }, [tom], fresh)?.email, 'tom@vellatest.com.au', 'a lead with no address yet');
    assert.equal(promotionChoice({ ...lead, email_role: 'marketing' }, [jane], fresh)?.email, 'jane@vellatest.com.au', 'press@ is a shared inbox too');
    // Never once the lead's been emailed, booked or asks not to be contacted, and never away from a person.
    assert.equal(promotionChoice(lead, [jane], { neverEmailed: false }), null, 'already emailed');
    assert.equal(promotionChoice({ ...lead, status: 'contacted' }, [jane], fresh), null);
    assert.equal(promotionChoice({ ...lead, no_solicit: true }, [jane], fresh), null, 'asks not to be contacted');
    assert.equal(promotionChoice({ ...lead, booked_at: new Date() }, [jane], fresh), null, 'booked a call');
    assert.equal(promotionChoice({ ...lead, email: 'chloe@vellatest.com.au', email_role: 'personal' }, [jane], fresh), null, 'already goes to a person');
    // Only an address seen on the brand's own site that Hunter's verifier says is valid, at the brand's own domain.
    assert.equal(promotionChoice(lead, [{ ...jane, published_url: null }], fresh), null, 'not seen on the brand’s site');
    for (const v of ['accept_all', 'unknown', 'invalid', 'webmail', 'disposable', 'verified', null]) {
      assert.equal(promotionChoice(lead, [{ ...jane, verification: v }], fresh), null, String(v));
    }
    assert.equal(promotionChoice(lead, [{ ...jane, verified_by: 'file' }], fresh), null, 'a file’s “verified” isn’t our check');
    assert.equal(promotionChoice(lead, [{ ...jane, email: 'jane.smith@gmail.com' }], fresh), null, 'webmail');
    assert.equal(promotionChoice(lead, [{ ...jane, email: 'jane@agencytest.com.au' }], fresh), null, 'another company’s');
    assert.equal(promotionChoice(lead, [{ ...jane, email: 'hello@vellatest.com.au' }], fresh), null, 'the address it already has');
    assert.equal(promotionChoice(lead, [], fresh), null);
  });

  it('is off until switched on, and needs HUNTER_API_KEY', () => {
    const before = config.enrich.hunterKey;
    try {
      assert.equal(DEFAULT_SETTINGS.scraper.hunter_enabled, false);
      config.enrich.hunterKey = '';
      assert.equal(hunter.hunterEnabled({ scraper: { hunter_enabled: true } }), false, 'no key');
      config.enrich.hunterKey = 'test-key';
      assert.equal(hunter.hunterEnabled({ scraper: { hunter_enabled: true } }), true);
      assert.equal(hunter.hunterEnabled({ scraper: { hunter_enabled: false } }), false, 'switched off');
      assert.equal(hunter.hunterEnabled(DEFAULT_SETTINGS), false);
    } finally {
      config.enrich.hunterKey = before;
    }
  });
});

// The dashboard's own code, read as text: the backend tests can't load React, so these keep what the browser checks
// (axe and Playwright, in the commit messages) found fixed from coming back.
describe('the dashboard', async () => {
  const { readFileSync, readdirSync } = await import('node:fs');
  const DASH = new URL('../../frontend/src/', import.meta.url);
  const files = (dir = DASH, out = []) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) files(new URL(`${e.name}/`, dir), out);
      else if (/\.jsx?$/.test(e.name)) out.push(new URL(e.name, dir));
    }
    return out;
  };
  const where = (url, src, index) => `${url.pathname.split('/frontend/src/')[1]}:${src.slice(0, index).split('\n').length}`;
  // The themes' colours, read from the stylesheets, and WCAG's contrast ratio between two of them.
  const css = readFileSync(new URL('instrument.css', DASH), 'utf8') + readFileSync(new URL('studio.css', DASH), 'utf8');
  const block = (selector) => css.slice(css.indexOf(`${selector}{`), css.indexOf('}', css.indexOf(`${selector}{`)));
  const themes = { dark: block(':root'), light: block('[data-theme="light"]') };
  const value = (src, name) => (src.match(new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`, 'i')) || [])[1];
  const rgb = (h) => h.match(/[0-9a-f]{2}/gi).map((x) => parseInt(x, 16));
  const lum = (c) => c.map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4))
    .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  const over = (tint, alpha, base) => tint.map((v, i) => v * alpha + base[i] * (1 - alpha));

  it('gives every form control a name a screen reader can read out', () => {
    const unnamed = [];
    for (const file of files()) {
      if (file.pathname.endsWith('/components/ui.jsx')) continue; // the shared controls themselves, checked below
      const src = readFileSync(file, 'utf8');
      const re = /<(input|select|textarea|Input|Select|Textarea|Range|Checkbox)\b/g;
      for (let m = re.exec(src); m; m = re.exec(src)) {
        let end = m.index;
        for (let depth = 0; end < src.length; end += 1) {
          if (src[end] === '{') depth += 1;
          else if (src[end] === '}') depth -= 1;
          else if (src[end] === '>' && depth === 0) break;
        }
        const tag = src.slice(m.index, end + 1);
        if (/type="hidden"/.test(tag)) continue;
        const before = src.slice(0, m.index);
        const inside = (el) => (before.match(new RegExp(`<${el}\\b`, 'g')) || []).length > (before.match(new RegExp(`</${el}>`, 'g')) || []).length;
        const named = /aria-label(ledby)?=|\bid=|\{\.\.\.tie\}/.test(tag) // its own name, a <label htmlFor>, or its Field's (TagInput)
          || (!/^select$/i.test(m[1]) && /placeholder=/.test(tag))
          || (/^[A-Z]/.test(m[1]) && /\blabel=|(Checkbox.*\btitle=)/.test(tag)) // components that name themselves from a label
          || inside('label')
          || (/^[A-Z]/.test(m[1]) && inside('Field')); // the shared controls take the Field's label
        if (!named) unnamed.push(`${where(file, src, m.index)} ${tag.replace(/\s+/g, ' ').slice(0, 90)}`);
      }
    }
    assert.deepEqual(unnamed, [], 'give these an aria-label, a <label>, or put them in a <Field>');
    // The shared controls take their name and hint from the Field around them.
    const ui = readFileSync(new URL('components/ui.jsx', DASH), 'utf8');
    for (const name of ['Input', 'Textarea', 'Select', 'Range']) {
      const start = ui.indexOf(`export function ${name}(`);
      assert.ok(start >= 0, `${name} is in ui.jsx`);
      assert.match(ui.slice(start, ui.indexOf('\n}\n', start)), /useFieldControl\(/, `${name} is named by its Field`);
    }
    assert.match(ui, /<label id=\{labelId\}/, 'a Field’s label has the id its controls point at');
  });

  it('keeps text in the light theme’s status colours readable (4.5:1) on every light surface', () => {
    const light = themes.light;
    const surfaces = ['#ffffff', value(light, 'page'), value(light, 'surface-2'), value(light, 'select-bg')].map(rgb);
    assert.equal(surfaces.length, 4);
    // Each status colour's own tint, as the badges, the cadence labels and the warning boxes use it.
    const tints = { green: [[127, 143, 106], 0.15], yellow: [[200, 164, 74], 0.14], red: [[208, 80, 80], 0.1], blue: [[91, 142, 196], 0.12] };
    for (const [name, [tint, alpha]] of Object.entries(tints)) {
      const ink = value(light, name);
      assert.ok(ink, `--${name} is set for the light theme`);
      for (const base of surfaces) {
        for (const bg of [base, over(tint, alpha, base)]) {
          assert.ok(ratio(rgb(ink), bg) >= 4.5, `--${name} ${ink} on ${bg.map(Math.round)}: ${ratio(rgb(ink), bg).toFixed(2)}:1`);
        }
      }
    }
    assert.equal(value(light, 'done'), value(light, 'green'), 'the "done" sage matches the green text');
    // A filter's count is faded, but not below 4.5:1.
    const fade = Number((css.match(/\[data-theme="light"\] \.pill-count \{ opacity: ([\d.]+)/) || [])[1]);
    const count = over(rgb(value(light, 'cream-300')), fade, rgb('#ffffff'));
    assert.ok(ratio(count, rgb('#ffffff')) >= 4.5 && ratio(over(rgb(value(light, 'cream-300')), fade, surfaces[2]), surfaces[2]) >= 4.5, `count at opacity ${fade}`);
    // Warnings and errors in the Outreach tab take the theme's inks, not the old fixed gold and reds (2.3–3.8:1 on white).
    const fixed = files().filter((f) => /#(d4a54a|e05252|ef4444|f87171)\b/i.test(readFileSync(f, 'utf8'))).map((f) => f.pathname.split('/frontend/src/')[1]);
    assert.deepEqual(fixed, []);
  });

  it('shows the email Builder’s layer labels (a card’s count and "empty") at full strength, readable in both themes', () => {
    // Faded to 30–40%, the theme's grey for secondary text dropped to about 1.5–1.9:1. On its own it passes.
    for (const name of ['pages/outreach/OutreachSend.jsx', 'pages/outreach/OutreachTemplates.jsx']) {
      const src = readFileSync(new URL(name, DASH), 'utf8');
      const labels = [...src.matchAll(/<span style=\{\{([^}]*)\}\}>(\{insideBlocks\.length\}|empty)<\/span>/g)];
      assert.equal(labels.length, 2, `${name} has a card's count and "empty" labels`);
      for (const [, style, text] of labels) {
        assert.match(style, /color: 'var\(--muted\)'/, `${name}: ${text}`);
        assert.doesNotMatch(style, /opacity/, `${name}: ${text} is faded (${style.trim()})`);
      }
    }
    for (const [theme, src] of Object.entries(themes)) {
      const muted = rgb(value(src, 'muted'));
      for (const bg of ['surface', 'surface-2']) { // the Builder's panel, and a card's row (--glass)
        assert.ok(ratio(muted, rgb(value(src, bg))) >= 4.5, `${theme}: --muted on --${bg} is ${ratio(muted, rgb(value(src, bg))).toFixed(2)}:1`);
      }
    }
  });

  it('shows the steps still to come in a person’s progress in grey, not faded below 4.5:1', () => {
    // Faded to 60%, their grey text (the date, the subject, a task's notes) fell to about 2.7:1 in the light theme.
    const src = readFileSync(new URL('components/PersonProgress.jsx', DASH), 'utf8');
    const at = src.indexOf('function StepList(');
    assert.ok(at >= 0);
    const list = src.slice(at, src.indexOf('\n}\n', at));
    assert.doesNotMatch(list, /opacity/, 'no step is faded');
    assert.match(list, /color: dim \? 'var\(--muted\)' : 'var\(--text\)'/, 'a step still to come is named in grey instead');
  });

  it('previews the Builder email’s opt-out line in the colour it’s sent in', () => {
    const preview = readFileSync(new URL('pages/outreach/builder.jsx', DASH), 'utf8');
    const server = readFileSync(new URL('../src/email/builder.js', import.meta.url), 'utf8');
    const lists = (src) => (src.match(/const SMALL_PRINT = (\{[^\n]*\});/) || [])[1];
    const picks = (src) => { const at = src.indexOf('function smallPrintOn(bg) {'); return at < 0 ? null : src.slice(at, src.indexOf('\n}\n', at)); };
    assert.ok(lists(server) && picks(server), 'the server picks the small print’s colour');
    assert.equal(lists(preview), lists(server), 'from the same greys');
    assert.equal(picks(preview), picks(server), 'the same way');
    assert.match(preview, /lineHeight: 1\.5, color: smallPrintOn\(s\.bgColor\) \}\}>/, 'for the opt-out line in the preview');
    assert.deepEqual(files().filter((f) => /#8a8378/i.test(readFileSync(f, 'utf8'))).map((f) => f.pathname.split('/frontend/src/')[1]), []);
  });

  it('previews the Builder’s own footer line in the grey it’s sent in, readable on the card', () => {
    // The email sent it white at 35% (invisible on a white card); the preview showed a see-through grey at 2.8:1.
    const preview = readFileSync(new URL('pages/outreach/builder.jsx', DASH), 'utf8');
    const server = readFileSync(new URL('../src/email/builder.js', import.meta.url), 'utf8');
    const foot = preview.match(/const footerEl = [\s\S]*?\n {4}: null;/);
    assert.ok(foot, 'the preview has the footer line');
    assert.match(foot[0], /color: smallPrintOn\(useCard \? s\.cardColor : s\.bgColor\)/);
    assert.doesNotMatch(foot[0], /color: 'rgba|opacity/, 'not see-through');
    assert.match(server, /smallPrintOn\(s\.cardEnabled \? s\.cardColor : s\.bgColor\)/, 'the same grey as the email');
    // The line above it, the same in both.
    assert.match(foot[0], /borderTop: '1px solid rgba\(127,127,127,\.18\)'/);
    assert.match(server, /border-top:1px solid rgba\(127,127,127,0\.18\)/);
  });

  it('previews the booking button’s text in the colour it’s sent in', () => {
    const preview = readFileSync(new URL('pages/outreach/builder.jsx', DASH), 'utf8');
    const server = readFileSync(new URL('../src/email/builder.js', import.meta.url), 'utf8');
    const picks = (src) => { const at = src.indexOf('function readableOn(hex) {'); return at < 0 ? null : src.slice(at, src.indexOf('\n}\n', at)); };
    assert.ok(picks(server), 'the server picks it');
    assert.equal(picks(preview), picks(server), 'the same way');
  });

  it('shows the Builder preview’s “No image set” placeholder readably on its faint box', () => {
    // A see-through grey on a faint grey box: about 2.3:1 on a white card.
    const preview = readFileSync(new URL('pages/outreach/builder.jsx', DASH), 'utf8');
    const box = preview.match(/style: \{([^}]*)\} \}, 'No image set'|<div style=\{\{([^}]*)\}\}>No image set<\/div>/);
    assert.ok(box, 'the placeholder is there');
    const style = box[1] || box[2];
    assert.match(style, /color: smallPrintOn\(greyBox\(/, 'the small print’s grey, picked for the box');
    assert.doesNotMatch(style, /color: 'rgba/, 'not see-through');
    // The box is 8% grey over the card or the background; the grey picked for it reads at 4.5:1 or more.
    const hex = (c) => `#${c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
    for (const ground of ['#ffffff', '#f5f2ec', '#eef1ea', '#111827', '#0b0f1a', '#000000', '#808080']) {
      const boxColour = over([127, 127, 127], 0.08, rgb(ground));
      const ink = builderMod.smallPrintOn(hex(boxColour));
      assert.ok(ratio(rgb(ink), boxColour) >= 4.5, `${ink} on ${hex(boxColour)}: ${ratio(rgb(ink), boxColour).toFixed(2)}:1`);
    }
  });

  it('shows the Builder preview’s spacer label readably on what’s behind it', () => {
    // A see-through grey at 10 px, shown while a spacer is selected: about 2.85:1 on a white card.
    const preview = readFileSync(new URL('pages/outreach/builder.jsx', DASH), 'utf8');
    const label = preview.match(/<span style=\{\{([^}]*)\}\}>\{b\.height \|\| 24\}px spacer<\/span>/);
    assert.ok(label, 'the label is there');
    assert.match(label[1], /color: smallPrintOn\(behind\)/, 'the small print’s grey, picked for what’s behind it');
    assert.doesNotMatch(label[1], /rgba|opacity/, 'not see-through');
    // What's behind a block: the card for one inside it, the email's background for one above or below it.
    const at = preview.indexOf('function renderBlock(b, keySuffix = \'\') {');
    assert.ok(at >= 0, 'the preview draws its blocks');
    assert.match(preview.slice(at, at + 400), /const behind = useCard && \(!b\.zone \|\| b\.zone === 'inside'\) \? s\.cardColor : s\.bgColor;/);
    for (const ground of ['#ffffff', '#f5f2ec', '#eef1ea', '#111827', '#0b0f1a', '#000000', '#808080']) {
      const ink = builderMod.smallPrintOn(ground);
      assert.ok(ratio(rgb(ink), rgb(ground)) >= 4.5, `${ink} on ${ground}: ${ratio(rgb(ink), rgb(ground)).toFixed(2)}:1`);
    }
  });

  it('shows a button’s real colours in the Builder’s colour boxes when it has none of its own', () => {
    // Emptied, the boxes showed RawLeads' old orange and a dark navy, while the button was drawn in the accent with white text.
    const preview = readFileSync(new URL('pages/outreach/builder.jsx', DASH), 'utf8');
    const server = readFileSync(new URL('../src/email/builder.js', import.meta.url), 'utf8');
    // The email draws a button with no colours of its own in the accent, with white text.
    assert.match(server, /bgColor: colour\(b\.bgColor, ''\),\s*textColor: colour\(b\.textColor, '#ffffff'\),/);
    assert.match(server, /background:\$\{b\.bgColor \|\| s\.accentColor\};color:\$\{b\.textColor \|\| '#fff'\}/);
    // The preview and the editor's boxes take a button's colours from one place.
    const fn = preview.match(/\nfunction buttonColours\(b, accent\) \{([\s\S]*?)\n\}\n/);
    assert.ok(fn, 'one place says what a button is drawn in');
    const buttonColours = new Function('b', 'accent', fn[1]);
    assert.deepEqual(buttonColours({}, '#1a1a1a'), { bg: '#1a1a1a', text: '#ffffff' }, 'the accent, with white text');
    assert.deepEqual(buttonColours({ bgColor: '', textColor: '' }, '#d86c2d'), { bg: '#d86c2d', text: '#ffffff' }, 'emptied boxes too');
    assert.deepEqual(buttonColours({ bgColor: '#eef1ea', textColor: '#000000' }, '#1a1a1a'), { bg: '#eef1ea', text: '#000000' }, 'or its own');
    const draw = preview.indexOf("if (b.type === 'button') {");
    assert.ok(draw >= 0, 'the preview draws buttons');
    assert.match(preview.slice(draw, draw + 700), /const c = buttonColours\(b, s\.accentColor\);[\s\S]*background: c\.bg, color: c\.text,/, 'the preview draws it so');
    const at = preview.indexOf('export function BlockEditor(');
    assert.ok(at >= 0, 'the Builder has its block editor');
    const editor = preview.slice(at, preview.indexOf('\n}\n', at));
    assert.match(editor, /^export function BlockEditor\(\{ block, onChange, accent = DFLT_STYLE\.accentColor \}\)/, 'it’s told the accent');
    assert.match(editor, /<ColorInput label="Background" value=\{buttonColours\(block, accent\)\.bg\}/, 'the boxes show it');
    assert.match(editor, /<ColorInput label="Text color" value=\{buttonColours\(block, accent\)\.text\}/);
    assert.doesNotMatch(editor, /#D86C2D|#0b0f1a/i, 'not the old orange and navy');
    // Both places that edit blocks hand it the email's accent.
    for (const f of ['OutreachSend.jsx', 'OutreachTemplates.jsx']) {
      const uses = readFileSync(new URL(`pages/outreach/${f}`, DASH), 'utf8').match(/<BlockEditor\b[\s\S]*?\/>/g) || [];
      assert.ok(uses.length, `${f} edits blocks`);
      for (const use of uses) assert.match(use, /accent=\{style\.accentColor\}/, `${f}: ${use}`);
    }
  });

  it('previews a Builder button at the size it’s sent, and keeps its size boxes to the same limits', () => {
    // The email keeps a button's padding to 4-80 px across and 4-40 px down, and its corners to 40 px. The preview drew
    // whatever was typed, and a padding of 0 at the default size, so it could show a different button from the one sent.
    const preview = readFileSync(new URL('pages/outreach/builder.jsx', DASH), 'utf8');
    const limits = preview.match(/\nconst BUTTON_SIZE = (\{[^\n]*\});\n/);
    const fn = preview.match(/\nfunction buttonSize\(b, key\) \{([\s\S]*?)\n\}\n/);
    assert.ok(limits && fn, 'one place says what size a button is sent at');
    const buttonSize = new Function('BUTTON_SIZE', `return function (b, key) {${fn[1]}\n};`)(new Function(`return ${limits[1]};`)());
    // For anything typed in the boxes, the same size as the email.
    for (const v of [undefined, null, '', 'abc', -5, 0, 2, 4, 10, 14, 24, 39, 40, 41, 60, 80, 81, 200, '12.5', '30']) {
      const sent = builderMod.cleanBuilder({ blocks: [{ type: 'button', content: 'Go', url: 'https://humanstudios.co', radius: v, paddingX: v, paddingY: v }] }).blocks[0];
      for (const key of ['radius', 'paddingX', 'paddingY']) {
        assert.equal(buttonSize({ [key]: v }, key), sent[key], `${key} ${JSON.stringify(v)}: preview ${buttonSize({ [key]: v }, key)}, sent ${sent[key]}`);
      }
    }
    // The preview draws a button at that size.
    const draw = preview.indexOf("if (b.type === 'button') {");
    assert.ok(draw >= 0, 'the preview draws buttons');
    assert.match(preview.slice(draw, draw + 900), /padding: `\$\{buttonSize\(b, 'paddingY'\)\}px \$\{buttonSize\(b, 'paddingX'\)\}px`,\s*borderRadius: `\$\{buttonSize\(b, 'radius'\)\}px`,/);
    // The boxes keep to the same limits: their arrows stop at them, and a number typed settles on the size sent when the box is left.
    const at = preview.indexOf('export function BlockEditor(');
    const editor = preview.slice(at, preview.indexOf('\n}\n', at));
    assert.match(editor, /min=\{BUTTON_SIZE\[key\]\[0\]\} max=\{BUTTON_SIZE\[key\]\[1\]\}/);
    assert.match(editor, /onBlur=\{\(\) => \{ const v = buttonSize\(block, key\); if \(block\[key\] !== v\) upd\(\{ \[key\]: v \}\); \}\}/);
    const button = editor.slice(editor.indexOf("if (block.type === 'button')"), editor.indexOf("if (block.type === 'image')"));
    for (const [key, label] of [['radius', 'Radius (px)'], ['paddingX', 'Padding X'], ['paddingY', 'Padding Y']]) {
      assert.ok(button.includes(`{sizeBox('${key}', '${label}')}`), `the ${label} box`);
    }
    assert.doesNotMatch(button, /\|\| 0 \}\)/, 'an emptied box isn’t taken as 0');
  });

  it('shows the Builder preview’s “Add blocks to see preview” hint readably on the email’s background', () => {
    // A see-through grey on the cream read at 2:1. It takes the small print's colour, which reads at 4.5:1 on any background.
    const preview = readFileSync(new URL('pages/outreach/builder.jsx', DASH), 'utf8');
    const hint = preview.match(/<div style=\{\{([^}]*)\}\}>\s*Add blocks to see preview/);
    assert.ok(hint, 'the hint is there');
    assert.match(hint[1], /color: smallPrintOn\(s\.bgColor\)/);
    assert.doesNotMatch(hint[1], /rgba|opacity/, 'not see-through');
  });

  it('shows the email preview’s placeholder, “Loading…” and preview errors readably on Gmail’s grey', () => {
    // #80868b on the preview's #f6f8fc read at 3.46:1. Gmail's own darker grey, #5f6368, reads at 5.7:1.
    const src = readFileSync(new URL('pages/outreach/parts.jsx', DASH), 'utf8');
    const bg = (src.match(/overflowY: 'auto', background: '(#[0-9a-f]{6})'/i) || [])[1];
    const at = src.indexOf('export function PlainEmailBody(');
    assert.ok(at >= 0);
    const body = src.slice(at, src.indexOf('\n}\n', at));
    const ink = (body.match(/if \(!text\) \{\s*return <div style=\{\{[^}]*color: '(#[0-9a-f]{6})'/i) || [])[1];
    assert.ok(bg && ink, 'the preview’s background and the placeholder’s colour');
    assert.ok(ratio(rgb(ink), rgb(bg)) >= 4.5, `${ink} on ${bg}: ${ratio(rgb(ink), rgb(bg)).toFixed(2)}:1`);
  });

  it('shows a switched-off A/B version in grey and struck through, never faded below 4.5:1', () => {
    // Faded to 70% (its tab) and 60% (its row in Results), a switched-off version's text fell to about 4.2–4.5:1 and 2.7:1 in
    // the light theme, and the sends count in its tab to 3.1:1. Grey text at full strength passes on every surface it sits on.
    const src = readFileSync(new URL('pages/outreach/CadencePage.jsx', DASH), 'utf8');
    const part = (start) => { const at = src.indexOf(start); assert.ok(at >= 0, start); return src.slice(at, src.indexOf('\n}\n', at)); };
    const tabs = part('function VersionTabs(');
    const fades = (tabs.match(/opacity:[^,}]*/g) || []).filter((f) => f.trim() !== 'opacity: 1');
    assert.deepEqual(fades, [], 'a version tab is never faded');
    assert.match(tabs, /line-through/, 'a switched-off version is still struck through');
    assert.match(tabs, /'var\(--muted\)'/, 'and grey');
    assert.match(tabs, /className="pill-count" style=\{grey \? \{ opacity: 1 \}/, 'with its count at full strength (pill counts are faded)');
    const results = part('function ResultsTab(');
    const row = results.match(/<tr key=\{v\.id\} style=\{\{([^}]*)\}\}>/);
    assert.ok(row, 'a row for each version');
    assert.doesNotMatch(row[1], /opacity/, 'its row in Results is never faded');
    assert.match(results, /v\.live \? 'var\(--text\)' : 'var\(--muted\)'/, 'its text turns grey instead');
    assert.match(results, /<RateBar value=\{v\.reply_rate\} max=\{max\} ink=\{ink\} \/>/, 'its reply rate too');
    for (const [theme, css2] of Object.entries(themes)) {
      const muted = rgb(value(css2, 'muted'));
      for (const bg of ['surface', 'surface-2']) { // a tab, a tab under the pointer and the Results card (--glass)
        assert.ok(ratio(muted, rgb(value(css2, bg))) >= 4.5, `${theme}: --muted on --${bg}`);
      }
    }
  });

  it('gives every page its own browser-tab title and one main heading', () => {
    const read = (path) => readFileSync(new URL(path, DASH), 'utf8');
    const hooks = read('hooks.js');
    assert.match(hooks, /export function usePageTitle\(title\)[\s\S]*?document\.title = title \? `\$\{title\} · \$\{APP_TITLE\}` : APP_TITLE/);
    const layout = read('components/Layout.jsx');
    const header = layout.slice(layout.indexOf('export function PageHeader('), layout.indexOf('\n}\n', layout.indexOf('export function PageHeader(')));
    assert.match(header, /usePageTitle\(/, 'a page header names the browser tab');
    assert.match(header, /<h1>\{title\}<\/h1>/, 'a page header is the page’s h1');
    // Every page the app routes to, and the sign-in page, sets a title and has an h1 (its own, or its PageHeader's).
    const app = read('App.jsx');
    const pages = [...app.matchAll(/import (\w+) from '\.\/pages\/(\w+)\.jsx'/g)].map(([, name, file]) => [name, `pages/${file}.jsx`]);
    assert.ok(pages.length >= 8, 'found the routed pages');
    for (const [name, file] of pages) {
      const src = read(file);
      assert.ok(/<PageHeader\b/.test(src) || (/usePageTitle\(/.test(src) && /<h1\b/.test(src)), `${name} (${file}) sets its title and has an h1`);
    }
    // Tabs inside a page name the tab too.
    assert.match(read('pages/Settings.jsx'), /docTitle=\{`Settings: \$\{/);
    assert.match(read('pages/Outreach.jsx'), /usePageTitle\(`Outreach: \$\{/);
  });

  it('lets the keyboard reach boxes that scroll: a long snippet, the email preview, a search’s activity', () => {
    const read = (path) => readFileSync(new URL(path, DASH), 'utf8');
    const ui = read('components/ui.jsx');
    const fn = (src, name) => src.slice(src.indexOf(`export function ${name}(`), src.indexOf('\n}\n', src.indexOf(`export function ${name}(`)));
    // While its content doesn't fit, the box is a Tab stop (the arrow keys then scroll it), named for screen readers.
    assert.match(fn(ui, 'useScrollRegion'), /scrolls \? \{ ref: setEl, tabIndex: 0, role: 'region', 'aria-label': label, 'data-scroll-region': '' \} : \{ ref: setEl \}/);
    assert.match(fn(ui, 'CopyField'), /useScrollRegion\('Text to copy'\)[\s\S]*<code \{\.\.\.scroll\}>/);
    assert.match(fn(read('pages/outreach/parts.jsx'), 'ReadingPane'), /useScrollRegion\('Email preview'\)[\s\S]*<div \{\.\.\.scroll\} style=\{\{ maxHeight/);
    assert.match(read('pages/FindLeads.jsx'), /useScrollRegion\('Search activity'\)[\s\S]*<div className="log" \{\.\.\.logScroll\}>/);
    assert.match(read('studio.css'), /\[data-scroll-region\]:focus-visible \{ outline: 2px solid var\(--text\)/, 'it shows where the focus is');
  });

  it('wraps long addresses in History instead of running them off a phone’s screen', () => {
    const history = readFileSync(new URL('pages/outreach/OutreachHistory.jsx', DASH), 'utf8');
    const to = history.slice(history.indexOf('{r.business_name ? <>') - 200, history.indexOf('{r.business_name ? <>'));
    assert.match(to, /<td style=\{\{[^}]*overflowWrap: 'anywhere'[^}]*\}\}>\s*$/, 'the To cell lets an address break');
  });

  it('imports every hook a file calls (a missing one only fails in the browser)', () => {
    const missing = [];
    for (const file of files()) {
      const src = readFileSync(file, 'utf8');
      const imports = (src.match(/^import[\s\S]*?from\s+['"][^'"]+['"];?$/gm) || []).join('\n');
      for (const [, hook] of src.matchAll(/\b(use[A-Z]\w*)\(/g)) {
        const known = new RegExp(`\\b${hook}\\b`).test(imports) || new RegExp(`(function|const|let)\\s+${hook}\\b`).test(src);
        if (!known) missing.push(`${file.pathname.split('/frontend/src/')[1]}: ${hook}`);
      }
    }
    assert.deepEqual([...new Set(missing)], []);
  });

  // A request nobody answers (a dropped connection, a stuck server) used to leave its button spinning
  // for good. This fetch never settles unless the dashboard cancels it, as a hung connection would.
  const hangingFetch = () => (_url, opts = {}) => new Promise((_resolve, reject) => {
    opts.signal?.addEventListener('abort', () => reject(new DOMException('This operation was aborted', 'AbortError')));
  });
  const within = (promise, ms, what) => {
    let timer;
    const late = new Promise((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`${what} was still waiting after ${ms} ms: the dashboard never gives up on a request`)), ms);
    });
    return Promise.race([promise, late]).finally(() => clearTimeout(timer));
  };
  const answer = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  it('gives up on a request the server never answers, and says so plainly', async () => {
    const { api, post, ApiError } = await import('../../frontend/src/api.js');
    const realFetch = globalThis.fetch;
    globalThis.fetch = hangingFetch();
    try {
      const [read, change] = await Promise.allSettled([
        within(api('/leads', { timeout: 50 }), 3000, 'GET /leads'),
        within(post('/outreach/send-test', { to_email: 'someone@example.com' }, { timeout: 50 }), 3000, 'POST /outreach/send-test'),
      ]);
      assert.equal(read.status, 'rejected');
      assert.ok(read.reason instanceof ApiError, read.reason?.message);
      assert.equal(read.reason.status, 0);
      assert.equal(read.reason.data?.timedOut, true);
      assert.match(read.reason.message, /^The server didn’t answer within \d+ seconds?\. Check your connection and try again\.$/);
      // A change may still go through on the server (an email may still send), so no "try again" for it.
      assert.equal(change.status, 'rejected');
      assert.ok(change.reason instanceof ApiError, change.reason?.message);
      assert.match(change.reason.message, /^The server didn’t answer within \d+ seconds?\. It may still finish, so refresh the page to check before you try again\.$/);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it('waits 30 seconds for a request, 2 minutes for slow ones, and still reads answers and errors', async () => {
    const { api, get, post, ApiError, TIMEOUT_MS, SLOW } = await import('../../frontend/src/api.js');
    assert.equal(TIMEOUT_MS, 30000);
    assert.equal(SLOW?.timeout, 120000);
    const realFetch = globalThis.fetch;
    const realSetTimeout = globalThis.setTimeout;
    const delays = [];
    globalThis.setTimeout = (fn, ms, ...rest) => { delays.push(ms); return realSetTimeout(fn, ms, ...rest); };
    try {
      globalThis.fetch = answer(200, { leads: [] });
      assert.deepEqual(await get('/leads'), { leads: [] });
      assert.deepEqual(await post('/gmail/test', {}, SLOW), { leads: [] });
      globalThis.fetch = answer(400, { message: 'Pick at least one lead.' });
      await assert.rejects(api('/outreach/send', { method: 'POST', body: {} }), (e) => e instanceof ApiError && e.status === 400 && e.message === 'Pick at least one lead.');
      globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
      await assert.rejects(get('/leads'), (e) => e instanceof ApiError && e.status === 0 && /^Can’t reach the server/.test(e.message));
    } finally {
      globalThis.setTimeout = realSetTimeout;
      globalThis.fetch = realFetch;
    }
    assert.ok(delays.includes(30000), `a 30-second limit by default (saw ${delays.join(', ')})`);
    assert.ok(delays.includes(120000), `a 2-minute limit when asked (saw ${delays.join(', ')})`);
  });

  it('gives the slow requests (sending, mail checks, Google, DNS, imports, bulk changes) the longer limit', () => {
    const SLOW_CALLS = [
      /['`]\/gmail\/test['`]/, /['`]\/gmail\/dns(\?fresh=1)?['`]/, /['`]\/outreach\/send-test['`]/, /['`]\/outreach\/send['`]/,
      /['`]\/cadences\/test['`]/, /['`]\/outreach\/smtp\/test['`]/, /['`]\/outreach\/smtp['`], \{ method: 'POST'/,
      /['`]\/reputation\/postmaster\/sync['`]/, /['`]\/booking\/calendar\/check['`]/, /['`]\/bookings\/sync['`]/,
      /['`]\/leads\/import['`]/, /['`]\/leads\/bulk-(delete|tag)['`]/, /`\/leads\/\$\{lead\.id\}\/send`/,
      /['`]\/attachments['`], \{ method: 'POST'/,
    ];
    const seen = new Set();
    const short = [];
    for (const file of files()) {
      const lines = readFileSync(file, 'utf8').split('\n');
      lines.forEach((line, i) => {
        if (!/\b(api|get|post|put|patch|del|useApi)\(/.test(line)) return;
        for (const re of SLOW_CALLS) {
          if (!re.test(line)) continue;
          seen.add(String(re));
          if (!/\bSLOW\b/.test(line)) short.push(`${file.pathname.split('/frontend/src/')[1]}:${i + 1}`);
        }
      });
    }
    assert.deepEqual(SLOW_CALLS.map(String).filter((re) => !seen.has(re)), [], 'every slow request is still found in the dashboard');
    assert.deepEqual(short, [], 'these slow requests would give up after 30 seconds');
    const hooks = readFileSync(new URL('hooks.js', DASH), 'utf8');
    assert.match(hooks, /useApi\(path, \{ enabled = true, timeout \} = \{\}\)/);
    assert.match(hooks, /await get\(path, timeout \? \{ timeout \} : undefined\)/);
  });
});

describe('alerts: one email per kind of problem every 12 hours, at most 6 a day, only to the owner', async () => {
  const alerts = await import('../src/alerts.js');
  const now = new Date('2031-03-04T03:00:00Z');
  const ago = (hours) => new Date(now.getTime() - hours * 3600 * 1000).toISOString();

  it('holds back a second alert about the same thing within 12 hours, and lets other kinds through', () => {
    const log = [{ kind: 'search_failed', status: 'sent', at: ago(11) }];
    const held = alerts.alertDecision(log, 'search_failed', { now });
    assert.equal(held.status, 'held');
    assert.match(held.note, /in the last 12 hours/);
    assert.equal(alerts.alertDecision(log, 'sending_paused', { now }).status, 'sending');
    assert.equal(alerts.alertDecision([{ ...log[0], at: ago(13) }], 'search_failed', { now }).status, 'sending');
    // One that couldn't be emailed, or was held back, doesn't count; one being handed over when the server
    // stopped does (an email is never repeated blind).
    for (const status of ['failed', 'held', 'not_sent']) {
      assert.equal(alerts.alertDecision([{ kind: 'search_failed', status, at: ago(1) }], 'search_failed', { now }).status, 'sending', status);
    }
    assert.equal(alerts.alertDecision([{ kind: 'search_failed', status: 'sending', at: ago(1) }], 'search_failed', { now }).status, 'held');
  });

  it('sends at most 6 a day in all; a test goes whatever the day’s count, once a minute', () => {
    const log = [1, 2, 3, 4, 5, 6].map((h) => ({ kind: `kind${h}`, status: 'sent', at: ago(h) }));
    const held = alerts.alertDecision(log, 'calendar', { now });
    assert.equal(held.status, 'held');
    assert.match(held.note, /^6 alerts went in the last 24 hours/);
    assert.equal(alerts.alertDecision(log.map((x) => ({ ...x, at: ago(25) })), 'calendar', { now }).status, 'sending');
    assert.equal(alerts.alertDecision(log, 'test', { now, test: true }).status, 'sending');
    const justNow = [{ kind: 'test', status: 'sent', at: new Date(now.getTime() - 30 * 1000).toISOString() }];
    assert.equal(alerts.alertDecision(justNow, 'test', { now, test: true }).status, 'held');
    assert.equal(alerts.alertDecision(justNow, 'test', { now: new Date(now.getTime() + 61 * 1000), test: true }).status, 'sending');
  });

  it('records an alert it can’t email while the mailbox isn’t connected', () => {
    const d = alerts.alertDecision([], 'sending_paused', { now, connected: false });
    assert.equal(d.status, 'not_sent');
    assert.match(d.note, /isn’t connected/);
  });

  it('goes to the address in Settings → Alerts, else to the connected mailbox', () => {
    assert.equal(alerts.alertAddress({ alerts: { email: '' } }, { email: 'hello@humanstudios.co' }), 'hello@humanstudios.co');
    assert.equal(alerts.alertAddress({ alerts: { email: 'owner@example.com' } }, { email: 'hello@humanstudios.co' }), 'owner@example.com');
    assert.equal(alerts.alertAddress({}, null), 'hello@humanstudios.co');
  });

  it('is plain text: what happened, what to do and why they get it, with blank lines kept', () => {
    const t = alerts.alertText({ title: 'Search #4 failed', lines: ['It stopped.', '', 'Press Run again.', null], path: '/find' });
    assert.match(t, /^Search #4 failed\n\nIt stopped\.\n\nPress Run again\.\n\nYou get these because alerts are on in Settings → Alerts\./);
    assert.doesNotMatch(t, /null|undefined/);
    // The app's address isn't set in the tests (PUBLIC_BASE_URL), so there's no link to it.
    assert.doesNotMatch(t, /Open the app/);
    assert.doesNotMatch(t, /<[a-z]/i, 'no HTML');
  });
});

describe('change tracking: appointments, job ads, collections and stockists, and only real changes', async () => {
  const { findMoves, roleKind } = await import('../src/watch/moves.js');
  const snap = await import('../src/watch/snapshot.js');
  const { draftFirstLine } = await import('../src/email/first-line.js');
  const { timingPoints } = await import('../src/scraper/timing.js');
  const brief = (text) => findMoves(text).map(({ name, title, company, kind }) => [name, title, company, kind]);

  it('reads appointments in headlines and on a brand’s own news page, with the person, the title and the company', () => {
    assert.deepEqual(brief('Jane Smith Joins Zimmermann As Global Marketing Director'), [['Jane Smith', 'Global Marketing Director', 'Zimmermann', 'marketing']]);
    assert.deepEqual(brief('Luxury retailer Harrolds appoints Emma Brown as head of digital'), [['Emma Brown', 'Head of Digital', 'Harrolds', 'marketing']]);
    assert.deepEqual(brief('Aesop appoints new CMO Jane Smith'), [['Jane Smith', 'CMO', 'Aesop', 'marketing']]);
    assert.deepEqual(brief('Daniel Lee has been appointed head of marketing at Camilla and Marc'), [['Daniel Lee', 'Head of Marketing', 'Camilla and Marc', 'marketing']]);
    assert.deepEqual(brief('Country Road names Lucy Hall general manager'), [['Lucy Hall', 'General Manager', 'Country Road', 'leader']]);
    assert.deepEqual(brief('Please welcome Jane Smith, our new Head of Marketing.'), [['Jane Smith', 'Head of Marketing', null, 'marketing']]);
    assert.deepEqual(brief('People moves: Tom Baker joins Mecca as head of brand; Kate Lee named CEO of Sass & Bide'),
      [['Tom Baker', 'Head of Brand', 'Mecca', 'marketing'], ['Kate Lee', 'CEO', 'Sass & Bide', 'leader']]);
    // Not appointments: a founder's story, a launch, a store, someone quoted.
    for (const t of ['Our founder Jane Smith started the brand in 2010.', 'Valentino launches new fragrance', 'Zimmermann opens new store in Paddington',
      'Grace Kim, marketing manager at Aesop, said the campaign was a success.']) assert.deepEqual(findMoves(t), [], t);
    assert.equal(roleKind('Store Manager'), null);
    assert.equal(roleKind('Marketing Assistant'), null);
  });

  it('reads the content roles a careers page advertises, and nothing when it says it isn’t hiring', () => {
    assert.deepEqual(snap.careerRoles('Open roles: Social Media Manager (full time). Senior Content Producer. Retail Assistant, weekends.'),
      ['Social Media Manager', 'Senior Content Producer']);
    assert.deepEqual(snap.careerRoles('We are hiring a Marketing & Communications Manager and a photographer.'), ['Marketing & Communications Manager', 'Photographer']);
    assert.deepEqual(snap.careerRoles('There are no open positions right now, but our Marketing Manager reads every letter.'), []);
  });

  it('takes collections from the homepage only when they read as a launch', () => {
    const links = [
      { href: 'https://brand.example/collections/resort-2027', text: 'Resort 2027' },
      { href: 'https://brand.example/collections/the-riviera-collection', text: 'Shop now' },
      { href: 'https://brand.example/collections/new-arrivals', text: 'New Arrivals' },
      { href: 'https://brand.example/collections/winter-sale', text: 'Winter Sale' },
      { href: 'https://other.example/collections/summer-2027', text: 'Summer 2027' },
    ];
    assert.deepEqual(snap.launchCollections(links, 'brand.example').map((c) => c.name), ['Resort 2027', 'The Riviera Collection']);
  });

  const base = (over = {}) => ({
    v: snap.SNAPSHOT_VERSION, platform: 'shopify',
    read: { home: 'ok', team: 'ok', about: 'ok', stockists: 'ok', careers: 'ok', news: 'ok' },
    people: [{ name: 'Jane Smith', title: 'Founder' }], jobs: [], moves: [], signs: [],
    places: [{ key: 'paddington 2021', label: 'Paddington NSW 2021' }, { key: 'double bay 2028', label: 'Double Bay NSW 2028' }],
    collections: [{ name: 'Resort 2026', url: 'https://brand.example/collections/resort-2026' }],
    urls: { team: 'https://brand.example/team' },
    ...over,
  });

  it('records what changed between two visits', () => {
    const next = base({
      platform: 'wordpress',
      people: [{ name: 'Jane Smith', title: 'Founder' }, { name: 'Olivia Chen', title: 'Head of Marketing' }, { name: 'Amy Lee', title: 'Designer' }],
      jobs: ['Social Media Manager'],
      places: [...base().places, { key: 'mosman 2088', label: 'Mosman NSW 2088' }],
      collections: [...base().collections, { name: 'Autumn Winter 2027', url: 'https://brand.example/collections/aw27' }],
    });
    const found = snap.diffSnapshots(base(), next, { whyNow: [{ key: 'new_location', label: 'Opening a new location', evidence: '…opens in Mosman…' }, { key: 'not_mobile', label: 'x' }] });
    assert.deepEqual(found.map((c) => [c.kind, c.title]), [
      ['new_marketing_lead', 'New Head of Marketing on their team: Olivia Chen'],
      ['hiring_content', 'Hiring a Social Media Manager'],
      ['new_stockist', 'New store or stockist listed: Mosman NSW 2088'],
      ['new_collection', 'New collection on their site: Autumn Winter 2027'],
      ['new_website', 'New website'],
      ['new_location', 'Opening a new location'],
    ]);
    // A first visit, or the same site again, finds nothing.
    assert.deepEqual(snap.diffSnapshots(null, next), []);
    assert.deepEqual(snap.diffSnapshots(next, next), []);
  });

  it('never takes a page it couldn’t read, a page that’s new to it, or a rebuilt page for a change', () => {
    const withNew = { people: [{ name: 'Jane Smith', title: 'Founder' }, { name: 'Olivia Chen', title: 'Head of Marketing' }] };
    // The team page couldn't be read last time, or this time, or is new: the names on it aren't news.
    for (const read of [{ team: 'failed' }, { team: 'none' }]) {
      assert.deepEqual(snap.diffSnapshots(base({ read: { ...base().read, ...read } }), base(withNew)), [], JSON.stringify(read));
    }
    assert.deepEqual(snap.diffSnapshots(base(), base({ ...withNew, read: { ...base().read, team: 'failed' } })), []);
    // A whole new team list is a rebuilt page, not five new hires.
    const many = ['Amy Lee', 'Ben Hart', 'Cleo Park', 'Dan Moss', 'Eve Hunt'].map((name) => ({ name, title: 'Marketing Manager' }));
    assert.deepEqual(snap.diffSnapshots(base(), base({ people: [...base().people, ...many] })), []);
    // A careers page that couldn't be read last time: its job ads aren't new.
    assert.deepEqual(snap.diffSnapshots(base({ read: { ...base().read, careers: 'failed' } }), base({ jobs: ['Content Manager'] })), []);
    // A stockists page that listed no addresses before (a map, say), or a homepage with a whole new menu.
    assert.deepEqual(snap.diffSnapshots(base({ places: [] }), base()), []);
    const menu = ['Spring 2027', 'Summer 2027', 'Resort 2027', 'Holiday 2027'].map((name) => ({ name, url: 'x' }));
    assert.deepEqual(snap.diffSnapshots(base({ collections: [] }), base({ collections: menu })), []);
    // Another snapshot version starts again.
    assert.deepEqual(snap.diffSnapshots({ ...base(), v: 0 }, base(withNew)), []);
  });

  it('gives the new signs their points and a suggested first line', () => {
    assert.deepEqual(timingPoints([{ key: 'new_marketing_lead', label: 'a' }, { key: 'hiring_content', label: 'b' }]).map((p) => p.points), [8, 2]);
    const lead = { company: 'Brand', vertical: 'beauty' };
    const sign = { key: 'new_marketing_lead', label: 'New Head of Marketing on their team: Olivia Chen' };
    assert.match(draftFirstLine({ ...lead, why_now: [sign] }).text, /^I saw Brand has a new head of marketing\. /);
    assert.match(draftFirstLine({ ...lead, first_name: 'Olivia', why_now: [sign] }).text, /^Congratulations on the new role at Brand\. /);
    assert.match(draftFirstLine({ ...lead, why_now: [{ key: 'hiring_content', label: 'Hiring a Social Media Manager' }] }).text, /^I saw Brand is hiring a social media manager\. /);
    assert.match(draftFirstLine({ ...lead, why_now: [{ key: 'new_collection', label: 'New collection on their site: The Riviera Collection' }] }).text, /^I saw the new Riviera collection\. /);
    // No line from a new stockist or a new website alone.
    assert.equal(draftFirstLine({ ...lead, why_now: [{ key: 'new_stockist', label: 'New store or stockist listed: Mosman NSW 2088' }, { key: 'new_website', label: 'New website' }] }), null);
  });
});

describe('trade press: job moves in news feeds', async () => {
  const { parseFeed, movesIn, companyKey, domainKey } = await import('../src/watch/press.js');
  const { findMoves } = await import('../src/watch/moves.js');
  const day = 864e5;

  it('reads RSS and Atom items: the headline, a plain summary, the link and the date, never the full article', () => {
    const rss = `<?xml version="1.0"?><rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel>
      <item><title>Maison Example appoints Jane Example as head of brand</title><link>https://news.example/a</link>
        <guid isPermaLink="false">https://news.example/?p=1</guid><pubDate>${new Date(Date.now() - 2 * day).toUTCString()}</pubDate>
        <description><![CDATA[<p>The Sydney label has a <b>new</b> head of brand.</p>]]></description>
        <content:encoded><![CDATA[<p>The whole article, which is never read.</p>]]></content:encoded></item>
      <item><title></title><link>https://news.example/empty</link></item>
      <item><title>No link or date</title><link>javascript:alert(1)</link></item>
    </channel></rss>`;
    const items = parseFeed(rss);
    assert.equal(items.length, 2, 'an item without a headline is skipped');
    assert.equal(items[0].title, 'Maison Example appoints Jane Example as head of brand');
    assert.equal(items[0].summary, 'The Sydney label has a new head of brand.');
    assert.equal(items[0].link, 'https://news.example/a');
    assert.equal(items[0].id, 'https://news.example/?p=1');
    assert.ok(Math.abs(Date.parse(items[0].published_at) - (Date.now() - 2 * day)) < 5000);
    assert.ok(!JSON.stringify(items).includes('whole article'));
    assert.equal(items[1].link, null, 'only web links are kept');
    assert.equal(items[1].published_at, null);

    const atom = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">
      <entry><title type="html">Olivia Sample joins Atelier Example as brand director</title>
        <link rel="replies" href="https://atom.example/1#comments"/><link rel="alternate" type="text/html" href="https://atom.example/1"/>
        <id>tag:atom.example,2026:1</id><updated>2026-11-30T09:00:00Z</updated>
        <summary type="html">&lt;p&gt;A new brand director.&lt;/p&gt;</summary></entry></feed>`;
    const [entry] = parseFeed(atom);
    assert.deepEqual(entry, { id: 'tag:atom.example,2026:1', title: 'Olivia Sample joins Atelier Example as brand director',
      summary: 'A new brand director.', link: 'https://atom.example/1', published_at: '2026-11-30T09:00:00.000Z' });
  });

  it('reads moves from headlines in Title Case or not, and keeps only recent ones that name a business and a role', () => {
    const [m] = findMoves('Maison Example Appoints Jane Example As Global Marketing Director');
    assert.deepEqual([m.name, m.title, m.company, m.kind], ['Jane Example', 'Global Marketing Director', 'Maison Example', 'marketing']);
    assert.equal(findMoves('Former agency lead Olivia Sample named CMO at Atelier Example.')[0].company, 'Atelier Example', 'no full stop on the name');
    const now = Date.now();
    const items = [
      { title: 'Atelier Example names Emma Sample general manager, Australia and New Zealand', published_at: new Date(now - day).toISOString() },
      { title: 'Media moves: Laura Example joins Studio Example as head of content', published_at: null },
      { title: 'Ella Example joins Old Example as brand manager', published_at: new Date(now - 45 * day).toISOString() },
      { title: 'Myer appoints new chief customer officer', published_at: new Date(now).toISOString() },
      { title: 'Please welcome Kate Example, our new Head of Marketing', published_at: new Date(now).toISOString() },
      { title: 'Retail sales rose in November', published_at: new Date(now).toISOString() },
    ];
    const found = movesIn(items, { now });
    assert.deepEqual(found.map((f) => [f.move.name, f.move.company, f.move.kind]), [
      ['Emma Sample', 'Atelier Example', 'leader'],
      ['Laura Example', 'Studio Example', 'marketing'],
    ], 'an old item, one with no name and one that doesn’t say which business are left out');
  });

  it('matches a business by its name or its website, however it’s written', () => {
    assert.equal(companyKey('Camilla & Marc'), companyKey('Camilla and Marc'));
    assert.equal(companyKey('THE ICONIC'), 'iconic');
    assert.equal(companyKey('Aesop Australia Pty Ltd'), 'aesop');
    assert.equal(companyKey('Maison Exámple'), 'maisonexample');
    assert.equal(companyKey('Co'), null, 'too short to tell');
    assert.equal(domainKey('www.zimmermann.com'), 'zimmermann');
    assert.equal(domainKey('maison-example.com.au'), 'maisonexample');
    assert.equal(domainKey('ab.com'), null);
  });
});

describe('agencies and distributors: partners that name luxury clients', async () => {
  const partners = await import('../src/scraper/partners.js');
  const fl = await import('../src/email/first-line.js');

  it('tells an agency or a distributor from a brand by what it says about itself', () => {
    const { partnerKind } = partners;
    assert.equal(partnerKind({ self: 'Testline Talent · A talent management agency', text: 'We represent creators and talent. Influencer campaigns for our clients.' }), 'agency');
    assert.equal(partnerKind({ self: 'Testwell Imports · Exclusive Australian distributor of fine fragrance', text: 'The brands we distribute in Australia.' }), 'distributor');
    // A brand that names its own Australian distributor, or its PR agency, is still a brand.
    assert.equal(partnerKind({ self: 'Maison Testé · Fine fragrance from Paris', text: 'Distributed in Australia and New Zealand by Luxe Test Brands.' }), null);
    assert.equal(partnerKind({ self: 'Testlabel · Silk scarves', text: 'For press, contact our PR agency.' }), null);
    // A search for agencies needs less: the map category or the search already says it's one.
    assert.equal(partnerKind({ hint: 'agency', self: 'Testline Communications', text: 'Hello.' }), 'agency');
    // Other production studios aren't clients.
    assert.equal(partnerKind({ self: 'Testframe Films · A film production company', text: 'Our clients include brands. A creative agency for influencer campaigns.' }), null);
  });

  it('finds the luxury brands a site names, written as names', () => {
    const names = (o) => partners.namedBrands(o).map((b) => b.name);
    assert.deepEqual(names({ text: 'Selected clients: Chanel, Dior, The Row and Camilla & Marc.' }), ['Chanel', 'Dior', 'The Row', 'Camilla and Marc']);
    // Words that only look like a name don't count.
    assert.deepEqual(names({ text: 'Our creed is simple. See the row below. Contact Chloe Smith. Rich in omega-3, like Omega-3 oils.' }), []);
    // A wall of client logos counts in any case, and a brand never counts for itself.
    assert.deepEqual(names({ text: 'Our work', alts: ['gucci logo', 'Tiffany and Co. logo'] }), ['Gucci', 'Tiffany & Co']);
    assert.deepEqual(names({ text: 'Zimmermann. Our partners: Dior.', own: 'Zimmermann' }), ['Dior']);
    assert.deepEqual(partners.namedBrands({ text: 'Le Labo and Krug' }), [{ name: 'Le Labo', sector: 'fragrance' }, { name: 'Krug', sector: 'wine' }]);
  });

  it('reads “distributed in Australia by” lines on a brand’s pages, with the website linked beside them', () => {
    const page = (text, links = []) => ({ url: 'https://maisonteste.example/pages/stockists', text, links });
    assert.deepEqual(partners.distributorLines([page('Distributed in Australia and New Zealand by Luxe Test Brands Pty Ltd. Phone 02 9999 9999.', [
      { href: 'https://maisonteste.example/contact', text: 'Contact' },
      { href: 'https://www.luxetestbrands.com.au/', text: 'Luxe Test Brands' },
    ])], 'maisonteste.example'), [{ name: 'Luxe Test Brands', website: 'https://www.luxetestbrands.com.au/', source_url: 'https://maisonteste.example/pages/stockists' }]);
    assert.deepEqual(partners.distributorLines([page('Australian distributor: Scent Test Co. Visit us in Paddington.')], 'maisonteste.example'),
      [{ name: 'Scent Test Co', website: null, source_url: 'https://maisonteste.example/pages/stockists' }]);
    assert.deepEqual(partners.distributorLines([page('Distributed in Australia by us.')], 'maisonteste.example'), []);
    // A link back to the brand's own site is never the distributor's.
    assert.equal(partners.distributorLines([page('Distributed in Australia by Testhouse.', [{ href: 'https://testhouse.maisonteste.example/', text: 'Testhouse' }])], 'maisonteste.example')[0].website, null);
  });

  it('files agencies and distributors in the directory under their lead type, never under a sector', () => {
    const place = (primary, name, alternates = []) => placesMap.placeToRecord({
      id: 'p9', names: { primary: name }, websites: ['https://www.testlinepartners.com.au/'], basic_category: primary,
      taxonomy: { primary, hierarchy: [primary], alternates },
      addresses: [{ freeform: '1 Test St', locality: 'Surry Hills', postcode: '2010', region: 'NSW', country: 'AU' }],
      bbox: { xmin: 151.21, xmax: 151.21, ymin: -33.886, ymax: -33.886 }, operating_status: 'open', confidence: 0.9, brand: null,
    });
    // Its name doesn't make a PR agency a fashion brand.
    assert.deepEqual(place('public_relations', 'Testline Fashion PR').verticals, ['agency']);
    assert.deepEqual(place('importer', 'Testwell Wine Imports').verticals, ['distributor']);
    assert.deepEqual(place('wine_wholesaler', 'Testwell Wine Merchants').verticals, ['wine', 'distributor']);
    // A PR category among a label's alternates doesn't make it more promising as a brand.
    const label = placesMap.mapCategory({ primary: 'designer_clothing', alternates: ['public_relations'] });
    assert.deepEqual(label.partners, ['agency']);
    assert.equal(label.weight, placesMap.mapCategory({ primary: 'designer_clothing' }).weight);
    assert.equal(placesMap.mapCategory({ primary: 'designer_clothing' }).partners, undefined);
  });

  it('scores a partner by the luxury brands it names', () => {
    const base = {
      primaryEmail: { email: 'hello@testline.com.au', role: 'general', status: 'mx_ok' }, sydney: 'high', vertical: 'fashion',
      domain: 'testline.com.au', name: 'Testline', lux: { luxury: [], premium: [], mass: [] },
    };
    const none = score.scoreLead(base);
    const two = score.scoreLead({ ...base, luxuryClients: ['Chanel', 'Dior'] });
    const four = score.scoreLead({ ...base, luxuryClients: ['Chanel', 'Dior', 'Gucci', 'Prada'] });
    assert.equal(two.score - none.score, 12);
    assert.equal(four.score - none.score, 18, 'at most 18 points');
    assert.equal(two.tier, 'premium');
    assert.equal(four.tier, 'luxury');
    assert.ok(four.signals.some((s) => /works with Chanel, Dior, Gucci/.test(s)), JSON.stringify(four.signals));
  });

  it('names the people agencies put forward', () => {
    const names = (t) => people.findPeople(t).map((p) => `${p.name}, ${p.title}`);
    assert.deepEqual(names('Our Team Jane Smith Talent Manager Tom Lee Account Director Ana Ng Senior Publicist'),
      ['Jane Smith, Talent Manager', 'Tom Lee, Account Director', 'Ana Ng, Senior Publicist']);
    assert.deepEqual(names('Meet the team: Ruth Ellingham, Head of Talent. Sam Wu, Group Account Director.'),
      ['Ruth Ellingham, Head of Talent', 'Sam Wu, Group Account Director']);
  });

  it('suggests a first line from the brands an agency names, after any sign that now is the time', () => {
    const agency = { company: 'Testline Talent', lead_type: 'agency', vertical: 'fashion', vendors: ['Chanel', 'Dior', 'Gucci'], why_now: [] };
    const d = fl.draftFirstLine(agency);
    assert.equal(d.opening, 'I saw you work with Chanel and Dior.');
    assert.equal(d.text, `I saw you work with Chanel and Dior. ${d.project}`);
    assert.deepEqual(d.sign, { key: 'clients', label: 'Brands named on their site', evidence: 'Chanel, Dior' });
    // A stockist's brands, or a partner with none, give nothing to say.
    assert.equal(fl.draftFirstLine({ ...agency, lead_type: 'concept_store' }), null);
    assert.equal(fl.draftFirstLine({ ...agency, vendors: [] }), null);
    // News comes first.
    const news = fl.draftFirstLine({ ...agency, why_now: [{ key: 'new_location', label: 'Opening a new location', evidence: 'our new studio in Surry Hills' }] });
    assert.equal(news.sign.key, 'new_location');
  });

  it('remembers a verdict only for searches that judge the site the same way', () => {
    const row = (reason, data) => ({ reason, data, crawled_at: new Date().toISOString() });
    const thinAgency = row('no_luxury_clients', { partner: 'agency', as: 'agency', leadType: 'agency' });
    assert.equal(cacheRules.rejectStillApplies(thinAgency, { lead_types: ['agency'] }), true);
    assert.equal(cacheRules.rejectStillApplies(thinAgency, { lead_types: [] }), false, 'a brand search judges it as a business of its own');
    const merchant = row('off_vertical', { partner: 'distributor', as: null, verticals: ['wine'] });
    assert.equal(cacheRules.rejectStillApplies(merchant, { verticals: ['wine'], lead_types: [] }), true);
    assert.equal(cacheRules.rejectStillApplies(merchant, { verticals: ['wine'], lead_types: ['distributor'] }), false, 'a search for distributors looks again');
    // Verdicts with no partner reading work as before.
    assert.equal(cacheRules.rejectStillApplies(row('off_vertical', { verticals: ['wine'] }), { verticals: ['wine'], lead_types: ['agency'] }), true);
    assert.equal(cacheRules.rejectStillApplies(row('off_type', { leadType: 'indie_brand' }), { lead_types: ['agency'] }), true);
  });

  // A crawled agency, as crawlSite returns it, with only what evaluateCrawl reads.
  const agencyCrawl = (over = {}) => ({
    ok: true, domain: 'testlinetalent.com.au', url: 'https://testlinetalent.com.au/', name: 'Testline Talent',
    description: 'A talent management and PR agency in Surry Hills', title: 'Testline Talent', platform: null,
    emails: [{ email: 'hello@testlinetalent.com.au', role: 'general', score: 70, sameDomain: true, source_url: 'https://testlinetalent.com.au/contact' }],
    phones: [], socials: {}, people: [], contactUrl: null, contactFormUrl: null, shopify: {}, priceMedian: null, productsCount: null,
    multiBrand: false, topVendors: [], structuredAddresses: [], textAddresses: [], storeAddresses: [], statement: null, otherCity: null,
    sydneyPhone: false, sydneyMentions: 3, noSolicit: null, whyNow: [],
    classifyText: 'Testline Talent. A talent management and PR agency in Surry Hills, Sydney. Campaigns for fashion and fragrance houses.',
    partner: 'agency',
    namedBrands: [{ name: 'Chanel', sector: 'fashion' }, { name: 'Le Labo', sector: 'fragrance' }],
    ...over,
  });
  const cand = {
    name: 'Testline Talent', website: 'https://testlinetalent.com.au/', source: 'overture', vertical: null, leadTypeHint: 'agency',
    maps: { inSydney: true, suburb: 'Surry Hills', postcode: '2010', address: '1 Test St, Surry Hills, NSW, 2010' },
  };
  const job = (over = {}) => ({ verticals: [], lead_types: ['agency'], min_score: 0, require_email: true, ...over });
  const evaluate = (c, j) => evaluateCrawl(cand, c, { job: j, checkMx: false });

  it('keeps an agency in a search for agencies when it names two luxury brands, filed under their sectors', async () => {
    const lead = await evaluate(agencyCrawl(), job());
    assert.equal(lead.lead_type, 'agency');
    assert.deepEqual(lead.vendors, ['Chanel', 'Le Labo']);
    assert.ok(['fashion', 'fragrance'].includes(lead.vertical), lead.vertical);
    assert.equal((await evaluate(agencyCrawl(), job({ verticals: ['fragrance'] }))).vertical, 'fragrance');
    await assert.rejects(evaluate(agencyCrawl({ namedBrands: [{ name: 'Chanel', sector: 'fashion' }] }), job()),
      (e) => e instanceof Rejection && e.reason === 'no_luxury_clients' && e.detail === 'names only Chanel' && e.data.as === 'agency');
    await assert.rejects(evaluate(agencyCrawl({ namedBrands: [] }), job()), (e) => e instanceof Rejection && e.reason === 'no_luxury_clients');
  });

  it('leaves an agency out of every search that doesn’t ask for agencies, and remembers that only for those', async () => {
    for (const types of [[], ['indie_brand'], ['distributor']]) {
      // eslint-disable-next-line no-await-in-loop
      await assert.rejects(evaluate(agencyCrawl(), job({ lead_types: types })),
        (e) => e instanceof Rejection && e.reason === 'off_type' && e.detail === 'classified as agency' && e.data.partner === 'agency' && e.data.as === null,
        JSON.stringify(types));
    }
    const verdict = { reason: 'off_type', data: { leadType: 'agency', partner: 'agency', as: null }, crawled_at: new Date().toISOString() };
    assert.equal(cacheRules.rejectStillApplies(verdict, { lead_types: [] }), true);
    assert.equal(cacheRules.rejectStillApplies(verdict, { lead_types: ['indie_brand'] }), true);
    assert.equal(cacheRules.rejectStillApplies(verdict, { lead_types: ['agency'] }), false);
  });

  it('judges a distributor as a business of its own, as before, in a search that doesn’t ask for distributors', async () => {
    const importer = agencyCrawl({
      domain: 'testwellcellars.com.au', name: 'Testwell Cellars', title: 'Testwell Cellars', description: 'Wine merchants and importers',
      emails: [{ email: 'hello@testwellcellars.com.au', role: 'general', score: 70, sameDomain: true, source_url: 'https://testwellcellars.com.au/contact' }],
      classifyText: 'Testwell Cellars. Wine merchants and importers of fine wine and Champagne. Visit our cellar in Paddington, Sydney.',
      partner: 'distributor', namedBrands: [{ name: 'Krug', sector: 'wine' }, { name: 'Bollinger', sector: 'wine' }],
    });
    const wine = { ...cand, name: 'Testwell Cellars', website: 'https://testwellcellars.com.au/', vertical: 'wine', leadTypeHint: undefined };
    const asMerchant = await evaluateCrawl(wine, importer, { job: job({ verticals: ['wine'], lead_types: [] }), checkMx: false });
    assert.equal(asMerchant.vertical, 'wine');
    assert.notEqual(asMerchant.lead_type, 'distributor');
    assert.deepEqual(asMerchant.vendors, []);
    const asDistributor = await evaluateCrawl(wine, importer, { job: job({ verticals: ['wine'], lead_types: ['distributor'] }), checkMx: false });
    assert.equal(asDistributor.lead_type, 'distributor');
    assert.deepEqual(asDistributor.vendors, ['Krug', 'Bollinger']);
  });
});

describe('files on outreach emails: PDFs and pictures, judged by what’s in them', async () => {
  const files = await import('../src/email/attachments.js');
  const { uploadBody, JSON_SEND_MAX } = await import('../src/email/gmail.js');
  const zlib = await import('node:zlib');
  const pdf = (objects = '') => Buffer.from(`%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n${objects}\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n`, 'latin1');
  const refusedWith = (buf) => {
    try { files.checkFile(buf); } catch (e) { return { status: e.status, message: e.message }; }
    return null;
  };
  const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
  const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(24)]);
  const zip = (names) => Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(26), Buffer.from(names, 'latin1')]);

  it('takes PDFs, JPEGs, PNGs, GIFs and WebPs by their first bytes, whatever they’re called', () => {
    assert.equal(files.checkFile(pdf()).type, 'application/pdf');
    assert.equal(files.checkFile(JPEG).type, 'image/jpeg');
    assert.equal(files.checkFile(PNG).type, 'image/png');
    assert.equal(files.checkFile(Buffer.from('GIF89a\x01\x00\x01\x00', 'latin1')).type, 'image/gif');
    assert.equal(files.checkFile(Buffer.from('RIFF\x24\x00\x00\x00WEBPVP8 ', 'latin1')).type, 'image/webp');
    // A PDF reader finds "%PDF-" within the first kilobyte; a web page that mentions it is still a web page.
    assert.equal(files.checkFile(Buffer.concat([Buffer.from('\r\n\r\n'), pdf()])).type, 'application/pdf');
    assert.match(refusedWith(Buffer.from('<!doctype html><html><body>%PDF-1.4 </body></html>')).message, /phishing trick/);
  });

  it('turns other files away with what to attach instead', () => {
    const cases = [
      [Buffer.from('\0\0\0\x18ftypheic\0\0\0\0', 'latin1'), /HEIC.*JPEG/],
      [Buffer.from('\0\0\0\x18ftypisom\0\0\0\0', 'latin1'), /Videos.*link/],
      [zip('[Content_Types].xml word/document.xml'), /Word, PowerPoint and Excel.*PDF/],
      [zip('Index/Document.iwa'), /Keynote, Pages and Numbers.*PDF/],
      [zip('photos/1.jpg'), /Zipped files/],
      [Buffer.from('MZ\x90\0\x03\0\0\0', 'latin1'), /Programs and scripts/],
      [Buffer.from('#!/bin/sh\necho hi\n'), /Programs and scripts/],
      [Buffer.from('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"></svg>'), /SVG.*PNG/],
      [Buffer.from('<html><script>alert(1)</script></html>'), /Web pages/],
      [Buffer.from('8BPS\0\x01', 'latin1'), /Photoshop/],
      [Buffer.from('II*\0\x08\0\0\0', 'latin1'), /TIFF/],
      [Buffer.from('Just some words in a text file.'), /can’t be attached\. Attach a PDF, or a JPEG, PNG, GIF or WebP/],
    ];
    for (const [buf, why] of cases) {
      const r = refusedWith(buf);
      assert.equal(r?.status, 415, `refused: ${buf.subarray(0, 12).toString('latin1')}`);
      assert.match(r.message, why);
    }
    assert.equal(refusedWith(Buffer.alloc(0)).status, 400);
    const big = refusedWith(Buffer.concat([pdf(), Buffer.alloc(files.MAX_FILE_BYTES)]));
    assert.equal(big.status, 413);
    assert.match(big.message, /10 MB.*export the PDF for screen/);
  });

  it('turns away a PDF with scripts, a launch action, files inside it or a password, even hidden in a compressed object stream', () => {
    assert.deepEqual(files.pdfRisks(pdf('2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj')), []);
    // Names a reader takes as the same: "/J#61vaScript" is "/JavaScript".
    assert.deepEqual(files.pdfRisks(pdf('3 0 obj\n<< /S /J#61vaScript /JS (app.alert(1)) >>\nendobj')).sort(), ['JS', 'JavaScript']);
    assert.match(refusedWith(pdf('3 0 obj\n<< /S /Launch /F (calc.exe) >>\nendobj')).message, /an action that opens a program/);
    assert.match(refusedWith(pdf('4 0 obj\n<< /EmbeddedFiles 5 0 R >>\nendobj')).message, /other files inside it/);
    assert.match(refusedWith(pdf('trailer << /Encrypt 9 0 R >>')).message, /password-protected/);
    const hidden = zlib.deflateSync(Buffer.from('5 0 << /S /JavaScript /JS (this.print()) >>', 'latin1'));
    const objStm = Buffer.concat([
      Buffer.from(`%PDF-1.7\n6 0 obj\n<< /Type /ObjStm /N 1 /First 4 /Filter /FlateDecode /Length ${hidden.length} >>\nstream\n`, 'latin1'),
      hidden, Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1'),
    ]);
    assert.ok(files.pdfRisks(objStm).includes('JavaScript'), 'a script packed into an object stream is found');
    assert.match(refusedWith(objStm).message, /scripts/);
    // Words that merely contain a risky name are fine.
    assert.deepEqual(files.pdfRisks(pdf('7 0 obj\n<< /Title (JavaScript for designers) /Producer (JSON tools) >>\nendobj')), []);
  });

  it('sends a file under a clean name that ends in what it really is', () => {
    assert.equal(files.cleanFilename('C:\\Users\\me\\Desktop\\Studio deck.pdf', 'application/pdf'), 'Studio deck.pdf');
    assert.equal(files.cleanFilename('invoice\u202efdp.exe', 'application/pdf'), 'invoicefdp.pdf');
    assert.equal(files.cleanFilename('deck.exe.pdf', 'application/pdf'), 'deck.pdf');
    assert.equal(files.cleanFilename('logo.ai', 'application/pdf'), 'logo.pdf');
    assert.equal(files.cleanFilename('shot.png', 'image/jpeg'), 'shot.jpg');
    assert.equal(files.cleanFilename('photo.JPEG', 'image/jpeg'), 'photo.jpeg');
    assert.equal(files.cleanFilename('Deck v1.2', 'application/pdf'), 'Deck v1.2.pdf');
    assert.equal(files.cleanFilename('.pdf', 'application/pdf'), 'Attachment.pdf');
    assert.equal(files.cleanFilename('Lookbook "SS27": final?.pdf', 'application/pdf'), 'Lookbook SS27 final.pdf');
    assert.equal(files.cleanFilename('Café Sydney – Menü.pdf', 'application/pdf'), 'Café Sydney – Menü.pdf');
    assert.equal([...files.cleanFilename(`${'x'.repeat(300)}.pdf`, 'application/pdf')].length, 104);
  });

  it('reads an email’s files as up to 5 ids, and checks they’re there and fit in one email', () => {
    assert.deepEqual(files.readAttachmentIds(undefined), { ids: [] });
    assert.deepEqual(files.readAttachmentIds([3, '7', 3]), { ids: [3, 7] });
    assert.match(files.readAttachmentIds(['x']).error, /isn’t in the library/);
    assert.match(files.readAttachmentIds([1, 2, 3, 4, 5, 6]).error, /up to 5 files/);
    const byId = new Map([[1, { id: 1, size: 6 * 1024 * 1024 }], [2, { id: 2, size: 5 * 1024 * 1024 }]]);
    assert.deepEqual(files.checkEmailFiles([2], byId).map((f) => f.id), [2]);
    assert.throws(() => files.checkEmailFiles([1, 9], byId, 'Step 2'), (e) => e.status === 400 && /^Step 2: a file attached here has been deleted/.test(e.message));
    assert.throws(() => files.checkEmailFiles([1, 2], byId), (e) => e.status === 400 && /11 MB.*up to 10 MB/.test(e.message));
    assert.deepEqual(files.sentSnapshot([{ id: 4, filename: 'Deck.pdf', size: '1200', content_type: 'application/pdf', content: Buffer.alloc(1) }]),
      [{ id: 4, name: 'Deck.pdf', size: 1200, type: 'application/pdf' }]);
  });

  it('keeps an email without files a single text/plain part, and puts files after the words as attachments', async () => {
    const base = { from: { name: 'Human Studios', address: 'hello@humanstudios.co' }, to: 'press@brand.com', subject: 'The deck', text: 'Hi there,\n\nThe deck, as promised.\n\nBest,' };
    const plain = (await buildMime({ ...base, attachments: [] })).toString();
    assert.doesNotMatch(plain, /multipart/i);
    const raw = (await buildMime({
      ...base,
      attachments: [
        { filename: 'Human Studios – Deck.pdf', content_type: 'application/pdf', content: pdf() },
        { filename: 'Work.png', content_type: 'image/png', content: PNG },
      ],
    })).toString();
    const head = raw.split('\r\n\r\n')[0].replace(/\r\n[ \t]+/g, ' ');
    assert.match(head, /^Content-Type: multipart\/mixed; boundary=/m);
    assert.doesNotMatch(raw, /text\/html|Content-ID|inline/i);
    const parts = raw.split(/\r\n--[^\r\n]+\r\n/).slice(1).map((p) => p.replace(/\r\n[ \t]+/g, ' '));
    assert.match(parts[0], /^Content-Type: text\/plain; charset=utf-8/m);
    assert.match(parts[0], /The deck, as promised\./);
    assert.match(parts[1], /^Content-Type: application\/pdf; name=/m);
    assert.match(parts[1], /^Content-Disposition: attachment; filename\*0\*=utf-8''Human%20Studios%20%E2%80%93%20Deck\.pdf/m);
    assert.match(parts[1], /^Content-Transfer-Encoding: base64$/m);
    assert.equal(Buffer.from(parts[1].split('\r\n\r\n')[1].replace(/\s+/g, ''), 'base64').toString('latin1').slice(0, 8), '%PDF-1.7');
    assert.match(parts[2], /^Content-Type: image\/png; name=Work\.png$/m);
    assert.match(parts[2], /^Content-Disposition: attachment; filename=Work\.png$/m);
  });

  it('warns about files on a first email, heavy files and an email that mentions a file it doesn’t carry', () => {
    const text = 'Hi Ana,\n\nI run Human Studios, a branding studio in Sydney. We made the identity for a winery in the Hunter. Worth a chat?\n\nBest,\nHuman Studios';
    const deck = [{ filename: 'Deck.pdf', size: 900 * 1024, content_type: 'application/pdf' }];
    const codes = (r) => r.issues.map((i) => `${i.level}:${i.code}`);
    assert.ok(codes(lintEmail({ subject: 'A thought', text, attachments: deck })).includes('warn:attachments'));
    assert.ok(codes(lintEmail({ subject: 'A thought', text, isFollowUp: true, attachments: deck })).includes('info:attachments_follow_up'));
    const heavy = lintEmail({ subject: 'A thought', text, isFollowUp: true, attachments: [{ ...deck[0], size: 6 * 1024 * 1024 }] });
    assert.ok(codes(heavy).includes('warn:heavy_attachments'));
    assert.ok(codes(lintEmail({ subject: 'A thought', text: text.replace('Worth a chat?', 'I’ve attached our deck.') })).includes('warn:no_attachment'));
    assert.ok(!codes(lintEmail({ subject: 'A thought', text })).some((c) => /attach/.test(c)), 'no file, no mention: nothing to say');
  });

  it('sends a big email to Gmail’s upload address as the email itself, after its thread', () => {
    const email = Buffer.from('From: hello@humanstudios.co\r\nSubject: Deck\r\n\r\nHi\r\n');
    const { contentType, body } = uploadBody(email, { threadId: 'thread-9' });
    const boundary = /^multipart\/related; boundary=(hs_upload_[\w-]+)$/.exec(contentType)?.[1];
    assert.ok(boundary);
    const text = body.toString('latin1');
    assert.ok(text.startsWith(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n{"threadId":"thread-9"}\r\n--${boundary}\r\nContent-Type: message/rfc822\r\n\r\n`));
    assert.ok(text.endsWith(`\r\n--${boundary}--\r\n`));
    assert.ok(body.includes(email), 'the email goes as it is, byte for byte');
    assert.ok(uploadBody(email).body.toString().includes('\r\n\r\n{}\r\n'), 'a new email has no thread');
    // Gmail's JSON send takes up to 5 MB, and base64 grows the email by a third.
    assert.ok(JSON_SEND_MAX * (4 / 3) < 5 * 1024 * 1024);
  });
});
