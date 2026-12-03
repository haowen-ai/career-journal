// Duplicate regressions: three leads could reach the queue although the user had already
// submitted the same role; each was only flagged suspected_duplicate:<applied id>, and the flag does not keep a lead
// out of the queue. Shapes (names, hosts and ids synthetic; URL/API shapes realistic):
//   E1 Eightfold careers site: the applied row has only the employer's job id (external_id, no job_url). New links
//      are /careers/job/<pid> with and without ?domain=; the pid is not the job id, which only the Eightfold apply API
//      gives (display_job_id / ats_job_id).
//   E2 SmartRecruiters: one requisition (refNumber, jobId) posted once per office as separate postings. The applied
//      posting and the later re-listing share refNumber and jobId but not the posting id.
//   E3 Workday: one program re-posted under a new requisition id each time, same title; nothing but the title links it.
// Contract:
//   (a) canonical URLs ignore the Eightfold `domain` tenant parameter;
//   (b) employer requisition ids from the fetcher (fetch result `employerIds`) become company_req aliases, and a stored
//       company_req of a submitted application's posting is a confirmed submission key, also for an applied row with no
//       job_url: such a lead is never delivered (already_submitted);
//   (c) with a duplicateCheck block, an eligible posting whose company and normalised title equal a submitted
//       application's is held for the user (code same_title_submitted, lead hidden, never withdrawn); the user's
//       resolve releases it for good. A different year in both titles is a different programme.
//   `queue rescreen --only dedup --apply` holds such a lead already in the queue the same way.
import test from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, load, insertPosting, insertReview, reviewOf, eventsOf, applicationsCount, fakeJudge, fakeFetcher, T0, at } from '../../test-utils/funnel-v3.mjs';
import { record, page, snapshotTitle, reviewInputs, SNAPSHOTS, JUDGMENTS, REVIEW_POLICY, SCREENING_POLICY, PROFILE, PROVENANCE } from '../../test-utils/funnel-v3-fixtures.mjs';
import { listQueue, rescreenLeads } from '../../src/commands/queue.mjs';
import { withOverrides, emptyOverrides } from '../../src/review/overrides.mjs';
import { canonicalUrl as funnelCanonicalUrl, resolvePosting, aliasesFor } from '../../src/funnel/identity.mjs';
import { canonicalUrl as scanCanonicalUrl } from '../../src/scan/dedupe.mjs';
import { builtinFetcher } from '../../src/review/fetch.mjs';

const delivery = async () => ({
  ...(await load('L2', './src/review/deliver.mjs', ['deliver'])),
  ...(await load('L2', './src/review/lease.mjs', ['claimItem'])),
});
const DUPLICATE_CHECK = Object.freeze({
  jobIdUrlFormats: [{ host: 'careers.examplechips.com', path: '^/careers/job$', param: 'pid', id: '^\\d{6,}$' }],
  flagTitleNoiseWords: ['intern', 'internship', 'coop', 'co-op', 'summer', 'fall', 'winter', 'spring', 'autumn', 'program', 'programme'],
  flagSimilarity: 0.6,
  leadFlagSimilarity: 1,
});
const dupPolicy = (duplicateCheck = DUPLICATE_CHECK) => withOverrides(SCREENING_POLICY, { ...emptyOverrides(), ...(duplicateCheck ? { duplicateCheck } : {}) });
const ELIGIBLE = { decision: 'eligible', code: null, fit: { level: 'high', note: 'match' }, deadline: { kind: 'none' }, location: { offices: [], remote: { scope: 'us', quote: 'Remote' }, display: 'Remote (us)' } };
const queued = (db) => listQueue(db).map((row) => row.id);
const appliedState = (db, id) => JSON.stringify({ row: db.prepare('SELECT * FROM applications WHERE id = ?').get(id), events: eventsOf(db, id) });
const appOf = (db, postingId) => db.prepare('SELECT application_id FROM postings WHERE id = ?').get(postingId)?.application_id ?? null;
function submitted(db, { id, company, role, url = null, externalId = null }) {
  db.prepare("INSERT INTO applications (id, company, role, external_id, job_url, status, applied_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'applied', ?, ?, ?)")
    .run(id, company, role, externalId, url, at(-30), at(-30), at(-30));
}
async function deliverWith(db, postingId, policy, { verdict = ELIGIBLE, now = T0, explicit = false } = {}) {
  const { deliver, claimItem } = await delivery();
  const fence = claimItem(db, postingId, { owner: 'worker-a', now });
  return deliver(db, { postingId, verdict, fence, now, policy, explicit });
}

