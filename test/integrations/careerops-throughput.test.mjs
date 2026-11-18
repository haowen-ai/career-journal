// Plan 2026-11-18 items 5, 6, 8: the Workday pace comes from configuration, a list read only by the browser step sends no
// request, and receipts say where the night's time and requests went. Synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { collectCareerOpsRaw } from '../../src/integrations/careerops-scan-bridge.mjs';
import { parseScanFamilies } from '../../src/integrations/scan-families.mjs';
import { runCareerOpsScan, workdayRpmEnv } from '../../src/integrations/careerops.mjs';
import { fetchCareerOpsRoles, parseCareerOpsRaw } from '../../src/scan/sources/careerops.mjs';
import { openDatabase, migrate } from '../../src/storage/database.mjs';
import { runScan } from '../../src/scan/run.mjs';
import { finalizeDailyReceipt } from '../../src/review/receipt.mjs';

function tempDir(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cj-throughput-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function careerOpsRoot(t) {
  const root = tempDir(t);
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'career-ops', version: '1.0.0' }));
  return root;
}
const okExecution = { exitCode: 0, stdout: '{"ok":true,"roles":[]}\n', stderr: '' };

test('careerOps.workdayRpm reaches the scan process; unset leaves the pace to CareerOps', async (t) => {
  const root = careerOpsRoot(t);
  const envOf = async (config) => {
    let seen;
    await runCareerOpsScan({ root, ...config }, { execute: async (request) => { seen = request.env; return okExecution; } });
    return seen;
  };
  assert.equal((await envOf({ workdayRpm: 180 })).CAREER_OPS_WORKDAY_RPM, '180');
  assert.equal((await envOf({ workdayRpm: 'off' })).CAREER_OPS_WORKDAY_RPM, 'off');
  const previous = process.env.CAREER_OPS_WORKDAY_RPM;
  delete process.env.CAREER_OPS_WORKDAY_RPM;
  t.after(() => { if (previous !== undefined) process.env.CAREER_OPS_WORKDAY_RPM = previous; });
  assert.equal((await envOf({ scanConcurrency: 4 })).CAREER_OPS_WORKDAY_RPM, undefined);
});

test('a malformed careerOps.workdayRpm is a configuration error, before anything runs', async (t) => {
  assert.equal(workdayRpmEnv(undefined), null);
  for (const bad of [0, -1, 'fast', '180', Number.NaN]) assert.throws(() => workdayRpmEnv(bad), /workdayRpm/);
  let ran = false;
  await assert.rejects(runCareerOpsScan({ root: careerOpsRoot(t), workdayRpm: 0 }, { execute: async () => { ran = true; return okExecution; } }), /workdayRpm/);
  assert.equal(ran, false);
});

test('browser_read: planned sends no request and hands the list to the browser step under its usual name', async () => {
  let calls = 0;
  const events = [];
  const providers = { avature: { id: 'avature', fetch: async () => { calls += 1; return []; } } };
  const result = await collectCareerOpsRaw({ portals: { tracked_companies: [{ name: 'Lulu', provider: 'avature', careers_url: 'https://careers.example.test/jobs', browser_read: 'planned' }] }, providers,
    resolveProvider: async (entry) => ({ provider: providers[entry.provider] }), makeHttpCtx: async () => { throw new Error('no context may be built'); }, onPartition: (part) => events.push(part) });
  assert.equal(calls, 0);
  const [part] = result.partitions;
  assert.equal(part.partition, 'avature:Lulu');
  assert.equal(part.status, 'error');
  assert.equal(part.plannedBrowserRead, true);
  assert.equal(part.attempts, 0);
  assert.equal(part.careersUrl, 'https://careers.example.test/jobs');
  assert.equal(events.length, 1, 'the partition is announced like any other');
  assert.equal(parseCareerOpsRaw(result).sources[0].plannedBrowserRead, true);
  assert.deepEqual(result.configuredPartitions, ['avature:Lulu']);
});

test('provider request counters travel from the bridge to the source result; a failing counter changes nothing', async () => {
  const providers = new Map([['workday', { id: 'workday', fetch: async () => [], requestStats: () => ({ requests: 7, rateLimited: 1, detailRequests: 2 }) }],
    ['broken', { id: 'broken', fetch: async () => [], requestStats: () => { throw new Error('x'); } }]]);
  const result = await collectCareerOpsRaw({ portals: { tracked_companies: [{ name: 'Acme', provider: 'workday' }] }, providers,
    resolveProvider: async (entry) => ({ provider: providers.get(entry.provider) }), makeHttpCtx: async () => ({}) });
  assert.deepEqual(result.providerStats, { workday: { requests: 7, rateLimited: 1, detailRequests: 2 } });
  assert.deepEqual(parseCareerOpsRaw(result).providerStats, result.providerStats);
});

