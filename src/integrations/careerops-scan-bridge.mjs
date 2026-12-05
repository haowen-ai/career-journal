#!/usr/bin/env node
// Built-in read-only scan bridge for a pinned CareerOps checkout that does not ship its
// own career-journal-adapter.mjs. It runs CareerOps's own `scan.mjs --dry-run --json`
// inside the CareerOps root and prints the role list of the bridge contract
// (docs/integrations/careerops-bridge.md). CareerOps code is executed, never copied.
//
// A dry run writes nothing, and the bridge also points the scan history and pipeline at
// a temporary folder, so CareerOps data is never touched. CareerOps's title and location
// filters are tuned for its own pipeline; CAREER JOURNAL filters every role itself, so the
// scan reads a temporary copy of portals.yml whose title filter keeps internship and co-op
// titles and whose location filter is removed. The companies tracked there are unchanged.
//
//   node careerops-scan-bridge.mjs scan     (cwd: the CareerOps root)
//   stdin:  { "action": "scan", "readOnly": true }
//   stdout: { "ok": true, "roles": [...] }

import { executeCareerOpsProcess, installCareerOpsShutdown, MAX_RAW_SCAN_BYTES, parseResultLine, partitionEvent, PARTITION_EVENT, splitLines } from './careerops-process.mjs';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { nativeListingId } from '../scan/listing-key.mjs';
import { createFamilyLimiter, familyOf, familyOfRequest, parseScanFamilies } from './scan-families.mjs';
import { createDetailGate } from './careerops-detail-gate.mjs';

export const WIDE_TITLE_FILTER = Object.freeze([
  'word:intern', 'word:interns', 'stem:internship', 'co-op', 'word:coop', 'stem:apprentice',
  'summer analyst', 'summer associate', 'working student', 'placement', 'word:student', 'stem:fellow',
  'stem:residen', 'graduate program', 'early career', 'university program', 'campus program', 'currently enrolled', 'class of',
]);

const REPLACED_SECTIONS = new Set(['title_filter', 'location_filter']);
const MAX_FIELD_CHARS = 4000;
const IDENTITY_FIELDS = new Set(['id', 'sourceId', 'source', 'company', 'company_name', 'title', 'url',
  'applyUrl', 'hostedUrl', 'jobUrl', 'location', 'locations', 'requisitionId', 'jobReqId', 'partition', 'listingId', 'externalId']);

// What CAREER JOURNAL knows about each baselined list (src/scan/sources/careerops.mjs writes it):
// { known: { partition: [ids] }, watermarks: { partition: ISO }, readPlans: { partition: { streams, fullReadAt } },
// earlyStop: { providers, marginHours, fullReadAfterDays, confirmPages }, elapsed: { name: ms }, detailScreen: { screen, database } (careerops-detail-gate.mjs) }.
// Returns { known: Map(partition → Set), watermarks: Map(partition → ms), readPlans: Map(partition → { streams, fullReadAt: ms | null }),
// earlyStop, laneWeights: Map(entry name → ms), detailScreen }. No file, nothing known.
export function readIncrementalInput(file) {
  const empty = { known: new Map(), watermarks: new Map(), readPlans: new Map(), earlyStop: null, laneWeights: new Map(), detailScreen: null };
  if (!file) return empty;
  const parsed = JSON.parse(readFileSync(file, 'utf8')) ?? {};
  const known = new Map(Object.entries(parsed.known ?? {}).map(([partition, ids]) => [partition, new Set(Array.isArray(ids) ? ids.map(String) : [])]));
  const watermarks = new Map(Object.entries(parsed.watermarks ?? {}).map(([partition, iso]) => [partition, Date.parse(iso)]).filter(([, ms]) => Number.isFinite(ms)));
  const readPlans = new Map(Object.entries(parsed.readPlans ?? {}).map(([partition, plan]) => {
    const fullReadAt = Date.parse(plan?.fullReadAt ?? '');
    return [partition, { streams: Array.isArray(plan?.streams) ? plan.streams.map(String) : null, fullReadAt: Number.isFinite(fullReadAt) ? fullReadAt : null }];
  }));
  const early = parsed.earlyStop;
  const earlyStop = early && Array.isArray(early.providers) && Number.isFinite(early.marginHours) ? { providers: early.providers.map(String), marginHours: early.marginHours,
    ...(early.fullReadAfterDays && typeof early.fullReadAfterDays === 'object' ? { fullReadAfterDays: early.fullReadAfterDays } : {}),
    ...(Number.isInteger(early.confirmPages) ? { confirmPages: early.confirmPages } : {}),
    ...(early.nightlyWalk && Array.isArray(early.nightlyWalk.providers) && Number.isFinite(early.nightlyWalk.marginHours)
      ? { nightlyWalk: { providers: early.nightlyWalk.providers.map(String), marginHours: early.nightlyWalk.marginHours,
        confirmPages: Number.isInteger(early.nightlyWalk.confirmPages) ? early.nightlyWalk.confirmPages : 2,
        ...(Number.isInteger(early.nightlyWalk.maxPostings) ? { maxPostings: early.nightlyWalk.maxPostings } : {}), spreadFullReads: early.nightlyWalk.spreadFullReads !== false } } : {}) } : null;
  const laneWeights = new Map(Object.entries(parsed.elapsed ?? {}).filter(([, ms]) => Number.isFinite(ms) && ms >= 0));
  return { known, watermarks, readPlans, earlyStop, laneWeights, detailScreen: parsed.detailScreen ?? null };
}

