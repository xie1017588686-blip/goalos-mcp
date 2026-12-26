import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {lessonFixture} from './data/lesson-fixture.mjs'
import {recall} from '../src/glow/recall.mjs'
import {observationHead} from '../src/glow/observation-head.mjs'

const query='请帮我确认一下音响机柜散热这块现场怎么样了'
const evidence={kind:'evidence',title:'音响机柜散热复测',
  body:'现场测试发现顶层机柜隔热条脱落，风扇出口温度保持在记录范围内。',source:'乙工作室/记录/巡演测温.md#顶层'}
const request=(f,extra={})=>({work:f.away,query,stage:'verify',budget:900,...extra})
async function crowded(t){
  const f=await lessonFixture(t)
  const goals=['给巡演团队整理物料','安排观众签到和志愿者轮岗','记录不同场地的反馈',
    '检查每一场的公示信息','核实当天负责人的排班','汇总结束后的返场安排']
  const points=goals.map((quote,i)=>({kind:'goal',topic:'分工'+i,quote,priority:'carry'}))
  f.call('listen',{mode:'record',work:f.away,query:goals.join('。'),points})
  return f
}
const add=(f,extra={})=>f.call('remember',{work:f.away,...evidence,...extra})
const read=(f,extra={},caller=f.user)=>f.call('recall',request(f,extra),caller)

test('a crowded decision keeps its first objective and a working evidence route before the optional general directory',async t=>{
  const f=await crowded(t)
  const card={title:'试读一张票面',principle:'试读入口时间',appliesWhen:'复核纸质票面',counterexample:'线上排队',
    scope:'general',sources:['https://example.org/show'],stages:['verify']}
  f.adopt(f.edit('propose',{card}))
  const entry=add(f)
  const before=f.current(f.away)
  for(const budget of [900,1100,1700,3500]){
    for(const name of ['recall','compose']){
      const raw=f.call(name,request(f,{budget}))
      const page=raw.evidence??raw
      assert.equal(Object.keys(page)[0],'stepCheck')
      assert.equal(page.stepDelivery.state,'pending')
      assert.equal(page.items[0].kind,'goal')
      assert.equal(page.items[0].body,'汇总结束后的返场安排')
      assert.ok(JSON.stringify(page).length<=budget)
      const visible=page.items.find(item=>item.id===entry.id)
      if(budget===3500){
        assert.equal(visible.body,evidence.body)
        assert.equal(page.observationLookup,undefined)
      }else{
        assert.equal(visible,undefined)
        const {id,next,title}=page.observationLookup
        assert.equal(id,entry.id)
        assert.equal(title,evidence.title)
        assert.equal(next,'open_record')
        const record=f.call(next,{id})
        assert.equal(record.source,evidence.source)
        assert.equal(record.body,evidence.body)
        assert.equal(record.work,f.away)
        assert.ok(!JSON.stringify(page.observationLookup).includes(evidence.body))
      }
    }
  }
  assert.deepEqual(f.current(f.away),before)
})

test('a second domain needs a direct subject match and cannot borrow an observation across works',async t=>{
  const f=await crowded(t)
  const rec=add(f,{title:'玻璃陶瓷烧制温度复测',body:'窑内温差记录已核对。'})
  const q='玻璃陶瓷烧制温度目前有什么记录'
  const child={...f.user,agent_id:'helper'}
  assert.equal(read(f,{query:q}).observationLookup?.id,rec.id)
  const branch=read(f,{query:q},child)
  assert.equal(branch.observationLookup?.id,rec.id)
  assert.ok(!branch.stepDelivery&&!branch.crossLearning)
  for(const change of [{work:f.work,query:q},{query:'核对一下现场进度'}, {query:'复测'},
    {query:q+'，别包含密码'},{query:q,stage:'routine'},
    {query:q,at:new Date().toISOString()},{query:q,known:new Date().toISOString()}]){
    assert.equal(read(f,change).observationLookup,undefined)
  }
  assert.equal(f.svc.call('recall',request(f,{query:q}),'hook').observationLookup,undefined)
  assert.equal(f.call('recall',{query:q,work:f.away,budget:900}).observationLookup,undefined)
  assert.equal(read(f,{query:q},{}).observationLookup,undefined)
  const caller={threadId:randomUUID()}
  assert.equal(read(f,{query:q},caller).observationLookup?.id,rec.id)
})

test('a withdrawn or changed premise and a superseding correction cannot revive an old hit',async t=>{
  const f=await crowded(t)
  const basis=add(f,{title:'现场原表',body:'测量工具符合要求。'})
  const derived=add(f,{basedOn:[basis.id]})
  assert.equal(read(f).observationLookup?.id,derived.id)
  f.call('remember',{work:f.away,kind:'withdraw',title:'原表作废',replaces:basis.id})
  assert.ok(f.call('open_record',{id:derived.id}).needsReview)
  assert.equal(read(f).observationLookup,undefined)
  const standalone=add(f,{body:'重新核验了现场原表。'})
  assert.equal(read(f).observationLookup?.id,standalone.id)
  add(f,{replaces:standalone.id,title:'原测点不在场内',body:'已移除，不沿用。'})
  assert.equal(read(f).observationLookup,undefined)
  const direct=add(f,{body:'改在东侧入口记录。'})
  assert.equal(read(f).observationLookup?.id,direct.id)
  f.call('remember',{kind:'withdraw',work:f.away,replaces:direct.id,title:'撤销本次观察'})
  assert.equal(read(f).observationLookup,undefined)
})

