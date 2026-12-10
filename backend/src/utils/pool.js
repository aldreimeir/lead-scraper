// Small concurrency primitives used by the scraper.

export function sleep(ms, signal) {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener?.('abort', () => { clearTimeout(t); resolve(); }, { once: true });
  });
}

// Limits how many async tasks run at once, globally and per key (e.g. per host).
export class Limiter {
  constructor(max, perKey = Infinity) {
    this.max = max;
    this.perKey = perKey;
    this.active = 0;
    this.keyActive = new Map();
    this.queue = [];
  }

  run(fn, key = null) {
    return new Promise((resolve, reject) => {
      this.queue.push({ fn, key, resolve, reject });
      this.#pump();
    });
  }

  #canRun(key) {
    if (this.active >= this.max) return false;
    if (key != null && (this.keyActive.get(key) || 0) >= this.perKey) return false;
    return true;
  }

  #pump() {
    for (let i = 0; i < this.queue.length && this.active < this.max; i += 1) {
      const item = this.queue[i];
      if (!this.#canRun(item.key)) continue;
      this.queue.splice(i, 1);
      i -= 1;
      this.active += 1;
      if (item.key != null) this.keyActive.set(item.key, (this.keyActive.get(item.key) || 0) + 1);
      Promise.resolve()
        .then(item.fn)
        .then(item.resolve, item.reject)
        .finally(() => {
          this.active -= 1;
          if (item.key != null) {
            const n = (this.keyActive.get(item.key) || 1) - 1;
            if (n <= 0) this.keyActive.delete(item.key); else this.keyActive.set(item.key, n);
          }
          this.#pump();
        });
    }
  }
}

// Run `worker(item)` for items with at most `concurrency` in flight.
export async function mapPool(items, concurrency, worker) {
  const results = new Array(items.length);
  let i = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (i < items.length) {
      const idx = i;
      i += 1;
      // eslint-disable-next-line no-await-in-loop
      results[idx] = await worker(items[idx], idx);
    }
  });
  await Promise.all(runners);
  return results;
}
