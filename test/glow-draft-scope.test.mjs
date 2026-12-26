import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { initHome, openService } from '../src/glow/service.mjs'
import { sessionFromMeta } from '../src/glow/session.mjs'

function fixture(t) {
  const scratch=fs.realpathSync(process.env.GLOWOS_CONTINUITY_TEMP??os.tmpdir())
  const dir=fs.mkdtempSync(path.join(scratch,'glow-draft-scope-'))
  const root=path.join(dir,'work'), home=path.join(dir,'data')
  fs.mkdirSync(root)
  initHome(home,root)
  const service=openService(home)
  const session=sessionFromMeta({threadId:'a48cc641-0458-45cc-8373-83d907e95356'})
  const work=service.call('new_work',{title:'河岸展览'}).id
  const call=(name,args={},where=work)=>service.call(name,{work:where,...args},'mcp',session)
  const point=(topic,quote,terms={},where=work)=>{
    const reply=call('listen',{query:quote,mode:'record',points:[{topic,quote,aspect:'delivery',kind:'decision',...terms}]},where)
    assert.equal(reply.saved.length,1,JSON.stringify(reply.declined))
    return reply.saved[0].id
  }
  t.after(()=>{
    service.close()
    assert.equal(path.dirname(fs.realpathSync(dir)),scratch)
    assert(path.basename(dir).startsWith('glow-draft-scope-'))
    fs.rmSync(dir,{force:true,recursive:true})
  })
  return { call, point, service }
}

const rejected=error=>error.status===409&&/重新选择/.test(error.message)

test('the three-line museum reply is checked independently of the one-item exhibition display',t=>{
  const {call,point}=fixture(t)
  const a=point('给小杜的回报长度','在借展变更页回给小杜三行',{unit:'lines',count:3})
  const b=point('展板时间线数量','街道展板先做一条时间线',{unit:'items',count:1})
  const draft='展板只放匿名转写，不放原声。\n12 月 4 日才收到馆里的限制。\n录制人身份还要查原件。'
  const unscoped=call('brief',{draft,query:'给小杜的回报长度'}).draftCheck
  assert.equal(unscoped.status,'checked')
  assert.deepEqual(unscoped.against.map(item=>item.id),[a])
  assert.equal(unscoped.options,undefined)
  assert.equal(unscoped.actual.items,0)
  const chosen=call('brief',{draft,deliveryIds:[a]}).draftCheck
  assert.equal(chosen.status,'checked')
  assert.deepEqual(chosen.against,[{
    id:a,topic:'给小杜的回报长度',unit:'lines',expected:3,actual:3,equal:true,
  }])
  const combined=call('brief',{draft:'1. '+draft,deliveryIds:[a,b,a]}).draftCheck
  assert.deepEqual(combined.against.map(item=>[item.id,item.actual,item.equal]),[[a,3,true]])
  assert.equal(combined.status,'review_required')
  assert.deepEqual(combined.review.map(item=>item.id),[b])
  assert(!('equal' in combined.review[0]))
  assert(!JSON.stringify(call('timeline')).includes(draft))
})

test('one extant quantity requirement is applied even after newer delivery notes',t=>{
  const {call,point}=fixture(t)
  assert.equal(call('brief',{draft:'尚无格式。'}).draftCheck.status,'no_rules')
  const length=point('邮件格式','给街道办的报告写两句',{unit:'sentences',count:2})
  for(let i=1;i<=15;i++)point('交件方式 '+i,'给第 '+i+' 个组放纸稿')
  const brief=call('brief',{draft:'稿件已结。请看附件。'})
  assert(!brief.delivery.items.some(row=>row.id===length))
  assert.equal(brief.draftCheck.status,'checked')
  assert.equal(brief.draftCheck.against[0].id,length)
  assert.equal(brief.draftCheck.against[0].equal,true)
  assert.throws(()=>call('brief',{draft:'稿件已结。',deliveryIds:[brief.delivery.items[0].id]}),rejected)
})

test('rejects other works and inactive rules before evaluating any part of a draft',t=>{
  const {call,point,service}=fixture(t)
  const other=service.call('new_work',{title:'另一个独立刊物'}).id
  const elsewhere=point('独立刊物字数','独立刊物按三项写',{unit:'items',count:3},other)
  const baseline=point('邮件行数','长期通知给馆里三行',{unit:'lines',count:3})
  const superseded=point('邮件数量','先准备五项',{unit:'items',count:5})
  const replacement=point('邮件数量','永久改用四项列表',{kind:'change',target:superseded,unit:'items',count:4,countTarget:'format'})
  const veto=point('不要做的样稿','已否决两行样稿',{kind:'reject',unit:'lines',count:2})
  const affected=point('已经不合适的交件','邮寄时添一句问候',{unit:'sentences',count:1})
  call('remember',{kind:'evidence',title:'地址已取消',body:'查证了书面记录',affects:[affected]})
  const active=call('brief',{draft:'有待核对。'}).draftCheck
  assert.deepEqual(active.options.map(x=>x.id),[replacement,baseline])
  for(const id of [elsewhere,superseded,veto,affected,'e_'+'f'.repeat(32)]){
    assert.throws(()=>call('brief',{draft:'据以准备。',deliveryIds:[baseline,id]}),rejected)
  }
  assert.throws(()=>call('brief',{draft:'据以准备。',deliveryIds:'someone-else'}),/deliveryIds/)
  assert.equal(call('brief',{draft:'据以准备。',deliveryIds:[replacement]}).draftCheck.against[0].equal,false)
})

test('a day-only override replaces its baseline in draft checks and then expires',t=>{
  const {call,point}=fixture(t)
  const base=point('馆方的报送行数','一般提交三行',{unit:'lines',count:3})
  const trial=point('馆方的报送行数','今天只提交两行',{unit:'lines',count:2,kind:'change',target:base,validFor:'day'})
  const during=call('brief',{draft:'第一行\n第二行'})
  assert.equal(during.draftCheck.against[0].id,trial)
  assert.equal(during.draftCheck.against[0].equal,true)
  assert.throws(()=>call('brief',{draft:'第一行\n第二行',deliveryIds:[base]}),rejected)
  const afterDate=during.active.find(item=>item.id===trial).validity.until
  const expired={at:afterDate,known:afterDate,draft:'第一行\n第二行\n第三行'}
  const after=call('brief',expired)
  assert.equal(after.draftCheck.against[0].id,base)
  assert.equal(after.draftCheck.against[0].equal,true)
  assert.throws(()=>call('brief',{...expired,deliveryIds:[trial]}),rejected)
})
