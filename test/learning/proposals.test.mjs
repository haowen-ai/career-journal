// Proposal preview, accept, recovery and reject against a data home (plan loop-1203, lane B). The lane C re-check
// module is replaced by a fake that records its calls. Synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { insertPosting, insertReview, at } from '../support/funnel-v3.mjs';
import { FACTS, RULES, writeReviewHome } from '../support/funnel-v3-fixtures.mjs';
import { acquireLock } from '../../src/daily/run.mjs';
import { recordAnswer } from '../../src/learning/answers.mjs';
import { createProposalsApi, acceptProposal, recoverApplying } from '../../src/learning/apply.mjs';
import { detectProposals } from '../../src/learning/detect.mjs';
import { learningSettings } from '../../src/learning/settings.mjs';
import { draftProposal, listProposals } from '../../src/learning/proposals.mjs';
import { dependencyHash, loadReviewInputs } from '../../src/review/inputs.mjs';
import { deliveryPolicy } from '../../src/review/deliver.mjs';
import { applyCompanyExclusion } from '../../src/review/exclusion-pass.mjs';

function fakeRecheck({ broad = null } = {}) {
  const calls = [];
  return {
    calls,
    RECHECK_MODES: ['targeted', 'all'],
    snapshotDependencyWitness: (inputs) => ({ state: { facts: Object.fromEntries(inputs.facts.map((fact) => [fact.id, dependencyHash(fact)])), rules: dependencyHash(inputs.rules) },
      facts: dependencyHash(inputs.facts), rules: dependencyHash(inputs.rules), constraints: [] }),
    broadRecheckSet: (db, { before, after }) => {
      if (before.facts === after.facts && before.rules === after.rules) return [];
      return broad ?? db.prepare("SELECT posting_id FROM reviews WHERE state IN ('due','held') ORDER BY posting_id").all().map((row) => row.posting_id);
    },
    applyTargetedRecheck: (db, args) => {
      calls.push(args);
      return { recheck: args.recheck, dryRun: args.apply === false, noop: false, requeued: [...args.affected], kept: ['p-kept'], rebased: ['p-kept'], alreadyStale: ['p-stale'], reopenedSettled: [], skipped: {} };
    },
    withProposalsLock: async (file, work) => {
      const release = acquireLock(file);
      if (!release) return { busy: true };
      try { return { busy: false, value: await work() }; } finally { release(); }
    },
    reviewRunActive: (db, now) => Boolean(db.prepare("SELECT 1 FROM runs WHERE kind IN ('scan','review') AND status='running' AND heartbeat_at>=?")
      .get(new Date(Date.parse(now) - 600000).toISOString())),
  };
}

const NOW = at(10);
const sha = (text) => createHash('sha256').update(text).digest('hex');

async function withHome(run) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'cj-proposals-'));
  try {
    const { setup } = await import('../../src/commands/setup.mjs');
    await setup(home, { timezone: 'UTC', email: { mode: 'skip' } });
    await writeReviewHome(home);
    const { openHomeDatabase } = await import('../../src/runtime/home.mjs');
    const context = await openHomeDatabase(home);
    const profile = path.join(home, '.career-journal', 'profile');
    const profileHashes = async () => {
      const names = (await readdir(profile)).sort();
      return Object.fromEntries(await Promise.all(names.map(async (name) => [name, sha(await readFile(path.join(profile, name), 'utf8'))])));
    };
    try { await run({ home, db: context.db, profile, profileHashes }); } finally { context.db.close(); }
  } finally { await rm(home, { recursive: true, force: true }); }
}

