import { openHomeDatabase } from '../runtime/home.mjs';
import { redact } from '../runtime/redact.mjs';
import { proposedFactFromOptions } from '../learning/answers.mjs';
import { acceptProposal, loadRecheck, prepareProposals, recoverApplying, refreshPreviews } from '../learning/apply.mjs';
import { draftProposal, listProposals, proposalItem, proposalRow, ProposalError, rejectProposal } from '../learning/proposals.mjs';

const usage = ['Usage: career-journal proposals list|show|draft|accept|reject',
  '  proposals list [--status pending|needs_draft|accepted|rejected|...|all] [--json]   default: needs_draft and pending',
  '  proposals show --id <id> [--json]   examples, scope, the exact change, the preview (targeted and broad re-check sets, exact or estimate) and its previewHash',
  '  proposals draft --id <id> (--rule-text <sentence> | --fact-statement <text> [--fact-id <id>] [--fact-polarity has|lacks|constraint|unconfirmed] [--fact-value <json>])   wording only, within the proposal\'s scope',
  '  proposals accept --id <id> --preview-hash <hash> --recheck targeted|all [--reopen-settled]   only after the user\'s explicit yes; --reopen-settled also re-checks past rejections citing the fact; exit 3 when the preview or file changed, 75 while busy',
  '  proposals reject --id <id> [--note <text>]   the user\'s reason; the same evidence is not proposed again'].join('\n');

const required = (value, name) => { if (typeof value !== 'string' || !value.trim()) throw new Error(`${name} is required\n${usage}`); return value.trim(); };
const idOf = (parsed) => required(parsed.options.id ?? parsed.positionals[0], '--id');

function line(item) {
  const scope = Object.entries(item.scope).filter(([, value]) => value != null).map(([key, value]) => `${key}=${value}`).join('; ');
  const counts = item.preview?.counts;
  const impact = counts ? `targeted ${counts.targeted.count} / all ${(counts.all ?? counts.broad).count}${item.preview.exact ? ' (exact)' : ' (estimate)'}` : '-';
  return [item.id, item.kind, item.status, `${item.examples.length} examples`, scope || '-', impact, item.change.split('\n').at(-1)].join('\t');
}

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

// The accept output names real backup paths (copy-pasteable); every other path, address or number stays redacted.
export function outputWithPaths(value, paths = []) {
  const kept = paths.filter(Boolean);
  const marked = JSON.stringify(value, (key, entry) => (typeof entry === 'string' && kept.includes(entry) ? `\u0000path${kept.indexOf(entry)}\u0000` : entry), 2);
  return redact(marked).replace(/\\u0000path(\d+)\\u0000/g, (match, index) => JSON.stringify(kept[Number(index)]).slice(1, -1));
}

// What each accept choice costs, in plain words.
function choices(item) {
  const counts = item.preview.counts;
  if (item.kind === 'company_exclusion') {
    return ['Choices: no judge calls either way; the next nightly settles these roles as excluded (--recheck targeted and all are the same here).'];
  }
  const lines = ['Choices:',
    `  --recheck targeted: re-checks ${plural(counts.targeted.count, 'open role')} now (about ${plural(counts.targeted.estimatedJudgeCalls, 'judge call')}); every other role keeps its earlier verdict until something else changes it.`,
    `  --recheck all: re-checks every role this change could touch, as today: ${plural((counts.all ?? counts.broad).count, 'role')} (about ${plural((counts.all ?? counts.broad).estimatedJudgeCalls, 'judge call')}).`];
  const settled = counts.settledReopened;
  if (settled?.count) lines.push(`  --reopen-settled (optional, off unless added): also re-checks ${plural(settled.count, 'past rejection')} that cited this fact (about ${plural(settled.estimatedJudgeCalls, 'more judge call')}).`);
  return lines;
}

export function proposalDetails(item) {
  const out = [`Proposal ${item.id} (${item.kind}, ${item.status})`, `Change: ${item.change}`,
    `Scope: ${Object.entries(item.scope).filter(([, value]) => value != null).map(([key, value]) => `${key}=${value}`).join('; ') || '-'}`,
    `Examples (${item.examples.length}):`, ...item.examples.map((answer) => `  ${answer.answeredAt}\t${answer.postingId ?? '-'}\t${answer.decision}\t${answer.reasonCode ?? '-'}\t${answer.company ?? '-'}\t${answer.reason}`)];
  const preview = item.preview;
  if (preview) {
    out.push(`Preview (${preview.exact ? 'exact' : 'estimate'}): targeted ${preview.counts.targeted.count} roles (~${preview.counts.targeted.estimatedJudgeCalls} judge calls),`
      + ` all ${(preview.counts.all ?? preview.counts.broad).count} roles (~${(preview.counts.all ?? preview.counts.broad).estimatedJudgeCalls} judge calls; broad alone ${preview.counts.broad.count}), past rejections ${preview.counts.settledReopened?.count ?? 0}`);
    for (const entry of preview.items) out.push(`  ${entry.postingId}\t${entry.company ?? '-'}\t${entry.title ?? '-'}\t${entry.state}/${entry.decision ?? '-'}/${entry.code ?? '-'}\t${entry.change}`);
    out.push(...choices(item));
    out.push(`previewHash: ${preview.previewHash}`);
  } else if (item.previewError) out.push(`Preview: unavailable (${item.previewError})`);
  if (item.recheck?.kept?.length) out.push(`Kept their earlier verdict by your choice (${item.recheck.kept.length}): ${item.recheck.kept.join(', ')}`);
  if (item.note) out.push(`Note: ${item.note}`);
  return out.join('\n');
}

