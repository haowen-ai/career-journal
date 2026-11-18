// Plan 2026-11-18, first batch items 1-4: one final state per list, quarantine that stays open until it is
// recovered, a night verdict that is a conjunction of its checks, due-only breaches, per-item stale leases.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { freshDb, insertPosting, insertReview, fakeJudge, fakeFetcher, T0, at } from '../../test-utils/funnel-v3.mjs';
import { record, SCREENING_POLICY, REVIEW_POLICY, SNAPSHOTS, JUDGMENTS, page, snapshotTitle, reviewInputs } from '../../test-utils/funnel-v3-fixtures.mjs';
import { runScan } from '../../src/scan/run.mjs';
import { failedLists, attachBrowserList, markListUnreadable } from '../../src/scan/browser-list.mjs';
import { watermarksOf, baselinedLists } from '../../src/funnel/seen.mjs';
import { listCoverage, nightVerdict, alertSeverity, nightsSince, sameQuery } from '../../src/funnel/coverage.mjs';
import { searchMeta } from '../../src/integrations/careerops-scan-bridge.mjs';
import { openQuarantine } from '../../src/funnel/quarantine.mjs';
import { finalizeDailyReceipt, refreshDailyCoverage } from '../../src/review/receipt.mjs';
import { runReview } from '../../src/review/worker.mjs';
import { aliasesFor } from '../../src/funnel/identity.mjs';
import { StaleLeaseError, assertFence } from '../../src/review/lease.mjs';
import { renderReplay, replay, selectNights } from '../../scripts/replay-night-health.mjs';

const PROFILE = { search: { jobType: 'internship', countries: ['US'], exclusions: [] },
  sources: { atsBoards: [], careerOps: true, simplify: { enabled: false, url: null }, expected: ['careerops'] } };
const LIST = 'ashby:Acme';
const url = (id) => `https://jobs.ashbyhq.com/acme/${id}`;
const good = (id, partition = LIST) => record({ source: 'careerops', sourceId: id, listingId: id, partition, company: 'Acme', title: `Data Science Intern ${id}`, url: url(id) });
const blank = (id, partition = LIST) => ({ ...good(id, partition), title: '' });
const dailyScan = (day) => `daily-2026-11-${String(10 + day).padStart(2, '0')}-2100:scan`;

function scan(db, day, parts, { runId = dailyScan(day), inventory } = {}) {
  const sources = parts.map(({ partition, records = [], ...rest }) => ({ source: 'careerops', partition, status: 'ok', count: records.length, rawCount: records.length, truncated: false, collection: 'complete', ...rest }));
  const batches = parts.filter((part) => part.records?.length).map(({ partition, records }) => ({ source: 'careerops', partition, rawCount: records.length, records }));
  return runScan({ db, profile: PROFILE, runId, now: at(day), policy: SCREENING_POLICY, incremental: { enabled: true },
    collect: async () => ({ sources, batches, careerOpsPartitions: inventory ?? parts.map((part) => part.partition) }) });
}
const item = (summary, partition) => summary.sources.find((source) => source.partition === partition);
const coverageOf = (db, scanRunId, partition) => listCoverage(db, { scanRunId, now: at(30) }).lists.find((list) => list.partition === partition);

function daily(db, day, stages, runId = dailyScan(day).replace(':scan', '')) {
  const receipt = { schema: 1, kind: 'daily', run_id: runId, run_date: runId.slice(6, 16), status: 'partial', stages };
  db.prepare(`INSERT INTO runs (run_id,kind,owner,started_at,heartbeat_at,finished_at,status,receipt_json) VALUES (?,'daily','t',?,?,?,'partial',?)`)
    .run(runId, at(day), at(day), at(day), JSON.stringify(receipt));
  return runId;
}
const cleanStages = (day, review = {}) => [
  { name: 'scan', status: 'ok', runId: dailyScan(day), receipt: {} },
  { name: 'review', status: 'ok', receipt: { kind: 'review', status: 'ok', stop_reason: null, breaches: [], breach_rule: 'due_only', system_failures: [], ...review } },
  { name: 'mail', status: 'ok' }, { name: 'report', status: 'ok' }, { name: 'prune', status: 'ok' }];
const codes = (verdict) => verdict.failures.map((entry) => entry.code);

