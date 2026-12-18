import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openStore, tx } from '../src/glow/store.mjs'
import { createWork, ensureEventIndexes, findEvents, remember, timeline, tokens } from '../src/glow/journal.mjs'
import { recall } from '../src/glow/recall.mjs'

function fixture(t) {
  const db = openStore(':memory:', process.cwd())
  t.after(() => db.close())
  ensureEventIndexes(db)
  return db
}

function at(day) {
  return '2025-03-' + String(day).padStart(2,'0') + 'T12:00:00.000Z'
}

function put(db, work, kind, title, happened, options={}) {
  const {replaces, learned=happened, effective=happened} = options
  const row = remember(db,{work,kind,title,occurred:at(happened),effective:at(effective),replaces},'import')
  db.prepare('UPDATE events SET recorded=? WHERE id=?').run(at(learned),row.id)
  return row
}

test('old wording reaches the final visible correction, or a withdrawal, without reviving past state', t => {
  const db = fixture(t)
  const work = createWork(db,{title:'场馆入口'}).id
  const first = put(db,work,'decision','临时走老橡木门',1)
  const different = put(db,work,'decision','保留现有字幕',1)
  const following = put(db,work,'change','改从河边起步',2,{replaces:first.id})
  const last = put(db,work,'change','改走东侧平台',3,{replaces:following.id,learned:10,effective:5})
  const withdrawn = put(db,work,'withdraw','入口路线等待室内评估',14,{replaces:last.id})
  const search = (day,known,active) => findEvents(db,{work,query:'老橡木门',at:at(day),known:at(known),active})
  assert.equal(search(4,15,true)[0].id,following.id)
  assert.equal(search(8,8,true)[0].id,following.id)
  assert.deepEqual(search(8,12,true).map(row=>row.id),[last.id])
  assert.deepEqual(search(15,15,true),[])
  const history = search(15,15,false)
  assert.equal(history[0].id,withdrawn.id)
  assert.equal(history[0].state,'withdrawn')
  assert.equal(history.find(row=>row.id===first.id).state,'past')
  const current = timeline(db,{work,at:at(15),known:at(15),active:true})
  assert.deepEqual(current.items.map(row=>row.id),[different.id])
  const brief = recall(db,[{id:'inbox',title:'收件箱',project:'随手记'},{id:work,title:'场馆入口',project:'场馆'}],
    {work,query:'老橡木门在哪',at:at(15),known:at(15)})
  assert(!brief.items.some(row=>row.id===first.id||row.id===last.id))
})

test('a long revision chain reuses a resolved suffix and still respects the requested event kind', t => {
  const db = fixture(t)
  const work = createWork(db,{title:'播种计划'}).id
  const root = put(db,work,'decision','最初编号薄荷柜',1)
  let current = root
  for (let i = 0; i < 180; i++) {
    current = put(db,work,'change', i%3 ? '更新播种计划'+i : '调整薄荷柜的使用条件'+i, 2,{replaces:current.id})
  }
  const active = findEvents(db,{work,query:'最初编号薄荷柜',at:at(2),known:at(2),active:true})
  assert.deepEqual(active.map(row=>row.id),[current.id])
  const narrow = findEvents(db,{work,query:'最初编号薄荷柜',at:at(2),known:at(2),active:true,kind:'change'})
  assert.deepEqual(narrow.map(row=>row.id),[current.id])
  const original = findEvents(db,{work,query:'最初编号薄荷柜',at:at(2),known:at(2),kind:'decision'})
  assert.deepEqual(original.map(row=>row.id),[root.id])
})

test('a clue past the scoped result preview retains a direct reference to the full record', t => {
  const db = fixture(t)
  const work = createWork(db,{title:'面漆记录'}).id
  const entry = remember(db,{work,kind:'note',title:'排版批注',
    body:'保持足够的留白。'.repeat(130)+'后记使用翠峰台标。'},'import')
  const hits = findEvents(db,{work,query:'翠峰台标'})
  assert.equal(hits[0].id,entry.id)
  assert.equal(hits[0].matchedBeyondPreview,true)
  assert.equal(hits[0].body.includes('翠峰台标'),false)
})

test('identical timestamps paginate in sequence and match both history clocks', t => {
  const db = fixture(t)
  const work = createWork(db,{title:'温室温控'}).id
  const target = put(db,work,'decision','先用晨间频率',1)
  const a = put(db,work,'decision','东区继续通风',1)
  const b = put(db,work,'decision','西区继续通风',1,{learned:3})
  const switched = put(db,work,'decision','改用午间频率',2,{replaces:target.id})
  const other = createWork(db,{title:'库房仓储'}).id
  put(db,other,'decision','库房另行通风',1)
  const page = timeline(db,{work,at:at(3),known:at(2),limit:2})
  assert.deepEqual(page.items.map(row=>row.id),[switched.id,a.id])
  const next = timeline(db,{work,at:page.at,known:page.known,limit:2,before:page.before})
  assert.deepEqual(next.items.map(row=>row.id),[target.id])
  assert.equal(next.items[0].state,'past')
  assert(!next.before)
  const updated = timeline(db,{work,at:at(3),known:at(3),limit:2,before:page.before})
  assert(!updated.items.some(row=>row.id===b.id), 'a late import ahead of the old cursor appears only after refreshing that page')
  assert(timeline(db,{work,at:at(3),known:at(3),limit:4}).items.some(row=>row.id===b.id))
})

test('high-frequency background messages never hide a scoped record or a global rare clue', t => {
  const db = fixture(t)
  const work = createWork(db,{title:'表面工艺'}).id
  const background = createWork(db,{title:'舞台看板'}).id
  const target = put(db,work,'decision','例行状态检查后改用银杏漆',1)
  const insert = db.prepare(`INSERT INTO events
    (id,work,kind,title,body,reason,keep,next,refs,origin,occurred,effective,recorded,source,fingerprint)
    VALUES(?,?,'note',?,'','','','','[]','import',?,?,?,'','fixture')`)
  const fts = db.prepare('INSERT INTO search(rowid,terms) VALUES(?,?)')
  tx(db,()=>{
    for (let i=0;i<4500;i++) {
      const title = '例行状态检查完成 '+i
      const {lastInsertRowid} = insert.run('fixture-busy-'+i,background,title,at(2),at(2),at(2))
      fts.run(lastInsertRowid,tokens(title).join(' '))
    }
  })
  assert.equal(findEvents(db,{query:'以前例行状态检查后改用银杏漆',limit:5})[0].id,target.id)
  assert.equal(findEvents(db,{work,query:'例行状态检查',limit:1})[0].id,target.id)
  assert.equal(findEvents(db,{work,query:'例行状态检查',at:at(1),known:at(1)})[0].id,target.id)
  assert(findEvents(db,{work,query:'例行状态检查',limit:20}).every(row=>row.work===work))
})
