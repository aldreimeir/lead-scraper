// Searches survive restarts. The server process running a search holds a lease on it, renewed every
// couple of seconds. When the process goes (a new version is deployed, Railway restarts it, or it
// crashes or runs out of memory), it hands the search back if it can; if it can't, the lease runs out.
// Either way the next server process takes the search over and carries on from where it stopped.
import os from 'node:os';
import crypto from 'node:crypto';

/** A lease not renewed for this long belongs to a process that has gone. */
export const LEASE_STALE_SECONDS = 45;
/** How many sudden stops (a crash, running out of memory) one search may live through. */
export const MAX_CRASHES = 3;

const deployment = process.env.RAILWAY_DEPLOYMENT_ID || 'local';
const commit = String(process.env.RAILWAY_GIT_COMMIT_SHA || '').slice(0, 7);

/** This process, as deployment|commit|host|pid|nonce (the nonce tells two runs of one container apart). */
export const WORKER_ID = [deployment, commit || '-', os.hostname(), process.pid, crypto.randomBytes(3).toString('hex')].join('|');

export function parseWorker(id) {
  const [dep = '', com = '', host = '', pid = '', nonce = ''] = String(id || '').split('|');
  return { deployment: dep || null, commit: com && com !== '-' ? com : null, host, pid, nonce };
}

/**
 * Why a search stopped, from what the previous process left on it: `status` ('running' when it
 * vanished without handing the search back, 'queued' when it did), `worker`, `paused` (the reason it
 * gave: 'shutdown' or 'crash') and `rssMb` (its last memory reading).
 * Returns { kind, crash, message }; `crash` counts towards MAX_CRASHES (a new version never does).
 */
export function describeInterruption(prev, { me = WORKER_ID, memoryLimitMb = 0 } = {}) {
  if (!prev?.worker) {
    // Started before searches could carry on by themselves.
    return { kind: 'restart', crash: false, message: 'The server restarted while this search was running.' };
  }
  const before = parseWorker(prev.worker);
  const now = parseWorker(me);
  if (before.commit && now.commit && before.commit !== now.commit) {
    return { kind: 'update', crash: false, message: 'The app was updated to a new version while this search was running.' };
  }
  if (before.deployment !== now.deployment) {
    return { kind: 'redeploy', crash: false, message: 'The app was redeployed while this search was running.' };
  }
  if (prev.paused === 'shutdown') {
    return { kind: 'restart', crash: false, message: 'The server was restarted while this search was running.' };
  }
  if (prev.paused === 'crash') {
    return { kind: 'crash', crash: true, message: 'The server hit an error and restarted while this search was running.' };
  }
  const rss = Number(prev.rssMb) || 0;
  if (memoryLimitMb > 0 && rss >= memoryLimitMb * 0.8) {
    return {
      kind: 'memory',
      crash: true,
      message: `The server ran out of memory and restarted while this search was running (it was using ${rss} of ${Math.round(memoryLimitMb)} MB).`,
    };
  }
  return {
    kind: 'sudden',
    crash: true,
    message: `The server stopped suddenly while this search was running (most likely it ran out of memory or crashed${rss ? `; it was using ${rss} MB` : ''}).`,
  };
}