test('alert severity: warnings stay warnings until their third night, unknown alerts fail', () => {
  assert.equal(alertSeverity('quarantined'), 'warn');
  assert.equal(alertSeverity('quarantined', { nights: 3 }), 'fail');
  assert.equal(alertSeverity('drop', { nights: 2 }), 'warn');
  assert.equal(alertSeverity('drop', { nights: 3 }), 'fail');
  assert.equal(alertSeverity('browser_planned'), 'info');
  for (const alert of ['error', 'incomplete', 'missing', 'partial', 'something_new']) assert.equal(alertSeverity(alert), 'fail', alert);
  assert.equal(nightsSince(at(0), at(2)), 3);
});

test('a quarantined row warns but neither fails the scan nor counts the list as fully classified', async () => {
  const db = freshDb();
  const summary = await scan(db, 0, [{ partition: LIST, records: [good('a'), blank('b')] }]);
  const list = item(summary, LIST);
  assert.deepEqual([list.status, list.alert, list.severity], ['partial', 'quarantined', 'warn']);
  assert.equal(summary.status, 'ok');
  assert.deepEqual(summary.alerts.map((alert) => [alert.alert, alert.severity]), [['quarantined', 'warn']]);
  assert.equal(db.prepare('SELECT rules_hash FROM seen_baselines WHERE partition=?').get(LIST).rules_hash, null, 'no full-read mark');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM list_watermarks').get().n, 0, 'no watermark');
  assert.deepEqual(failedLists(db, { now: at(1) }).lists, [], 'a read list is not sent to the browser');
  assert.equal(coverageOf(db, dailyScan(0), LIST).state, 'complete');
});

test('a list with an open quarantined row offers no watermark, even after a clean-looking early-stopped read', async () => {
  const db = freshDb();
  await scan(db, 0, [{ partition: LIST, records: [good('a')] }]);
  assert.ok(watermarksOf(db, 'careerops', baselinedLists(db))?.[LIST]);
  await scan(db, 1, [{ partition: LIST, records: [good('a'), blank('b')] }]);
  assert.equal(openQuarantine(db, 'careerops', LIST).length, 1);
  assert.equal(watermarksOf(db, 'careerops', baselinedLists(db))?.[LIST], undefined);
  const before = db.prepare('SELECT completed_at FROM list_watermarks WHERE partition=?').get(LIST).completed_at;
  const stopped = await scan(db, 2, [{ partition: LIST, records: [good('a')], collection: 'early_stopped', collectionMode: 'early_stopped' }]);
  assert.equal(item(stopped, LIST).alert, 'quarantined', 'an early stop proves nothing about the open row');
  assert.equal(db.prepare('SELECT completed_at FROM list_watermarks WHERE partition=?').get(LIST).completed_at, before);
  assert.equal(openQuarantine(db, 'careerops', LIST).length, 1);
});

test('an open row closes when it comes back valid or when a complete read no longer lists it', async () => {
  const db = freshDb();
  await scan(db, 0, [{ partition: LIST, records: [blank('b'), blank('c')] }]);
  const summary = await scan(db, 1, [{ partition: LIST, records: [good('b')] }]);
  assert.deepEqual(openQuarantine(db, 'careerops', LIST), []);
  const rows = db.prepare('SELECT row_key,resolution FROM quarantined_listings ORDER BY row_key').all().map((row) => [row.row_key, row.resolution]);
  assert.deepEqual(rows, [['b', 'recovered'], ['c', 'gone']]);
  assert.deepEqual([item(summary, LIST).status, item(summary, LIST).alert], ['ok', null]);
  assert.ok(db.prepare('SELECT 1 FROM list_watermarks WHERE partition=?').get(LIST), 'the watermark moves again');
});

test('a row still quarantined on the third night is a problem', async () => {
  const db = freshDb();
  let summary;
  for (const day of [0, 1, 2]) summary = await scan(db, day, [{ partition: LIST, records: [good('a'), blank('b')] }]);
  const list = item(summary, LIST);
  assert.deepEqual([list.alert, list.severity, list.quarantineNights], ['quarantined', 'fail', 3]);
  assert.equal(summary.status, 'partial');
  const id = daily(db, 2, cleanStages(2));
  assert.ok(codes(nightVerdict(db, { dailyRunId: id, now: at(2) })).includes('quarantine_unrecovered'));
});

test('a truncated list alerts incomplete; a planned browser list is informational and waits for its read', async () => {
  const db = freshDb();
  const summary = await scan(db, 0, [
    { partition: 'workday:Big', records: [good('w', 'workday:Big')], status: 'partial', truncated: true },
    { partition: 'browser-only:Wall', status: 'error', detail: 'blocks scripted requests' },
    { partition: 'avature:Planned', status: 'error', plannedBrowserRead: true, detail: 'planned' }]);
  assert.deepEqual([item(summary, 'workday:Big').alert, item(summary, 'workday:Big').severity], ['incomplete', 'fail']);
  for (const name of ['browser-only:Wall', 'avature:Planned']) assert.deepEqual([item(summary, name).alert, item(summary, name).severity], ['browser_planned', 'info'], name);
  assert.equal(summary.status, 'partial', 'the truncated list alone makes it partial');
  const planned = await scan(freshDb(), 0, [{ partition: 'browser-only:Wall', status: 'error' }, { partition: LIST, records: [good('a')] }]);
  assert.equal(planned.status, 'ok');
});

