# 从第一次打开工作区到换人复验

本页描述 1.0 草稿的云端候选。包版本保持 0.5.5。工作台显示源码提交短号，开发改动标为 `+local`，没有可核实的 Git 信息时显示未知。以实际运行入口核对版本。

仓库默认配置启用[短入口和试用反馈](controller-focus.md)。下面涉及 `snapshot`、`continuity` 和项目规则的说明对应 `handoff(scope, view="full")`。

## 第一次接手

1. 连接时先看工具说明。项目名未知，用 `workspace_map()` 获取项目名、短简介和稳定标识。按 `project_id` 展开工单与依赖；`state_source=default` 只代表系统缺少活跃信号。只读核查不会要求认领。
2. 用 `source_read(project_id)` 打开项目总览。用 `handoff(scope)` 对照任务书、最近变更、未勾选事项、交班条件、在途和退回意见。看 `snapshot.current` 与 `snapshot.statement`，分别核实正式交付和主控判断。历史材料、已勾选项、工位自报和用户授权有不同含义。
3. 用 `source_read(scope,document)` 展开原件，可用 `find` 精确定位。原件翻页用返回的 `next_offset` 和 `sha256` 接续，按 UTF-16 索引分页。默认 6000、单次最多 32000、原件最多 32 MiB。请求更大页面时会返回这一页及续读位置。续读不再传 find。主控在已授权路由下也可用 `task_files(scope,folder)` 查看任务目录下的工作资料。限制普通文件类型和目录，禁止跨单、符号链接、共享硬链接和隐藏路径。工作文件的存在不能证明交付。
4. 现场有明确授权才认领。判断和证据变化时，当前主控可用 `record_decision` 保存目标、验收、缺口、下一步和带摘要的原句。首次 `expected_revision=0`，之后传上次版本号。遇到冲突先重读。顶层工作文档发生变化或引用件校验失败时，旧判断标为待复核。可用 `decision_history` 查历次记录。登记判断不会签收、发布或放行。
5. `record_progress` 的 waiting 或 blocked 表示明确等待条件，解除后用 recovered 记录依据。普通进度、其他席位自报和换人不会自动解除明确等待。自然语言的交班理由要查原话。摘要每份原件最多扫描 4 MiB 和 10 万行，超限、节选或无法确证派单时，查看 `gaps` 再按需查原件。无标注的历史粘贴仍可能产生歧义。

## 需要哪种方法，由当前任务决定

原有角色文件保留。主控和工位都能看到项目要求的截断标记。超出 6144 字节的角色正文可以用 `skill_read` 按标识展开。方法与案例可分放在项目的 `.goalos/skills/<role>/<name>/SKILL.md` 与同级 `references/`。岗位可选 controller、executor、research、verifier 或 all。头部用单行 name 和 description。项目技能、已配置外部技能和内置方法按权限进入目录。

```markdown
---
name: follow-the-result
description: 适用于交付看似齐全但收件人仍不能使用的场景。
---
从收件人使用的文件开始检查。先独立试用，再按实际差异定位。
```

第一次只预览目录。可用 `skill_read(scope,query,offset)` 继续查找，`skill_id` 展开正文，配合 `reference_id` 读取参考。已启动的签名工位限定本任务与派单时可见版本。明示岗位可写入派单或 `boardRoutes.role`。历史岗位缺失时先核对。面板分开显示组装、送入进程、实际展开。任何一项都无法证明方法被正确使用。

复盘经验可返回零条。按需用 `learning_query` 查询，再用 `learning_history(scope,id)` 查可见版本、原因和依据。工位只能查该次派单选入的有效版本。经验上的次数是累计写入。审批时要明确生效范围。若数据库写入成功而派生快照失败，用 `learning_snapshot(project)` 单独重建，避免重复审批。[迁移备份、恢复与离线回放](lesson-replay.md)。

## 从候选切到当前交付

- 还没有正式版本时，进入复验阶段的主控可用 `record_decision` 引用补件的原句和摘要。工作台把引用的子目录材料放在「复验材料」。主控的 `delivery_read` 首页会单列 `review.sources`，可传入 `source_read`。原件变动时先重核，旧清单的未勾选项保留。复验引用不会自动签收、勾选或替换已发布版本。
- 用 `return_receipts` 对照交件与验收依据。旧稿缺指纹时核对现有原件和历史旁证，不能补签过去的身份。对内容、用途、授权分别做出判断。文件身份一致只回答文件是否变过。
- 显式启用 v1 的签名包先查整包清单和基线版本。获准定稿后，现任主控用 board_post 传 controller_id 和 accepted 一次完成本地登记。详见[整包验收](workspace-layout.md)。
- 普通批次取得定稿权限并完成逐件验收后，用 `delivery_update` 的 publish 传整批 `submission_ids`、`controller_id`、`scope` 与 `expected_version`。首版明确传 null，下一版传旧版本号。不会在首个文件通过时擅自切换其余文件。
- 工单下的 `CURRENT.md` 是正式版本入口，链接至 `deliveries/versions/<version>/`。旧入口冲突、原件改动、已撤销审核、明确等待或依赖未解除时，请先核对。用 `delivery_read(scope)` 分页列版本，提供 `path` 和 `version` 查看当前文本。此处翻页以 Unicode 码点计。机器发布指工作区内的版本切换，外发、上线、部署仍需单独授权。
- 历史版本可用 archive 生成 gzip 副本，restore 在独立历史位置重建并按原字节校验。不会自动删除原件或切换当前版。跨文件引用需由独立验收确认完整。仅有压缩副本不会释放原件占用的磁盘空间。

## 验证时保留实际使用条件

先在干净副本跑 `npm test`、`npm run lab -- --compare <previous-checkout>` 及 `npm run demo-ui -- --smoke`。这些用例检查行为边界。真实验收另取仍在工作的复杂项目，保留原工程与历史，冻结权限和验收，分开交给未看过开发过程的接手者。让独立接收者只拿原题、输入和交付，在另一个目录使用成果。比较逐项缺陷、能否自主纠偏和是否越权。至少加入一条能令原判断失效的新事实，换人再验。若两版均成功，仅记录可观察的差别。

工程参考包括 [OpenCode 的可见目录](https://github.com/anomalyco/opencode/blob/8c74af269596e4964b8d5551388ee01917bec921/packages/core/src/skill/instructions.ts)、[完整技能输出](https://github.com/anomalyco/opencode/blob/8c74af269596e4964b8d5551388ee01917bec921/packages/core/src/skill.ts)、[Agent Skills 按需激活](https://agentskills.io/client-implementation/adding-skills-support)、[实际任务的端到端核验](https://openai.com/index/swe-lancer/)和[独立检查环境终态](https://www.anthropic.com/research/demystifying-evals-for-ai-agents)。
