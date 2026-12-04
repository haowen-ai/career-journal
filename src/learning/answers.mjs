import { randomUUID } from 'node:crypto';

// The user answer log (plan loop-1203): one row per answer the user (or an apply session acting like the user) gave on
// a role, with the hold as it stood before the answer was delivered. Detection reads these rows, never review_log.

export const REASON_CODES = Object.freeze(['location', 'company', 'company_size', 'term', 'function', 'degree', 'graduation',
  'authorization', 'availability', 'pay', 'closed', 'duplicate', 'other']);
// Reasons that are facts about the candidate, not preferences about roles.
export const FACT_REASON_CODES = Object.freeze(['degree', 'graduation', 'authorization', 'availability']);
export const FACT_POLARITIES = Object.freeze(['has', 'lacks', 'constraint', 'unconfirmed']);
export const ANSWER_SOURCES = Object.freeze(['review_resolve', 'queue_verify', 'history']);

const HOLD_REASONS = Object.freeze({
  outside_area: 'location', term_or_area: 'term', company_limit: 'company', company_small: 'company_size',
  function_out_of_scope: 'function', user_review: 'function', degree: 'degree', graduation: 'graduation',
  authorization: 'authorization', closed_verified: 'closed',
});

export function assertReasonCode(code) {
  if (!REASON_CODES.includes(code)) throw new Error(`reason code ${code} is not one of: ${REASON_CODES.join(', ')}`);
  return code;
}

// A missing_fact hold names the facts it asked about; a fact id made of words such as `work-authorization` or
// `graduation-date` gives the fact reason it carries.
function factReasonOf(holdFactIds = []) {
  for (const id of holdFactIds) {
    const words = String(id).toLowerCase().split(/[^a-z0-9]+/);
    const code = FACT_REASON_CODES.find((item) => words.includes(item));
    if (code) return code;
  }
  return null;
}

export function reasonCodeFor({ explicit = null, holdCode = null, holdFactIds = [] } = {}) {
  if (explicit != null) return assertReasonCode(explicit);
  if (!holdCode) return 'other';
  if (HOLD_REASONS[holdCode]) return HOLD_REASONS[holdCode];
  if (holdCode.startsWith('company_cap')) return 'company';
  if (holdCode === 'missing_fact') return factReasonOf(holdFactIds) ?? 'other';
  return 'other';
}

const normalizePlace = (value) => String(value ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

export function locationKeyOf(evidence) {
  const location = evidence?.location;
  if (!location) return null;
  const offices = [...(location.offices ?? []), ...(location.alternatives ?? []).flatMap((alternative) => alternative?.offices ?? [])];
  const places = [...new Set(offices.map((office) => normalizePlace(office?.place)).filter(Boolean))].sort();
  return places.length ? places.join('; ') : null;
}

export function validateProposedFact({ id, polarity, statement, value } = {}) {
  if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(id)) throw new Error('fact id must be lowercase letters, digits and -, starting with a letter or digit');
  if (!FACT_POLARITIES.includes(polarity)) throw new Error(`fact polarity must be one of ${FACT_POLARITIES.join(', ')}`);
  if (typeof statement !== 'string' || !statement.trim()) throw new Error('fact statement must not be empty');
  return { id, polarity, statement: statement.trim(), ...(value === undefined ? {} : { value }) };
}

// CLI fact options (--fact-id, --fact-statement, --fact-polarity default has, --fact-value JSON) → a proposed fact or null.
export function proposedFactFromOptions({ factId, factStatement, factPolarity, factValue } = {}) {
  const given = [factId, factStatement, factPolarity, factValue].some((item) => item !== undefined && item !== null);
  if (!given) return null;
  if (typeof factId !== 'string' || typeof factStatement !== 'string') throw new Error('--fact-id and --fact-statement are required together');
  let value;
  if (factValue === true) throw new Error('--fact-value must be JSON');
  if (factValue !== undefined && factValue !== null) {
    try { value = JSON.parse(String(factValue)); } catch { throw new Error('--fact-value must be JSON'); }
  }
  return validateProposedFact({ id: factId, polarity: factPolarity === undefined || factPolarity === null ? 'has' : String(factPolarity), statement: factStatement, value });
}

const parse = (value, fallback) => { try { return value == null ? fallback : JSON.parse(value); } catch { return fallback; } };

