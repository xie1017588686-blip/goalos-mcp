// A static, seeded landscape. The brass dial above it is ordinary DOM, one
// keyboard button per recorded change. No timers, WebGL context or animation loop.
export function terrain(canvas, count, dark, compact=false, position=0){
  const ratio=Math.min(devicePixelRatio||1,1.65)
  const w=canvas.clientWidth,h=canvas.clientHeight
  if(!w||!h)return
  canvas.width=Math.round(w*ratio);canvas.height=Math.round(h*ratio)
  const c=canvas.getContext('2d',{alpha:false})
  c.scale(ratio,ratio)
  let s=63118
  const rnd=()=>((s=Math.imul(s,1664525)+1013904223>>>0)/4294967296)
  const TAU=Math.PI*2,cx=w*(compact?.5:.735), cy=h*.574, rad=Math.min(h*.41,w*(compact?.363:.218))
  const horizon=h*.79
  const gradient=(a,colors)=>{colors.forEach(([n,x])=>a.addColorStop(n,x));return a}
  const vertical=(top,bottom,...colors)=>gradient(c.createLinearGradient(0,top,0,bottom),colors.map((col,i)=>[i/(colors.length-1),col]))
  const light=(x,y,r,...colors)=>gradient(c.createRadialGradient(x,y,0,x,y,r),colors.map((col,i)=>[i/(colors.length-1),col]))
  const path=(arr,fill,stroke,width=1)=>{
    c.beginPath()
    for(let i=0;i<arr.length;i++)c.lineTo(arr[i][0],arr[i][1])
    if(fill){c.fillStyle=fill;c.fill()}
    if(stroke){c.strokeStyle=stroke;c.lineWidth=width;c.stroke()}
  }
  function ring(x,y,r,fill,stroke,line=1,start=0,end=TAU){
    c.beginPath();c.arc(x,y,r,start,end)
    if(fill){c.fillStyle=fill;c.fill()}if(stroke){c.strokeStyle=stroke;c.lineWidth=line;c.stroke()}
  }
  c.fillStyle=vertical(0,horizon,...(dark?['#081f27','#183f49','#395f63','#a98a6c']:['#386a6a','#71a5a0','#e0c598','#f7ce85']))
  c.fillRect(0,0,w,h)
  c.fillStyle=light(cx,cy,rad*1.85,...(dark?['#eeb87975','#e5a85314','#deb17100']:['#ffd180e8','#ffd7a15d','#ffeaba00']));c.fillRect(0,0,w,h)
  for(let i=0;i<Math.min(740,Math.floor(w*.55)+count*3);i++){
    let x=w*rnd(),y=rnd()*horizon,r=rnd()
    c.globalAlpha=.12+rnd()*.57
    ring(x,y,r**5*1.03+.25,'#ffebba')
    if(r>.977){
      path([[x-3,y],[x+3,y]],null,'#ffdd9f',.75)
      path([[x,y-4],[x,y+4]],null,'#ffe7c4',.85)
    }
  }
  c.globalAlpha=1
  // Several generations of ridges, one flat pigment and a contour edge per layer.
  function ridge(from,to,variation){
    if(to[0]-from[0]<1.7)return [from]
    const mid=[(from[0]+to[0])/2,(from[1]+to[1])/2+(rnd()-.5)*variation]
    return [...ridge(from,mid,variation*.59),...ridge(mid,to,variation*.59)]
  }
  function pine(x,y,height,color){
    const sway=(rnd()-.5)*height*.09
    const needles=[[x+sway,y-height]],k=7+Math.round(height/18)
    for(const side of [1,-1]){
      for(let j=0;j<k;j++){
        let t=(side===1?j:k-1-j)/k+.08
        let b=y-height*(1-t),a=x+sway*(1-t)
        needles.push([a+side*t*height*(.13+.1*rnd()),b],[a+side*height*t*.05,b-height*.026])
      }
      if(side===1)needles.push([x,y])
    }
    path(needles,color)
  }
  // A burnished disk, set partly behind the distant peaks.
  const sunR=rad*.35
  c.fillStyle=light(cx,cy,sunR*1.55,'#ffdda14f','#ffd58232','#e0b86b00')
  c.fillRect(cx-2*sunR,cy-2*sunR,sunR*4,sunR*4)
  ring(cx,cy,sunR,vertical(cy-sunR,cy+sunR,dark?'#ffefd2':'#ffecac','#f4c374','#e4944c'))
  c.save();c.clip()
  for(let y=cy-sunR;y<cy+sunR;y+=2.17){
    const offset=rnd()*.13*sunR
    path([[cx-sunR+offset,y],[cx+sunR,y]],null,'#804a231a',rnd()*.82)
  }
  c.restore()
  for(const scale of [.382,.462,.86,1,1.025,1.104]){
    ring(cx,cy,rad*scale,null,scale===1?'#f3d89bcd':'#edd39b78',scale===1?.95:.65)
  }
  for(let i=0;i<=144;i++){
    const a=(i/144*226-203)*Math.PI/180, x=Math.cos(a)*rad,y=Math.sin(a)*rad
    const t=i%12===0?.925:i%3===0?.956:.983
    path([[cx+x*t,cy+y*t],[cx+x,cy+y]],null,'#f8db9ac9',i%12===0?1.2:.6)
    if(i%12===0)ring(cx+1.063*x,cy+1.063*y,1.6,'#f4d79f')
  }
  // Wind-bent streaks across the sky.
  for(let j=0;j<24;j++){
    const x=rnd()*w,y=cy+(rnd()-.6)*rad,len=rnd()*rad*1.1
    path([[x,y],[x+len*.62,y-1-rnd()*2],[x+len,y],[x+len*.54,y+.8]],'#ffd7a121')
  }
  const scales=[.60,.69,.72,.77,.81,.90]
  const tones=dark?['#657477','#466068','#344f54','#203f43','#153437','#092b2c']:['#bf9361','#a57e52','#647863','#446960','#24504a','#133d35']
  for(let k=0;k<6;k++){
    let edge=[]
    const n=24
    for(let i=0;i<=n;i++){
      const x=w*i/n,dist=Math.min(Math.abs(x-cx)/(rad*1.7),1)
      const base=Math.min(.782,scales[k])-(.13+k*.035)*dist
      const y=h*(base+(.2-.95*rnd())*(.067+.11*dist))+h*.041
      edge.push([x,y])
    }
    if(k===5)edge=edge.map(([x,y])=>[x,y+Math.max(0,rad*.81-Math.abs(x-cx))*.65])
    const line=edge.slice(1).flatMap((v,i)=>ridge(edge[i],v,h*(.07-k*.007)))
    line.push(edge.at(-1))
    const pigment=tones[k]
    path([[0,h],...line,[w,h]],vertical(h*.43,horizon+8,pigment,k<4?(dark?'#928879':'#dcbd8e'):pigment))
    path(line,null,'#f9d09250',.8)
    // Fine etched hatching on the lit side of the ridge.
    for(let n=0;n<line.length-2;n+=2){
      const [x,y]=line[n],slope=(line[n+2][1]-y)*Math.sign(cx-x)
      if(slope>=0&&rnd()>.14){
        let length=h*(.035+.09*rnd())
        path([[x,y],[x+length*.24,y+length*.35],[x+length*.4,y+length]],null,'#f1cb8a28',.53)
      }
    }
    if(k>=2)for(const [x,y] of line){
      if(y<horizon&&rnd()>.25)pine(x,y+1,2+rnd()**2*(k-1)*3.1,pigment)
    }
  }
  // Foil on water.
  c.fillStyle=vertical(horizon,h,...(dark?['#547173','#163d42','#0b2d30']:['#82a696','#396f65','#1e5146']));c.fillRect(0,horizon,w,h-horizon)
  for(let i=0;i<1600;i++){
    const t=rnd(),y=horizon+(h-horizon)*t,x=rnd()*w
    const gold=Math.abs(x-cx)<sunR*(rnd()+t*.45)
    c.globalAlpha=.15+rnd()*.45
    path([[x,y],[x+rnd()*(t+.1)*rad*.2,y]],null,gold?'#ffe3a1':rnd()>.5?'#d3d8ac72':'#103c4370',.35+t*.8)
  }
  c.globalAlpha=1
  for(let j=0;j<2;j++){
    const sign=j?1:-1, edge=j?w:0,mid=cx+sign*rad*(j?.57:.46)
    for(let i=0;i<3;i++){
      const z=dark?['#16363a','#112d2d','#092023']:['#22483b','#193e34','#0d3029']
      const a=mid+(edge-mid)*i*.18
      const end=h*(.794+i*.105)
      const pts=[[a,end],[a+(edge-a)*.18,end-2],[a+(edge-a)*.35,end-h*.029],[edge,end-h*(.18+.013*i)]]
      const line=pts.slice(1).flatMap((v,n)=>j?ridge(pts[n],v,9):ridge(v,pts[n],9).reverse())
      path([...line,[edge,h],[edge,end+4],[a,end+1]],z[i])
      for(const [x,y] of line){
        if(rnd()>.5)pine(x,y+2,(.04+Math.abs(x-a)/Math.abs(edge-a))*(h*.23*rnd()**3+h*.03),z[i])
      }
    }
  }
  // A lit beacon on the edge of the promontory. Physical reflections are
  // painted once, with no frame loop when the reader leaves the page open.
  function beacon(x,y,scale){
    c.save();c.translate(x,y);c.scale(scale,scale)
    const rock=dark?'#092123':'#17382f'
    const beam=gradient(c.createLinearGradient(-178,-66,1,-80),[[0,'#ffe3ac00'],[.7,'#ffecb018'],[1,'#fff3c878']])
    if(dark)path([[-177,-54],[-176,-75],[-5,-86],[2,-81]],beam)
    path([[-72,2],[-62,-4],[-45,-5],[-34,-10],[-24,-9],[-13,-17],[7,-15],[22,-11],[41,-14],[72,-5],[94,7],[-29,5]],rock)
    path([[-15,-14],[-8,-71],[7,-71],[14,-13]],dark?'#8a8172':'#a67753')
    path([[-15,-14],[-8,-71],[-2,-71],[-4,-15]],dark?'#c7b790':'#f6dbad')
    path([[-10,-56],[8,-56],[9,-44],[-11,-44]],'#884835')
    path([[-9,-56],[-2,-56],[-3,-44],[-11,-44]],'#c16b48')
    path([[-16,-72],[14,-72],[8,-67],[-9,-67]],rock)
    for(let p=-13;p<16;p+=5)path([[p,-77],[p,-72]],null,rock,.85)
    path([[-15,-77],[15,-77]],null,rock,1.1)
    path([[-8,-72],[-8,-89],[8,-89],[8,-72]],'#192e29')
    path([[-6,-76],[-6,-87],[5,-87],[5,-76]],'#fff4b5')
    for(const p of [-2,3])path([[p,-87],[p,-75]],null,'#55472a',.85)
    path([[-12,-89],[0,-98],[12,-89]],'#823f2c')
    path([[-12,-89],[0,-98],[-1,-89]],'#df8661')
    path([[0,-94],[0,-107]],null,rock,1.15)
    ring(0,-108,1.5,'#ffd98c')
    path([[-4,-15],[-4,-25],[1,-25],[1,-15]],rock)
    for(const y0 of [-63,-39,-31])path([[-3,y0],[-3,y0+4]],null,'#203836',1.7)
    for(const x0 of [19,37]){
      path([[x0,-11],[x0,-23],[x0+7,-29],[x0+15,-23],[x0+15,-7]],'#30433c')
      path([[x0-2,-22],[x0+7,-31],[x0+20,-31],[x0+27,-21],[x0+14,-22],[x0+7,-28]],'#9d5940')
      for(const offset of [4,10])path([[x0+offset,-20],[x0+offset,-16]],null,'#fada93',2.5)
    }
    c.fillStyle=light(0,-82,27,'#fff6aa85','#ffd36940','#ffb95500');c.fillRect(-28,-109,56,55)
    for(let j=0;j<18;j++){
      let x0=(rnd()-.52)*14
      path([[x0-4,6+1.55*j],[x0+5*rnd()+4,6+1.55*j]],null,j%3?'#eac47d69':'#fff4a6bf',rnd()+.25)
    }
    c.restore()
  }
  beacon(cx+rad*.88,horizon+h*.02,rad/244)
  for(let i=0;i<6;i++){
    const x=cx+(i*.062-.59)*rad,y=cy-rad*(.03+.18*Math.sin(i*.5)+rnd()*.065)
    const n=.42+(.89-rnd())*.5
    path([[x-9*n,y-2*n],[x-3*n,y-2*n],[x,y+1*n],[x+4*n,y-3*n],[x+8*n,y-3*n],[x,y+3*n]],'#163934')
  }
  const shade=gradient(c.createLinearGradient(0,0,w,0),[[0,'#092824'],[.26,'#0d302ced'],[.43,'#0e302cbd'],[.61,'#122f2809'],[1,'#17302800']])
  if(!compact){c.fillStyle=shade;c.fillRect(0,0,w,h)}
  c.fillStyle=gradient(c.createLinearGradient(0,h*.84,0,h),[[0,'#102d2b00'],[1,'#0e2a28a1']]);c.fillRect(0,0,w,h)
  const boatX=cx+rad*(.18-position*.72),boatY=horizon+(h-horizon)*.48
  c.save();c.translate(boatX,boatY);c.scale(rad/166,rad/166)
  for(let j=0;j<19;j++){
    const x=rnd()*62-32,y=rnd()*12-4
    path([[x,y],[x+5+rnd()*13,y]],null,'#dfbc844f',.68)
  }
  // Four folded planes; the boat moves only as a different story is chosen.
  path([[-24,-14],[-7,1],[13,1],[27,-13],[-8,-5]],'#dc995b')
  path([[-18,-9],[-2,-22],[-2,-6]],'#fff1be')
  path([[-2,-22],[14,-8],[-2,-4]],'#d79a4c')
  path([[-24,-14],[-8,0],[12,0]],'#f1c678')
  path([[-9,0],[27,-13],[13,0]],'#fce8ae')
  for(let j=0;j<8;j++)path([[-12+rnd()*8,j*1.35+2],[10-rnd()*9,j*1.35+2]],null,j<3?'#edba774d':'#e4b4652e',.8)
  c.restore()
  return {cx,cy,rad}
}
