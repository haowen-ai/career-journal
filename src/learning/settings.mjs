import { DEFAULT_LEARNING } from '../config/defaults.mjs';

// config.json `learning` (defaults: DEFAULT_LEARNING). A missing key takes its default; a bad value or an unknown key
// stops the command with the key's name, so a typo never silently falls back to a default.
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const wholeNumber = (value, key) => {
  if (!Number.isInteger(value) || value < 1) throw new Error(`config learning.${key} must be a whole number >= 1`);
  return value;
};

function known(block, keys, prefix) {
  for (const key of Object.keys(block)) if (!keys.includes(key)) throw new Error(`config learning.${prefix}${key} is not a known setting (known: ${keys.join(', ')})`);
}

export function learningSettings(config) {
  const raw = config?.learning;
  if (raw !== undefined && !isObject(raw)) throw new Error('config learning must be an object');
  const learning = raw ?? {};
  known(learning, ['proposalThreshold', 'reproposeAfterNew', 'includeHistory', 'evidence'], '');
  const pick = (block, key, fallback) => (block[key] === undefined ? fallback : block[key]);
  const includeHistory = pick(learning, 'includeHistory', DEFAULT_LEARNING.includeHistory);
  if (typeof includeHistory !== 'boolean') throw new Error('config learning.includeHistory must be true or false');
  if (learning.evidence !== undefined && !isObject(learning.evidence)) throw new Error('config learning.evidence must be an object');
  const evidence = learning.evidence ?? {};
  known(evidence, Object.keys(DEFAULT_LEARNING.evidence), 'evidence.');
  const maxAwaitingShare = pick(evidence, 'maxAwaitingShare', DEFAULT_LEARNING.evidence.maxAwaitingShare);
  if (typeof maxAwaitingShare !== 'number' || !(maxAwaitingShare > 0 && maxAwaitingShare <= 1)) {
    throw new Error('config learning.evidence.maxAwaitingShare must be a number above 0 and at most 1');
  }
  return {
    proposalThreshold: wholeNumber(pick(learning, 'proposalThreshold', DEFAULT_LEARNING.proposalThreshold), 'proposalThreshold'),
    reproposeAfterNew: wholeNumber(pick(learning, 'reproposeAfterNew', DEFAULT_LEARNING.reproposeAfterNew), 'reproposeAfterNew'),
    includeHistory,
    evidence: {
      matureDays: wholeNumber(pick(evidence, 'matureDays', DEFAULT_LEARNING.evidence.matureDays), 'evidence.matureDays'),
      minApplications: wholeNumber(pick(evidence, 'minApplications', DEFAULT_LEARNING.evidence.minApplications), 'evidence.minApplications'),
      maxAwaitingShare,
    },
  };
}
