import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { dependencyHash, loadReviewInputs } from '../review/inputs.mjs';
import { deliveryPolicy, parseJson } from '../review/deliver.mjs';
import { companyExcluded } from '../review/excluded.mjs';
import { exclusionCandidates } from '../review/exclusion-pass.mjs';
import { reviewOwnershipJoins, userDecided, userDecisionSql } from '../review/ownership.mjs';
import { OPEN_REVIEW_SQL } from '../review/worker.mjs';
import { companyKey } from '../scan/dedupe.mjs';
import { locationKeyOf } from './answers.mjs';
import { answersByIds, ProposalError, proposalRow, ruleHeader, sha256 } from './proposals.mjs';

// The impact preview of a proposal (plan loop-1203 §2, §6.1). Two sets, shown side by side; the user picks one at
// accept (`--recheck targeted|all`):
//   targeted: company_exclusion -> exactly the rows the startup exclusion pass would settle or withdraw (exact);
//             fact -> open rows citing the fact id, the examples, and held missing_fact rows asking the same question
//             (estimate);
//             screening_rule -> open rows and queued leads matching every scope attribute (estimate).
//   broad:    the rows today's replan would re-queue for the same file change (lane C broadRecheckSet).
//   all:      what `--recheck all` re-checks: broad plus targeted (a matching eligible lead may be outside broad).
//   settledReopened (fact only): settled not_eligible rows citing the fact. Reopened only when the user also asks for
//             it at accept (`--reopen-settled`, owner decision 2026-12-04: one fact can be cited by hundreds of past
//             rejections, each a paid re-judgment).
// previewHash binds the change, both id sets and the target file's hash; accept recomputes it under the lock.

