import { createHash, randomUUID } from 'node:crypto';
import { aliasesFor, canonicalUrl, resolvePosting, postingCandidates, submittedApplicationIndex, submittedDuplicate, identityOptionsOf, suspectIndex, suspectedDuplicates, suspectedFlags } from './identity.mjs';
import { classifyRole, CERTAIN_DROP_CODES } from './classify.mjs';
import { EVIDENCE_DROP_CODES, SIGNAL_DROP_CODES, SUBMITTED_STATUSES } from './contract.mjs';
import { redact } from '../runtime/redact.mjs';
import { assertScanOwner } from './scan-lease.mjs';
import { currentRecordReader, latestSightings, postingEvidenceHash, settledEvidenceHash, storeSettledEvidence } from './membership.mjs';
import { userDecided, userLoggedPostings } from '../review/ownership.mjs';
import { autoReopenAllowed } from '../review/reopen-policy.mjs';
import { listingKeyOf } from '../scan/listing-key.mjs';
import { DETAIL_SKIPPING_SOURCES, listingSignature, mergedSignature, signatureMatches } from './seen.mjs';
import { openQuarantine, recoverQuarantined, rememberQuarantined } from './quarantine.mjs';
import { statement } from '../storage/statements.mjs';

const hash = (value) => createHash('sha256').update(value).digest('hex');
const stable = (value) => Array.isArray(value) ? value.map(stable) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, stable(value[key])])) : value;

// Drops that one record decides with certainty. The classifier may mark any outcome itself
// (`certainDrop: true|false`); these codes are the default when it does not.
// The classifier owns the list (company_small included: a company known to be small is a certain drop).
export const DEFAULT_CERTAIN_DROP_CODES = CERTAIN_DROP_CODES;
// Settlements that only say the posting left the board. A later listing is a relist.
const DELIST_CODES = new Set(['delisted', 'closed_verified']);
const EVIDENCE_CODES = new Set(EVIDENCE_DROP_CODES);

function quarantine(db, record, reason, now) {
  const payload = redact(JSON.stringify({ reason, record }));
  const id = `quarantine:${hash(payload)}`;
  statement(db, `INSERT OR IGNORE INTO postings (id,company,title,first_seen,last_seen,listed,created_at,updated_at)
    VALUES (?,'','Quarantined record',?,?,0,?,?)`).run(id, now, now, now, now);
  if (!statement(db, "SELECT 1 FROM review_log WHERE posting_id=? AND kind='error' AND payload_json=?").get(id, payload)) {
    statement(db, "INSERT INTO review_log (posting_id,at,stage,kind,payload_json) VALUES (?,?,'scan','error',?)").run(id, now, payload);
  }
}

// The first review-worthy current record of the same posting (merge members included) from another
// source or partition, if any. Older observations do not count: the source has since changed them.
function reviewElsewhere(db, postingId, record, options, reader, cache, { fallback }) {
  const members = reader.members(postingId);
  const self = [postingId, record.source, record.partition];
  if (!reader.hasOther(members, self)) return null;
  cache.latest ??= latestSightings(db).latest;
  for (const row of reader.records(members, cache.latest, { skip: self, fallback })) {
    const other = classifyRole(JSON.parse(row.fields_json), options);
    if (other.kind === 'review') return other;
  }
  return null;
}

// Indexes an ingest needs, read once per scan run and kept current by every batch of that run.
// Batches of one run see each other's postings; another writer's change between batches can
// at most delay a maybe_same link or a same-program submission match to the next run.
// Plan 2026-11-10: identity uses the policy's aliases and verified job-id URL formats; a review-worthy posting is also
// compared with submitted applications and open leads of the same company (suspected_duplicate flag only).
export const DUPLICATE_CHECK_MISSING = 'duplicateCheck missing in company-overrides.json: no configured job-id URL formats, no suspected-duplicate flags';
export function createIngestContext(db, { policy = {} } = {}) {
  const identity = identityOptionsOf(policy);
  const companyAliases = identity.companyAliases;
  return {
    companyAliases,
    identity,
    candidates: postingCandidates(db, { companyAliases }),
    submitted: submittedApplicationIndex(db, identity),
    suspects: policy.duplicateCheck ? suspectIndex(db, { companyAliases }) : null,
    userLogged: userLoggedPostings(db),
    latest: null, // built on first need, then maintained per sighting
  };
}

