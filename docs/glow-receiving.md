# 换一位接手者，先交代清楚什么

## 先找对象，再解释这轮话

在 `brief.alignment.project` 中，`unreviewed` 表示当前可见的判断没有核对这版项目用途。评阅会话或受派方看到 `not-visible` 时，只能说明这里不显示主笔的核对状态。判断有无均返回同一提示。请按手头原件独立复核，不要替主笔补签。

在本次工作里，接收者看完材料能做哪件事？例如“再印一批路标”可能是提议，真正的目标是让人凭票找到取件区。应先按票面信息走一遍。若同时出现几项工作，查各自的 `brief`。`threadWork` 仅指上个话题。不要因为讨论工具就把原来的委托移走。

`recall` 先找工作。`compose` 给出当前口述的分段、数字和原文位置，供模型结合上下文理解。程序不按“就”“你接着”一类词决定换人。`listen` 的记录、讨论、评阅和明确接手由模型指定。转述和试探不得改交接人。用户改一条就定位该项，保留其他有效约定。

- 最多提交 16,000 个 UTF-16 单元的非敏感文本。工作名检索使用整段文本，长文本的历史内容检索使用窗口，`retrieval.text=sampled` 时应另查相关原件。超出长度的宿主输入不会靠开头和结尾自动定位。
- `compose` 每页至多 120 段。用同一份原话、首份 `inputDigest` 和 `nextOffset` 作为下一次的 `offset`。摘要预算只约束 `evidence`，不裁剪原话分段。`window.complete` 仅指本页有没有包含全部段落。翻页后核对总数与连续编号。
- 对话若能提供同轮原文指纹，截取一半冒充整段会被拒。未提供或已过期时，`submitted` 只能说明提交了哪些片段。即使 `unchecked=0` 也不证明已读全原任务或语义正确。多个用户输入逐条核对。
- 查 `brief.goal` 及 `alignment`。`workspace` 来自本机手填，`host` 是该条证据所在的输入与宿主匹配，`submitted` 是仅核了提供的文字，`unlinked` 表示没找到对应的输入记录。`latest` 指最近一次核对，可能与目标来自不同轮次。
- 历史的 `at` 是当时有效，`known` 是当时可知。不要把后来知道的修订塞回旧时点。旧的未关联摘要在 `priorGoals` 只留指针，可用 `open_record` 看原件。旧判断基于这种目标时要重核。暂停与禁止要等有依据的明确修改。时间线、个人原稿和已登记版本不因降为参考而删除。

## 为一个项目留下用途

在项目根目录 `README.md` 开头用下列标记包住一行短文，最多 180 个 UTF-16 单元。标记和正文都要在第一页，重复标记、控制字符、不可安全读取的文件和同名歧义不会生效。建议使用短、稳定、可观察的结果，手段和当期数据另放。

```md
<!-- glow-purpose:v1 -->
第一次到场的人能凭自己收到的取件单找到取件区。
<!-- /glow-purpose -->
```

新建当日工作时传父项目。若旧客户端只传 `project`，只在唯一同名项目中匹配。`brief.projectPurpose` 返回引用、路径、版本和匹配方式。缺失时查项目原件和本轮话，不自行补成用户要求。项目文字没有授权效力。历史回放不会加载今天的项目用途。

重要取舍使用 [判断及核验](glow-judgment.md)。项目启用用途时，`weigh_step` 的 `propose` 同时传 `purposeReview`。`revision` 沿用原件版本，`scope` 取 `serves`、`subtask` 或 `different`。`miss` 写机械做完仍可能没解决的麻烦，`test` 写能判断它的实测。用途或依据发生变化后重新核对，旧的选项不再直接展示为当前做法。无关段落改字不影响判断。已有但未核目的的旧判断标为 `not-recorded`，先按 `check-scope` 重核，原判断可用 `open_record` 查看。启用现有执行前检查时，只有已确认的用途替换才可能提示一次。新设用途或文件暂不可读时由简报提醒。

## 提醒如何送到

有取舍时给 `recall` 或 `compose` 传实际 `stage`。普通小事用 `routine`。先看 `stepCheck` 与 `stepDelivery`，然后选正文。漏传、边界过短、切过连接或只拿到正文时，在已确认工作后调用 `read_step`。下例展示同一个 MCP 客户端内部的调用顺序。`call` 表示客户端现有的工具调用函数。

