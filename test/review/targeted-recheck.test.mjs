// Lane C (learning loop): targeted re-check after an accepted proposal changes facts.json or screening-rules.md.
// Rows the user chose to keep get comparison-only aliases (depAliases) and a keptByProposal marker; the listed rows
// are re-queued; anything missed falls back to today's broad re-queue. Recovery and the per-home lock are tested
// through the worker. Synthetic data only: every employer, place and URL is invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { freshDb, insertPosting, insertReview, reviewOf, fakeJudge, fakeFetcher, T0, at } from '../support/funnel-v3.mjs';
import { FACTS, RULES, SNAPSHOTS, JUDGMENTS, page, snapshotTitle, reviewInputs } from '../support/funnel-v3-fixtures.mjs';
import { runReview, replan, replanRuntimeDeps, inputState } from '../../src/review/worker.mjs';
import { dependencyHash } from '../../src/review/inputs.mjs';
import { dependencyComparison } from '../../src/review/dependency-compat.mjs';
import { buildJudgeRequest } from '../../src/review/prompt.mjs';
import { sourceOf } from '../../src/review/grouping.mjs';
import { applyTargetedRecheck, broadRecheckSet, resumeApplyingProposals, snapshotDependencyWitness,
  acquireProposalsLock, reviewRunActive } from '../../src/review/targeted-recheck.mjs';

const K8S = { id: 'k8s', statement: 'Has operated Kubernetes clusters at work', polarity: 'has' };
const F1 = [...FACTS, K8S];
const F2 = [...F1, { id: 'gpu', statement: 'Has trained models on GPUs', polarity: 'has' }];
const CONSTRAINT_CHANGED = FACTS.map((fact) => (fact.id === 'degree' ? { ...fact, statement: 'Pursuing a Master of Science; graduation December 2027' } : fact));
const RULES1 = { ...RULES, screening: `${RULES.screening}\nRoles at Example Corp in Austin are out of scope.\n` };
const in0 = reviewInputs();
const in1 = reviewInputs({ facts: F1 });
const in2 = reviewInputs({ facts: F2 });
const w0 = snapshotDependencyWitness(in0);
const w1 = snapshotDependencyWitness(in1);
const w2 = snapshotDependencyWitness(in2);
const urlOf = (id) => `https://job-boards.greenhouse.io/examplecorp/jobs/${id}`;
const FACT_QUESTION = '• Hands-on experience operating Kubernetes clusters.';

const judges = (answers, { onCall } = {}) => ({ primary: fakeJudge({ tier: 'primary', answers, onCall }), escalation: fakeJudge({ tier: 'escalation', answers, onCall }) });
const calledFor = (j) => [...new Set([...j.primary.calls, ...j.escalation.calls].map((call) => call.request.postingId))].sort();
const deps = (db, id) => JSON.parse(reviewOf(db, id).dep_hashes_json);
const dump = (db) => ({ reviews: db.prepare('SELECT * FROM reviews ORDER BY posting_id').all(), log: db.prepare('SELECT COUNT(*) n FROM review_log').get().n,
  apps: db.prepare('SELECT * FROM applications ORDER BY id').all() });
const replanLogs = (db, id) => db.prepare("SELECT payload_json FROM review_log WHERE posting_id=? AND kind='replan' ORDER BY id").all(id).map((row) => JSON.parse(row.payload_json));

function runOptions(db, j, { now = at(1), inputs = () => in1, runId = `review-${now}`, ...rest } = {}) {
  return { db, runId, owner: 'worker-lc', now, budget: 20, deadlineMs: 600_000, attemptDir: null, sleep: async () => {},
    fetcher: fakeFetcher({}), judges: j, inputs, hooks: {}, ...rest };
}

// Rows judged for real under facts F0 (so runtime parts and cached judgments are genuine), then put into the
// states the tests need:
//   held  - held for the user on a missing fact (decision unclear, missing_fact)
//   due   - open, waiting at the judge stage (as a released hold is)
//   lead  - delivered eligible lead (open: eligible + application lead)
//   neg   - settled not_eligible (not open)
async function judgedHome(spec) {
  const db = freshDb();
  const pages = {};
  const answers = {};
  for (const [id, kind] of Object.entries(spec)) {
    const snapshot = kind === 'lead' ? 'eligible' : 'undergradOnly';
    insertPosting(db, { id, url: urlOf(id), title: snapshotTitle(SNAPSHOTS[snapshot]) });
    insertReview(db, { postingId: id, stage: 'fetch' });
    pages[urlOf(id)] = page(urlOf(id), SNAPSHOTS[snapshot]);
    answers[id] = { output: kind === 'lead' ? JUDGMENTS.eligible : JUDGMENTS.undergradOnly };
  }
  const j = judges(answers);
  await runReview({ ...runOptions(db, j, { now: T0, inputs: () => in0, runId: 'review-seed' }), fetcher: fakeFetcher(pages) });
  for (const [id, kind] of Object.entries(spec)) {
    const row = reviewOf(db, id);
    if (kind === 'lead') {
      assert.equal(row.decision, 'eligible', `fixture: ${id} eligible`);
      assert.equal(db.prepare('SELECT a.status FROM postings p JOIN applications a ON a.id=p.application_id WHERE p.id=?').get(id)?.status, 'lead', `fixture: ${id} is a lead`);
      continue;
    }
    assert.deepEqual([row.state, row.decision], ['done', 'not_eligible'], `fixture: ${id} judged not_eligible`);
    if (kind === 'held') {
      const evidence = { ...JSON.parse(row.evidence_json), question: FACT_QUESTION, holdFactIds: ['k8s'] };
      db.prepare("UPDATE reviews SET state='held',decision='unclear',code='missing_fact',hold_owner='user',hold_since=?,evidence_json=? WHERE posting_id=?")
        .run(T0, JSON.stringify(evidence), id);
    } else if (kind === 'due') {
      db.prepare("UPDATE reviews SET state='due',stage='judge',next_due=? WHERE posting_id=?").run(T0, id);
    }
  }
  return db;
}

