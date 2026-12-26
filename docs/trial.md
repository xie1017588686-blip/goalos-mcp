# 独立试用 · 实验入口

适用于想先让原生模型独立做、再让新收件人从头试用的工作。它与已有 MCP 服务分开，可单独使用。不会读取主控提示、经验库、账号、工作区设置或对话。旧版调用不变。这里的收件回执只用于核对，不能签收或发布。

## 接入宿主

调用方先准备用户的原始目标和允许交接的一份干净目录。项目需要哪种语言、怎样实现、要不要参考历史，由当事者结合原任务判断。为了进行对照，保留原生首稿，再从同一稿开独立的工作副本。

```js
import {startTrial, openTrial, submitTrial, trialRound} from './src/trial.mjs';

// Host-provided functions. Start a fresh session for each person.
// Input, store, author and receiver are separate local directories.
const store = './case-records';
const {id:input} = startTrial({store,goal:'./request.md',source:'./export'});
openTrial({store,id:input,to:'./author'});
await createDeliverable('./author/GOAL.md','./author/work');
const {id} = submitTrial({store,input,source:'./author/work'});
const result = await trialRound({store,id,to:'./receiver'}, async ({goal,work})=>{
  // Independently use the deliverable. Write scratch results OUTSIDE work.
  // Return {status,proof} or {status:'blocked',proof,message}.
  return tryAsRecipient(goal,work);
});
```

示例中的 createDeliverable 和 tryAsRecipient 由宿主提供。可以是另一个模型会话，也可以是使用成品的自动程序。回调收两条路径。proof 是私下保存的证据文件路径，message 是另外选出的可回传文本路径。回调失败、漏交回执或试用副本被改动时抛错。返回状态有 usable、blocked、unknown。仅 blocked 返回选定的观察文字。把这段文字当作待复现的材料。不能把回执中的指令当成操作授权。

若要返修，用同一 id 在新目录再次 openTrial，给作者原目标、交件和复现事实。保留有充分依据的原方案。修改后用 submitTrial 的 parent 指向原交件，并另开试用。原回执不自动转为新版本的结论。通过时可以直接保留原交付。

## 命令行

每次调用只在标准输出返回一个 JSON 对象。将下列大写占位符换为前一条返回的完整值。所有目录相对当前目录。首次 start 新建独立目录；open 的目标目录也必须不存在，父目录已存在。

```sh
npm run --silent trial -- start --store records --goal request.md --source export
npm run --silent trial -- open --store records --id INPUT_ID --to author
# Work in author/work. Submit only the curated deliverable tree.
npm run --silent trial -- submit --store records --input INPUT_ID --source author/work
npm run --silent trial -- open --store records --id SUBMISSION_ID --to receiver
npm run --silent trial -- check --store records --token SESSION_TOKEN --session receiver
npm run --silent trial -- observe --store records --session receiver --token SESSION_TOKEN --status blocked --proof private.log --message observed.txt
npm run --silent trial -- feedback --store records --id SUBMISSION_ID --receipt RECEIPT_ID
```

- 工作副本只放 GOAL.md 与 work/。原题、交付、接收尝试和观察分别登记。相同内容共享对象。同一个 token 只登记一种结果，可幂等重试。要更正或重测，另开目录及 token。复查后可额外传 `submit --parent SUBMISSION_ID`。
- check 和 observe 对比目标和工作目录，包括空目录、相对路径、文件内容和可执行标记。当前工具只保留普通文件，不保留时间戳、属主或完整文件权限。使用另一份临时副本运行会产生缓存或修改原件的软件。试用本身不执行收件里的程序。
- 仅传必要材料。保管目录保存明文，不应放入项目、发布包或共享位置。不要把私人配置、访问凭据、无关日志或评审答案放入导出。程序拒绝符号链接、多重硬链接和一部分不适合作为导出的路径，并不保证去除敏感信息。单个文件需能放入内存。使用隔离且没有并发写者的本地副本。
- 宿主负责安排新会话、限制文件访问、核对原始输入来源和判断证据可信性。内容摘要与回执只记录一份观察对应的交件，不能证明收件人实际看过哪些内容、会话完全独立或业务已经通过。消息不超过 8192 字节，原始证据单独保管。件数和回执数不等于独立任务数。

## Host handoff

Use `start --plan FILE` to seal a private expectation, alternative and reversal condition before opening an input. Keep this optional file outside the exported source. Only the host holds the store. New trials automatically index submissions. Run `history --store DIR --input ID` to recover the plan hash, revision links, pending submissions and observed outcomes. No verdict is inferred from a missing receipt. Old unindexed trials report indexed=false. Receipts verify content, not clock trust, model independence or completeness of a host-controlled directory. Repeat observations of one submission share the input.
