import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {PassThrough} from 'node:stream'
import {randomUUID} from 'node:crypto'
import {initHome,openService} from '../src/glow/service.mjs'
import {extension} from '../src/glow/mcp.mjs'
import {runMcpServer} from '../src/mcp.mjs'

async function fixture(t){
  let temp=realpathSync.native(process.env.GLOWOS_MEDIA_TEST_TMP||os.tmpdir())
  const drive=path.parse(temp).root, parts=temp.slice(drive.length).split(path.sep)
  const cut=parts.findIndex(x=>/^(?:应用数据|运行数据|本地缓存|待删除|node_modules|memories_v2|__pycache__|supabase)$/i.test(x))
  if(cut>0)temp=path.join(drive,...parts.slice(0,cut))
  const base=mkdtempSync(path.join(temp,'glow-mcp-usage-'))
  const root=path.join(base,'work'),home=path.join(base,'data'),project='展厅'
  mkdirSync(path.join(root,project),{recursive:true})
  writeFileSync(path.join(root,project,'README.md'),'# 展厅\n\n隔离核验。\n')
  writeFileSync(path.join(root,project,'核验稿.md'),'# 入口检查\n\n普通观众从正门进入。\n')
  initHome(home,root)
  const service=openService(home,{scan:false})
  const input=new PassThrough()
  const pending=new Map()
  const running=runMcpServer({config:{lang:'zh'}},{input,extension:extension(service),
    output:{write(line){
      const {id,result,error}=JSON.parse(line)
      const listener=pending.get(id)
      pending.delete(id)
      if(error)listener.reject(new Error(error.message))
      else listener.resolve(result)
    }}})
  t.after(async()=>{
    input.end()
    try{await running}finally{
      service.close()
      assert.equal(path.dirname(realpathSync(base)),temp)
      assert(path.basename(base).startsWith('glow-mcp-usage-'))
      rmSync(base,{recursive:true,force:true})
    }
  })
  let counter=0
  const rpc=(method,params={})=>new Promise((resolve,reject)=>{
    const id=++counter
    pending.set(id,{resolve,reject})
    input.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')
  })
  const owner={threadId:randomUUID()},other={threadId:randomUUID()}
  const request=(name,args,meta=owner)=>rpc('tools/call',{name,arguments:args,_meta:meta})
  const call=async(name,args,meta)=>{
    const result=await request(name,args,meta)
    assert(!result.isError,result.content[0].text)
    return JSON.parse(result.content[0].text)
  }
  await rpc('initialize')
  const tools=new Map((await rpc('tools/list')).tools.map(tool=>[tool.name,tool]))
  const {id:parent}=(await call('library',{category:'project'})).items.find(item=>item.project===project)
  const {id:work}=await call('new_work',{parent,title:'入口交付'})
  const brief=()=>call('brief',{work})
  const scope=async()=>{
    const {expected,handoff:{generation,phase}}=await brief()
    return {work,expected,generation,phase}
  }
  const take=async()=>{
    const assignment='这件工作这次就你接着负责吧'
    const quote='观众要自己找到展品'
    const {expected,generation}=await scope()
    const result=await call('listen',{work,expected,generation,mode:'take',assignment,query:`${assignment}。${quote}。`,
      points:[{topic:'入口结果',kind:'goal',quote}]})
    assert.equal(result.effect.owner,'self')
    return result.saved[0].id
  }
  const failure=async(name,args,meta)=>{
    const result=await request(name,args,meta)
    assert.equal(result.isError,true)
    return result.content[0].text
  }
  return {tools,work,project,call,scope,take,brief,failure,other}
}

