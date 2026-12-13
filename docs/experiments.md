# 可选的试验记录

无 MCP 的独立试验可在固定临时目录用 node 路径/bin/goalos-experiment.mjs 从标准输入读一条 JSON，本地 experiments.sqlite 与工作区相互独立。空对象查最近记录，传 id 查某次。每次写给 id、phase、why、evidence 数组（document 为文件路径，anchor 为原文片段，离线自动算 sha256，MCP 须传 source_read 的 sha256）。
- plan 在观察前给 question、choice、expected、disprove、exposure（exploration、replay 或 holdout），第一份证据为测试输入。重要备选用 alternatives 数组，每项 option、reason、revisit。
- result 给 actual、verdict（supported、refuted 或 uncertain），引用输出。即使失败也留。再试用新 id。
- review 给 limits、counterexample、decision（retain、retest 或 retire）。retain 仅保留任务候选。材料改动、同任务同字节复用、缺独立新输出或未获支持时不能 retain。还需人工或宿主核实是否隔离旧答案、重叠样本和改名重编。检查各阶段 stale 标记。不可凭声明改全局规则。
