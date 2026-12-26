# GlowOS 本地发布

从已提交的源码生成发布包。日常使用无需 Git 或 npm。Windows EXE 生成器用于首次构建，替换程序内核时保留稳定启动器。备用双击入口使用 Windows Script Host，程序使用 PATH 中的 Node.js 24 或更新版。

```powershell
node scripts/glow-build.mjs --out "D:\GlowOS-preview" --version 2.5.0
./scripts/desktop/build-exe.ps1 -Directory 'D:\GlowOS-preview'
```

构建器从当前 Git 提交读取程序集、技能、模板、许可和 GlowOS 随包文档。插件描述、发布配置和程序版本不一致或缺少关键接续组件时拒绝构建。接入器也来自同一次提交。目录中的未提交修改，即使已经暂存到 Git，仍需提交才会进入包。应用数据、会话、凭据和个人配置留在包外。

Windows 本机编译需要 MSVC x64、Windows SDK 和 PowerShell。构建脚本默认取用官方 NuGet 包 Microsoft.Web.WebView2 1.0.4370.26，按固定 SHA-256 验证。可通过 `-WebViewPackage` 传入同版离线 nupkg。它只在编译时使用 SDK，将运行所需加载器静态链接到 EXE，并随包保留许可和 NOTICE。窗口复用系统 WebView2。

首次构建自动激活。新版本数据结构必须兼容。外层启动器升级时，先用新解压的完整目录单独校验，保留原启动器备份，一起更新 EXE、launch.mjs、desktop、connect.mjs、使用说明和备用脚本。data、window-cache 和版本指针独立保留。双击 **GlowOS.exe** 选择工作区或打开已选工作区。人和 AI 使用相同的 `data`。目录中的 **使用 GlowOS.md** 包含 MCP 接入和命令说明。

## 安装更新

1. 从新提交构建到相同的发布目录并指定一个尚未存在的版本。新版本存放在 `versions/<版本>`。
2. 在发布目录运行 `node launch.mjs activate <版本>`。命令校验整包路径、长度和 SHA-256，然后通过原子替换切换版本指针。
3. 重新打开工作台并重新连接 MCP。已挂接的 Hook 在下一次调用时通过固定入口查询当前版本。
4. 运行 `node launch.mjs doctor` 核对运行包和资料库。使用 `node launch.mjs status` 查看当前和上一版本。

切回上一版本使用 `node launch.mjs rollback`。激活与回退只改变程序指针，个人资料库保留后续更新。此发布格式同一数据结构内切换。遇到将来的数据结构变化时，应另行验证迁移和数据回退。

若构建意外终止，可重新构建。版本存放到位但尚未激活时，先用 `status` 确认再决定激活。锁文件 `.release-lock` 中记录了加锁进程号，检查进程确已退出后可移除遗留锁。

## 维护入口

| 命令 | 用途 |
|---|---|
| `GlowOS.exe --check` | 校验所选版本和已有资料库，不打开页面 |
| `GlowOS.exe --check-window` | 在窗口已关闭、工作区已选时实际载入首页和项目页，随后关闭。0 表示成功，2 表示未配置，3 表示已开窗，4 表示页面未通过 |
| `node launch.mjs ui` | 选择工作区并打开工作台 |
| `node launch.mjs mcp` | stdio MCP 入口 |
| `node launch.mjs hook` | Codex 生命周期事件入口 |
| `node connect.mjs --workspace "<根目录>" plan` | 显示将改动的 Codex 接入设置 |
| `node --test test/glow-build.test.mjs` | 在临时目录复验构建和切换 |

校验清单用于发现本机程序包意外缺漏或更改。发行者身份仍由你信任的源码提交及构建环境确定。
