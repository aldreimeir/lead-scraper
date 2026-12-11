// A tiny stand-in for Overture Maps' public S3 bucket: ListObjectsV2 listings and ranged GETs of the
// made-up places files in test/fixtures (see places-fixture.py).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), '../fixtures');
const RELEASES = ['2026-01-07.0', '2026-02-11.0'];
const LATEST = RELEASES.at(-1);
const FILES = {
  [`release/${LATEST}/theme=places/type=place/part-00000-test.zstd.parquet`]: 'places-0.zstd.parquet',
  [`release/${LATEST}/theme=places/type=place/part-00001-test.zstd.parquet`]: 'places-1.zstd.parquet',
};

export async function startMockS3() {
  const state = { requests: [], rangeRequests: 0 };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    state.requests.push(url.pathname + url.search);
    if (url.pathname === '/' && url.searchParams.get('list-type') === '2') {
      const prefix = url.searchParams.get('prefix') || '';
      let body = '<?xml version="1.0" encoding="UTF-8"?><ListBucketResult>';
      if (url.searchParams.get('delimiter') === '/') {
        for (const r of RELEASES) if (`release/${r}/`.startsWith(prefix)) body += `<CommonPrefixes><Prefix>release/${r}/</Prefix></CommonPrefixes>`;
        body += '<CommonPrefixes><Prefix>release/2025-12-17.0-beta.1/</Prefix></CommonPrefixes>';
      } else {
        for (const [key, file] of Object.entries(FILES)) {
          if (!key.startsWith(prefix)) continue;
          const size = fs.statSync(path.join(fixtures, file)).size;
          body += `<Contents><Key>${key}</Key><LastModified>2026-02-11T00:00:00.000Z</LastModified><Size>${size}</Size></Contents>`;
        }
      }
      body += '</ListBucketResult>';
      res.writeHead(200, { 'Content-Type': 'application/xml' });
      res.end(body);
      return;
    }
    const file = FILES[decodeURIComponent(url.pathname.slice(1))];
    if (!file) { res.writeHead(404); res.end(); return; }
    const buf = fs.readFileSync(path.join(fixtures, file));
    const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
    if (!m) { res.writeHead(200, { 'Content-Length': buf.length }); res.end(buf); return; }
    state.rangeRequests += 1;
    const start = Number(m[1]);
    const end = m[2] ? Math.min(Number(m[2]), buf.length - 1) : buf.length - 1;
    res.writeHead(206, { 'Content-Range': `bytes ${start}-${end}/${buf.length}`, 'Content-Length': end - start + 1 });
    res.end(buf.subarray(start, end + 1));
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    latest: LATEST,
    state,
    close: () => new Promise((resolve) => { server.close(resolve); }),
  };
}
