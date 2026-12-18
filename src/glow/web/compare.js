// Paragraph alignment keeps exact quotations, headings and line numbers.
// Abandon quadratic work before a very large appendix can block the reader.
export function alignParagraphs(left,right){
  const m=left.length,n=right.length
  if(m*n>420000)return null
  const f=x=>x.text.normalize('NFC').trim()
  const a=left.map(f),b=right.map(f)
  const scores=new Uint16Array((m+1)*(n+1))
  for(let i=m-1;i>=0;i--)for(let j=n-1;j>=0;j--){
    const k=i*(n+1)+j
    scores[k]=a[i]===b[j]?scores[k+n+2]+1:Math.max(scores[k+n+1],scores[k+1])
  }
  let i=0,j=0,leftChanges=[],rightChanges=[]
  const rows=[]
  function flush(){
    for(let k=0;k<Math.max(leftChanges.length,rightChanges.length);k++){
      const was=leftChanges[k],now=rightChanges[k]
      rows.push({was,now,change:was&&now?'edit':was?'remove':'add'})
    }
    leftChanges=[];rightChanges=[]
  }
  while(i<m||j<n){
    const k=i*(n+1)+j
    if(i<m&&j<n&&a[i]===b[j]){
      flush()
      rows.push({was:left[i++],now:right[j++],change:null})
    }else if(i<m&&(j===n||scores[k+n+1]>=scores[k+1]))leftChanges.push(left[i++])
    else rightChanges.push(right[j++])
  }
  flush()
  return rows
}
export function changedText(a,b){
  const x=Array.from(a),y=Array.from(b)
  let end=0,start=0
  while(start<x.length&&start<y.length&&x[start]===y[start])start++
  while(end<Math.min(x.length,y.length)-start&&x[x.length-1-end]===y[y.length-1-end])end++
  const parts=t=>[t.slice(0,start).join(''),t.slice(start,t.length-end).join(''),t.slice(t.length-end).join('')]
  return [parts(x),parts(y)]
}
