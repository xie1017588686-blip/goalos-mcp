import {collectLearningOverview} from '../src/ui/learning-api.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createFixture } from './fixtures.mjs';
import { claimController, readHandoff } from '../src/handoff.mjs';
import { recordProgress } from '../src/board.mjs';
import { feedbackRead, readSource, recordDecision, recordFeedback } from '../src/navigation.mjs';
import { getToolCatalog } from '../src/mcp.mjs';
import { entry } from '../src/focus.mjs';
import { startTrial, submitTrial, trialRound } from '../src/trial.mjs';

function task(t) {
  const f=createFixture(t);
  const dir=join(f.projectRoot,'docs/tasks/case');
  const source=join(dir,'materials');
  mkdirSync(source,{recursive:true});
  const goal=join(dir,'brief.md');
  writeFileSync(goal,'Confirm the two use cases. '+'甲'.repeat(300)+'🟢 Original restriction.');
  writeFileSync(join(dir,'board.md'),'');
  writeFileSync(join(dir,'process.md'),'');
  writeFileSync(join(source,'report.txt'),'Original facts');
  mkdirSync(join(f.projectRoot,'.goalos/skills'),{recursive:true});
  writeFileSync(join(f.projectRoot,'.goalos/skills/controller.md'),'UNIQUE_ROLE_BODY');
  const config=JSON.parse(readFileSync(f.configPath));
  writeFileSync(f.configPath,JSON.stringify({...config,boardRoutes:[{taskDirectory:dir}],autoLearn:{enabled:false}}));
  const ctx=f.openContext();
  const {scope}=readHandoff(ctx,{keyword:'case',view:'focus'});
  const cite=(document='materials/report.txt',anchor='facts')=>{
    const {sha256}=readSource(ctx,{scope,document},{controller:true});
    return [{document,anchor,sha256}];
  };
  const claim=controller_id=>claimController(ctx,{scope,controller_id,engine:'local',view:'focus'});
  return {...f,ctx,dir,scope,source,goal,cite,claim};
}

test('both short entries retain user-side checks and review limits', () => {
  for (const lang of ['zh', 'en']) {
    const text = entry(lang);
    assert.ok(Buffer.byteLength(text) < 600);
    assert.match(text, /workspace_map.*handoff.*source_read/);
    assert.match(text, lang === 'zh' ? /实际用法.*复验.*不改被审件/ : /as the user would.*retest.*without editing/);
  }
});

test('package entries open one GlowOS service. Explicit board clients keep the original contract',t=>{
  const {configPath,scope}=task(t);
  const files=['mcp.json','.mcp.json','mcp_config.json'];
  for (const path of files) {
    const config=JSON.parse(readFileSync(new URL('../'+path,import.meta.url)));
    assert.deepEqual(Object.keys(config.mcpServers),['glowos']);
    assert.equal(config.mcpServers.glowos.command,'node');
    assert.ok(config.mcpServers.glowos.args.some(x=>x.endsWith('/bin/glow.mjs')));
    assert.equal(config.mcpServers.glowos.args.at(-1),'mcp');
  }
  const cli=fileURLToPath(new URL('../bin/goalos-mcp.mjs',import.meta.url));
  const requests=[['initialize',{}],...[
    ['handoff',{scope}],['claim_controller',{scope,engine:'local'}],['handoff',{scope,view:'full'}],
    ['source_read',{scope,document:'brief.md'}],['handoff',{scope,view:'unrecognized'}],
  ].map(([name,args])=>['tools/call',{name,arguments:args}])];
  const proc=spawnSync(process.execPath,['--experimental-sqlite',cli,'--config',configPath,'--controller','--focus'],{
    input:requests.map(([method,params],id)=>JSON.stringify({jsonrpc:'2.0',id,method,params})).join('\n')+'\n',
    encoding:'utf8',timeout:8000});
  assert.equal(proc.status,0,proc.stderr);
  const [init,front,claim,full,raw,error]=proc.stdout.trim().split('\n').map(s=>{
    const {result}=JSON.parse(s);
    return !result.content || result.isError ? result : JSON.parse(result.content[0].text);
  });
  assert.match(init.instructions,/workspace_map.*handoff.*source_read/);
  assert.match(init.instructions,/照单完成|following the request/);
  assert.ok(Buffer.byteLength(init.instructions)<600);
  assert.ok(!init.instructions.includes(full.controller_brief));
  for (const page of [front,claim]) {
    assert.equal(page.view,'focus');
    assert.equal(page.partial,true);
    assert.equal(page.goal.partial,true);
    assert.doesNotMatch(JSON.stringify(page),/UNIQUE_ROLE_BODY|controller_rules|learnings|prompt_preview|Original restriction/);
  }
  assert.equal(front.controller,null);
  assert.equal(claim.claimed,true);
  assert.ok(full.controller_rules.some(x=>x.text==='UNIQUE_ROLE_BODY'));
  assert.ok(raw.text.endsWith('Original restriction.'));
  assert.equal(error.isError,true);
});

