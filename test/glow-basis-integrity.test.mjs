import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, realpathSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {initHome, openService} from '../src/glow/service.mjs'
import {currentPortion} from '../src/glow/fragments.mjs'
import {remember as appendJournal} from '../src/glow/journal.mjs'

function lab(t){
  const temp=realpathSync(tmpdir())
  const root=mkdtempSync(path.join(temp,'glow-basis-integrity-'))
  const home=path.join(root,'store')
  initHome(home,root)
  const service=openService(home,{scan:false})
  t.after(()=>{
    service.close()
    const resolved=realpathSync(root)
    assert.equal(path.dirname(resolved),temp)
    assert.match(path.basename(resolved),/^glow-basis-integrity-/)
    rmSync(resolved,{recursive:true,force:true})
  })
  const work=service.call('new_work',{title:'隔离展台'}).id
  const call=(method,args={})=>service.call(method,{work,...args},'local')
  const record=(title,args={})=>call('remember',{title,kind:'progress',...args}).id
  const evidence=(title,body,args={})=>record(title,{body,kind:'evidence',...args})
  const open=(id,args)=>call('open_record',{id,...args})
  return {service,work,call,record,evidence,open}
}

test('revisions retain declared dependencies and refresh them against a new finding',t=>{
  const {call,record,evidence,open}=lab(t)
  const width=evidence('展台净宽','第一次量到 3 米')
  const color=evidence('帘布颜色','实物是白色')
  const size=record('展架选型',{basedOn:[width]})
  const update={replaces:size,request:'draft-edition-2'}
  const revised=record('展架选型已补公差',update)
  assert.deepEqual(open(revised).basedOn,[width])
  const layout=record('布置工作单',{basedOn:[revised]})
  const unrelated=record('确定白色帘布',{basedOn:[color],refs:[width]})
  const refsOnly=record('核对测量日期',{refs:[width]})

  const currentWidth=evidence('复测展台净宽','实际只有 2 米',{replaces:width})
  assert.equal(call('remember',{...update,title:'展架选型已补公差',kind:'progress'}).duplicate,true)
  assert.deepEqual(open(layout).changedBasis,[{before:width,after:currentWidth}])
  for(const id of [revised,layout]){
    assert.throws(()=>record('直接套用旧结论',{basedOn:[id]}),/过时/)
  }
  assert.throws(()=>record('空依据修订',{replaces:revised,basedOn:[]}),/依据/)
  assert.throws(()=>record('省略旧依据',{replaces:revised}),/依赖项已变化/)
  assert.equal(open(revised).state,'current')

  const fresh=record('复验后换用窄架',{replaces:revised,basedOn:[currentWidth]})
  assert.deepEqual(open(fresh).basedOn,[currentWidth])
  assert.ok(record('用窄架重作布置',{basedOn:[fresh]}))
  for(const id of [unrelated,refsOnly]){
    assert.equal(open(id).needsReview,undefined)
    assert.ok(record('继续独立事项',{basedOn:[id]}))
  }
})

test('old records with unknown dependencies keep their original citations',t=>{
  const {service,work,call,record,evidence,open}=lab(t)
  const first=evidence('旧信件日期','原件标记为四月三日')
  const old=record('邮件清单初稿',{basedOn:[first]})
  const args={work,kind:'progress',title:'接手前的移交稿',refs:[first],replaces:old,request:'legacy-original'}
  const legacy=appendJournal(service.db,args,'local').id
  const correction=evidence('重新核对来信','原件实际为四月五日',{replaces:first})
  assert.equal(call('remember',args).duplicate,true)
  assert.deepEqual(open(legacy).refs,[first])
  assert.equal(open(legacy).basedOn,undefined)
  assert.equal(open(legacy).needsReview,undefined)
  const direct=evidence('确认移交稿按旧日期排程','邮件编号与稿内排程均已对照',{affects:[legacy],refs:[correction]})
  assert.deepEqual(open(legacy).changedBasis,[{before:legacy,after:direct}])
  assert.throws(()=>record('继续沿用该稿',{basedOn:[legacy]}),/过时/)
  call('remember',{kind:'withdraw',title:'撤回误标的档期影响',replaces:direct})
  assert.equal(open(legacy).needsReview,undefined)
  assert.ok(record('记录新发布准备',{basedOn:[legacy]}))
})

test('a derivation cannot retire its own direct or transitive dependency',t=>{
  const {call,record,open}=lab(t)
  const premise=record('施工初稿')
  const dependent=record('据初稿预排班',{basedOn:[premise]})
  for(const id of [premise,dependent]){
    assert.throws(()=>record('替代但仍依赖',{replaces:premise,basedOn:[id]}),/一边依赖/)
  }
  assert.equal(open(premise).state,'current')
  assert.ok(call('remember',{kind:'withdraw',title:'撤回预排班',replaces:dependent}).id)
  assert.equal(open(dependent).state,'past')
  assert.throws(()=>record('引用已撤回排班执行',{basedOn:[dependent]}),/依赖项已变化/)
})

test('both clocks determine whether the historical derivation shows a usable basis',t=>{
  const {record,evidence,open}=lab(t)
  const verified=evidence('后续核得尺量','星期四补到原件',{occurred:'2025-05-08T10:00:00Z'})
  const backfill=record('补录周三布置',{occurred:'2025-05-07T10:00:00Z',basedOn:[verified]})
  const future='2099-01-01T00:00:00.000Z'
  const replacement=evidence('换展台后重测','新量为 4 米',{replaces:verified,effective:future})
  const historic=open(backfill,{at:'2025-05-07T11:00:00Z'})
  assert.deepEqual(historic.changedBasis,[{before:verified,reason:'not-yet-available'}])
  assert.equal(open(backfill,{at:'2025-05-08T11:00:00Z'}).needsReview,undefined)
  assert.equal(open(backfill).needsReview,undefined)
  assert.deepEqual(open(backfill,{at:future}).changedBasis,[{before:verified,after:replacement}])
})

