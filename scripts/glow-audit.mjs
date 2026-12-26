#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { auditMemorySnapshot, MemoryAuditError } from '../src/glow/memory-audit.mjs'

const help = `Usage: node --experimental-sqlite scripts/glow-audit.mjs --db <absolute-snapshot-path>
       [--as-of <ISO-time-with-zone>] [--limit <0-10000>]

Read a standalone GlowOS SQLite snapshot, such as a SQLite Backup API export.
Keep the snapshot fixed during the audit. WAL, SHM and journal sidecars are rejected.
The default cutoff is the current time; reuse --as-of for a repeatable comparison.
The default limit is 25 items per finding. Use 0 for counts only.
Counts cover all in-scope rows regardless of the item limit.
Source groups count identical stored source labels per finding, not independent evidence.
Items use journal IDs, timestamps, fixed reason codes and structural counts.
Version observations identify title patterns without exporting titles or version strings.
Verify the actual software version independently; title patterns cannot establish it.
Ordinary reference clues retain their original meaning. Use their reason counts to choose
entries to inspect in the journal.
`

let args
try {
  args = parseArgs({
    options: {
      db: { type: 'string' },
      'as-of': { type: 'string' },
      limit: { type: 'string' },
      help: { type: 'boolean' },
    },
  }).values
} catch {
  process.stderr.write(JSON.stringify({ error: 'invalid_arguments' }) + '\n')
  process.exitCode = 2
}

if (args?.help) {
  process.stdout.write(help)
} else if (args) {
  try {
    if (args.limit !== undefined && !/^\d{1,5}$/.test(args.limit)) throw new MemoryAuditError('invalid_limit')
    const report = auditMemorySnapshot(args.db, {
      asOf: args['as-of'],
      limit: args.limit === undefined ? undefined : Number(args.limit),
    })
    process.stdout.write(JSON.stringify(report, null, 2) + '\n')
  } catch (error) {
    process.stderr.write(JSON.stringify({
      error: error instanceof MemoryAuditError ? error.code : 'snapshot_read_failed',
    }) + '\n')
    process.exitCode = 2
  }
}
