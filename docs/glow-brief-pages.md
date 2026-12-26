# 交接长项目

小单仍能直接用 `work_brief` 的 `scope` 和 `previous`。如果出现漏项、旧版指针、单条过长，或不能预估总量，先查当前 `brief`，改走 `page`。这条路径重新核对整个工作，不沿用旧回执的排除项或中性核准。

## 有旧疑点时先清点

现任用同一份 work、role（executor）、expected、generation、phase 和 `page:{action:"inventory"}` 清点，后续只替换 page 为返回的 nextPage。直到 complete 为 true 再按 seen、pending 和逐页编号核对。清单只列原件位置和问题，不签发可派任务。已核完的旧要求不会重复进日常清单。存在未核时保持暂停和权限边界，按来源用 review_input 或 open_record 核对，不能把临时试用当正式验收。遇到换版或游标过期从首页重新开始。开批和清点是两项独立操作。

执行者全选时还会收到已记录的阶段观察、待核问题和能力摘要，单列为助手的理解。相同短句确认不同方案时，核对新引用和主题，旧决定变更用 target。完整页校验不证明接收者已经处理了问题。

## 现任怎样收齐内容

已有本机调用入口时，把只调 `work_brief` 的函数交给本地封装。下面的 `call` 沿用当前宿主的真实会话，`brief` 来自该工作的当版简报。

```js
import {collectBriefPages} from './src/glow/brief-pages.mjs'

const {generation,phase}=brief.handoff
const base={work:brief.work.id,role:'executor',expected:brief.expected,generation,phase}
const read=args=>call('work_brief',args)
const result=await collectBriefPages(read,base,{all:true})
if(result.status==='ready'){
  const packet=result.packet
  // 由现任对照原件检查 packet 的范围、原文、例外、权限与接收人。
}
```

`all:true` 仅用于执行者需要核对该工作全部现行目的、限制及临时要求的情况。它不会从对话里推测哪些条目无关。需排除其他对象时，省略 `all`，改传 `select(ids)` 函数。现任按页核过原件后返回 `{outside:[本页确实无关的编号]}`。未排除的有效项均收进来。问题项无法利用 `outside` 跳过。

独审用 `role:'challenger'`，逐批返回 `{outside,neutral}`。只有现任核准整段原话可作为中性材料，才将该编号放入本批 `neutral`。请求、驳回、与举例或偏好交叠的摘要不放行。无法保证中性或上下文隔离时不要派发。独审只看通过核验的 `packet` 和核准的脱敏原料。勿给分支原会话、回执、原始页、控制信息、助手建议或带答案的提示。

可选 `append` 是一组补充批次，逐批提交。例如 `append:[{materials:rawIds},{advice:adviceIds,counter:counterIds}]`。每批每组不超过 24 项，合计不超过 32 项，可继续加批。执行者还可用 `scope` 补充参考或仍有依据的计划。独审只能加逐项核准的 `{materials,neutral}`。原料分组只给编号，仍需另核原件及脱敏范围。附加记录不能重选、改组或夹带已排除的事项。

**收齐只证明页序和内容一致。** 封装既不宣称现任读懂或采纳了原话，也不派工、授权、外发、登记独审结果。独审需要的语义核准始终由现任单独做。普通本机封装会在调用方内存里组装完整结果。对超大结果可按以下协议逐页暂存，本机校验通过前不对外提供任何一页。

## 手动分批与中断恢复

每次传相同的 `work`、`role`、`expected`、`generation`、`phase`。从 `page:{action:'start'}` 开始。除首次启动与 `resume` 外，都在 `page.token` 传上一步的原值。不要提供页号或偏移。

| 返回状态 | 现任下一步 |
| --- | --- |
| `select` | 按 `ids` 核本批原件。传 `page:{action:'select',token}`，顶层可带 `outside`，独审须带 `neutral`。执行者明确开批 `all:true` 可省此步。 |
| `partial` | 在本地按 `part.run` 及 `part.index` 保存整个 `part`。传 `page:{action:'next',token,received:briefPartDigest(part)}`。最后一页也要核收。 |
| `options` | 所有当前候选都已处理。可传 `page:{action:'append',token}` 并在顶层带一批补充编号，或 `page:{action:'finish',token}` 取清单。 |
| `ready` | 原始接口仅返回 `receipt`。用同一模块的 `assembleBriefPages(receipt,parts)` 核页并还原 `packet`。须使用当次服务返回的原始清单，摘要不提供身份认证。 |
| `pointer` | 提高本次预算至 `required`，原样重试这一步，不前移游标。正文按预算自动拆分。 |
| `blocked` | 查 `control.reason` 及原件。不能把已收部分当作完整结果。 |

页摘要用 `run,index,chunk,end` 顺序的 JSON 对象按 UTF-8 计算 SHA-256。只有 `part.end` 才标记一个分组的 JSON 已齐，不能据此判断候选已经读完。每条工作每个角色只有一个当前批次。重启后 `page:{action:'resume'}` 可重取当前步骤。先前的页若已丢失，重新开批。重新启动同一工作同一角色会替代先前批次。发现版本、输入回执、阶段、负责人或生效时间已变，重查简报再开批，不能混用旧页。

## 遇到原件待核

- `coverage` 用 `review_input` 带 `work` 和 `control.check` 查看原回执。漏项不止一条时，用 `review_input({work})` 按 `revision`、`nextOffset` 查列表。已对回原宿主单条非敏感原文的背景才可按编号补核。独立新要求须另核原话和用途。仅有提交片段或找不到原件时保留待核。无关联的闲谈不影响本批。
- `basis`、`unlinked`、`original`、`source`、`fragment` 等沿 `control.id` 用 `open_record` 查原记录和后续改动。缺来源、争议或不完整原话不能靠加大预算解决。遇到 `outside` 先撤去排除再查相应条目。
- `purpose` 表示没有可交付的现行目的。单独的临时请求、举例或建议不能代替目的。经证据归纳的临时项可查 `milestone` 的 `requests` 或 `history`，不能当成现行委托。核实确需重开后用正式重开入口。
- 新入口只写本机分页进度、编号关联和摘要，不另存正文。单次事务结束即释放锁。成功完成会清理逐项索引，保留完成清单。每次都按当版服务核现任身份，游标本身不授权。

## 设计依据与验收

参考 [Kubernetes 集合分页](https://kubernetes.io/docs/reference/using-api/api-concepts/#retrieving-large-results-sets-in-chunks) 的同版本读取、[AIP-158](https://google.aip.dev/158) 的明确终止条件和 [SQLite WAL](https://sqlite.org/wal.html) 的短读事务原则。本地独立实现采用事件序号、时间边界与现任校验，不跨轮保持 SQLite 事务。

在隔离工作树执行 `node --test --test-concurrency=1 test/glow-brief-pages.test.mjs test/glow-work-brief.test.mjs`。验收包含历史多轮、独审、单条长文、漏页与篡改、实际本地 MCP 扩展、服务重开及未核回执。这些测试使用合成工作，不涉及在用资料、真实外发或独审工位。
