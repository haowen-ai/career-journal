import { randomUUID } from 'node:crypto';
import { companyKey, titleSimilarity, titleContainment, titleTokens } from '../scan/dedupe.mjs';
import { SUBMITTED_STATUSES } from './contract.mjs';
import { autoReopenAllowed } from '../review/reopen-policy.mjs';
import { statement } from '../storage/statements.mjs';

const parseUrl = (value) => {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url : null;
  } catch { return null; }
};

export function canonicalUrl(value) {
  const url = parseUrl(value);
  if (!url) return null;
  // `domain` only picks the tenant of an Eightfold careers site (careers.<employer>.com/careers/job/<pid>?domain=<employer>.com):
  // the same posting is linked with and without it.
  const query = new URLSearchParams([...url.searchParams].filter(([key]) => !/^(?:utm_.*|gh_src|ref|source|src|lever-source|lever-origin|iis|iisn|icims|trk|domain)$/i.test(key)));
  query.sort();
  return `${url.host.toLowerCase().replace(/^www\./, '')}${url.pathname.replace(/\/+$/, '')}${query.size ? `?${query}` : ''}${url.hash.startsWith('#/') ? url.hash : ''}`;
}

export function providerRequisition(value) {
  const url = parseUrl(value);
  if (!url) return null;
  const host = url.hostname.toLowerCase();
  const parts = url.pathname.split('/').filter(Boolean).map((part) => { try { return decodeURIComponent(part); } catch { return part; } });
  const param = (name) => [...url.searchParams].find(([key, val]) => key.toLowerCase() === name && val.trim())?.[1];
  const result = (provider, tenant, id) => id ? { provider, tenant, id } : null;
  const uuid = parts.find((part) => /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(part));
  const after = (segment) => parts[parts.indexOf(segment) + 1];
  const numeric = (id) => /^\d+$/.test(id ?? '') ? id : null;
  if (/(^|\.)greenhouse\.io$/.test(host) || numeric(param('gh_jid'))) {
    const tenant = param('for') ?? (parts[0] === 'v1' ? parts[parts.indexOf('boards') + 1] : parts[0]);
    return result('greenhouse', tenant === 'embed' ? '-' : tenant ?? '-', numeric(param('gh_jid')) ?? numeric(after('jobs')) ?? numeric(param('token')));
  }
  if (/(^|\.)lever\.co$/.test(host)) return result('lever', parts[0] ?? '-', uuid?.toLowerCase());
  if (/(^|\.)ashbyhq\.com$/.test(host)) return result('ashby', parts[0] ?? '-', uuid?.toLowerCase());
  if (/(^|\.)(?:myworkdayjobs|myworkdaysite)\.com$/.test(host)) {
    const id = /_((?:[A-Za-z]{1,4}\d{2}_|[A-Za-z]{0,4}[-_]?)\d{3,}(?:-\d+)?)$/i.exec(parts.at(-1) ?? '')?.[1];
    const tenant = host === 'myworkdaysite.com' ? parts[parts.indexOf('recruiting') + 1] : host.split('.')[0];
    return result('workday', tenant ?? '-', id?.toUpperCase());
  }
  if (/\.oraclecloud\.com$/.test(host)) return result('oracle', host.split('.')[0], numeric(after('job')));
  if (/\.icims\.com$/.test(host)) return result('icims', host, numeric(after('jobs')));
  if (/(^|\.)smartrecruiters\.com$/.test(host)) return result('smartrecruiters', parts[0] ?? '-', /^\d+/.exec(parts.find((p) => /^\d{6,}/.test(p)) ?? '')?.[0]);
  if (/(^|\.)(?:successfactors\.(?:com|eu)|successfactors\.com\.cn)$/.test(host) || param('ats') === 'successfactors') {
    return result('successfactors', host, [...parts].reverse().find((part) => /^\d+$/.test(part)));
  }
  for (const key of ['jobid', 'job_id', 'reqid', 'requisitionid', 'jid']) {
    const id = param(key);
    if (id) return result('generic', host, id);
  }
  return null;
}

// Identity options of a policy (withOverrides output): company aliases plus the verified job-id URL formats of
// company-overrides.json duplicateCheck.jobIdUrlFormats. A policy without them (tests, older callers) has aliases only.
export function identityOptionsOf(policy = {}, companyAliases = undefined) {
  return { companyAliases: companyAliases ?? policy?.identityOptions?.companyAliases ?? policy?.companyAliases,
    jobIdFormats: policy?.identityOptions?.jobIdFormats ?? policy?.duplicateCheck?.jobIdUrlFormats ?? [] };
}

const compiled = new Map();
const pattern = (source) => { if (!compiled.has(source)) compiled.set(source, new RegExp(source)); return compiled.get(source); };
// The job id of a URL in a verified, configured format (for example a "/results/<id>-<slug>" path,
// a "?pid=<id>" parameter, Eightfold "/careers/job/<id>"), or null. Only configured hosts count: no generic guessing in code.
export function configuredJobId(value, jobIdFormats = []) {
  if (!jobIdFormats?.length) return null;
  const url = parseUrl(value);
  if (!url) return null;
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  const path = url.pathname.replace(/\/+$/, '') || '/';
  for (const format of jobIdFormats) {
    const hostOk = format.host ? host === String(format.host).toLowerCase().replace(/^www\./, '') : Boolean(format.hostSuffix) && host.endsWith(String(format.hostSuffix).toLowerCase());
    if (!hostOk) continue;
    const match = pattern(format.path).exec(path);
    if (!match) continue;
    if (format.param) {
      const id = url.searchParams.get(format.param)?.trim();
      if (id && (!format.id || pattern(format.id).test(id))) return id;
      continue;
    }
    if (match[1]) return match[1];
  }
  return null;
}

