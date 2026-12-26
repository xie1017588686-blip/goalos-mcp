import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {parseArgs} from 'node:util'

// Run on synthetic records with the same records and query order in each edition.
// No preparation copies a live work database or loads external services.
const {values: opts} = parseArgs({options:{
  baseline:{type:'string'}, scratch:{type:'string'}, output:{type:'string'},
  iterations:{type:'string',default:'40'}, 'keep-data':{type:'boolean',default:false},
}})
if (!opts.baseline || !opts.scratch || !opts.output) {
  throw Error('Usage: node scripts/bench-glow.mjs --baseline DIR --scratch DIR --output FILE [--iterations 40] [--keep-data]')
}
const iterations=Number(opts.iterations)
if (!Number.isSafeInteger(iterations)||iterations<12||iterations>500) throw Error('iterations must be 12–500')
const source=fileURLToPath(new URL('..',import.meta.url))
async function build(location) {
  const resolve = rel => import(pathToFileURL(path.resolve(location,rel)))
  const [store,journal,recall] = await Promise.all([
    resolve('src/glow/store.mjs'),resolve('src/glow/journal.mjs'),resolve('src/glow/recall.mjs'),
  ])
  return {...store,...journal,...recall}
}
const baseline=await build(opts.baseline)
const candidate=await build(source)
const scratch=path.resolve(opts.scratch)
fs.mkdirSync(scratch,{recursive:true})
const run=fs.mkdtempSync(path.join(scratch,'size-'))
const shapes=[
  {name:'small',works:103,records:33},
  {name:'20k',works:500,records:20001},
  {name:'50k',works:1000,records:50001},
]
const elapsed=fn=>{
  const before=performance.now()
  const value=fn()
  return {ms:performance.now()-before,value}
}
function quantiles(samples) {
  const s=[...samples].sort((a,b)=>a-b)
  const value=p=>Number(s[Math.ceil(p*s.length)-1].toFixed(4))
  return {p50Ms:value(.5),p95Ms:value(.95),maxMs:value(1)}
}
function instant(day) {
  return new Date(Date.UTC(2025,2,day,12)).toISOString()
}
function seed(file,shape) {
  const db=baseline.openStore(file,run)
  const insertWork=db.prepare("INSERT INTO works(id,project,title,created,category) VALUES(?,?,?,?,?)")
  const insert=db.prepare(`INSERT INTO events
    (id,work,kind,title,body,reason,keep,next,refs,replaces,origin,occurred,effective,recorded,source,fingerprint)
    VALUES(?,?,?,?,?,'','','','[]',?,'import',?,?,?,'','fixture')`)
  const fts=db.prepare('INSERT INTO search(rowid,terms) VALUES(?,?)')
  const works=Array.from({length:shape.works},(_,i)=>({
    id:'w_fixture_'+i,project:'资料组'+(i%17),title:'样本馆藏'+i,category:'note',present:1,count:0,
  }))
  const rareWords=['古银杏漆','孔雀石粉','紫藤花纸','锅炉铜牌','红砖灰浆','樟木标签']
  const wordList=['开放时间','核对顺序','后台记录','资料整理','例行状态','另行检查','保留旧物','过滤表格','天气提醒','附页跳转']
  function event(id,work,kind,title,occurred=1,recorded=occurred,effective=occurred,replaces=null,body='') {
    const {lastInsertRowid}=insert.run(id,works[work].id,kind,title,body,replaces,instant(occurred),instant(effective),instant(recorded))
    fts.run(lastInsertRowid,baseline.tokens(title+' '+body).join(' '))
    works[work].count++
  }
  baseline.tx(db,()=>{
    for (const w of works) insertWork.run(w.id,w.project,w.title,instant(1),'note')
    event('e_original',0,'decision','联系北城电话原方案',1)
    event('e_changed_first',0,'change','经西门预约',3,3,3,'e_original')
    event('e_changed_final',0,'change','在服务台登记',5,8,6,'e_changed_first','先核对访客路线')
    event('e_withdrawn',0,'withdraw','访客路线等待复核',17,17,17,'e_changed_final')
    event('e_unrelated',0,'decision','保留出入口字幕',1)
    for (let i=0; i<rareWords.length; i++) {
      event('e_rare_'+i, i+1, 'decision','例行状态检查发现'+rareWords[i],2)
      event('e_scoped_'+i, i+1, 'decision','例行状态检查后安排校样',1)
    }
    for (let i=17; i<shape.records; i++) {
      const slot = Math.abs((i*11+9)%wordList.length)
      const title='例行状态检查完成，'+wordList[slot]+' '+String(i)
      const spot= i%5===0 ? 0 : 1 + (i*13)%(shape.works-1)
      const day=3 + (i%29)
      event('e_noisy_'+i,spot,i%9===0 ? 'progress' : 'note',title,day,day,day,null,
        '这个时段用于维护。过程和交付位置仅限本档，没有需要改动的约定。')
    }
  })
  const globalPage=works.map(w=>({...w}))
  globalPage.push({id:'inbox',project:'随手记',title:'收件箱',category:'note',present:1,count:0})
  const pages=db.prepare('SELECT count(*) AS n FROM events').get().n
  if (pages!==shape.records) throw Error('fixture record count disagrees')
  db.close()
  return {works:globalPage,rareWords}
}
function workload({works,rareWords}) {
  const queryFragments=['前些日子','以前','最近查下','我想问那个','能回顾','之前提过']
  const cases=[
    {name:'global-rare-clue',run:(api,db,i)=>api.findEvents(db,{
      query:queryFragments[i%6]+'例行状态检查发现'+rareWords[(i*7)%6],limit:8,
    }),verify:(items,i)=>items[0]?.id==='e_rare_'+(i*7)%6},
    {name:'global-common-no-decision',run:(api,db,i)=>api.recall(db,works,{
      query:queryFragments[i%6]+'例行状态检查进展怎么了',budget:2400,
    }),verify:value=>value.ambiguous},
    {name:'scoped-old-needle-amid-common-terms',run:(api,db,i)=>api.findEvents(db,{
      work:works[1+i%6].id,query:'例行状态检查',at:instant(2),known:instant(2),limit:7+(i%3),
    }),verify:(items,i)=>items.some(row=>row.id==='e_scoped_'+i%6)&&items.every(row=>row.work===works[1+i%6].id)},
    {name:'scoped-recall',run:(api,db,i)=>api.recall(db,works,{
      work:works[1+i%6].id,query:'安排'+rareWords[i%6]+'校样',budget:2200+i%8,
    }),verify:(value,i)=>!value.ambiguous&&value.work.id===works[1+i%6].id&&value.items.some(row=>row.id==='e_rare_'+i%6)},
    {name:'two-corrections-by-old-wording',run:(api,db,i)=>api.findEvents(db,{
      work:works[0].id,query:'北城电话原方案',at:instant(9+i%3),known:instant(9+i%4),active:true,
    }),verify:items=>items.length===1&&items[0].id==='e_changed_final'&&items[0].state==='current'},
    {name:'past-after-late-import',run:(api,db,i)=>api.findEvents(db,{
      work:works[0].id,query:'北城电话原方案',at:instant(7),known:instant(6+i%2),active:true,
    }),verify:items=>items.length===1&&items[0].id==='e_changed_first'},
    {name:'current-after-withdrawal',run:(api,db,i)=>api.findEvents(db,{
      work:works[0].id,query:'北城电话原方案',at:instant(18+i%4),known:instant(19+i%6),active:true,
    }),verify:items=>items.length===0},
    {name:'timeline-work-page',run:(api,db,i)=>api.timeline(db,{
      work:works[0].id,at:instant(26+i%8),known:instant(31+i%3),limit:30,active:i%2===0,
    }),verify:v=>v.items.length>0&&v.items.every((r,j)=>r.work===works[0].id&&(!j||r.occurred<v.items[j-1].occurred||r.occurred===v.items[j-1].occurred&&r.seq<v.items[j-1].seq))},
    {name:'timeline-global-kind-page',run:(api,db,i)=>api.timeline(db,{
      kind:['decision','progress','note'][i%3],at:instant(31),known:instant(31),limit:20+i%6,
    }),verify:(v,i)=>v.items.every(row=>row.kind===['decision','progress','note'][i%3])},
  ]
  return cases
}
const result = {
  protocol:'Same synthetic records and alternating variants in one Node process. Clocks and scoped work IDs vary. Includes existing queries, false positives, historical reads and corrections. V8 and SQLite warm up per case. No per-query result cache.',
  dataProvenance:'All three fixtures are synthetic. Each version builds its normal event indexes if provided. Timings cover local queries and ranking. They exclude model inference, service startup, transport and previews.',
  baseline:path.basename(path.resolve(opts.baseline)),node:process.version,hardware:{platform:os.platform(),logicalCpus:os.cpus().length},
  iterations,datasets:[],
}
for (const shape of shapes) {
  const oldFile=path.join(run,shape.name+'-old.sqlite')
  const newFile=path.join(run,shape.name+'-new.sqlite')
  const input=seed(oldFile,shape)
  fs.copyFileSync(oldFile,newFile,fs.constants.COPYFILE_EXCL)
  const legacy=baseline.openStore(oldFile,run)
  const current=candidate.openStore(newFile,run)
  try {
    const baselineIndex=elapsed(()=>baseline.ensureEventIndexes?.(legacy))
    const indexed=elapsed(()=>candidate.ensureEventIndexes(current))
    const bytes=db=>db.prepare('SELECT page_count*page_size AS n FROM pragma_page_count(),pragma_page_size()').get().n
    const row={...shape,baselineIndexed:!!baseline.ensureEventIndexes,baselineIndexMs:Number(baselineIndex.ms.toFixed(2)),
      indexBuildMs:Number(indexed.ms.toFixed(2)),bytes:{baseline:bytes(legacy),candidate:bytes(current)},cases:[]}
    for (const item of workload(input)) {
      const old=[], fresh=[]
      const issues={baseline:0,candidate:0}
      for (let i=0;i<8;i++) {
        item.run(baseline,legacy,i)
        item.run(candidate,current,i)
      }
      for (let i=0;i<iterations;i++) {
        const check=(api,db,list,key)=>{
          const measured=elapsed(()=>item.run(api,db,i))
          list.push(measured.ms)
          if (!item.verify(measured.value,i)) issues[key]++
        }
        if (i%2===0) {
          check(baseline,legacy,old,'baseline')
          check(candidate,current,fresh,'candidate')
        } else {
          check(candidate,current,fresh,'candidate')
          check(baseline,legacy,old,'baseline')
        }
      }
      const prior=quantiles(old),next=quantiles(fresh)
      row.cases.push({name:item.name,baseline:prior,candidate:next,issues,
        p50Ratio:Number((prior.p50Ms/next.p50Ms).toFixed(2))})
    }
    result.datasets.push(row)
  } finally {
    legacy.close()
    current.close()
  }
  if (!opts['keep-data'] && path.dirname(fs.realpathSync(run))===fs.realpathSync(scratch) &&
      path.basename(run).startsWith('size-')) {
    for (const item of [oldFile,newFile]) {
      if (path.dirname(item)===run && fs.lstatSync(item).isFile()) fs.unlinkSync(item)
    }
  }
}
if (!opts['keep-data'] && !fs.readdirSync(run).length) fs.rmdirSync(run)
fs.writeFileSync(path.resolve(opts.output),JSON.stringify(result,null,2)+'\n',{encoding:'utf8'})
console.log(JSON.stringify(result,null,2))
