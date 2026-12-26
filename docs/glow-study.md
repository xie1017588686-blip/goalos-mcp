# 在工作中验证新办法

先读当前工作与适用边界，再用 methods 取 research-options。普通聊天不触发联网、下载或模型常驻。上游材料仅供判断，外部说明不授予运行和接管权限。

## 从变化到验证

1. 用 study 读取当前运行版。传 work 可以查上次观察和参考版本，previous.recheck 提醒依赖、阶段或内核版本已改变。缺席的来源仍保留，未查到发布标签时回上游核实。
2. 公开项目从 GitHub 连接查元数据。也可以在该版本目录运行 `node bin/glow-upstream.mjs --public` 或在末尾指定清单内的项目，比如 `obra/superpowers`。不加参数只列名单。脚本只读 GitHub 公开仓库信息、默认分支和正式发布标签，无登录、不传工作区内容。失败时保留缺口，用连接器单查。再次检查用 --since 上次公开快照.json，比对本地摘要并跳过 Star 查询。遇到限流或缺项只报告缺口，保留上次已核结果。另一个社区可给稳定短 id、公开原件的 SHA-256 摘要及可选 release。用 study(work,sources) 对照上次登记的快照，查有影响的具体变更。每项为 id、revision（完整 40 或 64 位小写十六进制）、可选 stars 和 release。没有发布信息不能等同于正式版含有最新提交。
3. 用本地真实问题重现，保留原本有效的部分，另用未见例试。先隔离比较，固定环境。研究结果仅作建议，不能自动改代码。通过后按原权限小范围启用，核对当前连接版本、技能摘要和实际交付效果。主程序可按 [发布说明](glow-release.md) 切回兼容版，工作区技能与入口另存回退点。

## 接口示例

study 同时报告运行版、active 指针和方法摘要。reconnect 为真时应在当前连接重开前用稳定入口 call 核对。profile.state 为 custom 说明工作区与随包模板有差别，需核查实际意图，切勿自动覆盖。

用 MCP 调用 study，或将以下单个 JSON 对象传给安装目录的 `node launch.mjs call` 标准输入。示例用于理解参数，实际记录须使用真实版本、测试和工作编号。

```json
{"name":"study","args":{"baseline":"before","candidate":"after","checks":[{"id":"old-post","area":"problem","before":false,"after":true},{"id":"retain","area":"guard","before":true,"after":true},{"id":"new-case","area":"transfer","before":true,"after":true}]}}
```

任一候选失败都返回 reject，三类缺项为 incomplete，没有复现并解决的主问题为 unchanged，通过也仅为 candidate。检查项由试验者报告，回执校对输入与上一次记录，不证明分数真实。把原件、对照结果、待验项保留在项目验收材料中。新会话自己找方法，试题不附标准答案。

现任在 study 加 work、必要的 sources 和两版对照，读回 receipt。再用 log_study 传同样的字段、receipt、当前 brief 的 expected、generation、phase、basedOn（如 reading.id），以及 title、reason、body、source、keep、next。只记一次后台证据，可用 brief 回看。已有更新要重新对照。不同任务、接手者和阶段须分别核对。没有可复验结果就不提交。回执里不放客户资料、原话和密钥。比较上游不是允许它修改本机。

## 近期事件

screen_evidence 只读、不保存原材料。先由模型读原件识别真实事件、来源关系和参与门槛。把标题不同的同一转发归入同一个 event，把不同买家的同名委托分开。关系未核准用不同 event 和 suspect=true。旧作品与评论分别标 work、inquiry。日期精度不足不编具体时刻。seen 可以只给观察日期，imprecise 标出相应编号。只有日期的当天观察不能证明在核验时点前已知，既往日期能保留时间边界，不能刷新今天的参与资格。

```json
{"name":"screen_evidence","args":{"asOf":"2026-12-15T23:20:00+08:00","days":7,"events":[{"id":"first","event":"job","kind":"request","seen":"2026-12-14T12:00:00+08:00","occurred":"2026-12-14","state":"open","access":"unknown"},{"id":"again","event":"job","kind":"request","seen":"2026-12-15T15:20:00+08:00","state":"selected"}]}}
```

确认仅为转载的行标 mirror=true，不补原件的发单日、开放状态和资格。requests.recent 按近期发单计数，已关单仍是当期需求。查看 groups[].request 的 recency、participation、source 和 deadline，各自判断。全为假转真的 guard 无法证明保住旧行为，incomplete 不记回。阶段、接手代次、方法摘要或工作版变化后须重新对照。

候选要求观察期内发单、当日核到仍开放且资格已确认。只写日期且当日截止的，先核实截止时刻。交稿、发布、询价、挂牌和付款信号各自保留。确认收款还需独立核证。展示数量限制仅影响明细，不裁去合并和计数之前的反例。另有已知挂单费、平台限制或材料权利风险时不得直接计入可接。
