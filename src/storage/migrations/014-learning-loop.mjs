export const migration014 = {
  version: 14,
  name: 'learning-loop',
  // The learning loop (plan loop-1203): one row per user answer, and the proposals built from them.
  // Existing user review-log rows are backfilled as history (detect_eligible = 0): many of them are rule applications
  // the old default actor wrote as the user's, so they never feed detection unless the user opts in.
  sql: `
    CREATE TABLE IF NOT EXISTS user_answers (
      id TEXT PRIMARY KEY, posting_id TEXT, application_id TEXT,
      answered_at TEXT NOT NULL,
      source TEXT NOT NULL CHECK (source IN ('review_resolve','queue_verify','history')),
      actor TEXT NOT NULL,
      decision TEXT NOT NULL CHECK (decision IN ('apply','skip')),
      reason TEXT NOT NULL, reason_code TEXT,
      hold_code TEXT, question TEXT,
      hold_fact_ids_json TEXT NOT NULL DEFAULT '[]',
      company TEXT, location_key TEXT, function_value TEXT,
      proposed_fact_json TEXT,
      review_log_id INTEGER UNIQUE,
      detect_eligible INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS user_answers_reason_idx ON user_answers(reason_code, company);
    CREATE INDEX IF NOT EXISTS user_answers_hold_idx ON user_answers(hold_code);
    CREATE INDEX IF NOT EXISTS user_answers_time_idx ON user_answers(answered_at);

    CREATE TABLE IF NOT EXISTS proposals (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('fact','company_exclusion','screening_rule')),
      status TEXT NOT NULL CHECK (status IN ('needs_draft','pending','applying','accepted','rejected','superseded','failed')),
      group_key TEXT NOT NULL, evidence_key TEXT NOT NULL,
      answer_ids_json TEXT NOT NULL, scope_json TEXT NOT NULL,
      payload_json TEXT, drafted_by TEXT,
      preview_json TEXT, preview_hash TEXT, preview_exact INTEGER,
      target_file TEXT, before_hash TEXT, after_hash TEXT, recheck_json TEXT, recheck_plan_json TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, decided_at TEXT, decided_note TEXT,
      UNIQUE (kind, evidence_key)
    );
    CREATE INDEX IF NOT EXISTS proposals_status_idx ON proposals(status);
    CREATE INDEX IF NOT EXISTS proposals_group_idx ON proposals(group_key, status);

    INSERT OR IGNORE INTO user_answers(id,posting_id,answered_at,source,actor,decision,reason,review_log_id,detect_eligible)
    SELECT lower(hex(randomblob(16))), l.posting_id, l.at, 'history',
           COALESCE(json_extract(l.payload_json,'$.actor'),'user'),
           CASE WHEN json_extract(l.payload_json,'$.decision')='eligible' OR json_extract(l.payload_json,'$.result')='ok' THEN 'apply' ELSE 'skip' END,
           COALESCE(json_extract(l.payload_json,'$.reason'),''), l.id, 0
    FROM review_log l WHERE l.kind='user' AND json_valid(l.payload_json);
  `,
};