test('the detail screen is written for the worker even on a first run with nothing known', async () => {
  let file;
  const screen = { screen: { jobType: 'internship' }, database: '/tmp/x.db' };
  const part = await fetchCareerOpsRoles(true, {}, { detect: async () => ({ ok: true }), run: async (config) => {
    file = JSON.parse(readFileSync(config.knownListingsFile, 'utf8'));
    return { ok: true, roles: [], spooled: true, partitions: [], configuredPartitions: [], providerStats: { workday: { requests: 1 } } };
  } }, { detailScreen: screen });
  part.dispose?.();
  assert.deepEqual(file.detailScreen, screen);
  assert.deepEqual(part.providerStats, { workday: { requests: 1 } });
});

test('the scan receipt and the daily receipt carry times and request counts', async (t) => {
  const home = tempDir(t);
  const db = openDatabase(path.join(home, 'j.db')); t.after(() => db.close());
  migrate(db);
  const profile = { search: { jobType: 'internship', countries: ['US'] }, sources: { atsBoards: [], careerOps: true, simplify: { enabled: false }, expected: [] } };
  const stats = { workday: { gate: 'on', rpm: 180, requests: 40, rateLimited: 0, detailRequests: 3 } };
  let passed;
  const summary = await runScan({ db, profile, runId: 'daily-1:scan', parentRunId: 'daily-1', now: '2026-11-18T03:00:00.000Z', databasePath: path.join(home, 'j.db'),
    collect: async (_profile, options) => { passed = options.detailScreen; return { sources: [], batches: [], providerStats: stats }; } });
  assert.equal(passed.database, path.join(home, 'j.db'));
  assert.equal(passed.screen.jobType, 'internship');
  assert.ok(summary.throughput.collectMs >= 0);
  assert.equal(summary.throughput.ingestMs, 0);
  assert.deepEqual(summary.throughput.providers, stats);
  const daily = await finalizeDailyReceipt(db, home, { dailyId: 'daily-1', now: '2026-11-18T04:00:00.000Z', timezone: 'UTC',
    stages: [{ name: 'scan', status: 'ok', runId: 'daily-1:scan' }, { name: 'mail', status: 'ok' }], timings: { scan: 1000, mail: 20 } });
  assert.deepEqual(daily.throughput.stageMs, { scan: 1000, mail: 20 });
  assert.deepEqual(daily.throughput.scan.providers, stats);
  const old = await finalizeDailyReceipt(db, home, { dailyId: 'daily-2', now: '2026-11-18T04:00:00.000Z', timezone: 'UTC', stages: [{ name: 'mail', status: 'ok' }] });
  assert.deepEqual(old.throughput, { stageMs: {} }, 'a wrapper that sends no timings still finalizes');
});

test('the proposed careerOps.scanFamilies caps Workday at 4 lanes and leaves the other lanes free', async () => {
  const families = parseScanFamilies({ lanes: { workday: 4 } });
  const running = { workday: 0, other: 0 };
  const peak = { workday: 0, other: 0 };
  const fetchAs = (kind) => async () => {
    running[kind] += 1;
    peak[kind] = Math.max(peak[kind], running[kind]);
    await new Promise((resolve) => setTimeout(resolve, 10));
    running[kind] -= 1;
    return [];
  };
  const providers = { workday: { id: 'workday', fetch: fetchAs('workday') }, other: { id: 'other', fetch: fetchAs('other') } };
  const entries = Array.from({ length: 10 }, (_, i) => [{ name: `W${i}`, provider: 'workday', careers_url: `https://w${i}.wd5.myworkdayjobs.com/x` },
    { name: `O${i}`, provider: 'other', careers_url: `https://o${i}.example.test/x` }]).flat();
  const result = await collectCareerOpsRaw({ portals: { tracked_companies: entries }, providers, families, concurrency: 12,
    resolveProvider: async (entry) => ({ provider: providers[entry.provider] }), makeHttpCtx: async () => ({}) });
  assert.equal(result.partitions.filter((part) => part.status === 'ok').length, 20);
  assert.equal(peak.workday, 4);
  assert.ok(peak.other >= 8, `other providers kept their lanes (peak ${peak.other})`);
});