// Evidence never reopens a posting whose linked application (any merge member) is withdrawn, by anyone and for any
// reason, or skipped by the user or a legacy import.
function evidenceBlocked(db, members) {
  return statement(db, `SELECT 1 FROM postings p JOIN applications a ON a.id=p.application_id WHERE p.id IN (SELECT value FROM json_each(?))
    AND (a.status='withdrawn' OR a.skip_owner IN ('user','legacy')) LIMIT 1`).get(JSON.stringify(members)) != null;
}

function effectiveId(db, id) {
  const seen = new Set();
  while (id && !seen.has(id)) {
    seen.add(id);
    const row = statement(db, 'SELECT id,merged_into FROM postings WHERE id=?').get(id);
    if (!row) return null;
    if (!row.merged_into) return row.id;
    id = row.merged_into;
  }
  return null;
}

const isCertainDrop = (classification) => classification.kind === 'drop'
  && (classification.certainDrop ?? DEFAULT_CERTAIN_DROP_CODES.includes(classification.code));

// Read-only preflight: may this record be counted without writing a row? Only when it is a
// certain drop (or an unlisted Simplify listing) and either nothing is known about it, or it
// is a posting already settled as the same drop that no application or user decision touches.
// Everything else, including any alias owned by another posting or an unowned new alias for a
// known posting, takes the full path. With every alias owned by one posting, no identity
// conflict can arise. Returns null (full path) or { known: postingId | null }.
function countOnly(db, record, classification, context) {
  const unlistedListing = record.source === 'simplify' && record.listed === false;
  const certain = isCertainDrop(classification);
  if (!certain && !unlistedListing) return null;
  const owners = new Set();
  let unowned = 0;
  const identity = context.identity ?? { companyAliases: context.companyAliases };
  for (const { alias } of aliasesFor(record, identity)) {
    const hit = statement(db, 'SELECT posting_id FROM posting_aliases WHERE alias=?').get(alias);
    if (!hit) { unowned += 1; continue; }
    owners.add(effectiveId(db, hit.posting_id) ?? hit.posting_id);
  }
  if (submittedDuplicate(db, record, { ...identity, index: context.submitted })) return null;
  if (!owners.size) return { known: null };
  if (owners.size > 1 || unowned || !certain) return null;
  const [id] = owners;
  const posting = statement(db, 'SELECT id,application_id FROM postings WHERE id=?').get(id);
  const review = statement(db, 'SELECT state,decision,code,hold_owner,flags_json FROM reviews WHERE posting_id=?').get(id);
  if (!posting || posting.application_id || !review) return null;
  if (review.state !== 'done' || review.decision !== 'dropped' || review.code !== classification.code || review.hold_owner) return null;
  if (JSON.parse(review.flags_json ?? '[]').includes('manual')) return null;
  if (context.userLogged.has(id)) return null;
  return { known: id };
}

