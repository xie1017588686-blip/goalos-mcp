#!/usr/bin/env node
import { handleHostEvent, readHostInput } from '../src/glow/host.mjs'

let out = {}
let inputDeadline
try {
  const [flag, home, ...rest] = process.argv.slice(2)
  if (flag==='--home' && home && !rest.length) {
    // Some host launchers can leave their input pipe open when they exit.
    // Bound the reader so an optional hook never survives its invocation.
    inputDeadline=setTimeout(()=>process.stdin.destroy(),1000)
    const input=await readHostInput(process.stdin)
    clearTimeout(inputDeadline)
    if (input) out=await handleHostEvent(input,{home})
  }
} catch {
  // A failed optional local hook must never block a Codex turn or emit input.
} finally {
  clearTimeout(inputDeadline)
  process.stdin.destroy()
}
// Keep the wire reply readable even if a parent shell inherited a legacy
// Windows code page. JSON consumers recover the original Unicode characters.
process.stdout.write(JSON.stringify(out).replace(/[^\x00-\x7f]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'))+'\n')