test('each list ends in exactly one state; a zero-row browser read counts as read', async () => {
  const db = freshDb();
  const run = dailyScan(0);
  await scan(db, 0, [
    { partition: LIST, records: [good('a')] },
    { partition: 'workday:Read', records: [good('r', 'workday:Read')], status: 'partial', truncated: true },
    { partition: 'taleo:Down', status: 'error', detail: 'fetch failed' },
    { partition: 'avature:Waiting', status: 'error', detail: 'aborted' }]);
  attachBrowserList(db, { partition: 'workday:Read', rows: [], now: at(0.5), policy: SCREENING_POLICY, profile: PROFILE });
  markListUnreadable(db, { partition: 'taleo:Down', reason: 'maintenance page https://x.example', now: at(0.5) });
  const states = Object.fromEntries(listCoverage(db, { scanRunId: run, now: at(1) }).lists.map((list) => [list.partition, list.state]));
  assert.deepEqual(states, { [LIST]: 'complete', 'workday:Read': 'browser_read', 'taleo:Down': 'external_down', 'avature:Waiting': 'browser_pending' });
  const id = daily(db, 0, cleanStages(0));
  const finished = nightVerdict(db, { dailyRunId: id, now: at(1) });
  assert.equal(finished.verdict, 'unhealthy');
  assert.deepEqual(codes(finished), ['lists_unread']);
  assert.ok(finished.externals.some((entry) => entry.code === 'list_external' && entry.text.includes('taleo:Down')));
  const active = nightVerdict(db, { dailyRunId: id, now: at(1), reviewActive: true });
  assert.equal(active.verdict, 'in_progress');
  assert.deepEqual(codes(active), []);
});

test('a site down in the browser is external for two nights and a failure on the third', async () => {
  const db = freshDb();
  let verdict;
  for (const day of [0, 1, 2]) {
    await scan(db, day, [{ partition: LIST, records: [good('a')] }, { partition: 'taleo:Down', status: 'error' }]);
    markListUnreadable(db, { partition: 'taleo:Down', reason: 'maintenance', now: at(day + 0.2) });
    verdict = nightVerdict(db, { dailyRunId: daily(db, day, cleanStages(day)), now: at(day + 0.3) });
    if (day < 2) assert.equal(verdict.verdict, 'healthy', `night ${day}`);
  }
  assert.deepEqual(codes(verdict), ['external_too_long']);
});

test('many lists unreadable at once is an outage, not a set of external items', async () => {
  const db = freshDb();
  const names = Array.from({ length: 6 }, (_, index) => `workday:T${index}`);
  await scan(db, 0, names.map((partition) => ({ partition, status: 'error' })).concat({ partition: LIST, records: [good('a')] }));
  for (const partition of names) markListUnreadable(db, { partition, reason: 'error page', now: at(0.2) });
  assert.deepEqual(codes(nightVerdict(db, { dailyRunId: daily(db, 0, cleanStages(0)), now: at(1), maxExternalDown: 5 })), ['external_mass']);
});

test('the verdict is a conjunction: an external stop reason excuses only itself', async () => {
  const db = freshDb();
  await scan(db, 0, [{ partition: LIST, records: [good('a')] }]);
  const stages = cleanStages(0, { status: 'partial', stop_reason: 'jev_unavailable' });
  stages[2] = { name: 'mail', status: 'unknown' };
  const verdict = nightVerdict(db, { dailyRunId: daily(db, 0, stages), now: at(1), externalStops: ['jev_unavailable'] });
  assert.deepEqual(codes(verdict), ['stage_mail']);
  assert.ok(verdict.externals.some((entry) => entry.code === 'review_stop'));
});

