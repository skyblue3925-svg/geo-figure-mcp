import { geoEquirectangular } from 'd3-geo';
import { S, CLASS_FILLS, flattenShapes, labelShape, printWidth } from './scene.js';
import { mapError } from './korea.js';

// Keep a single identity for fills, labels, audit IDs and flow endpoints.
// Natural Earth includes two different features using 036, so never take the first match.
export function resolveWorldMap(spec, features) {
  const aliases = new Map();
  for (const f of features) {
    for (const key of [f.full, f.id].filter(v => v != null)) {
      const id = String(key);
      if (!aliases.has(id)) aliases.set(id, []);
      aliases.get(id).push(f.full);
    }
  }
  const resolve = raw => {
    const name = String(raw).trim();
    const key = /^\d{1,3}$/.test(name) ? name.padStart(3, '0') : name;
    const hits = aliases.get(key);
    if (!hits) mapError('unknownMapRegion', '세계지도에 없는 국가·지역 ' + name + '. list_regions에서 영문명을 확인하세요.');
    if (hits.length !== 1) mapError('ambiguousMapRegion', name + ' 대신 영문명을 지정하세요. ' + hits.join(', '));
    return hits[0];
  };
  const mapKeys = values => {
    if (!values) return;
    const result = {};
    for (const [key,value] of Object.entries(values)) {
      const name = resolve(key);
      if (Object.hasOwn(result,name)) mapError('duplicateMapRegion', '같은 국가·지역을 두 번 지정했습니다. ' + name);
      result[name] = value;
    }
    return result;
  };
  return { ...spec, classes: mapKeys(spec.classes), labels: mapKeys(spec.labels), entityIds: mapKeys(spec.entityIds),
    flows: spec.flows?.map(f => ({ ...f, from: resolve(f.from), to: resolve(f.to) })) };
}

// A lon/lat rectangle is not a geodesic polygon. Rotate before clipping so the
// projection seam is opposite the requested centre, including across 180°.
export function worldFrame(bbox, maxWidth, maxHeight) {
  const [west, south, east, north] = bbox ?? [-180, -90, 180, 90];
  const span = east - west + (east < west ? 360 : 0);
  if (west < -180 || west > 180 || east < -180 || span <= 0 || span > 360 || north <= south)
    mapError('invalidMapBounds', '경도 범위가 올바르지 않습니다. 날짜 변경선은 [170,-24,-170,-12]처럼 지정하세요.');
  const k = Math.min(maxWidth / span, maxHeight / (north - south));
  const width = k * span, height = k * (north - south);
  if (![width,height,k].every(Number.isFinite) || width <= 0 || height <= 0 || k > 1e7)
    mapError('invalidMapBounds', '세계지도 범위나 크기를 확인하세요.');
  const proj = geoEquirectangular().rotate([-(west + span / 2), 0]).center([0, (north + south) / 2])
    .scale(k * 180 / Math.PI).translate([width / 2, height / 2]).precision(0.005);
  return { proj, width, height, span };
}

const intersects = (a,b) => a[0]<b[2] && a[2]>b[0] && a[1]<b[3] && a[3]>b[1];
const box = (x,y,w,h) => [x-w/2, y-h/2, x+w/2, y+h/2];
function crosses(a,b,c,d) {
  const side = ([x,y],[u,v],[p,q]) => (u-x)*(q-y)-(v-y)*(p-x);
  return side(a,b,c)*side(a,b,d)<0 && side(c,d,a)*side(c,d,b)<0;
}
function cuts(a,b,[x,y,u,v]) {
  return crosses(a,b,[x,y],[u,y]) || crosses(a,b,[u,y],[u,v]) ||
    crosses(a,b,[u,v],[x,v]) || crosses(a,b,[x,v],[x,y]);
}


// 지시선이 필요한 경우에만 경계선 후보를 만든다. 선분의 범위로 먼저 거른다.
function borderTest(areas) {
  let segments;
  return r => {
    if (!segments) {
      segments = [];
      for (const area of areas) for (const ring of area.rings) {
        for (let j=0; j<ring.length; j++) {
          const a=ring[j], b=ring[(j+1)%ring.length];
          segments.push(a,b);
        }
      }
    }
    const [x,y,u,v]=r;
    for (let i=0; i<segments.length; i+=2) {
      const a=segments[i], b=segments[i+1];
      if ((a[0]<x && b[0]<x) || (a[0]>u && b[0]>u) || (a[1]<y && b[1]<y) || (a[1]>v && b[1]>v)) continue;
      if ((a[0]>=x && a[0]<=u && a[1]>=y && a[1]<=v) || cuts(a,b,r)) return true;
    }
    return false;
  };
}

