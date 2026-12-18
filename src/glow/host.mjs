import {observeTurn} from './turn-source.mjs'
import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs'
import path from 'node:path'

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const workId = /^[a-zA-Z0-9][a-zA-Z0-9_-]{1,79}$/
const startSources = new Set(['startup', 'resume', 'clear', 'compact', 'fork'])
const eventNames = new Set(['SessionStart', 'UserPromptSubmit', 'Stop'])
const blockedContent = /(?:<\s*\/?\s*(?:tool(?:_|-|\b)|analysis\b|system\b|developer\b|instructions\b)|\x60{3}|-----BEGIN [A-Z ]+PRIVATE KEY-----|(?:\b(?:authorization|password|private[_ -]?key|api[_ -]?key|access[_ -]?token|client[_ -]?secret|cookie|bearer|secret|credential)\b|密钥|口令|密码|凭据|令牌|登录态|私钥|助记词)|\b(?:sk-|ghp_|github_pat_|xox[baprs]-|AKIA|ASIA|eyJ[A-Za-z0-9_-]+\.)[A-Za-z0-9_-]{10,}|https?:\/\/\S+\?\S+)/iu
const decisionStarts = /^(?:(?:这次|本轮|从现在起|今后|接下来|我们|我)[，,\s]*){0,2}(?:驳回(?:这|该|原)|否决(?:这|该|原)|这(?:个|项)(?:方向|方案|做法|规则).{0,18}(?:驳回|否决|暂停|撤回|不要了|不采用|先停)|(?:决定|改用|停止|撤回|暂停)(?:[：:]|采用|继续|使用|执行|先前|之前|该|原|这|旧|新)|(?:改成|改为|以后只|目标改|目标换|方向改|方向换|先别做|先不做)(?=[^？?]))/u
const neutralGuidance = '先用 GlowOS recall，有实际取舍时带 stage。按需 brief，历史不授权。'
export const sensitiveInput=text=>typeof text!=='string'||blockedContent.test(text)

const hash = text => createHash('sha256').update(text).digest('hex')
const utf8 = new TextDecoder('utf-8', { fatal:true })
const folded = value => process.platform === 'win32' ? value.toLowerCase() : value
const samePath = (a, b) => folded(path.resolve(a)) === folded(path.resolve(b))
const sameExistingDirectory = (a, b) => samePath(a,b) && samePath(realpathSync(a), realpathSync(b))

function configFor(home) {
  if (typeof home !== 'string' || !path.isAbsolute(home)) return null
  const directory = lstatSync(home)
  if (!directory.isDirectory() || directory.isSymbolicLink()) return null
  const file = path.join(home, 'glow.json')
  const entry = lstatSync(file)
  if (!entry.isFile() || entry.isSymbolicLink() || entry.nlink!==1 || entry.size>65536) return null
  const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const info = fstatSync(fd)
    if (!info.isFile() || info.nlink!==1 || info.size>65536 || info.dev!==entry.dev || info.ino!==entry.ino) return null
    const buffer = Buffer.alloc(info.size+1)
    let size = 0
    while (size<buffer.length) {
      const count = readSync(fd,buffer,size,buffer.length-size,null)
      if (!count) break
      size += count
    }
    if (size!==info.size) return null
    const content = JSON.parse(utf8.decode(buffer.subarray(0,size)))
    if (!content || typeof content.root!=='string' || !path.isAbsolute(content.root)) return null
    return { root:content.root, capture: content.capture==='selected' ? 'selected' : 'off' }
  } finally {
    closeSync(fd)
  }
}

