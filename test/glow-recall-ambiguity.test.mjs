import assert from 'node:assert/strict'
import {test} from 'node:test'
import {openStore} from '../src/glow/store.mjs'
import {catalog} from '../src/glow/catalog.mjs'
import {createWork,ensureEventIndexes,remember} from '../src/glow/journal.mjs'
import {recall} from '../src/glow/recall.mjs'

const thread='5e55dabecdebe9693496fff3'
const clock=day=>'2025-03-'+String(day).padStart(2,'0')+'T00:00:00.000Z'
function lab(t) {
  const db=openStore(':memory:',process.cwd())
  t.after(()=>db.close())
  ensureEventIndexes(db)
  const work=(title,project)=>createWork(db,{title,project}).id
  const write=(id,title,body,fields={})=>remember(db,{work:id,kind:'decision',title,body,...fields},'import')
  const ask=(query,args={})=>recall(db,catalog(db),{query,...args})
  return {db,work,write,ask}
}

test('repeating a short work name in a record does not choose between same-name works',t=>{
  const {work,write,ask}=lab(t)
  const expo=work('灯桥','南岭陈列室')
  const depot=work('灯桥','白石器材库')
  write(expo,'确认灯桥命名','首批复核仍称灯桥，各版签字保留。',{thread})
  write(expo,'工作结果','已经完成一份试样。')
  write(depot,'完成仓门巡检','应急配电处要留白。')
  for(const query of ['灯桥','灯桥的下一步呢','关于灯桥之前的进展','灯桥工作结果呢']){
    const page=ask(query)
    assert.equal(page.ambiguous,true,query)
    assert.equal(page.work.id,'inbox')
    assert.deepEqual(new Set(page.matches.slice(0,2).map(item=>item.id)),new Set([expo,depot]))
  }
  assert.equal(ask('灯桥',{thread}).ambiguous,true)
  assert.equal(ask('灯桥',{work:depot}).work.id,depot)
  assert.equal(ask('白石器材库这件灯桥该怎么做',{thread}).work.id,depot)
  assert.equal(ask('那个白石的灯桥呢').work.id,depot)
  assert.equal(ask('我想查一下灯桥那条应急配电处的要求').work.id,depot)
})

test('common evidence still leaves both same-name works visible and precise evidence can choose one',t=>{
  const {work,write,ask}=lab(t)
  const first=work('银叶','北城工艺坊')
  const second=work('银叶','溪岸装裱室')
  write(first,'银叶用拱形挂点','厚纸条适用，银叶的进度每周核对。')
  write(second,'厚纸条复验','改用乌木凹槽。')
  const shared=ask('银叶的厚纸条')
  assert.equal(shared.ambiguous,true)
  assert.deepEqual(new Set(shared.matches.slice(0,2).map(r=>r.id)),new Set([first,second]))
  assert.equal(ask('银叶乌木凹槽').work.id,second)
  assert.equal(ask('乌木凹槽需要什么').work.id,second)
})

test('a dated full name or a longer distinct title resolves a shorter shared name',t=>{
  const {work,write,ask}=lab(t)
  const a=work('春刊画册-20250303','石滩社')
  const b=work('春刊画册-20250312','白杨社')
  const proof=work('春刊画册样张复核','装订工作组')
  write(a,'春刊画册纸张','先校对版号。')
  write(b,'收样记录','装订照校核日期。')
  assert.equal(ask('春刊画册').ambiguous,true)
  assert.equal(ask('春刊画册-20250312 接着看').work.id,b)
  assert.equal(ask('查春刊画册样张复核').work.id,proof)
  const script=work('《天井记》舞台版','南区剧场')
  const text=work('《天井记》点校稿','小荷书店')
  write(script,'天井记演出准则','舞台版先核灯光。')
  assert.equal(ask('天井记').ambiguous,true)
  assert.equal(ask('天井记点校稿').work.id,text)
})

test('pending and withdrawn clues do not attach a current short-name request to the wrong work',t=>{
  const {db,work,write,ask}=lab(t)
  const west=work('竹卷','西段刻印')
  const east=work('竹卷','东段装订')
  const old=write(west,'旧门廊路线','原先沿孔雀蓝天井进入。',{occurred:clock(1)})
  write(west,'走另一边','此项入口确认结束。',{kind:'withdraw',occurred:clock(3),replaces:old.id})
  write(east,'保留侧厅入口','使用侧厅备份门。',{occurred:clock(1)})
  write(east,'预留后续复核','将来才重新评估孔雀蓝天井。',{occurred:clock(2),effective:'2099-01-01T00:00:00.000Z'})
  const setRecorded=db.prepare('UPDATE events SET recorded = occurred')
  setRecorded.run()
  assert.equal(ask('竹卷孔雀蓝天井').ambiguous,true)
  assert.equal(ask('竹卷孔雀蓝天井',{at:clock(2),known:clock(2)}).work.id,west)
  assert.equal(ask('竹卷当时孔雀蓝天井').work.id,west)
})