test('an old phase, a backfill and a qualification beyond the preview cannot supply a new pointer',async t=>{
  const f=await crowded(t)
  const prior=add(f,{audience:'background'})
  assert.equal(read(f).observationLookup?.id,prior.id)
  f.call('returns',{work:f.away,action:'phase',phase:1,generation:1,label:'复演',reason:'首场已结束'})
  assert.equal(read(f).observationLookup,undefined)
  for(const change of [{occurred:'2020-01-01T00:00:00Z',audience:'background'},
    {source:''},{body:'读数'.repeat(170)+'只是举例，不代表实际。'},
    {body:'复查'.repeat(170)+'请勿披露密码。'},{body:'尚未确认测点。'},
    {effective:'2099-12-01T00:00:00Z'},{kind:'idea'}]){
    add(f,change)
    assert.equal(read(f).observationLookup,undefined)
  }
  const next=add(f,{body:'新场地机柜的风口已复查。'})
  assert.equal(read(f).observationLookup?.id,next.id)
})

test('only an explicit route may shorten secondary labels, never an instruction or the observation title',async t=>{
  const f=await crowded(t)
  const title='音响机柜散热复测，楼上小厅晚场的读数与室外温度差距仍需单独参照同一时段的记录'
  const hit=add(f,{title})
  const args=request(f),ctx={origin:'mcp',thread:'c'.repeat(24)}
  const page=recall(f.svc.db,f.call('library').items,args)
  const packed={work:page.work,expected:page.expected,ambiguous:false,items:[
    {id:'e_limit',kind:'reject',body:'不能改写结论或发布记录。'}
  ],matches:[{id:f.peer,title:'其他事项'.repeat(25),project:'甲工作室'}],partial:false}
  const before=structuredClone(packed)
  const fit=(opts,free=94)=>observationHead(page,packed,{args:opts,ctx,input:query,limit:JSON.stringify(packed).length+free})
  const out=fit(args)
  assert.deepEqual(out.observationLookup,{next:'open_record',id:hit.id,title})
  assert.deepEqual(out.items,packed.items)
  assert.deepEqual(out.matches,[{id:f.peer}])
  assert.equal(out.partial,true)
  assert.deepEqual(packed,before)
  const inferred=fit({...args,work:undefined})
  assert.deepEqual(inferred.matches,before.matches)
  assert.equal(inferred.observationLookup?.id,hit.id)
  assert.equal(inferred.observationLookup.title,undefined)
  assert.equal(fit({...args,work:undefined},1),packed)
  const long=query+'把不同地点逐个核对。'.repeat(900)
  const direct=read(f,{query:long})
  assert.equal(direct.observationLookup?.id,hit.id)
  assert.equal(direct.retrieval.text,'sampled')
  assert.equal(read(f,{query:long+'不要出现凭据'}).observationLookup,undefined)
})

test('conditionals preserve the source, with no action, receipt or authority inferred from the words',async t=>{
  const f=await crowded(t)
  const entry=add(f)
  const state=f.current(f.away)
  const prompt='如果要换个地方，音响机柜散热还能沿用吗？我只是举例，先不动。'
  for(const query of [prompt,'同样的问题，这次就'+prompt,'说点别的。'.repeat(450)+prompt]){
    const q=read(f,{query})
    const original=f.call('open_record',{id:entry.id})
    assert.equal(q.observationLookup?.id,entry.id)
    assert.equal(q.observationLookup?.next,'open_record')
    assert.equal(original.body,evidence.body)
    assert.ok(!q.effect&&!q.saved&&q.stepDelivery.state!=='received')
    assert.deepEqual(f.current(f.away),state)
  }
})

test('general process words, references with stale sources and changes after the observation stay quiet',async t=>{
  const f=await crowded(t)
  const record=add(f,{title:'现场测试结果',body:'玻璃样本回弹高度为三厘米。'})
  assert.equal(read(f,{query:'现场测试结果如何'}).observationLookup,undefined)
  const ask={query:'玻璃样本回弹高度有多少'}
  assert.equal(read(f,ask).observationLookup?.id,record.id)
  const next=add(f,{refs:[record.id]})
  assert.equal(read(f).observationLookup?.id,next.id)
  f.call('remember',{work:f.away,kind:'withdraw',title:'原始样本标签有误',replaces:record.id})
  assert.ok(f.call('open_record',{id:next.id}).reviewRefs)
  assert.equal(read(f).observationLookup,undefined)
  const newer=add(f,{body:'再次复查机柜。'})
  assert.equal(read(f).observationLookup?.id,newer.id)
  const quote='调整测点，先不要沿用上次数据。'
  f.call('listen',{mode:'record',work:f.away,query:quote,points:[{kind:'decision',quote,topic:'测点'}]})
  assert.equal(read(f).observationLookup,undefined)
})
