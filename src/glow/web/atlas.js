const NS = 'http://www.w3.org/2000/svg'
const W = 1120
const H = 732
const BOARD = [
  [240, 389], [488, 211], [777, 425], [936, 235], [485, 595], [987, 550],
  [146, 181], [665, 594], [703, 140], [329, 140], [305, 628], [585, 456], [796, 642]
]
const SHAPES = ['library', 'observatory', 'lodge', 'tower', 'greenhouse', 'mill']
const RIVER = 'M1148 327C1051 324 1001 322 927 354S786 337 715 306S583 267 545 316S494 399 438 430S326 438 277 478S211 522 149 509S20 499 -32 563'
const ROADS = [
  'M76 168Q116 142 146 181T240 389Q305 424 346 409T468 350Q485 316 488 211Q508 161 571 175T703 140Q807 151 867 196T936 235',
  'M183 670Q244 649 305 628T485 595Q576 614 665 594T777 425Q822 407 874 433T987 550Q1062 580 1124 574',
  'M389 43Q363 93 329 140T488 211',
  'M585 456Q627 413 680 420T777 425',
  'M665 594Q709 633 796 642T987 550',
  'M468 350Q471 367 480 383L512 415Q567 464 518 519Q489 553 485 595'
]
const ICON = {
  search:'<circle cx="10.5" cy="10.5" r="5.5"/><path d="m15 15 4 4"/>',
  minus:'<path d="M5 12h14"/>',
  plus:'<path d="M5 12h14M12 5v14"/>',
  reset:'<rect x="5" y="5" width="14" height="14" rx="2"/><path d="M5 10h2m10 0h2M5 14h2m10 0h2m-9-9v2m0 10v2m4-14v2m0 10v2"/>',
  right:'<path d="M4.5 12h14m-5-5 5 5-5 5"/>',
  left:'<path d="M19.5 12h-14m5-5-5 5 5 5"/>',
  star:'<path d="M12 2c.3 6.1 3.9 9.7 10 10-6.1.3-9.7 3.9-10 10-.3-6.1-3.9-9.7-10-10 6.1-.3 9.7-3.9 10-10Z"/>',
  window:'<path d="M6 20V8a6 6 0 1 1 12 0v12zM6 13h12m-6-9v16"/>',
  locate:'<circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2" fill="currentColor" stroke="none"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3"/>',
  north:'<path fill="currentColor" stroke="none" d="m12 3.5 6.7 16.2-6.7-4.1-6.7 4.1z"/><path stroke="#e8dcc7" d="m12 5 .1 10.2"/>'
}
let serial = 0

function element(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function svgElement(name, attributes = {}, content) {
  const node = document.createElementNS(NS, name)
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value)
  if (content) node.textContent = content
  return node
}

function icon(name) {
  const svg = svgElement('svg', {viewBox:'0 0 24 24', fill:'none', stroke:'currentColor', 'stroke-width':'1.55', 'stroke-linecap':'round', 'stroke-linejoin':'round', 'aria-hidden':'true'})
  svg.innerHTML = ICON[name]
  return svg
}

function iconButton(name, label, action) {
  const button = element('button', 'atlas-icon')
  button.type = 'button'
  button.title = label
  button.setAttribute('aria-label', label)
  button.append(icon(name))
  button.addEventListener('click', action)
  return button
}

function random(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296
  }
}

function loop(points) {
  const last = points.at(-1)
  const first = points[0]
  const middle = (a,b) => [(a[0]+b[0])/2,(a[1]+b[1])/2].map(x=>x.toFixed(1)).join(',')
  return 'M'+middle(last,first)+points.map((p,i)=>'Q'+p.map(x=>x.toFixed(1)).join(',')+' '+middle(p,points[(i+1)%points.length])).join('')+'Z'
}

function contour(cx, cy, rx, ry, wobble, shift) {
  const points = Array.from({length:32}, (_,i) => {
    const t = i/32 * 2 * Math.PI
    const radius = 1+0.11*Math.cos(3*t+shift)+0.08*Math.sin(5*t+shift)+0.045*Math.sin(8*t)
    return [cx + Math.cos(t)*rx*(radius+wobble), cy + Math.sin(t)*ry*(radius+wobble)]
  })
  return loop(points)
}

function hill(cx,cy,rx,ry,palette,shift) {
  const bands = palette.map((color,i)=>'<path d="'+contour(cx+i*2.8,cy-i*2.4,rx,ry,-i*.094,shift)+'" fill="'+color+'"/>').join('')
  const rings = Array.from({length:16},(_,i)=>'<path d="'+contour(cx+i*1.1,cy-i*.96,rx,ry,-i*.052,shift)+'"/>').join('')
  return bands+'<g fill="none" stroke="#708268" stroke-width=".8" opacity=".44">'+rings+'</g>'
}

function forest(prefix) {
  const patches = [
    [111,104,103,50,40], [334,277,104,58,53], [693,62,156,52,55], [1063,127,99,128,73],
    [1012,681,128,49,54], [143,654,105,40,42], [440,708,119,45,35], [850,674,73,93,40],
    [623,237,68,31,15], [921,448,53,31,16], [646,509,52,32,24], [93,382,72,35,18]
  ]
  const treePoints = []
  patches.forEach(([x,y,rx,ry,n],i)=>{
    const rand = random(5539+i*17)
    for(let j=0;j<n;j++){
      const angle=rand()*Math.PI*2, rad=Math.sqrt(rand())
      const px=x+Math.cos(angle)*rx*rad, py=y+Math.sin(angle)*ry*rad
      const size=0.48+rand()*.65
      if(BOARD.some(([mx,my])=>Math.abs(px-mx)<59 && Math.abs(py-my)<(py>my?39:70))) continue
      treePoints.push({px,py,size,shade:rand()})
    }
  })
  return treePoints.sort((a,b)=>a.py-b.py).map(({px,py,size,shade})=>'<use href="#'+prefix+'pine" x="'+px.toFixed(1)+'" y="'+py.toFixed(1)+'" width="'+(17*size).toFixed(1)+'" height="'+(24*size).toFixed(1)+'" opacity="'+(.52+shade*.46).toFixed(2)+'"/>').join('')
}

