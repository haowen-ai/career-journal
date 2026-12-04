import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { setup } from '../../src/commands/setup.mjs';
import { runCli } from '../../src/cli/main.mjs';
import { createRuntime } from '../../src/runtime/create-runtime.mjs';
import { openDatabase } from '../../src/storage/database.mjs';
import { openHomeDatabase } from '../../src/runtime/home.mjs';
import { memoryIO } from '../support/helpers.mjs';

const NOW = new Date('2026-12-03T15:00:00Z');

async function cli(args) {
  const io = memoryIO();
  const runtime = createRuntime({ root: process.cwd(), version: '3.0.0' });
  runtime.now = () => NOW.toISOString();
  runtime.daily = { now: () => NOW };
  const code = await runCli(args, io, runtime);
  return { code, io };
}

async function withHome(run) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'career-journal-daily-health-'));
  try {
    await setup(home, { timezone: 'UTC', email: { mode: 'skip' } });
    await run(home, path.join(home, '.career-journal', 'career-journal.db'));
  } finally { await rm(home, { recursive: true, force: true }); }
}

const finalize = (home, id = 'daily-2026-12-03-0100', stages = ['scan=ok', 'review=ok', 'report=ok']) =>
  cli(['review', 'daily-finalize', '--home', home, '--run-id', id, ...stages.flatMap((stage) => ['--stage', stage])]);

test('daily health: no receipt fails; a fresh healthy receipt passes; it writes nothing unless --record-size', async () => withHome(async (home) => {
  const empty = await cli(['daily', 'health', '--home', home]);
  assert.equal(empty.code, 1);
  assert.match(empty.io.stdout, /FAIL no database yet/);
  assert.equal((await finalize(home)).code, 0);
  const healthy = await cli(['daily', 'health', '--home', home, '--json']);
  assert.equal(healthy.code, 0, healthy.io.stdout);
  const report = JSON.parse(healthy.io.stdout);
  assert.equal(report.verdict, 'healthy');
  assert.ok(report.items.some((item) => item.code === 'night' && item.kind === 'pass'));
  assert.equal(existsSync(path.join(home, '.career-journal', 'health')), false, 'read-only by default');
  assert.equal((await cli(['daily', 'health', '--home', home, '--record-size'])).code, 0);
  const history = await readFile(path.join(home, '.career-journal', 'health', 'db-size-history.tsv'), 'utf8');
  assert.match(history, /^2026-12-03\t\d+\n$/);
}));

test('daily health: an old receipt, a failed stage and a duplicate submission each fail', async () => withHome(async (home, dbFile) => {
  await finalize(home, 'daily-2026-11-30-0100', ['scan=ok', 'review=ok', 'mail=unknown']);
  const db = openDatabase(dbFile);
  try {
    const at = NOW.toISOString();
    db.prepare("UPDATE runs SET receipt_json=json_set(receipt_json,'$.run_date','2026-11-30') WHERE kind='daily'").run();
    db.prepare("INSERT INTO applications(id,company,role,status,created_at,updated_at) VALUES ('a1','ExampleCo','Analyst Intern','applied',?,?)").run(at, at);
    for (const id of ['e1', 'e2']) db.prepare(`INSERT INTO application_events(id,application_id,event_type,observed_at,recorded_at,title,source_json,content_hash)
      VALUES (?,'a1','submitted',?,?,'Submitted','{}',?)`).run(id, at, at, id);
  } finally { db.close(); }
  const { code, io } = await cli(['daily', 'health', '--home', home]);
  assert.equal(code, 1);
  assert.match(io.stdout, /FAIL the latest receipt is daily-2026-11-30-0100/);
  assert.match(io.stdout, /FAIL mail /);
  assert.match(io.stdout, /FAIL 2 submitted events on one application: ExampleCo — Analyst Intern \(a1\)/);
  assert.match(io.stdout, /Health: \d+ problem\(s\)/);
}));

test('daily health with no receipt yet fails', async () => withHome(async (home) => {
  (await openHomeDatabase(home)).db.close();
  const { code, io } = await cli(['daily', 'health', '--home', home]);
  assert.equal(code, 1);
  assert.match(io.stdout, /FAIL no daily receipt yet/);
}));

