import { companyKey } from '../scan/dedupe.mjs';
import { RULE_VOIDED_ACTION } from '../review/ownership.mjs';
import { atomic } from '../review/lease.mjs';
import { FACT_REASON_CODES } from './answers.mjs';
import { answersByIds, evidenceKey, newProposalId, SCOPE_KEYS } from './proposals.mjs';

// Recurring-preference and fact detection over the user answer log (plan loop-1203, lane B). Deterministic, no model.
//  - Fact: an answer carrying a proposed fact -> a pending `fact` proposal at once (no threshold). A fact-reason answer
//    or a missing_fact hold naming fact ids, without a proposed fact -> a needs_draft `fact` (one per fact id, or per
//    reason code when no id is named).
//  - Preference (skips only), keys in order (reason, company), (reason, office places), (reason, hold code): at least
//    proposalThreshold distinct postings, every answer a skip. A posting already counted under an earlier key's
//    proposal is not counted again.
//  - Scope is the intersection of what every example shares, computed here; when every example gives reason company at
//    one company the scope is that company alone and the proposal is a company exclusion, anything else a screening rule whose sentence the host agent drafts within that scope.
//  - Rejection memory: the same evidence is never proposed twice; after a rejection of a group, it is proposed again
//    only after reproposeAfterNew newer matching answers.

// Reasons that are not preferences about roles: facts (fact path), a closed posting, a duplicate.
const NOT_PREFERENCE = new Set([...FACT_REASON_CODES, 'closed', 'duplicate']);
const PREFERENCE_KEYS = Object.freeze([
  ['company', (answer, aliases) => (answer.company ? companyKey(answer.company, aliases) : null)],
  ['location', (answer) => answer.locationKey ?? null],
  ['hold', (answer) => answer.holdCode ?? null],
]);
const ATTRIBUTES = Object.freeze({ company: 'company', location_key: 'locationKey', reason_code: 'reasonCode', hold_code: 'holdCode', function_value: 'functionValue' });

function eligibleAnswers(db, includeHistory) {
  const ids = db.prepare(`SELECT ua.id FROM user_answers ua WHERE (ua.detect_eligible=1 OR ?)
    AND NOT EXISTS (SELECT 1 FROM review_log v WHERE ua.posting_id IS NOT NULL AND v.posting_id=ua.posting_id AND v.kind='replan' AND json_valid(v.payload_json)
      AND json_extract(v.payload_json,'$.action')='${RULE_VOIDED_ACTION}'
      AND (CASE WHEN ua.review_log_id IS NOT NULL THEN v.id > ua.review_log_id ELSE v.at >= ua.answered_at END))`).all(includeHistory ? 1 : 0).map((row) => row.id);
  return answersByIds(db, ids);
}

// What every example shares (company compared by company key; the newest example's spelling is kept).
export function sharedScope(answers, aliases = {}) {
  const scope = {};
  for (const [key, field] of Object.entries(ATTRIBUTES)) {
    const values = answers.map((answer) => answer[field]);
    if (values.some((value) => value == null || value === '')) continue;
    const comparable = key === 'company' ? values.map((value) => companyKey(value, aliases)) : values;
    if (new Set(comparable).size === 1) scope[key] = values.at(-1);
  }
  return scope;
}

