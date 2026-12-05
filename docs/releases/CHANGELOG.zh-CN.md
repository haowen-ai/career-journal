# 更新日志

[English](CHANGELOG.md) | [简体中文](CHANGELOG.zh-CN.md)

所有重要变更都记录在此。本项目遵循语义化版本。

## [3.0.4] - 2026-12-04

### 变更

- 每晚的 Workday 扫描不再把每个列表翻到底。两次每周完整读取之间，每个列表按最新优先读，读到一整页岗位的日期都早于上次读取 24 小时以上就停；没写日期的岗位从不算旧，读到的每一条照旧过筛。每个列表在一周里固定的一晚完整读一次，所以每晚约七分之一的列表完整读。2,000 条以上的列表、排序里出现第二段日期的列表、7 天内没完整读过的列表、扫描规则改过的列表照旧完整读。用保存的运行回放，没有发现日期晚于上次读取而会被漏掉的岗位；每晚预计请求数从约 8,700 降到约 4,500（约 78 分钟降到约 43 分钟）。CareerOps 固定到 `1.40.0-cj.4`。不需要数据库迁移。

## [3.0.3] - 2026-12-04

### 修复

- Workday 提前停不再漏掉仍开放的岗位。拿两次完整读取对比测试时发现，它会在一整页都是见过的岗位处停下，而下面还压着没见过的。现在只有同时满足三点才停：（1）这次的读法（搜索词和筛选条件）和上次完整读取时一样；（2）连续两页都是见过、写了日期、且早于上次读取的岗位；（3）这个列表 7 天内完整读过一次（`scan.incremental.earlyStop.fullReadAfterDays`）。有置顶或排序不按时间的列表一律不提前停。CareerOps 固定到 `1.40.0-cj.3`；数据库迁移 016 记录每个列表的读法和上次完整读取时间。更新后的第一次扫描会把每个 Workday 列表完整读一遍。

## [3.0.2] - 2026-12-04

### 修复

- 增量扫描不再几乎每晚都退回全量读。原来的扫描规则指纹把「规模未定」的公司也算进去，每晚审核把其中几家判成小公司，指纹就变，所有列表的基线随之作废。现在指纹只算手工维护的规模名单和设置；一家公司不再算小公司时（改判或重置），只重新处理当初因它被隐藏的岗位。数据库迁移 015 增加记录这一点的字段。更新后的第一晚会把每个列表完整读一次。

## [3.0.1] - 2026-12-04

### 变更

- Workday 列表改为和 Oracle Cloud、Taleo、Apple 一样提前停：一个列表完整读过一次后，之后的扫描从新到旧翻页，翻到一整页都是已见过、且早于上次扫描 72 小时以前的岗位就停。关键词搜索按相关度排序，仍然全部读完。更新后的第一晚照旧全量读，从第二晚开始变快。要关掉，把 `workday` 从 `scan.incremental.earlyStop.providers` 里去掉。

## [3.0.0] - 2026-12-04

不兼容更新：删除了为 1.0 之前版本保留的 `jobops` 兼容层，仓库中若干路径也有调整。2.x `.career-journal/` 工作区的命令、数据和每晚运行行为不变。本版本还新增了学习回路和看板上的「投 / 不投」审核。

### 新增

- `career-journal daily run [--home] [--tag] [--json] [--log-dir]`：一条命令跑完整晚：扫描、审核、补评匹配度、只读邮件检索与标注、报告、清理，最后 `review daily-finalize`，检查回执一致并可重试一次。每一步都是单独进程组的子进程；退出码优先级 1 > 75 > 2 > 0，最后一行输出总是 daily id。各步默认不限时，可用 `CJ_COMMAND_TIMEOUT_SECONDS` 设上限。
- `career-journal daily install [--at HH:MM]` 和 `daily uninstall`：macOS 上安装 launchd 任务 `io.career-journal.daily`（通过 `caffeinate` 运行，日志写到 `.career-journal/logs/daily-<日期>.log`）；Linux 上打印 crontab 行。
- `review-policy.json` 的 `mail.source`：`apple-mail`（macOS 默认，只读检索脚本为 `src/email/apple-mail-search.applescript`）、`command`（`mail.command` argv，输出 MailHit JSON 行；`CJ_MAIL_COMMAND_JSON` 可覆盖）或 `none`（其他系统默认；没有邮件这一步，回执也不会因此变成部分完成）。
- `career-journal daily health [--json]`：只读检查最近一晚（在跑或中断的运行、回执日期与当晚结论、到期和搁置的复核、租约、重复的投递记录、数据库和 WAL 大小与一周前比较）；健康退出 0，有问题 1，还在跑 3。阈值在 `daily.health` 下；加 `--record-size` 才追加当天大小到趋势历史，否则不写任何文件。
- `config.json` 的 `daily`：`lang`（`en`）、`reportDir`（`.career-journal/reports`）、`notify`（`false`）、`notifyTitle`、`summary`（`true`）和 `after`（回执写完后运行的 argv，最多 120 秒）。
- 看板状态流向：新增匹配度筛选（全部 / 高 / 中 / 低，默认全部）和「哪种匹配度效果更好」对比表，只比较投递满 21 天的申请的面试率。
- `review fit-backfill [--apply] [--limit] [--concurrency]`：给所有没有匹配度的已投申请补评（依次用已存岗位页、招聘平台描述、在线岗位页或标题），只写 fit 和 fit_note；仍有未评时退出码为 2。
- `scripts/check-release.mjs` 会按维护者本机的私人词清单（`CAREER_JOURNAL_PRIVATE_TERMS`）检查入库文件，清单本身不进仓库。
- README：新增 AI 每晚做什么、人在哪一步参与的流程图，以及新的看板截图。
- 看板「准备中」的每个待投岗位都有「投 / 不投」按钮。没点不投的岗位默认照样要投；点**投**只是让它在挑下一批投递时排在最前，并且标记为投期间筛选规则不会把它撤下。**不投**可以写一句原因（可选），算你本人不投（等同于 `queue verify --result skip --actor user`）；岗位移到「已筛掉」，原因记为一条回答，供学习回路使用。**撤销**收回任一选择，撤销不投会把岗位和审核状态原样恢复。新增**待审核**筛选（带数量），只看还没决定的岗位。按钮调用 `POST /api/applications/:id/review`（`decision` 为 `apply`、`skip` 或 `reset`，`reason` 可选）。
- `queue list --approved` 只列出你点过「投」的岗位；`queue list --json` 的每一项都带 `userReview`（`"approved"` 或 `null`）。
- 学习回路。迁移 014 新增你的回答记录（用 `review resolve` 或 `queue verify --actor user` 回答的暂留岗位，以及看板上的不投）和建议表；`review answers` 列出这些回答。反复出现的回答会变成建议：写入 `facts.json` 的事实；同一公司跳过达到 `learning.proposalThreshold`（默认 3）次后的公司排除；或范围限定在所有例子共有属性上的筛选规则。你接受之前什么都不改。
- `career-journal proposals list|show|draft|accept|reject`。`show` 给出例子、范围、改动和带哈希的预览；`accept --preview-hash <hash> --recheck targeted|all [--reopen-settled]` 先备份文件，预览或文件在展示后有变化时拒绝（退出码 3），有扫描、审核运行、每晚任务或另一个接受在进行时等待（退出码 75）。targeted 只重新判断改动针对的岗位；引用被接受事实的过去拒绝，只有加 `--reopen-settled` 才会重新打开。被拒绝的建议要等出现 `learning.reproposeAfterNew`（默认 3）条更新的同类回答后才会再次提出。
- 看板新增**需要你决定**：列出待处理的建议及其例子、范围、改动和影响的岗位；接受时要选择重查范围（另有默认不勾选的「同时重查过去的拒绝」），拒绝时可写备注。
- 匹配度对比会给某一档标「样本少」或「多数还在等回复」，证据不足时写明还不足以据此改规则；阈值在 `config.json` 的 `learning.evidence`（`matureDays` 21、`minApplications` 20、`maxAwaitingShare` 0.6）。
- `config.json` 的 `learning`：`proposalThreshold`、`reproposeAfterNew`、`includeHistory`（`false`：回答记录功能之前的回答不计入）和 `evidence`。未知字段或错误取值会让命令停下并指出字段名。
- `review-policy.json` 的 `companySize.timeoutMs`（默认 120000）和 `companySize.failureStreak`（默认 3），用于公司规模查询。
- 扫描回执在 `throughput.groups` 下按站点分组（Workday 和其他）报告扫描用时。

