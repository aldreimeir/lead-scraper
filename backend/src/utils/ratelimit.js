// A small in-memory limit on how often one visitor can do something (the public booking page): at most
// `max` times in `windowMs`, per key (the visitor's IP address). One server process, so memory is enough.
export function rateLimiter({ max, windowMs }) {
  const hits = new Map(); // key -> timestamps
  return function overLimit(key) {
    const now = Date.now();
    if (hits.size > 10000) { // forget visitors who've gone quiet, so the map can't grow without bound
      for (const [k, list] of hits) if (!list.some((t) => now - t < windowMs)) hits.delete(k);
    }
    const list = (hits.get(key) || []).filter((t) => now - t < windowMs);
    if (list.length >= max) {
      hits.set(key, list);
      return true;
    }
    list.push(now);
    hits.set(key, list);
    return false;
  };
}
