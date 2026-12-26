# 换版后，哪些旧能力还可用

在当前工作上先调用 `capability({work,action:"check"})`。默认核候选版，没有候选就核在用版。未登记时 `revision` 为 0、`ready` 为 false，普通工作不会多出一条提醒。简报只列版本、数量和是否有足够证据。要找漏项，用 `action:"list",status:"pending"`，要找所有版本，用 `action:"versions"`。翻页带上首页的 `revision`、`expected` 和返回的 `nextOffset` 作为 `offset`。单页默认 12 项，最多 50 项，总数不限。

例如门店升级了自提屏。新屏扫码通过，第一版的纸质取件单能否继续用仍须单验。取件人自己站在门口找柜门，与店员领到柜门，属于两种条件。两项登记后，屏幕通过、纸单未测时，`counts` 会显示 `verified: 1`、`pending: 1`，`ready` 为 false。可先交扫码这一项。

## 怎样登记和复验

写入只限宿主识别的当前负责人。每次写入都带 `work`、`version`、当版简报的 `expected`、`generation`、`phase` 和账本的 `revision`。记入新证据后重读简报，改过账本后使用新 revision。若有并发修改，重读再决定。账本自身不增加工作日志的事件号。

1. 用 `action:"start",lane:"release"` 开候选。版本标识在工作内唯一。新候选承接上一候选或在用版的全部约定，包括上版未验的项目。历史版只读。已有明确承接关系时保留该关系，承接项在新版重新待验。
2. 用 `action:"add"` 给新能力指定稳定的 `id`、使用者能办到的事 `title` 和固定的复验条件 `condition`。例如 `locker`、`独立取件`、`持纸质取件单从门口找到正确柜门`。旧编号不能借改名降低要求。
3. 在本工作用 `remember` 记带 `source` 和实际观察正文的 `kind:"evidence"`。有衍生依据时填写 `basedOn`。新实测须在本版开始后发生并记录。先前材料可以支持决定。
4. 用 `action:"assess"` 传 `id`、取到材料的编号 `proof`、原文连续短引 `quote`、怎样处理材料的 `decision` 和理由或缺口 `reason`。未处理填 `unhandled`，仍待查填 `open`，保留或否定建议分别填 `keep` 或 `reject`。例如实测发现柜号被挡，可以否定“加灯”建议。判断所依据的取舍与取件是否成功分别记录。
5. 有实测时同次附 `test`，填写实测的 `proof`、`quote`、实际 `condition` 和 `result`。结果用 `pass`、`fail` 或 `partial`。保持同一条件时照录原字段。不同条件会留下缺口。若引用 `log_study` 的实测证据，还要对应那次比对的候选版本、项目编号和实际结果。
6. 用 `check` 核指定版本。交付时，整版声明用 `remember` 的 `kind:"done"`、`audience:"result"` 和 `capabilityVersion` 再核。只交单项就省略版本，并在正文写清已验范围。候选核齐后，明确调用 `action:"promote"` 才更新本工作在用基线。该操作不安装软件、不部署、不更改用户授权。

## 状态和例外

| 状态 | 如何判断 |
|---|---|
| pending | 本版尚无核验记录 |
| gap | 尚未处理材料、证据不足、条件不同、只通过一部分，或从未证实可用的项目首次失败 |
| regressed | 同条件下有先前通过依据，本版实测失败 |
| verified | 已处理材料，有可追溯的本版同条件通过记录 |
| replaced | 已明确指向本版独立通过的承接项 |
| recheck | 依据改变或失效，承接项尚未重新通过，或用于判断退步的旧依据已改变 |
| paused | 仅在实验中暂时停用 |

实验用 `start` 加 `lane:"experiment"`，优先从在用版起步。可用 `pause` 附 `id` 和 `reason` 临时停用，重新 `assess` 即恢复核验。实验即便全部通过也不能提升。要采纳其中的变化，须回候选版按原条件复验。

重做实现仍满足原承诺，沿用原编号复验即可。确实合并能力时，先独立验证承接项，再用 `replace` 提供旧项 `id`、新项 `successor`、本版核对过的替代证据 `proof`、`quote` 和 `reason`。只能直接指向通过项。原有映射先改指最终承接项，避免形成链或环。承接项的证据失效时，对应旧项也回到待核。

## 可验证范围

`ready` 只针对当前候选或在用版，要求至少一个独立通过项，其他项都已通过或明确替代。系统核对记录归属、出处字段、时点、正文短引、条件一致性、原记录更正和显式依赖。相同来源与正文重新登记、复用早先通过记录覆盖后来的失败，都会被拒绝。重试时可在原实测上更新判断。变更实测结果须提供另一次观察。

账本不能自动发现从未登记的能力，不能证明外部文件未变、试验确实按说法执行、引文支持结论，或新版已经上线。核查者仍要打开原件，检查条件和实际后果。历史版读取显示今天重查时的证据状态。历史时点的简报不混入当下账本。

## 设计依据与本地验证

- [Anthropic 对能力评估和回归评估的区分](https://www.anthropic.com/research/demystifying-evals-for-ai-agents)支持把新目标与已有承诺分开验证。
- [FeatureArc 的分阶段和整体验证](https://arxiv.org/html/2610.37434v1)说明只查最后新增的一项会漏掉早期缺陷。本地按所有登记项核对。
- [Kubernetes 对边车容器不同开放阶段的说明](https://kubernetes.io/docs/concepts/workloads/pods/sidecar-containers/)区分功能出现、默认开启与稳定。本地实验、候选与在用各自独立。

上述资料仅在线研读。实现使用本机 SQLite 和项目现有记录接口。Node 24 下运行 `node --test --test-concurrency=1 test/glow-capabilities.test.mjs`，使用临时工作库和模拟取件内容，涵盖正常单项交付、整版声明、回退、继承、并发、证据变化和旧库恢复。
