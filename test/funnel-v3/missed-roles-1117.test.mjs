// Red tests for the 2026-11-17 missed-roles audit (docs/dev/missed-roles-1117.md).
//   1  An exempt brand with a US office and no stated term is a term question for the model, not outside_area.
//   2  `queue verify` without --actor is the coordinator's (review-owned), never the user's; `queue reopen` returns
//      withdrawals made under a rule the user voided to review.
//   3  The scan's student signal reads "Graduate Associate", "Trainee" and a season-and-year in the title, never for a
//      full-time or new-grad title.
// Synthetic data only: every employer, place and URL is invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, load, insertPosting, insertReview, reviewOf, eventsOf, fakeJudge, fakeFetcher, seedApplication, T0, at } from '../../test-utils/funnel-v3.mjs';
import { REVIEW_POLICY, SNAPSHOTS, SUMMER_CHICAGO, PROVENANCE, judgment, page, snapshotTitle, reviewInputs } from '../../test-utils/funnel-v3-fixtures.mjs';
import { verifyQueuedRole, listQueue } from '../../src/commands/queue.mjs';
import { recordEvent } from '../../src/domain/events.mjs';

const overridesModule = () => load('M1', './src/review/overrides.mjs', ['exemptVerdict']);
const decideModule = () => load('M1', './src/review/decide.mjs', ['decide']);
const workerModule = () => load('M1', './src/review/worker.mjs', ['runReview']);
const redecideModule = () => load('M1', './src/review/redecide.mjs', ['redecideReviews']);
const bootstrapModule = () => load('M2', './src/funnel/bootstrap.mjs', ['bootstrapExisting']);
const reopenModule = () => load('M2', './src/review/backlog.mjs', ['reopenVoidedWithdrawals', 'rejudgeReviews']);
const classifyModule = () => load('M3', './src/funnel/classify.mjs', ['classifyRole']);

const BRAND = 'Example Sneaker';
const BRAND_COMPANY = 'Example Sneaker, Inc.';
const OTHER = 'Plain Example Co';
const OVERRIDES = Object.freeze({ locationExempt: { brands: [BRAND] } });
const parse = (value, fallback) => { try { return JSON.parse(value); } catch { return fallback; } };
const why = (verdict) => JSON.stringify({ decision: verdict.decision, code: verdict.code, question: verdict.question ?? null });

// A posting with a year (a graduation date) but no work term: the term cannot be inferred.
const undated = (place) => `Strategy Analyst Intern\nLocation: ${place}\n\nAbout the role\nOur strategy group hires interns to analyse markets, build dashboards in SQL and Python, and present findings to product leaders. The team is collaborative and supportive of growth.\n\nRequired Qualifications\n• Currently pursuing a Bachelor's or Master's degree with expected graduation in December 2027.\n`;
const office = (place, area = 'outside') => ({ place, area, quote: `Location: ${place}` });
const DEGREE = { key: 'degree', status: 'meets', quote: "Currently pursuing a Bachelor's or Master's degree with expected graduation in December 2027.", clause_alternatives: [], fact_ids: ['degree'] };
const FUNCTION = { value: 'strategy', quote: 'Our strategy group hires interns to analyse markets, build dashboards in SQL and Python, and present findings to product leaders.' };
const undatedJudgment = (place, overrides = {}) => judgment({ alternatives: [{ term: null, offices: [office(place)], remote: { scope: 'none', quote: null } }],
  criteria: [DEGREE], function: FUNCTION, ...overrides });
const termText = (place, term) => undated(place).replace('Our strategy group hires interns', `For ${term}, our strategy group hires interns`);
const termJudgment = (place, label, quote) => judgment({ alternatives: [{ term: { label, year: 2027, quote }, offices: [office(place)], remote: { scope: 'none', quote: null } }],
  criteria: [DEGREE], function: { ...FUNCTION, quote: FUNCTION.quote.replace('Our strategy group', 'our strategy group') } });

