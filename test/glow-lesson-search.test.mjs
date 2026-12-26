import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {createWork} from '../src/glow/journal.mjs'
import {lessonSearch} from '../src/glow/lesson-search.mjs'
import {initHome,openService} from '../src/glow/service.mjs'

const owner={thread:'7'.repeat(24),profileHash:'lesson-search-fixture'}
const citation={
  title:'从成熟项目追引用时，把正文署名和实际链接分开',
  principle:'核对原文和版本。读问题、文档和维护记录时同时留意具名引用和亲自附的链接。没链接的署名先当线索，另查原仓库是否存在、是否真的相关。示例、安装命令和同一来源的转述不要重复计数。',
  appliesWhen:'从 GitHub、社区、文章或播客沿引用寻找小项目或原作者，又不想漏掉只提了名字的来源时。',
  counterexample:'出现仓库样式的路径、演示代码或他人否定的项目不能证明借鉴关系。其他行业仍需亲自辨认作者和方向，出处不授予使用权限。',
  scope:'general',sources:['https://www.iana.org/domains/reserved']
}

function fixture(t){
  const dir=mkdtempSync(path.join(tmpdir(),'glow-lesson-search-'))
  const root=path.join(dir,'workspace')
  const home=path.join(dir,'home')
  mkdirSync(root)
  initHome(home,root)
  const svc=openService(home,{scan:false})
  t.after(()=>{svc.close();rmSync(dir,{recursive:true,force:true})})
  const work=createWork(svc.db,{title:'检索对照'}).id
  const other=createWork(svc.db,{title:'外部工作'}).id
  const first=svc.call('brief',{work},'mcp',owner)
  const query='请你接着负责经验检索'
  svc.call('listen',{work,query,assignment:query,mode:'take',expected:first.expected,
    generation:first.handoff.generation},'mcp',owner)
  const brief=svc.call('brief',{work},'mcp',owner)
  const candidate=svc.call('revise_lesson',{work,action:'propose',request:'search-fixture',card:citation,
    expected:brief.expected,generation:brief.handoff.generation,phase:brief.handoff.phase},'mcp',owner)
  const cardInsert=svc.db.prepare(`INSERT INTO glow_learning_cards(id,work,scope,revision,status,title,search,fingerprint,updated)
    VALUES(?,?,?,1,?,?,?,?,?)`)
  const bodyInsert=svc.db.prepare(`INSERT INTO glow_learning_revisions(id,revision,status,event,action,runtime,body,reason)
    VALUES(?,1,?,?,'propose','fixture',?,'fixture')`)
  let idNumber=0
  function add(fields={},options={}){
    const id='l_'+(++idNumber).toString(16).padStart(32,'0')
    const body={title:'检索示例',principle:'核验做法',appliesWhen:'独立测试',counterexample:'条件变化时重新试验',
      scope:'general',sources:citation.sources,dependencies:[],...fields}
    const indexed=[body.title,body.principle,body.appliesWhen,body.counterexample,...(body.cues??[])]
      .join(' ').normalize('NFKC').toLocaleLowerCase('und')
    const status=options.status??'adopted'
    cardInsert.run(id,options.work??work,body.scope,status,body.title,indexed,id,options.updated??'2026-12-01T00:00:00.000Z')
    bodyInsert.run(id,status,candidate.event,JSON.stringify(body))
    return id
  }
  const find=(query,args={})=>svc.call('lessons',{work,query,...args},'mcp',owner)
  return {add,find,other,db:svc.db}
}

test('a card with no cues answers terse and spoken Chinese searches without taking over other domains',t=>{
  const f=fixture(t)
  const wanted=f.add(citation)
  for(const query of ['项目引用','项目、引用','这个博主提过名字但没挂地址，我想找原作',citation.title]){
    assert.deepEqual(f.find(query).items.map(x=>x.id),[wanted],query)
  }
  for(const query of ['Excel 公式引用','Excel 公式 引用','公式引用','引用 公式','引用 排版','参考文献排版',
    '引用书目要按照出版日期自动编号','引用 去重','！——']){
    assert.deepEqual(f.find(query).items,[],query)
  }
  assert.deepEqual(f.find('引用 去重',{alternatives:['同一来源 重复计数']}).items.map(x=>x.id),[wanted])
  const spreadsheet=f.add({title:'Excel 公式引用',principle:'锁定电子表格的公式引用和单元格地址'})
  const bibliography=f.add({title:'参考文献排版',principle:'按期刊要求核对引文格式和参考文献目录'})
  assert.deepEqual(f.find('Excel 公式引用').items.map(x=>x.id),[spreadsheet])
  assert.deepEqual(f.find('参考文献排版').items.map(x=>x.id),[bibliography])
})