test('daily health: a live run makes it in progress (exit 3); a dead one fails', async () => withHome(async (home, dbFile) => {
  await finalize(home);
  const db = openDatabase(dbFile);
  const beat = new Date(NOW - 2 * 60000).toISOString();
  try {
    db.prepare(`INSERT INTO runs(run_id,kind,parent_run_id,owner,started_at,heartbeat_at,status,receipt_json) VALUES ('daily-2026-12-03-0100:prune','prune','daily-2026-12-03-0100','retention',?,?,'running','{}')`).run(beat, beat);
  } finally { db.close(); }
  const live = await cli(['daily', 'health', '--home', home]);
  assert.equal(live.code, 3, live.io.stdout);
  assert.match(live.io.stdout, /PENDING run daily-2026-12-03-0100:prune is still running/);
  const stale = openDatabase(dbFile);
  try { stale.prepare("UPDATE runs SET heartbeat_at=? WHERE kind='prune'").run(new Date(NOW - 60 * 60000).toISOString()); } finally { stale.close(); }
  const dead = await cli(['daily', 'health', '--home', home]);
  assert.equal(dead.code, 1);
  assert.match(dead.io.stdout, /FAIL run daily-2026-12-03-0100:prune is marked running but has had no heartbeat for 60 min/);
}));

test('daily health: the database may not grow past the configured share of its size a week earlier', async () => withHome(async (home) => {
  await finalize(home);
  await mkdir(path.join(home, '.career-journal', 'health'), { recursive: true });
  await writeFile(path.join(home, '.career-journal', 'health', 'db-size-history.tsv'), '2026-11-20\t100\n2026-11-25\t1000\n');
  const grown = await cli(['daily', 'health', '--home', home]);
  assert.equal(grown.code, 1);
  assert.match(grown.io.stdout, /FAIL the database is \d+ MB, more than 10% larger than on 2026-11-25/);
  const config = JSON.parse(await readFile(path.join(home, '.career-journal', 'config.json'), 'utf8'));
  config.daily = { health: { dbGrowthPct: 100_000_000 } };
  await writeFile(path.join(home, '.career-journal', 'config.json'), JSON.stringify(config));
  assert.equal((await cli(['daily', 'health', '--home', home])).code, 0);
  config.daily = { health: { dbMaxMb: -1 } };
  await writeFile(path.join(home, '.career-journal', 'config.json'), JSON.stringify(config));
  assert.equal((await cli(['daily', 'health', '--home', home])).code, 1);
}));

// Field finding 2026-12-03: the nightly runs two tagged dailies ("other", then "workday"); the eligible-0 warning compared
// each with whichever daily ran before it. It now reads the previous receipt of the same tag (untagged with untagged),
// and only when both judged something.
test('review receipt --summary compares eligible 0 with the previous daily of the same tag only', async () => withHome(async (home) => {
  const nights = [
    ['daily-2026-12-01-2100', 'other', '2026-12-02T03:00:00Z', 3],
    ['daily-2026-12-01-2140', 'workday', '2026-12-02T03:40:00Z', 2],
    ['daily-2026-12-02-2100', 'other', '2026-12-03T03:00:00Z', 4],
    ['daily-2026-12-02-2140', 'workday', '2026-12-03T03:40:00Z', 0],
    ['daily-2026-12-03-0100', null, '2026-12-03T07:00:00Z', 5],
  ];
  const { db } = await openHomeDatabase(home);
  try {
    for (const [id, , started, judged] of nights) {
      db.prepare(`INSERT INTO runs(run_id,kind,parent_run_id,owner,started_at,heartbeat_at,finished_at,status,receipt_json) VALUES (?,'review',?,'t',?,?,?,'ok',?)`)
        .run(`${id}:review`, id, started, started, started, JSON.stringify({ kind: 'review', counts: { judged, eligible: 0 }, backlog: { due: 0, actionable_due: 0, held: 0 } }));
    }
  } finally { db.close(); }
  for (const [id, tag] of nights) {
    const { code, io } = await cli(['review', 'daily-finalize', '--home', home, '--run-id', id, '--stage', `review=ok:${id}:review`, ...(tag ? ['--tag', tag] : []), '--json']);
    assert.equal(code, 0, io.stderr);
    assert.equal(JSON.parse(io.stdout).tag ?? null, tag);
  }
  const summary = async (id) => (await cli(['review', 'receipt', '--home', home, '--run-id', id, '--summary'])).io.stdout;
  assert.match(await summary('daily-2026-12-02-2100'), /eligible 0 two runs in a row/, 'other after other, both judged');
  assert.doesNotMatch(await summary('daily-2026-12-02-2140'), /eligible 0 two runs in a row/, 'workday judged 0 tonight');
  assert.doesNotMatch(await summary('daily-2026-12-01-2140'), /eligible 0 two runs in a row/, 'first workday: the earlier other run is not its schedule');
  assert.doesNotMatch(await summary('daily-2026-12-03-0100'), /eligible 0 two runs in a row/, 'no earlier untagged daily');
}));