async function exempt({ text, output, company = BRAND_COMPANY, tier = 'escalation' }) {
  const { decide } = await decideModule();
  const { exemptVerdict } = await overridesModule();
  const args = { snapshotText: text, judgment: output, facts: reviewInputs().facts, policy: REVIEW_POLICY, tier, firstSeen: T0, jobType: 'internship' };
  const before = decide(args);
  return { before, after: exemptVerdict({ ...args, verdict: before, company, overrides: OVERRIDES, aliases: {} }) };
}

// ===================================================================== 1 — exempt brand, no stated term

test('[1a] an exempt brand\'s US office with no stated term becomes a term question naming the exemption, not outside_area', async () => {
  const { before, after } = await exempt({ text: undated('Boston, MA'), output: undatedJudgment('Boston, MA') });
  assert.deepEqual([before.decision, before.code], ['not_eligible', 'outside_area'], `fixture: ${why(before)}`);
  assert.deepEqual([after.decision, after.code], ['unclear', 'term_or_area'], why(after));
  assert.ok(after.flags.includes('location_exempt'), 'the exemption is flagged');
  assert.equal(after.escalate, false, 'the escalation tier does not escalate again');
  assert.match(after.question, /location-exempt/i, 'the question names the exemption');
  assert.match(after.question, /summer 2027/i, 'the question names the exempt window from the policy');
  assert.match(after.question, /Boston, MA/, 'the question names the office');
});

test('[1b-1g] the exemption keeps every other outcome as before', async () => {
  const summerQuote = 'For the summer of 2027, our strategy group hires interns';
  const summer = await exempt({ text: termText('Boston, MA', 'the summer of 2027'), output: termJudgment('Boston, MA', 'summer', summerQuote) });
  assert.deepEqual([summer.after.decision, summer.after.code], ['eligible', null], `1b summer is accepted: ${why(summer.after)}`);
  const fallQuote = 'For fall 2027, our strategy group hires interns';
  const fall = await exempt({ text: termText('Boston, MA', 'fall 2027'), output: termJudgment('Boston, MA', 'fall', fallQuote) });
  assert.deepEqual([fall.after.decision, fall.after.code], ['not_eligible', 'outside_area'], `1c a known off-season term stays out: ${why(fall.after)}`);
  const abroad = await exempt({ text: undated('Reading, United Kingdom'), output: undatedJudgment('Reading, United Kingdom') });
  assert.deepEqual([abroad.after.decision, abroad.after.code], ['not_eligible', 'outside_area'], `1d non-US: ${why(abroad.after)}`);
  const missingText = `${undated('Boston, MA')}• Hands-on experience operating Kubernetes clusters.\n`;
  const missing = await exempt({ text: missingText, output: undatedJudgment('Boston, MA', { criteria: [DEGREE,
    { key: 'requirement', status: 'conflicts', quote: 'Hands-on experience operating Kubernetes clusters.', clause_alternatives: [], fact_ids: ['kubernetes'] }] }) });
  assert.deepEqual([missing.after.decision, missing.after.code], ['not_eligible', 'outside_area'], `1e another open rule: ${why(missing.after)}`);
  const other = await exempt({ text: undated('Boston, MA'), output: undatedJudgment('Boston, MA'), company: OTHER });
  assert.equal(other.after, other.before, '1f a non-exempt company is unchanged');
  const primary = await exempt({ text: undated('Boston, MA'), output: undatedJudgment('Boston, MA'), tier: 'primary' });
  assert.deepEqual([primary.after.decision, primary.after.escalate], ['unclear', true], `1g the primary tier escalates: ${why(primary.after)}`);
});

