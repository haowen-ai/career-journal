# CAREER JOURNAL

[English](README.md) · [使用指南](docs/getting-started.zh-CN.md) · [更新记录](docs/releases/CHANGELOG.zh-CN.md) · [第三方项目说明](docs/legal/THIRD_PARTY_NOTICES.zh-CN.md)

找工作是一件很难的事。很多时候拿不到 offer 并不是因为你不够努力，有很多因素你控制不了。CAREER JOURNAL 只管你能控制的那部分。

## 为什么做这个

![求职漏斗：见过的岗位中，规则筛后约剩 7%，AI 对照简历后约 0.3% 合适；之后 AI 并行填表，10 份一批约 5 分钟](docs/assets/funnel-v2.zh-CN.svg)

在一个人的求职过程里，大约每 1,000 个岗位只有 3 个值得投（粗略估算，每个人的标准不同，数字也会不一样）。漏斗底部改变不了，但可以把顶部变得更宽，再把自己的时间只花在合适的岗位上。

1. **新机会在哪里。** 很多时候没拿到工作，不是你不行，而是你根本没看到这个岗位，或者看到时已经关了。CAREER JOURNAL 每晚扫描你选定公司的官方招聘页，告诉你有哪些新岗位。
2. **匹配度。** 海投既浪费你的时间，也浪费公司的时间。AI 拿你的简历和你自己定的规则逐个比对，评出高、中、低匹配度，拿不准就问你。
3. **投了哪些记不清。** 投了几十家之后谁也记不全，甚至会重复投递。每份申请、实际提交的简历和每次状态变化都有记录，已经投过的岗位会被标出来。
4. **同样的表填了一遍又一遍。** 每家公司的招聘系统都不一样，问的却是同样的问题。AI 在你自己的浏览器里代填，10 份一批约 5 分钟，你核对后提交。
5. **回复淹没在邮箱里。** 测评链接、面试邀请和拒信容易漏看，截止日期容易错过。只读的邮件检查会把每封回复记到对应的申请下面。
6. **不知道什么有效。** 看板会显示哪档匹配度真正更容易进面试，方便你调整规则。

它在本地运行，你可以自己用，也可以交给 AI Agent 操作。投递记录、招聘邮件证据、实际提交的材料和下一步行动放在一起，数据库始终保存在你自己的电脑上。

## 一句话安装

把下面这句话发给 **Codex、Claude Code、Cursor 或其他能够读取仓库的编程 Agent**：

```text
请从 https://github.com/haowen-ai/career-journal 获取最新版本并自动安装配置 CAREER JOURNAL；如果本机已有旧副本，请安全快进，无法安全快进时使用新的隔离副本，然后读取最新 AGENTS.md 并完成首次配置。
```

Agent 会自动完成下载、项目配置、邮箱接入、本机时区检测、每日任务创建、验证和首次运行。你只需要处理无法代办的登录、授权或账号选择。配置完成后，它会分几轮简短地问你想找什么岗位、用哪些材料以及常见表单题怎么答；每题都有选项，也都可以跳过。[查看完整使用指南 →](docs/getting-started.zh-CN.md)

## 产品界面

![中文 CAREER JOURNAL 看板，展示虚构的演示申请记录](docs/assets/dashboard-preview.zh-CN.png)

*这张图截自实际运行的本地看板，包括总览卡片、每份已投申请的去向，以及匹配度筛选（全部 / 高 / 中 / 低）和「哪种匹配度效果更好」对比。公司、岗位和申请记录均为虚构的演示数据，不代表真实投递、求职结果、合作关系或官方背书；截图不含个人数据。*

## 它能做什么

- 记录每一份申请、状态变化、截止日期、面试安排和下一步行动
- 你的求职资料和表单答案只保存在你自己的电脑上，不进仓库
- 按你自己的条件扫描官方招聘页，核实每个岗位，再按匹配度排队
- 每个岗位、每份已投申请都按你的资料评为高、中、低匹配度，并显示哪一档真正更容易进面试；筛选默认是「全部」，不用这个维度也不受影响
- 在你自己的浏览器里代填申请表，包括你授权的姓名和日期电子签名，停在提交前：登录、验证码、同意、最终 Review 和提交仍由你本人完成
- 支持从限定范围的邮箱、文件、表格或问答整理历史投递，并在你确认后写入
- 识别已经登录的邮箱账号，再以只读方式检查你选中的一个或多个求职邮箱
- 区分生成的草稿、通过检查的文件，以及你确认实际提交的简历或求职信
- 使用 SQLite 保存在本地，并通过 `http://career-journal.localhost:<port>` 打开浏览器看板

## 工作流程：AI 做什么，你在哪一步参与