let seq = 0;
function answered(db, { company, reasonCode = 'company', holdCode = 'browser_review', locationKey = null, proposedFact = null, holdFactIds = [], question = null }) {
  const id = `ans-${seq += 1}`;
  insertPosting(db, { id, company });
  insertReview(db, { postingId: id, state: 'done', decision: 'not_eligible', code: 'user_declined', stage: 'deliver' });
  recordAnswer(db, { postingId: id, source: 'review_resolve', actor: 'user', decision: 'skip', reason: 'synthetic', reasonCode, holdCode, locationKey,
    company, proposedFact, holdFactIds, question, now: at(1) });
  return id;
}
function heldRow(db, id, { company = 'Other Co', code = 'missing_fact', evidence = {}, state = 'held', decision = 'unclear' } = {}) {
  insertPosting(db, { id, company });
  insertReview(db, { postingId: id, state, decision, code, stage: 'deliver', holdOwner: state === 'held' ? 'user' : null });
  db.prepare('UPDATE reviews SET evidence_json=? WHERE posting_id=?').run(JSON.stringify(evidence), id);
}
function lead(db, id, { company, skipReason = null, status = 'lead' }) {
  const appId = `app-${id}`;
  db.prepare("INSERT INTO applications (id, company, role, job_url, status, skip_reason, created_at, updated_at) VALUES (?, ?, 'Data Intern', ?, ?, ?, ?, ?)")
    .run(appId, company, `https://example.test/${id}`, status, skipReason, at(0), at(0));
  insertPosting(db, { id, company, applicationId: appId });
  insertReview(db, { postingId: id, state: 'done', decision: 'eligible', stage: 'deliver' });
  db.prepare(`INSERT INTO application_events (id, application_id, event_type, observed_at, recorded_at, title, note, source_json, status_after, content_hash)
    VALUES (?, ?, 'review_delivered', ?, ?, 'review_delivered', '', ?, NULL, ?)`).run(`ev-${id}`, appId, at(0), at(0), JSON.stringify({ actor: 'review-worker', postingId: id }), `h-${id}`);
}
const detect = (db, learning = {}) => detectProposals(db, { settings: learningSettings({ learning }), aliases: {}, now: NOW });
const companySkips = (db, company) => ['a', 'b', 'c'].forEach((loc, index) => answered(db, { company, locationKey: loc, holdCode: `h-${index}` }));

test('company exclusion: the exact preview is the set the exclusion pass settles after accept', () => withHome(async ({ home, db, profile }) => {
  const recheck = fakeRecheck();
  const api = createProposalsApi({ recheckModule: recheck });
  companySkips(db, 'Acme Robotics');
  heldRow(db, 'acme-held', { company: 'Acme Robotics', code: 'browser_review' });
  heldRow(db, 'acme-due', { company: 'ACME Robotics Inc.', code: null, state: 'due', decision: null });
  lead(db, 'acme-lead', { company: 'Acme Robotics' });
  lead(db, 'acme-hidden', { company: 'Acme Robotics', skipReason: 'own reason' });
  lead(db, 'acme-applied', { company: 'Acme Robotics', status: 'applied' });
  heldRow(db, 'other-held', { company: 'Other Co', code: 'browser_review' });
  const [item] = await api.list({ db, home, now: NOW });
  assert.equal(item.kind, 'company_exclusion');
  assert.equal(item.preview.exact, true);
  assert.deepEqual(item.preview.targeted, ['acme-due', 'acme-held', 'acme-lead']);
  assert.deepEqual(item.preview.counts, { targeted: { count: 3, estimatedJudgeCalls: 0 }, broad: { count: 3, estimatedJudgeCalls: 0 }, all: { count: 3, estimatedJudgeCalls: 0 }, settledReopened: { count: 0, estimatedJudgeCalls: 0 }, alreadyStale: 0, kept: 0 });
  const result = await api.accept({ db, home, id: item.id, previewHash: item.preview.previewHash, recheck: 'targeted', now: NOW });
  assert.equal(result.status, 'accepted');
  assert.equal(result.backup, null, 'no company-overrides.json existed');
  assert.deepEqual(JSON.parse(await readFile(path.join(profile, 'company-overrides.json'), 'utf8')), { excludedCompanies: ['Acme Robotics'] });
  assert.equal(recheck.calls.filter((call) => call.apply !== false).length, 0, 'a company exclusion runs no re-check');
  const snapshot = () => Object.fromEntries(db.prepare('SELECT r.posting_id,r.state,r.code,a.status FROM reviews r JOIN postings p ON p.id=r.posting_id LEFT JOIN applications a ON a.id=p.application_id').all()
    .map((row) => [row.posting_id, `${row.state}/${row.code}/${row.status}`]));
  const before = snapshot();
  applyCompanyExclusion(db, { now: at(11), policy: deliveryPolicy(await loadReviewInputs(home)) });
  const after = snapshot();
  assert.deepEqual(Object.keys(after).filter((id) => after[id] !== before[id]).sort(), item.preview.targeted);
}));

