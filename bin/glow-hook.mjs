#!/usr/bin/env node
import { handleHostEvent, readHostInput } from '../src/glow/host.mjs'

let out = {}
try {
  const [flag, home, ...rest] = process.argv.slice(2)
  if (flag==='--home' && home && !rest.length) {
    const input=await readHostInput(process.stdin)
    if (input) out=await handleHostEvent(input,{home})
  }
} catch {
  // A failed optional local hook must never block a Codex turn or emit input.
}
process.stdout.write(JSON.stringify(out)+'\n')
