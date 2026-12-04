import { readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { acquireLock } from '../daily/run.mjs';
import { loadConfig } from '../config/store.mjs';
import { loadReviewInputs } from '../review/inputs.mjs';
import { deliveryPolicy, parseJson } from '../review/deliver.mjs';
import { atomic } from '../review/lease.mjs';
import { detectProposals } from './detect.mjs';
import { learningSettings } from './settings.mjs';
import { computePreview, fileHash, previewProposal } from './preview.mjs';
import { listProposals, proposalItem, proposalRow, ProposalError, rejectProposal } from './proposals.mjs';

// Accepting a proposal (plan loop-1203 §2, §6, §7) — the only code that writes a profile file for the learning loop.
// Under the per-home proposals lock: refuse while a scan/review run is live (75) or the nightly holds its lock (75);
// the target file must still hash to what the preview showed (3, file_changed) and the recomputed preview must hash
// to the shown previewHash (3, preview_changed). Then, in order: status 'applying' with the full re-check plan
// (witnesses, affected ids, recheck mode) in one transaction; backup + temp write + rename; the lane C re-check and
// status 'accepted' in one transaction. A crash in between is finished by recoverApplying (file hashes) or by a
// review run's resumeApplyingProposals (witnesses).

export const RECHECK_CHOICES = Object.freeze(['targeted', 'all']);
const busy = (message) => new ProposalError('busy', message, 75);
const homeRoot = (home) => path.join(path.resolve(home), '.career-journal');
export const proposalsLockFile = (home) => path.join(homeRoot(home), 'proposals.lock');

// The lane C module (src/review/targeted-recheck.mjs) unless one is injected.
export async function loadRecheck(injected = null) {
  if (injected) return injected;
  try { return await import('../review/targeted-recheck.mjs'); } catch (error) {
    if (error?.code === 'ERR_MODULE_NOT_FOUND') throw new Error('src/review/targeted-recheck.mjs is missing: the targeted re-check is not installed');
    throw error;
  }
}

async function readOptional(file) {
  try { return await readFile(file, 'utf8'); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
const stamp = (now) => new Date(now).toISOString().replace(/[-:T]/g, '').slice(0, 12);

async function underLock(home, recheck, work) {
  const outcome = await recheck.withProposalsLock(proposalsLockFile(home), work);
  if (outcome?.busy) throw busy('another proposal accept or a review run holds the proposals lock; try again shortly');
  return outcome.value;
}

// The DB step of an accept (and of its recovery): the re-check for a fact or screening rule, then 'accepted', in one
// transaction. A company exclusion has no re-check: the next exclusion pass settles the previewed rows.
function finishApplying(db, row, plan, recheck, now) {
  try {
    return atomic(db, () => {
      const result = row.kind === 'company_exclusion' ? null
        : recheck.applyTargetedRecheck(db, { before: plan.before, after: plan.after, affected: plan.affected ?? [], recheck: plan.recheck, now, proposalId: row.id });
      db.prepare("UPDATE proposals SET status='accepted',recheck_json=?,decided_at=?,updated_at=? WHERE id=?").run(result ? JSON.stringify(result) : null, now, now, row.id);
      return result;
    });
  } catch (error) {
    db.prepare("UPDATE proposals SET status='failed',decided_note=?,updated_at=? WHERE id=?")
      .run(`re-check failed (${error.message}); the file change stays${plan.backup ? `, backup ${plan.backup}` : ''}; the next review run re-queues broadly`, now, row.id);
    throw new ProposalError(error.code ?? 'recheck_failed', `the file was changed but the re-check failed: ${error.message}`, 1);
  }
}

// Finishes 'applying' proposals left by a crash, by the target file's hash: at after_hash -> redo the DB step; at
// before_hash -> back to pending; else failed (the backup path is in the note). Takes the proposals lock; when it is
// held (an accept or a run is in progress) nothing is done now.
export async function recoverApplying(db, home, { now, recheck }) {
  if (!db.prepare("SELECT 1 FROM proposals WHERE status='applying' LIMIT 1").get()) return [];
  const outcome = await recheck.withProposalsLock(proposalsLockFile(home), async () => {
    const results = [];
    for (const row of db.prepare("SELECT * FROM proposals WHERE status='applying' ORDER BY updated_at, id").all()) {
      const plan = parseJson(row.recheck_plan_json, {});
      const hash = fileHash(await readOptional(path.join(homeRoot(home), row.target_file ?? '')));
      if (hash === row.after_hash) {
        try { finishApplying(db, row, plan, recheck, now); results.push({ id: row.id, outcome: 'accepted' }); }
        catch { results.push({ id: row.id, outcome: 'failed' }); }
      } else if (hash === row.before_hash) {
        db.prepare("UPDATE proposals SET status='pending',after_hash=NULL,recheck_plan_json=NULL,updated_at=? WHERE id=?").run(now, row.id);
        results.push({ id: row.id, outcome: 'pending' });
      } else {
        db.prepare("UPDATE proposals SET status='failed',decided_note=?,updated_at=? WHERE id=?")
          .run(`recovery: ${row.target_file} matches neither side of the accept${plan.backup ? `; backup ${plan.backup}` : ''}`, now, row.id);
        results.push({ id: row.id, outcome: 'failed' });
      }
    }
    return results;
  });
  return outcome.busy ? [] : outcome.value;
}

export async function acceptProposal({ db, home, id, previewHash, recheck: mode, reopenSettled = false, now, recheckModule = null, hooks = {} }) {
  if (typeof reopenSettled !== 'boolean') throw new Error('reopenSettled must be true or false');
  if (!RECHECK_CHOICES.includes(mode)) throw new Error('--recheck is required: targeted (re-check only the listed roles) or all (re-check every role the change could touch)');
  if (typeof previewHash !== 'string' || !previewHash) throw new Error('--preview-hash is required: the previewHash shown by proposals show');
  const recheck = await loadRecheck(recheckModule);
  // The nightly holds its lock for the whole run; never write its inputs under it.
  const daily = acquireLock(path.join(homeRoot(home), 'daily-lock.sqlite'));
  if (!daily) throw busy('the nightly run is in progress');
  daily();
  return underLock(home, recheck, async () => {
    if (recheck.reviewRunActive(db, now)) throw new ProposalError('run_active', 'a scan or review run is active; accept after it finishes', 75);
    const row = proposalRow(db, id);
    if (!row || row.status !== 'pending') throw new ProposalError('not_found', row ? `proposal ${id} is ${row.status}, not pending` : `no proposal ${id}`);
    const { preview, change, witnesses } = await computePreview(db, home, row, { recheck, now });
    if (!row.before_hash || change.currentHash !== row.before_hash) {
      throw new ProposalError('file_changed', `${change.targetFile} changed since the preview was shown; run proposals show again`);
    }
    if (preview.previewHash !== previewHash || row.preview_hash !== previewHash) {
      db.prepare('UPDATE proposals SET preview_json=?,preview_hash=?,preview_exact=? WHERE id=?').run(JSON.stringify(preview), preview.previewHash, preview.exact ? 1 : 0, id);
      throw new ProposalError('preview_changed', 'the preview changed since it was shown; show it to the user again and accept with the new previewHash');
    }
    const backup = change.currentText == null ? null : `${change.absolute}.bak-${stamp(now)}-p${id.slice(0, 8)}`;
    // Past rejections citing the fact are reopened only when the user asked for it (--reopen-settled).
    const affected = reopenSettled ? [...preview.targeted, ...preview.settledReopened].sort() : preview.targeted;
    const plan = { before: witnesses?.before ?? null, after: witnesses?.after ?? null, affected, recheck: mode, reopenSettled, targetFile: change.targetFile, backup };
    const marked = db.prepare("UPDATE proposals SET status='applying',after_hash=?,recheck_plan_json=?,target_file=?,updated_at=? WHERE id=? AND status='pending'")
      .run(change.afterHash, JSON.stringify(plan), change.targetFile, now, id);
    if (marked.changes !== 1) throw new ProposalError('not_found', `proposal ${id} is no longer pending`);
    if (backup) await writeFile(backup, change.currentText, { flag: 'wx' });
    const temp = `${change.absolute}.tmp-p${id.slice(0, 8)}`;
    await writeFile(temp, change.newText);
    await rename(temp, change.absolute);
    await hooks.afterFileWrite?.();
    const result = finishApplying(db, row, plan, recheck, now);
    return { status: 'accepted', id, kind: row.kind, recheck: mode, reopenSettled, targetFile: change.targetFile, backup, result, proposal: proposalItem(db, proposalRow(db, id)) };
  });
}

// recoverApplying, then detection, before every proposals command and API call.
export async function prepareProposals(db, home, { now, recheck, config = null }) {
  const recovered = await recoverApplying(db, home, { now, recheck });
  const inputs = await loadReviewInputs(home);
  const settings = learningSettings(config ?? await loadConfig(path.resolve(home)));
  const detected = detectProposals(db, { settings, aliases: deliveryPolicy(inputs).companyAliases ?? {}, now });
  return { recovered, detected, inputs };
}

// Stored previews of pending proposals are refreshed (DB only); a preview that cannot be computed is reported.
export async function refreshPreviews(db, home, { now, recheck, inputs = null, ids = null }) {
  const rows = db.prepare("SELECT id FROM proposals WHERE status='pending'").all().filter((row) => !ids || ids.includes(row.id));
  const errors = {};
  for (const { id } of rows) {
    try { await previewProposal(db, home, id, { recheck, now, inputs }); } catch (error) { errors[id] = error.message; }
  }
  return errors;
}

const timeNow = (now) => now ?? new Date().toISOString();

// The adapter the local server injects (lane D: GET /api/proposals, GET /api/proposals/:id, POST accept/reject).
export function createProposalsApi({ recheckModule = null, hooks = {} } = {}) {
  return {
    async list({ db, home, status = 'pending', now = null }) {
      const at = timeNow(now); const recheck = await loadRecheck(recheckModule);
      const { inputs } = await prepareProposals(db, home, { now: at, recheck });
      const errors = await refreshPreviews(db, home, { now: at, recheck, inputs });
      return listProposals(db, { status }).map((item) => (errors[item.id] ? { ...item, previewError: errors[item.id] } : item));
    },
    async show({ db, home, id, now = null }) {
      const at = timeNow(now); const recheck = await loadRecheck(recheckModule);
      const { inputs } = await prepareProposals(db, home, { now: at, recheck });
      // The server answers 404 for null (lane D routes); the CLI reports not_found itself.
      if (!proposalRow(db, id)) return null;
      const errors = await refreshPreviews(db, home, { now: at, recheck, inputs, ids: [id] });
      const item = proposalItem(db, proposalRow(db, id));
      return errors[id] ? { ...item, previewError: errors[id] } : item;
    },
    async accept({ db, home, id, previewHash, recheck, reopenSettled = false, now = null }) {
      const at = timeNow(now); const module = await loadRecheck(recheckModule);
      await recoverApplying(db, home, { now: at, recheck: module });
      return acceptProposal({ db, home, id, previewHash, recheck, reopenSettled, now: at, recheckModule: module, hooks });
    },
    async reject({ db, home, id, note = null, now = null }) {
      const at = timeNow(now); const recheck = await loadRecheck(recheckModule);
      await recoverApplying(db, home, { now: at, recheck });
      return rejectProposal(db, { id, note, now: at });
    },
  };
}

export const proposalsApi = createProposalsApi();