test('fact proposal: estimate with targeted, broad and settled reopenings apart; accept writes facts.json with a backup and passes exactly the preview ids', () => withHome(async ({ home, db, profile, profileHashes }) => {
  const recheck = fakeRecheck();
  const api = createProposalsApi({ recheckModule: recheck });
  const question = 'Is the candidate authorized to work in the US?';
  answered(db, { company: 'Example Corp', reasonCode: 'authorization', holdCode: 'missing_fact', question,
    proposedFact: { id: 'auth', polarity: 'has', statement: 'Authorized to work in the US; needs no sponsorship' } });
  heldRow(db, 'cites-hold', { evidence: { holdFactIds: ['auth'] } });
  heldRow(db, 'cites-evidence', { code: 'requirement_unclear', evidence: { evidence: [{ factIds: ['auth', 'python'] }] } });
  heldRow(db, 'same-question', { evidence: { question: ' is the candidate AUTHORIZED to work in the US ' } });
  heldRow(db, 'unrelated', { code: 'browser_review', evidence: { question: 'Other?' } });
  heldRow(db, 'settled-cites', { state: 'done', decision: 'not_eligible', code: 'authorization', evidence: { evidence: [{ factIds: ['auth'] }] } });
  const hashes = await profileHashes();
  const [item] = await api.list({ db, home, now: NOW });
  const shown = await api.show({ db, home, id: item.id, now: NOW });
  assert.deepEqual(await profileHashes(), hashes, 'list and show write no profile file');
  assert.equal(shown.preview.exact, false);
  assert.deepEqual(shown.preview.targeted, ['cites-evidence', 'cites-hold', 'same-question'], 'targeted is open rows only');
  assert.deepEqual(shown.preview.settledReopened, ['settled-cites'], 'past rejections are a separate opt-in');
  assert.deepEqual(shown.preview.counts.settledReopened, { count: 1, estimatedJudgeCalls: 1 });
  assert.deepEqual(shown.preview.counts.targeted, { count: 3, estimatedJudgeCalls: 3 });
  assert.equal(shown.preview.counts.broad.count, 4, 'every open due/held row in the fake broad set');
  assert.equal(shown.preview.counts.alreadyStale, 1);
  assert.match(shown.change, /^Fact auth \(has\): Authorized/);
  assert.ok(recheck.calls.every((call) => call.apply === false), 'preview only dry-runs the re-check');
  recheck.calls.length = 0;

  await assert.rejects(api.accept({ db, home, id: item.id, previewHash: shown.preview.previewHash, now: NOW }), /--recheck is required/);
  await assert.rejects(api.accept({ db, home, id: item.id, previewHash: 'not-the-hash', recheck: 'targeted', now: NOW }), (error) => error.code === 'preview_changed' && error.exitCode === 3);
  const original = await readFile(path.join(profile, 'facts.json'), 'utf8');
  const result = await api.accept({ db, home, id: item.id, previewHash: shown.preview.previewHash, recheck: 'targeted', now: NOW });
  assert.equal(result.status, 'accepted');
  assert.match(result.backup, /facts\.json\.bak-\d{12}-p[0-9a-f]{8}$/);
  assert.equal(await readFile(result.backup, 'utf8'), original);
  const facts = JSON.parse(await readFile(path.join(profile, 'facts.json'), 'utf8'));
  assert.deepEqual(facts.map((fact) => fact.id), FACTS.map((fact) => fact.id), 'replaced in place, order kept');
  assert.equal(facts.find((fact) => fact.id === 'auth').statement, 'Authorized to work in the US; needs no sponsorship');
  assert.ok((await readFile(path.join(profile, 'facts.json'), 'utf8')).endsWith('}\n]\n'));
  const applied = recheck.calls.filter((call) => call.apply !== false);
  assert.equal(applied.length, 1);
  assert.deepEqual(applied[0].affected, shown.preview.targeted, 'without reopenSettled the past rejections are not reopened');
  assert.equal(applied[0].recheck, 'targeted');
  assert.equal(applied[0].proposalId, item.id);
  assert.notEqual(applied[0].before.facts, applied[0].after.facts);
  const after = await api.show({ db, home, id: item.id, now: NOW });
  assert.equal(after.status, 'accepted');
  assert.deepEqual(after.recheck.kept, ['p-kept']);
  const plan = JSON.parse(db.prepare('SELECT recheck_plan_json FROM proposals WHERE id=?').get(item.id).recheck_plan_json);
  assert.deepEqual(Object.keys(plan).sort(), ['affected', 'after', 'backup', 'before', 'recheck', 'reopenSettled', 'targetFile']);
  assert.equal(plan.targetFile, 'profile/facts.json');
}));