test('an internal adapter failure, a failed stage and an unrecovered whole-step failure are unhealthy', async () => {
  const db = freshDb();
  await scan(db, 0, [{ partition: LIST, records: [good('a')] }]);
  assert.deepEqual(codes(nightVerdict(db, { dailyRunId: daily(db, 0, cleanStages(0, { status: 'partial', stop_reason: 'adapter_failure' })), now: at(1), externalStops: ['jev_unavailable'] })), ['review_stop']);
  await scan(db, 1, [{ partition: 'all', status: 'error', detail: 'CareerOps output exceeds byte limit' }, { partition: LIST, records: [good('a')] }], { inventory: [LIST] });
  assert.ok(codes(nightVerdict(db, { dailyRunId: daily(db, 1, cleanStages(1)), now: at(2) })).includes('lists_failed'));
  const stages = cleanStages(2); stages[0] = { name: 'scan', status: 'failed', runId: 'gone' };
  assert.ok(codes(nightVerdict(db, { dailyRunId: daily(db, 2, stages), now: at(3) })).includes('stage_scan'));
});

test('breaches: new receipts fail; a review-stage failure list fails; an old receipt only warns unless it names a system failure', async () => {
  const db = freshDb();
  await scan(db, 0, [{ partition: LIST, records: [good('a')] }]);
  const fresh = nightVerdict(db, { dailyRunId: daily(db, 0, cleanStages(0, { status: 'partial', breaches: [{ postingId: 'p', code: 'x' }] }), 'daily-2026-11-10-2100'), now: at(1) });
  assert.deepEqual(codes(fresh), ['review_breach']);
  const failed = nightVerdict(db, { dailyRunId: daily(db, 0, cleanStages(0, { status: 'partial', system_failures: [{ postingId: 'p', code: 'system_failure', state: 'held' }] }), 'daily-2026-11-10-2101'), now: at(1) });
  assert.deepEqual(codes(failed), ['review_system_failure']);
  const legacy = cleanStages(0, { status: 'partial', breaches: [{ postingId: 'p', code: 'x' }] });
  delete legacy[1].receipt.breach_rule; delete legacy[1].receipt.system_failures;
  const old = nightVerdict(db, { dailyRunId: daily(db, 0, legacy, 'daily-2026-11-10-2102'), now: at(1) });
  assert.deepEqual([old.verdict, old.warnings.map((entry) => entry.code)], ['healthy', ['legacy_breach']]);
  legacy[1].receipt.breaches = [{ postingId: 'p', code: 'system_failure' }];
  assert.deepEqual(codes(nightVerdict(db, { dailyRunId: daily(db, 0, legacy, 'daily-2026-11-10-2103'), now: at(1) })), ['review_system_failure']);
});

test('the daily receipt carries list coverage and picks up browser reads made after it was written', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'cj-coverage-'));
  try {
    const db = freshDb();
    const run = dailyScan(0);
    await runScan({ db, profile: PROFILE, runId: run, parentRunId: 'daily-2026-11-10-2100', now: at(0), policy: SCREENING_POLICY,
      collect: async () => ({ sources: [{ source: 'careerops', partition: 'avature:Late', status: 'error', count: 0, rawCount: 0 }], batches: [], careerOpsPartitions: ['avature:Late'] }) });
    const receipt = await finalizeDailyReceipt(db, home, { dailyId: 'daily-2026-11-10-2100', stages: [{ name: 'scan', status: 'partial', runId: run }], now: at(0.1), timezone: 'UTC' });
    assert.deepEqual(receipt.coverage.counts, { complete: 0, browser_read: 0, browser_pending: 1, external_down: 0, failed: 0 });
    attachBrowserList(db, { partition: 'avature:Late', rows: [], now: at(0.2), policy: SCREENING_POLICY, profile: PROFILE });
    await refreshDailyCoverage(db, home, { scanRunId: run, now: at(0.3) });
    const stored = JSON.parse(db.prepare('SELECT receipt_json FROM runs WHERE run_id=?').get('daily-2026-11-10-2100').receipt_json);
    assert.equal(stored.coverage.counts.browser_read, 1);
    const file = JSON.parse(await readFile(path.join(home, '.career-journal', 'runs', 'daily-2026-11-10-2100.json'), 'utf8'));
    assert.equal(file.coverage.counts.browser_pending, 0);
  } finally { await rm(home, { recursive: true, force: true }); }
});

const judges = () => ({ primary: fakeJudge({ tier: 'primary', answers: () => ({ output: JUDGMENTS.eligible }) }), escalation: fakeJudge({ tier: 'escalation', answers: () => ({ output: JUDGMENTS.eligible }) }) });
const review = (db, options = {}) => runReview({ db, runId: 'review-1118', owner: 'worker-a', now: T0, budget: 0, deadlineMs: 600_000, attemptDir: null, sleep: async () => {},
  fetcher: fakeFetcher(options.pages ?? {}), judges: judges(), inputs: () => reviewInputs({ policy: REVIEW_POLICY }), hooks: options.hooks ?? {}, ...options.extra });