// ===================================================================== (a) canonical URL

test('[A] the Eightfold domain parameter is not part of a job link: both canonical URLs drop it and the two links are one posting (dedupe E1a)', () => {
  const bare = 'https://careers.examplechips.com/careers/job/991540590242';
  const tenant = `${bare}?domain=examplechips.com`;
  assert.equal(funnelCanonicalUrl(tenant), funnelCanonicalUrl(bare));
  assert.equal(scanCanonicalUrl(tenant), scanCanonicalUrl(bare));
  assert.equal(funnelCanonicalUrl('https://careers.examplechips.com/careers/job?domain=examplechips.com&pid=991540590242'), 'careers.examplechips.com/careers/job?pid=991540590242', 'other parameters stay');
  const db = freshDb();
  const first = resolvePosting(db, record({ source: 'careerops', sourceId: 'cj-1', partition: 'careerops:chips', company: 'Example Chips', title: 'ML Engineering Internship - Summer 2027', url: tenant }), { now: T0 });
  const second = resolvePosting(db, record({ source: 'simplify', sourceId: 's-1', partition: 'simplify:list', company: 'Example Chips', title: 'ML Engineering Internship - Summer 2027', url: bare }), { now: T0 });
  assert.equal(second.postingId, first.postingId, 'one posting for the link with and without ?domain=');
});

// ===================================================================== (b) employer requisition ids

test('[A] employer ids from the fetcher become company_req aliases (dedupe E1b/E2b)', () => {
  const aliases = aliasesFor({ company: 'Example Consulting', url: 'https://jobs.smartrecruiters.com/ExampleConsulting2/599000718512156-consulting-services-intern',
    employerIds: ['J70719856', '0e5b7c2a-1111-4222-8333-444455556666'] }).map((item) => item.alias);
  assert.ok(aliases.includes('company_req:exampleconsulting:J70719856'), aliases.join(' '));
  assert.ok(aliases.includes('company_req:exampleconsulting:0e5b7c2a-1111-4222-8333-444455556666'), aliases.join(' '));
  assert.ok(aliases.includes('company_req:exampleconsulting:599000718512156'), 'the posting id stays');
});

async function workerRun(db, pages, { now = T0 } = {}) {
  const { runReview } = await load('B6', './src/review/worker.mjs', ['runReview']);
  const answer = () => ({ output: JUDGMENTS.eligible });
  const judges = { primary: fakeJudge({ tier: 'primary', answers: answer }), escalation: fakeJudge({ tier: 'escalation', answers: answer }) };
  return runReview({ db, runId: 'review-1130', owner: 'worker-a', now, budget: 40, deadlineMs: 600_000, attemptDir: null, sleep: async () => {},
    fetcher: fakeFetcher(pages), judges, inputs: () => reviewInputs({ policy: REVIEW_POLICY }), hooks: {} });
}
const officialPage = (url, title, extra) => page(url, SNAPSHOTS.eligible.replace(snapshotTitle(SNAPSHOTS.eligible), title), { title, ...extra });

