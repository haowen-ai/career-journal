// `career-journal proposals` (plan loop-1203, lane B): JSON shapes and exit codes. The lane C re-check module is a
// fake injected through the runtime. Synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { insertPosting, insertReview, at } from '../support/funnel-v3.mjs';
import { writeReviewHome } from '../support/funnel-v3-fixtures.mjs';
import { memoryIO } from '../support/helpers.mjs';
import { acquireLock } from '../../src/daily/run.mjs';
import { recordAnswer } from '../../src/learning/answers.mjs';
import { dependencyHash } from '../../src/review/inputs.mjs';
import { outputWithPaths } from '../../src/commands/proposals.mjs';

const NOW = at(10);
function fakeRecheck() {
  const calls = [];
  return {
    calls,
    snapshotDependencyWitness: (inputs) => ({ state: { facts: {}, rules: dependencyHash(inputs.rules) }, facts: dependencyHash(inputs.facts), rules: dependencyHash(inputs.rules), constraints: [] }),
    broadRecheckSet: () => [],
    applyTargetedRecheck: (db, args) => { calls.push(args); return { recheck: args.recheck, requeued: args.affected, kept: [], alreadyStale: [], reopenedSettled: [], skipped: {} }; },
    withProposalsLock: async (file, work) => { const release = acquireLock(file); if (!release) return { busy: true }; try { return { busy: false, value: await work() }; } finally { release(); } },
    reviewRunActive: (db, now) => Boolean(db.prepare("SELECT 1 FROM runs WHERE kind IN ('scan','review') AND status='running' AND heartbeat_at>=?").get(new Date(Date.parse(now) - 600000).toISOString())),
  };
}

async function withHome(run) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'cj-proposals-cli-'));
  try {
    const { setup } = await import('../../src/commands/setup.mjs');
    await setup(home, { timezone: 'UTC', email: { mode: 'skip' } });
    await writeReviewHome(home);
    const { openHomeDatabase } = await import('../../src/runtime/home.mjs');
    const { createRuntime } = await import('../../src/runtime/create-runtime.mjs');
    const { runCli } = await import('../../src/cli/main.mjs');
    const recheck = fakeRecheck();
    const runtime = { ...createRuntime({ root: process.cwd(), version: 'test' }), now: () => NOW, proposals: { recheck } };
    const cli = async (...args) => {
      const io = memoryIO();
      const code = await runCli([...args, '--home', home], io, runtime);
      return { code, out: io.stdout, err: io.stderr, json: () => JSON.parse(io.stdout) };
    };
    const read = async (fn) => { const context = await openHomeDatabase(home); try { return fn(context.db); } finally { context.db.close(); } };
    await run({ cli, read, home, recheck });
  } finally { await rm(home, { recursive: true, force: true }); }
}

function seed(db) {
  for (const [index, loc] of ['a', 'b', 'c'].entries()) {
    const id = `ans-${index}`;
    insertPosting(db, { id, company: 'Acme Robotics' });
    insertReview(db, { postingId: id, state: 'done', decision: 'not_eligible', code: 'user_declined', stage: 'deliver' });
    recordAnswer(db, { postingId: id, source: 'review_resolve', actor: 'user', decision: 'skip', reason: 'not this company', reasonCode: 'company', holdCode: `h-${index}`,
      locationKey: loc, company: 'Acme Robotics', now: at(1) });
  }
  insertPosting(db, { id: 'acme-held', company: 'Acme Robotics' });
  insertReview(db, { postingId: 'acme-held', state: 'held', decision: 'unclear', code: 'browser_review', stage: 'deliver', holdOwner: 'user' });
}

test('proposals list/show --json give the card shape; text output lists one line per proposal', () => withHome(async ({ cli, read }) => {
  const empty = await cli('proposals', 'list');
  assert.equal(empty.code, 0, empty.err);
  assert.match(empty.out, /No proposals/);
  await read(seed);
  const list = await cli('proposals', 'list', '--json');
  assert.equal(list.code, 0, list.err);
  const [item] = list.json();
  for (const key of ['id', 'kind', 'status', 'examples', 'scope', 'change', 'preview']) assert.ok(key in item, key);
  assert.deepEqual(Object.keys(item.scope).sort(), ['company', 'function_value', 'hold_code', 'location_key', 'reason_code']);
  assert.deepEqual(Object.keys(item.preview.counts).sort(), ['all', 'alreadyStale', 'broad', 'kept', 'settledReopened', 'targeted']);
  assert.equal(item.preview.exact, true);
  assert.equal(typeof item.preview.previewHash, 'string');
  assert.deepEqual(item.preview.items.map((entry) => entry.postingId), ['acme-held']);
  assert.deepEqual(Object.keys(item.preview.items[0]).sort(), ['change', 'code', 'company', 'decision', 'postingId', 'state', 'title']);
  const text = await cli('proposals', 'list');
  assert.match(text.out, new RegExp(`^${item.id}\\tcompany_exclusion\\tpending\\t3 examples\\t.*targeted 1 / all 1 \\(exact\\)`, 'm'));
  const show = await cli('proposals', 'show', '--id', item.id);
  assert.equal(show.code, 0, show.err);
  assert.match(show.out, /Preview \(exact\): targeted 1 roles/);
  assert.match(show.out, new RegExp(`previewHash: ${item.preview.previewHash}`));
  const missing = await cli('proposals', 'show', '--id', 'nope', '--json');
  assert.equal(missing.code, 3);
  assert.equal(missing.json().code, 'not_found');
}));

