// User 2026-12-03: 「绝对不可以有任何未评价的」 — every submitted application gets a fit level.
import test from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, fakeJudge, T0 } from '../../test-utils/funnel-v3.mjs';
import { judgment, reviewInputs } from '../../test-utils/funnel-v3-fixtures.mjs';
import { fitBackfill, unratedSubmitted, TITLE_ONLY_NOTE } from '../../src/review/fit-backfill.mjs';

const POSTING_TEXT = 'Data Science Intern, Summer 2027. Responsibilities: build forecasting models. Qualifications: currently pursuing a master\'s degree.';
function seed() {
  const db = freshDb();
  const app = db.prepare(`INSERT INTO applications (id,company,role,status,applied_at,job_url,fit,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?)`);
  app.run('snap', 'Example Corp', 'Data Science Intern', 'applied', T0, null, null, T0, T0);
  app.run('live', 'Example Corp', 'Analytics Intern 12345', 'rejected', T0, 'https://job-boards.greenhouse.io/examplecorp/jobs/12345', '', T0, T0);
  app.run('gone', 'Example Corp', 'Strategy Intern', 'interview', T0, 'https://job-boards.greenhouse.io/examplecorp/jobs/99999', null, T0, T0);
  app.run('rated', 'Example Corp', 'Rated Intern', 'applied', T0, null, 'high', T0, T0);
  app.run('lead', 'Example Corp', 'Lead Intern', 'lead', null, null, null, T0, T0);
  app.run('withdrawn', 'Example Corp', 'Withdrawn Intern', 'withdrawn', T0, null, null, T0, T0);
  db.prepare(`INSERT INTO postings (id,company,title,canonical_url,first_seen,last_seen,listed,availability,application_id,created_at,updated_at)
    VALUES ('p-snap','Example Corp','Data Science Intern','job-boards.greenhouse.io/examplecorp/jobs/777',?,?,1,'open','snap',?,?)`).run(T0, T0, T0, T0);
  db.prepare(`INSERT INTO snapshots (id,posting_id,content_hash,fetched_at,final_url,http_status,method,identity_ok,fields_json,sections_json,text)
    VALUES ('s1','p-snap','h',?,'https://job-boards.greenhouse.io/examplecorp/jobs/777',200,'html',1,'{}','[]',?)`).run(T0, POSTING_TEXT);
  app.run('seen', 'Example Corp', 'Pricing Analyst Intern', 'applied', T0, null, null, T0, T0);
  db.prepare(`INSERT INTO postings (id,company,title,canonical_url,first_seen,last_seen,listed,availability,application_id,created_at,updated_at)
    VALUES ('p-seen','Example Corp','Pricing Analyst Intern','job-boards.greenhouse.io/examplecorp/jobs/555',?,?,0,'unavailable','seen',?,?)`).run(T0, T0, T0, T0);
  db.prepare(`INSERT INTO observations (id,posting_id,source,partition,first_run_id,observed_at,fields_json,content_hash)
    VALUES ('o1','p-seen','careerops','careerops:examplecorp','run-1',?,?,'c1')`).run(T0, JSON.stringify({ description: POSTING_TEXT.repeat(5) }));
  return db;
}
const fetcher = (calls = []) => ({ async fetch(request) {
  calls.push(request.url);
  if (request.url.endsWith('/12345')) return { ok: true, httpStatus: 200, finalUrl: request.url, title: 'Analytics Intern 12345', text: POSTING_TEXT };
  return { ok: false, httpStatus: 404, error: 'not_found' };
} });
const levelAnswer = (level) => () => ({ output: judgment({ fit: { level, strengths: ['forecasting'], gaps: [] } }) });

test('selects only submitted applications without a fit level', () => {
  assert.deepEqual(unratedSubmitted(seed()).map((row) => row.id).sort(), ['gone', 'live', 'seen', 'snap']);
});

test('dry run lists the text source of each and writes nothing', async () => {
  const db = seed();
  const adapter = fakeJudge({ answers: levelAnswer('high') });
  const report = await fitBackfill({ db, inputs: reviewInputs(), adapter, fetcher: fetcher(), now: T0 });
  assert.deepEqual(Object.fromEntries(report.items.map((item) => [item.id, item.source])), { snap: 'snapshot', live: 'fetch', gone: 'title', seen: 'observation' });
  assert.equal(adapter.calls.length, 0);
  assert.equal(report.remaining, 4);
});

test('apply rates every one, marks title-only judgments and keeps status untouched', async () => {
  const db = seed();
  const before = db.prepare('SELECT id,status,skip_reason,updated_at FROM applications ORDER BY id').all();
  const report = await fitBackfill({ db, inputs: reviewInputs(), adapter: fakeJudge({ answers: levelAnswer('medium') }), fetcher: fetcher(), apply: true, now: T0 });
  assert.deepEqual([report.rated, report.failed, report.remaining], [4, 0, 0]);
  for (const id of ['snap', 'live', 'gone', 'seen']) assert.equal(db.prepare('SELECT fit FROM applications WHERE id=?').get(id).fit, 'medium');
  assert.match(db.prepare('SELECT fit_note FROM applications WHERE id=?').get('gone').fit_note, new RegExp(`^${TITLE_ONLY_NOTE.replace(/[.:]/g, '\\$&')}`));
  assert.doesNotMatch(db.prepare('SELECT fit_note FROM applications WHERE id=?').get('snap').fit_note ?? '', /title only/);
  assert.equal(db.prepare('SELECT fit FROM applications WHERE id=?').get('rated').fit, 'high', 'a rated application is not re-judged');
  assert.deepEqual(db.prepare('SELECT id,status,skip_reason,updated_at FROM applications ORDER BY id').all(), before, 'status, skip and updated_at are untouched');
});

test('a judge failure leaves the application unrated and is reported', async () => {
  const db = seed();
  const adapter = fakeJudge({ answers: (request) => (request.postingId === 'live' ? { status: 'error', error: 'boom' } : levelAnswer('low')()) });
  const report = await fitBackfill({ db, inputs: reviewInputs(), adapter, fetcher: fetcher(), apply: true, now: T0 });
  assert.deepEqual([report.rated, report.failed, report.remaining], [3, 1, 1]);
  assert.equal(report.items.find((item) => item.id === 'live').error, 'boom');
});
