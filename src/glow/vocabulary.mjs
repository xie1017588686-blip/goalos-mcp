// Deliberately small, auditable vocabulary. Expansion changes retrieval only.
// The original utterance, authorship and evidence never change.
const speedWords=['提速','加速','速度','性能','延迟','耗时','响应时间','更快','变快','吞吐','faster','speed','latency','throughput']
const families=[
  ['否掉','否定','不选','驳回','拒绝','退回','否决','放弃','不采纳','不采用','不满意'],
  ['改名','改名字','称呼','重命名','更名','换名字','换个名字','改个名字','换名','起名','改称呼'],
  ['接手','接班','续作','接续','换人','交班','交接','接着做'],
  ['主控','总控','负责人','项目经理'],
  ['原话','原句','原文','摘录','出处'],
  ['变动','改变方向','改方向','修改方向','改向','转向','换方向','改口'],
  ['版本','更新','升级','发布'],
  ['清理','精简','删掉','整理目录','归档'],
  ['会话','聊天','对话'],
  ['回滚','恢复','还原','退回原版'],
  ['工作台','goalos','glowos','glows','gloss'],
  ['codex','codis'],
  ['一人','单人','一个模型','单模型','单会话'],
  ['性能','资源占用','轻量','cpu','gpu','耗电'],
  speedWords,
  ['仿真','模拟','回放'],
  ['时间线','时间轴','时间顺序'],
  ['界面','前端','ui','视觉'],
  ['编排','转述','提示词','语音','口语'],
]
const numeralDigits='零一二三四五六七八九'
const smallUnits={十:10,百:100,千:1000}
const largeUnits={万:10000,亿:100000000}
const hanNumber='[零〇一二两三四五六七八九十百千万亿]+'
const hanFraction='[零〇一二两三四五六七八九]+'
const numberPattern='(?:[0-9]+(?:,[0-9]{3})*(?:\\.[0-9]+)?(?:\\s*[十百千万亿])?|'+
  hanNumber+'(?:[ \\t]+'+hanNumber+')*(?:[ \\t]*点[ \\t]*'+hanFraction+'(?:[ \\t]+'+hanFraction+')*)?)'
const factorPattern=new RegExp(
  '(?<![a-z0-9.,-])('+numberPattern+')\\s*(?:倍(?!半)|[×x](?![a-z])(?!\\s*[0-9]))'+
  '|(?<![a-z0-9])(?:×|x)\\s*('+numberPattern+')(?![a-z0-9个元台米秒])','giu'
)

function hanInteger(text) {
  if ([...text].every(c=>numeralDigits.includes(c))) return Number([...text].map(c=>numeralDigits.indexOf(c)).join(''))
  let total=0
  let section=0
  let pending=null
  let previousUnit=10000
  let previousLarge=Infinity
  let gap=false
  for (const char of text) {
    const digit=numeralDigits.indexOf(char)
    if (digit===0) {
      if (pending!==null) return null
      gap=true
    } else if (digit>0) {
      if (pending!==null) return null
      pending=digit
    } else if (Object.hasOwn(smallUnits,char)) {
      const unit=smallUnits[char]
      if (unit>=previousUnit || (pending===null && (section || gap))) return null
      section+=(pending??1)*unit
      previousUnit=unit
      pending=null
      gap=false
    } else if (Object.hasOwn(largeUnits,char)) {
      const unit=largeUnits[char]
      const abbreviated=pending!==null && previousUnit>10 && previousUnit<10000 && !gap
      if (unit>=previousLarge || abbreviated) return null
      total+=(section+(pending??0)||1)*unit
      section=0
      pending=null
      previousUnit=10000
      previousLarge=unit
      gap=false
    } else return null
  }
  // An omitted unit in a phrase such as 一百二 is ambiguous in speech.
  if (pending!==null && !gap && (previousUnit===100 || previousUnit===1000 ||
      (previousUnit===10000 && previousLarge!==Infinity))) return null
  return total+section+(pending??0)
}

function factorValue(raw) {
  const normalized=raw.replace(/[\s,]/g,'').replaceAll('〇','零').replaceAll('两','二')
  const arabic=/^(\d+(?:\.\d+)?)([十百千万亿]?)$/.exec(normalized)
  if (arabic) return Number(arabic[1])*(smallUnits[arabic[2]]??largeUnits[arabic[2]]??1)
  const [integer,decimal]=normalized.split('点')
  const value=hanInteger(integer)
  if (value===null) return null
  if (!decimal) return value
  return Number(value+'.'+[...decimal].map(c=>numeralDigits.indexOf(c)).join(''))
}

export function quantitativeQuery(input) {
  const q=input.normalize('NFKC').toLowerCase()
  const values=new Set()
  const mentions=[]
  const meaningful=q.replace(factorPattern,(form,suffix,prefix,start)=>{
    const value=factorValue(suffix||prefix)
    if (!Number.isFinite(value)||value<=0||value>1e12) return form
    const key=String(value)
    values.add(key)
    mentions.push({value:key,start,end:start+form.length})
    return ' '
  }).replace(/\s+/g,' ').trim()
  return {q,meaningful,values:[...values],mentions}
}

