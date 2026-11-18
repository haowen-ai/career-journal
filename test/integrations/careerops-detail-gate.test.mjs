// Plan 2026-11-18 item 7: a Workday placeholder row ("3 Locations") costs one detail request. The bridge spends it only on
// rows the classifier could keep. The gate only saves that request: every row is still delivered, and what ingest writes
// must not change. Synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase, migrate } from '../../src/storage/database.mjs';
import { collectCareerOpsRaw, readIncrementalInput } from '../../src/integrations/careerops-scan-bridge.mjs';
import { createDetailGate, detailScreenInput } from '../../src/integrations/careerops-detail-gate.mjs';
import { classifyRole, engagementRules } from '../../src/funnel/classify.mjs';
import { directionRules } from '../../src/review/direction.mjs';
import { createIngestContext, ingestBatch } from '../../src/funnel/ingest.mjs';
import { parseCareerOpsRoles } from '../../src/scan/sources/careerops.mjs';
import { scanRulesHash } from '../../src/funnel/seen.mjs';

const profile = { search: { jobType: 'internship', countries: ['US'], season: 'Summer 2027' } };
const policy = {
  engagement: engagementRules(['\\bcontractor\\b', '\\bpart[- ]time\\b', '\\bfixed[- ]term\\b']),
  direction: directionRules({ allow: ['\\bdata\\b'], block: ['\\bwarehouse\\b'], requireAllow: ['\\bsoftware\\b'], neutral: 'deny', anyFunctionCompanies: ['Brand Co'] }),
  companyAliases: { 'brand company': 'Brand Co' },
};
const url = (id) => `https://acme.wd5.myworkdayjobs.com/en-US/careers/job/USA/Role_R${id}`;
const row = (id, title, extra = {}) => ({ id: url(id), title, company: 'Acme', url: url(id), location: '3 Locations', partition: 'workday:Acme', ...extra });

