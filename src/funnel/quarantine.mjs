// Rows a scan could not accept (plan 2026-11-18). A quarantined row changes how loudly a list is reported, never
// whether the list counts as fully classified: it stays open here until it is recovered or proven gone.
import { createHash } from 'node:crypto';
import { listingKeyOf } from '../scan/listing-key.mjs';

const keyOf = (source, partition) => `${source}\0${partition}`;

// The board's own id when the row has one; otherwise the fields that identify it, so a changing date does not make
// the same broken row look new every night.
export function quarantineKey(record, reason) {
  return listingKeyOf(record) || `row:${createHash('sha256').update(JSON.stringify([reason, record?.company ?? '', record?.title ?? '', record?.url ?? ''])).digest('hex')}`;
}

export function openQuarantine(db, source, partition) {
  return db.prepare('SELECT * FROM quarantined_listings WHERE source=? AND partition=? AND resolved_at IS NULL ORDER BY first_seen_at,row_key').all(source, partition);
}

// Keys (source + NUL + partition) of the lists holding an open row.
export function listsWithOpenQuarantine(db) {
  return new Set(db.prepare('SELECT DISTINCT source,partition FROM quarantined_listings WHERE resolved_at IS NULL').all().map((row) => keyOf(row.source, row.partition)));
}

export function rememberQuarantined(db, { source, partition, record, reason, now, runId }) {
  db.prepare(`INSERT INTO quarantined_listings (source,partition,row_key,reason,url,title,first_seen_at,first_run_id,last_seen_at,last_run_id)
    VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(source,partition,row_key) DO UPDATE SET reason=excluded.reason,url=excluded.url,title=excluded.title,
      last_seen_at=excluded.last_seen_at,last_run_id=excluded.last_run_id,
      first_seen_at=CASE WHEN resolved_at IS NULL THEN first_seen_at ELSE excluded.first_seen_at END,
      first_run_id=CASE WHEN resolved_at IS NULL THEN first_run_id ELSE excluded.first_run_id END,
      resolved_at=NULL,resolved_run_id=NULL,resolution=NULL`)
    .run(source, partition, quarantineKey(record, reason), String(reason), record?.url ?? null, record?.title ?? null, now, runId ?? null, now, runId ?? null);
}

export function recoverQuarantined(db, { source, partition, rowKey, now, runId }) {
  db.prepare(`UPDATE quarantined_listings SET resolved_at=?,resolved_run_id=?,resolution='recovered' WHERE source=? AND partition=? AND row_key=? AND resolved_at IS NULL`)
    .run(now, runId ?? null, source, partition, rowKey);
}

// In the scan's final transaction, before health is assessed: a complete read that did not show an open row proves it
// has left the board. Any weaker read (error, truncated, early stop, batch not written) proves nothing.
export function settleQuarantine(db, { runId, now, sources, ingested }) {
  const open = listsWithOpenQuarantine(db);
  if (!open.size) return 0;
  const gone = db.prepare(`UPDATE quarantined_listings SET resolved_at=?,resolved_run_id=?,resolution='gone'
    WHERE source=? AND partition=? AND resolved_at IS NULL AND COALESCE(last_run_id,'')<>?`);
  let settled = 0;
  for (const item of sources) {
    const key = keyOf(item.source, item.partition);
    if (!open.has(key) || !['ok', 'empty'].includes(item.status) || item.truncated || item.capDetected) continue;
    if (item.collection != null && item.collection !== 'complete') continue;
    if (!ingested.has(key) && Number(item.rawCount ?? item.count ?? 0) > 0) continue;
    settled += Number(gone.run(now, runId, item.source, item.partition, runId).changes);
  }
  return settled;
}
