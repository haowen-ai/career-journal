// The user's review of a queued role (12/04 ruling: every Preparing role gets Apply / Skip buttons). The state is read
// from the application's events, newest first: a user_approved event means approved, the dashboard's own user skip
// (queue_skipped with source.via 'dashboard') means declined, and a review_reset event means not decided yet.
// No column holds it, so no migration; every reader uses this one expression.
export const REVIEW_APPROVED_EVENT = 'user_approved';
export const REVIEW_RESET_EVENT = 'review_reset';
export const REVIEW_VIA = 'dashboard';

// 'approved' | 'declined' | NULL for the application whose id column is `idColumn` (an indexed lookup per application).
export function userReviewSql(idColumn) {
  return `(SELECT CASE review_event.event_type WHEN '${REVIEW_APPROVED_EVENT}' THEN 'approved' WHEN 'queue_skipped' THEN 'declined' END
    FROM application_events review_event WHERE review_event.application_id = ${idColumn}
      AND (review_event.event_type IN ('${REVIEW_APPROVED_EVENT}', '${REVIEW_RESET_EVENT}')
        OR (review_event.event_type = 'queue_skipped' AND json_valid(review_event.source_json)
          AND json_extract(review_event.source_json, '$.via') = '${REVIEW_VIA}'))
    ORDER BY review_event.recorded_at DESC, review_event.rowid DESC LIMIT 1)`;
}

// application id -> 'approved' | 'declined' (applications without a decision are absent).
export function userReviews(db) {
  return new Map(db.prepare(`SELECT id, ${userReviewSql('applications.id')} review FROM applications
    WHERE id IN (SELECT application_id FROM application_events WHERE event_type IN ('${REVIEW_APPROVED_EVENT}', 'queue_skipped'))`).all()
    .filter((row) => row.review).map((row) => [row.id, row.review]));
}

export function userReviewOf(db, applicationId) {
  return db.prepare(`SELECT ${userReviewSql('applications.id')} review FROM applications WHERE id = ?`).get(applicationId)?.review ?? null;
}
