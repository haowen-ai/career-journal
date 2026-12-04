// The user answer log (plan loop-1203, lane A). Synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { freshDb, insertPosting, insertReview, seedApplication, T0, at } from '../support/funnel-v3.mjs';
import { writeReviewHome } from '../support/funnel-v3-fixtures.mjs';
import { memoryIO } from '../support/helpers.mjs';
import { verifyQueuedRole } from '../../src/commands/queue.mjs';
import {
  REASON_CODES, FACT_REASON_CODES, reasonCodeFor, locationKeyOf, recordAnswer, listAnswers, validateProposedFact,
} from '../../src/learning/answers.mjs';

const EVIDENCE = Object.freeze({
  question: 'Is the candidate authorized to work in the US?',
  holdFactIds: ['work-authorization'],
  function: 'analytics',
  location: { offices: [{ place: 'New York,  NY' }, { place: 'Chicago, IL' }, { place: 'chicago, il' }] },
});

function seedHeld(db, id, { code = 'missing_fact', evidence = EVIDENCE, company = 'Example Corp', state = 'held', decision = 'unclear', applicationId = null } = {}) {
  insertPosting(db, { id, company, firstSeen: T0, applicationId });
  insertReview(db, { postingId: id, state, decision, code, stage: 'deliver', holdOwner: state === 'held' ? 'user' : null });
  db.prepare('UPDATE reviews SET evidence_json=? WHERE posting_id=?').run(JSON.stringify(evidence), id);
}

test('reason codes are a fixed list; fact reason codes are a subset', () => {
  assert.deepEqual([...REASON_CODES], ['location', 'company', 'company_size', 'term', 'function', 'degree', 'graduation', 'authorization', 'availability', 'pay', 'closed', 'duplicate', 'other']);
  assert.deepEqual([...FACT_REASON_CODES], ['degree', 'graduation', 'authorization', 'availability']);
  assert.ok(Object.isFrozen(REASON_CODES) && Object.isFrozen(FACT_REASON_CODES));
  for (const code of FACT_REASON_CODES) assert.ok(REASON_CODES.includes(code));
});

test('reasonCodeFor: an explicit code wins, otherwise the hold code decides', () => {
  assert.equal(reasonCodeFor({ explicit: 'pay', holdCode: 'outside_area' }), 'pay');
  const derived = {
    outside_area: 'location', term_or_area: 'term', company_limit: 'company', company_cap: 'company', company_cap_monthly: 'company',
    company_small: 'company_size', function_out_of_scope: 'function', user_review: 'function', degree: 'degree', graduation: 'graduation',
    authorization: 'authorization', closed_verified: 'closed', browser_review: 'other', missing_fact: 'other',
  };
  for (const [holdCode, code] of Object.entries(derived)) assert.equal(reasonCodeFor({ holdCode }), code, holdCode);
  assert.equal(reasonCodeFor({}), 'other');
  assert.equal(reasonCodeFor({ holdCode: 'missing_fact', holdFactIds: ['work-authorization'] }), 'authorization');
  assert.equal(reasonCodeFor({ holdCode: 'missing_fact', holdFactIds: ['graduation-date'] }), 'graduation');
  assert.equal(reasonCodeFor({ holdCode: 'missing_fact', holdFactIds: ['python'] }), 'other');
  assert.throws(() => reasonCodeFor({ explicit: 'nearby' }), /reason code nearby is not one of: location, company, .*other/);
});

test('locationKeyOf sorts, dedupes and normalizes office places', () => {
  assert.equal(locationKeyOf(EVIDENCE), 'chicago, il; new york, ny');
  assert.equal(locationKeyOf({ location: { offices: [], alternatives: [{ offices: [{ place: 'Seattle, WA' }] }] } }), 'seattle, wa');
  assert.equal(locationKeyOf({}), null);
  assert.equal(locationKeyOf(null), null);
  assert.equal(locationKeyOf({ location: { offices: [{ place: '  ' }] } }), null);
});

