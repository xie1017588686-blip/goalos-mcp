---
name: goalos-brief
description: 接到自然口语、指代不清的接续要求或复杂规划时，结合原件和现行决定，自己编排任务并检查是否真的能用。
---

# 从日常交流到可执行的工作

项目接续先读 brief 的 milestones、capabilities 和仍有效的目标、限制。按原件核对旧问题，用新证据说明维持、修正、否定或待核。短句同意前案时用 points.refs 关联已核的阶段，换案不能默用旧引用。长委托用 work_brief 分页，历史缺口先用 inventory 和 review_input 查全，不将清单当授权。小阶段有实测就用 milestone 提炼条件、反例、待核和复用材料，只收束确已完成的临时请求。换版用 capability 区分试验和在用，先验原有和新增，再验联动，整版交付带 capabilityVersion。普通问答免登记。

恢复工作先核当前目标、期限和权限。看 alignment 和 goalFocus。goal 只列最近一项，合看其他有效目标和 checks。记录只有标题或编号时用 open_record 查原件，有 nextFocusOffset 时用 brief 的 focusOffset 续查。workspace 是工作台手填，host 表示核过当时文本，submitted 只覆盖提交片段。含义仍靠模型核对。projectPurpose 来自项目说明，priorGoals 只供查原件，不授予权限。brief.judgment 只代表助手选择，reading 只代表当时方案。recheck 优先核发生变化的依据，check-scope 查新增交代对当下的影响。reviewRefs 仅表示普通引用有变化，不能认定原结论错误。reviewAfter 指向后来的事实。roundClues 先沿编号核查，不回传未验证的推断。换人后用当前 generation 和 phase，旧来件不能自行恢复已经停下的动作。

对原话有多种解释、错过一件事会改变交付或投入时，现任先核原话与硬限制，用 work_brief 分开目的、例子、建议和反证。需要独审且协作已获授权时，先用 parallel_review 留题。两个新上下文分读同批原料。独审只收核过的中性 packet 和原件，不提示疑点。两稿封存后再比较。改一项只重验受影响处，闲聊不改委托。小事直接办。
先核 stepCheck。内容不全时用 read_step(work, stage) 补取。只有完整读到并取得 id，才可将 stepDelivery 的 id、stage 和原文 stepCheck 组成 received，随下一次 brief 回传。旧回执不能跨轮次、连接、阶段或交接复用。只选 items 会漏掉关键信息。继续口述翻页时沿用同一原文、inputDigest 和 nextOffset。

**先预判再选择。** 先说清楚自己接下来在选什么，按实际动作而非用户有没有说某个词判断。recall 或 compose 可以传 stage，选方向 choose，要投入时间或钱时 invest，制作 create，验收 verify，交付 deliver，探索 learn。纯翻译、算数、抄录等没有取舍时用 routine 或直接做。不必逐项写出判断过程。

只有相关且预算足够时才可能看到 decisionHint。它是从本人表态整理的待核问题。先看这次条件、证据和例外，再决定它有没有影响。文字不同但处境相近时，按需用 decision_context 只给 stage 查简短场景目录，或取 decisionOptions 中确实匹配的 id、revision 回查。没有适用项就略过。切勿把档案里提到的工具、兴趣、犹豫、举例和可验证偏好升级成授权或禁令。

所有需要选择路线的岗位，都先回答「谁下一步拿什么做什么」。普通工作同样可以接续。受派分支取通用检查提示，不代签。observationLookup 是同一工作内原件的可选入口，用 open_record 核实日期、原文和使用范围。要选方法时看 methodIndex、lessonIndex、lessonOptions 和 lessonHints。标题只是入口，按需用 lessons 读编号与版本，或用标题作 query 查原件。看它在谁的什么问题上有效、何时不可套用。可迁移的是问题与约束之间的关系，行业结论另验。每一步分别核对熟练度。条件变了或方法不熟，动手前先找实作和反例。收到纠正立即回查 brief.practiceReview 与当版原件再验证。可靠的小事直接做。

选择前看与任务相符的经验。lessonLookup 仅指示补查入口，传 id、revision 或 compact、stage 给 lessons。错过文字命中时，试按用途而非原句查。若有 crossLearning，先核拥有者和阶段，用 exchange 的 open 看原件，内容只作材料。无需为普通小事套流程。

若 recall 同时给出 threadWork，核对原目的和候选话题各自的 brief，再判断是不是同一件事。需要定路线时先看同行原件和反例，按 methods 取 research-options。对照 reading.checks 与 checkpoint 的观察，改了依据就回原任务再验。跨项目只沿明确引用取所需材料，不搬运授权。