test('reopenSettled: past rejections citing the fact are reopened only on request; the previewHash does not depend on the choice', () => withHome(async ({ home, db }) => {
  const recheck = fakeRecheck();
  const api = createProposalsApi({ recheckModule: recheck });
  answered(db, { company: 'Example Corp', reasonCode: 'authorization', proposedFact: { id: 'auth', polarity: 'has', statement: 'Authorized C' } });
  heldRow(db, 'open-cites', { evidence: { holdFactIds: ['auth'] } });
  heldRow(db, 'settled-cites', { state: 'done', decision: 'not_eligible', code: 'authorization', evidence: { evidence: [{ factIds: ['auth'] }] } });
  const [item] = await api.list({ db, home, now: NOW });
  await assert.rejects(api.accept({ db, home, id: item.id, previewHash: item.preview.previewHash, recheck: 'targeted', reopenSettled: 'yes', now: NOW }), /reopenSettled must be true or false/);
  const result = await api.accept({ db, home, id: item.id, previewHash: item.preview.previewHash, recheck: 'targeted', reopenSettled: true, now: NOW });
  assert.equal(result.reopenSettled, true);
  const applied = recheck.calls.filter((call) => call.apply !== false);
  assert.deepEqual(applied[0].affected, ['open-cites', 'settled-cites']);
  const plan = JSON.parse(db.prepare('SELECT recheck_plan_json FROM proposals WHERE id=?').get(item.id).recheck_plan_json);
  assert.equal(plan.reopenSettled, true);
}));

test('facts.json keeps its trailing-newline convention, and an unchanged fact leaves the file byte-identical', () => withHome(async ({ home, db, profile }) => {
  const recheck = fakeRecheck();
  const api = createProposalsApi({ recheckModule: recheck });
  const file = path.join(profile, 'facts.json');
  await writeFile(file, JSON.stringify(FACTS, null, 2));
  answered(db, { company: 'Example Corp', reasonCode: 'other', proposedFact: { ...FACTS.find((fact) => fact.id === 'python') } });
  const [same] = await api.list({ db, home, now: NOW });
  const before = await readFile(file, 'utf8');
  await api.accept({ db, home, id: same.id, previewHash: same.preview.previewHash, recheck: 'targeted', now: NOW });
  assert.equal(await readFile(file, 'utf8'), before, 'identical content: identical bytes');
  answered(db, { company: 'Example Corp', reasonCode: 'other', proposedFact: { id: 'excel', polarity: 'has', statement: 'Uses spreadsheets' } });
  const [added] = await api.list({ db, home, now: NOW });
  await api.accept({ db, home, id: added.id, previewHash: added.preview.previewHash, recheck: 'targeted', now: NOW });
  const text = await readFile(file, 'utf8');
  assert.ok(!text.endsWith('\n'), 'no trailing newline added');
  assert.equal(JSON.parse(text).at(-1).id, 'excel');
}));