test('validateProposedFact checks id, polarity and statement', () => {
  assert.deepEqual(validateProposedFact({ id: 'us-work-auth', polarity: 'has', statement: ' Authorized to work in the US ' }),
    { id: 'us-work-auth', polarity: 'has', statement: 'Authorized to work in the US' });
  assert.deepEqual(validateProposedFact({ id: 'grad', polarity: 'constraint', statement: 'Graduates in 2028', value: { year: 2028 } }),
    { id: 'grad', polarity: 'constraint', statement: 'Graduates in 2028', value: { year: 2028 } });
  assert.throws(() => validateProposedFact({ id: 'Bad Id', polarity: 'has', statement: 's' }), /fact id/);
  assert.throws(() => validateProposedFact({ id: '-x', polarity: 'has', statement: 's' }), /fact id/);
  assert.throws(() => validateProposedFact({ id: 'x', polarity: 'maybe', statement: 's' }), /fact polarity must be one of has, lacks, constraint, unconfirmed/);
  assert.throws(() => validateProposedFact({ id: 'x', polarity: 'has', statement: ' ' }), /fact statement/);
});

test('recordAnswer writes one row and listAnswers filters it; history rows only on request', () => {
  const db = freshDb();
  seedHeld(db, 'p-1'); seedHeld(db, 'p-2', { company: 'Other Co', code: 'outside_area' });
  const first = recordAnswer(db, { postingId: 'p-1', source: 'review_resolve', actor: 'user', decision: 'skip', reason: 'no sponsorship needed',
    reasonCode: 'authorization', holdCode: 'missing_fact', question: EVIDENCE.question, holdFactIds: ['work-authorization'], company: 'Example Corp',
    locationKey: 'chicago, il', functionValue: 'analytics', proposedFact: { id: 'work-authorization', polarity: 'has', statement: 'Authorized' }, now: at(1) });
  recordAnswer(db, { postingId: 'p-2', source: 'queue_verify', actor: 'apply', decision: 'apply', reason: 'fine', reasonCode: 'location', holdCode: 'outside_area', company: 'Other Co', now: at(2) });
  db.prepare("INSERT INTO user_answers(id,posting_id,answered_at,source,actor,decision,reason,detect_eligible) VALUES ('h-1','p-1',?,'history','user','skip','old',0)").run(T0);
  assert.equal(typeof first, 'string');
  const all = listAnswers(db, {});
  assert.deepEqual(all.map((row) => row.postingId), ['p-2', 'p-1'], 'newest first, history left out');
  const row = all[1];
  assert.deepEqual({ ...row, id: undefined }, { id: undefined, postingId: 'p-1', applicationId: null, answeredAt: at(1), source: 'review_resolve', actor: 'user', decision: 'skip',
    reason: 'no sponsorship needed', reasonCode: 'authorization', holdCode: 'missing_fact', question: EVIDENCE.question, holdFactIds: ['work-authorization'],
    company: 'Example Corp', locationKey: 'chicago, il', functionValue: 'analytics', proposedFact: { id: 'work-authorization', polarity: 'has', statement: 'Authorized' },
    reviewLogId: null, detectEligible: true });
  assert.equal(listAnswers(db, { includeHistory: true }).length, 3);
  assert.deepEqual(listAnswers(db, { reasonCode: 'location' }).map((r) => r.postingId), ['p-2']);
  assert.deepEqual(listAnswers(db, { company: 'other co' }).map((r) => r.postingId), ['p-2']);
  assert.deepEqual(listAnswers(db, { factId: 'work-authorization' }).map((r) => r.postingId), ['p-1']);
  assert.deepEqual(listAnswers(db, { holdCode: 'outside_area' }).map((r) => r.postingId), ['p-2']);
  assert.deepEqual(listAnswers(db, { since: at(2) }).map((r) => r.postingId), ['p-2']);
  assert.equal(listAnswers(db, { limit: 1 }).length, 1);
  assert.throws(() => recordAnswer(db, { postingId: 'p-1', source: 'review_resolve', actor: 'user', decision: 'maybe', reason: 'r', now: at(1) }), /decision/);
  assert.throws(() => recordAnswer(db, { postingId: 'p-1', source: 'review_resolve', actor: 'user', decision: 'skip', reason: 'r', reasonCode: 'nearby', now: at(1) }), /reason code/);
  assert.throws(() => recordAnswer(db, { postingId: 'p-1', source: 'review_resolve', actor: 'user', decision: 'skip', reason: 'r', proposedFact: { id: 'x', polarity: 'no', statement: 's' }, now: at(1) }), /polarity/);
});

