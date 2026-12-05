// Seen listings and list baselines (plan 2026-11-14 v2, incremental nightly; tables in migration 010).
//
// Every scan records the listing key (src/scan/listing-key.mjs) of each row it processes. A list (source +
// partition) gets a baseline when a scan finishes with that list read (ok, empty or partial) and its rows recorded.
// From the next scan on, if incremental scanning is enabled, a row whose key that list already recorded is skipped
// before classification. A scan that dies partway records the ids it wrote but no baseline, so a list never
// starts skipping on the strength of an unfinished run.
const keyOf = (source, partition) => `${source}\0${partition}`;
const BASELINE_STATUSES = new Set(['ok', 'empty', 'partial']);

import { createHash } from 'node:crypto';
import { DEFAULT_INCREMENTAL } from '../config/defaults.mjs';
import { listsWithOpenQuarantine } from './quarantine.mjs';

// ---- Rule refresh and listing signatures (plan 2026-11-17, docs/dev/incremental-rule-refresh.md) ----
// Bump when classify/ingest code changes what a row becomes: every known listing is then classified once again.
export const SCAN_RULES_REVISION = 3;
const sha = (value) => createHash('sha256').update(value).digest('hex');
// Canonical form of the scan policy: sorted keys, RegExps as /source/flags, functions dropped, the company-size view
// by its signature() (src/review/company-size.mjs).
function canonical(value) {
  if (value instanceof RegExp) return `/${value.source}/${value.flags}`;
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    if (typeof value.signature === 'function') return canonical(value.signature());
    return Object.fromEntries(Object.keys(value).sort().filter((key) => typeof value[key] !== 'function' && value[key] !== undefined)
      .map((key) => [key, canonical(value[key])]));
  }
  return value;
}
// Every scan input that decides what a row becomes: the scan policy (scanPolicy in src/commands/scan.mjs), the search
// profile and the code revision. A seen listing classified under another hash is classified again when next read.
// A learned company size is not part of it (companySizes signature()): a company the scan dropped as small that stops
// being small releases only its own ids (releaseSizeDrops).
export function scanRulesHash({ policy = {}, profile } = {}) {
  return sha(JSON.stringify(canonical({ revision: SCAN_RULES_REVISION, policy, search: profile?.search ?? null })));
}
// At the start of a scan, inside its lease: every seen id last dropped for a company that is no longer small (large,
// unknown after a size-cache reset, or the size gate off) loses its rules hash and its mark, and each list holding one
// loses its complete-read mark, so the next read classifies those ids again without early stop. A company that only
// becomes small (the review deciding an unknown size) marks nothing: the review settles those postings itself
// (field finding 2026-12-04: hashing such decisions changed the rules hash nearly every night). Returns the companies.
export function releaseSizeDrops(db, policy = {}) {
  const sizes = policy.companySizes;
  const small = (company) => Boolean(sizes?.sizeOf) && sizes.enabled !== false && sizes.sizeOf(company) === 'small';
  const released = db.prepare('SELECT DISTINCT size_drop FROM seen_ids WHERE size_drop IS NOT NULL').all().map((row) => row.size_drop)
    .filter((company) => !small(company));
  if (!released.length) return [];
  const unmarkLists = db.prepare(`UPDATE seen_baselines SET rules_hash=NULL WHERE rules_hash IS NOT NULL AND EXISTS
    (SELECT 1 FROM seen_ids s WHERE s.size_drop=? AND s.source=seen_baselines.source AND s.partition=seen_baselines.partition)`);
  const release = db.prepare('UPDATE seen_ids SET rules_hash=NULL,size_drop=NULL WHERE size_drop=?');
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const company of released) { unmarkLists.run(company); release.run(company); }
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  return released;
}

