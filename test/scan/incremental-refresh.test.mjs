// Plan 2026-11-17 (docs/dev/incremental-rule-refresh.md): incremental scans re-apply changed rules, process changed or
// relisted listings, keep current records of still-listed postings through retention, and say what they did in the
// receipt. Synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { freshDb, T0, at } from '../support/funnel-v3.mjs';
import { record, PROFILE, SCREENING_POLICY } from '../support/funnel-v3-fixtures.mjs';
import { runScan } from '../../src/scan/run.mjs';
import { scanRulesHash, releaseSizeDrops, listingSignature, signatureMatches, knownListingsOf, baselinedLists } from '../../src/funnel/seen.mjs';
import { companySizes } from '../../src/review/company-size.mjs';
import { setup } from '../../src/commands/setup.mjs';
import { openHomeDatabase } from '../../src/runtime/home.mjs';
import { prune, retentionPolicy } from '../../src/retention/prune.mjs';
import { nightlyCounts, nightlyFlags, nightlySummary } from '../../src/review/summary.mjs';

const A = 'greenhouse:alpha';
const ON = { enabled: true };
const profile = { ...PROFILE, sources: { expected: ['atsBoards'], atsBoards: [{ ats: 'greenhouse', board: 'alpha' }] } };
const urlOf = (n) => `https://job-boards.greenhouse.io/alpha/jobs/${n}`;
const role = (n, extra = {}) => record({ sourceId: String(n), url: urlOf(n), partition: A, company: 'Alpha Example Co', ...extra });
const boardScan = (db, runId, now, records, { policy = SCREENING_POLICY, status = 'ok' } = {}) => runScan({ db, profile, runId, now, policy, incremental: ON,
  collect: async () => ({ sources: [{ source: 'greenhouse', partition: A, status, count: records.length, rawCount: records.length }],
    batches: [{ source: 'greenhouse', partition: A, records, rawCount: records.length }] }) });
const postingsOf = (db, company) => db.prepare('SELECT COUNT(*) n FROM postings WHERE company=?').get(company).n;

// ---- step 1: rules hash ----
test('rules hash: same inputs same hash; a reallowed company, a size, a RegExp or the search profile change it', () => {
  const base = { policy: { ...SCREENING_POLICY, direction: { allow: [/data/i] }, companySizes: companySizes({ small: ['Tiny Co'] }) }, profile: PROFILE };
  const h = scanRulesHash(base);
  assert.equal(h, scanRulesHash({ policy: { ...SCREENING_POLICY, direction: { allow: [/data/i] }, companySizes: companySizes({ small: ['Tiny Co'] }) }, profile: PROFILE }));
  assert.notEqual(h, scanRulesHash({ ...base, policy: { ...base.policy, reallowedCompanies: ['Excluded Example Co'] } }));
  assert.notEqual(h, scanRulesHash({ ...base, policy: { ...base.policy, companySizes: companySizes({ small: ['Tiny Co'], large: ['Big Co'] }) } }));
  assert.notEqual(h, scanRulesHash({ ...base, policy: { ...base.policy, direction: { allow: [/analytics/i] } } }));
  assert.notEqual(h, scanRulesHash({ ...base, profile: { search: { ...PROFILE.search, countries: ['US', 'CA'] } } }));
});

test('rules hash: a learned size that only fills an unknown keeps the hash; so does a learned flip of a company the scan never dropped', () => {
  const sizes = (decided) => ({ policy: { companySizes: companySizes({ decided }) }, profile: PROFILE });
  const h = scanRulesHash(sizes([{ company: 'Tiny Co', size: 'small' }]));
  assert.equal(h, scanRulesHash(sizes([{ company: 'Tiny Co', size: 'small' }, { company: 'New Small Co', size: 'small' }, { company: 'New Big Co', size: 'large' }])));
  // Field finding 2026-12-04: McCarthy Building Companies was decided small, then large 25 s later. The scan never dropped
  // it, so no listing was hidden; the flip changed the hash and threw away every list's early stop. A flip of a company
  // the scan did drop is in relaxedSizeDrops (scan_size_drops), tested below.
  assert.equal(h, scanRulesHash(sizes([{ company: 'Tiny Co', size: 'small' }, { company: 'Tiny Co', size: 'large' }])));
});

