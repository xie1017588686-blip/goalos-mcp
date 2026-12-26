# 把做完的一段交给下一个人

一个项目可能持续几个月。每当一项试用已有结果、要改路线、准备换人或要把候选版交给别人用，就收束这一项。保留当时看到的事实、适用条件、例外和未解问题。普通问答不需要建表填表，软件也不会另开模型或定期扫描磁盘。

## 从一句“接着做”开始

1. 用 `recall` 定位，遇到多个候选先核对用途和原件。看到 `resume` 或需要继续原有工作时读当版 `brief`。将本次要求与 `goalFocus`、未解决的问题、暂停和原来的交付一起看。仅当前会话口头提到的例子不入能力基线。
2. `milestones.latest` 是上一段的实际结果，`open` 是仍未回答的数量。`milestone` 的 `action:"list"` 可选 `view:"open"`、`"recent"`、`"history"`、`"pending"`、`"requests"` 或 `"materials"`。默认每个主题只显示最近一段。翻页沿用该页的 `expected` 和 `nextOffset`。按 `action:"inspect",id` 查一段，按 `open_record` 追证据。查旧案要留意 `superseded`、`state` 和时间。
3. 如果用户明确同意上一段的方案，模型先确认是哪个方案，再把那段的事件编号放到这次 `listen` 对应要点的 `refs`。若同一主题改了方案，核对后把旧决定编号填到 `target`。原话和模型对方案的理解分别呈现。两个同样的“好”可能指向不同版本。没有明确同意就不要自动交接或推断授权。
4. `work_brief` 在长项目上用[分批交接](glow-brief-pages.md)。执行者全选时会得到专门标出的上一段观察和未解事项。独审者只收到核准的中性材料。没有选对工作、版本改变或遇到历史缺件时，先核对原因再决定。历史引用不能替代当前委托。

## 在一个小节点留下什么

先取得同一工作的 `evidence` 或 `done`。用 `source` 记录原件位置，正文应能核实实测。只在有关联的实质进展处调用 `milestone`。以下例子假设已有 `call(name,args)`、工作编号 `work` 和有来源的记录编号 `proof`，其中正文原句为“单持纸单的顾客需要店员代取”。

```js
const b = await call('brief', {work})
const stage = await call('milestone', {
  work, action:'finish', expected:b.expected,
  generation:b.handoff.generation, phase:b.handoff.phase,
  topic:'晚班交接', proof, quote:'单持纸单的顾客需要店员代取',
  summary:'双人排队试用通过，纸单开柜还需要店员帮助。',
  lesson:'旁人代取也能完成交货。核自助取货时要看谁开了柜门。',
  applies:'本店晚班，两人同时到店', exception:'更多顾客同时排队尚未试过',
  questions:[{question:'还袋时能立即看到退款吗？',trigger:'晚班首笔还袋'}],
  next:'换一个不认识柜门的人走一遍，核首笔退款回执。'
})
```

- 处理临时要求时，`resolve:[{id,quote}]` 引用已完成的请求和本次实测中的短句。只允许同工作、证据发生前登记、已核齐且未置顶的有效临时请求。决定、暂停、纠正、长期目标和其他工作不能靠小结解除。重新提出的事项、失效证据和新异议要继续核查。
- 后一段收到新证据后，在 `answers` 逐项写 `{id,quote,verdict,reason}`。`id` 用返回的提问编号，`quote` 取自后来实测正文。`keep`、`revise`、`reject` 都需要理由。`unresolved` 继续保留问题。原件更正、失效或处理节点重开时，观察会重新进入待核。新问题和答案可在不同阶段交付。
- 同一主题新进展，带上上一段编号 `previous`。已封存的结论保持可查。指定 `action:"reopen",id,reason`，再带当前工作、代次、阶段和序号即可重开该段。只想更正其中一个独立事实时，先改它自己的证据，别合并原本互相独立的结论。
- `materials` 接受 `{item,keep,reason}`。保留仍要用的 `needed`，可重建的标 `recoverable`，来源不清标 `unsure`。使用一致的相对路径或标识。出现其他使用者、未解依赖或证据有变就保留复查。`review` 只是复核候选，工具没有文件删除功能。清理时先另查真实路径、链接、在用进程、唯一证据和回退依赖。
- 小结用于接续当前工作。想推广为跨项目方法，先找原有经验，按条件补充反例，再经独立实测和已有的学习流程决定是否采用。营业时间这类门店事实留在项目内。用户主动修正的原话和当时的事实仍在各自原件里。

## 换版和交付

用[能力记录](glow-capabilities.md)分别核新增、原来可用、仍未验证和本次退步的项目。临时对照选择 `experiment`，不能顶替在用版。整版交付在 `remember` 的 `done`、`audience:"result"` 中带 `capabilityVersion`。会在写入时核对登记范围，保存版本及验收回执。缺少实测或证明失效时不签整版，普通单项交件仍能正常保存。回看交件时检查 `acceptance.current` 以及原始证据。实测陈述是否符合现实仍需人或模型查原件。程序不判断语义真伪。

在现有工作台的项目页打开“查看接续摘要”，可读上一段的实测、条件、例外、下一步和最早还未答的问题。能力提示优先展示最多三项，点有依据的条目可回到原证据。能力和问题的完整清单由本机接口按页提供。

## 设计参考与边界

- [Anthropic 的能力与回归评估](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents) 将新能力和旧能力保持分开衡量。两类任务都要有完成条件。
- [SQLite 查询计划](https://www.sqlite.org/queryplanner.html) 支持从更小的索引集合核对事件。这里查询未结问题时只展开仍需核查的阶段，普通摘要不驻留整套历史缓存。
- [长会话记忆案例](https://www.anthropic.com/research/managed-agents) 区分事件留存和当前可见的上下文。这里依旧只保留用户选定的资料和必要短引。未核的旧输入参考[口述核对](glow-long-intake.md)，不能追认成已完整收到。
