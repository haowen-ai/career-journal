// Field finding 2026-12-01..03: company-size `codex exec` calls borrowed the escalation timeout (300 s in a real home),
// hung intermittently, and three timeouts in a row stopped size resolution. Size calls now have their own settings
// (companySize.timeoutMs, companySize.failureStreak) and one retry on a process timeout. Synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { companySizeModel, companySizeSettings, createCompanySizeResolver } from '../../src/review/company-size-runtime.mjs';

const POLICY = { judge: { escalation: { runner: 'codex', model: 'm', codexHome: '/tmp/codex-home-example', timeoutMs: 300000 } } };
const timeout = () => Object.assign(new Error('codex exec timed out after 1ms'), { code: 'PROCESS_TIMEOUT' });
const answer = async (spec, size = 'large') => {
  await writeFile(spec.args[spec.args.indexOf('-o') + 1], JSON.stringify({ size, reason: 'public filings' }));
  return { exitCode: 0, signal: null, stdout: '', stderr: '' };
};

test('company size settings: own timeout and failure streak with generic defaults, validated', () => {
  const defaults = companySizeSettings(POLICY);
  assert.deepEqual([defaults.timeoutMs, defaults.failureStreak], [120000, 3], 'not borrowed from judge.escalation.timeoutMs');
  const set = companySizeSettings({ ...POLICY, companySize: { timeoutMs: 45000, failureStreak: 5 } });
  assert.deepEqual([set.timeoutMs, set.failureStreak], [45000, 5]);
  for (const bad of [{ timeoutMs: 0 }, { timeoutMs: 'x' }, { failureStreak: 0 }, { failureStreak: 1.5 }]) {
    assert.throws(() => companySizeSettings({ companySize: bad }), /review-policy companySize\.(timeoutMs|failureStreak)/);
  }
});

test('a size call uses companySize.timeoutMs, not the escalation timeout', async () => {
  for (const [policy, expected] of [[POLICY, 120000], [{ ...POLICY, companySize: { timeoutMs: 45000 } }, 45000]]) {
    const calls = [];
    const model = companySizeModel(policy, { runImpl: async (spec) => { calls.push(spec); return answer(spec); } });
    assert.deepEqual(await model('Example Co'), { size: 'large', reason: 'public filings' });
    assert.deepEqual(calls.map((spec) => spec.timeoutMs), [expected]);
    assert.equal(calls[0].label, 'codex exec (company size)');
  }
});

test('a size call retries once on a process timeout, and only on a timeout', async () => {
  let calls = 0;
  const retried = companySizeModel(POLICY, { runImpl: async (spec) => { calls += 1; if (calls === 1) throw timeout(); return answer(spec, 'small'); } });
  assert.equal((await retried('Example Co')).size, 'small');
  assert.equal(calls, 2);

  calls = 0;
  const twice = companySizeModel(POLICY, { runImpl: async () => { calls += 1; throw timeout(); } });
  await assert.rejects(twice('Example Co'), { code: 'PROCESS_TIMEOUT' });
  assert.equal(calls, 2, 'one retry, then the timeout is the failure');

  calls = 0;
  const other = companySizeModel(POLICY, { runImpl: async () => { calls += 1; return { exitCode: 1, signal: null, stdout: '', stderr: 'boom' }; } });
  await assert.rejects(other('Example Co'), /codex exited 1/);
  assert.equal(calls, 1, 'no retry on a non-timeout failure');
});

test('companySize.failureStreak sets how many identical model failures stop size resolution', async () => {
  const profileDir = await mkdtemp(path.join(os.tmpdir(), 'career-journal-size-runtime-'));
  try {
    for (const [failureStreak, expectedCalls] of [[undefined, 3], [2, 2]]) {
      let modelCalls = 0;
      const resolve = createCompanySizeResolver({ profileDir,
        reviewPolicy: { ...POLICY, companySize: { concurrency: 1, ...(failureStreak ? { failureStreak } : {}) } },
        askJev: async () => ({ probability: 0.5 }), askModel: async () => { modelCalls += 1; throw timeout(); }, save: async () => {} });
      const result = await resolve({ companies: ['Example A', 'Example B', 'Example C', 'Example D', 'Example E'], now: '2026-12-03T00:00:00Z' });
      assert.equal(result.stopped, 'adapter_failure');
      assert.equal(modelCalls, expectedCalls, `failureStreak ${failureStreak ?? 'default'}`);
      assert.equal(result.failed.length, 5, 'every company stays unknown');
    }
  } finally { await rm(profileDir, { recursive: true, force: true }); }
});