// Sources whose providers may deliver a known listing without its detail fields (the CareerOps known-listings file).
export const DETAIL_SKIPPING_SOURCES = new Set(['careerops']);
// A Workday list shows a multi-location posting as "3 Locations" (optionally "· Remote") until its detail is read.
const LOCATION_PLACEHOLDER = /^\s*\d+\s+locations?\s*(?:·\s*remote\s*)?$/i;
const locationText = (location) => (typeof location === 'string' ? location.trim() : JSON.stringify(location));
// The listing signature stored with each seen id. A source that always delivers the whole row: the content of the row
// (every field but the partition and the listing id). A detail-skipping source: `core:locations`, core from the fields
// every view delivers (title, company, url, listed), locations from an informative location list or empty.
export function listingSignature(record = {}) {
  const { partition, listingId, ...content } = record ?? {};
  if (!DETAIL_SKIPPING_SOURCES.has(content.source)) return `full:${sha(JSON.stringify(canonical(content)))}`;
  const core = sha(JSON.stringify([content.title ?? '', content.company ?? '', content.url ?? '', content.listed !== false]));
  const locations = (Array.isArray(content.locations) ? content.locations : []).map(locationText).filter(Boolean);
  const informative = locations.length && !locations.every((location) => LOCATION_PLACEHOLDER.test(location));
  return `${core}:${informative ? sha(JSON.stringify([...new Set(locations)].sort())) : ''}`;
}
// Does an incoming signature show the listing unchanged? An empty incoming locations part (detail not read) matches
// any stored one. No stored signature never matches.
export function signatureMatches(stored, incoming) {
  if (!stored || !incoming) return false;
  if (stored.startsWith('full:') || incoming.startsWith('full:')) return stored === incoming;
  const [storedCore, storedLocations = ''] = stored.split(':');
  const [core, locations = ''] = incoming.split(':');
  return storedCore === core && (!locations || locations === storedLocations);
}
// The signature to store after a row was read: an uninformative locations part keeps the stored one.
export function mergedSignature(stored, incoming) {
  if (!stored || incoming.startsWith('full:') || stored.startsWith('full:')) return incoming;
  const [core, locations = ''] = incoming.split(':');
  const [storedCore, storedLocations = ''] = stored.split(':');
  return `${core}:${locations || (storedCore === core ? storedLocations : '')}`;
}

// config.json `scan.incremental` (defaults: DEFAULT_INCREMENTAL; enabled, so a fresh home starts baseline-pending).
export function incrementalSettings(config = {}) {
  const settings = config?.scan?.incremental ?? {};
  if (settings.enabled != null && typeof settings.enabled !== 'boolean') throw new Error('config scan.incremental.enabled must be true or false');
  const early = settings.earlyStop ?? {};
  const providers = early.providers ?? DEFAULT_INCREMENTAL.earlyStop.providers;
  const marginHours = early.marginHours ?? DEFAULT_INCREMENTAL.earlyStop.marginHours;
  if (!Array.isArray(providers) || !providers.every((id) => typeof id === 'string')) throw new Error('config scan.incremental.earlyStop.providers must be a list of provider ids');
  if (!(Number.isFinite(marginHours) && marginHours >= 0)) throw new Error('config scan.incremental.earlyStop.marginHours must be a number of hours >= 0');
  const fullReadAfterDays = early.fullReadAfterDays ?? DEFAULT_INCREMENTAL.earlyStop.fullReadAfterDays;
  if (!fullReadAfterDays || typeof fullReadAfterDays !== 'object' || Array.isArray(fullReadAfterDays)
    || !Object.values(fullReadAfterDays).every((days) => Number.isFinite(days) && days > 0)) {
    throw new Error('config scan.incremental.earlyStop.fullReadAfterDays must map provider ids to a number of days > 0');
  }
  const confirmPages = early.confirmPages ?? DEFAULT_INCREMENTAL.earlyStop.confirmPages;
  if (!(Number.isInteger(confirmPages) && confirmPages >= 1)) throw new Error('config scan.incremental.earlyStop.confirmPages must be an integer >= 1');
  const walk = { ...DEFAULT_INCREMENTAL.earlyStop.nightlyWalk, ...(early.nightlyWalk ?? {}) };
  if (!Array.isArray(walk.providers) || !walk.providers.every((id) => typeof id === 'string')
    || !(Number.isFinite(walk.marginHours) && walk.marginHours >= 0) || !(Number.isInteger(walk.confirmPages) && walk.confirmPages >= 1)
    || !(Number.isInteger(walk.maxPostings) && walk.maxPostings >= 1) || typeof walk.spreadFullReads !== 'boolean') {
    throw new Error('config scan.incremental.earlyStop.nightlyWalk must be { providers: [ids], marginHours >= 0, confirmPages >= 1, maxPostings >= 1, spreadFullReads: true|false }');
  }
  const nightlyWalk = { providers: [...walk.providers], marginHours: walk.marginHours, confirmPages: walk.confirmPages, maxPostings: walk.maxPostings, spreadFullReads: walk.spreadFullReads };
  return { enabled: settings.enabled !== false, earlyStop: { providers: [...providers], marginHours, fullReadAfterDays: { ...fullReadAfterDays }, confirmPages, nightlyWalk } };
}

