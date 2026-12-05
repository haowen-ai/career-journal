export const migration015 = {
  version: 15,
  name: 'seen-size-drop',
  // Field finding 2026-12-04 (docs/dev/incremental-rule-refresh.md). seen_ids.size_drop: the company a listing was last
  // dropped for as small (company_small), NULL otherwise. When that company stops being small, the scan releases exactly
  // those ids and their lists instead of changing the rules hash for every list.
  sql: `
    ALTER TABLE seen_ids ADD COLUMN size_drop TEXT;
    CREATE INDEX IF NOT EXISTS seen_ids_size_drop_idx ON seen_ids(size_drop) WHERE size_drop IS NOT NULL;
  `,
};