test('a partial correction affects the whole-record dependency and a later replacement keeps history past',t=>{
  const {call,record,evidence,open}=lab(t)
  const combined=record('展台净宽和帘布颜色',{kind:'decision',body:'展台净宽为三米，帘布颜色为白色。'})
  const independent=evidence('独立验帘布','留存白色帘布实物检查')
  const useWidth=record('据总布置确认展架',{basedOn:[combined]})
  const useColor=record('据实物安排帘布',{basedOn:[independent],refs:[combined]})
  const corrected=call('listen',{
    mode:'record',query:'展台净宽改为两米。',expected:call('brief').expected,
    points:[{topic:'展台净宽',kind:'correction',quote:'展台净宽改为两米',target:combined}]
  }).saved[0].id
  assert.deepEqual(open(useWidth).changedBasis,[{before:combined,after:corrected}])
  assert.equal(open(useColor).needsReview,undefined)
  assert.throws(()=>record('沿用含旧条件的整条内容',{basedOn:[combined]}),/过时/)
  assert.ok(record('按两米重新校验',{basedOn:[corrected]}))
  const partial=open(combined)
  assert.equal(partial.body,'展台净宽为三米，帘布颜色为白色。')
  assert.equal(currentPortion(partial).body,'帘布颜色为白色')
  record('全部展台记录失效，改用新场馆',{kind:'change',replaces:combined})
  const superseded=open(combined)
  assert.equal(superseded.state,'past')
  assert.equal(currentPortion(superseded).state,'past')
  assert.equal(currentPortion(superseded).body,partial.body)
})

test('a legacy proposal can be cited without admitting it as an execution basis',t=>{
  const {record,open}=lab(t)
  const proposal=record('待选搭建方案',{kind:'idea'})
  assert.throws(()=>record('从提议直接执行',{basedOn:[proposal]}),/只供参考/)
  const observed=record('独立测量候选展位',{refs:[proposal]})
  assert.deepEqual(open(observed).refs,[proposal])
  assert.ok(record('用独立测量安排行动',{basedOn:[observed]}))
})

test('a same-turn correction survives when the proposal still names the old premise',t=>{
  const {call,open}=lab(t)
  const initial=call('listen',{
    mode:'record',query:'展台净宽为三米。',
    points:[{topic:'展台净宽',kind:'decision',quote:'展台净宽为三米'}]
  }).saved[0].id
  const proposal=basis=>({purpose:'核验尺寸',result:'展架采购清单',checks:['试摆'],next:'核对测量记录',basis})
  const revised=call('listen',{
    mode:'record',query:'展台净宽改为两米。',expected:call('brief').expected,
    points:[{topic:'展台净宽',kind:'correction',quote:'展台净宽改为两米',target:initial}],plan:proposal([initial])
  })
  const correction=revised.saved[0]?.id
  assert.ok(correction)
  assert.equal(open(initial).replacedBy,correction)
  assert.equal(open(correction).body,'展台净宽改为两米')
  assert.equal(revised.planId,undefined)
  assert.ok(revised.declined.some(item=>item.topic==='本次理解'&&item.note.includes('依据已有变化')))
  const retest=call('listen',{
    mode:'record',query:'展架只试窄架。',expected:call('brief').expected,
    points:[{topic:'展架试摆',kind:'decision',quote:'展架只试窄架'}],plan:proposal([correction])
  })
  assert.ok(retest.planId)
  assert.ok(open(retest.planId).basedOn.includes(correction))
})

test('a scoped judgment can be mentioned but ordinary records cannot replace or depend on it',t=>{
  const {service,work,record,evidence,open}=lab(t)
  const premise=evidence('场地实勘','两条通道均回量过',{source:'测量单第 2 行'})
  const context={thread:'1'.repeat(24)}
  const call=(name,args)=>service.call(name,{work,...args},'mcp',context)
  const initial=call('brief')
  const query='接下来由你负责比较现场布置。'
  const taken=call('listen',{mode:'take',query,assignment:query,expected:initial.expected,generation:initial.handoff.generation})
  assert.equal(taken.effect.owner,'self')
  const current=call('brief')
  const judgment=call('weigh_step',{
    action:'propose',expected:current.expected,generation:current.handoff.generation,phase:current.handoff.phase,
    request:'compare-path',stage:'choose',aim:'布置后保留参观通道',candidate:'用窄架',
    assumption:'窄架不会遮住出口',alternative:'只用墙面',probe:'找现场试摆',
    switchWhen:'出口通道受阻',basedOn:[premise]
  }).id
  assert.ok(judgment)
  assert.deepEqual(open(judgment).basedOn,[premise])
  assert.throws(()=>record('普通修改判断',{kind:'note',replaces:judgment,basedOn:[premise]}),/不能替代判断/)
  assert.throws(()=>record('普通撤回判断',{kind:'withdraw',replaces:judgment}),/不能替代判断/)
  assert.throws(()=>record('将判断当执行前提',{basedOn:[judgment]}),/只供参考/)
  const contextual=record('提及看过助手判断',{refs:[judgment]})
  assert.deepEqual(open(contextual).refs,[judgment])
  assert.equal(open(judgment).state,'current')
})