function rootActor(input, env) {
  if (!input || typeof input!=='object' || !eventNames.has(input.hook_event_name)) return false
  if (!uuid.test(input.session_id ?? '') || typeof input.cwd!=='string' || !path.isAbsolute(input.cwd)) return false
  // Codex subagents share the parent's session_id. Check the actor fields and
  // explicit child metadata before using that id to resolve any stored context.
  const childKeys = ['agent_id','agent_type','agent_transcript_path','parent_thread_id','parent_session_id','subagent']
  if (childKeys.some(key=>input[key]!=null && input[key]!=='')) return false
  if (input.is_subagent===true || /(?:sub.?agent|worker|guardian)/i.test(input.thread_source ?? '')) return false
  if (env.GOALOS_WORKER_RETURN_PROOF || env.GOALOS_WORKER_ID || env.CODEX_SUBAGENT_ID) return false
  const session = input.session_id.toLowerCase()
  const rollout = typeof input.transcript_path==='string' && input.transcript_path.match(/(?:^|[\\/])rollout-[^\\/]+-([0-9a-f-]{36})\.jsonl$/i)?.[1]
  // Some hosted agents use the root session ID and carry their own rollout id.
  // Compare the optional locator only. The transcript itself stays unopened.
  if ([env.CODEX_THREAD_ID,input.thread_id,rollout].some(id=>uuid.test(id ?? '') && id.toLowerCase()!==session)) return false
  const verified = Boolean(rollout || uuid.test(input.thread_id ?? ''))
  if (input.hook_event_name==='SessionStart') return startSources.has(input.source) && {verified}
  if (!uuid.test(input.turn_id ?? '') || (input.hook_event_name!=='Stop' && typeof input.prompt!=='string')) return false
  return {verified}
}

// Keep one complete, stand-alone statement when a short sentence explicitly
// changes or rejects work. Everything else remains in the native host.
export function selectEvidence(prompt) {
  if (typeof prompt!=='string' || prompt.length>16000 || blockedContent.test(prompt)) return null
  let quoteDepth = 0
  for (const line of prompt.split(/\r?\n/)) {
    if (/^\s*>/u.test(line)) continue
    const candidates=line.match(/[^。！？!?]+[。！？!?]?/gu) ?? []
    for (const candidate of candidates) {
      const quoted = quoteDepth>0
      for (const mark of candidate.match(/[“‘「『”’」』]/gu) ?? []) {
        quoteDepth = /[“‘「『]/u.test(mark) ? quoteDepth+1 : Math.max(0,quoteDepth-1)
      }
      const text=candidate.trim()
      if (quoted || quoteDepth || text.length<8 || text.length>120 || /[?？]/u.test(text) || !decisionStarts.test(text)) continue
      if (/(?:如果|假设|举例|比如|万一|是否|是不是|能否|可否|拟议|建议|讨论一下|先想想)/u.test(text)) continue
      if (/[<>[\]{}\x00-\x1f]/u.test(text)) continue
      return text
    }
  }
  return null
}

function contextResult(event, { thread, selected, previous, ambiguous=false, compact=false, choice=false }={}) {
  let text = compact ? '当前回合刚刚压缩。继续影响范围、方向或验收的工作前，先从 GlowOS 恢复当前决定和原件。' : neutralGuidance
  if (thread) text += ' recall/compose 用 thread=' + thread + '。'
  if (selected) text += ' 核对候选 ' + selected + '。'
  if (previous) text += ' 前项 ' + previous + ' 另查，不转交。'
  if (ambiguous) text += ' 工作未定，先按目标核对。'
  // Only a constant prompt can cross into developer context. User text,
  // titles, URLs and model-generated interpretations stay out of this path.
  if (choice) text += ' 取舍前看 decisionHint 是否适用。偏好仅供参考。'
  return { hookSpecificOutput:{ hookEventName:event, additionalContext:text } }
}

function possibleWork(recall) {
  const id = recall?.work?.id
  return !recall?.ambiguous && typeof id==='string' && workId.test(id) && id!=='inbox' ? id : null
}

function seenTurn(db, request, thread, turn) {
  // A receipt records the hook state only. It never changes the work outcome.
  db.exec('CREATE TABLE IF NOT EXISTS glow_hook_receipts(request TEXT PRIMARY KEY, thread TEXT NOT NULL, turn TEXT NOT NULL, received TEXT NOT NULL, stopped TEXT)')
  db.exec('CREATE INDEX IF NOT EXISTS glow_hook_thread_turn ON glow_hook_receipts(thread,turn)')
  db.prepare("INSERT OR IGNORE INTO glow_hook_receipts(request,thread,turn,received) VALUES(?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))").run(request,thread,turn)
}

