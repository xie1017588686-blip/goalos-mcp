import { DatabaseSync } from 'node:sqlite'
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import path from 'node:path'

// Keep the journal separate from the collaboration database. Neither the desktop nor
// a fresh MCP process needs a controller lease, host credentials, or a running agent.
export const digest = value => createHash('sha256').update(value).digest('hex')
export const uid = prefix => prefix + '_' + randomUUID().replaceAll('-', '')
export const iso = (v = Date.now()) => new Date(v).toISOString()
export function check(condition, message, status=400) {
  if (!condition) throw Object.assign(new Error(message),{status})
}
export function clean(value, limit=200, needed=false) {
  if (value === undefined || value === null) value = ''
  check(typeof value === 'string' && !value.includes('\0'), '请使用纯文本')
  value = value.trim()
  check(!needed || value, '内容不能为空')
  check(value.length <= limit, '最多可填写 ' + limit + ' 个字符')
  return value
}
export function instant(v, fallback) {
  if (v == null || v === '') return fallback
  check(typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d{1,9})?)?(Z|[+-]\d\d:\d\d)$/.test(v) && Number.isFinite(Date.parse(v)),
    '日期需要包含时间和时区')
  const [y,m,d]=v.slice(0,10).split('-').map(Number)
  check(y>=1000 && d<=new Date(Date.UTC(y,m,0)).getUTCDate() && d>0 && m>=1 && m<=12, '日期不存在')
  return iso(v)
}
// Reuse the SQL program, never the answers. These reads are synchronous
// get/all calls with bound arguments, with no live iterators or model text
// in the cache key. Each connection owns its statements. SQLite evaluates
// them against the active transaction (including a writer's new rows).
const readPlans=new WeakMap()
export function readPlan(db,sql){
  let pool=readPlans.get(db)
  if(!pool){pool=new Map();readPlans.set(db,pool)}
  const hit=pool.get(sql)
  if(hit)return hit
  const query=db.prepare(sql)
  if(sql.length<=16384&&/^\s*(?:WITH|SELECT)\s/i.test(sql)){
    if(pool.size>=80)pool.delete(pool.keys().next().value)
    pool.set(sql,query)
  }
  return query
}
export function releaseReadPlans(db){readPlans.delete(db)}
export function tx(db,fn) {
  if (db.isTransaction) return fn()
  db.exec('BEGIN IMMEDIATE')
  try {
    const result=fn()
    db.exec('COMMIT')
    return result
  } catch(error) {
    if(db.isTransaction) db.exec('ROLLBACK')
    throw error
  }
}
export function openStore(file,root,{busyTimeout=5000}={}) {
  if (file!==':memory:') mkdirSync(path.dirname(file),{recursive:true})
  const db=new DatabaseSync(file)
  try {
    check(Number.isInteger(busyTimeout) && busyTimeout>=0 && busyTimeout<=30000, '等待时间超出范围')
    db.exec('PRAGMA busy_timeout='+busyTimeout+';PRAGMA foreign_keys=ON;PRAGMA journal_mode=WAL;PRAGMA synchronous=FULL;PRAGMA trusted_schema=OFF;')
    const ver=db.prepare('PRAGMA user_version').get().user_version
    check(ver===0 || ver===1 || ver===2,'请用兼容的 GlowOS 版本打开此资料库')
    const key=process.platform==='win32'?path.resolve(root).toLowerCase():path.resolve(root)
    if(ver>=1){
      check(db.prepare("SELECT v FROM meta WHERE k='workspace'").get()?.v===digest(key),'资料库属于另一工作区，请检查位置并使用对应的数据目录')
      if(ver===1)tx(db,()=>{
        if(db.prepare('PRAGMA user_version').get().user_version===1)
          db.exec("ALTER TABLE events ADD COLUMN author TEXT NOT NULL DEFAULT ''; PRAGMA user_version=2;")
      })
      return db
    }
    tx(db,()=>{
      db.exec(`
        CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY,v TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS works(
          id TEXT PRIMARY KEY, project TEXT NOT NULL, title TEXT NOT NULL, created TEXT NOT NULL,
          folder TEXT, identity TEXT, scope TEXT, present INTEGER NOT NULL DEFAULT 1,
          touched TEXT, parent TEXT, category TEXT NOT NULL DEFAULT 'note'
        );
        CREATE UNIQUE INDEX IF NOT EXISTS works_path ON works(folder) WHERE folder IS NOT NULL AND present=1;
        CREATE INDEX IF NOT EXISTS works_identity ON works(identity);
        CREATE TABLE IF NOT EXISTS events(
          seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, work TEXT NOT NULL REFERENCES works(id),
          kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, reason TEXT NOT NULL,
          keep TEXT NOT NULL, next TEXT NOT NULL, refs TEXT NOT NULL, replaces TEXT UNIQUE REFERENCES events(id),
          origin TEXT NOT NULL, occurred TEXT NOT NULL, effective TEXT NOT NULL, recorded TEXT NOT NULL,
          source TEXT NOT NULL, author TEXT NOT NULL DEFAULT '', request TEXT UNIQUE, fingerprint TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS events_line ON events(work,effective DESC,seq DESC);
        CREATE INDEX IF NOT EXISTS events_time ON events(occurred DESC,seq DESC);
        CREATE INDEX IF NOT EXISTS events_kinds ON events(work,kind,seq DESC);
        CREATE INDEX IF NOT EXISTS events_source ON events(source) WHERE source<>'';
        CREATE VIRTUAL TABLE IF NOT EXISTS search USING fts5(terms, tokenize='unicode61',detail=none);
        CREATE TABLE IF NOT EXISTS revisions(
          seq INTEGER PRIMARY KEY, name TEXT NOT NULL, value TEXT NOT NULL, origin TEXT NOT NULL, recorded TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS current_revision ON revisions(name,seq DESC);
        PRAGMA user_version=2;
      `)
      db.exec('CREATE TABLE IF NOT EXISTS threads(id TEXT PRIMARY KEY,work TEXT NOT NULL REFERENCES works(id),seq INTEGER NOT NULL);')
      db.prepare("INSERT OR IGNORE INTO works(id,project,title,created,category) VALUES('inbox','随手记','未归类的想法',?,'note')").run(iso())
      db.prepare("INSERT OR IGNORE INTO meta VALUES('workspace',?)").run(digest(key))
      check(db.prepare("SELECT v FROM meta WHERE k='workspace'").get().v===digest(key),'资料库属于另一工作区，请检查位置并使用对应的数据目录')
    })
    return db
  } catch(e) { db.close(); throw e }
}
export function revision(db){
  return ['events','revisions'].map(t=>db.prepare('SELECT ifnull(max(seq),0) AS n FROM '+t).get().n).join('.')+'.'+
    (db.prepare("SELECT v FROM meta WHERE k='catalog'").get()?.v??'0')+'.'+
    (db.prepare("SELECT v FROM meta WHERE k='continuity'").get()?.v??'0')+'.'+
    (db.prepare("SELECT v FROM meta WHERE k='gallery'").get()?.v??'0')
}
