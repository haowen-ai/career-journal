import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDatabase, migrate, schemaMigrations } from '../../src/storage/database.mjs';

test('dry run plans schema versions 1 through 8 without writing', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'career-journal-db-'));
  try {
    const db = openDatabase(path.join(home, 'career-journal.db'));
    assert.deepEqual(migrate(db, { dryRun: true }).pending, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
    assert.throws(() => db.prepare('SELECT * FROM applications').all(), /no such table/);
    assert.deepEqual(migrate(db).applied, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((row) => row.name);
    for (const name of ['applications', 'application_events', 'artifacts', 'email_accounts', 'automations', 'decision_traces', 'application_tasks', 'schema_migrations']) assert.ok(tables.includes(name), name);
    const accountColumns = new Set(db.prepare('PRAGMA table_info(email_accounts)').all().map((column) => column.name));
    for (const name of ['config_json', 'revision', 'last_run_id', 'last_batch_hash', 'last_fetched_at']) assert.ok(accountColumns.has(name), name);
    assert.deepEqual(migrate(db).applied, []);
    db.close();
  } finally { await rm(home, { recursive: true, force: true }); }
});

async function withDatabase(run) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'career-journal-db-'));
  const db = openDatabase(path.join(home, 'career-journal.db'));
  try { await run(db); } finally { db.close(); await rm(home, { recursive: true, force: true }); }
}

const insertApplication = (db, id) => db.prepare(`INSERT INTO applications (id, company, role, status, created_at, updated_at)
  VALUES (?, 'Acme', 'Intern', 'applied', '2026-09-01T00:00:00Z', '2026-09-01T00:00:00Z')`).run(id);

test('migration 3 creates application_tasks with constraints, defaults, index, and cascade', async () => withDatabase(async (db) => {
  migrate(db);
  const columns = db.prepare('PRAGMA table_info(application_tasks)').all();
  assert.deepEqual(columns.map((column) => column.name), [
    'id', 'application_id', 'kind', 'title', 'platform', 'due_at', 'due_note', 'status', 'note', 'source_json', 'created_at', 'updated_at', 'link',
  ]);
  const nullable = Object.fromEntries(columns.map((column) => [column.name, column.notnull === 0]));
  assert.equal(nullable.platform, true);
  assert.equal(nullable.due_at, true);
  assert.equal(nullable.link, true);
  for (const name of ['application_id', 'kind', 'title', 'due_note', 'status', 'note', 'source_json', 'created_at', 'updated_at']) assert.equal(nullable[name], false, name);
  const indexColumns = db.prepare("PRAGMA index_info('application_tasks_status_due_idx')").all().map((column) => column.name);
  assert.deepEqual(indexColumns, ['status', 'due_at']);

  insertApplication(db, 'acme-intern');
  db.prepare(`INSERT INTO application_tasks (id, application_id, kind, title, created_at, updated_at)
    VALUES ('task-1', 'acme-intern', 'assessment', 'Online assessment', '2026-09-02T00:00:00Z', '2026-09-02T00:00:00Z')`).run();
  assert.deepEqual({ ...db.prepare("SELECT due_at, due_note, status, note, source_json FROM application_tasks WHERE id = 'task-1'").get() },
    { due_at: null, due_note: '', status: 'open', note: '', source_json: '{}' });
  const insert = (id, kind, status) => db.prepare(`INSERT INTO application_tasks (id, application_id, kind, title, status, created_at, updated_at)
    VALUES (?, 'acme-intern', ?, 'Step', ?, '2026-09-02T00:00:00Z', '2026-09-02T00:00:00Z')`).run(id, kind, status);
  assert.throws(() => insert('bad-kind', 'quiz', 'open'), /CHECK constraint failed/);
  assert.throws(() => insert('bad-status', 'interview', 'skipped'), /CHECK constraint failed/);
  assert.throws(() => db.prepare(`INSERT INTO application_tasks (id, application_id, kind, title, created_at, updated_at)
    VALUES ('orphan', 'missing', 'other', 'Step', '2026-09-02T00:00:00Z', '2026-09-02T00:00:00Z')`).run(), /FOREIGN KEY constraint failed/);
  db.prepare("DELETE FROM applications WHERE id = 'acme-intern'").run();
  assert.equal(db.prepare('SELECT COUNT(*) count FROM application_tasks').get().count, 0);
}));

