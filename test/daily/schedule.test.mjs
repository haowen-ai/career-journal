import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runCli } from '../../src/cli/main.mjs';
import { createRuntime } from '../../src/runtime/create-runtime.mjs';
import { renderDailyLaunchd, renderDailyCron, parseAt, DAILY_LABEL } from '../../src/daily/schedule.mjs';
import { memoryIO } from '../support/helpers.mjs';

async function scratch(run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'career-journal-daily-schedule-'));
  try { await run(dir); } finally { await rm(dir, { recursive: true, force: true }); }
}

function cli(args, daily) {
  const io = memoryIO();
  const runtime = createRuntime({ root: '/repo', version: '3.0.0' });
  runtime.daily = daily;
  return runCli(args, io, runtime).then((code) => ({ code, io }));
}

test('the launchd plist runs daily run under caffeinate with its own label, time and log dir', () => {
  const plist = renderDailyLaunchd({ node: '/opt/node/bin/node', cli: '/repo/bin/career-journal.mjs', home: '/data/cj', at: '21:30' });
  assert.match(plist, /<key>Label<\/key><string>io\.career-journal\.daily<\/string>/);
  const args = [...plist.match(/<key>ProgramArguments<\/key><array>(.*?)<\/array>/)[1].matchAll(/<string>(.*?)<\/string>/g)].map((m) => m[1]);
  assert.deepEqual(args, ['/usr/bin/caffeinate', '-is', '/opt/node/bin/node', '/repo/bin/career-journal.mjs', 'daily', 'run',
    '--home', '/data/cj', '--log-dir', '/data/cj/.career-journal/logs']);
  assert.match(plist, /<key>Hour<\/key><integer>21<\/integer><key>Minute<\/key><integer>30<\/integer>/);
  assert.match(plist, /<key>PATH<\/key><string>\/opt\/node\/bin:/);
  assert.match(plist, /<key>RunAtLoad<\/key><false\/>/);
  assert.match(plist, /<key>StandardOutPath<\/key><string>\/dev\/null<\/string>/);
  assert.match(plist, /<key>StandardErrorPath<\/key><string>\/data\/cj\/\.career-journal\/logs\/launchd-stderr\.log<\/string>/);
  assert.match(renderDailyLaunchd({ node: '/n', cli: '/a&b<c>', home: '/h', at: '9:05' }), /<string>\/a&amp;b&lt;c&gt;<\/string>/);
  assert.deepEqual(parseAt('9:05'), { hour: 9, minute: 5 });
  for (const bad of ['24:00', '21:60', '2100', '', 'noon']) assert.throws(() => parseAt(bad), /HH:MM/);
});

test('the crontab line uses the configured time zone', () => {
  assert.equal(renderDailyCron({ node: '/n', cli: '/r/bin/cj.mjs', home: '/h', at: '21:00', timezone: 'America/Chicago' }),
    "CRON_TZ=America/Chicago\n0 21 * * * '/n' '/r/bin/cj.mjs' 'daily' 'run' '--home' '/h' '--log-dir' '/h/.career-journal/logs'\n");
});

test('daily install writes only its own plist and loads only its own label; uninstall removes only it', async () => scratch(async (dir) => {
  const agents = path.join(dir, 'LaunchAgents');
  await mkdir(agents);
  const other = path.join(agents, 'com.example.other.plist');
  await writeFile(other, 'keep');
  const calls = [];
  const exec = async (argv) => { calls.push(argv); return { code: 0, stdout: '', stderr: '' }; };
  const home = path.join(dir, 'home');
  const daily = { node: '/opt/node/bin/node', schedule: { platform: 'darwin', agentsDir: agents, exec, user: 501 } };
  const installed = await cli(['daily', 'install', '--home', home, '--at', '20:15'], daily);
  assert.equal(installed.code, 0, installed.io.stderr);
  assert.deepEqual((await readdir(agents)).sort(), ['com.example.other.plist', `${DAILY_LABEL}.plist`]);
  const plist = await readFile(path.join(agents, `${DAILY_LABEL}.plist`), 'utf8');
  assert.match(plist, /<string>\/repo\/bin\/career-journal\.mjs<\/string>/);
  assert.match(plist, /<integer>20<\/integer>.*<integer>15<\/integer>/);
  assert.deepEqual(calls, [['/bin/launchctl', 'bootout', `gui/501/${DAILY_LABEL}`],
    ['/bin/launchctl', 'bootstrap', 'gui/501', path.join(agents, `${DAILY_LABEL}.plist`)]]);
  calls.length = 0;
  const removed = await cli(['daily', 'uninstall'], daily);
  assert.equal(removed.code, 0);
  assert.deepEqual(await readdir(agents), ['com.example.other.plist']);
  assert.equal(await readFile(other, 'utf8'), 'keep');
  assert.deepEqual(calls, [['/bin/launchctl', 'bootout', `gui/501/${DAILY_LABEL}`]]);
}));

test('daily install on Linux prints the crontab line and installs nothing', async () => scratch(async (dir) => {
  const calls = [];
  const { code, io } = await cli(['daily', 'install', '--home', dir], { node: '/n', schedule: { platform: 'linux', exec: async (argv) => calls.push(argv) } });
  assert.equal(code, 0);
  assert.match(io.stdout, /crontab -e/);
  assert.match(io.stdout, /^0 21 \* \* \* '\/n' '\/repo\/bin\/career-journal\.mjs' 'daily' 'run'/m);
  assert.deepEqual(calls, []);
  assert.equal((await cli(['daily', 'install', '--home', dir, '--at', '25:00'], { node: '/n', schedule: { platform: 'linux' } })).code, 1);
}));

test('daily run --log-dir tees everything it prints to daily-<date>.log', async () => scratch(async (dir) => {
  const home = path.join(dir, 'home');
  await mkdir(path.join(home, '.career-journal', 'profile'), { recursive: true });
  await writeFile(path.join(home, '.career-journal', 'config.json'), JSON.stringify({ schemaVersion: 1, timezone: 'UTC' }));
  await writeFile(path.join(home, '.career-journal', 'profile', 'review-policy.json'), JSON.stringify({ mail: { source: 'none' } }));
  const exec = async (argv) => (argv.includes('daily-finalize')
    ? { code: 0, stdout: JSON.stringify({ run_id: argv[argv.indexOf('--run-id') + 1], worstExit: 0 }), stderr: '' }
    : { code: 0, stdout: argv.includes('receipt') ? 'all fine' : '', stderr: argv.includes('scan') ? 'scan note' : '' });
  const now = () => new Date('2026-12-03T02:00:00Z');
  const logs = path.join(dir, 'logs');
  const { code, io } = await cli(['daily', 'run', '--home', home, '--log-dir', logs], { cli: ['N', 'C'], options: { exec, now, env: {}, platform: 'linux' } });
  assert.equal(code, 0, io.stderr);
  const files = await readdir(logs);
  assert.equal(files.length, 1);
  assert.match(files[0], /^daily-\d{4}-\d{2}-\d{2}\.log$/);
  const log = await readFile(path.join(logs, files[0]), 'utf8');
  assert.match(log, /STAGE scan status=ok exit=0\nscan note\n/);
  assert.match(log, /RECEIPT all fine\ndaily-2026-12-03-0200\n$/);
  assert.equal(io.stdout.trimEnd().split('\n').at(-1), 'daily-2026-12-03-0200');
}));

test('daily with no subcommand prints usage and exits 2', async () => {
  const { code, io } = await cli(['daily'], {});
  assert.equal(code, 2);
  assert.match(io.stderr, /daily run/);
});