const lists = (db) => db.prepare('SELECT rules_hash FROM seen_baselines').all().map((row) => row.rules_hash);
test('size decisions (field finding 2026-12-04): a reset releases the dropped ids once; re-deciding them small keeps the hash and the lists', async () => {
  const db = freshDb();
  const tiny = (n) => role(n, { company: 'Tiny Co' });
  const learned = (decided) => ({ ...SCREENING_POLICY, companySizes: companySizes({ decided }) });
  const before = learned([{ company: 'Tiny Co', size: 'small', by: 'model', at: at(-1) }]);
  await boardScan(db, 'scan-1', T0, [tiny(1), tiny(2), role(3)], { policy: before });
  assert.equal((await boardScan(db, 'scan-2', at(1), [tiny(1), tiny(2), role(3)], { policy: before })).counts.skippedKnown, 3);
  // The size cache is reset (2026-11-30): Tiny Co is unknown, so its dropped ids are read again and go to review.
  const reset = learned([]);
  assert.equal(scanRulesHash({ policy: reset, profile }), scanRulesHash({ policy: before, profile }), 'no global rule change');
  const reread = await boardScan(db, 'scan-3', at(2), [tiny(1), tiny(2), role(3)], { policy: reset });
  assert.equal(reread.counts.skippedKnown, 1, 'only the released ids are classified again');
  assert.equal(postingsOf(db, 'Tiny Co'), 2);
  // The review decides Tiny Co small again (nightly size-cache growth): it settles those postings itself; the scan keeps
  // skipping and the list keeps its complete-read mark.
  const redecided = learned([{ company: 'Tiny Co', size: 'small', by: 'model', at: at(2.5) }]);
  const marks = lists(db);
  assert.equal((await boardScan(db, 'scan-4', at(3), [tiny(1), tiny(2), role(3)], { policy: redecided })).counts.skippedKnown, 3);
  assert.deepEqual(lists(db), marks);
  // Review finding: a listing first dropped after the re-decision is still released by a later correction to large.
  const dropped = await boardScan(db, 'scan-5', at(4), [tiny(1), tiny(2), role(3), tiny(4)], { policy: redecided });
  assert.equal(dropped.counts.countedOnly, 1);
  const large = learned([{ company: 'Tiny Co', size: 'small', by: 'model', at: at(2.5) }, { company: 'Tiny Co', size: 'large', by: 'user', at: at(4.5) }]);
  const corrected = await boardScan(db, 'scan-6', at(5), [tiny(1), tiny(2), role(3), tiny(4)], { policy: large });
  assert.equal(corrected.counts.skippedKnown, 3, 'id 4 is classified again');
  assert.equal(postingsOf(db, 'Tiny Co'), 3);
  assert.equal((await boardScan(db, 'scan-7', at(6), [tiny(1), tiny(2), role(3), tiny(4)], { policy: large })).counts.skippedKnown, 4, 'stable afterwards');
});

test('size decisions: a released list loses its early-stop mark; another list keeps it', async () => {
  const db = freshDb();
  const small = { ...SCREENING_POLICY, companySizes: companySizes({ decided: [{ company: 'Tiny Co', size: 'small' }] }) };
  await boardScan(db, 'scan-1', T0, [role(1, { company: 'Tiny Co' })], { policy: small });
  db.prepare("INSERT INTO seen_baselines (source,partition,run_id,completed_at,rules_hash) VALUES ('greenhouse','greenhouse:other','scan-0',?,?)").run(T0, scanRulesHash({ policy: small, profile }));
  assert.deepEqual(releaseSizeDrops(db, { ...SCREENING_POLICY, companySizes: companySizes({}) }), ['Tiny Co']);
  const marks = Object.fromEntries(db.prepare('SELECT partition,rules_hash FROM seen_baselines').all().map((row) => [row.partition, row.rules_hash]));
  assert.equal(marks[A], null);
  assert.equal(marks['greenhouse:other'], scanRulesHash({ policy: small, profile }));
  assert.equal(db.prepare('SELECT COUNT(*) n FROM seen_ids WHERE size_drop IS NOT NULL OR rules_hash IS NOT NULL').get().n, 0);
  assert.deepEqual(releaseSizeDrops(db, { ...SCREENING_POLICY, companySizes: companySizes({}) }), [], 'released once');
});

