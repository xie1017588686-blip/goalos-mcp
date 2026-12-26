# GlowOS 2.5.0

[从工作找到正反例](docs/glow-project-index.md) · [分开核对交件与格式](docs/glow-purpose-use.md)

2.5 支持按项目查原件和更正，先看适用范围、成功与失败的条件，再查变化。读者和模型打开的是同一份文件。项目主动登记可查的材料，未登记的文件不会因此被扫描。

**接着做，先看上次还有什么没解决。** 给本机模型和工作台共用的项目记录。长项目按同一批次逐页核对。每个小阶段可留下实测结论、反例和待办。新一版会继承已登记的能力，要求复验，独立试验不能直接变成正式版。

[阶段接续示例](docs/glow-milestones.md) · [大项目完整交接](docs/glow-brief-pages.md) · [长口述补核](docs/glow-long-intake.md) · [跨版本验收](docs/glow-capabilities.md)

原路径的小型正文恢复到登记内容后，可直接重新打开。阅读页会提示本次验同结果，文件标识变化仍可在 `portfolio` 的 `inspect` 中核对。详见[正文读取条件](docs/glow-media.md)。

在数万字的原件中找一句话，可从 [原件定位与限制回查](docs/glow-receiving.md#原件定位与限制回查) 开始。检索给出短线索，核对时按路径、行号和版本打开。旧依据已被替换时，可从重复记录的引用追到改动。

[English](README.en.md) · [接续协议](docs/glow-receiving.md) · [安装与回退](docs/glow-release.md) · [许可](LICENSE)

**换个会话，接着做同一件事。** 人从工作台打开作品、比较版本、留下意见。模型通过 MCP 找到同一份工作的目标、改动和原件。文件留在原目录，选出的工作记录保存在本机 SQLite。

> 有人提议“再印一批路标”。真正要解决的，可能是第一次来的人拿着取件单仍找不到地方。
>
> 在 GlowOS 里，接手者能看到当初的用途、后来改过的那一句、核验时走过的路线。若问题是取件单上的编号对不上，就能放下印刷方案，保留已经好用的路标。

**同一个问题，另一项工作可能遇到过。** 在做选择之前看相关方法和反例。跨项目只给接收方一条经检查的引用，接收方用自己的材料验证。记录哪些选择真的改了，哪些原本就能做对。六小时学习有开工、占用过期与回查状态，已有会话可以续办。独立唤醒仍需宿主支持。详见[团队接续和跨项目验证](docs/glow-team.md)。

## 五分钟试用

准备 Node.js 24 和一个自己愿意索引的目录。无需注册、安装运行时依赖或连接外部数据库。先跑隔离验收可不选工作区。

```sh
node --no-warnings --test test/glow-delivery.test.mjs test/glow-objective.test.mjs test/glow-long-input.test.mjs test/glow-milestone.test.mjs test/glow-capabilities.test.mjs test/glow-brief-pages.test.mjs
```

从源码目录启动。将最后一个路径换成自己的工作区，资料库放在工作区和源码以外。第一次初始化后直接运行第二条。

```sh
node bin/glow.mjs init --home ../GlowOS-data --root ../my-workspace
node bin/glow.mjs ui --home ../GlowOS-data --open
```

在“项目”里选一项工作，点“记一笔”写下目的。打开“查看接续摘要”核对。让接入同一资料库的会话只看这份工作，再把一个要求改掉。回到工作台看改动，打开对应的原话和核验记录。只读评阅不会换负责人。

## 接入模型

**桌面程序**使用稳定的 `node /absolute/path/to/GlowOS/launch.mjs mcp` 入口。接入现有 Codex 工作区前先看[连接与复原](docs/glow-connect.md)。已连接同一资料库时，保留一个入口即可。

**直接从源码**启动标准输入输出 MCP，传与 UI 相同的 `--home`。配置客户端时将以下两个路径改成绝对路径。

```json
{
  "mcpServers": {
    "glowos": {
      "command": "node",
      "args": ["--no-warnings", "/absolute/path/to/bin/glow.mjs", "mcp", "--home", "/absolute/path/to/GlowOS-data"]
    }
  }
}
```

可选插件通过 `GLOWOS_HOME` 读取已初始化的资料库。环境变量需作为绝对路径传给服务进程。找不到库或检测到桌面版号不一致会停止。工作区入口示例见 [AGENTS.md 模板](templates/workspace-context/AGENTS.md)。只合并需要的协议，保留自己的约定。客户端提供的会话身份和轮次元数据影响接手、原话对照与回执，缺失时相应能力受限。

## 从哪里检查

| 实际问题 | 从哪里验证 |
| --- | --- |
| 长口述中间才说到项目，末尾又改口 | `compose` 按整段查工作名，按分段回查遗漏和数字。跨页可校验同一份原文。 |
| 一份早期摘要盖过了实际要求 | `brief` 将工作目标、项目原文和旧目标分开。旧资料保留原件入口。 |
| 提醒在长结果最后被截掉 | `stepCheck` 前置。`read_step` 可独立补取。收件不代表已采用。 |
| 全做完仍不解决问题 | `weigh_step` 记录备选、能改变判断的观察和实际改道。依据变化回到原件。 |
| 有人只来看看，或学习结果回来时已换人 | 明确交接才改变负责人。晚来的结果仍属于原工作，由当前接手者复核。 |
| 想知道做出的东西与昨天差在哪 | [作品与反馈](docs/glow-portfolio.md)保存版本、改动和定位意见，工作台可回看。 |

找回记忆依赖正确的输入、来源和客户端调用。GlowOS 不会替模型理解全部口语，也不自动认定一条历史结论正确。它不会后台训练模型。详细边界见[提示收发和原件核对](docs/glow-receiving.md)、[当轮输入](docs/glow-turn-source.md)和[实际改判](docs/glow-judgment.md)。

## 本机数据与升级

- 连接前选好工作区。索引、决定和资料定位保存在资料库。默认不保存整段聊天。可选钩子只在配置的宿主运行。模型可能收到相关原文，使用外部模型时请自行检查所选客户端的数据策略。
- 备份资料库和工作区原件，避免把个人数据放进 Git。程序按版本切换，必要时可回退程序。回退不会逆转已发生的工作或外部行为。
- [Windows 构建与复建](docs/glow-release.md)从已提交的 Git 树生成。`node launch.mjs doctor` 核对安装，`node launch.mjs rollback` 在存在上一版时切回。新进程才会使用新代码。
- 需要旧工单服务时显式运行 `node bin/goalos-mcp.mjs --controller --focus`。它有独立的[工单和交接协议](docs/controller-focus.md)。[更多兼容命令](CLASSIC.md)。
- 完整测试使用 `node --no-warnings --test --test-concurrency=3 "test/*.test.mjs"`。请选普通的可写临时目录。Windows 传输和启动测试需要 Windows、PowerShell 7 以及系统脚本宿主。

## 许可

本版使用 [MIT + NO CLAUDE（MITNC-1.0）](LICENSE)，标识为 `LicenseRef-MITNC-1.0`。许可包含针对 Anthropic 及相关主体的特别限制，普通云服务器部署不因使用云计算本身而被禁止。使用、修改和分发请阅读完整条款，保留所需声明。旧版本的 [MIT 声明](docs/glow-prior-license.md)与第三方组件各自的许可仍保留。许可来源为 [the-shop/mitnc](https://github.com/the-shop/mitnc)。
