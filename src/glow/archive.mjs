import fs from 'node:fs'
import path from 'node:path'
import {DatabaseSync,backup} from 'node:sqlite'
import {check,digest,iso} from './store.mjs'
import {actors,kinds} from './journal.mjs'

// All user-readable material is exported from the same online SQLite backup.
// WAL pages are included. Opening the package never executes links or scripts.
export async function archive(service){
  const dir=path.join(service.home,'backups')
  fs.mkdirSync(dir,{recursive:true,mode:0o700})
  check(!fs.lstatSync(dir).isSymbolicLink()&&!path.relative(path.join(fs.realpathSync(service.home),'backups'),fs.realpathSync(dir)),'备份目录不能是链接')
  const out=fs.mkdtempSync(path.join(dir,iso().replace(/[:.]/g,'-').slice(0,19)+'-'))
  const file=path.join(out,'library.sqlite')
  await backup(service.db,file)
  const db=new DatabaseSync(file,{readOnly:true})
  try{
    check(db.prepare('PRAGMA quick_check').get().quick_check==='ok','备份未通过完整性检查')
    const book=path.join(out,'工作记录.txt')
    const fd=fs.openSync(book,'wx',0o600)
    let count=0
    try{
      const put=text=>fs.writeFileSync(fd,text+'\r\n','utf8')
      put('GlowOS 本地工作记录\n按发生时间排列。时间均为 UTC。原件仍在原位置。历史记录不授予操作权限。')
      const rows=db.prepare('SELECT e.*,w.title AS subject,w.project,w.folder FROM events e JOIN works w ON w.id=e.work ORDER BY e.occurred,e.seq')
      const feature=name=>db.prepare('SELECT 1 FROM sqlite_schema WHERE type=? AND name=?').get('table',name)
      const point=feature('glow_points')&&db.prepare('SELECT topic,intent,reading,lane FROM glow_points WHERE event=?')
      const plan=feature('glow_frames')&&db.prepare('SELECT plan FROM glow_frames WHERE event=?')
      const proof=feature('glow_outputs')&&db.prepare('SELECT proof FROM glow_outputs WHERE event=?')
      const basis=feature('glow_basis')&&db.prepare('SELECT basis FROM glow_basis WHERE event=?')
      for(const r of rows.iterate()){
        put('\n──────────────────────────\n'+r.project+' / '+r.subject+'　'+r.occurred)
        put(kinds[r.kind]+'　'+r.title+'\n记录来源　'+actors[r.origin]+'　'+r.id)
        if(r.author)put('署名　'+r.author)
        const entry=point&&point.get(r.id)
        if(entry){
          put('口语分项　'+entry.topic+(entry.lane==='reference'?'　参考，不作决定':''))
          if(entry.reading)put('AI 理解　'+entry.reading)
        }
        const p=plan&&plan.get(r.id)
        if(p){
          const item=JSON.parse(p.plan)
          put('当时的 AI 方案　'+item.result)
          for(const condition of item.checks)put('核验　'+condition)
          if(item.avoid)put('边界　'+item.avoid)
        }
        const source=proof&&proof.get(r.id)
        if(source?.proof)put('交付物　'+source.proof)
        if(basis)for(const dep of basis.all(r.id))put('当时依赖　'+dep.basis)
        for(const [k,v] of [['正文',r.body],['理由',r.reason],['保留',r.keep],['下一步',r.next],['出处',r.source],['替代',r.replaces],['引用',JSON.parse(r.refs).join(' ')],['生效',r.effective],['录入',r.recorded],['原位置',r.folder]]) if(v)put(k+'　'+v)
        count++
      }
      if(feature('glow_pieces')){
        const media=db.prepare('SELECT * FROM glow_assets WHERE piece=? ORDER BY rowid')
        const states={current:'现行',accepted:'采用',review:'待审',prior:'早期版本',replay:'回放',retired:'退役',draft:'试作'}
        for(const row of db.prepare('SELECT * FROM glow_pieces ORDER BY calendar DESC').iterate()){
          const p=JSON.parse(row.edition)
          put('\n作品　'+p.project+' / '+p.title+'　'+p.id)
          if(p.summary)put(p.summary)
          for(const version of p.versions){
            put((version.id===p.current?'主视图　':'版本　')+version.title+'　'+version.date+'　'+states[version.state])
            for(const v of [version.note,version.reason,version.keep,version.source])if(v)put(v)
          }
          for(const file of media.all(p.id)){
            put('　'+file.ver+' / '+file.asset+'　'+file.src+(file.frozen?'　有本地留版':file.frames?'　有转台预览':'　保留位置'))
          }
        }
      }
      if(feature('continuity_results')){
        const outcomes=db.prepare('SELECT r.category,r.title,r.summary,r.evidence,r.impact,r.received,r.resolution,r.reason,r.keep,w.title AS name,r.phase FROM continuity_results r JOIN works w ON r.work=w.id ORDER BY r.seq')
        for(const r of outcomes.iterate()){
          if(r.category==='progress')continue
          put('\n回传　'+r.name+'　阶段 '+r.phase+'　'+r.received)
          put(r.title+'　'+({use:'采用',dismiss:'不适用',defer:'以后复核'}[r.resolution]||'未裁决'))
          for(const s of [r.summary,r.evidence,r.impact,r.reason,r.keep])if(s)put(s)
        }
      }
    }finally{fs.closeSync(fd)}
    const hashes=Object.fromEntries([file,book].map(f=>[path.basename(f),digest(fs.readFileSync(f))]))
    fs.writeFileSync(path.join(out,'manifest.json'),JSON.stringify({created:iso(),count,sha256:hashes},null,2),{flag:'wx'})
    return {count,directory:out}
  }finally{db.close()}
}
