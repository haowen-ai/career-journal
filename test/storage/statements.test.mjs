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
    // A schema change after preparing is picked up by the cached statement.
    one.exec('ALTER TABLE t ADD COLUMN w TEXT');
    assert.deepEqual(Object.keys(statement(one, 'SELECT * FROM t ORDER BY id').get()), ['id', 'v', 'w']);
  } finally { one.close(); two.close(); }
});
