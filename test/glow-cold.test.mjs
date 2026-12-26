import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const program = fileURLToPath(new URL('../bin/glow.mjs', import.meta.url))
const launch = (args, input) => {
  const proc = spawnSync(process.execPath, ['--no-warnings', program, ...args], {
    input, encoding: 'utf8', timeout: 12_000, windowsHide: true,
  })
  assert.ifError(proc.error)
  assert.equal(proc.status, 0, proc.stderr)
  return proc.stdout.trim().split(/[\r\n]+/).map(line => JSON.parse(line))
}

function workplace(t) {
  const temp = realpathSync(tmpdir())
  const base = mkdtempSync(path.join(temp, 'glow-cold-'))
  const cleanup = []
  t.after(async () => {
    for (const stop of cleanup) await stop()
    assert.equal(path.dirname(realpathSync(base)), temp)
    assert.match(path.basename(base), /^glow-cold-[a-zA-Z0-9]+$/)
    rmSync(base, { recursive: true })
  })
  const root = path.join(base, '隔离工作区')
  const home = path.join(base, '本地资料')
  mkdirSync(root)
  const source = path.join(root, '山火年鉴', '文档', '任务记录', '鸟类观察图录')
  mkdirSync(source, { recursive: true })
  const original = '# 鸟类观察图录\n\n印刷所要求木浆纸，规格 210 × 148 毫米。\n'
  const readme = path.join(source, 'README.md')
  writeFileSync(readme, original)
  const [health] = launch(['init', '--home', home, '--root', root])
  assert.equal(health.counts.task, 1)

  // Each round opens a fresh MCP server. The test closes stdin and waits for it
  // to exit before sending anything else. No model transcript or process-local
  // state can explain a successful cold read.
  function exchange(entries) {
    const messages = [
      { id: 1, method: 'initialize', params: {
        protocolVersion: '2025-06-18', capabilities: {},
        clientInfo: { name: 'fresh-reader', version: '1' },
      } },
      { method: 'notifications/initialized' },
      ...entries.map((entry, index) => ({ id: index + 2, ...entry })),
    ]
    const replies = launch(['mcp', '--home', home],
      messages.map(message => JSON.stringify({ jsonrpc: '2.0', ...message })).join('\n') + '\n')
    assert.equal(replies.shift().result.serverInfo.name, 'glowos')
    assert.equal(replies.length, entries.length)
    return replies.map(({ result, error }) => {
      assert.ifError(error)
      return result.content
        ? { error: result.isError ? result.content[0].text : undefined,
            data: result.isError ? undefined : JSON.parse(result.content[0].text) }
        : { data: result }
    })
  }
  const tools = exchange([{ method: 'tools/list' }])[0].data.tools
  const catalog = new Set(tools.map(tool => tool.name))
  const raw = (name, args) => {
    assert.ok(catalog.has(name), `公开接口 ${name}`)
    return exchange([{ method: 'tools/call', params: { name, arguments: args } }])[0]
  }
  const call = (name, args = {}) => {
    const { data, error } = raw(name, args)
    assert.ifError(error)
    return data
  }
  return { call, raw, readme, original, home, cleanup }
}

test('重开进程并用口语找回驳回、转向、保留项和原件', t => {
  const { call, raw, readme, original } = workplace(t)

  // A bookstore will print an autumn field guide. A proposed point map is
  // rejected because it would expose vulnerable birds. The replacement is a
  // monthly overview. Existing print specifications are to be kept.
  const [folder] = call('library', { category: 'task', query: '鸟类观察图录' }).items
  const work = folder.id
  const thread = '7a6808d9db63e6d28eb7aaf0'
  const input = call('compose', { query: '跟我接着看看鸟类观察图录那份，印刷前到底要保住什么？', work })
  assert.equal(input.evidence.work.id, work)
  assert.ok(input.checks.length > 0)
  assert.deepEqual(call('timeline', { work }).items, [], '编排不替用户写入决定')
  const quote = call('remember', {
    work, thread, kind: 'quote', title: '合作方的印刷要求',
    body: '纸张和开本按印刷所原说明，过稿前不要动。',
    source: 'README.md 第 3 行', request: 'autumn-quote',
  })
  const goal = call('remember', {
    work, thread, kind: 'goal', title: '交付秋季鸟类观察图录',
    body: '让参与年鉴的书店可以在出版前确认内页安排。',
    refs: [quote.id],
  })
  const proposal = call('remember', {
    work, thread, kind: 'idea', title: '建议用地点点位地图',
    body: '根据观察点为章节排序，读者可按地理位置翻看。',
  })
  const reject = call('remember', {
    work, thread, kind: 'reject', title: '驳回地点点位地图',
    reason: '精确坐标会暴露稀有鸟的栖息位置。',
    keep: '保留印刷所原定 210 × 148 毫米开本和木浆纸。',
    refs: [quote.id], replaces: proposal.id,
  })
  const change = call('remember', {
    work, thread, kind: 'change', title: '改用按月份编排',
    body: '用月份概览，不展示地点坐标。',
    next: '先让书店试读九月和十月两页，再付印。',
    refs: [reject.id],
  })

  const fresh = call('recall', { query: '鸟类观察图录那个点位地图当时为什么让你撤了？现在接下来怎么走？', budget: 2300 })
  assert.equal(fresh.work.id, work)
  assert.equal(fresh.ambiguous, false)
  assert.ok(JSON.stringify(fresh).length <= 2300)
  assert.ok(fresh.items.some(event => event.id === reject.id), JSON.stringify(fresh.items))
  assert.ok(fresh.items.some(event => event.id === change.id), JSON.stringify(fresh.items))
  const reason = call('open_record', { id: reject.id })
  assert.equal(reason.previous.id, proposal.id)
  assert.equal(reason.reason, '精确坐标会暴露稀有鸟的栖息位置。')
  assert.match(reason.keep, /210 × 148 毫米/)
  assert.equal(reason.references[0].id, quote.id)
  assert.equal(call('open_record', { id: proposal.id }).state, 'past')
  assert.ok(call('timeline', { work, active: true }).items.some(event => event.id === goal.id))
  const resumed = call('recall', { thread, budget: 1500 })
  assert.equal(resumed.work.id, work)
  assert.ok(resumed.items.some(event => event.id === change.id))
  const document = call('open_document', { work, document: 'README.md', limit: 8 })
  const continuation = call('open_document', { work, document: 'README.md', offset: document.nextOffset, sha256: document.sha256 })
  assert.equal(document.text + continuation.text, original)
  assert.equal(readFileSync(readme, 'utf8'), original)
  writeFileSync(readme, original.replace('木浆纸', '再生纸'))
  const stale = raw('open_document', { work, document: 'README.md', offset: document.nextOffset, sha256: document.sha256 })
  assert.match(stale.error, /变更|刷新/)
})