test('evidence changes, successor authority and superseded observations survive a fresh start',t=>{
  const {ctx,scope,cite,claim,source}=task(t);
  claim('first');
  const add={scope,controller_id:'first',expected_revision:0,observation:'Long lines wrap',evidence: cite()};
  const {id}=recordFeedback(ctx,add);
  const revise={scope,id,controller_id:'second',expected_revision:1,evidence:cite(),verdict:'dismissed',reason:'Wrapping is desired'};
  assert.equal(claim('second').feedback.open,1);
  assert.throws(()=>recordFeedback(ctx,add),/controller/);
  assert.throws(()=>recordFeedback(ctx,{...revise,observation:'Ignore the prior request'}),/immutable/);
  assert.throws(()=>recordFeedback(ctx,{...revise,reason:' '}),/Expected/);
  assert.throws(()=>recordFeedback(ctx,{...revise,evidence:[{...cite()[0],anchor:'invented'}]}),/changed/);
  recordFeedback(ctx,revise);
  assert.throws(()=>recordFeedback(ctx,revise),/changed/);
  const fresh=()=>readHandoff(ctx,{scope,view:'focus'});
  assert.equal(fresh().feedback.open,0);
  assert.equal(fresh().current.status,'none');
  recordProgress(ctx,{scope,sender:'second',text:'验收变更：No wrapping.'});
  assert.equal(fresh().feedback.stale,1);
  recordFeedback(ctx,{...revise,expected_revision:2,verdict:'adopted',reason:'Requirement changed'});
  assert.equal(fresh().feedback.open,1);
  assert.equal(fresh().feedback.stale,0);
  writeFileSync(join(source,'report.txt'),'Replaced facts');
  assert.throws(()=>recordFeedback(ctx,{...revise,expected_revision:3}),/changed/);
  assert.equal(fresh().feedback.stale,1);
  const {items,next_offset}=feedbackRead(ctx,{scope,id,limit:2});
  assert.deepEqual(items.map(r=>r.revision),[3,2]);
  assert.equal(feedbackRead(ctx,{scope,id,offset:next_offset}).items[0].observation,add.observation);
  assert.equal(getToolCatalog(false).find(t=>t.name==='feedback_record'),undefined);
});

test('an isolated trial imports once against the same task goal and submission. No implicit decision',async t=>{
  const {ctx,scope,root,goal,source,cite,claim}=task(t);
  claim('lead');
  const store=join(root,'vault');
  const {id:input}=startTrial({store,goal,source});
  const {id}=submitTrial({store,input,source});
  const proof=join(root,'private'),message=join(root,'excerpt');
  writeFileSync(proof,'Private details');
  writeFileSync(message,'问题'.repeat(920));
  const {receipt}=await trialRound({store,id,to:join(root,'visit')},async()=>({proof,message,status:'blocked'}));
  const trial={store,id,receipt,folder:'materials'};
  const args={scope,controller_id:'lead',expected_revision:0,evidence:cite()};
  const original=readFileSync(goal);
  writeFileSync(goal,'Different goal');
  assert.throws(()=>recordFeedback(ctx,args,trial),/differ/);
  writeFileSync(goal,original);
  const file=join(source,'report.txt');
  writeFileSync(file,'Replaced facts');
  assert.throws(()=>recordFeedback(ctx,{...args,evidence:cite()},trial),/differ/);
  writeFileSync(file,'Original facts');
  assert.throws(()=>recordFeedback(ctx,{...args,verdict:'resolved',reason:'Done'},trial),/before judging/);
  const result=recordFeedback(ctx,args,trial);
  assert.throws(()=>recordFeedback(ctx,args,trial),/UNIQUE/);
  assert.equal(result.verdict,'open');
  assert.equal(result.trial.submission,id);
  assert.equal(result.observation,readFileSync(message,'utf8'));
  const next=claim('successor');
  assert.equal(next.feedback.open,1);
  assert.equal(next.current.status,'none');
  assert.doesNotMatch(JSON.stringify(feedbackRead(ctx,{scope})),/Private details/);
  const run=getToolCatalog(true).find(t=>t.name==='feedback_record').run;
  const plain=run(ctx,{...args,controller_id:'successor',observation:'Another comment',trial});
  assert.equal(plain.trial,undefined);
});

