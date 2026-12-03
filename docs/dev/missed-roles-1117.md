# Missed roles audit fixes (2026-11-17)

Branch `fix/missed-roles-1117` from `main` d628c44. Baseline `npm test` 1259/1259.

Profile rules this follows (from the user's private profile, summarized generically):

- Summer terms: the profile's summer areas plus US remote.
- Off-season terms (spring/fall/winter): only the profile's off-season areas or US remote; the location-exempt brand list does **not** relax this.
- Location-exempt brands (`profile/location-exempt-brands.json`): a **summer** role at any US location is acceptable.
- A per-company cap that the user later voided, and an earlier narrow role-direction rule superseded by a wider one.
- Models decide, not the user: an open question at the final tier goes to the forced model decision, not to a user hold.

## 1. Exempt brand with no stated term stays `outside_area`

Cause (verified): `exemptVerdict` (src/review/overrides.mjs) replays `decide` with the brand's US offices relabelled
`exempt_us`. When the judge found no term (`term: null`), the replay is `unclear / term_or_area`. At the primary tier that
escalates (kept), but at the escalation tier only an `eligible` replay replaces the verdict, so the original
`not_eligible / outside_area` is delivered. Without the exemption the term is never looked at (every office outside →
`outside_area` first), so a missing term is exactly the case the exemption must open, not close.

End state: an exempt brand whose only open question after the exemption is the term is delivered as
`unclear / term_or_area` (flag `location_exempt`) at the escalation tier. The worker's existing path then asks the forced
model decision (MODEL_HOLD_CODES includes `term_or_area`), so no user question is raised. Because the location exemption
is not in the judge's prompt (overrides are kept outside judge dependencies), the question names it:
"<Company> is on your location-exempt list: a summer 2027 role at any US office is acceptable; any other term keeps the
normal areas. The posting does not state its work term. Decide eligible only if this is a summer 2027 role." (window
names and years come from the exempt windows of the policy, not hard-coded.)
A summer term is **not** assumed: the rules exempt summer roles only, and an undated posting may be off-season.

Unchanged: any other replay outcome (another failed rule, a non-US office, a known non-summer term, a requirement
question) keeps `outside_area`. `review redecide` (replay without a model call) never turns a settled row into this new
question: it skips such rows (a fresh judgment is needed), like the Jev place-only case.

Case matrix (escalation tier unless noted; company exempt unless noted):

| # | Offices | Term | Other rules | Before | After |
|---|---|---|---|---|---|
| 1a | Boston, MA | null | pass | not_eligible outside_area | unclear term_or_area, flag location_exempt, exempt question |
| 1b | Boston, MA | summer 2027 | pass | eligible | eligible (unchanged) |
| 1c | Boston, MA | fall 2027 | pass | not_eligible outside_area | unchanged |
| 1d | Reading, United Kingdom | null | pass | not_eligible outside_area | unchanged |
| 1e | Boston, MA | null | function out of scope / missing requirement | not_eligible outside_area | unchanged |
| 1f | Boston, MA (non-exempt company) | null | pass | not_eligible outside_area | unchanged |
| 1g | Boston, MA, primary tier | null | pass | unclear escalate | unclear escalate (unchanged) |
| 1h | worker, escalation returns 1a, forced decision eligible | | | outside_area | eligible lead, flags location_exempt + model_decided |
| 1i | `review redecide --done` replay of a 1a row | | | outside_area | kept (not replayed) |

## 2. `queue verify` records coordinator skips as the user's

Cause (verified): `verifyQueuedRole` (src/commands/queue.mjs) defaults `actor` to `'user'`. A rule-based skip by the
coordinator becomes `skip_owner='user'`, review code `user_declined`, and an event with actor `user`;
bootstrap (`owner === 'user'` → `reused/user_declined`) and ingest (`userDeclined`) then freeze it.

End state:

- New actor `coordinator`, the default. It is review-owned like `audit`: `skip_owner='review'`, review evidence
  `provenance: automated` plus `audit {code, reason, at}`, review code from `--code` or `coordinator_skip` by default.
  `--actor user` (and `apply`) still record the user's own decisions. `--code` is allowed with `audit` and `coordinator`.
