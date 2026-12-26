const segmenter=new Intl.Segmenter('zh',{granularity:'word'})
const filler=new Set(['嗯这','这个','那个','我们','你看','今天','昨天','明天','之前','以后','然后','再说',
  '先把','一下','东西','事情','就是','这样','那么','怎么','什么','还有','可能','我的','我想',
  'the','and','for','are','was','were','from','with','this','that','what','which','how','when','would','could','should'])
const han=/^\p{Script=Han}/u
const ascii=/^[a-z0-9][a-z0-9_-]*$/
const normalize=value=>value.normalize('NFKC').toLowerCase().trim()

function sample(values,limit){
  const all=[...values]
  if(all.length<=limit)return all
  return Array.from({length:limit},(_,i)=>all[Math.round(i*(all.length-1)/(limit-1))])
}

function collectLessonTerms(clause,words,phrases){
  for(const span of clause.match(/\p{Script=Han}+|[a-z0-9][a-z0-9_-]*/gu)??[]){
    if(!han.test(span)){
      if(span.length>=2&&span.length<=64&&!filler.has(span))words.add(span)
      continue
    }
    const letters=[...span]
    if(letters.length===2&&!filler.has(span))words.add(span)
    for(const {segment,isWordLike} of segmenter.segment(span)){
      if(isWordLike&&[...segment].length>=2&&!filler.has(segment))words.add(segment)
    }
    for(let i=0;i+3<letters.length;i++){
      const part=letters.slice(i,i+4)
      if(!part.some((char,j)=>j<3&&filler.has(char+part[j+1])))phrases.add(part.join(''))
    }
  }
}

const wordChar=/[a-z0-9_-]/

function wordStart(text,word,whole){
  let at=text.indexOf(word)
  if(!whole)return at
  while(at>=0){
    const end=at+word.length
    if((at===0||!wordChar.test(text[at-1]))&&(end===text.length||!wordChar.test(text[end])))return at
    at=text.indexOf(word,at+1)
  }
  return -1
}

function group(text,short){
  const words=new Set(),phrases=new Set()
  collectLessonTerms(text,words,phrases)
  return {words:sample(words,short?20:8).map(word=>[word,ascii.test(word)]),phrases:sample(phrases,short?16:5)}
}

function prepare(value,alternate){
  const short=value.length<=180
  const clauses=short?[value]:sample(new Set(value.split(/[,;!?，。；！？\n]|\.(?=\s|$)/u).map(x=>x.trim()).filter(Boolean)),6)
  return {value,short,alternate,whole:ascii.test(value),groups:clauses.map(clause=>group(clause,short))
    .filter(part=>part.words.length||part.phrases.length)}
}

function overlap(title,search,{words,phrases},{alternate,short}){
  let hits=0,titleHits=0,first=Infinity,last=-1
  for(const [word,whole] of words){
    const at=wordStart(search,word,whole)
    if(at<0)continue
    hits++
    first=Math.min(first,at)
    last=Math.max(last,at)
    if(wordStart(title,word,whole)>=0)titleHits++
  }
  let connected=0
  for(const phrase of phrases)if(search.includes(phrase))connected++
  if(connected>=2||(connected&&(titleHits||words.length<=2))||(short&&hits>=3)||
    (hits>=2&&(titleHits||(last-first>=2&&last-first<=40)))){
    return (alternate?32:48)+6*hits+5*titleHits+4*connected
  }
  return 0
}

export function lessonSearch(query,alternatives=[]){
  const plans=[...new Set([normalize(query),...alternatives.slice(0,4).map(normalize)])]
    .map((value,i)=>prepare(value,i>0)).filter(plan=>plan.groups.length)
  if(!plans.length)return null
  return row=>{
    const title=normalize(row.title)
    let score=0
    for(const plan of plans){
      if(title.length>=2&&wordStart(plan.value,title,ascii.test(title))>=0){
        score=Math.max(score,(plan.alternate?488:512)+Math.min(title.length,60))
      }else if(plan.short&&wordStart(row.search,plan.value,plan.whole)>=0){
        score=Math.max(score,plan.alternate?221:245)
      }else{
        for(const cues of plan.groups)score=Math.max(score,overlap(title,row.search,cues,plan))
      }
    }
    return score
  }
}

function compare(a,b){
  if(a.score!==b.score)return b.score-a.score
  if(a.updated!==b.updated)return a.updated>b.updated?-1:1
  return a.id<b.id?-1:a.id>b.id?1:0
}

// Keep the best ranks plus a bounded batch of pending metadata. Trimming
// cannot change later pages because every discarded item is already outranked.
export function streamPage(rows,score,limit,offset){
  const capacity=limit+offset
  const trimAt=2*Math.max(64,capacity)
  let kept=[]
  for(const row of rows){
    const relevance=score(row)
    if(relevance<=0)continue
    kept.push({id:row.id,updated:row.updated,score:relevance})
    if(kept.length===trimAt)kept=kept.sort(compare).slice(0,capacity)
  }
  return kept.sort(compare).slice(offset,capacity).map(row=>row.id)
}
