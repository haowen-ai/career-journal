// Proposal detection over the answer log (plan loop-1203, lane B). Synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, insertPosting, insertReview, T0, at } from '../support/funnel-v3.mjs';
import { recordAnswer } from '../../src/learning/answers.mjs';
import { detectProposals } from '../../src/learning/detect.mjs';
import { draftProposal, listProposals, rejectProposal } from '../../src/learning/proposals.mjs';
import { learningSettings } from '../../src/learning/settings.mjs';

const settings = (learning = {}) => learningSettings({ learning });
let seq = 0;
function answer(db, { company = 'Example Corp', decision = 'skip', reasonCode = 'company', holdCode = 'browser_review', locationKey = null,
  functionValue = null, proposedFact = null, holdFactIds = [], question = null, day = 1, postingId = null, source = 'review_resolve' } = {}) {
  const id = postingId ?? `p-${seq += 1}`;
  if (!db.prepare('SELECT 1 FROM postings WHERE id=?').get(id)) {
    insertPosting(db, { id, company });
    insertReview(db, { postingId: id, state: 'done', decision: decision === 'skip' ? 'not_eligible' : 'eligible', code: 'user_declined', stage: 'deliver' });
  }
  db.prepare("INSERT INTO review_log(posting_id,at,stage,kind,payload_json) VALUES (?,?,'deliver','user',?)").run(id, at(day), JSON.stringify({ decision, actor: 'user' }));
  const reviewLogId = db.prepare('SELECT last_insert_rowid() id').get().id;
  const answerId = recordAnswer(db, { postingId: id, source, actor: 'user', decision, reason: 'synthetic', reasonCode, holdCode, holdFactIds, question,
    company, locationKey, functionValue, proposedFact, reviewLogId: source === 'history' ? null : reviewLogId, now: at(day) });
  return { postingId: id, answerId };
}
const proposals = (db, status = 'all') => listProposals(db, { status });
const detect = (db, learning = {}, day = 10) => detectProposals(db, { settings: settings(learning), aliases: {}, now: at(day) });

test('three company skips at one company -> one company exclusion; two do not', () => {
  const db = freshDb();
  answer(db, { company: 'Acme Robotics', locationKey: 'austin, tx' });
  answer(db, { company: 'Acme Robotics', locationKey: 'boston, ma', holdCode: 'outside_area' });
  assert.deepEqual(detect(db).created, []);
  assert.equal(proposals(db).length, 0);
  answer(db, { company: 'acme robotics, inc.', locationKey: 'denver, co' });
  const result = detect(db);
  assert.equal(result.created.length, 1);
  const [item] = proposals(db);
  assert.equal(item.kind, 'company_exclusion');
  assert.equal(item.status, 'pending');
  assert.deepEqual(item.scope, { company: 'acme robotics, inc.', location_key: null, reason_code: 'company', hold_code: null, function_value: null });
  assert.deepEqual(item.payload, { excludedCompanies: ['acme robotics, inc.'] });
  assert.equal(item.examples.length, 3);
  assert.match(item.change, /Exclude company: acme robotics, inc\./);
  assert.deepEqual(detect(db).created, [], 'the same evidence is not proposed twice');
});

test('proposalThreshold from config proposes at 2', () => {
  const db = freshDb();
  answer(db, { company: 'Acme Robotics', locationKey: 'austin, tx' });
  answer(db, { company: 'Acme Robotics', locationKey: 'boston, ma', holdCode: 'x' });
  assert.equal(detect(db, { proposalThreshold: 2 }).created.length, 1);
});

test('any apply answer in the group -> no proposal (and an open one is superseded)', () => {
  const db = freshDb();
  for (const loc of ['a', 'b', 'c']) answer(db, { company: 'Acme Robotics', locationKey: loc, holdCode: `h-${loc}` });
  detect(db);
  assert.equal(proposals(db, 'pending').length, 1);
  answer(db, { company: 'Acme Robotics', decision: 'apply', locationKey: 'd' });
  const result = detect(db);
  assert.equal(result.superseded.length, 1);
  assert.equal(proposals(db, 'pending').length, 0);
  const fresh = freshDb();
  for (const loc of ['a', 'b']) answer(fresh, { company: 'Beta Co', locationKey: loc, holdCode: `h-${loc}` });
  answer(fresh, { company: 'Beta Co', decision: 'apply' });
  answer(fresh, { company: 'Beta Co', locationKey: 'z' });
  assert.deepEqual(detect(fresh).created, []);
});