function home(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cj-detail-gate-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function database(file) { const db = openDatabase(file); migrate(db); return db; }
function gateFor(t, db, file, { screenPolicy = policy, screenProfile = profile } = {}) {
  const input = JSON.parse(JSON.stringify(detailScreenInput(screenPolicy, screenProfile)));
  const gate = createDetailGate({ screen: input, database: file });
  t.after(() => gate.close());
  return gate;
}

test('the gate asks for the detail of every row the classifier could keep, and only then', (t) => {
  const file = path.join(home(t), 'j.db');
  const db = database(file); t.after(() => db.close());
  const gate = gateFor(t, db, file);
  const wanted = (job) => gate.wanted(job);
  for (const title of ['Data Intern', 'Finance Co-op', 'Operations Trainee', 'Graduate Associate, Risk', 'Analyst, Summer 2027',
    'Data Analyst (Contractor)', 'Data Analyst, Part-Time', 'Data Analyst - Fixed Term']) assert.equal(wanted(row(2, title)), true, title);
  assert.equal(wanted(row(1, 'Plant Manager (Contractor)', { company: 'Brand Co' })), true, 'brand exception: every function is wanted there');
  assert.equal(wanted(row(1, 'Plant Manager (Contractor)')), false, 'the same title elsewhere is out of direction');
  assert.equal(wanted(row(3, 'Plant Manager')), false);
  assert.equal(wanted(row(4, 'Warehouse Associate (Contractor)')), false);
  assert.equal(wanted(row(5, 'Trainee Manager, Full-Time')), false, 'a full-time title gets no signal from "Trainee"');
});

test('a signal outside the title keeps the detail request', (t) => {
  const file = path.join(home(t), 'j.db');
  const db = database(file); t.after(() => db.close());
  const gate = gateFor(t, db, file);
  assert.equal(gate.wanted(row(1, 'Analyst', { description: 'Join our summer internships program.' })), true);
  assert.equal(gate.wanted(row(2, 'Analyst', { categories: ['Internship'] })), true);
  assert.equal(gate.wanted(row(3, 'Analyst', { terms: ['Summer 2027'] })), true);
  assert.equal(gate.wanted(row(4, 'Analyst', { employmentType: 'Internship' })), true);
  assert.equal(gate.wanted(row(5, 'Analyst', { categories: ['Finance'], description: 'A role in finance.' })), false);
});

test('the gate agrees with classifyRole on every sample row', (t) => {
  const file = path.join(home(t), 'j.db');
  const db = database(file); t.after(() => db.close());
  const gate = gateFor(t, db, file);
  const titles = ['Data Intern', 'Plant Manager', 'Graduate Associate', 'Trainee', 'New Grad Trainee', 'Data Analyst (Contractor)', 'Warehouse Lead (Contractor)',
    'Spring 2027 Analyst', 'Entry Level Analyst, Fall 2027', 'Part-Time Data Clerk', 'Part-Time Cashier', 'Residency Coordinator', 'Apprentice Electrician'];
  titles.forEach((title, index) => {
    const job = row(100 + index, title);
    const [record] = parseCareerOpsRoles({ roles: [job] });
    const outcome = classifyRole({ ...record, locations: [] }, { policy, profile });
    assert.equal(gate.wanted(job), outcome.code !== 'no_student_signal', title);
  });
});

test('outside a student search, or with an unusable database, every row keeps its detail request', (t) => {
  const dir = home(t);
  const file = path.join(dir, 'j.db');
  const db = database(file); t.after(() => db.close());
  assert.equal(detailScreenInput(policy, { search: { jobType: 'full-time' } }), null);
  const missing = createDetailGate({ screen: JSON.parse(JSON.stringify(detailScreenInput(policy, profile))), database: path.join(dir, 'missing.db') });
  assert.equal(missing.wanted(row(1, 'Plant Manager')), true);
  missing.close();
});

test('the bridge gives the decision to Workday only, delivers every row, and an older provider that passes no row skips nothing', async () => {
  const asked = [];
  const providers = {
    workday: { id: 'workday', fetch: async (entry, ctx) => {
      asked.push(['workday', ctx.titleWanted('Plant Manager'), ctx.titleWanted('Plant Manager', row(1, 'Plant Manager')), ctx.titleWanted('Data Intern', row(2, 'Data Intern'))]);
      return [row(1, 'Plant Manager'), row(2, 'Data Intern')];
    } },
    greenhouse: { id: 'greenhouse', fetch: async (entry, ctx) => { asked.push(['greenhouse', ctx.titleWanted]); return [row(3, 'Plant Manager')]; } },
  };
  const result = await collectCareerOpsRaw({ portals: { tracked_companies: [{ name: 'Acme', provider: 'workday' }, { name: 'Other', provider: 'greenhouse' }] }, providers,
    resolveProvider: async (entry) => ({ provider: providers[entry.provider] }), makeHttpCtx: async () => ({}), detailWanted: (job) => job.title !== 'Plant Manager' });
  assert.deepEqual(asked, [['workday', true, false, true], ['greenhouse', undefined]]);
  assert.equal(result.roles.length, 3);
});

test('the known-listings file carries the screen to the worker', async (t) => {
  const { writeFileSync } = await import('node:fs');
  const file = path.join(home(t), 'known.json');
  writeFileSync(file, JSON.stringify({ known: {}, watermarks: {}, detailScreen: { screen: { studentSearch: true }, database: '/x.db' } }));
  assert.deepEqual(readIncrementalInput(file).detailScreen, { screen: { studentSearch: true }, database: '/x.db' });
  assert.equal(readIncrementalInput(null).detailScreen, null);
});

// What ingest wrote, without ids and clocks that differ between two runs by construction.
function written(db) {
  return {
    postings: db.prepare('SELECT company,title,listed FROM postings ORDER BY company,title').all().map((item) => ({ ...item })),
    reviews: db.prepare('SELECT p.title,r.state,r.decision,r.code FROM reviews r JOIN postings p ON p.id=r.posting_id ORDER BY p.title,r.code').all().map((item) => ({ ...item })),
    observations: db.prepare('SELECT p.title,o.fields_json FROM observations o JOIN postings p ON p.id=o.posting_id ORDER BY p.title').all().map((item) => ({ ...item })),
    aliases: db.prepare('SELECT alias FROM posting_aliases ORDER BY alias').all().map((item) => item.alias),
    seen: db.prepare('SELECT listing_id,rules_hash FROM seen_ids ORDER BY listing_id').all().map((item) => ({ ...item })),
  };
}

test('same input, same stored result: with the gate, without it, and with postings already in the database', (t) => {
  const dir = home(t);
  const rulesHash = scanRulesHash({ policy, profile });
  // Real places a detail request would return. R12 is abroad, R13 is a stored posting from an earlier night, since retitled.
  const places = { 10: 'Austin, TX', 11: 'Chicago, IL', 12: 'Berlin, Germany', 13: 'Paris, France', 14: 'Austin, TX', 15: 'Toronto, Canada' };
  const rows = [row(10, 'Data Intern'), row(11, 'Plant Manager'), row(12, 'Payroll Specialist'), row(13, 'Sales Manager'), row(14, 'Data Analyst (Contractor)'), row(15, 'Trainee, Finance')];
  const earlier = [{ ...row(13, 'Sales Intern'), location: 'Austin, TX' }];
  const run = (name, gated) => {
    const file = path.join(dir, `${name}.db`);
    const db = database(file);
    t.after(() => db.close());
    const ingest = (records, runId, now) => {
      db.prepare("INSERT INTO runs (run_id,kind,owner,started_at,heartbeat_at,status) VALUES (?,'scan','t',?,?,'running')").run(runId, now, now);
      return ingestBatch(db, { runId, source: 'careerops', partition: 'workday:Acme', records, now, policy, profile, context: createIngestContext(db, { policy }), seen: { skip: false, rulesHash } });
    };
    // An earlier night stored this posting under its old title.
    ingest(parseCareerOpsRoles({ roles: earlier }), 'r0', '2026-11-01T00:00:00.000Z');
    const gate = gated ? gateFor(t, db, file) : null;
    const delivered = rows.map((job) => (!gate || gate.wanted(job) ? { ...job, location: places[job.url.match(/_R(\d+)/)[1]] } : job));
    const result = ingest(parseCareerOpsRoles({ roles: delivered }), 'r1', '2026-11-02T00:00:00.000Z');
    return { db, delivered, result };
  };
  const full = run('full', false);
  const gated = run('gated', true);
  assert.deepEqual(gated.delivered.filter((job) => /Locations/.test(job.location)).map((job) => job.title).sort(), ['Payroll Specialist', 'Plant Manager'],
    'the row of a stored posting keeps its detail request; rows the classifier could keep do too');
  assert.deepEqual(written(gated.db), written(full.db));
  for (const key of ['observed', 'stored', 'countedOnly', 'newPostings', 'review', 'quarantined', 'new']) assert.equal(gated.result[key], full.result[key], key);
  // Known difference, counters only: a skipped row abroad is counted under no_student_signal instead of outside_countries.
  assert.equal(full.result.dropped.outside_countries - gated.result.dropped.outside_countries, 1);
  assert.equal(gated.result.dropped.no_student_signal - (full.result.dropped.no_student_signal ?? 0), 1);
});

test('the screen does not touch the rules hash', () => {
  const before = scanRulesHash({ policy, profile });
  detailScreenInput(policy, profile);
  assert.equal(scanRulesHash({ policy, profile }), before);
});

// Coordinator check 2026-11-18: a known id arrives without detail. Its stored signature, with or without places, must keep
// it skipped; nothing may turn into a changed row on the first run after deploy or flip between nights.
test('stored signatures stay stable: known ids without detail are skipped, with or without stored places', (t) => {
  const dir = home(t);
  const db = database(path.join(dir, 'j.db')); t.after(() => db.close());
  const rulesHash = scanRulesHash({ policy, profile });
  let night = 0;
  const ingest = (rows, skip = true) => {
    night += 1;
    const now = `2026-11-${String(night).padStart(2, '0')}T03:00:00.000Z`;
    db.prepare("INSERT INTO runs (run_id,kind,owner,started_at,heartbeat_at,status) VALUES (?,'scan','t',?,?,'running')").run(`r${night}`, now, now);
    return ingestBatch(db, { runId: `r${night}`, source: 'careerops', partition: 'workday:Acme', records: parseCareerOpsRoles({ roles: rows }), now, policy, profile,
      context: createIngestContext(db, { policy }), seen: { skip, rulesHash } });
  };
  const signature = (id) => db.prepare('SELECT signature s,rules_hash h FROM seen_ids WHERE listing_id=?').get(url(id));
  const legacy = { ...row(1, 'Plant Manager'), location: 'Austin, TX' }; // stored by the old code, after a detail request
  const gated = row(2, 'Payroll Specialist'); // stored by the new code, detail skipped
  ingest([legacy, gated], false);
  const before = [signature(1).s, signature(2).s];
  assert.notEqual(before[0].split(':')[1], '');
  assert.equal(before[1].split(':')[1], '');

  // First runs after deploy: both arrive as listed, without detail.
  for (let i = 0; i < 2; i += 1) {
    const result = ingest([row(1, 'Plant Manager'), gated]);
    assert.equal(result.skippedKnown, 2);
    assert.equal(result.deferredChanged, 0);
    assert.equal(result.new + result.stored + result.countedOnly, 0);
    assert.deepEqual([signature(1).s, signature(2).s], before);
    assert.equal(signature(1).h, rulesHash);
  }
  // A list row that really changes to one named place is read again once, then is stable.
  const moved = { ...gated, location: 'Chicago, IL' };
  assert.equal(ingest([row(1, 'Plant Manager'), moved]).deferredChanged, 1);
  assert.equal(signature(2).h, null);
  assert.equal(ingest([row(1, 'Plant Manager'), moved]).countedOnly, 1);
  const settled = ingest([row(1, 'Plant Manager'), moved]);
  assert.equal(settled.skippedKnown, 2);
  assert.equal(settled.deferredChanged, 0);
});
