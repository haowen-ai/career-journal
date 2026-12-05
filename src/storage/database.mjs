import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { migration001 } from './migrations/001-initial.mjs';
import { migration002 } from './migrations/002-email-account-settings.mjs';
import { migration003 } from './migrations/003-application-tasks.mjs';
import { migration004 } from './migrations/004-task-links.mjs';
import { migration005 } from './migrations/005-role-queue.mjs';
import { migration006 } from './migrations/006-funnel.mjs';
import { migration007 } from './migrations/007-posting-merge-index.mjs';
import { migration008 } from './migrations/008-out-of-direction.mjs';
import { migration009 } from './migrations/009-review-lookup-indexes.mjs';
import { migration010 } from './migrations/010-seen-listings.mjs';
import { migration011 } from './migrations/011-seen-refresh.mjs';
import { migration012 } from './migrations/012-quarantined-listings.mjs';
import { migration013 } from './migrations/013-sighting-observation-index.mjs';
import { migration014 } from './migrations/014-learning-loop.mjs';
import { migration015 } from './migrations/015-seen-size-drop.mjs';
import { migration016 } from './migrations/016-watermark-read-plan.mjs';

export const schemaMigrations = [migration001, migration002, migration003, migration004, migration005, migration006, migration007, migration008, migration009, migration010, migration011, migration012, migration013, migration014, migration015, migration016];

// A writer waits this long for another writer's transaction (a scan batch, a prune) before failing.
export const BUSY_TIMEOUT_MS = 120_000;

export function openDatabase(file) {
  const resolved = file === ':memory:' ? file : path.resolve(file);
  if (resolved !== ':memory:') mkdirSync(path.dirname(resolved), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(resolved);
  db.exec(`PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};`);
  return db;
}

export function openReadOnlyDatabase(file) {
  const resolved = path.resolve(file);
  const db = new DatabaseSync(resolved, { readOnly: true });
  db.exec(`PRAGMA foreign_keys = ON; PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};`);
  return db;
}

export function pendingMigrationError(pending) {
  return new Error(`Database migrations pending: ${pending.join(', ')}. Run career-journal migrate --dry-run, create a backup, then run career-journal migrate --apply.`);
}

function appliedVersions(db) {
  const exists = db.prepare("SELECT 1 value FROM sqlite_master WHERE type='table' AND name='schema_migrations'").get();
  if (!exists) return new Set();
  return new Set(db.prepare('SELECT version FROM schema_migrations').all().map((row) => Number(row.version)));
}

export function migrate(db, { dryRun = false, migrations = schemaMigrations } = {}) {
  assertSchemaNotNewer(db);
  const existing = appliedVersions(db);
  const pending = migrations.filter((item) => !existing.has(item.version) || item.needsRepair?.(db));
  if (dryRun) return { pending: pending.map((item) => item.version), applied: [] };
  const applied = [];
  for (const item of pending) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TEXT NOT NULL
      );`);
      const repairing = existing.has(item.version);
      db.exec(repairing ? item.repairSql : item.sql);
      if (repairing) db.prepare('UPDATE schema_migrations SET name=?,applied_at=? WHERE version=?').run(item.name, new Date().toISOString(), item.version);
      else db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
        .run(item.version, item.name, new Date().toISOString());
      db.exec('COMMIT');
      applied.push(item.version);
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  return { pending: [], applied };
}

export function assertSchemaNotNewer(db) {
  const highest = Math.max(0, ...appliedVersions(db));
  if (highest > Math.max(...schemaMigrations.map((item) => item.version))) {
    throw new Error(`database schema ${highest} is newer than this CAREER JOURNAL; upgrade`);
  }
}