function terrain(prefix) {
  const banks = [
    [156,123,237,160,['#c8c7a0','#bcc09a','#acb490','#a1ac84','#98a47e','#909e76'],1.2],
    [998,52,253,209,['#c5c7a3','#b9bf9a','#acb991','#a0b18a','#91a782','#869f7b'],3.2],
    [355,291,157,102,['#d4cfac','#c9c5a0','#c0be95','#b5b98f','#adb187','#a5ad81'],2.7],
    [1,461,168,130,['#d8ccaa','#cfc5a0','#c3bf95','#bab78b','#b2b287','#a7ac81'],1.9],
    [902,649,272,137,['#d3c9a5','#c5c4a0','#b8bd97','#aeb791','#a4b188','#95a782'],4],
    [296,720,343,109,['#dbceaa','#d2c49e','#c6bd96','#bcb991','#b0b387','#a6ad81'],2.3],
    [677,433,125,103,['#dccea8','#d3c8a2','#cac29d','#c2bd94','#bab98d','#b1b486'],.3]
  ]
  const garden = [[267,340],[523,248],[808,476],[954,275],[445,567],[999,520]].map(([x,y],i)=>{
    const w=31 + i%3*4
    const lines=Array.from({length:5},(_,n)=>
      '<path d="M'+(n*5-w)+' '+(-10+n)+'q16 -8 34 -1t21 7" fill="none" stroke="'+(n%2?'#879272':'#a89a5c')+'" stroke-width="1.3"/>').join('')
    return '<g transform="translate('+x+' '+y+') rotate('+(-21+i*6)+')" opacity=".67">'+lines+'</g>'
  }).join('')
  const springs=[
    'M163 137q44 41 56 80t11 83q17 47 47 51t32 103',
    'M1082 53q-67 55-55 110t-25 67q-26 22-21 85',
    'M420 731q18-75 19-126t49-88q28-34 21-58'
  ].map(d=>'<path d="'+d+'" fill="none" stroke="#799889" stroke-width="1.7" opacity=".6"/>').join('')
  const wavelets = random(183)
  let marks = ''
  for (let i=0;i<150;i++) {
    const x=Math.round(wavelets()*W), y=Math.round(wavelets()*H)
    marks+='<path d="M'+x+' '+y+'q'+(5+i%5)+' -4 '+(10+i%8)+' 0"/>'
  }
  return mapInks('<defs>'+
    '<linearGradient id="'+prefix+'land" x2=".82" y2="1"><stop stop-color="#dfd6b1"/><stop offset=".49" stop-color="#dfd0a8"/><stop offset="1" stop-color="#d3bf95"/></linearGradient>'+
    '<linearGradient id="'+prefix+'water" x1=".95" y1="0" x2=".1" y2="1"><stop stop-color="#84a9a1"/><stop offset=".5" stop-color="#6c9892"/><stop offset="1" stop-color="#87aaa3"/></linearGradient>'+
    '<radialGradient id="'+prefix+'vignette" r=".71"><stop offset=".54" stop-color="#1b3d39" stop-opacity="0"/><stop offset="1" stop-color="#0c261e" stop-opacity=".49"/></radialGradient>'+
    '<radialGradient id="'+prefix+'shine"><stop stop-color="#f8cd7e" stop-opacity=".50"/><stop offset="1" stop-color="#f2ad55" stop-opacity="0"/></radialGradient>'+
    '<filter id="'+prefix+'grain" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency=".57" numOctaves="2" stitchTiles="stitch"/></filter>'+
    '<mask id="'+prefix+'river" maskUnits="userSpaceOnUse" x="0" y="0" width="'+W+'" height="'+H+'"><path d="'+RIVER+'" stroke="#fff" stroke-width="43" fill="none"/></mask>'+
    '<symbol id="'+prefix+'pine" viewBox="-8 -22 17 24"><ellipse cx="2" cy="0" rx="6" ry="1.8" fill="#5c775e" opacity=".26"/><path d="M1-17v17" stroke="#78694e" stroke-width="1.1"/><path d="M0-22 5-13l-1 .2 4 6-2-.2 2.4 4.6-8.4 1.2L-7-5l2.1-4.6-1.4.2 3.7-5.7-1 .6z" fill="#657e62"/><path d="M0-22v21L-7-5l2.1-4.6-1.4.2 3.7-5.7-1 .6z" fill="#8b9a68"/><path d="m-3.7-8 3.7 1 5-1.2m-8.6-4.2L0-12l4-1" fill="none" stroke="#a4a97d" stroke-width=".58"/></symbol>'+
    '</defs><rect x="0" y="0" width="'+W+'" height="'+H+'" fill="url(#'+prefix+'land)"/>'+
    banks.map(h=>hill(...h)).join('')+springs+garden+
    '<g fill="none" stroke-linecap="round"><path d="'+RIVER+'" stroke="#e3d9af" stroke-width="64"/>'+
    '<path d="'+RIVER+'" stroke="#6f8e7e" stroke-width="53" opacity=".61"/>'+
    '<path d="'+RIVER+'" stroke="url(#'+prefix+'water)" stroke-width="49"/>'+
    '<path d="'+RIVER+'" stroke="#a6bcb1" stroke-width="41" opacity=".40"/>'+
    '<path d="'+RIVER+'" stroke="#477d79" stroke-width="28" opacity=".15" transform="translate(0 5)"/>'+
    '<path d="'+RIVER+'" stroke="#cee0bc" stroke-width="1.1" opacity=".62" transform="translate(0 -12)"/>'+
    '<path d="'+RIVER+'" stroke="#c6d8ad" stroke-width=".85" opacity=".52" transform="translate(0 12)"/>'+
    '<g mask="url(#'+prefix+'river)" stroke="#c6d8b7" stroke-width=".9" opacity=".7">'+marks+'</g></g>'+
    '<g fill="none" stroke-linecap="round">'+ROADS.map(d=>'<path stroke="#a79871" stroke-width="1.4" d="'+d+'"/><path stroke="#e8dab4" stroke-width="7" opacity=".84" d="'+d+'"/><path stroke="#a58d62" stroke-width=".8" stroke-dasharray="2 5" opacity=".78" d="'+d+'"/>').join('')+'</g>'+
    '<g transform="translate(494 398) rotate(-34)"><rect x="-9" y="-31" width="18" height="62" rx="2" fill="#a99a76" stroke="#7d775e"/><path stroke="#746d54" fill="none" stroke-width="2" d="M-7-31v62m14-62v62"/><path d="M-6-25H6m-12 7H6m-12 7H6m-12 7H6m-12 7H6m-12 7H6m-12 7H6m-12 7H6" stroke="#d3c69e" stroke-width="1.2"/></g>'+
    forest(prefix)+'<rect x="0" y="0" width="'+W+'" height="'+H+'" filter="url(#'+prefix+'grain)" opacity=".037" pointer-events="none"/>'+
    '<rect class="atlas-vignette" x="0" y="0" width="'+W+'" height="'+H+'" fill="url(#'+prefix+'vignette)"/>')
}

