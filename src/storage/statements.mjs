// Prepared statements reused per connection. The scan's ingest runs the same few lookups and writes for every row
// (hundreds of thousands a night); compiling each one again per row cost more than running it. Only for get/run/all:
// a cached statement must not be shared by two open iterate() loops.
const caches = new WeakMap();

// close() finalizes every statement of a connection, also when the same DatabaseSync is opened again; a finalized
// statement throws on any access, so the connection's cache is dropped and the statement prepared afresh.
const finalized = (prepared) => {
  try { void prepared.sourceSQL; return false; } catch (error) { if (error?.code === 'ERR_INVALID_STATE') return true; throw error; }
};

export function statement(db, sql) {
  let cache = caches.get(db);
  if (!cache) caches.set(db, cache = new Map());
  let prepared = cache.get(sql);
  if (prepared && finalized(prepared)) { cache.clear(); prepared = undefined; }
  if (!prepared) cache.set(sql, prepared = db.prepare(sql));
  return prepared;
}
