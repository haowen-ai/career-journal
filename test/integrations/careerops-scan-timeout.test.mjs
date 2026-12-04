import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { executeCareerOpsProcess, timeoutTail } from '../../src/integrations/careerops-process.mjs';
import { runCareerOpsScan } from '../../src/integrations/careerops.mjs';
import { scanCareerOps, scanCareerOpsRaw } from '../../src/integrations/careerops-scan-bridge.mjs';
import { collectRoles } from '../../src/scan/run.mjs';

async function withRoot(run) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'career-journal-scan-timeout-'));
  try {
    await writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'career-ops', version: '1.32.0' }));
    await writeFile(path.join(root, 'portals.yml'), 'tracked_companies: []\n');
    await run(root);
  } finally { await rm(root, { recursive: true, force: true }); }
}

for (const timeoutMs of [undefined, null]) {
  test(`CareerOps process with ${timeoutMs} timeout starts no timer and returns delayed output`, async (t) => {
    const timer = t.mock.method(globalThis, 'setTimeout');
    const result = await executeCareerOpsProcess({
      command: process.execPath,
      args: ['-e', 'setTimeout(() => process.stdout.write("completed"), 40)'],
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    });
    assert.equal(timer.mock.callCount(), 0);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, 'completed');
  });
}

test('CareerOps process still enforces an explicit timeout', async () => {
  await assert.rejects(executeCareerOpsProcess({
    command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'], timeoutMs: 50,
  }), { code: 'PROCESS_TIMEOUT', message: 'CareerOps request timed out after 50ms' });
});

test('CareerOps process without a timeout still enforces the byte limit', async () => {
  await assert.rejects(executeCareerOpsProcess({
    command: process.execPath, args: ['-e', 'process.stdout.write("too large")'], maxBytes: 2,
  }), { code: 'PROCESS_TOO_LARGE' });
});

test('runCareerOpsScan passes undefined without scanTimeoutMs and preserves an explicit limit', async () => withRoot(async (root) => {
  for (const scanTimeoutMs of [undefined, 4321]) {
    let invocation;
    await runCareerOpsScan({ root, ...(scanTimeoutMs === undefined ? {} : { scanTimeoutMs }) }, {
      execute: async (options) => {
        invocation = options;
        return { exitCode: 0, stdout: JSON.stringify({ ok: true, roles: [] }) };
      },
    });
    assert.equal(invocation.timeoutMs, scanTimeoutMs);
  }
}));

test('both CareerOps scan bridges default to no timeout and preserve an explicit limit', async () => withRoot(async (root) => {
  for (const scan of [scanCareerOps, scanCareerOpsRaw]) {
    for (const timeoutMs of [undefined, 4321]) {
      let invocation;
      await scan(root, { env: {}, ...(timeoutMs === undefined ? {} : { timeoutMs }),
        execute: async (command, args, options) => {
          invocation = options;
          return { exitCode: 0, stdout: JSON.stringify({ ok: true, roles: [], added_urls: [] }), stderr: '' };
        },
      });
      assert.equal(invocation.timeoutMs, timeoutMs);
    }
  }
}));

test('collectRoles leaves CareerOps uncapped without a deadline and uses remaining time with a deadline', async () => withRoot(async (root) => {
  const now = Date.parse('2026-01-01T00:00:00Z');
  const remaining = 86_400_000;
  const deadlineAt = new Date(now + remaining).toISOString();
  const profile = { sources: { atsBoards: [], careerOps: true, simplify: { enabled: false } } };
  for (const scenario of [
    { expected: undefined },
    { scanTimeoutMs: 4321, expected: 4321 },
    { deadlineAt, expected: remaining },
    { deadlineAt, scanTimeoutMs: 4321, expected: 4321 },
    { deadlineAt, scanTimeoutMs: remaining * 2, expected: remaining },
  ]) {
    let invocation;
    const careerOpsConfig = { root, ...(scenario.scanTimeoutMs === undefined ? {} : { scanTimeoutMs: scenario.scanTimeoutMs }) };
    const result = await collectRoles(profile, {
      careerOpsConfig, deadlineAt: scenario.deadlineAt, clock: () => now,
      careerOpsDependencies: { execute: async (options) => {
        invocation = options;
        return { exitCode: 0, stdout: JSON.stringify({ ok: true, roles: [], partitions: [{ partition: 'all', status: 'ok' }] }) };
      } },
    });
    assert.equal(result.sources.find((source) => source.source === 'careerops').status, 'ok');
    assert.equal(invocation.timeoutMs, scenario.expected);
    assert.equal(careerOpsConfig.scanTimeoutMs, scenario.scanTimeoutMs, 'caller config stays unchanged');
  }
}));

