# Third-Party Notices

[English](THIRD_PARTY_NOTICES.md) | [简体中文](THIRD_PARTY_NOTICES.zh-CN.md)

CAREER JOURNAL preserves credit for the independent work it integrates with. Inclusion here does not imply endorsement by any listed project.

## career-ops

- Project: [career-ops](https://github.com/career-ops-hq/career-ops)
- Author and maintainer: Santiago Fernández de Valderrama and contributors
- License: MIT; preserved in `docs/legal/licenses/career-ops-MIT.txt`
- Use here: pinned optional integration (installed from the fork [haowen-ai/career-ops](https://github.com/haowen-ai/career-ops), which keeps the original MIT license and adds job-board providers and a shared company catalog), company career-site role scans, material-routing Skill, capability checks, and adapter contract
- Trademark: the career-ops name and brand are governed by its separate trademark policy. CAREER JOURNAL uses the name only to describe compatibility and attribution

No career-ops source code is copied into this repository. Users install it separately when they want its material workflow.

## TypeSafe Agent Skills and Jev

- Project: [typesafe-ai/skills](https://github.com/typesafe-ai/skills)
- Author: TypeSafe AI
- License: MIT; preserved in `docs/legal/licenses/typesafe-ai-skills-MIT.txt`
- Use here: agent guidance for the primary Jev semantic decision adapter when a user configures access; no access is assumed

No TypeSafe Agent Skill source code is copied into this repository. The tracker continues to work without Jev. When Jev is enabled, it evaluates every recruiting email first; configured language models, local rules, and manual review provide the fallback path.

## Job-posting sources for role scans

CAREER JOURNAL 2.0 role scans read job postings only on the user's machine, at scan time, for the user's own search. The project bundles no job-posting data, keeps none in the repository, and redistributes none. Only the normalised leads the user keeps are stored, in the user's own local database.

### Greenhouse, Lever, and Ashby public job-board APIs (default)

- Endpoints: the public job-board APIs at `boards-api.greenhouse.io`, `api.lever.co`, and `api.ashbyhq.com`
- Use here: read-only, unauthenticated requests for the boards of the companies the user lists in their profile. Nothing is submitted to these services and no job data is redistributed
- Trademarks: Greenhouse, Lever, and Ashby are trademarks of their owners and are named only to describe compatibility. These vendors are not affiliated with this project and do not endorse it

### SimplifyJobs lists (opt-in)

- Project: the public internship and new-grad lists published by [SimplifyJobs](https://github.com/SimplifyJobs)
- License: none published
- Use here: an opt-in role-scan source only. It is off by default; the user turns it on and supplies the list URL in their own profile, and the list is read live on the user's machine at scan time

No SimplifyJobs data is bundled, cached in this repository, mirrored, or redistributed.

### CareerOps portal scans (opt-in)

CareerOps portal scans run through the career-ops integration described above, under its MIT licence and attribution, only when the user turns them on and CareerOps is installed.

## Anthropic TypeScript SDK

- Project: [anthropic-sdk-typescript](https://github.com/anthropics/anthropic-sdk-typescript) (npm `@anthropic-ai/sdk`)
- Author: Anthropic, PBC
- License: Apache-2.0; preserved in `docs/legal/licenses/anthropic-sdk-typescript-Apache-2.0.txt`
- Use here: the only runtime npm dependency, used to call Claude for role screening when the user configures an API key
- Installed with it from npm (not copied into this repository): @opentelemetry/api (Apache-2.0), @babel/runtime, @stablelib/base64, json-schema-to-ts, standardwebhooks, ts-algebra (MIT), fast-sha256 (Unlicense)

## Tabler Icons

- Project: [tabler/tabler-icons](https://github.com/tabler/tabler-icons)
- Author and maintainer: Paweł Kuna and contributors
- Version: 3.47.0
- License: MIT; preserved in `docs/legal/licenses/tabler-icons-MIT.txt`
- Use here: the dashboard's local arrow, clock, search, language, expand, and collapse SVG icons

The selected icons are stored locally so the dashboard remains usable without a CDN connection.
