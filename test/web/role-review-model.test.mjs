// The Preparing view's review filter and the card's review state (12/04 ruling). Synthetic rows only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { filterApplications, needsUserReview, queueSummary, REVIEW_FILTERS, reviewCounts, reviewLabel } from '../../web/dashboard-model.js';

const row = (id, extra = {}) => ({ id, company: `Co ${id}`, role: 'Analyst Intern', status: 'lead', skipReason: null, fit: 'low', userReview: null, ...extra });

test('review filters are all and pending', () => {
  assert.deepEqual([...REVIEW_FILTERS], ['all', 'pending']);
  assert.ok(Object.isFrozen(REVIEW_FILTERS));
});

test('a lead needs review until the user approves or skips it; prepared and skipped roles do not', () => {
  assert.equal(needsUserReview(row('a')), true);
  assert.equal(needsUserReview(row('b', { userReview: 'approved' })), false);
  assert.equal(needsUserReview(row('c', { status: 'withdrawn', skipReason: 'no', userReview: 'declined' })), false);
  assert.equal(needsUserReview(row('d', { status: 'prepared' })), false);
  assert.equal(needsUserReview(row('e', { skipReason: 'held' })), false);
});

test('the pending filter keeps undecided leads of every fit, and counts them; default sort is unchanged', () => {
  const rows = [row('a', { fit: 'high' }), row('b', { fit: 'low', userReview: 'approved' }), row('c', { fit: null }), row('d', { fit: 'medium' })];
  const now = Date.parse('2026-12-04T00:00:00Z');
  const all = filterApplications(rows, { group: 'preparing', sort: 'deadline', now });
  const pending = filterApplications(rows, { group: 'preparing', sort: 'deadline', review: 'pending', now });
  assert.deepEqual(pending.map((item) => item.id), all.map((item) => item.id).filter((id) => id !== 'b'));
  assert.deepEqual(reviewCounts(all), { pending: 3 });
  // Outside the role views the review filter does nothing.
  assert.equal(filterApplications(rows, { group: 'all', review: 'pending', now }).length, 4);
});

test('the card shows buttons while pending and a chip with undo once decided, in both languages', () => {
  assert.deepEqual(queueSummary(row('a')).review, { state: 'pending', label: null, canDecide: true, canReset: false });
  assert.deepEqual(queueSummary(row('b', { userReview: 'approved' }), { locale: 'zh-CN' }).review,
    { state: 'approved', label: '已同意投', canDecide: false, canReset: true });
  assert.deepEqual(queueSummary(row('c', { status: 'withdrawn', skipReason: 'not for me', userReview: 'declined' }), { locale: 'zh-CN' }).review,
    { state: 'declined', label: '已不投', canDecide: false, canReset: true });
  assert.equal(reviewLabel('approved', 'en'), 'Approved to apply');
  assert.equal(reviewLabel('declined', 'en'), 'Skipped by you');
  // A skip the user did not make on the dashboard has no review controls.
  assert.equal(queueSummary(row('d', { status: 'withdrawn', skipReason: 'closed' })).review.state, null);
});
