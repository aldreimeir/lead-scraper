import { isPartnerType } from './partners.js';

// How long a rejected website is remembered, so repeat searches skip it and go straight to new ones.
// Some reasons depend on the search (its sectors, lead types, quality bar, "head office only" or
// "only brands due for a refresh"): those are only skipped when the new search would reject the
// site for the same reason.

export const REJECT_CACHE_DAYS = {
  not_sydney: 30,
  no_email: 21,
  parked: 60,
  mass_market: 90,
  no_solicit: 90,
  not_a_brand_site: 90,
  unreachable: 3,
  off_vertical: 45,
  off_type: 45,
  low_score: 30,
  not_sydney_hq: 30,
  no_refresh_sign: 21,
  // An agency or distributor whose site names no luxury clients or brands: client lists change, so not for long.
  no_luxury_clients: 45,
};

/**
 * True when a cached rejection (a domain_cache row: reason, data, crawled_at) still applies to `job`.
 * `now` is for tests.
 */
export function rejectStillApplies(row, job = {}, now = Date.now()) {
  const days = REJECT_CACHE_DAYS[row?.reason];
  if (!days) return false;
  const at = new Date(row.crawled_at).getTime();
  if (!Number.isFinite(at) || now - at >= days * 86400000) return false;
  const data = row.data || {};
  // A site that reads as an agency or a distributor is judged as one only by a search that asks for that kind, and as
  // a business in its own right by any other (evaluate.js): a verdict reached the other way doesn't count.
  if (data.partner) {
    const as = (job.lead_types || []).includes(data.partner) ? data.partner : null;
    if (as !== (data.as || null)) return false;
  }
  switch (row.reason) {
    case 'off_vertical': {
      // Rejected for every sector this search looks for.
      const checked = Array.isArray(data.verticals) ? data.verticals : [];
      const wanted = job.verticals || [];
      return wanted.length > 0 && wanted.every((v) => checked.includes(v));
    }
    case 'off_type':
      // Agencies and distributors only count for a search that picks them; other types for one that leaves the types empty.
      if (isPartnerType(data.leadType)) return !(job.lead_types || []).includes(data.leadType);
      return Boolean(job.lead_types?.length && data.leadType && !job.lead_types.includes(data.leadType));
    case 'low_score':
      return Number.isFinite(data.score) && data.score < (job.min_score ?? 0);
    case 'not_sydney_hq':
      return Boolean(job.strict_hq);
    case 'no_refresh_sign':
      // A good lead with no sign it's due for a refresh: any search without the switch keeps it.
      return Boolean(job.refresh_only);
    case 'no_email':
      return job.require_email !== false;
    default:
      return true;
  }
}
