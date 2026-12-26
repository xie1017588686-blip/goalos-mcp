// Rank examples of a situation, never policies or permissions. The model can
// ask by stage across paraphrases; automatic retrieval deliberately abstains.
import {sensitiveInput} from './host.mjs'
import {preferenceRows,preferenceHistory} from './preference-records.mjs'
import {check,clean} from './store.mjs'

import {decisionStages} from './stages.mjs'
const phases=[...decisionStages,'routine']
export const stageSchema={type:'string',enum:phases,description:'按这一步的目的选。取舍 choose、制作 create、交付 deliver、检验 verify、探索 learn、评估时间或费用投入 invest。评估不授予权限。小事用 routine 略过。'}
export const decisionArgs={
  work:{type:'string',description:'已核实的当前工作。省略仅看通用倾向。'},
  query:{type:'string',description:'只给本次正在判断的事情，可换成自己理解的说法，不含隐私。'},
  stage:stageSchema,id:{type:'string',description:'从提示或同一阶段的短目录回看，必须同时给 revision。'},
  revision:{type:'integer',minimum:1},history:{type:'boolean',description:'只有本工作现任可按 work 和 id 回看版本及引用编号。'},
  limit:{type:'integer',minimum:1,maximum:24},offset:{type:'integer',minimum:0}
}
const norm=s=>s.normalize('NFKC').toLowerCase()
const neutral=new Set('本人 之前 现在 时候 平常 我们 他们 这个 那个 事情 这样 本次 就是 如何 如果 所以 那么 比较 一个 一下 怎么 需要 你看 已经 能不 什么 可能 之后 要是 大家'.split(' '))
function parts(text){
  const set=new Set()
  for(const word of norm(text).match(/[\p{Script=Han}]+|[a-z][a-z0-9_-]{1,55}/gu)??[]){
    if(/^[a-z]/.test(word)){set.add(word);continue}
    const chars=Array.from(word)
    for(let i=0;i+1<chars.length;i++){
      const pair=chars[i]+chars[i+1]
      if(!neutral.has(pair))set.add(pair)
    }
  }
  return set
}
const compact=s=>norm(s).replace(/[^\p{L}\p{N}]+/gu,'')
// Text shown as a quotation, code or title is weak evidence about the
// current action. Omit it from the unsolicited search, not from the journal.
// The model can explicitly rephrase the intended action for a second look.
function contextText(source){
  const close={'“':'”','‘':'’','「':'」','『':'』','《':'》','"':'"',"'":"'",'\x60':'\x60'}
  const stack=[]
  let out=''
  for(const line of source.replace(/(\p{L})'(?=\p{L})/gu,'$1’').split(/\r?\n/u)){
    if(/^\s*>/u.test(line))continue
    for(const ch of line){
      if(stack.length&&ch===stack.at(-1)){stack.pop();continue}
      if(Object.hasOwn(close,ch)&&(!stack.length||close[ch]!==ch)){
        stack.push(close[ch]);out+=' ';continue
      }
      if(!stack.length)out+=ch
    }
    out+=' '
  }
  return out
}
const weight=w=>/^[a-z]/.test(w)&&w.length>=4?2:1
function score(sample,lookup,raw){
  const words=parts(sample)
  let hits=0,size=0
  for(const w of words){
    size+=weight(w)
    if(lookup.has(w))hits+=weight(w)
  }
  const all=compact(sample)
  const exact=all.length>=4&&raw.includes(all)
  return {hits,score:hits?hits*4+Math.round(4*hits/size)+(exact?8:0):0,exact}
}
function excluded(row,lookup,input,best){
  return (row.exclude??[]).some(s=>{
    const x=score(s,lookup,input)
    return x.exact||x.hits>=2&&x.score>=best-3
  })
}
export function pickPreference(rows,text,stage){
  if(!rows?.length||stage==='routine'||!text?.trim()||text.length>16000||sensitiveInput(text))return
  const visible=contextText(text)
  const input=compact(visible)
  if(input.length<(stage?3:6))return
  const lookup=parts(visible)
  const rank=[],possibleStages=new Set()
  for(const row of rows){
    if(stage&&row.stage!==stage)continue
    const weights=row.situations.map(s=>score(s,lookup,input)).sort((a,b)=>b.score-a.score)
    const best=weights[0]
    if(!best)continue
    if(excluded(row,lookup,input,best.score))continue
    // Count independent matches, never multiply a signal when the same
    // wording is repeated. A two-character topical word is not a decision.
    const overlaps=new Set(row.situations.flatMap(s=>[...parts(s)].filter(w=>lookup.has(w))))
    if(best.hits>=2&&overlaps.size>=2)possibleStages.add(row.stage)
    if(!best.exact&&(best.hits<(stage?2:3)||!stage&&overlaps.size<3))continue
    if(best.hits<2||overlaps.size<(stage?1:2))continue
    const total=best.score+Math.min(5,Math.max(0,overlaps.size-best.hits))
    rank.push({row,total})
  }
  if(!stage&&possibleStages.size>1)return
  rank.sort((a,b)=>b.total-a.total)
  if(!rank.length||rank[1]&&rank[0].total-rank[1].total<3)return
  return rank[0].row
}

const ref=row=>({id:row.id,revision:row.revision,stage:row.stage})
// Display wording is never part of the search corpus. Changing an index
// label should not change which task gets matched to which evidence.
const briefName=row=>({...ref(row),situation:row.situations[0]})
const preview=row=>({...ref(row),situation:row.cue||row.situations[0]})
const asHint=row=>({...ref(row),scope:row.scope,question:row.question,unless:row.unless,
  note:'模型提炼的偏好假设，先看当前目的和反证，不作为授权。'})
export function decisionContext(db,args,ctx){
  check(Object.keys(args).every(k=>Object.hasOwn(decisionArgs,k)),'请核对取舍参数')
  const {work,stage,id,revision,history,limit,offset}=args
  check(stage===undefined||phases.includes(stage),'未知工作阶段')
  if(history===true){
    check(work&&id&&stage===undefined&&args.query===undefined&&revision===undefined,'沿革按工作和偏好编号单独查看')
    return preferenceHistory(db,{work,id,limit,offset},ctx)
  }
  check(history===undefined||history===false,'沿革标记需要布尔值')
  if(limit!==undefined||offset!==undefined){
    check(!!stage&&id===undefined&&revision===undefined&&args.query===undefined,'分页仅用于阶段目录或沿革')
    check(limit===undefined||Number.isInteger(limit)&&limit>=1&&limit<=4,'阶段目录一次只读一至四项')
    check(offset===undefined||Number.isInteger(offset)&&offset>=0&&offset<=100000,'阶段目录偏移量无效')
  }
  const query=clean(args.query,16000)
  if(stage==='routine'||sensitiveInput(query))return {}
  check(!!id||stage||query,'请指明实际场景或阶段')
  const rows=preferenceRows(db,{work})
  if(id!==undefined||revision!==undefined){
    check(!!id&&Number.isSafeInteger(revision)&&revision>0&&!query,'回看须有明确的编号与版本')
    const row=rows.find(r=>r.id===id&&r.revision===revision&&(!stage||r.stage===stage))
    // Do not leak whether a foreign, outdated or withdrawn row exists.
    return row?{item:asHint(row)}:{}
  }
  if(query){
    const row=pickPreference(rows,query,stage)
    return row?{item:asHint(row)}:{}
  }
  // Explicit directory for semantic selection. Never attached automatically.
  const start=offset??0,end=start+(limit??4)
  const choices=rows.filter(r=>r.stage===stage)
  return {options:choices.slice(start,end).map(preview),...(choices.length>end?{nextOffset:end}:{}),
    note:'先判断本轮是否有这个取舍。无关就略过，适用再按编号和版本核对。'}
}

// Compact an optional reminder only when an explicit turn locator can be
// reopened from the stable event id. Keep all decisions, quotes, work ids,
// document links, times, partial flags, handoff and pending restrictions.
// Failure does not change even a single field of the original response.
function attach(page,extra,limit){
  const size=JSON.stringify({...page,...extra}).length
  if(size<=limit){Object.assign(page,extra);return true}
  if(!Array.isArray(page.items)||!page.note?.includes('open_record'))return false
  let remaining=size-limit
  const items=[...page.items]
  for(let i=items.length-1;i>=0;i--){
    const row=items[i]
    if(!/^e_[a-f0-9]{32}$/.test(row.id)||!/^codex:\/\/threads\/[a-f0-9-]{36}(?:#turn-[a-f0-9-]{36})?$/i.test(row.source))continue
    const {source,...same}=row
    items[i]=same
    remaining-=JSON.stringify(row).length-JSON.stringify(same).length
    if(remaining<=0){
      Object.assign(page,extra,{items})
      return true
    }
  }
  return false
}

function attachOptions(page,rows,limit){
  if(!rows.length)return false
  if(attach(page,{decisionOptions:rows.map(preview)},limit))return true
  // A long display name must not take an existing short option away.
  return rows.some(r=>r.cue)&&attach(page,{decisionOptions:rows.map(briefName)},limit)
}

// Short-lived deduplication in the currently open MCP connection. Only
// opaque ids and timestamps are retained. Reads never change the database.
export function decisionReader(clock=Date.now){
  const seen=new Map()
  return function offer(db,page,{query,stage,at,known,offset},ctx,limit){
    const hook=ctx.origin==='hook'
    // A small read without a requested phase is a quiet lookup. An agent
    // that supplied a phase already asked to check this particular choice.
    if(!hook&&(ctx.origin!=='mcp'||!stage&&limit<1700)||at||known||offset||!query||stage==='routine'||sensitiveInput(query))return
    if(stage!==undefined&&!phases.includes(stage))return
    const work=!page.ambiguous&&page.work?.id&&page.work.id!=='inbox'?page.work.id:undefined
    const rows=preferenceRows(db,{work})
    const now=clock()
    const token=r=>ctx.thread?[ctx.thread,work||'general',r.id,r.revision].join('/'):null
    function mark(r){
      const key=token(r)
      if(!key)return
      if(seen.size>=96)seen.delete(seen.keys().next().value)
      seen.set(key,now+25*60000)
    }
    const row=pickPreference(rows,query,stage)
    // An explicit stage is a semantic observation made by the caller. A
    // short index allows a new paraphrase to be recognised without treating
    // mere stage membership as a match. Never send this index to a hook.
    if(!row&&stage&&!hook){
      const body=contextText(query),lookup=parts(body),raw=compact(body)
      if(raw.length<3)return
      const options=rows.filter(x=>x.stage===stage&&!excluded(x,lookup,raw,0))
        .slice(0,2).filter(r=>!(seen.get(token(r))>now))
      while(options.length&&!attachOptions(page,options,limit))options.pop()
      options.forEach(mark)
    }
    if(!row)return
    if(hook){page.hasDecisionHint=true;return}
    const key=token(row)
    if(key&&seen.get(key)>now)return
    const hint=asHint(row)
    // A preference must not crowd out current decisions, handoffs or sources.
    if(!attach(page,{decisionHint:hint},limit)&&!attachOptions(page,[row],limit))return
    mark(row)
  }
}

// The ranking pass sees the full utterance. Keep the existing journal's
// bounded search, prioritising both ends of a long spoken message.
export function routeText(text){
  if(typeof text!=='string'||text.length<=2000)return text
  check(text.length<=16000,'长段口述请使用 compose')
  const mid=Math.floor(text.length/2)
  return [text.slice(0,548),text.slice(mid-213,mid+213),text.slice(-1000)]
    .map(t=>t.toWellFormed()).join(' ')
}