test('a breach is an old row that is really due; rows waiting for a retry are counted, failures are listed apart', async () => {
  const db = freshDb();
  const old = at(-30);
  for (const [id, extra] of [['p-due', {}], ['p-null', { nextDue: null }], ['p-wait', { nextDue: at(2) }], ['p-failed', { state: 'failed' }], ['p-system', { state: 'held', code: 'system_failure', holdOwner: 'system', flags: ['system_failure_requeued'] }]]) {
    insertPosting(db, { id, firstSeen: old, url: `https://job-boards.greenhouse.io/x/jobs/${id}` });
    insertReview(db, { postingId: id, stage: 'judge', firstSeen: old, ...extra });
  }
  db.prepare('UPDATE reviews SET next_due=NULL WHERE posting_id=?').run('p-null');
  db.prepare('UPDATE reviews SET next_due=? WHERE posting_id=?').run(at(2), 'p-wait');
  const receipt = await review(db);
  assert.deepEqual(receipt.breaches.map((row) => row.postingId).sort(), ['p-due', 'p-null']);
  assert.deepEqual(receipt.system_failures.map((row) => row.postingId).sort(), ['p-failed', 'p-system']);
  assert.equal(receipt.backlog.waiting_retry, 1);
  assert.equal(receipt.breach_rule, 'due_only');
  assert.equal(receipt.status, 'partial');
});

test('only a stale item lease is forgiven; the run-level error keeps its scope', () => {
  const db = freshDb();
  insertPosting(db, { id: 'p-1' }); insertReview(db, { postingId: 'p-1', stage: 'judge' });
  assert.throws(() => assertFence(db, 'p-1', { owner: 'nobody', generation: 9 }), (error) => error instanceof StaleLeaseError && error.scope === 'item');
  assert.equal(new StaleLeaseError('run-1', 'run').scope, 'run');
});

test('one posting whose lease goes stale is skipped; the rest of the run still finishes', async () => {
  const db = freshDb();
  const pages = {};
  for (const id of ['p-stale', 'p-ok']) {
    const link = `https://job-boards.greenhouse.io/examplecorp/jobs/${id}`;
    insertPosting(db, { id, url: link, company: id === 'p-ok' ? 'Other Corp' : 'Example Corp', title: snapshotTitle(SNAPSHOTS.eligible) });
    insertReview(db, { postingId: id, stage: 'fetch', lane: 'new' });
    pages[link] = page(link, SNAPSHOTS.eligible);
  }
  const fetcher = fakeFetcher(pages);
  const original = fetcher.fetch.bind(fetcher);
  fetcher.fetch = async (request) => {
    if (request.postingId === 'p-stale') db.prepare("UPDATE reviews SET lease_owner='someone-else' WHERE posting_id='p-stale'").run();
    return original(request);
  };
  const receipt = await runReview({ db, runId: 'review-stale', owner: 'worker-a', now: T0, budget: 50, deadlineMs: 600_000, attemptDir: null, sleep: async () => {},
    fetcher, judges: judges(), inputs: () => reviewInputs({ policy: REVIEW_POLICY }), hooks: {} });
  assert.notEqual(receipt.status, 'failed');
  assert.equal(receipt.counts.stale_leases, 1);
  assert.ok(receipt.warnings.some((warning) => warning.includes('p-stale')));
  assert.equal(db.prepare("SELECT state FROM reviews WHERE posting_id='p-ok'").get().state, 'done');
  assert.equal(db.prepare("SELECT status FROM runs WHERE run_id='review-stale'").get().status, receipt.status);
});

