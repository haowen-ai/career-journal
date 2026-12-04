import { createHash, randomUUID } from 'node:crypto';
import { validateProposedFact } from './answers.mjs';

// Proposal rows (plan loop-1203, lane B): reading, drafting and rejecting. Nothing here writes a profile file;
// only `proposals accept` (src/learning/apply.mjs) does.

export const PROPOSAL_KINDS = Object.freeze(['fact', 'company_exclusion', 'screening_rule']);
export const PROPOSAL_STATUSES = Object.freeze(['needs_draft', 'pending', 'applying', 'accepted', 'rejected', 'superseded', 'failed']);
export const OPEN_STATUSES = Object.freeze(['needs_draft', 'pending']);
export const SCOPE_KEYS = Object.freeze(['company', 'location_key', 'reason_code', 'hold_code', 'function_value']);

// Accept/draft/reject failures carry a code and the CLI exit code (3 changed or refused, 75 busy).
export class ProposalError extends Error {
  constructor(code, message, exitCode = 3) { super(message); this.name = 'ProposalError'; this.code = code; this.exitCode = exitCode; }
}

export const sha256 = (value) => createHash('sha256').update(value).digest('hex');
export const newProposalId = () => randomUUID().replaceAll('-', '');
const parse = (value, fallback) => { try { return value == null ? fallback : JSON.parse(value); } catch { return fallback; } };

export function evidenceKey(kind, groupKey, answerIds) {
  return sha256(JSON.stringify([kind, groupKey, [...answerIds].sort()]));
}

// The header the CLI writes above an accepted screening rule; the drafted sentence never carries its own.
export function ruleHeader(id, scope = {}) {
  const parts = [['company', scope.company], ['location', scope.location_key], ['code', scope.reason_code], ['hold', scope.hold_code], ['function', scope.function_value]]
    .filter(([, value]) => value != null && value !== '').map(([name, value]) => `${name}=${String(value).replaceAll('--', '-').replaceAll(';', ',')}`);
  return `<!-- cj-proposal:${id} scope: ${parts.join('; ')} -->`;
}

export function changeText(row) {
  const payload = parse(row.payload_json, null);
  const scope = parse(row.scope_json, {});
  if (row.kind === 'company_exclusion') return `Exclude company: ${(payload?.excludedCompanies ?? [scope.company]).join(', ')}`;
  if (row.kind === 'fact') {
    if (!payload?.fact) return `Fact ${scope.fact_id ?? `about ${scope.reason_code}`}: needs a statement`;
    const fact = payload.fact;
    return `Fact ${fact.id} (${fact.polarity}): ${fact.statement}${fact.value === undefined ? '' : ` value=${JSON.stringify(fact.value)}`}`;
  }
  if (!payload?.ruleText) return `Screening rule for ${ruleHeader(row.id, scope).replace(/^<!-- cj-proposal:\S+ scope: | -->$/g, '')}: needs a rule sentence`;
  return `${ruleHeader(row.id, scope)}\n${payload.ruleText}`;
}

const toAnswer = (row) => ({
  id: row.id, postingId: row.posting_id, applicationId: row.application_id, answeredAt: row.answered_at, source: row.source, actor: row.actor,
  decision: row.decision, reason: row.reason, reasonCode: row.reason_code, holdCode: row.hold_code, question: row.question,
  holdFactIds: parse(row.hold_fact_ids_json, []), company: row.company, locationKey: row.location_key, functionValue: row.function_value,
  proposedFact: parse(row.proposed_fact_json, null), reviewLogId: row.review_log_id, detectEligible: row.detect_eligible === 1,
});

export function answersByIds(db, ids) {
  if (!ids.length) return [];
  const rows = db.prepare(`SELECT * FROM user_answers WHERE id IN (${ids.map(() => '?').join(',')}) ORDER BY answered_at, rowid`).all(...ids);
  return rows.map(toAnswer);
}

export const proposalRow = (db, id) => db.prepare('SELECT * FROM proposals WHERE id=?').get(id) ?? null;

