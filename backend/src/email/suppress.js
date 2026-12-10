// Suppression list: addresses and whole domains that must never be emailed again.
import { query } from '../db.js';

const norm = (s) => String(s || '').trim().toLowerCase();

export async function loadSuppressions() {
  const { rows } = await query('SELECT email, domain FROM suppressions');
  const emails = new Set();
  const domains = new Set();
  for (const r of rows) {
    if (r.email) emails.add(norm(r.email));
    else if (r.domain) domains.add(norm(r.domain));
  }
  return { emails, domains, has: (email) => emails.has(norm(email)) || domains.has(norm(email).split('@')[1]) };
}

export async function isSuppressed(email) {
  const e = norm(email);
  const d = e.split('@')[1] || '';
  const { rows } = await query(
    'SELECT 1 FROM suppressions WHERE email = $1 OR (email IS NULL AND domain = $2) LIMIT 1',
    [e, d],
  );
  return rows.length > 0;
}

export async function addSuppression({ email, domain, reason, source }, db = { query }) {
  const e = email ? norm(email) : null;
  const d = e ? e.split('@')[1] : norm(domain);
  if (!e && !d) return;
  if (e) {
    await db.query(
      `INSERT INTO suppressions (email, domain, reason, source) VALUES ($1, $2, $3, $4)
       ON CONFLICT (email) WHERE email IS NOT NULL DO NOTHING`,
      [e, d, reason, source || null],
    );
  } else {
    await db.query(
      `INSERT INTO suppressions (email, domain, reason, source) VALUES (NULL, $1, $2, $3)
       ON CONFLICT (domain) WHERE email IS NULL AND domain IS NOT NULL DO NOTHING`,
      [d, reason, source || null],
    );
  }
}
