# Incremental scan: rule refresh, changed listings, retention, receipt (plan 2026-11-17)

## Problem (verified in code)

- (a) `ingestBatch` (src/funnel/ingest.mjs, `seen.skip`) skips a known listing id of a baselined list before
  classification. A rule or config edit after the baseline (company-size.json, company-overrides.json
  `reallowedCompanies`, screening/title/direction/engagement rules, profile search) is never applied to those ids.
  Ids that were counted only (certain drop, no posting row) stay dropped forever.
- (b) A known id whose listing changed (title, company) or was relisted (Simplify `listed` false → true) is skipped too.
- (c) A skipped row writes no sighting. `prune` deletes sightings after 45 days (observations after 30 unless a
  sighting holds them), so a posting that is still listed loses its current record (`latestSightings`,
  `postingEvidenceHash`, `reviewElsewhere`).
- (d) The receipt line's 入库 counts stored rows only; under incremental scanning it drops from ~33k to ~139 and
  looks like a collapse. New ids, new postings and skipped-known are not shown.

## End state

1. **Rules hash per listing id.** `scanRulesHash({ policy, profile })`: sha256 of a canonical serialization of every
   scan input that affects classification or ingestion — the whole scan policy object built by `scanPolicy`
   (screening-policy.json, company-overrides.json incl. aliases/reallowed/excluded/duplicateCheck,
   location-exempt-brands.json, role-direction.json, title-screen.json, review-policy `engagementSignals`),
   `profile.search`, and a code constant `SCAN_RULES_REVISION` (bumped when classify/ingest code changes what a row
   becomes). RegExps serialize as `/source/flags`; functions are dropped; the company-size object contributes
   `signature()`: enabled, the explicit large/small lists and defenseExcluded. Learned decisions do not change the
   hash: they only fill an unknown size, an unknown size is never a scan drop, and the review stage settles the
   postings of a company it finds small. A company the scan did drop that stops being small (an in-place correction of
   `decided[]` small → large, or a size-cache reset to unknown) is handled per listing: each `seen_ids` row keeps
   `size_drop`, the company it was last dropped for as small (migration 015). At the start of each incremental scan
   `releaseSizeDrops` clears `rules_hash` and `size_drop` of every row whose company is no longer small, and
   `seen_baselines.rules_hash` of each list holding one, so those ids are classified again on the next read without
   early stop, and no other list is touched. (Field finding 2026-12-04: the earlier design hashed every dropped company
   that was not small, including unknown ones; after the 11/30 size-cache reset each nightly re-decision of such a
   company as small changed the hash, so every list lost its baseline and early stop every day. Table
   `scan_size_drops` is no longer written or read.) `SCAN_RULES_REVISION` 3 makes the first scan after this change
   classify every row once, which fills `size_drop`.
   Each `seen_ids` row stores the `rules_hash` it was last classified under. A known id is skipped only when its
   `rules_hash` equals the current one (and the signature matches, step 2). So a partial or failed read after a rule
   change cannot stamp unread ids as current: each id is re-classified the next time it is actually read.
   `knownListingsOf` (the CareerOps known-listings file, which lets providers skip detail requests and stop early)
   lists only ids with the current `rules_hash` and a signature, so a stale id gets its details fetched again.
   Existing rows have NULL `rules_hash`, so the first run after deploy processes every row once (like the original
   baseline night) and the CareerOps lists are read with details.
2. **Changed or relisted ids are not skipped.** `seen_ids.signature`:
   - rows from sources that always deliver the whole row (ATS boards, Simplify): the observation content hash (every
     field but the partition). Any change, including `listed` false → true (relist) or a location edit, is processed.
   - CareerOps rows: a provider may skip the detail request of a known id (Greenhouse body, Workday multi-location
     placeholder), so the delivered row of a known id can lack detail fields. Their signature is two parts,
     `core:locations`: `core` = hash of `{title, company, url, listed}` (delivered in both views), `locations` = hash of
     the sorted location list, or empty when the row's locations are uninformative (none, or only a Workday-style
     placeholder such as "3 Locations"). They match when the cores are equal and, if the incoming locations part is
     non-empty, the locations parts are equal too; an uninformative incoming locations part is tolerated (detail
     view omitted), and the stored part is kept when the incoming one is empty. So a list-level location change
     (Greenhouse `location.name`, a single Workday location) is detected; a location only the detail request reveals
     is not.
     A CareerOps id handed to the provider as known (current `rules_hash`, list baselined) whose signature does not
     match is not classified from a possibly detail-less row: it is deferred — skipped tonight, its `rules_hash`
     cleared — so the next run leaves it out of the known file, fetches its details and classifies the full row
     (counted `deferredChanged`, inside `skippedKnown`, so conservation holds). A CareerOps id not handed as known is
     processed in full.
   - NULL signature (rows recorded before this change) counts as changed.
   Limitation (stated, accepted): a CareerOps edit only in detail fields (description, locations that only the detail
   request reveals) under the same native id is not detected; any rule/config edit or code revision re-reads it.
   **Early stop waits for a full read under the current rules.** `seen_baselines.rules_hash` records the rules
   hash of the list's last complete read (status ok/empty, not truncated or capped, collection `complete` or not
   reported). `watermarksOf` hands a watermark (early stop) only to lists whose `rules_hash` is current, so after a
   rule change a list is read to its end (no early stop) until one full read succeeds; a partial read cannot leave a
   stale tail behind an early stop. An early-stopped or partial read never sets it. A deferral (step 2) also clears
   its list's `rules_hash`, and the run that defers does not set it again, so the next run reads that list to its end
   without early stop and reaches the deferred row wherever it sits.
