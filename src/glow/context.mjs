import {readPlan} from './store.mjs'
import {check,tx} from './store.mjs'
import {windows,safeText} from './journal.mjs'
import {limitClock,lapsedSQL} from './validity.mjs'

export function ensureContext(db){
  if(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='glow_context' AND type='table'").get())return
  tx(db,()=>db.exec('CREATE TABLE IF NOT EXISTS glow_context(event TEXT PRIMARY KEY REFERENCES events(id), work TEXT NOT NULL REFERENCES works(id),aspect TEXT NOT NULL, info TEXT NOT NULL);'+
    'CREATE INDEX IF NOT EXISTS glow_context_work ON glow_context(work,aspect);'))
}
const aspects=new Set(['delivery','time','open','quality','scope','general'])
export function parseContext(p,query){
  const aspect=p.aspect??(p.kind==='uncertain'?'open':'general')
  check(aspects.has(aspect),'请明确该项的用途')
  const when=safeText(p.when,90)
  const learned=safeText(p.learned,90)
  check((!when||query.includes(when))&&(!learned||query.includes(learned)),'事实和获知时间均须来自当轮原文，不要代填日期')
  const unit=p.unit,count=p.count
  if(unit!=null||count!=null)check(aspect==='delivery'&&['sentences','lines','characters','items'].includes(unit)&&Number.isSafeInteger(count)&&count>=1&&count<=20000,'交付数量和单位必须同时写清')
  if(aspect==='delivery')check(['decision','change','correction','keep','request','reject'].includes(p.kind),'交付约定要有直接依据，未定选项只作参考')
  return {aspect,...(when&&{when}),...(learned&&{learned}),...(count&&{unit,count})}
}
export function recordContext(db,work,event,info){
  if(info.aspect==='general'&&!info.when&&!info.learned)return
  db.prepare('INSERT OR IGNORE INTO glow_context VALUES(?,?,?,?)').run(event,work,info.aspect,JSON.stringify(info))
}
const maxDeliveryIds=30
const quantityRules="p.lane<>'reference' AND p.intent<>'reject' "+
  "AND json_extract(c.info,'$.unit') IN ('sentences','lines','characters','items') "+
  "AND json_type(c.info,'$.count')='integer' AND json_extract(c.info,'$.count') BETWEEN 1 AND 20000"

function selectedDeliveryIds(values){
  const ids=values??[]
  check(Array.isArray(ids)&&ids.length<=maxDeliveryIds&&ids.every(id=>typeof id==='string'&&/^e_[a-f0-9]{32}$/.test(id)),
    '请用 deliveryIds 指定最多三十条现行数量要求')
  return [...new Set(ids)]
}

export function contextFor(db,work,args,flagged=new Set()){
  const {at,known}=windows(args)
  // Probe the sparse context index first. A newest-first ordering on the
  // journal otherwise scans every unrelated observation for an empty aspect.
  const current='SELECT c.info,e.id,p.topic,p.quote,p.intent,p.lane FROM glow_context c '+
    'CROSS JOIN events e ON e.id=c.event AND e.work=c.work CROSS JOIN glow_points p ON p.event=e.id AND p.work=e.work LEFT JOIN glow_limits l ON l.event=e.id '+
    'WHERE c.work=? AND c.aspect=? AND e.effective<=? AND e.occurred<=? AND e.recorded<=? '+
    'AND NOT EXISTS(SELECT 1 FROM events r WHERE r.replaces=e.id AND r.effective<=? AND r.occurred<=? AND r.recorded<=?) '+
    'AND (l.event IS NULL OR NOT '+lapsedSQL()+')'
  const flagList=flagged.size?JSON.stringify([...flagged]):''
  const list=(aspect,{ids=[],quantityOnly=false,limit=12}={})=>{
    const hide=aspect!=='time'&&flagList
    const predicates=(quantityOnly?' AND '+quantityRules:'')+(ids.length?' AND e.id IN (SELECT value FROM json_each(?))':'')
    const sql=current+(hide?' AND e.id NOT IN (SELECT value FROM json_each(?))':'')+predicates+' ORDER BY e.seq DESC LIMIT ?'
    return readPlan(db,sql).all(work,aspect,at,at,known,at,at,known,...limitClock(at,known),
      ...(hide?[flagList]:[]),...(ids.length?[JSON.stringify(ids)]:[]),limit)
      .map(r=>({id:r.id,topic:r.topic,quote:r.quote,kind:r.intent,...(r.lane==='reference'&&{referenceOnly:true}),...JSON.parse(r.info)}))
  }
  const delivery=list('delivery'),chronology=list('time'),unknown=list('open')
  const out={}
  if(delivery.length)out.delivery={items:delivery,note:'回给谁、在哪一处、怎样呈现须核对原文。约定不授予发送权限。有数量要求时将正文传给 brief 的 draft。多个交付约定用 deliveryIds 明确选择。'}
  if(chronology.length)out.chronology={items:chronology,note:'when 是事件的原话时间，learned 是得知时间。无日期材料不能反推任何一天已知。不要把后来知道的事实倒填。'}
  if(unknown.length)out.unresolved=unknown
  if(args.draft!=null){
    const draft=safeText(args.draft,10000,true)
    const ids=selectedDeliveryIds(args.deliveryIds)
    // Apply validity and work scope before bounding the list. The display
    // window for general delivery notes does not constrain the rule lookup.
    const candidates=list('delivery',{ids,quantityOnly:true,limit:maxDeliveryIds+1})
    const byId=new Map(candidates.map(rule=>[rule.id,rule]))
    check(ids.every(id=>byId.has(id)),'所选数量要求已失效或不属于本工作，请重新选择',409)
    const count={lines:draft.split(/\r?\n/).filter(x=>x.trim()).length,
      sentences:[...new Intl.Segmenter('zh-CN',{granularity:'sentence'}).segment(draft)].filter(x=>x.segment.trim()).length,
      characters:[...new Intl.Segmenter('zh-CN',{granularity:'grapheme'}).segment(draft)].length,
      items:draft.split(/\r?\n/).filter(x=>/^\s*(?:[-+*•]|\d+[.)、])\s*\S/.test(x)).length}
    const shape=rule=>({id:rule.id,topic:rule.topic,unit:rule.unit,expected:rule.count})
    if(!ids.length&&candidates.length>1){
      out.draftCheck={status:'select_delivery',actual:count,against:[],
        options:candidates.slice(0,maxDeliveryIds).map(shape),...(candidates.length>maxDeliveryIds&&{moreOptions:true}),
        note:'有多个有效的数量要求。按交付对象和原约定在 deliveryIds 选择，再核对正文。'}
    }else{
      const chosen=ids.length?ids.map(id=>byId.get(id)):candidates
      out.draftCheck={status:chosen.length?'checked':'no_rules',actual:count,
        against:chosen.map(rule=>({...shape(rule),actual:count[rule.unit],equal:rule.count===count[rule.unit]})),
        note:chosen.length?'只数形式。逐句核对内容、对象、版本和未知项。此核对不发出也不保存草稿。':'没有生效的数量要求。当前只统计草稿形式。'}
    }
  }
  return out
}
