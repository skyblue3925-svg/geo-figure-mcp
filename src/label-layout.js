// mm 단위. 투명한 글상자 여백은 제외하고 한글의 흰 바탕과 실제 글자 폭을 고려한다.
import { flattenShapes, printWidth } from './scene.js';

export function labelBox(t) {
  const em = t.size * 0.3528;
  const width = printWidth(t.str, t.size);
  const h = em * (t.halo || t.box ? 1.45 : 1.02);
  const border = t.box || t.halo ? 0.8 : 0;
  const x = t.x - (t.anchor === 'l' ? 0 : t.anchor === 'r' ? width : width/2);
  const y = t.y - (t.v === 't' ? 0 : t.v === 'b' ? h : h/2);
  return [x - border, y, x + width + border, y + h];
}

const rect = o => [o.x, o.y, o.x + o.w, o.y + o.h];
function overlap(a,b,gap=0) {
  return a[0] < b[2]+gap && b[0] < a[2]+gap && a[1] < b[3]+gap && b[1] < a[3]+gap;
}

function covered(a,b) {
  const w = Math.min(a[2],b[2])-Math.max(a[0],b[0]);
  const h = Math.min(a[3],b[3])-Math.max(a[1],b[1]);
  return w > 0.35 && h > 0.35 && w*h > 0.07*(a[2]-a[0])*(a[3]-a[1]);
}

// 인쇄 단위는 mm. 중심은 고정하고 표시 반지름과 플롯 배율만 조정한다.
const clearance = 0.32;
function tooClose(a,b) {
  return {code:'overlappingPoints', message:`점 겹침 · ${a.label} / ${b.label} · 범위를 좁히거나 확대도를 사용하세요.`};
}

export function pointLayout(points, maxZoom=1, minRadius=0.42, gapMM=clearance) {
  const sorted = [...points].sort((a,b)=>a.x-b.x);
  const radius = Math.max(0,...points.map(p=>p.r));
  const minScale = Math.max(0,...points.map(p=>Math.min(1,minRadius/p.r)));
  let zoom=1, scale=1;
  const close=[];
  for (let i=0;i<sorted.length;i++) {
    const a=sorted[i];
    for(let j=i+1;j<sorted.length;j++){
      const b=sorted[j];
      if (b.x-a.x > 2*radius+1) break;
      const d=Math.hypot(a.x-b.x,a.y-b.y);
      const gap=gapMM+((a.stroke||0)+(b.stroke||0))/2;
      const sum=a.r+b.r;
      if(d>=sum+gap) continue;
      const need=(minScale*sum+gap)/d;
      if(!Number.isFinite(need) || need>maxZoom+1e-8){
        const err=tooClose(a,b);
        throw Object.assign(new Error(err.message),err);
      }
      zoom=Math.max(zoom,need);
      close.push({d,gap,sum});
    }
  }
  for(const {d,gap,sum} of close) scale=Math.min(scale,(d*zoom-gap)/sum);
  return {zoom,scale};
}

// 선분을 여백 포함 글자 상자로 잘라 교차 여부를 검사한다.
function hitsSegment(b,[x,y],[u,v],pad) {
  let lo=0,hi=1;
  for (const [origin,delta,min,max] of [[x,u-x,b[0]-pad,b[2]+pad],[y,v-y,b[1]-pad,b[3]+pad]]) {
    if (!delta) { if(origin<min || origin>max) return false; continue; }
    const a=(min-origin)/delta, z=(max-origin)/delta;
    lo=Math.max(lo,Math.min(a,z));
    hi=Math.min(hi,Math.max(a,z));
    if(lo>hi) return false;
  }
  return true;
}

function guides(all) {
  const segments=[];
  for(const t of all) {
    if(t.name==='삼각형' && t.t==='poly'){
      const r=t.rings[0];
      r.forEach((p,i)=>segments.push([p,r[(i+1)%r.length],0.38]));
    }
    if(t.t==='line' && ['눈금선','축'].includes(t.name)){
      for(let i=1;i<t.pts.length;i++) segments.push([t.pts[i-1],t.pts[i],t.name==='축'?0.32:0.14,t.name==='눈금선']);
    }
  }
  return (b,halo=false)=>segments.some(([p,q,pad,grid])=>!(halo && grid) && hitsSegment(b,p,q,pad));
}

