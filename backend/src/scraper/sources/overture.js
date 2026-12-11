// Overture Maps places (https://overturemaps.org): an open map of businesses and venues, published
// monthly as GeoParquet in a public S3 bucket. Only the parts of the files that cover Greater Sydney
// are downloaded (about 60 MB of a 13 GB release), with HTTP range requests.
// Data © Overture Maps Foundation and its contributors (CDLA-Permissive-2.0, Apache-2.0, CC0).
import { parquetMetadataAsync, parquetReadObjects, parquetSchema } from 'hyparquet';
import { compressors } from 'hyparquet-compressors';
import { sleep } from '../../utils/pool.js';

const RELEASE_RE = /^\d{4}-\d{2}-\d{2}\.\d+$/;
const WANTED_COLUMNS = [
  'id', 'names', 'websites', 'basic_category', 'taxonomy', 'categories', 'addresses', 'bbox', 'operating_status',
  'confidence', 'brand',
];
// A release covers the world; never download more than this while looking for Sydney.
const MAX_BYTES = 400 * 1024 * 1024;

const decodeXml = (s) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'");

/** Parses one page of an S3 ListObjectsV2 response. */
export function parseListing(xml) {
  const files = [];
  for (const m of String(xml).matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
    const key = /<Key>([^<]+)<\/Key>/.exec(m[1])?.[1];
    const size = Number(/<Size>(\d+)<\/Size>/.exec(m[1])?.[1]);
    if (key) files.push({ key: decodeXml(key), size });
  }
  const prefixes = [...String(xml).matchAll(/<CommonPrefixes>\s*<Prefix>([^<]+)<\/Prefix>\s*<\/CommonPrefixes>/g)].map((m) => decodeXml(m[1]));
  const next = /<NextContinuationToken>([^<]+)<\/NextContinuationToken>/.exec(xml)?.[1];
  return { files, prefixes, next: next ? decodeXml(next) : null };
}

async function getText(url, signal) {
  let lastError;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const timeout = AbortSignal.timeout(30000);
      // eslint-disable-next-line no-await-in-loop
      const res = await fetch(url, { signal: signal ? AbortSignal.any([timeout, signal]) : timeout });
      if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
      // eslint-disable-next-line no-await-in-loop
      return await res.text();
    } catch (err) {
      lastError = err;
      if (signal?.aborted) throw err;
      // eslint-disable-next-line no-await-in-loop
      await sleep(800 * (attempt + 1), signal);
    }
  }
  throw lastError;
}

async function listAll(base, prefix, { delimiter = false, signal } = {}) {
  const files = [];
  const prefixes = [];
  let token = null;
  for (let page = 0; page < 50; page += 1) {
    const qs = new URLSearchParams({ 'list-type': '2', prefix });
    if (delimiter) qs.set('delimiter', '/');
    if (token) qs.set('continuation-token', token);
    // eslint-disable-next-line no-await-in-loop
    const res = parseListing(await getText(`${base}/?${qs}`, signal));
    files.push(...res.files);
    prefixes.push(...res.prefixes);
    token = res.next;
    if (!token) break;
  }
  return { files, prefixes };
}

/** Newest published release, e.g. "2026-11-18.0". */
export async function latestRelease(base, { signal } = {}) {
  const { prefixes } = await listAll(base, 'release/', { delimiter: true, signal });
  const releases = prefixes.map((p) => p.split('/')[1]).filter((r) => RELEASE_RE.test(r)).sort();
  if (!releases.length) throw new Error('no Overture releases listed');
  return releases.at(-1);
}

export async function placeFiles(base, release, { signal } = {}) {
  const { files } = await listAll(base, `release/${release}/theme=places/type=place/`, { signal });
  return files.filter((f) => /\.parquet$/.test(f.key) && f.size > 0);
}

