// Nightly incremental Workday read (plan 2026-12-04): a list whose last clean read was under the same rules and whose
// weekly full read is not due gets ctx.workdayIncremental (career-ops 1.40.0-cj.5; the stored plan rides along since cj.6): the provider walks only the
// newest-first stream down to two pages dated before the bound. The weekly full read is spread across nights by a
// hash of the list, so no night reads every list in full. Synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { collectCareerOpsRaw, earlyStopBound, fullReadDue, isTransientError, nightlyWalkFor, readIncrementalInput } from '../../src/integrations/careerops-scan-bridge.mjs';
import { advanceWatermarks, incrementalSettings, readPlansOf } from '../../src/funnel/seen.mjs';
import { freshDb } from '../support/funnel-v3.mjs';

const DAY = 86_400_000;
const WHOLE = JSON.stringify(['', []]);
const NOW = Date.parse('2026-12-05T03:00:00.000Z');
const { earlyStop } = incrementalSettings({});
// A list that is not due on NOW's slot, found by search so the test does not depend on the hash values.
const notDueToday = (() => {
  for (let i = 0; ; i++) if (!fullReadDue(`workday:Board ${i}`, NOW - 2 * DAY, 7, NOW)) return `workday:Board ${i}`;
})();
const input = (partition, { watermark = NOW - DAY, fullReadAt = NOW - 2 * DAY, known = ['R1'] } = {}) => ({
  known: new Map([[partition, new Set(known)]]), watermarks: watermark == null ? new Map() : new Map([[partition, watermark]]), earlyStop,
  readPlans: new Map([[partition, { streams: [WHOLE], fullReadAt }]]) });

test('defaults: the nightly walk is on for Workday, 24 h margin, one confirm page, walks capped at the 2000-row offset ceiling, full reads spread', () => {
  assert.deepEqual(earlyStop.nightlyWalk, { providers: ['workday'], marginHours: 24, confirmPages: 1, maxPostings: 2000, spreadFullReads: true });
  const custom = incrementalSettings({ scan: { incremental: { earlyStop: { nightlyWalk: { providers: [], marginHours: 48 } } } } }).earlyStop.nightlyWalk;
  assert.deepEqual(custom, { providers: [], marginHours: 48, confirmPages: 1, maxPostings: 2000, spreadFullReads: true });
  assert.throws(() => incrementalSettings({ scan: { incremental: { earlyStop: { nightlyWalk: { marginHours: -1 } } } } }), /nightlyWalk/);
  assert.throws(() => incrementalSettings({ scan: { incremental: { earlyStop: { nightlyWalk: { confirmPages: 0 } } } } }), /nightlyWalk/);
  assert.throws(() => incrementalSettings({ scan: { incremental: { earlyStop: { nightlyWalk: { maxPostings: 0 } } } } }), /nightlyWalk/);
});

test('a list with a recent clean read and a full read not due gets the walk, bound = watermark - marginHours', () => {
  assert.deepEqual(nightlyWalkFor('workday', notDueToday, input(notDueToday), NOW), { beforeMs: NOW - DAY - 24 * 3_600_000, confirmPages: 1, maxPostings: 2000, streams: [WHOLE] });
  assert.equal(nightlyWalkFor('oraclecloud', notDueToday, input(notDueToday), NOW), null, 'only listed providers');
  assert.deepEqual(nightlyWalkFor('workday', notDueToday, input(notDueToday, { known: [] }), NOW)?.confirmPages, 1, 'known ids are not needed');
});

test('a list whose last read saw a dated block after its undated rows (order:two-block) is read in full', () => {
  const marked = input(notDueToday);
  marked.readPlans.set(notDueToday, { streams: [WHOLE, 'order:two-block'], fullReadAt: NOW - 2 * DAY });
  assert.equal(nightlyWalkFor('workday', notDueToday, marked, NOW), null);
});

