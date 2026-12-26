// Only extract plain display text. No YAML execution, tags, references or package code.
export function methodSummary(raw) {
  const all=raw.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n').split('\n')
  const head=all[0]?.trim()==='---'
  const end=head?all.findIndex((s,i)=>i>0&&/^(---|\.\.\.)\s*$/.test(s)):Math.min(all.length,24)
  if(head&&end<0)return ''
  const lines=all.slice(head?1:0,end)
  const at=lines.findIndex(s=>/^description[ \t]*:/i.test(s))
  if(at<0)return ''
  const first=lines[at].slice(lines[at].indexOf(':')+1).trim()
  const block=/^(?:[>|][+\-]?[1-9]?|[>|][1-9]?[+\-]?)(?:\s+#.*)?$/.test(first)
  if(block||first==='') {
    const chunks=[]
    for(const row of lines.slice(at+1)){
      if(!row.trim())continue
      if(!/^[ \t]/.test(row))break
      chunks.push(row.trim())
    }
    return chunks.join(' ').replace(/\s+/g,' ').trim()
  }
  if(first.startsWith('"')&&first.endsWith('"')){
    try {const s=JSON.parse(first);if(typeof s==='string')return s.trim()} catch {}
  }
  if(first.startsWith("'")&&first.endsWith("'"))return first.slice(1,-1).replaceAll("''","'").trim()
  return first.replace(/\s+#.*$/,'').trim()
}

// A workspace may narrow its local catalog, never configure a new path or a command.
// Keep packaged methods available for diagnostics even if the local policy is broken.
export function methodPolicy(raw){
  if(raw===null)return {state:'default',permits:()=>true,redirect:new Map()}
  const blocked={state:'invalid',permits:()=>false,redirect:new Map()}
  try{
    const obj=JSON.parse(raw)
    const valid=s=>typeof s==='string'&&/^[a-z0-9][a-z0-9_-]{0,78}$/i.test(s)
    if(obj?.version!==1||!Array.isArray(obj.enabled)||obj.enabled.length>200||!obj.enabled.every(valid))return blocked
    const set=new Set(obj.enabled)
    if(set.size!==obj.enabled.length)return blocked
    if(obj.retired!==undefined&&(!obj.retired||typeof obj.retired!=='object'||Array.isArray(obj.retired)))return blocked
    const redirect=new Map(Object.entries(obj.retired??{}))
    if(redirect.size>200)return blocked
    for(const [old,name] of redirect){
      if(!valid(old)||!valid(name)||set.has(old)||!set.has(name))return blocked
    }
    return {state:'scoped',permits:(name,level)=>level===0&&set.has(name),redirect}
  }catch{return blocked}
}