test('[B] an Eightfold link whose fetched job id equals the employer id of an applied row with no job_url is never delivered (dedupe E1b)', async () => {
  const { bootstrapExisting } = await load('L1', './src/funnel/bootstrap.mjs', ['bootstrapExisting']);
  const { ingestBatch } = await load('L1', './src/funnel/ingest.mjs', ['ingestBatch']);
  const title = 'Machine Learning & AI Engineering Internship - Summer 2027';
  const run = async (employerIds) => {
    const db = freshDb();
    submitted(db, { id: 'applied-chips', company: 'Example Chips', role: title, externalId: '8062591' });
    bootstrapExisting(db, { provenance: PROVENANCE, now: T0 });
    const before = appliedState(db, 'applied-chips');
    const url = 'https://careers.examplechips.com/careers/job/991540590242';
    ingestBatch(db, { runId: 'run-e1', source: 'careerops', partition: 'careerops:chips', now: T0, policy: SCREENING_POLICY, profile: PROFILE,
      records: [record({ source: 'careerops', sourceId: url, partition: 'careerops:chips', company: 'Example Chips', title, url })] });
    await workerRun(db, { [url]: officialPage(url, title, employerIds ? { employerIds } : {}) });
    return { db, before };
  };
  const { db, before } = await run(['8062591']);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM applications WHERE status = 'lead'").get().n, 0, `no lead: ${JSON.stringify(db.prepare('SELECT id,status,skip_reason FROM applications').all())}`);
  assert.equal(appliedState(db, 'applied-chips'), before, 'the submitted application is untouched');
  const control = await run(['8062666']);
  assert.equal(control.db.prepare("SELECT COUNT(*) n FROM applications WHERE status = 'lead'").get().n, 1, 'another employer job id is delivered');
});

test('[L2] a SmartRecruiters re-listing that shares the applied posting\'s refNumber is already_submitted; another refNumber is delivered (dedupe E2b)', async () => {
  const setup = (refNumber) => {
    const db = freshDb();
    const appliedUrl = 'https://jobs.smartrecruiters.com/ExampleConsulting2/599000717286813-consulting-services-intern';
    submitted(db, { id: 'applied-sr', company: 'Example Consulting', role: 'Consulting Services Intern', url: appliedUrl });
    insertPosting(db, { id: 'p-sr-applied', company: 'Example Consulting', title: 'Consulting Services Intern', url: appliedUrl, applicationId: 'applied-sr',
      aliases: [['company_req:exampleconsulting:599000717286813', 'company_req'], ['company_req:exampleconsulting:J70719856', 'company_req']] });
    const url = 'https://jobs.smartrecruiters.com/ExampleConsulting2/599000718512156-consulting-services-intern';
    insertPosting(db, { id: 'p-sr-new', company: 'Example Consulting', title: 'Consulting Services Intern', url,
      aliases: [['company_req:exampleconsulting:599000718512156', 'company_req']] });
    insertReview(db, { postingId: 'p-sr-new', stage: 'deliver' });
    // The fetch of the re-listing read its refNumber; the alias itself belongs to the applied posting, so only the
    // snapshot carries it for the new posting.
    db.prepare("INSERT INTO snapshots (id, posting_id, content_hash, fetched_at, final_url, http_status, method, identity_ok, fields_json, sections_json, text) VALUES ('s-sr-new', 'p-sr-new', 'h', ?, ?, 200, 'ats_api', 1, ?, '[]', 'Requirements: enrolled.')")
      .run(T0, url, JSON.stringify({ title: 'Consulting Services Intern', requisitionId: '599000718512156', employerIds: [refNumber, 'f81a8b06-0000-4000-8000-000000000000'] }));
    return db;
  };
  const db = setup('J70719856');
  const count = applicationsCount(db);
  await deliverWith(db, 'p-sr-new', SCREENING_POLICY);
  assert.deepEqual([reviewOf(db, 'p-sr-new').decision, reviewOf(db, 'p-sr-new').code], ['not_eligible', 'already_submitted']);
  assert.equal(applicationsCount(db), count, 'no lead is created');
  assert.ok(reviewOf(db, 'p-sr-new').evidence_json.includes('applied-sr'), 'the evidence names the applied application');
  const other = setup('J70666666');
  const result = await deliverWith(other, 'p-sr-new', SCREENING_POLICY);
  assert.equal(result.action, 'created', `another requisition is a new lead (${reviewOf(other, 'p-sr-new').code})`);
});