test('a rule change re-applies to known ids: a counted-only size drop becomes a stored review once, then skipping resumes', async () => {
  const db = freshDb();
  const tiny = (n) => role(n, { company: 'Tiny Co' });
  const small = { ...SCREENING_POLICY, companySizes: companySizes({ small: ['Tiny Co'] }) };
  const first = await boardScan(db, 'scan-1', T0, [tiny(1), tiny(2)], { policy: small });
  assert.equal(first.counts.countedOnly, 2);
  assert.equal(postingsOf(db, 'Tiny Co'), 0);
  const same = await boardScan(db, 'scan-2', at(1), [tiny(1), tiny(2)], { policy: small });
  assert.equal(same.counts.skippedKnown, 2, 'same rules: skipped');
  const large = { ...SCREENING_POLICY, companySizes: companySizes({ large: ['Tiny Co'] }) };
  const changed = await boardScan(db, 'scan-3', at(2), [tiny(1), tiny(2)], { policy: large });
  assert.equal(changed.counts.skippedKnown, 0, 'new rules: every known id is classified again');
  assert.equal(changed.counts.stored, 2);
  assert.equal(postingsOf(db, 'Tiny Co'), 2);
  const after = await boardScan(db, 'scan-4', at(3), [tiny(1), tiny(2)], { policy: large });
  assert.equal(after.counts.skippedKnown, 2, 'restamped: skipping resumes');
});

test('a learned size corrected in place (decided small → large) re-applies to the skipped ids', async () => {
  const db = freshDb();
  const tiny = (n) => role(n, { company: 'Tiny Co' });
  const learned = (size) => ({ ...SCREENING_POLICY, companySizes: companySizes({ decided: [{ company: 'Tiny Co', size }] }) });
  await boardScan(db, 'scan-1', T0, [tiny(1)], { policy: learned('small') });
  assert.equal((await boardScan(db, 'scan-2', at(1), [tiny(1)], { policy: learned('small') })).counts.skippedKnown, 1);
  const corrected = await boardScan(db, 'scan-3', at(2), [tiny(1)], { policy: learned('large') });
  assert.equal(corrected.counts.skippedKnown, 0);
  assert.equal(postingsOf(db, 'Tiny Co'), 1);
  assert.equal((await boardScan(db, 'scan-4', at(3), [tiny(1)], { policy: learned('large') })).counts.skippedKnown, 1, 'stable afterwards');
});

test('a partial read after a rule change leaves the unread id stale: it is classified when it is read', async () => {
  const db = freshDb();
  const tiny = (n) => role(n, { company: 'Tiny Co' });
  await boardScan(db, 'scan-1', T0, [tiny(1), tiny(2)], { policy: { ...SCREENING_POLICY, companySizes: companySizes({ small: ['Tiny Co'] }) } });
  const large = { ...SCREENING_POLICY, companySizes: companySizes({ large: ['Tiny Co'] }) };
  await boardScan(db, 'scan-2', at(1), [tiny(1)], { policy: large, status: 'partial' });
  const next = await boardScan(db, 'scan-3', at(2), [tiny(1), tiny(2)], { policy: large });
  assert.equal(next.counts.skippedKnown, 1, 'id 1 was restamped');
  assert.equal(postingsOf(db, 'Tiny Co'), 2, 'id 2 got the new rule when it was read');
});

test('pre-migration seen rows (no rules hash, no signature) are processed once and stamped', async () => {
  const db = freshDb();
  await boardScan(db, 'scan-1', T0, [role(1)]);
  db.prepare('UPDATE seen_ids SET rules_hash=NULL, signature=NULL').run();
  const second = await boardScan(db, 'scan-2', at(1), [role(1)]);
  assert.equal(second.counts.skippedKnown, 0);
  const third = await boardScan(db, 'scan-3', at(2), [role(1)]);
  assert.equal(third.counts.skippedKnown, 1);
});