const PROPOSALS_SQL = `CREATE TABLE IF NOT EXISTS proposals (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('fact','company_exclusion','screening_rule')),
  status TEXT NOT NULL CHECK (status IN ('needs_draft','pending','applying','accepted','rejected','superseded','failed')),
  group_key TEXT NOT NULL, evidence_key TEXT NOT NULL,
  answer_ids_json TEXT NOT NULL, scope_json TEXT NOT NULL,
  payload_json TEXT, drafted_by TEXT,
  preview_json TEXT, preview_hash TEXT, preview_exact INTEGER,
  target_file TEXT, before_hash TEXT, after_hash TEXT, recheck_json TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, decided_at TEXT, decided_note TEXT,
  recheck_plan_json TEXT,
  UNIQUE (kind, evidence_key)
)`;
// Migration 014 (lane A) creates this table; these tests create it themselves.
function proposalsTable(db) { db.exec(PROPOSALS_SQL); }
function insertApplying(db, id, plan, { now = at(0.5) } = {}) {
  db.prepare(`INSERT INTO proposals (id,kind,status,group_key,evidence_key,answer_ids_json,scope_json,target_file,created_at,updated_at,recheck_plan_json)
    VALUES (?,'fact','applying',?,?,'[]','{}','facts.json',?,?,?)`).run(id, `g-${id}`, `e-${id}`, now, now, JSON.stringify(plan));
}
const proposal = (db, id) => db.prepare('SELECT * FROM proposals WHERE id=?').get(id);

// ------------------------------------------------------------------ witness and diff

test('[LC] snapshotDependencyWitness records the input state and the whole-array runtime hashes', () => {
  assert.deepEqual(w0.state, inputState(in0));
  assert.equal(w0.facts, dependencyHash(FACTS));
  assert.equal(w0.rules, dependencyHash(RULES));
  assert.deepEqual(w0.constraints, ['degree']);
  // Reordering facts changes the runtime hash (the prompt renders them in order) but not the per-id map.
  const reordered = snapshotDependencyWitness(reviewInputs({ facts: [...FACTS].reverse() }));
  assert.deepEqual(reordered.state.facts, w0.state.facts);
  assert.notEqual(reordered.facts, w0.facts);
});

test('[LC] other inputs changed: throws other_inputs_changed and writes nothing', async () => {
  const db = await judgedHome({ 'p-h1': 'held', 'p-h2': 'held' });
  const before = dump(db);
  const changed = snapshotDependencyWitness(reviewInputs({ facts: F1, resume: { text: 'Other resume', hash: 'x' } }));
  assert.throws(() => applyTargetedRecheck(db, { before: w0, after: changed, affected: ['p-h1'], recheck: 'targeted', now: at(1), proposalId: 'prop-1' }),
    /other_inputs_changed/);
  assert.deepEqual(dump(db), before);
});

test('[LC] no facts/rules difference is a no-op', async () => {
  const db = await judgedHome({ 'p-h1': 'held' });
  const before = dump(db);
  const report = applyTargetedRecheck(db, { before: w0, after: w0, affected: ['p-h1'], recheck: 'targeted', now: at(1), proposalId: 'prop-1' });
  assert.equal(report.noop, true);
  assert.deepEqual(report.requeued, []);
  assert.deepEqual(dump(db), before);
});

// ------------------------------------------------------------------ fact accept, targeted

