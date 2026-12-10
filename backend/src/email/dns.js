// Checks the sending domain's DNS: Google MX, SPF, DKIM (google._domainkey) and DMARC.
// These decide whether Gmail/Outlook trust mail from hello@humanstudios.co.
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

export async function checkSenderDomain(domain, resolver = defaultResolver) {
  const d = String(domain || '').toLowerCase();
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
      add('spf', 'SPF', 'fail', '—', 'No SPF record: receivers can’t confirm Google is allowed to send for humanstudios.co.', `Add a TXT record on ${d}: v=spf1 include:_spf.google.com ~all`);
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

  // ---- DKIM (Google Workspace default selector)
  try {
    const dk = (await resolver.txt(`google._domainkey.${d}`)).join('');
    if (/v=DKIM1/i.test(dk) || /\bp=[A-Za-z0-9+/]{40,}/.test(dk)) {
      add('dkim', 'DKIM', 'pass', `google._domainkey.${d}`, 'Emails are signed with your domain’s DKIM key.');
    } else {
      add('dkim', 'DKIM', 'fail', '—', 'No DKIM key for selector “google”. Without it Gmail signs as gappssmtp.com and your domain gets no reputation credit.',
        `${ADMIN} → Apps → Google Workspace → Gmail → Authenticate email → Generate new record (2048-bit) → add the TXT record google._domainkey.${d} at your DNS host → back in the Admin console click “Start authentication”.`);
    }
  } catch (err) {
    add('dkim', 'DKIM', 'unknown', '—', `Couldn’t look up DNS (${err.message}).`);
  }

  // ---- DMARC
  try {
    const dm = (await resolver.txt(`_dmarc.${d}`)).find((t) => /^v=DMARC1/i.test(t.trim()));
    if (!dm) {
      add('dmarc', 'DMARC', 'fail', '—', 'No DMARC record. Gmail and Yahoo expect one, and its absence hurts inbox placement.',
        `Add a TXT record on _dmarc.${d}: v=DMARC1; p=none; rua=mailto:${'hello'}@${d}; adkim=r; aspf=r — move to p=quarantine once DKIM and SPF pass.`);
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
    checkedAt: new Date().toISOString(),
    ok: failing === 0 && unknown === 0,
    summary: failing ? `${failing} problem${failing > 1 ? 's' : ''} to fix before sending` : (unknown ? 'Some checks could not run' : 'Domain authentication looks good'),
    checks,
  };
}
