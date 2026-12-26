# 可选的试验记录

无 MCP 的独立试验可在固定临时目录用 node 路径/bin/goalos-experiment.mjs 从标准输入读一条 JSON，本地 experiments.sqlite 与工作区相互独立。空对象查最近记录，传 id 查某次。每次写给 id、phase、why、evidence 数组（document 为文件路径，anchor 为原文片段，离线自动算 sha256，MCP 须传 source_read 的 sha256）。
- plan 在观察前给 question、choice、expected、disprove、exposure（exploration、replay 或 holdout），第一份证据为测试输入。重要备选用 alternatives 数组，每项 option、reason、revisit。
- result 给 actual、verdict（supported、refuted 或 uncertain），引用输出。即使失败也留。再试用新 id。
- review 给 limits、counterexample、decision（retain、retest 或 retire）。retain 仅保留任务候选。材料改动、同任务同字节复用、缺独立新输出或未获支持时不能 retain。还需人工或宿主核实是否隔离旧答案、重叠样本和改名重编。检查各阶段 stale 标记。不可凭声明改全局规则。

## 接班和撤回

- 用 experiment_read 的 current_status 判断试验当前能否引用。handoff 的 experiments.open 按试验去重，items 只预览三项。待结果、待审、待复测、原件变动和依赖失效会浮现。历史记录保留原判。独立复测用新 id 加 retest_of，撤回复测会重新显示原待办。
- 通过 experiment_record 的 withdraw 阶段附 why 和当前证据。显式依赖它的后续试验标为 dependency，依赖它的当前判断需重核。不会改写已经交付的原件。
- 计划、record_decision 和 learning_record 可用 depends_on 数组绑定本任务已保留的试验。绑定经验需要当前 scope 和 controller_id。证据变动或撤回后，查询与派发按待核处理，新的独立复验通过后由主控明确重绑。已发出的提示无法收回。未声明的文本引用、旧经验与任意技能无法自动推断。外部 JSON 为导出时快照，复核后按需重导。
- 对 deferred 反馈可指定带时区的 revisit_at，或本任务登记的 revisit_resource。重看时间到达，或该任务同环境在暂缓后对该资源的最新报告为 worked，下一次读取会提示复查。资源报告只是线索。没有新增计时器或自动调度。工作室沿用现有缓存，交接即时复查。