// Field finding 2026-12-03: a hung `codex exec` for a company size left only "CareerOps request timed out" with no
// output. The timeout now names the command and keeps the last ~4 KB of stdout and stderr, redacted.
test('a process timeout names its command and keeps redacted stdout/stderr tails', async () => {
  // A home path and an address outside the example domains, built at run time so the repository scan stays clean.
  const homePath = ['', 'Users', 'someone', 'secret'].join('/');
  const address = ['jane', 'corp.io'].join('@');
  const script = [
    `process.stdout.write(("x".repeat(99) + "\\n").repeat(60) + "x".repeat(40) + " stdout-end ${homePath}");`,
    `process.stderr.write("stderr-start\\n" + ("y".repeat(99) + "\\n").repeat(50) + "y".repeat(40) + " stderr-end ${address}");`,
    'setInterval(() => {}, 1000);',
  ].join('');
  let caught;
  try {
    await executeCareerOpsProcess({ command: process.execPath, args: ['-e', script], timeoutMs: 400, label: 'codex exec' });
  } catch (error) { caught = error; }
  assert.equal(caught?.code, 'PROCESS_TIMEOUT');
  assert.match(caught.message, /^codex exec timed out after 400ms/);
  assert.doesNotMatch(caught.message, /CareerOps/);
  for (const [tail, end] of [[caught.stdoutTail, 'stdout-end <home>/secret'], [caught.stderrTail, 'stderr-end <email>']]) {
    assert.ok(tail.length <= 4096 && tail.length > 3900, `tail length ${tail?.length}`);
    assert.ok(tail.endsWith(end), tail.slice(-60));
  }
  assert.doesNotMatch(caught.stderrTail, /stderr-start/, 'only the tail is kept');
  assert.match(caught.message, /stderr tail: [y\n]+ stderr-end <email>/);
  assert.match(caught.message, /stdout tail: [x\n]+ stdout-end <home>\/secret$/);
  assert.ok(!caught.message.includes(address) && !caught.message.includes(homePath), 'redacted');
});

// Review 2026-12-03: the timeout tails must not carry credentials. Secrets are redacted on the whole captured output
// before the tail is cut (so truncation cannot strip a prefix and leave a bare secret), and a partial first line is
// dropped. Every secret below is synthetic and built at run time.
test('timeout tails redact credentials before truncating and drop a partial first line', async () => {
  const fake = (prefix, length = 40) => `${prefix}${'Ab3'.repeat(Math.ceil(length / 3)).slice(0, length)}`;
  const secrets = {
    bearer: fake('', 48), basic: fake('', 32), envKey: fake('', 36), token: fake('', 30), password: fake('', 20),
    sk: fake(['sk', 'proj-'].join('-'), 40), ghp: fake(['ghp', ''].join('_'), 36), xox: fake(['xoxb', '1-'].join('-'), 30),
    apiKey: fake('', 33), jsonToken: fake('', 28),
  };
  const lines = [
    `Authorization: Bearer ${secrets.bearer}`,
    `proxy said Basic ${secrets.basic}`,
    `${['OPENAI', 'API', 'KEY'].join('_')}=${secrets.envKey}`,
    `GITHUB_TOKEN: ${secrets.token}`,
    `password=${secrets.password}`,
    `using ${secrets.sk} and ${secrets.ghp} and ${secrets.xox}`,
    JSON.stringify({ apiKey: secrets.apiKey, token: secrets.jsonToken, model: 'm' }),
  ];
  // Truncating first would cut the raw output right after "Authorization: Bearer " and keep the bare token.
  const cut = `Authorization: Bearer ${secrets.bearer}`;
  const body = `${lines.join('\n')}\n`;
  const rest = `${body}${'r'.repeat(4096 - secrets.bearer.length - 1 - body.length)}`;
  const stdout = `${'w'.repeat(5000)}\n${cut}\n${rest}`;
  assert.equal(stdout.slice(-4096).slice(0, secrets.bearer.length), secrets.bearer, 'fixture: a raw 4096-character tail starts with the bare token');
  const script = `process.stdout.write(${JSON.stringify(stdout)}); process.stderr.write(${JSON.stringify(lines.join('\n'))}); setInterval(() => {}, 1000);`;
  let caught;
  try { await executeCareerOpsProcess({ command: process.execPath, args: ['-e', script], timeoutMs: 400, label: 'codex exec' }); } catch (error) { caught = error; }
  assert.equal(caught?.code, 'PROCESS_TIMEOUT');
  for (const text of [caught.message, caught.stdoutTail, caught.stderrTail]) {
    for (const [name, value] of Object.entries(secrets)) assert.ok(!text.includes(value), `${name} leaked`);
  }
  assert.ok(caught.stdoutTail.startsWith('Authorization: Bearer <secret>\n'), caught.stdoutTail.slice(0, 80));
  assert.match(caught.stderrTail, /"model":"m"/, 'ordinary fields stay');
});