function finishTurn(db, thread, turn) {
  if (!db?.prepare("SELECT 1 AS present FROM sqlite_schema WHERE name='glow_hook_receipts' AND type='table'").get()) return
  db.prepare("UPDATE glow_hook_receipts SET stopped=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE thread=? AND turn=? AND stopped IS NULL").run(thread,turn)
}

function markHost(db,version) {
  const now = Date.now()
  const changed=db.prepare(`INSERT INTO meta(k,v) VALUES('host',?)
    ON CONFLICT(k) DO UPDATE SET v=excluded.v WHERE meta.v<?`).run(
    new Date(now).toISOString(),new Date(now-60000).toISOString())
  if(changed.changes&&version)db.prepare("INSERT OR REPLACE INTO meta VALUES('host.version',?)").run(version)
}

export async function handleHostEvent(input, { home, openService, env=process.env, cwd=process.cwd() }={}) {
  let svc
  let fallback = {}
  try {
    const actor=rootActor(input,env)
    if (!actor) return {}
    const config = configFor(home)
    if (!config || !sameExistingDirectory(config.root,input.cwd) || !samePath(config.root,cwd)) return {}
    const event = input.hook_event_name
    if (!actor.verified) return event==='Stop' ? {} : contextResult(event,{compact:input.source==='compact'})
    const session = input.session_id.toLowerCase()
    const turn = input.turn_id?.toLowerCase()
    const thread = hash(session).slice(0,24)
    if (event==='Stop' && (config.capture!=='selected' || input.stop_hook_active===true)) return {}
    // Once the root is known, provide a minimal fallback even when the journal
    // is busy. Never print exceptions, whose content could include local data.
    if (event!=='Stop') fallback=contextResult(event,{thread,compact:input.source==='compact'})
    const open = openService ?? (await import('./service.mjs')).openService
    svc = open(home,{scan:false,busyTimeout:350})
    if (!sameExistingDirectory(config.root,svc.root)) return {}
    const privatePrompt = event==='UserPromptSubmit' && blockedContent.test(input.prompt)
    let capture = false
    try {
      capture=config.capture==='selected' && svc.call('preferences',{},'hook')?.values?.capture!=='off'
    } catch {}
    if (event==='Stop') {
      if (capture) finishTurn(svc.db,thread,turn)
      return {}
    }
    if (svc.db && !privatePrompt) {
      try { markHost(svc.db,svc.version) } catch {}
    }
    if (event==='SessionStart' && ['clear','fork'].includes(input.source)) return contextResult(event)
    const visible = event==='UserPromptSubmit' && !privatePrompt ? input.prompt : ''
    if(capture&&visible&&turn)observeTurn(home,{thread,turn,text:visible})
    const query = visible.length > 16000 ? visible.slice(0,560)+' '+visible.slice(-1100) : visible
    // The host may deliver more than one direct user message in the same turn.
    // Deduplicate repeated delivery while keeping distinct visible evidence.
    let recall
    try { recall=svc.call('recall',{query,thread,budget:1200},'hook') } catch {}
    const selected = possibleWork(recall)
    const previous = typeof recall?.threadWork==='string' && workId.test(recall.threadWork) &&
      recall.threadWork!=='inbox' && recall.threadWork!==selected ? recall.threadWork : null
    const quote = capture && visible ? selectEvidence(visible) : null
    if (quote) {
      const source = 'codex://threads/' + session + '#turn-' + turn
      const request = 'codex-hook-' + hash(source+'\n'+quote).slice(0,48)
      svc.call('remember',{work:previous?'inbox':selected ?? 'inbox',kind:'quote',title:'可见交流节选',body:quote,source,request,thread},'hook')
      if (svc.db) seenTurn(svc.db,request,thread,turn)
    }
    return contextResult(event,{thread,selected,previous,ambiguous:recall?.ambiguous,compact:input.source==='compact',
      choice:!!visible&&capture&&recall?.hasDecisionHint===true})
  } catch {
    return fallback
  } finally {
    try { svc?.close() } catch {}
  }
}

export async function readHostInput(input, maximum=2*1024*1024) {
  const parts = []
  let length = 0
  for await (const chunk of input) {
    const bytes=Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    length+=bytes.length
    if (length>maximum) return null
    parts.push(bytes)
  }
  return JSON.parse(utf8.decode(Buffer.concat(parts,length)))
}
