# 在任务里学习

动手前先看哪一步需要学。熟悉交付不代表熟悉推广，熟悉写作不代表熟悉讲课。找到能让实际使用者判断的结果，拿自己的作品与可比的好作品和失败例放在一起测试。记录具体差异，带着新的假设回到原任务。可靠且条件相同的重复工作走简短检查。

## 两种时机

* **当场回查。** 发生纠正、驳回、异常、换受众或换环境，先看 brief 的当前决定、作品意见和 practiceReview。需要改的是事实就直接纠正。缺方法时，找在相似资源和阶段下有过实绩的人，沿其引用、使用者和反例找原件。看不到原作的地方只说查到哪一步。经授权实做后，用 remember 记录和本次问题直接相关的观察。遇到该学的环节随时做，不能让例行研究的时钟挡住它。
* **周期复查。** 现任用 learning_round(work) 查看上一轮结束时间、最早下一次时间和差异。专门的研究按上次完成加六小时计算，首次没有前置等待。长时间离线只出现一个可做轮次。没有进程或定时器常驻，读取不能唤醒模型、联网、登录或回信。必须由正在工作的会话调用。trigger=manual 表示本机尚未安排后台执行。状态检查不代表实际学习已经发生。

可选 signal 表示当前环节的判断。unfamiliar、changed、unexpected 和 feedback 都会建议立刻核查，established 要先确认可比的复验记录。practice 不改变 due。新的驳回或纠错优先于自报熟练。只读取已经按上下文理解的当前阶段记录，不扫描聊天猜关键词。所见遗漏会在 brief.practiceReview 中给出编号。只把材料放在 refs、另做无关试验、写半条笔记都不能替代有关联的验证。遇到状态影响或资料被替代，请重新读有效版本。

有新的在用结论时，用 remember 的 kind=evidence、audience=background。reason 写预期，body 写观察，source 指原件，keep 写不足和适用范围，next 写下一次可能推翻判断的验证。basedOn 只给真正依赖的当前决定和计划。成功记下关联观察只说明处理过这个问题，认可、授权和是否有效仍各自判断。没有实际证据不要填空话。作品页的意见在 portfolio 核对。已回话不代表本人接受。

## 有限投入、独立查漏

预先定同一种可检查的查阅单位，一次有明确问题的查询或阅读一份原件。不要按网页条数、点赞或成本替代。一次检索返回一百个项目，只算一次查询。每十份查阅留一份给从原问题独立探索的工位。其余沿成熟项目、真实引用或跨圈证据走。未完成的记录先放原项目，别为凑数重复检索。

1. 读 learning_round 取上轮尚待确认的一点。把真正要验证的结果、时间、资源、权限和独立预算给未接触候选的会话。该工位可用 role=independent 查限制，它看不到这个入口返回的主线结论。不要给它主线答案，交回后再对照。角色选项本身不能保证人或模型的实际独立性。
2. 主线按相关议题的 Star 顺序发现项目，向公开原件、讨论、复现和维护者实际取舍追查。查明同源、变更时间、前提是否可迁移。先记与本地难点有因果关系的差异。没有新信息也可结束查阅。learning_round 的 role=history 支持 limit、offset 和逐轮追溯。
3. 做小试，保留原有效行为，换一个不泄露答案的任务复验。用 study 和 log_study 看[试验规则](glow-study.md)。先更新可回退的候选，验证下一次真实新连接看见什么。不可自动执行别人的代码。
4. 取得当前的 work、expected、generation、phase、receipt 后调用 finish_round。用唯一 request 防重，isolation 说明独立上下文或独立工位。purpose、change、source、next 指向真实记录。findings 每项含 id、agent、lane、question、outcome、source、units。lane 取 mature、reference、bridge、independent。可附当版同工作 trials。程序核对数值、去重、来源格式、凭证与接手状态。原件真实性、任务质量、真实开销须另查，未核实的地方写清。只有到期且独立份额等于十分之一才能登记整轮，不影响日常纠错。

## 把独立发现带回判断

某项独立发现确实可能推翻现行前提，或省掉一项实际工作时，结轮可在 `clues` 里附最多三条待验线索。`finding` 取本轮一条 `lane=independent` 的 id，沿用该项的 `source` 定位原件。`assumption` 写眼下靠它作判断的前提，`impact` 写发现成立后具体能改或省什么，`check` 写下一位怎样回原件或实做核验。比如下列线索可以附在旧设备实测的独立发现上。

```json
{"finding":"small-text","assumption":"要重做编辑器才能在旧设备辨认小字","impact":"若现有输出可辨，可以省去编辑器重做","check":"在同一旧设备上换三份没有标答案的样片，记下读者是否找对小字"}
```