const urlOf = (id) => `https://job-boards.greenhouse.io/examplesneaker/jobs/${id.replace(/[^0-9a-z]/gi, '')}`;
async function offline(run) {
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => { throw new Error(`network access in a test: ${url}`); };
  try { return await run(); } finally { globalThis.fetch = original; }
}
function exemptQueue(db, id, { company = BRAND_COMPANY } = {}) {
  const text = undated('Boston, MA').replace('Strategy Analyst Intern', `Strategy Analyst Intern ${id}`);
  insertPosting(db, { id, url: urlOf(id), company, title: snapshotTitle(text), firstSeen: T0 });
  insertReview(db, { postingId: id, stage: 'fetch', firstSeen: T0, nextDue: T0 });
  return { pages: { [urlOf(id)]: page(urlOf(id), text) }, output: undatedJudgment('Boston, MA') };
}
async function runWorker(db, { pages, outputs, forced = {}, overrides = OVERRIDES }) {
  const { runReview } = await workerModule();
  const respond = (request) => request.forceDecision === true ? forced[request.postingId] : { output: outputs[request.postingId] };
  const judges = { primary: fakeJudge({ tier: 'primary', answers: respond }), escalation: fakeJudge({ tier: 'escalation', answers: respond }) };
  await offline(() => runReview({ db, runId: `missed-${Math.random()}`, owner: 'worker-a', now: T0, budget: 20, deadlineMs: 600_000, attemptDir: null,
    sleep: async () => {}, fetcher: fakeFetcher(pages), judges, inputs: () => reviewInputs({ overrides }), hooks: {} }));
  return judges;
}

test('[1h] the worker asks the forced model decision with the exemption question; an eligible answer delivers a lead', async () => {
  const db = freshDb();
  const { pages, output } = exemptQueue(db, 'p-undated');
  const judges = await runWorker(db, { pages, outputs: { 'p-undated': output },
    forced: { 'p-undated': { output: { decision: 'eligible', assumption: 'The internship is the summer 2027 program.' } } } });
  const forced = judges.escalation.calls.filter((call) => call.request.forceDecision === true);
  assert.equal(forced.length, 1, 'one forced decision');
  assert.match(forced[0].request.prompt, /location-exempt/i, 'the forced prompt carries the exemption question');
  const row = reviewOf(db, 'p-undated');
  assert.deepEqual([row.state, row.decision, row.hold_owner], ['done', 'eligible', null]);
  const flags = parse(row.flags_json, []);
  assert.ok(flags.includes('location_exempt') && flags.includes('model_decided'), JSON.stringify(flags));
  assert.equal(listQueue(db).length, 1, 'a visible lead');
});

test('[1h] a not_eligible forced answer settles the posting, never a user hold; a non-exempt company stays outside_area', async () => {
  const db = freshDb();
  const a = exemptQueue(db, 'p-undated-no');
  const b = exemptQueue(db, 'p-undated-other', { company: OTHER });
  await runWorker(db, { pages: { ...a.pages, ...b.pages }, outputs: { 'p-undated-no': a.output, 'p-undated-other': b.output },
    forced: { 'p-undated-no': { output: { decision: 'not_eligible', assumption: 'A fall co-op, not summer.' } } } });
  const no = reviewOf(db, 'p-undated-no');
  assert.deepEqual([no.state, no.decision, no.code, no.hold_owner], ['done', 'not_eligible', 'term_or_area', null]);
  const other = reviewOf(db, 'p-undated-other');
  assert.deepEqual([other.state, other.decision, other.code], ['done', 'not_eligible', 'outside_area']);
});

test('[1i] review redecide never turns a settled row into the exemption question (a fresh judgment is needed)', async () => {
  const { redecideReviews } = await redecideModule();
  const db = freshDb();
  const { pages, output } = exemptQueue(db, 'p-undated-replay');
  await runWorker(db, { pages, outputs: { 'p-undated-replay': output }, overrides: { locationExempt: { brands: [] } } });
  assert.deepEqual([reviewOf(db, 'p-undated-replay').decision, reviewOf(db, 'p-undated-replay').code], ['not_eligible', 'outside_area'], 'fixture: before the exemption');
  const none = (tier) => fakeJudge({ tier, answers: () => null });
  await redecideReviews(db, { inputs: reviewInputs({ overrides: OVERRIDES }), judges: { primary: none('primary'), escalation: none('escalation') }, held: true, done: true, now: at(1) });
  const row = reviewOf(db, 'p-undated-replay');
  assert.deepEqual([row.state, row.decision, row.code, row.hold_owner], ['done', 'not_eligible', 'outside_area', null], 'kept, no user question');
});

// ===================================================================== 2 — queue verify actor and reopen