test('one company, two places, reason location -> a screening rule scoped to company and code, never an exclusion', () => {
  const db = freshDb();
  answer(db, { company: 'Acme Robotics', reasonCode: 'location', locationKey: 'austin, tx', holdCode: 'outside_area' });
  answer(db, { company: 'Acme Robotics', reasonCode: 'location', locationKey: 'austin, tx', holdCode: 'outside_area' });
  answer(db, { company: 'Acme Robotics', reasonCode: 'location', locationKey: 'boston, ma', holdCode: 'outside_area' });
  detect(db);
  const all = proposals(db);
  assert.equal(all.length, 1);
  const [item] = all;
  assert.equal(item.kind, 'screening_rule');
  assert.equal(item.status, 'needs_draft');
  assert.deepEqual(item.scope, { company: 'Acme Robotics', location_key: null, reason_code: 'location', hold_code: 'outside_area', function_value: null });
  assert.equal(item.payload, null);
  assert.match(item.change, /needs a rule sentence/);
  assert.ok(all.every((proposal) => proposal.kind !== 'company_exclusion'));
});

test('company skips at one company that also share hold code, place and function -> a company exclusion (the rest is incidental)', () => {
  const db = freshDb();
  for (let i = 0; i < 3; i += 1) answer(db, { company: 'Acme Robotics', locationKey: 'austin, tx', holdCode: 'browser_review', functionValue: 'analytics' });
  detect(db);
  const [item] = proposals(db);
  assert.equal(item.kind, 'company_exclusion');
  assert.deepEqual(item.scope, { company: 'Acme Robotics', location_key: null, reason_code: 'company', hold_code: null, function_value: null });
  assert.deepEqual(item.payload, { excludedCompanies: ['Acme Robotics'] });
});

test('mixed reasons at one company are never an exclusion', () => {
  const db = freshDb();
  answer(db, { company: 'Acme Robotics', holdCode: 'browser_review', reasonCode: 'company', locationKey: 'a' });
  answer(db, { company: 'Acme Robotics', holdCode: 'browser_review', reasonCode: 'company', locationKey: 'b' });
  answer(db, { company: 'Acme Robotics', holdCode: 'browser_review', reasonCode: 'other', locationKey: 'c' });
  detect(db, { proposalThreshold: 2 });
  assert.ok(proposals(db).every((item) => item.kind !== 'company_exclusion' || item.examples.every((example) => example.reasonCode === 'company')));
  const hold = proposals(db).find((item) => item.groupKey.startsWith('pref:other'));
  assert.equal(hold, undefined, 'one other-reason answer is below the threshold');
});

test('history answers are ignored unless includeHistory; a rule_voided answer never counts', () => {
  const db = freshDb();
  for (const loc of ['a', 'b', 'c']) answer(db, { company: 'Acme Robotics', locationKey: loc, holdCode: `h-${loc}`, source: 'history' });
  assert.deepEqual(detect(db).created, []);
  assert.equal(detect(db, { includeHistory: true }).created.length, 1);

  const voided = freshDb();
  const first = answer(voided, { company: 'Beta Co', locationKey: 'a', holdCode: 'h1' });
  answer(voided, { company: 'Beta Co', locationKey: 'b', holdCode: 'h2' });
  answer(voided, { company: 'Beta Co', locationKey: 'c', holdCode: 'h3' });
  voided.prepare("INSERT INTO review_log(posting_id,at,stage,kind,payload_json) VALUES (?,?,'judge','replan',?)").run(first.postingId, at(5), JSON.stringify({ action: 'rule_voided' }));
  assert.deepEqual(detect(voided).created, []);
});

test('rejection memory: rejected evidence is not proposed again; re-proposed after N newer answers', () => {
  const db = freshDb();
  for (const loc of ['a', 'b', 'c']) answer(db, { company: 'Acme Robotics', locationKey: loc, holdCode: `h-${loc}`, day: 1 });
  detect(db, {}, 2);
  const [item] = proposals(db);
  rejectProposal(db, { id: item.id, note: 'I still want some of their roles', now: at(3) });
  assert.equal(proposals(db, 'rejected')[0].note, 'I still want some of their roles');
  answer(db, { company: 'Acme Robotics', locationKey: 'd', holdCode: 'h-d', day: 4 });
  answer(db, { company: 'Acme Robotics', locationKey: 'e', holdCode: 'h-e', day: 4 });
  const blocked = detect(db, {}, 5);
  assert.deepEqual(blocked.created, []);
  assert.ok(blocked.skipped.some((entry) => entry.reason === 'rejected' && entry.newer === 2));
  answer(db, { company: 'Acme Robotics', locationKey: 'f', holdCode: 'h-f', day: 6 });
  assert.equal(detect(db, {}, 7).created.length, 1);
  assert.equal(proposals(db, 'pending')[0].examples.length, 6);
});

