// Nightly 2026-11-18: the company size gate moves in front of the fetch, and `queue rescreen --settle` carries out the
// evidence-backed rule withdrawals after the size decisions, row by row. Synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fakeFetcher, fakeJudge, freshDb, insertPosting, insertReview, reviewOf, seedApplication, T0 } from '../../test-utils/funnel-v3.mjs';
import { JUDGMENTS, page, reviewInputs, SNAPSHOTS, snapshotTitle, writeReviewHome } from '../../test-utils/funnel-v3-fixtures.mjs';
import { runReview } from '../../src/review/worker.mjs';
import { memoryIO } from '../../test-utils/helpers.mjs';
import { companySizes } from '../../src/review/company-size.mjs';
import { applyRuleGates, applySizeGate } from '../../src/review/gates.mjs';
import { recordEvent } from '../../src/domain/events.mjs';
import { rescreenLeads, settleLeads } from '../../src/commands/queue.mjs';
import { scanRulesHash } from '../../src/funnel/seen.mjs';

const sizes = (extra = {}) => companySizes({ large: ['Big Example Co', 'Intuit'], small: ['Tiny Example Co'], decided: [{ company: 'Learned Tiny Co', size: 'small', by: 'model', reason: 'twelve staff', at: T0 }], ...extra });
const inputs = () => { const base = reviewInputs(); return { ...base, overrides: { ...base.overrides, companySizes: sizes() } }; };
const policy = () => ({ companySizes: sizes() });
const appOf = (db, id) => db.prepare('SELECT * FROM applications WHERE id=?').get(id);

function due(db, id, company, extra = {}) {
  insertPosting(db, { id, company });
  insertReview(db, { postingId: id, stage: 'fetch', ...extra });
}
function heldFromFetch(db, id, company, applicationId) {
  insertPosting(db, { id, company, applicationId });
  insertReview(db, { postingId: id, stage: 'fetch', state: 'held', decision: 'unclear', code: 'browser_review', holdOwner: 'user' });
  db.prepare("INSERT INTO review_log(posting_id,at,stage,kind,payload_json) VALUES (?,?,'deliver','delivery',?)")
    .run(id, T0, JSON.stringify({ verdict: { code: 'browser_review', holdOrigin: 'fetch_failure' } }));
}

test('[size gate] a due review of a known small company is settled before any fetch, with the size evidence', () => {
  const db = freshDb();
  due(db, 'p-tiny', 'Learned Tiny Co');
  due(db, 'p-big', 'Big Example Co');
  due(db, 'p-unknown', 'Unknown Example Co');
  assert.deepEqual(applySizeGate(db, { now: T0, inputs: inputs() }), { size: 1, sizeHeld: 0 });
  const review = reviewOf(db, 'p-tiny');
  assert.deepEqual([review.state, review.decision, review.code], ['done', 'not_eligible', 'company_small']);
  const evidence = JSON.parse(review.evidence_json);
  assert.equal(evidence.evidence[0].size.source, 'decided');
  assert.equal(evidence.evidence[0].size.reason, 'twelve staff');
  assert.equal(evidence.gate.code, 'company_small', 'restorable like every size settlement');
  assert.equal(reviewOf(db, 'p-big').state, 'due');
  assert.equal(reviewOf(db, 'p-unknown').state, 'due', 'an unknown size is never settled');
});

test('[size gate] applyRuleGates runs it, so the startup pass covers known small companies', () => {
  const db = freshDb();
  due(db, 'p-tiny', 'Tiny Example Co');
  assert.equal(applyRuleGates(db, { now: T0, inputs: inputs() }).size, 1);
  assert.equal(reviewOf(db, 'p-tiny').code, 'company_small');
});

test('[size gate] a browser_review lead from a fetch failure is closed and its hidden lead withdrawn; a manual hold stays', () => {
  const db = freshDb();
  const app = seedApplication(db, { company: 'Tiny Example Co', role: 'Data Science Intern', skipReason: '待核: browser_review — open', skipOwner: 'review' });
  heldFromFetch(db, 'p-held', 'Tiny Example Co', app.id);
  const manual = seedApplication(db, { company: 'Tiny Example Co', role: 'Analyst Intern', skipReason: '待核: browser_review — open', skipOwner: 'review' });
  insertPosting(db, { id: 'p-manual', company: 'Tiny Example Co', applicationId: manual.id });
  insertReview(db, { postingId: 'p-manual', stage: 'fetch', state: 'held', decision: 'unclear', code: 'browser_review', holdOwner: 'user' });
  assert.deepEqual(applySizeGate(db, { now: T0, inputs: inputs() }), { size: 1, sizeHeld: 1 });
  assert.equal(reviewOf(db, 'p-held').code, 'company_small');
  assert.equal(appOf(db, app.id).status, 'withdrawn');
  assert.equal(reviewOf(db, 'p-manual').state, 'held', 'a hold the fetch path did not write is not taken over');
});