function lead(db, id, { company = 'Example Cards', role = 'Data Analyst Intern' } = {}) {
  const app = seedApplication(db, { company, role, jobUrl: null, now: at(-5) });
  insertPosting(db, { id, url: urlOf(id), company, title: role, applicationId: app.id, firstSeen: at(-5) });
  insertReview(db, { postingId: id, stage: 'deliver', state: 'done', decision: 'eligible', firstSeen: at(-5), nextDue: null });
  return app;
}
const appRow = (db, id) => db.prepare('SELECT * FROM applications WHERE id=?').get(id);

test('[2a/2b] queue verify without --actor is the coordinator\'s skip: review-owned, automated, not a user decline', () => {
  const db = freshDb();
  const app = lead(db, 'p-verify-default');
  verifyQueuedRole(db, { id: app.id, result: 'skip', reason: 'Company cap: 5 per company per 90 days' }, at(0));
  const after = appRow(db, app.id);
  assert.equal(after.status, 'withdrawn');
  assert.equal(after.skip_owner, 'review');
  const review = reviewOf(db, 'p-verify-default');
  assert.deepEqual([review.decision, review.code], ['not_eligible', 'coordinator_skip']);
  assert.equal(parse(review.evidence_json, {}).provenance, 'automated');
  const skip = eventsOf(db, app.id).find((event) => event.type === 'queue_skipped');
  assert.equal(skip.source.actor, 'coordinator');

  const coded = lead(db, 'p-verify-coded', { role: 'Pricing Analyst Intern' });
  verifyQueuedRole(db, { id: coded.id, result: 'skip', reason: 'cap', actor: 'coordinator', code: 'company_cap' }, at(0));
  assert.equal(reviewOf(db, 'p-verify-coded').code, 'company_cap');
});

test('[2c/2d] --actor user still records the user\'s own decision; --code stays out of user skips', () => {
  const db = freshDb();
  const app = lead(db, 'p-verify-user');
  verifyQueuedRole(db, { id: app.id, result: 'skip', reason: 'not for me', actor: 'user' }, at(0));
  assert.equal(appRow(db, app.id).skip_owner, 'user');
  assert.equal(reviewOf(db, 'p-verify-user').code, 'user_declined');
  const other = lead(db, 'p-verify-user-code', { role: 'Other Intern' });
  assert.throws(() => verifyQueuedRole(db, { id: other.id, result: 'skip', reason: 'x', actor: 'user', code: 'company_cap' }), /--code/);
});

test('[2e] bootstrap does not freeze a coordinator skip as a user decline', async () => {
  const { bootstrapExisting } = await bootstrapModule();
  const db = freshDb();
  const app = seedApplication(db, { company: 'Example Cards', role: 'Data Analyst Intern', jobUrl: urlOf('p-boot'), now: at(-5) });
  verifyQueuedRole(db, { id: app.id, result: 'skip', reason: 'Role direction not AI/ML/DS/DA (rule): sales' }, at(0));
  bootstrapExisting(db, { provenance: PROVENANCE, now: at(1) });
  const posting = db.prepare('SELECT id FROM postings WHERE application_id=?').get(app.id);
  const review = reviewOf(db, posting.id);
  assert.notEqual(review.code, 'user_declined');
  assert.notEqual(appRow(db, app.id).skip_owner, 'user');
});

// An application withdrawn under a rule by the old default (actor user), bound to a settled review.
function userRuleSkip(db, id, reason, { role = `Analyst Intern ${id}`, company = 'Example Cards', review = true } = {}) {
  const app = seedApplication(db, { company, role, jobUrl: null, now: at(-5) });
  insertPosting(db, { id, url: urlOf(id), company, title: role, applicationId: app.id, firstSeen: at(-5) });
  if (review) insertReview(db, { postingId: id, stage: 'deliver', state: 'done', decision: 'eligible', firstSeen: at(-5), nextDue: null });
  verifyQueuedRole(db, { id: app.id, result: 'skip', reason }, at(-4));
  // The shape the old default actor wrote: actor user, no explicit mark, skip owned by the user.
  db.prepare("UPDATE application_events SET source_json=json_set(source_json,'$.actor','user') WHERE application_id=? AND event_type='queue_skipped'").run(app.id);
  db.prepare("UPDATE applications SET skip_owner='user' WHERE id=?").run(app.id);
  for (const posting of db.prepare('SELECT id FROM postings WHERE application_id=?').all(app.id)) {
    db.prepare("UPDATE reviews SET code='user_declined' WHERE posting_id=?").run(posting.id);
    db.prepare("INSERT INTO review_log(posting_id,at,stage,kind,payload_json) VALUES (?,?,'deliver','user','{}')").run(posting.id, at(-4));
  }
  return app;
}
const VOIDED = ['company_cap', 'Company cap', 'Role direction not AI/ML/DS/DA'];

