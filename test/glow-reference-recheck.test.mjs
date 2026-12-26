import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {lessonFixture} from './data/lesson-fixture.mjs'
import {changedReferencesSince} from '../src/glow/reliance.mjs'

const plan={action:'propose',stage:'verify',aim:'观众可以独立找到展位',candidate:'保留入口动线',
  assumption:'观众能从入口找到原有标牌',alternative:'使用不经过原入口的短路径',
  probe:'从入口看展位指示',switchWhen:'看不见标牌时改变动线'}
const weigh=(f,fields)=>f.call('weigh_step',{...f.current(),request:randomUUID(),...fields})

function clock(t){
  const original=Date.now
  let current=original()+50
  Date.now=()=>current
  t.after(()=>{Date.now=original})
  return ms=>new Date(current+=ms).toISOString()
}

test('a second change to the same citation reopens the assessment even in the same millisecond',async t=>{
  const f=await lessonFixture(t)
  clock(t)
  const originals=Array.from({length:6},(_,i)=>f.record(`展区 ${i+1} 布置图`).id)
  const side=f.record('旁厅的说明图').id
  const observation=f.record('从入口查验本厅动线',f.work,{refs:originals})
  f.record('复核六张原图的尺寸标记',f.work,{affects:originals})
  const shown=f.call('open_record',{id:observation.id}).reviewRefs
  assert.equal(shown.length,4)
  const hidden=originals.find(id=>!shown.includes(id))
  assert(hidden)
  for(let i=0;i<6;i++)f.record(`同张图此前的核验差异 ${i+1}`,f.work,{affects:[hidden]})

  const proposed=weigh(f,{...plan,basedOn:[observation.id]})
  assert.equal(proposed.judgment.status,'propose')
  f.record('旁厅来源变动，与本厅动线无关',f.work,{affects:[side]})
  assert.equal(f.brief().judgment.status,'propose')
  const tested=f.record('观众独立看见入口标牌')
  const settled=weigh(f,{action:'resolve',prior:proposed.id,verdict:'keep',proof:tested.id,finding:'已核入口视线'})
  assert.equal(settled.judgment.status,'keep')

  const correction=f.record('重新测量后同张图的尺寸又改了',f.work,{affects:[hidden]})
  assert.equal(correction.recorded,settled.recorded)
  const review=f.brief().judgment
  assert.equal(review.status,'check-scope')
  assert.equal(review.source,observation.id)
  assert.deepEqual(review.reviewRefs,[hidden])
  assert.equal(review.selected,undefined)
  const old=f.call('open_record',{id:observation.id})
  assert(!old.needsReview)
  assert(old.reviewRefs.length<=4)
  assert.equal(f.call('open_record',{id:settled.id}).judgment.verdict,'keep')

  const updated=weigh(f,{...plan,prior:settled.id,basedOn:[observation.id]})
  assert.equal(updated.judgment.status,'propose')
  f.record('同张图在重提以后又收到实测更新',f.work,{affects:[hidden]})
  const after=f.brief().judgment
  assert.equal(after.status,'check-scope')
  assert.deepEqual(after.reviewRefs,[hidden])
})

test('a scheduled replacement counts when effective and a further revision counts again',async t=>{
  const f=await lessonFixture(t)
  const advance=clock(t)
  const original=f.record('第一版入口标牌清单')
  const proof=f.record('观众按清单找到展位',f.work,{refs:[original.id]})
  const effective=new Date(Date.now()+2000).toISOString()
  const planned=f.record('计划在布展时换成新版清单',f.work,{replaces:original.id,effective})
  const head=weigh(f,{...plan,basedOn:[proof.id]})
  assert.equal(head.judgment.status,'propose')
  assert.equal(f.brief().judgment.status,'propose')
  assert(!f.call('open_record',{id:proof.id,at:advance(1000)}).reviewRefs)

  advance(1000)
  assert.deepEqual(f.brief().judgment.reviewRefs,[original.id])
  const reviewed=weigh(f,{...plan,basedOn:[proof.id],prior:head.id})
  assert.equal(reviewed.judgment.status,'propose')
  const later=f.record('核对后再次修订新版清单',f.work,{replaces:planned.id})
  assert.equal(later.recorded,reviewed.recorded)
  assert.deepEqual(f.brief().judgment.reviewRefs,[original.id])
  assert.equal(f.brief().judgment.source,proof.id)
})

test('the change comparison sees a partial correction and the next revision of that exact clause',async t=>{
  const f=await lessonFixture(t)
  const advance=clock(t)
  const original=f.call('remember',{work:f.work,kind:'decision',title:'首页布局和搜索设置',body:'首页布局就按第一版，搜索保留。'})
  const evidence=f.record('检查首页和搜索两处的表现',f.work,{refs:[original.id]})
  const rows=[f.call('open_record',{id:evidence.id})]
  const update=(quote,target)=>f.call('listen',{work:f.work,mode:'record',query:quote,
    points:[{kind:'change',topic:'首页布局',quote,target}],expected:f.current().expected}).saved[0]
  assert.equal(changedReferencesSince(f.svc.db,rows,evidence.recorded,evidence.seq),null)
  advance(10)
  const first=update('首页布局改成蓝色',original.id)
  assert.equal(first.partialOf,original.id)
  assert.deepEqual(changedReferencesSince(f.svc.db,rows,evidence.recorded,evidence.seq),{source:evidence.id,reviewRefs:[original.id]})
  const checked=f.record('按蓝色入口试读')
  assert.equal(changedReferencesSince(f.svc.db,rows,checked.recorded,checked.seq),null)
  advance(10)
  assert.equal(update('首页布局改成第三版',first.id).replaces,first.id)
  assert.deepEqual(changedReferencesSince(f.svc.db,rows,checked.recorded,checked.seq),{source:evidence.id,reviewRefs:[original.id]})
  assert.equal(f.call('open_record',{id:original.id}).partialEdit.remaining,'搜索保留')
})
