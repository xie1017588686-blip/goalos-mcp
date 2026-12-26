import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync,
  realpathSync, renameSync, unlinkSync, writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SessionStart = 'startup|resume|clear|compact|fork'
const adapterFile = '.glowos-connect.json'
const configFile = 'config.toml'
const regular = st => Boolean(st?.isFile() && st.nlink === 1n)
const info = target => lstatSync(target, { bigint: true, throwIfNoEntry: false })
const identity = info => info && [
  info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs, info.nlink,
].map(String).join('/')
const samePath = (a, b) => path.relative(a, b) === ''
const digest = body => createHash('sha256').update(body).digest('hex')
const toml = value => JSON.stringify(value).replace(/\x7f/g, '\\u007F')
const shQuote = text => "'" + text.replaceAll("'", "'\"'\"'") + "'"

function hookGroups(node, launcher, platform) {
  let command = shQuote(node) + ' ' + shQuote(launcher) + ' hook'
  if (platform === 'win32') {
    if (/[%!$`"\x00-\x1f]/.test(node + launcher)) {
      throw new Error('Hook 路径不可包含 Windows 命令会展开的字符。可单独接入 MCP。')
    }
    const bridge = path.win32.join(path.win32.dirname(launcher),'desktop','GlowHook.ps1')
    // -File keeps both paths as literal arguments. The bridge forwards raw
    // bytes through pipes, starts the worker without a console and reaps it.
    command = 'powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -File "' +
      bridge + '" -NodePath "' + node + '"'
  }
  const groups=Object.fromEntries(['SessionStart','UserPromptSubmit','Stop'].map(event => [
    event,
    [{ ...(event === 'SessionStart' && { matcher: SessionStart }), hooks: [{
      type: 'command', command, timeout: 3,
      ...(event !== 'Stop' && { additionalContextLimit: 1600 }),
    }] }],
  ]))
  // Use the established connection for the hot path. Never project tool_input
  // or the user's prompt. A missing connection is not an authorization signal.
  groups.PreToolUse=[{matcher:'^(apply_patch|spawn_agent)$',hooks:[{
    type:'mcp_tool',server:'glowos',tool:'check_step',timeout:2,
    input:{session:'${session_id}',turn:'${turn_id}',tool:'${tool_name}',cwd:'${cwd}'}
  }]}]
  return groups
}

function tomlArgument(value) {
  if(typeof value!=='object'||value===null)return toml(value)
  return '{ '+Object.entries(value).map(([k,v])=>k+' = '+toml(v)).join(', ')+' }'
}
function renderHooks(groups) {
  return Object.entries(groups).map(([event, [group]]) => [
    '[[hooks.' + event + ']]',
    ...(group.matcher ? ['matcher = ' + toml(group.matcher)] : []),
    '[[hooks.' + event + '.hooks]]',
    ...Object.entries(group.hooks[0]).map(([key, value]) => key + ' = ' + tomlArgument(value)),
  ].join('\n')).join('\n\n')
}

// data/glow.json is separate. The renderer needs no host configuration.
export function fragments({ launcher, node, hooks = false, platform = process.platform }) {
  const entries = [
    ['command', node],
    ['args', [launcher, 'mcp']],
    ['startup_timeout_sec', 10],
  ]
  const mcp = '[mcp_servers.glowos]\n' +
    entries.map(([key, value]) => key + ' = ' + toml(value)).join('\n') + '\n'
  const once = 'mcp_servers.glowos={' +
    entries.map(([key, value]) => key + '=' + toml(value)).join(', ') + '}'
  if (!hooks) return { mcp, once }
  const hookJson = hookGroups(node, launcher, platform)
  return { mcp, once, hookToml: renderHooks(hookJson) + '\n', hookJson }
}

function projectDirectory(workspace) {
  if (!workspace || !path.isAbsolute(workspace)) throw new Error('--workspace 需要工作区绝对路径')
  const root = realpathSync(workspace)
  if (!info(root)?.isDirectory()) throw new Error('请选择已有的工作区目录')
  const directory = path.join(root, '.codex')
  const found = info(directory)
  if (found && (!found.isDirectory() || !samePath(realpathSync(directory), directory))) {
    throw new Error('.codex 需要是工作区内的普通目录')
  }
  return directory
}

function readReceipt(target) {
  const found = info(target)
  if (!regular(found) || found.size > 4096n) return null
  try {
    const record = JSON.parse(readFileSync(target, 'utf8'))
    if (record.type === 'glowos-project-connect' && record.version === 1 &&
        /^(?:-?\d+\/){5}1$/.test(record.config) &&
        Number.isSafeInteger(record.prefix) && record.prefix >= 0 && record.prefix <= 2048 &&
        /^[a-f0-9]{64}$/.test(record.sha256)) return record
  } catch { /* An interrupted write or unrecognized receipt needs manual review. */ }
  return null
}

// Recognize the small workspace preset verbatim. Other keys, comments and
// TOML syntax require manual merge. No incumbent content leaves this function.
function existingPreset(target, stat) {
  if (!stat) return Buffer.alloc(0)
  if (!regular(stat) || stat.size === 0n || stat.size > 2048n) return null
  const prior = readFileSync(target)
  if (identity(info(target)) !== identity(stat)) return null
  const accepted = {
    '': { sandbox_mode: /^"(?:workspace-write|read-only|danger-full-access)"$/ },
    agents: {
      max_concurrent_threads_per_session: /^[1-9][0-9]{0,2}$/,
      max_threads: /^[1-9][0-9]{0,2}$/,
      max_depth: /^[1-9][0-9]{0,2}$/,
    },
    sandbox_workspace_write: { network_access: /^(?:true|false)$/ },
  }
  let section = ''
  const seen = new Set()
  for (const line of prior.toString('utf8').replace(/^\uFEFF/, '').split(/\r?\n/)) {
    if (!line.trim()) continue
    const header = /^\s*\[(agents|sandbox_workspace_write)\]\s*$/.exec(line)
    if (header) {
      section = header[1]
      if (seen.has(section)) return null
      seen.add(section)
      continue
    }
    const field = /^\s*([a-z_]+)\s*=\s*(.*?)\s*$/.exec(line)
    if (!field || !Object.hasOwn(accepted[section], field[1]) ||
        !accepted[section][field[1]].test(field[2])) return null
    const key = section + '.' + field[1]
    if (seen.has(key)) return null
    seen.add(key)
  }
  return prior
}

function emptyHookPreset(target) {
  const found = info(target)
  if (!found) return true
  if (!regular(found) || found.size > 1024n) return false
  try {
    const { description, hooks, ...other } = JSON.parse(readFileSync(target, 'utf8').replace(/^\uFEFF/, ''))
    return identity(info(target)) === identity(found) && !Object.keys(other).length &&
      (description === undefined || typeof description === 'string') && hooks &&
      typeof hooks === 'object' && !Array.isArray(hooks) &&
      Object.values(hooks).every(groups => Array.isArray(groups) && !groups.length)
  } catch { return false }
}

function publishConfig(target, body, prior) {
  const staging = path.join(path.dirname(target), '.' + randomUUID() + '.glowos.tmp')
  const fd = openSync(staging, 'wx', prior ? Number(prior.mode & 0o777n) : 0o600)
  try {
    try {
      writeFileSync(fd, body)
      fsyncSync(fd)
    } finally { closeSync(fd) }
    if (identity(info(target)) !== identity(prior)) throw new Error('配置在接入期间发生变化')
    // The preset has already been validated. Other files use exclusive creation.
    if (prior) renameSync(staging, target)
    else linkSync(staging, target)
  } finally { if (info(staging)) unlinkSync(staging) }
}

export function connect({
  action = 'plan', workspace, hooks = false, node = process.execPath,
  launcher = process.env.GLOWOS_RELEASE_ROOT
    ? path.resolve(process.env.GLOWOS_RELEASE_ROOT, 'launch.mjs')
    : fileURLToPath(new URL('./launch.mjs', import.meta.url)),
} = {}) {
  if (!['plan', 'apply', 'rollback'].includes(action)) throw new Error('请选择 plan、apply 或 rollback')
  const directory = projectDirectory(workspace)
  const config = path.join(directory, configFile)
  const receipt = path.join(directory, adapterFile)
  const hookConfig = path.join(directory, 'hooks.json')
  const owned = readReceipt(receipt)
  const current = info(config)

  if (action === 'rollback') {
    if (!current && !info(receipt)) return { state: 'absent', config }
    if (!owned || (current && identity(current) !== owned.config)) {
      return { state: 'manual', config, reason: '现有文件没有可核对的接入记录，或已被修改。请通过宿主撤下 GlowOS 条目。' }
    }
    projectDirectory(workspace)
    if (current) {
      const body = readFileSync(config)
      if (digest(body) !== owned.sha256 || identity(info(config)) !== owned.config) {
        throw new Error('配置在撤回时发生变化')
      }
      if (owned.prefix) publishConfig(config, body.subarray(0, owned.prefix), current)
      else unlinkSync(config)
    } else if (owned.prefix) {
      return { state: 'manual', config, reason: '原配置已经被移除，接入记录无法恢复其原文。' }
    }
    unlinkSync(receipt)
    return { state: 'removed', config }
  }

  const options = fragments({ launcher, node, hooks })
  const base = { config, hookConfig, ...options }
  if (owned && current && identity(current) === owned.config) {
    return {
      ...base, state: 'configured', hookEnabled: owned.hooks, hookReview: owned.hooks,
      hooksDeferred: hooks && !owned.hooks,
    }
  }
  const prior = info(receipt) ? null : existingPreset(config, current)
  if (!prior) {
    return { ...base, state: 'manual', reason: '工作区已经有配置。请把 MCP 和可选 Hook 片段合入宿主现有定义。' }
  }
  const launcherPresent = regular(info(launcher))
  const useHooks = hooks && emptyHookPreset(hookConfig)
  const hooksDeferred = hooks && !useHooks
  if (action === 'plan') return { ...base, state: 'ready', launcherPresent, hooksDeferred }
  if (!launcherPresent) throw new Error('找不到发布目录中的 launch.mjs')
  if (!info(directory)) {
    try { mkdirSync(directory) } catch (error) { if (error.code !== 'EEXIST') throw error }
  }
  projectDirectory(workspace)
  const fd = openSync(receipt, 'wx', 0o600)
  let wroteConfig
  try {
    if (useHooks && !emptyHookPreset(hookConfig)) throw new Error('Hook 定义在接入期间发生变化')
    const banner = '\n# GlowOS 项目级接入配置\n# 本机路径，请保留在本地。\n\n'
    const appendix = banner + options.mcp + (useHooks ? '\n' + options.hookToml : '')
    const body = Buffer.concat([prior, Buffer.from(appendix)])
    publishConfig(config, body, current)
    wroteConfig = identity(info(config))
    writeFileSync(fd, JSON.stringify({
      type: 'glowos-project-connect', version: 1, config: wroteConfig,
      hooks: useHooks, prefix: prior.length, sha256: digest(body),
    }) + '\n')
    fsyncSync(fd)
  } catch (error) {
    closeSync(fd)
    if (wroteConfig && identity(info(config)) === wroteConfig) {
      if (current) publishConfig(config, prior, info(config))
      else unlinkSync(config)
    }
    if (!wroteConfig || !info(config) || identity(info(config)) !== wroteConfig) unlinkSync(receipt)
    throw error
  }
  closeSync(fd)
  return { ...base, state: 'configured', hookEnabled: useHooks, hookReview: useHooks, hooksDeferred }
}

function cli(args) {
  let action
  let workspace
  let hooks = false
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--help' || arg === '-h') {
      console.log('node connect.mjs --workspace <绝对路径> [--hooks] [plan|apply|rollback]')
      return
    }
    if (arg === '--workspace' && workspace === undefined) workspace = args[++i]
    else if (arg === '--hooks' && !hooks) hooks = true
    else if (!action && ['plan', 'apply', 'rollback'].includes(arg)) action = arg
    else throw new Error('无法识别的接入命令。使用 --help 查看用法。')
  }
  const result = connect({ action, workspace, hooks })
  console.log(JSON.stringify(result, null, 2))
  if (action !== 'plan' && action !== undefined && result.state === 'manual') process.exitCode = 2
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { cli(process.argv.slice(2)) }
  catch (error) { console.error(error.message); process.exitCode = 1 }
}