export const TARGET_FILES = Object.freeze({ fact: 'profile/facts.json', company_exclusion: 'profile/company-overrides.json', screening_rule: 'profile/screening-rules.md' });
export const fileHash = (text) => (text == null ? 'missing' : sha256(text));
const normalizeQuestion = (value) => String(value ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

async function readOptional(file) {
  try { return await readFile(file, 'utf8'); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

// The file the proposal changes, its text now and after, and the review inputs before and after (in memory; the same
// contents accept writes). Nothing is written here.
export async function proposedChange(home, row, { inputs = null } = {}) {
  const payload = parseJson(row.payload_json, null);
  if (!payload) throw new ProposalError('needs_draft', `proposal ${row.id} needs a draft first (proposals draft)`);
  const scope = parseJson(row.scope_json, {});
  const targetFile = TARGET_FILES[row.kind];
  const absolute = path.join(path.resolve(home), '.career-journal', targetFile);
  const currentText = await readOptional(absolute);
  const before = inputs ?? await loadReviewInputs(home);
  let newText; let after;
  if (row.kind === 'fact') {
    if (currentText == null) throw new Error('profile/facts.json is missing');
    const facts = JSON.parse(currentText);
    if (!Array.isArray(facts)) throw new Error('profile/facts.json must be an array of facts');
    const index = facts.findIndex((fact) => fact?.id === payload.fact.id);
    const next = index === -1 ? [...facts, payload.fact] : facts.map((fact, at) => (at === index ? payload.fact : fact));
    // Unchanged content keeps the file byte for byte; otherwise 2-space JSON with the file's own trailing newline.
    newText = dependencyHash(next) === dependencyHash(facts) ? currentText : `${JSON.stringify(next, null, 2)}${currentText.endsWith('\n') ? '\n' : ''}`;
    after = { ...before, facts: next };
  } else if (row.kind === 'company_exclusion') {
    const current = currentText == null ? {} : JSON.parse(currentText);
    if (!current || typeof current !== 'object' || Array.isArray(current)) throw new Error('profile/company-overrides.json must be an object');
    const aliases = deliveryPolicy(before).companyAliases ?? {};
    const listed = Array.isArray(current.excludedCompanies) ? current.excludedCompanies : [];
    const added = payload.excludedCompanies.filter((name) => !listed.some((item) => companyKey(item, aliases) === companyKey(name, aliases)));
    newText = currentText != null && !added.length ? currentText
      : `${JSON.stringify({ ...current, excludedCompanies: [...listed, ...added] }, null, 2)}${currentText == null || currentText.endsWith('\n') ? '\n' : ''}`;
    const overrides = before.overrides ?? {};
    after = { ...before, overrides: { ...overrides, excludedCompanies: [...(overrides.excludedCompanies ?? []), ...added] } };
  } else {
    if (currentText == null) throw new Error('profile/screening-rules.md is missing');
    newText = `${currentText.replace(/\s*$/, '')}\n\n${ruleHeader(row.id, scope)}\n${payload.ruleText}\n`;
    after = { ...before, rules: { ...before.rules, screening: newText } };
  }
  return { targetFile, absolute, currentText, currentHash: fileHash(currentText), newText, afterHash: fileHash(newText), before, after, payload, scope };
}

const openRows = (db) => db.prepare(`SELECT p.id,p.company,p.title,r.state,r.decision,r.code,r.evidence_json FROM reviews r JOIN postings p ON p.id=r.posting_id
  ${reviewOwnershipJoins} WHERE p.merged_into IS NULL AND ${OPEN_REVIEW_SQL} AND NOT ${userDecisionSql} ORDER BY p.id`).all();
const cites = (evidence, factId) => (evidence.holdFactIds ?? []).includes(factId)
  || (Array.isArray(evidence.evidence) ? evidence.evidence : []).some((item) => (item?.factIds ?? []).includes(factId));
const item = (row, change) => ({ postingId: row.id, company: row.company, title: row.title, state: row.state, decision: row.decision, code: row.code, change });

function factTargets(db, factId, examples) {
  const examplePostings = new Set(examples.map((answer) => answer.postingId).filter(Boolean));
  const questions = new Set(examples.map((answer) => normalizeQuestion(answer.question)).filter(Boolean));
  const open = openRows(db).filter((row) => {
    const evidence = parseJson(row.evidence_json);
    return cites(evidence, factId) || examplePostings.has(row.id)
      || (row.state === 'held' && row.code === 'missing_fact' && questions.has(normalizeQuestion(evidence.question)));
  }).map((row) => item(row, 're-judge'));
  const openIds = new Set(open.map((row) => row.postingId));
  const settled = db.prepare(`SELECT p.id,p.company,p.title,r.state,r.decision,r.code,r.evidence_json FROM reviews r JOIN postings p ON p.id=r.posting_id
    ${reviewOwnershipJoins} WHERE p.merged_into IS NULL AND r.state='done' AND r.decision='not_eligible' AND NOT ${userDecisionSql} ORDER BY p.id`).all()
    .filter((row) => !openIds.has(row.id) && cites(parseJson(row.evidence_json), factId)).map((row) => item(row, 'reopen and re-judge, only with --reopen-settled'));
  return { items: [...open, ...settled], settled: settled.map((row) => row.postingId) };
}

function ruleTargets(db, scope, aliases) {
  const want = (row) => {
    const evidence = parseJson(row.evidence_json);
    if (scope.company != null && companyKey(row.company, aliases) !== companyKey(scope.company, aliases)) return false;
    if (scope.location_key != null && locationKeyOf(evidence) !== scope.location_key) return false;
    if (scope.hold_code != null && row.code !== scope.hold_code) return false;
    if (scope.function_value != null && evidence.function !== scope.function_value) return false;
    return true;
  };
  return { items: openRows(db).filter(want).map((row) => item(row, 're-judge')), settled: [] };
}

function exclusionTargets(db, change) {
  const beforePolicy = deliveryPolicy(change.before);
  const afterPolicy = deliveryPolicy(change.after);
  const items = exclusionCandidates(db, afterPolicy).filter((row) => {
    if (row.code === 'company_excluded') return false; // already settled by an exclusion
    if (companyExcluded(row.company, beforePolicy)?.source === 'user') return false; // excluded today already
    if (userDecided(db, { posting_id: row.id, code: row.code })) return false;
    if (row.state === 'done') return row.decision === 'eligible' && row.applicationStatus === 'lead' && !row.applicationSkip;
    return true;
  }).map((row) => item(row, row.state === 'done' ? 'withdraw the lead (company excluded)' : 'settle as company_excluded'));
  return { items, settled: [] };
}

const sortedUnique = (ids) => [...new Set(ids)].sort();
const countOf = (value) => (Array.isArray(value) ? value.length : Number(value) || 0);

// Computes the preview (no writes). recheck: the lane C module (snapshotDependencyWitness, broadRecheckSet,
// applyTargetedRecheck); not needed for a company exclusion.
export async function computePreview(db, home, row, { recheck = null, now, inputs = null } = {}) {
  const change = await proposedChange(home, row, { inputs });
  const examples = answersByIds(db, parseJson(row.answer_ids_json, []));
  const aliases = deliveryPolicy(change.before).companyAliases ?? {};
  let targets; let exact = false;
  if (row.kind === 'company_exclusion') { targets = exclusionTargets(db, change); exact = true; }
  else if (row.kind === 'fact') targets = factTargets(db, change.payload.fact.id, examples);
  else targets = ruleTargets(db, change.scope, aliases);
  const settledReopened = sortedUnique(targets.settled);
  const targeted = sortedUnique(targets.items.map((entry) => entry.postingId).filter((id) => !settledReopened.includes(id)));
  let broad = targeted; let witnesses = null; let alreadyStale = 0; let kept = 0;
  if (row.kind !== 'company_exclusion') {
    if (!recheck) throw new Error('the targeted re-check module is required to preview a fact or screening-rule proposal');
    witnesses = { before: recheck.snapshotDependencyWitness(change.before), after: recheck.snapshotDependencyWitness(change.after) };
    broad = sortedUnique(recheck.broadRecheckSet(db, witnesses));
    const dry = recheck.applyTargetedRecheck(db, { ...witnesses, affected: targeted, recheck: 'targeted', now, proposalId: row.id, apply: false });
    alreadyStale = countOf(dry?.alreadyStale); kept = countOf(dry?.kept);
  }
  const judged = row.kind === 'company_exclusion' ? 0 : null;
  const allIds = sortedUnique([...broad, ...targeted]);
  const previewHash = sha256(JSON.stringify({ kind: row.kind, payload: change.payload, scope: change.scope, targeted, settledReopened, broad, file: change.currentHash }));
  const preview = {
    exact, previewHash, targetFile: change.targetFile, beforeHash: change.currentHash,
    items: targets.items, targeted, broad, settledReopened,
    counts: {
      targeted: { count: targeted.length, estimatedJudgeCalls: judged ?? targeted.length },
      broad: { count: broad.length, estimatedJudgeCalls: judged ?? broad.length },
      // What `--recheck all` re-checks: the listed rows now plus every broad row on the next replan.
      all: { count: allIds.length, estimatedJudgeCalls: judged ?? allIds.length },
      settledReopened: { count: settledReopened.length, estimatedJudgeCalls: settledReopened.length }, alreadyStale, kept,
    },
  };
  return { preview, change, witnesses };
}

// Computes and stores the preview (DB only; no profile file is written).
export async function previewProposal(db, home, id, { recheck = null, now, inputs = null } = {}) {
  const row = proposalRow(db, id);
  if (!row) throw new ProposalError('not_found', `no proposal ${id}`);
  const { preview } = await computePreview(db, home, row, { recheck, now, inputs });
  db.prepare('UPDATE proposals SET preview_json=?,preview_hash=?,preview_exact=?,target_file=?,before_hash=? WHERE id=?')
    .run(JSON.stringify(preview), preview.previewHash, preview.exact ? 1 : 0, preview.targetFile, preview.beforeHash, id);
  return preview;
}