// Providers whose early stop is checked against the stored read plan (they report jobs.readPlan): no stored plan, no
// bound. Workday (career-ops 1.40.0-cj.3) is the only one; an older provider build that reports no plan never gets a
// bound for these lists, so it can never stop on the old rule.
const PLAN_CHECKED_PROVIDERS = new Set(['workday']);
// The bound below which a fully known, date-ordered page may end the read of this list, or null. A provider with a
// fullReadAfterDays limit gets no bound unless the list's last full read (readPlans) is on record and younger than the
// limit: the list is then read to its end, which becomes the new full read (Workday shadow test 2026-12-04).
export function earlyStopBound(providerId, partition, { known, watermarks, earlyStop, readPlans = new Map() }, nowMs = Date.now()) {
  if (!earlyStop || !earlyStop.providers.includes(providerId) || !known.get(partition)?.size) return null;
  const watermark = watermarks.get(partition);
  if (!Number.isFinite(watermark)) return null;
  if (PLAN_CHECKED_PROVIDERS.has(providerId) && !Array.isArray(readPlans.get(partition)?.streams)) return null;
  if (fullReadDueFor(providerId, partition, earlyStop, readPlans, nowMs)) return null;
  return watermark - earlyStop.marginHours * 3_600_000;
}

const DAY_MS = 86_400_000;
// career-ops WORKDAY_TWO_BLOCK_MARK and WORKDAY_WALK_TOO_LONG_MARK (providers/workday.mjs, 1.40.0-cj.5): read-plan
// entries, not query streams. The us-facet:/unlocated: marks (1.40.0-cj.6) travel in the same plan; only the provider reads them.
const TWO_BLOCK_MARK = 'order:two-block';
const WALK_TOO_LONG_MARK = 'order:walk-too-long';
// The night (0 .. nights-1) of a list's weekly full read: a stable hash of the list name.
function fullReadSlot(partition, nights) {
  return Number.parseInt(createHash('sha256').update(String(partition)).digest('hex').slice(0, 8), 16) % nights;
}
// True when a list must be read in full tonight: no full read on record, the last one older than `maxDays`, or (with
// `spread`) tonight is the list's own night of the cycle and its last full read is over half a day old. Spreading by
// list keeps the weekly full reads at about 1/maxDays of the lists per night instead of all on one night.
export function fullReadDue(partition, fullReadAt, maxDays, nowMs = Date.now(), { spread = true } = {}) {
  if (!Number.isFinite(maxDays)) return false;
  if (!Number.isFinite(fullReadAt) || nowMs - fullReadAt > maxDays * DAY_MS) return true;
  if (!spread || nowMs - fullReadAt < DAY_MS / 2) return false;
  const nights = Math.max(1, Math.ceil(maxDays));
  return fullReadSlot(partition, nights) === Math.floor(nowMs / DAY_MS) % nights;
}
function fullReadDueFor(providerId, partition, earlyStop, readPlans, nowMs) {
  const maxDays = earlyStop?.fullReadAfterDays?.[providerId];
  if (!Number.isFinite(maxDays)) return false;
  return fullReadDue(partition, readPlans.get(partition)?.fullReadAt ?? null, maxDays, nowMs, { spread: earlyStop.nightlyWalk?.spreadFullReads !== false });
}

// The nightly incremental read (plan 2026-12-04) for one list, or null when the list must be read with its full plan:
// { beforeMs, confirmPages, maxPostings?, streams? } for a listed provider whose list had a clean read under the current
// rules (a watermark; a rules change drops it) and whose full read is not due. The provider then walks only its
// newest-first stream down to `confirmPages` pages dated before `beforeMs`; no known ids or order are needed. `streams`
// is the list's stored read plan: career-ops 1.40.0-cj.6 reads its us-facet:/unlocated: marks (what the last read's US
// filter discovery learned) and skips that discovery, re-emitting the marks in the plan it reports.
export function nightlyWalkFor(providerId, partition, { watermarks, earlyStop, readPlans = new Map() }, nowMs = Date.now()) {
  const walk = earlyStop?.nightlyWalk;
  if (!walk || !walk.providers.includes(providerId)) return null;
  const watermark = watermarks.get(partition);
  if (!Number.isFinite(watermark)) return null;
  if (!Number.isFinite(earlyStop.fullReadAfterDays?.[providerId])) return null;
  if (fullReadDueFor(providerId, partition, earlyStop, readPlans, nowMs)) return null;
  // A list whose last read saw a dated block after its undated rows: a walk could stop before the second block.
  if (readPlans.get(partition)?.streams?.includes(TWO_BLOCK_MARK)) return null;
  // A list whose last walk passed maxPostings and fell back to its full plan: walked again after its next full read.
  if (readPlans.get(partition)?.streams?.includes(WALK_TOO_LONG_MARK)) return null;
  const streams = readPlans.get(partition)?.streams;
  return { beforeMs: watermark - walk.marginHours * 3_600_000, confirmPages: walk.confirmPages, ...(Number.isInteger(walk.maxPostings) ? { maxPostings: walk.maxPostings } : {}),
    ...(Array.isArray(streams) ? { streams: [...streams] } : {}) };
}

// The stored read plan for a read of a nightly-walk provider that is not a walk (a full read, due or forced by a mark):
// { streams, confirmPages } with the walk's confirmPages, or null. career-ops 1.40.0-cj.7 judges order:two-block by the
// walk's confirm pages and carries a received mark forward when the read does not check the order of the plan's
// streams (a keyword-only plan checks none), so the mark does not drop on every full read.
export function storedPlanFor(providerId, partition, { earlyStop, readPlans = new Map() }) {
  const walk = earlyStop?.nightlyWalk;
  if (!walk || !walk.providers.includes(providerId)) return null;
  const streams = readPlans.get(partition)?.streams;
  return Array.isArray(streams) ? { streams: [...streams], confirmPages: walk.confirmPages } : null;
}