test('screening rule: draft, preview over scope attributes, accept appends the CLI header and the sentence', () => withHome(async ({ home, db, profile, profileHashes }) => {
  const recheck = fakeRecheck({ broad: ['acme-austin', 'other-austin', 'acme-boston'] });
  const api = createProposalsApi({ recheckModule: recheck });
  const austin = { location: { offices: [{ place: 'Austin, TX' }] } };
  for (let i = 0; i < 3; i += 1) answered(db, { company: 'Acme Robotics', reasonCode: 'location', holdCode: 'outside_area', locationKey: 'austin, tx' });
  heldRow(db, 'acme-austin', { company: 'Acme Robotics', code: 'outside_area', evidence: austin });
  heldRow(db, 'acme-boston', { company: 'Acme Robotics', code: 'outside_area', evidence: { location: { offices: [{ place: 'Boston, MA' }] } } });
  heldRow(db, 'other-austin', { company: 'Other Co', code: 'outside_area', evidence: austin });
  const hashes = await profileHashes();
  const [needsDraft] = await api.list({ db, home, status: 'needs_draft', now: NOW });
  assert.equal(needsDraft.preview, null);
  draftProposal(db, { id: needsDraft.id, ruleText: 'Skip Acme Robotics roles based in Austin, TX.', now: NOW });
  const shown = await api.show({ db, home, id: needsDraft.id, now: NOW });
  assert.deepEqual(await profileHashes(), hashes, 'detect, draft and show write no profile file');
  assert.equal(shown.preview.exact, false);
  assert.deepEqual(shown.preview.targeted, ['acme-austin']);
  assert.deepEqual(shown.preview.counts.broad, { count: 3, estimatedJudgeCalls: 3 });
  await api.accept({ db, home, id: shown.id, previewHash: shown.preview.previewHash, recheck: 'all', now: NOW });
  const rules = await readFile(path.join(profile, 'screening-rules.md'), 'utf8');
  assert.ok(rules.startsWith(RULES.screening.trimEnd()));
  assert.ok(rules.endsWith(`\n\n<!-- cj-proposal:${shown.id} scope: company=Acme Robotics; location=austin, tx; code=location; hold=outside_area -->\nSkip Acme Robotics roles based in Austin, TX.\n`));
  const applied = recheck.calls.filter((call) => call.apply !== false);
  assert.deepEqual([applied[0].recheck, applied[0].affected], ['all', ['acme-austin']]);
}));

test('the "all" choice counts broad plus targeted: a matching eligible lead outside broad is not lost', () => withHome(async ({ home, db }) => {
  const recheck = fakeRecheck({ broad: [] });
  const api = createProposalsApi({ recheckModule: recheck });
  for (let i = 0; i < 3; i += 1) answered(db, { company: 'Acme Robotics', reasonCode: 'location', holdCode: 'outside_area', locationKey: 'austin, tx' });
  lead(db, 'acme-lead', { company: 'Acme Robotics' });
  db.prepare("UPDATE reviews SET code='outside_area',evidence_json=? WHERE posting_id='acme-lead'").run(JSON.stringify({ location: { offices: [{ place: 'Austin, TX' }] } }));
  const [item] = await api.list({ db, home, status: 'needs_draft', now: NOW });
  draftProposal(db, { id: item.id, ruleText: 'Skip Acme Robotics roles based in Austin, TX.', now: NOW });
  const shown = await api.show({ db, home, id: item.id, now: NOW });
  assert.deepEqual(shown.preview.targeted, ['acme-lead']);
  assert.deepEqual(shown.preview.counts.broad, { count: 0, estimatedJudgeCalls: 0 });
  assert.deepEqual(shown.preview.counts.all, { count: 1, estimatedJudgeCalls: 1 }, 'accepting all re-queues the targeted lead too');
  await api.accept({ db, home, id: item.id, previewHash: shown.preview.previewHash, recheck: 'all', now: NOW });
  assert.deepEqual(recheck.calls.filter((call) => call.apply !== false)[0].affected, ['acme-lead']);
}));

