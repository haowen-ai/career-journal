# 使用指南

[产品主页](../README.zh-CN.md) | [English](getting-started.md)

## 环境要求

- Node.js 24 或更新版本
- Git，用于安装和更新
- 一个真实、只读的邮箱连接。Agent 模式可以使用电脑邮件应用中已经登录的账号；独立模式可以使用 TLS IMAPS
- 一个能够按时执行两个必需时间点的 Agent 或调度器
- 用户明确选择哪些已识别账号用于求职，可以选择一个或多个
- 仅代填申请需要：宿主 Agent 的浏览器能力，例如 Claude in Chrome 或 Codex 浏览器

## 一句话安装

把下面这一句话发给 Codex、Claude Code、Cursor 或其他能够读取仓库的编程 Agent：

```text
请从 https://github.com/haowen-ai/career-journal 获取最新版本并自动安装配置 CAREER JOURNAL；如果本机已有旧副本，请安全快进，无法安全快进时使用新的隔离副本，然后读取最新 AGENTS.md 并完成首次配置。
```

Agent 会先取得最新仓库副本，再读取 [`AGENTS.md`](../AGENTS.md) 和仓库 Skill，检测电脑的 IANA 时区，配置用户选择的只读邮箱，创建并验证两个每日任务，各运行一次，最后执行 `doctor`。在 Codex 中，这两个时间点由一个共享的 Codex heartbeat 承载；在 Claude Code 桌面版中，由一个共享的定时任务承载。Agent 会直接使用当前环境已有的邮箱能力，只读获取所选邮箱过去 24 小时内收到的全部邮件，不先用关键词筛选，整理成有大小限制的同步批次，再通过 `email sync-host` 导入，不需要等待单独的 Apple Mail 适配器。技术配置通过后，Agent 会询问用户是否需要导入历史投递。用户只需处理无法代办的登录、授权、账号选择，以及确认待导入的历史记录。

在 macOS 上，Agent 必须先识别 Apple Mail 中已经登录的邮箱账号，再提出配置问题。它会打开 Mail 主窗口、显示侧边栏、展开 `All Inboxes`，列出全部顶层账号；当前选中邮件不能代表完整账号清单。如果界面只显示账号名称，Agent 会只读查看 Mail 设置 > 账户，不修改任何设置。两个位置显示的账号数量不一致时，不得声称已经找全或完成配置。接下来，Agent 只询问哪些已识别邮箱用于求职。如果没有可访问的账号，用户先登录 Apple Mail 或其他受支持的邮件应用，Agent 再继续配置。可选的 Jev 配置不会阻塞基础配置：已经配置时直接复用，否则先用当前编程 Agent 完成邮箱和自动化设置。`doctor` 通过后，Agent 会询问一次是否启用 Jev；用户选择跳过、没有权限或暂时不启用时，继续使用 `host-agent`。用户选择启用时，Agent 协助使用官方控制台和 Skill；启用后，过去 24 小时完整批次中的每一封新邮件都会先交给 Jev 判断。Agent 模式不得询问 Base URL，也不得要求用户在聊天或 Agent prompt 中粘贴、发送或提供 API Key 或 secret。在 macOS 上，Agent 会把新建 Key 保存到系统钥匙串，CAREER JOURNAL 只接收 `keychain:career-journal-typesafe:<本地账户>` 引用。IMAPS 和外部模型凭据只用于后面的独立 CLI/API 配置。

### 可选的历史投递导入

技术配置通过后，Agent 会询问用户是否需要导入历史投递。用户可以选择限定范围的只读邮箱检查、文件或表格导入、简短问答，也可以跳过。Agent 会先整理候选记录，得到用户确认后再写入；不得推测缺失的日期、状态、拒绝原因或实际提交材料，也不能把旧的简历草稿当成实际提交版本。

### 个人资料问答

`doctor` 通过、Jev 和历史投递导入两个问题已回答或跳过之后，Agent 会用 `profile status`、`profile questions`、`profile set` 和 `profile answer` 进行一次简短的个人资料问答。每轮最多问 4 个问题，每题给出选项并加“其他”，每题都可以跳过；跳过的题在第一次用到时再问。简历里已经能读出的内容会先填好，只请用户确认。

| 轮次 | 问什么 | 用途 |
|---|---|---|
| 1 | 实习还是全职、哪一季，主次方向，按先后排列的地点和是否接受远程，学历和毕业时间，工作身份，一定不要的岗位 | 决定扫描哪些岗位、跳过哪些 |
| 2 | 要上传的那一份简历、可选的成绩单、LinkedIn、GitHub 和个人网站，以及从简历读出的每段学历和工作经历 | 决定上传和填写什么 |
| 3 | 常见表单题：联系方式、自愿披露（每项都可以选“不愿透露”）、语言、到岗时间、期望薪资的写法等 | 生成用户自己的答案表 |
| 4 | 关注哪些公司、是否开启 CareerOps 和 SimplifyJobs 来源，一批投几个、每天几点扫描和怎么通知、要不要每天定时扫描，以及固定的硬规矩 | 决定去哪里扫描、多快投递；硬规矩只展示，不能关闭 |