// Rewrites portals.yml text: drops the top-level title_filter and location_filter blocks and
// appends an internship-only title filter. Every other block, including tracked_companies,
// is kept as written.
export function widenPortals(text) {
  const kept = [];
  let skipping = false;
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const key = /^([A-Za-z_][\w-]*)\s*:/.exec(line)?.[1];
    if (key) skipping = REPLACED_SECTIONS.has(key);
    if (!skipping) kept.push(line);
  }
  const filter = ['title_filter:', '  positive:', ...WIDE_TITLE_FILTER.map((term) => `    - ${JSON.stringify(term)}`), '  negative: []'];
  return `${kept.join('\n').replace(/\s*$/, '')}\n\n${filter.join('\n')}\n`;
}

const SUFFIX = /\s+\[(?:Trust: [^\]]*|BLACKLISTED[^\]]*)\]/g;

// Joins the receipt's added_urls (stdout) with the "+ Company | Title | Location" lines the
// scan prints for the same offers, in the same order (stderr in --json mode).
export function parseScanOutput(stdout, stderr) {
  const last = String(stdout ?? '').trim().split('\n').filter(Boolean).at(-1);
  let receipt;
  try { receipt = JSON.parse(last ?? ''); } catch { throw new Error('CareerOps scan printed no JSON receipt'); }
  const urls = Array.isArray(receipt?.added_urls) ? receipt.added_urls : [];
  const lines = String(stderr ?? '').split('\n').map((line) => line.trim()).filter((line) => line.startsWith('+ '));
  if (lines.length !== urls.length) throw new Error(`CareerOps scan listed ${lines.length} offers but returned ${urls.length} links`);
  const roles = [];
  urls.forEach((url, index) => {
    const parts = lines[index].slice(2).replace(SUFFIX, '').split(' | ').map((part) => part.trim());
    if (parts.length < 3) return;
    // CareerOps joins several offices with " | " too, so everything after the title is a location.
    // A title that itself contains " | " is rare and loses its tail to the locations.
    roles.push({
      id: url,
      company: parts[0],
      title: parts[1],
      url,
      locations: parts.slice(2).filter((location) => location && location !== 'N/A'),
      // The receipt date is the scan date, not the posting date, so no posting date is reported.
      postedAt: null,
      description: '',
    });
  });
  return { roles, errors: Array.isArray(receipt.errors) ? receipt.errors.length : 0 };
}

function run(command, args, options) {
  return executeCareerOpsProcess({ command, args, ...options });
}

export async function scanCareerOps(root, { execute = run, env = process.env, timeoutMs } = {}) {
  const portals = env.CAREER_OPS_PORTALS || path.join(root, 'portals.yml');
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'career-journal-careerops-'));
  try {
    const widened = path.join(temporary, 'portals.yml');
    await writeFile(widened, widenPortals(await readFile(portals, 'utf8')));
    const execution = await execute(process.execPath, ['scan.mjs', '--dry-run', '--json'], {
      cwd: root,
      timeoutMs,
      env: {
        ...env,
        CAREER_OPS_ROOT: temporary,
        CAREER_OPS_PORTALS: widened,
        CAREER_OPS_SCAN_HISTORY: path.join(temporary, 'scan-history.tsv'),
        CAREER_OPS_PIPELINE: path.join(temporary, 'pipeline.md'),
      },
    });
    // Exit code 2 means some boards failed; the receipt still lists the rest.
    if (![0, 2].includes(execution.exitCode)) {
      throw new Error(`CareerOps scan exited with ${execution.exitCode}: ${String(execution.stderr ?? '').trim().slice(-1_000)}`);
    }
    return parseScanOutput(execution.stdout, execution.stderr);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

// CareerOps HTTP helpers abort after 10 s; large official boards (Lever's Spotify list is
// about 0.8 MB) sometimes take longer. Calls without their own timeout get this one, and an
// entry can set `timeout_ms` in portals.yml.
export const DEFAULT_ENTRY_TIMEOUT_MS = 30_000;
// Hosts read at the same time when config careerOps.scanConcurrency is not set.
export const DEFAULT_SCAN_CONCURRENCY = 8;
// A transient failure is retried in the same run so one slow response does not drop a board
// for the night. A definite answer (404, a parse error, a missing provider) is not retried.
export const RETRY_DELAYS_MS = Object.freeze([2_000, 5_000]);
const TRANSIENT_MESSAGE = /\babort|\btimed? ?out\b|timeout|fetch failed|socket|network|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|UND_ERR/i;

// A redirect the provider refused (career-ops redirect:'error'; Workday sends a list it will not serve to its outage
// page, wd1 2026-12-05) is a definite answer: the same request is redirected again, so it is not retried.
const REFUSED_REDIRECT = /unexpected redirect/i;

export function isTransientError(error) {
  if (REFUSED_REDIRECT.test(`${error?.message ?? ''} ${error?.cause?.message ?? ''}`)) return false;
  const status = Number(error?.status ?? error?.statusCode);
  if (Number.isInteger(status) && status > 0) return status === 429 || status >= 500;
  return TRANSIENT_MESSAGE.test(`${error?.name ?? ''} ${error?.message ?? ''} ${error?.cause?.code ?? ''} ${error?.cause?.message ?? ''}`);
}

function withEntryTimeout(ctx, entry) {
  const configured = Number(entry.timeout_ms ?? entry.timeoutMs);
  const timeoutMs = Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_ENTRY_TIMEOUT_MS;
  const wrapped = { ...ctx };
  for (const name of ['fetchJson', 'fetchText', 'fetchResponse']) {
    if (typeof ctx?.[name] === 'function') wrapped[name] = (url, opts = {}) => ctx[name](url, { timeoutMs, ...opts });
  }
  return wrapped;
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Default per-fetch ceilings of CareerOps providers (career-ops providers/*.mjs). A list that ends
// exactly at its effective ceiling was cut off silently, so it is reported as `cap`, never as a
// complete census. Entries can raise them: SuccessFactors `max_jobs` (default 1,000), Oracle Cloud
// `max_pages` x 200 (default 25 pages), SmartRecruiters `max_pages` x 100 (default 50 pages),
// Workday `max_pages` x 20, Radancy `max_jobs` (default 2,000), JibeApply `max_pages` x 10 (default 50 pages).
export const PROVIDER_CEILINGS = Object.freeze({ successfactors: 1_000, oraclecloud: 5_000, smartrecruiters: 5_000 });
const PAGE_SIZES = Object.freeze({ oraclecloud: 200, smartrecruiters: 100 });

const positive = (value) => Number.isInteger(Number(value)) && Number(value) > 0 ? Number(value) : null;

// The number of jobs at which a provider stops on its own for this entry, or null when unknown.
export function providerCeiling(providerId, entry = {}, portals = {}) {
  if (providerId === 'workday') {
    const maxPages = positive(entry.max_pages ?? entry.maxPages ?? entry.workday?.max_pages ?? portals.workday?.max_pages) ?? 100;
    return maxPages * 20;
  }
  if (providerId === 'radancy' || providerId === 'successfactors') {
    return positive(entry.max_jobs ?? entry.maxJobs) ?? (providerId === 'radancy' ? 2_000 : PROVIDER_CEILINGS.successfactors);
  }
  if (providerId === 'jibeapply') {
    // 10 jobs per page; max_pages defaults to 50 and is bounded by the provider's 5,000-page cap.
    return Math.min(positive(entry.max_pages ?? entry.maxPages) ?? 50, 5_000) * 10;
  }
  if (PAGE_SIZES[providerId]) {
    const maxPages = positive(entry.max_pages ?? entry.maxPages);
    return maxPages ? maxPages * PAGE_SIZES[providerId] : PROVIDER_CEILINGS[providerId];
  }
  return PROVIDER_CEILINGS[providerId] ?? null;
}

const CAP_LINE = /\btruncat(?:ed|ion)\b|\bpartial (?:result|census)|\b(?:page|result) (?:limit|cap)\b/i;
// The entry a console.error call belongs to: cap warnings are attributed to the entry that printed
// them, also while other entries are fetched beside it.
const entryScope = new AsyncLocalStorage();

// The first http(s) address an entry names, careers page first.
// A provider says it read only part of a list in one of three shapes (CareerOps 1.40
// lib/board-truncation.mjs and its older forks): the canonical `jobs.truncated`, either `true` or
// a structured `{ reason, fetched?, total? }`; or a legacy tag such as `workdayTruncated`,
// `peoplesoftIncomplete` or `capDetected` whose value is `true`, a reason string or an object.
// Returns the reason, or null when the list is complete. `keywordSearch` is a marker, not a tag.
const LEGACY_TRUNCATION_TAG = /^[a-z][A-Za-z0-9]*(?:Truncated|Incomplete|Partial)$|^(?:partial|capDetected)$/;
export function providerTruncation(jobs) {
  if (!Array.isArray(jobs)) return null;
  const reasonOf = (value) => (typeof value === 'string' && value ? value
    : value && typeof value === 'object' && typeof value.reason === 'string' && value.reason ? value.reason : 'incomplete');
  const canonical = jobs.truncated;
  if (canonical === true || (canonical && typeof canonical === 'object')) return reasonOf(canonical);
  for (const [key, value] of Object.entries(jobs)) {
    if (!LEGACY_TRUNCATION_TAG.test(key) || !value) continue;
    if (value === true || typeof value === 'string' || typeof value === 'object') return value === true ? 'incomplete' : reasonOf(value);
  }
  return null;
}

export function entryUrl(entry = {}) {
  for (const key of ['careers_url', 'api', 'url', 'board_url', 'feed_url']) {
    try { const url = new URL(String(entry[key])); if (/^https?:$/.test(url.protocol)) return url.href; } catch { /* not a URL */ }
  }
  return null;
}

