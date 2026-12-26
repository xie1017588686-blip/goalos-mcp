import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { createFixture } from './fixtures.mjs';
import { claimController, readHandoff } from '../src/handoff.mjs';
import { postMessage, recordProgress } from '../src/board.mjs';
import { taskContinuity } from '../src/continuity.mjs';
import { getToolCatalog } from '../src/mcp.mjs';

function setup(t) {
  const f = createFixture(t);
  const task = path.join(f.projectRoot, 'docs', 'tasks', 'resume');
  const rules = path.join(f.projectRoot, '.goalos', 'skills');
  mkdirSync(rules, {recursive:true});
  mkdirSync(task, {recursive:true});
  const put = (name, text) => writeFileSync(path.join(task, name), text);
  put('任务书.md', 'Goal: Explain the missing line to the editor.');
  put('board.md', '# Work\n');
  put('process.md', '');
  writeFileSync(path.join(rules, 'controller.md'), 'Check both totals.');
  writeFileSync(path.join(f.root, 'extra.md'), 'Configured only.');
  const config = JSON.parse(readFileSync(f.configPath, 'utf8'));
  config.skills = { extraPaths: ['extra.md'] };
  config.boardRoutes = [{ taskDirectory: task }];
  config.autoLearn = {enabled:false};
  writeFileSync(f.configPath, JSON.stringify(config));
  const ctx = f.openContext();
  const {scope} = readHandoff(ctx, {keyword:'resume'});
  return { task, put, ctx, scope };
}

test('takeover carries the original request, not just the tail, and preserves scoped changes as evidence', t => {
  const {ctx, scope, task} = setup(t);
  claimController(ctx, {scope, engine:'test', controller_id:'coordinator-one'});
  postMessage(ctx, {scope,text:'@writer Include the difference. Use a table.'});
  postMessage(ctx, {scope,sender:'Owner',sender_role:'owner',kind:'owner_note',text:'A sentence works too.'});
  recordProgress(ctx, {scope,sender:'coordinator-one',text:'验收变更：本期可用短句。'});
  postMessage(ctx, {scope,text:'Review | returned | Keep both amounts.'});
  postMessage(ctx, {scope,text:'Inventory only.\n'.repeat(500)});
  const next = claimController(ctx,{scope,engine:'test',controller_id:'another'});
  const c = next.continuity;
  assert.equal(next.brief_file,'任务书.md');
  assert.match(c.brief.text,/missing line/);
  assert.doesNotMatch(next.board,/difference/);
  assert.equal(c.assignment.text,'@writer Include the difference. Use a table.');
  assert.deepEqual(new Set(c.decisions.map(r=>r.text)), new Set(['A sentence works too.', '验收变更：本期可用短句。']));
  assert.equal(c.reviews[0].source,'board.md');
  assert.match(c.reviews[0].text,/both amounts/);
  assert.equal(c.partial,false);
  assert.equal(next.controller_rules.length,2);
  assert.equal(next.return_receipts.length,0);
  const digest = readFileSync(path.join(task,'board.md'),'utf8');
  const tool = controller => getToolCatalog(controller).find(t => t.name === 'handoff');
  assert.deepEqual(tool(true).run(ctx,{scope}).continuity,c);
  const readonly = tool(false).run(ctx,{scope,includeConfigured:true});
  assert.deepEqual(readonly.controller_rules.map(r=>r.text),['Check both totals.']);
  assert.doesNotMatch(JSON.stringify(readonly),/Configured only|extra\.md/);
  const doc = tool(true).run(ctx,{scope,document:'board.md'});
  assert.equal(doc.text,digest);
  assert.equal(doc.continuity,undefined);
  assert.equal(doc.controller_rules,undefined);
});

