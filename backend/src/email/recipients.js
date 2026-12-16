// Who can be emailed: the checks "Send to N leads" and adding people to a cadence both make.
export const RECENT_DAYS = 30; // don't cold-email the same lead twice inside a month

export const parseIds = (v) => [...new Set((Array.isArray(v) ? v : String(v || '').split(','))
  .map((x) => Number.parseInt(x, 10)).filter((n) => Number.isInteger(n) && n > 0))];

// A lead's fields for the checks, plus whether a send or a cadence already has them (busy): one
// that's queued, waiting for a follow-up or in a cadence, even one that hasn't started yet. Two leads
// can share an email address (brands of one group, say), so the address is checked too: whether a send
// or cadence has it under another lead (address_busy), and when another lead with it was last emailed,
// replied or booked a call (same_address).
export const LEAD_COLS = `l.id, l.company, l.first_name, l.contact_name, l.email, l.email_status, l.email_role, l.source, l.suburb, l.city,
  l.vertical, l.lead_type, l.category, l.quality_score, l.tier, l.status, l.no_solicit, l.replied_at, l.booked_at, l.last_contacted_at,
  l.instagram, l.domain, l.phone, l.address, l.personal_line,
  EXISTS (SELECT 1 FROM campaign_leads cl JOIN campaigns c ON c.id = cl.campaign_id
          WHERE cl.lead_id = l.id AND cl.status IN ('pending', 'in_progress') AND c.status IN ('active', 'paused', 'draft')) AS busy,
  EXISTS (SELECT 1 FROM campaign_leads cl JOIN campaigns c ON c.id = cl.campaign_id
          WHERE LOWER(cl.email) = LOWER(l.email) AND cl.lead_id <> l.id AND cl.status IN ('pending', 'in_progress')
            AND c.status IN ('active', 'paused', 'draft')) AS address_busy,
  (SELECT json_build_object('last_contacted_at', MAX(o.last_contacted_at), 'replied_at', MAX(o.replied_at), 'booked_at', MAX(o.booked_at))
     FROM leads o WHERE LOWER(o.email) = LOWER(l.email) AND o.id <> l.id) AS same_address`;

const recent = (at, now) => at && now - new Date(at).getTime() < RECENT_DAYS * 86400000;

/** Why a lead can't be emailed right now, or null. */
export function blockReason(l, { suppressions, now = Date.now() }) {
  if (!l.email) return 'No email';
  if (l.status === 'bounced' || ['no_mx', 'bounced'].includes(l.email_status)) return 'Email bounces';
  if (l.status === 'unsubscribed' || suppressions.has(l.email)) return 'Opted out';
  if (l.no_solicit) return 'Site asks for no cold email';
  const other = l.same_address || {};
  if (l.booked_at) return 'Booked a call';
  if (other.booked_at) return 'Same email as a lead that booked a call';
  if (l.replied_at) return 'Already replied';
  if (other.replied_at) return 'Same email as a lead that replied';
  if (l.busy) return 'Already queued or in a cadence';
  if (l.address_busy) return 'Same email as a lead that’s already queued or in a cadence';
  if (recent(l.last_contacted_at, now)) return `Emailed in the last ${RECENT_DAYS} days`;
  if (recent(other.last_contacted_at, now)) return `Same email as a lead emailed in the last ${RECENT_DAYS} days`;
  return null;
}