### 变更

- README 去掉了「Jev 优先判断」提示（默认由 Codex runner 判断，Jev 仍是可选接入），「工作流程」写明整晚只需一条命令。使用指南新增「每晚任务：一条命令」：个人资料、从 `config/` 模板准备审核输入、先跑一次 `daily run`、再 `daily install`；Agent 配置以 `daily install` 收尾。
- 维护者在每次改动筛选规则、提示词、判定结构、判定代码或判定模型的发布前，必须运行判定评估门禁（`node scripts/judge-gate.mjs --home <数据目录>`）。
- 文档和法律文件移到 `docs/` 下：更新记录移到 `docs/releases/`，发布说明从 `.github/release-notes/` 移到 `docs/releases/notes/`，`THIRD_PARTY_NOTICES*.md` 移到 `docs/legal/`，`LICENSES/` 移到 `docs/legal/licenses/`，`design-qa.md` 移到 `docs/dev/dashboard-design-qa.md`。发布流程从新目录读取发布说明。
- 版本号只来自 `package.json`；`check-release` 要求 `package.json`、`package-lock.json` 和更新记录标题一致。
- 测试按功能分组（`test/funnel`、`test/review`、`test/scan`、`test/retention` 等）；共用工具从 `test-utils/` 移到 `test/support/`。
- `scripts/upgrade-smoke.sh` 改为从受支持的 2.x 版本升级，不再接受更早的起点。
- `daily run` 先启动只读邮件检索，并与扫描、审核和补评匹配度同时进行；回执里这一步仍按原来的顺序记录。
- 公司规模查询有自己的超时和连续失败上限，不再沿用判定的设置；超时后重试一次。
- 进程超时时会写明是哪个命令，并保留输出和错误输出的最后 4 KB（已去掉密码、令牌和 cookie 头），可以从回执里排查卡住的调用。
- 扫描入库快了很多：公司键、标题分词和数据库语句会复用，不再每行重建。
- `prune` 快了很多：迁移 013 为 sighting 按 observation 建索引，查找旧 observation 时不再为每个候选扫描全部 sighting。删除的行与以前相同。
- CareerOps 固定到 haowen-ai/career-ops 分叉的 `1.40.0-cj.2`，Workday 扫描方式有变化：招聘站有「美国」国家筛选时只读美国岗位，没写地点的岗位照样保留；按岗位类型标注实习的招聘站，再用第一个关键词搜一遍，补上标签漏掉的实习。每个额外查询最多多读 10 页（`extra_query_max_pages`）。某个网站第一次请求遇到 Cloudflare 验证时，只重试这一次请求，不再拖慢所有网站。在 652 个 Workday 招聘站上和上一次扫描对比，没有漏掉仍开放的美国岗位，完整扫描的请求数约为原来的 1.35 倍，用时约一个半小时。

### 移除

- `jobops` 命令（`bin/jobops.mjs` 及其 package bin 项），以及为 v0.1.0-alpha.5 及更早版本保留的全部兼容路径：读取 `.jobops/` 工作区、沿用 `jobops-*` 自动任务、`io.job-search-ops.*` / `JobSearchOps-*` 调度名称、`config/dependency-manifest.yml` 里的旧桥接字段，以及 smoke 脚本里的 alpha 升级分支。只有 `.jobops/` 工作区的数据目录现在会直接报错，不会再新建一个空工作区。
- `VERSION` 文件；版本号请读 `package.json` 或 `career-journal --version`。
- 仓库根目录的启动器 `career-journal`、`career-journal.cmd`、`jobops` 和 `jobops.cmd`。在仓库中请用 `node bin/career-journal.mjs …`，或使用已安装的 `career-journal` 命令。
- `docs/dogfood/` 下 1.0 之前 alpha 版本的试用记录，以及发布流程中只在 v1.0.0 运行一次的 alpha 标签清理步骤。

### 修复

- `queue verify` 默认不再把“不投”记为用户本人的决定。默认操作者是 `coordinator`（按规则跳过：归审查所有，代码取 `--code`，默认 `coordinator_skip`）；用户本人不投时加 `--actor user`。`queue reopen --reason <前缀> [--apply]` 把按已作废规则撤下的申请交回审查，判定可投后恢复为线索。
- 不限地区品牌的美国岗位如果没写工作学期，不再按地区不符拒绝：由模型判断它是否属于豁免的学期（暑期）。修复前已结案的，用 `review rejudge --code outside_area --exempt-term` 重新排队。
- 扫描把标题里的 "Graduate Associate"、"Trainee" 和学期加年份（如 "Spring 2027"）算作学生岗位信号；标题写了全职、应届（new grad）、入门级或有经验要求的除外。
- 审阅或去重撤回的申请（不是用户自己撤回的），记一条 `submitted` 事件即可从 `withdrawn` 改回 `applied`，并清掉原跳过原因。用户自己撤回的仍保持撤回，除非 `event add` 加 `--reopen-user-withdrawal`。`submitted` 与 `application_submitted` 两种事件类型都算。
- 公司规模查询连续失败不再让整个审核停下：查不到规模的公司保持未知，它们的岗位等下次运行，已知公司规模的岗位照常判定。
- `review rejudge` 跳过只以未上架状态出现过的岗位（记为 `unlisted_only`），不再重新打开没有任何运行会处理的记录；之后重新上架时仍会重新打开。
- 回执里「连续两次可投为 0」的提醒要求两次运行都判定过岗位，并且只和同一 `--tag` 的上一次每晚任务比较。

### 安全

- 无

### 从 2.x 升级

1. 用 2.x 的仓库先创建备份：`career-journal backup create --home <数据目录> --output <备份目录>`。
2. 切换到 `v3.0.0`，运行 `npm ci`，再运行 `node bin/career-journal.mjs update --check` 和 `node bin/career-journal.mjs migrate --home <数据目录> --dry-run`。2.2.0 的工作区处于结构版本 5，会升级到 14；用 `migrate --home <数据目录> --apply` 执行。申请、事件、材料、服务引用和 `career-journal-*` 自动任务 ID 都会保留。
3. 把调用 `./career-journal`、`career-journal.cmd` 或 `jobops` 的地方改成 `node bin/career-journal.mjs`（已经用绝对路径调用 `bin/career-journal.mjs` 的定时任务不用改）。用过 `npm link` 的，再运行一次，旧的 `jobops` 链接会被去掉。
4. 读取 `VERSION` 的地方改为读 `package.json` 里的 `version`。指向根目录更新记录、第三方声明或 `LICENSES/` 的链接现在指向 `docs/releases/` 和 `docs/legal/`。
5. 仍在 `.jobops/` 里的工作区（v0.1.0-alpha.5 或更早版本创建且从未迁移）无法用 3.0 打开，请继续用 2.2.0。3.0 会报告该情况，不会在旁边新建任何东西。

## [2.2.0] - 2026-10-26

### 新增

