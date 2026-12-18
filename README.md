# GlowOS · GoalOS MCP

[English](README.en.md)　**1.6.0-local.5** · 本地源码预览版

换了会话，接着做同一件事。GlowOS 把工作的目标、改过的决定、交付版本和意见保留在本机。打开工作台可以先看作品，对照上次改动。模型通过 MCP 按需回到同一份原件。

## 第一次运行

在已提交的 Git 副本中使用 Node.js 24 和 Git。以下命令在仓库旁边生成独立的程序目录。工作台首次启动时再选工作区。

```sh
node scripts/glow-build.mjs --out ../GlowOS
node ../GlowOS/launch.mjs doctor
node ../GlowOS/launch.mjs ui
```

- **看成果**　用[作品与版本](docs/glow-portfolio.md)对照前后版本，在[阅读器](docs/glow-reader.md)里定位原文。用桌面窗口可参考 [Windows 构建与回退](docs/glow-release.md)。
- **换会话**　先预览[工作区接入](docs/glow-connect.md)，再配置 `node launch.mjs mcp` 和可选的宿主事件。模型结合上下文判断委托，程序[核对依据和接手状态](docs/glow-continuity.md)。
- **验证经验**　[按需提示](docs/glow-preferences.md)可以在选择前给出一句带条件的短问题。[学习轮次](docs/glow-rounds.md)记录证据和查阅比例，定时唤醒需另配宿主。
- **本地数据**　程序和资料库分开存放。首次试用可选空工作区。参阅[数据边界](docs/glow-local.md)和[整包交付](docs/workspace-layout.md)。在 Windows 可用 `python -I -B -X utf8 scripts/test-offline.py` 运行隔离测试。

## 原有 GoalOS 协作工作台

以下命令、版本要求和工单流程适用于原有协作入口。首次试用 GlowOS 可直接按上面的步骤操作。

GoalOS 把本地 Markdown 工作区接到 MCP 和浏览器。工位照常签收、交稿，主控照常验收。你在概览里看进度和异常，展开一项就能读到对应的原稿与回执。协作图按实际定向留言显示派单与回传。

希望让原生模型先独立工作，可从单独的[交付试用入口](docs/trial.md)开始。这里只提供原目标和选定文件，不加载主控、历史经验或工作区配置。

## 主控如何接手

**1.0 草稿**　从 `workspace_map` 找项目与工单，`handoff` 看当前交付和缺口，`source_read` 核原件，`skill_read` 选方法。工作台显示同一组事实与最近的主控判断。[接手、签认、历史恢复及长任务验收](docs/integrated-handoff.md)。

工作台的「资源」页与 `resource_read` 按需查询已知资源。按名称、类别或操作搜索，再用 `id` 查看用法、费用、权限说明和本任务的报告。配置、程序记录和使用者自报分开展示。发送过输入或打开过技能只能证明该动作发生。未登记的工具仍可由模型根据实际环境自行发现。

当前磁盘工单主控用 `resource_update` 登记单项操作（`register`），默认只在本任务可见。`visibility=project` 仅共享说明。原工单主控可撤下条目（`retire`）。主控和运行中的签名工位均可用 `report` 记录简短证据，工位只能查看本次运行的报告。用 `GOALOS_RESOURCE_ENV` 区分环境，默认显示 MCP 主机名的短哈希。说明和证据均保存在本地 SQLite，请勿写入凭据。目录不会执行操作、联网、授权或付费。

首次使用草稿请复制运行目录，勿让两个版本共写旧库。迁移前生成的自动备份只覆盖 SQLite。[回退方法](docs/lesson-replay.md)。

讨论想法时可以先查原件、比较方案，按授权做小样。主控说明哪些证据会改变建议，向你确认会影响交付的取舍。范围和验收确定后，主控在授权内推进、核验和返工。其他值得保留的方向在原过程里记下重看条件。任务授权和工位执行方式沿用原设置。

新版主控默认从[短入口与试用反馈](docs/controller-focus.md)接手。按需展开项目方法、经验和交接原件。手写的旧命令只带 `--controller` 时保留完整简报。用 `handoff(scope, view="full")` 查看待审经验。`board_wait` 和已启用的聊天回传仍会通知新草案。日常读板、查原件和收件不再重复附带草案。常规建议留到验收或复盘，是否采纳及生效范围仍由 Owner 决定。

