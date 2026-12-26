import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { continuity, continuityOverview, ensureContinuity } from '../src/glow/continuity.mjs'
import { createWork } from '../src/glow/journal.mjs'
import { openStore } from '../src/glow/store.mjs'

const alice = { origin: 'mcp', thread: 'a'.repeat(24) }
const beatrice = { origin: 'mcp', thread: 'b'.repeat(24) }
const chen = { origin: 'mcp', thread: 'c'.repeat(24) }
const sidecar = { origin: 'local' }
const failure = (code, description) => err => err.status === code && description.test(err.message)

function fixture(t, file = ':memory:', root = path.resolve('continuity-fixture')) {
  const db = openStore(file, root)
  t.after(() => { if (db.isOpen) db.close() })
  const { id: work } = createWork(db, { title: '植物图鉴', project: '工作台试验' })
  return { db, work, use: bind(db, work) }
}

function bind(db, work) {
  return (action, args = {}, ctx = sidecar) => continuity(db, action, { work, ...args }, ctx)
}

function send(use, job, resultId, category, details = {}) {
  return use('report', {
    ticket: job.ticket, resultId, category, title: details.title ?? '新回传',
    evidence: details.evidence, impact: details.impact, summary: details.summary,
  })
}

test('the work owner changes only by explicit current assignment and take reentry is idempotent', t => {
  const { db, use, work } = fixture(t)
  assert.deepEqual(use('inspect'), {
    work, owner: 'none', phase: 1, phaseLabel: '当前阶段', generation: 0, pending: 0,
    pendingJobs: [], counts: { urgent: 0, review: 0, history: 0 },
    urgent: [], review: [], history: [], changes: [],
  })
  assert.equal(db.prepare("SELECT v FROM meta WHERE k='continuity'").get(), undefined)
  assert.throws(() => use('take', { expectedGeneration: 0 }, sidecar), failure(403, /宿主身份/))
  assert.throws(() => use('take', { expectedGeneration: 0, thread: alice.thread }, sidecar), failure(400, /未知参数/))
  assert.throws(() => use('take', { expectedGeneration: 0 }, { origin: 'ui', thread: alice.thread }), failure(403, /宿主身份/))
  assert.throws(() => use('take', { work: 'inbox', expectedGeneration: 0 }, alice), failure(404, /仍在使用/))
  assert.throws(() => use('take', { work: 'missing', expectedGeneration: 0 }, alice), failure(404, /没有找到/))
  db.prepare('UPDATE works SET present=0 WHERE id=?').run(work)
  assert.throws(() => use('take', { expectedGeneration: 0 }, alice), failure(404, /仍在使用/))
  db.prepare('UPDATE works SET present=1 WHERE id=?').run(work)
  const first = use('take', { expectedGeneration: 0 }, alice)
  const mark = () => db.prepare("SELECT v FROM meta WHERE k='continuity'").get().v
  const firstMark = mark()
  assert.equal(first.owner, 'self')
  assert.equal(first.generation, 1)
  assert.deepEqual(use('take', { expectedGeneration: 0 }, alice), first)
  assert.equal(mark(), firstMark)
  assert.equal(use('inspect', {}, beatrice).owner, 'other')
  assert.equal(mark(), firstMark, 'looking at this work creates no ownership state')
  assert.throws(() => use('take', { expectedGeneration: 0 }, chen), failure(409, /新的接手人/))
  const second = use('take', { expectedGeneration: 1, reason: '用户现在委托这一会话继续' }, chen)
  assert.notEqual(mark(), firstMark)
  assert.equal(second.generation, 2)
  assert.equal(second.phase, first.phase)
  assert.equal(use('inspect', {}, alice).owner, 'other')
  assert.equal(use('inspect', {}, chen).owner, 'self')
  assert.equal(use('inspect').changes.length, 2)
  for (const thread of [alice.thread, beatrice.thread, chen.thread]) {
    assert.ok(!JSON.stringify(use('inspect')).includes(thread))
  }
})