- CareerOps 岗位扫描可以用于锁定的上游版本（该版本不带适配器）：CareerOps 目录里没有 `career-journal-adapter.mjs` 时，扫描使用内置的只读桥接，运行 CareerOps 自己的 dry-run 职位板扫描。桥接读取 `portals.yml` 的临时副本，职位名称筛选放宽到实习和 co-op，不做地点筛选，由个人资料的筛选决定去留；扫描历史和 pipeline 指向临时目录，从不修改 CareerOps 的文件。生成申请材料仍需要 CareerOps 适配器
- `sources.simplify.urls` 可以在 `sources.simplify.url` 之外列出更多 SimplifyJobs 列表链接。每份列表单独读取、单独显示来源行，同一职位出现在两份列表里只保留一次，一份列表出错不影响其他列表
- 个人资料里的地点可以写 `"seasons":["summer"]` 或 `"seasons":["off-season"]`，只对这类学期生效。先看职位板标注的学期，再看标题里的学期；没写暑期的 co-op 算作非暑期，完全没有学期信息的岗位对所有地点生效

### 变更

- 方向关键词新增不带 manager 的产品岗位（product intern、product development intern、product strategy、product operations），以及软件工程标题里的数据团队（data platforms、data infra、data architecture、data transformations、data & intelligence）。Product Engineering、Product Development Engineer、Product Support Engineer 这类硬件岗位仍不匹配
- CareerOps 扫描的默认时间上限从 5 分钟改为 20 分钟，因为完整扫描需要几分钟；仍可用 `careerOps.scanTimeoutMs` 改写

### 修复

- 个人资料的学期只写年份（例如 2027）时，不再保留标成前一年秋季、冬季或春季的岗位；只有前一年的 Summer 标签才当作沿用的旧标签
- 内置 CareerOps 桥接把多地点岗位的每个办公室都当作地点读取，并且不再报告发布日期，因为 CareerOps 回执里的日期是扫描日期

### 安全

- 无

## [2.1.1] - 2026-10-26

### 新增

- 无

### 变更

- 无

### 修复

- 职位板把岗位标成早一年的同一学期（例如 Summer 2027 列表里标着 Summer 2026）时，不再因此丢掉岗位；这类标签常是沿用旧的，改由标题或官网原文决定

### 安全

- 无

## [2.1.0] - 2026-10-26

### 新增

- 看板新增**等待我投递**区块，位于“测评与面试准备”上方，列出所有没有跳过原因的线索和已准备材料的岗位，截止时间最近的排在前面，没写截止时间的按队列顺序排在后面。岗位分为今天要投（按工作区时区 2 天内截止，或已过截止不超过 24 小时，标为“已过截止”）、本周截止（3–7 天）、稍后和未写截止日期，后两组默认收起。每行显示匹配度、地点、截止时间和剩余天数、岗位原文是否已核实，以及“打开官网”链接；顶部一行汇总今天、本周和其余岗位的数量
- 看板顶部的五张统计卡片现在可以点击：点击或按 Enter、空格键会切换到对应的列表筛选，并滚动到列表。“实际已投”对应新增的**已投递**筛选，显示所有已确认投递的申请
- 新增第六张统计卡片**测评与面试准备**，显示待完成的测评和面试步骤数量。提示行显示已过期的数量和按工作区时区两天内截止的数量，没有即将截止的步骤时显示最近的截止日期，没有待办时显示“暂无待办”；有步骤两天内截止或已过期时，卡片变为琥珀色。点击或按 Enter、空格键会滚动到“测评与面试准备”区块，并把焦点移到标题，不改变列表筛选。六张卡片在电脑和平板上排成 3 × 2，手机上第一张和最后一张占满整行
- “准备中”和“投递队列”视图新增排序（默认按截止时间，最近的在前；按匹配度时与 `queue list` 顺序一致；或按最新加入）和带数量的匹配度筛选（全部、高、中、低、未评），浏览器会记住这两项选择。岗位卡片现在显示剩余天数、“已过截止”或“未写截止日期”
- `search.exclusions` 包含 `official-review-required` 时，`scan run` 把新发现的岗位作为暂留岗位保存并写上跳过原因，不进入 `queue list` 和“准备中”计数，扫描摘要会列出暂留数量；核实后用 `queue verify --result ok` 放行。暂留和排除的记录放在“已结束”历史里，不出现在默认列表中
- 岗位卡片和“等待我投递”行会显示已记录的截止说明（例如滚动招聘或只有日期的官网关闭日），并附官网来源链接，不会编造截止时刻
- 代填 Skill 和 `career-journal` Skill 写明了批次流程：暂留岗位在扫描当天核实，汇报时带上数量；因必备条件不投时引用必备部分原文，并对照简历复查；每批都与所有已投申请（含不同扫描来源）查重；遵守约定的批次数量；“问用户”的题留空；子 Agent 不点 Submit 附近的任何东西，页面卡死时在自己的新标签页重填；记为 `applied` 和推断拒信都需要明确证据
- 新增 `career-journal queue score [--all] [--limit <n>] [--dry-run] [--json]`：给还没有匹配度的队列岗位评分（例如 2.0 之前记录的或手动加的线索），评分方式与扫描相同（Jev、大语言模型、规则），每次评分都记下判断记录；`--all` 会重新评所有队列岗位

### 变更

- 代填硬规矩第 3 条：同意、声明、认证和仲裁勾选框仍由用户本人勾选；用户授权后，Agent 可用已确认的全名和网站要求的当日日期代填电子签名，最终 Review 和 Submit 仍由用户完成，不手写或伪造签名，填入本身就会接受有法律约束力的协议时须在操作时确认。发布检查和测试要求两种语言都使用新措辞
- 职位板列出的学历只有本科或副学士时，不再因此替硕士候选人丢掉岗位，改由官网原文决定
- 方向关键词新增：AI/ML 加入 forward deployed 岗位，产品方向加入 engineering program management
- 按截止时间排序时，截止已过一天以上的岗位排在“未写截止日期”的岗位之后，不再排在最前面

### 修复

- 无

### 安全

- 无

## [2.0.1] - 2026-10-01

### 新增

- 无

### 变更

- 无

### 修复

- 岗位扫描现在能认出 2.0 之前记录的申请：`external_id` 中带来源前缀的编号（如 `simplify:<id>`）、与新岗位链接中编号一致的纯编号、Oracle HCM 和 `myworkdaysite.com` 链接，以及嵌入式 Greenhouse 链接（`?token=<id>`）
- 与已提交的申请很可能是同一个岗位（名称相近，或大部分关键词相同）时，不再进入队列，而是标为重复并写明原因，确保不会重复投递；与尚未提交的线索相近时，仍进入队列并加注说明
- 同一岗位写作“Scientist”和“Science”时现在能对上
- 使用招聘板列出的学历要求：只列本科或副学士学位的岗位，对硕士或 MBA 用户视为只招本科生并排除

### 安全

- 无

## [2.0.0] - 2026-10-01

### 新增

