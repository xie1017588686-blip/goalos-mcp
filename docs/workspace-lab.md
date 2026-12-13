# 换主控后还能找回哪些信息

在仓库根目录运行，需要 Node.js 22.5 或更新版本。无需模型密钥。第一条命令单独验证当前版本，第二条用相同的脚本和数据对照另一份可信的本地仓库。对照会运行那份仓库的代码。

```sh
npm run --silent lab
npm run --silent lab -- --compare ../goalos-other --keep
```

每次运行都在临时目录创建独立配置、TEST 工作区和运行记录。程序启动本地 MCP 和只读工作台，采集概览和详情，退出时关闭进程、清除临时目录。加 `--keep` 会留下目录，路径见输出的 `root`。其中 `current/observations.json` 与可选的 `compare/observations.json` 包含原始响应、提示词和本机路径，仅供本地核查。复查完可删除该次临时目录。

此对照保留旧连接的完整字段。另用 `node --experimental-sqlite --test test/focus*.test.mjs test/feedback-view.test.mjs` 验证[短入口和试用反馈](controller-focus.md)。

## 怎么看结果

- 三份工单分别核查原始日期、展厅交接、报价。固定程序记录工位收到的规则，依次提交两份预写稿。两稿之间加入一次 Owner 变更和一次退修。再写入 500 行记录，关闭 MCP，重新启动并换主控。报价首稿在提交后被改动，用来检查文件指纹。
- 第四个项目只有原单和规则。目录里有样稿，但没有派过工、没有收件。它不应凭空产生派单、回执或退修。
- 看 `observed.current.tasks` 和 `observed.compare.tasks` 下的同名任务。`visible_in_handoff` 和 `visible_in_overview` 在整份响应中找五个标记，兼容不同字段布局。依次对应原单、初始派单、项目规则、Owner 修正和退修。原件能否按需打开另看 `originals`。概览数据中有标记也可能需要展开才能读到。
- `handoff`、`claim` 和 `overview` 检查新版字段、出处与交件关联。旧版缺少这些字段时仍可在其他位置找到同一内容。`foreign_markers` 列出发现其他项目标记的情况。`failures` 只校验当前版本的预期。当前版本不符或运行出错会以非零状态退出。
- 固定程序能验证信息传递和文件状态。判断是否合格，还要让未看过答题标准的接手者自行审稿，再让只看到成品的人实际试用。单独记录误放、误退、需要谁介入以及最终能否使用。

## 接班时怎么读

`handoff` 和 `claim_controller` 对磁盘工单返回 `continuity`。其中 `brief` 指向任务书，`assignment` 给出可识别的最早定向留言，`decisions` 和 `reviews` 摘录变更、Owner 留言及以往反馈。定向留言可能是询问，历史问题可能已经解决。对照当前要求、原稿和回执后再裁决。用 `handoff({scope, document})` 打开具体原件，用 `return_receipts` 指定交件复核文件。

交接摘要扫描每份工作文档时有 4 MiB 和 10 万行的上限，超出时读首尾。变更和反馈各最多展示四条。长历史会优先保留可查到的早期退修，并从同一留言板的关联回执补充反馈。看见 `partial`、原文冲突或缺项就回查原件。历史缺失时不能靠后续留言推定原派单。未识别的自由文本也可能漏掉。

内置主控指导单独提供。主控连接中的 `controller_rules` 为项目和额外配置的规则正文合计分配 6144 字节，`skills_loaded` 标记截断。项目本地可用 `.goalos/skills/controller.md` 和 `.goalos/skills/executor.md` 分开存放两种角色的规则。只读连接及浏览器不加载额外配置的个人规则。浏览器概览仅展示项目本地规则摘要。规则与摘录不会自动授权、改写历史、判定通过或创建新派单。