test('historical learning reaches the person doing the work when reports arrive before or after reassignment', t => {
  const { use } = fixture(t)
  const initial = use('take', { expectedGeneration: 0 }, alice)
  const taskArgs = { generation: initial.generation, phase: initial.phase, request: 'plate-compare', title: '比较影像标注学习' }
  const task = use('start', taskArgs, alice)
  assert.deepEqual(use('start', taskArgs, alice), { ...task, duplicate: true })
  assert.equal(use('inspect', {}, beatrice).pending, 1)
  const first = send(use, task, 'learning-note-1', 'learning', { title: '确认标注在展开时可读', evidence: '资料/样图甲.md' })
  assert.equal(first.priority, 'review')
  assert.equal(use('inspect', {}, beatrice).review[0].id, first.id)
  const triedByReviewer = {
    id: first.id, phase: 1, generation: 1, outcome: 'use', reason: '只读评估不能采纳',
  }
  assert.throws(() => use('resolve', triedByReviewer, beatrice), failure(403, /现在负责/))
  const next = use('take', { expectedGeneration: 1 }, chen)
  const late = send(use, task, 'learning-note-2', 'learning', { title: '新发现比较基线偏了', evidence: '资料/样图乙.md' })
  assert.equal(late.phase, 1, 'handoff does not invalidate results for the same stage')
  assert.equal(late.priority, 'review')
  assert.deepEqual(use('inspect', {}, chen).review.map(x => x.id), [late.id, first.id])
  assert.equal(use('inspect', {}, chen).urgent.length, 0)
  assert.throws(() => use('resolve', triedByReviewer, alice), failure(403, /现在负责/))
  assert.throws(() => use('resolve', triedByReviewer, chen), failure(409, /接手人已有变化/))
  const current = { ...triedByReviewer, generation: next.generation, reason: '现阶段还要比较标注', keep: '保留原比例' }
  const accepted = use('resolve', current, chen)
  assert.equal(accepted.resolution, 'use')
  assert.equal(accepted.keep, '保留原比例')
  assert.equal(accepted.state, 'resolved')
  assert.deepEqual(use('resolve', current, chen), { ...accepted, duplicate: true })
  const stale = { ...current, outcome: 'dismiss', reason: '旧窗口不能改掉刚采纳的依据' }
  assert.throws(() => use('resolve', stale, chen), failure(409, /已被处理/))
  assert.equal(use('inspect').history.find(x => x.id === first.id).evidence, '资料/样图甲.md')
  assert.ok(!JSON.stringify(use('inspect')).includes(task.ticket), 'read-only results contain no response capability')
})

test('only evidence-backed dependencies and blockers appear in the urgent queue', t => {
  const { use } = fixture(t)
  use('take', { expectedGeneration: 0 }, alice)
  const common = { phase: 1, generation: 1 }
  const awaited = use('start', { ...common, request: 'design', title: '等已验证的小样', awaited: true }, alice)
  const standing = use('start', { ...common, request: 'routine', title: '例行抓取' }, alice)
  assert.equal(use('inspect').pending, 2)
  assert.equal(use('inspect').pendingJobs[0].awaited, true)
  assert.equal(send(use, standing, 'heartbeat', 'progress', { title: '重试中' }).priority, 'background')
  assert.equal(send(use, standing, 'result', 'delivery', { evidence: '清单.md' }).priority, 'background')
  assert.equal(send(use, awaited, 'v1-no-proof', 'delivery').priority, 'background')
  assert.equal(send(use, awaited, 'failed-before-check', 'blocker', { evidence: '验收.txt' }).priority, 'review')
  assert.equal(use('inspect').pending, 1)
  const due = send(use, awaited, 'demo-v1-blocked', 'blocker', { evidence: '反例.md', impact: '无法扩展当前版目录' })
  assert.equal(use('inspect').pendingJobs[0].status, 'blocked')
  const final = send(use, awaited, 'demo-v2-delivered', 'delivery', { evidence: '小样.md' })
  assert.equal(use('inspect').pending, 0)
  assert.deepEqual(use('inspect').urgent.map(result => result.id), [final.id, due.id])
  assert.equal(send(use, awaited, 'another-arrival', 'delivery', { evidence: '另一份小样.md' }).priority, 'review')
  assert.deepEqual(use('inspect').counts, { urgent: 2, review: 2, history: 3 })
  const deferred = use('resolve', { ...common, id: due.id, outcome: 'defer', reason: '并行跑替代方案' }, alice)
  assert.equal(deferred.resolutionVersion, 1)
  assert.deepEqual(use('inspect').urgent.map(result => result.id), [final.id])
  assert.equal(use('inspect').review.some(result => result.id === due.id), true)
  const reason = '替代方案使目录可扩展'
  assert.throws(() => use('resolve', { ...common, id: due.id, outcome: 'dismiss', reason }, alice), failure(409, /已被处理/))
  const resolved = use('resolve', { ...common, id: due.id, outcome: 'dismiss', reason, expectedResolution: 1 }, alice)
  assert.equal(resolved.resolutionVersion, 2)
  assert.deepEqual(use('inspect').changes.filter(action => action.result === due.id).map(action => action.outcome), ['dismiss', 'defer'])
})

