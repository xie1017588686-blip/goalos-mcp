import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {inspectProjects} from '../bin/glow-upstream.mjs'
import {sourceChanges} from '../src/glow/study.mjs'

const project='obra/superpowers'
const another='anthropics/skills'
const prefix='https://api.github.com/repos/'+project
const revision='a'.repeat(40)
const updatedRevision='b'.repeat(40)
const prior={sources:[{id:project,revision,stars:123,release:'v1'}]}
const json=(data,{status=200,headers={}}={})=>({
  ok:status===200,status,headers:new Headers(headers),json:async()=>data
})
const sha=(value,headers)=>({...json(null,{headers}),text:async()=>value+'\n'})
const release=tag_name=>json({tag_name,draft:false,prerelease:false})

test('snapshot comparison uses only fixed public routes and the SHA representation',async()=>{
  const snapshot={...prior,etag:'private-value',url:'https://example.invalid/upload',path:'private-file'}
  const calls=[]
  const report=await inspectProjects([project,project],async(url,options)=>{
    calls.push([url,options.headers.accept])
    assert.deepEqual(Object.keys(options.headers).sort(),['accept','user-agent'])
    assert.equal(options.credentials,'omit')
    assert.equal(options.redirect,'error')
    return url.endsWith('/commits/HEAD')?sha(revision):release('v2')
  },{since:snapshot})

  assert.deepEqual(calls,[[prefix+'/commits/HEAD','application/vnd.github.sha'],
    [prefix+'/releases/latest','application/vnd.github+json']])
  assert.deepEqual(report.sources,[{id:project,revision,release:'v2'}])
  assert.deepEqual(report.unavailable,[])
  assert.deepEqual(report.releases,[{id:project,release:'v2',change:'release',previous:'v1'}])
  assert.equal(report.changes[0].change,'release')
  assert.equal(sourceChanges(prior.sources,report.sources)[0].change,'release')
  assert.equal(JSON.stringify(report).includes('private-'),false)
})

test('release-only and head-only results preserve current observations and their gaps',async()=>{
  const releaseOnly=await inspectProjects([project],async url=>{
    if(url.endsWith('/commits/HEAD'))return json({}, {status:503})
    return release('v2')
  },{since:prior})
  assert.deepEqual(releaseOnly.sources,[])
  assert.deepEqual(releaseOnly.releases,[{id:project,release:'v2',change:'release',previous:'v1'}])
  assert.equal(releaseOnly.changes[0].change,'unseen')
  assert.equal(releaseOnly.unavailable[0].status,503)

  const headOnly=await inspectProjects([project],async url=>{
    return url.endsWith('/commits/HEAD')?sha(updatedRevision):json({}, {status:404})
  },{since:prior})
  assert.deepEqual(headOnly.sources,[{id:project,revision:updatedRevision}])
  assert.deepEqual(headOnly.releases,[])
  assert.equal(headOnly.changes[0].change,'head')
  assert.equal(headOnly.unavailable[0].status,404)

  const resumed=await inspectProjects([project],async url=>{
    return url.endsWith('/commits/HEAD')?sha(updatedRevision):release('v2')
  },{since:releaseOnly})
  assert.equal(resumed.releases[0].change,'same')
})

test('primary and secondary limits stop requests without reporting skipped data as current',async()=>{
  for(const response of [
    json({}, {status:429}),
    json({}, {status:403,headers:{'x-ratelimit-remaining':'0'}}),
    json({message:'You have exceeded a secondary rate limit.'}, {status:403})
  ]){
    const calls=[]
    const report=await inspectProjects([project,another],async url=>{
      calls.push(url)
      return response
    },{since:prior})
    assert.deepEqual(calls,[prefix+'/commits/HEAD'])
    assert.deepEqual(report.sources,[])
    assert.deepEqual(report.releases,[])
    assert.deepEqual(report.unavailable,[
      {id:project,part:'head',status:response.status,reason:'rate-limit'},
      {id:project,part:'release',status:'not-checked',reason:'rate-limit'},
      {id:another,part:'head',status:'not-checked',reason:'rate-limit'},
      {id:another,part:'release',status:'not-checked',reason:'rate-limit'}
    ])
  }
})

