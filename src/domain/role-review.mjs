import { randomUUID } from 'node:crypto';
import { verifyQueuedRole } from '../commands/queue.mjs';
import { RULE_VOIDED_ACTION } from '../review/ownership.mjs';
import { atomic } from '../review/lease.mjs';
import { recordEvent } from './events.mjs';
import { REVIEW_APPROVED_EVENT, REVIEW_RESET_EVENT, REVIEW_VIA, userReviewOf } from './role-review-state.mjs';

export { userReviews, userReviewOf } from './role-review-state.mjs';

// The dashboard's Apply / Skip buttons on a Preparing role (user ruling 2026-12-04).
//  - Apply: a user_approved event (actor user). The role stays a lead and goes first when an apply batch is picked; a lead the user never marked still counts as Apply (user 2026-12-04)
//    (`queue list --approved`), and a rule never withdraws a role while it is approved.
//  - Skip: the existing user skip, `queue verify --result skip --actor user` (withdrawn, skip_owner user, review code
//    user_declined, one answer in user_answers that the learning loop reads), marked as coming from the dashboard.
//  - Reset: back to not decided. After a Skip it restores the role exactly as the skip found it and voids the user's
//    review-log row (a replan row { action: rule_voided }), which also takes the answer out of proposal detection.
export const DEFAULT_DECLINE_REASON = '看板上选了不投 / Skipped on the dashboard';

const fail = (status, message) => Object.assign(new Error(message), { status });

function applicationOf(db, id) {
  const application = db.prepare('SELECT id, status, skip_reason, skip_owner, applied_at FROM applications WHERE id = ?').get(id);
  if (!application) throw fail(404, 'Application not found');
  return application;
}

export function approveRole(db, { id, now = new Date().toISOString() }) {
  return atomic(db, () => {
    const application = applicationOf(db, id);
    if (!['lead', 'prepared'].includes(application.status) || application.skip_reason != null) throw fail(409, `Application ${id} is not waiting to be applied (status ${application.status})`);
    if (userReviewOf(db, id) === 'approved') return { applicationId: id, userReview: 'approved' };
    recordEvent(db, { id: randomUUID(), applicationId: id, type: REVIEW_APPROVED_EVENT, observedAt: now, recordedAt: now,
      title: 'Approved to apply', note: '', source: { kind: 'dashboard', actor: 'user', via: REVIEW_VIA, decision: 'apply' } }, { withinTransaction: true });
    return { applicationId: id, userReview: 'approved' };
  });
}

export function declineRole(db, { id, reason = '', now = new Date().toISOString() }) {
  const application = applicationOf(db, id);
  if (application.status !== 'lead' || application.skip_reason != null) throw fail(409, `Application ${id} is not in the queue (status ${application.status})`);
  if (reason != null && typeof reason !== 'string') throw fail(400, 'reason must be text');
  const text = String(reason ?? '').replace(/\s+/g, ' ').trim().slice(0, 500) || DEFAULT_DECLINE_REASON;
  verifyQueuedRole(db, { id, result: 'skip', reason: text, actor: 'user', via: REVIEW_VIA }, now);
  return { applicationId: id, userReview: 'declined' };
}

const parse = (value) => { try { return JSON.parse(value ?? '{}'); } catch { return {}; } };

export function resetRoleReview(db, { id, now = new Date().toISOString() }) {
  return atomic(db, () => {
    const application = applicationOf(db, id);
    const current = userReviewOf(db, id);
    const source = { kind: 'dashboard', actor: 'review-reset', via: REVIEW_VIA };
    if (current === 'approved' && ['lead', 'prepared'].includes(application.status)) {
      recordEvent(db, { id: randomUUID(), applicationId: id, type: REVIEW_RESET_EVENT, observedAt: now, recordedAt: now,
        title: 'Back to review', note: '', source: { ...source, undo: REVIEW_APPROVED_EVENT } }, { withinTransaction: true });
      return { applicationId: id, userReview: null };
    }
    // Only the dashboard's own skip, while it is still the last status change and nothing was submitted since.
    const last = db.prepare(`SELECT id, event_type, source_json, recorded_at FROM application_events WHERE application_id = ? AND status_after IS NOT NULL
      ORDER BY recorded_at DESC, rowid DESC LIMIT 1`).get(id);
    const skip = last?.event_type === 'queue_skipped' ? parse(last.source_json) : null;
    if (current !== 'declined' || skip?.via !== REVIEW_VIA || application.status !== 'withdrawn' || application.skip_owner !== 'user' || application.applied_at) {
      throw fail(409, `Application ${id} has no dashboard decision to undo`);
    }
    const previous = skip.previous ?? {};
    recordEvent(db, { id: randomUUID(), applicationId: id, type: REVIEW_RESET_EVENT, observedAt: now, recordedAt: now,
      title: 'Back to review', note: '', statusAfter: 'lead', source: { ...source, undo: 'queue_skipped', undoneEventId: last.id } },
    { withinTransaction: true, userReviewUndo: true });
    db.prepare('UPDATE applications SET skip_reason = NULL, skip_owner = NULL, verified_at = ?, updated_at = ? WHERE id = ?')
      .run(previous.verifiedAt ?? null, now, id);
    if (Object.hasOwn(previous, 'stage')) db.prepare('UPDATE applications SET stage = ? WHERE id = ?').run(previous.stage, id);
    for (const review of previous.reviews ?? []) {
      db.prepare(`UPDATE reviews SET state = ?, decision = ?, code = ?, hold_owner = ?, hold_since = ?, next_due = ?, updated_at = ?
        WHERE posting_id = ? AND code = 'user_declined'`)
        .run(review.state, review.decision, review.code, review.holdOwner, review.holdSince, review.nextDue, now, review.postingId);
    }
    for (const { id: postingId } of db.prepare('SELECT id FROM postings WHERE application_id = ?').all(id)) {
      db.prepare("INSERT INTO review_log(posting_id, at, stage, kind, payload_json) VALUES (?, ?, 'deliver', 'replan', ?)")
        .run(postingId, now, JSON.stringify({ action: RULE_VOIDED_ACTION, by: 'user_undo', via: REVIEW_VIA, applicationId: id }));
    }
    // The answer the skip wrote (with or without a posting) is no longer the user's answer.
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'user_answers'").get()) {
      db.prepare("UPDATE user_answers SET detect_eligible = 0 WHERE application_id = ? AND source = 'queue_verify' AND actor = 'user' AND answered_at = ?")
        .run(id, last.recorded_at);
    }
    return { applicationId: id, userReview: null };
  });
}
