// dependency-compat parts(): comparison-only aliases. depAliases (written by an accepted proposal's targeted
// re-check) map a stored facts/rules hash to the hash it stands for; policyAliases keep working. Synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { freshDb } from '../support/funnel-v3.mjs';
import { reviewInputs } from '../support/funnel-v3-fixtures.mjs';
import { dependencyComparison } from '../../src/review/dependency-compat.mjs';

const stored = { facts: 'sha256:f0', rules: 'sha256:r0', policy: 'sha256:p0', resume: 'sha256:cv' };

test('[LC] parts maps facts and rules through depAliases and keeps policyAliases', () => {
  const comparison = dependencyComparison(freshDb(), reviewInputs());
  const mapped = comparison.parts(stored, stored, { policyAliases: { 'sha256:p0': 'sha256:p1' },
    depAliases: { facts: { 'sha256:f0': 'sha256:f1' }, rules: { 'sha256:r0': 'sha256:r1' } } });
  assert.deepEqual(mapped, { facts: 'sha256:f1', rules: 'sha256:r1', policy: 'sha256:p1', resume: 'sha256:cv' });
});

test('[LC] depAliases touch only facts and rules, and only an exactly recorded hash', () => {
  const comparison = dependencyComparison(freshDb(), reviewInputs());
  const mapped = comparison.parts(stored, stored, { depAliases: { facts: { 'sha256:other': 'sha256:f1' }, resume: { 'sha256:cv': 'sha256:cv2' }, policy: { 'sha256:p0': 'sha256:p9' } } });
  assert.deepEqual(mapped, stored);
});

test('[LC] without depAliases parts is unchanged (omit still applies)', () => {
  const comparison = dependencyComparison(freshDb(), reviewInputs());
  assert.deepEqual(comparison.parts(stored, stored, { omit: ['resume'] }), { facts: 'sha256:f0', rules: 'sha256:r0', policy: 'sha256:p0' });
  assert.deepEqual(comparison.parts(stored, stored, { depAliases: undefined }), stored);
});