test('work and stage dimensions fence receipts independently and reports survive release', t => {
  const { db, use } = fixture(t)
  const otherWork = createWork(db, { title: '植物手册', project: '工作台试验' }).id
  const another = bind(db, otherWork)
  const first = use('take', { expectedGeneration: 0 }, alice)
  const common = { phase: first.phase, generation: first.generation }
  const task = use('start', { ...common, request: 'review-draft', title: '审查第一版', awaited: true }, alice)
  const open = send(use, task, 'review-fail', 'blocker', { evidence: '对照.md', impact: '版面有裁切' })
  assert.equal(use('inspect').urgent[0].id, open.id)
  assert.throws(() => send(another, task, 'review-fail', 'blocker'), failure(404, /回传凭据/))
  const second = use('phase', { ...common, label: '交付验收', reason: '原布局退回' }, alice)
  assert.equal(second.generation, first.generation)
  assert.equal(second.phase, 2)
  assert.equal(use('inspect').pending, 0)
  assert.equal(use('inspect').urgent.length, 0)
  assert.equal(use('inspect').history[0].state, 'past')
  const resolution = { phase: 2, generation: 1, outcome: 'dismiss', reason: '阶段已结束' }
  assert.throws(() => use('resolve', { ...resolution, id: open.id }, alice), failure(409, /阶段/))
  const free = use('release', { generation: 1 }, alice)
  assert.deepEqual({ phase: free.phase, generation: free.generation, owner: free.owner }, { phase: 2, generation: 2, owner: 'none' })
  const report = send(use, task, 'transcript-finding', 'learning', { evidence: '证据.md', impact: '适用于第二版' })
  assert.equal(report.state, 'past')
  assert.equal(use('inspect').history[0].id, report.id)
  assert.deepEqual(send(use, task, 'transcript-finding', 'learning', { evidence: '证据.md', impact: '适用于第二版' }), { ...report, duplicate: true })
  assert.throws(() => send(use, task, 'transcript-finding', 'learning', { evidence: '其他证据.md' }), failure(409, /已有不同内容/))
  assert.equal(use('take', { expectedGeneration: 2 }, chen).generation, 3)
  const adopted = use('resolve', { ...resolution, generation: 3, id: report.id, outcome: 'use', reason: '第二版仍用相同裁切工具' }, chen)
  assert.equal(adopted.phase, 1)
  assert.equal(adopted.state, 'past')
  assert.equal(adopted.resolvedPhase, 2)
  assert.equal(adopted.resolution, 'use')
  assert.equal(use('inspect').urgent.length, 0)
})

test('pending counts are uncapped and harmless progress pages without hiding urgent work', t => {
  const { use } = fixture(t)
  use('take', { expectedGeneration: 0 }, alice)
  const jobs = Array.from({ length: 16 }, (_, index) => use('start', {
    phase: 1, generation: 1, request: 'grow-' + index, title: '试验 ' + index, awaited: index === 0,
  }, alice))
  assert.equal(use('inspect', { limit: 2 }).pending, 16)
  assert.equal(use('inspect', { limit: 2 }).pendingJobs.length, 2)
  const important = send(use, jobs[0], 'urgent-old', 'blocker', { evidence: '旧稿.md', impact: '拦住下一步' })
  jobs.forEach((job, index) => send(use, job, 'notice-' + index, 'progress'))
  const page1 = use('inspect', { limit: 5 })
  assert.equal(page1.counts.history, 16)
  assert.equal(page1.urgent[0].id, important.id)
  const page2 = use('inspect', { limit: 5, before: page1.nextBefore })
  assert.equal(page2.urgent[0].id, important.id)
  const numbers = new Set([...page1.history, ...page2.history].map(row => row.id))
  assert.equal(numbers.size, 10)
  assert.throws(() => use('report', {
    ticket: jobs[0].ticket, resultId: 'routed-result', category: 'delivery', title: '多余定向', target: chen.thread,
  }), failure(400, /未知参数/))
})