test('a posting found to duplicate a role the user declined is settled by its fetch, not left leased', async () => {
  const db = freshDb();
  const link = 'https://job-boards.greenhouse.io/examplecorp/jobs/777';
  const addApp = db.prepare(`INSERT INTO applications (id, company, role, status, skip_owner, created_at, updated_at) VALUES (?, 'Example Corp', 'Intern', ?, ?, ?, ?)`);
  addApp.run('app-declined', 'withdrawn', 'user', T0, T0);
  addApp.run('app-lead', 'lead', null, T0, T0);
  insertPosting(db, { id: 'p-declined', url: `${link}?old=1`, company: 'Example Corp', title: snapshotTitle(SNAPSHOTS.eligible) });
  insertPosting(db, { id: 'p-lead', url: link, company: 'Example Corp', title: snapshotTitle(SNAPSHOTS.eligible) });
  db.prepare("UPDATE postings SET application_id='app-declined' WHERE id='p-declined'").run();
  db.prepare("UPDATE postings SET application_id='app-lead' WHERE id='p-lead'").run();
  db.prepare('DELETE FROM posting_aliases WHERE posting_id=?').run('p-lead');
  for (const item of aliasesFor({ company: 'Example Corp', url: link })) {
    db.prepare('INSERT OR REPLACE INTO posting_aliases (alias,posting_id,kind,created_at) VALUES (?,?,?,?)').run(item.alias, 'p-declined', item.kind, T0);
  }
  insertReview(db, { postingId: 'p-lead', stage: 'fetch', lane: 'new' });
  const receipt = await runReview({ db, runId: 'review-dup', owner: 'worker-a', now: T0, budget: 50, deadlineMs: 600_000, attemptDir: null, sleep: async () => {},
    fetcher: fakeFetcher({ [link]: page(link, SNAPSHOTS.eligible) }), judges: judges(), inputs: () => reviewInputs({ policy: REVIEW_POLICY }), hooks: {} });
  assert.equal(receipt.counts.stale_leases ?? 0, 0);
  const row = db.prepare("SELECT state,decision,code,lease_owner FROM reviews WHERE posting_id='p-lead'").get();
  assert.deepEqual({ ...row }, { state: 'done', decision: 'reused', code: 'user_declined', lease_owner: null });
});

test('the replay takes the first evening run of each date and reports a night that should have failed', async () => {
  assert.deepEqual(selectNights(['daily-2026-11-11-0812', 'daily-2026-11-11-2100', 'daily-2026-11-11-2335', 'daily-2026-11-12-2100', 'daily-2026-11-13-0900'], 14), ['daily-2026-11-11-2100', 'daily-2026-11-12-2100']);
  const db = freshDb();
  await scan(db, 0, [{ partition: 'workday:Cut', records: [good('w', 'workday:Cut')], status: 'partial', truncated: true }]);
  daily(db, 0, cleanStages(0));
  await scan(db, 1, [{ partition: LIST, records: [good('a')] }]);
  daily(db, 1, cleanStages(1));
  const results = replay(db);
  assert.deepEqual(results.map((night) => night.verdict), ['unhealthy', 'healthy']);
  assert.match(renderReplay(results, { mustFail: ['2026-11-10'] }), /全部仍不健康/);
  assert.match(renderReplay(results, { mustFail: ['2026-11-11'] }), /未通过（2026-11-11）/);
});

// ---- Codex review of the integrated branch: backfill review runs and query-aware drop streaks ----
const backfill = (db, id, day, { parent = 'daily-2026-11-10-2100', status = 'partial', receipt = {} } = {}) => db.prepare(`INSERT INTO runs (run_id,kind,parent_run_id,owner,started_at,heartbeat_at,finished_at,status,receipt_json)
  VALUES (?,'review',?,'t',?,?,?,?,?)`).run(id, parent, at(day), at(day), at(day), status, JSON.stringify({ kind: 'review', status, stop_reason: null, breaches: [], breach_rule: 'due_only', system_failures: [], ...receipt }));
async function cleanNight(db) {
  await scan(db, 0, [{ partition: LIST, records: [good('a')] }]);
  return daily(db, 0, cleanStages(0));
}

test('the last backfill review of the night is part of the verdict', async () => {
  const db = freshDb();
  const id = await cleanNight(db);
  backfill(db, 'review-back-1', 0.2, { receipt: { stop_reason: 'adapter_failure' } });
  for (const live of [false, true]) assert.deepEqual(codes(nightVerdict(db, { dailyRunId: id, now: at(1), live })), ['review_backfill_stop'], `live=${live}`);
  const active = nightVerdict(db, { dailyRunId: id, now: at(1), live: true, reviewActive: true });
  assert.deepEqual([active.verdict, active.pending.map((entry) => entry.code)], ['in_progress', ['review_backfill_stop']], 'the running session can still retry it');
  backfill(db, 'review-back-2', 0.3, { status: 'ok' });
  const healed = nightVerdict(db, { dailyRunId: id, now: at(1), live: true });
  assert.equal(healed.verdict, 'healthy');
  assert.ok(healed.warnings.some((entry) => entry.code === 'review_backfill_earlier'));
  backfill(db, 'review-back-3', 0.4, { status: 'failed' });
  assert.deepEqual(codes(nightVerdict(db, { dailyRunId: id, now: at(1) })), ['review_backfill_failed']);
});

