// Workday early stop needs the plan of the read that set the bound (field finding 2026-12-04, shadow test): the
// bridge hands the provider the streams of the list's last complete read and the confirm-page count, takes no bound
// for a list whose last full read is older than the configured age, and reports the plan of a clean read.
// Synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { collectCareerOpsRaw, earlyStopBound, readIncrementalInput } from '../../src/integrations/careerops-scan-bridge.mjs';
import { fetchCareerOpsRoles } from '../../src/scan/sources/careerops.mjs';
import { incrementalSettings } from '../../src/funnel/seen.mjs';

const DAY = 86_400_000;
const WHOLE = JSON.stringify(['', []]);
const job = (token) => ({ title: `Analyst ${token}`, url: `https://acme.wd5.myworkdayjobs.com/x/job/Chicago/Analyst_${token}`, location: 'Chicago, IL', listingId: token });

test('defaults: Workday lists are read in full when their last full read is over 7 days old; two pages confirm a stop', () => {
  const { earlyStop } = incrementalSettings({});
  assert.deepEqual(earlyStop, { providers: ['oraclecloud', 'taleo', 'apple', 'workday'], marginHours: 72, fullReadAfterDays: { workday: 7 }, confirmPages: 2,
    nightlyWalk: { providers: ['workday'], marginHours: 24, confirmPages: 1, maxPostings: 2000, spreadFullReads: true } });
  const custom = incrementalSettings({ scan: { incremental: { earlyStop: { fullReadAfterDays: { workday: 3, taleo: 14 }, confirmPages: 3 } } } }).earlyStop;
  assert.deepEqual([custom.fullReadAfterDays, custom.confirmPages], [{ workday: 3, taleo: 14 }, 3]);
  assert.throws(() => incrementalSettings({ scan: { incremental: { earlyStop: { fullReadAfterDays: { workday: 0 } } } } }), /fullReadAfterDays/);
  assert.throws(() => incrementalSettings({ scan: { incremental: { earlyStop: { confirmPages: 0 } } } }), /confirmPages/);
});

test('no bound for a Workday list whose last full read is too old or unknown; other providers keep theirs', () => {
  const now = Date.parse('2026-12-05T03:00:00.000Z');
  const wm = now - DAY;
  const { earlyStop } = incrementalSettings({});
  const input = (fullReadAt) => ({ known: new Map([['workday:Acme', new Set(['R1'])], ['oraclecloud:Acme', new Set(['x'])]]),
    watermarks: new Map([['workday:Acme', wm], ['oraclecloud:Acme', wm]]), earlyStop,
    readPlans: new Map([['workday:Acme', { streams: [WHOLE], fullReadAt }]]) });
  assert.equal(earlyStopBound('workday', 'workday:Acme', input(now - 2 * DAY), now), wm - 72 * 3_600_000, 'full read 2 days ago');
  assert.equal(earlyStopBound('workday', 'workday:Acme', input(now - 8 * DAY), now), null, 'full read 8 days ago: read in full');
  assert.equal(earlyStopBound('workday', 'workday:Acme', input(null), now), null, 'no full read on record: read in full');
  assert.equal(earlyStopBound('workday', 'workday:Acme', { ...input(now - DAY), readPlans: new Map() }, now), null, 'no plan on record');
  const noStreams = { ...input(now - DAY), readPlans: new Map([['workday:Acme', { streams: null, fullReadAt: now - DAY }]]) };
  assert.equal(earlyStopBound('workday', 'workday:Acme', noStreams, now), null, 'a fresh full read that reported no plan (older provider): no bound');
  assert.equal(earlyStopBound('oraclecloud', 'oraclecloud:Acme', input(null), now), wm - 72 * 3_600_000, 'no age limit configured for Oracle');
});

