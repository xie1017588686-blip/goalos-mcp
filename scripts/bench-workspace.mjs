import fs from 'node:fs/promises'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { parseArgs } from 'node:util'

const flags = {
  baseline: { type: 'string' },
  candidate: { type: 'string' },
  scratch: { type: 'string' },
  output: { type: 'string' },
  samples: { type: 'string', default: '36' },
}
const { values } = parseArgs({ options: flags })
if (!values.baseline || !values.candidate || !values.scratch || !values.output) {
  throw Error('Usage: node scripts/bench-workspace.mjs --baseline FOLDER --candidate FOLDER --scratch FOLDER --output FILE [--samples 36]')
}
const sampleCount = Number(values.samples)
if (!Number.isInteger(sampleCount) || sampleCount < 12 || sampleCount > 180) {
  throw Error('--samples must be an integer from 12 to 180')
}
const timeoutMs = 20000
const entryFile = path.join('bin', 'glow.mjs')
const seedThread = '02000000-0000-4000-8000-000000000001'
const readerThread = '02000000-0000-4000-8000-000000000002'
const toolsNeeded = ['new_work', 'remember', 'recall', 'brief']
const suites = [
  { name: '岬口复测', projects: ['青柏试验站', '石桥仓库'], rare: '钨铃校验规程', discarded: '赤铜折页', chosen: '榆木侧道' },
  { name: '竹窗复测', projects: ['南岭展室', '灰鹿馆藏'], rare: '青纹孔距规程', discarded: '青瓷翻门', chosen: '松木天井' },
  { name: '风廊复测', projects: ['山鹊档案室', '江湾码头'], rare: '雁纹网版规程', discarded: '金箔天幕', chosen: '苔径平台' },
]
const numbers = [
  { words: ['100 倍', '一百倍', '100×'], delay: '42', ram: '30' },
  { words: ['80 倍', '八十倍', '80x'], delay: '43', ram: '31' },
  { words: ['60 倍', '六十倍', '60×'], delay: '44', ram: '32' },
]
const ruleKinds = ['progress', 'note', 'evidence', 'idea', 'decision', 'reject', 'goal']

function timeStatistics(samples, decimals = 3) {
  const sorted = [...samples].sort((a, b) => a - b)
  if (!sorted.length) return null
  function percentile(p) {
    return Number(sorted[Math.ceil(p * sorted.length) - 1].toFixed(decimals))
  }
  return { p50: percentile(0.5), p95: percentile(0.95), max: percentile(1) }
}

async function versionFolder(folder) {
  const resolved = await fs.realpath(folder)
  const entry = path.join(resolved, entryFile)
  if (!(await fs.stat(entry)).isFile()) throw Error('Missing ' + entryFile + ' in ' + resolved)
  return { entry, name: path.basename(resolved) }
}

function isolatedEnvironment(folder) {
  const allowed = new Set(['SYSTEMROOT', 'WINDIR', 'SYSTEMDRIVE', 'COMSPEC', 'PATH', 'PATHEXT', 'PROGRAMFILES', 'PROGRAMFILES(X86)'])
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => allowed.has(name.toUpperCase())))
  return { ...env, TEMP: folder, TMP: folder, TMPDIR: folder, HOME: folder, USERPROFILE: folder, APPDATA: folder, LOCALAPPDATA: folder }
}

function launch(version, cwd, args) {
  const child = spawn(process.execPath, [version.entry, ...args], {
    cwd, env: isolatedEnvironment(cwd), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
  })
  let detail = ''
  let output = ''
  child.stderr.setEncoding('utf8').on('data', chunk => { detail = (detail + chunk).slice(-1500) })
  child.stdin.on('error', () => {})
  const done = new Promise(resolve => {
    child.once('close', (code, signal) => resolve({ code, signal }))
    child.once('error', error => resolve({ code: -1, error: error.message }))
  })
  function diagnostics() { return detail.trim() }
  return { child, done, diagnostics, capture() {
    child.stdout.setEncoding('utf8').on('data', chunk => { output = (output + chunk).slice(-8192) })
    return () => output
  } }
}

function bounded(promise, ms, onTimeout, operation) {
  let timer
  return Promise.race([promise, new Promise((_, reject) => {
    timer = setTimeout(() => {
      onTimeout()
      reject(Error(operation + ' timed out after ' + ms + ' ms'))
    }, ms)
  })]).finally(() => clearTimeout(timer))
}