test('[2f] queue reopen is a dry run by default and writes nothing', async () => {
  const { reopenVoidedWithdrawals } = await reopenModule();
  const db = freshDb();
  const app = userRuleSkip(db, 'p-dry', 'Role direction not AI/ML/DS/DA (user rule): sales');
  const before = eventsOf(db, app.id).length;
  const report = reopenVoidedWithdrawals(db, { reasons: VOIDED, provenance: PROVENANCE, now: at(0) });
  assert.equal(report.dryRun, true);
  assert.equal(report.selected, 1, JSON.stringify(report));
  assert.equal(report.reopened, 0);
  assert.equal(eventsOf(db, app.id).length, before);
  assert.equal(appRow(db, app.id).skip_owner, 'user');
});

test('[2g/2h/2k] queue reopen --apply hands voided-rule withdrawals to review; an eligible verdict restores the lead', async () => {
  const { reopenVoidedWithdrawals } = await reopenModule();
  const db = freshDb();
  const direction = userRuleSkip(db, 'p-direction', 'Role direction not AI/ML/DS/DA (user rule): strategy');
  const cap = userRuleSkip(db, 'p-cap', 'Company cap (5 per company per 90 days): Example Cards already has 5');
  const noReview = userRuleSkip(db, 'p-noreview', 'Company cap: user rule max 5', { review: false });
  const report = reopenVoidedWithdrawals(db, { reasons: VOIDED, provenance: PROVENANCE, now: at(0), apply: true });
  assert.equal(report.reopened, 3, JSON.stringify(report));
  for (const [app, id] of [[direction, 'p-direction'], [cap, 'p-cap'], [noReview, 'p-noreview']]) {
    const row = appRow(db, app.id);
    assert.deepEqual([row.status, row.skip_owner], ['withdrawn', 'review'], id);
    const last = eventsOf(db, app.id).filter((event) => event.statusAfter).at(-1);
    assert.equal(last.type, 'rule_voided');
    assert.equal(last.source.actor, 'review-worker');
    const review = reviewOf(db, id);
    assert.deepEqual([review.state, review.stage], ['due', 'fetch'], id);
    assert.equal(parse(review.evidence_json, {}).reopenAuthorization?.authorization, 'rejudge', id);
  }
  // The next review run judges it; an eligible verdict restores the lead.
  const { runReview } = await workerModule();
  const text = SNAPSHOTS.eligible;
  const pages = { [urlOf('p-direction')]: page(urlOf('p-direction'), text) };
  const respond = (request) => request.postingId === 'p-direction' ? { output: judgment() } : null;
  await offline(() => runReview({ db, runId: 'reopen-run', owner: 'worker-a', now: at(1), budget: 20, deadlineMs: 600_000, attemptDir: null,
    sleep: async () => {}, fetcher: fakeFetcher(pages), judges: { primary: fakeJudge({ tier: 'primary', answers: respond }), escalation: fakeJudge({ tier: 'escalation', answers: respond }) },
    inputs: () => reviewInputs(), hooks: {} }));
  assert.equal(appRow(db, direction.id).status, 'lead', 'restored');
  assert.equal(reviewOf(db, 'p-direction').decision, 'eligible');
});

