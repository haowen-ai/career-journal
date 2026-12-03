// User 2026-12-03: every submitted application has a fit level. Fit was produced only when the review judged a lead,
// so an application submitted by hand, found by mail or imported before the scan saw its posting never got one
// (its posting settles as already_submitted and is never judged). This pass judges fit for exactly those rows with the
// nightly's primary judge, prompt and decide(); it writes fit and fit_note only and never changes status or skip.
// Text, first available: the newest readable snapshot of the application's postings, the description a job-board
// sighting stored, a live fetch of its official page, or (page gone) its company and title, said so in the note.
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { validateSnapshot } from './fetch.mjs';
import { buildJudgeRequest } from './prompt.mjs';
import { segmentSections } from './clauses.mjs';
import { decide } from './decide.mjs';

export const FIT_SUBMITTED_STATUSES = Object.freeze(['applied', 'assessment', 'interview', 'offer', 'accepted', 'declined', 'rejected']);
export const TITLE_ONLY_NOTE = 'Judged from the title only: the official posting is no longer online.';
const LEVELS = new Set(['high', 'medium', 'low']);

export function unratedSubmitted(db) {
  return db.prepare(`SELECT * FROM applications WHERE status IN (${FIT_SUBMITTED_STATUSES.map(() => '?').join(',')})
    AND COALESCE(TRIM(fit),'') = '' ORDER BY created_at, id`).all(...FIT_SUBMITTED_STATUSES);
}

// The application's postings: the ones bound to it and every posting merged into them.
function postingsOf(db, applicationId) {
  return db.prepare(`WITH RECURSIVE members(id) AS (SELECT id FROM postings WHERE application_id=?
    UNION SELECT p.id FROM postings p JOIN members m ON p.merged_into=m.id) SELECT p.* FROM postings p JOIN members m ON m.id=p.id`).all(applicationId);
}

const withScheme = (url) => (url && !/^https?:/.test(url) ? `https://${url}` : url);

async function textFor(db, app, fetcher) {
  const postings = postingsOf(db, app.id);
  const ids = postings.map((posting) => posting.id);
  if (ids.length) {
    const snapshot = db.prepare(`SELECT text FROM snapshots WHERE posting_id IN (${ids.map(() => '?').join(',')}) AND identity_ok=1
      AND text IS NOT NULL ORDER BY fetched_at DESC, rowid DESC LIMIT 1`).get(...ids);
    if (snapshot?.text) return { source: 'snapshot', text: snapshot.text };
    // A job-board API sighting (Greenhouse content=true, Lever, Ashby) keeps the description the scan read.
    const described = db.prepare(`SELECT json_extract(fields_json,'$.description') description FROM observations
      WHERE posting_id IN (${ids.map(() => '?').join(',')}) AND LENGTH(COALESCE(json_extract(fields_json,'$.description'),'')) >= 500
      ORDER BY observed_at DESC LIMIT 1`).get(...ids);
    if (described?.description) return { source: 'observation', text: `${app.role}\n${described.description}` };
  }
  const urls = [...new Set([app.job_url, ...postings.map((posting) => posting.canonical_url)].filter(Boolean).map(withScheme))];
  for (const url of fetcher ? urls : []) {
    let result;
    try { result = await fetcher.fetch({ postingId: postings[0]?.id ?? app.id, url, known: { company: app.company, title: app.role, requisition: null } }); }
    catch (error) { result = { ok: false, error: error.message }; }
    if (result?.ok && validateSnapshot({ company: app.company, title: app.role, url }, result).identityOk && String(result.text ?? '').trim()) {
      return { source: 'fetch', text: result.text, url };
    }
  }
  return { source: 'title', text: `Company: ${app.company}\nJob title: ${app.role}\n(The official posting is no longer online; only the company and title are known.)` };
}

// Returns { scanned, judged, rated, failed, items: [{ id, company, role, source, fit?, error? }] }. Dry run judges nothing.
export async function fitBackfill({ db, inputs, adapter, fetcher, apply = false, now = new Date().toISOString(), limit = Infinity, concurrency = 1 }) {
  const rows = unratedSubmitted(db).slice(0, limit);
  const report = { scanned: rows.length, judged: 0, rated: 0, failed: 0, items: [] };
  const work = apply ? await mkdtemp(path.join(os.tmpdir(), 'cj-fit-backfill-')) : null;
  try {
    const one = async (app) => {
      const { source, text } = await textFor(db, app, fetcher);
      const item = { id: app.id, company: app.company, role: app.role, source };
      report.items.push(item);
      if (!apply) return;
      report.judged += 1;
      const snapshot = { text, title: app.role };
      let result;
      try {
        const request = await buildJudgeRequest({ posting: { id: app.id, company: app.company, title: app.role, firstSeen: app.created_at },
          snapshot, sections: segmentSections(text), inputs, adapter, tier: 'primary' });
        const attemptId = randomUUID();
        result = await adapter.judge(request, { attemptId, outputPath: path.join(work, `${attemptId}.json`) });
      } catch (error) { result = { status: 'error', error: error.message }; }
      if (result?.status !== 'ok') { report.failed += 1; item.error = result?.error ?? result?.status ?? 'judge_failed'; return; }
      const { fit } = decide({ snapshotText: text, judgment: result.output, facts: inputs.facts, policy: inputs.policy, tier: 'primary',
        firstSeen: app.created_at, jobType: inputs.profile?.search?.jobType });
      if (!LEVELS.has(fit?.level)) { report.failed += 1; item.error = 'no_fit_level'; return; }
      const note = [source === 'title' ? TITLE_ONLY_NOTE : null, fit.note || null].filter(Boolean).join(' ');
      // updated_at is left alone: it orders dashboard activity, and rating an old application is not activity.
      const changed = db.prepare(`UPDATE applications SET fit=?, fit_note=? WHERE id=? AND COALESCE(TRIM(fit),'')=''`)
        .run(fit.level, note || null, app.id).changes;
      if (changed) { report.rated += 1; item.fit = fit.level; }
    };
    let next = 0;
    const workers = Array.from({ length: Math.max(1, Math.min(concurrency, rows.length)) }, async () => {
      while (next < rows.length) await one(rows[next++]);
    });
    await Promise.all(workers);
  } finally { if (work) await rm(work, { recursive: true, force: true }); }
  report.remaining = unratedSubmitted(db).length;
  return report;
}
