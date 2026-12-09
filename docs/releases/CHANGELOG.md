# Changelog

[English](CHANGELOG.md) | [简体中文](CHANGELOG.zh-CN.md)

All notable changes are documented here. This project follows Semantic Versioning.

## [3.0.7] - 2026-12-09

### Changed

- Handshake leads that are a role you already applied to on the employer's site are skipped. A Handshake link carries Handshake's own job id, never the employer's, so such a lead used to enter the apply queue again. Now `application add` with a Handshake link checks it against every submitted application of the same company (company aliases applied): the employer job id or posting link named on the Handshake page (new `--official-id` / `--official-url`) decides when given; otherwise the same normalised title and the same term (season and year) do. A match is withdrawn at import as `already_submitted`, and the output names `duplicateOf`. `queue rescreen --settle` checks Handshake leads imported earlier the same way. A lead you have approved or decided is never touched, and links from other boards keep the existing rule (a same-title match is held or flagged, never withdrawn). Replayed on 857 past Handshake records: 3 matches, all real duplicates. No database migration.

## [3.0.6] - 2026-12-05

### Changed

- Fewer Workday requests per night. (1) The nightly walk remembers each list's US filter and whether it has postings with no location (marks in the stored read plan), so it no longer re-reads the unfiltered first page and the country count every night; a remembered filter that stops answering is looked up again in the same run. (2) A list is marked as having a second dated block after its undated "30+ days" rows only when a walk could actually stop before those rows (the first undated row is past the pages a walk needs to stop); 3.0.5 marked 92 lists and sent them to a full read every other night, now 5 are marked. (3) A full read keeps that mark unless it re-checked the list's order. (4) A Workday request refused by a redirect (an outage page) says where it was sent and is not retried. Measured live on 652 Workday lists under heavy rate limiting (23% of requests answered 429): 42 minutes and 2,150 requests net of retries, against 3,484 for 3.0.5; 649 lists stopped early and 10 were read in full. CareerOps is pinned to `1.40.0-cj.7`. No database migration.

## [3.0.5] - 2026-12-05

### Changed

- The nightly Workday scan now reads every list newest-first, including lists of 2,000 or more postings, which 3.0.4 still read in full with their keyword searches (relevance-ordered, so they could not stop early). A list falls back to its full read only when its newest-first read reaches Workday's 2,000-posting paging limit; that list is marked and tries the newest-first read again after its next weekly full read. Measured live on 652 Workday lists: 42 minutes and 4,308 requests, against 73 minutes for the 3.0.3 nightly read; 650 lists stopped early and one (Hy-Vee) fell back. CareerOps is pinned to `1.40.0-cj.5`. No database migration.

## [3.0.4] - 2026-12-04

### Changed

- The nightly Workday scan no longer pages through every list. Between weekly full reads it reads each list newest-first and stops after one page whose postings are all dated more than 24 hours before the last read; undated rows never count as old, and every row read is still filtered as before. Each list gets its full read on its own night of the week, so about one seventh of the lists are read in full each night. Lists of 2,000 or more postings, lists whose order shows a second dated block, lists not read in full within 7 days, and lists whose scan rules changed are still read in full. Replaying saved runs found no posting dated after the last read that this would miss, and the expected nightly cost drops from about 8,700 to about 4,500 requests (roughly 78 to about 43 minutes). CareerOps is pinned to `1.40.0-cj.4`. No database migration.

## [3.0.3] - 2026-12-04

### Fixed

- Workday early stop no longer loses open postings. A test against two full reads found it stopping on a page of known rows while unseen rows sat further down. It now stops only when (1) the query is read the same way (search text and filters) as the last complete read that set its known postings, (2) two pages in a row hold only known, dated postings older than the last read, and (3) the list was read in full within the last 7 days (`scan.incremental.earlyStop.fullReadAfterDays`). Lists with pinned or out-of-order rows never stop early. CareerOps is pinned to `1.40.0-cj.3`; database migration 016 stores each list's read plan and last full read. The first scan after updating reads every Workday list in full.

## [3.0.2] - 2026-12-04

### Fixed

- Incremental scans no longer restart from a full read almost every night. The scan rules fingerprint counted companies whose size was still unknown, so each nightly review that decided a few of them small changed the fingerprint and dropped every list's baseline. The fingerprint now covers only the hand-kept size lists and settings; a company that stops being small (a correction or a reset) re-reads only the postings that were hidden for it. Database migration 015 adds the column that records this. The first night after updating reads every list once.

## [3.0.1] - 2026-12-04

### Changed

- Workday lists now stop paging early like Oracle Cloud, Taleo and Apple: once a list has been read in full, later scans read newest first and stop at a page of known postings older than the last scan minus 72 hours. Keyword searches, which come back sorted by relevance, are still read in full. The first night after updating reads every list in full; the saving starts the night after. Set `scan.incremental.earlyStop.providers` to leave `workday` out to turn it off.

## [3.0.0] - 2026-12-04

Breaking release: the pre-1.0 `jobops` compatibility layer is gone and several repository paths moved. Commands, data and nightly behaviour of a 2.x `.career-journal/` workspace are otherwise unchanged. It also adds the learning loop and the dashboard's Apply / Skip review.

### Added