```mermaid
flowchart TD
  subgraph night["每晚自动运行（AI）"]
    S["按你的条件扫描<br/>官方招聘网站"] --> F["逐个读取官方岗位页"]
    F --> J["AI 评审按你的规则和<br/>个人事实判断岗位"]
    J --> D{"结论"}
    M["只读检查邮件"] --> E["记录回复：<br/>测评、面试、拒信"]
  end
  D -->|"不符合"| X["跳过，保留原因"]
  D -->|"符合"| Q["进入待投队列，<br/>标注匹配度 高 / 中 / 低"]
  D -->|"不确定"| H["留给你判断"]
  H --> U1(["你：投或不投，写一句原因"])
  U1 --> Q
  Q --> U2(["你：选一批来投"])
  U2 --> A["AI 在你自己的浏览器里<br/>填写申请表"]
  A --> U3(["你：登录、验证码、人机验证、<br/>核对后提交"])
  U3 --> T["记录这份申请"]
  E --> T
  T --> B["看板：状态流向，<br/>按匹配度筛选与对比"]
  B --> U4(["你：看哪档匹配度更容易进面试，<br/>调整规则"])
  U1 -. "你的回答变成规则" .-> R[("你的资料和规则，<br/>只存在你的电脑上")]
  U4 -.-> R
  R -.-> J
  classDef human fill:#fff4d6,stroke:#b7791f,color:#3d2c00
  class U1,U2,U3,U4 human
```

整晚的工作就是一条命令 `career-journal daily run`（扫描、审核、匹配度、只读邮件检查、报告、清理和运行回执），用 `career-journal daily install` 定时运行。黄色圆角框是需要你参与的步骤，其余都自动运行。AI 不会替你登录、输入验证码、通过人机验证或参加测评。根据官方岗位页和你的规则判断不了时，它会把岗位留给你决定，而不是猜。你的回答，以及看板上"哪档匹配度更容易进面试"的结果，都会回到你的规则里，下一晚就按你的方式判断。

## 为 Agent 工作流设计

仓库内的说明会指导兼容的 Agent 完成整个配置流程。除了 Codex 和 Claude Code，也支持其他能够读取仓库说明并创建定时任务的编程 Agent。简历和求职信可以接入[CareerOps](https://github.com/haowen-ai/career-ops)（基于独立开源项目 [career-ops-hq/career-ops](https://github.com/career-ops-hq/career-ops) 的分叉，MIT 许可证，增加了更多招聘网站抓取器和共享公司目录），同时使用 CAREER JOURNAL 内置的美式简历规则。

## 文档

- [使用指南与 Agent 配置](docs/getting-started.zh-CN.md)
- [邮箱、自动化、命令行、备份和升级](docs/getting-started.zh-CN.md#邮箱集成)
- [个人资料、岗位扫描与代填申请](docs/getting-started.zh-CN.md#个人资料岗位扫描与代填申请)
- [CareerOps 接口说明](docs/integrations/careerops-bridge.zh-CN.md)
- [产品需求文档](docs/superpowers/specs/2026-09-19-job-search-ops-prd-design.md)
- [版本更新记录](docs/releases/CHANGELOG.zh-CN.md)

## 致谢

CAREER JOURNAL 建立在别人的成果之上，感谢：

- [career-ops](https://github.com/career-ops-hq/career-ops)，作者 Santiago Fernández de Valderrama 及贡献者（MIT）。公司官网岗位扫描和简历、求职信工作流通过分叉 [haowen-ai/career-ops](https://github.com/haowen-ai/career-ops) 使用 career-ops，分叉增加了招聘网站抓取器和共享公司目录。career-ops 名称归原项目所有，这里只用于说明兼容性和来源。
- [Anthropic TypeScript SDK](https://github.com/anthropics/anthropic-sdk-typescript)（Apache-2.0），用于基于 Claude 的岗位筛选。
- [TypeSafe Agent Skills](https://github.com/typesafe-ai/skills)，作者 TypeSafe AI（MIT），可选 Jev 接入的使用说明。
- [Tabler Icons](https://github.com/tabler/tabler-icons)，作者 Paweł Kuna 及贡献者（MIT），仪表盘图标。
- Greenhouse、Lever、Ashby 的公开招聘接口，以及 [SimplifyJobs](https://github.com/SimplifyJobs) 实习列表（需手动开启），都在你自己的电脑上实时读取。

完整声明和许可证原文见 [第三方项目说明](docs/legal/THIRD_PARTY_NOTICES.zh-CN.md) 和 [licenses](docs/legal/licenses)。

## 合规使用

CAREER JOURNAL 是在你自己电脑上运行的个人工具，怎么使用由你本人负责。

- 遵守你扫描或投递的每个网站、招聘系统的使用条款。有些招聘系统限制或禁止自动访问；只扫描你真正关心的公司，网站要求停止时就停止。
- 提交的每一项内容都必须真实，并且是你本人的陈述。提交前请逐项核对 AI 填好的表单。
- 不得用它绕过验证码、人机验证、登录或测评。它的设计就是在这些步骤停下，交给你本人处理。
- 岗位内容和你的简历会发给你配置的 AI 服务商，用于筛选和起草；使用前请先看该服务商的条款。

本软件按现状提供，不附带任何担保，详见 [MIT License](LICENSE)。

## 开源说明

CAREER JOURNAL 使用 [MIT License](LICENSE) 发布。项目使用的第三方开源成果及其许可证见 [第三方项目说明](docs/legal/THIRD_PARTY_NOTICES.zh-CN.md) 和 [licenses](docs/legal/licenses)。