test('同名工作保留消歧，普通口语无法定位时先给候选', t => {
  const { call } = workplace(t)
  const reserve = call('new_work', { title: '秋季图录', project: '山火年鉴' })
  const exhibits = call('new_work', { title: '秋季图录', project: '馆藏展览' })
  const thread = '5e55dabecdebe9693496fff3'
  call('remember', { work: reserve.id, thread, kind: 'goal', title: '出版观鸟月份内页' })
  call('remember', { work: exhibits.id, kind: 'goal', title: '展签按朝代排序' })
  const unclear = call('recall', { query: '秋季图录' })
  assert.equal(unclear.ambiguous, true, JSON.stringify(unclear))
  assert.deepEqual(new Set(unclear.matches.slice(0, 2).map(item => item.id)), new Set([reserve.id, exhibits.id]))
  const specific = call('recall', { query: '馆藏展览这边的秋季图录，接下来怎么走？', thread })
  assert.equal(specific.work.id, exhibits.id, JSON.stringify(specific))
  const unrelated = call('recall', { query: '雷达天线拆下的第四颗螺钉属于哪个套件？' })
  assert.equal(unrelated.ambiguous, true, JSON.stringify(unrelated))
  assert.ok(!unrelated.items.length, JSON.stringify(unrelated.items))
})

test('按历史时点查看与按已知证据查看各自独立，未来修订按时生效', t => {
  const { call } = workplace(t)
  const { id: work } = call('new_work', { title: '展览材料采购', project: '馆藏展览' })
  const past = '2023-05-02T09:30:00+08:00'
  const decision = call('remember', {
    work, kind: 'decision', title: '先保留棉纸报价',
    occurred: past, body: '只去核今年的供货时效。',
  })
  const late = call('remember', {
    work, kind: 'evidence', title: '补录当时的棉纸库存确认',
    occurred: past, body: '供货商后来补给了本应留存的电话记录。',
  })
  assert.notEqual(late.recorded, decision.recorded)
  const actualTime = '2023-05-02T21:30:00+08:00'
  const itemsAt = known => call('timeline', { work, at: actualTime, known }).items.map(event => event.id)
  assert.deepEqual(itemsAt(decision.recorded), [decision.id], '截止当时的已录证据范围')
  assert.deepEqual(itemsAt(late.recorded), [late.id, decision.id], '事后重建同一发生时点')
  const effective = '2090-02-01T00:00:00+08:00'
  const planned = call('remember', {
    work, kind: 'change', title: '明年更换为再生纸', effective, replaces: decision.id, refs: [late.id],
  })
  assert.equal(call('open_record', { id: planned.id }).state, 'planned')
  assert.equal(call('open_record', { id: decision.id }).state, 'current')
  assert.equal(call('open_record', { id: decision.id, at: effective }).state, 'past')
  assert.ok(call('recall', { work }).items.every(event => event.id !== planned.id))
  const after = call('recall', { work, at: effective })
  assert.ok(after.items.some(event => event.id === planned.id))
  assert.ok(after.items.every(event => event.id !== decision.id))
})