export async function proposalsCommand(parsed, io, runtime = {}) {
  const options = parsed.options;
  if (!['list', 'show', 'draft', 'accept', 'reject'].includes(parsed.subcommand)) throw new Error(usage);
  const context = await openHomeDatabase(options.home ?? process.cwd());
  const home = context.root;
  const now = runtime.now?.() ?? new Date().toISOString();
  const emit = (value) => io.out(redact(typeof value === 'string' ? value : JSON.stringify(value, null, 2)));
  try {
    const recheck = await loadRecheck(runtime.proposals?.recheck ?? null);
    const { db } = context;
    try {
      switch (parsed.subcommand) {
        case 'list': {
          const { inputs } = await prepareProposals(db, home, { now, recheck, config: context.config });
          const errors = await refreshPreviews(db, home, { now, recheck, inputs });
          const status = options.status === undefined ? null : required(options.status, '--status');
          const items = listProposals(db, { status }).map((item) => (errors[item.id] ? { ...item, previewError: errors[item.id] } : item));
          if (options.json) emit(items); else if (!items.length) io.out('No proposals.'); else for (const item of items) emit(line(item));
          return 0;
        }
        case 'show': {
          const id = idOf(parsed);
          const { inputs } = await prepareProposals(db, home, { now, recheck, config: context.config });
          if (!proposalRow(db, id)) throw new ProposalError('not_found', `no proposal ${id}`);
          const errors = await refreshPreviews(db, home, { now, recheck, inputs, ids: [id] });
          const item = { ...proposalItem(db, proposalRow(db, id)), ...(errors[id] ? { previewError: errors[id] } : {}) };
          if (options.json) io.out(outputWithPaths(item, [item.backup])); else io.out(redact(proposalDetails(item)));
          return 0;
        }
        case 'draft': {
          const id = idOf(parsed);
          await prepareProposals(db, home, { now, recheck, config: context.config });
          const ruleText = options['rule-text'] === undefined ? null : required(options['rule-text'], '--rule-text');
          const factGiven = ['fact-statement', 'fact-id', 'fact-polarity', 'fact-value'].some((name) => options[name] !== undefined);
          if (ruleText != null && factGiven) throw new Error('give --rule-text or --fact-* options, not both');
          let fact = null;
          if (factGiven) {
            const row = proposalRow(db, id);
            const factId = options['fact-id'] ?? JSON.parse(row?.scope_json ?? '{}').fact_id;
            fact = proposedFactFromOptions({ factId, factStatement: options['fact-statement'], factPolarity: options['fact-polarity'], factValue: options['fact-value'] });
          }
          if (ruleText == null && !fact) throw new Error(`--rule-text or --fact-statement is required\n${usage}`);
          const item = draftProposal(db, { id, ruleText, fact, draftedBy: 'host-agent', now });
          emit(options.json ? item : `Drafted ${id}; now pending. Show it to the user with: career-journal proposals show --id ${id}`);
          return 0;
        }
        case 'accept': {
          const id = idOf(parsed);
          await recoverApplying(db, home, { now, recheck });
          const reopen = options['reopen-settled'];
          if (reopen !== undefined && reopen !== true) throw new Error('--reopen-settled takes no value');
          const result = await acceptProposal({ db, home, id, previewHash: required(options['preview-hash'], '--preview-hash'),
            recheck: options.recheck === undefined ? undefined : required(options.recheck, '--recheck'), reopenSettled: reopen === true,
            now, recheckModule: recheck, hooks: runtime.proposals?.hooks ?? {} });
          io.out(outputWithPaths(result, [result.backup, result.proposal?.backup]));
          return 0;
        }
        case 'reject': {
          const id = idOf(parsed);
          await recoverApplying(db, home, { now, recheck });
          const note = options.note === undefined ? null : required(options.note, '--note');
          const item = rejectProposal(db, { id, note, now });
          emit(options.json ? item : `Rejected ${id}.`);
          return 0;
        }
        default: throw new Error(usage);
      }
    } catch (error) {
      if (error instanceof ProposalError) {
        emit({ status: 'refused', code: error.code, error: error.message });
        return error.exitCode;
      }
      throw error;
    }
  } finally { context.db.close(); }
}