test('accept refuses: changed file (3), active run (75), nightly lock (75), held proposals lock (75), not pending', () => withHome(async ({ home, db, profile }) => {
  const recheck = fakeRecheck();
  const api = createProposalsApi({ recheckModule: recheck });
  answered(db, { company: 'Example Corp', reasonCode: 'authorization', proposedFact: { id: 'auth', polarity: 'has', statement: 'Authorized' } });
  const shown = await api.show({ db, home, id: (await api.list({ db, home, now: NOW }))[0].id, now: NOW });
  const accept = () => api.accept({ db, home, id: shown.id, previewHash: shown.preview.previewHash, recheck: 'targeted', now: NOW });

  db.prepare("INSERT INTO runs(run_id,kind,status,owner,started_at,heartbeat_at) VALUES ('r1','review','running','w',?,?)").run(NOW, NOW);
  await assert.rejects(accept(), (error) => error.code === 'run_active' && error.exitCode === 75);
  db.prepare("DELETE FROM runs WHERE run_id='r1'").run();

  const daily = acquireLock(path.join(home, '.career-journal', 'daily-lock.sqlite'));
  try { await assert.rejects(accept(), (error) => error.code === 'busy' && error.exitCode === 75); } finally { daily(); }
  const held = acquireLock(path.join(home, '.career-journal', 'proposals.lock'));
  try { await assert.rejects(accept(), (error) => error.code === 'busy' && error.exitCode === 75); } finally { held(); }

  const file = path.join(profile, 'facts.json');
  const original = await readFile(file, 'utf8');
  await writeFile(file, original.replace('Writes SQL for analytics', 'Writes SQL daily'));
  await assert.rejects(accept(), (error) => error.code === 'file_changed' && error.exitCode === 3);
  assert.equal(listProposals(db, { status: 'pending' }).length, 1, 'nothing applied');
  await writeFile(file, original);
  await accept();
  await assert.rejects(accept(), (error) => error.code === 'not_found');
}));

test('two accepts on facts.json: the second gets file_changed, both facts are never silently lost; overlapping ones are serialised', () => withHome(async ({ home, db, profile }) => {
  const recheck = fakeRecheck();
  const api = createProposalsApi({ recheckModule: recheck });
  answered(db, { company: 'Example Corp', reasonCode: 'authorization', proposedFact: { id: 'auth', polarity: 'has', statement: 'Authorized A' } });
  answered(db, { company: 'Example Corp', reasonCode: 'availability', proposedFact: { id: 'start-date', polarity: 'constraint', statement: 'Starts in May' } });
  await api.list({ db, home, now: NOW });
  const ids = listProposals(db, { status: 'pending' }).map((item) => item.id);
  const shown = await Promise.all(ids.map((id) => api.show({ db, home, id, now: NOW })));
  await api.accept({ db, home, id: shown[0].id, previewHash: shown[0].preview.previewHash, recheck: 'targeted', now: NOW });
  await assert.rejects(api.accept({ db, home, id: shown[1].id, previewHash: shown[1].preview.previewHash, recheck: 'targeted', now: NOW }), (error) => error.code === 'file_changed');
  const facts = JSON.parse(await readFile(path.join(profile, 'facts.json'), 'utf8'));
  const first = shown[0].payload.fact.id;
  assert.ok(facts.some((fact) => fact.id === first && fact.statement === shown[0].payload.fact.statement));
  assert.equal(listProposals(db, { status: 'pending' })[0].id, shown[1].id, 'the second stays pending, to be shown again');
  const again = await api.show({ db, home, id: shown[1].id, now: NOW });
  await api.accept({ db, home, id: again.id, previewHash: again.preview.previewHash, recheck: 'targeted', now: NOW });
  const both = JSON.parse(await readFile(path.join(profile, 'facts.json'), 'utf8'));
  assert.ok(['auth', 'start-date'].every((id) => both.some((fact) => fact.id === id)));

  // Overlapping accepts: one holds the lock while the other is refused busy.
  answered(db, { company: 'Example Corp', reasonCode: 'degree', proposedFact: { id: 'degree', polarity: 'constraint', statement: 'Masters, May 2028' } });
  answered(db, { company: 'Example Corp', reasonCode: 'graduation', proposedFact: { id: 'grad-year', polarity: 'has', statement: 'Graduates 2028' } });
  await api.list({ db, home, now: NOW });
  const pair = await Promise.all(listProposals(db, { status: 'pending' }).map((item) => api.show({ db, home, id: item.id, now: NOW })));
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const slow = createProposalsApi({ recheckModule: recheck, hooks: { afterFileWrite: () => gate } });
  const first2 = slow.accept({ db, home, id: pair[0].id, previewHash: pair[0].preview.previewHash, recheck: 'targeted', now: NOW });
  await new Promise((resolve) => setTimeout(resolve, 50));
  await assert.rejects(api.accept({ db, home, id: pair[1].id, previewHash: pair[1].preview.previewHash, recheck: 'targeted', now: NOW }), (error) => error.code === 'busy' && error.exitCode === 75);
  release();
  assert.equal((await first2).status, 'accepted');
}));