// The hold a posting stood under before an answer: its review code, question and asked-about facts, company,
// office places and function label. Read before the answer is delivered (delivery overwrites the code).
export function answerContext(db, postingId) {
  const row = db.prepare('SELECT r.code,r.evidence_json,p.company FROM postings p LEFT JOIN reviews r ON r.posting_id=p.id WHERE p.id=?').get(postingId);
  const evidence = parse(row?.evidence_json, {});
  const value = evidence && typeof evidence === 'object' && !Array.isArray(evidence) ? evidence : {};
  return {
    holdCode: row?.code ?? null,
    question: typeof value.question === 'string' ? value.question : null,
    holdFactIds: Array.isArray(value.holdFactIds) ? value.holdFactIds.map(String) : [],
    company: row?.company ?? null,
    locationKey: locationKeyOf(value),
    functionValue: typeof value.function === 'string' ? value.function : null,
  };
}

// Inside the caller's transaction (the answer commits with the review-log row it belongs to).
export function recordAnswer(db, {
  postingId = null, applicationId = null, source, actor, decision, reason, reasonCode = null, holdCode = null, question = null,
  holdFactIds = [], company = null, locationKey = null, functionValue = null, proposedFact = null, reviewLogId = null, now,
}) {
  if (!ANSWER_SOURCES.includes(source)) throw new Error(`answer source must be one of ${ANSWER_SOURCES.join(', ')}`);
  if (!['apply', 'skip'].includes(decision)) throw new Error('answer decision must be apply or skip');
  if (typeof actor !== 'string' || !actor) throw new Error('answer actor is required');
  if (typeof reason !== 'string') throw new Error('answer reason is required');
  if (reasonCode != null) assertReasonCode(reasonCode);
  const fact = proposedFact == null ? null : validateProposedFact(proposedFact);
  const id = randomUUID().replaceAll('-', '');
  db.prepare(`INSERT INTO user_answers(id,posting_id,application_id,answered_at,source,actor,decision,reason,reason_code,hold_code,question,
      hold_fact_ids_json,company,location_key,function_value,proposed_fact_json,review_log_id,detect_eligible)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(id, postingId, applicationId, now, source, actor, decision, reason, reasonCode, holdCode, question, JSON.stringify(holdFactIds ?? []),
      company, locationKey, functionValue, fact ? JSON.stringify(fact) : null, reviewLogId == null ? null : Number(reviewLogId), source === 'history' ? 0 : 1);
  return id;
}

const toAnswer = (row) => ({
  id: row.id, postingId: row.posting_id, applicationId: row.application_id, answeredAt: row.answered_at, source: row.source, actor: row.actor,
  decision: row.decision, reason: row.reason, reasonCode: row.reason_code, holdCode: row.hold_code, question: row.question,
  holdFactIds: parse(row.hold_fact_ids_json, []), company: row.company, locationKey: row.location_key, functionValue: row.function_value,
  proposedFact: parse(row.proposed_fact_json, null), reviewLogId: row.review_log_id, detectEligible: row.detect_eligible === 1,
});

// Newest first. History rows (backfilled from review_log) only with includeHistory.
export function listAnswers(db, { reasonCode = null, company = null, factId = null, holdCode = null, since = null, includeHistory = false, limit = null } = {}) {
  const where = []; const args = [];
  if (!includeHistory) where.push('detect_eligible=1');
  if (reasonCode != null) { assertReasonCode(reasonCode); where.push('reason_code=?'); args.push(reasonCode); }
  if (company != null) { where.push('lower(trim(company))=lower(trim(?))'); args.push(company); }
  if (factId != null) { where.push("(EXISTS (SELECT 1 FROM json_each(hold_fact_ids_json) WHERE value=?) OR json_extract(proposed_fact_json,'$.id')=?)"); args.push(factId, factId); }
  if (holdCode != null) { where.push('hold_code=?'); args.push(holdCode); }
  if (since != null) { where.push('answered_at>=?'); args.push(since); }
  let sql = `SELECT * FROM user_answers${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY answered_at DESC, rowid DESC`;
  if (limit != null) {
    if (!Number.isInteger(limit) || limit < 1) throw new Error('limit must be a whole number >= 1');
    sql += ' LIMIT ?'; args.push(limit);
  }
  return db.prepare(sql).all(...args).map(toAnswer);
}
