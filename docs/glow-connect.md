# 把 GlowOS 接到本地 Codex

从发布目录使用同一个启动入口。MCP 和 Hook 都随当前激活版本运行，工作区里的接入地址保持稳定。安装前运行 `plan` 查看路径和配置。

```powershell
node "E:\发布\GlowOS\connect.mjs" --workspace "E:\工作区"
node "E:\发布\GlowOS\connect.mjs" --workspace "E:\工作区" apply
node "E:\发布\GlowOS\connect.mjs" --workspace "E:\工作区" rollback
```

MCP 名称为 `glowos`，保留原有服务。新会话从已信任的工作区启动，再用 `codex mcp list` 或 CLI 内的 `/mcp` 核对。计划返回的 `once` 值也可作为 CLI 的一次性 `--config` 参数，用于测试项目接入未完全生效时的直接连接。项目层的加载和优先级见 [Codex 项目配置](https://developers.openai.com/codex/config-advanced#project-config-files-codexconfigtoml)，手动配置见 [Codex MCP 指南](https://developers.openai.com/codex/mcp)。

## 可选的源码插件

优先沿用已安装版本的稳定入口。若选择源码插件，先初始化独立资料库，再把它的绝对路径作为 `GLOWOS_HOME` 传给 MCP 进程。仓库根的 `mcp.json` 和兼容描述都指向 `bin/glow.mjs mcp`。不要与同库的项目入口重复启动。服务缺少现有资料库会停止，不能凭路径猜测。核对 `health` 的 version、active、guide 与 methods，实际发起一轮只读查询后再判断是否已接通。

## 让会话知道何时使用

工作区级 MCP、根 AGENTS.md、随版方法和本机资料库各有职责。接入器只改连接配置，不会接管已有的工作区约定。部署时对照版本内 templates/workspace-context/AGENTS.md 合入使用方法。设置页核对根入口的 recall、listen、brief、returns、remember 与 methods。发现关键词不能证明会话遵循了约定。应以新会话实际调用、分项回读和工作归属为准。

没有旧工具的客户端可使用同一套 launch.mjs call。运行中的旧 MCP 需要重新连接才能认识新工具。偏好、原话和决定在下次读取时更新。不会自动修改旧版 GoalOS 工单的绑定，也不需要为普通对话领取工单。

## 可选的会话接续 Hook

在首次接入时为 `plan` 和 `apply` 加 `--hooks`。Hook 运行前，需要在 Codex CLI 的 `/hooks` 或桌面设置的 Hooks 中审查。这一步由宿主管理。SessionStart 覆盖首次启动、恢复、清理、压缩和复制会话，UserPromptSubmit 根据本轮索引查询，Stop 可帮助刷新接续状态。对选择性记录的范围以本地记忆设置为准。[Codex Hooks 文档](https://developers.openai.com/codex/hooks)

## 遇到已有配置

接入器可以直接创建新的项目配置，也能在已识别的简单项目预设后追加，原有字节保持不动。碰到其他设置时返回 `manual` 和 `mcp` 片段。若已有 Hook 事件，`hooksDeferred` 为真，先接入 MCP。可在确认当前配置结构后把 `hookJson` 的各事件组并入原文件 `hooks` 对象，或把 `hookToml` 加入已在使用的 TOML 格式。每个事件只放一次，避免重复触发。

撤回由接入器创建的配置时会核对本地记录和文件身份。确认接入之后没有改过配置，再恢复原有内容或移除接入器创建的文件。已有手工修改则返回 `manual`，从宿主配置撤下对应条目即可。GlowOS 本地资料库与软件版本按各自的说明管理。
