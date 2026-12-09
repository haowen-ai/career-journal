import { createHash } from 'node:crypto';
import { openHomeDatabase } from '../runtime/home.mjs';
import { applicationStatuses } from '../domain/status-machine.mjs';
import { bindApplication, handshakeDuplicate, isHandshakeUrl, resolvePosting } from '../funnel/identity.mjs';
import { withdrawDuplicateLead } from '../review/duplicate.mjs';
import { protectedLead } from '../review/ownership.mjs';
import { gatePolicy } from './queue.mjs';

const required = (value, name) => {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${name} is required`);
  return value.trim();
};

const slug = (value) => value.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'application';

function safeUrl(value) {
  if (!value) return null;
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Job URL must use http(s) without credentials');
  return url.href;
}

export function createApplication(db, input, now = new Date().toISOString()) {
  db.exec('SAVEPOINT application_writer');
  try {
    const hasPostings = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='postings'").get();
    if (hasPostings && (input.jobUrl || input.externalId)) {
      const record = { company: required(input.company, 'company'), title: required(input.role, 'role'),
        url: safeUrl(input.jobUrl), externalId: input.externalId };
      let resolved;
      if (String(input.externalId ?? '').startsWith('posting:')) {
        let id = input.externalId.slice(8);
        const seen = new Set();
        for (;;) {
          if (seen.has(id)) throw new Error('Posting merge cycle');
          seen.add(id);
          const posting = db.prepare('SELECT id,merged_into FROM postings WHERE id=?').get(id);
          if (!posting) throw new Error('Posting not found');
          if (!posting.merged_into) { resolved = { postingId: posting.id }; break; }
          id = posting.merged_into;
        }
      } else resolved = resolvePosting(db, record, { now, companyAliases: input.companyAliases, jobIdFormats: input.jobIdFormats });
      const posting = db.prepare('SELECT application_id FROM postings WHERE id=?').get(resolved.postingId);
      if (db.prepare("SELECT 1 FROM reviews WHERE posting_id=? AND code='identity_conflict'").get(resolved.postingId)) throw new Error('Application identity conflict');
      if (posting.application_id) {
        const existing = db.prepare('SELECT * FROM applications WHERE id=?').get(posting.application_id);
        db.exec('RELEASE application_writer');
        return existing;
      }
    }
    const application = insertApplication(db, input, now);
    if (hasPostings && bindApplication(db, application.id, { now, companyAliases: input.companyAliases, jobIdFormats: input.jobIdFormats }).action === 'conflict') throw new Error('Application binding conflict');
    db.exec('RELEASE application_writer');
    return application;
  } catch (error) {
    db.exec('ROLLBACK TO application_writer');
    db.exec('RELEASE application_writer');
    throw error;
  }
}

function insertApplication(db, input, now) {
  const company = required(input.company, 'company');
  const role = required(input.role, 'role');
  const externalId = input.externalId ? String(input.externalId).trim() : null;
  const jobUrl = safeUrl(input.jobUrl);
  const existing = db.prepare(`SELECT * FROM applications WHERE company = ? AND role = ?
    AND ((external_id IS NULL AND ? IS NULL) OR external_id = ?)
    AND ((job_url IS NULL AND ? IS NULL) OR job_url = ?)`)
    .get(company, role, externalId, externalId, jobUrl, jobUrl);
  if (existing) return existing;
  const status = input.status ?? 'lead';
  if (!applicationStatuses.includes(status)) throw new Error(`Unknown application status: ${status}`);
  const base = slug([company, role, externalId].filter(Boolean).join('-'));
  let id = base;
  if (db.prepare('SELECT 1 FROM applications WHERE id = ?').get(id)) {
    id = `${base.slice(0, 51)}-${createHash('sha256').update(`${company}\0${role}\0${externalId ?? ''}\0${jobUrl ?? ''}`).digest('hex').slice(0, 8)}`;
  }
  db.prepare(`INSERT INTO applications
    (id, company, role, external_id, job_url, status, stage, applied_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, company, role, externalId, jobUrl, status, input.stage ?? null, input.appliedAt ?? null, now, now);
  return db.prepare('SELECT * FROM applications WHERE id = ?').get(id);
}

// `application add` (2026-12-09): a Handshake lead that is a role the user already submitted (handshakeDuplicate) is
// withdrawn at import as already_submitted, review-owned like a rescreen withdrawal, so it never enters the apply queue.
// A lead the user has spoken for is left alone. input.officialId / officialUrl: the employer's job id or posting link as
// the Handshake page names it. The result carries duplicateOf { applicationId, match } when the lead was skipped.
export function addApplication(db, input, { policy = {}, now = new Date().toISOString() } = {}) {
  const record = createApplication(db, input, now);
  if (record.status !== 'lead' || (record.skip_owner && record.skip_owner !== 'review') || !isHandshakeUrl(record.job_url)) return record;
  const hit = handshakeDuplicate(db, { company: record.company, title: record.role, url: record.job_url },
    { policy, officialId: input.officialId, officialUrl: input.officialUrl, exclude: [record.id] });
  if (!hit || protectedLead(db, record, null)) return record;
  const result = withdrawDuplicateLead(db, { applicationId: record.id, violation: { code: 'already_submitted', applicationIds: [hit.applicationId], detail: `handshake ${hit.match}` },
    now, kind: 'application-add-dedup' });
  if (result.action !== 'withdrawn') return record;
  return { ...db.prepare('SELECT * FROM applications WHERE id = ?').get(record.id), duplicateOf: hit };
}

export function listApplications(db) {
  return db.prepare(`SELECT id, company, role, external_id externalId, job_url jobUrl, status, stage,
    applied_at appliedAt, created_at createdAt, updated_at updatedAt
    FROM applications ORDER BY company COLLATE NOCASE, role COLLATE NOCASE, id`).all();
}

export async function applicationCommand(parsed, io) {
  const context = await openHomeDatabase(parsed.options.home ?? process.cwd());
  try {
    if (parsed.subcommand === 'add') {
      const input = {
        company: parsed.options.company, role: parsed.options.role, externalId: parsed.options['external-id'],
        jobUrl: parsed.options['job-url'], status: parsed.options.status, appliedAt: parsed.options['applied-at'],
        officialId: parsed.options['official-id'], officialUrl: parsed.options['official-url'],
      };
      const record = isHandshakeUrl(input.jobUrl)
        ? addApplication(context.db, input, { policy: await gatePolicy(parsed.options.home ?? process.cwd()) })
        : createApplication(context.db, input);
      io.out(JSON.stringify(record));
      return 0;
    }
    if (parsed.subcommand === 'list') {
      const records = listApplications(context.db);
      if (parsed.options.json) io.out(JSON.stringify(records, null, 2));
      else for (const item of records) io.out(`${item.id}\t${item.company}\t${item.role}\t${item.status}`);
      return 0;
    }
    if (parsed.subcommand === 'show') {
      const record = context.db.prepare('SELECT * FROM applications WHERE id = ?').get(required(parsed.options.id ?? parsed.positionals[0], 'id'));
      if (!record) throw new Error('Application not found');
      const events = context.db.prepare('SELECT * FROM application_events WHERE application_id = ? ORDER BY recorded_at, id').all(record.id);
      const artifacts = context.db.prepare('SELECT * FROM artifacts WHERE application_id = ? ORDER BY recorded_at, id').all(record.id);
      io.out(JSON.stringify({ ...record, events, artifacts }, null, 2));
      return 0;
    }
    throw new Error('Usage: career-journal application add|list|show');
  } finally { context.db.close(); }
}