// ---- step 2: changed or relisted listings ----
test('a board listing whose title or location changed is processed, then skipped again', async () => {
  const db = freshDb();
  await boardScan(db, 'scan-1', T0, [role(1), role(2)]);
  const second = await boardScan(db, 'scan-2', at(1), [role(1, { title: 'Data Science Intern, Summer 2027 (NYC)' }), role(2, { locations: ['New York, NY'] })]);
  assert.equal(second.counts.skippedKnown, 0);
  assert.equal(second.counts.stored, 2);
  const third = await boardScan(db, 'scan-3', at(2), [role(1, { title: 'Data Science Intern, Summer 2027 (NYC)' }), role(2, { locations: ['New York, NY'] })]);
  assert.equal(third.counts.skippedKnown, 2);
});

test('a Simplify listing relisted (listed false → true) is not skipped', async () => {
  const db = freshDb();
  const S = 'simplify:1';
  const simplifyProfile = { ...PROFILE, sources: { expected: [], atsBoards: [], simplify: { enabled: true, url: 'https://example.test/simplify.json' } } };
  const row = (listed) => record({ source: 'simplify', partition: S, sourceId: 'abc-1', url: 'https://jobs.example.test/1', company: 'Simplify Example Co', listed });
  const scan = (runId, now, rows) => runScan({ db, profile: simplifyProfile, runId, now, policy: SCREENING_POLICY, incremental: ON,
    collect: async () => ({ sources: [{ source: 'simplify', partition: S, status: 'ok', count: rows.length, rawCount: rows.length }],
      batches: [{ source: 'simplify', partition: S, records: rows, rawCount: rows.length }] }) });
  await scan('scan-1', T0, [row(false)]);
  assert.equal((await scan('scan-2', at(1), [row(false)])).counts.skippedKnown, 1);
  const relisted = await scan('scan-3', at(2), [row(true)]);
  assert.equal(relisted.counts.skippedKnown, 0);
  assert.equal(relisted.counts.stored, 1);
});

test('CareerOps signature: core fields plus informative locations; a placeholder or missing location is tolerated', () => {
  const co = (extra = {}) => record({ source: 'careerops', partition: 'greenhouse:Acme', ...extra });
  const full = listingSignature(co({ locations: ['Chicago, IL', 'New York, NY'] }));
  assert.ok(signatureMatches(full, listingSignature(co({ locations: ['New York, NY', 'Chicago, IL'], description: '' }))), 'order and description do not matter');
  assert.ok(signatureMatches(full, listingSignature(co({ locations: ['3 Locations'] }))), 'a Workday placeholder is uninformative');
  assert.ok(signatureMatches(full, listingSignature(co({ locations: [] }))));
  assert.ok(!signatureMatches(full, listingSignature(co({ locations: ['Bengaluru, India'] }))), 'a list-level location change is seen');
  assert.ok(!signatureMatches(full, listingSignature(co({ locations: ['Chicago, IL', 'New York, NY'], title: 'Software Engineer' }))));
  assert.ok(!signatureMatches(null, full), 'no stored signature counts as changed');
  // Full-row sources compare the whole content.
  const board = listingSignature(record());
  assert.ok(signatureMatches(board, listingSignature(record())));
  assert.ok(!signatureMatches(board, listingSignature(record({ description: 'changed' }))));
});

const CO_PROFILE = { ...PROFILE, sources: { expected: ['careerops'], atsBoards: [], careerOps: true } };
const GH = 'greenhouse:Acme';
const coRow = (n, extra = {}) => ({ ...record({ source: 'careerops', partition: GH, sourceId: `https://job-boards.greenhouse.io/acme/jobs/${n}`, url: `https://job-boards.greenhouse.io/acme/jobs/${n}`, company: 'Acme Example', ...extra }), listingId: String(n) });
const coScan = (db, runId, now, rows, { seenArgs = [], collection = 'complete', policy = SCREENING_POLICY } = {}) => runScan({ db, profile: CO_PROFILE, runId, now, policy, incremental: ON,
  collect: async (_profile, args) => {
    seenArgs.push(args);
    return { careerOpsPartitions: [GH], sources: [{ source: 'careerops', partition: GH, status: 'ok', count: rows.length, rawCount: rows.length, collection, collectionMode: collection === 'early_stopped' ? 'early_stopped' : 'full' }],
      batches: [{ source: 'careerops', partition: GH, records: rows, rawCount: rows.length }] };
  } });