- 新增 `career-journal profile show|questions|set|answer|skip|status`，用于 2.0 首次使用时的个人资料问答。`profile questions --json` 以数据形式返回四轮问题（求职目标、申请材料、常用表单答案、扫描来源与节奏），每个问题都有英文和简体中文提问、选项、“其他”自由填写、是否必填，以及答案写入的资料字段或答案表，并附上固定的硬规矩；`--round N` 只看某一轮，`--missing` 只列出仍未回答的必填项
- 新增本地个人资料 `.career-journal/profile/profile.json`（旧版工作区为 `.jobops/profile/`），在第一次运行 `profile set` 时创建。每次写入都会校验：职位类型、方向、学位和工作许可的取值；毕业时间为 `YYYY-MM`；每批数量 1–10；扫描时间为 `HH:MM`；简历和成绩单路径必须可读取；职位板条目可附公司名
- 新增私密答案表 `.career-journal/profile/answers.md`。`profile answer --question` 在“Learned while applying”下追加一行，并按工作区时区记录来源和日期；`profile answer --key` 让每个常用表单答案在“Common form answers”下只保留一行
- 新增空白模板 `config/profile.template.json` 和 `config/answers.template.md`
- `profile questions --unasked` 列出还没回答、也没跳过的全部必答和选答问题，`profile skip --key <问题标识>` 记录跳过。通过问答保存的答案会把对应问题记入 `interview.asked`，因此默认值和推断出的内容也会请用户确认一次
- 问答第 4 轮询问要关注哪些公司：Agent 从每家公司招聘页上的链接找到它在 Greenhouse、Lever 或 Ashby 上的职位板标识，写入 `sources.atsBoards`。同时询问是否开启 CareerOps 和 SimplifyJobs 两个需用户自选的来源；SimplifyJobs 一题会说明这份列表没有许可证、只实时读取、绝不再分发
- 新增 `career-journal scan run [--dry-run] [--json] [--profile <path>]`。它只读地调用官方公开的 Greenhouse、Lever 和 Ashby 职位板接口，抓取用户关注的公司职位（启用并检测到 CareerOps 时也会使用它；只有用户主动开启并填写地址时才读取 SimplifyJobs），按季度、方向、学历、工作身份、明确不提供转正机会的写法和地点筛选，去重，把匹配度评为 high、medium 或 low，再把新职位记为线索。每个被排除的职位都有原因；`--dry-run` 不写入任何内容，也不调用任何模型
- 新增 `career-journal queue list [--json]`，按匹配度、截止时间、地点排序和发布时间排列；新增 `queue verify --id <application> --result ok|skip --reason <text> [--deadline <iso>]` 记录核对结果，`skip` 会把线索改为已撤回，并记录一条带原因的事件
- 新增可选的 `role-scan` 自动任务，在资料中的 `pace.scanTime` 运行。它在第 4 轮询问，用户同意后才创建，而且总是单独的定时任务，因为承载 `mail-sync` 和 `deadline-review` 的共享任务不接受其他任务；`doctor` 不要求它
- 职位匹配度成为新的判断类型：先由 Jev 判断，再交给已配置的大语言模型，最后用职位名称规则兜底（主要方向为 high，次要方向为 medium，其余为 low），并记录为规则判断
- CareerOps 桥接契约新增只读的 `scan` 操作
- 看板中准备阶段的申请卡片显示匹配度标签（高匹配、中匹配或低匹配）、按工作区时区显示的截止时间和剩余天数、地点、来源职位板，以及岗位原文是否已核实。核对后被跳过的线索会在已撤回的卡片上显示跳过原因
- 看板新增“投递队列”筛选，列出没有跳过原因的线索，顺序与 `queue list` 一致：先按匹配度，再按截止时间，再按发布时间。地点顺序需要求职档案，而看板不读取档案，所以浏览器中不按地点排序
- 新增中英文 `career-journal-apply` Skill，用于代填申请。它从队列中取 N 个已核实的岗位（`pace.batchSize`，默认 5），先查重、查资格，再把每个岗位交给一个子 Agent；子 Agent 只打开并使用自己的浏览器标签页。表单按用户自己的答案表填写，只上传用户选定的那一份简历；成绩单只在该栏必填时上传，工作描述每条一行、行首加“• ”。标签标题（🔑待登录、🤖待验证、❓待回答、👆待点击、✅待提交）显示哪个标签页需要用户；遇到新题时边投边问，并用 `profile answer` 保存；浏览器断开或标签组被关时，从网站保存的草稿继续
- 代填流程新增投后核对：只有拿到确认邮件或网站“已收到”页面等证据，才通过 `event add --status-after applied` 把申请改为已投递；测评或面试邀请用 `task add --due-at --due-note --link` 记录
- 新增中英文 `references/ats-tips.md`，介绍 Workday、Oracle HCM、iCIMS、Greenhouse、Ashby、Lever、Yello 和 SAP SuccessFactors 的通用填法；新增中英文 `references/fill-brief.md`，即交给每个填表子 Agent 的任务说明模板

### 变更

- `AGENTS.md` 和 `career-journal` Skill 中的首次配置契约新增个人资料问答：核心配置通过 `doctor` 后，Agent 每轮最多问 4 个问题，每题给出选项并加“其他”，每题都可以跳过。从 1.x 升级时，先从已有申请、配置和简历推断，请用户确认后才补问新的内容。Skill 新增路由：“找岗位”（`scan run`、`queue verify`、`queue list`）、“投递”（新 Skill）和“个人资料”（`profile show|questions|set|answer|skip|status`），并说明扫描来源和单独的岗位扫描定时任务
- `doctor` 新增 `profile` 和 `apply` 两行，只作为警告，因此没有个人资料也能通过核心配置；在问答第 1、2 轮完成且简历文件可读取之前，`apply` 显示 `incomplete`。在第 1 轮完成且至少设置一个扫描来源之前，`profile status` 把岗位扫描显示为 `incomplete`
- 数据库结构版本 5 为 `applications` 新增可为空的 `source`、`source_id`、`location`、`posted_at`、`deadline_at`、`fit`、`fit_confidence`、`fit_note`、`verified_at` 和 `skip_reason` 列，并为 `(source, source_id)` 建立索引。升级时先运行 `career-journal migrate --dry-run`、创建备份，再运行 `career-journal migrate --apply`
- 两份 README 和两份使用指南新增个人资料问答、岗位扫描及其来源、代填申请、固定硬规矩，以及个人资料的存放位置（`<home>/.career-journal/profile/`，不进仓库）
- PRD 0.24 把非目标从“不自动批量投递”改为“不自动提交”：代填只在用户自己的浏览器里进行，登录、同意、签名和提交都由用户本人完成；并链接 2.0 设计
- 第三方声明把所有岗位扫描来源合并在一节中说明：默认使用 Greenhouse、Lever 和 Ashby 的官方职位板接口；没有许可证的 SimplifyJobs 列表只作为用户自选开启的来源，在用户电脑上实时读取、不再分发；CareerOps 门户扫描也需用户自选开启
- `scripts/check-release.mjs` 新增 `apply-skill` 检查：Skill 和两份参考文档必须同时有英文和简体中文版本，并具备语言链接、发现用的 frontmatter、全部硬规矩、全部五种标签标题、每个招聘系统的章节，以及 `career-journal` Skill 和 `AGENTS.md` 中的路由
- `/api/dashboard` 和 `GET /api/applications/:id` 现在为每条申请返回 `source`、`location`、`postedAt`、`deadlineAt`、`fit`、`fitConfidence`、`fitNote`、`verifiedAt` 和 `skipReason`；不返回来源 ID、岗位原文或判断记录
- 看板时间线中的岗位扫描和岗位核对事件会显示对应来源，不再显示为“其他”

### 修复

- `automation install` 和共享 heartbeat 的登记失败时，现在会撤销这次调度登记。之前回滚判断读取的是 `node:sqlite` 并不提供的 `inTransaction`，而不是 `isTransaction`，共享登记失败时事务会一直开着

### 安全

