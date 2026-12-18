# 签名包与同一条交付版本链

工作台、工单接班、验收和版本读取均以 `delivery_versions` 最新登记核对工单根的 `CURRENT.md`。签名包和普通多文件交付共用 [同一个版本写入函数](../src/deliverables.mjs)。仅定稿到本机，不会发布网站、自动发送消息或替 Owner 确认送达。

## 选择入口

| 条件 | 处理 |
|---|---|
| 普通提交 | 保留 [#12 操作](integrated-handoff.md)。逐件验收后，现任主控通过 `delivery_update(action=publish)` 提交完整 ID 集合和 `expected_version`。 |
| 主机已对确切任务目录启用 `workspaceLayout: "v1"`，且工位交件进入下述包路径 | 既有 `board_post` 的显式整包验收会同步登记一个本地版本。仅签收使用 `return_action(action=receive)`。不确定是否获准定稿时保留待验。 |
| 旧工单存在手写 CURRENT、旧正式目录、待恢复的旧式目录移动 | 保护原件，不自动覆盖、迁移或认定为新登记。按旧记录查证并另行安排迁移。 |
| 试验暂停、历史、待判、没有对应批准 | 按原工单或 `source_read` 核实，不把文件名、出现时间、清单勾选或通知作为验收。 |

## 交稿与验收

1. 已授权的工位在原工单 `实验/进行中/<工件>--<版次>/` 或 `实验/待返修/<工件>--<版次>/` 内准备整套文件。工件和版次采用小写字母、数字及中划线。每版独立目录，保留已交版本的源文件。用相对路径引用附件。
2. 通过原工位的 `board_post(kind=submission)` 提交入口文件的 `artifact_path`。入口、整包清单 SHA-256 和当时交付版本一起绑定到原单的提交 ID。清单覆盖每个文件的相对路径、长度和 SHA-256。拒绝受保护名称、链接、嵌套历史与暂停材料。上限 4,096 个目录项，空目录不作为附件保存。
3. 主控用 `return_receipts(scope, submission_id)` 对照 `bundle.files`、`bundle.expected_version`、`artifact_status` 和实物，核实全包用途、授权和有效交付基线。只读到入口不够。审批基线已变时，按新基线重审并重新提交。
4. 获准定稿后，现任主控使用 `board_post` 传入原 scope、现任 controller_id、submission_id、`kind=review`、`review_outcome=accepted` 和审核正文。程序复核当前聊天、工单、等待与依赖、稿件摘要、整包清单和审阅记录。仅当全部通过才切换 CURRENT，同一裁决重试不新增版本。旧版仍可核对和按版本归档。
5. 通过 `delivery_read` 和 `handoff(view=full)` 确认同一版本及 `current` 状态。定稿快照位于 `deliveries/versions/<version>/`。旧式 `交付/正式/<工件>--<版次>` 可作为 `handoff(document=…)` 的只读别名，不会写出第二份目录。仅原生文件访问的旧消费者不能直接依赖这个别名。只要源文件、快照、批准或正式指针失配，停止按当前正式件使用。

## 中断与回退

- 在写审阅前，`workspace_bundle_reviews` 登记待恢复的提交 ID。该表负责验收进度，不选正式版本。换指针前会先持久化已核对的快照清单。
- 发现 `release_pending_recovery`，用 `delivery_read` 返回的 `recovery_submission_id` 回查原件。获准后重试同一验收，或对同一 ID 明确退回 `returned` 取消中断中的切换。程序仅在旧指针或精确匹配的中断指针仍在时恢复。陌生编辑会阻止自动覆盖。
- 已提交版的后续退回使原审核失效。此时交付需重新核实，通过新提交定稿。历史 `archive` 和 `restore` 保留原件并恢复到独立位置，均不自动设为当前版。
- 未提交成功的目录可能留在磁盘，供查证。未经登记的目录不能作为正式版本。目录处置另需核对使用方、保全唯一成果和取得授权。

旧式固定单文件回执仍须匹配原配置中的 `workspaceReceiptSha256`、原 scope、版次与文件摘要。业务目标和权限继续放在项目原入口或任务书，不手改自动生成的 CURRENT。