复杂任务先商定使用场景、必须满足的条件和可观察的结果，再用小样检验标准能否识别表面合格的失败，也给不同的可行解法留出空间。主控在授权内可补充保护原目标所必需的检查、记录依据并自主返修。可选优化不阻断交付，改变目标或投入规模须有明确授权。主控按证据说明已验证的用途、缺口和下一步。这些判断由主控作出。

磁盘工单的交接入口会带回任务书、派单、验收变更、待办与交班摘录。概览可跳回原件，项目规则按需展开。[用隔离工作区复现交接和版本对照](docs/workspace-lab.md)。

## 启动

需要 Node.js 22.5 或更高版本，无外部 npm 依赖。下载或克隆仓库，按需选择以下任一方式初始化 `~/.goalos/config.json`（均支持 `--dry-run` 先预览）：

```sh
# 方式一：按默认规范一键新建工作区、示例任务并探测本机引擎
node --experimental-sqlite bin/goalos-mcp.mjs init --dir ./GoalOS-Workspace

# 方式二：绑定你已有的工作文件夹（绝不新建示例目录，可自定义任务子目录名）
node --experimental-sqlite bin/goalos-mcp.mjs init --bind /path/to/your/workspace --task-dir 文档/任务记录

# 按当前 layout 规则快速新建一个任务目录
node --experimental-sqlite bin/goalos-mcp.mjs new-task 示例项目 新任务 --authorize
```

所有目录命名规则（`layout.taskDirs`、`layout.files`、`layout.ignoreDirs`）、跨盘挂载项目（`extraProjects`）、三层 Skill（`skills`）与自动学习策略（`autoLearn`）均在 `~/.goalos/config.json` 里按 JSON 配置，不写死路径。[配置示例](templates/goalos.config.example.json)

看板内置 **「经验」** 标签页，实时展示后台学习运行状态、待确认经验草案、已生效经验库与可视化配置开关（自动闭环学习、后台空闲增量扫盘、学习引擎切换与一键立即复盘）。自动学习在后台提炼草案。Owner 在聊天或看板确认采纳及生效范围后，经验才会用于后续工作。[主控技能](skills/goalos-controller/SKILL.md) · [执行技能](skills/goalos-executor/SKILL.md) · [核验技能](skills/goalos-verifier/SKILL.md) · [工作台技能](skills/goalos-workbench/SKILL.md)

[经验自动加载与离线回放](docs/lesson-replay.md)说明了按任务匹配、关闭注入、旧库升级及新旧版本对比。

在 MCP 客户端登记以下命令，把示例路径换成实际检出位置：

```json
{
  "mcpServers": {
    "goalos-mcp": {
      "command": "node",
      "args": ["--experimental-sqlite", "/absolute/path/to/goalos-mcp/bin/goalos-mcp.mjs", "--controller", "--focus", "--ui", "--port", "0"]
    }
  }
}
```

让主控用 `handoff` 查任务，再调用 `workbench_url`，传入返回的 `scope` 即可直接打开该单。网页和 MCP 在同一进程，共用同一套文件和运行状态。端口 0 由系统分配；多会话可用同一仓外配置，各自获得本机地址。MCP 消息走 stdout，监听地址写到 stderr。

只读检查可使用无参数的 MCP；独立预览用 `npm run ui -- --read-only`。使用其他配置时传 `--config <文件>` 或设置 `GOALOS_CONFIG`。

## 派单与验收

也可以只授权任务目录。主控从这张单实际派出的工位会出现在收件人列表，原单的追加留言会等在途工位结束后接续。新增或撤回任务授权会被正在运行的看板和监听器读取。

默认配置可以发现原件。要启用投递，在仓外配置的 `boardRoutes` 中授权具体任务和工位，并在 `engines` 中登记本机已安装的引擎。例如：

```json
{"taskDirectory":"example/docs/tasks/review","seat":"校对","engine":"codex"}
```