- 个人资料文件以原子方式写入，只有本人可读写（文件 `0600`，目录 `0700`）；并发写入会排队，不会丢失答案；资料相关命令从不访问网络
- Git 现在忽略 `.career-journal/`，即使把工作区建在代码仓库里，也不会把个人资料提交进去
- 代填 Skill 的硬规矩是固定文字，任何资料项或设置都不能关闭：不点任何写着 Submit* 的按钮；不登录、不注册账号、不输入密码或验证码；不勾同意、声明或仲裁条款，不代签名；不写作文；成绩单只在必填时上传；只用用户选定的那一份简历；工作描述每条一行；不把个人资料写进仓库。`profile questions` 逐字展示同样的八条规矩；任一语言缺少或改动任何一条，发布检查都会失败
- 新增 `personal-data` 发布检查：任何被跟踪的文本文件中出现示例域名以外的邮箱地址、555-01xx 以外的美国电话号码，或个人的 `/Users/<name>/`、`/home/<name>/`、`C:\Users\<name>\` 路径时，检查都会失败，报告中的值会做遮挡处理。代填 Skill 及其参考文档同样只能使用示例域名和路径

## [1.1.0] - 2026-10-01

### 新增

- 新增 `claude-code` 调度驱动：一个 Claude Code 桌面版共享定时任务即可承载两个必需的每日任务；`register-external` 输出 `claudeCodeCommandLine`，`automation verify` 和 `doctor` 会核对任务文件、启用状态、每日 cron、时区和两条命令
- 看板新增“测评与面试准备”区域，汇总所有申请中待完成的在线测评、编程测试、视频面试等面试前步骤，截止时间最近的排在前面；按工作区时区显示截止时间、剩余天数标记和截止说明，并提供“标记完成”与“撤销”按钮
- 看板新增“测评 / 面试”筛选，每张申请卡片也会列出待完成的步骤
- 新增 `career-journal task add|list|done|reopen` 命令，用于记录这些步骤；截止时间可选，须为带时区偏移的 ISO 8601 时间；重复运行 `task add` 会更新同一条记录，不会产生重复
- `task add` 新增 `--link`，用于保存测评或面试的邀请链接；看板在平台旁显示“打开链接”按钮。只接受 http 和 https 链接

### 变更

- 数据库结构版本 3 新增 `application_tasks` 表；已有工作区需先运行 `career-journal migrate --dry-run`、创建备份，再运行 `career-journal migrate --apply`，之后看板才能启动
- 数据库结构版本 4 为 `application_tasks` 新增可为空的 `link` 列；按同样的 migrate 步骤升级
- 看板与申请详情接口的返回内容现在包含每条申请的 `tasks`，每个步骤带有 `link`（没有时为 `null`）

### 修复

- 在 Claude Code 中完成 Agent 模式配置后现在可以通过 `doctor`；此前文档写明支持 Claude Code，但所有非 Codex 的 Agent 定时任务都会因“没有可信校验器”而失败

### 安全

- 新增的 `POST /api/tasks/:id/status` 接口与其他本地接口一样，只接受本机 Host 与 Origin，且修改请求必须使用 JSON；任务的来源元数据不会发送到浏览器

## [1.0.5] - 2026-09-23

### 新增

- 同一目录出现新版本时使用 `(2)` 等简单序号，避免覆盖已有文件

### 变更

- 新归档材料直接保留容易辨认的原文件名，不再添加 SHA-256 前缀

### 修复

- 文件在 Finder 或其他本地文件管理器中显示时，不再带一长串技术哈希

### 安全

- SHA-256 仍在系统内部用于完整性校验和防止重复记录，但不会再出现在本地文件名中

## [1.0.4] - 2026-09-23

### 新增

- 每份归档申请材料现在都有“打开所在文件夹”按钮

### 变更

- 本地服务会调用电脑的文件管理器，在 macOS Finder、Windows 文件资源管理器或 Linux 默认文件管理器中定位归档文件

### 修复

- 无

### 安全

- 网页只提交材料 ID；服务端确认文件仍在配置材料目录内之后，才会调用文件管理器定位文件

## [1.0.3] - 2026-09-23

### 新增

- 本地看板中的每份申请材料现在都有“打开文件”入口

### 变更

- 归档的 PDF 和其他受支持文件会通过本地接口在新的浏览器标签中打开

### 修复

- 修复材料卡片只能看到文件名和哈希、却无法打开文件的问题

### 安全

- 网页不会获得材料的真实存储路径；服务端只允许读取配置材料目录内的文件

## [1.0.2] - 2026-09-20

### 新增

- 每次宿主邮箱同步成功后，保存已经核验的过去 24 小时覆盖信息和 Jev 实际尝试数量

### 变更

- Doctor 只有在每个已选宿主邮箱都具备最新的全量时间窗证据时，才会判定邮箱和自动化健康

### 修复

- 旧版只留下成功时间、却无法证明完整 24 小时全量读取和全部分页完成的同步记录不再算作健康

### 安全

- 覆盖证据只保存时间窗和判断数量，不在配置中保存邮箱凭据或邮件正文

## [1.0.1] - 2026-09-20

### 新增

- 宿主邮箱批次新增可验证的过去 24 小时覆盖信息，包括完整起止时间、全量邮件声明和分页完成声明
- 同步结果新增判断摘要，可看到有多少封新邮件实际交给 Jev，以及 Jev 无法给出可用结果时由哪个备用方式处理

### 变更

- 每日检查改为读取每个已选邮箱过去 24 小时内收到的全部邮件，再判断哪些与求职有关
- Jev 会先判断这个完整时间窗里的每一封新邮件；重叠时间窗内已按稳定邮件 ID 处理过的邮件不会重复调用 Jev

### 修复

- 删除公司、岗位、发件人、标题和求职关键词预筛，避免陌生招聘邮件在交给 Jev 前就被漏掉
- 宿主同步遇到时间窗不完整、提前筛选或分页未完成时会拒绝推进邮箱游标

### 安全

- 过去 24 小时的全量读取保持只读，并继续使用本地私有批次；凭据和认证链接不会进入 Git、提示词、日志、导出或备份

## [1.0.0] - 2026-09-20

### 新增

- 发布 CAREER JOURNAL 首个正式版，包含本地求职看板、证据时间线、只读邮箱流程，以及每日邮件同步和截止日期复核任务
- 正式版包含 Jev 优先的求职邮件判断、Agent 备用判断、CareerOps 求职材料流程、中英文使用说明和一句话 Agent 安装

### 变更

- 将 `v0.1.0-alpha.24` 的完整功能固定为稳定的 `v1.0.0` 版本
- 仓库、包名、文档和安装提示统一使用 `haowen-ai/career-journal`

### 修复

- 正式版收录 alpha 阶段已经验证的全部修复，包括多邮箱发现、Codex 共用定时任务、邮箱同步新鲜度检查、macOS 钥匙串支持和 Jev 优先判断

### 安全

- 邮箱和模型凭据不会写入 Git、提示词、日志、导出文件或备份；配置中只保存本地密钥引用

## [0.1.0-alpha.24] - 2026-09-19

### 新增

- 发布检查新增账号迁移规则，发现项目文件仍引用已经停用的 GitHub 账号名时直接失败

### 变更

- 仓库地址、包名、一句话安装、项目文档、测试和本地 Git remote 已统一迁移到 `haowen-ai/career-journal`

### 修复

- 修复 GitHub 用户名修改后，安装提示和历史版本链接仍然指向旧账号的问题

### 安全

- 无

## [0.1.0-alpha.23] - 2026-09-19

### 新增

- 在中英文项目首页的产品简介中突出 Jev，并链接到 TypeSafe AI 的官方发布说明

### 变更

- 在安装说明之前明确说明：启用 Jev 后，每封求职邮件都会先交给 Jev 判断；没有 Jev 时，系统会自动使用当前 Agent 的大模型能力，基础流程不会中断

### 修复

- 修复 Jev 只出现在功能列表末尾、不容易被新用户注意到的问题

### 安全

- 无

## [0.1.0-alpha.22] - 2026-09-19

### 新增

- 新增回归测试，确认启用 Jev 或配置大语言模型后，邮件会先交给这些判断服务，不会被本地规则提前截走

### 变更

- 启用 Jev 后，每封求职邮件都先交给 Jev；Jev 无法给出可用结果时，依次使用已配置的大语言模型、本地规则和人工复核
- 中文 README 由 DeepSeek 按公开 GitHub 项目的写法重新润色，同时把中文使用指南和 Skill 中难懂的表达改成更直白的说法

### 修复

- 修复本地规则可能在 Jev 之前直接处理邮件的问题，并同步修正文档中的旧顺序

### 安全

- Jev 凭据继续保存在用户配置的本地私密存储中，不会写入 Git、prompt、日志、导出或备份

## [0.1.0-alpha.21] - 2026-09-19

### 新增

- 新增 CI 覆盖，在明确指定宿主机时区的环境中验证 Codex 定时任务

### 变更

- 定时任务验证现在可由运行环境显式传入宿主机时区，确保 Agent 执行和测试结果稳定一致

### 修复

- 修复 Codex 定时任务测试只有在测试机器时区恰好与任务时区相同时才会通过的问题

### 安全

- 无

## [0.1.0-alpha.20] - 2026-09-19

### 新增

- 新增回归测试，防止宿主邮箱任务重复使用较早的同步结果

### 变更

- Agent 生成邮件批次前必须先读取已保存游标，使用重叠窗口，分页读完全部结果，并在推进游标前成功导入每一封匹配邮件

### 修复

- 修复宿主邮箱在最近 30 分钟内没有完成同步时，`mail-sync` 仍被错误记为当天检查成功的问题
- 修复根据推测或过期游标生成批次时，同一天的求职邮件可能被静默漏掉的问题

### 安全

- 更严格的同步门槛仍保持只读，不保存邮箱凭据或认证链接

## [0.1.0-alpha.19] - 2026-09-19

### 新增

- Jev 新增 macOS 系统钥匙串引用，格式为 `keychain:SERVICE:ACCOUNT`

### 变更

- Agent 配置 Jev 时可以把 TypeSafe Key 保存在系统钥匙串中，不再依赖长期存在的 shell 环境变量

### 修复

- 修复“使用本地私密凭据路径”的 onboarding 承诺与 Jev 只能读取环境变量之间的不一致

### 安全

- 仅在发起 Jev 请求时读取钥匙串，Key 不会写入配置、日志、prompt、导出或备份

## [0.1.0-alpha.18] - 2026-09-19

### 新增

- 核心 Agent 配置通过 `doctor` 后，主动提供一次可选的 Jev 启用选项

### 变更

- Agent 模式默认保留 `host-agent`；只有用户选择 Jev，或宿主已存在可发现的 Jev 配置时，才启用 Jev

### 修复

- 修复首次配置没有询问已获得 Jev 权限用户是否需要启用 Jev 的问题

### 安全

- Jev 凭据只能通过本地私密路径输入；Agent 不得在聊天或 Agent prompt 中索取 API Key 或 secret

## [0.1.0-alpha.17] - 2026-09-19

### 新增

- 支持把 `mail-sync` 和 `deadline-review` 登记到同一个 Codex heartbeat，并严格对应 20:00 与 20:15 两个分支
- 明确 Agent 通过有范围限制的 `email sync-host` 批次完成 Apple Mail 只读同步

### 变更

- Codex 首次配置改为创建一个含 `BYMINUTE=0,15` 的 heartbeat，并使用同一份实际定义验证两个 CAREER JOURNAL 任务绑定

### 修复

- 修复当前 Codex 任务只能创建一个 heartbeat 时无法完成首次配置的问题
- 修复 Agent 模式错误等待独立 Apple Mail 适配器的问题

### 安全

- 宿主邮箱保持只读，批次文件保存在私有数据目录，邮箱凭据不会写入 CAREER JOURNAL

## [0.1.0-alpha.16] - 2026-09-19

### 新增

- 新增 Apple Mail 完整账号识别流程：打开主窗口、展开 `All Inboxes`、枚举全部顶层账号，并与 Mail 设置 > 账户交叉核对
- 新增回归测试，禁止把当前选中邮件所属邮箱误认为全部账号

### 变更

- Agent 必须先展示完整的已识别账号清单，再询问其中哪一个或多个用于求职

### 修复

- 修复 Apple Mail 识别可能只返回当前邮件所属账号的问题

### 安全

- 查看账户设置时保持只读，不得修改 Mail 配置

## [0.1.0-alpha.15] - 2026-09-19

### 新增

- 一句话安装流程新增版本门禁：本机已有旧仓库时先安全快进，无法安全快进时使用新的隔离副本
- 新增发布测试，禁止 Agent 首次配置要求 IMAP 连接参数或外部模型凭据

### 变更

- Agent 必须先尝试识别宿主邮箱，再只询问哪些已识别账号用于求职
- 没有 Jev 时自动使用当前 Agent；Agent 模式不再把 Jev 权限、模型地址或模型 Key 当作首次配置问题

### 修复

- 删除 PRD 中仍会把 Agent 用户引向独立 IMAPS 与 OpenAI-compatible 配置的冲突规则

### 安全

- 已有仓库存在本地修改时保留原目录，改用新的隔离副本，不覆盖用户工作

## [0.1.0-alpha.14] - 2026-09-19

### 新增

- 新增 Agent 原生邮箱配置：先识别已经登录的宿主邮箱，再支持用户选择一个或多个求职邮箱
- 新增可信宿主邮箱验证，以及不需要额外模型凭据的 `host-agent` 语义回退

### 变更

- 一个 `mail-sync` 任务现在可以覆盖全部选中邮箱，同时兼容旧版单邮箱工作区
- 宿主已经提供对应能力时，Agent 配置不再询问 IMAP 参数、外部模型 Base URL 或 API Key

### 修复

- 修复首次配置把 Agent 模式与独立 CLI/API 模式混为一谈的问题
- `doctor` 现在要求每个选中邮箱都具有近期验证和成功的只读同步

### 安全

- 可信宿主证明只保存连接器、所选邮箱地址、本地账号标识和验证时间；凭据继续由宿主邮件集成保管

## [0.1.0-alpha.13] - 2026-09-19

### 新增

- 新增技术配置完成后的可选历史投递导入问答
- 历史记录可以来自用户限定范围的只读邮箱、文件、表格或引导式问答

### 变更

- README 公开的一句话安装要求保持不变，历史导入行为由仓库说明和 CAREER JOURNAL Skill 驱动
- Agent 必须先整理和去重候选记录，得到用户确认后再写入

### 修复

- 防止 Agent 在首次配置后跳过询问历史投递
- 未知的投递日期、状态、拒绝原因和实际提交材料继续保持为空，不进行推测

### 安全

- 历史邮箱检查保持只读、范围由用户决定，并且可以跳过

## [0.1.0-alpha.12] - 2026-09-19

### 新增

- 新增中英文使用指南，集中保存邮箱、自动化、命令行、备份、升级和故障处理等详细说明
- 为英文产品主页新增全英文界面截图，并为截图生成英文合成演示数据

### 变更

- 将中英文 README 改为简洁的产品主页，并把一句话 Agent 安装要求放在页面顶部
- 明确支持 Codex、Claude Code、Cursor 和其他能够读取仓库说明的编程 Agent
- 将操作说明移出产品主页，通过链接进入详细的中英文使用指南

### 修复

- 修复英文产品主页展示中文界面或中文演示事件的问题
- 删除产品主页中重复的两种安装入口，只保留一句话安装方式

### 安全

- 一句话安装流程继续把凭据保存在环境变量或外部密钥管理工具中，只让用户处理无法代办的登录、授权或账号选择

## [0.1.0-alpha.11] - 2026-09-19

### 新增

- README 新增两种由 Agent 自动完成首次配置的入口：只把仓库地址交给 Agent，或复制一段完整提示词
- 新增仓库级 Agent 说明，覆盖 CAREER JOURNAL 配置、TypeSafe Skill 安装、账号授权衔接、定时任务创建、验证和首次运行

### 变更

- 新工作区只要求两个每日任务：按电脑检测到的时区，在 20:00 运行 `mail-sync`，在 20:15 运行 `deadline-review`
- 下载代码、执行配置命令、创建定时任务、验证和运行 `doctor` 均由 Agent 完成；用户只处理无法代办的登录、授权和账号选择

### 修复

- 从默认首次配置中移除无关的每日汇总和定时备份，同时为旧工作区保留兼容能力；备份仍可按需执行
- 统一更新 setup、doctor、smoke 测试、中英文文档、PRD 和仓库 Skill，使它们遵循相同的两个任务约定

### 安全

- 邮箱密码以及 Jev 或大语言模型 API Key 不写入提示词、配置值、日志或 Git；首次配置只引用环境变量名或外部密钥管理工具

## [0.1.0-alpha.10] - 2026-09-19

### 新增

- 新增 OpenAI-compatible 判断服务的 CLI 配置项，包括接口地址、模型名、只保存环境变量名称的 Key 引用和置信度阈值
- 邮件同步现在可以根据已保存的配置创建结构化大语言模型分类器

### 变更

- Jev 继续作为首选语义判断引擎；没有 Jev，或者 Jev 不可用、处于 `shadow` 模式、格式错误、结果未知或置信度不足时，自动改用已配置的大语言模型
- 根据 TypeSafe AI 于 2026 年 9 月 15 日发布的公告，在产品文档中明确标注对新发布 Jev 的支持
- 同步更新中英文 README、PRD、仓库 Skill 和依赖契约，确保它们描述相同的判断顺序

### 修复

- 修复已经配置大语言模型时，Jev 缺失或调用失败仍把所有模糊邮件直接送入人工复核的问题
- Jev 和大语言模型都无法给出格式正确、置信度达标的结果时，仍由人工复核兜底

### 安全

- Jev 和大语言模型 API Key 继续保存在配置、prompt、日志和 Git 之外，项目只接受 `env:VARIABLE` 形式的引用

## [0.1.0-alpha.9] - 2026-09-19

### 新增

- 无

### 变更

- 用自然、清楚的简体中文重写 README，同时保留原有命令、链接、产品行为和第三方开源归属
- 直接列出四个每日任务的用途、默认时间和实际执行它们的外部调度器，替换“真实注册”等难懂表述

### 修复

- 明确 `setup` 只保存任务设置；首次配置完成还需要调度器中实际存在的任务定义和与外部 ID 匹配的成功运行记录
- 用易懂中文解释邮箱证据、外部批次导入、Jev 判断和 CareerOps 材料验证，减少逐字翻译造成的歧义
- 更新文档测试，让它继续检查必要的安全含义，不再强制使用旧版逐字翻译

### 安全

- 公开文档中的密码和 API Key 继续只使用环境变量名或占位引用，不包含任何真实凭据

## [0.1.0-alpha.8] - 2026-09-19

### 新增

- 无

### 变更

- 上一版本升级 smoke 在 alpha.6 及更新工作区中改为创建合法的合成只读邮箱配置
- 升级门禁会自动识别并保留当前 CAREER JOURNAL 标识或旧 Job Search Ops 标识

### 修复

- 修复 alpha.6 升级到当前版本时仍传入已删除的 `--skip-email` 选项，导致尚未测试迁移就立即失败的问题
- 去除跨版本 smoke 中对 `.jobops`、`jobops-local-backup` 和 `jobops.db` 的硬编码假设

### 安全

- 合成升级测试数据只保存环境变量引用，不会连接任何邮箱

## [0.1.0-alpha.7] - 2026-09-19

### 新增

- 增加 `--jev-secret-ref env:VARIABLE` 配置方式，不保存字面 API Key 即可启用 Jev
- 增加 TypeSafe v1 请求、Choice 响应、格式错误、低置信度、凭据缺失、临时过载和非可信端点的契约测试
- 根据官方 TypeSafe Agent Skill 与最新 API 文档，增加中英文 Jev 配置和架构说明

### 变更

- Jev 成为模糊招聘邮件的主要语义分类器；明确场景继续先走确定性规则
- Jev 不可用、shadow、格式错误或低于阈值时进入人工复核，不再回退通用大模型
- 将招聘邮件的 Choice 问题和 criteria 集中到一个位置，便于审核与校准

### 修复

- 用 v1 `state`、`model`、`questions` 契约替换过期的 `question` 与 `choices` 请求结构
- 正确读取 `answers.classification.choice` 和 `confidence`，不再把整个回答对象误当分类结果
- 对官方说明的 HTTP 429 与 529 增加有限重试，认证失败不重试

### 安全

- Jev 凭据仅允许 `env:VARIABLE` 引用，并将携带凭据的请求固定到 `https://api.typesafe.ai/v1/systemone`
- 字面 API Key 不进入配置、日志、示例、导出、备份或 Git