test('an already-migrated version 2 database upgrades through version 10 in place', async () => withDatabase(async (db) => {
  assert.deepEqual(migrate(db, { migrations: schemaMigrations.slice(0, 2) }).applied, [1, 2]);
  insertApplication(db, 'kept');
  assert.deepEqual(migrate(db, { dryRun: true }).pending, [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
  assert.deepEqual(migrate(db).applied, [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
  assert.equal(db.prepare("SELECT company FROM applications WHERE id = 'kept'").get().company, 'Acme');
  assert.equal(db.prepare('SELECT COUNT(*) count FROM application_tasks').get().count, 0);
  assert.deepEqual(db.prepare('SELECT version, name FROM schema_migrations ORDER BY version').all().map((row) => ({ ...row })), [
    { version: 1, name: 'initial' },
    { version: 2, name: 'email-account-settings' },
    { version: 3, name: 'application-tasks' },
    { version: 4, name: 'task-links' },
    { version: 5, name: 'role-queue' },
    { version: 6, name: 'funnel' },
    { version: 7, name: 'posting-merge-index' },
    { version: 8, name: 'out-of-direction' },
    { version: 9, name: 'review-lookup-indexes' },
    { version: 10, name: 'seen-listings' },
    { version: 11, name: 'seen-refresh' },
    { version: 12, name: 'quarantined-listings' },
    { version: 13, name: 'sighting-observation-index' },
    { version: 14, name: 'learning-loop' },
    { version: 15, name: 'seen-size-drop' },
    { version: 16, name: 'watermark-read-plan' },
  ]);
  assert.deepEqual(migrate(db).applied, []);
}));

test('migration 5 adds nullable role-queue columns and a source index without touching existing rows', async () => withDatabase(async (db) => {
  assert.deepEqual(migrate(db, { migrations: schemaMigrations.slice(0, 4) }).applied, [1, 2, 3, 4]);
  insertApplication(db, 'kept');
  assert.deepEqual(migrate(db, { migrations: schemaMigrations.slice(0, 5) }).applied, [5]);
  const queueColumns = ['source', 'source_id', 'location', 'posted_at', 'deadline_at', 'fit', 'fit_confidence', 'fit_note', 'verified_at', 'skip_reason'];
  const columns = db.prepare('PRAGMA table_info(applications)').all();
  assert.deepEqual(columns.map((column) => column.name).slice(-queueColumns.length), queueColumns);
  for (const column of columns.filter((item) => queueColumns.includes(item.name))) {
    assert.equal(column.notnull, 0, column.name);
    assert.equal(column.dflt_value, null, column.name);
  }
  assert.equal(columns.find((column) => column.name === 'fit_confidence').type, 'REAL');
  assert.deepEqual(db.prepare("PRAGMA index_info('applications_source_idx')").all().map((column) => column.name), ['source', 'source_id']);
  const kept = db.prepare("SELECT company, status, source, fit, skip_reason FROM applications WHERE id = 'kept'").get();
  assert.deepEqual({ ...kept }, { company: 'Acme', status: 'applied', source: null, fit: null, skip_reason: null });
}));

test('migration 13 indexes the sighting foreign key to observations, and accepts a hand-made index', async () => withDatabase(async (db) => {
  assert.deepEqual(migrate(db, { migrations: schemaMigrations.slice(0, 12) }).applied, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  db.exec('CREATE INDEX observation_sightings_observation_idx ON observation_sightings(observation_id)');
  assert.deepEqual(migrate(db, { migrations: schemaMigrations.slice(0, 13) }).applied, [13]);
  const plan = db.prepare("EXPLAIN QUERY PLAN SELECT 1 FROM observation_sightings WHERE observation_id = 'o-1'").all().map((row) => row.detail).join(' ');
  assert.match(plan, /observation_sightings_observation_idx/);
}));

test('migration 14 creates the answer log and proposals, and backfills user review-log rows as history', async () => withDatabase(async (db) => {
  assert.deepEqual(migrate(db, { migrations: schemaMigrations.slice(0, 13) }).applied, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
  const at = '2026-11-02T03:00:00.000Z';
  for (const id of ['p-1', 'p-2', 'p-3']) {
    db.prepare(`INSERT INTO postings (id, company, title, canonical_url, first_seen, last_seen, listed, availability, created_at, updated_at)
      VALUES (?, 'Example Corp', 'Data Intern', ?, ?, ?, 1, 'open', ?, ?)`).run(id, `https://example.test/${id}`, at, at, at, at);
  }
  const log = (posting, kind, payload) => db.prepare("INSERT INTO review_log(posting_id,at,stage,kind,payload_json) VALUES (?,?,'deliver',?,?)").run(posting, at, kind, payload).lastInsertRowid;
  const resolved = log('p-1', 'user', JSON.stringify({ decision: 'not_eligible', reason: 'too far', actor: 'user' }));
  const verified = log('p-2', 'user', JSON.stringify({ actor: 'apply', result: 'ok', reason: 'checked' }));
  const bare = log('p-3', 'user', '{}');
  log('p-3', 'user', 'not json');
  log('p-1', 'delivery', JSON.stringify({ actor: 'coordinator', result: 'skip', reason: 'rule' }));
  assert.deepEqual(migrate(db, { migrations: schemaMigrations.slice(0, 14) }).applied, [14]);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((row) => row.name);
  for (const name of ['user_answers', 'proposals']) assert.ok(tables.includes(name), name);
  const proposalColumns = db.prepare('PRAGMA table_info(proposals)').all().map((column) => column.name);
  for (const name of ['payload_json', 'preview_hash', 'before_hash', 'after_hash', 'recheck_json', 'recheck_plan_json']) assert.ok(proposalColumns.includes(name), name);
  const indexes = db.prepare("SELECT name FROM sqlite_master WHERE type='index'").all().map((row) => row.name);
  for (const name of ['user_answers_reason_idx', 'user_answers_hold_idx', 'user_answers_time_idx', 'proposals_status_idx', 'proposals_group_idx']) assert.ok(indexes.includes(name), name);
  const rows = db.prepare('SELECT posting_id, source, actor, decision, reason, review_log_id, detect_eligible, hold_fact_ids_json FROM user_answers ORDER BY review_log_id').all().map((row) => ({ ...row }));
  assert.deepEqual(rows, [
    { posting_id: 'p-1', source: 'history', actor: 'user', decision: 'skip', reason: 'too far', review_log_id: Number(resolved), detect_eligible: 0, hold_fact_ids_json: '[]' },
    { posting_id: 'p-2', source: 'history', actor: 'apply', decision: 'apply', reason: 'checked', review_log_id: Number(verified), detect_eligible: 0, hold_fact_ids_json: '[]' },
    { posting_id: 'p-3', source: 'history', actor: 'user', decision: 'skip', reason: '', review_log_id: Number(bare), detect_eligible: 0, hold_fact_ids_json: '[]' },
  ]);
  assert.throws(() => db.prepare("INSERT INTO user_answers(id,answered_at,source,actor,decision,reason) VALUES ('x',?,'chat','user','skip','r')").run(at), /CHECK constraint failed/);
  assert.throws(() => db.prepare("INSERT INTO user_answers(id,answered_at,source,actor,decision,reason) VALUES ('y',?,'history','user','maybe','r')").run(at), /CHECK constraint failed/);
  const proposal = (id, kind, status, evidence) => db.prepare(`INSERT INTO proposals(id,kind,status,group_key,evidence_key,answer_ids_json,scope_json,created_at,updated_at)
    VALUES (?,?,?,'g',?,'[]','{}',?,?)`).run(id, kind, status, evidence, at, at);
  proposal('a', 'fact', 'pending', 'e1');
  assert.throws(() => proposal('b', 'fact', 'pending', 'e1'), /UNIQUE constraint failed/);
  assert.throws(() => proposal('c', 'rule', 'pending', 'e2'), /CHECK constraint failed/);
  assert.throws(() => proposal('d', 'fact', 'open', 'e3'), /CHECK constraint failed/);
  assert.deepEqual(migrate(db, { migrations: schemaMigrations.slice(0, 14) }).applied, []);
}));

test('migration 15 adds the size-drop mark to seen ids', async () => withDatabase(async (db) => {
  assert.deepEqual(migrate(db, { migrations: schemaMigrations.slice(0, 14) }).applied.at(-1), 14);
  assert.deepEqual(migrate(db, { migrations: schemaMigrations.slice(0, 15) }).applied, [15]);
  assert.ok(db.prepare('PRAGMA table_info(seen_ids)').all().some((column) => column.name === 'size_drop'));
  assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='seen_ids_size_drop_idx'").get());
  assert.deepEqual(migrate(db, { migrations: schemaMigrations.slice(0, 15) }).applied, []);
}));

test('migration 16 adds the read plan and the last full read to list watermarks; existing rows start without them', async () => withDatabase(async (db) => {
  migrate(db, { migrations: schemaMigrations.slice(0, 15) });
  db.prepare("INSERT INTO list_watermarks (source,partition,completed_at,run_id) VALUES ('careerops','workday:Acme','2026-12-03T00:00:00.000Z','scan-1')").run();
  assert.deepEqual(migrate(db).applied, [16]);
  const columns = new Set(db.prepare('PRAGMA table_info(list_watermarks)').all().map((column) => column.name));
  assert.ok(columns.has('read_plan') && columns.has('full_read_at'));
  assert.deepEqual({ ...db.prepare('SELECT completed_at,read_plan,full_read_at FROM list_watermarks').get() },
    { completed_at: '2026-12-03T00:00:00.000Z', read_plan: null, full_read_at: null });
  assert.deepEqual(migrate(db).applied, []);
}));