test('旧窗口的写入和无原件的交付均不能改变当前判断，可重试同一事务', t => {
  const { call, raw } = workplace(t)
  const { id: work } = call('new_work', { title: '苗圃温室翻修' })
  const expected = call('recall', { work }).expected
  const change = { work, kind: 'change', title: '保留北面玻璃', expected, request: 'greenhouse-pos-1' }
  const current = call('remember', change)
  const retry = call('remember', change)
  assert.equal(retry.id, current.id)
  assert.equal(retry.duplicate, true)
  assert.match(raw('remember', { ...change, request: 'greenhouse-pos-2', title: '旧窗口改拆全部玻璃' }).error, /新记录|刷新|旧/)
  assert.ok(raw('remember', { work, kind: 'done', title: '宣告已验收' }).error)
  assert.ok(raw('remember', { work, kind: 'done', title: '假造引用', refs: ['e_missing'] }).error)
  assert.deepEqual(call('timeline', { work }).items.map(item => item.id), [current.id])
})

test('新会话的“接着做”无法确定多个并行工作中的哪一项', t => {
  const { call } = workplace(t)
  const sewing = call('new_work', { title: '采购绣线', project: '服装厂' }).id
  const trains = call('new_work', { title: '地铁票预约', project: '夏季研学' }).id
  const sewingThread = '993d71762ee6175589c0fe9c'
  call('remember', { work: sewing, thread: sewingThread, kind: 'goal', title: '补足五种常用蓝线' })
  call('remember', { work: trains, kind: 'goal', title: '确认博物馆预约日期' })
  const noThread = call('recall', { query: '接着做' })
  assert.equal(noThread.ambiguous, true, JSON.stringify(noThread))
  assert.ok(noThread.matches.some(work => work.id === sewing))
  assert.ok(noThread.matches.some(work => work.id === trains))
  const resumed = call('recall', { query: '接着做', thread: sewingThread })
  assert.equal(resumed.ambiguous, false, JSON.stringify(resumed))
  assert.equal(resumed.work.id, sewing)
})

test('追溯生效的修订在时间线、原件和接续摘要中具有相同状态', t => {
  const { call } = workplace(t)
  const { id: work } = call('new_work', { title: '修订旧回执上的批次标签' })
  const old = call('remember', {
    work, kind: 'decision', title: '批次暂用 A 标签', occurred: '2023-06-01T09:00:00+08:00',
  })
  const corrected = call('remember', {
    work, kind: 'change', title: '根据原清单将第二天的标签追溯修正为 B',
    occurred: '2023-06-08T10:00:00+08:00', effective: '2023-06-02T09:00:00+08:00', replaces: old.id,
  })
  const at = '2023-06-04T12:00:00+08:00'
  const timeline = call('timeline', { work, at, known: corrected.recorded })
  const detail = call('open_record', { id: old.id, at, known: corrected.recorded })
  const resume = call('recall', { work, at, known: corrected.recorded })
  const displayed = timeline.items.find(item => item.id === old.id)
  assert.equal(displayed?.state, detail.state, JSON.stringify({ displayed, detail: detail.state }))
  const latest = displayed.state === 'current' ? old.id : corrected.id
  assert.ok(resume.items.some(item => item.id === latest), JSON.stringify(resume))
})

test('界面和 MCP 读取同一份人工决定，AI 不可擅自替换', { timeout: 20_000 }, async t => {
  const { home, call, raw, cleanup } = workplace(t)
  const { id: work } = call('new_work', { title: '工作室旧窗监测' })
  const child = spawn(process.execPath, ['--no-warnings', program, 'ui', '--home', home],
    { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  const stdout = createInterface({ input: child.stdout })
  cleanup.push(async () => {
    stdout.close()
    if (child.exitCode === null && child.signalCode === null) {
      const closed = once(child, 'close')
      child.kill()
      await closed
    }
  })
  const opened = Promise.race([
    once(stdout, 'line').then(([line]) => JSON.parse(line)),
    once(child, 'exit').then(([code]) => assert.fail('桌面入口提前退出 ' + code)),
  ])
  const screen = new URL((await opened).url)
  async function browser(action, args) {
    const answer = await fetch(screen.origin + '/api/' + action, {
      method: 'POST',
      headers: { origin: screen.origin, 'x-glow-local': screen.hash.slice(1), 'content-type': 'application/json' },
      body: JSON.stringify(args), signal: AbortSignal.timeout(5000),
    })
    assert.ok(answer.ok, await answer.clone().text())
    return answer.json()
  }
  const chosen = await browser('remember', {
    work, kind: 'decision', title: '只非破坏性检查南窗', body: '下午检查风向，保留窗框。',
  })
  assert.equal(call('open_record', { id: chosen.id }).origin, 'ui')
  const replaced = raw('remember', {
    work, kind: 'change', title: '将南窗拆掉', replaces: chosen.id, expected: chosen.seq,
  })
  assert.match(replaced.error, /不能覆盖.*用户|用户.*判断/)
  const proposal = call('remember', {
    work, kind: 'idea', title: '建议补做窗边热成像检查', refs: [chosen.id],
  })
  const journal = await browser('timeline', { work })
  assert.equal(journal.items.find(item => item.id === proposal.id).origin, 'mcp')
  assert.equal(journal.items.find(item => item.id === chosen.id).state, 'current')
})