```js
const packet = await call('read_step', {work, stage: 'verify', bytes: 768})
if (packet.stepCheck && packet.stepDelivery?.state === 'pending') {
  // 先将完整提示交给接手方。只在它确实返回完整文字时传 received。
  const seen = await presentAndReadBack(packet.stepCheck)
  if (seen === packet.stepCheck) {
    const {id, stage} = packet.stepDelivery
    const b = await call('brief', {work, received: {id, stage, stepCheck: seen}})
    console.log(b.stepDelivery.state, b.alignment)
  }
}
```

`bytes` 限制短结果本身的 UTF-8 字节数，范围 48 至 4096，不含 JSON-RPC 包装和宿主输出。过小会得到 `incomplete`，须留够空间重新取。即使完整数据到过服务器，外层如果什么都不显示，服务也不能证明人或模型看过。不要自动代签。`brief.delivery` 保留给用户约定的交付对象和数量。

| 看到的状态 | 下一步 |
| --- | --- |
| `select` 或 `separate` | 核对候选，分别读相关工作。 |
| `review` 或 `inspect` | 只核原件。未接手，不替现任确认。 |
| `pending` | 仍可重取。未回执的同一提示会在简报中再出现。 |
| `received` | 同一连接在条件不变时停止重复。仍可主动补取。 |
| `stale`、版本变化或回执冲突 | 重连当版，核对工作及当前材料后重新读取。 |

回执只放连接内存，至多 128 份，20 分钟失效。工作、轮次、交接、阶段、记录、项目用途或判断变化后不能沿用。宿主没提供轮次号时，只能核对已有的连接和工作信息。新连接重新提示。`call` 命令每次是新进程，可以查阅，不能跨进程提交上一次的回执。

**收到提示、留下判断、核实结果是三件事。** `brief.review` 给出当前判断状态和证据编号。`judgment` 提供假设、备选、检查和改判。`proof` 回到观察原件。记录存在只说明当时有过这一项观察，实际能否使用仍要从交件和收件方验。模型有可能判断错误或忽略提醒，系统不会据此发信、付款或发布。

## 原件定位与限制回查

1. 用当前工作和关键词调用 recall，核对 stepCheck。候选重名先辨归属。没有 sources 时，用指定工作的 search 核实 sourceScan。它只查本工作、所属项目和工作区的若干入口，每次最多六份，单份最多 512 KiB。checked 列出查过的候选，unread 标明未查、文件已移走、超限或无法读取。没有扫描结果时不能断言原文不存在。历史查询不读取现有文档。
2. sources 为候选，每份文件给一个入口，最多三份。同文多处命中时，passages 为相关段数，also 列其他位置。向 open_document 传入 work、document、sha256 和 locate（原查询），按 nextOffset 分页查看全部候选位置。目录不返回正文。移除 locate，按候选的 offset、limit 查原文。path 为工作区相对路径。仅将条目中的 work、document、sha256、offset、limit 传给 open_document。若需精确查字面原文，给 find 和起点 offset，检查 found 和已查区间 searched。位置按 UTF-16 计数，区间含起点、不含终点。行号从 1 开始。
3. 片段覆盖 [offset,end)，行号为 line 至 lastLine。missingBefore 或 missingAfter 说明一行尚未读全，按 previousOffset 向前补读或继续读下一页，先核前后条件。续页移除 find，保留原哈希，使用 nextOffset。只有从零连续读至 total 且版本未变才拿到了整份文件。complete 仅表示单次返回全文。版本改变后重查位置，不能拼接两版。
4. partial 时打开 brief，沿 nextFocusOffset、nextCarryOffset、nextReviewOffset 补查，参数依次为 focusOffset、carryOffset、reviewOffset。工作和时点须一致，expected 改变时从首页再核。pointer 用 open_record 读完整限制。待复核仍受原限制。若 copies 大于 1，表示此次候选内有同依据、同内容的重复派生记录。按 changedBasis 核新版，逐条记录可从 timeline 查回。
5. 阶段回执只在同一 MCP 连接、同一会话和当轮有效。完整读到 read_step 后，可把 stepDelivery.id、stepDelivery.stage、stepCheck 作为 brief.received 的三个字段回传。单次 call 进程只用来查阅，不跨进程签收。签收不授予执行权限。