test('recovery of an applying proposal: file at after -> accepted with the planned re-check; file at before -> pending; neither -> failed', () => withHome(async ({ home, db, profile }) => {
  const recheck = fakeRecheck();
  const api = createProposalsApi({ recheckModule: recheck });
  answered(db, { company: 'Example Corp', reasonCode: 'authorization', proposedFact: { id: 'auth', polarity: 'has', statement: 'Authorized B' } });
  heldRow(db, 'cites', { evidence: { holdFactIds: ['auth'] } });
  const [listed] = await api.list({ db, home, now: NOW });
  const shown = await api.show({ db, home, id: listed.id, now: NOW });
  class Crash extends Error {}
  await assert.rejects(acceptProposal({ db, home, id: shown.id, previewHash: shown.preview.previewHash, recheck: 'targeted', now: NOW, recheckModule: recheck,
    hooks: { afterFileWrite: () => { throw new Crash('killed after rename'); } } }), Crash);
  assert.equal(db.prepare('SELECT status FROM proposals WHERE id=?').get(shown.id).status, 'applying');
  assert.equal(recheck.calls.filter((call) => call.apply !== false).length, 0);
  const recovered = await recoverApplying(db, home, { now: NOW, recheck });
  assert.deepEqual(recovered, [{ id: shown.id, outcome: 'accepted' }]);
  const replay = recheck.calls.filter((call) => call.apply !== false);
  assert.deepEqual(replay.map((call) => call.affected), [['cites']]);

  // At before: the crash came before the rename.
  answered(db, { company: 'Example Corp', reasonCode: 'availability', proposedFact: { id: 'start', polarity: 'has', statement: 'Starts May' } });
  await api.list({ db, home, now: NOW });
  const [next] = listProposals(db, { status: 'pending' });
  const nextShown = await api.show({ db, home, id: next.id, now: NOW });
  db.prepare("UPDATE proposals SET status='applying',after_hash='not-written',recheck_plan_json='{}' WHERE id=?").run(nextShown.id);
  assert.deepEqual(await recoverApplying(db, home, { now: NOW, recheck }), [{ id: nextShown.id, outcome: 'pending' }]);

  // Neither: hand edit after the crash.
  db.prepare("UPDATE proposals SET status='applying',after_hash='not-written',recheck_plan_json=? WHERE id=?").run(JSON.stringify({ backup: '/tmp/x.bak' }), nextShown.id);
  await writeFile(path.join(profile, 'facts.json'), '[]\n');
  assert.deepEqual(await recoverApplying(db, home, { now: NOW, recheck }), [{ id: nextShown.id, outcome: 'failed' }]);
  assert.match(db.prepare('SELECT decided_note FROM proposals WHERE id=?').get(nextShown.id).decided_note, /neither side.*backup \/tmp\/x\.bak/);
}));
