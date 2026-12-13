// How close the server is to its memory limit. Small plans (Railway's Trial has about 0.5 GB) stop
// the whole server when it runs out, so a search checks fewer websites at once when memory is tight.
import os from 'node:os';

function readLimit() {
  const c = typeof process.constrainedMemory === 'function' ? Number(process.constrainedMemory()) : 0;
  return c > 0 && c < os.totalmem() ? c : 0;
}

// The container's limit doesn't change while the server runs, so it's read once.
const LIMIT = readLimit();

/** The memory this server may use, in bytes, or 0 when the system doesn't say. */
export const memoryLimitBytes = () => LIMIT;
export const memoryLimitMb = () => Math.round(LIMIT / 1048576);
export const rssMb = () => Math.round(process.memoryUsage.rss() / 1048576);

/** True when memory use is within a quarter of the limit (never when the limit is unknown). */
export function isMemoryTight({ rss = process.memoryUsage.rss(), limit = LIMIT } = {}) {
  return limit > 0 && rss > limit * 0.75;
}