// The list/show item shape the dashboard card reads (lane D) plus the fields the CLI prints.
export function proposalItem(db, row) {
  const scope = parse(row.scope_json, {});
  const preview = parse(row.preview_json, null);
  const plan = parse(row.recheck_plan_json, null);
  return {
    id: row.id, kind: row.kind, status: row.status, groupKey: row.group_key,
    examples: answersByIds(db, parse(row.answer_ids_json, [])),
    scope: { company: scope.company ?? null, location_key: scope.location_key ?? null, reason_code: scope.reason_code ?? null,
      hold_code: scope.hold_code ?? null, function_value: scope.function_value ?? null, ...(scope.fact_id ? { fact_id: scope.fact_id } : {}) },
    change: changeText(row),
    payload: parse(row.payload_json, null), draftedBy: row.drafted_by ?? null,
    preview: preview ? { ...preview, previewHash: row.preview_hash ?? preview.previewHash ?? null } : null,
    targetFile: row.target_file ?? null, backup: plan?.backup ?? null, recheck: parse(row.recheck_json, null),
    createdAt: row.created_at, updatedAt: row.updated_at, decidedAt: row.decided_at ?? null, note: row.decided_note ?? null,
  };
}

// status: one status, a list, 'all', or null for the open ones (needs_draft and pending).
export function listProposals(db, { status = null } = {}) {
  const wanted = status === 'all' ? PROPOSAL_STATUSES : status == null ? OPEN_STATUSES : [status].flat();
  for (const item of wanted) if (!PROPOSAL_STATUSES.includes(item)) throw new Error(`--status must be one of ${PROPOSAL_STATUSES.join(', ')}, or all`);
  return db.prepare(`SELECT * FROM proposals WHERE status IN (${wanted.map(() => '?').join(',')}) ORDER BY created_at, id`).all(...wanted)
    .map((row) => proposalItem(db, row));
}

const MARKUP = /^\s*(?:#|[-*+]\s|\d+[.)]\s|>|```)/m;

// The host agent supplies only the wording; scope and header stay the code's. Only a needs_draft proposal is drafted.
export function draftProposal(db, { id, ruleText = null, fact = null, draftedBy = 'host-agent', now }) {
  const row = proposalRow(db, id);
  if (!row) throw new ProposalError('not_found', `no proposal ${id}`);
  if (row.status !== 'needs_draft') throw new ProposalError('not_draftable', `proposal ${id} is ${row.status}; only a needs_draft proposal takes a draft`);
  const scope = parse(row.scope_json, {});
  let payload;
  if (row.kind === 'screening_rule') {
    if (fact) throw new Error('a screening rule takes --rule-text, not fact options');
    const text = typeof ruleText === 'string' ? ruleText.trim() : '';
    if (!text) throw new Error('--rule-text is required for a screening rule');
    if (/cj-proposal|<!--|-->/i.test(text)) throw new Error('the rule text must not carry its own cj-proposal header or HTML comment; the CLI writes the header');
    if (MARKUP.test(text)) throw new Error('the rule text must be plain sentences: no headings, list markers, quotes or code fences');
    if (text.length > 1000) throw new Error('the rule text must be at most 1000 characters');
    payload = { ruleText: text };
  } else if (row.kind === 'fact') {
    if (ruleText != null) throw new Error('a fact proposal takes --fact-statement, not --rule-text');
    if (!fact) throw new Error('--fact-statement is required for a fact proposal');
    const factId = scope.fact_id ?? fact.id;
    if (scope.fact_id && fact.id && fact.id !== scope.fact_id) throw new Error(`this proposal is about fact ${scope.fact_id}; --fact-id must be ${scope.fact_id} or left out`);
    if (!factId) throw new Error('--fact-id is required: this proposal names no fact id');
    payload = { fact: validateProposedFact({ ...fact, id: factId, polarity: fact.polarity ?? 'has' }) };
  } else throw new ProposalError('not_draftable', 'a company exclusion needs no draft');
  db.prepare("UPDATE proposals SET status='pending',payload_json=?,drafted_by=?,preview_json=NULL,preview_hash=NULL,before_hash=NULL,updated_at=? WHERE id=? AND status='needs_draft'")
    .run(JSON.stringify(payload), draftedBy, now, id);
  return proposalItem(db, proposalRow(db, id));
}

export function rejectProposal(db, { id, note = null, now }) {
  const row = proposalRow(db, id);
  if (!row) throw new ProposalError('not_found', `no proposal ${id}`);
  if (!['needs_draft', 'pending', 'failed'].includes(row.status)) throw new ProposalError('not_found', `proposal ${id} is ${row.status}; only an open proposal can be rejected`);
  db.prepare("UPDATE proposals SET status='rejected',decided_at=?,decided_note=?,updated_at=? WHERE id=?").run(now, note, now, id);
  return proposalItem(db, proposalRow(db, id));
}