// `seen` (plan 2026-11-14 v2, incremental nightly; rule refresh plan 2026-11-17): { skip, rulesHash }. Every valid record's listing key (listing-key.mjs) is
// recorded in seen_ids in this batch's transaction; with `skip`, a record whose key was already recorded for this
// list is skipped before classification (no observation, sighting or last_seen) and counted as skippedKnown.
// `new` counts the keys this batch recorded for the first time. Without `seen` nothing is recorded or skipped.
export function ingestBatch(db, { runId, source, partition, records, now, policy = {}, profile, runOwner, context, seen }) {
  const startedAt = performance.now();
  const counts = { observed: 0, stored: 0, countedOnly: 0, countedOnlyBy: {}, newPostings: 0, reused: 0, dropped: {}, review: 0, quarantined: 0, skippedKnown: 0, deferredChanged: 0, new: 0, elapsedMs: 0 };
  db.exec('BEGIN IMMEDIATE');
  try {
    if (runOwner) assertScanOwner(db, runId, runOwner);
    // Built once per scan run when the caller passes a context; one batch otherwise.
    context ??= createIngestContext(db, { policy });
    const { candidates, submitted, userLogged } = context;
    const identity = context.identity ?? identityOptionsOf(policy);
    const reader = currentRecordReader(db);
    const touchPartition = statement(db, `INSERT INTO posting_partitions(posting_id,source,partition,last_seen) VALUES (?,?,?,?)
      ON CONFLICT(posting_id,source,partition) DO UPDATE SET last_seen=MAX(last_seen,excluded.last_seen)`);
    // Keys known before this batch, per source of this list (read once): listing id → { signature, rulesHash }.
    const known = new Map();
    const knownOf = (recordSource) => {
      // A list marked as fully read under other rules loses that mark the moment this batch classifies rows under these
      // rules (same transaction): a later return to the old rules must not bring back its early stop over ids stamped
      // here.
      if (!known.has(recordSource) && seen?.rulesHash != null) {
        statement(db, 'UPDATE seen_baselines SET rules_hash=NULL WHERE source=? AND partition=? AND rules_hash IS NOT NULL AND rules_hash<>?').run(recordSource, partition, seen.rulesHash);
      }
      if (!known.has(recordSource)) known.set(recordSource, new Map(statement(db, 'SELECT listing_id,signature,rules_hash FROM seen_ids WHERE source=? AND partition=?')
        .all(recordSource, partition).map((row) => [row.listing_id, { signature: row.signature, rulesHash: row.rules_hash }])));
      return known.get(recordSource);
    };
    const remember = seen ? statement(db, 'INSERT OR IGNORE INTO seen_ids (source,partition,listing_id,url,first_seen_at,first_run_id) VALUES (?,?,?,?,?,?)') : null;
    // Plan 2026-11-17: every enumerated row marks its id as present; a classified row stamps the rules it was classified
    // under, its signature and its posting; a deferred row clears its rules hash so the next run reads it with details.
    const unmarkList = seen ? statement(db, 'UPDATE seen_baselines SET rules_hash=NULL WHERE source=? AND partition=?') : null;
    const recordSizeDrop =statement(db, 'INSERT OR IGNORE INTO scan_size_drops (company,first_dropped_at) VALUES (?,?)');
    const touchSeen = seen ? statement(db, 'UPDATE seen_ids SET last_seen_at=?,last_run_id=? WHERE source=? AND partition=? AND listing_id=?') : null;
    const deferSeen = seen ? statement(db, 'UPDATE seen_ids SET rules_hash=NULL,last_seen_at=?,last_run_id=? WHERE source=? AND partition=? AND listing_id=?') : null;
    const stampSeen = seen ? statement(db, `UPDATE seen_ids SET signature=?,rules_hash=?,posting_id=COALESCE(?,posting_id),last_seen_at=?,last_run_id=?
      WHERE source=? AND partition=? AND listing_id=?`) : null;
    // Open quarantined rows of this list, read once per source: a valid row with the same key closes one.
    const quarantinedKeys = new Map();
    const quarantinedOf = (recordSource) => {
      if (!quarantinedKeys.has(recordSource)) quarantinedKeys.set(recordSource, new Set(openQuarantine(db, recordSource, partition).map((row) => row.row_key)));
      return quarantinedKeys.get(recordSource);
    };
    for (const raw of records) {
      counts.observed += 1;
      // The listing id is the seen key only: it is not part of the stored record or its content hash, so adding it
      // changes no observation.
      const { listingId: ignoredListingId, ...fieldsOnly } = raw ?? {};
      const record = { ...fieldsOnly, source: raw?.source ?? source, partition };
      const invalid = record.invalid || (!record.title?.trim() ? 'missing title' : !canonicalUrl(record.url) ? 'missing http(s) URL' : null);
      if (invalid) {
        quarantine(db, record, invalid, now);
        // Only a scan's own read keeps a row open: a browser read holds just the rows a person searched for.
        if (seen) rememberQuarantined(db, { source: record.source, partition, record: { ...record, listingId: raw?.listingId }, reason: invalid, now, runId });
        counts.quarantined += 1;
        continue;
      }
      if (seen) {
        const rowKey = listingKeyOf(raw ?? {});
        if (rowKey && quarantinedOf(record.source).delete(rowKey)) recoverQuarantined(db, { source: record.source, partition, rowKey, now, runId });
      }
      // Plan 2026-11-17: a known id is skipped only when it was classified under the current rules and its listing
      // signature is unchanged. A changed id of a detail-skipping source that was handed to the provider as known may
      // have arrived without its details: it is deferred (skipped tonight, read with details next run).
      let stamp = null;
      if (seen) {
        const key = listingKeyOf(raw ?? {});
        if (key) {
          const previous = knownOf(record.source).get(key);
          const signature = listingSignature(record);
          const current = Boolean(previous) && seen.rulesHash != null && previous.rulesHash === seen.rulesHash;
          if (seen.skip && current && signatureMatches(previous.signature, signature)) {
            touchSeen.run(now, runId ?? null, record.source, partition, key);
            counts.skippedKnown += 1;
            continue;
          }
          if (seen.skip && current && previous.signature && DETAIL_SKIPPING_SOURCES.has(record.source)) {
            deferSeen.run(now, runId ?? null, record.source, partition, key);
            // In the same transaction: the list loses its current-rules mark, so even if this run dies the next one
            // gets no early stop for the list and reaches the deferred id.
            unmarkList.run(record.source, partition);
            counts.skippedKnown += 1;
            counts.deferredChanged += 1;
            continue;
          }
          if (remember.run(record.source, partition, key, canonicalUrl(record.url), now, runId ?? null).changes) counts.new += 1;
          const merged = mergedSignature(previous?.signature ?? null, signature);
          stamp = (postingId) => stampSeen.run(merged, seen.rulesHash ?? null, postingId ?? null, now, runId ?? null, record.source, partition, key);
        }
      }
      const classification = classifyRole(record, { policy, profile });
      // A company the scan dropped as small: if it stops being small, the scan rules hash changes (src/funnel/seen.mjs).
      if (classification.code === 'company_small') recordSizeDrop.run(record.company, now);
      const counted = countOnly(db, record, classification, context);
      if (counted) {
        stamp?.(counted.known);
        counts.countedOnly += 1;
        const key = classification.kind === 'drop' ? classification.code : 'unlisted';
        counts.countedOnlyBy[key] = (counts.countedOnlyBy[key] ?? 0) + 1;
        if (classification.kind === 'drop') counts.dropped[classification.code] = (counts.dropped[classification.code] ?? 0) + 1;
        if (counted.known) {
          // Census membership stays current without an observation or sighting row.
          touchPartition.run(counted.known, record.source, partition, now);
          statement(db, 'UPDATE postings SET last_seen=?,listed=?,updated_at=? WHERE id=?').run(now, record.listed === false ? 0 : 1, now, counted.known);
        }
        continue;
      }
      counts.stored += 1;
      const resolved = resolvePosting(db, record, { now, ...identity, candidates, classification });
      const id = resolved.postingId;
      stamp?.(id);
      if (resolved.created) counts.newPostings += 1;
      const posting = statement(db, 'SELECT * FROM postings WHERE id=?').get(id);
      const application = posting.application_id ? statement(db, 'SELECT * FROM applications WHERE id=?').get(posting.application_id) : null;
      const fields = JSON.stringify(stable(record));
      // A partition is census membership, not a content change for a shared listing.
      const { partition: ignored, ...content } = record;
      const contentHash = hash(JSON.stringify(stable(content)));
      const previous = statement(db, 'SELECT content_hash FROM observations WHERE posting_id=? AND source=? ORDER BY observed_at DESC,rowid DESC LIMIT 1').get(id, record.source);
      const changed = previous && previous.content_hash !== contentHash;
      statement(db, `INSERT OR IGNORE INTO observations (id,posting_id,source,source_id,partition,first_run_id,observed_at,fields_json,completeness_json,listed,content_hash)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(randomUUID(), id, record.source, record.sourceId ?? null, partition, runId, now, fields, JSON.stringify(record.completeness ?? {}), record.listed === false ? 0 : 1, contentHash);
      const observation = statement(db, 'SELECT id FROM observations WHERE posting_id=? AND source=? AND content_hash=?').get(id, record.source, contentHash);
      const sighting = statement(db, `INSERT OR IGNORE INTO observation_sightings (run_id,posting_id,observation_id,source,partition,seen_at) VALUES (?,?,?,?,?,?)`)
        .run(runId, id, observation.id, record.source, partition, now);
      if (sighting.changes && context.latest) {
        let keys = context.latest.get(id);
        if (!keys) context.latest.set(id, keys = new Map());
        keys.set(`${record.source}\0${partition}`, { observationId: observation.id, seenAt: now, rowid: Number(sighting.lastInsertRowid) });
      }
      const old = statement(db, 'SELECT * FROM reviews WHERE posting_id=?').get(id);
      let result = classifyRole(record, { policy, profile, identity: {
        submitted: submittedDuplicate(db, record, { ...identity, index: submitted })
          ?? (application && (SUBMITTED_STATUSES.includes(application.status) || Boolean(application.applied_at))),
        userDeclined: application?.status === 'withdrawn' && application.skip_owner === 'user',
      } });
      // A signal drop judges one record. It never closes a posting another source calls a
      // student role, one the user added by hand, or one with a linked application.
      if (SIGNAL_DROP_CODES.includes(result.code)) {
        const other = reviewElsewhere(db, id, record, { policy, profile }, reader, context, { fallback: old?.state === 'due' });
        if (other || posting.application_id || JSON.parse(old?.flags_json ?? '[]').includes('manual')) {
          result = { ...result, kind: 'review', code: null, lane: other?.lane ?? result.lane };
        }
      }
      if (result.kind === 'reuse') counts.reused += 1;
      else if (result.kind === 'drop') counts.dropped[result.code] = (counts.dropped[result.code] ?? 0) + 1;
      else counts.review += 1;
      for (const linked of resolved.links) result.flags.push(`maybe_same:${linked.postingId}`);
      // Not a confirmed duplicate and to be reviewed: a similar title of the same company is only flagged.
      if (result.kind === 'review') {
        if (policy.duplicateCheck) {
          context.suspects ??= suspectIndex(db, { companyAliases: identity.companyAliases });
          result.flags.push(...suspectedFlags(suspectedDuplicates(db, record, { identityOptions: identity, duplicateCheck: policy.duplicateCheck, index: context.suspects, exclude: [posting.application_id] })));
        } else if (!(counts.warnings ??= []).includes(DUPLICATE_CHECK_MISSING)) counts.warnings.push(DUPLICATE_CHECK_MISSING);
      }
      const reappeared = Date.parse(now) - Date.parse(posting.last_seen) >= (policy.freshness?.reappearAfterDays ?? 14) * 86_400_000;
      // A settled drop whose record now classifies for review. It reopens only with a stored
      // authorization (decide once): a relaxed rule needs an explicit `review rejudge`. A partial
      // location list cannot overrule outside_countries: it may omit the offices that decided it.
      const reopened = old?.state === 'done' && old.decision === 'dropped' && result.kind === 'review' && record.listed !== false
        && (old.code !== 'outside_countries' || record.completeness?.locations === 'complete');
      const stillDelisted = old?.code === 'delisted' && record.listed === false;
      // Decide once: a content change, relisting or reappearance resets only open work. A
      // posting settled only because it left the board is authorized to reopen when it is back.
      const relist = Boolean(old && DELIST_CODES.has(old.code) && record.listed !== false && (!posting.listed || reappeared));
      // Decide once is about rule edits, not new evidence about the posting itself. A system drop decided by the
      // posting's own content (no signal, out of direction, outside the countries) reopens with authorization
      // evidence_changed when the evidence it was settled on (reviews.dep_hashes_json.settledEvidenceHash: every current
      // source record and the location list) differs now. Seeing the settled evidence again (A, B, A) or a rule edit
      // changes nothing: `review rejudge`. A withdrawn or user/legacy-skipped application, or a user decision, blocks it.
      const evidenceCode = old?.state === 'done' && old.decision === 'dropped' && EVIDENCE_CODES.has(old.code);
      let evidenceNow;
      const currentEvidence = () => evidenceNow ??= postingEvidenceHash(db, id, { latest: context.latest ??= latestSightings(db).latest, reader });
      const settledHash = evidenceCode ? settledEvidenceHash(old) : null;
      const evidence = reopened && Boolean(settledHash) && currentEvidence() !== settledHash
        && !evidenceBlocked(db, reader.members(id))
        && !userDecided(db, { ...old, application_id: posting.application_id }, { userLogged });
      const authorization = relist ? 'relist' : evidence ? 'evidence_changed' : null;
      const resetAllowed = autoReopenAllowed({ review: old, application, authorization });
      const renew = old && old.state !== 'leased' && old.hold_owner !== 'user' && !stillDelisted
        && resetAllowed && (reopened || changed || (!posting.listed && record.listed !== false) || reappeared)
        && !userDecided(db, { ...old, application_id: posting.application_id }, { userLogged });
      if (renew && authorization) result.flags.push(`authorization:${authorization}`);
      // Keep unlisted observations in conservation, without creating work for a
      // posting that has never had a review. A later listing can open it normally.
      const canOpen = record.listed !== false || result.kind !== 'review';
      if ((!old && canOpen) || result.code === 'already_submitted' || (old && old.code !== 'identity_conflict' && (result.kind === 'reuse' || renew))) {
        const state = result.kind === 'review' ? 'due' : 'done';
        const decision = result.kind === 'review' ? null : result.kind === 'reuse' ? 'reused' : 'dropped';
        statement(db, `INSERT INTO reviews (posting_id,stage,state,decision,code,lane,flags_json,evidence_json,next_due,first_seen,updated_at)
          VALUES (?,'fetch',?,?,?,?,?,?,?,?,?) ON CONFLICT(posting_id) DO UPDATE SET stage='fetch',state=excluded.state,
          decision=excluded.decision,code=excluded.code,lane=excluded.lane,flags_json=excluded.flags_json,next_due=excluded.next_due,
          evidence_json=CASE WHEN excluded.code='already_submitted' THEN excluded.evidence_json ELSE reviews.evidence_json END,
          lease_owner=NULL,lease_until=NULL,hold_owner=NULL,hold_since=NULL,updated_at=excluded.updated_at`)
          .run(id, state, decision, result.code, result.lane, JSON.stringify(result.flags), JSON.stringify(result.evidence), state === 'due' ? now : null, posting.first_seen, now);
        if (renew && authorization) {
          statement(db, "INSERT INTO review_log (posting_id,at,stage,kind,payload_json) VALUES (?,?,'scan','outcome',?)")
            .run(id, now, JSON.stringify(relist ? { action: 'relisted', authorization: 'relist', previousCode: old.code }
              : { action: 'evidence_reopened', authorization: 'evidence_changed', previousCode: old.code, settledEvidenceHash: settledHash, evidenceHash: currentEvidence(), source: record.source }));
        }
        // A system drop settles on the evidence it saw: once per evidence state.
        if (decision === 'dropped' && EVIDENCE_CODES.has(result.code)) storeSettledEvidence(db, id, currentEvidence());
      } else if (evidenceCode && !settledHash) {
        // Settled before evidence hashes were stored: today's evidence is its baseline, never a reopen.
        storeSettledEvidence(db, id, currentEvidence());
      }
      statement(db, 'UPDATE postings SET last_seen=?,listed=?,updated_at=? WHERE id=?').run(now, record.listed === false ? 0 : 1, now, id);
    }
    db.exec('COMMIT');
    counts.elapsedMs = Math.round(performance.now() - startedAt);
    return counts;
  } catch (error) { if (db.isTransaction) db.exec('ROLLBACK'); throw error; }
}
