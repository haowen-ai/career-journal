import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDatabase, migrate } from '../../src/storage/database.mjs';
import { writeFile, mkdir, readFile } from 'node:fs/promises';
import { dashboardIndex, dashboardPage, dashboardSummary, handleApi } from '../../src/server/routes.mjs';
import { loadAiPlatforms } from '../../src/server/ai-platforms.mjs';
import * as model from '../../web/dashboard-model.js';

const now = Date.parse('2026-11-02T18:00:00Z');

async function fixture(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'status-flow-'));
  const db = openDatabase(path.join(directory, 'test.sqlite'));
  migrate(db);
  t.after(async () => { db.close(); await rm(directory, { recursive: true, force: true }); });
  const application = db.prepare(`INSERT INTO applications (id,company,role,status,applied_at,created_at,updated_at)
    VALUES (?,?,?,?,?,'2026-10-01T00:00:00Z','2026-10-02T00:00:00Z')`);
  let serial = 0;
  const event = (id, type, statusAfter) => db.prepare(`INSERT INTO application_events
    (id,application_id,event_type,observed_at,recorded_at,title,note,source_json,status_after,content_hash)
    VALUES (?,?,?,'2026-10-03T00:00:00Z','2026-10-03T00:00:00Z','Event','Private detail',?,?,?)`)
    .run(`evt-${++serial}`, id, type, JSON.stringify({ kind: 'email' }), statusAfter, `hash-${serial}`);
  const task = (id, kind, status = 'open', dueAt = null) => db.prepare(`INSERT INTO application_tasks
    (id,application_id,kind,title,due_at,status,created_at,updated_at) VALUES (?,?,?,?,?,?,'2026-10-03T00:00:00Z','2026-10-03T00:00:00Z')`)
    .run(`task-${++serial}`, id, kind, 'Step', dueAt, status);
  const rows = {
    noReply: ['applied', '2026-10-01'],
    coffee: ['applied', '2026-10-01'],
    rejected: ['rejected', '2026-10-01'],
    staleInterview: ['rejected', '2026-10-01'],
    videoTask: ['applied', '2026-10-01'],
    assessmentEvent: ['rejected', null],
    viaAssessment: ['interview', '2026-10-01'],
    direct: ['interview', '2026-10-01'],
    scheduled: ['interview', '2026-10-01'],
    awaitingSchedule: ['interview', '2026-10-01'],
    platformA: ['assessment', '2026-10-01'],
    platformB: ['withdrawn', '2026-10-01'],
    doneVideo: ['applied', '2026-10-01'],
    interviewRejected: ['rejected', '2026-10-01'],
    declined: ['declined', '2026-10-01'],
    withdrawn: ['withdrawn', '2026-10-01'],
    lead: ['lead', null],
  };
  for (const [id, [status, appliedAt]] of Object.entries(rows)) application.run(id, id, 'Role', status, appliedAt);
  task('coffee', 'other');
  event('staleInterview', 'status_change', 'interview');
  task('videoTask', 'assessment');
  task('doneVideo', 'assessment', 'done');
  task('scheduled', 'interview', 'open', '2026-12-01T15:00:00Z');
  task('scheduled', 'interview', 'done');
  task('awaitingSchedule', 'interview');
  event('assessmentEvent', 'application_submitted', null);
  event('assessmentEvent', 'status_change', 'assessment');
  task('viaAssessment', 'assessment', 'done');
  task('viaAssessment', 'interview');
  task('interviewRejected', 'interview', 'done');
  task('withdrawn', 'interview');
  return db;
}

async function api(db, pathname) {
  let body;
  await handleApi({ method: 'GET' }, { writeHead() {}, end(value) { body = JSON.parse(value); } },
    new URL(pathname, 'http://localhost'), { db, config: { timezone: 'UTC' } });
  return body;
}

test('summary statusFlow comes from SQL flags and matches the model on full records', async (t) => {
  const db = await fixture(t);
  const summary = dashboardSummary(db, { now });
  assert.deepEqual(summary.statusFlow.counts, {
    submitted: 14, assessment: 5, interview: 6, noReply: 2, rejected: 2, assessmentTodo: 1, assessmentWaiting: 2,
    assessmentRejected: 1, offer: 1, interviewScheduled: 1, interviewAwaitingSchedule: 2, interviewAwaitingResult: 1, interviewRejected: 1,
  });
  const direct = summary.statusFlow.edges.find((edge) => edge.from === 'submitted' && edge.to === 'interview');
  assert.equal(direct.count, 5);
  const baseline = (await api(db, '/api/dashboard')).applications;
  assert.deepEqual(summary.statusFlow, model.statusFlow(baseline));
  const groups = Object.fromEntries(dashboardIndex(db).map((row) => [row.id, model.statusFlowGroup(row)]));
  assert.deepEqual(groups, {
    noReply: 'noReply', coffee: 'noReply', rejected: 'rejected', staleInterview: 'rejected', videoTask: 'assessmentTodo',
    doneVideo: 'assessmentWaiting', assessmentEvent: 'assessmentRejected', viaAssessment: 'interviewAwaitingSchedule',
    direct: 'interviewAwaitingResult', scheduled: 'interviewScheduled', awaitingSchedule: 'interviewAwaitingSchedule',
    interviewRejected: 'interviewRejected', declined: 'offer', withdrawn: null, lead: null,
    platformA: 'assessmentWaiting', platformB: null,
  });
  // The index still carries no event text or task detail.
  for (const row of dashboardIndex(db)) {
    assert.ok(row.events.every((item) => Object.keys(item).join() === 'type'));
    assert.ok(row.tasks.every((item) => Object.keys(item).join() === 'status'));
  }
});