test('[LC] fact accept (targeted) re-queues only the listed held review; others keep state, rebased and aliased', async () => {
  const db = await judgedHome({ 'p-h1': 'held', 'p-h2': 'held', 'p-h3': 'held' });
  const original = deps(db, 'p-h2');
  const report = applyTargetedRecheck(db, { before: w0, after: w1, affected: ['p-h1'], recheck: 'targeted', now: at(1), proposalId: 'prop-1' });
  assert.deepEqual(report.requeued, ['p-h1']);
  assert.deepEqual(report.kept, ['p-h2', 'p-h3']);
  assert.deepEqual([reviewOf(db, 'p-h1').state, reviewOf(db, 'p-h1').stage], ['due', 'judge']);
  const requeued = deps(db, 'p-h1');
  assert.equal(requeued.invalidated, true);
  assert.deepEqual(requeued.inputs, w1.state);
  assert.equal(requeued.depAliases, undefined);
  assert.equal(requeued.keptByProposal, undefined);
  assert.deepEqual(replanLogs(db, 'p-h1').at(-1), { reason: 'proposal accepted', proposalId: 'prop-1', recheck: 'targeted' });
  for (const id of ['p-h2', 'p-h3']) {
    const row = reviewOf(db, id);
    assert.deepEqual([row.state, row.decision, row.code], ['held', 'unclear', 'missing_fact'], `${id} keeps its hold`);
    const stored = deps(db, id);
    assert.deepEqual(stored.inputs, { ...original.inputs, facts: w1.state.facts, rules: w1.state.rules }, `${id} inputs rebased`);
    assert.deepEqual(stored.depAliases, { facts: { [w0.facts]: w1.facts } }, `${id} alias h(F0) -> h(F1)`);
    assert.equal(stored.keptByProposal, 'prop-1');
    assert.deepEqual(stored.runtime, original.runtime, `${id} runtime parts (cache keys) untouched`);
    assert.deepEqual(stored.decisionRuntime, original.decisionRuntime, `${id} decision runtime untouched`);
  }
  // The next run's replan and runtime pass leave the kept rows alone.
  const j = judges({ 'p-h1': { output: JUDGMENTS.eligible } });
  await runReview({ ...runOptions(db, j), fetcher: fakeFetcher({}) });
  for (const id of ['p-h2', 'p-h3']) {
    assert.equal(reviewOf(db, id).state, 'held');
    assert.deepEqual(replanLogs(db, id), [], `${id}: no replan row`);
  }
  assert.deepEqual(calledFor(j), ['p-h1']);
});

test('[LC] a kept row later judged replays its cached judgment without a judge call; the listed row is judged fresh with the new fact', async () => {
  const db = await judgedHome({ 'p-h1': 'held', 'p-due': 'due' });
  applyTargetedRecheck(db, { before: w0, after: w1, affected: ['p-h1'], recheck: 'targeted', now: at(1), proposalId: 'prop-1' });
  assert.equal(deps(db, 'p-due').keptByProposal, 'prop-1');
  const j = judges({ 'p-h1': { output: JUDGMENTS.eligible } });
  await runReview(runOptions(db, j));
  assert.deepEqual(calledFor(j), ['p-h1'], 'only the listed row reaches the judge');
  const kept = reviewOf(db, 'p-due');
  assert.deepEqual([kept.state, kept.decision, kept.code], ['done', 'not_eligible', 'degree'], 'replayed verdict');
  assert.equal(deps(db, 'p-due').keptByProposal, 'prop-1', 'a replay is not fresh: the marker stays');
  const prompt = j.primary.calls.find((call) => call.request.postingId === 'p-h1').request.prompt;
  assert.match(prompt, /Kubernetes clusters at work/, 'the listed row sees the new fact');
  const fresh = reviewOf(db, 'p-h1');
  assert.equal(fresh.decision, 'eligible');
  assert.equal(deps(db, 'p-h1').keptByProposal, undefined);
  assert.equal(deps(db, 'p-h1').decisionRuntime.primary.facts, w1.facts);
});

test('[LC] the keptByProposal marker is cleared when the row is judged fresh', async () => {
  const db = await judgedHome({ 'p-due': 'due' });
  applyTargetedRecheck(db, { before: w0, after: w1, affected: [], recheck: 'targeted', now: at(1), proposalId: 'prop-1' });
  assert.equal(deps(db, 'p-due').keptByProposal, 'prop-1');
  // Drop the cached judgments: the next judgment is necessarily fresh.
  db.prepare("UPDATE reviews SET evidence_json='{}' WHERE posting_id='p-due'").run();
  db.prepare("DELETE FROM review_log WHERE posting_id='p-due' AND kind='llm_raw'").run();
  const j = judges({ 'p-due': { output: JUDGMENTS.undergradOnly } });
  await runReview(runOptions(db, j));
  assert.deepEqual(calledFor(j), ['p-due']);
  assert.equal(reviewOf(db, 'p-due').state, 'done');
  assert.equal(deps(db, 'p-due').keptByProposal, undefined);
});

