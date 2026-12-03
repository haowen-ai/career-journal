# CAREER JOURNAL

[简体中文](README.zh-CN.md) · [Getting Started](docs/getting-started.md) · [Changelog](docs/releases/CHANGELOG.md) · [Third-party notices](docs/legal/THIRD_PARTY_NOTICES.md)

A local-first job-search workspace for people and AI agents. CAREER JOURNAL keeps applications, recruiting evidence, submitted materials, and next actions together without sending the database to a hosted service.

> **Jev-first decisions.** CAREER JOURNAL supports TypeSafe AI's newly released [Jev](https://typesafe.ai/blog/introducing-system-one-models-and-jev), now in early access. Each daily run reads every message received in the user-selected mailboxes during the previous 24 hours, without keyword prefiltering, and sends each message to Jev before deciding whether it is job-search related. Without Jev, the current Agent's language model handles the review, so the workflow still works.

## One-line setup

Paste this one sentence into **Codex, Claude Code, Cursor, or another repository-aware coding Agent**:

```text
Get the latest version of CAREER JOURNAL from https://github.com/haowen-ai/career-journal and set it up automatically; if an existing checkout is present, fast-forward it safely or use a fresh isolated clone, then read the latest AGENTS.md and complete onboarding.
```

The Agent handles cloning, setup, mailbox configuration, local time-zone detection, daily schedules, verification, and the first run. You only step in for an unavoidable login, authorization, or account choice. Afterwards it asks a few short rounds of questions about the roles you want, your materials, and common form answers; every question has options and can be skipped. [Read the full setup guide →](docs/getting-started.md)

## Product preview

![English CAREER JOURNAL dashboard showing synthetic example applications](docs/assets/dashboard-preview.en.png)

*Real browser capture with synthetic examples: the summary cards, where every submitted application went, and the fit filter (All / High / Medium / Low) with the "which fit level works better" comparison. Company names are illustrative and do not represent real applications, outcomes, affiliations, or endorsements. No personal data is included.*

## What it does

- Tracks each application, status change, deadline, interview, and next action
- Keeps your job-search profile and form answers on your computer, never in the repository
- Scans official job boards by your own criteria, verifies each posting, and queues roles by fit
- Rates every role and every submitted application high, medium, or low fit against your profile, then shows which level actually leads to interviews; the fit filter defaults to All, so you can ignore it
- Fills application forms in your own browser, including authorized typed e-signatures, and stops before submit: you sign in, enter codes, consent, review, and click submit yourself
- Imports existing applications from a bounded mailbox review, files, spreadsheets, or a guided interview after the user confirms the proposed records
- Discovers signed-in mail accounts, then reads the one or more accounts the user selects in read-only mode
- Keeps generated drafts, verified files, and the exact submitted resume or cover letter distinct
- Runs locally with SQLite and a browser dashboard at `http://career-journal.localhost:<port>`

## How it works: what the AI does, where you step in

```mermaid
flowchart TD
  subgraph night["Every night, unattended (AI)"]
    S["Scan official job boards<br/>with your criteria"] --> F["Read each posting<br/>from its official page"]
    F --> J["AI judge checks the posting<br/>against your rules and facts"]
    J --> D{"Decision"}
    M["Read-only mail check"] --> E["Record replies:<br/>assessment, interview, rejection"]
  end
  D -->|"not eligible"| X["Skipped, reason kept"]
  D -->|"eligible"| Q["Queue, with fit<br/>high / medium / low"]
  D -->|"unclear"| H["Question held for you"]
  H --> U1(["You: apply or skip, with a reason"])
  U1 --> Q
  Q --> U2(["You: pick a batch"])
  U2 --> A["AI agents fill the forms<br/>in your own browser"]
  A --> U3(["You: sign in, codes, CAPTCHA,<br/>review and submit"])
  U3 --> T["Application recorded"]
  E --> T
  T --> B["Dashboard: status flow,<br/>filter and compare by fit"]
  B --> U4(["You: see which fit level gets interviews,<br/>change a rule"])
  U1 -. "your answer becomes a rule" .-> R[("Your profile and rules,<br/>on your computer only")]
  U4 -.-> R
  R -.-> J
  classDef human fill:#fff4d6,stroke:#b7791f,color:#3d2c00
  class U1,U2,U3,U4 human
```

Rounded yellow boxes are the human steps; everything else runs without you. The AI never signs in, enters codes, solves CAPTCHAs, or takes assessments for you. When it cannot decide from the official posting and your rules, it holds the role and asks instead of guessing. Your answers, and what the dashboard shows about which fit level actually leads to interviews, go back into your rules, so the next night judges the way you would.

## Built for Agent workflows

The repository tells a compatible Agent how to configure the workspace from end to end. It supports Codex and Claude Code as well as other coding Agents that can read repository instructions and create scheduled jobs. Resume and cover-letter work can route through [CareerOps](https://github.com/haowen-ai/career-ops) (a fork of the independent MIT-licensed [career-ops-hq/career-ops](https://github.com/career-ops-hq/career-ops) project that adds job-board providers and a shared company catalog) plus CAREER JOURNAL's built-in U.S. resume rules.

## Documentation

- [Getting started and Agent setup](docs/getting-started.md)
- [Email, automation, CLI, backup, and upgrade guide](docs/getting-started.md#email-integration)
- [Profile, role scans, and assisted applying](docs/getting-started.md#profile-role-scans-and-assisted-applying)
- [CareerOps bridge](docs/integrations/careerops-bridge.md)
- [Product requirements](docs/superpowers/specs/2026-09-19-job-search-ops-prd-design.en.md)
- [Release history](docs/releases/CHANGELOG.md)

## Acknowledgements

CAREER JOURNAL builds on other people's work. Thank you to:

- [career-ops](https://github.com/career-ops-hq/career-ops) by Santiago Fernández de Valderrama and contributors (MIT). Role scans of company career sites and the resume and cover-letter workflow use career-ops through the [haowen-ai/career-ops](https://github.com/haowen-ai/career-ops) fork, which adds job-board providers and a shared company catalog. The career-ops name belongs to its project and is used here only to describe compatibility and origin.
- [Anthropic TypeScript SDK](https://github.com/anthropics/anthropic-sdk-typescript) (Apache-2.0), used for Claude-based screening.
- [TypeSafe Agent Skills](https://github.com/typesafe-ai/skills) by TypeSafe AI (MIT), the guidance for the optional Jev adapter.
- [Tabler Icons](https://github.com/tabler/tabler-icons) by Paweł Kuna and contributors (MIT), the dashboard icons.
- The public job-board APIs of Greenhouse, Lever, and Ashby, and the [SimplifyJobs](https://github.com/SimplifyJobs) internship lists (opt-in), read live on your machine.

Full notices and license texts: [THIRD_PARTY_NOTICES.md](docs/legal/THIRD_PARTY_NOTICES.md) and [licenses](docs/legal/licenses).

## Open source

CAREER JOURNAL is released under the [MIT License](LICENSE). Third-party projects and preserved license texts are listed in [THIRD_PARTY_NOTICES.md](docs/legal/THIRD_PARTY_NOTICES.md) and [licenses](docs/legal/licenses).
