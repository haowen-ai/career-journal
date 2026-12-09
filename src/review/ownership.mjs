import { SUBMITTED_STATUSES } from '../funnel/contract.mjs';
import { REVIEW_VIA, userReviewOf } from '../domain/role-review-state.mjs';

// Bulk readers use the same ownership boundary without one lookup per review.
// These fragments expect reviews r and postings p in the enclosing query.
// A user log row counts unless a later `queue reopen` voided the rule it applied (a replan row with action
// rule_voided and a higher id for the same posting): the old default actor wrote coordinator rule skips as the user's.
// The log rows stay; a user log written after the reopen is a user decision again.
export const RULE_VOIDED_ACTION = 'rule_voided';
const USER_LOGGED_SQL = `SELECT l.posting_id FROM review_log l
  LEFT JOIN (SELECT posting_id, MAX(id) voided FROM review_log WHERE kind='replan' AND payload_json LIKE '%${RULE_VOIDED_ACTION}%'
    AND json_valid(payload_json) AND json_extract(payload_json,'$.action')='${RULE_VOIDED_ACTION}' GROUP BY posting_id) v ON v.posting_id=l.posting_id
  WHERE l.kind='user' AND l.id > COALESCE(v.voided, 0) GROUP BY l.posting_id`;
export const reviewOwnershipJoins = `
  LEFT JOIN applications a ON a.id=p.application_id
  LEFT JOIN (${USER_LOGGED_SQL}) u ON u.posting_id=r.posting_id`;
export const explicitUserDecisionSql = `(COALESCE(a.applied_at,'')<>''
  OR COALESCE(a.status,'') IN (${[...SUBMITTED_STATUSES, 'prepared'].map((status) => `'${status}'`).join(',')})
  OR COALESCE(a.skip_owner,'')='user' OR COALESCE(r.code,'')='user_declined' OR u.posting_id IS NOT NULL)`;
// superseded_by_user: delivery found the application protected (user-owned or a withdrawal it may not undo), so
// the verdict changed nothing and never will without an authorization. Such a row is settled even if an older
// run left it due: no pass replans, schedules or counts it as owed work (`review rejudge` skips it too).
export const SUPERSEDED_CODE = 'superseded_by_user';
export const userDecisionSql = `(${explicitUserDecisionSql} OR COALESCE(a.skip_owner,'')='legacy' OR COALESCE(r.code,'')='${SUPERSEDED_CODE}')`;

// A user decision fences recovery, replanning and dispatch alike. review_log has no posting
// index, so a caller checking many rows can pass the set of user-logged posting ids instead.
export const userLoggedPostings = (db) => new Set(db.prepare(USER_LOGGED_SQL).all().map((row) => row.posting_id));
export function userDecided(db, row, { userLogged } = {}) {
  const applicationId = row.application_id ?? db.prepare('SELECT application_id FROM postings WHERE id=?').get(row.posting_id)?.application_id;
  const app = applicationId && db.prepare('SELECT * FROM applications WHERE id=?').get(applicationId);
  return Boolean(app && (app.applied_at || SUBMITTED_STATUSES.includes(app.status) || app.status === 'prepared'
    || ['user', 'legacy'].includes(app.skip_owner)) || row.code === 'user_declined' || row.code === SUPERSEDED_CODE
    || (userLogged ? userLogged.has(row.posting_id) : db.prepare(`SELECT 1 FROM review_log l WHERE l.posting_id=? AND l.kind='user'
      AND l.id > COALESCE((SELECT MAX(id) FROM review_log v WHERE v.posting_id=l.posting_id AND v.kind='replan' AND json_valid(v.payload_json)
        AND json_extract(v.payload_json,'$.action')='${RULE_VOIDED_ACTION}'), 0) LIMIT 1`).get(row.posting_id)));
}

const startsWithAny = (note, prefixes) => prefixes.some((prefix) => String(note ?? '').startsWith(prefix));
export function applicationOwnership(db, app, provenance) {
  if (app.skip_owner === 'user') return 'user';
  const events = db.prepare('SELECT * FROM application_events WHERE application_id=? ORDER BY recorded_at,rowid').all(app.id);
  const statusEvents = events.filter((event) => event.status_after);
  const last = statusEvents.at(-1);
  const source = last ? JSON.parse(last.source_json || '{}') : {};
  const markers = provenance.userDeclineMarkers ?? [];
  // An apply session's skip is the user's (terminal); an audit's or a coordinator's rule skip is automated.
  if (startsWithAny(app.skip_reason, markers) || startsWithAny(last?.note, markers) || source.actor === 'user' || source.actor === 'apply') return 'user';
  if (app.status !== 'withdrawn') {
    return startsWithAny(app.skip_reason, provenance.automatedSkipPrefixes ?? []) ? 'review' : 'legacy';
  }
  // Only the final, attributable automated withdrawal permits restoration. Any later user event wins.
  const automated = last && last.status_after === 'withdrawn' && !app.applied_at
    && (['review-worker', 'audit', 'coordinator'].includes(source.actor) || (last.event_type === 'queue_skipped' && startsWithAny(last.note, provenance.automatedSkipPrefixes ?? [])));
  if (automated) {
    const index = events.indexOf(last);
    const laterUser = events.slice(index + 1).some((event) => {
      const actor = JSON.parse(event.source_json || '{}').actor;
      return actor === 'user' || actor === 'apply' || (!actor && /^(?:manual_|user_|queue_)/.test(event.event_type));
    });
    return laterUser ? 'user' : 'review';
  }
  if (last && (source.kind === 'manual' || source.kind === 'user' || source.kind === 'event-command')) return 'user';
  return 'legacy';
}

// A lead the user or an apply session has spoken for is never withdrawn by a rule (queue rescreen, the Handshake import
// check). Rule selections already leave out skip_owner user/legacy; this covers what is only visible on the row's
// history. The dashboard's review buttons count by their current state only (an approval protects until it is reset),
// not by history. posting: the lead's postings row with its review code (review_code), or null.
const USER_ACTOR_EVENT = `SELECT 1 FROM application_events WHERE application_id=? AND json_valid(source_json)
  AND (json_extract(source_json,'$.actor') IN ('user','apply') OR json_extract(source_json,'$.kind')='user')
  AND COALESCE(json_extract(source_json,'$.via'),'')<>'${REVIEW_VIA}' LIMIT 1`;
export function protectedLead(db, app, posting) {
  if (app.applied_at) return 'applied';
  if (userReviewOf(db, app.id) === 'approved') return 'user_decision';
  if (posting && userDecided(db, { posting_id: posting.id, application_id: app.id, code: posting.review_code })) return 'user_decision';
  return db.prepare(USER_ACTOR_EVENT).get(app.id) ? 'user_event' : null;
}
