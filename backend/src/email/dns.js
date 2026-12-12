// Checks the sending domain's DNS: Google MX, SPF, DKIM (google._domainkey) and DMARC, and whether
// the domain is on the Spamhaus domain blocklist. These decide whether Gmail/Outlook trust mail from
// hello@humanstudios.co.
import dns from 'node:dns/promises';

async function doh(name, type) {
  for (const url of [
    `https://dns.google/resolve?name=${encodeURIComponent(name)}&type=${type}`,
    `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=${type}`,
  ]) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const r = await fetch(url, { headers: { Accept: 'application/dns-json' }, signal: AbortSignal.timeout(6000) });
      if (!r.ok) continue;
      // eslint-disable-next-line no-await-in-loop
      const j = await r.json();
      return (j.Answer || []).filter((a) => a.type === (type === 'TXT' ? 16 : 15)).map((a) => String(a.data));
    } catch { /* try the next resolver */ }
  }
  throw new Error('DNS lookup failed');
}

/** Default resolver: system DNS, falling back to DNS-over-HTTPS. Injectable for tests. */
export const defaultResolver = {
  async txt(name) {
    try {
      return (await dns.resolveTxt(name)).map((chunks) => chunks.join(''));
    } catch (err) {
      if (['ENODATA', 'ENOTFOUND'].includes(err.code)) {
        // Distinguish "no record" from "DNS broken" by asking DoH.
        try { return (await doh(name, 'TXT')).map((d) => d.replace(/^"|"$/g, '').replace(/"\s*"/g, '')); } catch { return []; }
      }
      return (await doh(name, 'TXT')).map((d) => d.replace(/^"|"$/g, '').replace(/"\s*"/g, ''));
    }
  },
  async mx(name) {
    try {
      return (await dns.resolveMx(name)).map((r) => r.exchange.toLowerCase());
    } catch (err) {
      try { return (await doh(name, 'MX')).map((d) => d.split(/\s+/).pop().replace(/\.$/, '').toLowerCase()); } catch { if (['ENODATA', 'ENOTFOUND'].includes(err.code)) return []; throw err; }
    }
  },
};

const ADMIN = 'Google Admin console (admin.google.com)';

