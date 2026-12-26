import test from 'node:test'
import assert from 'node:assert/strict'
import {lessonFixture} from './data/lesson-fixture.mjs'
import {decisionStages} from '../src/glow/stages.mjs'
import {weighArgs} from '../src/glow/judgment.mjs'
import {stageSchema} from '../src/glow/decision-context.mjs'
import {preferenceArgs} from '../src/glow/preference-records.mjs'
import {lessonSchema,reviseSchema} from '../src/glow/lessons.mjs'

test('investment checks use a single decision vocabulary and do not permit routine writes',()=>{
  assert.ok(decisionStages.includes('invest'))
  assert.deepEqual(stageSchema.enum,[...decisionStages,'routine'])
  const stored=reviseSchema.card.properties.stages
  assert.equal(stored.maxItems,decisionStages.length)
  for(const s of [stored.items,lessonSchema.stage,preferenceArgs.card.properties.stage,weighArgs.stage]){
    assert.deepEqual(s.enum,decisionStages)
    assert.ok(!s.enum.includes('routine'))
  }
})

test('a time or cost decision is visible on a fresh connection without changing an ordinary task',async t=>{
  const f=await lessonFixture(t)
  const before=f.brief().expected
  const args={work:f.work,query:'现在要不要花几天把它做出来',stage:'invest',budget:6400}
  const first=f.call('recall',args)
  assert.match(first.stepCheck,/免费/)
  assert.match(first.stepCheck,/授权/)
  const received={id:first.stepDelivery.id,stage:args.stage,stepCheck:first.stepCheck}
  assert.equal(f.call('read_step',{stage:args.stage,work:f.work,received}).stepDelivery.state,'received')
  assert.equal(f.call('recall',args).stepCheck,undefined)
  assert.equal(f.call('recall',{...args,stage:'routine'}).stepCheck,undefined)
  f.call('decision_context',{work:f.work,stage:'invest'})
  f.call('lessons',{work:f.work,stage:'invest'})
  f.reopen()
  const prepared=f.call('compose',args)
  assert.match(prepared.evidence.stepCheck,/免费/)
  assert.equal(f.brief().expected,before)
  assert.equal(f.brief().judgment,undefined)
})