test('a known CareerOps id whose title changed is deferred: skipped tonight, then read with details and early stop off', async () => {
  const db = freshDb();
  const seenArgs = [];
  await coScan(db, 'scan-1', T0, [coRow(1), coRow(2)], { seenArgs });
  await coScan(db, 'scan-2', at(1), [coRow(1), coRow(2)], { seenArgs });
  assert.deepEqual([...seenArgs[1].knownListings[GH]].sort(), ['1', '2']);
  assert.deepEqual(Object.keys(seenArgs[1].watermarks ?? {}), [GH]);
  const detailless = { description: '', completeness: { description: 'none' } };
  const deferred = await coScan(db, 'scan-3', at(2), [coRow(1, { title: 'Analyst', ...detailless }), coRow(2, detailless)], { seenArgs, collection: 'early_stopped' });
  assert.equal(deferred.counts.skippedKnown, 2, 'the changed id is not classified from a detail-less row');
  assert.equal(deferred.counts.deferredChanged, 1);
  assert.equal(deferred.counts.stored, 0);
  const next = await coScan(db, 'scan-4', at(3), [coRow(1, { title: 'Analyst Intern, Summer 2027' }), coRow(2, detailless)], { seenArgs });
  assert.deepEqual([...seenArgs[3].knownListings[GH]], ['2'], 'the deferred id is left out of the known file');
  assert.equal(seenArgs[3].watermarks, null, 'no early stop until a full read');
  assert.equal(next.counts.stored, 1);
  assert.equal(next.counts.skippedKnown, 1, 'id 2 without its description still matches');
  await coScan(db, 'scan-5', at(4), [coRow(1, { title: 'Analyst Intern, Summer 2027' }), coRow(2)], { seenArgs });
  assert.deepEqual(Object.keys(seenArgs[4].watermarks ?? {}), [GH], 'a complete read under current rules gives the watermark back');
});

test('a deferral survives a run that dies after the deferring batch: the next run gets no watermark for the list', async () => {
  const db = freshDb();
  const seenArgs = [];
  await coScan(db, 'scan-1', T0, [coRow(1), coRow(2)], { seenArgs });
  await coScan(db, 'scan-2', at(1), [coRow(1), coRow(2)], { seenArgs });
  await assert.rejects(runScan({ db, profile: CO_PROFILE, runId: 'scan-3', now: at(2), policy: SCREENING_POLICY, incremental: ON,
    collect: async (_profile, { onBatch }) => {
      onBatch({ source: 'careerops', partition: GH, records: [coRow(1, { title: 'Analyst', description: '' }), coRow(2)], rawCount: 2 });
      throw new Error('collector died');
    } }), /collector died/);
  await coScan(db, 'scan-4', at(3), [coRow(1, { title: 'Analyst Intern, Summer 2027' }), coRow(2)], { seenArgs });
  assert.equal(seenArgs.at(-1).watermarks, null, 'no early stop past the deferred id');
  assert.deepEqual([...seenArgs.at(-1).knownListings[GH]], ['2']);
});

test('rules A, a partial read under B, back to A: no early stop until the ids stamped under B are read again', async () => {
  const db = freshDb();
  const seenArgs = [];
  await coScan(db, 'scan-1', T0, [coRow(1), coRow(2)], { seenArgs });
  const b = { ...SCREENING_POLICY, reallowedCompanies: ['Somebody Else'] };
  await coScan(db, 'scan-2', at(1), [coRow(1)], { seenArgs, policy: b, collection: 'page_failed' });
  await coScan(db, 'scan-3', at(2), [coRow(2)], { seenArgs, collection: 'page_failed' });
  assert.equal(seenArgs.at(-1).watermarks, null, 'back on A, the list is not marked fully read');
  assert.deepEqual([...seenArgs.at(-1).knownListings[GH]], ['2']);
  await coScan(db, 'scan-4', at(3), [coRow(1), coRow(2)], { seenArgs });
  assert.equal(seenArgs.at(-1).watermarks, null);
  await coScan(db, 'scan-5', at(4), [coRow(1), coRow(2)], { seenArgs });
  assert.deepEqual(Object.keys(seenArgs.at(-1).watermarks ?? {}), [GH], 'a complete read under A restores it');
});