test('flow-* page groups filter by node and match the full-record model', async (t) => {
  const db = await fixture(t);
  const baseline = (await api(db, '/api/dashboard')).applications;
  const expected = { submitted: 14, noReply: 2, rejected: 2, assessment: 5, interview: 6, offer: 1, interviewRejected: 1, interviewScheduled: 1 };
  for (const node of model.STATUS_FLOW_NODES) {
    const page = dashboardPage(db, new URLSearchParams({ group: `flow-${node}`, pageSize: 200 }), { now });
    assert.deepEqual(page.applications.map((row) => row.id),
      model.filterApplications(baseline, { group: `flow-${node}`, now }).map((row) => row.id), node);
    if (node in expected) assert.equal(page.total, expected[node], node);
  }
  const via = await api(db, '/api/dashboard/page?group=flow-assessment');
  assert.deepEqual(via.applications.map((row) => row.id).sort(), ['assessmentEvent', 'doneVideo', 'platformA', 'viaAssessment', 'videoTask']);
});

test('empty workspace summary has an all-zero statusFlow', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'status-flow-empty-'));
  const db = openDatabase(path.join(directory, 'test.sqlite'));
  migrate(db);
  t.after(async () => { db.close(); await rm(directory, { recursive: true, force: true }); });
  const summary = dashboardSummary(db, { now });
  assert.equal(summary.statusFlow.total, 0);
  assert.deepEqual(summary.statusFlow, model.statusFlow([]));
});

test('configured AI platforms leave the flow by exact, case-insensitive company name', async (t) => {
  const db = await fixture(t);
  db.prepare("UPDATE applications SET company = '  MICRO1 ' WHERE id = 'platformA'").run();
  db.prepare("UPDATE applications SET company = 'micro1' WHERE id = 'platformB'").run();
  db.prepare("UPDATE applications SET company = 'micro1 labs' WHERE id = 'noReply'").run();
  const aiPlatforms = ['micro1'];
  const without = dashboardSummary(db, { now });
  const summary = dashboardSummary(db, { now, aiPlatforms });
  assert.equal(without.statusFlow.total, 14);
  assert.equal(without.statusFlow.aiPlatform, 0);
  assert.equal(summary.statusFlow.total, 13);
  assert.equal(summary.statusFlow.aiPlatform, 1);
  assert.equal(summary.statusFlow.counts.assessment, 4);
  assert.equal(without.statusFlow.counts.assessment, 5);
  // The summary cards leave AI platforms out as well (user ruling 11/27).
  assert.deepEqual(summary.stats, { ...without.stats, applied: without.stats.applied - 2, waiting: without.stats.waiting - 1, closed: without.stats.closed - 1 });
  const page = dashboardPage(db, new URLSearchParams({ group: 'flow-aiPlatform' }), { now, aiPlatforms });
  assert.deepEqual(page.applications.map((row) => row.id), ['platformA']);
  let body;
  await handleApi({ method: 'GET' }, { writeHead() {}, end(value) { body = JSON.parse(value); } },
    new URL('/api/dashboard/summary', 'http://localhost'), { db, config: { timezone: 'UTC' }, aiPlatforms });
  assert.equal(body.statusFlow.aiPlatform, 1);
});

test('the AI platform list comes from config, and a workspace file replaces it', async (t) => {
  const runtimeRoot = path.resolve('.');
  const builtIn = JSON.parse(await readFile(path.join(runtimeRoot, 'config', 'ai-platforms.json'), 'utf8')).companies;
  assert.ok(builtIn.includes('micro1') && builtIn.includes('Mercor'));
  const home = await mkdtemp(path.join(os.tmpdir(), 'status-flow-home-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  assert.deepEqual(await loadAiPlatforms({ home, runtimeRoot }), builtIn);
  await mkdir(path.join(home, '.career-journal', 'profile'), { recursive: true });
  await writeFile(path.join(home, '.career-journal', 'profile', 'ai-platforms.json'), JSON.stringify({ companies: ['Only One'] }));
  assert.deepEqual(await loadAiPlatforms({ home, runtimeRoot }), ['Only One']);
  await writeFile(path.join(home, '.career-journal', 'profile', 'ai-platforms.json'), JSON.stringify({ companies: 'bad' }));
  await assert.rejects(loadAiPlatforms({ home, runtimeRoot }), /companies/);
});