function checkMarks(all,labels) {
  const points=[], blocks=[];
  for(const t of all){
    if(t.t==='ellipse' && t.pointLabel!=null) points.push({x:t.x+t.w/2,y:t.y+t.h/2,r:t.w/2,stroke:t.stroke,label:t.pointLabel});
    if(t.t==='rect' && /^(남 |여 |범례 칸 )/.test(t.name)) blocks.push(rect(t));
  }
  if(points.length){
    const sorted=points.sort((a,b)=>a.x-b.x);
    const reach=Math.max(...points.map(p=>p.r+p.stroke/2))*2+clearance;
    for(let i=0;i<sorted.length;i++){
      const a=sorted[i];
      for(let j=i+1;j<sorted.length && sorted[j].x-a.x<reach;j++){
        const b=sorted[j];
        if(Math.hypot(b.x-a.x,b.y-a.y)<a.r+b.r+(a.stroke+b.stroke)/2+clearance-1e-6)
          return tooClose(a,b);
      }
    }
  }
  const hits=labels.some(({t})=>t.pointText) && guides(all);
  for (const {t,b} of labels){
    if(t.pointText && hits(b,t.halo)) return {code:'lineThroughLabel',message:'축·눈금선과 기호 겹침 · '+t.str};
    if((t.name==='연령'||t.name?.startsWith('범례 ')) && blocks.some(r=>overlap(b,r,0.42)))
      return {code:'labelClearance',message:'막대·범례 여백 부족 · '+t.str};
  }
  return null;
}

// x 방향으로 정렬해 서로 닿을 수 있는 글자만 비교한다. 첫 문제만 보고한다.
export function labelIssue(items) {
  const labels = [], covers = [];
  const all = flattenShapes(items);
  for (const [i,t] of all.entries()) {
    if (t.t === 'text' && t.str.trim()) {
      if (/[\r\n]/.test(t.str)) return { code:'clippedLabel', message:'글상자 안 줄바꿈을 분리하세요 · ' + t.str.slice(0,30) };
      labels.push({ i, t, b:labelBox(t) });
    } else if ((t.t === 'rect' || t.t === 'ellipse') && t.fill?.k === 'solid' && t.w && t.h) {
      covers.push({i, b:rect(t)});
    }
  }
  const marks = checkMarks(all,labels);
  if (marks) return marks;
  const short = t => t.str.slice(0,32);
  labels.sort((a,b) => a.b[0]-b.b[0]);
  covers.sort((a,b) => a.b[0]-b.b[0]);
  let start = 0;
  for (const [k,a] of labels.entries()) {
    for (let j=k+1; j<labels.length && labels[j].b[0] < a.b[2]-0.18; j++) {
      if (overlap(a.b,labels[j].b,-0.18)) return {code:'overlappingLabels',
        message:'글자 겹침 · ' + short(a.t) + ' / ' + short(labels[j].t) + ' · 폭이나 간격을 늘리세요.'};
    }
    while (start < covers.length && covers[start].b[2] <= a.b[0]) start++;
    for (let j=start; j<covers.length && covers[j].b[0] < a.b[2]; j++) {
      if (covers[j].i > a.i && covered(a.b,covers[j].b))
        return {code:'coveredLabel',message:'도형에 가린 글자 · ' + short(a.t)};
    }
  }
  return null;
}

export function requireLabels(items) {
  const issue = labelIssue(items);
  if (issue) throw Object.assign(new Error('글자 검산 오류 · ' + issue.message), {code:issue.code});
}