test('after a rule change the known file and watermarks wait for current-rule reads', async () => {
  const db = freshDb();
  const seenArgs = [];
  await coScan(db, 'scan-1', T0, [coRow(1), coRow(2)], { seenArgs });
  const changed = { ...SCREENING_POLICY, reallowedCompanies: ['Somebody Else'] };
  await coScan(db, 'scan-2', at(1), [coRow(1)], { seenArgs, policy: changed, collection: 'page_failed' });
  assert.equal(seenArgs[1].knownListings, null, 'stale ids are not known: their details are fetched');
  assert.equal(seenArgs[1].watermarks, null);
  await coScan(db, 'scan-3', at(2), [coRow(1), coRow(2)], { seenArgs, policy: changed });
  assert.deepEqual([...seenArgs[2].knownListings[GH]], ['1']);
  assert.equal(seenArgs[2].watermarks, null, 'the partial read did not end the refresh');
  await coScan(db, 'scan-4', at(3), [coRow(1), coRow(2)], { seenArgs, policy: changed });
  assert.deepEqual(Object.keys(seenArgs[3].watermarks ?? {}), [GH]);
  assert.deepEqual(knownListingsOf(db, 'careerops', baselinedLists(db), { rulesHash: scanRulesHash({ policy: changed, profile: CO_PROFILE }) })[GH].size, 2);
});

// ---- step 3: retention keeps current records ----
async function withHome(run) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'cj-refresh-'));
  let context;
  try {
    await setup(home, { timezone: 'UTC', email: { mode: 'skip' } });
    context = await openHomeDatabase(home);
    await run({ home, db: context.db });
  } finally {
    try { context?.db.close(); } catch { /* closed */ }
    await rm(home, { recursive: true, force: true });
  }
}

test('prune keeps the latest sighting and observation of a posting still in the latest list read; others age out', async () => {
  await withHome(async ({ home, db }) => {
    await boardScan(db, 'scan-1', T0, [role(1), role(2)]);
    const latest = await boardScan(db, 'scan-60', at(60), [role(1)]);
    assert.equal(latest.counts.skippedKnown, 1);
    await prune(db, home, { now: at(60), policy: retentionPolicy({}), dryRun: false });
    const idOf = (n) => db.prepare('SELECT posting_id FROM posting_aliases WHERE alias=?').get(`url:job-boards.greenhouse.io/alpha/jobs/${n}`)?.posting_id;
    const sightingsOf = (n) => db.prepare('SELECT COUNT(*) n FROM observation_sightings WHERE posting_id=?').get(idOf(n)).n;
    const observationsOf = (n) => db.prepare('SELECT COUNT(*) n FROM observations WHERE posting_id=?').get(idOf(n)).n;
    assert.ok(idOf(1) && idOf(2));
    assert.equal(sightingsOf(1), 1, 'still listed: its current record survives');
    assert.equal(observationsOf(1), 1);
    assert.equal(sightingsOf(2), 0, 'gone from the list: the old 45-day rule');
  });
});

test('prune keeps the current sighting when the list stays unreadable after its baseline run row expired', async () => {
  await withHome(async ({ home, db }) => {
    await boardScan(db, 'scan-1', T0, [role(1)]);
    await boardScan(db, 'scan-2', at(1), [role(1)]);
    // The list then fails for months: the baseline stays at scan-2, whose runs row retention removes after 90 days.
    await prune(db, home, { now: at(100), policy: retentionPolicy({}), dryRun: false });
    assert.equal(db.prepare("SELECT COUNT(*) n FROM runs WHERE run_id='scan-2'").get().n, 0);
    await prune(db, home, { now: at(101), policy: retentionPolicy({}), dryRun: false });
    assert.equal(db.prepare('SELECT COUNT(*) n FROM observation_sightings').get().n, 1, 'the current record survives');
  });
});