const shaped = (id) => /^[A-Za-z]{0,4}[-_]?\d{3,}(?:-\d+)?$/.test(id) ? id.toUpperCase() : id;
export function aliasesFor(record, { companyAliases, jobIdFormats } = {}) {
  const aliases = [];
  const add = (kind, alias) => { if (!aliases.some((item) => item.alias === alias)) aliases.push({ alias, kind }); };
  const req = providerRequisition(record.url);
  if (record.source && record.sourceId != null && record.sourceId !== '') {
    // CareerOps combines providers whose local ids are only unique within a tenant.
    const namespace = record.source === 'careerops' && !parseUrl(record.sourceId)
      ? `${req ? `${req.provider}:${req.tenant}` : record.partition && record.partition !== 'all' ? record.partition : `${parseUrl(record.url)?.host ?? 'unknown'}:${companyKey(record.company, companyAliases)}`}:` : '';
    add('source', `source:${record.source}:${namespace}${record.sourceId}`);
  }
  if (req) add('req', `req:${req.provider}:${req.tenant || '-'}:${req.id}`);
  const company = companyKey(record.company ?? '', companyAliases);
  // employerIds: the employer's own requisition/job ids a fetcher read from the ATS (SmartRecruiters refNumber and
  // jobId, Eightfold display_job_id/ats_job_id). They identify the role within its company like a URL job id.
  const employerIds = Array.isArray(record.employerIds) ? record.employerIds : [];
  const ids = [req?.id, record.requisitionId, record.externalId, configuredJobId(record.url, jobIdFormats), ...employerIds]
    .filter((id) => id != null && id !== '' && !String(id).startsWith('posting:'));
  for (const id of ids) {
    const normalized = req?.provider === 'generic' && id === req.id ? id : shaped(String(id));
    add('company_req', `company_req:${company}:${normalized}`);
    // Workday adds a posting suffix to the jobReqId in list URLs. Keep the URL id too.
    const suffix = /^(.*)-\d{1,2}$/.exec(normalized);
    if (req?.provider === 'workday' && id === req.id && suffix && (suffix[1].match(/\d/g)?.length ?? 0) >= 3) {
      add('company_req', `company_req:${company}:${suffix[1]}`);
    }
  }
  const url = canonicalUrl(record.url);
  const parsed = parseUrl(record.url);
  const landing = parsed && !req && !parsed.hash.startsWith('#/')
    && /^(?:\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(?:careers|jobs))?\/*$/i.test(parsed.pathname);
  if (url && !landing) add('url', `url:${url}`);
  return aliases;
}

function effective(db, id) {
  const seen = new Set();
  while (id) {
    if (seen.has(id)) throw new Error('Posting merge cycle');
    seen.add(id);
    const row = statement(db, 'SELECT * FROM postings WHERE id = ?').get(id);
    if (!row || !row.merged_into) return row;
    id = row.merged_into;
  }
  return null;
}
const owned = (db, alias) => {
  const hit = statement(db, 'SELECT posting_id FROM posting_aliases WHERE alias = ?').get(alias);
  return hit ? effective(db, hit.posting_id) : null;
};
function newPosting(db, record, now) {
  const id = randomUUID();
  statement(db, `INSERT INTO postings (id, company, title, canonical_url, first_seen, last_seen, listed, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, record.company ?? '', record.title ?? '', canonicalUrl(record.url), now, now, record.listed === false ? 0 : 1, now, now);
  return id;
}
function link(db, left, right, kind, reason, now) {
  if (left === right && kind !== 'conflict') return false;
  const existing = statement(db, 'SELECT 1 FROM posting_links WHERE left_id=? AND right_id=? AND kind=?');
  if (existing.get(left, right, kind) || existing.get(right, left, kind)) return false;
  return Boolean(statement(db, 'INSERT OR IGNORE INTO posting_links (left_id,right_id,kind,reason,created_at) VALUES (?,?,?,?,?)').run(left, right, kind, reason, now).changes);
}
function reusedApplication(db, posting) {
  const app = posting?.application_id ? statement(db, 'SELECT * FROM applications WHERE id = ?').get(posting.application_id) : null;
  if (!app) return null;
  if (SUBMITTED_STATUSES.includes(app.status) || app.applied_at) return 'already_submitted';
  if (app.status === 'withdrawn' && app.skip_owner === 'user') return 'user_declined';
  return null;
}
function markReview(db, id, { now, state, decision = null, code = null, holdOwner = null }) {
  statement(db, `INSERT INTO reviews (posting_id,stage,state,decision,code,hold_owner,hold_since,next_due,first_seen,updated_at)
    VALUES (?,'fetch',?,?,?,?,?,?,?,?) ON CONFLICT(posting_id) DO UPDATE SET state=excluded.state,decision=excluded.decision,
    code=excluded.code,hold_owner=excluded.hold_owner,hold_since=excluded.hold_since,next_due=excluded.next_due,
    lease_owner=NULL,lease_until=NULL,lease_generation=reviews.lease_generation+1,updated_at=excluded.updated_at`)
    .run(id, state, decision, code, holdOwner, holdOwner ? now : null, state === 'due' ? now : null, now, now);
}
const quietLanes = new Set(['no_student_signal', 'out_of_direction']);
function matters(posting, classification = {}) {
  return (classification.listed ?? Boolean(posting.listed)) && classification.kind !== 'drop' && classification.decision !== 'dropped' && !quietLanes.has(classification.lane);
}
// Contradictory authoritative ids prove two requisitions (C9): the postings stay separate and each is
// judged on its own, with no identity hold. Only a posting being judged (leased) whose fetched page
// names another requisition cannot be judged from that page: a browser reads its official page.
function conflict(db, from, to, now, classification) {
  link(db, from, to, 'conflict', 'contradictory authoritative aliases', now);
  const posting = effective(db, from);
  const review = statement(db, 'SELECT state,lane,decision FROM reviews WHERE posting_id=?').get(from);
  const current = classification ?? review;
  if (review?.state === 'leased') {
    if (matters(posting, current)) markReview(db, from, { now, state: 'held', decision: 'unclear', code: 'browser_review', holdOwner: 'user' });
    else markReview(db, from, { now, state: 'done', decision: 'unclear', code: 'identity_conflict' });
  }
  return { action: 'quarantined', postingId: from };
}

// Requisition ids written with and without a tenant prefix ("R26_0000029135" vs "0000029135") are one id.
const canonicalId = (alias) => {
  const at = alias.lastIndexOf(':');
  return `${alias.slice(0, at)}:${alias.slice(at + 1).replace(/^[a-z]+\d*_(?=\d)/i, '')}`;
};

function authority(db, postingId) {
  return statement(db, `WITH RECURSIVE members(id) AS (SELECT ? UNION SELECT p.id FROM postings p JOIN members m ON p.merged_into=m.id)
    SELECT alias,kind FROM posting_aliases WHERE posting_id IN (SELECT id FROM members) AND kind IN ('req','company_req')`).all(postingId);
}
function contradicts(left, right) {
  const authoritative = (items) => items.filter((item) => ['req', 'company_req'].includes(item.kind));
  left = authoritative(left).map((item) => ({ ...item, alias: canonicalId(item.alias) }));
  right = authoritative(right).map((item) => ({ ...item, alias: canonicalId(item.alias) }));
  if (!left.length || !right.length) return false;
  const rightAliases = new Set(right.map((item) => item.alias));
  if (!left.some((item) => rightAliases.has(item.alias))) return true;
  // A shared company requisition must not mask different ids in the same ATS tenant.
  const scopes = (items) => {
    const groups = new Map();
    for (const { alias } of items) {
      const scope = alias.slice(0, alias.lastIndexOf(':'));
      if (!groups.has(scope)) groups.set(scope, new Set());
      groups.get(scope).add(alias);
    }
    return groups;
  };
  const other = scopes(right);
  return [...scopes(left)].some(([scope, ids]) => other.has(scope) && ![...ids].some((id) => other.get(scope).has(id)));
}

// Distinct ATS postings may share a company requisition. This is different from
// adding contradictory authoritative ids to one already-established posting.
function differentAtsIds(left, right) {
  const scopes = (items) => {
    const result = new Map();
    for (const { alias, kind } of items) {
      if (kind !== 'req') continue;
      const scope = alias.slice(0, alias.lastIndexOf(':'));
      if (!result.has(scope)) result.set(scope, new Set());
      result.get(scope).add(alias);
    }
    return result;
  };
  const other = scopes(right);
  return [...scopes(left)].some(([scope, ids]) => other.has(scope) && ![...ids].some((id) => other.get(scope).has(id)));
}

function decisiveApplication(db, ...ids) {
  const rank = (app) => SUBMITTED_STATUSES.includes(app.status) || app.applied_at ? 3
    : app.status === 'withdrawn' && app.skip_owner === 'user' ? 2 : app.status === 'prepared' ? 1 : 0;
  return ids.filter(Boolean).map((id) => statement(db, 'SELECT * FROM applications WHERE id=?').get(id))
    .filter(Boolean).sort((a, b) => rank(b) - rank(a))[0];
}

function resolveApplicationDuplicates(db, postings, now, identity) {
  const winner = decisiveApplication(db, ...postings.map((posting) => posting.application_id));
  const canonical = postings.find((posting) => posting.application_id === winner.id);
  const code = reusedApplication(db, canonical);
  for (const posting of postings) {
    // Keep every application's own posting, while exact aliases resolve to the
    // most decisive application rather than whichever row bootstrapped first.
    if (posting.id !== canonical.id) statement(db, 'UPDATE posting_aliases SET posting_id=? WHERE posting_id=?').run(canonical.id, posting.id);
    if (code) markReview(db, posting.id, { now, state: 'done', decision: 'reused', code });
  }
  if (code) {
    const group = duplicateGroups(db, identity).find((item) => item.applicationIds.includes(winner.id));
    for (const id of group?.postingIds ?? []) {
      if (statement(db, 'SELECT code FROM reviews WHERE posting_id=?').get(id)?.code !== 'identity_conflict') {
        markReview(db, id, { now, state: 'done', decision: 'reused', code });
      }
    }
  }
  return code;
}

export function reconcileAliases(db, postingId, aliases, { now, fence, classification, companyAliases, jobIdFormats, candidates, linkSiblings = true } = {}) {
  const originalId = postingId;
  if (fence) {
    const row = statement(db, 'SELECT lease_owner,lease_generation FROM reviews WHERE posting_id=?').get(postingId);
    if (row?.lease_owner !== fence.owner || row?.lease_generation !== fence.generation) {
      const error = new Error('Stale item lease'); error.name = 'StaleLeaseError'; error.scope = 'item'; throw error;
    }
  }
  postingId = effective(db, postingId)?.id;
  if (!postingId) throw new Error('Posting not found');
  const currentPosting = effective(db, postingId);
  const currentAuthority = authority(db, postingId);
  const matches = aliases.map((item) => ({ ...item, posting: owned(db, item.alias) })).filter((item) => item.posting && item.posting.id !== postingId);
  if (contradicts(currentAuthority, aliases)) return conflict(db, postingId, matches[0]?.posting.id ?? postingId, now, classification);
  const siblings = [...new Map(matches.filter((item) => item.kind === 'company_req'
    && differentAtsIds([...currentAuthority, ...aliases], authority(db, item.posting.id))
    && !matches.some((other) => other.posting.id === item.posting.id && other.kind !== 'company_req'))
    .map((item) => [item.posting.id, item.posting])).values()];
  const targets = [...new Map(matches.filter((item) => !siblings.some((sibling) => sibling.id === item.posting.id)).map((item) => [item.posting.id, item.posting])).values()];
  for (const target of targets) {
    if (contradicts(currentAuthority, authority(db, target.id))) return conflict(db, postingId, target.id, now, classification);
  }
  if (targets.length > 1) return conflict(db, postingId, targets[1].id, now, classification);
  if (targets.length) {
    const target = targets[0];
    if (currentPosting.application_id && target.application_id && currentPosting.application_id !== target.application_id) {
      for (const a of aliases) if (!owned(db, a.alias)) statement(db, 'INSERT INTO posting_aliases (alias,posting_id,kind,created_at) VALUES (?,?,?,?)').run(a.alias, postingId, a.kind, now);
      // `settled`: the duplicate rule closed this posting's review (and its lease) just now.
      const settled = Boolean(resolveApplicationDuplicates(db, [target, currentPosting], now, { companyAliases, jobIdFormats }));
      return { action: 'added', postingId, settled };
    }
    const app = decisiveApplication(db, target.application_id, currentPosting.application_id);
    if (app && app.id !== target.application_id) {
      statement(db, 'UPDATE postings SET application_id=?,updated_at=? WHERE id=?').run(app.id, now, target.id);
      target.application_id = app.id;
    }
    statement(db, 'UPDATE postings SET merged_into=?,application_id=NULL,updated_at=? WHERE id=?').run(target.id, now, postingId);
    const fromReview = statement(db, 'SELECT * FROM reviews WHERE posting_id=?').get(postingId);
    const code = reusedApplication(db, target);
    if (code) markReview(db, target.id, { now, state: 'done', decision: 'reused', code });
    else if (fromReview) {
      const targetReview = statement(db, 'SELECT * FROM reviews WHERE posting_id=?').get(target.id);
      if (fromReview.decision === 'dropped') {
        // A drop carries nothing to review: it never overwrites the target or reopens it.
        if (!targetReview) markReview(db, target.id, { now, state: 'done', decision: 'dropped', code: fromReview.code });
      } else if (!targetReview || (targetReview.updated_at <= fromReview.updated_at
        // Decide once: a settled target review is never replaced by due work from another identity.
        && autoReopenAllowed({ review: targetReview, application: target.application_id ? statement(db, 'SELECT status FROM applications WHERE id=?').get(target.application_id) : null }))) {
        markReview(db, target.id, { now, state: 'due' });
        statement(db, 'UPDATE reviews SET stage=?,lane=?,flags_json=?,evidence_json=?,dep_hashes_json=? WHERE posting_id=?')
          .run(fromReview.stage, fromReview.lane, fromReview.flags_json, fromReview.evidence_json, fromReview.dep_hashes_json, target.id);
      }
      statement(db, 'UPDATE snapshots SET posting_id=? WHERE posting_id=?').run(target.id, postingId);
    }
    if (fromReview) markReview(db, postingId, { now, state: 'done', decision: 'reused', code: code ?? 'bound' });
    for (const a of aliases) if (!owned(db, a.alias)) statement(db, 'INSERT INTO posting_aliases (alias,posting_id,kind,created_at) VALUES (?,?,?,?)').run(a.alias, target.id, a.kind, now);
    return { action: 'bound', postingId: originalId, boundTo: target.id };
  }
  for (const a of aliases) if (!owned(db, a.alias)) statement(db, 'INSERT INTO posting_aliases (alias,posting_id,kind,created_at) VALUES (?,?,?,?)').run(a.alias, postingId, a.kind, now);
  if (linkSiblings && siblings.length) {
    candidates ??= postingCandidates(db, { companyAliases });
    const current = candidateOf(db, currentPosting, classification, { candidates, companyAliases });
    for (const sibling of siblings) maybeSame(db, current, candidateOf(db, sibling, undefined, { candidates, companyAliases }), { now, companyAliases, reason: 'shared company requisition; distinct ATS postings' });
    rememberCandidate(candidates, current, companyAliases);
  }
  return { action: 'added', postingId };
}

function rememberCandidate(candidates, posting, companyAliases) {
  const key = companyKey(posting.company, companyAliases);
  if (!candidates.has(key)) candidates.set(key, new Map());
  candidates.get(key).set(posting.id, posting);
}

function candidateOf(db, posting, classification, { candidates, companyAliases }) {
  const cached = candidates.get(companyKey(posting.company, companyAliases))?.get(posting.id);
  const review = classification ?? statement(db, 'SELECT lane,decision FROM reviews WHERE posting_id=?').get(posting.id);
  const candidate = { ...posting, eligible: matters(posting, review), unboundLinks: cached?.unboundLinks ?? 0 };
  if (cached) return Object.assign(cached, candidate);
  return candidate;
}

function maybeSame(db, left, right, { now, companyAliases, reason }) {
  if (!left.eligible || !right.eligible || companyKey(left.company, companyAliases) !== companyKey(right.company, companyAliases)) return false;
  if (!left.application_id && !right.application_id && (left.unboundLinks >= 5 || right.unboundLinks >= 5)) return false;
  if (!link(db, left.id, right.id, 'maybe_same', reason, now)) return false;
  if (!right.application_id) left.unboundLinks += 1;
  if (!left.application_id) right.unboundLinks += 1;
  return true;
}

export function postingCandidates(db, { companyAliases } = {}) {
  const candidates = new Map();
  const degrees = new Map();
  for (const edge of statement(db, `SELECT l.left_id,l.right_id,a.application_id left_app,b.application_id right_app
    FROM posting_links l JOIN postings a ON a.id=l.left_id JOIN postings b ON b.id=l.right_id WHERE l.kind='maybe_same'`).all()) {
    if (!edge.right_app) degrees.set(edge.left_id, (degrees.get(edge.left_id) ?? 0) + 1);
    if (!edge.left_app) degrees.set(edge.right_id, (degrees.get(edge.right_id) ?? 0) + 1);
  }
  for (const posting of statement(db, `SELECT p.*,r.lane,r.decision FROM postings p LEFT JOIN reviews r ON r.posting_id=p.id WHERE p.merged_into IS NULL`).all()) {
    rememberCandidate(candidates, { ...posting, eligible: matters(posting, posting), unboundLinks: degrees.get(posting.id) ?? 0 }, companyAliases);
  }
  return candidates;
}

export function resolvePosting(db, record, { now, companyAliases, jobIdFormats, candidates, classification, applicationId } = {}) {
  candidates ??= postingCandidates(db, { companyAliases });
  if (classification) classification = { ...classification, listed: record.listed !== false };
  const aliases = aliasesFor(record, { companyAliases, jobIdFormats });
  const matches = aliases.map((item) => ({ ...item, posting: owned(db, item.alias) })).filter((item) => item.posting);
  let postingId; let created = false; let matchedBy = null;
  if (matches.length) {
    const hit = matches.find((item) => item.kind === 'req') ?? matches.find((item) => item.kind === 'source' || item.kind === 'url') ?? matches[0];
    matchedBy = hit.kind;
    const sibling = hit.kind === 'company_req' && differentAtsIds(authority(db, hit.posting.id), aliases);
    // Source and URL hits cannot grant unowned, contradictory authoritative aliases to an old posting.
    const separate = sibling || contradicts(authority(db, hit.posting.id), aliases);
    postingId = separate ? newPosting(db, record, now) : hit.posting.id;
    created = separate;
    if (separate && !sibling) {
      conflict(db, postingId, hit.posting.id, now, classification);
      for (const item of aliases) if (!owned(db, item.alias)) statement(db, 'INSERT INTO posting_aliases (alias,posting_id,kind,created_at) VALUES (?,?,?,?)').run(item.alias, postingId, item.kind, now);
    } else reconcileAliases(db, postingId, aliases, { now, classification, companyAliases, jobIdFormats, candidates, linkSiblings: false });
  } else {
    postingId = newPosting(db, record, now); created = true;
    reconcileAliases(db, postingId, aliases, { now, classification, companyAliases, jobIdFormats, candidates, linkSiblings: false });
  }
  const posting = effective(db, postingId);
  const company = companyKey(record.company ?? '', companyAliases);
  if (candidates && posting.id !== postingId) candidates.get(company)?.delete(postingId);
  const current = candidateOf(db, { ...posting, listed: record.listed === false ? 0 : 1, application_id: posting.application_id ?? applicationId }, classification, { candidates, companyAliases });
  const links = [];
  const pool = candidates.get(company)?.values() ?? [];
  for (const candidate of pool) {
    if (candidate.id === posting.id) continue;
    const shared = matches.some((item) => item.kind === 'company_req' && item.posting.id === candidate.id);
    if (!shared && Math.max(titleSimilarity(candidate.title, record.title), titleContainment(candidate.title, record.title)) < 0.6) continue;
    if (maybeSame(db, current, candidate, { now, companyAliases, reason: shared ? 'shared company requisition; distinct ATS postings' : 'similar title; identity not established' })) {
      links.push({ postingId: candidate.id, kind: 'maybe_same' });
    }
  }
  if (candidates) rememberCandidate(candidates, current, companyAliases);
  return { postingId: posting.id, created, matchedBy, links };
}

function applicationRecord(app) {
  const prefix = /^([a-z][a-z0-9-]*):(.+)$/.exec(app.external_id ?? '');
  return { company: app.company, title: app.role, url: app.job_url, source: app.source ?? (prefix?.[1] !== 'posting' ? prefix?.[1] : null),
    sourceId: app.source_id ?? (prefix?.[1] !== 'posting' ? prefix?.[2] : null), externalId: prefix ? null : app.external_id };
}

// Submission dedupe is deliberately separate from posting identity: different
// ATS postings (I2) keep their ids even when the user has submitted the program.
// Plan 2026-11-10 (root cause 5): only a confirmed key (same company and job id, or same canonical URL) settles a
// posting as already submitted. A same-company same-title hit is never a settlement, whatever ids either side
// carries: it is flagged suspected_duplicate:<application id> (suspectedDuplicates below) and reviewed as usual.
function submissionKeys(record, identity = {}) {
  const company = companyKey(record.company, identity.companyAliases);
  if (!company) return [];
  const aliases = aliasesFor(record, identity);
  const keys = aliases.filter(({ kind }) => kind === 'company_req').map(({ alias }) => alias);
  const url = parseUrl(record.url);
  // Custom career sites put the job id either immediately after /job(s)/ or
  // after the location/title slug. Only whole id segments count; zip codes in
  // slugs and intermediate location ids cannot become requisition keys (D3).
  if (url && !providerRequisition(record.url)) {
    const parts = url.pathname.split('/').filter(Boolean);
    const marker = parts.findIndex((part) => /^(?:jobs?|details)$/i.test(part));
    const isId = (part) => /^\d{3,}(?:-\d{1,4})?$/.test(part ?? '');
    const id = marker < 0 ? null : isId(parts.at(-1)) ? parts.at(-1) : isId(parts[marker + 1]) ? parts[marker + 1] : null;
    if (id) {
      const suffix = parts[marker].toLowerCase() === 'details' ? /-\d{1,4}$/ : /-\d{1,2}$/;
      keys.push(`company_req:${company}:${id.replace(suffix, '')}`);
    }
  }
  keys.push(...aliases.filter(({ kind }) => kind === 'url').map(({ alias }) => `${company}:${alias}`));
  return keys;
}

const SUBMITTED_SQL = `status IN (${SUBMITTED_STATUSES.map(() => '?').join(',')}) OR COALESCE(applied_at,'')<>''`;
// Company requisition ids of a posting (and the postings merged into it) beyond its URL: its stored company_req aliases
// and the ids its identity-checked snapshots carry (fetch result requisitionId and employerIds). An id another posting
// already owns is not stored as an alias here, so the snapshots are read too.
function storedCompanyReqs(db, postingId, identity = {}) {
  if (!postingId) return [];
  const members = `WITH RECURSIVE members(id) AS (SELECT ? UNION SELECT p.id FROM postings p JOIN members m ON p.merged_into=m.id)`;
  const keys = statement(db, `${members} SELECT alias FROM posting_aliases WHERE posting_id IN (SELECT id FROM members) AND kind='company_req'`).all(postingId).map((row) => row.alias);
  const company = statement(db, 'SELECT company FROM postings WHERE id=?').get(postingId)?.company;
  for (const row of statement(db, `${members} SELECT fields_json FROM snapshots WHERE posting_id IN (SELECT id FROM members) AND identity_ok=1`).all(postingId)) {
    let fields = {};
    try { fields = JSON.parse(row.fields_json || '{}') ?? {}; } catch { fields = {}; }
    const employerIds = Array.isArray(fields.employerIds) ? fields.employerIds : [];
    if (!employerIds.length) continue;
    keys.push(...aliasesFor({ company, employerIds }, { companyAliases: identity.companyAliases }).filter((item) => item.kind === 'company_req').map((item) => item.alias));
  }
  return keys;
}
export function submittedApplicationIndex(db, { companyAliases, jobIdFormats } = {}) {
  const identities = new Map();
  const apps = statement(db, `SELECT * FROM applications WHERE ${SUBMITTED_SQL} ORDER BY created_at,id`).all(...SUBMITTED_STATUSES);
  const postingsOf = statement(db, 'SELECT id FROM postings WHERE application_id=? AND merged_into IS NULL');
  for (const app of apps) {
    const keys = submissionKeys(applicationRecord(app), { companyAliases, jobIdFormats });
    // A submitted role's employer requisition id read at fetch time counts too, also
    // for an application row that has no job_url.
    for (const posting of postingsOf.all(app.id)) keys.push(...storedCompanyReqs(db, posting.id, { companyAliases, jobIdFormats }));
    for (const key of keys) if (!identities.has(key)) identities.set(key, app.id);
  }
  return { identities };
}

// Keys of a record that would identify it against submitted applications (confirmed keys only). A postings row
// (it has an id and a canonical_url) adds the company requisition ids stored on it.
export function submittedKeysOf(record, identity = {}, db = null) {
  const stored = db && record.id && record.canonical_url !== undefined ? storedCompanyReqs(db, record.id, identity) : [];
  if (!record.url && record.canonical_url) record = { ...record, url: /^https?:/.test(record.canonical_url) ? record.canonical_url : `https://${record.canonical_url}` };
  return [...new Set([...submissionKeys(record, identity), ...stored])];
}

export function submittedDuplicate(db, record, { companyAliases, jobIdFormats, index } = {}) {
  index ??= submittedApplicationIndex(db, { companyAliases, jobIdFormats });
  const key = submittedKeysOf(record, { companyAliases, jobIdFormats }, db).find((item) => index.identities.has(item));
  return key ? { applicationId: index.identities.get(key), match: 'same_requisition' } : null;
}

// ----------------------------------------------------------------------------- suspected duplicates
// Plan 2026-11-10: a same-company posting whose title equals or resembles a submitted application's (Jaccard >=
// duplicateCheck.flagSimilarity) or another lead's (>= leadFlagSimilarity), with no shared job id or canonical URL,
// is only flagged: the posting is reviewed as usual and the coordinator compares it before an apply batch. Titles are
// compared as titleTokens without the configured noise words, years, and the words of both company names. Callers do
// not ask about a posting already settled as a confirmed duplicate. Returns [] without a duplicateCheck block.
const OPEN_LEAD_STATUSES = ['lead', 'prepared'];
export function suspectIndex(db, { companyAliases } = {}) {
  const byCompany = new Map();
  const rows = statement(db, `SELECT id,company,role,status,applied_at FROM applications WHERE ${SUBMITTED_SQL} OR status IN (${OPEN_LEAD_STATUSES.map(() => '?').join(',')}) ORDER BY created_at,id`)
    .all(...SUBMITTED_STATUSES, ...OPEN_LEAD_STATUSES);
  for (const row of rows) {
    const key = companyKey(row.company, companyAliases);
    if (!key) continue;
    if (!byCompany.has(key)) byCompany.set(key, []);
    byCompany.get(key).push({ ...row, submitted: SUBMITTED_STATUSES.includes(row.status) || Boolean(row.applied_at) });
  }
  return { byCompany };
}

export function flagTitleTokens(title, { noise = [], companies = [] } = {}) {
  const drop = new Set([...noise.flatMap((word) => [...titleTokens(word)]), ...companies.flatMap((name) => [...titleTokens(name)])]);
  return new Set([...titleTokens(title)].filter((token) => !drop.has(token) && !/^(?:19|20)\d\d$/.test(token)));
}
const jaccard = (a, b) => {
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const token of a) if (b.has(token)) shared += 1;
  return shared / (a.size + b.size - shared);
};

// An identical normalised title (titleTokens, before noise removal) is always 1. When either side's filtered word set is
// empty (a title made only of noise words and a year, "Summer Internship Program 2027"), the unfiltered normalised
// titles are compared instead, so such a title is never invisible to the check.
const sameSet = (a, b) => a.size === b.size && [...a].every((item) => b.has(item));
export function flagSimilarity(left, right, { noise = [], companies = [] } = {}) {
  const rawLeft = titleTokens(left); const rawRight = titleTokens(right);
  if (rawLeft.size && sameSet(rawLeft, rawRight)) return 1;
  const a = flagTitleTokens(left, { noise, companies }); const b = flagTitleTokens(right, { noise, companies });
  return a.size && b.size ? jaccard(a, b) : jaccard(rawLeft, rawRight);
}

export function suspectedDuplicates(db, record, { identityOptions = {}, duplicateCheck, index, exclude = [] } = {}) {
  if (!duplicateCheck) return [];
  const companyAliases = identityOptions.companyAliases;
  const key = companyKey(record.company ?? '', companyAliases);
  if (!key || !record.title) return [];
  index ??= suspectIndex(db, { companyAliases });
  const skip = new Set(exclude.filter(Boolean));
  const noise = duplicateCheck.flagTitleNoiseWords ?? [];
  const result = [];
  for (const app of index.byCompany.get(key) ?? []) {
    if (skip.has(app.id)) continue;
    if (!app.submitted && !OPEN_LEAD_STATUSES.includes(app.status)) continue;
    const companies = [record.company ?? '', app.company ?? ''];
    const similarity = flagSimilarity(record.title, app.role, { noise, companies });
    const threshold = app.submitted ? duplicateCheck.flagSimilarity ?? 0.6 : duplicateCheck.leadFlagSimilarity ?? 1;
    if (similarity > 0 && similarity >= threshold) result.push({ applicationId: app.id, status: app.status, similarity: Math.round(similarity * 1000) / 1000 });
  }
  return result.sort((a, b) => b.similarity - a.similarity || String(a.applicationId).localeCompare(String(b.applicationId)));
}
// A suspect whose normalised title is the same as a submitted
// application's (flagSimilarity 1 with the configured noise words, and no conflicting year) is not queued: delivery
// holds it for review (code SAME_TITLE_HOLD) until the user resolves it. It is never withdrawn or merged on the title
// alone (root cause 5 of plan 2026-11-10 stands). A year in both titles must be the same year.
export const SAME_TITLE_HOLD = 'same_title_submitted';
const yearsOf = (title) => new Set([...titleTokens(title)].filter((token) => /^(?:19|20)\d\d$/.test(token)));
export function sameProgramTitle(left, right, { noise = [], companies = [] } = {}) {
  if (flagSimilarity(left, right, { noise, companies }) < 1) return false;
  const a = yearsOf(left); const b = yearsOf(right);
  return !a.size || !b.size || sameSet(a, b);
}
// Submitted applications with the same company and normalised title as `record` ({ company, title }), minus
// `cleared` (ids the user already resolved as a different role). [] without a duplicateCheck block.
export function sameTitleSubmitted(db, record, { identityOptions = {}, duplicateCheck, index, exclude = [], cleared = [] } = {}) {
  if (!duplicateCheck) return [];
  const companyAliases = identityOptions.companyAliases;
  const key = companyKey(record.company ?? '', companyAliases);
  if (!key || !record.title) return [];
  index ??= suspectIndex(db, { companyAliases });
  const skip = new Set([...exclude, ...cleared].filter(Boolean));
  const noise = duplicateCheck.flagTitleNoiseWords ?? [];
  return (index.byCompany.get(key) ?? []).filter((app) => app.submitted && !skip.has(app.id)
    && sameProgramTitle(record.title, app.role, { noise, companies: [record.company ?? '', app.company ?? ''] })).map((app) => app.id);
}
// Handshake (2026-12-09): a campus-board link (<school>.joinhandshake.com/jobs/<id>) carries Handshake's id, never the
// employer's, so a Handshake lead never shares a key with the application the user submitted on the employer's site.
// It is the same role as a submitted application of the same company (alias map applied) when
//   - officialId / officialUrl (the employer's job id or posting link, read from the Handshake page) gives a confirmed
//     key of a submitted application (submittedDuplicate): match 'official_id'; or
//   - without an employer id, the normalised titles are equal (sameProgramTitle with duplicateCheck's noise words) and so is the term: the same
//     season words and the same years, or neither title naming any: match 'same_title_term'.
// Only Handshake links: elsewhere a same-title hit stays a hold or a flag (root cause 5 of plan 2026-11-10).
// policy: the gate policy (companyAliases, duplicateCheck). Returns { applicationId, match } or null.
export const isHandshakeUrl = (value) => /(^|\.)joinhandshake\.com$/i.test(parseUrl(String(value ?? ''))?.hostname ?? '');
const SEASONS = new Map([['spring', 'spring'], ['summer', 'summer'], ['fall', 'fall'], ['autumn', 'fall'], ['winter', 'winter']]);
const termOf = (title) => new Set([...titleTokens(title)].map((token) => SEASONS.get(token) ?? (/^(?:19|20)\d\d$/.test(token) ? token : null)).filter(Boolean));
export function handshakeDuplicate(db, record, { policy = {}, officialId = null, officialUrl = null, exclude = [] } = {}) {
  if (!isHandshakeUrl(record.url) || !record.company || !record.title) return null;
  const identity = identityOptionsOf(policy);
  const skip = new Set(exclude.filter(Boolean));
  if (officialId || officialUrl) {
    const hit = submittedDuplicate(db, { company: record.company, title: record.title, externalId: officialId ? String(officialId).trim() : null, url: officialUrl ?? null }, identity);
    // A named employer id decides: no title fallback when it matches no submitted application.
    return hit && !skip.has(hit.applicationId) ? { applicationId: hit.applicationId, match: 'official_id' } : null;
  }
  const key = companyKey(record.company, identity.companyAliases);
  const noise = policy.duplicateCheck?.flagTitleNoiseWords ?? [];
  const term = termOf(record.title);
  const app = (suspectIndex(db, { companyAliases: identity.companyAliases }).byCompany.get(key) ?? []).find((item) => item.submitted && !skip.has(item.id)
    && sameProgramTitle(record.title, item.role, { noise, companies: [record.company, item.company ?? ''] }) && sameSet(term, termOf(item.role)));
  return app ? { applicationId: app.id, match: 'same_title_term' } : null;
}
export const SUSPECTED_FLAG = 'suspected_duplicate:';
export const suspectedFlags = (list) => list.map((item) => `${SUSPECTED_FLAG}${item.applicationId}`);

export function bindApplication(db, applicationId, { now, companyAliases, jobIdFormats } = {}) {
  const app = statement(db, 'SELECT * FROM applications WHERE id=?').get(applicationId);
  if (!app) throw new Error('Application not found');
  const record = applicationRecord(app);
  const aliases = aliasesFor(record, { companyAliases, jobIdFormats });
  const prior = statement(db, 'SELECT id FROM postings WHERE application_id=? AND merged_into IS NULL').get(applicationId);
  const explicit = app.external_id?.startsWith('posting:') ? effective(db, app.external_id.slice(8)) : null;
  const resolved = prior || explicit ? { postingId: prior?.id ?? explicit.id, created: false } : resolvePosting(db, record, { now, companyAliases, jobIdFormats, applicationId });
  let postingId = resolved.postingId;
  let created = resolved.created;
  const initial = effective(db, postingId);
  if (initial.application_id && initial.application_id !== applicationId) {
    postingId = newPosting(db, record, now); created = true;
  }
  statement(db, 'UPDATE postings SET application_id=?,updated_at=? WHERE id=?').run(applicationId, now, postingId);
  const duplicates = [...new Map(aliases.map((a) => owned(db, a.alias)).filter((posting) => posting && posting.id !== postingId && posting.application_id
    && !differentAtsIds(authority(db, posting.id), aliases) && !contradicts(authority(db, posting.id), aliases)).map((posting) => [posting.id, posting])).values()];
  if (duplicates.length) {
    for (const a of aliases) if (!owned(db, a.alias)) statement(db, 'INSERT INTO posting_aliases (alias,posting_id,kind,created_at) VALUES (?,?,?,?)').run(a.alias, postingId, a.kind, now);
    resolveApplicationDuplicates(db, [...duplicates, effective(db, postingId)], now, { companyAliases, jobIdFormats });
    return { postingId, action: created ? 'created' : 'bound' };
  }
  const reconciled = reconcileAliases(db, postingId, aliases, { now, companyAliases, jobIdFormats });
  if (reconciled.action === 'quarantined') return { postingId, action: 'conflict' };
  postingId = effective(db, postingId).id;
  return { postingId, action: created ? 'created' : 'bound' };
}

export function duplicateGroups(db, { since, companyAliases, jobIdFormats } = {}) {
  const apps = statement(db, 'SELECT * FROM applications').all();
  const parents = new Map(apps.map((app) => [app.id, app.id]));
  const root = (id) => { while (parents.get(id) !== id) id = parents.get(id); return id; };
  const keys = new Map();
  const postings = new Map();
  for (const app of apps) {
    const ids = statement(db, 'SELECT id FROM postings WHERE application_id=?').all(app.id).map((p) => effective(db, p.id)?.id).filter(Boolean);
    if (app.external_id?.startsWith('posting:') && effective(db, app.external_id.slice(8))) ids.push(effective(db, app.external_id.slice(8)).id);
    postings.set(app.id, [...new Set(ids)]);
    const aliases = aliasesFor(applicationRecord(app), { companyAliases, jobIdFormats });
    for (const id of ids) aliases.push(...statement(db, 'SELECT alias,kind FROM posting_aliases WHERE posting_id=?').all(id));
    for (const item of aliases.filter((a) => ['req', 'company_req', 'url'].includes(a.kind))) {
      if (keys.has(item.alias)) parents.set(root(app.id), root(keys.get(item.alias)));
      else keys.set(item.alias, app.id);
    }
  }
  const groups = new Map();
  for (const app of apps) {
    const id = root(app.id);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(app);
  }
  return [...groups.values()].filter((group) => group.length > 1).map((group) => ({
    key: [...keys].find(([, id]) => root(id) === root(group[0].id))?.[0] ?? group[0].id,
    applicationIds: group.map((a) => a.id).sort(), postingIds: [...new Set(group.flatMap((a) => postings.get(a.id)))].sort(),
    historical: Boolean(since) && group.every((app) => Date.parse(app.created_at) < Date.parse(since)),
  }));
}

// Startup reconciliation of identity holds written before C9: when the authoritative ids prove one
// requisition (same tenant id, with or without a prefix) the held posting is bound to its partner (a
// settled partner keeps its decision); otherwise both stay separate and the held one is judged on its own.
export function resolveIdentityConflicts(db, { now, companyAliases, jobIdFormats } = {}) {
  const result = { bound: [], separated: [] };
  for (const row of statement(db, "SELECT posting_id FROM reviews WHERE state='held' AND code='identity_conflict'").all()) {
    const id = row.posting_id;
    const partners = statement(db, "SELECT CASE WHEN left_id=? THEN right_id ELSE left_id END other FROM posting_links WHERE kind='conflict' AND (left_id=? OR right_id=?)").all(id, id, id)
      .map((link) => effective(db, link.other)).filter((posting) => posting && posting.id !== id);
    const own = authority(db, id).map((item) => canonicalId(item.alias));
    const same = partners.find((partner) => authority(db, partner.id).some((item) => own.includes(canonicalId(item.alias))));
    if (same) {
      const aliases = statement(db, 'SELECT alias,kind FROM posting_aliases WHERE posting_id=?').all(same.id);
      const outcome = reconcileAliases(db, id, aliases, { now, companyAliases, jobIdFormats, linkSiblings: false });
      if (outcome.action === 'bound') { result.bound.push({ postingId: id, boundTo: same.id }); continue; }
    }
    markReview(db, id, { now, state: 'due' });
    result.separated.push({ postingId: id });
  }
  return result;
}