const isCompanyExclusion = (scope) => Object.keys(scope).length === 2 && scope.reason_code === 'company' && Boolean(scope.company);
const sameJson = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export function detectProposals(db, { settings, aliases = {}, now }) {
  const { proposalThreshold, reproposeAfterNew, includeHistory } = settings;
  const result = { created: [], grown: [], superseded: [], skipped: [] };
  const answers = eligibleAnswers(db, includeHistory);
  const rowsOf = (groupKey) => db.prepare('SELECT * FROM proposals WHERE group_key=? ORDER BY created_at, id').all(groupKey);

  const supersede = (row, why) => {
    db.prepare("UPDATE proposals SET status='superseded',decided_note=?,updated_at=? WHERE id=?").run(why, now, row.id);
    result.superseded.push(row.id);
  };

  // Creates or grows the group's proposal. Returns true when the group now has an open proposal.
  const consider = ({ kind, groupKey, examples, scope, payload, draftedBy }) => {
    const ids = examples.map((answer) => answer.id);
    const key = evidenceKey(kind, groupKey, ids);
    const rows = rowsOf(groupKey);
    const open = rows.find((row) => ['needs_draft', 'pending'].includes(row.status));
    const status = payload ? 'pending' : 'needs_draft';
    if (open && open.kind !== kind) supersede(open, `the examples now call for a ${kind} proposal`);
    else if (open) {
      if (open.evidence_key === key && sameJson(JSON.parse(open.scope_json), scope) && (!payload || open.payload_json === JSON.stringify(payload))) {
        result.skipped.push({ groupKey, reason: 'unchanged' });
        return true;
      }
      const scopeChanged = !sameJson(JSON.parse(open.scope_json), scope);
      // A drafted sentence was written for the old scope: a changed scope needs a new draft.
      const keepDraft = !payload && open.payload_json && !(kind === 'screening_rule' && scopeChanged);
      const nextPayload = payload ? JSON.stringify(payload) : keepDraft ? open.payload_json : null;
      db.prepare(`UPDATE proposals SET evidence_key=?,answer_ids_json=?,scope_json=?,payload_json=?,drafted_by=?,status=?,
          preview_json=NULL,preview_hash=NULL,before_hash=NULL,updated_at=? WHERE id=?`)
        .run(key, JSON.stringify(ids), JSON.stringify(scope), nextPayload, payload ? draftedBy : keepDraft ? open.drafted_by : null,
          nextPayload ? 'pending' : 'needs_draft', now, open.id);
      result.grown.push(open.id);
      return true;
    }
    if (rows.some((row) => ['applying', 'accepted'].includes(row.status))) { result.skipped.push({ groupKey, reason: 'accepted' }); return true; }
    if (db.prepare('SELECT 1 FROM proposals WHERE kind=? AND evidence_key=?').get(kind, key)) { result.skipped.push({ groupKey, reason: 'seen' }); return false; }
    const rejected = rows.filter((row) => row.status === 'rejected').at(-1);
    if (rejected) {
      const newer = examples.filter((answer) => answer.answeredAt > (rejected.decided_at ?? rejected.updated_at)).length;
      if (newer < reproposeAfterNew) { result.skipped.push({ groupKey, reason: 'rejected', newer }); return false; }
    }
    const id = newProposalId();
    db.prepare(`INSERT INTO proposals(id,kind,status,group_key,evidence_key,answer_ids_json,scope_json,payload_json,drafted_by,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(id, kind, status, groupKey, key, JSON.stringify(ids), JSON.stringify(scope),
      payload ? JSON.stringify(payload) : null, payload ? draftedBy : null, now, now);
    result.created.push(id);
    return true;
  };

  // 1. Facts.
  const factGroups = new Map();
  const addFact = (groupKey, answer, extra) => {
    if (!factGroups.has(groupKey)) factGroups.set(groupKey, { answers: [], ...extra });
    factGroups.get(groupKey).answers.push(answer);
  };
  for (const answer of answers) {
    if (answer.proposedFact) { addFact(`fact:${answer.proposedFact.id}`, answer, { factId: answer.proposedFact.id }); continue; }
    const holdFacts = answer.holdCode === 'missing_fact' ? answer.holdFactIds : [];
    if (holdFacts.length) for (const id of new Set(holdFacts)) addFact(`fact:${id}`, answer, { factId: id });
    else if (FACT_REASON_CODES.includes(answer.reasonCode)) {
      if (answer.holdFactIds.length) for (const id of new Set(answer.holdFactIds)) addFact(`fact:${id}`, answer, { factId: id });
      else addFact(`fact-reason:${answer.reasonCode}`, answer, { reasonCode: answer.reasonCode });
    }
  }
  atomic(db, () => {
    for (const [groupKey, group] of factGroups) {
      const proposed = group.answers.filter((answer) => answer.proposedFact?.id === group.factId).at(-1)?.proposedFact ?? null;
      const scope = { ...sharedScope(group.answers, aliases), ...(group.factId ? { fact_id: group.factId } : { reason_code: group.reasonCode }) };
      consider({ kind: 'fact', groupKey, examples: group.answers, scope, payload: proposed ? { fact: proposed } : null, draftedBy: 'deterministic' });
    }

    // 2. Preferences.
    const claimed = new Map();
    for (const row of db.prepare("SELECT group_key,answer_ids_json FROM proposals WHERE kind<>'fact' AND status IN ('needs_draft','pending','applying','accepted')").all()) {
      for (const answer of answersByIds(db, JSON.parse(row.answer_ids_json))) if (answer.postingId && !claimed.has(answer.postingId)) claimed.set(answer.postingId, row.group_key);
    }
    const candidates = answers.filter((answer) => answer.reasonCode && !NOT_PREFERENCE.has(answer.reasonCode) && !answer.proposedFact && answer.postingId);
    for (const [name, keyOf] of PREFERENCE_KEYS) {
      const groups = new Map();
      for (const answer of candidates) {
        const value = keyOf(answer, aliases);
        if (value == null || value === '') continue;
        const groupKey = `pref:${answer.reasonCode}:${name}:${value}`;
        if (!groups.has(groupKey)) groups.set(groupKey, []);
        groups.get(groupKey).push(answer);
      }
      for (const [groupKey, group] of groups) {
        const open = rowsOf(groupKey).find((row) => ['needs_draft', 'pending'].includes(row.status));
        if (group.some((answer) => answer.decision !== 'skip')) {
          if (open) supersede(open, 'an answer in this group was apply');
          else result.skipped.push({ groupKey, reason: 'has_apply' });
          continue;
        }
        const examples = group.filter((answer) => !claimed.has(answer.postingId) || claimed.get(answer.postingId) === groupKey);
        const postings = new Set(examples.map((answer) => answer.postingId));
        if (postings.size < proposalThreshold) {
          if (open) supersede(open, 'fewer distinct roles than the proposal threshold');
          else result.skipped.push({ groupKey, reason: 'below_threshold', postings: postings.size });
          continue;
        }
        const shared = sharedScope(examples, aliases);
        // A company reason is about the company itself: when every example gives it at one company, the hold code,
        // places and function the examples happen to share are incidental (owner decision 2026-12-03). The user
        // still sees the exact preview and confirms.
        const scope = shared.reason_code === 'company' && shared.company ? { company: shared.company, reason_code: 'company' } : shared;
        const exclusion = isCompanyExclusion(scope);
        const proposed = consider({ kind: exclusion ? 'company_exclusion' : 'screening_rule', groupKey, examples, scope,
          payload: exclusion ? { excludedCompanies: [scope.company] } : null, draftedBy: 'deterministic' });
        if (proposed) for (const posting of postings) if (!claimed.has(posting)) claimed.set(posting, groupKey);
      }
    }
  });
  return result;
}

export { SCOPE_KEYS };