// ---- step 4 and 5: receipt numbers and health flags ----
const daily = ({ scan = {}, review = {}, sources = [] } = {}) => ({ kind: 'daily', run_id: 'daily-x', status: 'ok', stages: [
  { name: 'scan', receipt: { kind: 'scan', counts: { raw: 100, stored: 10, countedOnly: 60, new: 30, newPostings: 5, skippedKnown: 30, ...scan }, sources, ingest: [] } },
  { name: 'review', receipt: { kind: 'review', counts: { judged: 4, eligible: 1, ...review.counts }, backlog: { due: 20, actionable_due: 20, held: 0, ...review.backlog } } },
] });

test('the receipt line shows new ids, new postings and skipped known next to stored', () => {
  const counts = nightlyCounts(daily());
  assert.deepEqual([counts.newIds, counts.newPostings, counts.skippedKnown], [30, 5, 30]);
  assert.match(nightlySummary(daily(), { lang: 'zh' }), /抓取 100，新 id 30，新岗位 5，跳过已知 30，入库 10（只计数 60）/);
  assert.match(nightlySummary(daily()), /fetched 100, new ids 30, new postings 5, skipped known 30, stored 10 \(counted only 60\)/);
  assert.doesNotMatch(nightlySummary(daily(), { lang: 'zh' }), /⚠/, 'no flags on a healthy night');
});

test('health flags lead the receipt line', () => {
  const quiet = daily({ scan: { newPostings: 0 }, review: { counts: { eligible: 0 }, backlog: { actionable_due: 201 } },
    sources: Array.from({ length: 51 }, (_, i) => ({ source: 'careerops', partition: `workday:C${i}`, status: 'error', detail: 'HTTP 429' })) });
  const previous = daily({ review: { counts: { eligible: 0 } } });
  assert.deepEqual(nightlyFlags(quiet, { previous }).map((flag) => flag.code), ['no_new_postings', 'no_eligible_twice', 'backlog', 'rate_limited_lists']);
  const line = nightlySummary(quiet, { lang: 'zh', previous });
  assert.match(line, /^⚠ 新岗位 0；合格连续 2 次为 0；待审积压 201（>200）；429 限流列表 51（>50） ｜ daily-x：/);
  const edge = daily({ review: { counts: { eligible: 0 }, backlog: { actionable_due: 200 } },
    sources: Array.from({ length: 50 }, (_, i) => ({ source: 'careerops', partition: `workday:C${i}`, status: 'error', detail: 'HTTP 429' })) });
  assert.deepEqual(nightlyFlags(edge, { previous: daily() }), [], 'eligible 0 once, 200 due, 50 lists: no flag');
  assert.deepEqual(nightlyFlags(edge).map((flag) => flag.code), [], 'no previous receipt: no two-run flag');
  assert.match(nightlySummary(quiet, { previous }), /^⚠ new postings 0; eligible 0 two runs in a row; review backlog 201 \(>200\); HTTP 429 lists 51 \(>50\) \| daily-x: /);
});

// Field finding 2026-12-03: the warning fired when size resolution halted the review and nothing was judged. Eligible 0
// only counts when postings were judged, in this run and the previous one.
test('eligible 0 two runs in a row needs judged > 0 in both receipts', () => {
  const none = (judged) => daily({ review: { counts: { judged, eligible: 0 } } });
  assert.deepEqual(nightlyFlags(none(3), { previous: none(2) }).map((flag) => flag.code), ['no_eligible_twice']);
  assert.deepEqual(nightlyFlags(none(0), { previous: none(2) }), [], 'nothing judged tonight');
  assert.deepEqual(nightlyFlags(none(3), { previous: none(0) }), [], 'nothing judged in the previous run');
  assert.doesNotMatch(nightlySummary(none(0), { lang: 'zh', previous: none(0) }), /合格连续/);
});
