// Targeted re-check after an accepted proposal changed facts.json or screening-rules.md (learning loop, lane C).
//
// Any fact or rule text can in principle change any judgment (the judge prompt renders all of them), so a targeted
// re-check is the user's choice at accept time, never a default:
//   recheck 'targeted': the listed (affected) rows are re-queued now; every other row today's replan would re-queue
//     for this change (broadRecheckSet) keeps its verdict by the user's choice: its recorded inputs are rebased to
//     the new state, its recorded runtime facts/rules hash gets a comparison-only alias to the new hash
//     (depAliases, read by dependency-compat.parts), and it is marked keptByProposal (never a grouping source;
//     cleared when the row is judged fresh).
//   recheck 'all': the listed rows are re-queued now and nothing else is written; the next replan re-queues broadly
//     as it always has.
// Cached judgment keys and the stored runtime/decisionRuntime parts are never rewritten. An alias is written only
// when the row's recorded hash (after earlier aliases) is exactly the pre-accept hash; a row that does not match is
// left untouched (alreadyStale), so anything missed falls back to today's broad re-queue, never to a wrong replay.
//
// Witnesses are hash states (snapshotDependencyWitness), so a crashed accept can be finished from the database alone
// (resumeApplyingProposals, called by every review run before replan).
import { acquireLock } from '../daily/run.mjs';
import { atomic } from './lease.mjs';
import { dependencyHash } from './inputs.mjs';
import { logReview, parseJson } from './deliver.mjs';
import { reviewOwnershipJoins, userDecisionSql } from './ownership.mjs';
import { autoReopenAllowed } from './reopen-policy.mjs';
import { rejudgeReviews } from './backlog.mjs';
import { inputState, OPEN_REVIEW_SQL } from './worker.mjs';

export const RECHECK_MODES = Object.freeze(['targeted', 'all']);
const KEYS = Object.freeze(['facts', 'rules']);
const STALE_AFTER_MS = 600000;
const same = (a, b) => dependencyHash(a ?? null) === dependencyHash(b ?? null);
const sorted = (values) => [...values].sort();

// The dependency witness of one set of review inputs: the input state recorded on reviews (inputState: facts is a
// per-id map) and the whole-array facts/rules hashes recorded in runtime parts (judgeDependencies). Neither can be
// rebuilt from the other, so both are kept. constraints: the constraint fact ids replan always counts as used.
export function snapshotDependencyWitness(inputs) {
  return { state: inputState(inputs), facts: dependencyHash(inputs.facts), rules: dependencyHash(inputs.rules),
    constraints: inputs.facts.filter((fact) => fact.polarity === 'constraint').map((fact) => fact.id).sort() };
}

function witnesses(options) {
  const before = options.before ?? options.beforeState;
  const after = options.after ?? options.afterState;
  for (const [name, witness] of [['before', before], ['after', after]]) {
    if (!witness?.state || typeof witness.facts !== 'string' || typeof witness.rules !== 'string' || !Array.isArray(witness.constraints)) {
      throw new Error(`targeted re-check: ${name} must be a dependency witness (snapshotDependencyWitness)`);
    }
  }
  return { before, after };
}

// Which of facts/rules changed between two witnesses; any other recorded input changing throws.
function changedKeys(before, after) {
  const other = [...new Set([...Object.keys(before.state), ...Object.keys(after.state)])]
    .filter((key) => !KEYS.includes(key) && !same(before.state[key], after.state[key])).sort();
  if (other.length) {
    const error = new Error(`other_inputs_changed: ${other.join(', ')}`);
    error.code = 'other_inputs_changed';
    throw error;
  }
  return { facts: before.facts !== after.facts || !same(before.state.facts, after.state.facts),
    rules: before.rules !== after.rules || before.state.rules !== after.state.rules };
}

const effective = (stored, key, hash) => stored.depAliases?.[key]?.[hash] ?? hash;
const tiersOf = (stored) => [...Object.values(stored.runtime ?? {}), ...Object.values(stored.decisionRuntime ?? {})];