- `career-journal daily run [--home] [--tag] [--json] [--log-dir]` runs the whole nightly with one command: scan, review, fit-backfill, the read-only mail search and annotate, report, prune, then `review daily-finalize` with a consistency check and one retry. Each stage is a child process with its own process group; exit precedence is 1 > 75 > 2 > 0, and the last line printed is always the daily id. Stages have no time limit unless `CJ_COMMAND_TIMEOUT_SECONDS` sets one.
- `career-journal daily install [--at HH:MM]` and `daily uninstall`: the launchd job `io.career-journal.daily` on macOS (under `caffeinate`, logging to `.career-journal/logs/daily-<date>.log`); on Linux it prints the crontab line.
- `review-policy.json` `mail.source`: `apple-mail` (the default on macOS; the read-only search script ships as `src/email/apple-mail-search.applescript`), `command` (`mail.command` argv printing MailHit JSON lines; `CJ_MAIL_COMMAND_JSON` overrides) or `none` (the default elsewhere; no mail stage, so the receipt is not partial because of it).
- `career-journal daily health [--json]`: read-only checks of the latest night (live or interrupted runs, the receipt's age and night verdict, due and held reviews, leases, duplicate submitted events, database and WAL size against a week earlier); exit 0 healthy, 1 a problem, 3 still running. Limits under `daily.health`; `--record-size` appends today's size to the trend history, otherwise nothing is written.
- `config.json` `daily`: `lang` (`en`), `reportDir` (`.career-journal/reports`), `notify` (`false`), `notifyTitle`, `summary` (`true`) and `after` (an argv run for at most 120 s after the receipt).
- Dashboard status flow: a fit filter (All / High / Medium / Low, default All) and a "Which fit level works better" table that compares interview rates per fit level over applications submitted at least 21 days ago.
- `review fit-backfill [--apply] [--limit] [--concurrency]` rates every submitted application that has no fit level (from the stored posting, the job-board description, the live page, or the title), writing only fit and fit_note; it exits 2 if any stay unrated.
- `scripts/check-release.mjs` checks tracked files against a maintainer's local private-term list (`CAREER_JOURNAL_PRIVATE_TERMS`), which never enters the repository.
- README: a flowchart of what the AI does each night and where the person steps in, and new dashboard previews.
- Apply / Skip on every role waiting in Preparing on the dashboard. A role you do not skip still counts as one to apply to; **Apply** only puts it at the front when the next apply batch is picked, and keeps screening rules from withdrawing it while it is approved. **Skip** takes an optional reason and is your own skip (as `queue verify --result skip --actor user`); the role moves to Screened out and the reason is recorded as an answer for the learning loop. **Undo** takes either back, and undoing a skip restores the role and its review exactly. A **To review** filter with a count shows the roles not decided yet. The buttons call `POST /api/applications/:id/review` (`decision` `apply`, `skip` or `reset`, optional `reason`).
- `queue list --approved` lists only the roles you marked Apply, and each `queue list --json` item carries `userReview` (`"approved"` or `null`).
- The learning loop. Migration 014 adds a log of your answers (held roles answered with `review resolve` or `queue verify --actor user`, and dashboard skips) and a proposals table; `review answers` lists the answers. Repeated answers become proposals: a fact for `facts.json`, a company exclusion after `learning.proposalThreshold` (default 3) skips at one company, or a screening rule scoped to what every example shares. Nothing changes until you accept one.
- `career-journal proposals list|show|draft|accept|reject`. `show` gives the examples, scope, change and a preview with its hash; `accept --preview-hash <hash> --recheck targeted|all [--reopen-settled]` backs up the file first, refuses (exit 3) when the preview or file changed since it was shown, and waits its turn (exit 75) while a scan, review run, the nightly or another accept is running. A targeted re-check judges only the roles the change is about; past rejections that cite an accepted fact are reopened only with `--reopen-settled`. A rejected proposal comes back only after `learning.reproposeAfterNew` (default 3) newer matching answers.
- Dashboard **Needs your decision**: pending proposals with their examples, scope, change and affected roles; Accept asks you to choose the re-check (and offers an unchecked box to re-check past rejections), Reject takes an optional note.
- The fit comparison tags a fit level **Small sample** or **Mostly awaiting a reply** and says when there is not enough evidence to change rules yet; thresholds under `config.json` `learning.evidence` (`matureDays` 21, `minApplications` 20, `maxAwaitingShare` 0.6).
- `config.json` `learning`: `proposalThreshold`, `reproposeAfterNew`, `includeHistory` (`false`: answers from before the answer log do not count) and `evidence`. An unknown key or a bad value stops the command with the key's name.
- `review-policy.json` `companySize.timeoutMs` (default 120000) and `companySize.failureStreak` (default 3) for company-size lookups.
- The scan receipt reports scan time per site group (Workday and other) under `throughput.groups`.

### Changed

- README: the "Jev-first decisions" banner is gone (the default judge is the Codex runner; Jev stays an optional adapter), and "How it works" names the one nightly command. Getting Started gains "The nightly: one command": profile, review inputs from the `config/` templates, `daily run` once, then `daily install`; Agent onboarding ends with `daily install`.
- Maintainers must run the judgment evaluation gate before every release that changes screening rules, prompt, judgment schema, decision code, or judge models (`node scripts/judge-gate.mjs --home <data-home>`).
- Documentation and legal files moved under `docs/`: changelogs to `docs/releases/`, release notes from `.github/release-notes/` to `docs/releases/notes/`, `THIRD_PARTY_NOTICES*.md` to `docs/legal/`, `LICENSES/` to `docs/legal/licenses/`, and `design-qa.md` to `docs/dev/dashboard-design-qa.md`. The release workflow reads notes from the new folder.
- `package.json` is the only version source; `check-release` requires `package.json`, `package-lock.json` and the changelog heading to agree.
- Tests are grouped by area (`test/funnel`, `test/review`, `test/scan`, `test/retention`, …); shared helpers moved from `test-utils/` to `test/support/`.
- `scripts/upgrade-smoke.sh` now upgrades from a supported 2.x release and refuses older sources.
- `daily run` starts the read-only mail search first and runs it alongside scan, review and fit-backfill; the stage is still recorded in the usual order.
- A company-size lookup has its own time limit and failure streak instead of the judge's, and retries once after a timeout.
- A process that times out now names its command and keeps the last 4 KB of its output and error output, with passwords, tokens and cookie headers removed, so a hung call can be diagnosed from the receipt.
- Scan ingest is much faster: company keys, title words and database statements are reused instead of rebuilt for every row.
- `prune` is much faster: migration 013 indexes sightings by observation, and old observations are found without scanning every sighting per candidate. The same rows are deleted.
- CareerOps is pinned to `1.40.0-cj.2` of the haowen-ai/career-ops fork, which changes how Workday scans run. A board with a United States country value is read for US postings only; postings with no location are still kept. A board that tags interns by job type is also searched with its first keyword term, which catches interns the tag misses. Each of these extra queries reads at most 10 more pages (`extra_query_max_pages`). A Cloudflare challenge on the first request to a site now retries that request instead of slowing every site. On the 652 Workday boards, recall checked against the previous scan found no open US posting lost, and a full scan makes about 1.35 times the old number of requests and takes about an hour and a half.

### Removed

- The `jobops` command (`bin/jobops.mjs` and its package bin entry) and every compatibility path kept for v0.1.0-alpha.5 and earlier: reading a `.jobops/` workspace, adopting `jobops-*` automation rows, the `io.job-search-ops.*` / `JobSearchOps-*` scheduler names, the legacy adapter keys in `config/dependency-manifest.yml`, and the alpha upgrade branches of the smoke scripts. A home that has only a `.jobops/` workspace now stops with an error instead of getting a new empty workspace.
- The `VERSION` file; read the version from `package.json` or `career-journal --version`.
- The root launchers `career-journal`, `career-journal.cmd`, `jobops` and `jobops.cmd`. Use `node bin/career-journal.mjs …` from a checkout or the installed `career-journal` command.
- Pre-1.0 alpha dogfood records under `docs/dogfood/` and the one-time v1.0.0 alpha-tag cleanup step in the release workflow.

### Fixed

- `queue verify` no longer records a skip as the user's own decision by default. The default actor is `coordinator` (a rule-based skip: review-owned, code from `--code` or `coordinator_skip`); pass `--actor user` for the user's own decline. `queue reopen --reason <prefix> [--apply]` returns withdrawals made under a rule the user has since voided to review; an eligible verdict restores the lead.
- A location-exempt brand's US posting that states no work term is no longer rejected as outside the area: the model decides whether it is a role in the exempt window (summer). `review rejudge --code outside_area --exempt-term` re-queues the rejections settled before this fix.
- The scan counts "Graduate Associate", "Trainee" and a season and year in the title ("Spring 2027") as student signals, except in full-time, new-grad, entry-level or experienced titles.
- A `submitted` event can now move a `withdrawn` application to `applied` when the withdrawal came from review or dedupe, not from the user; the old skip reason is cleared. A user's own withdrawal stays withdrawn unless `event add --reopen-user-withdrawal` is given. Both `submitted` and `application_submitted` count.
- A company-size lookup that keeps failing no longer stops the whole review: companies it could not size stay unknown and their roles wait for the next run, while every role whose company size is known is still judged.
- `review rejudge` skips postings that were only ever seen unlisted (reported as `unlisted_only`) instead of reopening rows no run would pick up; a later listing still reopens them.
- The receipt's "eligible 0 two runs in a row" warning needs judged roles in both runs and compares with the previous nightly of the same `--tag`.

### Security

- None

### Upgrading from 2.x

1. With the 2.x checkout, create a backup: `career-journal backup create --home <home> --output <backup-dir>`.
2. Check out `v3.0.0`, run `npm ci`, then `node bin/career-journal.mjs update --check` and `node bin/career-journal.mjs migrate --home <home> --dry-run`. A 2.2.0 workspace is at schema version 5 and is brought to 14; apply with `migrate --home <home> --apply`. Applications, events, artifacts, provider references and `career-journal-*` automation IDs are kept.
3. Replace calls to `./career-journal`, `career-journal.cmd` or `jobops` with `node bin/career-journal.mjs` (scheduled jobs that already call `bin/career-journal.mjs` by absolute path need no change). If you used `npm link`, run it again so the old `jobops` link is dropped.
4. Anything that read `VERSION` should read `version` from `package.json`. Links to the root changelog, notices or `LICENSES/` now point into `docs/releases/` and `docs/legal/`.
5. A workspace still in `.jobops/` (created by v0.1.0-alpha.5 or earlier and never moved) cannot be opened by 3.0; keep 2.2.0 for it. 3.0 reports it and creates nothing beside it.

## [2.2.0] - 2026-10-26

### Added

- CareerOps role scans work with the pinned upstream release, which ships no adapter: without `career-journal-adapter.mjs` the scan uses a built-in read-only bridge that runs CareerOps's own dry-run portal scan. It reads a temporary copy of `portals.yml` with the title filter widened to internship and co-op titles and no location filter, so the profile filters decide; scan history and pipeline point at a temporary folder, and CareerOps files are never edited. Material generation still needs the CareerOps adapter
- `sources.simplify.urls` lists more SimplifyJobs list links next to `sources.simplify.url`. Each list is read and reported on its own source line, a listing on two lists is kept once, and one failing list does not stop the others
- A profile location can carry `"seasons":["summer"]` or `"seasons":["off-season"]` so it counts only for that kind of term. Listed terms decide first, then seasons in the title; a co-op that names no summer term counts as off-season, and a role with no term information keeps every location

### Changed

- Direction keywords add product roles titled without "manager" (product intern, product development intern, product strategy, product operations) and data teams inside software engineering titles (data platforms, data infra, data architecture, data transformations, data & intelligence). Hardware titles such as Product Engineering, Product Development Engineer, and Product Support Engineer still do not match
- The CareerOps scan time limit defaults to 20 minutes instead of 5, because a full portal scan takes several minutes; `careerOps.scanTimeoutMs` still overrides it

### Fixed

- A profile season that names only a year (for example 2027) no longer keeps roles tagged Fall, Winter, or Spring of the year before; only a Summer tag of the year before is treated as a carried-over label
- The built-in CareerOps bridge reads every office of a multi-office posting as a location and reports no posting date, because the CareerOps receipt date is the scan date

### Security

- None

## [2.1.1] - 2026-10-26

### Added

- None

### Changed

- None

### Fixed

- A job board tag for the same term one year earlier (for example Summer 2026 on a Summer 2027 list) no longer drops a role; such tags are often carried over, so the title or the official posting decides

### Security

- None

## [2.1.0] - 2026-10-26

### Added

- A **To apply** section on the dashboard, above Assessments & interviews, lists every lead or prepared role without a skip reason, soonest deadline first; roles without a deadline follow in queue order. Rows are grouped into Apply today (due within 2 days in the workspace time zone, or past the deadline by at most 24 hours and marked Deadline passed), Due this week (3–7 days), Later, and No deadline listed, and the last two groups are collapsed. Each row shows fit, location, the deadline with days left, whether the posting is verified, and an Open posting link; a summary line counts what is due today, this week, and later
- The five summary cards at the top of the dashboard are now buttons: clicking one, or pressing Enter or Space, applies the matching list filter and scrolls to the list. **Applications sent** opens a new **Sent** filter that shows every application confirmed as submitted
- A sixth summary card, **Assessments & interviews**, counts open assessment and interview steps. Its hint line shows how many are past due and how many are due within 2 days in the workspace time zone, the next deadline when none are due soon, or Nothing open, and the card turns amber when a step is due within 2 days or past due. Clicking it, or pressing Enter or Space, scrolls to the Assessments & interviews section and moves focus to its heading without changing the list filter. The six cards sit in a 3 × 2 grid on desktop and tablet; on phones the first and last cards span the full width
- The Preparing and Queue views have a sort control (Deadline, soonest first, by default; Fit, which matches the `queue list` order; or Newest) and fit filter chips (All, High, Medium, Low, Unrated) with counts, and the browser remembers both choices. Role cards now show the days left, Deadline passed, or No deadline listed
- With `official-review-required` in `search.exclusions`, `scan run` keeps new discoveries as held leads with a skip reason, out of `queue list` and the Preparing counts, and its summary prints the held count; `queue verify --result ok` releases a lead after review. Held and excluded records stay in Closed history instead of the default list
- Role cards and To apply rows show a recorded deadline review (for example rolling applications or a date-only posting close) with a link to its official source, without inventing a cutoff time
- The apply and `career-journal` Skills document the batch workflow: held leads are reviewed on the day of the scan and reported with their count, required-qualification skips quote the mandatory line and are re-reviewed against the resume, every batch is checked for duplicates against all submitted applications across scan sources, the agreed batch size is kept, "ask the user" questions stay blank, sub-agents never click near Submit and refill a frozen page in a new tab of their own, and `applied` and inferred rejections need explicit evidence
- `career-journal queue score [--all] [--limit <n>] [--dry-run] [--json]` rates queued roles that have no fit yet, such as leads recorded before 2.0 or added by hand, through the same Jev, structured LLM, and rule chain as a scan, and records a decision trace for each; `--all` rates every queued role again

### Changed

- Apply hard rule 3: consent, attestation, certification, and arbitration boxes stay the user's, but with the user's authorization the Agent may enter the confirmed full name and the site's required current date as a typed e-signature; final review and Submit stay with the user, a signature is never drawn or fabricated, and a value that itself accepts a legally binding agreement needs confirmation at action time. The release check and tests require the new wording in both languages
- A board's listed degrees naming only bachelor's or associate degrees no longer drops a role for a master's candidate; the official posting text decides
- Direction keywords add forward deployed roles to AI/ML and engineering program management to Product
- Under the Deadline sort, roles whose deadline passed more than a day ago are listed after roles without a deadline instead of at the top

### Fixed

- None

### Security

- None

## [2.0.1] - 2026-10-01

### Added

- None

### Changed

- None

### Fixed

- Role scans now recognise applications recorded before 2.0: a source-prefixed id such as `simplify:<id>` in `external_id`, a bare requisition id that matches the id inside a new posting link, Oracle HCM and `myworkdaysite.com` links, and embedded Greenhouse links (`?token=<id>`)
- A role that is likely the same as an application already submitted (similar title, or most of its distinctive words in common) is held back as a duplicate with the reason instead of being queued, so nothing is applied to twice; a likely match to an unsubmitted lead is still queued with a note
- Titles that say "Scientist" and "Science" for the same role now match
- A board's listed degrees are used: when the list names only bachelor's or associate degrees, the role is dropped as undergraduate-only for a master's or MBA candidate

### Security

- None

## [2.0.0] - 2026-10-01

### Added

- `career-journal profile show|questions|set|answer|skip|status` for the 2.0 first-run profile interview. `profile questions --json` returns the four rounds (search target, materials, common form answers, scan sources and pace) as data, with English and Simplified Chinese prompts, options, an Other allowance, required flags, the profile field or answers-sheet row each answer fills, and the fixed hard rules; `--round N` narrows to one round and `--missing` lists only unanswered required items
- A local profile at `.career-journal/profile/profile.json` (`.jobops/profile/` in a legacy workspace), created by the first `profile set`. Every write is validated: job type, direction, degree, and authorization values; graduation as `YYYY-MM`; batch size 1–10; scan time `HH:MM`; readable resume and transcript paths; and job-board entries with an optional company name
- A private answers sheet at `.career-journal/profile/answers.md`. `profile answer --question` appends a row under "Learned while applying" with its source and date in the workspace time zone; `profile answer --key` keeps one row per common form answer under "Common form answers"
- Blank templates `config/profile.template.json` and `config/answers.template.md`
- `profile questions --unasked` lists every required and optional interview question not yet answered or skipped, and `profile skip --key <question-key>` records a skip. Saving an answer through the interview marks its question as asked in `interview.asked`, so defaults and inferred values are still put to the user once
- Interview round 4 asks which companies to watch: the Agent resolves each company to its Greenhouse, Lever, or Ashby board token from the links on its careers page and saves the list to `sources.atsBoards`. It also offers the opt-in CareerOps and SimplifyJobs sources; the SimplifyJobs question states that the list has no licence, is read live, and is never redistributed
- `career-journal scan run [--dry-run] [--json] [--profile <path>]`. It fetches roles read-only from the official Greenhouse, Lever, and Ashby public job-board APIs for the companies the user watches (plus CareerOps when enabled and detected, and SimplifyJobs only when the user opts in with a URL), filters them by season, direction, degree, work authorization, explicit no-return-offer wording, and location, removes duplicates, rates fit high, medium, or low, and queues new roles as leads. Every dropped role has a reason; `--dry-run` writes nothing and calls no model
- `career-journal queue list [--json]`, ordered by fit, deadline, location rank, and posting date, and `queue verify --id <application> --result ok|skip --reason <text> [--deadline <iso>]`, which records the check; `skip` moves the lead to withdrawn with an event that carries the reason
- An optional `role-scan` automation task at the profile's `pace.scanTime`. It is offered in round 4, created only when the user says yes, and always runs as its own scheduled task, because the shared job that carries `mail-sync` and `deadline-review` accepts no other task; `doctor` does not require it
- Role fit is a new decision kind: Jev first, then the configured structured LLM, then a title rule (primary direction high, secondary medium, otherwise low) recorded as rule-based
- Dashboard cards for roles being prepared show a fit badge (High, Medium, or Low fit), the deadline in the workspace time zone with a days-left hint, the location, the source board, and whether the posting has been verified. A lead skipped after its posting check shows the skip reason on its withdrawn card
- Added a Queue dashboard filter that lists leads without a skip reason in the same order as `queue list`: fit, then deadline, then posting date. The location-rank tiebreak needs the search profile, which the dashboard does not load, so the browser skips it
- The CareerOps bridge contract gains a read-only `scan` action
- The `career-journal-apply` Skill in English and Simplified Chinese for assisted applying. It takes N verified roles from the queue (`pace.batchSize`, default 5), checks duplicates and eligibility first, and gives each role to one sub-agent that opens and uses only its own browser tab. Forms are filled from the user's own answers sheet with the one resume the user chose; the transcript is uploaded only when the field is required, and work descriptions are entered one bullet per line prefixed "• ". Tab titles (🔑 sign in, 🤖 CAPTCHA, ❓ question, 👆 click, ✅ ready to submit) show which tab needs the user, new questions are asked as they come up and saved with `profile answer`, and a disconnected browser or closed tab group resumes from the site's saved draft
- Post-submit verification in the apply flow: an application moves to `applied` through `event add --status-after applied` only with evidence such as the confirmation email or the site's received page, and assessment or interview invitations are recorded with `task add --due-at --due-note --link`
- `references/ats-tips.md` with generic filling technique for Workday, Oracle HCM, iCIMS, Greenhouse, Ashby, Lever, Yello, and SAP SuccessFactors, and `references/fill-brief.md`, the brief each fill sub-agent receives, both in English and Simplified Chinese

### Changed

- The onboarding contract in `AGENTS.md` and the `career-journal` Skill adds the profile interview after core onboarding passes `doctor`: at most 4 questions per round, each with options plus "Other", and every question can be skipped. Upgrades from 1.x infer from existing applications, configuration, and the resume first and ask the user to confirm before asking anything new. The Skill routes "find roles" (`scan run`, `queue verify`, `queue list`), "apply" (the new Skill), and "profile" (`profile show|questions|set|answer|skip|status`), and describes scan sources and the separate role-scan schedule
- `doctor` adds `profile` and `apply` lines. They are warnings only, so core onboarding still passes without a profile; `apply` reports `incomplete` until interview rounds 1 and 2 are complete and the resume file is readable. `profile status` reports role scans as `incomplete` until round 1 is complete and at least one scan source is set
- Database schema version 5 adds nullable `source`, `source_id`, `location`, `posted_at`, `deadline_at`, `fit`, `fit_confidence`, `fit_note`, `verified_at`, and `skip_reason` columns to `applications`, with an index on `(source, source_id)`. Run `career-journal migrate --dry-run`, create a backup, then run `career-journal migrate --apply`
- Both READMEs and both Getting Started guides describe the profile interview, role scans and their sources, assisted applying, the fixed hard rules, and where the profile lives (`<home>/.career-journal/profile/`, never the repository)
- PRD 0.24 changes the non-goal from no automatic bulk applying to no automatic submission: assisted filling happens only in the user's own browser, and the user signs in, consents, signs, and submits. It links the 2.0 design
- Third-party notices describe every role-scan source in one section: the official Greenhouse, Lever, and Ashby job-board APIs by default, the unlicensed SimplifyJobs lists only as an opt-in source read live on the user's machine and never redistributed, and opt-in CareerOps portal scans
- `scripts/check-release.mjs` adds an `apply-skill` check: the Skill and both references must exist in English and Simplified Chinese with language links, discovery frontmatter, every hard rule, all five tab titles, every ATS section, and routing from the `career-journal` Skill and `AGENTS.md`
- `/api/dashboard` and `GET /api/applications/:id` now return `source`, `location`, `postedAt`, `deadlineAt`, `fit`, `fitConfidence`, `fitNote`, `verifiedAt`, and `skipReason` for each application. They do not return source ids, posting text, or decision traces
- Dashboard timelines label role-scan and posting-check events by their source instead of Other

### Fixed

- `automation install` and the shared-heartbeat registration now roll back a failed scheduler claim. Their rollback guards read `inTransaction`, which `node:sqlite` does not have, instead of `isTransaction`, so a failed shared registration left its transaction open

### Security

- Profile files are written atomically with owner-only permissions (`0600` files in a `0700` directory), concurrent writes are serialized so no answer is lost, and profile commands never use the network
- `.career-journal/` is now ignored by Git so a workspace created inside a checkout cannot commit personal profile data
- The apply Skill's hard rules are fixed text that no profile value or setting can turn off: never click any Submit*-labelled button; never sign in, create accounts, or type passwords or codes; never tick consent, attestation, or arbitration boxes or sign; never write essays; transcript only when required; one resume as chosen by the user; work descriptions one bullet per line; never put personal data into the repository. `profile questions` shows the same eight rules word for word, and the release check fails if any rule is missing or altered in either language
- A new `personal-data` release check fails when any tracked text file contains an email address outside the example domains, a US phone number outside 555-01xx, or a personal `/Users/<name>/`, `/home/<name>/`, or `C:\Users\<name>\` path. Findings are reported with masked values. The apply Skill and its references are also held to example domains and paths

## [1.1.0] - 2026-10-01

### Added

- Added the `claude-code` scheduler driver: one shared Claude Code desktop scheduled task can carry both required daily tasks, `register-external` prints `claudeCodeCommandLine`, and `automation verify` and `doctor` check the task file, enabled state, daily cron, time zone, and both commands
- Added an Assessments & interviews dashboard section that lists every open online assessment, coding test, video interview, or other pre-interview step across applications, soonest deadline first, with the deadline in the workspace time zone, a time-left badge, the deadline note, and Mark done / Undo actions
- Added an Assessments / interviews dashboard filter and an open-steps line on each application card
- Added `career-journal task add|list|done|reopen` for recording these steps with an optional ISO 8601 deadline that includes a UTC offset; re-running `task add` updates the same task instead of creating a duplicate
- Added `task add --link` to store the invitation URL for an assessment or interview step; the dashboard shows an Open link button next to the platform. Only http and https URLs are accepted

### Changed

- Database schema version 3 adds the `application_tasks` table; existing workspaces must run `career-journal migrate --dry-run`, create a backup, and run `career-journal migrate --apply` before the dashboard starts
- Database schema version 4 adds a nullable `link` column to `application_tasks`; run the same migrate steps to upgrade
- Dashboard and application detail API responses now include each application's `tasks`, each with its `link` or `null`

### Fixed

- Agent-managed onboarding in Claude Code can now pass `doctor`; previously every non-Codex Agent schedule failed with "no trusted verifier" even though the documentation listed Claude Code as supported

### Security

- The new `POST /api/tasks/:id/status` endpoint uses the same loopback Host and Origin checks and JSON-only mutation rule as the other local API routes, and task source metadata is never sent to the browser

## [1.0.5] - 2026-09-23

### Added

- Added readable numeric suffixes such as `(2)` when a new artifact version would otherwise overwrite an existing file

### Changed

- New archived materials now keep their readable source filenames instead of adding a SHA-256 prefix

### Fixed

- Removed long technical hash prefixes from filenames shown in Finder and other local file managers

### Security

- SHA-256 remains stored internally for integrity verification and idempotent artifact records without appearing in the local filename

## [1.0.4] - 2026-09-23

### Added

- Added a Show in folder action for every archived application material

### Changed

- The local server now asks the operating system to reveal and select the archived file in Finder, Explorer, or the default Linux file manager

### Fixed

- None

### Security

- The browser sends only an artifact ID, while the server validates that the resolved file remains inside the configured artifact directory before revealing it

## [1.0.3] - 2026-09-23

### Added

- Added an Open file action for every archived application material in the local dashboard

### Changed

- Archived PDFs and other supported documents now open in a separate browser tab through a local-only artifact endpoint

### Fixed

- Fixed material cards that displayed file metadata and checksums but provided no way to access the archived file

### Security

- Artifact storage paths remain private, and the server only reads files whose resolved paths stay inside the configured artifact directory

## [1.0.2] - 2026-09-20

### Added

- Persisted the validated rolling-24-hour coverage envelope and Jev-attempt count with each successful host mailbox sync

### Changed

- Doctor now requires current full-window coverage evidence for every selected host mailbox before reporting email or automation health

### Fixed

- Invalidated legacy host-sync timestamps that were created before complete 24-hour, all-message, fully paginated coverage could be proven

### Security

- Coverage evidence contains only window and decision-count metadata; mailbox credentials and message contents remain outside configuration

## [1.0.1] - 2026-09-20

### Added

- Added a validated host-batch coverage envelope for the complete rolling previous 24 hours, including explicit all-message and pagination-complete attestations
- Added per-batch decision summaries that show how many new messages were sent to Jev and which fallback engines handled any unusable Jev results

### Changed

- Daily Agent mail review now reads every message received in each selected mailbox during the previous 24 hours before deciding whether it is job-search related
- Jev now receives every new message in that full window before any fallback decision path; stable message IDs prevent duplicate Jev charges across overlapping daily windows

### Fixed

- Removed company, role, sender, subject, and recruiting-keyword prefilters that could hide an unfamiliar recruiting message before Jev saw it
- Host sync now rejects incomplete, keyword-filtered, or partially paginated coverage claims instead of advancing the mailbox cursor

### Security

- Full-window mail remains read-only and uses the existing private batch path; credentials and authentication links remain outside Git, prompts, logs, exports, and backups

## [1.0.0] - 2026-09-20

### Added

- Released the first stable CAREER JOURNAL version with the local application dashboard, evidence timeline, read-only mailbox workflow, and daily mail and deadline automations
- Included Jev-first recruiting-email classification, Agent fallback, CareerOps material routing, bilingual onboarding, and one-line Agent setup

### Changed

- Promoted the complete `v0.1.0-alpha.24` feature set to the stable `v1.0.0` release line
- Standardized the public repository, package, documentation, and setup prompts on `haowen-ai/career-journal`

### Fixed

- Consolidated all validated alpha fixes into the stable release, including multi-mailbox discovery, shared Codex scheduling, host sync freshness, macOS Keychain support, and Jev-first routing

### Security

- Kept mailbox and model credentials outside Git, prompts, logs, exports, and backups; configuration stores only local secret references

## [0.1.0-alpha.24] - 2026-09-19

### Added

- Added release validation that rejects tracked public files containing the retired GitHub owner namespace

### Changed

- Moved the repository, package scope, one-line Agent setup, documentation, tests, and local Git remote to `haowen-ai/career-journal`

### Fixed

- Replaced stale installation and release links that still pointed at the previous account name after the GitHub username change

### Security

- None

## [0.1.0-alpha.23] - 2026-09-19

### Added

- Added a prominent Jev-first product callout to both public landing pages, linked to TypeSafe AI's launch announcement

### Changed

- Explained above the setup instructions that enabled Jev evaluates every recruiting email first and that the current Agent's language model keeps the workflow available for users without Jev access

### Fixed

- Fixed the public landing pages hiding Jev support at the end of a feature list instead of presenting it as a core product capability

### Security

- None

## [0.1.0-alpha.22] - 2026-09-19

### Added

- Added regression coverage proving that enabled Jev and configured structured-LLM providers evaluate recruiting emails before local rules

### Changed

- Jev now evaluates every recruiting email first when enabled; unusable Jev results fall back to the configured structured LLM, then local rules, and finally manual review
- Rewrote the public Chinese README with a DeepSeek editorial pass and simplified the Chinese onboarding guide and Skill copy for everyday readers

### Fixed

- Removed documentation and runtime behavior that could bypass Jev for emails already recognized by deterministic rules

### Security

- Jev credentials remain in the configured private secret store and are never added to Git, prompts, logs, exports, or backups

## [0.1.0-alpha.21] - 2026-09-19

### Added

- Added CI coverage that verifies Codex scheduler checks under an explicitly controlled host timezone

### Changed

- Scheduler verification now accepts the runtime host timezone as an explicit dependency for deterministic agent and test execution

### Fixed

- Fixed Codex scheduler tests that passed only when the test machine happened to use the configured task timezone

### Security

- None

## [0.1.0-alpha.20] - 2026-09-19

### Added

- Added regression coverage for host mail runs that try to reuse an earlier sync

### Changed

- Agent mail collection now reads the saved cursor first, uses an overlap window, paginates every result page, and imports every matching message before advancing the cursor

### Fixed

- Prevented `mail-sync` from reporting a successful daily check when the host mailbox had not been synchronized during the preceding 30 minutes
- Prevented same-day recruiting messages from being silently skipped when a host batch was built from an inferred or stale cursor

### Security

- The stricter mail gate remains read-only and stores no mailbox credentials or authentication links

## [0.1.0-alpha.19] - 2026-09-19

### Added

- Added macOS Keychain secret references for Jev in the form `keychain:SERVICE:ACCOUNT`

### Changed

- Agent-managed Jev setup can keep the TypeSafe key in Keychain instead of requiring a long-lived shell environment variable

### Fixed

- Closed the gap between the private local credential onboarding promise and the Jev adapter's environment-only implementation

### Security

- Keychain values are resolved only at request time and are never written to config, logs, prompts, exports, or backups

## [0.1.0-alpha.18] - 2026-09-19

### Added

- Added one optional Jev enablement offer after the core Agent onboarding gates pass `doctor`

### Changed

- Agent-managed onboarding keeps `host-agent` active unless the user chooses Jev or a configured Jev capability is already discoverable

### Fixed

- Fixed first-run guidance that silently skipped Jev for users who already have access

### Security

- Jev credentials must enter through a private local path; the Agent must never request an API key or secret in chat or an Agent prompt

## [0.1.0-alpha.17] - 2026-09-19

### Added

- Added support for registering `mail-sync` and `deadline-review` to one shared Codex heartbeat with exact 20:00 and 20:15 branches
- Added explicit Agent-hosted Apple Mail synchronization instructions using bounded `email sync-host` batches

### Changed

- Codex onboarding now creates one heartbeat with `BYMINUTE=0,15` and verifies both CAREER JOURNAL task bindings against the same saved definition

### Fixed

- Fixed onboarding failure when Codex allows only one heartbeat for the current task
- Fixed the incorrect assumption that Agent-managed Apple Mail requires a separate callable adapter

### Security

- Host email remains read-only, batch files stay in the private data workspace, and mailbox credentials are never stored

## [0.1.0-alpha.16] - 2026-09-19

### Added

- Added an Apple Mail inventory procedure that opens the main window, expands `All Inboxes`, enumerates every top-level account, and cross-checks Mail Settings > Accounts
- Added regression coverage that prevents a selected message's mailbox from being treated as the complete account inventory

### Changed

- Agent onboarding must show the complete discovered account list before asking which one or more accounts are used for job search

### Fixed

- Fixed Apple Mail discovery that could report only the account associated with the currently selected message

### Security

- Account-settings inspection is read-only and must not modify Mail configuration

## [0.1.0-alpha.15] - 2026-09-19

### Added

- Added a current-checkout gate to the one-line Agent setup flow so an existing stale clone is safely fast-forwarded or replaced with an isolated fresh clone
- Added release tests that reject Agent onboarding instructions which request IMAP connection details or external model credentials

### Changed

- Agent onboarding now attempts host mailbox discovery before asking any mailbox question and asks only which discovered account or accounts are used for job search
- Missing Jev now selects the current Agent automatically; Jev access, model endpoints, and model keys are no longer first-run questions in Agent mode

### Fixed

- Removed contradictory PRD requirements that sent Agent-managed users into the standalone IMAPS and OpenAI-compatible setup path

### Security

- Existing modified checkouts are left untouched; onboarding uses a fresh isolated clone instead of overwriting local work

## [0.1.0-alpha.14] - 2026-09-19

### Added

- Added Agent-native mailbox onboarding that discovers signed-in host accounts and supports one or more user-selected job-search mailboxes
- Added trusted-host mailbox verification and the credential-free `host-agent` semantic fallback

### Changed

- One `mail-sync` task now covers every selected mailbox while preserving legacy single-mailbox workspaces
- Agent-managed onboarding no longer asks for IMAP settings or an external model Base URL and API key when the host already provides those capabilities

### Fixed

- Fixed first-run instructions that treated Agent-managed and standalone CLI/API setup as the same flow
- Made `doctor` require fresh verification and a successful read-only sync for every selected mailbox

### Security

- Host mailbox proof stores only the connector, selected address, local account label, and verification time; credentials remain in the host mail integration

## [0.1.0-alpha.13] - 2026-09-19

### Added

- Added an optional post-setup history-import interview for existing applications
- Added bounded sources for history review: read-only mailbox evidence, files, spreadsheets, or a guided interview

### Changed

- Kept the public one-sentence README setup request unchanged while moving the history-import behavior into repository instructions and the CAREER JOURNAL Skill
- Required Agents to present deduplicated candidate records for confirmation before writing them

### Fixed

- Prevented onboarding Agents from silently skipping the question about existing application history
- Kept unknown application dates, statuses, rejection reasons, and submitted-material identities empty instead of inferring them

### Security

- Historical mailbox review remains read-only, user-bounded, and optional

## [0.1.0-alpha.12] - 2026-09-19

### Added

- Added paired English and Simplified Chinese Getting Started guides for email, automation, CLI, backup, upgrade, and troubleshooting details
- Added a fully English product screenshot and localized synthetic preview data for the English landing page

### Changed

- Rebuilt both READMEs as concise product landing pages with a one-sentence Agent setup request at the top
- Made the setup entry explicitly usable with Codex, Claude Code, Cursor, and other repository-aware coding Agents
- Moved operational instructions out of the product landing page and linked to the detailed bilingual guides

### Fixed

- Prevented the English product preview from showing Chinese interface or synthetic event text
- Removed the duplicate two-option onboarding flow from the public landing page

### Security

- The one-line Agent setup keeps credentials in environment variables or an external secret store and asks users only for unavoidable authentication or account choices

## [0.1.0-alpha.11] - 2026-09-19

### Added

- Added two alternative Agent-first onboarding entries to the README: share only the repository URL, or copy a complete setup prompt
- Added repository-level Agent instructions that cover CAREER JOURNAL setup, TypeSafe Skill installation, account handoff, automation registration, verification, and the first run

### Changed

- Reduced new-workspace onboarding to two required daily tasks: `mail-sync` at 20:00 and `deadline-review` at 20:15 in the computer's detected time zone
- Made the Agent responsible for cloning, configuration commands, scheduler setup, verification, and `doctor`, leaving the user only unavoidable login, authorization, and account choices

### Fixed

- Removed the unrelated daily consolidation and scheduled backup jobs from the default onboarding flow while preserving them for existing-workspace compatibility and on-demand use
- Updated setup, doctor, smoke tests, bilingual documentation, the PRD, and repository Skills to enforce the same two-task contract

### Security

- Kept mailbox passwords and Jev or LLM API keys out of prompts, configuration values, logs, and Git; onboarding uses environment-variable names or an external secret store

## [0.1.0-alpha.10] - 2026-09-19

### Added

- Added CLI setup options for an OpenAI-compatible decision provider, including base URL, model name, environment-only key reference, and confidence threshold
- Added runtime construction of the structured-LLM email classifier from the saved provider configuration

### Changed

- Made Jev the preferred semantic engine and the configured structured LLM the automatic fallback when Jev is missing, unavailable, shadowed, malformed, unknown, or below threshold
- Marked Jev as a newly released early-access integration, based on TypeSafe AI's September 15, 2026 announcement
- Updated the English README, Simplified Chinese README, PRD, repository Skill, and dependency contract to describe the same decision order

### Fixed

- Prevented a missing or failed Jev call from sending every ambiguous recruiting email directly to manual review when a valid structured model provider is available
- Kept manual review as the final fallback when neither decision provider returns a valid, confident classification

### Security

- Kept Jev and model API keys outside configuration, prompts, logs, and Git by accepting only `env:VARIABLE` references

## [0.1.0-alpha.9] - 2026-09-19

### Added

- None

### Changed

- Rewrote the Simplified Chinese README in natural mainland Chinese while preserving the documented commands, links, product behavior, and third-party attribution
- Replaced the opaque wording around the four daily jobs with their exact purposes, default times, and the external schedulers that actually execute them

### Fixed

- Clarified that setup stores task configuration only and that completed onboarding requires real scheduler definitions plus matching successful runs
- Replaced literal technical translations with plain explanations for mailbox evidence, external imports, Jev decisions, and CareerOps material validation
- Updated documentation tests to validate the required safety meaning without forcing the previous literal Chinese wording

### Security

- Kept passwords and API keys represented only by environment-variable names or placeholder references in public documentation

## [0.1.0-alpha.8] - 2026-09-19

### Added

- None

### Changed

- Updated the previous-version upgrade smoke to create a valid synthetic read-only mailbox configuration for alpha.6 and newer workspaces
- Made the upgrade gate discover and preserve either the current CAREER JOURNAL identity or a legacy Job Search Ops identity

### Fixed

- Fixed the alpha.6-to-current upgrade gate, which still passed the removed `--skip-email` option and failed before testing any migration
- Removed hard-coded `.jobops`, `jobops-local-backup`, and `jobops.db` assumptions from the cross-version smoke test

### Security

- The synthetic upgrade fixture stores only environment-variable references and never connects to a mailbox

## [0.1.0-alpha.7] - 2026-09-19

### Added

- Added `--jev-secret-ref env:VARIABLE` setup support so Jev access can be enabled without storing a literal API key
- Added contract tests for the TypeSafe v1 request and Choice response, malformed output, low confidence, missing credentials, transient overloads, and untrusted endpoints
- Added bilingual Jev onboarding and architecture guidance based on the official TypeSafe Agent Skill and current API documentation

### Changed

- Made Jev the primary semantic classifier for ambiguous recruiting messages while retaining deterministic rules for explicit cases
- Routed unavailable, shadow, malformed, or below-threshold Jev results to manual review instead of a generic LLM
- Centralized the recruiting-email Choice question and its criteria for review and calibration

### Fixed

- Replaced the obsolete `question` and `choices` payload with the v1 `state`, `model`, and `questions` contract
- Parsed `answers.classification.choice` and `confidence` instead of treating the answer object as a classification
- Added bounded retries for documented HTTP 429 and 529 responses while leaving authentication failures non-retriable

### Security

- Restricted Jev credentials to `env:VARIABLE` references and pinned credential-bearing requests to `https://api.typesafe.ai/v1/systemone`
- Kept literal API keys out of configuration, logs, examples, exports, backups, and Git

## [0.1.0-alpha.6] - 2026-09-19

### Added

- Added `career-journal` as the primary CLI, repository Skill, launcher, package binary, and fresh-install identity
- Added upgrade coverage for legacy `.jobops` workspaces, `jobops-*` automations, and the `jobops` CLI alias
- Added a reproducible synthetic dashboard fixture and a SHA-256 manifest gate for the published product screenshot
- Added bounded host-managed email batches with deterministic matching, deduplication, independent cursors, and retry-safe ingestion
- Added a built-in certificate-verified IMAPS client for live account verification and read-only `EXAMINE` / `BODY.PEEK[]` sync
- Added direct `email verify-imap` and `email sync-imap` commands
- Added live scheduler probes for Codex heartbeats, launchd, cron, and Windows Task Scheduler, plus matching external-run evidence for all four daily tasks
- Added paired English and Simplified Chinese orchestration Skills and product requirements, with release checks for both language contracts

### Changed

- Renamed the GitHub repository and canonical package metadata to CAREER JOURNAL and `career-journal`
- New workspaces now store configuration, data, artifacts, backups, and scheduler definitions under `.career-journal/`
- New workspaces use `career-journal-*`, `io.career-journal.*`, and `CareerJournal-*` scheduler identifiers; upgraded tasks retain their existing platform identities
- Replaced the product preview records with recognizable big-company examples, each visibly marked `Demo` with a `DEMO-*` identifier
- Completed onboarding now requires a user-selected read-only mailbox plus a successful sync and one matching successful run for all four daily tasks within 36 hours
- Manual EML import remains available as a one-off fallback but no longer satisfies daily mailbox health
- Re-running setup now preserves custom schedules, notification policies, enabled state, and valid registrations unless the user explicitly changes them
- Backups now retain an explicit artifact metadata index while omitting artifact payloads by default
- Email onboarding now passes only after live IMAPS verification and a successful read-only sync within the freshness window; host connector JSON remains import-only and self-attested

### Fixed

- Added an explicit conflict error when both configurations exist, preventing a new workspace from silently shadowing a valid legacy workspace
- Preserved legacy automation IDs during reconfiguration so upgrades do not create duplicate scheduled tasks
- Kept the published `jobops-adapter.mjs` CareerOps bridge as a fallback while preferring `career-journal-adapter.mjs` for new setups
- Doctor no longer treats an email address, manual EML import, or generated scheduler definition as proof of a working daily workflow
- Changing a mailbox connector or task schedule now invalidates the old verification until the sync or external registration succeeds again
- Rebinding `mail-sync` to a different mailbox now clears the old cursor and execution health, and onboarding status follows the currently bound mailbox
- Existing databases with pending migrations are reported without being modified by setup, doctor, or ordinary runtime commands
- Migration dry-runs now inspect existing databases read-only without changing their journal mode
- Host batches now reject stale cursors, out-of-order fetches, changed replays, account or connector mismatches, and scheduler ID mismatches
- IMAP pagination now consumes the oldest bounded UID page and advances only to the highest fetched UID, preventing permanent gaps when more than 200 messages match
- Host batch evidence, events, and both cursors now commit atomically, so a stale or competing batch leaves no partial writes
- Scheduler verification now rejects pending claims, mismatched commands, malformed cron marker blocks, and unverified external runs
- Codex, launchd, cron, and Windows probes now reject malformed or duplicate definitions, extra recurrence fields, extra triggers or actions, and schedules that do not run exactly once per day at the configured local time
- Launchd verification now checks the schedule and time zone loaded by `launchd` as well as the on-disk plist, preventing an edited but unreloaded file from satisfying the gate
- Windows task creation now uses correct command-line quoting, refuses to overwrite a task created during a race, and deletes only a task that CAREER JOURNAL successfully created before verification failed
- Caller-authored host batches can no longer target an IMAPS account or establish live mailbox health; only a successful direct TLS fetch can advance IMAP verification and sync state
- Direct mailbox synchronization no longer counts as an observed scheduler run; only `automation run` with the verified external ID can establish that evidence
- Windows scheduler discovery and failed-install rollback now fail closed when the query is ambiguous or cleanup cannot be confirmed
- Generated OS scheduler commands now carry the registered external ID; native `mail-sync` installation is blocked until a secure scheduler credential provider is available

### Security

- Workspace conflict detection prevents writes from being split across two local data roots
- Existing loopback-only dashboard, credential-reference, and redacted-export boundaries remain unchanged
- README disclaimers and preview tests make clear that the example companies do not represent real applications, outcomes, affiliations, or endorsements
- CAREER JOURNAL stores only the host connector label and normalized evidence; mailbox passwords, OAuth tokens, cookies, and connector credentials remain with the host
- Failed email batches keep both mailbox and task cursors unchanged, and input size limits bound the host-sync surface
- Host mailbox setup rejects credential references, account listings omit them, and backups remove mailbox verification, sync health, and scheduler attestations so restores must verify again
- Secret-free backups no longer copy arbitrary artifact files, which may contain credentials or other private payloads
- Public setup rejects reserved or example email domains, and IMAP credentials remain environment-variable references rather than config, export, heartbeat prompt, or backup values

## [0.1.0-alpha.5] - 2026-09-19

### Added

- Added the bilingual CAREER JOURNAL dashboard with five application summaries, combined search and status filters, and expandable timelines and material records
- Added a privacy-filtered `/api/dashboard` snapshot that returns application details without artifact storage paths or raw event-source payloads
- Added a real browser screenshot generated from a temporary workspace containing only synthetic applications and materials
- Added locally bundled Tabler Icons 3.47.0 assets with the upstream MIT license and bilingual attribution
- Published bilingual dogfood evidence for the `v0.1.0-alpha.4` public tag

### Changed

- Renamed the public product to CAREER JOURNAL while retaining the existing `jobops` command for compatibility
- Changed the friendly local dashboard address to `http://career-journal.localhost:<port>`
- The dashboard now selects the browser language on first use, preserves an explicit English or Chinese choice, and sorts applications by the latest recorded activity
- Both READMEs now display the actual responsive application UI instead of an illustrated preview

### Fixed

- Replaced the separate minimal public dashboard with the same information hierarchy as the proven personal tracker: summary, search, filters, application facts, next-step guidance, event history, and material lifecycle
- Fixed the public interface gap that hid event and material history even though the local database already stored it

### Security

- Dashboard event sources are reduced to a controlled category before reaching the browser, and artifact storage paths remain private
- The committed product screenshot contains fictional companies, roles, dates, identifiers, events, and file names only
- The server remains loopback-only and accepts the exact `career-journal.localhost` Host and Origin in addition to standard loopback names

## [0.1.0-alpha.4] - 2026-09-19

### Added

- Added the reserved `job-search-ops.localhost` browser hostname without requiring DNS or hosts-file configuration
- Added integration coverage for the friendly dashboard URL, matching Origin hostname, and valid IPv6 loopback URL formatting
- Published bilingual dogfood evidence for the `v0.1.0-alpha.3` public tag

### Changed

- The default `jobops start` output and public onboarding now use `http://job-search-ops.localhost:<port>` instead of a raw loopback IP
- The product preview now displays the friendly local URL

### Fixed

- Replaced the developer-oriented `127.0.0.1` address in the new-user experience with a readable local product address

### Security

- The server continues to bind only to a loopback interface and accepts only the existing loopback hosts plus the exact `job-search-ops.localhost` Host and Origin

## [0.1.0-alpha.3] - 2026-09-19

### Added

- Added an interface preview with synthetic application data and accessible SVG metadata
- Added product, core-workflow, and intended-user sections in English and Simplified Chinese
- Added a release gate that enforces product-first README order and the presence of the interface preview
- Published bilingual dogfood evidence for the `v0.1.0-alpha.2` public tag

### Changed

- Reorganized both README home pages so visitors understand the product and see its interface before installation instructions

### Fixed

- Replaced the install-first landing experience with a product-oriented project introduction

### Security

- The public interface preview contains only synthetic companies, roles, dates, and statuses

## [0.1.0-alpha.2] - 2026-09-19

### Added

- Complete Simplified Chinese onboarding, attribution, CareerOps bridge, and built-in resume-rule documentation with English/Chinese navigation
- Opinionated reusable U.S. resume defaults derived from the project author's workflow, including the Education → Experience → Skills structure and final-PDF audit
- Configurable personal Skill or rule-file layering through `--material-rules`
- Published dogfood evidence for the `v0.1.0-alpha.1` public tag

### Changed

- First setup now documents and verifies computer time-zone detection; daily automations inherit the saved workspace time zone when no override is supplied
- CareerOps material requests now receive the built-in defaults followed by configured personal rule files
- Public contribution templates now provide English and Simplified Chinese prompts

### Fixed

- Removed the developer-specific Chicago time zone from new-user setup and automation examples
- Release checks now fail when paired bilingual public documentation or resume rules are missing

### Security

- Personal rules are stored as explicit file references; the public default contains no candidate contact details, education facts, or credentials

## [0.1.0-alpha.1] - 2026-09-19

### Added

- Local SQLite application, event, artifact, email, automation, and decision records
- Loopback dashboard and JSON API
- Read-only manual EML ingestion with deduplication and authentication-link redaction
- Portable daily task definitions and scheduler rendering for macOS, Linux, and Windows
- OpenAI-compatible structured provider, deterministic routing, and optional Jev shadow or active adapter
- Repo-local Job Search Ops and CareerOps material Skills
- Attribution, release checks, and tested onboarding documentation

### Changed

- None; this is the first public alpha

### Fixed

- Upgrade dogfood resolves the target revision before checking out the older source revision, so `HEAD` cannot drift to the old commit
- Failed or locked migrations no longer replace live SQLite files, preventing concurrent-write data loss
- Cross-origin, invalid-Host, and non-JSON local API mutations are rejected
- Automation runs no longer report success for unavailable handlers; local backup performs real work
- Email identity collisions detect changed content and decision/event writes are atomic
- Event command retries preserve ingestion timestamps and the documented aliases now work
- Repeated setup preserves the existing timezone unless a new timezone is supplied
- Doctor distinguishes configured and usable model, email, Jev, storage, and CareerOps capabilities
- Backups preserve safe environment-variable references while excluding secret values
- CareerOps material output must exist, match the application, and is archived with its verification state

### Security

- Credentials are referenced through environment variables and excluded from exports
- Submitted artifacts require explicit confirmation

[Unreleased]: https://github.com/haowen-ai/career-journal/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/haowen-ai/career-journal/releases/tag/v1.0.0