// 막대의 x좌표와 순서는 불변이다. 같은 줄에 들어갈 수 없는 이름만 다음 줄로 내린다.
export function arrangeChart(items) {
  const all = flattenShapes(items);
  const texts = all.filter(t=>t.t==='text' && t.str.trim());
  const categories = texts.filter(t=>t.name?.startsWith('항목 '));
  const ends = [];
  let bottom = -Infinity;
  for (const t of categories) {
    const step = t.size*0.3528*1.5;
    const base = t.y;
    for (let row=0; row<8; row++) {
      t.y = base + row*step;
      const b = labelBox(t);
      if (ends[row] > b[0]-0.7) continue;
      ends[row] = b[2];
      bottom = Math.max(bottom,b[3]);
      break;
    }
  }
  for (const t of texts) {
    if (t.name === '결측 안내') t.y = Math.max(t.y,bottom+t.size*0.3528);
  }

  // 산점도·삼각 그래프의 점과 축을 보존하고, 기호만 빈 방향으로 옮긴다.
  const pairs = items.filter(g=>g.t==='group' && g.name?.startsWith('점 ') &&
    g.items[0]?.t==='ellipse' && g.items[1]?.t==='text');
  if (pairs.length) {
    const hits=guides(all);
    const movable = new Set(pairs.map(g=>g.items[1]));
    const reserved = [...pairs.map(g=>rect(g.items[0])),...texts.filter(t=>!movable.has(t)).map(labelBox)];
    for (const group of pairs) {
      const [dot,t] = group.items;
      const cx=dot.x+dot.w/2, cy=dot.y+dot.h/2;
      const w=printWidth(t.str,t.size), h=t.size*0.3528*1.1;
      t.pointText=true;
      const fits=(box,halo)=>{
        if(hits(box,halo) || reserved.some(r=>overlap(box,r,0.25))) return false;
        // 기호 중심이 다른 점의 가장자리보다 자기 점에 가까워야 한다.
        const x=(box[0]+box[2])/2, y=(box[1]+box[3])/2;
        const distance=Math.hypot(x-cx,y-cy)-dot.w/2;
        return !pairs.some(({items:[p]})=>p!==dot &&
          Math.hypot(x-p.x-p.w/2,y-p.y-p.h/2)-p.w/2 < distance+0.2);
      };
      let b=labelBox(t);
      if (!fits(b,false)) {
        let found=false;
        const dx=dot.w/2+w/2+0.85, dy=dot.h/2+h/2+0.85;
        // 우선 원래 점과 가까운 8방향을 시도하고, 격자 위에서는 반 칸씩 비켜 본다.
        // 긴 이름이 격자를 피하지 못할 때만 흰 테두리로 보호한다. 외곽선은 항상 피한다.
        search: for(const halo of [false,true]) for(const factor of [1,1.35,1.7]) for (const [sx,sy] of [[-1,0],[0,-1],[0,1],[1,0],[-1,-1],[1,1],[-1,1],[1,-1],[1,.5],[-1,.5],[1,-.5],[-1,-.5],[.5,1],[-.5,1],[.5,-1],[-.5,-1]]) {
          const candidate={...t,halo,x:cx+sx*dx*factor,y:cy+sy*dy*factor,anchor:'c'};
          const next=labelBox(candidate);
          if (!fits(next,halo)) continue;
          Object.assign(t,candidate);
          b=next;
          found=true;
          break search;
        }
        if (!found) throw Object.assign(new Error('산점도·삼각 그래프 기호 ' + t.str + '의 공간이 부족합니다. 폭을 늘리세요.'), {code:'overlappingLabels'});
      }
      reserved.push(b);
    }
  }
  return arrangeFreeText(items);
}

// 장면에서 데이터 점에 붙지 않은 독립 글자는 빈 공간으로만 이동한다.
// 고정 좌표를 가진 지도·축·막대 수치와 이름 있는 주석은 개별 배치 규칙에 맡긴다.
export function arrangeFreeText(items) {
  const loose = items.filter(t=>t.t==='text' && !t.name && t.str.trim());
  if (!loose.length) return items;
  const moving = new Set(loose);
  const occupied = flattenShapes(items).filter(t=>t.t==='text' && !moving.has(t)).map(labelBox);
  const overlays = [];
  const masks = items.map((o,i)=>({o,i})).filter(({o})=>o.t==='rect' && !o.name && !o.stroke && o.fill?.gray==='#FFFFFF');
  for (const t of loose) {
    const here = labelBox(t);
    const fits = b => !occupied.some(r=>overlap(b,r,0.3));
    if (!fits(here)) {
      const step = Math.max(0.5,t.size*0.3528/4);
      let found = false;
      for (let i=1; i<=10 && !found; i++) {
        for (const dir of [1,-1]) {
          const dx=step*i*dir;
          if (!fits([here[0]+dx,here[1],here[2]+dx,here[3]])) continue;
          t.x+=dx;
          found=true;
          break;
        }
      }
    }
    const b=labelBox(t);
    occupied.push(b);
    // 흰 가림판에 가린 독립 글자만 같은 위치에서 맨 앞으로 올린다.
    if (masks.length) {
      const z = items.indexOf(t);
      if (masks.some(({o,i})=>i>z && covered(b,rect(o)))) overlays.push(t);
    }
  }
  if (overlays.length) {
    const front = new Set(overlays);
    return [...items.filter(t=>!front.has(t)),...overlays];
  }
  return items;
}