test('a backfill run that forgot its daily id still counts in the live check, after the daily only', async () => {
  const db = freshDb();
  const id = await cleanNight(db);
  backfill(db, 'review-before', -1, { parent: null, status: 'failed' });
  assert.equal(nightVerdict(db, { dailyRunId: id, now: at(1), live: true }).verdict, 'healthy');
  backfill(db, 'review-loose', 0.2, { parent: null, receipt: { stop_reason: 'adapter_failure' } });
  assert.deepEqual(codes(nightVerdict(db, { dailyRunId: id, now: at(1), live: true })), ['review_backfill_stop']);
  assert.equal(nightVerdict(db, { dailyRunId: id, now: at(1) }).verdict, 'healthy', 'a replay uses recorded links only');
});

test('the live check reads failed rows from the queue, not from the old receipt', async () => {
  const db = freshDb();
  const id = await cleanNight(db);
  insertPosting(db, { id: 'p-late' }); insertReview(db, { postingId: 'p-late', stage: 'judge', state: 'failed' });
  insertPosting(db, { id: 'p-mine' }); insertReview(db, { postingId: 'p-mine', stage: 'judge', state: 'failed', holdOwner: 'user' });
  const verdict = nightVerdict(db, { dailyRunId: id, now: at(1), live: true });
  assert.deepEqual(codes(verdict), ['review_system_failure']);
  assert.match(verdict.failures[0].text, /^1 条/);
  assert.equal(nightVerdict(db, { dailyRunId: id, now: at(1) }).verdict, 'healthy', 'a replay cannot know today\'s queue');
  db.prepare("UPDATE reviews SET state='done' WHERE posting_id='p-late'").run();
  assert.equal(nightVerdict(db, { dailyRunId: id, now: at(1), live: true }).verdict, 'healthy');
});

const census = (count, detail) => ({ partition: 'workday:Co', count, rawCount: count, ...(detail ? { detail } : {}) });
const KEYWORDS = (terms, hash = '') => `keyword search (${terms} terms${hash ? ` ${hash}` : ''}, board 700)`;
const FACET = 'keyword search (facet workerSubType = Intern (Trainee), board 700)';
const run = async (db, nights) => { const out = []; for (const [day, part] of nights) out.push(item(await scan(db, day, [part]), 'workday:Co')); return out; };

test('a list whose query method changed starts a new baseline and inherits no drop (Comcast)', async () => {
  const db = freshDb();
  await run(db, [0, 1, 2].map((day) => [day, census(219, KEYWORDS(6))]));
  const nights = await run(db, [3, 4, 5].map((day) => [day, census(1, FACET)]));
  assert.deepEqual(nights.map((list) => [list.alert, list.severity, list.baseline]), [[null, null, null], [null, null, 1], [null, null, 1]]);
  assert.deepEqual(codes(nightVerdict(db, { dailyRunId: daily(db, 5, cleanStages(5)), now: at(6) })), []);
});

test('changed keywords reset the baseline, by term count or by term hash (Advance Auto Parts)', async () => {
  const db = freshDb();
  await run(db, [0, 1, 2].map((day) => [day, census(2750, KEYWORDS(6))]));
  assert.equal((await run(db, [[3, census(300, KEYWORDS(4))]]))[0].alert, null);
  const other = freshDb();
  await run(other, [[0, census(300, KEYWORDS(4, 'aaaaaaaa'))]]);
  const [changed] = await run(other, [[1, census(10, KEYWORDS(4, 'bbbbbbbb'))]]);
  assert.deepEqual([changed.alert, changed.baseline], [null, null]);
  assert.equal(sameQuery({ detail: KEYWORDS(4) }, { detail: KEYWORDS(4, 'aaaaaaaa') }), true, 'a row from before hashes existed matches its term count');
  const one = searchMeta({ terms: 2, boardTotal: 9 }, { keywords: ['intern', 'co-op'] }).detail;
  assert.equal(one, searchMeta({ terms: 2, boardTotal: 500 }, { keywords: ['co-op', 'intern'] }).detail.replace('board 500', 'board 9'));
  assert.equal(sameQuery({ detail: one }, { detail: searchMeta({ terms: 2, boardTotal: 9 }, { keywords: ['intern', 'student'] }).detail }), false);
});

test('a real drop under an unchanged query still fails on its third night (Rio Tinto)', async () => {
  const db = freshDb();
  await run(db, [0, 1, 2, 3].map((day) => [day, census(200)]));
  const nights = await run(db, [4, 5, 6].map((day) => [day, census(10)]));
  assert.deepEqual(nights.map((list) => [list.alert, list.severity, list.alertNights]), [['drop', 'warn', 1], ['drop', 'warn', 2], ['drop', 'fail', 3]]);
  assert.deepEqual(codes(nightVerdict(db, { dailyRunId: daily(db, 6, cleanStages(6)), now: at(7) })), ['list_shrinking']);
});

