// Reads the Sydney part of an Overture Maps release in a short-lived child process with a small
// heap (see readInChild in directory.js), so the download can't take memory from the web server.
// Usage: node directory-worker.js <base url> <release> <bbox json>. Sends back the records.
import { readPlaces } from './sources/overture.js';
import { placeToRecord, mergeRecord, finishRecords } from './places-map.js';

const [base, release, bboxJson] = process.argv.slice(2);
const byDomain = new Map();
let places = 0;

const reply = (msg) => new Promise((resolve) => {
  if (process.send) process.send(msg, () => resolve());
  else { console.log(JSON.stringify({ ...msg, records: msg.records?.length })); resolve(); }
});

try {
  const res = await readPlaces({
    base,
    release,
    bbox: JSON.parse(bboxJson),
    concurrency: 1, // one file at a time keeps memory low; most files are skipped after their footer
    onRows: (rows) => {
      places += rows.length;
      for (const o of rows) {
        const rec = placeToRecord(o);
        if (rec) mergeRecord(byDomain, rec);
      }
    },
  });
  await reply({ ok: true, records: finishRecords(byDomain), places, bytes: res.bytes, maxRssKb: process.resourceUsage().maxRSS });
} catch (err) {
  await reply({ ok: false, error: err.message || String(err) });
}
process.exit(0);