test('a list whose last walk passed maxPostings (order:walk-too-long) gets no walk until a full read rewrites its plan', () => {
  const marked = input(notDueToday);
  marked.readPlans.set(notDueToday, { streams: [WHOLE, 'order:walk-too-long'], fullReadAt: NOW - 2 * DAY });
  assert.equal(nightlyWalkFor('workday', notDueToday, marked, NOW), null);
});

test('a rules change (no watermark under the current rules hash) forces a full read', () => {
  assert.equal(nightlyWalkFor('workday', notDueToday, input(notDueToday, { watermark: null }), NOW), null);
});

test('no full read on record, or one older than fullReadAfterDays, forces a full read', () => {
  assert.equal(nightlyWalkFor('workday', notDueToday, input(notDueToday, { fullReadAt: null }), NOW), null);
  assert.equal(nightlyWalkFor('workday', notDueToday, input(notDueToday, { fullReadAt: NOW - 8 * DAY }), NOW), null);
  assert.equal(earlyStopBound('workday', notDueToday, input(notDueToday, { fullReadAt: NOW - 8 * DAY }), NOW), null);
});

test('weekly full reads are spread: each list is due on exactly one night in 7, about 1/7 of 652 lists per night', () => {
  const lists = Array.from({ length: 652 }, (_, i) => `workday:Board ${i}`);
  const perNight = [];
  for (let d = 0; d < 7; d++) perNight.push(lists.filter((p) => fullReadDue(p, NOW + d * DAY - 2 * DAY, 7, NOW + d * DAY)).length);
  assert.equal(perNight.reduce((a, b) => a + b, 0), 652, 'each list exactly once in 7 nights');
  for (const n of perNight) assert.ok(n > 652 / 7 * 0.6 && n < 652 / 7 * 1.4, `night load ${n}`);
  // On its night a list gets neither the walk nor the old early stop: it is read in full, which moves fullReadAt.
  const due = lists.find((p) => fullReadDue(p, NOW - 2 * DAY, 7, NOW));
  assert.equal(nightlyWalkFor('workday', due, input(due), NOW), null);
  assert.equal(earlyStopBound('workday', due, input(due), NOW), null);
  // A list fully read within the last half day is not read again on its slot.
  assert.equal(fullReadDue(due, NOW - 3_600_000, 7, NOW), false);
  // Spread off: due only by age.
  assert.equal(fullReadDue(due, NOW - 2 * DAY, 7, NOW, { spread: false }), false);
});