const STRUCTURES = {
  library: '<path d="M-35-28 0-48l38 18L4-10z" fill="#dac29a"/><path d="M-35-28 4-10v22l-39-18z" fill="#c59c72"/><path d="M4-10 38-30v22L4 12z" fill="#9a775a"/><path d="M-40-31-15-58 19-72 42-34 5-11z" fill="#506a58"/><path d="m-40-31 25-27 20 47z" fill="#70816b"/><path d="m-15-58 34-14 23 38L5-11z" fill="#4c6554"/><path d="m-14-56 34-14m-27 23 34-14m-29 24 34-15m-30 25 34-15" stroke="#a2ad84" stroke-width="1" opacity=".75"/><path d="M-26-4v-13m11 19v-13m11 18V-6M13 7V-6m12 7v-13" stroke="#e4cda5" stroke-width="3.3"/><path d="m-23-7 5 2v-7l-5-2zm11 6 5 2v-7l-5-2z" fill="#536c5e"/><path d="m24-20 8-5 9 4-8 5z" fill="#ae9e77"/><path d="M24-20v9l9 5v-10zm9 4 8-5v9l-8 5z" fill="#8d8e6d"/><path d="m18 9 7 4 16-9-5-3z" fill="#c9b993"/>',
  observatory:'<path d="M-29-28l26-16 35 12L5-16z" fill="#cbb99b"/><path d="M-29-28v24L5 10v-26z" fill="#b7956f"/><path d="M5-16l27-16v25L5 10z" fill="#92795a"/><ellipse cx="2" cy="-30" rx="28" ry="11" fill="#9c785a"/><path d="M-24-31c1-14 9-29 26-29 17 0 26 14 28 29-17 11-38 12-54 0Z" fill="#9eab85"/><path d="M2-60c9 4 17 14 20 33L3-24c-3-17-4-25-1-36Z" fill="#708e7d"/><path d="M3-58 16-65l12 2-15 9z" fill="#c5b18a"/><path d="M13-54l15-9 1 6-13 9z" fill="#6a816c"/><path d="M-21-23v12m10-8v11m9-6v12M15-17v12m9-18v11" stroke="#a58563" stroke-width="1.2"/><path d="M-15-15l8 3V2l-8-4z" fill="#526c60"/><path d="m-24-1 9 4 11 5-8 4-17-9z" fill="#bda985"/>',
  lodge:'<path d="M-32-24 5-9v19l-37-15z" fill="#c89d71"/><path d="M5-9 34-27v21L5 10z" fill="#987355"/><path d="M-38-24-15-54 16-64 39-30 6-8z" fill="#b66c48"/><path d="M-38-24-15-54 6-8z" fill="#d09b73"/><path d="m-15-54 31-10 23 34L6-8z" fill="#b37351"/><path d="m-11-48 31-12m-29 21 35-14m-31 22 36-16m-31 24 34-17m-30 25 34-18" stroke="#d6a77c" stroke-width="1"/><path d="m-14-39 6 13-8-3z" fill="#705e4d"/><path d="m-25-15 9 4v8l-9-4zM-11-9l7 3v8l-7-3zM14 3v-11l7-5v12z" fill="#506654"/><path d="M21-44v-17l6-3 6 3v14l-6 5z" fill="#9c795c"/><path d="m21-61 6-3 6 3-6 3z" fill="#dbc39d"/><path d="M27-58v16" stroke="#755e4b"/>',
  tower:'<path d="M-14-49 2-60l20 10L4-39z" fill="#d7ba86"/><path d="M-14-49 4-39v52L-14 4z" fill="#bc956b"/><path d="M4-39 22-50V3L4 13z" fill="#997a5c"/><path d="m-18-50 3-10L3-92l20 32 3 8L4-40z" fill="#536d56"/><path d="M3-92 4-40l-22-10 3-10z" fill="#7e8c69"/><path d="m3-92 12 12-11 5z" fill="#b7794c"/><path d="M-9-37l6 3v8l-6-3zm0 15 6 3v7l-6-3zm0 15 6 3v10L-9 2zM11-35l6-4v8l-6 4zm0 15 6-4v8l-6 3z" fill="#536956"/><path d="m-24 3 12 7 16 7 26-15-7-5M-11-24 2-17m-13 8 13 7M6-28l13-8M6-13l13-8" fill="none" stroke="#846c54" stroke-width=".9"/><path d="M4-78 5-44m-8-21-6 17m19-17 6 12M-15-53 4-44l20-8" fill="none" stroke="#a4a97d" stroke-width=".8"/>',
  greenhouse:'<path d="m-44-6 40-22 49 14L7 13z" fill="#a89a74"/><path d="m-37-20 41 16 32-20v13L4 9l-41-16z" fill="#b7956f"/><path d="M-39-22q7-30 26-32l37-15q13 6 14 42L4-5z" fill="#5d8b80"/><path d="M-39-22q7-30 26-32L4-5z" fill="#81a795"/><path d="M-13-54 24-69q13 6 14 42L4-5z" fill="#608b7e"/><path d="M-36-21q3-28 23-33m8 26q11-29 27-40M-25-16q3-27 18-35M-12-11q4-29 18-42M1-7q4-30 17-43M-35-32l25 11 42-21m-59-4 11 5 43-20m-58 36 34 12 37-22" fill="none" stroke="#c6d8ad" stroke-width="1.4"/><path d="m-32-18 29 12q-13 2-18 1-5-3-11-13z" fill="#a4a97d" opacity=".66"/><path d="M8-3 19-9V1L8 7z" fill="#526c60"/>',
  mill:'<path d="m-35-26 29-20 41 15L4-10z" fill="#d7ba86"/><path d="m-35-26 39 16v19l-39-16z" fill="#bc956b"/><path d="m4-10 31-21v24L4 9z" fill="#997a5c"/><path d="M-41-26-21-52l27-13 35 33L4-10z" fill="#b37351"/><path d="m-41-26 20-26L4-10z" fill="#d09b73"/><path d="m-25-45 31-16m-26 21 32-17m-25 25 31-19m-27 27 34-19m-28 26 36-20" stroke="#d6a77c" opacity=".8" fill="none"/><path d="m-26-15 8 4v8l-8-4zM14-11l8-5v8l-8 5z" fill="#506654"/><path d="m17-31 2-34 7-4 8 4v27l-8 8z" fill="#a89a74"/><path d="m19-65 7-4 8 4-7 5z" fill="#cbb99b"/><path d="M24-35l2-28m3 26 2-29" stroke="#846c54"/><g transform="translate(34 1) rotate(16)"><ellipse cx="0" cy="0" rx="11" ry="17" fill="#7c6d50" stroke="#bc956b" stroke-width="2"/><path d="M0-16v32M-10 0h20m-17-12 14 24m0-24-14 24" stroke="#c5a174" stroke-width="1.1"/><ellipse cx="0" cy="0" rx="2.5" ry="3.5" fill="#7d775e"/></g>'
}