test('queue verify by the user or an apply session records one answer per posting; coordinator and audit record none', () => {
  const db = freshDb();
  const lead = (company, postingIds, evidence = EVIDENCE) => {
    // The application's own posting gets a review; a second requisition of the same lead is added as its own posting.
    const app = seedApplication(db, { company, role: `Analyst ${company}` });
    const own = db.prepare('SELECT id FROM postings WHERE application_id=?').get(app.id).id;
    insertReview(db, { postingId: own, state: 'done', decision: 'eligible', code: 'outside_area', stage: 'deliver' });
    db.prepare('UPDATE reviews SET evidence_json=? WHERE posting_id=?').run(JSON.stringify(evidence), own);
    for (const id of postingIds.slice(1)) seedHeld(db, id, { company, code: 'outside_area', state: 'done', decision: 'eligible', applicationId: app.id, evidence });
    app.postings = [own, ...postingIds.slice(1)];
    return app;
  };
  const user = lead('Example Corp', ['p-u1', 'p-u2']);
  verifyQueuedRole(db, { id: user.id, result: 'skip', reason: 'too far away', actor: 'user', reasonCode: 'location',
    factId: 'no-relocation', factStatement: 'Will not relocate', factPolarity: 'constraint' }, at(1));
  const rows = listAnswers(db, {});
  assert.deepEqual(rows.map((row) => row.postingId).sort(), [...user.postings].sort());
  for (const row of rows) {
    assert.deepEqual([row.applicationId, row.source, row.actor, row.decision, row.reason, row.reasonCode, row.holdCode, row.company, row.locationKey, row.functionValue, row.question],
      [user.id, 'queue_verify', 'user', 'skip', 'too far away', 'location', 'outside_area', 'Example Corp', 'chicago, il; new york, ny', 'analytics', EVIDENCE.question]);
    assert.deepEqual(row.proposedFact, { id: 'no-relocation', polarity: 'constraint', statement: 'Will not relocate' });
    const log = db.prepare('SELECT posting_id,kind FROM review_log WHERE id=?').get(row.reviewLogId);
    assert.deepEqual({ ...log }, { posting_id: row.postingId, kind: 'user' });
  }
  const applied = lead('Apply Co', ['p-a']);
  verifyQueuedRole(db, { id: applied.id, result: 'ok', reason: 'form is fine', actor: 'apply' }, at(2));
  const applyRow = listAnswers(db, { company: 'Apply Co' })[0];
  assert.deepEqual([applyRow.actor, applyRow.decision, applyRow.reasonCode], ['apply', 'apply', 'location']);
  const before = db.prepare('SELECT COUNT(*) n FROM user_answers').get().n;
  verifyQueuedRole(db, { id: lead('Rule Co', ['p-c']).id, result: 'skip', reason: 'rule', actor: 'coordinator' }, at(3));
  verifyQueuedRole(db, { id: lead('Audit Co', ['p-d']).id, result: 'skip', reason: 'quoted', actor: 'audit', code: 'audit_degree' }, at(3));
  verifyQueuedRole(db, { id: lead('Default Co', ['p-e']).id, result: 'skip', reason: 'rule' }, at(3));
  assert.equal(db.prepare('SELECT COUNT(*) n FROM user_answers').get().n, before);
});

test('queue verify: --reason-code and fact options only with --actor user, and are validated', () => {
  const db = freshDb();
  const lead = () => { const app = seedApplication(db, { company: 'Example Corp', role: `R ${Math.random()}` }); seedHeld(db, `p-${app.id}`, { state: 'done', decision: 'eligible', applicationId: app.id }); return app.id; };
  assert.throws(() => verifyQueuedRole(db, { id: lead(), result: 'skip', reason: 'r', actor: 'apply', reasonCode: 'location' }, at(1)), /--reason-code .*--actor user/);
  assert.throws(() => verifyQueuedRole(db, { id: lead(), result: 'skip', reason: 'r', actor: 'coordinator', factId: 'x', factStatement: 's' }, at(1)), /--fact-\* .*--actor user/);
  assert.throws(() => verifyQueuedRole(db, { id: lead(), result: 'skip', reason: 'r', actor: 'user', reasonCode: 'nearby' }, at(1)), /reason code nearby/);
  assert.throws(() => verifyQueuedRole(db, { id: lead(), result: 'skip', reason: 'r', actor: 'user', factStatement: 's' }, at(1)), /--fact-id/);
  assert.throws(() => verifyQueuedRole(db, { id: lead(), result: 'skip', reason: 'r', actor: 'user', factId: 'x', factStatement: 's', factValue: '{bad' }, at(1)), /--fact-value must be JSON/);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM applications WHERE verified_at IS NOT NULL").get().n, 0, 'nothing written');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM user_answers').get().n, 0);
});