async function init(version, layout) {
  const proc = launch(version, layout.workspace, ['init', '--home', layout.data, '--root', layout.workspace])
  proc.capture()
  proc.child.stdin.end()
  const result = await bounded(proc.done, timeoutMs, () => proc.child.kill(), 'init')
  if (result.code !== 0) throw Error('Could not initialize ' + version.name + ': ' + (result.error ?? proc.diagnostics()))
}

async function connect(version, layout, thread) {
  const start = performance.now()
  const proc = launch(version, layout.workspace, ['mcp', '--home', layout.data])
  const lines = createInterface({ input: proc.child.stdout, crlfDelay: Infinity })
  const pending = new Map()
  let id = 0
  let ended = false
  function failAll(error) {
    ended = true
    for (const item of pending.values()) item.reject(error)
    pending.clear()
  }
  lines.on('line', line => {
    try {
      const reply = JSON.parse(line)
      const item = pending.get(reply.id)
      if (!item) return
      pending.delete(reply.id)
      if (reply.error) item.reject(Error(reply.error.message ?? 'RPC error'))
      else item.resolve({ payload: reply.result, bytes: Buffer.byteLength(line, 'utf8') + 1 })
    } catch (error) {
      failAll(Error('Invalid MCP reply: ' + error.message))
    }
  })
  proc.done.then(result => {
    failAll(Error('MCP process ended: ' + (result.error ?? result.code ?? result.signal) + ' ' + proc.diagnostics()))
  })
  function send(message) {
    if (ended || !proc.child.stdin.writable) throw Error('MCP process is not accepting requests')
    proc.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
  }
  function rpc(method, params = {}) {
    const seq = ++id
    const promise = new Promise((resolve, reject) => {
      pending.set(seq, { resolve, reject })
      try { send({ id: seq, method, params }) }
      catch (error) { pending.delete(seq); reject(error) }
    })
    return bounded(promise, timeoutMs, () => proc.child.kill(), method)
  }
  async function close() {
    proc.child.stdin.end()
    await bounded(proc.done, 5000, () => proc.child.kill(), 'MCP shutdown')
    lines.close()
  }
  try {
    const { payload: ready } = await rpc('initialize', {
      protocolVersion: '2025-06-18',
      clientInfo: { name: 'glow-workspace-benchmark', version: '1' },
      capabilities: {},
    })
    if (!ready?.serverInfo?.version) throw Error('MCP initialize omitted the server version')
    send({ method: 'notifications/initialized' })
    const { payload: advertised } = await rpc('tools/list')
    const names = new Set(advertised?.tools?.map(tool => tool.name))
    for (const name of toolsNeeded) if (!names.has(name)) throw Error('MCP did not advertise ' + name)
    return {
      version: ready.serverInfo.version,
      startedMs: Number((performance.now() - start).toFixed(3)),
      close,
      async call(name, args) {
        const sent = performance.now()
        const result = await rpc('tools/call', {
          name, arguments: args, _meta: { threadId: thread },
        })
        const body = result.payload?.content?.find(item => item.type === 'text')?.text
        if (result.payload?.isError || !body) throw Error(body ?? ('MCP returned no content for ' + name))
        const value = JSON.parse(body)
        return { value, elapsedMs: performance.now() - sent, bytes: result.bytes }
      },
    }
  } catch (error) {
    await close()
    throw error
  }
}

function fixtureClock(year, offset = 0) {
  return new Date(Date.UTC(year, 2, 1, 0, 0, offset)).toISOString()
}

