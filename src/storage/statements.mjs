// Prepared statements reused per connection. The scan's ingest runs the same few lookups and writes for every row
// (hundreds of thousands a night); compiling each one again per row cost more than running it. Only for get/run/all:
// a cached statement must not be shared by two open iterate() loops.
const caches = new WeakMap();

export function statement(db, sql) {
  let cache = caches.get(db);
  if (!cache) caches.set(db, cache = new Map());
  let prepared = cache.get(sql);
  if (!prepared) cache.set(sql, prepared = db.prepare(sql));
  return prepared;
}