// Entries are grouped by the host they read: entries of one host are not fetched at the same time.
export function entryHost(entry = {}) {
  const url = entryUrl(entry);
  return url ? new URL(url).host.toLowerCase() : null;
}

// portals.yml `keyword_search: { terms: [...], min_total: N }` tells every provider that supports it
// to read a board bigger than `min_total` jobs through the site's own keyword search, one query per
// term, instead of paging the whole board. An entry
// keeps its own `keywords` / `keyword_min_total`; `keywords: false` turns the search off for it.
// `keyword_search.providers.<id>.terms` overrides the term list for one provider (Workday's full-text
// search matches "co-op" in almost every posting, so it gets a list without it).
export function withKeywordDefaults(entry = {}, portals = {}, providerId = null) {
  if (entry.keywords === false) { const { keywords, ...rest } = entry; return rest; }
  const defaults = portals?.keyword_search;
  if (!defaults || typeof defaults !== 'object') return entry;
  const out = { ...entry };
  const perProvider = providerId && defaults.providers && typeof defaults.providers === 'object' ? defaults.providers[providerId] : null;
  const terms = Array.isArray(perProvider?.terms) ? perProvider.terms : defaults.terms;
  if (!Array.isArray(entry.keywords) && Array.isArray(terms) && terms.length) out.keywords = terms.map(String);
  // `providers.<id>.min_total` overrides the shared threshold for one provider; 0 means every board of that
  // provider is searched, however small (filter first, then read; Workday rate-limits per IP).
  const minTotal = perProvider && Object.hasOwn(perProvider, 'min_total') ? perProvider.min_total : defaults.min_total;
  if (out.keyword_min_total == null && positive(minTotal)) out.keyword_min_total = positive(minTotal);
  // The site facet values that count as student roles: plain words the providers escape and match as whole
  // words (never a regular expression from configuration, so a bad pattern cannot stall the scan).
  if (out.facet_values == null && Array.isArray(defaults.facet_values) && defaults.facet_values.length) {
    out.facet_values = defaults.facet_values.map((value) => String(value).trim()).filter(Boolean);
  }
  return out;
}

