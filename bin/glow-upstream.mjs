// Manually requested, stateless, public GitHub metadata only. Never send a
// local task, checkout, key, URL, issue body or preference to the network.
import path from 'node:path'
import {open} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {parseArgs} from 'node:util'
import {sourceChanges} from '../src/glow/study.mjs'

export const publicProjects=Object.freeze([
  'openclaw/openclaw','obra/superpowers','affaan-m/ECC','anthropics/skills',
  'garrytan/gstack','mvanhorn/last30days-skill'
])
const base='https://api.github.com/repos/'
const jsonMedia='application/vnd.github+json'
const shaMedia='application/vnd.github.sha'
const releaseTag=/^[\w][\w.+/-]{0,88}$/
const maxSnapshotBytes=64*1024
const listedIds=new Set(publicProjects.map(id=>id.toLowerCase()))

async function read(url,request,budget,accept=jsonMedia){
  if(budget.exhausted)throw Object.assign(new Error('GitHub rate limit'),{httpStatus:'not-checked',reason:'rate-limit'})
  const r=await request(url,{redirect:'error',credentials:'omit',signal:AbortSignal.timeout(8500),
    headers:{accept,'user-agent':'GlowOS-learning/1'}})
  budget.exhausted=r.status===429||r.headers?.get('x-ratelimit-remaining')==='0'||
    r.status===403&&!!r.headers?.get('retry-after')
  if(!r.ok){
    if(r.status===403&&!budget.exhausted){
      try{
        const error=await r.json()
        budget.exhausted=typeof error?.message==='string'&&/rate limit/i.test(error.message)
      }catch{ /* The response status is still useful without a JSON error body. */ }
    }
    throw Object.assign(new Error('public metadata unavailable'),{httpStatus:r.status,
      ...(budget.exhausted&&{reason:'rate-limit'})})
  }
  if(accept===shaMedia)return (await r.text()).trim()
  const data=await r.json()
  if(!data||typeof data!=='object'||Array.isArray(data))throw new Error('invalid metadata')
  return data
}

function priorSnapshot(snapshot,ids){
  const sources=sourceChanges([],snapshot?.sources).map(row=>row.observed).filter(row=>ids.has(row.id))
  const releases=new Map(sources.filter(row=>row.release).map(row=>[row.id,row.release]))
  const published=snapshot.releases??[]
  if(!Array.isArray(published)||published.length>publicProjects.length)throw new Error('发布快照无效')
  const seen=new Set()
  for(const row of published){
    if(typeof row?.id!=='string'||!listedIds.has(row.id.toLowerCase())||
       typeof row.release!=='string'||!releaseTag.test(row.release))throw new Error('发布快照无效')
    const id=row.id.toLowerCase()
    if(seen.has(id))throw new Error('发布快照有重复来源')
    seen.add(id)
    if(ids.has(id))releases.set(id,row.release)
  }
  return {sources,releases}
}

async function loadSnapshot(filename){
  try{
    if(/^[\\/]{2}/.test(filename))throw new Error('expected local file')
    const file=await open(path.resolve(filename),'r')
    try{
      const info=await file.stat()
      if(!info.isFile()||info.size>maxSnapshotBytes)throw new Error('expected a small JSON file')
      const json=await file.readFile('utf8')
      if(Buffer.byteLength(json)>maxSnapshotBytes)throw new Error('snapshot too large')
      return JSON.parse(json.replace(/^\uFEFF/,''))
    }finally{
      await file.close()
    }
  }catch{
    throw new Error('--since 需要可读的本地公开快照 JSON（最多 64 KiB）')
  }
}

export async function inspectProjects(ids,request=fetch,{since}={}){
  const unique=[...new Set(ids)]
  if(!unique.length||unique.some(id=>!publicProjects.includes(id)))throw new Error('请选择公开清单中的项目')
  const prior=since===undefined?null:priorSnapshot(since,new Set(unique.map(id=>id.toLowerCase())))
  const sources=[],releases=[],unavailable=[]
  const budget={exhausted:false}
  const gap=(id,part,error)=>unavailable.push({id,part,status:error?.httpStatus??'unknown',
    ...(error?.reason&&{reason:error.reason})})
  for(const id of unique){
    const url=base+id
    let observation
    try{
      let head
      if(prior){
        head={id,revision:await read(url+'/commits/HEAD',request,budget,shaMedia)}
      }else{
        const repo=await read(url,request,budget)
        if(repo.private!==false||repo.full_name?.toLowerCase()!==id.toLowerCase()||
           !Number.isSafeInteger(repo.stargazers_count)||repo.stargazers_count<0||
           typeof repo.default_branch!=='string'||!(/^[a-zA-Z0-9_-][a-zA-Z0-9._-]{0,90}$/.test(repo.default_branch)))
          throw new Error('invalid repo')
        const branch=await read(url+'/branches/'+encodeURIComponent(repo.default_branch),request,budget)
        head={id,stars:repo.stargazers_count,revision:branch.commit?.sha}
      }
      sourceChanges([],[head])
      observation=head
    }catch(e){gap(id,'head',e)}
    try{
      const release=await read(url+'/releases/latest',request,budget)
      if(release.draft!==false||release.prerelease!==false||
         typeof release.tag_name!=='string'||!releaseTag.test(release.tag_name))throw new Error('unconfirmed release')
      const previous=prior?.releases.get(id.toLowerCase())
      releases.push({id,release:release.tag_name,...(prior&&{
        change:previous===undefined?'first':previous===release.tag_name?'same':'release',
        ...(previous!==undefined&&{previous})
      })})
      if(observation)observation.release=release.tag_name
    }catch(e){gap(id,'release',e)}
    if(observation)sources.push(observation)
  }
  sources.sort((a,b)=>(b.stars??-1)-(a.stars??-1))
  return {checked:new Date().toISOString(),sources,releases,unavailable,
    ...(prior&&{changes:sourceChanges(prior.sources,sources)})}
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [flag,...args]=process.argv.slice(2)
  if(flag!=='--public')console.log(JSON.stringify({publicProjects,
    usage:'加 --public 按需核 GitHub 元数据，默认检查全部。可跟清单里的项目名，以及 --since 上次输出.json，仅复查提交和正式发布。'}))
  else {
    try{
      const {values,positionals:ids}=parseArgs({args,allowPositionals:true,options:{since:{type:'string'}}})
      const since=values.since===undefined?undefined:await loadSnapshot(values.since)
      const result=await inspectProjects(ids.length?ids:publicProjects,fetch,{since})
      console.log(JSON.stringify(result))
      if(!result.sources.length)process.exitCode=1
    }catch(e){console.error(e.message);process.exitCode=1}
  }
}