test('[LC] an already-stale review is not rebased; the next replan re-queues it as today', async () => {
  const db = await judgedHome({ 'p-h1': 'held', 'p-h2': 'held' });
  const stale = { ...deps(db, 'p-h2'), invalidated: true };
  db.prepare("UPDATE reviews SET dep_hashes_json=? WHERE posting_id='p-h2'").run(JSON.stringify(stale));
  const report = applyTargetedRecheck(db, { before: w0, after: w1, affected: ['p-h1'], recheck: 'targeted', now: at(1), proposalId: 'prop-1' });
  assert.deepEqual(report.alreadyStale, ['p-h2']);
  assert.deepEqual(deps(db, 'p-h2'), stale);
  replan(db, { inputs: in1, now: at(1) });
  assert.equal(reviewOf(db, 'p-h2').state, 'due');
});

test('[LC] user-decided, merged and leased rows are untouched even when listed', async () => {
  const db = await judgedHome({ 'p-h1': 'held', 'p-h2': 'held', 'p-h3': 'held', 'p-due': 'due' });
  db.prepare("INSERT INTO review_log (posting_id,at,stage,kind,payload_json) VALUES ('p-h2',?,'judge','user',?)").run(T0, JSON.stringify({ decision: 'not_eligible', reason: 'no', actor: 'user' }));
  db.prepare("UPDATE postings SET merged_into='p-h1' WHERE id='p-h3'").run();
  db.prepare("UPDATE reviews SET state='leased',lease_owner='other',lease_until=? WHERE posting_id='p-due'").run(at(2));
  const before = dump(db).reviews.filter((row) => row.posting_id !== 'p-h1');
  const report = applyTargetedRecheck(db, { before: w0, after: w1, affected: ['p-h2', 'p-h3', 'p-due'], recheck: 'targeted', now: at(1), proposalId: 'prop-1' });
  assert.deepEqual(report.skipped.userDecided, ['p-h2']);
  assert.deepEqual(report.skipped.merged, ['p-h3']);
  assert.deepEqual(report.skipped.leased, ['p-due']);
  assert.deepEqual(dump(db).reviews.filter((row) => row.posting_id !== 'p-h1'), before);
});

test('[LC] two accepts map the original hash straight to the latest (no chains)', async () => {
  const db = await judgedHome({ 'p-h1': 'held', 'p-h2': 'held' });
  const original = deps(db, 'p-h2');
  applyTargetedRecheck(db, { before: w0, after: w1, affected: ['p-h1'], recheck: 'targeted', now: at(1), proposalId: 'prop-1' });
  const second = applyTargetedRecheck(db, { before: w1, after: w2, affected: [], recheck: 'targeted', now: at(1.1), proposalId: 'prop-2' });
  assert.ok(second.kept.includes('p-h2'));
  const stored = deps(db, 'p-h2');
  assert.deepEqual(stored.depAliases, { facts: { [w0.facts]: w2.facts } });
  assert.equal(stored.keptByProposal, 'prop-2');
  assert.deepEqual(stored.runtime, original.runtime);
  assert.deepEqual(stored.inputs.facts, w2.state.facts);
});

// ------------------------------------------------------------------ screening rules and settled rows

test('[LC] a screening-rule change re-queues only listed rows; eligible queued leads outside the list stay', async () => {
  const db = await judgedHome({ 'p-h1': 'held', 'p-h2': 'held', 'p-ok': 'lead', 'p-ok2': 'lead' });
  const leads = ['p-ok', 'p-ok2'].map((id) => reviewOf(db, id));
  const after = snapshotDependencyWitness(reviewInputs({ rules: RULES1 }));
  const report = applyTargetedRecheck(db, { before: w0, after, affected: ['p-h1'], recheck: 'targeted', now: at(1), proposalId: 'prop-r' });
  assert.deepEqual(report.requeued, ['p-h1']);
  assert.deepEqual(report.kept, ['p-h2']);
  assert.deepEqual(deps(db, 'p-h2').depAliases, { rules: { [w0.rules]: after.rules } });
  assert.deepEqual(['p-ok', 'p-ok2'].map((id) => reviewOf(db, id)), leads, 'leads untouched');
});

test('[LC] listed settled rows reopen through rejudge (fresh authorization); others stay settled', async () => {
  const db = await judgedHome({ 'p-neg': 'neg', 'p-neg2': 'neg' });
  const untouched = reviewOf(db, 'p-neg2');
  const report = applyTargetedRecheck(db, { before: w0, after: w1, affected: ['p-neg'], recheck: 'targeted', now: at(1), proposalId: 'prop-1' });
  assert.deepEqual(report.reopenedSettled, ['p-neg']);
  const row = reviewOf(db, 'p-neg');
  assert.deepEqual([row.state, row.stage], ['due', 'fetch']);
  assert.equal(JSON.parse(row.evidence_json).reopenAuthorization.fresh, true);
  assert.deepEqual(reviewOf(db, 'p-neg2'), untouched);
});

