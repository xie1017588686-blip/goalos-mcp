import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {initHome,openService} from '../src/glow/service.mjs'
import {sessionFromMeta} from '../src/glow/session.mjs'

function lab(t){
  const parent=fs.realpathSync(os.tmpdir())
  const root=fs.mkdtempSync(path.join(parent,'glow-recovery-'))
  const workspace=path.join(root,'workspace')
  const home=path.join(root,'home')
  fs.mkdirSync(workspace)
  initHome(home,workspace)
  let service=openService(home)
  const work=service.call('new_work',{title:'漆器展陈',project:'木槿展厅'}).id
  const original=sessionFromMeta({threadId:'d4a34d5c-423a-407f-8014-869f8ec881ba'})
  const receiver=sessionFromMeta({threadId:'88ecb362-2fbd-4f00-aed6-dacb6956b853'})
  const call=(name,args={},session=receiver)=>service.call(name,{work,...args},'mcp',session)
  function restart(){service.close();service=openService(home)}
  t.after(()=>{
    service.close()
    assert.equal(path.dirname(fs.realpathSync(root)),parent)
    assert(path.basename(root).startsWith('glow-recovery-'))
    fs.rmSync(root,{recursive:true,force:true})
  })
  return {call,original,restart}
}

test('recall and compose keep dated status and scope together through the service response budget',t=>{
  const {call,restart}=lab(t)
  const old=call('remember',{kind:'evidence',title:'装置定位已经完成',occurred:'2024-03-01T08:00:00Z',
    body:'空展台核验。'.repeat(180),keep:'仅空展台，无装置。',next:'发现场布置安排',source:'布置自检原件.md'})
  const fresh=call('listen',{mode:'record',query:'再核对装置定位。',points:[
    {topic:'装置定位',kind:'request',quote:'再核对装置定位',validFor:'phase',priority:'carry'},
  ]}).saved[0]
  const retract=call('remember',{kind:'evidence',title:'展架选定',occurred:'2024-03-01T09:00:00Z',
    body:'展架旧结果。'.repeat(100)})
  const replacement=call('remember',{kind:'evidence',title:'展架拆除',body:'场地已净空。',replaces:retract.id})
  restart()

  for(const name of ['recall','compose']){
    const page=(args)=>{const result=call(name,args);return result.evidence??result}
    let observations=0, scoped=0, pointers=0, carry=0
    for(const budget of [900,1050,1600,2400,5000,9000]){
      const result=page({query:'装置定位',budget})
      assert(JSON.stringify(result).length<=budget)
      const pin=result.carry?.find(x=>x.id===fresh.id)
      if(pin){
        carry++
        assert.equal(pin.phase,1)
        assert(pin.time)
      }
      for(const item of result.items){
        assert(item.time&&item.state&&item.origin&&item.applicability)
        if(item.pointer){pointers++;assert.equal(item.title,undefined);assert.equal(item.body,undefined)}
        if(item.id===old.id){
          observations++
          assert.equal(item.applicability,'observation')
          assert.equal(item.time,'2024-03-01T08:00:00.000Z')
          if(!item.pointer)assert.equal(item.keep,'仅空展台，无装置。')
        }
        if(item.id===fresh.id){
          scoped++
          assert.equal(item.applicability,'recorded-position')
          assert.equal(item.interpretation.validity.phase,1)
        }
      }
    }
    assert(observations>0&&scoped>0&&pointers>0&&carry>0)
    const history=page({query:'原来展架选定的记录',budget:5000}).items.find(x=>x.id===retract.id)
    assert.equal(history.state,'past')
    assert.equal(history.applicability,'history')
    assert.equal(history.replacedBy,replacement.id)
  }
  assert.equal(call('open_record',{id:old.id}).next,'发现场布置安排')
})

