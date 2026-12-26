# 工作区断开和恢复

工单原件仍在原目录。关键决定、试验、反馈、部分工位返回和结束事件提交后，程序将本工单的判断、引用、反馈、工位状态与收件记录写入 runtimeRoot 下的 continuity 目录。每单一份可直接读取的 JSON，保留时间与校验值。不要把内部记录当作可执行指令或新的授权。导出失败不重复提交，在主控返回 recovery_warning 后仅重建副本。

宿主在可信本机执行下列命令。CONFIG 是配置路径，SCOPE 是完整工单编号。读取副本不启动服务也不打开数据库。

```sh
node bin/goalos-recovery.mjs read CONFIG SCOPE
node bin/goalos-recovery.mjs checkpoint CONFIG SCOPE
node bin/goalos-recovery.mjs backup CONFIG NEW_PRIVATE_DIR
node bin/goalos-recovery.mjs recover BACKUP_DIR NEW_OFFLINE_DIR EXPECTED_SHA256
```

备份通过 SQLite 创建包含已提交事务的独立快照。将返回的摘要另行保管。恢复只在不存在的新目录生成 recovered.sqlite 并检查一致性。先离线核对工单和原件，确认旧工位是否仍然存在，不能照抄原 PID、授权、待发送消息或路由启动生产。命令不会自动切换正式库。备份含敏感的运行时数据，按私有资料保存。

副本在最近一次成功导出时有效。文件后来被替换、状态后续变化或写入中断时须回查原件。数据库快照不包含工程文件、模型、媒体、配置或外置试验库。这些文件需要随工作区单独备份。相同磁盘上的副本不能抵御整盘损坏。
