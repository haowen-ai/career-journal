// Scan time is reported per site group: Workday apart from every other list.
import test from 'node:test';
import assert from 'node:assert/strict';
import { scanGroupOf, scanThroughputGroups } from '../../src/scan/throughput-groups.mjs';

test('a list is Workday by its family, else by its URL; everything else is other', () => {
  assert.equal(scanGroupOf({ family: 'workday|acme.wd5.myworkdayjobs.com' }), 'workday');
  assert.equal(scanGroupOf({ family: 'greenhouse' }), 'other');
  assert.equal(scanGroupOf({ url: 'https://acme.wd1.myworkdayjobs.com/External' }), 'workday');
  assert.equal(scanGroupOf({ source: 'simplify', partition: 'all' }), 'other');
});

test('each group gets its list count, wall end, summed fetch and ingest, rate waits and slowest list', () => {
  const groups = scanThroughputGroups([
    { family: 'workday', startedMs: 0, elapsedMs: 60_000, ingestElapsedMs: 500, rateWaitMs: 20_000 },
    { family: 'workday', startedMs: 30_000, elapsedMs: 90_000, ingestElapsedMs: 700 },
    { family: 'greenhouse', startedMs: 0, elapsedMs: 2_000, ingestElapsedMs: 100 },
    { source: 'simplify', elapsedMs: 5_000 },
  ]);
  assert.deepEqual(groups.workday, { lists: 2, endMs: 120_000, fetchMs: 150_000, ingestMs: 1_200, rateWaitMs: 20_000, slowestMs: 90_000 });
  assert.deepEqual(groups.other, { lists: 2, endMs: 2_000, fetchMs: 7_000, ingestMs: 100, rateWaitMs: 0, slowestMs: 5_000 });
  assert.deepEqual(scanThroughputGroups([]), {});
});