test('[size gate] user-owned rows and an explicit rejudge are left alone', () => {
  const db = freshDb();
  const mine = seedApplication(db, { company: 'Tiny Example Co', role: 'Data Science Intern', skipReason: 'mine', skipOwner: 'user' });
  insertPosting(db, { id: 'p-user', company: 'Tiny Example Co', applicationId: mine.id });
  insertReview(db, { postingId: 'p-user' });
  due(db, 'p-superseded', 'Tiny Example Co', { code: 'superseded_by_user' });
  due(db, 'p-rejudge', 'Tiny Example Co');
  db.prepare('UPDATE reviews SET evidence_json=? WHERE posting_id=?').run(JSON.stringify({ reopenAuthorization: { authorization: 'rejudge' } }), 'p-rejudge');
  assert.deepEqual(applySizeGate(db, { now: T0, inputs: inputs() }), { size: 0, sizeHeld: 0 });
  for (const id of ['p-user', 'p-superseded', 'p-rejudge']) assert.equal(reviewOf(db, id).state, 'due', id);
});

test('[size] Intuitive is not Intuit: the name key is exact, a large Intuit answers nothing for Intuitive', () => {
  const view = sizes();
  assert.equal(view.sizeOf('Intuit'), 'large');
  assert.equal(view.sizeOf('Intuit Inc.'), 'large');
  assert.equal(view.sizeOf('Intuitive'), null);
  assert.equal(view.sizeOf('Intuitive Surgical'), null);
});

test('[size] a learned decision leaves the scan rules hash alone; only the explicit lists move it', () => {
  const hash = (view) => scanRulesHash({ policy: { companySizes: view } });
  const before = sizes();
  const first = hash(before);
  before.record({ company: 'Intuitive', size: 'large', by: 'model', reason: 'Intuitive Surgical', at: T0 });
  before.record({ company: 'New Tiny Co', size: 'small', by: 'model', at: T0 });
  assert.equal(hash(before), first);
  assert.notEqual(hash(sizes({ large: ['Big Example Co', 'Intuit', 'Intuitive'] })), first, 'why large[] is never edited by hand');
});

test('[settle] an imported lead with no review is withdrawn by the size rule and checked row by row', () => {
  const db = freshDb();
  const small = seedApplication(db, { company: 'Tiny Example Co', role: 'Data Science Intern', source: 'handshake-1117' });
  insertPosting(db, { id: 'p-import', company: 'Tiny Example Co', applicationId: small.id });
  const big = seedApplication(db, { company: 'Big Example Co', role: 'Data Science Intern', source: 'handshake-1117' });
  const unknown = seedApplication(db, { company: 'Unknown Example Co', role: 'Data Science Intern', source: 'handshake-1117' });
  const report = settleLeads(db, { policy: policy(), now: T0 });
  assert.deepEqual([report.attempted, report.verified, report.failed], [1, 1, []]);
  assert.deepEqual([report.remainingViolations, report.unknownSizes], [0, ['Unknown Example Co']]);
  assert.deepEqual([appOf(db, small.id).status, appOf(db, small.id).skip_reason, appOf(db, small.id).skip_owner], ['withdrawn', 'company_small', 'review']);
  assert.equal(appOf(db, big.id).status, 'lead');
  assert.equal(appOf(db, unknown.id).status, 'lead', 'unknown is listed, never withdrawn');
});

test('[settle] a reviewed lead goes through delivery and the review is checked too', () => {
  const db = freshDb();
  const app = seedApplication(db, { company: 'Tiny Example Co', role: 'Data Science Intern' });
  insertPosting(db, { id: 'p-lead', company: 'Tiny Example Co', applicationId: app.id });
  insertReview(db, { postingId: 'p-lead', stage: 'deliver', state: 'done', decision: 'eligible' });
  const report = settleLeads(db, { policy: policy(), now: T0 });
  assert.deepEqual([report.attempted, report.verified, report.failed.length], [1, 1, 0]);
  assert.deepEqual([reviewOf(db, 'p-lead').state, reviewOf(db, 'p-lead').code], ['done', 'company_small']);
});

