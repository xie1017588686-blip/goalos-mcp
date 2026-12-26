// Only for synthetic local work in a fresh test directory. Test receipts
// populate the fixture, not a claim that the supplied method actually works.
import {mkdirSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'

export async function lessonFixture(t,{moduleRoot=new URL('../../',import.meta.url),temp=os.tmpdir()}={}){
  const {initHome,openService,version}=await import(new URL('src/glow/service.mjs',moduleRoot))
  const {extension}=await import(new URL('src/glow/mcp.mjs',moduleRoot))
  const base=mkdtempSync(path.join(temp,'kb-review-')),root=path.join(base,'work'),home=path.join(base,'data')
  for(const p of ['甲工作室','乙工作室']){
    mkdirSync(path.join(root,p),{recursive:true})
    writeFileSync(path.join(root,p,'README.md'),'# '+p+' · 隔离试验')
  }
  initHome(home,root)
  let svc,tools
  const reopen=()=>{
    svc?.close()
    svc=openService(home,{scan:false})
    tools=new Map(extension(svc).tools.map(x=>[x.name,x]))
  }
  reopen()
  t.after(()=>{svc.close();rmSync(base,{recursive:true,force:true})})
  const user={threadId:randomUUID()},other={threadId:randomUUID()}
  const call=(name,args={},meta=user)=>tools.get(name).run(null,args,meta)
  const projects=call('library',{category:'project'}).items
  const make=(title,project)=>call('new_work',{title,parent:projects.find(x=>x.project===project).id}).id
  const work=make('方法复验','甲工作室'),peer=make('同项目新话题','甲工作室'),away=make('不同项目','乙工作室')
  const brief=(id=work,who=user)=>call('brief',{work:id},who)
  const current=(id=work,who=user)=>{
    const {expected,handoff:{generation,phase}}=brief(id,who)
    return {work:id,expected,generation,phase}
  }
  const take=(id=work,who=user)=>{
    const {work,expected,generation}=current(id,who)
    const query='这件工作这次就你接着负责吧'
    const r=call('listen',{work,expected,generation,query,assignment:query,mode:'take'},who)
    assert.equal(r.effect.owner,'self')
  }
  for(const id of [work,peer,away])take(id)
  const edit=(action,fields={},id=work)=>call('revise_lesson',{action,request:randomUUID(),...current(id),...fields})
  const record=(body='两份模拟材料的试用记录',id=work,fields={})=>call('remember',{
    work:id,kind:'evidence',title:'本机隔离样例',source:'甲工作室/模拟/观察.md',body,...fields})
  const trial=card=>{
    const basis=record().id
    const input={work,baseline:'test fixture',candidate:card.trialKey,checks:[
      {id:'problem',area:'problem',before:false,after:true},
      {id:'control',area:'guard',before:true,after:true},
      {id:'different',area:'transfer',before:false,after:true}]}
    const {receipt}=call('study',input)
    const result=call('log_study',{...current(),...input,receipt,basedOn:[basis],
      title:'用于构造模拟库的测试夹具',body:'仅测试生命周期',reason:'模拟数据，不作实际结论',
      source:'甲工作室/模拟/数据.md',keep:'不改原版',next:'换真实任务复核'})
    return {study:result.id,reference:'甲工作室/模拟/复验.md',unseenCase:'在另一份模拟任务上构造换题记录'}
  }
  const adopt=(card,verification=trial(card))=>edit('adopt',{id:card.id,revision:card.revision,reason:'隔离样例',verification})
  return {work,peer,away,user,other,root,home,version,reopen,call,brief,current,take,record,trial,edit,adopt,get svc(){return svc}}
}