/** A hyparquet AsyncBuffer over HTTP range requests, with timeouts, retries and a byte counter. */
export function rangeBuffer(url, byteLength, { signal, counter = { bytes: 0 }, timeoutMs = 90000 } = {}) {
  return {
    byteLength,
    async slice(start, end = byteLength) {
      if (end <= start) return new ArrayBuffer(0);
      if (counter.bytes + (end - start) > MAX_BYTES) throw new Error('download limit reached');
      let lastError;
      for (let attempt = 0; attempt < 4; attempt += 1) {
        if (signal?.aborted) throw new Error('aborted');
        try {
          const timeout = AbortSignal.timeout(timeoutMs);
          // eslint-disable-next-line no-await-in-loop
          const res = await fetch(url, {
            headers: { Range: `bytes=${start}-${end - 1}` },
            signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
          });
          if (res.status !== 206) {
            // 200 would be the whole (very large) file: never read it.
            res.body?.cancel().catch(() => {});
            throw new Error(`HTTP ${res.status} for a range request`);
          }
          // eslint-disable-next-line no-await-in-loop
          const buf = await res.arrayBuffer();
          if (buf.byteLength !== end - start) throw new Error('short read');
          counter.bytes += buf.byteLength;
          return buf;
        } catch (err) {
          lastError = err;
          if (signal?.aborted) break;
          // eslint-disable-next-line no-await-in-loop
          await sleep(600 * 2 ** attempt, signal);
        }
      }
      throw lastError || new Error('aborted');
    },
  };
}

function columnIndex(rowGroup, path) {
  return rowGroup.columns.findIndex((c) => (c.meta_data?.path_in_schema || []).join('.') === path);
}

/** Row ranges of the row groups whose bounding-box statistics overlap `bbox`. */
export function rowGroupsInBbox(metadata, bbox) {
  const groups = [];
  let start = 0;
  for (const rg of metadata.row_groups) {
    const n = Number(rg.num_rows);
    const stat = (path, kind) => {
      const i = columnIndex(rg, path);
      const s = i >= 0 ? rg.columns[i].meta_data?.statistics : null;
      const v = s?.[`${kind}_value`] ?? s?.[kind];
      return typeof v === 'number' ? v : (v == null ? null : Number(v));
    };
    const xmin = stat('bbox.xmin', 'min');
    const xmax = stat('bbox.xmax', 'max');
    const ymin = stat('bbox.ymin', 'min');
    const ymax = stat('bbox.ymax', 'max');
    if ([xmin, xmax, ymin, ymax].some((v) => v == null || Number.isNaN(v))) {
      throw new Error('this release has no location statistics to find Sydney with');
    }
    if (xmax >= bbox.west && xmin <= bbox.east && ymax >= bbox.south && ymin <= bbox.north && n > 0) {
      groups.push({ rowStart: start, rowEnd: start + n });
    }
    start += n;
  }
  return groups;
}

const inBox = (o, b) => {
  const x = o.bbox?.xmin;
  const y = o.bbox?.ymin;
  return Number.isFinite(x) && Number.isFinite(y) && x >= b.west && x <= b.east && y >= b.south && y <= b.north;
};

/**
 * Streams every place inside `bbox` from one release to `onRows(rows)`, a row group at a time.
 * Returns { release, files, rows, bytes }.
 */
export async function readPlaces({ base, release, bbox, signal, onRows, onProgress, concurrency = 4 }) {
  const files = await placeFiles(base, release, { signal });
  if (!files.length) throw new Error(`release ${release} has no places files`);
  const counter = { bytes: 0 };
  let rows = 0;
  let filesDone = 0;
  const queue = [...files];

  const worker = async () => {
    while (queue.length) {
      if (signal?.aborted) throw new Error('aborted');
      const f = queue.shift();
      const file = rangeBuffer(`${base}/${f.key.split('/').map(encodeURIComponent).join('/')}`, f.size, { signal, counter });
      // eslint-disable-next-line no-await-in-loop
      const metadata = await parquetMetadataAsync(file);
      const present = new Set((parquetSchema(metadata).children || []).map((c) => c.element.name));
      const columns = WANTED_COLUMNS.filter((c) => present.has(c));
      if (!present.has('websites') || !present.has('bbox')) throw new Error('unexpected Overture places schema');
      for (const g of rowGroupsInBbox(metadata, bbox)) {
        // eslint-disable-next-line no-await-in-loop
        const objs = await parquetReadObjects({ file, metadata, compressors, columns, rowStart: g.rowStart, rowEnd: g.rowEnd });
        const inside = objs.filter((o) => inBox(o, bbox));
        rows += inside.length;
        onRows(inside);
      }
      filesDone += 1;
      onProgress?.({ filesDone, files: files.length, rows, bytes: counter.bytes });
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, files.length) }, worker));
  return { release, files: files.length, rows, bytes: counter.bytes };
}
