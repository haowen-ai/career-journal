// Handshake leads against submitted applications (2026-12-09). Handshake links (<school>.joinhandshake.com/jobs/<id>) carry
// the campus board's own id, never the employer's, so a lead imported from Handshake did not match the application the
// user had already submitted on the employer's site and went into the apply queue. Live shapes (synthetic names and ids):
//   A  Handshake "… Engineering Internship - Summer 2027" vs submitted "… Engineering Internship – Summer 2027" (en dash),
//      submitted row stored only the employer job id (external_id); the Handshake page names that job id.
//   B  Handshake company "Example Retail" vs submitted "Example Retail Services LLC" (company alias), identical title,
//      submitted on the employer's site (/en/jobs/<id>/<slug>); the import had no employer id.
// Contract: a Handshake lead whose employer job id (when known) equals a submitted application's, or whose company,
// normalised title and term (season and year) equal a submitted application's, is skipped as already_submitted at
// import (`application add`) and by `queue rescreen --settle`; the submitted application is untouched. A different term,
// a different title, or a non-Handshake link keeps today's behaviour. Synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, seedApplication, eventsOf, T0, at } from '../support/funnel-v3.mjs';
import { addApplication } from '../../src/commands/application.mjs';
import { rescreenLeads, settleLeads } from '../../src/commands/queue.mjs';
import { handshakeDuplicate } from '../../src/funnel/identity.mjs';
import { recordEvent } from '../../src/domain/events.mjs';

const policy = () => ({
  companyAliases: { 'Example Retail Services LLC': 'Example Retail' },
  duplicateCheck: { flagTitleNoiseWords: ['intern', 'internship', 'summer', 'fall', 'program'], flagSimilarity: 0.6, leadFlagSimilarity: 1 },
});
const appOf = (db, id) => db.prepare('SELECT * FROM applications WHERE id=?').get(id);

function seed(db) {
  const semis = seedApplication(db, { company: 'Example Semis', role: 'Machine Learning & AI Engineering Internship – Summer 2027',
    externalId: '7095746', status: 'applied', appliedAt: '2026-09-29T18:00:00-05:00' });
  const retail = seedApplication(db, { company: 'Example Retail Services LLC', role: 'Software Development Engineer Intern - AGI (Summer 2027)',
    jobUrl: 'https://jobs.example-retail.com/en/jobs/10600001/software-development-engineer-intern-agi-summer-2027', status: 'applied' });
  return { semis: semis.id, retail: retail.id };
}
const before = (db, id) => JSON.stringify({ app: appOf(db, id), events: eventsOf(db, id) });

test('[A] Handshake lead naming the employer job id of a submitted application is skipped at import', () => {
  const db = freshDb();
  const ids = seed(db);
  const kept = before(db, ids.semis);
  const lead = addApplication(db, { company: 'Example Semis', role: 'Machine Learning & AI Engineering Internship - Summer 2027',
    jobUrl: 'https://school.joinhandshake.com/jobs/12100001', officialId: '7095746' }, { policy: policy(), now: at(30) });
  assert.equal(lead.status, 'withdrawn');
  assert.equal(lead.skip_reason, 'already_submitted');
  assert.equal(lead.skip_owner, 'review');
  assert.deepEqual(lead.duplicateOf, { applicationId: ids.semis, match: 'official_id' });
  assert.equal(before(db, ids.semis), kept);
});

test('[A] without the employer job id, the same company, normalised title and term is enough', () => {
  const db = freshDb();
  const ids = seed(db);
  const lead = addApplication(db, { company: 'Example Semis', role: 'Machine Learning & AI Engineering Internship - Summer 2027',
    jobUrl: 'https://school.joinhandshake.com/jobs/12100001' }, { policy: policy(), now: at(30) });
  assert.equal(lead.status, 'withdrawn');
  assert.deepEqual(lead.duplicateOf, { applicationId: ids.semis, match: 'same_title_term' });
});