test('different Chinese and English cards use independent words and cues',t=>{
  const f=fixture(t)
  const chinese=f.add({title:'停机后再查预紧力',principle:'校正传送带上导轮的张力后复查走偏',
    appliesWhen:'输送设备的导轮反复跑偏',cues:['皮带调偏']})
  const english=f.add({title:'Reduce feed pressure on a stretch seam',
    principle:'If the seam puckers, hold the needle constant and adjust the feed pressure.',
    appliesWhen:'Differential feed on stretch knit fabrics'})
  const network=f.add({title:'Confirm the port before changing firewalls',principle:'Verify the listening address and port'})
  f.add({title:'Support coating production',principle:'Check the exhaust specification with the installer'})
  assert.equal(f.find('传送带 张力').items[0]?.id,chinese)
  assert.equal(f.find('皮带调偏').items[0]?.id,chinese)
  assert.equal(f.find('my seam puckers after increasing feed pressure').items[0]?.id,english)
  assert.deepEqual(f.find('pressure vessel').items,[])
  assert.deepEqual(f.find('port').items.map(x=>x.id),[network])
  assert.deepEqual(f.find('port exhaust').items,[])
  const englishDictation='Well, before answering there are a few other parts I might want to mention. '.repeat(190)
  assert.equal(f.find(englishDictation+'feed pressure seam puckers').items[0]?.id,english)
  const chineseDictation='这次我先把这些背景情况和遇到的各种问题讲清楚，等对完其他事情。'.repeat(400)
  assert.equal(f.find(chineseDictation+'再确认传送带的张力和走偏').items[0]?.id,chinese)
})

test('alternative phrasing is bounded and its partial matches do not accumulate across variants',t=>{
  const score=(query,alternatives,card=citation)=>{
    const rank=lessonSearch(query,alternatives)
    const search=[card.title,card.principle,card.appliesWhen,card.counterexample].join(' ').toLowerCase()
    return rank?.({title:card.title,search})??0
  }
  const unrelated='find the original without an address'
  assert.equal(score(unrelated,[]),0)
  assert.ok(score(unrelated,['具名引用 链接'])>0)
  assert.ok(score('引用 去重',['同一来源 重复计数'])>0)
  assert.equal(score(unrelated,['收录 引用','索引 署名']),0)
  assert.equal(score(unrelated,['无记录','无署名','文献目录','抓取结果','具名引用 链接']),0)
  assert.ok(score(citation.title,[])>score(unrelated,[citation.title]))
  const verbose='这次先记下这段讨论，跟着整理过程。'.repeat(250)+'我想了解从成熟项目追引用时，把正文署名和实际链接分开'
  const plan=lessonSearch(verbose,['具名引用 链接','线索 原作者','文档 署名','来源 是否相关'])
  assert.equal(typeof plan,'function')
  assert.ok(score(verbose,[])>0)
})

test('visibility, global ordering and pagination precede materializing the final page',t=>{
  const f=fixture(t)
  const preferred=f.add({title:'独立核对原发日期',principle:'逐项检查原发日期和转述日期'},
    {updated:'2020-01-01T00:00:00.000Z'})
  f.add({title:'独立核对原发日期',scope:'project'},
    {work:f.other,updated:'2030-01-01T00:00:00.000Z'})
  f.add({title:'独立核对原发日期'},
    {work:f.other,status:'candidate',updated:'2030-01-01T00:00:00.000Z'})
  const extras=[]
  f.db.exec('BEGIN')
  for(let i=0;i<600;i++){
    const fields=i<30?{title:`对照 ${i} 的原发日期与独立转载`,principle:'独立检查记录，按原发日期统计'}
      :{title:`设备 ${i} 保压检查`,principle:'核对现场交接。'+'停下检查油管和阀门状态。'.repeat(4),
        appliesWhen:'挂牌之后进行独立测试，前段仅用于留存交接情况。'}
    const id=f.add(fields)
    if(i<30)extras.push(id)
  }
  f.db.exec('COMMIT')
  const query='独立核对原发日期'
  const first=f.find(query,{limit:24})
  assert.deepEqual(first.items.map(x=>x.id),[preferred,...extras.slice(0,23)])
  assert.equal(first.nextOffset,24)
  const second=f.find(query,{limit:24,offset:first.nextOffset})
  assert.deepEqual(second.items.map(x=>x.id),extras.slice(23))
  assert.equal(second.nextOffset,undefined)
  assert.deepEqual(f.find(query,{status:'candidate'}).items,[])
})