- New command `queue reopen --reason <prefix> [--reason <prefix>]... [--apply] [--json]` (dry run by default) for
  withdrawals made under a rule the user has since voided. It selects withdrawn applications with no `applied_at`, whose
  `skip_reason` equals or starts with a given prefix, and whose last status event is that withdrawal (its note equals the
  skip reason) with no later user event. It skips any `skip_reason` starting with a `review-provenance.json`
  `userDeclineMarkers` entry. With `--apply`, per application in one transaction: an event `rule_voided`
  (status withdrawn → withdrawn, actor `review-worker`, kind `queue-reopen`, voided reason recorded) so the withdrawal is
  review-owned; `skip_owner='review'`; and the bound review (created if missing) is set `due` at stage `fetch` with the
  `review rejudge` authorization (`reopenAuthorization: rejudge, fresh`), so the next review run judges it under today's
  rules and an eligible verdict restores the lead. The review's old `decision`/`code` (`reused/user_declined`) are
  cleared, and a `review_log` row (kind `replan`, payload `{ action: 'rule_voided', reason, applicationId }`) is written.
  Rows whose review code is `already_submitted`, a leased review, or a merged posting are skipped. Refuses while a
  scan/review run is active.
- Ownership (src/review/ownership.mjs) is the single place that reads the old default's `review_log` kind `user` rows:
  a `user` log row counts as a user decision only when no later `rule_voided` row (higher id) exists for that posting.
  The history stays; any user log written after the reopen (a new user decision) still wins. The SQL fragment
  (`reviewOwnershipJoins`), `userLoggedPostings` and `userDecided` use the same rule, so the scheduler, redecide,
  rejudge and ingest all see the reopened row as review work.
- `skip_reason` that names a personal user decision ("enough Example Corp ...") is never matched because the
  caller passes only the voided rule prefixes; the marker check is a second guard.

| # | Case | After |
|---|---|---|
| 2a | `queue verify --result skip` with no `--actor` | skip_owner review, review code coordinator_skip, provenance automated, event actor coordinator |
| 2b | `--actor coordinator --code company_cap` | review code company_cap |
| 2c | `--actor user` | unchanged: skip_owner user, user_declined |
| 2d | `--code` with `--actor user` | error (unchanged) |
| 2e | bootstrap of a 2a application | not user-owned (not reused/user_declined) |
| 2f | reopen dry run | counts only, nothing written |
| 2g | reopen --apply on a user-owned "Role direction ..." skip | event rule_voided, skip_owner review, review due with rejudge authorization |
| 2h | then the review delivers eligible | application restored to lead |
| 2i | reopen on a personal user decision ("enough Example Corp ...") with prefix not matching | not selected |
| 2j | reopen on a matching reason whose last status event is a later user withdrawal / applied app | skipped |
| 2k | reopen when the posting has no review row | review row created due |
| 2l | after reopen, the old `review_log` kind user row no longer makes the posting user-decided; a user log written after the reopen does |

## 3. Scan student signal misses "Graduate Associate", "Trainee" and title terms

Cause (verified): `STUDENT` (src/funnel/classify.mjs) has neither word, and the term signal tests only `record.terms`.

End state: the title (only the title) also counts as a student signal when it has "graduate associate(s)" or
"trainee(s)", or a season-and-year pair (`termPairs`, which already drops "Class of"/graduation clauses), unless the title
also says full-time / new grad / entry level / experienced (those stay without a signal and follow the normal
no_student_signal path).

Already-seen listings: `SCAN_RULES_REVISION` (src/funnel/seen.mjs) is bumped to 2, as its comment requires for a
classify change, so every known listing is classified once again on its next read. Settled `no_student_signal` drops
reopen only through `review rejudge --code no_student_signal --reclassified` (existing command, decide once).

| # | Title | Signal |
|---|---|---|
| 3a | Graduate Associate, Data Analytics | yes |
| 3b | Analytics Trainee | yes |
| 3c | Business Analyst - Spring 2027 | yes |
| 3d | Data Analyst (Summer 2027) | yes |
| 3e | Graduate Associate - Full Time | no |
| 3f | New Grad Trainee, Data | no |
| 3g | Data Analyst, Full-Time, Summer 2027 start | no |
| 3h | Fall 2027 Strategy Analyst, Full Time | no (the existing "Class of 20xx" signal is unchanged) |
| 3i | Senior Data Analyst | no (unchanged) |

## 4. Data step (live DB, CLI only, after merge)

1. `queue reopen --reason "company_cap" --reason "Company cap" --reason "Role direction not AI/ML/DS/DA"` dry run, then `--apply`.
   Not reopened: personal user decisions such as "enough Example Corp ...".
2. Requeue the exempt-brand null-term `outside_area` postings: `review rejudge --code outside_area --exempt-term`
   (new filter: company location-exempt, and the stored outside_area evidence has a US office and no term), dry run then
   `--apply`. The nightly judges them; no review run here.
3. `review rejudge --code no_student_signal --reclassified` dry run only, to count the stored drops the new signal
   would reopen. Applying it is outside the requested data step; the count is reported for the user to decide.

## Verification

Red tests first for each matrix row, then `npm test` (full). Codex reviews this plan and the diff (read-only).