启用写入的磁盘工作台启动本机监听器。主控通过 `board_post` 写一条以 `@校对` 开头的单行派单。工位在同一个留言板签收和交稿。过程用 `record_progress` 署名记入原任务的过程文件。监听器启动时把原有消息作为基线，同任务同岗位的相同派单会去重；投递不明须核对原回执。引擎在当前操作系统用户权限下运行，路由是派单许可，需另按引擎能力设置沙箱。

任务书可列出 `交付项｜校对｜核对结果.md｜核验｜片头字幕核对`，当前计划用 `交付《核对结果.md》` 关联步骤。概览支持成员筛选，协作图的「同步看概览」可同时看消息与进度。

磁盘工位交件带文件时，主控用 `return_receipts` 指定 `submission_id` 可查当版 `artifact_status`。写入关联的通过决定前，程序重新核对文件 SHA-256。摘要相同仅证明文件内容一致，仍需实际验收。文件缺失、变更或无法核对会阻止通过，仍可收件、评论或退回。已通过的关联步骤在重新读取概览时复核，内容改变后显示待复验并移出完成数。请重交修改稿，原验收记录保留。

旧式 Markdown 仍可用署名的 `主控验收｜通过｜《核对结果.md》`。没有摘要的历史验收保留原步骤计数，概览提示当版未核对，交付前需打开原件复验。

旧式配置项目仍支持文件编辑、画廊、学习与清理工具；`npm run demo-ui` 在临时目录演示这一模式。项目发现、留言和交接的日常入口是磁盘工作区。[主控技能](skills/goalos-controller/SKILL.md) · [工作台技能](skills/goalos-workbench/SKILL.md)

## 本机工位交稿通知

本机 Codex 会话可通过公开的 `codex queue` 收到工位交稿通知。为控制器 MCP 启动环境启用 `GOALOS_CODEX_QUEUE=1`，由认领聊天的命令行环境提供真实的 `CODEX_THREAD_ID`，并确保原生 `codex` 可执行（必要时设置 `GOALOS_CODEX_QUEUE_COMMAND`）。`claim_controller` 将当次租约与会话绑定，派单先核对认领会话，交稿按工单的现任主控投递，单次派单可传 `notify_origin:false`。交稿会请求向现任主控会话排队并尝试恢复；队列确认只表示宿主接单，主控实读后再登记收件。要求聊天回传但尚未绑定时，派单会在启动前返回错误，投递结果不明时保留原件供核查。工位直接写旧式 Markdown 仍可在原板阅读。

在按白名单传环境变量的 Codex MCP 配置中，用 `env_vars` 允许 `CODEX_THREAD_ID` 和 `GOALOS_WORKER_RETURN_PROOF` 从启动进程传入。交互式 MCP 的启动环境可能来自父聊天；认领时在本聊天的 shell 执行返回的一次性 `attach-chat` 参数并回读，完成可核验绑定。工位证明由 GoalOS 按次生成。聊天正在作答时，排队通知可以在当前答复结束后才进入原聊天。

启用看板监听后，新产出的待审学习也沿用这条聊天回传。监听按任务查找当前绑定的主控，所以学习期间换班会把新草案送到继任聊天。没有有效绑定时，草案等待接班。队列是否接单无法确认时，先核对原聊天，避免重发。上线前的待审草案仍可在学习页审核。

## 可选 GitHub 回传通道

该功能默认关闭，不放置绑定文件时完全不启用。需要把外部审核或异步消息同步到本地任务时，只需准备一个自己的 GitHub 私有仓库作为信箱，完成本机 `gh auth login`，并在 `~/.goalos/config.json` 同目录放置 `github-messaging.json`（按精确哈希授权收件并回写不可变回执）或 `github-review.json`（按 Ed25519 签名索引只追加的审核增量日志）。

本机监听器仅负责轮询验签、入库并在 `handoff` 中呈现记录与回写回执，不会根据远端消息自动派单或执行外部命令；远端写入方（例如接了 GitHub 的外部 Agent、审核脚本或 CI）由使用者自行接入。[接入与协议说明](docs/github-messaging.md) · [消息绑定模板](templates/github-messaging.example.json) · [审核日志模板](templates/github-review.example.json)

## 验证

```sh
npm test
npm run demo-ui -- --smoke
```

[MIT 许可证](LICENSE)

文件型工单的可选工作区布局与迁移、回退方式见[工作区布局候选](docs/workspace-layout.md)。
