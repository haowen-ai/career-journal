export const migration012 = {
  version: 12,
  name: 'quarantined-listings',
  // Plan 2026-11-18: a row the scan could not accept (no title, no URL) stays on record until it comes back valid
  // (recovered) or a complete read of its list no longer shows it (gone). While one is open the list gets no early stop
  // and its watermark does not move, so the row is read again every night.
  sql: `
    CREATE TABLE IF NOT EXISTS quarantined_listings (
      source TEXT NOT NULL, partition TEXT NOT NULL, row_key TEXT NOT NULL,
      reason TEXT NOT NULL, url TEXT, title TEXT,
      first_seen_at TEXT NOT NULL, first_run_id TEXT, last_seen_at TEXT NOT NULL, last_run_id TEXT,
      resolved_at TEXT, resolved_run_id TEXT, resolution TEXT CHECK (resolution IN ('recovered','gone')),
      PRIMARY KEY (source, partition, row_key)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS quarantined_listings_open_idx ON quarantined_listings(source, partition) WHERE resolved_at IS NULL;
  `,
};