// How a big board was read, for the receipt and for source health: the site's own facet (field and
// values) or a keyword search (terms). Both carry the "keyword search" detail prefix that health uses.
export function searchMeta(search, entry = {}) {
  const boardTotal = Number.isFinite(search.boardTotal) ? search.boardTotal : null;
  const board = boardTotal ?? 'unknown';
  if (search.mode === 'facet' && search.facet && typeof search.facet === 'object') {
    const values = Array.isArray(search.facet.values) ? search.facet.values.map(String) : [];
    return { mode: 'facet', boardTotal, facetName: String(search.facet.name ?? ''), facetValues: values,
      detail: `keyword search (facet ${search.facet.name ?? '?'} = ${values.join(' | ') || '?'}, board ${board})` };
  }
  const terms = positive(search.terms) ?? 0;
  // The hash tells two term lists of the same length apart, so health starts a new baseline when the terms change.
  const words = Array.isArray(entry?.keywords) ? [...new Set(entry.keywords.map((word) => String(word).trim().toLowerCase()))].sort() : [];
  const hash = words.length ? ` ${createHash('sha256').update(JSON.stringify(words)).digest('hex').slice(0, 8)}` : '';
  return { mode: 'keywords', boardTotal, keywordTerms: terms, detail: `keyword search (${terms} terms${hash}, board ${board})` };
}