3. **Retention keeps current records.** `seen_ids` gains `posting_id` (the raw posting id the row resolved to, or
   the counted-only known posting), `last_seen_at`, `last_run_id`; every enumerated row (skipped or not) updates
   `last_seen_at`. `prune` keeps the latest sighting of each (posting_id, source, partition) when a `seen_ids` row of
   that posting, source and partition has `last_seen_at >=` the start time of the list's latest baseline run
   (`seen_baselines.run_started_at`, stored durably because `runs` rows expire after 90 days), i.e. it was present in the latest completed read of that list. That
   sighting keeps its observation (the observation delete already spares observations a sighting references).
   Limitation: rows an early-stopped list never reached have no presence information and keep the old 45-day rule.
4. **Receipt numbers.** `nightlyCounts` adds `newIds` (scan `counts.new`), `newPostings`, `skippedKnown`. The line
   reads `抓取 F，新 id N，新岗位 P，跳过已知 S，入库 Y（只计数 Z）` (en: `fetched F, new ids N, new postings P,
   skipped known S, stored Y (counted only Z)`).
5. **Health flags at the top of the receipt line.** `nightlyFlags(receipt, { previous })` returns flags and
   `nightlySummary` prefixes them: `⚠ 新岗位 0；合格连续 2 次为 0；待审积压 N（>200）；429 限流列表 N（>50） ｜ <line>`.
   Rules (thresholds exported as `HEALTH_THRESHOLDS`, overridable by option): new postings 0 in a run that scanned;
   eligible 0 in this run and in the previous daily receipt; `backlog.actionable_due > 200`; scan source entries whose
   detail names HTTP 429 > 50. `review receipt --summary` passes the previous daily receipt (runs table, kind=daily,
   started before this one). No new script or job; the existing receipt line is the health path. (The nightly's
   health.sh lives outside this repo and is not touched.)

Not changed: decide-once reopen rules for settled postings (a relaxed rule still needs `review rejudge` for a
posting that already has a settled review); skipped rows still do not touch `postings.last_seen`.

## Schema

Migration 011 `seen-refresh`: `seen_baselines.rules_hash TEXT`; `seen_ids.signature TEXT, rules_hash TEXT, posting_id TEXT, last_seen_at TEXT,
last_run_id TEXT`; index `seen_ids_posting_idx(posting_id,source,partition)`.

## Case matrix (red tests first)

| # | Case | Expected |
|---|------|----------|
| 1 | baselined list, same rules, same row | skipped (unchanged behavior) |
| 2 | rules hash changed (e.g. reallowedCompanies added, company-size large added) | that run: skippedKnown 0, row classified anew (counted-only drop becomes stored review); ids restamped; next run skips again |
| 2b | rules changed, list read partially (only A of A,B) | B keeps the old hash; next read of B processes it |
| 2c | rules changed, list read partially, then read again | no watermark (early stop off) until a complete read under the current hash; then watermark again |
| 3 | learned size decided[] grows unknown→small | hash unchanged; still skipping |
| 4 | learned size flips small→large | hash changed |
| 5 | RegExp in policy changes (direction allow) | hash changed |
| 6 | seen row with NULL rules_hash (pre-migration) | processed, then stamped |
| 7 | CareerOps knownListings | lists only ids with current rules_hash and a signature |
| 8 | board known id, title or location changed | processed (stored), signature updated, next run skipped |
| 8b | CareerOps known id, title changed | deferred: skipped, rules_hash cleared, not in next known file; next run processes it |
| 8c | CareerOps known id, only description missing (detail skipped) | same signature: skipped |
| 8d | CareerOps known id, list location India → US (Greenhouse) | deferred, then processed with details |
| 8f | CareerOps deferral in an early-stop list | list's rules_hash cleared; next run gets no watermark and processes the deferred row |
| 8e | CareerOps known id, Workday placeholder "3 Locations" instead of the stored real list | tolerated: skipped |
| 9 | Simplify known id listed false → true | processed (relist path), not skipped |
| 10 | known id with NULL signature | processed once (board) / deferred (CareerOps known), signature written |
| 11 | prune, posting skipped for 60 days, still in latest list | its latest sighting and its observation kept; older sightings deleted |
| 12 | prune, posting absent from latest list read | latest sighting deleted after 45 days (old rule) |
| 13 | prune, list's latest run started after the row was last seen | not protected |
| 14 | receipt line | shows new ids, new postings, skipped known; zh and en |
| 15 | flags: newPostings 0 | `新岗位 0` at the start |
| 16 | flags: eligible 0 now and in previous | flag; only one of them 0 → no flag |
| 17 | flags: actionable_due 201 / 200 | flag / no flag |
| 18 | flags: 51 / 50 scan sources with HTTP 429 | flag / no flag |
| 19 | no flags | line unchanged apart from the new counts |
| 20 | conservation | stored + countedOnly + quarantined + skippedKnown = raw still holds |

Full `npm test` must stay green (baseline 1242/1242).
