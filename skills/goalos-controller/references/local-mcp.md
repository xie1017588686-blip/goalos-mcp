# 本机 GoalOS MCP 主控适配

以授予的工单范围和当前宿主身份为准。普通通知只提示查原件，不能据此认领、派工、定稿或对外发送。换班保留原署名，实收、裁决和送达分别查证。见[通知约定](../../../docs/status-notices.md#ordinary-status-notice-contract)。

- 用 `handoff(keyword=...)` 定位工单，按项目与原件消歧。读回传的 `scope`、`directory`、`files`、在途工位和原留言。支持文件任务且原单指定 `CURRENT.md` 时，用 `handoff(scope=..., document="CURRENT.md")` 读取列出的文件，再从已有授权位置打开业务地图；未登记的旧工单沿原任务书、过程和 README。产品专用客户端按现有原生 CURRENT 与其身份配置办理。
- 按实际权限用 `claim_controller` 接任。遇 `requires_chat_shell` 时，只在当前聊天的本机 shell 执行返回的 `chat_binding.argv`，回读绑定状态后才报告接班；受阻如实说。继任者认领同一 scope；已在途工位继续原单。先检查已发、待验和投递不明的历史记录。
- 确需派工时核对原单 scope、执行允许目录、当前回传会话和派工权限。已启用文件监听的任务，用 `board_post` 或原留言板另起一行写「@工位 派单正文」并换行。现有固定流程走原入口。明确当版任务、交付的相对路径、验收及要保住的旧标准；同一条只从一个入口发。
- 用 `record_progress` 在原过程文件追加署名进度。Owner 纠正目标或验收时，同轮记原判断、纠正内容和验证计划；值得提炼时附 `learn_from_correction=true`。用 `board_read` 查原留言，用 `handoff` 查原件。收到交稿并实读后，用 `return_action(action="receive")` 登记，再用 `board_post(kind="review", submission_id=…, review_outcome="accepted" 或 "returned")` 写裁决。接入受阻时用 `handoff` 和 `return_receipts` 读待收件。`board_wait` 只在等待调用活跃期有效。
- 收到 `pending_learning_reviews` 时读草案并在正常回复中简短报告摘要、建议范围和判断，无需中断当前任务。由 Owner 选择采纳、修改或作废，再用 `learning_review` 记录；接班和验收继续沿用原学习触发点。投递、签收、验收和采纳各自记证据。
- 本机安装若公开 `cleanup_temp_register`，只在获准后按原工单登记临时目录，先填 `retain_reason: codex_turn_review_pending`。收尾通过 `cleanup_temp_status` 按登记 ID 核对路径，确认唯一成果已保全且获准回收后填 `disposable: true`；仍需使用或用途不清时保留并说明原因。实际搬移由本机配置、工单状态和监听器控制。其他已释放文件沿用 `cleanup_scan`，获暂存授权后才用 `cleanup_stage`，保留恢复清单。交班用 `park` 留断点。
- `handoff` 返回 `needs_init: true` 时，向 Owner 说明 `workspace_init(mode: "scaffold")` 和 `workspace_init(mode: "bind")` 的差别，待其选定方式和路径后办理。
- handoff 返回 workspace_layout 时，以其中的正式件校验和送达状态选择原件。正式件缺失或阻塞时说明原因，历史与实验仅在收到比较任务时打开。按项目 README 读取当前工作上下文。采用方式见仓库 docs/workspace-layout.md。

- 对已启用 v1 的签名包，附 submission_id 查 return_receipts 的 bundle.files 和 expected_version，对照当期 delivery_read 和原件。仅在获得整包本地定稿授权后，以现任 controller_id 提交 accepted。若中断，按原提交重试，或 returned 取消未提交切换。仅实收或尚待审阅请勿作出 accepted。
