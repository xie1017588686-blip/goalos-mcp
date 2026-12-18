import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {screenEvidence} from '../src/glow/evidence.mjs'
import {extension} from '../src/glow/mcp.mjs'
import {initHome,openService} from '../src/glow/service.mjs'

const asOf='2026-12-15T18:00:00+08:00'
const observation=(id,fields={})=>({id,event:id,kind:'request',seen:asOf,occurred:'2026-12-14',
  state:'open',access:'yes',...fields})
const screen=(events,options={})=>screenEvidence({events,asOf,...options})
const byEvent=report=>Object.fromEntries(report.groups.map(row=>[row.event,row]))

test('an undated request can independently be past its deadline or reported expired',()=>{
  const report=screen([
    observation('passed',{occurred:undefined,until:'2026-12-15T17:59:00+08:00'}),
    observation('expired',{occurred:undefined,state:'expired'}),
    observation('today',{occurred:undefined,until:'2026-12-15'})
  ])
  const {passed,expired,today}=byEvent(report)
  assert.equal(report.counts.undated,3)
  assert.equal(report.requests.recent,0)
  assert.equal(passed.category,'undated')
  assert.equal(passed.request.recency,'undated')
  assert.equal(passed.request.participation,'closed')
  assert.deepEqual(passed.request.deadline,{day:'2026-12-15',at:'2026-12-15T09:59:00.000Z',status:'passed'})
  assert.equal(expired.request.participation,'closed')
  assert.equal(today.request.participation,'review')
  assert.equal(today.request.deadline.status,'time_unknown')
})

test('recent requests are counted once across days, with participation and suspected repeats visible separately',()=>{
  const events=[
    observation('art',{kind:'work',occurred:'2025-12-14'}),
    observation('question',{kind:'inquiry'}),
    observation('old',{occurred:'2026-12-08',until:'2026-12-10'}),
    observation('open-first',{event:'open',seen:'2026-12-14T17:00:00+08:00'}),
    observation('open-copy',{event:'open',occurred:undefined}),
    observation('selected',{state:'selected'}),
    observation('restricted',{access:'no'}),
    observation('eligibility-unchecked',{access:'unknown'}),
    observation('suspected',{suspect:true}),
    observation('future-view',{seen:'2026-12-15T18:00:00.001+08:00'}),
    observation('future-request',{occurred:'2026-12-15T18:00:00.001+08:00'}),
    observation('dates-disagree-first',{event:'dates-disagree'}),
    observation('dates-disagree-second',{event:'dates-disagree',occurred:'2026-12-13'})
  ]
  const report=screen(events,{limit:1})
  assert.deepEqual(report.requests,{recent:4,possibleRepeats:1,mirrorOnly:0,participation:{open:1,closed:1,restricted:1,review:1}})
  assert.deepEqual(report.candidates,['open'])
  assert.deepEqual(report.excluded,['future-view'])
  assert.equal(report.groups.length,1)
  const groups=byEvent(screen(events))
  assert.deepEqual(groups.open.observations,['open-first','open-copy'])
  assert.equal(groups.old.category,'history')
  assert.equal(groups.old.request.participation,'closed')
  assert.equal(groups['future-view'],undefined)
  assert.equal(groups['future-request'].category,'conflict')
  assert.equal(groups['dates-disagree'].request.recency,'conflict')
  assert.equal(groups.suspected.request.source,'possible_repeat')
})

test('matching deadline precisions agree, while an exact deadline before issue time or contradictory deadlines conflict',()=>{
  const report=screen([
    observation('due-day',{event:'same',until:'2026-12-15',seen:'2026-12-14T21:00:00+08:00'}),
    observation('due-time',{event:'same',until:'2026-12-15T20:00:00+08:00'}),
    observation('due-before-issue',{occurred:'2026-12-15T12:00:00+08:00',until:'2026-12-15T11:00:00+08:00'}),
    observation('different-day',{event:'different',until:'2026-12-16'}),
    observation('different-time',{event:'different',until:'2026-12-15T20:00:00+08:00'})
  ])
  const groups=byEvent(report)
  assert.deepEqual(report.candidates,['same'])
  assert.equal(groups.same.request.deadline.status,'future')
  assert.equal(groups['due-before-issue'].category,'conflict')
  assert.equal(groups.different.request.participation,'conflict')
  assert.equal(report.requests.recent,1)
})

