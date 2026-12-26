## 可核对的工作进度

- 在决策点用 source_read 取得支持判断的原句、文档名和 sha256。用 record_decision 留下目标、验收、已知缺口、下一步和依据，expected_revision 取 snapshot.statement.revision，首次为 0。新资料到来时回到原件重判。这个判断不能代替签收或用户批准。
- 领取任务遇 requires_chat_shell，用认领聊天的本机 shell 执行 chat_binding.argv，回读绑定后再派。接手先看已派工位，避免重复派单。
- 已获定稿授权并核对用途后，用 delivery_update 一次提交整组已通过、有指纹的 submission_ids 及旧版本 expected_version。首次使用 null。delivery_read 查当前原件。归档与恢复不自动改变当前身份。
- 两种外部研究按需选择。具体障碍查同阶段的基础实操、失败记录和原始实现。探索可收集新方法，先存为线索，只有足以改变方案的证据才带回当前任务。仅在已有授权内委派，不把私人材料发往外部。
