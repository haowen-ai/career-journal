export const migration011 = {
  version: 11,
  name: 'seen-refresh',
  // Plan 2026-11-17 (docs/dev/incremental-rule-refresh.md). seen_ids: the rules hash a listing was last classified
  // under, its listing signature, the posting it resolved to, and when it was last enumerated. seen_baselines.rules_hash:
  // the rules hash of the list's last complete read (early stop waits for it); run_started_at: the start of the run that
  // last read the list (retention keeps the current records of listings that run saw; runs rows expire).
  // scan_size_drops: every company the scan dropped as small; one that is no longer small changes the rules hash.
  sql: `
    ALTER TABLE seen_ids ADD COLUMN signature TEXT;
    ALTER TABLE seen_ids ADD COLUMN rules_hash TEXT;
    ALTER TABLE seen_ids ADD COLUMN posting_id TEXT;
    ALTER TABLE seen_ids ADD COLUMN last_seen_at TEXT;
    ALTER TABLE seen_ids ADD COLUMN last_run_id TEXT;
    CREATE INDEX IF NOT EXISTS seen_ids_posting_idx ON seen_ids(posting_id,source,partition);
    ALTER TABLE seen_baselines ADD COLUMN rules_hash TEXT;
    ALTER TABLE seen_baselines ADD COLUMN run_started_at TEXT;
    CREATE TABLE IF NOT EXISTS scan_size_drops (company TEXT PRIMARY KEY, first_dropped_at TEXT NOT NULL) WITHOUT ROWID;
  `,
};