## [0.1.0-alpha.6] - 2026-09-19

### 新增

- 增加 `career-journal`，作为主 CLI、仓库 Skill、启动器、包命令和全新安装标识
- 增加旧 `.jobops` 工作区、`jobops-*` 自动化和 `jobops` CLI 别名的升级验证
- 增加可复现的合成看板数据脚本，并使用 SHA-256 清单校验发布截图
- 增加有大小限制的宿主邮件批次导入，支持确定性岗位匹配、去重、独立游标和安全重试
- 增加内置 IMAPS 客户端，通过证书校验完成真实账号验证，并以 `EXAMINE` / `BODY.PEEK[]` 只读同步
- 增加直接执行的 `email verify-imap` 和 `email sync-imap` 命令
- 增加 Codex heartbeat、launchd、cron 和 Windows Task Scheduler 的实时探测，以及四项每日任务的匹配外部运行证据
- 增加成对的英文与简体中文编排 Skill 和产品需求文档，并用发布检查约束两种语言的核心契约

### 变更

- GitHub 仓库和标准包信息统一改为 CAREER JOURNAL 与 `career-journal`
- 新工作区的配置、数据、材料、备份和调度定义统一存放在 `.career-journal/`
- 新工作区使用 `career-journal-*`、`io.career-journal.*` 和 `CareerJournal-*` 调度标识；升级任务继续使用原有平台标识
- 产品截图改用容易识别的大厂演示记录，每家公司都明确标注 `Demo`，编号统一使用 `DEMO-*`
- 完成初始化现在必须由用户明确选择只读求职邮箱，并在过去 36 小时内成功同步一次，且四项每日任务都有与宿主注册 ID 匹配的成功运行
- 手动 EML 导入保留为单次备用方式，但不再满足每日邮箱健康检查
- 重新运行 setup 会保留用户自定义时间、通知策略、启用状态和仍有效的注册信息，除非用户明确修改
- 备份现在保留明确的材料元数据索引，并默认不复制材料原文件
- 邮箱初始化只有在实时 IMAPS 验证和有效期内的成功只读同步都完成后才会通过；宿主连接器 JSON 仍然只是可导入的自我声明