// Review 2026-12-03 (measured): redacting a whole large capture was quadratic on long letter runs and ran before the
// child was signalled. The tail is built from a bounded window, after the stop signal, in linear time.
test('a 1 MB alphanumeric capture gives its timeout tail in well under 500 ms', () => {
  const runs = { letters: 'x'.repeat(1 << 20), keys: 'key'.repeat(349526).slice(0, 1 << 20),
    base64: Array.from({ length: 1 << 20 }, (_, i) => 'ABCxyz0129+/keyTOKEN_'[(i * 7) % 21]).join(''),
    lines: `${'k3y'.repeat(85)}\n`.repeat(4096) };
  for (const [name, text] of Object.entries(runs)) {
    const started = performance.now();
    const tail = timeoutTail(text);
    const elapsed = performance.now() - started;
    assert.ok(elapsed < 500, `${name}: ${elapsed.toFixed(0)} ms`);
    assert.ok(tail.length > 0 && tail.length <= 4096, `${name}: tail length ${tail.length}`);
  }
});

test('a process with 1 MB of alphanumeric output times out promptly with its tail', async () => {
  const script = 'process.stdout.write(("key".repeat(85) + "\\n").repeat(4096) + "key"); process.stderr.write("Ab3".repeat(349526)); setInterval(() => {}, 1000);';
  let caught; let fired;
  const started = performance.now();
  try {
    await executeCareerOpsProcess({ command: process.execPath, args: ['-e', script], timeoutMs: 1500, label: 'codex exec',
      onStdout: () => { fired ??= performance.now(); } });
  } catch (error) { caught = error; }
  const elapsed = performance.now() - started;
  assert.equal(caught?.code, 'PROCESS_TIMEOUT');
  assert.ok(fired, 'fixture: output arrived before the timeout');
  // 1500 ms timeout + 400 ms kill grace; building the error adds well under 500 ms.
  assert.ok(elapsed < 1500 + 400 + 500, `rejected after ${elapsed.toFixed(0)} ms`);
  assert.ok(caught.stdoutTail.length <= 4096 && caught.stdoutTail.endsWith('key'));
  assert.equal(caught.stderrTail, '[output truncated: single long line omitted]', 'one 1 MB line is omitted');
});

// Review 2026-12-03: a cut that lands in one long line (no newline in what is kept) cannot show where that line began,
// so it is omitted; Cookie and Set-Cookie headers lose their whole value.
test('a cut single long line is omitted and cookie headers are redacted whole', async () => {
  const token = 'Tk9'.repeat(24000);
  assert.equal(timeoutTail(`Authorization: Bearer ${token}`), '[output truncated: single long line omitted]');
  assert.equal(timeoutTail(`ok\nAuthorization: Bearer ${token}`), '[output truncated: single long line omitted]');
  const shortLine = `${'q'.repeat(5000)}`;
  assert.equal(timeoutTail(`head\n${shortLine}`), '[output truncated: single long line omitted]', 'the 4096 cut inside one line');
  const pair = ['sid', 'Zz8'.repeat(8)].join('=');
  const other = ['pref', 'Yy7'.repeat(6)].join('=');
  for (const header of ['Cookie', 'Set-Cookie', 'cookie']) {
    const tail = timeoutTail(`${header}: ${pair}; ${other}; Path=/; HttpOnly\nnext line`);
    assert.equal(tail, `${header}: <secret>\nnext line`);
  }
});