test('[B] company alias + identical title: skipped at import, with or without the employer job id', () => {
  const db = freshDb();
  const ids = seed(db);
  const kept = before(db, ids.retail);
  const plain = addApplication(db, { company: 'Example Retail', role: 'Software Development Engineer Intern - AGI (Summer 2027)',
    jobUrl: 'https://school.joinhandshake.com/jobs/12160001' }, { policy: policy(), now: at(37) });
  assert.equal(plain.status, 'withdrawn');
  assert.deepEqual(plain.duplicateOf, { applicationId: ids.retail, match: 'same_title_term' });
  const hit = handshakeDuplicate(db, { company: 'Example Retail', title: 'SDE Intern (Summer 2027)', url: 'https://school.joinhandshake.com/jobs/12160002' },
    { policy: policy(), officialId: '10600001' });
  assert.deepEqual(hit, { applicationId: ids.retail, match: 'official_id' });
  assert.equal(before(db, ids.retail), kept);
});

test('a different term, a different title, or a non-Handshake link is not skipped by this rule', () => {
  const db = freshDb();
  seed(db);
  const opts = { policy: policy(), now: at(30) };
  const nextYear = addApplication(db, { company: 'Example Semis', role: 'Machine Learning & AI Engineering Internship - Summer 2028',
    jobUrl: 'https://school.joinhandshake.com/jobs/12100002' }, opts);
  assert.equal(nextYear.status, 'lead');
  assert.equal(nextYear.duplicateOf, undefined);
  const noTerm = addApplication(db, { company: 'Example Semis', role: 'Machine Learning & AI Engineering Internship',
    jobUrl: 'https://school.joinhandshake.com/jobs/12100003' }, opts);
  assert.equal(noTerm.status, 'lead');
  const other = addApplication(db, { company: 'Example Semis', role: 'Hardware Engineering Internship - Summer 2027',
    jobUrl: 'https://school.joinhandshake.com/jobs/12100004' }, opts);
  assert.equal(other.status, 'lead');
  const wrongId = addApplication(db, { company: 'Example Semis', role: 'Hardware Verification Internship - Summer 2027',
    jobUrl: 'https://school.joinhandshake.com/jobs/12100005', officialId: '7000001' }, opts);
  assert.equal(wrongId.status, 'lead');
  const otherReq = addApplication(db, { company: 'Example Semis', role: 'Machine Learning & AI Engineering Internship - Summer 2027',
    jobUrl: 'https://school.joinhandshake.com/jobs/12100006', officialId: '7099999' }, opts);
  assert.equal(otherReq.status, 'lead', 'a named employer id that matches nothing decides: no title fallback');
  const official = addApplication(db, { company: 'Example Semis', role: 'Machine Learning & AI Engineering Internship - Summer 2027',
    jobUrl: 'https://careers.example-semis.com/careers/job/446700000001' }, opts);
  assert.equal(official.status, 'lead');
});

test('a Handshake lead imported before the fix is withdrawn by queue rescreen --settle; a user-approved one is only listed', () => {
  const db = freshDb();
  const ids = seed(db);
  const old = seedApplication(db, { company: 'Example Semis', role: 'Machine Learning & AI Engineering Internship - Summer 2027',
    jobUrl: 'https://school.joinhandshake.com/jobs/12100001', now: at(20) });
  const approved = seedApplication(db, { company: 'Example Retail', role: 'Software Development Engineer Intern - AGI (Summer 2027)',
    jobUrl: 'https://school.joinhandshake.com/jobs/12160001', now: at(20) });
  recordEvent(db, { id: 'ev-user', applicationId: approved.id, type: 'user_approved', observedAt: at(21), recordedAt: at(21), title: 'user_approved',
    source: { actor: 'user', decision: 'apply', kind: 'dashboard' }, statusAfter: null });
  const dry = rescreenLeads(db, { policy: policy(), now: at(30) });
  const row = dry.results.find((item) => item.applicationId === old.id);
  assert.equal(row.code, 'already_submitted');
  assert.deepEqual(row.applicationIds, [ids.semis]);
  const settled = settleLeads(db, { policy: policy(), now: at(30) });
  assert.deepEqual(settled.settled.map((item) => item.applicationId), [old.id]);
  assert.equal(appOf(db, old.id).status, 'withdrawn');
  assert.equal(appOf(db, approved.id).status, 'lead');
  assert.equal(settled.protected, 1);
});