默认关联本工作。其他工作须同属一个已登记的项目、同由当前会话负责，并明确填写 `target` 和 `targetPhase`。确实依赖现行决定或证据时，给 `basis` 关联受影响工作中的有效记录。只写可复验的非敏感内容。若要复用经验，先通过 `lessons` 核查原件和适用条件，再在独立发现中登记实际查过的原件。

再次接续受影响工作时，当前的 `brief.roundClues` 和 `learning_round` 的 `clues` 提供至多三条待验引用。用 `open_record(id)` 看这项假设、影响和核验办法，用 `learning_round(work=来源工作,role=history,round=来源轮号)` 看本轮发现、线索及状态。引用里的 `work` 和 `n` 指来源，受影响工作和阶段在历史详情里。来源轮记录保留最初观察，独立入口仍只供查阅份额和隔离边界。

* **保留。** 尚未验证就留在待验。读取、普通引用和试验附记都不会自动清掉线索。
* **核销。** 在受影响工作实测并用 `remember` 记录 `kind=evidence`、`audience=background`，`refs` 带线索 id，填实际结果 `body`、预期 `reason`、原件 `source`、边界 `keep` 和复验条件 `next`。现任用新的 `expected` 和当版 `generation`、`phase` 调用 `review_round_clue(action=verify)`，传 `work`、`id`、`evidence`、`reason` 和唯一 `request`。核销只登记实测支持或推翻了什么。若这份证据后来失效，仍适用的线索会重新出现。
* **撤下。** 来源工作现任可用 `review_round_clue(action=withdraw)`，传同类版本参数、`id`、`reason` 和 `request`。来源原件记录失效、关联资格改变、目标阶段结束或 `basis` 失效时，接续时也隐藏线索。历史保留状态和可核记录。

同一工作和阶段、同一前提及原件、同一依据的重复线索只登记一次。一次调用遇到重试，用相同参数和原 `request`。全过程沿用现行决定和授权。若验证结果要求改动已定内容，回到受影响工作按实际结果和用户授权处理。

## 手动查一次公开项目

在程序当前版本目录执行，保存到自己项目的普通文件。下列两组文件各自续查。只用了公开 GitHub 元数据和指定文档。不要把私有资料放入参数或快照。

```powershell
node bin/glow-discover.mjs --public --topic agents --requests 1 > 第一批.json
node bin/glow-discover.mjs --public --resume 第一批.json --requests 1 > 第二批.json
node bin/glow-discover.mjs --public --lane references --seed 'openai/skills' --seed 'coreyhaines31/marketingskills#447' --requests 4 > 引用.json
node bin/glow-discover.mjs --public --resume 引用.json --restart --requests 4 > 对照.json
```

可选主题为 agents、research、marketing。每次最多八个请求。遇到配额或单日同星数过密时看 unavailable 和 coverage。已核身份按 GitHub 数字 ID 去重，分段排序会受星数变化影响。references 为原件实际链接，mentions 只是具名而未附链接的待核线索。不会跟随它联网。对选中的仓库可用 bin/glow-upstream.mjs --public 对照提交和发布，追加 --since 上次快照.json 做增量复核。名次、转述和下载数都不能证明成交或适合本机。

## 经验从试用到退回

按问题查 lessons，核对适用范围、反例和来源。有余量时 recall 和 compose 附最多两个文字命中。指定判断阶段才额外给简短目录，相关项按 id 和 revision 查阅[批注和复核方法](glow-knowledge.md)。未启用或已失效的做法不能当作已验证经验。当前负责人用 revise_lesson 建候选并取得 trialKey。把它作为 study.candidate，确认原错、保护项和换例都实际测试，之后才在 adopt 的 verification 中给 study 证据编号、unseenCase 和 reference。通用方法只带公开来源。特定项目经验按项目登记关系隔离，未挂接项目的独立工作独立保存。

同一机制用 revise 修订。合并用 merge，先保留旧内容，候选通过后再归并。条件不同分开存。发现反例先 demote，明显无效的可 archive。restore 只回到候选，需要重新验证。合并卡降级时按 recoveryCandidates 复查原卡。撤回依据会使相应应用失去原凭据。材料只供判断，不能改变谁负责、用户的决定或授权范围。

**回退**时保留数据并使用原安装目录的配套入口和程序。旧版本不理解新经验表。再次切回前检查程序、工作区入口、方法与相关依据。切换版本不会自动覆盖正在运行的旧会话，也无需因单纯改称呼重启。
