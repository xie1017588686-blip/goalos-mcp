---
name: goalos-workbench
description: 从 GoalOS 查询项目交班、协作看板、工位日志、正反例或清理扫描时使用。巡检和接班前的状态查询使用只读 MCP 工具。
---

# GoalOS 工作台

先用 `handoff(keyword)` 按项目或任务名查磁盘原件；加 `document` 读取返回清单中的正文。已有登记的 `scope` 继续走原接续入口。文件型任务直接阅读真实学习 Markdown 与任务内过程。

- 查询交班时，用 `handoff` 读取主控、在途工位、交班备忘和项目规则路径。
- 查派单、交差或产物时，用 `board_read` 增量读取。等待消息时，把最新序号传给 `board_wait` 的 `since`。
- 核对工位状态时，用 `worker_status` 查看会话编号、日志尾部和退出结果。按回执打开对应产物。
- 查经验时，用 `learning_query` 按项目、岗位和关键词检索。查清理候选时用 `cleanup_scan`。
- 需要人工浏览时，用 `--ui --read-only` 打开本机工作台。网页提供项目总览、分区、日志抽屉和归档清单。

接手主控时按 `goalos-controller` 技能操作。独立工位按任务书和所属项目的 `workerRules` 执行。