async function prepareFixture(version, layout) {
  await init(version, layout)
  const session = await connect(version, layout, seedThread)
  const variants = []
  let events = 0
  async function record(work, fields) {
    const { value } = await session.call('remember', { work, ...fields })
    if (!value?.id) throw Error('The seed response did not identify a record')
    events++
    return value.id
  }
  try {
    for (const [index, example] of suites.entries()) {
      const rule = numbers[index]
      for (const project of example.projects) {
        const { value: work } = await session.call('new_work', { project, title: example.name })
        const rareId = await record(work.id, {
          kind: 'decision', occurred: fixtureClock(2022, 0), title: '长期采用' + example.rare,
          body: '遇到检测异常先回查原件，再走手工复核。现场签字继续有效。',
        })
        const draftId = await record(work.id, {
          kind: 'decision', occurred: fixtureClock(2022, 1), title: '试用' + example.discarded + '办理入场',
          body: '开门前先做两轮走查。',
        })
        const rejectId = await record(work.id, {
          kind: 'reject', occurred: fixtureClock(2022, 2), title: '否决旧入口并改走' + example.chosen,
          body: '旧入口妨碍访客绕行。先按现场测量另开通道。',
          reason: '旧入口会把展台后的连接线挡住。', keep: '访客无障碍通行仍须保留。', replaces: draftId,
        })
        const numericId = await record(work.id, {
          kind: 'goal', occurred: fixtureClock(2022, 3), title: '让性能目标能在换会话后查回',
          body: '冷库索引争取提速 ' + rule.words[0] + '。常用查询 P95 控制在 ' + rule.delay +
            ' 毫秒，空闲占用保持在 ' + rule.ram + ' MiB 以内。接手时要能找到这些要求。',
        })
        const commonId = await record(work.id, {
          kind: 'decision', occurred: fixtureClock(2022, 4), title: example.name + '回件留档',
          body: '复测验收以收件后确认签字为准。保留原单。',
        })
        variants.push({ ...example, ...rule, project, work: work.id, rareId, draftId, rejectId, numericId, commonId })
        for (let j = 0; j < 42; j++) {
          await record(work.id, {
            kind: ruleKinds[j % ruleKinds.length], occurred: fixtureClock(2025, j),
            title: '第 ' + (j + 1) + ' 项例行场地复核',
            body: '事项逐项签收、检查工作区、归档单据。范围以本次季度通行演练为准。',
          })
        }
      }
    }
    for (let i = 0; i < 80; i++) {
      const { value: work } = await session.call('new_work', {
        title: '归档例行确认 ' + (i + 1),
        project: '模拟资料组 ' + (i % 9 + 1),
      })
      for (let j = 0; j < 12; j++) {
        await record(work.id, {
          kind: ruleKinds[j % ruleKinds.length], occurred: fixtureClock(2025, j),
          title: '档案第 ' + (j + 1) + ' 次登记',
          body: '处理例行回件、确认记录、核对时间。这里登记工作区例行签收范围。',
        })
      }
    }
    return { works: 80 + variants.length, events, variants }
  } finally {
    await session.close()
  }
}

function eventRows(value) {
  const found = []
  const walked = new Set()
  function visit(item) {
    if (!item || typeof item !== 'object' || walked.has(item)) return
    walked.add(item)
    if (typeof item.id === 'string' && typeof item.kind === 'string' && typeof item.title === 'string') {
      found.push(item)
    }
    for (const [name, child] of Object.entries(item)) {
      if (['refs', 'replaces', 'proof', 'replacedBy', 'previous', 'changedBasis', 'references'].includes(name)) continue
      visit(child)
    }
  }
  visit(value)
  return found
}

function textFrom(row) {
  return [row.title, row.body, row.text, row.reason, row.keep, row.next, row.summary, row.quote]
    .filter(value => typeof value === 'string').join(' ')
}

function scoped(variant, query, op) {
  return { work: variant.work, query, ...(op === 'recall' ? { budget: 3500 } : { limit: 9 }) }
}

const variantsOf = (fixture, i) => fixture.variants[i % fixture.variants.length]
const leadIns = ['想查下', '我们说的', '重新看', '你记得', '还有', '上次提过']
const observation = (reason, expected, observed = {}) => ({ reason, expected, observed })

function evidenceCheck(value, variant, id, check) {
  const expected = { project: variant.project, work: variant.name, event: id }
  if (value.work?.id !== variant.work || value.ambiguous === true) {
    return observation('wrong-work', expected, { work: value.work?.title, project: value.work?.project, ambiguous: value.ambiguous })
  }
  const rows = eventRows(value)
  const current = rows.filter(row => row.id === id && !['past', 'withdrawn', 'planned', 'expired'].includes(row.state))
  if (!current.length) {
    return observation('target-evidence-missing', expected, {
      records: rows.length, firstTitle: rows[0]?.title, targetListedAs: rows.find(row => row.id === id)?.state,
    })
  }
  if (check && !current.some(check)) return observation('target-evidence-incomplete', expected, { records: rows.length })
}