test('drop marks stored under the old comparison are neither believed nor inherited', async () => {
  const db = freshDb();
  await run(db, [0, 1, 2].map((day) => [day, census(219, KEYWORDS(6))]));
  await run(db, [3, 4].map((day) => [day, census(1, FACET)]));
  db.prepare("UPDATE run_sources SET alert='drop',baseline=219 WHERE partition='workday:Co' AND detail=?").run(FACET);
  const stored = coverageOf(db, dailyScan(4), 'workday:Co');
  assert.deepEqual([stored.alert, stored.severity], [null, null]);
  const [tonight] = await run(db, [[5, census(0, FACET)]]);
  assert.deepEqual([tonight.alert, tonight.severity, tonight.alertNights], ['zero', 'warn', 1]);
});

// Coordinator decision 2026-11-18: a complete whole-board read that matches the site's own total is the site shrinking.
const dropNights = async (db, tonight, baseDetail = undefined) => {
  await run(db, [0, 1, 2, 3].map((day) => [day, { ...census(200, baseDetail), boardTotal: 200 }]));
  return run(db, [4, 5, 6].map((day) => [day, { ...census(10, baseDetail), ...tonight }]));
};
const thirdNight = (db) => nightVerdict(db, { dailyRunId: daily(db, 6, cleanStages(6)), now: at(7) });

test('a complete whole-board drop matching the site total stays a reminder with its numbers on night 3', async () => {
  const db = freshDb();
  const nights = await dropNights(db, { boardTotal: 10 });
  assert.deepEqual([nights[2].alert, nights[2].severity, nights[2].alertNights], ['drop', 'warn', 3]);
  const verdict = thirdNight(db);
  assert.deepEqual([verdict.verdict, codes(verdict)], ['healthy', []]);
  const reminder = verdict.warnings.find((entry) => entry.code === 'list_site_shrank');
  for (const number of ['10', '200', '第 3 晚']) assert.ok(reminder.text.includes(number), reminder.text);
});

test('a complete whole board that the site itself reports as empty stays a reminder on night 3', async () => {
  const db = freshDb();
  await run(db, [0, 1, 2, 3].map((day) => [day, { ...census(200), boardTotal: 200 }]));
  const nights = await run(db, [4, 5, 6].map((day) => [day, { ...census(0), boardTotal: 0 }]));
  assert.deepEqual([nights[2].alert, nights[2].severity, nights[2].alertNights], ['zero', 'warn', 3]);
  const verdict = thirdNight(db);
  assert.deepEqual([verdict.verdict, codes(verdict)], ['healthy', []]);
  assert.ok(verdict.warnings.some((entry) => entry.code === 'list_site_shrank'));
});

for (const [name, tonight] of [['no site total', {}], ['a site total above zero', { boardTotal: 5 }]]) {
  test(`an empty whole board with ${name} still fails on night 3`, async () => {
    const db = freshDb();
    await run(db, [0, 1, 2, 3].map((day) => [day, { ...census(200), boardTotal: 200 }]));
    const nights = await run(db, [4, 5, 6].map((day) => [day, { ...census(0), ...tonight }]));
    assert.deepEqual([nights[2].alert, nights[2].severity], ['zero', 'fail']);
    assert.deepEqual(codes(thirdNight(db)), ['list_shrinking']);
  });
}

for (const [name, tonight] of [['a site total that differs from the rows read', { boardTotal: 14 }], ['no site total', {}],
  ['a read that did not finish', { boardTotal: 10, collection: 'unverified' }]]) {
  test(`a whole-board drop with ${name} still fails on night 3`, async () => {
    const db = freshDb();
    const nights = await dropNights(db, tonight);
    assert.deepEqual([nights[2].alert === 'incomplete' ? 'drop' : nights[2].alert, nights[2].severity], ['drop', 'fail']);
    assert.deepEqual(codes(thirdNight(db)), ['list_shrinking']);
  });
}

for (const [name, detail] of [['keyword', KEYWORDS(6, 'aaaaaaaa')], ['facet', FACET]]) {
  test(`an unexplained ${name} drop under an unchanged query fails on night 3, whatever the board total says`, async () => {
    const db = freshDb();
    const nights = await dropNights(db, { boardTotal: 10 }, detail);
    assert.deepEqual([nights[2].alert, nights[2].severity], ['drop', 'fail']);
    assert.deepEqual(codes(thirdNight(db)), ['list_shrinking']);
  });
}