test('[2i/2j] queue reopen leaves personal user decisions, later user actions and submitted applications alone', async () => {
  const { reopenVoidedWithdrawals } = await reopenModule();
  const db = freshDb();
  const personalDecision = userRuleSkip(db, 'p-personal', 'User decision: enough Example Corp applications, apply to others');
  const marked = userRuleSkip(db, 'p-marked', 'Company cap USER declined this one too', { role: 'Marked Intern' });
  const later = userRuleSkip(db, 'p-later', 'Company cap: Example Cards already has 5', { role: 'Later Intern' });
  recordEvent(db, { id: 'later-note', applicationId: later.id, type: 'user_note', observedAt: at(-1), recordedAt: at(-1), title: 'note', note: 'keep it closed', source: { actor: 'user', kind: 'manual' } });
  const applied = userRuleSkip(db, 'p-applied', 'Company cap: Example Cards already has 5', { role: 'Applied Intern' });
  db.prepare('UPDATE applications SET applied_at=? WHERE id=?').run(at(-2), applied.id);
  const viaApply = seedApplication(db, { company: 'Example Cards', role: 'Apply Session Intern', jobUrl: null, now: at(-5) });
  insertPosting(db, { id: 'p-apply', url: urlOf('p-apply'), company: 'Example Cards', title: 'Apply Session Intern', applicationId: viaApply.id, firstSeen: at(-5) });
  verifyQueuedRole(db, { id: viaApply.id, result: 'skip', reason: 'Company cap: enough applications for this company', actor: 'apply' }, at(-4));
  const manual = seedApplication(db, { company: 'Example Cards', role: 'Manual Intern', jobUrl: null, now: at(-5) });
  insertPosting(db, { id: 'p-manual', url: urlOf('p-manual'), company: 'Example Cards', title: 'Manual Intern', applicationId: manual.id, firstSeen: at(-5) });
  recordEvent(db, { id: 'manual-withdraw', applicationId: manual.id, type: 'manual_update', observedAt: at(-4), recordedAt: at(-4), title: 'withdrawn', note: 'Company cap: my own call',
    source: { kind: 'manual' }, statusAfter: 'withdrawn' });
  db.prepare("UPDATE applications SET skip_reason='Company cap: my own call', skip_owner='user' WHERE id=?").run(manual.id);
  const explicit = seedApplication(db, { company: 'Example Cards', role: 'Explicit User Intern', jobUrl: null, now: at(-5) });
  insertPosting(db, { id: 'p-explicit', url: urlOf('p-explicit'), company: 'Example Cards', title: 'Explicit User Intern', applicationId: explicit.id, firstSeen: at(-5) });
  verifyQueuedRole(db, { id: explicit.id, result: 'skip', reason: 'Company cap: I personally want no more here', actor: 'user' }, at(-4));
  const report = reopenVoidedWithdrawals(db, { reasons: ['Company cap', 'Role direction not AI/ML/DS/DA'], provenance: { ...PROVENANCE, userDeclineMarkers: ['USER declined', 'Company cap USER'] }, now: at(0), apply: true });
  assert.equal(report.reopened, 0, JSON.stringify(report));
  assert.equal(report.skipped.user_withdrawal, 3, JSON.stringify(report));
  for (const app of [personalDecision, marked, later, applied, viaApply, manual, explicit]) assert.equal(appRow(db, app.id).skip_owner, 'user', app.role);
  assert.equal(reviewOf(db, 'p-personal').state, 'done');
});

// ===================================================================== 3 — student signal

const signal = async (title, extra = {}) => {
  const { classifyRole } = await classifyModule();
  const result = classifyRole({ source: 'greenhouse', company: 'Example Co', title, locations: ['Chicago, IL'], completeness: { locations: 'complete' }, ...extra },
    { policy: {}, profile: { search: { jobType: 'internship', countries: ['US'], season: 'Summer 2027' } } });
  return result.code !== 'no_student_signal';
};

test('[3a-3d] "Graduate Associate", "Trainee" and a season-and-year in the title are student signals', async () => {
  for (const title of ['Graduate Associate, Data Analytics', 'Analytics Trainee', 'Business Analyst - Spring 2027', 'Data Analyst (Summer 2027)', 'Fall 2027 Strategy Analyst']) {
    assert.equal(await signal(title), true, title);
  }
});

test('[3e-3i] full-time, new-grad, graduation-year and senior titles get no student signal from these words', async () => {
  for (const title of ['Graduate Associate - Full Time', 'New Grad Trainee, Data', 'Data Analyst, Full-Time, Summer 2027 start', 'Fall 2027 Strategy Analyst, Full Time',
    'Senior Data Analyst', 'Entry Level Trainee Analyst', 'Data Analyst, New Graduate 2027']) {
    assert.equal(await signal(title), false, title);
  }
});