function cases() {
  const list = []
  for (const op of ['recall', 'brief']) {
    list.push({
      key: op + '-rare-old-decision', op,
      request: (variant, i) => scoped(variant, leadIns[i % 6] + variant.rare + '还适用吗', op),
      verify: (value, variant) => evidenceCheck(value, variant, variant.rareId, row => row.kind === 'decision'),
    })
    list.push({
      key: op + '-original-words-find-rejection', op,
      request: (variant, i) => scoped(variant, leadIns[i % 6] + '为什么放弃' + variant.discarded, op),
      verify(value, variant) {
        const issue = evidenceCheck(value, variant, variant.rejectId,
          row => row.kind === 'reject' && textFrom(row).includes(variant.chosen))
        if (issue) return issue
        const old = eventRows(value).find(row => row.id === variant.draftId && !['past', 'withdrawn', 'expired'].includes(row.state))
        if (old) return observation('rejected-draft-presented-as-current', { project: variant.project, valid: variant.rejectId }, { stale: old.id })
      },
    })
    list.push({
      key: op + '-spoken-numeric-goal', op,
      request: (variant, i) => {
        const form = Math.floor(i / 6) % 3
        const word = variant.words[form]
        const question = [
          '原来的性能目标' + word + '和内存要求还在吗',
          '你记得我说过快' + word + '这件事吗',
          '之前快' + word + '那句还能查到吗',
        ][form]
        return scoped(variant, question, op)
      },
      verify(value, variant) {
        return evidenceCheck(value, variant, variant.numericId, row => {
          const words = textFrom(row).replace(/\s+/g, '')
          return row.kind === 'goal' && words.includes(variant.words[0].replace(/\s+/g, '')) &&
            words.includes(variant.delay + '毫秒') && words.includes(variant.ram + 'MiB')
        })
      },
    })
    list.push({
      key: op + '-explicit-project-with-homonym', op,
      request: (variant, i) => {
        const query = leadIns[i % 6] + variant.project + '的' + variant.name + '回件留档'
        return op === 'brief' ? scoped(variant, query, op) : { query, budget: 3500 }
      },
      verify: (value, variant) => evidenceCheck(value, variant, variant.commonId),
    })
  }
  list.push({
    key: 'recall-project-ambiguity', op: 'recall',
    request: (variant, i) => ({ query: leadIns[i % 6] + variant.name + '回件留档', budget: 3500 }),
    verify(value, variant) {
      const matches = new Set(value.matches?.map(item => item.project))
      if (value.ambiguous !== true || variant.projects.some(project => !matches.has(project))) {
        return observation('homonym-not-disambiguated', { projects: variant.projects },
          { selected: value.work?.project, ambiguous: value.ambiguous, matches: [...matches] })
      }
    },
  })
  return list
}