export function baselinedLists(db) {
  return new Set(db.prepare('SELECT source,partition FROM seen_baselines').all().map((row) => keyOf(row.source, row.partition)));
}

export const listKey = keyOf;

// { partition: Set(listing ids) } for the baselined lists of one source, or null when there are none. With `rulesHash`,
// only ids classified under those rules and with a signature: a stale or deferred id is not known, so the provider
// fetches its details again (plan 2026-11-17).
export function knownListingsOf(db, source, baselines, { rulesHash } = {}) {
  const partitions = [...baselines].filter((key) => key.startsWith(`${source}\0`)).map((key) => key.slice(source.length + 1));
  if (!partitions.length) return null;
  if (rulesHash === undefined) {
    const read = db.prepare('SELECT listing_id FROM seen_ids WHERE source=? AND partition=?');
    return Object.fromEntries(partitions.map((partition) => [partition, new Set(read.all(source, partition).map((row) => row.listing_id))]));
  }
  const read = db.prepare('SELECT listing_id FROM seen_ids WHERE source=? AND partition=? AND rules_hash=? AND signature IS NOT NULL');
  const known = partitions.map((partition) => [partition, new Set(read.all(source, partition, rulesHash).map((row) => row.listing_id))])
    .filter(([, ids]) => ids.size);
  return known.length ? Object.fromEntries(known) : null;
}

// A read that proves every row of the list was enumerated under this run's rules.
const completeRead = (item) => ['ok', 'empty'].includes(item.status) && !item.truncated && !item.capDetected
  && (item.collection == null || item.collection === 'complete');

// Called inside the scan's final transaction. `sources` are the assessed source rows; `ingested` the keys of the
// lists whose batches this run wrote. A list read with no rows needs no batch. With `rulesHash`, a complete read stamps
// the list's rules_hash (early stop may resume); a list with a deferred listing (`deferred`, list keys) is cleared, so
// the next run reads it to its end; any other read keeps the stored value.
export function recordBaselines(db, { runId, now, startedAt = null, sources, ingested, rulesHash, deferred = new Set() }) {
  const write = db.prepare(`INSERT INTO seen_baselines (source,partition,run_id,completed_at,run_started_at,rules_hash) VALUES (?,?,?,?,?,?)
    ON CONFLICT(source,partition) DO UPDATE SET run_id=excluded.run_id,completed_at=excluded.completed_at,run_started_at=excluded.run_started_at,
    rules_hash=CASE WHEN ? THEN excluded.rules_hash ELSE seen_baselines.rules_hash END`);
  const clear = db.prepare('UPDATE seen_baselines SET rules_hash=NULL WHERE source=? AND partition=?');
  let recorded = 0;
  for (const item of sources) {
    if (!item.partition || item.partition === 'all' || !BASELINE_STATUSES.has(item.status)) continue;
    if (!ingested.has(keyOf(item.source, item.partition)) && Number(item.rawCount ?? item.count ?? 0) > 0) continue;
    const isDeferred = deferred.has(keyOf(item.source, item.partition));
    const stamp = rulesHash != null && !isDeferred && completeRead(item);
    write.run(item.source, item.partition, runId, now, startedAt, stamp ? rulesHash : null, stamp || isDeferred ? 1 : 0);
    recorded += 1;
  }
  for (const key of deferred) {
    const split = key.indexOf('\0');
    clear.run(key.slice(0, split), key.slice(split + 1));
  }
  return recorded;
}