### 修复

- 防止新目录静默遮蔽有效旧工作区；新旧配置同时存在时明确报告冲突
- 重新配置旧自动化时继续使用原 ID，避免升级后出现重复定时任务
- 新安装优先使用 `career-journal-adapter.mjs`，并为已经公开的 CareerOps `jobops-adapter.mjs` 桥接保留回退兼容
- Doctor 不再把邮箱地址、手动 EML 导入或生成调度定义视为每日流程已经可用的证据
- 修改邮箱连接器或任务时间后，旧验证会失效，直到同步或外部任务登记再次成功
- 将 `mail-sync` 重新绑定到其他邮箱时会清除旧游标和执行健康状态，onboarding 状态只反映当前绑定的邮箱
- setup、doctor 和普通运行命令只报告旧数据库待迁移项，不会静默修改现有数据库
- migration dry-run 现在以只读方式检查现有数据库，不会改变 journal mode
- 宿主邮件批次会拒绝过期游标、乱序获取、内容被修改的重放、账号或 connector 不匹配，以及调度 ID 不匹配
- IMAP 分页会先处理最早的一页 UID，并只推进到本页最高 UID，避免超过 200 封匹配邮件时永久跳过旧邮件
- 宿主批次的邮件证据、事件和两个游标现在使用同一事务提交；过期批次或并发失败批次不会留下部分写入
- 调度验证现在会拒绝待验证声明、命令不匹配、损坏的 cron marker block 和未经验证的外部运行
- Codex、launchd、cron 和 Windows 探测会拒绝损坏或重复的定义、额外的循环字段、额外的触发器或动作，以及不按配置的本地时间每天准确运行一次的任务
- Launchd 验证会同时核对 `launchd` 实际加载的时区与计划和磁盘 plist，避免修改但尚未重新加载的文件通过门禁
- Windows 任务创建现在使用正确的命令行转义，不会覆盖查询后由其他进程创建的同名任务；只有 CAREER JOURNAL 成功创建、随后验证失败的任务才会被删除
- 调用方提交的宿主批次不能再以 IMAPS 账号为目标，也不能建立实时邮箱健康状态；只有成功的直接 TLS 获取才能推进 IMAP 验证与同步状态
- 直接同步邮箱不再被视为已观察到的调度器运行；只有携带已验证外部 ID 的 `automation run` 才能建立这项证据
- Windows 调度器发现结果存在歧义或安装失败后的清理无法确认时，现在会直接失败
- 生成的 OS 调度命令会带已注册外部 ID；在有安全调度凭据提供器之前，系统会阻止原生安装 `mail-sync`