export async function checkSenderDomain(domain, resolver = defaultResolver, { dkimSelector = 'google' } = {}) {
  const d = String(domain || '').toLowerCase();
  const selector = String(dkimSelector || 'google').toLowerCase();
  const checks = [];
  const add = (key, label, status, found, message, fix = null) => checks.push({ key, label, status, found, message, fix });

  // ---- MX: mail for the domain is handled by Google Workspace
  try {
    const mx = await resolver.mx(d);
    const google = mx.some((h) => /(^|\.)google\.com$|googlemail\.com$/.test(h));
    if (google) add('mx', 'MX (inbox)', 'pass', mx.join(', '), 'Mail for the domain goes to Google Workspace, so replies reach hello@.');
    else if (mx.length) add('mx', 'MX (inbox)', 'warn', mx.join(', '), 'Mail for the domain isn’t handled by Google. Replies may not reach the connected Gmail inbox.', 'Point the MX record to smtp.google.com (priority 1) in your domain’s DNS.');
    else add('mx', 'MX (inbox)', 'fail', '—', 'No MX record: replies to hello@ will bounce.', 'Add an MX record: smtp.google.com, priority 1.');
  } catch (err) {
    add('mx', 'MX (inbox)', 'unknown', '—', `Couldn’t look up DNS (${err.message}).`);
  }

  // ---- SPF
  try {
    const txt = await resolver.txt(d);
    const spf = txt.filter((t) => /^v=spf1\b/i.test(t.trim()));
    if (!spf.length) {
      add('spf', 'SPF', 'fail', '—', `No SPF record: receivers can’t confirm Google is allowed to send for ${d}.`, `Add a TXT record on ${d}: v=spf1 include:_spf.google.com ~all`);
    } else if (spf.length > 1) {
      add('spf', 'SPF', 'fail', spf.join(' | '), 'More than one SPF record. Receivers treat this as a failure.', 'Merge them into one TXT record that starts with v=spf1 and includes include:_spf.google.com.');
    } else if (!/include:_spf\.google\.com/i.test(spf[0])) {
      add('spf', 'SPF', 'fail', spf[0], 'SPF doesn’t include Google, so email sent through Gmail fails SPF.', 'Add include:_spf.google.com to the SPF record (before the ~all).');
    } else if (/\+all\b/i.test(spf[0])) {
      add('spf', 'SPF', 'fail', spf[0], '“+all” lets anyone send as your domain.', 'Change +all to ~all.');
    } else if (/\?all\b/i.test(spf[0]) || !/[~-]all\b/i.test(spf[0])) {
      add('spf', 'SPF', 'warn', spf[0], 'SPF should end with ~all (or -all).', 'End the record with ~all.');
    } else {
      add('spf', 'SPF', 'pass', spf[0], 'Google is authorised to send for the domain.');
    }
  } catch (err) {
    add('spf', 'SPF', 'unknown', '—', `Couldn’t look up DNS (${err.message}).`);
  }

  // ---- DKIM (Google Workspace's selector: "google" unless another prefix was chosen in the Admin console)
  try {
    const dk = (await resolver.txt(`${selector}._domainkey.${d}`)).join('');
    if (/v=DKIM1/i.test(dk) || /\bp=[A-Za-z0-9+/]{40,}/.test(dk)) {
      add('dkim', 'DKIM', 'pass', `${selector}._domainkey.${d}`, 'Emails are signed with your domain’s DKIM key.');
    } else {
      add('dkim', 'DKIM', 'fail', '—', `No DKIM key for selector “${selector}”. Without it Gmail signs as gappssmtp.com and your domain gets no reputation credit.`,
        `${ADMIN} → Apps → Google Workspace → Gmail → Authenticate email → Generate new record (2048-bit) → add the TXT record ${selector}._domainkey.${d} at your DNS host → back in the Admin console click “Start authentication”.`);
    }
  } catch (err) {
    add('dkim', 'DKIM', 'unknown', '—', `Couldn’t look up DNS (${err.message}).`);
  }

  // ---- DMARC
  try {
    const dm = (await resolver.txt(`_dmarc.${d}`)).find((t) => /^v=DMARC1/i.test(t.trim()));
    if (!dm) {
      add('dmarc', 'DMARC', 'fail', '—', 'No DMARC record. Gmail and Yahoo expect one, and its absence hurts inbox placement.',
        `Add a TXT record on _dmarc.${d}: v=DMARC1; p=none; rua=mailto:hello@${d}; adkim=r; aspf=r — move to p=quarantine once DKIM and SPF pass.`);
    } else {
      const p = /;\s*p=(\w+)/i.exec(`;${dm}`)?.[1]?.toLowerCase();
      if (p === 'none') add('dmarc', 'DMARC', 'pass', dm, 'DMARC is published (monitoring mode). Fine to send; consider p=quarantine later.');
      else if (p === 'quarantine' || p === 'reject') add('dmarc', 'DMARC', 'pass', dm, `DMARC is enforced (p=${p}).`);
      else add('dmarc', 'DMARC', 'warn', dm, 'DMARC record has no valid policy (p=).', 'Use p=none, p=quarantine or p=reject.');
    }
  } catch (err) {
    add('dmarc', 'DMARC', 'unknown', '—', `Couldn’t look up DNS (${err.message}).`);
  }

  const failing = checks.filter((c) => c.status === 'fail').length;
  const unknown = checks.filter((c) => c.status === 'unknown').length;
  return {
    domain: d,
    dkimSelector: selector,
    checkedAt: new Date().toISOString(),
    ok: failing === 0 && unknown === 0,
    summary: failing ? `${failing} problem${failing > 1 ? 's' : ''} to fix before sending` : (unknown ? 'Some checks could not run' : 'Domain authentication looks good'),
    checks,
  };
}