// Whether today's replan (first loop) or runtime pass (replanRuntimeDeps) would re-queue this open row because the
// facts/rules become `after`. Same predicates as worker.mjs; only the facts/rules terms are evaluated.
function broadMember(row, stored, after) {
  if (row.decision === 'dropped') return false;
  const old = stored.inputs;
  if (old) {
    if (!same(old.facts, after.state.facts)) {
      const evidence = parseJson(row.evidence_json);
      const used = new Set([...(evidence.factsUsed ?? []), ...after.constraints]);
      const usedChanged = [...used].some((id) => old.facts?.[id] !== after.state.facts[id]);
      if (usedChanged || row.decision === 'not_eligible' || row.code === 'missing_fact') return true;
    }
    if (old.rules !== after.state.rules && (row.decision !== 'eligible' || old.windowsAreas !== after.state.windowsAreas)) return true;
  }
  if (['eligible', 'reused', 'dropped'].includes(row.decision)) return false;
  const last = stored.decisionRuntime ?? stored.runtime;
  return Boolean(last) && Object.values(last).some((parts) => effective(stored, 'facts', parts.facts) !== after.facts
    || effective(stored, 'rules', parts.rules) !== after.rules);
}

// A function, not a constant: worker.mjs imports this module, so OPEN_REVIEW_SQL is read at call time.
const openRowsSql = () => `SELECT r.*,p.application_id,p.merged_into,a.status application_status,${userDecisionSql} user_decided
  FROM reviews r JOIN postings p ON p.id=r.posting_id ${reviewOwnershipJoins} WHERE ${OPEN_REVIEW_SQL} ORDER BY r.posting_id`;
const reopenable = (row) => autoReopenAllowed({ review: row, application: row.application_status == null ? null : { status: row.application_status } });

// The rows today's replan + runtime pass would re-queue for this facts/rules change (dry; no writes). Rows that
// would be re-queued anyway for another reason (another input or the judge runtime changed) are not counted here.
export function broadRecheckSet(db, options) {
  const { after } = witnesses(options);
  return db.prepare(openRowsSql()).all()
    .filter((row) => !row.user_decided && reopenable(row) && broadMember(row, parseJson(row.dep_hashes_json), after))
    .map((row) => row.posting_id);
}

