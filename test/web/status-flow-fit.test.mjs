// The flow chart shows outcomes by fit level (high, medium, low, unrated) behind a filter that
// defaults to All, so people who do not use fit never see the extra dimension.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDatabase, migrate } from '../../src/storage/database.mjs';
import { dashboardPage, dashboardSummary } from '../../src/server/routes.mjs';
import { filterApplications, fitOutcomes, statusFlow, statusFlowByFit } from '../../web/dashboard-model.js';

const app = (id, fit, overrides = {}) => ({ id, company: 'Sample Labs', role: 'Analyst', status: 'applied', appliedAt: '2026-10-01', fit,
  events: [], artifacts: [], tasks: [], ...overrides });
const sample = [
  app('h1', 'high'), app('h2', 'high', { status: 'rejected' }), app('h3', 'High', { status: 'interview' }),
  app('m1', 'medium', { status: 'assessment' }), app('m2', 'medium'),
  app('l1', 'low', { status: 'rejected' }),
  app('n1', null), app('n2', '', { status: 'rejected' }),
  app('w1', 'high', { status: 'withdrawn' }), app('lead1', 'high', { status: 'lead', appliedAt: null }),
];

test('statusFlowByFit gives one flow per fit level and the levels add up to All', () => {
  const byFit = statusFlowByFit(sample);
  assert.deepEqual(Object.keys(byFit), ['all', 'high', 'medium', 'low', 'none']);
  assert.deepEqual(byFit.all, statusFlow(sample), 'All is the unfiltered flow');
  assert.deepEqual(['high', 'medium', 'low', 'none'].map((level) => byFit[level].total), [3, 2, 1, 2]);
  for (const node of Object.keys(byFit.all.counts)) {
    assert.equal(['high', 'medium', 'low', 'none'].reduce((sum, level) => sum + byFit[level].counts[node], 0), byFit.all.counts[node], node);
  }
  assert.equal(byFit.high.counts.interview, 1);
  assert.equal(byFit.medium.counts.assessment, 1);
  assert.equal(statusFlowByFit([]).high.total, 0, 'an empty level is an empty flow, not missing');
});

test('fitOutcomes compares only applications old enough to have an answer and names the best level', () => {
  const now = Date.parse('2026-12-03T00:00:00Z');
  const old = '2026-10-01', fresh = '2026-11-30';
  const many = (prefix, fit, count, overrides = {}) => Array.from({ length: count }, (_, index) => app(`${prefix}${index}`, fit, { appliedAt: old, ...overrides }));
  const list = [
    ...many('hp', 'high', 4, { status: 'interview' }), ...many('hn', 'high', 16),
    ...many('mp', 'medium', 2, { status: 'assessment' }), ...many('mr', 'medium', 18, { status: 'rejected' }),
    ...many('lp', 'low', 3, { status: 'interview' }), ...many('ln', 'low', 2),
    app('hfresh', 'high', { appliedAt: fresh }), app('wd', 'high', { status: 'withdrawn', appliedAt: old }),
  ];
  const result = fitOutcomes(list, { now });
  const row = (level) => result.rows.find((item) => item.level === level);
  assert.deepEqual([row('high').submitted, row('high').progressed, row('high').interview, row('high').noReply, row('high').recent], [20, 4, 4, 16, 1]);
  assert.deepEqual([row('medium').submitted, row('medium').progressed, row('medium').rejected], [20, 2, 18]);
  assert.equal(row('low').submitted, 5);
  assert.equal(result.best, 'high', 'ranked by interview rate; low has the best rate but only 5 comparable applications');
  assert.equal(fitOutcomes([...many('ma', 'medium', 20, { status: 'assessment' }), ...many('hi', 'high', 19), app('hi1', 'high', { status: 'interview', appliedAt: old })], { now }).best, 'high', 'assessments alone do not win');
  assert.equal(fitOutcomes([], { now }).best, null);
  const undated = fitOutcomes([...many('ud', 'low', 20, { status: 'interview', appliedAt: null }), ...many('hu', 'high', 19), app('hu1', 'high', { status: 'interview', appliedAt: old })], { now });
  assert.deepEqual([undated.rows.find((item) => item.level === 'low').submitted, undated.rows.find((item) => item.level === 'low').recent], [0, 20], 'undated applications are not comparable');
  assert.equal(undated.best, 'high');
  const evented = fitOutcomes([app('ev', 'low', { status: 'interview', appliedAt: null, submittedTime: Date.parse(old) })], { now });
  assert.equal(evented.rows.find((item) => item.level === 'low').submitted, 1, 'the earliest submission event dates an application with no appliedAt');
});