test('[B] the built-in fetcher reads SmartRecruiters refNumber/jobId and the Eightfold display job id as employerIds (dedupe E1b/E2b)', async () => {
  const sr = 'https://jobs.smartrecruiters.com/ExampleConsulting2/599000718512156-consulting-services-intern';
  const ef = 'https://careers.examplechips.com/careers/job/991540590242?domain=examplechips.com';
  const asked = [];
  const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  const fetchImpl = async (target) => {
    const url = String(target); asked.push(url);
    if (url === 'https://api.smartrecruiters.com/v1/companies/ExampleConsulting2/postings/599000718512156') {
      return json({ id: '599000718512156', name: 'Consulting Services Intern', refNumber: 'J70719856', jobId: '0e5b7c2a-1111-4222-8333-444455556666',
        company: { name: 'Example Consulting' }, location: { city: 'Chicago', region: 'IL' }, typeOfEmployment: { label: 'Intern' },
        jobAd: { sections: { jobDescription: { text: '<p>Support advisory teams.</p>' }, qualifications: { text: '<p>Requirements: enrolled in a degree program.</p>' } } } });
    }
    if (url === 'https://careers.examplechips.com/api/apply/v2/jobs/991540590242?domain=examplechips.com') return json({ id: 991540590242, display_job_id: '8062591', ats_job_id: '8062591' });
    if (url === ef) return new Response('<html><script type="application/ld+json">{"@type":"JobPosting","title":"ML Internship","description":"Requirements: a degree."}</script></html>', { status: 200 });
    return new Response('not found', { status: 404 });
  };
  const fetcher = builtinFetcher({ fetchImpl, timeoutMs: 5000 });
  const one = await fetcher.fetch({ postingId: 'p-1', url: sr, known: { company: 'Example Consulting', title: 'Consulting Services Intern' } });
  assert.equal(one.ok, true);
  assert.deepEqual(one.employerIds, ['J70719856', '0e5b7c2a-1111-4222-8333-444455556666']);
  assert.equal(one.requisitionId, '599000718512156');
  assert.match(one.text, /enrolled in a degree program/);
  const two = await fetcher.fetch({ postingId: 'p-2', url: ef, known: { company: 'Example Chips', title: 'ML Internship' } });
  assert.equal(two.ok, true);
  assert.deepEqual(two.employerIds, ['8062591']);
  assert.equal(two.title, 'ML Internship');
});

// ===================================================================== (c) same title as a submitted application

const EOS = 'Graduate Intern – Research Operations & Strategy (ROS) (Summer 2027)';
const wd = (slug, id) => `https://examplebio.wd1.myworkdayjobs.com/Careers/job/United-States---Remote/${slug}_${id}`;
function eosDb({ appliedRole = EOS, leadTitle = 'Graduate Intern – Research Operations & Strategy (ROS)(summer 2027)' } = {}) {
  const db = freshDb();
  for (const [index, id] of ['R-426326', 'R-426865', 'R-426259'].entries()) {
    submitted(db, { id: `applied-eos-${index}`, company: 'Example Bio', role: appliedRole, url: wd('Graduate-Intern---ROS', id) });
  }
  insertPosting(db, { id: 'p-eos-new', company: 'Example Bio', title: leadTitle, url: wd('Graduate-Intern---ROS--summer-2027-', 'R-410073'),
    aliases: [['req:workday:examplebio:R-410073', 'req'], ['company_req:examplebio:R-410073', 'company_req']] });
  insertReview(db, { postingId: 'p-eos-new', stage: 'deliver' });
  return db;
}

