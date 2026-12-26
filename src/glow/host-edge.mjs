import { createHash } from 'node:crypto'
import { closeSync, lstatSync, mkdirSync, openSync, realpathSync } from 'node:fs'
import path from 'node:path'

const windows = process.platform==='win32'
const pathKey = value => windows ? value.toLowerCase() : value
const digest = value => createHash('sha256').update(value).digest('hex')
const stat = file => lstatSync(file,{bigint:true,throwIfNoEntry:false})
const canonical = file => pathKey(realpathSync.native(file))===pathKey(path.resolve(file))

export function localHostDirectory(location) {
  if (typeof location!=='string' || !path.isAbsolute(location) || (windows && !/^[a-z]:[\\/]/i.test(location))) return false
  const entry = stat(location)
  return Boolean(entry?.isDirectory() && !entry.isSymbolicLink() && canonical(location))
}

function plainFile(file) {
  const entry = stat(file)
  if (entry && (!entry.isFile() || entry.isSymbolicLink() || entry.nlink!==1n || !canonical(file))) throw new Error('Unavailable local state')
  return entry
}

function unchanged(entry, actual) {
  return actual && entry.dev===actual.dev && entry.ino===actual.ino && entry.birthtimeNs===actual.birthtimeNs
}

function recordFirst(home, thread, {work,id}) {
  const directory = path.join(home,'.host-interventions')
  try { mkdirSync(directory,{mode:0o700}) }
  catch (error) { if (error.code!=='EEXIST') throw error }
  if (!localHostDirectory(directory)) return false
  const parent = stat(directory)
  if (typeof process.getuid==='function' && (parent.uid!==BigInt(process.getuid()) || (parent.mode & 0o077n)!==0n)) return false
  // An empty, exclusive file deduplicates separate and concurrent hook processes.
  // The name depends only on opaque local identity, never on a tool call.
  const marker = path.join(directory,digest(['glowos:host-intervention:v1',thread,work,id].join('\0')))
  let fd
  try { fd = openSync(marker,'wx',0o600) }
  catch (error) { if (error.code==='EEXIST') return false; throw error }
  closeSync(fd)
  return localHostDirectory(directory) && unchanged(parent,stat(directory))
}

export async function checkHostIntervention(home, root, thread, readPending) {
  const file = path.join(home,'library.sqlite')
  const before = plainFile(file)
  if (!before) return {}
  const [{DatabaseSync},pending] = await Promise.all([
    import('node:sqlite'), readPending ?? import('./judgment.mjs').then(module=>module.pendingIntervention),
  ])
  if (!unchanged(before,plainFile(file))) return {}
  for (const suffix of ['-wal','-shm','-journal']) plainFile(file+suffix)
  const db = new DatabaseSync(file,{readOnly:true,timeout:0,allowExtension:false})
  let match
  try {
    if (!unchanged(before,plainFile(file))) return {}
    // Take a deferred read snapshot so ownership and the decision use the same state.
    db.exec('PRAGMA busy_timeout=0; PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; BEGIN')
    if (db.prepare("SELECT v FROM meta WHERE k='workspace'").get()?.v!==digest(pathKey(path.resolve(root)))) return {}
    match = pending(db,thread,root)
  } finally {
    db.close()
  }
  if (!unchanged(before,plainFile(file))) return {}
  return interventionResult(home,thread,match)
}

export function interventionResult(home,thread,match){
  if (typeof match?.work!=='string' || !/^w_[a-f0-9]{32}$/.test(match.work) ||
      typeof match.id!=='string' || !/^e_[a-f0-9]{32}$/.test(match.id)) return {}
  if (!localHostDirectory(home) || !recordFirst(home,thread,match)) return {}
  return {hookSpecificOutput:{
    hookEventName:'PreToolUse',
    permissionDecision:'deny',
    permissionDecisionReason:'GlowOS 有一项待核的决定。用 recall 找到当前工作，brief 核对决定与原件，再按当前授权重试。',
  }}
}