// Fetches every enabled entry. `concurrency` hosts are read at the same time (default: one, in
// order); entries of one host stay sequential. With `spoolDir` each entry's roles are written to
// `<index>.json` there and the returned report carries no role text, so the size of a scan is
// bounded by its largest entry instead of by the whole inventory. `onPartition(meta)` is called with each
// entry's partition report (the same object the returned `partitions` keeps) as soon as that entry is done
// and its spool file is written, so the caller can store it while the other entries are still fetched.
// `knownListings` (Map partition → Set of listing ids, see readKnownListings): a provider of such a list gets
// `ctx.isKnownListing(job)` and may skip per-listing detail requests for known ones (plan 2026-11-14 v2 step 2).
// It must still return every listing of the list: the journal skips known rows itself and health counts the list.
// `watermarks` / `earlyStop` (readIncrementalInput): a configured provider also gets ctx.earlyStopBeforeMs and may stop
// paging early; its `jobs.collection.status` (complete | early_stopped | page_failed | ceiling | unverified) is reported as the
// partition's `collection`, with `collectionMode` early_stopped or full.
// `laneWeights` (Map entry name → elapsed ms of the previous scan): hosts start longest lane first (plan v4), so a slow
// host does not start last and set the wall time; hosts without a weight follow in configured order. Order only.
// `families` (parseScanFamilies, plan v6): hosts of one provider (Workday: one cluster) share a pool; a pool with more than one
// lane runs at most `lanes` lanes at once and sends at most `requestBudgets[window]` requests in every window (src/integrations/scan-families.mjs).
// Limits only delay: every lane still runs, and every failure is still reported. Each partition then also reports its
// `family`, `startedMs` (since the scan began) and `rateWaitMs`. Without `families` nothing changes.
// `detailWanted(row)` (careerops-detail-gate.mjs, plan 2026-11-18 item 7): Workday spends a detail request on a placeholder
// row only when this says yes. Every row is still delivered. It reaches Workday alone: other providers use ctx.titleWanted
// to choose which rows to return. A provider that passes no row gets yes.
// An entry with `browser_read: planned` (portals.yml) is read by the nightly browser step only: no request is sent and its
// partition is an error with `plannedBrowserRead: true`, so `scan failed-lists` still hands it to that step.
// The returned `providerStats` holds each provider's `requestStats()` (Workday: requests, 429s, detail requests).
export async function collectCareerOpsRaw({ portals, providers, resolveProvider, makeHttpCtx, sleep = defaultSleep, retryDelaysMs = RETRY_DELAYS_MS,
  concurrency = 1, spoolDir, onPartition, knownListings = new Map(), watermarks = new Map(), readPlans = new Map(), earlyStop = null, laneWeights = new Map(),
  families = null, now = Date.now, delay = defaultSleep, detailWanted = null }) {
  // `enabled: false` turns an entry off (CareerOps's own scan skips it too); it then leaves the
  // configured inventory, so its partition is retired instead of failing every night.
  const entries = [...(portals.tracked_companies ?? []), ...(portals.job_boards ?? [])].filter((entry) => entry?.enabled !== false);
  const rolesByEntry = entries.map(() => []);
  const partitions = new Array(entries.length);
  const configuredPartitions = new Array(entries.length);
  const scanStartedAt = performance.now();
  // Lanes per family (filled before the first lane starts); a family with one lane is never limited.
  const familyLanes = new Map();
  const shared = (family) => family != null && (familyLanes.get(family)?.size ?? 0) > 1;
  // A split provider's request family comes from the real request host, which the lane count cannot know in advance:
  // it is always budgeted. Any other family only when it has more than one lane.
  const splitFamily = (family) => family != null && family.includes('|') && families.splitByHost.has(family.slice(0, family.indexOf('|')));
  // One limiter per window, shortest first; a request takes a slot in each, always in that order.
  const limiters = families?.budgets.length ? families.budgets.map(({ windowMs, map, fallback }) => createFamilyLimiter({ windowMs, now, delay,
    limitOf: (family) => (splitFamily(family) || shared(family) ? map.get(family) ?? fallback : Infinity) })) : null;
  const originalError = console.error;
  console.error = (...args) => {
    const scope = entryScope.getStore();
    if (scope && CAP_LINE.test(args.map(String).join(' '))) scope.capDetected = true;
    originalError(...args);
  };
  const fetchEntry = (entry, index) => entryScope.run({ capDetected: false }, async () => {
    const scope = entryScope.getStore();
    let provider;
    let partition = `unknown:${entry.name ?? entry.board ?? entry.url ?? ''}`;
    let attempts = 0;
    let family = null;
    let rateWaitMs = 0;
    const startedAt = performance.now();
    const elapsed = () => Math.round(performance.now() - startedAt);
    const familyMeta = () => (families ? { family, startedMs: Math.round(startedAt - scanStartedAt), ...(rateWaitMs ? { rateWaitMs } : {}) } : {});
    try {
      const resolved = await resolveProvider(entry, providers);
      provider = resolved?.provider ?? resolved;
      if (typeof provider === 'string') provider = providers.get?.(provider) ?? providers[provider];
      const providerId = provider?.id ?? resolved?.id ?? resolved?.providerId ?? null;
      if (families) family = familyOf(providerId, entry, families.splitByHost, families.known);
      if (!provider?.fetch) throw new Error('No provider for configured entry');
      partition = `${provider.id ?? resolved.id ?? resolved.providerId ?? 'unknown'}:${entry.name ?? entry.board ?? entry.url ?? ''}`;
      const request = withKeywordDefaults(entry, portals, provider.id ?? resolved.id ?? resolved.providerId ?? null);
      if (entry.browser_read === 'planned') throw Object.assign(new Error('planned browser read: this list is not fetched by script'), { plannedBrowserRead: true });
      const known = knownListings.get(partition);
      let jobs;
      for (;;) {
        attempts += 1;
        scope.capDetected = false;
        try {
          // The request budget wraps the timed methods: a wait for a slot never counts against the request timeout.
          const timed = withEntryTimeout(await makeHttpCtx(request, portals), request);
          const ctx = limiters && (shared(family) || families.splitByHost.has(String(providerId)))
            ? withRequestBudget(timed, (url) => familyOfRequest(providerId, url, families.splitByHost, family), limiters, (ms) => { rateWaitMs += ms; }) : timed;
          if (known?.size) ctx.isKnownListing = (job) => known.has(nativeListingId(job));
          const bound = earlyStopBound(provider.id ?? resolved.id ?? null, partition, { known: knownListings, watermarks, earlyStop, readPlans }, now());
          if (bound != null) {
            ctx.earlyStopBeforeMs = bound;
            // Workday stops only on a query stream the read behind this bound used, after this many old known pages.
            const streams = readPlans.get(partition)?.streams;
            if (Array.isArray(streams)) ctx.earlyStopStreams = streams;
            if (Number.isInteger(earlyStop?.confirmPages)) ctx.earlyStopConfirmPages = earlyStop.confirmPages;
          }
          const walk = nightlyWalkFor(provider.id ?? resolved.id ?? null, partition, { watermarks, earlyStop, readPlans }, now());
          if (walk) ctx.workdayIncremental = walk;
          else {
            const stored = storedPlanFor(provider.id ?? resolved.id ?? null, partition, { earlyStop, readPlans });
            if (stored) ctx.workdayStoredPlan = stored;
          }
          if (detailWanted && provider.id === 'workday') ctx.titleWanted = (title, job) => !job || detailWanted({ ...job, company: job.company ?? entry.name, partition });
          jobs = await provider.fetch(request, ctx);
          break;
        } catch (error) {
          if (attempts > retryDelaysMs.length || !isTransientError(error)) throw error;
          originalError(`careerops bridge: ${partition} attempt ${attempts} failed (${error.message}); retrying`);
          await sleep(retryDelaysMs[attempts - 1]);
        }
      }
      if (!Array.isArray(jobs)) throw new Error('Provider returned no job array');
      // A keyword search returns the merged hits of several queries, so the whole-board ceiling does
      // not apply; the provider marks a capped query itself (jobs.truncated).
      const search = jobs.keywordSearch && typeof jobs.keywordSearch === 'object' ? jobs.keywordSearch : null;
      const ceiling = search ? null : providerCeiling(provider.id, entry, portals);
      if (ceiling != null && jobs.length >= ceiling) scope.capDetected = true;
      const capDetected = scope.capDetected;
      const truncationReason = providerTruncation(jobs);
      const collection = typeof jobs.collection?.status === 'string' ? jobs.collection.status : null;
      // A provider that says it hit a ceiling, a failed page or an unverified end has an incomplete list even without jobs.truncated
      // (Codex review 11/15): it must reach failStreak and the browser read like any other partial list.
      const truncated = capDetected || truncationReason != null || collection === 'ceiling' || collection === 'page_failed' || collection === 'unverified';
      const roles = [];
      for (const job of jobs) {
        const role = { ...job, company: job?.company ?? entry.name, partition,
          locations: job?.locations ?? (job?.location ? [job.location] : []), requisitionId: job?.requisitionId ?? job?.jobReqId ?? null };
        for (const [key, value] of Object.entries(role)) {
          if (typeof value === 'string' && value.length > MAX_FIELD_CHARS && !IDENTITY_FIELDS.has(key)) {
            // Copy only the bounded prefix; a sliced string can retain the full provider text.
            role[key] = Buffer.from(value.slice(0, MAX_FIELD_CHARS), 'utf16le').toString('utf16le');
          }
        }
        roles.push(role);
      }
      let spoolFile;
      if (spoolDir && roles.length) {
        spoolFile = `${index}.json`;
        await writeFile(path.join(spoolDir, spoolFile), JSON.stringify(roles));
      } else rolesByEntry[index] = roles;
      partitions[index] = { partition, status: truncated ? 'partial' : 'ok', count: jobs.length, rawCount: jobs.length, truncated, capDetected, attempts, elapsedMs: elapsed(),
        ...(truncationReason ? { truncationReason } : {}),
        // A partial list also gets a browser read (src/scan/browser-list.mjs); it needs the same pointers.
        ...(truncated && entry.name ? { company: String(entry.name) } : {}), ...(truncated && entryUrl(entry) ? { careersUrl: entryUrl(entry) } : {}),
        ...(capDetected && ceiling != null && jobs.length >= ceiling ? { ceiling } : {}), ...(spoolFile ? { spoolFile } : {}),
        // Source health keeps keyword counts and whole-board counts apart by this detail prefix.
        ...(search ? searchMeta(search, request) : {}),
        // A provider that knows how many jobs a whole board has reports it; health uses it to tell a shrinking site from a lost read.
        ...(!search && Number.isFinite(jobs.boardTotal) ? { boardTotal: jobs.boardTotal } : {}),
        ...(collection ? { collection, collectionMode: collection === 'early_stopped' ? 'early_stopped' : 'full' } : {}),
        // The query streams of a clean read (Workday jobs.readPlan), stored with the watermark it moves.
        ...(collection && Array.isArray(jobs.readPlan?.streams) ? { readPlan: jobs.readPlan.streams.map(String) } : {}), ...familyMeta() };
    } catch (error) {
      // The company and its careers page travel with a failed list, for the browser read that follows it.
      partitions[index] = { partition, status: 'error', count: 0, rawCount: 0, error: error.message, truncated: scope.capDetected, capDetected: scope.capDetected, attempts, elapsedMs: elapsed(),
        ...(error.plannedBrowserRead ? { plannedBrowserRead: true } : {}),
        ...(entry.name ? { company: String(entry.name) } : {}), ...(entryUrl(entry) ? { careersUrl: entryUrl(entry) } : {}), ...familyMeta() };
    } finally { configuredPartitions[index] = partition; }
    onPartition?.(partitions[index]);
  });
  try {
    // One lane per host, in configured order; an entry without a readable host gets its own lane.
    const lanes = new Map();
    entries.forEach((entry, index) => {
      const key = entryHost(entry) ?? `entry:${index}`;
      if (!lanes.has(key)) lanes.set(key, []);
      lanes.get(key).push(index);
    });
    const weight = (lane) => lane.reduce((sum, index) => sum + (laneWeights.get(String(entries[index].name ?? entries[index].board ?? entries[index].url ?? '')) ?? 0), 0);
    // Array.prototype.sort is stable: equal weights (and every unweighted lane) keep the configured order.
    const queue = [...lanes.values()].map((lane) => [lane, weight(lane)]).sort((a, b) => b[1] - a[1]).map(([lane]) => lane);
    const limit = Math.max(1, Math.min(positive(concurrency) ?? 1, queue.length || 1));
    if (!families) {
      await Promise.all(Array.from({ length: limit }, async () => {
        for (let lane = queue.shift(); lane; lane = queue.shift()) for (const index of lane) await fetchEntry(entries[index], index);
      }));
    } else {
      // The families of each lane's entries (one host can serve entries of several); an entry that cannot be resolved
      // here has no family. A lane holds a place in every family it contains, for as long as it runs.
      const laneFamilies = new Map();
      for (const [key, lane] of lanes) {
        const set = new Set();
        for (const index of lane) {
          const family = familyOf(await providerIdOf(entries[index], providers, resolveProvider), entries[index], families.splitByHost, families.known);
          if (family == null) continue;
          set.add(family);
          if (!familyLanes.has(family)) familyLanes.set(family, new Set());
          familyLanes.get(family).add(key);
        }
        laneFamilies.set(lane, [...set]);
      }
      const cap = (family) => (shared(family) ? families.lanes.get(family) ?? families.lanesDefault : Infinity);
      const running = new Map();
      const fits = (lane) => laneFamilies.get(lane).every((family) => (running.get(family) ?? 0) < cap(family));
      let finished = null;
      const nextFinish = () => (finished ??= Promise.withResolvers()).promise;
      await Promise.all(Array.from({ length: limit }, async () => {
        while (queue.length) {
          // The first lane (longest first) with room in all its families. None: every lane waiting has a full family,
          // and a full family has a lane running (caps are at least 1), so wait for a lane to end.
          const at = queue.findIndex(fits);
          if (at < 0) { await nextFinish(); continue; }
          const [lane] = queue.splice(at, 1);
          for (const family of laneFamilies.get(lane)) running.set(family, (running.get(family) ?? 0) + 1);
          try { for (const index of lane) await fetchEntry(entries[index], index); } finally {
            for (const family of laneFamilies.get(lane)) running.set(family, running.get(family) - 1);
            const waiting = finished;
            finished = null;
            waiting?.resolve();
          }
        }
      }));
    }
  } finally { console.error = originalError; }
  const providerStats = requestStatsOf(providers);
  return { roles: spoolDir ? [] : rolesByEntry.flat(), partitions, configuredPartitions, ...(spoolDir ? { spooled: true } : {}), ...(providerStats ? { providerStats } : {}) };
}