test('[L2] a re-post under a new requisition with the same title as a submitted application is held for the user, not queued and not withdrawn (dedupe E3c)', async () => {
  const policy = dupPolicy();
  const db = eosDb();
  const before = appliedState(db, 'applied-eos-0');
  const result = await deliverWith(db, 'p-eos-new', policy);
  const review = reviewOf(db, 'p-eos-new');
  assert.deepEqual([review.state, review.decision, review.code, review.hold_owner], ['held', 'unclear', 'same_title_submitted', 'user'], JSON.stringify(result));
  const lead = appOf(db, 'p-eos-new');
  assert.ok(lead, 'the lead exists so the user can resolve it');
  const app = db.prepare('SELECT status, skip_reason, skip_owner FROM applications WHERE id = ?').get(lead);
  assert.equal(app.status, 'lead', 'held, never withdrawn');
  assert.match(app.skip_reason, /^待核: same_title_submitted/);
  assert.ok(!queued(db).includes(lead), 'not in the queue');
  assert.match(review.evidence_json, /applied-eos-0/, 'the evidence names the submitted applications');
  assert.equal(appliedState(db, 'applied-eos-0'), before, 'the submitted application is untouched');
  // A later eligible verdict (rejudge, redecide) does not release it.
  db.prepare("UPDATE reviews SET state='due' WHERE posting_id='p-eos-new'").run();
  await deliverWith(db, 'p-eos-new', policy, { now: at(1) });
  assert.equal(reviewOf(db, 'p-eos-new').code, 'same_title_submitted');
  assert.ok(!queued(db).includes(lead));
  // The user's resolve releases it, and the release holds on the next delivery.
  db.prepare("UPDATE reviews SET state='due' WHERE posting_id='p-eos-new'").run();
  await deliverWith(db, 'p-eos-new', policy, { now: at(2), explicit: true });
  assert.ok(queued(db).includes(lead), 'released by the user');
  db.prepare("UPDATE reviews SET state='due' WHERE posting_id='p-eos-new'").run();
  await deliverWith(db, 'p-eos-new', policy, { now: at(3) });
  assert.ok(queued(db).includes(lead), 'decide once: the user\'s release stands');
});

test('[L2] the same-title hold needs a duplicateCheck block, a submitted application and the same normalised title; a different year is another programme (dedupe E3c-neg)', async () => {
  const visible = async (db, policy) => { await deliverWith(db, 'p-eos-new', policy); const lead = appOf(db, 'p-eos-new'); return Boolean(lead && queued(db).includes(lead)); };
  assert.equal(await visible(eosDb(), dupPolicy(null)), true, 'no duplicateCheck block: unchanged');
  assert.equal(await visible(eosDb({ appliedRole: EOS.replace('2027', '2026') }), dupPolicy()), true, 'Summer 2026 vs Summer 2027');
  assert.equal(await visible(eosDb({ appliedRole: 'Graduate Intern – R&D Data Sciences (Summer 2027)' }), dupPolicy()), true, 'another title');
  const lead = eosDb();
  lead.prepare("UPDATE applications SET status = 'lead', applied_at = NULL").run();
  assert.equal(await visible(lead, dupPolicy()), true, 'the other rows are only leads');
});

test('[B] queue rescreen --only dedup holds a queued lead with the same title as a submitted application; dry run writes nothing (dedupe E3c rescreen)', async () => {
  const policy = dupPolicy();
  const db = eosDb();
  await deliverWith(db, 'p-eos-new', dupPolicy(null)); // delivered before the fix: a visible lead
  const lead = appOf(db, 'p-eos-new');
  assert.ok(queued(db).includes(lead), 'fixture: visible');
  const snapshot = () => JSON.stringify([db.prepare('SELECT * FROM applications ORDER BY id').all(), db.prepare('SELECT * FROM reviews').all()]);
  const before = snapshot();
  const dry = rescreenLeads(db, { policy, now: at(1), only: 'dedup' });
  assert.equal(snapshot(), before, 'a dry run writes nothing');
  assert.deepEqual(dry.results.filter((item) => item.code === 'same_title_submitted').map((item) => [item.applicationId, item.action]), [[lead, 'would_hold']]);
  assert.equal(dry.held, 1);
  const done = rescreenLeads(db, { policy, now: at(1), only: 'dedup', apply: true });
  assert.ok(done.results.some((item) => item.applicationId === lead && item.action === 'held'), JSON.stringify(done.results));
  assert.ok(!queued(db).includes(lead), 'out of the queue');
  assert.equal(db.prepare('SELECT status FROM applications WHERE id = ?').get(lead).status, 'lead', 'held, not withdrawn');
  assert.deepEqual([reviewOf(db, 'p-eos-new').state, reviewOf(db, 'p-eos-new').code, reviewOf(db, 'p-eos-new').hold_owner], ['held', 'same_title_submitted', 'user']);
  assert.equal(reviewOf(db, 'p-eos-new').lease_owner, null);
});