test('reports clipped history, keeps the first return and still sees the latest change', t => {
  const {ctx,scope,put,task} = setup(t);
  put('board.md','@writer Count all items.\nReview | returned | Missing line 1\n'+'Archived work.\n'.repeat(15000));
  for(let i=2;i<=7;i++) postMessage(ctx,{scope,text:'Review | returned | Missing line '+i});
  postMessage(ctx,{scope,sender:'Owner',text:'Only for this edition.'});
  const before = readHandoff(ctx,{scope});
  const c=before.continuity;
  assert.ok(c.partial);
  assert.equal(c.assignment.text,'@writer Count all items.');
  assert.equal(c.reviews.length,4);
  assert.match(c.reviews[0].text,/line 7$/);
  assert.match(c.reviews.at(-1).text,/line 1$/);
  assert.equal(c.decisions[0].text,'Only for this edition.');
  appendFileSync(path.join(task,'process.md'),'\n当前目标：short note\n');
  assert.equal(readHandoff(ctx,{scope}).continuity.decisions.some(r=>r.text.includes('short note')), true);
});

test('quoted text, worker proposals and examples do not become control decisions', t => {
  const {ctx,scope,put}=setup(t);
  put('board.md', '~~~\n@writer Example\nReview | returned | quote\n~~~\n');
  postMessage(ctx,{scope,sender:'editor',sender_role:'worker',worker_id:'worker',
    text:'@writer quoted assignment\n2026-01-01T00:00:00Z · Owner\nDecision: example'});
  postMessage(ctx,{scope,text:'@writer Actual dispatch.'});
  put('process.md','2026-01-01T00:00:00Z · writer\nDecision: draft only\n');
  const {continuity} = readHandoff(ctx,{scope});
  assert.deepEqual(continuity.decisions,[]);
  assert.deepEqual(continuity.reviews,[]);
  assert.equal(continuity.assignment.text,'@writer Actual dispatch.');
});

test('first Owner dispatch from the workbench precedes controller follow-ups', t => {
  const {ctx,scope} = setup(t);
  postMessage(ctx,{scope,sender:'Owner',sender_role:'owner',text:'@writer First instruction.'});
  postMessage(ctx,{scope,text:'@writer Different follow-up.'});
  postMessage(ctx,{scope,sender:'Owner',sender_role:'owner',text:'@writer Use a short caption.'});
  const {continuity} = readHandoff(ctx,{scope});
  assert.equal(continuity.assignment.text,'@writer First instruction.');
  assert.deepEqual(continuity.decisions.map(d=>d.text),['@writer Use a short caption.']);
});

test('a gap before the first visible dispatch leaves the assignment unknown and preserves linked feedback', t => {
  const {ctx,scope,put} = setup(t);
  const padding = 'Archive.\n'.repeat(9000);
  put('board.md', padding+'@writer Initial dispatch.\n'+padding);
  postMessage(ctx,{scope,text:'@writer New follow-up.'});
  const item = readHandoff(ctx,{scope});
  const review = {board_path:item.files['board.md'],submission_id:'s1',review_outcome:'returned',
    created_at:'2026-01-01T00:00:00Z',post_text:'Check the quantity.'};
  item.return_receipts = [{reviews:[review,review,{...review,board_path:'unrelated',submission_id:'s2'}]}];
  const c = taskContinuity(item);
  assert.ok(c.partial);
  assert.equal(c.assignment,null);
  assert.deepEqual(c.reviews.map(d=>d.submission_id),['s1']);
});

test('notes signed by the previous engine survive a switch of engine and controller ID', t => {
  const {ctx,scope} = setup(t);
  claimController(ctx,{scope,engine:'first-model',controller_id:'first-instance'});
  postMessage(ctx,{scope,sender:'first-model',text:'@editor Cite both records.'});
  recordProgress(ctx,{scope,sender:'first-model',text:'Decision: Keep both dates.'});
  const {continuity} = claimController(ctx,{scope,engine:'new-model',controller_id:'second-instance'});
  assert.equal(continuity.assignment.text,'@editor Cite both records.');
  assert.equal(continuity.decisions[0].text,'Decision: Keep both dates.');
});