test('MCP discovery and errors guide a controller from missing basis to recorded observation',async t=>{
  const {tools,call,take,scope,brief,failure,other}=await fixture(t)
  const tool=tools.get('weigh_step')
  assert.match(tool.description,/basedOn 必填/)
  assert.match(tool.description,/keep 和 stop 省略 next/)
  assert.deepEqual(tool.inputSchema.properties.observation.required,['source','body'])
  assert.equal(tool.inputSchema.properties.observation.additionalProperties,false)
  assert.equal(tool.inputSchema.properties.observation.properties.source.maxLength,460)
  assert.equal(tool.inputSchema.properties.observation.properties.body.maxLength,320)

  const goal=await take()
  const plan={...(await scope()),action:'propose',request:'probe-before-entry',stage:'verify',aim:'观众自己找到展品',
    candidate:'沿现有标牌走一次',assumption:'展品标签在入口就能看见',alternative:'先清除遮挡标签的展牌',
    probe:'从入口检查直视路径',switchWhen:'站在入口无法看到标签'}
  const noBasis=await failure('weigh_step',plan)
  assert.match(noBasis,/^请确认一至六项依据\n/)
  assert.match(noBasis,/brief.*basedOn|basedOn.*brief/s)
  assert.equal((await brief()).judgment,undefined)
  const proposed=await call('weigh_step',{...plan,basedOn:[goal]})

  const outcome={...(await scope()),action:'resolve',request:'checked-entry',prior:proposed.id,
    verdict:'keep',finding:'入口视线清楚'}
  const locator='https://example.org/isolated-evidence'
  const privateBody='仅用于检查错误响应不回显正文的合成事例'
  const bad=await failure('weigh_step',{...outcome,proof:locator,next:'照旧走一次'})
  assert.match(bad,/^请引用真实记录编号/)
  assert.match(bad,/observation\.source.*observation\.body/s)
  assert.match(bad,/keep 和 stop 省略 next/)
  assert(!bad.includes(locator))
  assert.equal((await brief()).judgment.id,proposed.id)

  const missingObservation=await failure('weigh_step',{...outcome,observation:{source:locator}})
  assert.match(missingObservation,/^observation .*source.*body/)
  assert(!missingObservation.includes(locator))
  const observation={source:locator,body:privateBody}
  const incorrectNext=await failure('weigh_step',{...outcome,observation,next:'照旧走一次'})
  assert.match(incorrectNext,/^保留沿用原项，停止不指定执行动作\n/)
  assert(!incorrectNext.includes(privateBody))
  const denied=await failure('weigh_step',{...outcome,observation},other)
  assert.equal(denied,'负责人或阶段已变，先核对简报')
  assert.equal((await brief()).expected,outcome.expected)

  const accepted=await call('weigh_step',{...outcome,observation})
  assert.match(accepted.proof,/^e_[a-f0-9]{32}$/)
  assert(!JSON.stringify(accepted).includes(privateBody))
  assert.deepEqual((await brief()).judgment,accepted.judgment)
  assert.equal(accepted.judgment.status,'keep')
  const proof=await call('open_record',{id:accepted.proof})
  assert.equal(proof.source,locator)
  assert.equal(proof.body,privateBody)
})

test('MCP points to the evidence source and the Markdown asset kind without hiding original errors',async t=>{
  const {tools,work,project,call,failure}=await fixture(t)
  const media=tools.get('publish')
  assert(media.inputSchema.required.includes('versionTitle'))
  assert.match(media.inputSchema.properties.assets.items.properties.kind.description,/Markdown.*text.*JSON/s)
  assert.match(tools.get('remember').description,/evidence.*source.*省略 proof/s)

  const document=`${project}/核验稿.md`
  const record={work,kind:'evidence',title:'入口实测',body:'站在正门内可以看到展品标签。'}
  const wrong=await failure('remember',{...record,proof:document})
  assert.match(wrong,/^请为交付凭证指明用途\n.*source/s)
  assert(!wrong.includes(record.body)&&!wrong.includes(document))
  const saved=await call('remember',{...record,source:document})
  assert.equal((await call('open_record',{id:saved.id})).source,document)

  const asset={path:document,title:'入口检查',kind:'report'}
  const publication={work,title:'入口交付记录',type:'report',assets:[asset]}
  const missing=await failure('publish',publication)
  assert.match(missing,/^缺少必填项 versionTitle\n/)
  assert.match(missing,/版本名/)
  const named={...publication,versionTitle:'现场复验稿'}
  const format=await failure('publish',named)
  assert.match(format,/^未能识别为可读正文，请核对格式\n/)
  assert.match(format,/Markdown.*text.*JSON/s)
  assert(!format.includes(document))
  const finished=await call('publish',{...named,assets:[{...asset,kind:'text'}]})
  const viewed=await call('portfolio',{work,piece:finished.id})
  assert.equal(viewed.type,'report')
  assert.equal(viewed.versions[0].title,named.versionTitle)
  assert.equal(viewed.versions[0].assets[0].kind,'text')
})