核心配置不依赖个人资料。第 1、2 轮完成前不能使用代填申请；第 1 轮完成且至少设置了一个扫描来源之前不能扫描岗位。从 1.x 升级时，Agent 先从已有申请、配置和简历中推断能推断的内容，请用户逐项确认，再只补问仍缺的项。资料文件、命令和扫描来源见[个人资料、岗位扫描与代填申请](#个人资料岗位扫描与代填申请)。

## 独立使用 CLI 或 API 配置

把下面的邮箱信息替换成实际用于求职的账号。应用专用密码或服务凭据应放在受保护的环境变量或密钥管理工具中；`setup` 只保存 `env:VARIABLE` 形式的引用，不保存凭据本身：

```sh
export CAREER_JOURNAL_HOME="$HOME/job-search"
export JOB_EMAIL="你的真实邮箱"
export IMAP_HOST="邮箱服务商的 IMAPS 主机"
export IMAP_USER="$JOB_EMAIL"
# 通过受保护环境或 secret store 提供 CAREER_JOURNAL_IMAP_PASSWORD 和 TYPESAFE_API_KEY。
# Setup 只保存 env: 引用。
node ./bin/career-journal.mjs setup \
  --home "$CAREER_JOURNAL_HOME" \
  --email-provider imap \
  --email-address "$JOB_EMAIL" \
  --imap-host "$IMAP_HOST" \
  --imap-user "$IMAP_USER" \
  --secret-ref env:CAREER_JOURNAL_IMAP_PASSWORD \
  --jev-secret-ref env:TYPESAFE_API_KEY
node ./bin/career-journal.mjs email verify-imap \
  --home "$CAREER_JOURNAL_HOME" \
  --account "imap:$JOB_EMAIL"
```

在 macOS 上，也可以使用系统钥匙串引用，例如 `--jev-secret-ref keychain:career-journal-typesafe:$USER`。Key 本身不会写入配置、日志、prompt、导出或备份。

如果没有 Jev 权限，去掉 `--jev-secret-ref`，改为配置默认的大语言模型判断路径。API Key 仍只保存在环境变量中：

```sh
node ./bin/career-journal.mjs setup \
  --home "$CAREER_JOURNAL_HOME" \
  --model-provider openai-compatible \
  --model-base-url "$MODEL_BASE_URL" \
  --model-name "$MODEL_NAME" \
  --model-secret-ref env:MODEL_API_KEY
```

`setup` 会读取当前电脑的 IANA 时区，并在数据库中写入以下两项已启用的任务设置：

| 本地时间 | 任务 | 作用 |
|---|---|---|
| 20:00 | `mail-sync` | 通过 TLS 验证并只读抓取所选邮箱，再导入招聘进展 |
| 20:15 | `deadline-review` | 检查测评、面试或 Offer 阶段的申请 |

这些数据库记录不会自动执行。Codex 的同一任务只能创建一个 heartbeat，因此应创建一个共享的 Codex heartbeat，规则为 `FREQ=DAILY;BYHOUR=20;BYMINUTE=0,15;BYSECOND=0`。prompt 按本地时间执行：20:00 先完成只读邮箱同步，再运行 `mail-sync`；20:15 运行 `deadline-review`，如果当天邮箱同步尚未成功，则先重试邮箱。把同一个真实 automation ID 分别登记到 CAREER JOURNAL 的两个任务：

```sh
node ./bin/career-journal.mjs automation register-external --home "$CAREER_JOURNAL_HOME" --task mail-sync --driver codex --external-id "$DAILY_AUTOMATION_ID"
node ./bin/career-journal.mjs automation register-external --home "$CAREER_JOURNAL_HOME" --task deadline-review --driver codex --external-id "$DAILY_AUTOMATION_ID"
```

每次登记都会输出一条 `codexCommandLine`。把两条字符串完整地分行写入同一个 heartbeat prompt，并写明检测到的 IANA 时区。Agent 自己充当宿主邮箱连接器：运行邮件命令前，它必须读取每个选中账号过去完整 24 小时内收到的全部邮件，不做关键词预筛，在私有数据目录中写入每个账号的只读同步批次，再调用 `email sync-host`。随后使用两个任务分别核对同一份 heartbeat 定义，并各运行一次：

```sh
node ./bin/career-journal.mjs automation verify --home "$CAREER_JOURNAL_HOME" --task mail-sync
node ./bin/career-journal.mjs automation verify --home "$CAREER_JOURNAL_HOME" --task deadline-review
node ./bin/career-journal.mjs automation run --id career-journal-mail-sync --home "$CAREER_JOURNAL_HOME" --external-id "$DAILY_AUTOMATION_ID"
node ./bin/career-journal.mjs automation run --id career-journal-deadline-review --home "$CAREER_JOURNAL_HOME" --external-id "$DAILY_AUTOMATION_ID"
node ./bin/career-journal.mjs doctor --home "$CAREER_JOURNAL_HOME"
node ./bin/career-journal.mjs start --home "$CAREER_JOURNAL_HOME"
```

IMAPS 邮件处理器会先完成账号认证，再用 `EXAMINE` 以只读方式打开邮箱，并通过 `BODY.PEEK[]` 获取邮件。只有邮件成功写入本地后，系统才会更新 UID 游标；如果邮箱没有新邮件，空结果仍算一次成功同步。

只有 `doctor` 同时通过邮箱和自动化检查，首次配置才算完成。邮箱检查要求最近 36 小时内至少有一次真实的 IMAPS 认证或可信宿主验证，以及一次成功只读同步；自动化检查要求系统能够读取调度器中实际保存的定义，而且两个必需任务都曾使用匹配的外部 ID 成功运行一次。在 Codex 中，两项任务可以共享同一个真实 automation ID。以后再次执行 `setup` 时，已保存的时间、通知策略、启用状态、登记信息和时区都会保留，除非用户明确要求修改。

可以在仓库中使用 `node ./bin/career-journal.mjs ...`。如果当前 Node.js 安装包含 npm，可运行 `npm link` 全局安装 `career-journal` 命令。

看板地址是 `http://career-journal.localhost:<port>`。`.localhost` 是专门为本机保留的域名，不需要购买域名、配置 DNS 或修改 hosts 文件。服务底层仍然只监听本机环回接口，不会开放到局域网。

## Agent 与 API 运行方式

### Agent 自动配置

把仓库地址和一句话安装要求交给 Codex、Claude Code、Cursor 或其他能够读取仓库的编程 Agent。Agent 会先识别已经登录的邮箱账号，只询问哪一个或多个用于求职，不会要求用户填写 IMAP 技术参数。随后按照电脑检测到的时区创建单个共享的 Codex heartbeat，用两个每日时间点分别运行邮件同步和截止事项检查，并把同一个 automation ID 与两条完整命令绑定。在 Claude Code 桌面版中，改用一个共享定时任务和 `claude-code` driver 完成同样的绑定。Agent 自身就是宿主邮箱连接器，会为所选邮箱生成 `email sync-host` 所需的只读批次。

完成后，Agent 会重新读取实际保存的自动化定义，检查时间、时区和命令，再分别运行一次。只有每个选中邮箱和两个任务都通过 `doctor`，技术配置才会结束；随后 Agent 会提供先确认再写入的可选历史投递导入。宿主邮箱批次本身不能证明账号身份，Agent 必须在实际看到已登录账号后记录可信宿主验证。简历和求职信任务由独立的 `careerops-materials` Skill 处理。

### 本地 API 与语义判断

运行 `career-journal start --home <data-directory>` 可以启动本地看板和 JSON API。通用方案使用内置 IMAPS 客户端，并要求调度器能把指定的 IMAP 和决策服务环境变量安全提供给 `mail-sync`。

在 macOS、Linux 或 Windows 上，`automation install` 目前可以安装并检查 `deadline-review`。独立模式会拒绝直接安装需要凭据的 `mail-sync`，因为自动生成的系统任务还没有安全、跨平台的凭据注入方式。启用 Jev 后，过去 24 小时完整批次中的每一封新邮件都先由 Jev 判断。Jev 不可用、报错、置信度不足或输出无效时，再交给已配置的大语言模型；没有可用模型时由本地规则兜底，仍无法确定才进入人工复核。所有结果只生成待审核记录，不会直接改变申请状态。

## 邮箱集成

完整的内置方式是 `--email-provider imap`。它会建立经过证书校验的 TLS 连接，通过 `env:VARIABLE` 引用读取凭据，以只读方式打开邮箱，获取邮件时不设置 `Seen` 标记，并使用 `UIDVALIDITY` 和 UID 记录同步位置，以便中断后继续：

```sh
node ./bin/career-journal.mjs email verify-imap --home "$CAREER_JOURNAL_HOME" --account "imap:$JOB_EMAIL"
node ./bin/career-journal.mjs email sync-imap --home "$CAREER_JOURNAL_HOME" --account "imap:$JOB_EMAIL" --external-task-id "$MAIL_SYNC_ID"
```

定时任务使用稳定的任务 ID：`automation run --id career-journal-mail-sync --home <absolute-home> --external-id <registered-id>`。它调用的仍是同一套直接 IMAPS 同步逻辑，每次成功连接真实邮箱都会刷新验证状态。调度进程必须能读取 `secret-ref` 指向的环境变量；变量值始终保留在 CAREER JOURNAL 之外，不能写入 heartbeat prompt 或操作系统任务定义。`email list` 不会返回凭据，批次文件和备份中也不会复制凭据。

`--email-provider host` 表示由 Codex、API 客户端或其他运行环境负责登录邮箱并进行只读获取。CAREER JOURNAL 只保存服务名称、邮箱地址、连接器标签、同步位置和整理后的邮件证据，不保存邮箱密码、OAuth Token、会话 Cookie 或连接器凭据。导入批次本身仍属于自我声明；Agent 必须先通过宿主集成实际看到对应账号，再记录短期有效的可信宿主验证：

```sh
career-journal email verify-host --home ~/job-search --account host:candidate@example.com --connector apple-mail --address candidate@example.com --external-id local-mail-account-id
```

这里的 external ID 是稳定的本地账号标识，不是凭据。`doctor` 要求每个选中邮箱在最近 36 小时内同时存在可信验证和成功的只读同步。

运行环境先把有大小限制的 JSON 批次写入私有临时文件，再调用本地导入命令：

```json
{
  "accountId": "host:candidate@example.com",
  "connector": "gmail",
  "readOnly": true,
  "beforeCursor": null,
  "afterCursor": "provider-cursor-after-this-page",
  "runId": "unique-provider-run-id",
  "fetchedAt": "2026-09-19T01:05:00Z",
  "coverage": {
    "mode": "rolling-24h-all-messages",
    "windowStart": "2026-09-18T01:05:00Z",
    "windowEnd": "2026-09-19T01:05:00Z",
    "allMessages": true,
    "paginationComplete": true
  },
  "externalTaskId": "the-registered-mail-sync-id",
  "messages": [
    {
      "sourceId": "provider-message-id",
      "from": "recruiting@example.com",
      "to": "candidate@example.com",
      "subject": "Application update",
      "sentAt": "2026-09-19T01:00:00Z",
      "body": "Message text",
      "applicationId": "optional-known-application-id"
    }
  ]
}
```

```sh
career-journal email sync-host --home ~/job-search --account host:candidate@example.com --file /private/path/mail-batch.json
```

`accountId`、`connector` 和 `externalTaskId` 必须分别与已配置邮箱和当前 `mail-sync` 任务的登记信息一致。生成批次前应立即通过 `email list` 读取当前游标，`beforeCursor` 必须原样复制这个已保存的值。`afterCursor` 表示本次获取完成后的新位置，`runId` 必须在每次获取时保持唯一。运行方只能按收件时间读取过去完整 24 小时内的全部邮件，不得先用发件人、公司、岗位、标题、求职关键词或已有申请进行筛选。必须翻完全部结果页、纳入每一封邮件，并按邮件服务返回的稳定邮件 ID 去重。宿主批次必须写明 `rolling-24h-all-messages`、实际起止时间、`allMessages: true` 和 `paginationComplete: true`，否则导入器会拒绝推进游标。启用 Jev 后，批次里的每一封邮件都会先交给 Jev，再由 CAREER JOURNAL 判断是否与求职有关。只有完整批次成功导入后，才能运行邮件自动任务命令。

CAREER JOURNAL 会拒绝过期或顺序错误的批次，并在同一个数据库事务中写入全部邮件证据和两个同步位置；如果发生并发冲突或处理中途失败，不会留下只写入一部分的数据。`docs/examples/initial-mail-sync.json` 只是合成测试数据，不能证明某个真实连接器或邮箱已经可用。手动导入 EML 仅用于临时补充单封邮件，不能代替每日邮箱同步，也不能让 `doctor` 通过：

```sh
career-journal email configure --home ~/job-search --provider manual-eml --address "$JOB_EMAIL"
career-journal email import-eml --home ~/job-search --account "manual-eml:$JOB_EMAIL" --id example-engineer --file message.eml
```

## 常用命令

```sh
career-journal application add --home ~/job-search --company "Example" --role "Engineer"
# Handshake 线索：页面写了雇主的职位编号就用 --official-id 传入；已投过的同一岗位按 already_submitted 跳过
career-journal application add --home ~/job-search --company "Example" --role "Engineer Intern - Summer 2027" --job-url https://school.joinhandshake.com/jobs/1234567 --official-id 7654321
career-journal event add --home ~/job-search --id example-engineer --type application_submitted --title "Application submitted" --status-after applied
career-journal task add --home ~/job-search --id example-engineer --kind assessment --title "Online assessment" --platform "HackerRank" --due-at 2026-10-01T23:59:00-07:00 --link https://example.com/invite
career-journal task list --home ~/job-search --status open
career-journal email list --home ~/job-search
career-journal automation list --home ~/job-search
career-journal export json --home ~/job-search --output applications.json
career-journal profile status --home ~/job-search --json
career-journal profile answer --home ~/job-search --question "Preferred name" --answer "Alex" --source user
career-journal scan run --home ~/job-search --dry-run
career-journal queue list --home ~/job-search --json
career-journal start --home ~/job-search
```

## 个人资料、岗位扫描与代填申请

岗位扫描和代填申请都读取一份私密的个人资料。`doctor` 通过后，Agent 通过[个人资料问答](#个人资料问答)帮你建立它。`setup` 不会创建任何资料文件，CLI 也不会交互提问：由 Agent 读取问题、用你的语言提问，再逐项保存答案。

### 个人资料与答案表

- `<home>/.career-journal/profile/profile.json` 保存第 1、2、4 轮的结构化答案
- `<home>/.career-journal/profile/answers.md` 保存第 3 轮的表单答案，以及投递时新回答的每道题；新答案追加到 `## Learned while applying` 下，并注明日期和来源
- 简历和成绩单只记录文件路径，不复制。这两个文件只有本人可读写（文件 `0600`，目录 `0700`），只保存在你的电脑上，绝不应放进 Git 仓库。空白模板位于 `config/profile.template.json` 和 `config/answers.template.md`

```sh
career-journal profile questions --json
career-journal profile questions --round 1 --unasked --json --home ~/job-search
career-journal profile skip --home ~/job-search --key exclusions
career-journal profile questions --missing --json --home ~/job-search
career-journal profile set --home ~/job-search --key search.jobType --value internship
career-journal profile set --home ~/job-search --key search.locations --value '[{"label":"New York, NY","match":["new york","nyc"]}]'
career-journal profile set --home ~/job-search --key materials.resumePath --value ~/job-search/resume.pdf
career-journal profile answer --home ~/job-search --key legal-name --answer "Alex Example"
career-journal profile answer --home ~/job-search --question "How did you hear about us?" --answer "Company careers page"
career-journal profile status --json --home ~/job-search
career-journal profile show --home ~/job-search
```

- `profile questions` 列出四轮问题（求职目标、申请材料、常用表单答案、扫描来源与节奏），每个问题都有英文和中文提问、选项、是否必填，以及答案保存的位置，另附固定的硬规矩。`--round N` 只看某一轮；`--unasked` 列出还没回答、也没跳过的全部必答和选答题，问答时就用它；`--missing` 只列出仍未回答的必填项，并标出你跳过的项目。`profile skip --key <问题标识>` 记录跳过的问题
- `profile set` 写入 `profile.json`，第一次写入时自动创建。`--key` 可以是 `search.season` 这样的点路径，也可以是 `season` 这样的问题键；`--value` 可以是 JSON 或纯文本，`--value null` 用于清空可选项。每次写入都会校验；简历和成绩单路径必须是绝对路径（或以 `~/` 开头），并且指向可读取的文件
- `profile answer` 写入 `answers.md`，并记录来源（默认 `user`）和日期。带 `--key` 时，第 3 轮的常用表单答案在“Common form answers”下只保留一行，再次回答会原地更新；带 `--question` 时，这一行追加到“Learned while applying”下
- `profile status` 显示哪几轮已完成，以及扫描和填表是否就绪。扫描需要第 1 轮完成并至少设置一个扫描来源；填表需要第 1、2 轮完成且简历文件可读取。`doctor` 会增加 `profile` 和 `apply` 两行，只作为警告，没有个人资料也能完成核心配置

### 岗位扫描与待投队列

`scan run` 读取工作区里的个人资料（也可用 `--profile <path>` 指定），只读地从扫描来源抓取职位，按资料筛选、去重、评估匹配度，再把剩下的职位记为 `lead` 状态的申请。`--dry-run` 只预览，不写入任何内容，也不调用任何模型。

```sh
career-journal profile set --home ~/job-search --key sources.atsBoards --value '[{"ats":"greenhouse","board":"examplecorp","company":"ExampleCorp"}]'
career-journal scan run --home ~/job-search --dry-run
career-journal scan run --home ~/job-search --json
career-journal queue list --home ~/job-search
career-journal queue list --home ~/job-search --approved --json
career-journal queue verify --home ~/job-search --id <application> --result ok --reason "Official posting checked" --deadline 2026-10-15T23:59:00-04:00
career-journal queue verify --home ~/job-search --id <application> --result skip --reason "PhD students only"
career-journal queue verify --home ~/job-search --id <application> --result skip --reason "Not for me" --actor user
career-journal queue siblings --home ~/job-search --url <job link>
career-journal queue score --home ~/job-search
```

- **关注的公司（默认来源）：** `sources.atsBoards` 中各公司在 Greenhouse、Lever 和 Ashby 上的官方公开职位板接口。你说出公司名，Agent 从公司自己招聘页上的链接找到职位板标识（`boards.greenhouse.io/<token>`、`jobs.lever.co/<token>` 或 `jobs.ashbyhq.com/<token>`），用 `profile set --key sources.atsBoards` 写入完整列表，并确认 `scan run --dry-run` 中每个职位板都显示 `ok`。使用其他招聘系统的公司无法这样扫描，Agent 会告诉你是哪几家
- **CareerOps（用户自选开启）：** `sources.careerOps` 为 `true` 且检测到锁定版本的 CareerOps 时使用。CareerOps 目录里有 `career-journal-adapter.mjs` 桥接时用它；没有时由内置的只读桥接运行 CareerOps 自己的 dry-run 职位板扫描，扫描其 `portals.yml` 里的公司，职位名称筛选放宽到实习和 co-op，不做地点筛选，因为下面的个人资料筛选会决定去留。完整扫描需要几分钟。每个用户的 `portals.yml` 按其偏好生成：读用户的偏好（行业、公司规模、地区、方向、点名的公司），从分叉的共享公司目录 `templates/portals.catalog.yml` 里挑出符合的公司，名字一行一个写进文件，在 CareerOps 目录运行 `node scripts/build-portals.mjs --select <名单文件>`；目录里没有的公司，用对应的抓取器补上，最后用 `node validate-portals.mjs` 检查。目录是共享的，选择是个人的
- **SimplifyJobs（用户自选开启）：** 只有当你开启 `sources.simplify.enabled` 并填写 `sources.simplify.url` 时才读取；更多列表链接可以写进 `sources.simplify.urls`，同一个职位出现在两份列表里只保留一次。这份列表没有许可证，因此只在扫描时在你的电脑上实时读取，项目不打包、不在仓库中缓存、也不再分发；见[第三方开源声明](legal/THIRD_PARTY_NOTICES.zh-CN.md)
- **筛选：** 条件全部来自个人资料：季度与职位类型、方向关键词、学历（只招博士或只招本科生的写法；只是提到本科学位不会被排除）、公民身份、安全许可、出口管制或签证担保要求、明确写出不提供转正机会的职位，以及按 `search.locations` 顺序和 `remoteOk` 计算的地点排序。地点写了 `"seasons":["summer"]` 时只对暑期岗位生效，写了 `"seasons":["off-season"]` 时只对秋季、冬季、春季学期以及没写暑期的 co-op 生效；不写 `seasons` 的地点对所有学期生效。每个被排除的职位都在 `--json` 输出中写明原因
- **去重：** 来源 ID 相同、链接中的职位编号相同、链接相同，或同一公司的职位名称几乎一致，都算同一个职位，只投一次。已经投递或已跳过的职位不会再次进入队列；名称相近的职位会进入队列并标注“可能重复”
- **匹配度：** 先由 Jev 给出 `high`、`medium` 或 `low`，再交给已配置的大语言模型。两者都没有时，用本地规则判断：职位名称含主要方向为 `high`，含次要方向为 `medium`，并在备注中写明是规则判断
- **队列：** Agent 逐个阅读新职位的官网原文，再用 `queue verify --id <application> --result ok|skip --reason <原因> [--deadline <iso>]` 记录；每个“不投”都有原因，`skip` 会把线索改为 `withdrawn`，并记录一条带原因的事件。默认记为 Agent 按规则跳过；用户本人不投时加 `--actor user`。规则作废后，`queue reopen --reason <前缀> [--apply]` 把按该规则撤下的申请交回审查。`queue list` 列出尚未跳过的线索，按匹配度、截止时间、地点排序和发布时间排列；加 `--json` 时每个岗位带 `userReview`（你在看板上点过「投」为 `"approved"`，否则为 `null`），`queue list --approved` 只列出你点过「投」的岗位（见[在看板上审核：投或不投](#在看板上审核投或不投)）。`queue score [--all] [--limit <n>] [--dry-run]` 给还没有匹配度的队列岗位评分（例如 2.0 之前记录的或手动加的线索），评分方式与扫描相同：先 Jev，再大语言模型，最后规则；`--all` 会重新评所有队列岗位
- **同一项目的多个职位编号：** 有的公司把同一个项目按办公地点拆成几个职位编号。同一家公司、同一标题的申请算同一个项目；Workday 职位的办公地点以链接里的地点为准，页面另列的地点不算。`queue list` 为这类线索附上 `program`（每个编号的地点、是否在 `search.locations` 范围内、状态和跳过原因），并选出代表：范围内已投的那个；没有就选范围内地点最好的那个。范围外的编号永远不当代表，已投的也不算；不是代表的队列线索标 `programOk: false`、附说明并排到最后。`queue siblings --id <application> | --url <job link>` 对任何状态的申请给出同样的视图，挑投递批次前先看一下
- **看板：** 线索卡片显示匹配度、按工作区时区显示的截止时间和剩余天数（或“已过截止”“未写截止日期”）、地点、来源，以及岗位原文是否已核实。**投递队列**筛选列出的岗位与 `queue list` 相同。**准备中**和**投递队列**两个视图可以按截止时间（默认）、匹配度或最新加入排序，也可以只看某一档匹配度，浏览器会记住这两项选择。按匹配度排序时与 `queue list` 顺序一致，只是浏览器中不按地点顺序排。被跳过的岗位显示在**已结束**中，并附跳过原因。**准备中**的每个待投岗位都有**投**和**不投**按钮，见[在看板上审核：投或不投](#在看板上审核投或不投)
- **等待我投递：** 看板上“测评与面试准备”上方的区块列出没有跳过的线索和已准备材料的岗位，截止时间最近的排在前面，分为今天要投（2 天内截止，或刚过截止不到 1 天）、本周截止、稍后和未写截止日期，每行都有**打开官网**链接
- **每日扫描（可选）：** 只有你在第 4 轮同意后才创建，而且总是单独的定时任务：另建一个 Codex heartbeat 或 Claude Code 定时任务，在 `pace.scanTime` 运行。它不能加入运行 `mail-sync` 和 `deadline-review` 的共享任务，那个任务固定在 20:00 和 20:15 运行，也不接受其他任务。`automation configure --task role-scan --enabled` 的时间取自 `pace.scanTime`，`automation register-external --task role-scan` 登记新任务自己的 ID。新用户配置时不会创建它，`doctor` 也不要求它

### 代填申请

用户说“开始投”后，Agent 按 [`career-journal-apply`](../.agents/skills/career-journal-apply/SKILL.zh-CN.md) Skill 执行：

1. 取排在最前面、已核实的 N 个岗位（`pace.batchSize`，默认 5），你在看板上点过**投**的排在最前，去掉已经投过的
2. 每个岗位交给一个子 Agent。它自己新开一个浏览器标签页，按答案表填表，上传用户选定的简历，停在提交前
3. 标签标题显示每个标签页需要什么：🔑待登录、🤖待验证、❓待回答、👆待点击、✅待提交。Agent 用一句话告诉用户每个标签页要做什么
4. 答案表没有覆盖的必填题会带着选项转给用户；回答用 `profile answer` 保存，下次直接使用
5. 用户提交后，Agent 用确认邮件或网站的“已收到”页面核对，再记录 `event add --status-after applied`。测评和面试邀请用 `task add` 记录，带 `--due-at`、`--due-note` 和 `--link`

硬规矩是 Skill 中的固定文字，会在第 4 轮展示，任何设置都不能关闭：

- 不点任何写着 Submit* 的按钮
- 不登录、不注册账号，不输入密码或验证码，不绕过 CAPTCHA
- 不勾同意、声明或仲裁条款。姓名和日期电子签名按 Apply Skill 第 3 条在用户授权后代填；填入本身就接受有法律约束力的协议时，须在操作时确认。最终 Review 和 Submit 仍由用户完成
- 不写作文，只整理用户自己说的话
- 成绩单只在该栏必填时上传
- 只上传用户选定的那一份简历
- 工作描述每条一行，行首加“• ”
- 不把个人资料写进仓库

Workday、Oracle HCM、iCIMS、Greenhouse、Ashby、Lever、Yello 和 SuccessFactors 的填法要点见 [`references/ats-tips.zh-CN.md`](../.agents/skills/career-journal-apply/references/ats-tips.zh-CN.md)，交给每个子 Agent 的任务说明见 [`references/fill-brief.zh-CN.md`](../.agents/skills/career-journal-apply/references/fill-brief.zh-CN.md)。

## 申请材料与 CareerOps

[career-ops](https://github.com/career-ops-hq/career-ops) 是 Santiago Fernández de Valderrama 独立开发、采用 MIT 许可证的开源项目。只记录求职进度时不必安装它；需要生成并验证简历或求职信时必须安装。CAREER JOURNAL 锁定的是分叉 [haowen-ai/career-ops](https://github.com/haowen-ai/career-ops)：保留上游许可证，增加了站内关键词搜索的抓取器和共享公司目录；装的是上游版本时会显示 `version-mismatch`，改装分叉即可。

1. 安装 `config/dependency-manifest.yml` 中锁定版本的 CareerOps
2. 在 setup 时配置根目录：`career-journal setup --home ~/job-search --careerops-root /path/to/career-ops`
3. 运行 `career-journal doctor --home ~/job-search`
4. Codex 中使用 `careerops-materials` Skill；API Client 可调用 `career-journal material prepare|verify --request request.json`

当前版本通过子进程调用 CareerOps，因此已配置的 CareerOps 安装必须提供文档约定的 `career-journal-adapter.mjs` JSON 接口。如果接口文件或指定版本缺失，材料验证不会启用；此时生成的任何替代内容都必须标为 **Unverified Draft**，不能当成已经通过检查的材料。

### 内置与个人简历规则

CAREER JOURNAL 在 [`config/material-rules/us-resume-default.md`](../config/material-rules/us-resume-default.md) 中提供了一套可直接使用的美式简历规则。这些是项目作者补充的默认偏好，并非 CareerOps 自带的强制要求：简历只保留 Education → Experience → Skills 三个部分，每段工作经历写三条要点，正文使用 11pt，不添加 Projects 或 Summary，把证书放入 Skills，并在最终 PDF 上逐条检查结果。

这些内置规则适用于美式英文简历，用户可以用明确指令覆盖。也可以在不修改仓库的情况下添加个人 Skill 或规则文件：

```sh
career-journal setup --home ~/job-search --material-rules /path/to/personal-resume-skill/SKILL.md
```

`careerops-materials` Skill 会同时读取内置规则和用户配置的个人规则，并在检查报告中记录所有覆盖项。只针对简历的规则不会自动套用到求职信正文。

## 招聘邮件如何做判断

- **Jev 优先：** TypeSafe AI 于 2026 年 9 月 15 日开放了新发布的 Jev early access。用户启用后，过去 24 小时完整批次中的每一封邮件都先交给 Jev，再由 CAREER JOURNAL 判断是否与求职有关。使用 `--jev-secret-ref env:TYPESAFE_API_KEY` 配置；v1 适配器会发送 `state` 和一个选项固定的 Choice 问题，并检查返回选项与置信度
- **大语言模型兜底：** Jev 不可用、报错、置信度不足或输出无效时，再交给已配置的大语言模型。独立 CLI/API 模式可使用 `--model-provider openai-compatible --model-base-url <url> --model-name <model> --model-secret-ref env:MODEL_API_KEY`
- **本地规则兜底：** 没有可用的大语言模型，或模型也没有给出可用结果时，再处理含义明确、能够直接核对的场景
- **人工复核：** 以上方式都无法可靠判断时，由用户确认

在环境变量中提供 Key 后，可以手动运行 `npm run test:jev-live`，用三次真实请求检查 API 格式和分类结果。命令只输出分类、置信度和 token 用量，不会打印 Key。这个测试不会加入普通离线测试或每日自动任务，因此不会在后台自动消耗额度。

## 每晚任务：一条命令

`career-journal daily run` 按顺序跑完整晚的工作：`scan run`、`review run`、`review fit-backfill --apply`、只读邮件检索和 `review annotate`、`review report`、`prune --apply`，最后由 `review daily-finalize` 把当晚回执写到 `.career-journal/runs/<daily-id>.json`。每一步都是单独的子进程。各步默认不限时，可用 `CJ_COMMAND_TIMEOUT_SECONDS` 设上限；收尾一步最多 60 秒。退出码取各步最差的结果（1 失败，其次 75 忙，再次 2 部分完成，0 正常），最后一行输出总是当晚的 daily id，例如 `daily-2026-12-02-2100`。同一分钟再跑一次，或已有一次在跑时，退出码为 75。

按这个顺序准备：

1. **个人资料。** 完成个人资料第 1、2 轮（见[个人资料与答案表](#个人资料与答案表)）。
2. **审核输入。** 把模板复制到 `<home>/.career-journal/profile/` 再填写：`config/facts.example.json` → `facts.json`，`config/fit-rules.template.md` → `fit-rules.md`，`config/screening-rules.template.md` → `screening-rules.md`，`config/review-policy.example.json` → `review-policy.json`。默认由 Codex runner 判断（`judge.primary.runner`）；Jev 仍是可选的接入方式。
3. **先跑一次**，看回执：`career-journal daily run --home ~/job-search`，然后 `career-journal review receipt --home ~/job-search --summary zh`。
4. **定时运行：** `career-journal daily install --home ~/job-search [--at 21:00]`。在 macOS 上它写入并加载 launchd 任务 `io.career-journal.daily`，通过 `caffeinate` 运行，整晚不让 Mac 睡眠，日志写到 `.career-journal/logs/daily-<日期>.log`；不会动其他 launchd 任务。`daily uninstall` 会删除它。在 Linux 上它只打印要加进 crontab 的那一行。

`career-journal daily health [--home ~/job-search] [--json]` 以只读方式检查最近一晚：有没有还在跑或已中断的运行、最新回执的日期和结论（每个列表都读到、复核跑完、其余各步正常）、到期或搁置的复核、残留租约、同一申请记了两次投递，以及数据库和预写日志（WAL）大小与一周前相比是否异常。健康时退出码为 0，有问题为 1，当晚还在跑为 3。阈值可在 `config.json` 的 `daily.health` 下修改（`receiptMaxAgeDays` 1、`dbMaxMb` 4096、`walMaxMb` 1024、`dbGrowthPct` 110、`baselineDays` 7）；默认不写任何文件，加 `--record-size` 才会把当天大小追加到 `.career-journal/health/db-size-history.tsv`，趋势比较就读这个历史（每天跑一次即可，例如在 `daily run` 之后）。

邮件来源由 `review-policy.json` 里的 `mail` 决定：

- `"source": "apple-mail"`（macOS 默认）：在后台打开 Mail，等 20 秒，收一次新邮件，再以只读方式读取最近 `lookbackDays`（默认 30）天收到的全部邮件，最多 `maxHits` 封（默认 10000；超过时整次检索失败，不会截断）
- `"source": "command"`：运行 `mail.command`（argv 数组），它要输出 MailHit JSON 行（`messageId`、带时区偏移的 `receivedAt`、`sender`、`subject`、`mailbox`、不超过 4000 字符的 `excerpt`、`searchedTerm`）。只要有一行不合格，整次检索作废。`CJ_MAIL_COMMAND_JSON` 可用同样的 argv 覆盖任何来源
- `"source": "none"`（其他系统默认）：没有邮件这一步，回执也不会因此变成部分完成

`config.json` 可以加一个可选的 `daily` 块，每项都有默认值：

```json
{ "daily": { "lang": "en", "reportDir": null, "notify": false, "notifyTitle": "", "summary": true, "after": [] } }
```

- `lang`：`en` 或 `zh`，决定报告和回执摘要的语言
- `reportDir`：`<日期>.md` 报告的位置（用 `daily run --tag <标签>` 时为 `<日期>-<标签>.md`）；相对路径在数据目录下；`null` 表示 `.career-journal/reports`
- `notify` 和 `notifyTitle`：运行结束时用 macOS 通知显示回执摘要；`CJ_NOTIFY=0` 可关闭单次运行的通知
- `summary`：在 daily id 之前输出 `RECEIPT <摘要>`
- `after`：回执写完后运行的一个 argv 数组，最多 120 秒；它的退出码不影响整次运行的退出码

### 在看板上审核：投或不投

**准备中**的每个待投岗位，不论匹配度高低，都会问「投不投这个岗位？」并给出两个按钮：

- **投**：标记为同意投。你没动过的岗位同样算要投；点「投」只是让它在挑下一批投递时排在最前。标记为投期间，筛选规则不会把它撤下。
- **不投**：可以先写一句原因（可选），再点**确认不投**，岗位就按你本人的决定撤下（等同于 `queue verify --result skip --actor user`）。岗位移到**已筛掉**，这次不投连同原因记为你的一条回答，下面的「建议」会从中学习。
- **撤销**：收回任一选择。撤销不投会把岗位和它的审核状态原样恢复，这条回答也不再计入建议。
- **我的审核**筛选（全部 / 待审核，带数量）可以只看你还没决定的岗位。

按钮调用本地看板服务的 `POST /api/applications/<id>/review`，请求体为 `{"decision": "apply" | "skip" | "reset", "reason": "…"}`。命令行里，`queue list --approved [--json]` 列出点过「投」的岗位，`queue list --json` 的每一项都带 `userReview`。

### 建议：从你的回答中学到的规则

你回答暂留岗位时（`review resolve --reason-code …`、`queue verify --actor user --reason-code …`），或在看板上点了**不投**，回答都会被记录；`review answers [--reason-code <code>] [--company <公司>] [--since <日期>] [--json]` 按时间倒序列出这些回答。`proposals list` 把反复出现的回答整理成建议；在你接受之前什么都不会改。

- **事实**：你标为长期事实的回答（`--fact-id`、`--fact-statement`）成为待确认的事实，写入 `profile/facts.json`。
- **公司排除**：同一公司不同岗位的跳过达到 `learning.proposalThreshold`（默认 3）次，原因都是 `company`，就成为写入 `profile/company-overrides.json` 的排除。预览是精确的：就是下一次每晚任务会结清的那些岗位。
- **筛选规则**：其他反复出现的跳过成为写入 `profile/screening-rules.md` 的规则，范围是所有例子共有的属性。Agent 只写那句话，范围标头由 CLI 写入。

```bash
career-journal proposals list [--status pending|needs_draft|all] [--json]
career-journal proposals show --id <id>          # 例子、范围、改动、预览、previewHash
career-journal proposals draft --id <id> --rule-text "<一句话>"
career-journal proposals accept --id <id> --preview-hash <hash> --recheck targeted|all [--reopen-settled]
career-journal proposals reject --id <id> --note "<原因>"
```

预览列出两种复查范围：`targeted`（改动针对的岗位；其他岗位按你的选择保留原判定）和 `broad`（同样的文件改动下，现有的重排会重新判定的全部岗位），各自带预计的判定次数；`--recheck all` 会同时重查这两种范围（预览里的 `all` 数字）。事实建议还会列出引用这条事实的过去拒绝；只有加 `--reopen-settled`（看板上默认不勾选的“同时重查……”）才会重查它们，因为一条事实可能被几百个过去的拒绝引用。`accept` 会先备份（`<文件>.bak-<时间>-p<id>`）；预览或文件在展示后发生变化时退出码为 3，有扫描、审核运行、每晚任务或另一个接受在进行时为 75。被拒绝的建议要等到出现 `learning.reproposeAfterNew`（默认 3）条更新的同类回答后才会再次提出。回答记录功能之前的历史回答，只有设置 `learning.includeHistory: true` 才会计入。

看板的**需要你决定**区块列出待处理的建议，显示它来自哪些回答、适用范围、改动内容，以及预览影响多少岗位。点**接受**会进入确认步骤，选择**只重查这些**（targeted）或全部重查，另有默认不勾选的「同时重查过去的拒绝」；点**拒绝**可以写一句备注（可选）。状态流向里的匹配度对比：某一档投递满 `learning.evidence.matureDays`（默认 21）天的申请少于 `learning.evidence.minApplications`（默认 20）份时标「样本少」，其中超过 `learning.evidence.maxAwaitingShare`（默认 0.6）还没有回音时标「多数还在等回复」；没有哪一档证据足够时，会写明现在还不足以据此改规则。

## 每日自动化

`setup` 默认使用电脑当前检测到的时区，只安排两个每日任务：20:00 运行 `mail-sync`，20:15 运行 `deadline-review`。可以在执行 `setup` 时或之后通过 `automation configure` 修改时间。`daily-consolidation` 只为旧版本升级保留；`backup create` 是可选的按需命令。新用户首次配置时不会创建这两项任务。可选的 `role-scan` 任务在个人资料第 4 轮询问，并且总是单独创建一个定时任务；见[岗位扫描与待投队列](#岗位扫描与待投队列)。

CAREER JOURNAL 自己不会在后台等待时间并启动任务。Codex 自动化、操作系统调度器或 API 运行服务必须真正创建并执行每个任务。`register-external` 只负责记录一个已经创建、等待验证的外部任务；它不会替你创建任务，也不会让任务自动通过验证。不要使用随便填写的占位 ID。

- `mail-sync`：在能够安全读取 IMAP 环境变量的运行环境中执行 `automation run --id career-journal-mail-sync --home <absolute-home> --external-id <registered-id>`
- `deadline-review`：运行 `automation run --id career-journal-deadline-review --home <absolute-home> --external-id <registered-id>`

每个任务分别记录自己的处理位置，只有处理器完整执行成功后才会更新。邮件只导入一部分或批次处理失败时，同步位置不会向前推进，下一次仍可安全重试。

### Codex heartbeat 登记

先在 Codex 中创建一个共享的 heartbeat，并保存返回的 automation ID。再使用 `codex` driver，把同一个 ID 分别登记到 `mail-sync` 和 `deadline-review`。两次登记各返回一条 `codexCommandLine`，其中包含 Node 可执行文件的绝对路径、仓库 CLI、数据目录、任务 ID 和外部 ID。

接着编辑这个共享 heartbeat，把两条字符串**完整地分别单独放在 prompt 的一行中**，并写明检测到的 IANA 时区和本地时间分支；不要自行改写或缩短命令。Agent 自身就是宿主邮箱连接器，必须先生成并通过 `email sync-host` 导入每个邮箱的只读同步批次，再运行邮件命令。然后分别运行两次 `automation verify`，再让 heartbeat 各执行一次准确命令。

验证过程会读取 `~/.codex/automations/<id>/automation.toml`，确认处于 `ACTIVE` 状态的每日 heartbeat 在两个时间点、时区、两条命令、数据目录和共享外部 ID 上完全一致。仅登记待验证 ID、提供截图、使用相似命令，或在验证之前直接运行任务，都不能通过检查。

### Claude Code 定时任务登记

在 Claude Code 桌面版中，用宿主的定时任务能力创建一个共享任务，不要手写文件。任务 ID 使用稳定名称，例如 `career-journal-daily`，cron 按本地时间写成 `0,15 20 * * *`。再使用 `claude-code` driver，把这个任务 ID 分别登记到 `mail-sync` 和 `deadline-review`，两次登记各返回一条 `claudeCodeCommandLine`。更新任务 prompt，把两条字符串**完整地分别单独放在一行中**，写明检测到的 IANA 时区，并按时间段分支：20:15 之前先完成只读邮箱同步再运行邮件命令；20:15 起运行截止日期命令，当天邮件同步未成功时先重试邮件。Claude Code 周期任务可能晚几分钟启动，所以按时间段而不是精确分钟判断。然后分别运行两次 `automation verify`，再各执行一次准确命令。

验证过程会读取 `~/.claude/scheduled-tasks/<任务 ID>/SKILL.md`（或 `$CLAUDE_CONFIG_DIR` 下的同名路径）和桌面 App 的定时记录，要求任务名称一致、prompt 含两条命令和时区、每日 cron 已启用且覆盖两个时间点、电脑时区与任务时区一致。多个登录账号都留下定时记录时，以最近写入的那份为准。Claude Code 定时任务只在桌面 App 打开时运行，错过的会在下次启动时补跑；`doctor` 仍要求 36 小时内观察到一次成功运行。

### 本机调度器

`automation install` 可以把任务安装到 macOS `launchd`、Linux 当前用户的 `crontab` 或 Windows Task Scheduler，并检查系统中实际保存的任务定义。当前版本支持直接安装 `deadline-review`：

```sh
node ./bin/career-journal.mjs automation install --home "$CAREER_JOURNAL_HOME" --task deadline-review
node ./bin/career-journal.mjs automation list --home "$CAREER_JOURNAL_HOME"
```

第一次手动触发每个任务时，应使用 `automation list` 中已经验证的 `registration.externalId`。新任务在 macOS 中使用 `io.career-journal.<task>`，在 Linux 中使用 `career-journal-<task>`，在 Windows 中使用 `CareerJournal-<task>`。

当前原生安装器会阻止操作系统直接安装 `mail-sync`，因为生成的任务定义还不能安全、跨平台地提供邮箱凭据。请改用 Codex 或其他可信的外部调度器，在不把密钥写入任务定义的前提下提供已配置的环境变量。由其他运行环境获取的邮箱数据仍需单独验证真实邮箱连接。两个必需任务都完成定义检查，并各自使用匹配的外部 ID 成功运行一次后，再执行 `doctor`。

如果你手动注册了调度定义，应先删除操作系统中的注册，再删除本地定义文件：

```sh
# macOS：使用你实际加载的 plist 路径
launchctl bootout "gui/$(id -u)" "/path/to/io.career-journal.deadline-review.plist"
# Linux：从当前 crontab 中删除准确的 career-journal-deadline-review 行
crontab -l | grep -v 'career-journal-deadline-review' | crontab -
# Windows
schtasks /Delete /TN "CareerJournal-deadline-review" /F
```

随后运行 `career-journal automation uninstall --home ~/job-search --task deadline-review`，删除 CAREER JOURNAL 生成的定义文件。命令返回结果会分别说明是否删除了定义文件，以及是否删除了操作系统中的调度任务，避免把两件事混为一谈。

## 数据与隐私

CAREER JOURNAL 的持久数据保存在用户选择的本地目录中。`.career-journal/` 包含配置、SQLite 数据库、不可变的申请材料副本、报告、备份和生成的调度文件。导出内容不会包含密钥引用；从邮件中识别出的登录或验证链接会先脱敏。临时邮件批次应放在私有目录中，并按用户自己的保留策略清理。项目从不提交求职申请、发送邮件或联系招聘方。代填只在用户自己的浏览器里进行，并停在提交前；个人资料和答案表保存在数据目录中，只用于填写用户本人的申请。

`backup create` 会备份已经脱敏的配置、SQLite 数据库、清单和 `artifacts-index.json`。申请材料可能包含个人信息或其他敏感内容，所以默认备份只保留材料索引和哈希，不复制原文件；原件应保存在用户自己控制的安全位置。备份中还会清除邮箱验证结果、同步健康状态和调度登记证明，因此从备份恢复后，必须重新验证邮箱和两个必需任务。

## 更新、迁移、备份与卸载

```sh
career-journal update --check
career-journal backup create --home ~/job-search --output ~/job-search-backup
career-journal migrate --home ~/job-search --dry-run
career-journal migrate --home ~/job-search --apply
```

升级前先创建备份，再拉取明确的版本标签，运行 `career-journal update --check`，只执行命令实际列出的迁移。默认备份会保留材料索引和哈希，但不包含材料原文件。

卸载时，先从 Codex 中删除承载两个时间点的共享 heartbeat；使用操作系统调度器时，则删除对应的外部任务。随后对生成的定义运行 `career-journal automation uninstall`。确认已经保留或导出所需数据后，才能删除克隆的仓库。只有确实希望清除全部本地申请记录和归档材料时，才删除数据目录。

### 从 2.x 升级到 3.0

3.0 删除了为 v0.1.0-alpha.5 及更早版本保留的 `jobops` 命令、`.jobops/` 工作区和 `jobops-*` 调度标识。位于 `.career-journal/` 的 2.x 工作区可直接原地升级；步骤见 [`releases/CHANGELOG.zh-CN.md`](releases/CHANGELOG.zh-CN.md) 中的 3.0.0 升级说明。

## 项目架构

- `src/domain` 管理申请、事件、状态和材料规则
- `src/storage` 管理版本化 SQLite 迁移
- `src/email`、`src/providers` 和 `src/integrations` 负责邮件、外部服务和集成边界
- `src/automation` 保存任务设置，检查调度器中实际存在的定义，运行本地处理器，并记录已验证的登记信息和匹配的执行结果
- `src/server` 提供本地看板和 API
- `.agents/skills` 提供 Agent 编排能力，不复制第三方工作流：`career-journal` 负责首次配置和记录，`career-journal-apply` 负责代填申请，`careerops-materials` 负责简历和求职信
- `bin/career-journal.mjs` 是唯一的命令入口；`web/` 是看板前端；`config/` 存放随项目发布的默认值和模板
- `docs/releases/` 存放更新记录和各版本发布说明（`notes/`）；`docs/legal/` 存放第三方声明和保留的许可证原文（`licenses/`）；`docs/dev/` 存放维护者设计说明
- `test/` 按功能分组（`funnel`、`review`、`scan`、`retention`、`automation`、`cli` 等），共用工具在 `test/support/`，测试数据在 `test/fixtures/`

## 开发与发布

```sh
node --test
node scripts/check-release.mjs
```

版本号遵循 SemVer。每次发布都必须同步更新 `package.json` 和 `package-lock.json` 中的版本号（唯一的版本来源），在 [`releases/CHANGELOG.zh-CN.md`](releases/CHANGELOG.zh-CN.md) 中新增一节，并在 [`releases/notes/`](releases/notes/) 下新增发布说明；正式版标签使用 `v主版本.次版本.修订版本`，预发布版本再加 `alpha`、`beta` 或 `rc` 标识。公开发布前必须通过 fresh-clone 和上一版本升级 smoke test：`sh scripts/fresh-clone-smoke.sh <仓库> <ref>` 和 `sh scripts/upgrade-smoke.sh <仓库> <起始 ref> <目标 ref>`，起始 ref 须为受支持的 2.x 或更新版本。公开用户文档必须同时提供英文和简体中文版本。

### 项目参考文档

- 仓库 Skill：[English](../.agents/skills/career-journal/SKILL.md) · [简体中文](../.agents/skills/career-journal/SKILL.zh-CN.md)
- 代填申请 Skill：[English](../.agents/skills/career-journal-apply/SKILL.md) · [简体中文](../.agents/skills/career-journal-apply/SKILL.zh-CN.md)
- 2.0 设计：[English](superpowers/specs/2026-10-01-career-journal-2.0-design.en.md) · [简体中文](superpowers/specs/2026-10-01-career-journal-2.0-design.md)
- 产品需求文档：[English](superpowers/specs/2026-09-19-job-search-ops-prd-design.en.md) · [简体中文](superpowers/specs/2026-09-19-job-search-ops-prd-design.md)

## 致谢

CAREER JOURNAL 会集成并借鉴第三方开源成果，但不会将其声称为自己的工作。详见 [第三方开源声明](legal/THIRD_PARTY_NOTICES.zh-CN.md) 以及 [`legal/licenses/`](legal/licenses/) 中保留的原始许可证文本。项目名称与第三方 career-ops 商标有明确区分，不代表对方为本项目背书。

## 许可证

CAREER JOURNAL 使用 MIT License 发布，详见 [LICENSE](../LICENSE)。