### 安全

- 工作区冲突检测避免本地写入分散到两个数据根目录
- 原有仅限本机环回、凭据引用和导出脱敏边界保持不变
- README 声明与截图测试明确说明示例公司不代表真实投递、结果、关联或背书
- CAREER JOURNAL 只保存宿主连接器名称和标准化证据；邮箱密码、OAuth Token、Cookie 和连接器凭据继续由宿主管理
- 邮件批次失败时邮箱与任务游标都不会推进，输入大小限制同时约束宿主同步接口
- 宿主邮箱拒绝保存凭据引用，账号列表不回显引用；备份会清除邮箱验证、同步健康状态和调度注册证明，恢复后必须重新验证
- 无密钥备份不再复制可能包含凭据或其他私密内容的任意材料文件
- 公开 setup 会拒绝保留域名和示例邮箱域名；IMAP 凭据只保存为环境变量引用，不进入配置、导出、heartbeat prompt 或备份

## [0.1.0-alpha.5] - 2026-09-19

### 新增

- 增加中英文 CAREER JOURNAL 看板，包括五项申请统计、搜索与状态组合筛选，以及可展开的时间线和材料记录
- 增加经过隐私过滤的 `/api/dashboard` 快照接口；返回申请详情时不包含材料存储路径或原始事件来源内容
- 增加由真实浏览器和临时工作区生成的产品截图，截图只使用虚构申请与材料数据
- 增加本地打包的 Tabler Icons 3.47.0 图标、上游 MIT 许可证和中英文开源归属
- 发布 `v0.1.0-alpha.4` 公开标签的中英文 dogfood 验证记录

### 变更

- 公开产品统一命名为 CAREER JOURNAL；为兼容已有安装，继续保留 `jobops` 命令名
- 友好的本地看板地址改为 `http://career-journal.localhost:<port>`
- 看板首次打开时使用浏览器语言，保存用户显式选择的中文或英文，并按照最新记录时间排序申请
- 中英文 README 改为展示真实响应式申请界面，不再使用绘制的示意图

### 修复

- 用经过个人看板验证的信息层级替换独立开发的极简公开页面：统计、搜索、筛选、申请事实、建议下一步、事件历史和材料生命周期保持一致
- 修复本地数据库已有时间线和材料记录、公开看板却无法查看的问题

### 安全

- 事件来源在进入浏览器前缩减为受控类别，材料存储路径继续保持私有
- 提交到仓库的产品截图只包含虚构公司、岗位、日期、编号、事件和文件名
- 服务继续只监听环回地址；除标准环回名称外，仅接受准确的 `career-journal.localhost` Host 和 Origin

## [0.1.0-alpha.4] - 2026-09-19

### 新增

- 增加保留域名 `job-search-ops.localhost`，无需配置 DNS 或修改 hosts 文件
- 增加友好看板地址、匹配的 Origin hostname 和有效 IPv6 环回 URL 格式的集成测试
- 发布 `v0.1.0-alpha.3` 公开标签的中英文 dogfood 验证记录

### 变更

- `jobops start` 默认输出和公开入门文档现在使用 `http://job-search-ops.localhost:<port>`，不再向用户展示原始环回 IP
- 产品界面预览改为显示友好的本地地址

### 修复

- 在新用户体验中以易读的本地产品地址取代面向开发者的 `127.0.0.1`

### 安全

- 服务仍然只监听环回接口；Host 和 Origin 仅允许原有环回地址以及准确的 `job-search-ops.localhost`

## [0.1.0-alpha.3] - 2026-09-19

### 新增

- 增加使用虚构申请数据的界面预览，并为 SVG 提供无障碍标题和说明
- 在中英文 README 中增加产品能力、核心工作流和适用人群章节
- 增加发布门禁，强制 README 保持产品优先顺序并包含界面预览
- 发布 `v0.1.0-alpha.2` 公开标签的中英文 dogfood 验证记录

### 变更

- 重组中英文 README 首页，让访客在安装说明前先理解产品并看到实际界面

### 修复

- 将安装优先的首页改为产品展示型项目介绍

### 安全

- 公开界面图只包含虚构公司、岗位、日期和状态

## [0.1.0-alpha.2] - 2026-09-19

### 新增

- 完整的简体中文快速开始、开源归属、CareerOps 桥接和内置简历规则文档，并提供中英文切换入口
- 将项目作者的实际简历流程整理为可复用的美国英文简历默认规则，包括 Education → Experience → Skills 结构和最终 PDF 审核
- 通过 `--material-rules` 支持叠加个人 Skill 或规则文件
- 发布 `v0.1.0-alpha.1` 的 dogfood 验证记录

### 变更

- 首次 setup 会从电脑读取时区并完成验证；每日自动化在没有显式覆盖时继承工作区已保存的时区
- CareerOps 材料请求现在先接收内置默认规则，再接收用户已配置的个人规则文件
- 公开贡献模板现在同时提供英文和简体中文提示

### 修复

- 从新用户 setup 和自动化示例中移除了开发者专属的芝加哥时区
- 当公开中英文配对文档或简历规则缺失时，发布检查会直接失败

### 安全

- 个人规则以显式文件引用保存；公开默认规则不包含候选人联系方式、教育信息或凭据

## [0.1.0-alpha.1] - 2026-09-19

### 新增

- 本地 SQLite 申请、事件、材料、邮件、自动化和决策记录
- 只监听环回地址的看板和 JSON API
- 只读 EML 手动导入、去重和身份验证链接脱敏
- macOS、Linux 和 Windows 的可移植每日任务定义
- OpenAI-compatible 结构化 provider、确定性规则以及可选 Jev shadow/active 适配器
- 仓库内的 Job Search Ops 和 CareerOps 材料 Skill
- 开源归属、发布检查和已测试的入门文档

### 变更

- 无；这是第一个公开 alpha

### 修复

- 升级 dogfood 在切换到旧版本之前先解析目标版本，避免 `HEAD` 停留在旧 commit
- 迁移失败或数据库锁定时不再替换正在使用的 SQLite 文件
- 拒绝跨域、非法 Host 和非 JSON 的本地 API 写操作
- 不可用的自动化处理器不再记录伪成功，local-backup 会实际生成备份
- 可检测相同 Message-ID 下的内容冲突，决策和事件写入保持原子性
- 事件命令重试会保留导入时间戳，文档中的命令别名可正常工作
- 重复 setup 会保留现有时区，除非用户显式替换
- doctor 会区分已配置与真正可用的模型、邮箱、Jev、存储和 CareerOps 能力
- 备份保留安全的环境变量引用，但不包含密钥值
- CareerOps 材料输出必须存在、匹配申请，并与验证状态一起归档

### 安全

- 凭据通过环境变量引用，不会进入导出文件
- 标记已提交材料时需要用户明确确认

[尚未发布]: https://github.com/haowen-ai/career-journal/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/haowen-ai/career-journal/releases/tag/v1.0.0