// Watermarks (plan v3.1 step 8'): { partition: ISO } of one source's baselined lists, or null when there are none.
// With `rulesHash`, only lists whose last complete read was under these rules (plan 2026-11-17).
export function watermarksOf(db, source, baselines, { rulesHash } = {}) {
  const current = rulesHash === undefined ? null
    : new Set(db.prepare('SELECT partition FROM seen_baselines WHERE source=? AND rules_hash=?').all(source, rulesHash).map((row) => row.partition));
  // A list with an open quarantined row is read to its end, so the row is met again (plan 2026-11-18).
  const quarantined = listsWithOpenQuarantine(db);
  const rows = db.prepare('SELECT partition,completed_at FROM list_watermarks WHERE source=?').all(source)
    .filter((row) => baselines.has(keyOf(source, row.partition)) && (!current || current.has(row.partition)) && !quarantined.has(keyOf(source, row.partition)));
  return rows.length ? Object.fromEntries(rows.map((row) => [row.partition, row.completed_at])) : null;
}

// The read plan stored with each watermark (migration 016): { partition: { streams: [..] | null, fullReadAt: ISO | null } }
// for the partitions in `watermarks` (watermarksOf), or null when there are none.
export function readPlansOf(db, source, watermarks) {
  const partitions = Object.keys(watermarks ?? {});
  if (!partitions.length) return null;
  const read = db.prepare('SELECT read_plan,full_read_at FROM list_watermarks WHERE source=? AND partition=?');
  const parse = (text) => { try { const value = JSON.parse(text); return Array.isArray(value) ? value.map(String) : null; } catch { return null; } };
  return Object.fromEntries(partitions.map((partition) => {
    const row = read.get(source, partition);
    return [partition, { streams: row?.read_plan == null ? null : parse(row.read_plan), fullReadAt: row?.full_read_at ?? null }];
  }));
}

const WATERMARK_COLLECTIONS = new Set(['complete', 'early_stopped']);
// Inside the scan's final transaction, after every batch of the run was committed with its seen ids: a list whose
// provider reported complete or early_stopped for every search stream (and that is neither failed nor truncated)
// moves its watermark to the run's start, with the read's plan. page_failed, ceiling, an error or a missing status keep the old one.
export function advanceWatermarks(db, { runId, startedAt, sources, ingested }) {
  // The read's plan (item.readPlan, the provider's query streams) replaces the stored one; a read that reports none
  // clears it. Only a complete read moves full_read_at.
  const write = db.prepare(`INSERT INTO list_watermarks (source,partition,completed_at,run_id,read_plan,full_read_at) VALUES (?,?,?,?,?,?)
    ON CONFLICT(source,partition) DO UPDATE SET completed_at=excluded.completed_at,run_id=excluded.run_id,read_plan=excluded.read_plan,
    full_read_at=COALESCE(excluded.full_read_at,list_watermarks.full_read_at)`);
  let advanced = 0;
  const quarantined = listsWithOpenQuarantine(db);
  for (const item of sources) {
    if (quarantined.has(keyOf(item.source, item.partition))) continue;
    if (!WATERMARK_COLLECTIONS.has(item.collection) || item.truncated || item.capDetected || !['ok', 'empty'].includes(item.status)) continue;
    if (!ingested.has(keyOf(item.source, item.partition)) && Number(item.rawCount ?? item.count ?? 0) > 0) continue;
    const plan = Array.isArray(item.readPlan) ? JSON.stringify(item.readPlan.map(String)) : null;
    write.run(item.source, item.partition, startedAt, runId, plan, item.collection === 'complete' ? startedAt : null);
    advanced += 1;
  }
  return advanced;
}

// The listing urls a list has recorded, for a browser read that wants to skip opening known postings.
export function knownListingUrls(db, { source, partition }) {
  return db.prepare('SELECT listing_id,url FROM seen_ids WHERE source=? AND partition=? ORDER BY listing_id').all(source, partition).map((row) => ({ id: row.listing_id, url: row.url }));
}