test('a successful response can use the last quota unit and remains a current observation',async()=>{
  let calls=0
  const report=await inspectProjects([project],async()=>{
    calls++
    return sha(updatedRevision,{'x-ratelimit-remaining':'0'})
  },{since:prior})
  assert.equal(calls,1)
  assert.deepEqual(report.sources,[{id:project,revision:updatedRevision}])
  assert.deepEqual(report.unavailable,[{id:project,part:'release',status:'not-checked',reason:'rate-limit'}])
})

test('an unsolicited not-modified response cannot make old values current',async()=>{
  const report=await inspectProjects([project],async()=>json(null,{status:304}),{since:prior})
  assert.deepEqual(report.sources,[])
  assert.deepEqual(report.releases,[])
  assert.deepEqual(report.unavailable.map(row=>row.status),[304,304])
  assert.deepEqual(report.changes,[{id:project,change:'unseen',previous:prior.sources[0]}])
})

test('a non-rate-limit error is isolated to its part and unconfirmed responses stay unobserved',async()=>{
  const calls=[]
  const report=await inspectProjects([project,another],async url=>{
    calls.push(url)
    if(url===prefix+'/commits/HEAD')return json({message:'Forbidden'}, {status:403})
    if(url===prefix+'/releases/latest')return json({tag_name:'v2',draft:false,prerelease:true})
    if(url.endsWith('/commits/HEAD'))return sha('invalid')
    return release('v42')
  },{since:prior})
  assert.equal(calls.length,4)
  assert.deepEqual(report.sources,[])
  assert.deepEqual(report.releases,[{id:another,release:'v42',change:'first'}])
  assert.deepEqual(report.unavailable.map(({part,status})=>[part,status]),[
    ['head',403],['release','unknown'],['head','unknown']
  ])
})

test('invalid snapshots fail before fetching',async()=>{
  const request=()=>assert.fail('invalid snapshot must be rejected before fetching')
  for(const snapshot of [null,{sources:'invalid'},{
    sources:[{...prior.sources[0],revision:'private-input'}]
  },{
    ...prior,releases:[{id:project,release:'v1'},{id:project,release:'v2'}]
  }]){
    await assert.rejects(inspectProjects([project],request,{since:snapshot}))
  }
})

test('CLI reads a local snapshot without changing the bytes or consulting a URL from it',t=>{
  const dir=mkdtempSync(path.join(tmpdir(),'glow-upstream-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const filename=path.join(dir,'prior snapshot.json')
  const snapshot='\uFEFF'+JSON.stringify({...prior,url:'https://example.invalid'})
  writeFileSync(filename,snapshot)
  const script=fileURLToPath(new URL('../bin/glow-upstream.mjs',import.meta.url))
  const mock=encodeURIComponent(`
    import assert from 'node:assert/strict'
    globalThis.fetch=async(url,options)=>{
      assert.equal(options.headers.authorization,undefined)
      if(url===${JSON.stringify(prefix+'/commits/HEAD')})return new Response('${revision}')
      assert.equal(url,${JSON.stringify(prefix+'/releases/latest')})
      return Response.json({tag_name:'v2',draft:false,prerelease:false})
    }
  `)
  const run=(...args)=>spawnSync(process.execPath,['--import','data:text/javascript,'+mock,script,...args],{encoding:'utf8'})
  const result=run('--public',project,'--since',filename)
  assert.equal(result.status,0,result.stderr)
  assert.equal(JSON.parse(result.stdout).changes[0].change,'release')
  assert.equal(readFileSync(filename,'utf8'),snapshot)

  const list=run()
  assert.equal(list.status,0,list.stderr)
  assert.ok(JSON.parse(list.stdout).publicProjects.includes(project))

  writeFileSync(filename,'{}')
  const invalid=run('--public','--since',filename,project)
  assert.equal(invalid.status,1)
  assert.equal(invalid.stdout,'')
})
