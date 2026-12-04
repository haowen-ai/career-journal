// The user's per-role review (12/04 ruling): every Preparing role gets Apply / Skip buttons; Skip is the user's own skip
// (actor user, an answer for the learning loop), Apply marks the role for batch picking, and either can be reset.
import test from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, insertReview, seedApplication, application, eventsOf, reviewOf, T0, at } from '../support/funnel-v3.mjs';
import { approveRole, declineRole, resetRoleReview, userReviews, DEFAULT_DECLINE_REASON } from '../../src/domain/role-review.mjs';
import { listQueue, rescreenLeads } from '../../src/commands/queue.mjs';
import { listAnswers } from '../../src/learning/answers.mjs';
import { userDecided } from '../../src/review/ownership.mjs';
import { detectProposals } from '../../src/learning/detect.mjs';

function lead(db, { company = 'Example Corp', role = 'Data Science Intern', fit = 'low', posting = true } = {}) {
  const app = seedApplication(db, { company, role, fit, status: 'lead' });
  // seedApplication creates the application's posting; give it a settled review, or drop it for a role added by hand.
  const postingId = postingOf(db, app);
  if (posting) insertReview(db, { postingId, state: 'done', decision: 'eligible', stage: 'deliver' });
  else db.prepare('DELETE FROM postings WHERE id = ?').run(postingId);
  return app;
}

function postingOf(db, app) {
  return db.prepare('SELECT id FROM postings WHERE application_id = ?').get(app.id)?.id;
}

test('approve keeps the role in the queue and marks it approved by the user, without a learning answer', () => {
  const db = freshDb();
  const app = lead(db);
  approveRole(db, { id: app.id, now: at(1) });
  assert.equal(application(db, app.id).status, 'lead');
  assert.equal(application(db, app.id).skip_reason, null);
  assert.equal(userReviews(db).get(app.id), 'approved');
  const event = eventsOf(db, app.id).find((item) => item.type === 'user_approved');
  assert.ok(event, 'a user_approved event is recorded');
  assert.equal(event.source.actor, 'user');
  assert.equal(listAnswers(db, {}).length, 0);
});

test('decline is the existing user skip: withdrawn, user-owned, and one answer for the learning loop with the reason', () => {
  const db = freshDb();
  const app = lead(db);
  declineRole(db, { id: app.id, reason: '  not my direction ', now: at(1) });
  const row = application(db, app.id);
  assert.equal(row.status, 'withdrawn');
  assert.equal(row.skip_owner, 'user');
  assert.equal(row.skip_reason, 'not my direction');
  assert.equal(reviewOf(db, postingOf(db, app)).code, 'user_declined');
  const answers = listAnswers(db, {});
  assert.equal(answers.length, 1);
  assert.deepEqual([answers[0].source, answers[0].actor, answers[0].decision, answers[0].reason, answers[0].applicationId],
    ['queue_verify', 'user', 'skip', 'not my direction', app.id]);
  assert.equal(userReviews(db).get(app.id), 'declined');
  const skipped = eventsOf(db, app.id).find((item) => item.type === 'queue_skipped');
  const { source } = skipped;
  assert.equal(source.actor, 'user');
  assert.equal(source.explicitActor, true);
  assert.equal(source.via, 'dashboard');
});

test('decline without a reason records the default reason', () => {
  const db = freshDb();
  const app = lead(db, { posting: false });
  declineRole(db, { id: app.id, reason: '', now: at(1) });
  assert.equal(application(db, app.id).skip_reason, DEFAULT_DECLINE_REASON);
  assert.equal(listAnswers(db, {})[0].reason, DEFAULT_DECLINE_REASON);
});

test('reset after decline puts the role back in the queue as it was and takes the answer out of the learning loop', () => {
  const db = freshDb();
  const app = lead(db);
  db.prepare("UPDATE applications SET verified_at=?, stage='review_delivered' WHERE id=?").run(T0, app.id);
  declineRole(db, { id: app.id, reason: 'no', now: at(1) });
  assert.equal(userDecided(db, { posting_id: postingOf(db, app) }), true);
  resetRoleReview(db, { id: app.id, now: at(2) });
  const row = application(db, app.id);
  assert.deepEqual([row.status, row.skip_reason, row.skip_owner, row.verified_at, row.stage], ['lead', null, null, T0, 'review_delivered']);
  const review = reviewOf(db, postingOf(db, app));
  assert.deepEqual([review.state, review.decision, review.code], ['done', 'eligible', null]);
  assert.equal(userReviews(db).has(app.id), false);
  assert.equal(listAnswers(db, {}).length, 0, 'the undone answer no longer feeds detection');
  assert.equal(userDecided(db, { posting_id: postingOf(db, app), application_id: app.id }), false);
  const reset = eventsOf(db, app.id).find((item) => item.type === 'review_reset');
  assert.equal(reset.statusAfter, 'lead');
});