const workload = cases()
const [baseline, candidate] = await Promise.all([versionFolder(values.baseline), versionFolder(values.candidate)])
const scratch = path.resolve(values.scratch)
const destination = path.resolve(values.output)
const existingOutput = await fs.stat(destination).catch(error => {
  if (error.code==='ENOENT') return null
  throw error
})
if (existingOutput) throw Error('Output already exists: ' + destination)
await fs.mkdir(scratch, { recursive: true })
const root = await fs.mkdtemp(path.join(scratch, 'glow-workspace-mcp-'))
const layouts = Object.fromEntries(['baseline', 'candidate'].map(role => [role, {
  workspace: path.join(root, role, 'workspace'),
  data: path.join(root, role, 'fixture-data'),
}]))
for (const layout of Object.values(layouts)) {
  await fs.mkdir(layout.workspace, { recursive: true })
  await fs.writeFile(path.join(layout.workspace, '工作入口.md'), '# 回件测试记录\n\n这里的工位资料均为合成测试。遇到同名项目时先核对项目名称。\n', { flag: 'wx' })
}
const fixtures = {}
fixtures.baseline = await prepareFixture(baseline, layouts.baseline)
fixtures.candidate = await prepareFixture(candidate, layouts.candidate)
const sessions = {}
const comparisons = []
const byTool = { recall: { baseline: [], candidate: [] }, brief: { baseline: [], candidate: [] } }
async function trial(session, spec, arguments_) {
  try { return await session.call(spec.op, arguments_) }
  catch (error) { return { fault: error.message } }
}
try {
  sessions.baseline = await connect(baseline, layouts.baseline, readerThread)
  sessions.candidate = await connect(candidate, layouts.candidate, readerThread)
  for (const spec of workload) {
    const metrics = Object.fromEntries(['baseline', 'candidate'].map(role => [role, {
      times: [], bytes: [], successfulTimes: [], misses: 0, faults: 0, examples: [],
    }]))
    for (let i = 0; i < 6; i++) {
      for (const role of ['baseline', 'candidate']) {
        const arg = spec.request(variantsOf(fixtures[role], i), i)
        const warm = await trial(sessions[role], spec, arg)
        if (warm.fault) throw Error('MCP warmup failed in ' + role + ' ' + spec.key + ': ' + warm.fault)
      }
    }
    for (let i = 0; i < sampleCount; i++) {
      const order = i % 2 === 0 ? ['baseline', 'candidate'] : ['candidate', 'baseline']
      for (const role of order) {
        const item = variantsOf(fixtures[role], i)
        const args = spec.request(item, i)
        const result = await trial(sessions[role], spec, args)
        const row = metrics[role]
        if (result.fault) {
          row.faults++
          if (row.examples.length < 3) row.examples.push({ query: args.query, reason: 'mcp-fault', detail: result.fault })
          continue
        }
        row.times.push(result.elapsedMs)
        row.bytes.push(result.bytes)
        byTool[spec.op][role].push(result.elapsedMs)
        const miss = spec.verify(result.value, item)
        if (miss) {
          row.misses++
          if (row.examples.length < 3) row.examples.push({ query: args.query, elapsedMs: Number(result.elapsedMs.toFixed(3)), ...miss })
        } else row.successfulTimes.push(result.elapsedMs)
      }
    }
    const summary = row => ({
      transportReplies: row.times.length,
      misses: row.misses,
      faults: row.faults,
      correct: row.successfulTimes.length,
      responseMs: timeStatistics(row.times),
      correctOnlyMs: timeStatistics(row.successfulTimes),
      responseBytes: timeStatistics(row.bytes, 0),
      missExamples: row.examples,
    })
    const a = summary(metrics.baseline)
    const b = summary(metrics.candidate)
    comparisons.push({ case: spec.key, operation: spec.op, baseline: a, candidate: b })
  }
} finally {
  await Promise.allSettled(Object.values(sessions).map(item => item.close()))
}
const entries = {}
for (const role of ['baseline', 'candidate']) {
  const { works, events } = fixtures[role]
  entries[role] = {
    version: sessions[role].version,
    folder: role === 'baseline' ? baseline.name : candidate.name,
    works, events, initializeAndListMs: sessions[role].startedMs,
    databaseBytes: (await fs.stat(path.join(layouts[role].data, 'library.sqlite'))).size,
  }
}
const counterexample = comparisons.find(item => item.baseline.misses > 0 && item.baseline.transportReplies > 0)
  ?? comparisons.find(item => item.candidate.misses > 0 && item.candidate.transportReplies > 0)
const toolLatency = Object.fromEntries(Object.entries(byTool).map(([tool, parts]) => [
  tool, Object.fromEntries(Object.entries(parts).map(([role, samples]) => [
    role, { replies: samples.length, responseMs: timeStatistics(samples) },
  ])),
]))
const output = {
  platform: process.platform,
  node: process.version,
  samplesPerCase: sampleCount,
  protocol: 'Fresh workspace and synthetic records per version. Separate writer and reader processes. Timed JSON-RPC on an initialized stdio MCP connection through the version’s own entry. Includes JSON and pipe transit, excludes process launch, model inference and UI. Six warmups per case, version order alternates for timed rounds.',
  note: 'Unsuccessful assertions count in response timing when the transport succeeded. Read success and data accuracy separately. No automatic cleanup of fixture files.',
  editions: entries,
  outputByTool: toolLatency,
  comparisons,
  optimisticClaimCounterexample: counterexample ? {
    case: counterexample.case, baseline: counterexample.baseline, candidate: counterexample.candidate,
  } : null,
}
await fs.mkdir(path.dirname(destination), { recursive: true })
await fs.writeFile(destination, JSON.stringify(output, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' })
console.log(JSON.stringify({ output: destination, lab: root, editions: entries, toolLatency, counterexample: counterexample?.case ?? null }))