test('[LC] a settled row reopened by an accept is not re-queued (or logged) again by the next replan\'s input check', async () => {
  const db = await judgedHome({ 'p-neg': 'neg' });
  applyTargetedRecheck(db, { before: w0, after: w1, affected: ['p-neg'], recheck: 'targeted', now: at(1), proposalId: 'prop-1' });
  const reopened = reviewOf(db, 'p-neg');
  assert.equal(JSON.parse(reopened.dep_hashes_json).invalidated, true);
  const logs = replanLogs(db, 'p-neg').length;
  const j = judges({});
  const runtimeDeps = {};
  for (const tier of ['primary', 'escalation']) runtimeDeps[tier] = (await buildJudgeRequest({ posting: {}, snapshot: { text: '' }, sections: [], inputs: in1, adapter: j[tier], tier })).deps.parts;
  const comparison = dependencyComparison(db, in1);
  replan(db, { inputs: in1, now: at(2), runtimeDeps, comparison });
  assert.equal(replanLogs(db, 'p-neg').length, logs, 'no second replan log from the input check');
  assert.deepEqual([reviewOf(db, 'p-neg').state, reviewOf(db, 'p-neg').stage], ['due', 'fetch'], 'still a fresh fetch');
  // The runtime-dependency pass (worker.mjs, not changed here) still logs once for an invalidated row whose recorded
  // runtime parts predate the change; that row is already due, so the write changes nothing but the log.
  replanRuntimeDeps(db, { now: at(2), runtimeDeps, comparison, settled: new Set(), state: inputState(in1) });
  assert.ok(replanLogs(db, 'p-neg').length <= logs + 1);
  assert.equal(reviewOf(db, 'p-neg').state, 'due');
});

test('[LC] apply:false writes nothing and reports what apply would do', async () => {
  const db = await judgedHome({ 'p-h1': 'held', 'p-h2': 'held', 'p-neg': 'neg', 'p-due': 'due' });
  const before = dump(db);
  const options = { before: w0, after: w1, affected: ['p-h1', 'p-neg'], recheck: 'targeted', now: at(1), proposalId: 'prop-1' };
  const dry = applyTargetedRecheck(db, { ...options, apply: false });
  assert.deepEqual(dump(db), before);
  const real = applyTargetedRecheck(db, options);
  assert.deepEqual({ ...dry, dryRun: undefined }, { ...real, dryRun: undefined });
  assert.equal(dry.dryRun, true);
  assert.deepEqual(real.requeued, ['p-h1']);
  assert.deepEqual(real.reopenedSettled, ['p-neg']);
  assert.deepEqual(real.kept, ['p-due', 'p-h2']);
});

// ------------------------------------------------------------------ fallback, recheck all, broad set

test('[LC] fallback: without applyTargetedRecheck a facts change still re-queues every held review', async () => {
  const db = await judgedHome({ 'p-h1': 'held', 'p-h2': 'held', 'p-h3': 'held' });
  const j = judges({});
  await runReview(runOptions(db, j));
  for (const id of ['p-h1', 'p-h2', 'p-h3']) assert.notEqual(reviewOf(db, id).state, 'held', `${id} re-queued`);
});

test('[LC] recheck all: listed rows re-queue now, every other broad row re-queues on the next replan (no aliases)', async () => {
  const db = await judgedHome({ 'p-h1': 'held', 'p-h2': 'held', 'p-due': 'due' });
  const untouched = ['p-h2', 'p-due'].map((id) => reviewOf(db, id));
  const report = applyTargetedRecheck(db, { before: w0, after: w1, affected: ['p-h1'], recheck: 'all', now: at(1), proposalId: 'prop-1' });
  assert.deepEqual(report.requeued, ['p-h1']);
  assert.deepEqual(report.kept, []);
  assert.deepEqual(['p-h2', 'p-due'].map((id) => reviewOf(db, id)), untouched);
  const j = judges({});
  await runReview(runOptions(db, j));
  assert.notEqual(reviewOf(db, 'p-h2').state, 'held');
  assert.ok(replanLogs(db, 'p-due').length > 0, 'p-due re-queued by the runtime pass');
});

test('[LC] broadRecheckSet equals what replan + the runtime pass actually re-queue', async () => {
  const db = await judgedHome({ 'p-h1': 'held', 'p-h2': 'held', 'p-due': 'due', 'p-ok': 'lead', 'p-neg': 'neg' });
  const broad = broadRecheckSet(db, { before: w0, after: w1 });
  assert.deepEqual(broad, ['p-due', 'p-h1', 'p-h2']);
  const j = judges({});
  const runtimeDeps = {};
  for (const tier of ['primary', 'escalation']) runtimeDeps[tier] = (await buildJudgeRequest({ posting: {}, snapshot: { text: '' }, sections: [], inputs: in1, adapter: j[tier], tier })).deps.parts;
  const comparison = dependencyComparison(db, in1);
  const settled = new Set(db.prepare("SELECT posting_id FROM reviews WHERE state IN ('done','held')").all().map((row) => row.posting_id));
  const mark = db.prepare('SELECT COALESCE(MAX(id),0) n FROM review_log').get().n;
  replan(db, { inputs: in1, now: at(1), runtimeDeps, comparison });
  replanRuntimeDeps(db, { now: at(1), runtimeDeps, comparison, settled, state: inputState(in1) });
  const requeued = [...new Set(db.prepare("SELECT posting_id FROM review_log WHERE kind='replan' AND id>?").all(mark).map((row) => row.posting_id))].sort();
  assert.deepEqual(requeued, broad);
});