test('[settle] a row that could not be claimed is reported as failed, not as done', () => {
  const db = freshDb();
  const app = seedApplication(db, { company: 'Tiny Example Co', role: 'Data Science Intern' });
  insertPosting(db, { id: 'p-busy', company: 'Tiny Example Co', applicationId: app.id });
  insertReview(db, { postingId: 'p-busy', stage: 'deliver', state: 'done', decision: 'eligible' });
  db.prepare("UPDATE reviews SET state='leased',lease_owner='other',lease_until='2099-01-01T00:00:00.000Z' WHERE posting_id='p-busy'").run();
  const report = settleLeads(db, { policy: policy(), now: T0 });
  assert.deepEqual([report.attempted, report.verified, report.failed.map((item) => item.action)], [1, 0, ['busy']]);
  assert.equal(report.remainingViolations, 1);
  assert.equal(appOf(db, app.id).status, 'lead');
});

test('[settle] user decisions and applied records are never touched and do not count as violations', () => {
  const db = freshDb();
  const leads = {};
  leads.owned = seedApplication(db, { company: 'Tiny Example Co', role: 'Owned Intern', skipReason: '待用户决定', skipOwner: 'user' });
  leads.applied = seedApplication(db, { company: 'Tiny Example Co', role: 'Applied Intern', status: 'applied', appliedAt: T0 });
  leads.appliedLead = seedApplication(db, { company: 'Tiny Example Co', role: 'Applied Lead Intern', appliedAt: T0 });
  leads.superseded = seedApplication(db, { company: 'Tiny Example Co', role: 'Superseded Intern' });
  insertPosting(db, { id: 'p-sup', company: 'Tiny Example Co', applicationId: leads.superseded.id });
  insertReview(db, { postingId: 'p-sup', stage: 'deliver', state: 'done', decision: 'eligible', code: 'superseded_by_user' });
  leads.logged = seedApplication(db, { company: 'Tiny Example Co', role: 'Logged Intern' });
  insertPosting(db, { id: 'p-log', company: 'Tiny Example Co', applicationId: leads.logged.id });
  insertReview(db, { postingId: 'p-log', stage: 'deliver', state: 'done', decision: 'eligible' });
  db.prepare("INSERT INTO review_log(posting_id,at,stage,kind,payload_json) VALUES ('p-log',?,'deliver','user','{}')").run(T0);
  leads.session = seedApplication(db, { company: 'Tiny Example Co', role: 'Session Intern', source: 'handshake-1117' });
  recordEvent(db, { id: 'e-apply', applicationId: leads.session.id, type: 'queue_verified', observedAt: T0, recordedAt: T0, title: 'queue_verified', note: 'kept', source: { actor: 'apply' } });
  const before = Object.fromEntries(Object.entries(leads).map(([key, app]) => [key, appOf(db, app.id)]));
  const dry = rescreenLeads(db, { policy: policy(), now: T0 });
  assert.equal(dry.violations, 0);
  assert.ok(dry.results.every((item) => item.action === 'listed' && item.protected), 'listed, so health does not count them');
  const report = settleLeads(db, { policy: policy(), now: T0 });
  assert.deepEqual([report.attempted, report.remainingViolations, report.failed], [0, 0, []]);
  for (const [key, app] of Object.entries(leads)) assert.deepEqual(appOf(db, app.id), before[key], key);
  assert.equal(reviewOf(db, 'p-sup').code, 'superseded_by_user');
});

async function cliHome() {
  const home = await mkdtemp(path.join(os.tmpdir(), 'cj-settle-'));
  const { setup } = await import('../../src/commands/setup.mjs');
  await setup(home, { timezone: 'UTC', email: { mode: 'skip' } });
  await writeReviewHome(home);
  const { openHomeDatabase } = await import('../../src/runtime/home.mjs');
  const { createRuntime } = await import('../../src/runtime/create-runtime.mjs');
  const { runCli } = await import('../../src/cli/main.mjs');
  const profileDir = path.join(home, '.career-journal', 'profile');
  const base = createRuntime({ root: process.cwd(), version: 'test' });
  const cli = async (args, extra = {}) => { const io = memoryIO(); const code = await runCli([...args, '--home', home], io, { ...base, ...extra }); return { code, out: io.stdout, err: io.stderr }; };
  return { home, profileDir, cli, open: () => openHomeDatabase(home) };
}