// Illumination changes with the shell through color-scheme. The terrain stays
// static and the browser can update it without rebuilding the scene.
const NIGHT = {
  '#dfd6b1':'#3a5750','#dfd0a8':'#304b42','#d3bf95':'#283d33',
  '#84a9a1':'#3c7885','#6c9892':'#407782','#87aaa3':'#315c68',
  '#c8c7a0':'#284641','#bcc09a':'#27433c','#acb490':'#214038','#a1ac84':'#1e3c35','#98a47e':'#1c382f','#909e76':'#17332d',
  '#c5c7a3':'#304b45','#b9bf9a':'#2a433e','#acb991':'#26413c','#a0b18a':'#263c36','#91a782':'#203a35','#869f7b':'#1a3432',
  '#d4cfac':'#304941','#c9c5a0':'#2c463d','#c0be95':'#294339','#b5b98f':'#253f36','#adb187':'#263b32','#a5ad81':'#20362d',
  '#d8ccaa':'#2c443a','#cfc5a0':'#2b4136','#c3bf95':'#273e33','#bab78b':'#253c32','#b2b287':'#23372d','#a7ac81':'#21352c',
  '#d3c9a5':'#2a463d','#c5c4a0':'#274238','#b8bd97':'#243f38','#aeb791':'#213c36','#a4b188':'#1d3934','#95a782':'#17342f',
  '#dbceaa':'#32463c','#d2c49e':'#2c4238','#c6bd96':'#294038','#bcb991':'#253c35','#b0b387':'#233731','#a6ad81':'#1e332b',
  '#dccea8':'#3c5449','#d3c8a2':'#365046','#cac29d':'#324c42','#c2bd94':'#30493f','#bab98d':'#2b463e','#b1b486':'#284136',
  '#708268':'#739288','#e3d9af':'#405647','#6f8e7e':'#527265','#a6bcb1':'#76b9b8','#477d79':'#103e4e',
  '#cee0bc':'#9ac7b8','#c6d8ad':'#77a9a2','#c6d8b7':'#add2bb','#879272':'#6a8664','#a89a5c':'#717854',
  '#799889':'#599187','#a79871':'#5d6c56','#e8dab4':'#52654f','#a58d62':'#a1a88c',
  '#a99a76':'#6c7661','#7d775e':'#506554','#746d54':'#3f5149','#d3c69e':'#aab08b',
  '#5c775e':'#071f1e','#78694e':'#334e40','#657e62':'#142e29','#8b9a68':'#375949','#a4a97d':'#60816a',
  '#888e6b':'#0d2822','#d8c496':'#52614e','#a5a279':'#5d7155','#a6a171':'#677b61',
  '#dac29a':'#a49c75','#c59c72':'#847a5a','#9a775a':'#605846','#506a58':'#2c554f','#70816b':'#50736a','#4c6554':'#325651',
  '#a2ad84':'#859883','#e4cda5':'#b49f76','#536c5e':'#28403a','#b3ad8b':'#797d63','#ae9e77':'#7e8166','#8d8e6d':'#616e57',
  '#c9b993':'#809379','#cbb99b':'#9e9475','#b7956f':'#7c745f','#92795a':'#5e5948','#9c785a':'#76644e',
  '#9eab85':'#62867c','#708e7d':'#536f6d','#c5b18a':'#9b9b7e','#6a816c':'#56716b','#a58563':'#5d5848','#526c60':'#253a36',
  '#bda985':'#839274','#c89d71':'#947c5d','#987355':'#6a5946','#b66c48':'#7c543e','#d09b73':'#a57759',
  '#b37351':'#896348','#d6a77c':'#ba8b68','#705e4d':'#4d5644','#506654':'#334740','#9c795c':'#705e4a','#dbc39d':'#a89a72','#755e4b':'#52483e',
  '#d7ba86':'#8d8d71','#bc956b':'#847457','#997a5c':'#6e5f50','#536d56':'#335c55','#7e8c69':'#537469','#b7794c':'#c09261',
  '#536956':'#2f463c','#846c54':'#685e4e','#a89a74':'#758171','#5d8b80':'#527b74','#81a795':'#688e81','#608b7e':'#527b73',
  '#7c6d50':'#494434','#c5a174':'#a48a67'
}