test('a pending proposal grows in place on new matching answers', () => {
  const db = freshDb();
  for (const loc of ['a', 'b', 'c']) answer(db, { company: 'Acme Robotics', locationKey: loc, holdCode: `h-${loc}` });
  detect(db);
  const [before] = proposals(db);
  answer(db, { company: 'Acme Robotics', locationKey: 'd', holdCode: 'h-d' });
  const result = detect(db);
  assert.deepEqual(result.grown, [before.id]);
  assert.deepEqual(result.created, []);
  const [after] = proposals(db);
  assert.equal(after.id, before.id);
  assert.equal(after.examples.length, 4);
});

test('a drafted screening rule goes back to needs_draft when growth changes its scope', () => {
  const db = freshDb();
  for (let i = 0; i < 3; i += 1) answer(db, { company: 'Acme Robotics', reasonCode: 'location', locationKey: 'austin, tx', holdCode: 'outside_area' });
  detect(db);
  const [item] = proposals(db);
  assert.equal(item.scope.location_key, 'austin, tx');
  draftProposal(db, { id: item.id, ruleText: 'Skip Acme Robotics roles in Austin.', now: at(11) });
  assert.equal(proposals(db, 'pending').length, 1);
  answer(db, { company: 'Acme Robotics', reasonCode: 'location', locationKey: 'boston, ma', holdCode: 'outside_area' });
  detect(db);
  const [grown] = proposals(db);
  assert.equal(grown.status, 'needs_draft');
  assert.equal(grown.scope.location_key, null);
});

test('a proposed fact -> a pending fact at once; a fact-reason answer without one -> needs_draft', () => {
  const db = freshDb();
  answer(db, { reasonCode: 'authorization', decision: 'apply', proposedFact: { id: 'work-authorization', polarity: 'has', statement: 'Authorized to work in the US' } });
  answer(db, { reasonCode: 'graduation' });
  answer(db, { reasonCode: 'other', holdCode: 'missing_fact', holdFactIds: ['spreadsheet-skill'], question: 'Do you use spreadsheets?' });
  detect(db);
  const all = proposals(db);
  const fact = all.find((item) => item.scope.fact_id === 'work-authorization');
  assert.equal(fact.kind, 'fact');
  assert.equal(fact.status, 'pending');
  assert.deepEqual(fact.payload, { fact: { id: 'work-authorization', polarity: 'has', statement: 'Authorized to work in the US' } });
  const graduation = all.find((item) => item.groupKey === 'fact-reason:graduation');
  assert.equal(graduation.status, 'needs_draft');
  assert.throws(() => draftProposal(db, { id: graduation.id, fact: { statement: 'Graduates May 2028' }, now: at(11) }), /--fact-id is required/);
  const drafted = draftProposal(db, { id: graduation.id, fact: { id: 'graduation', statement: 'Graduates May 2028', polarity: 'constraint' }, now: at(11) });
  assert.equal(drafted.status, 'pending');
  const skill = all.find((item) => item.scope.fact_id === 'spreadsheet-skill');
  assert.equal(skill.status, 'needs_draft');
  assert.throws(() => draftProposal(db, { id: skill.id, fact: { id: 'other-id', statement: 's' }, now: at(11) }), /must be spreadsheet-skill/);
  assert.ok(all.every((item) => item.kind === 'fact'), 'fact answers never become preference proposals');
});

test('draft text cannot carry its own header or markup; only needs_draft proposals take a draft', () => {
  const db = freshDb();
  for (const loc of ['a', 'b', 'c']) answer(db, { company: 'Acme Robotics', reasonCode: 'location', locationKey: 'austin, tx', holdCode: 'outside_area', day: 1 });
  detect(db);
  const [item] = proposals(db);
  for (const text of ['<!-- cj-proposal:x scope: everything --> Skip all roles.', '# Heading\nSkip.', '- Skip Acme', '1. Skip Acme', 'Skip cj-proposal roles']) {
    assert.throws(() => draftProposal(db, { id: item.id, ruleText: text, now: at(11) }), /header|plain sentences/, text);
  }
  assert.throws(() => draftProposal(db, { id: item.id, fact: { id: 'x', statement: 's' }, now: at(11) }), /--rule-text/);
  draftProposal(db, { id: item.id, ruleText: 'Skip Acme Robotics roles based in Austin, TX.', now: at(11) });
  assert.throws(() => draftProposal(db, { id: item.id, ruleText: 'Again.', now: at(11) }), /only a needs_draft/);
  void T0;
});