test('[settle CLI] --settle decides sizes with the posting as a name hint, withdraws, verifies; large[] stays as it was', async () => {
  const { home, profileDir, cli, open } = await cliHome();
  try {
    await writeFile(path.join(profileDir, 'company-size.json'), JSON.stringify({ large: ['Intuit'], small: [] }));
    const context = await open();
    const lead = seedApplication(context.db, { company: 'Intuitive', role: 'Financial Analyst Intern', source: 'handshake-1117' });
    context.db.prepare('UPDATE applications SET location=? WHERE id=?').run('Sunnyvale, CA', lead.id);
    seedApplication(context.db, { company: 'Tiny Lead Example Co', role: 'Data Science Intern', source: 'handshake-1117' });
    context.db.close();
    const prompts = [];
    const companySize = { askJev: async () => ({ probability: 0.5 }),
      askModel: async (company, hint) => { prompts.push([company, hint.posting]); return company === 'Intuitive' ? { size: 'large', reason: 'Intuitive Surgical' } : { size: 'small', reason: 'few staff' }; } };
    const result = await cli(['queue', 'rescreen', '--decide-sizes', '--settle', '--json'], { review: { companySize } });
    assert.equal(result.code, 0, result.err);
    const summary = JSON.parse(result.out);
    assert.deepEqual([summary.settle.attempted, summary.settle.verified, summary.settle.remainingViolations, summary.settle.unknownSizes], [1, 1, 0, []]);
    assert.match(prompts.find(([company]) => company === 'Intuitive')[1], /Financial Analyst Intern.*Sunnyvale/);
    const stored = JSON.parse(await readFile(path.join(profileDir, 'company-size.json'), 'utf8'));
    assert.deepEqual(stored.large, ['Intuit']);
    assert.deepEqual(stored.decided.map((entry) => [entry.company, entry.size]).sort(), [['Intuitive', 'large'], ['Tiny Lead Example Co', 'small']]);
  } finally { await rm(home, { recursive: true, force: true }); }
});

test('[settle CLI] a size that cannot be decided leaves the row listed and exits 2; an active run exits 75 before anything is asked', async () => {
  const { home, profileDir, cli, open } = await cliHome();
  try {
    await writeFile(path.join(profileDir, 'company-size.json'), JSON.stringify({ large: [], small: [] }));
    const context = await open();
    seedApplication(context.db, { company: 'Unknown Example Co', role: 'Data Science Intern' });
    context.db.close();
    const asked = [];
    const companySize = { askJev: async (question, { company }) => { asked.push(company); throw new Error('Jev down'); } };
    const failed = await cli(['queue', 'rescreen', '--settle', '--json'], { review: { companySize } });
    assert.equal(failed.code, 2);
    assert.deepEqual(JSON.parse(failed.out).settle.unknownSizes, ['Unknown Example Co']);
    const busy = await open();
    busy.db.prepare("INSERT INTO runs(run_id,kind,owner,started_at,heartbeat_at,status) VALUES ('r','review','o',?,?,'running')").run(new Date().toISOString(), new Date().toISOString());
    busy.db.close();
    asked.length = 0;
    const refused = await cli(['queue', 'rescreen', '--settle', '--json'], { review: { companySize } });
    assert.equal(refused.code, 75);
    assert.deepEqual(asked, []);
  } finally { await rm(home, { recursive: true, force: true }); }
});

test('[size gate] a company the run itself finds small is settled before its postings are fetched', async () => {
  const db = freshDb();
  const url = (id) => `https://job-boards.greenhouse.io/examplecorp/jobs/${id}`;
  for (const [id, company] of [['p-fresh', 'Fresh Tiny Co'], ['p-big', 'Big Example Co']]) {
    insertPosting(db, { id, company, url: url(id), title: snapshotTitle(SNAPSHOTS.eligible) });
    insertReview(db, { postingId: id, stage: 'fetch' });
  }
  const view = sizes();
  const base = reviewInputs();
  const fetcher = fakeFetcher({ [url('p-fresh')]: page(url('p-fresh'), SNAPSHOTS.eligible), [url('p-big')]: page(url('p-big'), SNAPSHOTS.eligible) });
  const resolveCompanySizes = async () => { view.record({ company: 'Fresh Tiny Co', size: 'small', by: 'model', reason: 'few staff', at: T0 }); return { failed: [] }; };
  const receipt = await runReview({ db, runId: 'review-size', owner: 'worker-a', now: T0, budget: 50, deadlineMs: 600_000, attemptDir: null, sleep: async () => {},
    fetcher,
    judges: { primary: fakeJudge({ tier: 'primary', answers: () => ({ output: JUDGMENTS.eligible }) }), escalation: fakeJudge({ tier: 'escalation', answers: () => ({ output: JUDGMENTS.eligible }) }) },
    inputs: () => ({ ...base, overrides: { ...base.overrides, companySizes: view } }), hooks: {}, resolveCompanySizes });
  assert.equal(reviewOf(db, 'p-fresh').code, 'company_small');
  assert.equal(receipt.counts.gate_size, 1);
  assert.deepEqual(fetcher.calls.map((call) => call.url), [url('p-big')], 'the small company is never fetched');
  assert.equal(reviewOf(db, 'p-big').state, 'done');
});