test('[LC] a global constraint fact change lists every open row in broad', async () => {
  const db = await judgedHome({ 'p-h1': 'held', 'p-due': 'due', 'p-ok': 'lead', 'p-neg': 'neg' });
  const after = snapshotDependencyWitness(reviewInputs({ facts: CONSTRAINT_CHANGED }));
  assert.deepEqual(broadRecheckSet(db, { before: w0, after }), ['p-due', 'p-h1', 'p-ok']);
});

test('[LC] a kept eligible lead is never a grouping source', async () => {
  const db = await judgedHome({ 'p-ok': 'lead' });
  const inC = reviewInputs({ facts: CONSTRAINT_CHANGED });
  const after = snapshotDependencyWitness(inC);
  const report = applyTargetedRecheck(db, { before: w0, after, affected: [], recheck: 'targeted', now: at(1), proposalId: 'prop-c' });
  assert.deepEqual(report.kept, ['p-ok']);
  const row = db.prepare("SELECT r.*,p.company,p.title FROM reviews r JOIN postings p ON p.id=r.posting_id WHERE r.posting_id='p-ok'").get();
  assert.equal(sourceOf(row, inputState(inC)), null);
  const { keptByProposal: _marker, ...unmarked } = JSON.parse(row.dep_hashes_json);
  assert.ok(sourceOf({ ...row, dep_hashes_json: JSON.stringify(unmarked) }, inputState(inC)), 'control: the same row without the marker would be a source');
});

// ------------------------------------------------------------------ recovery from the DB alone

test('[LC] resumeApplyingProposals is a no-op without the proposals table', async () => {
  const db = freshDb();
  assert.deepEqual(resumeApplyingProposals(db, { current: w1, now: at(1) }), []);
});

test('[LC] crash after the file rename, then review run directly: only the planned rows re-queue', async () => {
  const db = await judgedHome({ 'p-h1': 'held', 'p-h2': 'held', 'p-h3': 'held' });
  proposalsTable(db);
  insertApplying(db, 'prop-1', { before: w0, after: w1, affected: ['p-h1'], recheck: 'targeted', targetFile: 'facts.json' });
  const j = judges({ 'p-h1': { output: JUDGMENTS.eligible } });
  const receipt = await runReview(runOptions(db, j));
  assert.deepEqual(receipt.proposals_recovered, [{ id: 'prop-1', outcome: 'accepted' }]);
  assert.equal(proposal(db, 'prop-1').status, 'accepted');
  assert.deepEqual(JSON.parse(proposal(db, 'prop-1').recheck_json).requeued, ['p-h1']);
  assert.deepEqual(calledFor(j), ['p-h1']);
  for (const id of ['p-h2', 'p-h3']) {
    assert.equal(reviewOf(db, id).state, 'held');
    assert.deepEqual(replanLogs(db, id), []);
  }
});

test('[LC] recovery after a crash across two successive accepts leaves retained rows aliased; the runtime pass re-queues none', async () => {
  const db = await judgedHome({ 'p-h1': 'held', 'p-h2': 'held', 'p-due': 'due' });
  proposalsTable(db);
  const first = applyTargetedRecheck(db, { before: w0, after: w1, affected: ['p-h1'], recheck: 'targeted', now: at(1), proposalId: 'prop-1' });
  db.prepare(`INSERT INTO proposals (id,kind,status,group_key,evidence_key,answer_ids_json,scope_json,created_at,updated_at,recheck_json)
    VALUES ('prop-1','fact','accepted','g1','e1','[]','{}',?,?,?)`).run(at(1), at(1), JSON.stringify(first));
  insertApplying(db, 'prop-2', { before: w1, after: w2, affected: [], recheck: 'targeted', targetFile: 'facts.json' }, { now: at(1.5) });
  const j = judges({ 'p-h1': { output: JUDGMENTS.eligible } });
  const receipt = await runReview(runOptions(db, j, { now: at(2), inputs: () => in2 }));
  assert.deepEqual(receipt.proposals_recovered, [{ id: 'prop-2', outcome: 'accepted' }]);
  for (const id of ['p-h2', 'p-due']) {
    const stored = deps(db, id);
    assert.deepEqual(stored.depAliases, { facts: { [w0.facts]: w2.facts } }, `${id} aliased straight to the latest`);
    assert.ok(!replanLogs(db, id).some((payload) => payload.reason === 'judge dependencies changed' || payload.factsChanged), `${id} not re-queued`);
  }
  assert.equal(reviewOf(db, 'p-h2').state, 'held');
  assert.equal(reviewOf(db, 'p-due').decision, 'not_eligible', 'p-due replayed, no judge call');
  assert.deepEqual(calledFor(j), ['p-h1']);
});