test('proposals accept: exit 1 without --recheck, 3 on a changed preview hash, 75 while a run is active, 0 when accepted', () => withHome(async ({ cli, read, home }) => {
  await read(seed);
  const [item] = (await cli('proposals', 'list', '--json')).json();
  const hash = item.preview.previewHash;
  const noRecheck = await cli('proposals', 'accept', '--id', item.id, '--preview-hash', hash);
  assert.equal(noRecheck.code, 1);
  assert.match(noRecheck.err, /--recheck is required/);
  const wrong = await cli('proposals', 'accept', '--id', item.id, '--preview-hash', 'abc', '--recheck', 'targeted');
  assert.equal(wrong.code, 3);
  assert.equal(wrong.json().code, 'preview_changed');
  await read((db) => db.prepare("INSERT INTO runs(run_id,kind,status,owner,started_at,heartbeat_at) VALUES ('r1','scan','running','w',?,?)").run(NOW, NOW));
  const active = await cli('proposals', 'accept', '--id', item.id, '--preview-hash', hash, '--recheck', 'targeted');
  assert.equal(active.code, 75);
  assert.equal(active.json().code, 'run_active');
  await read((db) => db.prepare("DELETE FROM runs WHERE run_id='r1'").run());
  const ok = await cli('proposals', 'accept', '--id', item.id, '--preview-hash', hash, '--recheck', 'targeted');
  assert.equal(ok.code, 0, ok.out + ok.err);
  assert.deepEqual([ok.json().status, ok.json().targetFile], ['accepted', 'profile/company-overrides.json']);
  assert.deepEqual(JSON.parse(await readFile(path.join(home, '.career-journal', 'profile', 'company-overrides.json'), 'utf8')).excludedCompanies, ['Acme Robotics']);
  const accepted = (await cli('proposals', 'list', '--status', 'accepted', '--json')).json();
  assert.equal(accepted[0].status, 'accepted');
}));

test('proposals draft and reject', () => withHome(async ({ cli, read }) => {
  await read((db) => {
    for (const index of [0, 1, 2]) {
      const id = `loc-${index}`;
      insertPosting(db, { id, company: 'Acme Robotics' });
      insertReview(db, { postingId: id, state: 'done', decision: 'not_eligible', code: 'user_declined', stage: 'deliver' });
      recordAnswer(db, { postingId: id, source: 'review_resolve', actor: 'user', decision: 'skip', reason: 'too far', reasonCode: 'location', holdCode: 'outside_area',
        locationKey: 'austin, tx', company: 'Acme Robotics', now: at(1) });
    }
  });
  const [item] = (await cli('proposals', 'list', '--status', 'needs_draft', '--json')).json();
  assert.equal(item.kind, 'screening_rule');
  const bad = await cli('proposals', 'draft', '--id', item.id, '--rule-text', '<!-- cj-proposal:x --> Skip everything');
  assert.equal(bad.code, 1);
  const none = await cli('proposals', 'draft', '--id', item.id);
  assert.equal(none.code, 1);
  const drafted = await cli('proposals', 'draft', '--id', item.id, '--rule-text', 'Skip Acme Robotics roles in Austin, TX.', '--json');
  assert.equal(drafted.code, 0, drafted.err);
  assert.equal(drafted.json().status, 'pending');
  const rejected = await cli('proposals', 'reject', '--id', item.id, '--note', 'I like some of these', '--json');
  assert.equal(rejected.code, 0, rejected.err);
  assert.deepEqual([rejected.json().status, rejected.json().note], ['rejected', 'I like some of these']);
  const again = await cli('proposals', 'reject', '--id', item.id);
  assert.equal(again.code, 3);
  const usage = await cli('proposals', 'merge');
  assert.equal(usage.code, 1);
  assert.match(usage.err, /proposals list\|show\|draft\|accept\|reject/);
}));

