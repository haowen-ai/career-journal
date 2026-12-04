import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setup } from '../../src/commands/setup.mjs';
import { runCli } from '../../src/cli/main.mjs';
import { createRuntime } from '../../src/runtime/create-runtime.mjs';
import { runCommand } from '../../src/daily/exec.mjs';
import { memoryIO } from '../support/helpers.mjs';

const CLI = ['NODE', 'CJ.mjs'];
const NOW = new Date('2026-12-03T03:05:00Z'); // 21:05 on 12/02 in America/Chicago
const ID = 'daily-2026-12-02-2105';
const CODES = { ok: 0, failed: 1, partial: 2, busy: 75, unknown: 2 };
const MAIL = ['/stub/mail-search'];
const hit = JSON.stringify({ messageId: 'm', receivedAt: '2026-12-02T09:00:00-06:00', sender: 's', subject: 'x', mailbox: 'b', excerpt: 'e', searchedTerm: 't' });

function stageName(argv) {
  if (argv[0] !== 'NODE') return argv[0] === '/stub/mail-search' ? 'mail' : path.basename(argv[0]) === 'osascript' ? (argv[2]?.includes('check for new mail') ? 'mail-check' : 'notify') : path.basename(argv[0]);
  const [command, sub] = argv.slice(2);
  if (command === 'review') return { run: 'review', 'fit-backfill': 'fit', annotate: 'annotate', report: 'report', 'daily-finalize': 'finalize', receipt: 'receipt' }[sub];
  return command;
}

// The fake CLI: scripted exit codes and output per stage; finalize answers like the real one unless told otherwise.
function fakeExec(script = {}) {
  const calls = [];
  const exec = async (argv, timeout) => {
    const name = stageName(argv);
    calls.push({ name, argv, timeout });
    const step = typeof script[name] === 'function' ? script[name](argv, calls) : script[name];
    if (step) return { code: step.code ?? 0, stdout: step.stdout ?? '', stderr: step.stderr ?? '' };
    if (name === 'finalize') {
      const statuses = argv.flatMap((arg, index) => (argv[index - 1] === '--stage' ? [arg.split('=')[1].split(':')[0]] : []));
      const codes = statuses.map((status) => CODES[status]);
      const worstExit = [1, 75, 2].find((code) => codes.includes(code)) ?? 0;
      return { code: worstExit, stdout: JSON.stringify({ run_id: argv[argv.indexOf('--run-id') + 1], worstExit }), stderr: '' };
    }
    if (name === 'report') return { code: 0, stdout: '# Report\n', stderr: '' };
    if (name === 'mail') return { code: 0, stdout: `${hit}\n`, stderr: '' };
    if (name === 'receipt') return { code: 0, stdout: `${ID}: ok\n`, stderr: '' };
    return { code: 0, stdout: '', stderr: '' };
  };
  return { exec, calls };
}

async function withHome(run, { daily, policy = { mail: { source: 'command', command: MAIL } }, timezone = 'America/Chicago' } = {}) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'career-journal-daily-'));
  try {
    await mkdir(path.join(home, '.career-journal', 'profile'), { recursive: true });
    await writeFile(path.join(home, '.career-journal', 'config.json'), JSON.stringify({ schemaVersion: 1, timezone, ...(daily ? { daily } : {}) }));
    await writeFile(path.join(home, '.career-journal', 'profile', 'review-policy.json'), JSON.stringify(policy));
    await run(home);
  } finally { await rm(home, { recursive: true, force: true }); }
}

async function daily(home, fake, { args = [], env = {}, platform = 'linux', cli = CLI } = {}) {
  const io = memoryIO();
  const runtime = createRuntime({ root: process.cwd(), version: '3.0.0' });
  runtime.daily = { cli, options: { exec: fake.exec, now: () => NOW, env, platform, sleep: async () => {} } };
  const code = await runCli(['daily', 'run', '--home', home, ...args], io, runtime);
  return { code, io, lines: io.stdout.trimEnd().split('\n') };
}

const finalizeArgs = (calls) => calls.filter((call) => call.name === 'finalize').map((call) => call.argv.slice(2));