test('[LC] recovery: files back at the before state -> pending; files at neither -> failed (broad re-queue as today)', async () => {
  const db = await judgedHome({ 'p-h1': 'held', 'p-h2': 'held' });
  proposalsTable(db);
  insertApplying(db, 'prop-a', { before: w0, after: w1, affected: ['p-h1'], recheck: 'targeted', targetFile: 'facts.json' });
  assert.deepEqual(resumeApplyingProposals(db, { current: w0, now: at(1) }), [{ id: 'prop-a', outcome: 'pending' }]);
  assert.equal(proposal(db, 'prop-a').status, 'pending');
  db.prepare("UPDATE proposals SET status='applying' WHERE id='prop-a'").run();
  const before = dump(db);
  assert.deepEqual(resumeApplyingProposals(db, { current: w2, now: at(1) }), [{ id: 'prop-a', outcome: 'failed' }]);
  assert.equal(proposal(db, 'prop-a').status, 'failed');
  assert.deepEqual(dump(db).reviews, before.reviews, 'no rows rebased');
});

test('[LC] recovery leaves an applying company exclusion to the proposals commands', async () => {
  const db = await judgedHome({ 'p-h1': 'held' });
  proposalsTable(db);
  db.prepare(`INSERT INTO proposals (id,kind,status,group_key,evidence_key,answer_ids_json,scope_json,target_file,created_at,updated_at,recheck_plan_json)
    VALUES ('prop-x','company_exclusion','applying','g-x','e-x','[]','{}','profile/company-overrides.json',?,?,?)`)
    .run(at(0.5), at(0.5), JSON.stringify({ before: null, after: null, affected: ['p-h1'], recheck: 'targeted', targetFile: 'profile/company-overrides.json' }));
  const before = dump(db);
  assert.deepEqual(resumeApplyingProposals(db, { current: w0, now: at(1) }), []);
  assert.equal(proposal(db, 'prop-x').status, 'applying');
  assert.deepEqual(dump(db).reviews, before.reviews);
});

// ------------------------------------------------------------------ the per-home lock and the startup handshake

async function lockHome() {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cj-lc-lock-'));
  return { file: path.join(directory, 'proposals.lock'), cleanup: () => rm(directory, { recursive: true, force: true }) };
}

test('[LC] lock busy for the whole wait: the run skips recovery, replan and the runtime pass, with a warning', async () => {
  const { file, cleanup } = await lockHome();
  try {
    const db = await judgedHome({ 'p-h1': 'held', 'p-due': 'due' });
    proposalsTable(db);
    insertApplying(db, 'prop-1', { before: w0, after: w1, affected: ['p-h1'], recheck: 'targeted', targetFile: 'facts.json' });
    const release = acquireProposalsLock(file);
    assert.ok(release);
    try {
      const before = { h1: deps(db, 'p-h1'), due: deps(db, 'p-due') };
      const j = judges({});
      const receipt = await runReview(runOptions(db, j, { proposalsLockFile: file, proposalsLockWaitMs: 0, inputs: () => in1 }));
      assert.ok(receipt.warnings.some((warning) => /proposals\.lock/.test(warning)), 'warning names the lock');
      assert.equal(proposal(db, 'prop-1').status, 'applying', 'recovery skipped');
      assert.equal(reviewOf(db, 'p-h1').state, 'held', 'replan skipped: the held row is not re-queued');
      assert.deepEqual(replanLogs(db, 'p-h1'), []);
      assert.ok(!replanLogs(db, 'p-due').some((payload) => payload.reason === 'judge dependencies changed'), 'runtime pass skipped');
      assert.equal(deps(db, 'p-h1').invalidated, before.h1.invalidated);
    } finally { release(); }
  } finally { await cleanup(); }
});

test('[LC] startup handshake: an accept landing between run start and replan sees the lock, then the active run', async () => {
  const { file, cleanup } = await lockHome();
  try {
    const db = await judgedHome({ 'p-h1': 'held' });
    const seen = [];
    const inputs = () => {
      if (!seen.length) {
        // An accept trying to start now: the run holds the lock and has registered its heartbeat.
        const release = acquireProposalsLock(file);
        seen.push({ lockFree: Boolean(release), runActive: Boolean(reviewRunActive(db, at(1))) });
        release?.();
      }
      return in0;
    };
    await runReview(runOptions(db, judges({}), { proposalsLockFile: file, proposalsLockWaitMs: 0, inputs }));
    assert.deepEqual(seen[0], { lockFree: false, runActive: true });
    const after = acquireProposalsLock(file);
    assert.ok(after, 'the run released the lock');
    after();
  } finally { await cleanup(); }
});