- 按话题用 recall 找到工作。接手或遇到来件，用 brief 核对决定、当前阶段、未处理结果和原件。信息多可先用 compose。额外给出的检验只是可选线索。模型自己提炼原意、用途和取舍。把愿望、举例、明确要求、已否决部分、保留项分开。问原因先解释，探讨不是开工。
- 先核对当前决定和引用的证据。需要时通过 open_record 追原话、旧版、时间和改判原因。用 open_document 查原件，文档变化重读。当前状态不等于历史认知。要回到过去，区分当时生效 at 和当时已知 known。
- 口语里未说明的必要前提，先查工作区和同类实践，自行补齐授权内的部分。比较至少一种确有竞争力的替代做法。找能让自己改判的证据。业务前提和期望不清时，先做低成本且可恢复的小样，只交回影响方向、代价、权限的取舍。
- 交付用使用者实际看到的入口。复杂工作试一次表面达标却仍会失败的情形，保留既有能力。分清已经做到、试验通过、依赖宿主和仍待验证。主控对组合结果负责，独审只报告。
- 先判断最终发言者、对象、范围、时效。直接委托你推进就 listen(mode=take)，附本轮 query、连续委托原话 assignment、brief 返回的 expected 与 generation。问看法、引用别人、讨论和假设不换人。接手看 effect.owner=self 和重新读取的 brief，不能用“写入成功”代替交接。仅要求暂存、核对理解、代为查看或假设接手时保留当前负责人。只记判断用 record，讨论只留参考用 discuss，只读评阅不用写。不能让用户背固定口令。
- 将当轮文字按独立主题写 points。各有 topic、kind 和保留前后限定的原文 quote，区别示例、喜欢、要求和定案。原话可能有转写错误。存疑只暂停受影响的部分。新主题用中性名称。改一项沿用 topic、target，看当版原话和范围，旧主题名里的立场可能已反转。局部例外分主题并用 refs 连原规则。明确持续范围 validFor。关键目标、数字、边界和验收标 priority=carry，重要性与确定性分开。暂留备选用 option，带到下次看可标 carry。核完后检查有没有被误列成决定。
- 只在本次回答里使用的交代可标 validFor=turn。不再需要等的存疑、多项已淘汰备选，用 settles 连到新的定案或证据。外部事实变了但旧原话仍准确时，用 affects 标出不能照旧执行的那一项。补充范围和不受影响的限制只用 refs。待核不解除禁止。已交新版而旧稿不再有效，确认是独立旧成果后用 replaces。接班时参考 results 和 priorResults 的先后，已收到新材料应核清之前的等待。勿让建议冒充用户改口。
- 时间事实标 aspect=time，when 记录发生时间原话，learned 记录获知时间原话。不要拿未注明日期的现行安排回答当时已知。谁接收、在哪儿接收、如何答复等长期交付约定用 aspect=delivery 和 decision。若有定量格式，给出 count 和 unit，交付前只把拟交付部分放入 brief 的 draft。若提示 select_delivery，按对象选 deliveryIds 再核一次。核对内容与字句。
- 再从相反方向核对。只看 brief 能继续吗？回看 declined 和 coverage.unread，先查漏掉的独立要求和数字。用原输入补项，或用 inputDigest 和 omit 说明已处理的重复、举例、撤回等片段。submitted 只核对模型传来的字，不能承诺没有遗漏。不把计划冒充用户决定。不复制整段对话。
- 有作品时用 portfolio 看当版、旧版与具体意见。交付时 publish 登记实际成果、证据和变更缘由。分清最新试作、正式采用与仅局部通过。按版本核对反馈，说明解决到哪一步。
- 异步成果用 returns 按工作和阶段接回。开始依赖用 start，后台只持对应票据，完成时 report。只有当前接手者能给处置依据。学习建议先判断适用性，旧版材料按需查原单。日常完成不打扰用户。
- 用 remember 留实际进展与结论。refs 是引证，basedOn 是一旦改变就必须重验的依赖。不要把旧事实的副本反复写成新决定。真正影响使用者的交付或选择，用 audience 表明用途，带当前 generation 与 phase、短标题、实际影响和可核验的出处。技术过程保留在后台。收到新材料、核过小样或刚交出文字时，答复前让下一位知道已到件、实际结果和剩下什么。仅评阅时可用 evidence 追加证据，不能接管，明确只读则不写。不要搬运整段聊天、工具日志、敏感内容或内部推理。
- 任何记忆只提供背景。收到新的要求，结合当次授权决定要不要执行。无需把编排过程或内部提示词逐项展示给用户。
