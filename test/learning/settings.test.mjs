import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { learningSettings } from '../../src/learning/settings.mjs';
import { DEFAULT_LEARNING, defaultConfig } from '../../src/config/defaults.mjs';

const DEFAULTS = { proposalThreshold: 3, reproposeAfterNew: 3, includeHistory: false, evidence: { matureDays: 21, minApplications: 20, maxAwaitingShare: 0.6 } };

test('learning settings default when the config has none, and a new config carries the same defaults', () => {
  assert.deepEqual(learningSettings({}), DEFAULTS);
  assert.deepEqual(learningSettings(undefined), DEFAULTS);
  assert.deepEqual(learningSettings({ learning: {} }), DEFAULTS);
  assert.deepEqual(learningSettings(defaultConfig('2026-12-01T00:00:00Z', 'UTC')), DEFAULTS);
  assert.ok(Object.isFrozen(DEFAULT_LEARNING) && Object.isFrozen(DEFAULT_LEARNING.evidence));
});

test('the example config documents the learning defaults', async () => {
  const example = JSON.parse(await readFile('config/career-journal.example.json', 'utf8'));
  assert.deepEqual(learningSettings(example), DEFAULTS);
  assert.deepEqual(example.learning, DEFAULTS);
});

test('a partial learning block keeps the other defaults', () => {
  assert.deepEqual(learningSettings({ learning: { proposalThreshold: 2, evidence: { maxAwaitingShare: 1 } } }),
    { ...DEFAULTS, proposalThreshold: 2, evidence: { ...DEFAULTS.evidence, maxAwaitingShare: 1 } });
  assert.equal(learningSettings({ learning: { includeHistory: true } }).includeHistory, true);
});

test('invalid learning values name the config key', () => {
  const bad = [
    [{ learning: [] }, /config learning must be an object/],
    [{ learning: { proposalThreshold: 0 } }, /config learning\.proposalThreshold must be a whole number >= 1/],
    [{ learning: { proposalThreshold: 2.5 } }, /config learning\.proposalThreshold/],
    [{ learning: { reproposeAfterNew: '3' } }, /config learning\.reproposeAfterNew/],
    [{ learning: { includeHistory: 'yes' } }, /config learning\.includeHistory must be true or false/],
    [{ learning: { evidence: 5 } }, /config learning\.evidence must be an object/],
    [{ learning: { evidence: { matureDays: -1 } } }, /config learning\.evidence\.matureDays/],
    [{ learning: { evidence: { minApplications: null } } }, /config learning\.evidence\.minApplications/],
    [{ learning: { evidence: { maxAwaitingShare: 0 } } }, /config learning\.evidence\.maxAwaitingShare must be a number above 0 and at most 1/],
    [{ learning: { evidence: { maxAwaitingShare: 1.5 } } }, /config learning\.evidence\.maxAwaitingShare/],
    [{ learning: { threshold: 3 } }, /config learning\.threshold is not a known setting/],
    [{ learning: { evidence: { minSample: 3 } } }, /config learning\.evidence\.minSample is not a known setting/],
  ];
  for (const [config, pattern] of bad) assert.throws(() => learningSettings(config), pattern, JSON.stringify(config));
});