test('[2l] after a reopen the old user log no longer owns the posting; a user log written later does', async () => {
  const { reopenVoidedWithdrawals } = await reopenModule();
  const ownership = await load('M2', './src/review/ownership.mjs', ['userDecided', 'userLoggedPostings', 'reviewOwnershipJoins', 'userDecisionSql']);
  const db = freshDb();
  userRuleSkip(db, 'p-own', 'Company cap: Example Cards already has 5');
  const decided = () => db.prepare(`SELECT ${ownership.userDecisionSql} d FROM reviews r JOIN postings p ON p.id=r.posting_id ${ownership.reviewOwnershipJoins} WHERE r.posting_id='p-own'`).get().d;
  assert.equal(decided(), 1, 'fixture: user-decided before');
  reopenVoidedWithdrawals(db, { reasons: VOIDED, provenance: PROVENANCE, now: at(0), apply: true });
  assert.equal(decided(), 0, 'SQL: review work after the reopen');
  assert.equal(Boolean(ownership.userDecided(db, reviewOf(db, 'p-own'))), false, 'function: review work after the reopen');
  assert.equal(ownership.userLoggedPostings(db).has('p-own'), false);
  db.prepare("INSERT INTO review_log(posting_id,at,stage,kind,payload_json) VALUES ('p-own',?,'deliver','user','{}')").run(at(1));
  assert.equal(decided(), 1, 'a later user log is a user decision again');
  assert.equal(Boolean(ownership.userDecided(db, reviewOf(db, 'p-own'))), true);
  assert.equal(ownership.userLoggedPostings(db).has('p-own'), true);
});

test('[4] review rejudge --exempt-term selects only exempt brands\' outside_area rows with a US office and no term', async () => {
  const { rejudgeReviews } = await reopenModule();
  const { exemptTermRejection } = await load('M4', './src/review/overrides.mjs', ['exemptTermRejection']);
  const db = freshDb();
  const evidence = (term, place) => JSON.stringify({ evidence: [{ confirmed: true, code: 'outside_area', term, offices: [office(place)], remote: { scope: null, quote: null } }] });
  const add = (id, company, term, place) => {
    insertPosting(db, { id, url: urlOf(id), company, title: `Analyst Intern ${id}` });
    insertReview(db, { postingId: id, stage: 'deliver', state: 'done', decision: 'not_eligible', code: 'outside_area', nextDue: null });
    db.prepare('UPDATE reviews SET evidence_json=? WHERE posting_id=?').run(evidence(term, place), id);
  };
  add('p-x-undated', BRAND_COMPANY, null, 'Boston, MA');
  add('p-x-summer', BRAND_COMPANY, { label: 'fall', year: 2027, quote: 'fall 2027' }, 'Boston, MA');
  add('p-x-abroad', BRAND_COMPANY, null, 'Reading, United Kingdom');
  add('p-x-other', OTHER, null, 'Boston, MA');
  const filter = (row) => exemptTermRejection(row, { overrides: OVERRIDES, aliases: {} });
  const dry = rejudgeReviews(db, { codes: ['outside_area'], now: at(0), filter });
  assert.equal(dry.selected, 1, JSON.stringify(dry));
  assert.equal(dry.skipped.not_selected_by_filter, 3, JSON.stringify(dry));
  const applied = rejudgeReviews(db, { codes: ['outside_area'], now: at(0), filter, apply: true });
  assert.equal(applied.requeued, 1);
  assert.equal(reviewOf(db, 'p-x-undated').state, 'due');
  for (const id of ['p-x-summer', 'p-x-abroad', 'p-x-other']) assert.equal(reviewOf(db, id).state, 'done', id);
});

test('[3] the scan rules revision is bumped so known listings are classified again under the new signal', async () => {
  const { SCAN_RULES_REVISION } = await load('M3', './src/funnel/seen.mjs', ['SCAN_RULES_REVISION']);
  assert.ok(SCAN_RULES_REVISION >= 2, `revision ${SCAN_RULES_REVISION}`);
});