// Applies (or, with apply:false, reports) the re-check for an accepted proposal. Returns posting id lists:
// { recheck, dryRun, noop, requeued, kept (= rebased), alreadyStale, reopenedSettled, skipped:{userDecided, leased,
// merged, dropped, settled:{reason:[ids]}, unknown} }.
export function applyTargetedRecheck(db, options) {
  const { affected = [], recheck, now, proposalId = null, apply = true } = options;
  if (!RECHECK_MODES.includes(recheck)) throw new Error(`targeted re-check: recheck must be ${RECHECK_MODES.join(' or ')}`);
  if (recheck === 'targeted' && !proposalId) throw new Error('targeted re-check: a targeted re-check needs the proposal id');
  if (!now) throw new Error('targeted re-check: now is required');
  const { before, after } = witnesses(options);
  const changed = changedKeys(before, after);
  const kept = [];
  const report = { recheck, dryRun: !apply, noop: false, requeued: [], kept, rebased: kept, alreadyStale: [], reopenedSettled: [],
    skipped: { userDecided: [], leased: [], merged: [], dropped: [], settled: {}, unknown: [] } };
  if (!changed.facts && !changed.rules) return { ...report, noop: true };
  const wanted = new Set(affected);
  const work = () => {
    const open = new Set();
    for (const row of db.prepare(openRowsSql()).all()) {
      const id = row.posting_id;
      open.add(id);
      const stored = parseJson(row.dep_hashes_json);
      const listed = wanted.has(id);
      if (!listed && !(recheck === 'targeted' && !row.user_decided && reopenable(row) && broadMember(row, stored, after))) continue;
      if (row.merged_into) { report.skipped.merged.push(id); continue; }
      if (row.user_decided) { report.skipped.userDecided.push(id); continue; }
      if (row.state === 'leased') { report.skipped.leased.push(id); continue; }
      if (!reopenable(row)) continue;
      if (listed) {
        if (row.decision === 'dropped') { report.skipped.dropped.push(id); continue; }
        report.requeued.push(id);
        if (!apply) continue;
        const { depAliases: _aliases, releasedHold: _released, keptByProposal: _kept, ...rest } = stored;
        db.prepare("UPDATE reviews SET state='due',stage='judge',next_due=?,hold_owner=NULL,hold_since=NULL,lease_owner=NULL,lease_until=NULL,dep_hashes_json=?,updated_at=? WHERE posting_id=?")
          .run(now, JSON.stringify({ ...rest, inputs: after.state, invalidated: true }), now, id);
        if (row.decision === 'eligible' && row.application_id) db.prepare("UPDATE applications SET fit_note=COALESCE(fit_note,'') || ' rechecking' WHERE id=?").run(row.application_id);
        logReview(db, id, { now, stage: 'judge', kind: 'replan', payload: { reason: 'proposal accepted', proposalId, recheck } });
        continue;
      }
      // Kept by the user's choice: only a row recorded exactly at the pre-accept state is rebased.
      // Every recorded part must equal the pre-accept state (facts, rules, policy, screening, provenance, resume,
      // windowsAreas, code, jev, formatVersion): a row stale on any of them (e.g. older decide code) is left alone.
      const inputsMatch = Boolean(stored.inputs) && [...new Set([...Object.keys(before.state), ...Object.keys(stored.inputs)])]
        .every((key) => same(stored.inputs[key], before.state[key]));
      const tiersMatch = tiersOf(stored).every((parts) => KEYS.every((key) => !changed[key] || effective(stored, key, parts[key]) === before[key]));
      if (stored.invalidated || !inputsMatch || !tiersMatch) { report.alreadyStale.push(id); continue; }
      kept.push(id);
      if (!apply) continue;
      const aliases = { facts: { ...stored.depAliases?.facts }, rules: { ...stored.depAliases?.rules } };
      for (const parts of tiersOf(stored)) {
        for (const key of KEYS) if (changed[key]) aliases[key][parts[key]] = after[key];
      }
      const depAliases = Object.fromEntries(KEYS.filter((key) => Object.keys(aliases[key]).length).map((key) => [key, aliases[key]]));
      const next = { ...stored, inputs: { ...stored.inputs, facts: after.state.facts, rules: after.state.rules }, keptByProposal: proposalId };
      if (Object.keys(depAliases).length) next.depAliases = depAliases; else delete next.depAliases;
      db.prepare('UPDATE reviews SET dep_hashes_json=? WHERE posting_id=?').run(JSON.stringify(next), id);
    }
    // Listed rows that are settled (not open): reopened through `review rejudge`'s path (ownership and lease
    // fences, fresh authorization: cached judgments are not replayed).
    for (const id of sorted(wanted)) {
      if (open.has(id)) continue;
      const row = db.prepare('SELECT r.posting_id,p.merged_into FROM reviews r JOIN postings p ON p.id=r.posting_id WHERE r.posting_id=?').get(id);
      if (!row) { report.skipped.unknown.push(id); continue; }
      if (row.merged_into) { report.skipped.merged.push(id); continue; }
      const result = rejudgeReviews(db, { postings: [id], now, apply });
      if (apply ? result.requeued : result.selected) {
        report.reopenedSettled.push(id);
        // rejudge does not record inputs; record the new facts/rules (invalidated, fresh) so the next replan does not
        // re-queue and log the row a second time for the change this accept already acted on.
        if (apply) {
          const { depAliases: _aliases, keptByProposal: _kept, ...stored } = parseJson(db.prepare('SELECT dep_hashes_json FROM reviews WHERE posting_id=?').get(id).dep_hashes_json);
          if (stored.inputs) {
            db.prepare('UPDATE reviews SET dep_hashes_json=? WHERE posting_id=?')
              .run(JSON.stringify({ ...stored, inputs: { ...stored.inputs, facts: after.state.facts, rules: after.state.rules }, invalidated: true }), id);
          }
        }
        continue;
      }
      for (const reason of Object.keys(result.skipped)) (report.skipped.settled[reason] ??= []).push(id);
    }
  };
  if (apply) atomic(db, work); else work();
  return report;
}

