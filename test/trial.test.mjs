import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { startTrial, submitTrial, openTrial, checkTrial, observeTrial, trialFeedback } from '../src/trial.mjs';

function setup(t){
  const p=mkdtempSync(join(tmpdir(),'trial-'));
  t.after(()=>rmSync(p,{recursive:true,force:true}));
  const source=join(p,'input'),store=join(p,'store'),goal=join(p,'goal.txt');
  const task=join(source,'output');
  mkdirSync(task,{recursive:true});
  writeFileSync(goal,'Show the latest chart.');
  const file=join(task,'图.png');
  writeFileSync(file,Buffer.from([1,0,127,255]));
  const target=to=>join(p,to);
  return {source,store,goal,file,target};
}
test('fresh readers see only the frozen goal and deliverable, including binary originals',t=>{
  const f=setup(t), {store,file,target,source}=f;
  const {id:input}=startTrial(f);
  writeFileSync(file,'draft');
  const work=submitTrial({store,input,source});
  assert.deepEqual(work.changed,['output/图.png']);
  writeFileSync(file,'new text');
  const first=openTrial({store,id:input,to:target('author')});
  const next=openTrial({store,id:work.id,to:target('reviewer')});
  assert.notEqual(first.token,next.token);
  assert.deepEqual(readdirSync(target('reviewer')).sort(),['GOAL.md','work']);
  assert.deepEqual(readFileSync(target('author/work/output/图.png')),Buffer.from([1,0,127,255]));
  assert.equal(readFileSync(target('reviewer/work/output/图.png'),'utf8'),'draft');
  assert.throws(()=>openTrial({store,id:work.id,to:target('author')}));
  assert.throws(()=>observeTrial({store,token:first.token,session:target('author'),status:'usable',proof:file}));
});

test('reports follow the reviewed bytes, never a filename or the latest draft',t=>{
  const f=setup(t), {store,file,target,source}=f;
  const {id:input}=startTrial(f);
  const {id}=submitTrial({store,input,source});
  const {token}=openTrial({store,id,to:target('read')});
  const proof=target('example');
  writeFileSync(proof,'Blank when opened offline');
  const args={store,token,session:target('read'),status:'blocked',proof:file,message:proof};
  const {receipt}=observeTrial(args);
  assert.equal(observeTrial(args).receipt,receipt);
  assert.throws(()=>observeTrial({...args,status:'usable'}),/Already recorded/);
  const result=trialFeedback({store,id,receipt});
  assert.equal(result.observation,'Blank when opened offline');
  writeFileSync(file,'updated');
  const change=submitTrial({store,input,source,parent:id});
  assert.throws(()=>trialFeedback({store,id:change.id,receipt}),/another submission/);
  for (const status of ['unknown','usable']) {
    const session=target(status);
    const other=openTrial({store,id,to:session});
    const note=observeTrial({store,token:other.token,session,status,proof});
    assert.equal(trialFeedback({store,id,receipt:note.receipt}).observation,undefined);
  }
  writeFileSync(join(store,result.evidence),'substitute');
  assert.throws(()=>trialFeedback({store,id,receipt}),/changed/);
});

test('rejects mixed exports, unsafe sources and content substitution without partial checkout',t=>{
  const f=setup(t),{store,file,source,target}=f;
  const {id:input}=startTrial(f);
  assert.throws(()=>startTrial({...f,store:join(source,'oops')}),/separate/);
  assert.throws(()=>openTrial({store,id:input,to:join(store,'read')}),/separate/);
  assert.throws(()=>openTrial({store,id:'../../input',to:target('read')}));
  assert.throws(()=>submitTrial({store,input,source:store}),/separate/);
  const manifest=JSON.parse(readFileSync(join(store,input)));
  writeFileSync(join(store,manifest.files[0].id),'broken');
  assert.throws(()=>openTrial({store,id:input,to:target('read')}),/changed/);
  assert.ok(!existsSync(target('read')));
  const replacement=target('newstore');
  writeFileSync(join(source,'.env'),'local');
  assert.throws(()=>startTrial({...f,store:replacement}),/clean/);
  rmSync(join(source,'.env'));
  linkSync(file,target('sibling'));
  assert.throws(()=>startTrial({...f,store:replacement}),/unlinked/);
  rmSync(target('sibling'));
  if(process.platform!=='win32') {
    symlinkSync(f.goal,join(source,'link'));
    assert.throws(()=>startTrial({...f,store:replacement}),/unlinked/);
  }
});

test('a handoff envelope cannot be submitted and a changed trial cannot authenticate the original',t=>{
  const f=setup(t),{store,source,target}=f;
  mkdirSync(join(source,'empty'));
  const {id:input}=startTrial(f);
  const {id}=submitTrial({store,input,source});
  const session=target('reviewer');
  const {token}=openTrial({store,id,to:session});
  assert.ok(existsSync(join(session,'work','empty')));
  assert.throws(()=>submitTrial({store,input,source:session}),/only the work/);
  const report={store,token,session,status:'blocked',proof:f.file};
  assert.throws(()=>observeTrial(report),/shareable/);
  assert.throws(()=>observeTrial({...report,message:f.file}),/text/);
  assert.ok(checkTrial(report).unchanged);
  writeFileSync(join(session,'work','output','图.png'),'different');
  assert.throws(()=>observeTrial({...report,message:f.goal}),/changed/);
});

test('a headless receiver runs on a fresh copy and only the selected observation is returned',async t=>{
  const {trialRound}=await import('../src/trial.mjs');
  const f=setup(t),{store,source,target}=f;
  const {id:input}=startTrial(f);
  const {id}=submitTrial({store,input,source});
  const proof=target('private'),message=target('shared');
  writeFileSync(message,'Cannot open image.');
  const result=await trialRound({store,id,to:target('run')},async paths=>{
    assert.deepEqual(Object.keys(paths).sort(),['goal','work']);
    assert.equal(readFileSync(paths.goal,'utf8'),'Show the latest chart.');
    assert.equal(readFileSync(join(paths.work,'output','图.png')).length,4);
    writeFileSync(proof,'private reproduction data');
    return {proof,status:'blocked',message};
  });
  assert.equal(result.observation,'Cannot open image.');
  assert.ok(!JSON.stringify(result).includes('private reproduction data'));
  await assert.rejects(trialRound({store,id,to:target('silent')},async()=>{}),/No observation/);
});

test('private expectations stay sealed, host distinguishes untested revisions from repeat observations',async t=>{
  const {trialHistory}=await import('../src/trial.mjs');
  const f=setup(t),{store,source,target}=f;
  const plan=target('expected');
  writeFileSync(plan,'hidden expected result');
  const input=startTrial({...f,plan}).id;
  const a=submitTrial({store,input,source});
  assert.equal(trialHistory({store,input}).pending,1);
  const session=target('observer');
  const {token}=openTrial({store,id:a.id,to:session});
  assert.deepEqual(readdirSync(session).sort(),['GOAL.md','work']);
  observeTrial({store,session,token,status:'blocked',proof:plan,message:plan});
  writeFileSync(f.file,'revised');
  submitTrial({store,input,parent:a.id,source});
  const log=trialHistory({store,input});
  assert.equal(log.blocked,1);
  assert.equal(log.attempts.length,2);
  assert.equal(log.pending,1);
  assert.ok(!JSON.stringify(log).includes('hidden expected'));
  writeFileSync(join(store,log.plan),'changed');
  assert.throws(()=>trialHistory({store,input}),/changed/);
});