test('undone skips never become proposals', () => {
  const db = freshDb();
  for (let index = 0; index < 3; index += 1) {
    const app = lead(db, { role: `Role ${index}` });
    declineRole(db, { id: app.id, reason: 'company', now: at(1) });
    resetRoleReview(db, { id: app.id, now: at(2) });
  }
  const result = detectProposals(db, { settings: { proposalThreshold: 2, reproposeAfterNew: 1, includeHistory: false }, now: at(3) });
  assert.equal(result.created.length, 0);
});

test('reset after approve returns the role to pending', () => {
  const db = freshDb();
  const app = lead(db);
  approveRole(db, { id: app.id, now: at(1) });
  resetRoleReview(db, { id: app.id, now: at(2) });
  assert.equal(userReviews(db).has(app.id), false);
  assert.equal(application(db, app.id).status, 'lead');
});

test('a decision needs the right state: no approve or decline of a withdrawn role, no reset of an undecided one', () => {
  const db = freshDb();
  const app = lead(db);
  assert.throws(() => resetRoleReview(db, { id: app.id, now: at(1) }), (error) => error.status === 409);
  declineRole(db, { id: app.id, reason: 'x', now: at(1) });
  assert.throws(() => approveRole(db, { id: app.id, now: at(2) }), (error) => error.status === 409);
  assert.throws(() => declineRole(db, { id: app.id, reason: 'x', now: at(2) }), (error) => error.status === 409);
  assert.throws(() => approveRole(db, { id: 'missing', now: at(2) }), (error) => error.status === 404);
  // A skip the user made elsewhere (CLI) is not undone from the dashboard.
  const other = lead(db, { role: 'Other' });
  approveRole(db, { id: other.id, now: at(1) });
  db.prepare("UPDATE applications SET status='withdrawn', skip_owner='user', skip_reason='cli' WHERE id=?").run(other.id);
  assert.throws(() => resetRoleReview(db, { id: other.id, now: at(2) }), (error) => error.status === 409);
});

test('an approved role is protected from rule withdrawals; a reset one is not', () => {
  const db = freshDb();
  const app = lead(db);
  const policy = { userExcludedCompanies: ['Example Corp'] };
  approveRole(db, { id: app.id, now: at(1) });
  const guarded = rescreenLeads(db, { policy, now: at(2) }).results.find((item) => item.applicationId === app.id);
  assert.equal(guarded.protected, 'user_decision');
  resetRoleReview(db, { id: app.id, now: at(3) });
  const open = rescreenLeads(db, { policy, now: at(4) }).results.find((item) => item.applicationId === app.id);
  assert.equal(open.protected, undefined);
  assert.equal(open.action, 'would_withdraw');
});

test('a reset after decline leaves the role open to rule withdrawals again', () => {
  const db = freshDb();
  const app = lead(db);
  declineRole(db, { id: app.id, reason: 'x', now: at(1) });
  resetRoleReview(db, { id: app.id, now: at(2) });
  const open = rescreenLeads(db, { policy: { userExcludedCompanies: ['Example Corp'] }, now: at(3) }).results.find((item) => item.applicationId === app.id);
  assert.equal(open.protected, undefined);
});

test('queue list shows each lead\'s review and --approved keeps only the roles the user approved', () => {
  const db = freshDb();
  const approved = lead(db, { role: 'Approved' });
  const pending = lead(db, { role: 'Pending', fit: 'high' });
  approveRole(db, { id: approved.id, now: at(1) });
  const all = listQueue(db, null);
  assert.deepEqual(Object.fromEntries(all.map((item) => [item.role, item.userReview])), { Approved: 'approved', Pending: null });
  assert.deepEqual(listQueue(db, null, { approvedOnly: true }).map((item) => item.id), [approved.id]);
  assert.ok(pending.id);
});
