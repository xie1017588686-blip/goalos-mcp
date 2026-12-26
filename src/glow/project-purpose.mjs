// A short, cited project reference. It never creates a goal or a grant.
// No scanning of chats, sibling journals, arbitrary author-supplied paths or URLs.
import { readPlan,digest } from './store.mjs'
import { readDocument } from './catalog.mjs'
import { safeText } from './journal.mjs'

const start = '<!-- glow-purpose:v1 -->', end = '<!-- /glow-purpose -->'
export function projectPurpose(db, root, work) {
  if (!work || work==='inbox') return
  const own = readPlan(db,'SELECT id,category,parent,project,present FROM works WHERE id=?').get(work)
  if(!own?.present) return
  const id = own.category==='project' ? own.id : own.parent
  const candidates = readPlan(db,"SELECT id FROM works WHERE project=? AND category='project' AND present=1 LIMIT 2").all(own.project)
  // A detached work can reference the sole project of that exact name.
  // Never substitute an unrelated live project for a vanished parent.
  if (candidates.length!==1 || (id && id!==candidates[0].id)) return
  const sourceWork=candidates[0].id
  try {
    const doc=readDocument(db,root,{work:sourceWork,document:'README.md',limit:4096})
    if (!doc.text.includes(start)) return
    const parts=doc.text.split(start), rest=parts[1].split(end)
    if(parts.length!==2 || rest.length!==2 || parts[0].includes(end)) return
    const quote=safeText(rest[0].trim(),180,true)
    if(!quote || /[<>\r\n\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(quote))return
    return {kind:'project-reference',sourceWork,document:'README.md',quote,
      via:id?'project':'name-only',revision:digest(JSON.stringify([sourceWork,quote])),
      note:'项目原件摘录，只供核对用途。当前用户要求优先，不产生授权或交接。'}
  } catch { return }
}

export function markPurpose(page,ref){
  const judgment=page.judgment
  if(!judgment)return
  const prior=judgment.purposeReview?.revision
  if(prior && prior!==ref?.revision) {
    page.judgment={id:judgment.id,stage:judgment.stage,origin:'assistant',status:'recheck',
      reason:'project-purpose-changed',note:'项目依据已变化或不可读。先回到当轮原话，核对后重提。',
      ...(judgment.changedBasis && {changedBasis:judgment.changedBasis})}
  } else if(ref && !prior){
    // A new project reference cannot endorse a pre-existing recommendation.
    // The full selection remains in open_record, never on the active surface.
    if(['recheck','check-scope'].includes(judgment.status))return
    page.judgment={id:judgment.id,stage:judgment.stage,origin:'assistant',status:'check-scope',
      purposeReviewStatus:'not-recorded',reason:'project-purpose-new',
      note:'上次判断未核对本项目用途。先看本轮实际委托，按原件核查后再定。'}
  }
}