test('fitOutcomes flags levels with too few or mostly unanswered applications and says when the best is reliable', () => {
  const now = Date.parse('2026-12-03T00:00:00Z');
  const old = '2026-10-01', fresh = '2026-11-30';
  const many = (prefix, fit, count, overrides = {}) => Array.from({ length: count }, (_, index) => app(`${prefix}${index}`, fit, { appliedAt: old, ...overrides }));
  // high: 20 comparable, 4 interviews, 6 no reply, 10 rejected -> awaiting 6/20 = 0.3 -> enough
  // medium: 20 comparable, 1 interview, 19 no reply -> awaiting 19/20 > 0.6 -> awaiting
  // low: 5 comparable -> too_few
  const list = [
    ...many('hi', 'high', 4, { status: 'interview' }), ...many('hn', 'high', 6), ...many('hr', 'high', 10, { status: 'rejected' }),
    ...many('mi', 'medium', 1, { status: 'interview' }), ...many('mn', 'medium', 19),
    ...many('lp', 'low', 5, { status: 'rejected' }),
  ];
  const result = fitOutcomes(list, { now });
  const row = (level) => result.rows.find((item) => item.level === level);
  assert.equal(result.maxAwaitingShare, 0.6, 'the default share is reported');
  assert.deepEqual([row('high').awaiting, row('high').awaitingShare, row('high').evidence], [6, 0.3, 'enough']);
  assert.deepEqual([row('medium').awaiting, row('medium').awaitingShare, row('medium').evidence], [19, 0.95, 'awaiting']);
  assert.equal(row('low').evidence, 'too_few');
  assert.equal(row('none').evidence, 'too_few', 'an empty level has too few');
  assert.equal(result.best, 'high', 'best keeps its old meaning');
  assert.equal(result.bestReliable, false, 'no other level with submissions has enough evidence');

  // Recent applications count as awaiting: they have not had time to get an answer.
  const recentHeavy = fitOutcomes([...many('ro', 'high', 20, { status: 'rejected' }), ...many('rr', 'high', 40, { appliedAt: fresh })], { now });
  const high = recentHeavy.rows.find((item) => item.level === 'high');
  assert.deepEqual([high.recent, high.awaiting, high.evidence], [40, 40, 'awaiting']);

  const both = fitOutcomes([...many('hi', 'high', 5, { status: 'interview' }), ...many('hr', 'high', 15, { status: 'rejected' }),
    ...many('mi', 'medium', 1, { status: 'interview' }), ...many('mr', 'medium', 19, { status: 'rejected' })], { now });
  assert.deepEqual([both.best, both.bestReliable], ['high', true], 'best and one other level both have enough evidence');
  assert.equal(fitOutcomes([], { now }).bestReliable, false);

  const custom = fitOutcomes(list, { now, minSample: 5, maxAwaitingShare: 1 });
  assert.equal(custom.rows.find((item) => item.level === 'low').evidence, 'enough');
  assert.equal(custom.rows.find((item) => item.level === 'medium').evidence, 'enough');
  assert.equal(custom.bestReliable, true);
});