// Counters only: a provider whose counters cannot be read changes nothing about the scan.
function requestStatsOf(providers) {
  const stats = {};
  for (const provider of providers instanceof Map ? providers.values() : Object.values(providers ?? {})) {
    if (typeof provider?.requestStats !== 'function') continue;
    try { stats[provider.id] = provider.requestStats(); } catch { /* no counters for this provider */ }
  }
  return Object.keys(stats).length ? stats : null;
}

// Every ctx request method of one entry takes a slot of its family's budget in every window first (plan v6 r3/r5/r6).
// Pages, retries (fetchJsonWithRetry calls ctx.fetchJson per attempt) and detail fetches all go through these methods.
// Slots are taken in window order and all released when the call ends, so waits never form a cycle.
function withRequestBudget(ctx, familyFor, limiters, onWait) {
  const wrapped = { ...ctx };
  for (const name of ['fetchJson', 'fetchText', 'fetchResponse']) {
    if (typeof ctx?.[name] !== 'function') continue;
    wrapped[name] = async (...args) => {
      const family = familyFor(args[0]);
      const slots = [];
      try {
        for (const limiter of limiters) {
          const slot = await limiter.acquire(family);
          slots.push(slot);
          if (slot.waitedMs > 0) onWait(slot.waitedMs);
        }
        return await ctx[name](...args);
      } finally { for (const slot of slots) slot.release(); }
    };
  }
  return wrapped;
}