// ------------------------------------------------------------------ crash recovery

function hasPlanTable(db) {
  const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='proposals'").get();
  return Boolean(table) && db.prepare('PRAGMA table_info(proposals)').all().some((column) => column.name === 'recheck_plan_json');
}
const atWitness = (current, witness) => current.facts === witness.facts && current.rules === witness.rules
  && same(current.state.facts, witness.state.facts) && current.state.rules === witness.state.rules;

// Finishes accepts that crashed while 'applying' (status and recheck_plan_json are committed before the file
// write). current: the witness of the files as they are now. Facts/rules at the plan's `after` -> the planned
// re-check runs and the proposal is accepted; at `before` -> back to pending (the file was never replaced); else
// failed (the next replan re-queues broadly, as today). No proposals table yet (before migration 014): a no-op.
export function resumeApplyingProposals(db, { current, now }) {
  if (!hasPlanTable(db)) return [];
  const results = [];
  // A company exclusion is not a judge dependency: its plan carries no witnesses, and only the target file's hash
  // tells whether it was written, so its recovery is left to the proposals commands (learning/apply.mjs recoverApplying).
  for (const { id } of db.prepare("SELECT id FROM proposals WHERE status='applying' AND kind<>'company_exclusion' ORDER BY updated_at,id").all()) {
    const outcome = atomic(db, () => {
      const row = db.prepare("SELECT * FROM proposals WHERE id=? AND status='applying'").get(id);
      if (!row) return null;
      const finish = (status, extra = {}) => {
        db.prepare('UPDATE proposals SET status=?,updated_at=?,decided_at=?,decided_note=?,recheck_json=? WHERE id=?')
          .run(status, now, status === 'accepted' ? now : row.decided_at, extra.note ?? row.decided_note, extra.recheck ?? row.recheck_json, id);
        return status;
      };
      let plan;
      try { plan = JSON.parse(row.recheck_plan_json); witnesses(plan); }
      catch { return finish('failed', { note: 'recovery: no readable re-check plan; next replan re-queues broadly' }); }
      if (atWitness(current, plan.after)) {
        try {
          const recheck = applyTargetedRecheck(db, { before: plan.before, after: plan.after, affected: plan.affected ?? [],
            recheck: plan.recheck, now, proposalId: id });
          return finish('accepted', { recheck: JSON.stringify(recheck) });
        } catch (error) {
          return finish('failed', { note: `recovery: ${error.message}; next replan re-queues broadly` });
        }
      }
      if (atWitness(current, plan.before)) return finish('pending');
      return finish('failed', { note: 'recovery: the file matches neither side of the accept; next replan re-queues broadly' });
    });
    if (outcome) results.push({ id, outcome });
  }
  return results;
}

// ------------------------------------------------------------------ serialising accepts and review runs

// One per-home lock, the same exclusive-lock helper as the nightly's (daily/run.mjs): held by an accept from its
// preview/file hash recheck through the file replace and the DB step, and by a review run from before it loads its
// inputs until recovery and replan are done (the run registers its heartbeat while holding it). Non-blocking:
// returns a release function, or null when another holder has it.
export const acquireProposalsLock = (lockFile) => acquireLock(lockFile);

export async function withProposalsLock(lockFile, work) {
  const release = acquireProposalsLock(lockFile);
  if (!release) return { busy: true };
  try { return { busy: false, value: await work() }; } finally { release(); }
}

// A scan or review run with a fresh heartbeat (the check `review` commands use). An accept re-checks this inside
// the lock: a run that started earlier has registered by then, so the accept exits busy instead of racing it.
export function reviewRunActive(db, now) {
  return Boolean(db.prepare("SELECT run_id FROM runs WHERE kind IN ('scan','review') AND status='running' AND heartbeat_at>=?")
    .get(new Date(Date.parse(now) - STALE_AFTER_MS).toISOString()));
}