test('[LC] reviewRunActive: a fresh scan/review heartbeat is active, an old one is not', () => {
  const db = freshDb();
  assert.equal(reviewRunActive(db, T0), false);
  db.prepare("INSERT INTO runs (run_id,kind,owner,started_at,heartbeat_at,status) VALUES ('r','scan','o',?,?,'running')").run(T0, T0);
  assert.equal(reviewRunActive(db, at(0.001)), true);
  assert.equal(reviewRunActive(db, at(1)), false);
});

// ------------------------------------------------------------------ review 1 fixes: stale rows never alias, invalidated rows never replay

test('[LC] a row recorded under other decide code (or any other recorded input) is already stale: not rebased, not aliased', async () => {
  const db = await judgedHome({ 'p-h1': 'held', 'p-h2': 'held', 'p-h3': 'held' });
  const oldCode = { ...deps(db, 'p-h2'), inputs: { ...deps(db, 'p-h2').inputs, code: 'sha256:older-decide-code' } };
  const oldPolicy = { ...deps(db, 'p-h3'), inputs: { ...deps(db, 'p-h3').inputs, policy: 'sha256:older-policy' } };
  db.prepare("UPDATE reviews SET dep_hashes_json=? WHERE posting_id='p-h2'").run(JSON.stringify(oldCode));
  db.prepare("UPDATE reviews SET dep_hashes_json=? WHERE posting_id='p-h3'").run(JSON.stringify(oldPolicy));
  const report = applyTargetedRecheck(db, { before: w0, after: w1, affected: ['p-h1'], recheck: 'targeted', now: at(1), proposalId: 'prop-1' });
  assert.deepEqual(report.alreadyStale, ['p-h2', 'p-h3']);
  assert.deepEqual(report.kept, []);
  assert.deepEqual(deps(db, 'p-h2'), oldCode);
  assert.deepEqual(deps(db, 'p-h3'), oldPolicy);
});

test('[LC] every invalidation drops depAliases and keptByProposal (replan and the runtime pass)', async () => {
  const db = await judgedHome({ 'p-h1': 'held', 'p-due': 'due' });
  applyTargetedRecheck(db, { before: w0, after: w1, affected: [], recheck: 'targeted', now: at(1), proposalId: 'prop-1' });
  for (const id of ['p-h1', 'p-due']) assert.ok(deps(db, id).depAliases && deps(db, id).keptByProposal, `fixture: ${id} kept`);
  // replan: another input (the resume) changes later -> the held row is re-queued and invalidated.
  replan(db, { inputs: reviewInputs({ facts: F1, resume: { text: 'Another resume', hash: 'x' } }), now: at(2) });
  assert.equal(deps(db, 'p-h1').invalidated, true);
  assert.equal(deps(db, 'p-h1').depAliases, undefined);
  assert.equal(deps(db, 'p-h1').keptByProposal, undefined);
  // runtime pass: the judge model changes -> the due row is invalidated.
  const other = { primary: fakeJudge({ tier: 'primary', model: 'other-model' }), escalation: fakeJudge({ tier: 'escalation', model: 'other-model' }) };
  const runtimeDeps = {};
  for (const tier of ['primary', 'escalation']) runtimeDeps[tier] = (await buildJudgeRequest({ posting: {}, snapshot: { text: '' }, sections: [], inputs: in1, adapter: other[tier], tier })).deps.parts;
  replanRuntimeDeps(db, { now: at(2), runtimeDeps, comparison: dependencyComparison(db, in1), settled: new Set(), state: inputState(in1) });
  assert.equal(deps(db, 'p-due').invalidated, true);
  assert.equal(deps(db, 'p-due').depAliases, undefined);
  assert.equal(deps(db, 'p-due').keptByProposal, undefined);
});

test('[LC] an invalidated row never replays through an alias, even if one is still stored', async () => {
  const db = await judgedHome({ 'p-due': 'due' });
  applyTargetedRecheck(db, { before: w0, after: w1, affected: [], recheck: 'targeted', now: at(1), proposalId: 'prop-1' });
  db.prepare("UPDATE reviews SET dep_hashes_json=? WHERE posting_id='p-due'").run(JSON.stringify({ ...deps(db, 'p-due'), invalidated: true }));
  const j = judges({ 'p-due': { output: JUDGMENTS.undergradOnly } });
  await runReview(runOptions(db, j));
  assert.deepEqual(calledFor(j), ['p-due'], 'judged fresh, no replay');
});

test('[LC] acquireRunLease throwing releases the proposals lock', async () => {
  const { file, cleanup } = await lockHome();
  try {
    const db = freshDb();
    db.prepare("INSERT INTO runs (run_id,kind,owner,started_at,heartbeat_at,status) VALUES ('review-dup','review','o',?,?,'ok')").run(T0, T0);
    await assert.rejects(runReview(runOptions(db, judges({}), { runId: 'review-dup', proposalsLockFile: file, proposalsLockWaitMs: 0 })));
    const release = acquireProposalsLock(file);
    assert.ok(release, 'lock released after the failed start');
    release();
  } finally { await cleanup(); }
});