async function providerIdOf(entry, providers, resolveProvider) {
  try {
    const resolved = await resolveProvider(entry, providers);
    let provider = resolved?.provider ?? resolved;
    if (typeof provider === 'string') provider = providers.get?.(provider) ?? providers[provider];
    return provider?.id ?? resolved?.id ?? resolved?.providerId ?? null;
  } catch { return null; }
}

// The middle hop: runs the worker in a child process and passes each partition event line on to its own
// stdout (`write`) the moment it arrives, so the caller can store finished entries during the fetch. The
// worker's result line is returned, and printed once by main().
export async function scanCareerOpsRaw(root, { execute = run, env = process.env, timeoutMs, write = (text) => process.stdout.write(text) } = {}) {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'career-journal-careerops-raw-'));
  try {
    const portals = path.join(temporary, 'portals.yml');
    await writeFile(portals, await readFile(env.CAREER_OPS_PORTALS || path.join(root, 'portals.yml')));
    const execution = await execute(process.execPath, [fileURLToPath(import.meta.url), 'scan-raw', '--worker'], {
      cwd: root, timeoutMs, maxBytes: MAX_RAW_SCAN_BYTES,
      env: { ...env, CAREER_OPS_ROOT: temporary, CAREER_OPS_PORTALS: portals },
      onStdout: splitLines((line) => { if (partitionEvent(line)) write(`${line}\n`); }),
    });
    if (execution.exitCode !== 0) throw new Error(`CareerOps raw scan exited with ${execution.exitCode}: ${String(execution.stderr ?? '').slice(-1000)}`);
    let result;
    try { result = parseResultLine(execution.stdout); } catch { throw new Error('CareerOps raw scan printed invalid JSON'); }
    if (!Array.isArray(result.roles)) throw new Error('CareerOps raw scan printed no role array');
    return result;
  } finally { await rm(temporary, { recursive: true, force: true }); }
}

async function rawWorker(root) {
  // Only absent raw entrypoints permit fallback; fetch/import failures in a present provider stay errors.
  const { existsSync } = await import('node:fs');
  const base = [root, path.join(root, 'scripts')].find((candidate) => existsSync(path.join(candidate, 'providers', '_registry.mjs')));
  if (!base || !existsSync(path.join(base, 'providers', '_http.mjs')) || !existsSync(path.join(base, 'plugins', '_engine.mjs'))) {
    const legacy = await scanCareerOps(root);
    return { ...legacy, partitions: [{ partition: 'all', status: 'partial', count: legacy.roles.length, rawCount: legacy.roles.length,
      truncated: false, detail: 'legacy display-line bridge' }] };
  }
  const require = createRequire(path.join(root, 'package.json'));
  const yaml = require('js-yaml');
  const portals = yaml.load(await readFile(process.env.CAREER_OPS_PORTALS, 'utf8'));
  const registry = await import(pathToFileURL(path.join(base, 'providers', '_registry.mjs')).href);
  const http = await import(pathToFileURL(path.join(base, 'providers', '_http.mjs')).href);
  const plugins = await import(pathToFileURL(path.join(base, 'plugins', '_engine.mjs')).href);
  let providers = await registry.loadProviders(path.join(base, 'providers'));
  providers = await plugins.mergeProviderPlugins(providers, { root: base }) ?? providers;
  // Both are set by CAREER JOURNAL (config careerOps.scanConcurrency; a spool folder it owns and removes).
  const spoolDir = process.env.CAREER_JOURNAL_SCAN_SPOOL || undefined;
  // careerOps.scanFamilies, checked by CAREER JOURNAL before the scan starts and checked again here.
  const families = process.env.CAREER_JOURNAL_SCAN_FAMILIES ? parseScanFamilies(JSON.parse(process.env.CAREER_JOURNAL_SCAN_FAMILIES)) : null;
  const { known, watermarks, readPlans, earlyStop, laneWeights, detailScreen } = readIncrementalInput(process.env.CAREER_JOURNAL_KNOWN_LISTINGS);
  const detailGate = detailScreen ? createDetailGate(detailScreen) : null;
  try {
    return await collectCareerOpsRaw({ portals, providers, resolveProvider: registry.resolveProvider, makeHttpCtx: http.makeHttpCtx,
      concurrency: positive(process.env.CAREER_JOURNAL_SCAN_CONCURRENCY) ?? DEFAULT_SCAN_CONCURRENCY, spoolDir, families,
      knownListings: known, watermarks, readPlans, earlyStop, laneWeights, ...(detailGate ? { detailWanted: detailGate.wanted } : {}),
      // A spooled entry is announced as soon as its file is written: one complete JSON line per entry, before
      // the result line that main() prints last. The roles stay in the file, so each line is small.
      ...(spoolDir ? { onPartition: (partition) => process.stdout.write(`${JSON.stringify({ event: PARTITION_EVENT, partition })}\n`) } : {}) });
  } finally { detailGate?.close(); }
}

async function readStdin() {
  let text = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) text += chunk;
  return text;
}

async function main() {
  const command = process.argv[2];
  if (!['scan', 'scan-raw'].includes(command)) {
    process.stderr.write(`The built-in CareerOps bridge only supports "scan"; "${command ?? ''}" needs the CareerOps career-journal-adapter.mjs bridge.\n`);
    process.exitCode = 1;
    return;
  }
  const worker = process.argv.includes('--worker');
  if (!worker) {
    const request = JSON.parse((await readStdin()) || '{}');
    if (!['scan', 'scan-raw'].includes(request.action) || request.readOnly !== true) throw new Error('The bridge accepts only a read-only scan request');
  }
  const result = command === 'scan' ? await scanCareerOps(process.cwd()) : worker ? await rawWorker(process.cwd()) : await scanCareerOpsRaw(process.cwd());
  process.stdout.write(`${JSON.stringify({ ok: true, ...result })}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  installCareerOpsShutdown();
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}