test('the input file carries nightlyWalk and the bridge hands the provider ctx.workdayIncremental', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cj-walk-'));
  try {
    const file = path.join(dir, 'inc.json');
    await writeFile(file, JSON.stringify({ known: { [notDueToday]: ['R1'] }, watermarks: { [notDueToday]: new Date(NOW - DAY).toISOString() },
      readPlans: { [notDueToday]: { streams: [WHOLE], fullReadAt: new Date(NOW - 2 * DAY).toISOString() } }, earlyStop }));
    const parsed = readIncrementalInput(file);
    assert.deepEqual(parsed.earlyStop.nightlyWalk, earlyStop.nightlyWalk);
    const seen = [];
    const provider = { id: 'workday', fetch: async (_entry, ctx) => { seen.push(ctx.workdayIncremental ?? null); return []; } };
    const name = notDueToday.slice('workday:'.length);
    await collectCareerOpsRaw({ portals: { tracked_companies: [{ name }] }, providers: { workday: provider },
      resolveProvider: async () => ({ provider, id: 'workday' }), makeHttpCtx: async () => ({}), sleep: async () => {},
      knownListings: parsed.known, watermarks: parsed.watermarks, readPlans: parsed.readPlans, earlyStop: parsed.earlyStop, now: () => NOW });
    assert.deepEqual(seen, [{ beforeMs: NOW - DAY - 24 * 3_600_000, confirmPages: 1, maxPostings: 2000, streams: [WHOLE] }]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// career-ops 1.40.0-cj.6: a Workday read records what its US filter discovery learned as read-plan marks
// (us-facet:<parameter>=<value id> or us-facet:none, unlocated:yes|no). The bridge stores them with the plan, the
// database keeps them, and the next night's walk gets them back in ctx.workdayIncremental.streams.
const US_STREAM = JSON.stringify(['', [['locationCountry', ['us']]]]);
const MARKED_PLAN = [US_STREAM, 'unlocated:no', 'us-facet:locationCountry=us'];

test('the walk carries the stored plan, marks included; no stored plan, no streams', () => {
  const marked = input(notDueToday);
  marked.readPlans.set(notDueToday, { streams: MARKED_PLAN, fullReadAt: NOW - 2 * DAY });
  assert.deepEqual(nightlyWalkFor('workday', notDueToday, marked, NOW)?.streams, MARKED_PLAN);
  const none = input(notDueToday);
  none.readPlans.set(notDueToday, { streams: null, fullReadAt: NOW - 2 * DAY });
  const walk = nightlyWalkFor('workday', notDueToday, none, NOW);
  assert.ok(walk && !('streams' in walk));
  // The order marks still win over the new ones.
  marked.readPlans.set(notDueToday, { streams: [...MARKED_PLAN, 'order:two-block'], fullReadAt: NOW - 2 * DAY });
  assert.equal(nightlyWalkFor('workday', notDueToday, marked, NOW), null);
  marked.readPlans.set(notDueToday, { streams: [...MARKED_PLAN, 'order:walk-too-long'], fullReadAt: NOW - 2 * DAY });
  assert.equal(nightlyWalkFor('workday', notDueToday, marked, NOW), null);
});

test('the marks persist: provider read plan -> bridge item -> list_watermarks.read_plan -> next night\'s ctx.workdayIncremental.streams', async () => {
  const name = notDueToday.slice('workday:'.length);
  const reads = [];
  const provider = { id: 'workday', fetch: async (_entry, ctx) => {
    reads.push(ctx.workdayIncremental ?? null);
    const jobs = [];
    Object.defineProperty(jobs, 'collection', { value: { status: 'early_stopped' }, enumerable: false });
    Object.defineProperty(jobs, 'readPlan', { value: { streams: MARKED_PLAN }, enumerable: false });
    return jobs;
  } };
  const night = async (readPlans, watermarks) => collectCareerOpsRaw({ portals: { tracked_companies: [{ name }] }, providers: { workday: provider },
    resolveProvider: async () => ({ provider, id: 'workday' }), makeHttpCtx: async () => ({}), sleep: async () => {},
    knownListings: new Map([[notDueToday, new Set(['R1'])]]), watermarks, readPlans, earlyStop, now: () => NOW });
  const first = await night(new Map([[notDueToday, { streams: [WHOLE], fullReadAt: NOW - 2 * DAY }]]), new Map([[notDueToday, NOW - DAY]]));
  assert.deepEqual(reads[0].streams, [WHOLE]);
  const item = first.partitions.find((p) => p.partition === notDueToday);
  assert.deepEqual(item.readPlan, MARKED_PLAN);
  const db = freshDb();
  const startedAt = new Date(NOW - DAY).toISOString();
  const fullReadAt = new Date(NOW - 2 * DAY).toISOString();
  db.prepare('INSERT INTO list_watermarks (source,partition,completed_at,run_id,read_plan,full_read_at) VALUES (?,?,?,?,?,?)')
    .run('careerops', notDueToday, fullReadAt, 'scan-0', JSON.stringify([WHOLE]), fullReadAt);
  assert.equal(advanceWatermarks(db, { runId: 'scan-1', startedAt, sources: [{ source: 'careerops', ...item, status: 'empty', rawCount: 0 }], ingested: new Set() }), 1);
  const stored = readPlansOf(db, 'careerops', { [notDueToday]: startedAt });
  assert.deepEqual(stored[notDueToday], { streams: MARKED_PLAN, fullReadAt });
  // The next night reads the plan the way the input file hands it over.
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cj-walk-'));
  try {
    const file = path.join(dir, 'inc.json');
    await writeFile(file, JSON.stringify({ known: { [notDueToday]: ['R1'] }, watermarks: { [notDueToday]: startedAt }, readPlans: stored, earlyStop }));
    const parsed = readIncrementalInput(file);
    await night(parsed.readPlans, parsed.watermarks);
    assert.deepEqual(reads[1].streams, MARKED_PLAN);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// career-ops 1.40.0-cj.7: a read that is not a walk gets the stored plan too (ctx.workdayStoredPlan), with the walk's
// confirmPages. A keyword-only full read checks no list order, so the provider carries a received order:two-block
// forward instead of dropping it (live diagnosis 2026-12-05: lists swung between a walk and a full read).
test('a full read gets the stored plan and the walk confirmPages (ctx.workdayStoredPlan); a walk gets it in ctx.workdayIncremental', async () => {
  const name = notDueToday.slice('workday:'.length);
  const seen = [];
  const provider = { id: 'workday', fetch: async (_entry, ctx) => { seen.push({ walk: ctx.workdayIncremental ?? null, stored: ctx.workdayStoredPlan ?? null }); return []; } };
  const night = (readPlans) => collectCareerOpsRaw({ portals: { tracked_companies: [{ name }] }, providers: { workday: provider },
    resolveProvider: async () => ({ provider, id: 'workday' }), makeHttpCtx: async () => ({}), sleep: async () => {},
    knownListings: new Map([[notDueToday, new Set(['R1'])]]), watermarks: new Map([[notDueToday, NOW - DAY]]), readPlans, earlyStop, now: () => NOW });
  const twoBlock = [...MARKED_PLAN, 'order:two-block'];
  await night(new Map([[notDueToday, { streams: twoBlock, fullReadAt: NOW - 2 * DAY }]]));
  assert.deepEqual(seen[0], { walk: null, stored: { streams: twoBlock, confirmPages: 1 } }, 'marked list: full read with the stored plan');
  await night(new Map([[notDueToday, { streams: MARKED_PLAN, fullReadAt: NOW - 8 * DAY }]]));
  assert.deepEqual(seen[1], { walk: null, stored: { streams: MARKED_PLAN, confirmPages: 1 } }, 'full read due: the stored plan too');
  await night(new Map([[notDueToday, { streams: MARKED_PLAN, fullReadAt: NOW - 2 * DAY }]]));
  assert.equal(seen[2].stored, null, 'a walk carries the plan in ctx.workdayIncremental');
  assert.deepEqual(seen[2].walk.streams, MARKED_PLAN);
  await night(new Map());
  assert.deepEqual(seen[3], { walk: null, stored: null }, 'no stored plan, nothing handed over');
});

// A refused redirect (wd1 lists sent to the Workday outage page, 2026-12-05) is a definite answer: the same request
// is redirected again, so the bridge does not retry it, and the error it stores names the redirect.
test('a refused redirect is not retried and its error names the redirect', async () => {
  const refused = () => new TypeError('fetch failed: unexpected redirect (HTTP 302 to https://wd1.myworkdaysite.com/wday/drs/outage)', { cause: new Error('unexpected redirect') });
  assert.equal(isTransientError(refused()), false);
  assert.equal(isTransientError(Object.assign(new TypeError('fetch failed'), { cause: new Error('unexpected redirect') })), false, 'older message shape');
  assert.equal(isTransientError(new TypeError('fetch failed: ECONNRESET', { cause: Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }) })), true);
  let calls = 0;
  const provider = { id: 'workday', fetch: async () => { calls += 1; throw refused(); } };
  const result = await collectCareerOpsRaw({ portals: { tracked_companies: [{ name: 'Outage Co' }] }, providers: { workday: provider },
    resolveProvider: async () => ({ provider, id: 'workday' }), makeHttpCtx: async () => ({}), sleep: async () => {} });
  assert.equal(calls, 1);
  assert.equal(result.partitions[0].status, 'error');
  assert.match(result.partitions[0].error, /unexpected redirect \(HTTP 302 to https:\/\/wd1\.myworkdaysite\.com\/wday\/drs\/outage\)/);
});
