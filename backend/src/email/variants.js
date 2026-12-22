// A/B variants of a cadence email step (step_variants). The sender splits people evenly between the
// variants switched on, counting from when the newest of them was switched on, so a variant added
// later isn't sent to everyone until it catches up. In careful mode (reputation.js) only variants
// with the lead's own personal line, and no files, go out. Each variant carries its own files.
import { query } from '../db.js';

export const VARIANT_LABELS = ['A', 'B', 'C', 'D'];
const PERSONAL_LINE_RE = /\{\{\s*personal_line\b/i;

export const usesPersonalLine = (v) => PERSONAL_LINE_RE.test(`${v.subject || ''}\n${v.body_text || ''}`);

/** The variants of a step that are switched on, A first. */
export async function liveVariants(stepId, db = { query }) {
  const { rows } = await db.query(
    `SELECT id, label, subject, body_text, attachment_ids, started_at FROM step_variants
     WHERE step_id = $1 AND active AND removed_at IS NULL ORDER BY label, id`,
    [stepId],
  );
  return rows;
}

/** The variant the next person gets: the one sent least since the newest was switched on (ties at random). */
export async function chooseVariant(step, { careful = false, rand = Math.random } = {}) {
  const variants = await liveVariants(step.id);
  if (!variants.length) return null;
  let pool = variants;
  if (careful) {
    const personal = variants.filter(usesPersonalLine);
    const plain = personal.filter((v) => !v.attachment_ids?.length);
    if (plain.length) pool = plain;
    else if (personal.length) pool = personal;
  }
  if (pool.length === 1) return pool[0];
  const since = new Date(Math.max(...pool.map((v) => new Date(v.started_at).getTime())));
  const { rows } = await query(
    `SELECT variant_id, COUNT(*)::int AS n FROM messages
     WHERE direction = 'out' AND variant_id = ANY($1) AND created_at >= $2 GROUP BY 1`,
    [pool.map((v) => v.id), since],
  );
  const sent = new Map(rows.map((r) => [r.variant_id, r.n]));
  const least = Math.min(...pool.map((v) => sent.get(v.id) || 0));
  const tied = pool.filter((v) => (sent.get(v.id) || 0) === least);
  return tied[Math.floor(rand() * tied.length)] || tied[0];
}

/**
 * The step as this person gets it: the variant's words. The first email and a later email that
 * starts a new thread have their own subject; one that replies in the thread is "Re: …".
 */
export function stepWithVariant(step, variant) {
  if (!variant) return step;
  const ownSubject = step.step_order === 1 || step.new_thread;
  return {
    ...step, subject: ownSubject ? variant.subject : '', body_text: variant.body_text, body_html: '', builder: null,
    attachment_ids: variant.attachment_ids || [],
  };
}