test('the overview shows current priority work, caps each list and never exposes its routing details', t => {
  const { db, use, work } = fixture(t)
  assert.deepEqual(continuityOverview(db), { urgent: [], review: [], counts: { urgent: 0, review: 0 } })
  const additional = createWork(db, { title: '植物手册', project: '导览试验' }).id
  const another = bind(db, additional)
  const common = { phase: 1, generation: 1 }
  use('take', { expectedGeneration: 0 }, alice)
  another('take', { expectedGeneration: 0 }, chen)
  const primary = use('start', { ...common, request: 'review', title: '等待原件', awaited: true }, alice)
  const secondary = another('start', { ...common, request: 'review', title: '等待字稿', awaited: true }, chen)
  const delivered = send(use, primary, 'delivery', 'delivery', { title: '旧目录完成', evidence: '目录.md' })
  const learned = send(use, primary, 'learning', 'learning', { summary: '从成品定位导航入口', evidence: '路线.md' })
  const blocked = send(another, secondary, 'blocked', 'blocker', { evidence: '式样.md', impact: '致使当前稿无法提交' })
  send(another, secondary, 'learning', 'learning', { evidence: '字体.md' })
  send(another, secondary, 'progress', 'progress', { title: '正常抓取' })
  const latest = continuityOverview(db, { limit: 1 })
  assert.deepEqual(latest.counts, { urgent: 2, review: 2 })
  assert.equal(latest.urgent.length, 1)
  assert.equal(latest.review.length, 1)
  const old = continuityOverview(db).review.find(result => result.id === learned.id)
  assert.equal(old.work, work)
  assert.equal(old.workTitle, '植物图鉴')
  assert.equal(old.project, '工作台试验')
  assert.equal(old.summary, '从成品定位导航入口')
  assert.equal(old.evidence, '路线.md')
  assert.ok(Number.isFinite(Date.parse(old.received)))
  assert.equal(latest.urgent[0].id, blocked.id)
  assert.equal(latest.urgent[0].work, additional)
  for (const value of [alice.thread, chen.thread, primary.ticket, secondary.ticket]) {
    assert.ok(!JSON.stringify(continuityOverview(db)).includes(value))
  }
  use('phase', { ...common, label: '进入验收' }, alice)
  assert.equal(continuityOverview(db).urgent.some(item => item.id === delivered.id), false)
  another('release', { generation: 1 }, chen)
  assert.equal(continuityOverview(db).urgent[0].id, blocked.id)
  db.prepare('UPDATE works SET present=0 WHERE id=?').run(additional)
  assert.deepEqual(continuityOverview(db).counts, { urgent: 0, review: 0 })
})

test('two journal connections and a restart keep the same queue with the compatible schema', t => {
  const scratch = fs.realpathSync(process.env.GLOWOS_CONTINUITY_TEMP ?? os.tmpdir())
  const dir = fs.mkdtempSync(path.join(scratch, 'continuity-fixture-'))
  const file = path.join(dir, 'test.sqlite')
  const root = dir
  t.after(() => {
    assert.equal(path.dirname(fs.realpathSync(dir)), scratch)
    assert.ok(path.basename(dir).startsWith('continuity-fixture-'))
    fs.rmSync(dir, { recursive: true, force: true })
  })
  // Close handles before deleting the test folder on Windows.
  const one = openStore(file, root)
  const two = openStore(file, root)
  try {
    const { id } = createWork(one, { title: '移动前后的工作', project: '隔离试验' })
    const a = bind(one, id)
    const b = bind(two, id)
    ensureContinuity(one)
    ensureContinuity(two)
    assert.equal(one.prepare('PRAGMA user_version').get().user_version, 2)
    assert.equal(b('inspect').phase, 1)
    a('take', { expectedGeneration: 0 }, alice)
    assert.equal(b('inspect', {}, alice).owner, 'self')
    const job = a('start', { phase: 1, generation: 1, request: 'review', title: '测试交件', awaited: true }, alice)
    b('take', { expectedGeneration: 1 }, chen)
    assert.equal(a('inspect', {}, chen).owner, 'self')
    const output = send(a, job, 'review-part-1', 'delivery', { evidence: '来源.md' })
    assert.equal(b('inspect').urgent[0].id, output.id)
    one.close()
    two.close()
    const restarted = openStore(file, root)
    try {
      const reopened = bind(restarted, id)('inspect', {}, chen)
      assert.equal(reopened.owner, 'self')
      assert.equal(reopened.generation, 2)
      assert.equal(reopened.urgent[0].id, output.id)
      assert.equal(reopened.pending, 0)
      assert.equal(restarted.prepare('PRAGMA quick_check').get().quick_check, 'ok')
    } finally {
      restarted.close()
    }
  } finally {
    if (one.isOpen) one.close()
    if (two.isOpen) two.close()
  }
})
