import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { statement } from '../../src/storage/statements.mjs';

test('a statement is prepared once per connection and SQL text', () => {
  const one = new DatabaseSync(':memory:');
  const two = new DatabaseSync(':memory:');
  try {
    for (const db of [one, two]) db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)');
    const sql = 'INSERT INTO t (v) VALUES (?)';
    assert.equal(statement(one, sql), statement(one, sql));
    assert.notEqual(statement(one, sql), statement(two, sql));
    statement(one, sql).run('a');
    statement(one, sql).run('b');
    assert.deepEqual(statement(one, 'SELECT v FROM t ORDER BY id').all().map((row) => row.v), ['a', 'b']);
    assert.equal(statement(two, 'SELECT COUNT(*) n FROM t').get().n, 0);
  } finally { one.close(); two.close(); }
});

test('a cached statement prepared before a schema change sees the new schema', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT); INSERT INTO t (v) VALUES ('a')");
    const select = statement(db, 'SELECT * FROM t ORDER BY id');
    assert.deepEqual(Object.keys(select.get()), ['id', 'v']);
    db.exec('ALTER TABLE t ADD COLUMN w TEXT');
    assert.equal(statement(db, 'SELECT * FROM t ORDER BY id'), select);
    assert.deepEqual(Object.keys(statement(db, 'SELECT * FROM t ORDER BY id').get()), ['id', 'v', 'w']);
  } finally { db.close(); }
});

test('a connection closed and opened again gets freshly prepared statements', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const first = statement(db, 'SELECT 1 x');
    assert.equal(first.get().x, 1);
    db.close();
    db.open();
    const again = statement(db, 'SELECT 1 x');
    assert.notEqual(again, first);
    assert.equal(again.get().x, 1);
    assert.equal(statement(db, 'SELECT 1 x'), again);
  } finally { if (db.isOpen) db.close(); }
});