test('stage order and argv match the nightly, as a golden list', async () => withHome(async (home) => {
  const fake = fakeExec();
  const { code, lines } = await daily(home, fake);
  assert.equal(code, 0);
  assert.equal(lines.at(-1), ID);
  const annotate = fake.calls.find((call) => call.name === 'annotate').argv;
  const hits = annotate[annotate.indexOf('--hits') + 1];
  // The mail search starts first and runs alongside scan, review and fit; its stage is still recorded in the usual order.
  const golden = [
    'MAIL',
    ['scan', 'run', '--run-id', `${ID}:scan`, '--parent-run-id', ID, '--json', '--home', home],
    ['review', 'run', '--run-id', `${ID}:review`, '--parent-run-id', ID, '--json', '--home', home],
    ['review', 'fit-backfill', '--apply', '--json', '--home', home],
    ['review', 'annotate', '--hits', hits, '--json', '--home', home],
    ['review', 'report', '--run-id', `${ID}:review`, '--lang', 'en', '--home', home],
    ['prune', '--apply', '--run-id', `${ID}:prune`, '--parent-run-id', ID, '--protect', ID, '--json', '--home', home],
  ];
  const seen = fake.calls.filter((call) => !['finalize', 'receipt'].includes(call.name))
    .map((call) => (call.name === 'mail' ? (assert.deepEqual(call.argv, MAIL), 'MAIL') : (assert.deepEqual(call.argv.slice(0, 2), CLI), call.argv.slice(2))));
  assert.deepEqual(seen, golden);
  assert.match(hits, new RegExp(`^${path.join(home, '.career-journal', 'mail-v3-').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.equal(existsSync(hits), false, 'the hits file is removed after annotate');
  const [finalize] = finalizeArgs(fake.calls);
  assert.deepEqual(finalize.slice(0, 7), ['review', 'daily-finalize', '--run-id', ID, '--json', '--home', home]);
  assert.ok(!finalize.includes('--tag'), 'an untagged nightly passes no tag');
  const stages = finalize.flatMap((arg, index) => (finalize[index - 1] === '--stage' ? [arg] : []));
  assert.deepEqual(stages, [`scan=ok:${ID}:scan`, `review=ok:${ID}:review`, 'fit=ok', 'mail=ok', 'annotate=ok', 'report=ok', `prune=ok:${ID}:prune`]);
  const timings = finalize.flatMap((arg, index) => (finalize[index - 1] === '--timing' ? [arg.split('=')[0]] : []));
  assert.deepEqual(timings, ['scan', 'review', 'fit', 'mail', 'annotate', 'report', 'prune']);
  assert.equal(fake.calls.find((call) => call.name === 'finalize').timeout, 60);
  assert.equal(fake.calls.find((call) => call.name === 'scan').timeout, Infinity, 'no stage cap by default');
  assert.equal(fake.calls.find((call) => call.name === 'mail').timeout, Infinity);
  assert.ok(lines.includes(`RECEIPT ${ID}: ok`));
}));

test('the mail search runs alongside scan; a busy exit waits for it and never annotates its hits', async () => {
  await withHome(async (home) => {
    const fake = fakeExec({ scan: { code: 75 } });
    const events = [];
    const exec = async (argv, timeout) => {
      if (argv[0] === '/stub/mail-search') {
        events.push('mail-start');
        await new Promise((resolve) => setTimeout(resolve, 50));
        events.push('mail-end');
        return { code: 0, stdout: `${hit}\n`, stderr: '' };
      }
      const result = await fake.exec(argv, timeout);
      events.push(fake.calls.at(-1).name);
      return result;
    };
    const { code } = await daily(home, { exec });
    assert.equal(code, 75);
    assert.ok(events.indexOf('mail-start') < events.indexOf('scan'), events.join(','));
    assert.ok(events.indexOf('mail-end') < events.indexOf('finalize'), 'finalize waits for the in-flight search');
    assert.equal(events.includes('annotate'), false);
  });
});

test('busy at scan or review marks the rest unknown and finalizes; mail none leaves mail out', async () => {
  await withHome(async (home) => {
    const fake = fakeExec({ scan: { code: 75 } });
    const { code, lines } = await daily(home, fake);
    assert.equal(code, 75);
    assert.equal(lines.at(-1), ID);
    const [finalize] = finalizeArgs(fake.calls);
    assert.deepEqual(finalize.filter((arg, index) => finalize[index - 1] === '--stage'), [`scan=busy:${ID}:scan`, 'review=unknown', 'mail=unknown', 'prune=unknown']);
    assert.deepEqual(finalize.filter((arg, index) => finalize[index - 1] === '--timing').map((arg) => arg.split('=')[0]), ['scan']);
  });
  await withHome(async (home) => {
    const fake = fakeExec({ review: { code: 75 } });
    const { code } = await daily(home, fake);
    assert.equal(code, 75);
    const [finalize] = finalizeArgs(fake.calls);
    assert.deepEqual(finalize.filter((arg, index) => finalize[index - 1] === '--stage'), [`scan=ok:${ID}:scan`, `review=busy:${ID}:review`, 'mail=unknown', 'prune=unknown']);
  });
  await withHome(async (home) => {
    const fake = fakeExec({ scan: { code: 75 } });
    await daily(home, fake);
    const [finalize] = finalizeArgs(fake.calls);
    assert.deepEqual(finalize.filter((arg, index) => finalize[index - 1] === '--stage'), [`scan=busy:${ID}:scan`, 'review=unknown', 'prune=unknown']);
  }, { policy: { mail: { source: 'none' } } });
});

test('exit precedence is 1 > 75 > 2 > 0 and advisory stages only make the run partial', async () => {
  await withHome(async (home) => {
    const fake = fakeExec({ fit: { code: 2 }, annotate: { code: 1 } });
    const { code } = await daily(home, fake);
    assert.equal(code, 2);
    const [finalize] = finalizeArgs(fake.calls);
    assert.deepEqual(finalize.filter((arg, index) => finalize[index - 1] === '--stage'),
      [`scan=ok:${ID}:scan`, `review=ok:${ID}:review`, 'fit=unknown', 'mail=unknown', 'annotate=unknown', 'report=ok', `prune=ok:${ID}:prune`]);
  });
  await withHome(async (home) => {
    const { code } = await daily(home, fakeExec({ review: { code: 2 }, prune: { code: 75 } }));
    assert.equal(code, 75);
  });
  await withHome(async (home) => {
    const { code } = await daily(home, fakeExec({ scan: { code: 1 }, prune: { code: 75 } }));
    assert.equal(code, 1);
  });
  await withHome(async (home) => {
    const fake = fakeExec({ report: { code: 9 } });
    const { code, io } = await daily(home, fake);
    assert.equal(code, 1, 'an exit outside 0/1/2/75 counts as failed');
    assert.match(io.stdout, /STAGE report status=failed exit=1/);
  });
});

test('a mismatched finalize receipt is retried once with a finalization failure, then gives 1', async () => {
  await withHome(async (home) => {
    let count = 0;
    const fake = fakeExec({ finalize: (argv) => (count += 1) === 1 ? { code: 0, stdout: JSON.stringify({ run_id: 'other', worstExit: 0 }) } : undefined });
    const { code, io } = await daily(home, fake);
    assert.equal(code, 1);
    const finals = finalizeArgs(fake.calls);
    assert.equal(finals.length, 2);
    assert.equal(finals[1].filter((arg, index) => finals[1][index - 1] === '--stage').at(-1), 'finalization=failed');
    assert.match(io.stderr, /inconsistent receipt/);
  });
  await withHome(async (home) => {
    const fake = fakeExec({ finalize: { code: 1, stdout: 'not json' } });
    const { code, lines } = await daily(home, fake);
    assert.equal(code, 1);
    assert.equal(finalizeArgs(fake.calls).length, 2);
    assert.equal(lines.at(-1), ID);
  });
});

test('mail: an invalid search is rejected whole, a failed search is unknown, none has no mail stage', async () => {
  await withHome(async (home) => {
    const fake = fakeExec({ mail: { stdout: `${hit}\n{"messageId":1}\n` } });
    const { code, io } = await daily(home, fake);
    assert.equal(code, 2);
    assert.match(io.stdout, /STAGE mail status=unknown exit=1/);
    assert.equal(fake.calls.some((call) => call.name === 'annotate'), false, 'a rejected search is never annotated');
  });
  await withHome(async (home) => {
    const fake = fakeExec({ mail: { code: 1, stdout: hit } });
    assert.equal((await daily(home, fake)).code, 2);
    assert.equal(fake.calls.some((call) => call.name === 'annotate'), false);
  });
  await withHome(async (home) => {
    const fake = fakeExec({ mail: { stdout: `${JSON.stringify({ ...JSON.parse(hit), excerpt: 'a b' })}\n` } });
    assert.equal((await daily(home, fake)).code, 0);
    assert.equal(fake.calls.some((call) => call.name === 'annotate'), true);
  });
  await withHome(async (home) => {
    const fake = fakeExec();
    assert.equal((await daily(home, fake)).code, 0);
    assert.deepEqual(fake.calls.map((call) => call.name), ['scan', 'review', 'fit', 'report', 'prune', 'finalize', 'receipt']);
    const [finalize] = finalizeArgs(fake.calls);
    assert.equal(finalize.some((arg) => /^(mail|annotate)=/.test(arg) || /^(mail|annotate)=/.test(arg)), false);
  }, { policy: { mail: { source: 'none' } } });
  await withHome(async (home) => {
    const fake = fakeExec();
    await daily(home, fake, { env: { CJ_MAIL_COMMAND_JSON: JSON.stringify(['/stub/mail-search', '--x']) } });
    assert.deepEqual(fake.calls.find((call) => call.name === 'mail').argv, ['/stub/mail-search', '--x']);
  }, { policy: { mail: { source: 'none' } } });
  await withHome(async (home) => {
    const fake = fakeExec();
    const { code } = await daily(home, fake, { env: { CJ_MAIL_COMMAND_JSON: '"not argv"' } });
    assert.equal(code, 1, 'a bad mail command fails the run after scan, review and fit, as before');
    assert.deepEqual(fake.calls.map((call) => call.name).slice(0, 3), ['scan', 'review', 'fit']);
    const [finalize] = finalizeArgs(fake.calls);
    assert.equal(finalize.filter((arg, index) => finalize[index - 1] === '--stage').at(-1), 'wrapper=failed');
  });
});

test('apple-mail starts Mail and checks for new mail before the search, first and alongside scan', async () => withHome(async (home) => {
  const fake = fakeExec({ osascript: undefined });
  await daily(home, { exec: async (argv, timeout) => {
    if (argv[0] === '/usr/bin/osascript' && argv[1]?.endsWith('.applescript')) { fake.calls.push({ name: 'apple-search', argv }); return { code: 0, stdout: hit, stderr: '' }; }
    return fake.exec(argv, timeout);
  } }, { platform: 'darwin' });
  const names = fake.calls.map((call) => call.name);
  const at = (name) => names.indexOf(name);
  assert.ok(at('open') >= 0 && at('open') < at('mail-check') && at('mail-check') < at('apple-search'), names.join(','));
  assert.ok(at('apple-search') < at('annotate'), 'annotate waits for the search');
  assert.equal(at('open'), 0, 'Mail starts before scan');
  assert.deepEqual(fake.calls[at('open')].argv, ['/usr/bin/open', '-g', '-a', 'Mail']);
  assert.deepEqual(fake.calls[at('apple-search')].argv.slice(2), ['30', '10000']);
}, { policy: { mail: { source: 'apple-mail' } } }));

test('report file name with and without a tag, written atomically, in the configured dir and language', async () => {
  await withHome(async (home) => {
    const fake = fakeExec();
    await daily(home, fake);
    const dir = path.join(home, '.career-journal', 'reports');
    assert.deepEqual(await readdir(dir), ['2026-12-02.md']);
    assert.equal(await readFile(path.join(dir, '2026-12-02.md'), 'utf8'), '# Report\n');
  });
  await withHome(async (home) => {
    const fake = fakeExec();
    await daily(home, fake, { args: ['--tag', 'Work_day-1!'] });
    assert.deepEqual(await readdir(path.join(home, 'out')), ['2026-12-02-orkday-1.md']);
    // The tag also names the schedule in the daily receipt, so the two-run health rule compares like with like.
    const [finalizeArgv] = finalizeArgs(fake.calls);
    assert.equal(finalizeArgv[finalizeArgv.indexOf('--tag') + 1], 'orkday-1');
    assert.ok(fake.calls.find((call) => call.name === 'report').argv.includes('zh'));
    assert.ok(fake.calls.find((call) => call.name === 'receipt').argv.join(' ').endsWith('--summary zh --home ' + home));
  }, { daily: { reportDir: 'out', lang: 'zh' } });
  await withHome(async (home) => {
    const fake = fakeExec();
    await daily(home, fake, { env: { CJ_REPORT_TAG: 'workday' } });
    assert.deepEqual(await readdir(path.join(home, '.career-journal', 'reports')), ['2026-12-02-workday.md']);
    const [finalizeArgv] = finalizeArgs(fake.calls);
    assert.equal(finalizeArgv[finalizeArgv.indexOf('--tag') + 1], 'workday');
  });
  await withHome(async (home) => {
    await daily(home, fakeExec({ report: { code: 1, stdout: 'partial' } }));
    assert.equal(existsSync(path.join(home, '.career-journal', 'reports')), false, 'a failed report writes no file');
  });
});

test('the lock and a same-minute rerun give 75 without running a stage; the last line is still the daily id', async () => {
  await withHome(async (home) => {
    const { acquireLock } = await import('../../src/daily/run.mjs');
    const held = acquireLock(path.join(home, '.career-journal', 'daily-lock.sqlite'));
    const fake = fakeExec();
    const { code, lines } = await daily(home, fake);
    held();
    assert.equal(code, 75);
    assert.equal(lines.at(-1), ID);
    assert.equal(fake.calls.filter((call) => call.name !== 'receipt').length, 0);
  });
  await withHome(async (home) => {
    const { code } = await daily(home, fakeExec());
    assert.equal(code, 0, 'no lock left behind by an earlier run blocks this one');
    const { acquireLock } = await import('../../src/daily/run.mjs');
    const after = acquireLock(path.join(home, '.career-journal', 'daily-lock.sqlite'));
    assert.equal(typeof after, 'function', 'the lock is released when the run ends');
    after();
  });
  await withHome(async (home) => {
    await mkdir(path.join(home, '.career-journal', 'runs'));
    await writeFile(path.join(home, '.career-journal', 'runs', `${ID}.json`), '{}');
    const fake = fakeExec();
    assert.equal((await daily(home, fake)).code, 75);
    assert.equal(fake.calls.filter((call) => call.name !== 'receipt').length, 0);
  });
});

test('configuration errors exit 1 with frames only; the stage cap comes from CJ_COMMAND_TIMEOUT_SECONDS', async () => {
  await withHome(async (home) => {
    await rm(path.join(home, '.career-journal', 'profile', 'review-policy.json'));
    const fake = fakeExec();
    const { code, io, lines } = await daily(home, fake);
    assert.equal(code, 1);
    assert.equal(lines.at(-1), ID);
    assert.match(io.stderr, /Daily run failed: Error \(/);
    assert.doesNotMatch(io.stderr, new RegExp(home.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.equal(fake.calls.filter((call) => call.name !== 'receipt').length, 0);
  });
  await withHome(async (home) => {
    const fake = fakeExec();
    await daily(home, fake, { env: { CJ_COMMAND_TIMEOUT_SECONDS: '30' } });
    assert.equal(fake.calls.find((call) => call.name === 'scan').timeout, 30);
    assert.equal(fake.calls.find((call) => call.name === 'finalize').timeout, 30);
    assert.equal(fake.calls.find((call) => call.name === 'mail').timeout, Infinity);
  });
  await withHome(async (home) => {
    assert.equal((await daily(home, fakeExec(), { env: { CJ_COMMAND_TIMEOUT_SECONDS: 'soon' } })).code, 1);
  });
  await withHome(async (home) => {
    assert.equal((await daily(home, fakeExec())).code, 1);
  }, { daily: { lang: 'fr' } });
});

test('after the receipt: notification, after-command and --json are optional and never change the exit', async () => {
  await withHome(async (home) => {
    const fake = fakeExec({ finalize: undefined, prune: { code: 2 }, after: { code: 1 } });
    const { code, lines } = await daily(home, fake, { args: ['--json'], platform: 'darwin' });
    assert.equal(code, 2);
    const notify = fake.calls.find((call) => call.name === 'notify');
    assert.deepEqual(notify.argv.slice(3), [`${ID}: ok`, 'Nightly done']);
    assert.deepEqual(fake.calls.find((call) => call.name === 'after').argv, ['/stub/after', '--x']);
    assert.equal(fake.calls.find((call) => call.name === 'after').timeout, 120);
    assert.ok(lines.includes('AFTER exit=1'));
    assert.deepEqual(JSON.parse(lines.at(-2)), { dailyId: ID, exit: 2, receipt: { run_id: ID, worstExit: 2 } });
    assert.equal(lines.at(-1), ID);
  }, { policy: { mail: { source: 'none' } }, daily: { notify: true, notifyTitle: 'Nightly done', after: ['/stub/after', '--x'] } });
  await withHome(async (home) => {
    const fake = fakeExec();
    const { lines } = await daily(home, fake, { platform: 'darwin', env: { CJ_NOTIFY: '0' } });
    assert.equal(fake.calls.some((call) => ['notify', 'receipt'].includes(call.name)), false);
    assert.equal(lines.some((line) => line.startsWith('RECEIPT')), false);
  }, { policy: { mail: { source: 'none' } }, daily: { notify: true, summary: false } });
});

test('the full receipt path with mail none exits 0 through the real daily-finalize', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'career-journal-daily-real-'));
  try {
    await setup(home, { timezone: 'UTC', email: { mode: 'skip' } });
    await mkdir(path.join(home, '.career-journal', 'profile'), { recursive: true });
    await writeFile(path.join(home, '.career-journal', 'profile', 'review-policy.json'), JSON.stringify({ mail: { source: 'none' } }));
    const real = [process.execPath, path.join(process.cwd(), 'bin', 'career-journal.mjs')];
    const fake = fakeExec({ finalize: () => undefined });
    const exec = async (argv, timeout) => (['finalize', 'receipt'].includes(stageName(['NODE', ...argv.slice(1)])) && argv[0] === real[0]
      ? runCommand(argv, timeout) : fake.exec(['NODE', ...argv.slice(1)], timeout));
    const io = memoryIO();
    const runtime = createRuntime({ root: process.cwd(), version: '3.0.0' });
    runtime.daily = { cli: real, options: { exec, now: () => NOW, env: {}, platform: 'linux', sleep: async () => {} } };
    const code = await runCli(['daily', 'run', '--home', home], io, runtime);
    assert.equal(code, 0, io.stderr);
    const id = 'daily-2026-12-03-0305';
    assert.equal(io.stdout.trimEnd().split('\n').at(-1), id);
    const receipt = JSON.parse(await readFile(path.join(home, '.career-journal', 'runs', `${id}.json`), 'utf8'));
    assert.equal(receipt.status, 'ok');
    assert.deepEqual(receipt.stages.map((stage) => stage.name), ['scan', 'review', 'fit', 'report', 'prune']);
    assert.match(io.stdout, new RegExp(`RECEIPT .*${id}|RECEIPT `));
  } finally { await rm(home, { recursive: true, force: true }); }
});

test('acquireLock: a held lock blocks a second runner; release and the death of the holder free it', async () => {
  const { acquireLock } = await import('../../src/daily/run.mjs');
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { spawn } = await import('node:child_process');
  const os = await import('node:os');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'daily-lock-'));
  const file = path.join(dir, 'daily-lock.sqlite');
  try {
    const release = acquireLock(file);
    assert.equal(typeof release, 'function');
    assert.equal(acquireLock(file), null, 'a second runner is refused while the lock is held');
    release();
    const again = acquireLock(file);
    assert.equal(typeof again, 'function', 'released locks can be taken again');
    again();
    // A holder that is killed without releasing: the OS drops its lock, so the next runner proceeds.
    const holder = spawn(process.execPath, ['--input-type=module', '-e',
      `import { DatabaseSync } from 'node:sqlite'; const db = new DatabaseSync(${JSON.stringify(file)}); db.exec('BEGIN EXCLUSIVE'); console.log('held'); setInterval(() => {}, 1000);`]);
    await new Promise((resolve) => holder.stdout.once('data', resolve));
    assert.equal(acquireLock(file), null, 'blocked by the other process');
    holder.kill('SIGKILL');
    await new Promise((resolve) => holder.once('exit', resolve));
    const afterDeath = acquireLock(file);
    assert.equal(typeof afterDeath, 'function', 'a dead holder leaves no stale lock');
    afterDeath();
  } finally { await rm(dir, { recursive: true, force: true }); }
});