test('the summary reads evidence thresholds from config learning.evidence, with defaults', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'status-flow-evidence-'));
  const db = openDatabase(path.join(directory, 'test.sqlite'));
  migrate(db);
  t.after(async () => { db.close(); await rm(directory, { recursive: true, force: true }); });
  const insert = db.prepare(`INSERT INTO applications (id,company,role,status,applied_at,fit,created_at,updated_at)
    VALUES (?,?,?,?,?,?,'2026-10-01T00:00:00Z','2026-10-02T00:00:00Z')`);
  for (let index = 0; index < 6; index += 1) insert.run(`high-${index}`, `High ${index}`, 'Role', index ? 'rejected' : 'interview', '2026-10-01', 'high');
  const now = Date.parse('2026-11-30T00:00:00Z');
  const defaults = dashboardSummary(db, { now });
  assert.deepEqual([defaults.fitOutcomes.matureDays, defaults.fitOutcomes.minSample, defaults.fitOutcomes.maxAwaitingShare], [21, 20, 0.6]);
  const tuned = dashboardSummary(db, { now, evidence: { matureDays: 10, minApplications: 5, maxAwaitingShare: 0.5 } });
  assert.deepEqual([tuned.fitOutcomes.matureDays, tuned.fitOutcomes.minSample, tuned.fitOutcomes.maxAwaitingShare], [10, 5, 0.5]);
  assert.equal(tuned.fitOutcomes.rows.find((item) => item.level === 'high').evidence, 'enough');
  assert.equal(tuned.fitOutcomes.best, 'high');
});

test('a flow node list keeps only the selected fit level; other groups ignore fit', () => {
  const ids = (list) => list.map((item) => item.id);
  assert.deepEqual(ids(filterApplications(sample, { group: 'flow-submitted', fit: 'high' })), ['h1', 'h2', 'h3']);
  assert.deepEqual(ids(filterApplications(sample, { group: 'flow-rejected', fit: 'none' })), ['n2']);
  assert.deepEqual(ids(filterApplications(sample, { group: 'flow-submitted', fit: 'all' })).length, 8);
  assert.equal(filterApplications(sample, { group: 'sent', fit: 'high' }).length, filterApplications(sample, { group: 'sent' }).length, 'the Sent card is not filtered by fit');
});

test('the summary carries the per-fit flows and the page of a flow node is filtered by fit with matching total', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'status-flow-fit-'));
  const db = openDatabase(path.join(directory, 'test.sqlite'));
  migrate(db);
  t.after(async () => { db.close(); await rm(directory, { recursive: true, force: true }); });
  const insert = db.prepare(`INSERT INTO applications (id,company,role,status,applied_at,fit,created_at,updated_at)
    VALUES (?,?,?,?,?,?,'2026-10-01T00:00:00Z','2026-10-02T00:00:00Z')`);
  for (let index = 0; index < 5; index += 1) insert.run(`high-${index}`, `High ${index}`, 'Role', 'applied', '2026-10-01', 'high');
  for (let index = 0; index < 3; index += 1) insert.run(`medium-${index}`, `Medium ${index}`, 'Role', 'applied', '2026-10-01', 'medium');
  insert.run('unrated', 'Unrated', 'Role', 'rejected', '2026-10-01', null);
  const summary = dashboardSummary(db, { now: Date.parse('2026-11-02T18:00:00Z') });
  assert.equal(summary.statusFlowByFit.all.total, 9);
  assert.equal(summary.statusFlowByFit.high.total, 5);
  assert.equal(summary.statusFlowByFit.none.counts.rejected, 1);
  assert.deepEqual(summary.statusFlow, summary.statusFlowByFit.all, 'statusFlow stays for older clients');
  assert.equal(summary.fitOutcomes.rows.find((item) => item.level === 'high').submitted, 5);
  const page = dashboardPage(db, new URLSearchParams({ group: 'flow-submitted', fit: 'high', pageSize: '2', page: '3' }));
  assert.equal(page.total, 5);
  assert.equal(page.page, 3);
  assert.deepEqual(page.applications.map((item) => item.fit), ['high']);
});
