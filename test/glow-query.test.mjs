import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openStore } from '../src/glow/store.mjs'
import { createWork, ensureEventIndexes, findEvents, remember } from '../src/glow/journal.mjs'
import { quantitativeQuery } from '../src/glow/vocabulary.mjs'

const happened = day => '2024-03-' + String(day).padStart(2, '0') + 'T04:00:00.000Z'

function fixture(t) {
  const db = openStore(':memory:', process.cwd())
  t.after(() => db.close())
  ensureEventIndexes(db)
  const work=createWork(db,{title:'检索压测', project:'样件归档'}).id
  const other=createWork(db,{title:'玻片校准', project:'显微摄影'}).id
  return {db,work,other}
}

function seed(db,work,fields,day=1,recorded=day) {
  const outcome=remember(db,{work,kind:'goal',occurred:happened(day),...fields},'import')
  db.prepare('UPDATE events SET recorded=? WHERE id=?').run(happened(recorded),outcome.id)
  return outcome.id
}

test('spoken and Arabic factors use a shared scale across single digits, decimals and large units',()=>{
  const cases=[
    [['快一百倍','快百倍','提速 100 倍','100×','×１００','100x','快一〇〇倍'],'100'],
    [['加速八倍','快８ｘ','提高至 8 倍','8x faster'],'8'],
    [['两点五倍','2.5×','二点五倍'],'2.5'],
    [['两 百 倍','200 倍'],'200'],
    [['提高一万零五倍','10,005 倍'],'10005'],
    [['一亿三千万倍','130,000,000倍'],'130000000'],
    [['快３万倍','快三万倍'],'30000'],
  ]
  for (const [forms,target] of cases) {
    for (const form of forms) assert.deepEqual(quantitativeQuery(form).values,[target],form)
  }
  for (const phrase of ['P95 100 毫秒','单价 80 元','CPU 80%','一百二倍','留档第100次','尺寸 4×8','型号 x100Mx','扣减 -100 倍','倍率100倍半']) {
    assert.deepEqual(quantitativeQuery(phrase).values,[],phrase)
  }
})

test('a factor lookup uses literal evidence, reuses old rows, and keeps competing units out', t=>{
  const {db,work,other}=fixture(t)
  const target=seed(db,work,{title:'冷库量尺',body:'目标是让检索速度快 100 倍。日常 P95 仍按 42 毫秒验收。'})
  seed(db,work,{title:'月结耗时',body:'入口加载优化后控制在 100 毫秒。'})
  seed(db,work,{title:'另一批耗时调整',body:'另一条检索链快 80 倍。'})
  seed(db,other,{title:'玻片镜头检查',body:'玻片放大100倍。性能另由主管看。'})
  seed(db,other,{title:'性能阶段记录',body:'显微镜放大百倍，设备耗时另核。'})
  const hits=findEvents(db,{query:'之前快一百倍的约定'})
  assert.deepEqual(hits.map(x=>x.id),[target])
  assert.equal(hits[0].body,'目标是让检索速度快 100 倍。日常 P95 仍按 42 毫秒验收。')
  assert.deepEqual(findEvents(db,{work:other,query:'提速100倍'}),[])
  const arabicSingle=seed(db,work,{title:'预览窗口速度',body:'载入争取快 8 倍。'})
  seed(db,work,{title:'预览窗口内存需求',body:'整批图像同时载入需要 8 倍内存。'})
  assert.deepEqual(findEvents(db,{work,query:'预览提速八倍'}).map(row=>row.id),[arabicSingle])
})

test('terms for speed retrieve related words outside the numeric surface', t=>{
  const {db,work}=fixture(t)
  const target=seed(db,work,{title:'把常用查询耗时减到半秒',body:'持续记录响应时间，观察性能变化。'})
  assert.equal(findEvents(db,{work,query:'有提速的目标吗'})[0].id,target)
})

test('an old spoken factor leads to its current replacement and respects both history clocks', t=>{
  const {db,work}=fixture(t)
  const prior=seed(db,work,{title:'将样本加载压到一百倍的速度',body:'先用旧平台跑冷启动。'})
  const current=seed(db,work,{kind:'change',title:'改按长连接 P95 验收',body:'固定数据和已预热连接，按绝对时延复测。',replaces:prior},4,8)
  const look=(at,known)=>findEvents(db,{work,query:'100倍提速',at:happened(at),known:happened(known),active:true})
  assert.deepEqual(look(3,10).map(row=>row.id),[prior])
  assert.deepEqual(look(4,7).map(row=>row.id),[prior])
  assert.deepEqual(look(4,10).map(row=>row.id),[current])
  seed(db,work,{kind:'withdraw',title:'撤掉这轮性能目标',replaces:current},11)
  assert.deepEqual(look(12,12),[])
})