test('queue verify: the answer and the review-log row commit together', () => {
  const db = freshDb();
  const app = seedApplication(db, { company: 'Example Corp', role: 'Analyst' });
  seedHeld(db, 'p-1', { state: 'done', decision: 'eligible', applicationId: app.id });
  db.exec("CREATE TRIGGER fail_answers BEFORE INSERT ON user_answers BEGIN SELECT RAISE(ABORT, 'forced failure'); END;");
  assert.throws(() => verifyQueuedRole(db, { id: app.id, result: 'skip', reason: 'r', actor: 'user' }, at(1)), /forced failure/);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM review_log WHERE kind='user'").get().n, 0);
  assert.equal(db.prepare('SELECT verified_at FROM applications WHERE id=?').get(app.id).verified_at, null);
});

async function withHome(run) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'cj-answers-'));
  try {
    const { setup } = await import('../../src/commands/setup.mjs');
    await setup(home, { timezone: 'UTC', email: { mode: 'skip' } });
    await writeReviewHome(home);
    const { openHomeDatabase } = await import('../../src/runtime/home.mjs');
    const { createRuntime } = await import('../../src/runtime/create-runtime.mjs');
    const { runCli } = await import('../../src/cli/main.mjs');
    const runtime = createRuntime({ root: process.cwd(), version: 'test' });
    const cli = async (...args) => {
      const io = memoryIO(); let code;
      try { code = await runCli([...args, '--home', home], io, runtime); } catch (error) { code = 1; io.stderr += error.message; }
      return { code, out: io.stdout, err: io.stderr };
    };
    const read = async (fn) => { const context = await openHomeDatabase(home); try { return fn(context.db); } finally { context.db.close(); } };
    await run({ cli, read });
  } finally { await rm(home, { recursive: true, force: true }); }
}
const answersOf = (db) => db.prepare('SELECT * FROM user_answers ORDER BY answered_at, rowid').all().map((row) => ({ ...row }));

test('review resolve records one answer with the hold as it was before delivery', () => withHome(async ({ cli, read }) => {
  await read((db) => seedHeld(db, 'p-held'));
  const result = await cli('review', 'resolve', '--posting', 'p-held', '--result', 'skip', '--reason', 'needs sponsorship');
  assert.equal(result.code, 0, result.out + result.err);
  await read((db) => {
    assert.equal(db.prepare('SELECT code FROM reviews WHERE posting_id=?').get('p-held').code, 'user_declined');
    const [answer] = answersOf(db);
    const log = db.prepare("SELECT id FROM review_log WHERE posting_id='p-held' AND kind='user'").get();
    assert.deepEqual({ ...answer, id: undefined, answered_at: undefined }, { id: undefined, answered_at: undefined, posting_id: 'p-held', application_id: null,
      source: 'review_resolve', actor: 'user', decision: 'skip', reason: 'needs sponsorship', reason_code: 'authorization', hold_code: 'missing_fact',
      question: EVIDENCE.question, hold_fact_ids_json: '["work-authorization"]', company: 'Example Corp', location_key: 'chicago, il; new york, ny',
      function_value: 'analytics', proposed_fact_json: null, review_log_id: log.id, detect_eligible: 1 });
  });
}));

