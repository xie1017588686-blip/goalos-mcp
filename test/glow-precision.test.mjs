import {test} from 'node:test'
import assert from 'node:assert/strict'
import {screenEvidence} from '../src/glow/evidence.mjs'
const cutoff='2026-12-16T00:10:00+08:00'
const first={id:'a',event:'a',kind:'request',seen:'2026-12-15',until:'2026-12-15',state:'expired',mirror:true}
const second={id:'b',event:'b',kind:'request',seen:cutoff,occurred:'2026-12-10',state:'open',access:'yes'}
const view=events=>screenEvidence({events,asOf:cutoff})
test('date-only observation keeps original precision and never invents an order date',()=>{
  const report=view([first,second]),row=report.groups.find(v=>v.event==='a')
  assert.deepEqual(report.candidates,['b'])
  assert.equal(report.requests.recent,1)
  assert.equal(row.firstSeen,'2026-12-15')
  assert.equal(row.eventDay,undefined)
  assert.equal(row.request.recency,'undated')
  assert.equal(row.request.participation,'closed')
})
test('calendar boundary is local, date-only does not upgrade contemporaneous eligibility',()=>{
  const r=view([{...second,seen:'2026-12-16'}])
  assert.equal(r.candidates.length,0)
  assert.equal(r.requests.recent,0)
  assert.deepEqual(r.imprecise,['b'])
  const mixed=view([second,{...first,event:'b',state:'unknown',until:undefined}])
  assert.deepEqual(mixed.candidates,['b'])
  assert.equal(mixed.groups[0].firstSeen,'2026-12-15')
  assert.equal(mixed.groups[0].lastSeen,'2026-12-15T16:10:00.000Z')
  assert.deepEqual(view([{...first,seen:'2026-12-17'}]).excluded,['a'])
  assert.throws(()=>view([{...first,seen:'2026-12-15 09:25'}]))
  assert.throws(()=>view([{...first,seen:'2026-11-31'}]))
})
test('low precision cannot displace an independently timed observation or conceal a closing signal',()=>{
  const also={...second,id:'fwd',mirror:true,seen:'2026-12-16',state:'unknown',access:'unknown'}
  assert.deepEqual(view([also,second]).candidates,['b'])
  assert.deepEqual(view([second,{...also,state:'selected'}]).candidates,[])
  const past={...second,seen:'2026-12-15',occurred:'2026-12-15T14:10:00+08:00'}
  assert.equal(view([past]).groups[0].request.recency,'recent')
  assert.equal(view([past]).candidates.length,0)
  assert.equal(view([{...past,occurred:'2026-12-15T16:00:00Z'}]).groups[0].category,'conflict')
})