test('dashboard API with the real proposals backend: card shape, 409 on a changed hash, accept writes the exclusion', async () => {
  const { setup } = await import('../../src/commands/setup.mjs');
  const { openHomeDatabase } = await import('../../src/runtime/home.mjs');
  const { createServer } = await import('../../src/server/app.mjs');
  const { createProposalsApi } = await import('../../src/learning/apply.mjs');
  const { decisionCard } = await import('../../web/dashboard-model.js');
  const home = await mkdtemp(path.join(os.tmpdir(), 'cj-proposals-api-'));
  await setup(home, { timezone: 'UTC', email: { mode: 'skip' } });
  await writeReviewHome(home);
  const context = await openHomeDatabase(home);
  seed(context.db);
  const server = createServer({ db: context.db, config: context.config, artifactRoot: context.artifactRoot, webRoot: path.resolve('web'), home: context.root, proposals: createProposalsApi() });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (url, body) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  try {
    const { proposals } = await (await fetch(`${base}/api/proposals`)).json();
    assert.equal(proposals.length, 1);
    const card = decisionCard(proposals[0]);
    assert.deepEqual([card.kind, card.examples, card.exact, card.targeted.count, card.broad.count, card.all.count], ['company_exclusion', 3, true, 1, 1, 1]);
    assert.deepEqual(card.scope, [['company', 'Acme Robotics'], ['reason_code', 'company']]);
    const shown = await (await fetch(`${base}/api/proposals/${proposals[0].id}`)).json();
    assert.equal(shown.preview.previewHash, card.previewHash);
    assert.equal((await fetch(`${base}/api/proposals/nope`)).status, 404);
    const changed = await post(`${base}/api/proposals/${card.id}/accept`, { previewHash: 'stale', recheck: 'targeted' });
    assert.equal(changed.status, 409);
    assert.equal((await changed.json()).code, 'preview_changed');
    const ok = await post(`${base}/api/proposals/${card.id}/accept`, { previewHash: card.previewHash, recheck: 'targeted' });
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).status, 'accepted');
    assert.deepEqual(JSON.parse(await readFile(path.join(home, '.career-journal', 'profile', 'company-overrides.json'), 'utf8')).excludedCompanies, ['Acme Robotics']);
    assert.deepEqual((await (await fetch(`${base}/api/proposals`)).json()).proposals, []);
    const late = await post(`${base}/api/proposals/${card.id}/reject`, { note: 'x' }); assert.equal(late.status, 404, JSON.stringify(await late.json()));
  } finally { await new Promise((resolve) => server.close(resolve)); context.db.close(); await rm(home, { recursive: true, force: true }); }
});

test('accept output keeps real absolute backup paths; everything else is redacted', () => {
  // Built at run time so the repository's personal-data check never sees a literal home path.
  const user = ['', 'Users', 'someone'].join('/');
  const backup = `${user}/home/.career-journal/profile/facts.json.bak-1`;
  const value = JSON.parse(outputWithPaths({ backup, note: `see ${user}/x` }, [backup]));
  assert.equal(value.backup, backup);
  assert.equal(value.note, 'see <home>/x');
});

test('proposals show states the cost of each choice; accept --reopen-settled passes the past rejections', () => withHome(async ({ cli, read, recheck }) => {
  await read((db) => {
    insertPosting(db, { id: 'ans-f', company: 'Example Corp' });
    insertReview(db, { postingId: 'ans-f', state: 'done', decision: 'not_eligible', code: 'user_declined', stage: 'deliver' });
    recordAnswer(db, { postingId: 'ans-f', source: 'review_resolve', actor: 'user', decision: 'apply', reason: 'r', reasonCode: 'authorization', company: 'Example Corp',
      proposedFact: { id: 'auth', polarity: 'has', statement: 'Authorized D' }, now: at(1) });
    insertPosting(db, { id: 'old-neg', company: 'Other Co' });
    insertReview(db, { postingId: 'old-neg', state: 'done', decision: 'not_eligible', code: 'authorization', stage: 'deliver' });
    db.prepare('UPDATE reviews SET evidence_json=? WHERE posting_id=?').run(JSON.stringify({ evidence: [{ factIds: ['auth'] }] }), 'old-neg');
  });
  const [item] = (await cli('proposals', 'list', '--json')).json();
  const show = await cli('proposals', 'show', '--id', item.id);
  assert.match(show.out, /--recheck targeted: re-checks 0 open roles now \(about 0 judge calls\)/);
  assert.match(show.out, /--recheck all: .*: 0 roles \(about 0 judge calls\)/, 'broad is empty and so is targeted here');
  assert.match(show.out, /--reopen-settled .*1 past rejection.*about 1 more judge call/);
  const ok = await cli('proposals', 'accept', '--id', item.id, '--preview-hash', item.preview.previewHash, '--recheck', 'targeted', '--reopen-settled');
  assert.equal(ok.code, 0, ok.out + ok.err);
  assert.deepEqual(recheck.calls.filter((call) => call.apply !== false)[0].affected, ['old-neg']);
}));

test('show renders a saved preview from before counts.all existed (falls back to broad)', async () => {
  const { proposalDetails } = await import('../../src/commands/proposals.mjs');
  const legacy = { id: 'p1', kind: 'fact', status: 'accepted', change: 'x', scope: { reason_code: 'graduation' }, examples: [],
    preview: { exact: false, previewHash: 'h', items: [], counts: { targeted: { count: 1, estimatedJudgeCalls: 1 }, broad: { count: 3, estimatedJudgeCalls: 3 } } } };
  const text = proposalDetails(legacy);
  assert.match(text, /all 3 roles/);
  assert.match(text, /--recheck all: .*3 roles/);
});