// Leaders leave the geographic anchor in place. Reserve the actual document
// text box (including its white halo) and all other anchors before placing it.
export function worldLetters(entries, W, H, size, style, obstacles, areas = []) {
  const hitsBorder = borderTest(areas);
  const items = [], lines = [], used = [...obstacles];
  const protectedPoints = entries.map(({xy:[x,y]}) => box(x,y,1,1));
  const em = size * 0.3528;
  for (const [i,{xy,lab,clearance}] of entries.entries()) {
    const [x,y] = xy;
    const w = Math.max(printWidth(lab,size)+2, em+1.4), h = Math.max(em*1.45+0.5,style==='circle'?w:0);
    const free = r => r[0]>=0 && r[1]>=0 && r[2]<=W && r[3]<=H &&
      !used.some(o=>intersects(o,r)) && !protectedPoints.some((o,j)=>j!==i && intersects(o,r)) &&
      !lines.some(([a,b])=>cuts(a,b,r));
    let pos = clearance >= Math.max(w,h)/2 && free(box(x,y,w,h)) ? xy : null;
    let fallback = null;
    for (let radius = 7; !pos && radius <= 28; radius += 2.4) {
      if (fallback && radius > 12) break;
      for (let t=0;t<24;t++) {
        const theta = (t * 7 - 3) * Math.PI / 12;
        const p = [x + radius*Math.cos(theta),y + radius*Math.sin(theta)];
        const r = box(...p,w,h);
        if (!free(r) || intersects(r,protectedPoints[i]) || lines.some(([a,b])=>crosses(a,b,xy,p)) ||
            used.some(o=>cuts(xy,p,o)) || protectedPoints.some((o,j)=>i!==j && cuts(xy,p,o))) continue;
        // 한두 단계 범위 안에서 경계선 없는 자리를 우선한다.
        if (hitsBorder(r)) { fallback ??= p; continue; }
        pos = p;
        break;
      }
    }
    pos ??= fallback;
    if (!pos) mapError('crowdedMapLabels','기호 ' + lab + '의 위치를 구별하기 어렵습니다. 지도를 확대하거나 기호 수를 줄이세요.');
    if (pos !== xy) {
      const dx=pos[0]-x, dy=pos[1]-y;
      const t=1-0.5/Math.max(Math.abs(dx)/w,Math.abs(dy)/h);
      lines.push([xy,pos]);
      items.push(S.line([xy,[x+t*dx,y+t*dy]],{stroke:0.28,name:'지시선 '+lab}),
        S.dot(x,y,0.32,{name:'기호 위치 '+lab}));
    }
    used.push(box(...pos,w,h));
    items.push(labelShape(...pos,lab,{size,bold:true},style));
  }
  return {items,used};
}

// Form a detail panel when selected countries are too close to distinguish
// or when a coloured island would disappear under the printed border.
export function insetPlans(targets, proj, width) {
  const groups=[];
  for (const entry of targets) {
    const close = groups.filter(g=>g.some(o=>Math.hypot(o.xy[0]-entry.xy[0],o.xy[1]-entry.xy[1])<5));
    for (const g of close) groups.splice(groups.indexOf(g),1);
    groups.push([entry,...close.flat()]);
  }
  const plans=[];
  for(const g of groups) {
    if (!g.some(o=>o.area < 0.65) && g.filter(o=>o.lab).length < 2) continue;
    const xs=g.map(o=>o.xy[0]), ys=g.map(o=>o.xy[1]);
    const x=(Math.min(...xs)+Math.max(...xs))/2, y=(Math.min(...ys)+Math.max(...ys))/2;
    const [lon,lat]=proj.invert([x,y]);
    const span=Math.max(Math.max(...xs)-Math.min(...xs),Math.max(...ys)-Math.min(...ys));
    const radius=Math.max(0.75*span,Math.sqrt(Math.max(...g.map(o=>o.area))),0.12);
    if(radius > Math.min(width/5,10)) continue;
    const d=radius*180/(Math.PI*proj.scale());
    let west=lon-d*1.25;
    if(west < -180) west+=360;
    plans.push({g,x,y,radius,bbox:[west,Math.max(-90,lat-d),west+d*2.5,Math.min(90,lat+d)]});
  }
  if(plans.length>6) mapError('crowdedMapLabels','확대도가 너무 많습니다. 대륙별로 나누어 그리세요.');
  return plans;
}

// Verify the finished scene independently of the input resolver. An empty
// projection, a legend swatch or a dot cannot stand in for a country's fill.
export function checkWorldOutput(spec, items) {
  const shapes = flattenShapes(items);
  const painted = new Set();
  const symbols = new Map();
  for (const it of shapes) {
    if (it.worldArea && Object.hasOwn(spec.classes ?? {}, it.name)) {
      const expected = CLASS_FILLS[spec.classes[it.name]];
      if (it.fill.k !== expected.k || it.fill.p !== expected.p || it.fill.gray !== expected.gray)
        mapError('invalidMapFill', it.name + '의 실제 채움과 지정한 단계가 다릅니다.');
      if (it.rings.some(r => r.length >= 3 && r.some(([x,y]) =>
          Math.max(Math.abs(x-r[0][0]),Math.abs(y-r[0][1])) >= 0.05))) painted.add(it.name);
    }
    if (it.t === 'text' && it.name === '기호 ' + it.str)
      symbols.set(it.str,(symbols.get(it.str) ?? 0)+1);
  }
  for (const name of Object.keys(spec.classes ?? {})) {
    if (!painted.has(name)) mapError('missingMapRegion', name + '을 인쇄할 수 없습니다. 지도 범위를 좁히세요.');
  }
  const labels = [...Object.values(spec.labels ?? {}), ...(spec.points ?? []).map(p=>p.label).filter(Boolean)];
  for (const sym of labels) {
    if (symbols.get(String(sym)) !== 1) mapError('missingMapLabel', '기호 ' + sym + '가 하나만 표시되는지 확인하세요.');
  }
}