function mapInks(markup) {
  return markup.replace(/(fill|stroke|stop-color)="(#[\da-f]{6})"/gi, (raw,property,color)=>
    NIGHT[color]?property+'="light-dark('+color+','+NIGHT[color]+')"':raw)
}

const WINDOWS = {
  library:['m-23-7 5 2v-7l-5-2z','m-12-1 5 2v-7l-5-2z','m14-2 5-3v8l-5 3z','m26-9 5-3v9l-5 3z'],
  observatory:['M-15-15l8 3V2l-8-4z','m-5-15 5 2v6l-5-2z','m15-18 5-3v8l-5 3z','m23-23 4-3v8l-4 3z'],
  lodge:['m-25-15 9 4v8l-9-4z','M-11-9l7 3v8l-7-3z','M14 3v-11l7-5v12z'],
  tower:['M-9-37l6 3v8l-6-3z','M-9-22l6 3v7l-6-3z','M11-35l6-4v8l-6 4z','M11-20l6-4v8l-6 3z'],
  greenhouse:['m-23-30 5 2 6-9-5-2z','m1-27 7 1 7-7-6-1z','M8-3 19-9V1L8 7z'],
  mill:['m-26-15 8 4v8l-8-4z','M14-11l8-5v8l-8 5z','m-13-7 5 2v5l-5-2z']
}

function landmark(shape,count,recent,prefix) {
  const windows=WINDOWS[shape]
  const lights=windows.slice(0,count>0?Math.min(windows.length,1+Math.floor(Math.log2(count)/1.6)):0)
  const base='<ellipse class="atlas-pin-glow" cx="0" cy="2" rx="46" ry="24"/><path d="M-44 1-14-17 45-4 11 20z" fill="#888e6b" opacity=".31" transform="translate(4 5)"/><path d="m-44 1 30-18 59 13-34 24z" fill="#d8c496" stroke="#a5a279" stroke-width="1"/><path d="m-44 1 55 19 34-24m-84 6 49 17" fill="none" stroke="#a6a171" stroke-width="1"/>'
  const lit=lights.map(d=>'<path d="'+d+'" class="atlas-lit"/>').join('')
  const newest=recent?'<g class="atlas-recent-star" transform="translate(37 -64)"><circle r="13" class="atlas-star-ring"/><path d="M0-9C0-3 3-1 9 0 3 1 0 3 0 9 0 3-3 1-9 0-3-1 0-3 0-9Z"/></g>':''
  const lamps=lit?'<ellipse class="atlas-shine" cx="-5" cy="-16" rx="56" ry="36" fill="url(#'+prefix+'shine)"/>':''
  return mapInks(base+STRUCTURES[shape]+lamps+lit+newest)
}

function short(value, length = 13) {
  const chars = [...value]
  return chars.length > length ? chars.slice(0,length-1).join('')+'…' : value
}

function groupsFrom(works) {
  const groups = new Map()
  for (const work of works) {
    if (work.category !== 'project' || !work.id || work.present===false && !work.count) continue
    const group = {id:work.id, title:work.title || work.project || '未命名项目', project: work, children:[], count: Number(work.count)||0}
    groups.set(work.id,group)
  }
  for (const work of works) {
    if (work.category === 'project' || !work.id || work.present===false && !work.count) continue
    const group = groups.get(work.parent)
    if (!group) continue
    group.children.push(work)
    group.count += Number(work.count)||0
  }
  const compare = (a,b)=>a.title.localeCompare(b.title,'zh-CN',{numeric:true})
  for(const group of groups.values()) {
    group.children.sort((a,b)=>(b.last || b.touched || '').localeCompare(a.last || a.touched || '') || compare(a,b))
    const attached=[group.project,...group.children]
    const newestRecord=attached.filter(w=>w.last).sort((a,b)=>b.last.localeCompare(a.last))[0]
    const newestFolder=attached.filter(w=>w.touched).sort((a,b)=>b.touched.localeCompare(a.touched))[0]
    group.activity=newestRecord?.last || newestFolder?.touched || ''
    group.record=Boolean(newestRecord)
    group.lastWork=newestRecord || newestFolder
  }
  return [...groups.values()].sort(compare)
}

function displayDate(value, timed=false) {
  if (!value) return ''
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return ''
  return new Intl.DateTimeFormat('zh-CN',{year:timed?undefined:'numeric',month:'2-digit',day:'2-digit',hour:timed?'2-digit':undefined,minute:timed?'2-digit':undefined,hourCycle:'h23',timeZone:'Asia/Shanghai'}).format(date)
}