test('a future observation cannot close or redate a request in a historical review',()=>{
  const report=screen([
    observation('view',{event:'case'}),
    observation('later-view',{event:'case',occurred:'2026-12-13',state:'closed',seen:'2026-12-16T00:01:00+08:00'})
  ])
  assert.deepEqual(report.excluded,['later-view'])
  assert.deepEqual(report.candidates,['case'])
  assert.equal(report.requests.participation.open,1)
  assert.deepEqual(report.groups[0].observations,['view'])
})

test('a confirmed mirror with no further verification cannot veto the original or refresh its eligibility',()=>{
  const report=screen([
    observation('original',{event:'current'}),
    observation('mirror1',{event:'current',mirror:true,access:'unknown'}),
    observation('mirror2',{event:'current',mirror:true,state:'unknown',access:'unknown'}),
    observation('yesterday',{event:'stale',seen:'2026-12-14T20:30:00+08:00'}),
    observation('mirror-yesterday',{event:'stale',mirror:true}),
    observation('mirror-only',{mirror:true}),
    observation('source-checked',{event:'unresolved'}),
    observation('another-direct',{event:'unresolved',access:'unknown'})
  ])
  const groups=byEvent(report)
  assert.deepEqual(report.candidates,['current'])
  assert.equal(groups.current.observations.length,3)
  assert.equal(groups.stale.request.participation,'review')
  assert.equal(groups['mirror-only'].request.source,'mirror_only')
  assert.equal(groups['mirror-only'].request.participation,'review')
  assert.equal(groups.unresolved.request.participation,'review')
  assert.equal(report.requests.recent,3)
  assert.equal(report.requests.mirrorOnly,1)
})

test('a repost alone cannot supply the issue date missing from the original observation',()=>{
  const report=screen([
    observation('direct-undated',{event:'case',occurred:undefined}),
    observation('dated-repost',{event:'case',mirror:true})
  ])
  const row=report.groups[0]
  assert.equal(row.category,'undated')
  assert.equal(row.eventDay,undefined)
  assert.equal(row.request.participation,'open')
  assert.equal(report.requests.recent,0)
  assert.deepEqual(report.candidates,[])
})

test('explicit restrictions and closure survive reposts, and a newer original reopening still needs review',()=>{
  const report=screen([
    observation('eligible',{event:'denied'}),
    observation('denial',{event:'denied',mirror:true,access:'no'}),
    observation('first-closed',{event:'ended',seen:'2026-12-15T15:00:00+08:00',state:'closed'}),
    observation('stale-copy',{event:'ended',mirror:true}),
    observation('initial-closed',{event:'reopened',seen:'2026-12-15T15:00:00+08:00',state:'closed'}),
    observation('another-original',{event:'reopened'}),
    observation('before-mirror-closed',{event:'reported-ended',seen:'2026-12-15T15:00:00+08:00'}),
    observation('mirror-closed',{event:'reported-ended',mirror:true,state:'closed'})
  ])
  const groups=byEvent(report)
  assert.deepEqual(report.candidates,[])
  assert.equal(groups.denied.category,'restricted')
  assert.equal(groups.ended.category,'closed')
  assert.equal(groups.reopened.category,'conflict')
  assert.equal(groups['reported-ended'].category,'closed')
})

test('the read-only MCP tool advertises and validates the mirror observation field',t=>{
  const root=mkdtempSync(path.join(tmpdir(),'glow-evidence-'))
  const home=path.join(root,'data')
  initHome(home,root)
  const service=openService(home,{scan:false})
  t.after(()=>{service.close();rmSync(root,{recursive:true,force:true})})

  const tool=extension(service).tools.find(tool=>tool.name==='screen_evidence')
  assert.equal(tool.annotations.readOnlyHint,true)
  assert.equal(tool.inputSchema.properties.events.items.properties.mirror.type,'boolean')
  const original=observation('original')
  const mirror=observation('mirror',{event:'original',mirror:true,access:'unknown'})
  assert.deepEqual(tool.run(null,{asOf,events:[original,mirror]}).candidates,['original'])
  assert.throws(()=>tool.run(null,{asOf,events:[{...mirror,mirror:'true'}]}))
})