export function speedIntent(text) {
  return speedWords.some(word=>text.includes(word))||/快(?=\s|了|些|到|多少|一点|[0-9零〇一二两三四五六七八九十百千万亿×])/u.test(text)||text.trim()==='快'
}

export function quantitativeMatch(text, values, needsSpeed=false) {
  if (!/[倍×]|[0-9０-９]\s*[xXｘＸ]|[xXｘＸ]\s*[0-9０-９零〇一二两三四五六七八九十百千万亿]/u.test(text)) return false
  const {q,mentions}=quantitativeQuery(text)
  const punctuation=/[，,。！？!?；;\n]/u
  const speedTopic=/查询|检索|读取|索引|启动|加载|编译/
  const otherTopic=/显微|镜头|放大|变焦|缩放|赔付|赔偿|保险|利息|价格|金额|赔款|杠杆|面积|尺寸|库存|客流|赔率/
  const useOfResources=/^\s*(?:的)?(?:内存|存储|硬盘|带宽|功耗|电费|电量|面积|体积|金额)/
  const attachedSpeed=/(?:快|提速|加速|速度(?:提升|增长|提高)|效率(?:提升|增长|提高))(?:了|到|至少|约|超过|达)?\s*$/
  const title=q.split(/[。\n]/u,1)[0]
  return mentions.some(mention=>{
    if (!values.has(mention.value)) return false
    if (!needsSpeed) return true
    const left=q.slice(Math.max(0,mention.start-40),mention.start).split(punctuation).at(-1)
    const right=q.slice(mention.end,mention.end+30).split(punctuation,1)[0]
    const clause=left+q.slice(mention.start,mention.end)+right
    // Speed in a separate clause does not qualify an optical or monetary factor.
    if (useOfResources.test(right) && !attachedSpeed.test(left)) return false
    if (speedIntent(clause)||speedTopic.test(clause)) return true
    return !otherTopic.test(clause)&&(speedIntent(title)||speedTopic.test(title))
  })
}

const weak=new Set('接着 今天 昨天 做了 之后 之前 那个 怎么 到底 为什么 什么 为什 一下 还有 明天 看下 看看 是不 的事 要通 这个 应该 需要 方法 方案 做法 一个 实际 怎么 现在 进行 最后 事情 记得 哪些 就是 了不 到底 怎么 工作 项目 本地 任务 用的 吗 经理 还有 这事 说的 的那 通过 的话 会不 要的 的问 问题 程序 软件 重新 这种 讨论 新的 时候 是要 是否 那个 可以'.split(' '))
export function termsFor(query,tokens){
  const {q,meaningful,values}=quantitativeQuery(query)
  const raw=tokens(values.length?meaningful:q,true)
  const parts=raw.filter(s=>!weak.has(s))
  const direct=parts.length?parts:raw
  const wantsSpeed=speedIntent(q)
  const concepts=families.filter(group=>group===speedWords?wantsSpeed:group.some(term=>q.includes(term)))
  const related=new Set(concepts.flatMap(g=>g.flatMap(t=>tokens(t))))
  const mentionsReject=concepts.includes(families[0])
  const why=mentionsReject||/为什么|怎么会|理由|为啥|原因|怎么不|怎么没/.test(query)
  return {q,direct,concepts,why,mentionsReject,factors:values,wantsSpeed,all:[...new Set([...direct,...related])].slice(0,72)}
}
export function rankEntry(row,plan){
  const {q,direct,concepts,why,mentionsReject}=plan
  const header=row.title.toLowerCase()
  const fields=[header,row.reason,row.keep,row.body,row.next].map(x=>x.toLowerCase())
  const text=fields.join(' ')
  const exact=text.includes(q)
  const pairs=direct.filter(t=>text.includes(t))
  const inTitle=pairs.filter(t=>header.includes(t))
  const conceptCount=concepts.filter(g=>g.some(term=>text.includes(term))).length
  const hint=row.kind==='reject'&&mentionsReject
  const numeric=Boolean(row.numericMatch)
  if(!numeric&&!exact&&!pairs.length&&!conceptCount&&!hint&&row.body.length<300&&row.reason.length<240)return 0
  if(!numeric && !exact && !hint && q.length>=8 && pairs.length===1 && !conceptCount && !inTitle.length && !pairs[0].match(/^[a-z\d]{3,}$/)&&row.rank>-3&&!row.reason.toLowerCase().includes(pairs[0]))return 0
  const main=header.includes(q)?34:exact?22:0
  const match=main+pairs.length*2.2+inTitle.length*2.4+conceptCount*3.5+Number(row.kind==='decision'||row.kind==='change')*1.2
  const lift=hint?10:why&&row.kind==='reject'?10:why&&row.reason?3:/原话|当时怎么说/.test(q)&&row.kind==='quote'?6:0
  return match+lift+(numeric?16:0)+(row.state==='current'?1.2:0)+Math.min(2.2,-row.rank)
}