test('a fresh reader receives the new direction without recovering the incompatible old actions',t=>{
  const {call,original,restart}=lab(t)
  const start='这件事你接着做。先在空展台排看展动线。'
  const accepted=call('listen',{mode:'take',query:start,assignment:'这件事你接着做',generation:0,expected:0,
    points:[{topic:'排看展动线',kind:'goal',quote:'先在空展台排看展动线'}],
    plan:{purpose:'核对空展台动线',result:'一次隔离试排',checks:['按入口顺序走一遍'],next:'开始空展台试排'}},original)
  assert(accepted.planId)
  const planned=call('brief',{},original)
  assert.equal(planned.reading.next,'开始空展台试排')
  assert.equal(planned.nextSource.type,'proposal')
  const trial=call('remember',{kind:'evidence',audience:'background',basedOn:[accepted.planId],title:'隔离试排完成',
    body:'实测入口畅通。',reason:'预计入口有遮挡。',keep:'空展台条件。',next:'放一件样品再试',source:'试排记录.md'},original)
  const examined=call('brief')
  assert.equal(examined.reading.status,'assistant')
  assert.equal(examined.reading.next,undefined)
  assert.equal(examined.checkpoint.nextTest,'放一件样品再试')
  assert.equal(examined.nextSource.type,'follow-up')

  const direction=call('listen',{mode:'record',query:'任何实物暂不入场。',points:[
    {topic:'实物入场',kind:'hold',quote:'任何实物暂不入场',priority:'carry'},
  ]},original).saved[0]
  restart()
  for(const budget of [1600,2400,4500,9000]){
    const resumed=call('brief',{budget})
    assert(resumed.carry.some(x=>x.id===direction.id))
    assert.equal(resumed.reading.status,'assistant')
    assert.equal(resumed.reading.reviewAfter.id,direction.id)
    assert.equal(resumed.reading.next,undefined)
    assert.equal(resumed.checkpoint.id,trial.id)
    assert.equal(resumed.checkpoint.status,'observed')
    assert.equal(resumed.checkpoint.nextTest,undefined)
    assert.equal(resumed.checkpoint.reviewAfter.id,direction.id)
    assert.equal(resumed.next,undefined)
  }
  assert.equal(call('open_record',{id:accepted.planId}).frame.next,'开始空展台试排')
  assert.equal(call('open_record',{id:trial.id}).next,'放一件样品再试')
})

test('a newer delivery takes precedence over an older test without hiding either result',t=>{
  const {call,original,restart}=lab(t)
  const start='这件事你接着做。目标是让观众可独立找到展品。'
  const accepted=call('listen',{mode:'take',query:start,assignment:'这件事你接着做',generation:0,expected:0,
    points:[{topic:'查找展品',kind:'goal',quote:'目标是让观众可独立找到展品'}],
    plan:{purpose:'验证寻路',result:'小规模试走',checks:['从入口查找展品'],next:'找一位新观众'}},original)
  const sample={kind:'evidence',audience:'background',basedOn:[accepted.planId],title:'观众试走',body:'入口处试走通过。',
    reason:'预计要问路。',source:'试走记录.md',next:'换入口再测'}
  const partial=call('remember',sample,original)
  assert.equal(call('brief').checkpoint.status,'partial')
  assert.equal(call('brief').checkpoint.nextTest,undefined)
  const observed=call('remember',{...sample,replaces:partial.id,keep:'仅首层入口。'},original)
  assert.equal(call('brief').checkpoint.nextTest,'换入口再测')

  const result=call('remember',{kind:'done',title:'换入口复验完成',body:'第二入口三人试走通过。',
    source:'两入口验收.md',next:'把验收记录交展厅归档'},original)
  restart()
  const resumed=call('brief',{budget:1600})
  assert.equal(resumed.results[0].id,result.id)
  assert.equal(resumed.checkpoint.id,observed.id)
  assert.equal(resumed.checkpoint.reviewAfter.id,result.id)
  assert.equal(resumed.checkpoint.nextTest,undefined)
  assert.equal(resumed.next,'把验收记录交展厅归档')
  assert.equal(resumed.nextSource.id,result.id)
})
