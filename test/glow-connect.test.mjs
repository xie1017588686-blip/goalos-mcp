import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { connect, fragments } from '../scripts/desktop/connect.mjs'

function fixture(t, { preset, hooks } = {}) {
  const parent = mkdtempSync(path.join(tmpdir(), 'glow Connect 中 '))
  t.after(() => rmSync(parent, { recursive: true, force: true }))
  const workspace = path.join(parent, '工作区')
  const codex = path.join(workspace, '.codex')
  mkdirSync(codex, { recursive: true })
  const launcher = path.join(parent, 'launch.mjs')
  writeFileSync(launcher, '// launch fixture\n')
  const config = path.join(codex, 'config.toml')
  const hookFile = path.join(codex, 'hooks.json')
  if (preset !== undefined) writeFileSync(config, preset)
  if (hooks !== undefined) writeFileSync(hookFile, JSON.stringify(hooks))
  return { invoke: (action, flags) => connect({ action, workspace, launcher, ...flags }),
    codex, config, hookFile, launcher, parent, workspace }
}

test('计划不写入，接入只登记 GlowOS，撤回移除接入器创建的配置', t => {
  const { invoke, codex, config, launcher } = fixture(t)
  const plan = invoke('plan')
  assert.equal(plan.state, 'ready')
  assert.equal(plan.launcherPresent, true)
  assert.equal(existsSync(config), false)
  assert.equal(existsSync(path.join(codex, '.glowos-connect.json')), false)
  assert.equal(invoke('apply').state, 'configured')
  const body = readFileSync(config, 'utf8')
  assert.match(body, /\[mcp_servers\.glowos\]/)
  assert.ok(body.includes(JSON.stringify(launcher)))
  assert.equal(invoke('apply').state, 'configured')
  assert.equal(readFileSync(config, 'utf8'), body)
  assert.equal(invoke('rollback').state, 'removed')
  assert.equal(existsSync(config), false)
  assert.equal(invoke('rollback').state, 'absent')
})

test('简单项目预设保持字节不变，空 Hook 文件无需改动', t => {
  const preset = Buffer.from('\uFEFFsandbox_mode = "workspace-write"\r\n\r\n[agents]\r\nmax_concurrent_threads_per_session = 20\r\n\r\n[sandbox_workspace_write]\r\nnetwork_access = true\r\n')
  const { invoke, config, hookFile } = fixture(t, { preset, hooks: { description: '空定义', hooks: {} } })
  const original = readFileSync(hookFile)
  const result = invoke('apply', { hooks: true })
  assert.equal(result.hookEnabled, true)
  assert.equal(result.hookReview, true)
  const body = readFileSync(config)
  assert.deepEqual(body.subarray(0, preset.length), preset)
  assert.match(body.toString(), /\[\[hooks\.SessionStart\]\][\s\S]+startup\|resume\|clear\|compact\|fork/)
  assert.match(body.toString(), /\[\[hooks\.UserPromptSubmit\]\]/)
  assert.match(body.toString(), /\[\[hooks\.Stop\]\]/)
  assert.deepEqual(readFileSync(hookFile), original)
  assert.equal(invoke('rollback').state, 'removed')
  assert.deepEqual(readFileSync(config), preset)
  assert.deepEqual(readFileSync(hookFile), original)
})

test('任何未知设置走合并片段，计划和撤回均保留原文件', t => {
  const preset = '[mcp_servers.other]\ncommand = "placeholder"\n[mcp_servers.other.env]\nEXAMPLE = "synthetic-private-test"\n'
  const { invoke, config } = fixture(t, { preset })
  for (const action of ['plan', 'apply', 'rollback']) {
    const result = invoke(action, { hooks: true })
    assert.equal(result.state, 'manual')
    assert.doesNotMatch(JSON.stringify(result), /synthetic-private-test/)
    assert.equal(readFileSync(config, 'utf8'), preset)
  }
})

test('已有实际 Hook 时只登记 MCP，并交付 Hook 合并片段', t => {
  const hooks = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'test-existing-hook' }] }] } }
  const { invoke, config, hookFile } = fixture(t, { hooks })
  assert.equal(invoke('plan', { hooks: true }).hooksDeferred, true)
  const result = invoke('apply', { hooks: true })
  assert.equal(result.hooksDeferred, true)
  assert.equal(result.hookReview, false)
  assert.ok(result.hookJson.SessionStart)
  assert.doesNotMatch(readFileSync(config, 'utf8'), /^\[\[hooks\./m)
  assert.deepEqual(JSON.parse(readFileSync(hookFile, 'utf8')), hooks)
  assert.equal(invoke('rollback').state, 'removed')
})

test('撤回前若用户已继续修改配置，原样保留修改', t => {
  const { invoke, config } = fixture(t)
  invoke('apply')
  appendFileSync(config, '\n[custom]\nvalue = 123\n')
  const modified = readFileSync(config)
  assert.equal(invoke('rollback').state, 'manual')
  assert.deepEqual(readFileSync(config), modified)
})

test('拒绝使用联接指向工作区外的配置目录', t => {
  const { workspace, launcher, parent } = fixture(t)
  const alias = path.join(parent, '另一个工作区')
  mkdirSync(alias)
  symlinkSync(path.join(workspace, '.codex'), path.join(alias, '.codex'), process.platform === 'win32' ? 'junction' : 'dir')
  assert.throws(() => connect({ action: 'apply', workspace: alias, launcher }), /普通目录/)
})

test('Windows 命令保留空格、中文和引号，并拒绝 shell 自动展开的路径', () => {
  const node = 'C:\\开发 工具\\node.exe'
  const launcher = "E:\\发布\\GlowOS's 本地版\\launch.mjs"
  const { mcp, hookJson } = fragments({ node, launcher, platform: 'win32', hooks: true })
  assert.ok(mcp.includes(JSON.stringify(launcher)))
  const command = hookJson.UserPromptSubmit[0].hooks[0].command
  assert.equal(command, 'powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -File "E:\\发布\\GlowOS\'s 本地版\\desktop\\GlowHook.ps1" -NodePath "C:\\开发 工具\\node.exe"')
  assert.equal(hookJson.PreToolUse[0].matcher,'^(apply_patch|spawn_agent)$')
  const check=hookJson.PreToolUse[0].hooks[0]
  assert.equal(check.type,'mcp_tool')
  assert.equal(check.server,'glowos')
  assert.equal(check.tool,'check_step')
  assert.deepEqual(Object.keys(check.input).sort(),['cwd','session','tool','turn'])
  assert.doesNotMatch(JSON.stringify(check),/tool_input|command|transcript|prompt/)
  assert.match(fragments({ node,launcher,hooks:true,platform:'win32' }).hookToml,/input = \{ session = "\$\{session_id\}"/)
  assert.throws(() => fragments({ node, launcher: 'E:\\$temp\\launch.mjs', platform: 'win32', hooks: true }), /Windows 命令/)
  assert.doesNotThrow(() => fragments({ node, launcher: 'E:\\$temp\\launch.mjs', platform: 'win32' }))
})