test('the known-listings file carries the read plans and the new settings to the bridge', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cj-plan-'));
  try {
    const file = path.join(directory, 'known.json');
    await writeFile(file, JSON.stringify({ known: {}, watermarks: {}, readPlans: { 'workday:Acme': { streams: [WHOLE], fullReadAt: '2026-12-01T00:00:00.000Z' } },
      earlyStop: { providers: ['workday'], marginHours: 72, fullReadAfterDays: { workday: 7 }, confirmPages: 2 } }));
    const input = readIncrementalInput(file);
    assert.deepEqual(input.readPlans.get('workday:Acme'), { streams: [WHOLE], fullReadAt: Date.parse('2026-12-01T00:00:00.000Z') });
    assert.deepEqual(input.earlyStop, { providers: ['workday'], marginHours: 72, fullReadAfterDays: { workday: 7 }, confirmPages: 2 });
    assert.equal(readIncrementalInput(undefined).readPlans.size, 0);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('the bridge passes the stored streams and confirm pages, and reports the plan of a clean read', async () => {
  const now = Date.parse('2026-12-05T03:00:00.000Z');
  const seen = [];
  const provider = { id: 'workday', fetch: async (_entry, ctx) => {
    seen.push({ bound: ctx.earlyStopBeforeMs, streams: ctx.earlyStopStreams, confirm: ctx.earlyStopConfirmPages });
    const jobs = [job('A1')];
    Object.defineProperty(jobs, 'collection', { value: { status: 'complete' }, enumerable: false });
    Object.defineProperty(jobs, 'readPlan', { value: { streams: [WHOLE] }, enumerable: false });
    return jobs;
  } };
  const { earlyStop } = incrementalSettings({});
  const result = await collectCareerOpsRaw({ portals: { tracked_companies: [{ name: 'Acme' }] }, providers: { workday: provider },
    resolveProvider: async () => ({ provider, id: 'workday' }), makeHttpCtx: async () => ({}), sleep: async () => {}, now: () => now,
    knownListings: new Map([['workday:Acme', new Set(['Z'])]]), watermarks: new Map([['workday:Acme', now - DAY]]), earlyStop,
    readPlans: new Map([['workday:Acme', { streams: ['["",[["jobType",["intern"]]]]'], fullReadAt: now - DAY }]]) });
  assert.deepEqual(seen, [{ bound: now - DAY - 72 * 3_600_000, streams: ['["",[["jobType",["intern"]]]]'], confirm: 2 }]);
  assert.deepEqual(result.partitions[0].readPlan, [WHOLE]);
});

test('a read without a collection status reports no plan', async () => {
  const provider = { id: 'workday', fetch: async () => {
    const jobs = [job('A1')];
    Object.defineProperty(jobs, 'readPlan', { value: { streams: [WHOLE] }, enumerable: false });
    return jobs;
  } };
  const result = await collectCareerOpsRaw({ portals: { tracked_companies: [{ name: 'Acme' }] }, providers: { workday: provider },
    resolveProvider: async () => ({ provider, id: 'workday' }), makeHttpCtx: async () => ({}), sleep: async () => {} });
  assert.equal(result.partitions[0].readPlan, undefined);
});

test('fetchCareerOpsRoles writes the read plans into the known-listings file', async () => {
  const { readFileSync } = await import('node:fs');
  let fileText;
  await fetchCareerOpsRoles(true, {}, {
    detect: async () => ({ ok: true }),
    run: async (config) => { fileText = readFileSync(config.knownListingsFile, 'utf8'); return { ok: true, roles: [], partitions: [], configuredPartitions: [] }; },
  }, { knownListings: { 'workday:Acme': new Set(['R9']) }, readPlans: { 'workday:Acme': { streams: [WHOLE], fullReadAt: '2026-12-01T00:00:00.000Z' } } });
  assert.deepEqual(JSON.parse(fileText).readPlans, { 'workday:Acme': { streams: [WHOLE], fullReadAt: '2026-12-01T00:00:00.000Z' } });
});