// ---------------------------------------------------------------------------
// Spamhaus Domain Blocklist (DBL). Most mail servers refuse or junk email from, or mentioning, a listed
// domain. Lookups are DNS queries: <domain>.dbl.spamhaus.org on the public mirror, or
// <domain>.<key>.dbl.dq.spamhaus.net with a Data Query Service key (SPAMHAUS_DQS_KEY). The public
// mirror refuses queries that come through big public DNS providers, and says so with 127.255.255.x.
// ---------------------------------------------------------------------------
const DBL_LISTED = {
  '127.0.1.2': 'listed as a spam domain',
  '127.0.1.4': 'listed as a phishing domain',
  '127.0.1.5': 'listed as a malware domain',
  '127.0.1.6': 'listed as a botnet control domain',
  '127.0.1.102': 'listed as a legitimate domain being abused to send spam',
  '127.0.1.103': 'listed as a legitimate domain being abused as a spam redirector',
  '127.0.1.104': 'listed as a legitimate domain being abused for phishing',
  '127.0.1.105': 'listed as a legitimate domain being abused for malware',
  '127.0.1.106': 'listed as a legitimate domain being abused for botnet control',
};
const DQS_HINT = 'A Spamhaus Data Query Service key (the SPAMHAUS_DQS_KEY variable) makes the check work from any server. Spamhaus gives them free to users who qualify; until then, look the domain up now and then at check.spamhaus.org';
const DBL_ERRORS = {
  '127.255.255.250': 'the Spamhaus DQS key is disabled',
  '127.255.255.251': 'the Spamhaus DQS key isn’t allowed to make this lookup',
  '127.255.255.252': 'the lookup was malformed',
  '127.255.255.254': `Spamhaus doesn’t answer lookups that come through public DNS servers like this server’s. ${DQS_HINT}`,
  '127.255.255.255': `Spamhaus is refusing lookups from this server’s DNS provider (too many queries). ${DQS_HINT}`,
};

/**
 * Reads Spamhaus's answer: the A records for the lookup ([] when the name doesn't exist).
 * status: clear (not listed) | listed | unknown (an error code: never read as a listing).
 */
export function readDblAnswer(addresses) {
  const codes = (addresses || []).map(String);
  if (!codes.length) return { status: 'clear', detail: 'not listed' };
  const error = codes.find((a) => a.startsWith('127.255.255.'));
  if (error) return { status: 'unknown', code: error, detail: DBL_ERRORS[error] || `Spamhaus answered with an error code (${error})` };
  const listed = codes.find((a) => /^127\.0\.1\.\d+$/.test(a) && a !== '127.0.1.255');
  if (listed) return { status: 'listed', code: listed, detail: DBL_LISTED[listed] || `listed (${listed})` };
  return { status: 'unknown', code: codes[0], detail: `Spamhaus gave an unexpected answer (${codes[0]})` };
}

async function lookupA(name) {
  try {
    return await Promise.race([
      dns.resolve4(name),
      new Promise((_, rej) => { setTimeout(() => rej(Object.assign(new Error('timeout'), { code: 'ETIMEOUT' })), 8000); }),
    ]);
  } catch (err) {
    if (err.code === 'ENOTFOUND' || err.code === 'ENODATA') return [];
    throw err;
  }
}

/**
 * Is the domain on the Spamhaus DBL? Returns { domain, checkedAt, via: 'dqs'|'public', status, detail, code }.
 * dnsOk: () => Promise<boolean>, so "not listed" only counts when this server's DNS works at all
 * (a broken resolver answers "no such name" to everything).
 */
export async function checkBlocklist(domain, { lookup = lookupA, dqsKey = process.env.SPAMHAUS_DQS_KEY, dnsOk = null } = {}) {
  const d = String(domain || '').toLowerCase();
  const key = String(dqsKey || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  const zone = key ? `${key}.dbl.dq.spamhaus.net` : 'dbl.spamhaus.org';
  const base = { domain: d, checkedAt: new Date().toISOString(), via: key ? 'dqs' : 'public' };
  try {
    const answer = readDblAnswer(await lookup(`${d}.${zone}`));
    if (answer.status === 'clear' && dnsOk && !(await dnsOk())) {
      return { ...base, status: 'unknown', detail: 'DNS lookups aren’t working on this server right now' };
    }
    return { ...base, ...answer };
  } catch (err) {
    // The key is part of the name looked up: keep it out of anything shown or logged.
    const why = String(err.code || err.message || 'error').split(key || '\u0000').join('…');
    return { ...base, status: 'unknown', detail: `the lookup failed (${why})` };
  }
}