test('review resolve: explicit reason code wins; unknown code and bad fact options are refused before any write', () => withHome(async ({ cli, read }) => {
  await read((db) => { seedHeld(db, 'p-1', { code: 'browser_review' }); seedHeld(db, 'p-2'); });
  const unknown = await cli('review', 'resolve', '--posting', 'p-1', '--result', 'skip', '--reason', 'r', '--reason-code', 'nearby');
  assert.notEqual(unknown.code, 0);
  assert.match(unknown.err, /reason code nearby is not one of: location, company/);
  for (const args of [['--fact-statement', 's'], ['--fact-id', 'Bad Id', '--fact-statement', 's'], ['--fact-id', 'x', '--fact-statement', 's', '--fact-polarity', 'maybe'], ['--fact-id', 'x', '--fact-statement', 's', '--fact-value', '{bad']]) {
    const bad = await cli('review', 'resolve', '--posting', 'p-1', '--result', 'skip', '--reason', 'r', ...args);
    assert.notEqual(bad.code, 0, args.join(' '));
  }
  await read((db) => { assert.equal(answersOf(db).length, 0); assert.equal(db.prepare("SELECT COUNT(*) n FROM review_log WHERE kind='user'").get().n, 0); });
  const ok = await cli('review', 'resolve', '--posting', 'p-1', '--result', 'skip', '--reason', 'too far', '--reason-code', 'location');
  assert.equal(ok.code, 0, ok.err);
  const fact = await cli('review', 'resolve', '--posting', 'p-2', '--result', 'ok', '--reason', 'I am authorized', '--fact-id', 'work-authorization',
    '--fact-statement', 'Authorized to work in the US', '--fact-value', '{"sponsorship":false}');
  assert.equal(fact.code, 0, fact.err);
  await read((db) => {
    const [first, second] = answersOf(db);
    assert.deepEqual([first.reason_code, first.hold_code], ['location', 'browser_review']);
    assert.deepEqual([second.decision, second.reason_code], ['apply', 'authorization']);
    assert.deepEqual(JSON.parse(second.proposed_fact_json), { id: 'work-authorization', polarity: 'has', statement: 'Authorized to work in the US', value: { sponsorship: false } });
  });
}));

test('review resolve: a failed answer write leaves neither the answer nor the review-log row', () => withHome(async ({ cli, read }) => {
  await read((db) => { seedHeld(db, 'p-1'); db.exec("CREATE TRIGGER fail_answers BEFORE INSERT ON user_answers BEGIN SELECT RAISE(ABORT, 'forced failure'); END;"); });
  const result = await cli('review', 'resolve', '--posting', 'p-1', '--result', 'skip', '--reason', 'r');
  assert.notEqual(result.code, 0);
  await read((db) => {
    assert.equal(db.prepare("SELECT COUNT(*) n FROM review_log WHERE kind='user'").get().n, 0);
    assert.deepEqual({ ...db.prepare('SELECT state,code FROM reviews WHERE posting_id=?').get('p-1') }, { state: 'held', code: 'missing_fact' });
  });
}));

test('review answers lists answers with filters; history only with --history', () => withHome(async ({ cli, read }) => {
  await read((db) => {
    seedHeld(db, 'p-1'); seedHeld(db, 'p-2', { code: 'outside_area', company: 'Other Co', evidence: { ...EVIDENCE, holdFactIds: [] } });
    db.prepare("INSERT INTO user_answers(id,posting_id,answered_at,source,actor,decision,reason,detect_eligible) VALUES ('h-1','p-1',?,'history','user','skip','old',0)").run(T0);
  });
  assert.equal((await cli('review', 'resolve', '--posting', 'p-1', '--result', 'skip', '--reason', 'no')).code, 0);
  assert.equal((await cli('review', 'resolve', '--posting', 'p-2', '--result', 'skip', '--reason', 'far', '--reason-code', 'location')).code, 0);
  const list = async (...args) => { const result = await cli('review', 'answers', '--json', ...args); assert.equal(result.code, 0, result.err); return JSON.parse(result.out); };
  assert.deepEqual((await list()).map((row) => row.postingId).sort(), ['p-1', 'p-2']);
  assert.equal((await list('--history')).length, 3);
  assert.deepEqual((await list('--reason-code', 'location')).map((row) => row.postingId), ['p-2']);
  assert.deepEqual((await list('--company', 'other co')).map((row) => row.postingId), ['p-2']);
  assert.deepEqual((await list('--fact', 'work-authorization')).map((row) => row.postingId), ['p-1']);
  assert.deepEqual((await list('--hold-code', 'missing_fact')).map((row) => row.postingId), ['p-1']);
  assert.equal((await list('--since', '2999-01-01')).length, 0);
  const text = await cli('review', 'answers');
  assert.equal(text.code, 0, text.err);
  assert.match(text.out, /p-2\tskip\tlocation\toutside_area\tOther Co/);
  assert.notEqual((await cli('review', 'answers', '--reason-code', 'nearby')).code, 0);
}));
