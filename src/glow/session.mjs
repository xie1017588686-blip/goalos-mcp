import {digest} from './store.mjs'

// An envelope identifies a local caller for delivery. It conveys no right to
// act on the workspace. Never derive the destination from text or tool args.
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const valid=x=>typeof x==='string'&&uuid.test(x)
export function sessionFromMeta(meta){
  if(!meta||typeof meta!=='object'||!valid(meta.threadId))return {}
  let turn=meta['x-codex-turn-metadata']
  if(typeof turn==='string'){
    if(turn.length>16384)return {}
    try{turn=JSON.parse(turn)}catch{turn=null}
  }
  const thread=meta.threadId.toLowerCase()
  if(turn?.thread_id&&turn.thread_id.toLowerCase?.()!==thread)return {}
  if(turn?.parent_thread_id||turn?.subagent_kind||turn?.is_subagent||meta.agent_id)return {child:true}
  const id=valid(turn?.turn_id)?turn.turn_id.toLowerCase():undefined
  const started=turn?.turn_started_at_unix_ms
  return {thread:digest(thread).slice(0,24),source:'codex://threads/'+thread+(id?'#turn-'+id:''),
    ...(id&&{turn:id}), ...(Number.isSafeInteger(started)&&started>0&&started<=Date.now()+60000&&{started})}
}
export function localCaller(env=process.env){
  if(env.GOALOS_WORKER_RETURN_PROOF||env.GOALOS_WORKER_ID||env.CODEX_SUBAGENT_ID)return {child:true}
  if(!valid(env.CODEX_THREAD_ID)||!valid(env.CODEX_SESSION_ID))return {}
  if(env.CODEX_THREAD_ID!==env.CODEX_SESSION_ID)return {child:true}
  return sessionFromMeta({threadId:env.CODEX_THREAD_ID})
}
