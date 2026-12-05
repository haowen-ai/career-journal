export const migration016 = {
  version: 16,
  name: 'watermark-read-plan',
  // Field finding 2026-12-04 (Workday shadow test). list_watermarks.read_plan: the query streams (JSON list) of the read
  // that moved the watermark, as the provider reported them; a provider that reports none leaves it NULL. A Workday
  // stream may stop early only when the stored plan holds it. list_watermarks.full_read_at: the start of the last run
  // that read the list to its end (collection complete); a list whose full read is older than
  // scan.incremental.earlyStop.fullReadAfterDays for its provider is read in full again. Existing rows start with both
  // NULL, so every such list is read in full once and that read becomes the baseline.
  sql: `
    ALTER TABLE list_watermarks ADD COLUMN read_plan TEXT;
    ALTER TABLE list_watermarks ADD COLUMN full_read_at TEXT;
  `,
};