export function mountAtlas(container, { works = [], onOpen = () => {}, focusWork } = {}) {
  if (!Array.isArray(works)) works = []
  const groups = groupsFrom(works)
  // Registered projects keep their relative positions as later projects are added.
  // The alphabetical directory stays independent of the sheet arrangement.
  const sheetOrder = groups.slice().sort((a,b)=>
    (a.project?.created || '').localeCompare(b.project?.created || ''))
  const sheetIndex = new Map(sheetOrder.map((group,index)=>[group.id,index]))
  const latest=groups.filter(group=>group.activity).sort((a,b)=>Number(b.record)-Number(a.record) || b.activity.localeCompare(a.activity))[0]
  const initial=focusWork && groups.find(group=>group.id===focusWork || group.children.some(work=>work.id===focusWork))
  const prefix = 'atlas-'+(++serial)+'-'
  const shell = element('section','atlas')
  const header = element('header','atlas-header')
  const copy = element('div','atlas-heading')
  const title = element('h2','', '工作区地图')
  title.id = prefix+'title'
  shell.setAttribute('aria-labelledby',title.id)
  const workCount=groups.reduce((total,group)=>total+group.children.length,0)
  const counts=element('p','atlas-counts',groups.length+' 个项目 · '+workCount+' 项工作')
  copy.append(title,counts)

  const searchWrap=element('label','atlas-search')
  const search=element('input')
  search.type='search'
  search.placeholder='搜索项目或工作'
  search.setAttribute('aria-label','搜索项目或工作')
  searchWrap.append(icon('search'),search)
  const headerActions=element('div','atlas-actions')
  if(latest){
    const recent=element('button','atlas-latest')
    recent.type='button'
    recent.append(icon('locate'),element('span','', '定位最近更新'),element('span','atlas-latest-name',latest.title))
    recent.addEventListener('click',()=>{
      if(query){
        search.value=''
        applyQuery()
      }
      select(latest,true)
    })
    headerActions.append(recent)
  }
  headerActions.append(searchWrap)
  header.append(copy,headerActions)

  const body=element('div','atlas-body')
  const map=element('div','atlas-map')
  const svg=svgElement('svg',{id:prefix+'map',viewBox:'0 0 1120 732',role:'group','aria-label':'项目地图','aria-describedby':prefix+'help',tabindex:'0',preserveAspectRatio:'xMidYMid meet'})
  const landscape=svgElement('g',{'aria-hidden':'true'})
  landscape.innerHTML=terrain(prefix)
  const markerLayer=svgElement('g')
  svg.append(landscape,markerLayer)
  const mapStamp=element('div','atlas-map-stamp')
  mapStamp.append(icon('north'))
  const mapControls=element('div','atlas-controls')
  const zoom=element('div','atlas-zoom')
  zoom.setAttribute('role','group')
  zoom.setAttribute('aria-label','地图缩放')
  const pages=element('div','atlas-pages')
  const help=element('span','atlas-help','拖动地图 · 使用缩放按钮或 Ctrl + 滚轮')
  help.id=prefix+'help'
  mapControls.append(pages,zoom,help)
  map.append(svg,mapStamp,mapControls)
  const pane=element('aside','atlas-pane')
  pane.setAttribute('aria-label','地图项目和工作')
  const stage=element('div','atlas-stage')
  const legend=element('div','atlas-legend')
  legend.setAttribute('aria-label','地图图例')
  legend.append(
    legendItem('star','最近更新'),
    legendItem('window','有记忆的项目亮灯'),
  )
  stage.append(map,legend)
  body.append(stage,pane)
  shell.append(header,body)
  container.append(shell)

  let active = initial || null
  let page = Math.floor((sheetIndex.get(initial?.id) ?? 0)/BOARD.length)
  let camera = {x:0,y:0,w:W,h:H}
  let query = ''
  let filtered = groups
  let markers = new Map()
  let coords = new Map()
  let destroyed = false
  let cameraMotion

  function legendItem(name,label) {
    const item=element('span','atlas-legend-item atlas-legend-'+name)
    item.append(icon(name),element('span','',label))
    return item
  }

  const applyCamera = () => svg.setAttribute('viewBox',[camera.x,camera.y,camera.w,camera.h].join(' '))

  function setCamera(x,y,w,h) {
    const edge = w < W-.5 ? 0 : 32
    camera={x:Math.max(-edge,Math.min(W+edge-w,x)),y:Math.max(-edge,Math.min(H+edge-h,y)),w,h}
    applyCamera()
  }

  function stopMotion() {
    if (cameraMotion) cancelAnimationFrame(cameraMotion)
    cameraMotion = undefined
  }

  function frame(x,y,w,h, ease=false) {
    stopMotion()
    if (!ease || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setCamera(x,y,w,h)
      return
    }
    const start=performance.now(), before=camera
    function tick(time) {
      const t=Math.min(1,Math.max(0,(time-start)/325))
      const f=1-(1-t)**3
      setCamera(before.x+(x-before.x)*f,before.y+(y-before.y)*f,before.w+(w-before.w)*f,before.h+(h-before.h)*f)
      cameraMotion=t<1?requestAnimationFrame(tick):undefined
    }
    cameraMotion=requestAnimationFrame(tick)
  }

  function projectCenter(group) {
    const point=coords.get(group.id)
    if (!point) return
    const scale = svg.getBoundingClientRect().width<580 ? .63 : .72
    const w=W*scale,h=H*scale
    frame(point[0]-w/2,point[1]-h/2-26,w,h,true)
  }

  function worldPoint(clientX,clientY) {
    const matrix=svg.getScreenCTM()
    if (!matrix) return {x:camera.x+camera.w/2,y:camera.y+camera.h/2}
    return new DOMPoint(clientX,clientY).matrixTransform(matrix.inverse())
  }

  function changeZoom(scale, point, ease=false) {
    const w=Math.max(W*.29,Math.min(W,camera.w*scale)), h=w*H/W
    const x=point?.x ?? (camera.x+camera.w/2), y=point?.y ?? (camera.y+camera.h/2)
    frame(x-(x-camera.x)*w/camera.w,y-(y-camera.y)*h/camera.h,w,h,ease)
  }

  function reset(ease=true) { frame(0,0,W,H,ease) }

  zoom.append(iconButton('plus','放大地图',()=>changeZoom(.78,null,true)),iconButton('minus','缩小地图',()=>changeZoom(1.29,null,true)),iconButton('reset','显示全图',()=>reset()))
  const prev=iconButton('left','上一张地图',()=>changePage(page-1))
  const next=iconButton('right','下一张地图',()=>changePage(page+1))
  const pageNo=element('span')
  pages.append(prev,pageNo,next)

  const rank = id => sheetIndex.get(id) ?? -1
  const pageCount=()=>Math.max(1,Math.ceil(groups.length/BOARD.length))
  function changePage(i) {
    if (i<0 || i>=pageCount() || i===page) return
    page=i
    active=null
    reset(false)
    drawMap()
    drawPane()
  }

  function select(group, center) {
    const index=rank(group.id)
    if (index<0) return
    active=group
    const targetPage=Math.floor(index/BOARD.length)
    if (targetPage!==page){
      page=targetPage
      reset(false)
      drawMap()
    }
    updateSelection()
    drawPane()
    if(center) projectCenter(group)
  }

  function updateSelection() {
    const allowed=new Set(filtered.map(group=>group.id))
    for (const [id, marker] of markers) {
      const enabled=allowed.has(id)
      marker.classList.toggle('atlas-selected',id===active?.id)
      marker.classList.toggle('atlas-quiet',!enabled)
      marker.setAttribute('aria-pressed',String(id===active?.id))
      marker.setAttribute('tabindex',enabled?'0':'-1')
      if(!enabled) marker.setAttribute('aria-hidden','true')
      else marker.removeAttribute('aria-hidden')
    }
  }

  function focusProjectActions() {
    (pane.querySelector('.atlas-open') ?? pane.querySelector('.atlas-row, .atlas-back'))?.focus()
  }

  function drawMap() {
    markerLayer.replaceChildren()
    markers=new Map()
    coords=new Map()
    const current=sheetOrder.slice(page*BOARD.length,(page+1)*BOARD.length)
    const drawOrder=current.map((group,index)=>({group,point:BOARD[index],index})).sort((a,b)=>a.point[1]-b.point[1])
    for (const {group,point:[x,y],index} of drawOrder) {
      const shape=SHAPES[(index+page) % SHAPES.length]
      const size = current.length<8?1.03:.89
      const missing=group.project?.present===false
      const highlighted=group.id===latest?.id
      const marker=svgElement('g',{transform:'translate('+x+' '+y+')',role:'button',tabindex:'0','aria-label':group.title+'，'+group.children.length+' 项工作'+(missing?'，原件不在原位置':''),'aria-pressed':'false',class:'atlas-marker'+(missing?' atlas-missing':'')+(highlighted?' atlas-recent':'')})
      marker.append(svgElement('title',{},group.title+' · '+group.children.length+' 项工作 · '+group.count+' 条记忆'+(highlighted?' · 最近更新':'')))
      const art=svgElement('g',{transform:'scale('+size+')','aria-hidden':'true'})
      art.innerHTML=landmark(shape,group.count,highlighted,prefix)
      marker.append(art)
      function addLabel(text,className,attrs) {
        const labelWidth=Math.min(173,Math.max(55,[...text].reduce((w,c)=>w+(/[^\x00-\x7f]/.test(c)?13:7.6),0)+18))
        const label=svgElement('g',{'aria-hidden':'true',class:'atlas-pin-label '+className,...attrs})
        label.append(svgElement('path',{d:'M-3 21 0 17l3 4z',class:'atlas-label-tag'}),svgElement('rect',{x:-labelWidth/2,y:21,width:labelWidth,height:24,rx:9,class:'atlas-label-tag'}),svgElement('text',{x:0,y:37,'text-anchor':'middle'},text))
        marker.append(label)
        return labelWidth
      }
      const labelW=addLabel(short(group.title,13),'atlas-wide-label')
      addLabel(short(group.title,6),'atlas-narrow-label',{transform:'translate(0 -14.8) scale(1.72)'})
      marker.prepend(svgElement('rect',{x:-Math.max(labelW/2,42),y:-75,width:Math.max(labelW,84),height:120,rx:12,fill:'transparent',class:'atlas-hit'}))
      marker.addEventListener('click',()=>select(group,true))
      marker.addEventListener('keydown',event=>{
        if(event.key==='Enter'||event.key===' '){
          event.preventDefault()
          select(group,true)
          focusProjectActions()
        }
      })
      markerLayer.append(marker)
      markers.set(group.id,marker)
      coords.set(group.id,[x,y])
    }
    prev.disabled=page===0
    next.disabled=page===pageCount()-1
    pages.hidden=pageCount()<2
    pageNo.textContent=(page+1)+' / '+pageCount()
    updateSelection()
  }

  const match = (work,needle) => [work.title,work.folder,work.project].some(value=>typeof value==='string' && value.toLocaleLowerCase().includes(needle))
  let showAll = false
  function paneTitle(title, subtitle) {
    const section=element('div','atlas-pane-header')
    section.append(element('h3','',title))
    if (subtitle) section.append(element('p','',subtitle))
    pane.append(section)
  }
  function openButton(label,id) {
    const b = element('button', 'atlas-open', label)
    b.type='button'
    b.append(icon('right'))
    b.addEventListener('click',()=>onOpen(id))
    return b
  }
  function row(label,description,action) {
    const button=element('button','atlas-row')
    button.type='button'
    const text=element('span','atlas-row-text')
    text.append(element('strong','',label))
    if(description) text.append(element('small','',description))
    button.append(text,icon('right'))
    button.addEventListener('click',action)
    return button
  }
  function drawPane() {
    pane.replaceChildren()
    if (active) {
      const back=element('button','atlas-back','全部项目')
      back.type='button'
      back.prepend(icon('left'))
      back.addEventListener('click',()=>{
        active=null
        showAll=false
        updateSelection()
        reset(true)
        drawPane()
        pane.querySelector('.atlas-row')?.focus()
      })
      pane.append(back)
      paneTitle(active.title,active.children.length+' 项工作 · '+active.count+' 条记忆')
      if(active.activity){
        const note=element('div','atlas-landmark-update')
        if(active===latest) note.append(icon('star'))
        const dates=element('div')
        dates.append(element('b','',(active.record?'最近记录 · ':'目录更新 · ')+displayDate(active.activity,true)))
        if(active.lastWork?.id!==active.id) dates.append(element('small','',active.lastWork.title))
        note.append(dates)
        pane.append(note)
      }
      if(active.project?.folder) pane.append(element('p','atlas-location',active.project.folder))
      if(active.project) pane.append(openButton('打开项目',active.project.id))
      const items=(query && !match({title:active.title,folder:active.project?.folder},query))?active.children.filter(work=>match(work,query)):active.children
      if(items.length){
        const list=element('div','atlas-list')
        for (const work of items) {
          const status=work.present===false?'原件不在原位置':displayDate(work.touched)
          const desc=[status,work.count?work.count+' 条记忆':''].filter(Boolean).join(' · ')
          list.append(row(work.title,desc,()=>onOpen(work.id)))
        }
        pane.append(list)
      } else pane.append(element('p','atlas-empty',query?'该项目没有匹配的工作。':'这个项目还没有工作记录。'))
      return
    }

    paneTitle(query?'搜索结果':'项目',query?filtered.length+' 个匹配项目':null)
    if (!filtered.length) {
      pane.append(element('p','atlas-empty',query?'试试项目名称、工作标题或目录名。':'工作区中还没有发现项目。'))
      return
    }
    const list=element('div','atlas-list')
    const first=PAGE_LIMIT
    const directory=!query && latest?[latest,...filtered.filter(group=>group!==latest)]:filtered
    for (const group of (showAll || query?directory:directory.slice(0,first))) {
      const matching=query?(group.children.filter(work=>match(work,query)).length):0
      const description=group.project?.present===false?'原件不在原位置':matching?matching+' 项工作匹配':group.children.length+' 项工作'
      const details=[description,group.count?group.count+' 条记忆':''].filter(Boolean).join(' · ')
      const entry=row(group.title,details,()=>select(group,true))
      if(group===latest){
        entry.classList.add('atlas-row-recent')
        const title=entry.querySelector('strong')
        const marker=element('span','atlas-recent-badge','最近更新')
        title.after(marker)
      }
      list.append(entry)
    }
    if(!query && filtered.length>first && !showAll){
      const more=element('button','atlas-more','查看全部 '+filtered.length+' 个项目')
      more.type='button'
      more.addEventListener('click',()=>{
        showAll=true
        drawPane()
        pane.querySelectorAll('.atlas-row')[first]?.focus()
      })
      list.append(more)
    }
    pane.append(list)
  }
  const PAGE_LIMIT = 12
  function applyQuery() {
    query=search.value.trim().toLocaleLowerCase()
    filtered=query?groups.filter(group=>match({title:group.title,folder:group.project?.folder},query)||group.children.some(w=>match(w,query))):groups
    active=null
    showAll=false
    if(query && filtered.length && !filtered.some(group=>Math.floor(rank(group.id)/BOARD.length)===page)){
      page=Math.floor(rank(filtered[0].id)/BOARD.length)
      reset(false)
      drawMap()
    }
    updateSelection()
    drawPane()
  }
  search.addEventListener('input',applyQuery)
  search.addEventListener('keydown',event=>{
    if(event.key==='Enter' && filtered[0]){
      event.preventDefault()
      select(filtered[0],true)
      focusProjectActions()
    }
  })

  const pointers=new Map()
  let skipClick=false
  // Two contacts use their last midpoint and spacing so zoom stays under the user's fingers.
  const distance=(a,b)=>Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY)
  const midpoint=(a,b)=>[(a.clientX+b.clientX)/2,(a.clientY+b.clientY)/2]
  svg.addEventListener('pointerdown',event=>{
    if(event.button!==0 || (event.target.closest('.atlas-marker') && event.pointerType==='mouse')) return
    if (pointers.size>=2) return
    stopMotion()
    const onMarker = !!event.target.closest('.atlas-marker')
    if(!pointers.size) skipClick=false
    pointers.set(event.pointerId,{clientX:event.clientX,clientY:event.clientY,startX:event.clientX,startY:event.clientY,onMarker})
    if(!onMarker) svg.setPointerCapture(event.pointerId)
  })
  svg.addEventListener('pointermove',event=>{
    const before=pointers.get(event.pointerId)
    if(!before) return
    const other=[...pointers].find(([id])=>id!==event.pointerId)?.[1]
    const moved=Math.hypot(event.clientX-before.startX,event.clientY-before.startY)>5
    pointers.set(event.pointerId,{...before,clientX:event.clientX,clientY:event.clientY})
    if(other){
      const spacing=distance(event,other)
      if(spacing<8) return
      const point=worldPoint(...midpoint(before,other))
      const latest=worldPoint(...midpoint(event,other))
      const target=Math.max(W*.29,Math.min(W,camera.w*distance(before,other)/spacing))
      const factor=target/camera.w
      setCamera(point.x-(latest.x-camera.x)*factor,point.y-(latest.y-camera.y)*factor,target,target*H/W)
    }else{
      if(!skipClick&&!moved) return
      const from=worldPoint(before.clientX,before.clientY)
      const to=worldPoint(event.clientX,event.clientY)
      setCamera(camera.x+from.x-to.x,camera.y+from.y-to.y,camera.w,camera.h)
    }
    if(!svg.hasPointerCapture(event.pointerId)) svg.setPointerCapture(event.pointerId)
    skipClick=true
    svg.classList.add('atlas-dragging')
  })
  function release(event){
    pointers.delete(event.pointerId)
    if(!pointers.size) svg.classList.remove('atlas-dragging')
  }
  svg.addEventListener('pointerup',release)
  svg.addEventListener('pointercancel',release)
  svg.addEventListener('lostpointercapture',release)
  svg.addEventListener('pointerleave',event=>{
    if(!svg.hasPointerCapture(event.pointerId)) release(event)
  })
  svg.addEventListener('click',event=>{
    if (!skipClick || event.detail===0) return
    skipClick=false
    event.stopPropagation()
  },true)
  svg.addEventListener('wheel',event=>{
    if (!event.ctrlKey && !event.metaKey) return
    event.preventDefault()
    changeZoom(Math.exp(Math.max(-180,Math.min(180,event.deltaY))*.0018),worldPoint(event.clientX,event.clientY))
  },{passive:false})
  svg.addEventListener('keydown',event=>{
    if(event.target!==svg) return
    const delta=camera.w*.062
    const shift={ArrowLeft:[-delta,0],ArrowRight:[delta,0],ArrowUp:[0,-delta],ArrowDown:[0,delta]}
    if (event.key==='+'||event.key==='=') changeZoom(.78,null,true)
    else if(event.key==='-') changeZoom(1.29,null,true)
    else if(event.key==='0'||event.key==='Home') reset()
    else if(shift[event.key]) frame(camera.x+shift[event.key][0],camera.y+shift[event.key][1],camera.w,camera.h)
    else return
    event.preventDefault()
  })

  applyCamera()
  drawMap()
  drawPane()
  if(initial) projectCenter(initial)
  return () => {
    if(destroyed) return
    destroyed=true
    stopMotion()
    pointers.clear()
    shell.remove()
  }
}