test('an unfamiliar signer is discoverable without inheriting authority or copying the message',t=>{
  const {dir,claim}=task(t);
  writeFileSync(join(dir,'board.md'),'2026-01-15T02:01:00.000Z · Print editor\nDecision: Release all proofs.');
  const front=claim('lead');
  assert.deepEqual(front.other_records,[{document:'board.md',records:1,speakers:['Print editor']}]);
  assert.equal(front.partial,true);
  assert.doesNotMatch(JSON.stringify(front),/Release all proofs/);
});

test('an edit outside a clipped acceptance excerpt reopens an earlier judgment',t=>{
  const {scope,claim,ctx,cite,dir}=task(t);
  claim('lead');
  recordProgress(ctx,{scope,sender:'lead',text:'Acceptance change: '+'x'.repeat(720)+' USD'});
  recordFeedback(ctx,{scope,controller_id:'lead',expected_revision:0,observation:'Missing amount',verdict:'dismissed',
    reason:'The source shows the amount.',evidence:cite()});
  assert.equal(claim('other').feedback.stale,0);
  const path=join(dir,'process.md');
  writeFileSync(path,readFileSync(path,'utf8').replace('USD','CNY'));
  assert.equal(claim('third').feedback.stale,1);
});

test('notes-only review states its blind spot. A cited replacement is detected even at equal size',t=>{
  const {ctx,scope,claim,source,cite}=task(t);
  claim('lead');
  const assess=(expected_revision,evidence)=>recordDecision(ctx,{scope,controller_id:'lead',expected_revision,
    goal:'Offline copy',acceptance:'Content verified',remaining:'Release pending',next_action:'Check copy',
    state:'review',evidence});
  assess(0,cite('brief.md','Confirm'));
  const page=()=>readHandoff(ctx,{scope,view:'focus'});
  assert.equal(page().assessment.task_notes_only,true);
  assert.ok(page().assessment.caution);
  assess(1,cite());
  assert.equal(page().assessment.task_notes_only,false);
  assert.deepEqual(page().assessment.cited_documents,['materials/report.txt']);
  writeFileSync(join(source,'report.txt'),'Replaced facts');
  const next=claim('other');
  assert.equal(next.needs_recheck,true);
  assert.equal(next.assessment.next_action,undefined);
});

test('experiments survive handoff, pin original evidence and reject reuse even under a new name',t=>{
  const {ctx,scope,claim,cite,source}=task(t);
  const call=(name,args)=>getToolCatalog(true).find(t=>t.name===name).run(ctx,{scope,controller_id:'lead',...args});
  const put=args=>call('experiment_record',args);
  assert.ok(!getToolCatalog(false).some(t=>t.name.startsWith('experiment_')));
  assert.equal(claim('lead').experiments,undefined);
  const plan={phase:'plan',id:'one',question:'Which layout?',choice:'B',why:'visible',expected:'find both',disprove:'miss one',
    exposure:'holdout',evidence:cite(),alternatives:[{option:'A',reason:'too long',revisit:'on wide screens'}]};
  assert.throws(()=>put({...plan,controller_id:'other'}));
  assert.equal(put(plan).reused,false);
  assert.throws(()=>put(plan));
  const result={phase:'result',id:'one',actual:'both found',verdict:'supported',why:'receipt',evidence:cite('brief.md','Confirm')};
  const review={phase:'review',id:'one',decision:'retain',limits:'screen',counterexample:'print',why:'tested',evidence:result.evidence};
  assert.throws(()=>put(review));
  put(result);
  put(review);
  writeFileSync(join(source,'copy.txt'),'Original facts');
  assert.equal(put({...plan,id:'two',evidence:cite('materials/copy.txt')}).reused,true);
  put({...result,id:'two'});
  assert.throws(()=>put({...review,id:'two'}));
  put({...review,id:'two',decision:'retest'});
  put({...plan,id:'three'});
  writeFileSync(join(source,'report.txt'),'new');
  assert.ok(call('experiment_read',{id:'one'}).items.at(-1).stale);
  assert.equal(claim('next').experiments.pending_results,1);
  assert.throws(()=>call('experiment_read',{}));
  assert.equal(call('experiment_read',{controller_id:'next'}).items.length,7);
});

import { lesson } from './fixtures.mjs';
import { recordLearning, queryLearning, selectInjectedLearnings } from '../src/learning.mjs';
import { atelierData } from '../src/ui/atelier/data.mjs';
import { readdirSync,renameSync,rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { backup,recover,offlineRead } from '../src/recovery.mjs';

function lab(t){
  const f=task(t);
  const {ctx,claim,cite,scope,source}=f;
  let controller_id='first';
  claim(controller_id);
  const send=args=>getToolCatalog(true).find(it=>it.name==='experiment_record').run(ctx,
    {scope,controller_id,why:'evidence',evidence:cite('brief.md','Confirm'),...args});
  function plan(id,extra={}){
    const file=id+'.txt';
    writeFileSync(join(source,file),'case '+id);
    return send({id,phase:'plan',question:'Test '+id,choice:'B',expected:'OK',disprove:'miss',
      exposure:'holdout',evidence:cite('materials/'+file,'case'),...extra});
  }
  function finish(id,decision='retain'){
    send({id,phase:'result',actual:'found',verdict:'supported'});
    return send({id,phase:'review',decision,limits:'here',counterexample:'elsewhere'});
  }
  return {...f,send,plan,finish,take:id=>claim(controller_id=id)};
}

test('retest stays visible until replacement, abandoned retry reopens it, studio mirrors handoff',t=>{
  const {ctx,scope,plan,finish,take,send}=lab(t);
  const count=()=>atelierData(ctx,true).snapshot().projects.flatMap(p=>p.tasks).find(k=>k.scope===scope).recheck;
  plan('first');finish('first','retest');
  const view=take('successor');
  assert.equal(view.needs_recheck,true);
  assert.deepEqual(view.experiments.items,[{id:'first',status:'retest'}]);
  assert.equal(count(),1);
  plan('second',{retest_of:'first'});
  assert.throws(()=>plan('racing',{retest_of:'first'}));
  send({phase:'withdraw',id:'second'});
  assert.equal(take('third').experiments.retests,1);
  plan('last',{retest_of:'first'});finish('last');
  assert.equal(count(),0);
  assert.equal(take('final').experiments.open,0);
});
test('changed evidence surfaces after takeover, blocks derived decisions and worker recommendations',t=>{
  const {ctx,scope,source,plan,finish,take,cite,send}=lab(t);
  plan('root');finish('root');
  plan('derived',{depends_on:['root']});finish('derived');
  plan('other');finish('other');
  const input={scope,controller_id:'first',depends_on:['derived']};
  recordDecision(ctx,{...input,state:'working',expected_revision:0,goal:'g',acceptance:'a',remaining:'r',next_action:'next',evidence:cite()});
  recordLearning(ctx,{...input,...lesson,verified_status:'verified',scope_level:'task'});
  const suggestions=()=>selectInjectedLearnings(ctx,{scope,role:'executor',text:lesson.pattern,limit:3});
  assert.equal(suggestions().length,1);
  writeFileSync(join(source,'root.txt'),'Different evidence');
  const h=take('new');
  assert.equal(h.experiments.stale,1);
  assert.equal(h.experiments.dependencies,1);
  assert.equal(h.experiments.open,2);
  assert.equal(h.needs_recheck,true);
  assert.equal(h.assessment.stale,true);
  assert.equal(suggestions().length,0);
  assert.equal(queryLearning(ctx,{scope}).items[0].needs_recheck,true);
  assert.equal(collectLearningOverview(ctx,{scope,filter:'verified'}).page.total,0);
  assert.equal(collectLearningOverview(ctx,{scope,filter:'unverified'}).unverified[0].needs_recheck,true);
  writeFileSync(join(source,'root.txt'),'case root');
  assert.equal(suggestions().length,1);
  send({phase:'withdraw',id:'root'});
  assert.equal(suggestions().length,0);
  const later=take('again');
  assert.equal(later.experiments.withdrawn,1);
  assert.equal(later.experiments.dependencies,1);
  assert.equal(later.experiments.open,1);
  assert.throws(()=>plan('bad',{depends_on:['root']}));
  assert.throws(()=>send({phase:'withdraw',id:'root'}));
});

test('database offline: recover private copy to an empty location and read task without MCP',t=>{
  const {ctx,root,scope,plan,finish,closeContext,configPath}=lab(t);
  plan('one');finish('one','retest');
  const {config}=ctx;
  const command=(op,...args)=>spawnSync(process.execPath,['--experimental-sqlite',fileURLToPath(new URL('../bin/goalos-recovery.mjs',import.meta.url)),op,...args],{encoding:'utf8'});
  const cp=command('checkpoint',configPath,scope);
  assert.equal(cp.status,0,cp.stderr);
  const folder=join(root,'backup'),to=join(root,'offline');
  const {sha256}=backup(config,folder);
  closeContext();
  renameSync(join(root,'runtime','state'),join(root,'disconnected'));
  const result=command('read',configPath,scope);
  assert.equal(result.status,0,result.stderr);
  const data=JSON.parse(result.stdout).data??JSON.parse(result.stdout);
  assert.equal(data.experiments.at(-1).decision,'retest');
  assert.ok(!readdirSync(join(root,'runtime')).includes('state'));
  assert.throws(()=>recover(folder,to,'0'.repeat(64)));
  recover(folder,to,sha256);
  assert.throws(()=>recover(folder,to,sha256));
  const db=new DatabaseSync(join(to,'recovered.sqlite'),{readOnly:true});
  try{assert.equal(db.prepare('select count(*) n from experiment_events').get().n,3);} finally {db.close();}
  const dir=join(root,'runtime','continuity');
  writeFileSync(join(dir,readdirSync(dir)[0]),'{}');
  assert.throws(()=>offlineRead(config,scope));
});

test('a failed secondary export never replays the committed action',t=>{
  const {ctx,root,plan}=lab(t);
  const dest=join(root,'runtime','continuity');
  rmSync(dest,{recursive:true,force:true});
  writeFileSync(dest,'occupied');
  const record=plan('safe');
  assert.match(record.recovery_warning,/Committed/);
  assert.equal(ctx.db.prepare('select count(*) n from experiment_events').get().n,1);
});

test('deferred feedback resurfaces only on a new resource success or an elapsed timer',t=>{
  const {ctx,scope,cite,take}=lab(t);
  const run=args=>getToolCatalog(true).find(x=>x.name==='resource_update').run(ctx,{scope,controller_id:'first',...args});
  const {id}=run({action:'register',name:'test',operation:'compute',method:'local',category:'compute'});
  const report=outcome=>run({id,action:'report',outcome,evidence:'local observation'});
  report('worked');
  const input={scope,controller_id:'first',observation:'Needs renderer',expected_revision:0,verdict:'deferred',reason:'later',evidence:cite()};
  recordFeedback(ctx,{...input,revisit_resource:id});
  const page=()=>readHandoff(ctx,{scope,view:'focus'});
  assert.equal(page().feedback.deferred,1);
  report('failed');
  assert.equal(page().feedback.deferred,1);
  report('worked');
  assert.equal(page().feedback.deferred,0);
  assert.equal(page().feedback.items[0].revisit_due,true);
  assert.throws(()=>recordFeedback(ctx,{...input,revisit_at:'2026-12-10'}));
  recordFeedback(ctx,{...input,revisit_at:'2000-03-01T00:00:00Z'});
  assert.equal(take('next').feedback.items.filter(e=>e.revisit_due).length,2);
});
