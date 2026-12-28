// 지도 → 장면 도형. 경계는 통계청 SGIS(한국)·Natural Earth(세계) 자료를 계산해 다각형으로 넣는다.
import { pointLayout } from './label-layout.js';
import { focusRegions, mapEdition, koreanPeriod, normalizeScope, resolveKoreanMap, mapError } from './korea.js';
import fs from 'node:fs';
import { resolveWorldMap, worldFrame, worldLetters, insetPlans, checkWorldOutput } from './world.js';
import { geoContains, geoArea, geoMercator, geoPath, geoDistance, geoGraticule } from 'd3-geo';
import { feature, merge } from 'topojson-client';
import { presimplify, simplify, quantile } from 'topojson-simplify';
import { shift, bounds, S, CLASS_FILLS, DEFAULT_STYLE, printWidth, textWidth, labelShape, LABEL_STYLES } from './scene.js';

const DATA = new URL('../data/', import.meta.url);
const cache = {};
const load = (f) => (cache[f] ||= JSON.parse(fs.readFileSync(new URL(f, DATA), 'utf8')));
const KEEP = { original: 1, high: 0.5, mid: 0.18, low: 0.05 };

function topo(file, detail) {
  const k = `${file}|${detail}`;
  if (cache[k]) return cache[k];
  const keep = KEEP[detail] ?? KEEP.mid;
  if (keep===1) return load(file);
  let t = structuredClone(load(file));
  if (keep < 1) { t = presimplify(t); t = simplify(t, quantile(t, keep)); }
  return (cache[k] = t);
}

// d3 geoPath 를 고리(ring) 목록으로 받는다 — 화면 밖 자르기·날짜변경선 처리를 d3 에 맡긴다
function rings(path, geo) {
  const out = [];
  let cur = null;
  path.context({
    moveTo(x, y) { cur = [[x, y]]; out.push(cur); },
    lineTo(x, y) { cur.push([x, y]); },
    closePath() {},
    arc() {},
  })(geo);
  if (out.some(r => r.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y))))
    mapError('invalidMapGeometry', '지도에 비정상 좌표가 있습니다.');
  return out.filter((r) => r.length > 2 && Math.abs(area(r)) > 1e-12);
}
const lines = (path, geo) => { const out = []; let cur; path.context({ moveTo(x, y) { cur = [[x, y]]; out.push(cur); }, lineTo(x, y) { cur.push([x, y]); }, closePath() {}, arc() {} })(geo); return out.filter((r) => r.length > 1); };

// 다각형 안에서 가장 넓은 자리(pole of inaccessibility) — 기호를 지역 한가운데에 둔다
function polylabel(rs) {
  if (!rs.length) mapError('missingMapLabel', '기호 또는 흐름선의 지역이 화면을 벗어났습니다.');
  const outer = rs.reduce((a, r) => (Math.abs(area(r)) > Math.abs(area(a)) ? r : a), rs[0]);
  const xs = outer.map((p) => p[0]), ys = outer.map((p) => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  let best = [(x0 + x1) / 2, (y0 + y1) / 2], bd = -Infinity;
  const own = rs.filter((r) => r === outer || inside(r[0], outer));
  const score = (p) => (inside(p, outer) && !own.some((r) => r !== outer && inside(p, r)) ? Math.min(...own.map((r) => segDist(p, r))) : -1);
  let step = Math.max(x1 - x0, y1 - y0) / 12;
  if (!(step > 1e-10)) mapError('invalidMapGeometry', '기호를 배치할 수 없는 경계입니다.');
  let cx = best[0], cy = best[1], span = Math.max(x1 - x0, y1 - y0) / 2;
  for (let it = 0; it < 4; it++) {
    for (let x = cx - span; x <= cx + span; x += step) for (let y = cy - span; y <= cy + span; y += step) {
      const d = score([x, y]);
      if (d > bd) { bd = d; best = [x, y]; }
    }
    cx = best[0]; cy = best[1]; span = step * 1.5; step /= 4;
  }
  if (bd < 0) mapError('missingMapLabel', '지역 내부에 기호를 배치하지 못했습니다.');
  return best;
}
const area = (r) => r.reduce((a, p, i) => { const q = r[(i + 1) % r.length]; return a + p[0] * q[1] - q[0] * p[1]; }, 0) / 2;
function inside([x, y], r) { let c = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const [xi, yi] = r[i], [xj, yj] = r[j]; if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c; } return c; }
function segDist([px, py], r) {
  let m = Infinity;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [ax, ay] = r[j], [bx, by] = r[i], dx = bx - ax, dy = by - ay;
    // A segment farther away on either axis cannot improve the current distance.
    if ((ax<px-m && bx<px-m) || (ax>px+m && bx>px+m) ||
        (ay<py-m && by<py-m) || (ay>py+m && by>py+m)) continue;
    const t = dx || dy ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy))) : 0;
    m = Math.min(m, Math.hypot(px - ax - t * dx, py - ay - t * dy));
  }
  return m;
}

// 한국 지역 목록: level 'sido' | 'sigungu'
// edition: '2026'(2026년 7월~, 16개 시·도) | '2025'(17개 시·도, 그 이전 자료용)
// 공유 호를 따로 교체하면 시·군·구 사이에 틈이 생기므로 한 판 전체를 함께 복구한다.
function safeTopology(edition, detail) {
  const key = 'safe|' + edition + '|' + detail;
  if (cache[key]) return cache[key];
  const file = 'korea-sigungu-' + edition + '.json';
  const original = load(file);
  const areas = t => feature(t, t.objects.sigungu).features.map(geoArea);
  const base = areas(original);
  if (!base.every(a => a > 0 && a < 2 * Math.PI)) mapError('invalidMapGeometry', '원본 행정구역 경계의 면적 또는 방향이 잘못되었습니다.');
  const levels = ['low', 'mid', 'high', 'original'];
  for (const level of levels.slice(levels.indexOf(detail))) {
    const t = topo(file, level);
    // 구면 다각형이 뒤집히거나 원본 대비 면적이 10% 넘게 변하면 정밀도를 높인다.
    if (areas(t).every((a, i) => Math.abs(a / base[i] - 1) <= 0.1)) return (cache[key] = t);
  }
  mapError('invalidMapGeometry', '행정구역 경계를 복구할 수 없습니다.');
}

function koreaFeatures(level, detail, edition, period) {
  if (!['sido', 'sigungu'].includes(level)) mapError('invalidMapLevel', '행정구역 단위는 sido 또는 sigungu입니다.');
  const date = koreanPeriod(period);
  const beforeMove = !!date && date < 202307;
  const key = ['features', level, detail, edition, beforeMove].join('|');
  if (cache[key]) return cache[key];
  let t = safeTopology(edition, detail);
  if (beforeMove) {
    t = structuredClone(t);
    const gunwi = t.objects.sigungu.geometries.find(g => g.properties.name === '군위군');
    gunwi.properties.short = '경북';
  }
  return (cache[key] = regionsFromTopology(t, level));
}
function regionsFromTopology(t, level) {
  const obj = t.objects.sigungu;
  if (level === 'sigungu') return feature(t, obj).features.map((f) => ({ name: f.properties.name, sido: f.properties.short, full: `${f.properties.short} ${f.properties.name}`, geo: f }));
  const by = new Map();
  for (const g of obj.geometries) { const k = g.properties.short; if (!by.has(k)) by.set(k, []); by.get(k).push(g); }
  return [...by].map(([k, gs]) => ({ name: k, sido: k, full: k, geo: { type: 'Feature', properties: { name: k }, geometry: merge(t, gs) } }));
}
// Use one unmodified topology for the whole panel, including all shared borders.
function worldFeatures(wide) {
  const file = wide ? 'countries-110m.json' : 'countries-50m.json';
  const key = 'features|' + file;
  if (!cache[key]) {
    const t = load(file);
    cache[key] = feature(t, t.objects.countries).features.map(geo => {
      const name = geo.properties.name;
      const size = geoArea(geo);
      if (!(size > 0 && size < 2 * Math.PI)) mapError('invalidMapGeometry', name + '의 경계 방향이나 면적이 잘못되었습니다.');
      return { name, full:name, id:geo.id, geo };
    });
  }
  return cache[key];
}

export function listRegions({ region = 'korea', level = 'sido', within, edition, period } = {}) {
  if (region === 'korea') {
    const features = koreaFeatures(level, 'high', mapEdition(edition, period), period);
    return focusRegions(features, normalizeScope(within)).map(f => f.full);
  }
  return worldFeatures(false).map((f) => f.name).sort();
}

function checkMapKeys(spec) {
  const symbols = new Set();
  for (const label of [...Object.values(spec.labels ?? {}), ...(spec.points ?? []).map(p => p.label).filter(v => v != null)]) {
    const symbol = String(label ?? '').trim();
    if (!symbol) mapError('missingMapLabel', '빈 지도 기호가 있습니다.');
    if (symbols.has(symbol)) mapError('duplicateMapLabel', '지도 기호 중복 ' + symbol);
    symbols.add(symbol);
  }
  const legend = spec.legend;
  if (legend != null && (!Array.isArray(legend) || legend.length > CLASS_FILLS.length))
    mapError('invalidMapLegend', '지도 범례는 최대 ' + CLASS_FILLS.length + '단계입니다.');
  for (const [name, index] of Object.entries(spec.classes ?? {})) {
    if (!Number.isInteger(index) || !CLASS_FILLS[index] || (legend && index >= legend.length))
      mapError('invalidMapClass', name + '의 단계 ' + index + '에 해당하는 색 또는 범례가 없습니다.');
  }
}

// spec: { region:'korea'|'world', level, within:['경기'], bbox:[lon0,lat0,lon1,lat1], detail,
//         classes:{지역: 단계번호}, legend:[단계 라벨], labels:{지역:'A'}, points:[{label,lon,lat,name?}],
//         flows:[{from,to,value}], graticule: 10, width }
// 같은 요청 안에서 검산과 배치가 같은 투영·정규화 결과를 사용한다.
// 다른 요청이나 스타일로 넘기지 않는다. 배치할 때 shift는 원본을 수정하지 않는다.
export function requestMaps(style) {
  const cache = new WeakMap();
  return spec => {
    if (!cache.has(spec)) cache.set(spec, renderMap(spec, style));
    return cache.get(spec);
  };
}

export function makeMap(spec, st) {
  return renderMap(spec, st).items;
}

// 전도에서만 가까운 관측점 묶음을 분리한다. 원래 위치는 사각형, 실제 기호는 확대도에 한 번만 표시한다.
function pointInsets(points,proj,plans) {
  const remaining=new Set(points);
  for(const seed of points){
    if(!remaining.has(seed)) continue;
    const nearby=[seed];
    for(let i=0;i<nearby.length;i++){
      const {xy:[x,y]}=nearby[i];
      for(const other of remaining){
        if(other===seed) continue;
        if(Math.hypot(x-other.xy[0],y-other.xy[1])<4){
          nearby.push(other);
          remaining.delete(other);
        }
      }
    }
    if(nearby.length===1) continue;
    remaining.delete(seed);
    const xs=nearby.map(t=>t.p.lon), ys=nearby.map(t=>t.p.lat);
    const lon=(Math.max(...xs)+Math.min(...xs))/2, lat=(Math.max(...ys)+Math.min(...ys))/2;
    const half=Math.max(4,(Math.max(...xs)-Math.min(...xs))*0.7,(Math.max(...ys)-Math.min(...ys))*0.875);
    const west=Math.max(-180,Math.min(180-half*2,lon-half));
    const north=Math.min(90,Math.max(-90+half*1.6,lat+half*0.8));
    const bbox=[west,north-half*1.6,west+2*half,north];
    const [x,y]=proj([west+half,north-half*0.8]);
    plans.push({points:nearby.map(t=>t.p),g:[],x,y,radius:proj.scale()*half*0.8*Math.PI/180,bbox});
  }
  return [...remaining];
}

export function renderMap(spec, st = DEFAULT_STYLE, inset = false) {
  const LS = LABEL_STYLES.includes(spec.labelStyle) ? spec.labelStyle : (spec.labelBox ? 'box' : 'halo');
  let W = spec.width ?? st.width;
  let detail = spec.detail || 'mid';
  if (!['low', 'mid', 'high'].includes(detail)) mapError('invalidMapDetail', '지도 정밀도를 확인하세요.');
  if (spec.bbox != null) {
    const box = spec.bbox;
    if (!Array.isArray(box) || box.length !== 4 || !box.every(Number.isFinite) ||
        (spec.region !== 'world' && box[0] >= box[2]) || box[1] >= box[3] || box[1] < -90 || box[3] > 90)
      mapError('invalidMapBounds', '지도 범위는 [서경, 남위, 동경, 북위] 순으로 지정하세요.');
  }
  if (!['world', 'korea'].includes(spec.region ?? 'korea')) mapError('invalidMapRegion', '지도는 korea 또는 world로 지정하세요.');
  const isKorea = (spec.region ?? 'korea') === 'korea';
  let H0 = spec.height ?? W * 1.1;
  if (![W, H0].every(n => Number.isFinite(n) && n > 0)) mapError('invalidMapBounds', '지도 크기를 확인하세요.');
  let feats, focus, frame;
  if (isKorea) {
    spec = { ...spec, edition: mapEdition(spec.edition, spec.period), within: normalizeScope(spec.within) };
    if (spec.within || spec.bbox) detail = 'original';
    feats = koreaFeatures(spec.level ?? 'sido', detail, spec.edition, spec.period);
    focus = focusRegions(feats, spec.within);
    spec = resolveKoreanMap(spec, focus);
  } else {
    spec = resolveWorldMap(spec, worldFeatures(false));
    frame = worldFrame(spec.bbox, W, H0);
    W = frame.width;
    H0 = frame.height;
    const targets = [...Object.keys(spec.classes ?? {}), ...Object.keys(spec.labels ?? {}),
      ...(spec.flows ?? []).flatMap(f => [f.from, f.to])];
    const wide = !spec.bbox && targets.every(n => worldFeatures(true).some(f => f.full === n));
    feats = worldFeatures(wide);
    focus = feats;
  }
  checkMapKeys(spec);
  const proj = frame?.proj ?? geoMercator();
  if (isKorea && spec.bbox) {
    const [a, b, c, d] = spec.bbox;
    proj.fitExtent([[0, 0], [W, H0]], { type: 'Polygon', coordinates: [[[a, b], [a, d], [c, d], [c, b], [a, b]]] });
  } else if (isKorea) proj.fitExtent([[0, 0], [W, H0]], { type: 'FeatureCollection', features: focus.map((f) => f.geo) });
  // 실제 높이: 초점 지역 범위에 맞춰 자른다
  const pth = geoPath(proj);
  const fb = frame || spec.bbox ? [[0, 0], [W, H0]] : pth.bounds({ type: 'FeatureCollection', features: focus.map((f) => f.geo) });
  const H = Math.min(H0, fb[1][1] + 1);
  if (![proj.scale(), ...proj.translate(), H].every(Number.isFinite) || H <= 0) mapError('invalidMapBounds', '지도의 투영 좌표가 유효하지 않습니다.');
  proj.clipExtent([[0, 0], [W, H]]);
  const path = geoPath(proj);

  const items = [];

  const areas = [], labels = [], visible = new Map();
  const inFocus = new Set(focus);
  for (const f of feats) {
    const rs = rings(path, f.geo);
    if (!rs.length) continue;
    visible.set(f.full, { f, rs });
    const ci = spec.classes?.[f.full];
    const fill = ci != null ? CLASS_FILLS[ci] : { k: 'solid', gray: '#FFFFFF' };
    const shape = S.poly(rs, { fill, stroke: inFocus.has(f) ? 0.2 : 0.12, name: f.full });
    if (!isKorea) shape.worldArea = true;
    if (ci != null || spec.labels?.[f.full]) shape.requiredArea = true;
    areas.push(shape);
  }
  if (isKorea && !focus.some(f => visible.has(f.full))) mapError('invalidMapBounds', '선택한 행정구역이 지도에 없습니다.');
  for (const name of Object.keys(spec.classes ?? {})) {
    if (!visible.has(name)) mapError('missingMapRegion', name + '의 색칠 영역이 지도 밖입니다. 범위를 넓히세요.');
  }
  // HWPX polygons cannot carry holes. Paint the containing country first.
  if (!isKorea) {
    const sizes = new Map(areas.map(a => [a, Math.max(...a.rings.map(r => Math.abs(area(r))))]));
    areas.sort((a,b) => sizes.get(b) - sizes.get(a));
  }
  items.push(S.group(isKorea ? '행정 구역' : '국가', areas));
  if (!isKorea && spec.graticule !== 0) {
    const step = spec.graticule ?? (frame.span > 150 ? 30 : 10);
    if (!(Number.isFinite(step) && step >= 0.1 && step <= 180)) mapError('invalidMapGrid', '경위선 간격을 확인하세요.');
    items.push(worldGrid(path, step, st));
  }
  const isSigungu = spec.level === 'sigungu';
  if (isKorea && (isSigungu || spec.within?.length)) {
    const sidos = isSigungu ? koreaFeatures('sido', detail, spec.edition, spec.period) : feats;
    const selected = new Set(spec.within);
    const context = isSigungu ? sidos.filter((f) => !selected.has(f.name)).flatMap((f) =>
      rings(path, f.geo).map((r) => S.line([...r, r[0]], { stroke: 0.4, name: `${f.name} 경계` }))) : [];
    // 같은 시·도의 시·군·구를 합친 경계를 위에 그려 내부 경계와 구분한다.
    const outlines = sidos.filter((f) => selected.has(f.name)).flatMap((f) => {
      const style = { stroke: 0.7, name: `${f.name} 경계` };
      if (!spec.bbox) return rings(path, f.geo).map((r) => S.poly([r], style));
      // 잘린 면을 닫으면 지도 틀이 경계처럼 보일 수 있으므로 원래 경계선만 자른다.
      const { type, coordinates } = f.geo.geometry;
      const boundary = { type: 'MultiLineString', coordinates: type === 'Polygon' ? coordinates : coordinates.flat() };
      return lines(path, boundary).filter((pts) => pts.some(([x, y]) => x !== pts[0][0] || y !== pts[0][1])).map((pts) => S.line(pts, style));
    });
    items.push(S.group('시·도 경계', [...context, ...outlines]));
  }
  const anchors = new Map();
  function anchor(name) {
    if (anchors.has(name)) return anchors.get(name);
    const region = visible.get(name);
    if (!region) mapError('missingMapLabel', name + ' 기호가 지도 밖입니다.');
    const { f, rs } = region;
    const xy = polylabel(rs);
    if (!isKorea && !geoContains(f.geo,proj.invert(xy)))
      mapError('invalidMapAnchor', name + '의 기호가 원본 국경 밖입니다. 범위를 넓히세요.');
    const entry = {name, xy, lab:spec.labels?.[name], area:Math.max(...rs.map(r => Math.abs(area(r)))),
      clearance: Math.min(...rs.map(r => segDist(xy,r)))};
    anchors.set(name,entry);
    return entry;
  }
  const entries = Object.keys(spec.labels ?? {}).map(anchor);
  const whole = isKorea ? !spec.within : frame.span > 60;
  const scale = (spec.scaleBar ?? !whole) ? scaleBar(proj,W,H,st) : null;
  const legend = spec.legend?.length ? (spec.within || spec.bbox ? rowLegend(spec.legend,H+(scale?7:0),st) : classLegend(spec.legend,W,H,st)) : null;
  const plans = [];
  if (!isKorea && !inset) {
    for (const n of Object.keys(spec.classes ?? {})) {
      if (!anchors.has(n) && visible.get(n).rs.every(r=>Math.abs(area(r))<0.65)) anchor(n);
    }
    plans.push(...insetPlans([...anchors.values()],proj,W));
  }
  // 지점 기호: 서로 겹치면 오른쪽 위 → 오른쪽 아래 → 왼쪽 위 → 왼쪽 아래 → 위 → 아래 순으로 비켜 놓는다
  const placed = [];
  let pts = (spec.points || []).map((p) => ({ p, xy: proj([p.lon, p.lat]) })).filter((x) => x.xy);
  for (const { p, xy: [x, y] } of pts) {
    if (![p.lon, p.lat, x, y].every(Number.isFinite) || Math.abs(p.lat) > 90 || Math.abs(p.lon) > 180 || x < -1e-7 || x > W+1e-7 || y < -1e-7 || y > H+1e-7)
      mapError('invalidMapPoint', '지도 범위를 벗어나거나 잘못된 지점 ' + (p.label ?? p.name ?? ''));
  }
  if(!isKorea && !inset && !spec.bbox && pts.length>1) pts=pointInsets(pts,proj,plans);
  const pins=pts.map(({p,xy:[x,y]},i)=>({x,y,r:0.8,label:p.label??i+1}));
  const {scale:dotScale}=pointLayout(pins);
  const dots = pts.map(({ xy }) => [xy[0] - 1, xy[1] - 1, xy[0] + 1, xy[1] + 1]);
  {
    const occupied = [scale,legend].filter(Boolean).map(item=>{
      const {x,y,w,h}=bounds([item]);
      return [x,y,x+w,y+h];
    });
    const enlarged = new Set(plans.flatMap(p=>p.g));
    const result = worldLetters(entries.filter(e=>!enlarged.has(e)),W,H,st.size+1,LS,[...dots,...occupied],areas);
    labels.push(...result.items);
    placed.push(...result.used.slice(dots.length));
  }
  for (const [idx,{ p, xy }] of pts.entries()) {
    const g = [S.dot(xy[0], xy[1], 0.8*dotScale, { name: '점' })];
    g[0].pointLabel=String(p.label ?? idx+1);
    if (p.label) {
      const w = printWidth(p.label, st.size + 1) + 1.8;
      const h = Math.max((st.size + 1) * 0.3528 * 1.45, LS === 'circle' ? w : 0);
      const tries = [[1.3, -1.6, 'l'], [1.3, 1.8, 'l'], [-1.3, -1.6, 'r'], [-1.3, 1.8, 'r'], [0, -2.8, 'c'], [0, 3, 'c'], [2.6, -3.2, 'l'], [-2.6, 3.4, 'r']];
      let pick = null;
      for (const t of tries) {
        const x0 = t[2] === 'l' ? xy[0] + t[0] : t[2] === 'r' ? xy[0] + t[0] - w : xy[0] - w / 2, y0 = xy[1] + t[1] - h / 2;
        const box = [x0, y0, x0 + w, y0 + h];
        const conflicts = o => box[0] < o[2] && box[2] > o[0] && box[1] < o[3] && box[3] > o[1];
        if (x0 < 0 || y0 < 0 || x0+w > W || y0+h > H) continue;
        if (!placed.some(conflicts) && !dots.some((o,j)=>idx!==j && conflicts(o))) { pick = t; placed.push(box); break; }
      }
      if (!pick) mapError('crowdedMapLabels', '지점 기호 ' + p.label + '의 공간이 부족합니다. 범위를 조정하세요.');
      g.push(labelShape(xy[0] + pick[0], xy[1] + pick[1], p.label, { size: st.size + 1, bold: true, anchor: pick[2] }, LS));
    }
    labels.push(S.group(`지점 ${p.label || p.name || ''}`, g));
  }
  if (spec.flows?.length) {
    const vmax = Math.max(...spec.flows.map((f) => +f.value));
    const pt = n => anchor(n).xy;
    const arrows = spec.flows.map((fl) => {
      const [a, b] = [pt(fl.from), pt(fl.to)];
      const dx = b[0] - a[0], dy = b[1] - a[1], d = Math.hypot(dx, dy), k = Math.min(2.5, d * 0.2) / d;
      if (!d || !Number.isFinite(+fl.value) || +fl.value < 0 || !(vmax > 0)) mapError('invalidMapFlow', '흐름의 두 지역과 수치를 확인하세요.');
      return S.line([[a[0] + dx * k, a[1] + dy * k], [b[0] - dx * k, b[1] - dy * k]], { stroke: 0.3 + 1.5 * (+fl.value / vmax), arrow: true, name: `흐름 ${fl.from}→${fl.to}` });
    });
    items.push(S.group('흐름 화살표', arrows));
  }
  items.push(S.group('기호', labels));
  if (scale) {
    const band=bounds([scale]);
    if (band.y<H+0.45 || (legend && spec.bbox && bounds([legend]).y<band.y+band.h+0.45))
      mapError('scaleClearance','축척과 지도 또는 범례 사이의 여백이 부족합니다.');
    items.push(scale);
  }
  if (legend) items.push(legend);
  if (plans.length) {
    const columns = Math.max(1,Math.min(plans.length,Math.floor(W/42)));
    const cell = Math.min(76,W/columns);
    const top = H + (legend && spec.bbox ? 12 : 7) + (scale ? 7 : 0);
    for (const [i,{g,x,y,radius,bbox,points}] of plans.entries()) {
      const title = plans.length === 1 ? '확대' : '확대 ' + (i+1);
      const panel = renderMap({region:'world',width:cell-3,height:(cell-3)*0.8,bbox,points,
        classes:Object.fromEntries(g.filter(e=>spec.classes?.[e.name]!=null).map(e=>[e.name,spec.classes[e.name]])),
        labels:Object.fromEntries(g.filter(e=>e.lab).map(e=>[e.name,e.lab])),
        graticule:0,scaleBar:false,labelStyle:LS},st,true);
      const left = (W-cell*columns)/2 + (i%columns)*cell + 1.5;
      const row = top + Math.floor(i/columns)*(cell*0.8+8);
      const width=cell-3, height=width*0.8;
      const r = points ? radius : Math.max(radius,1.5);
      items.push(S.rect(x-r*1.25,y-r,r*2.5,r*2,{stroke:0.3,name:title+' 위치'}));
      if(plans.length>1) items.push(S.text(x,y-r-1.7,String(i+1),{size:st.small,halo:true}));
      items.push(S.group(title,[S.text(left+width/2,row-2.5,title,{size:st.small}),
        ...shift(panel.items,left,row),S.rect(left,row,width,height,{stroke:0.25,name:'확대도 테두리'})]));
    }
  }
  if (!isKorea) checkWorldOutput(spec, items);
  return { spec, items };
}

function worldGrid(path, step, st) {
  const grid = [], meridians = [], parallels = [];
  for (const line of geoGraticule().step([step, step]).lines()) {
    const [first, second] = line.coordinates;
    const meridian = first[0] === second[0];
    const angle = +first[meridian ? 0 : 1].toFixed(8);
    const segments = lines(path, line);
    if (!segments.length) continue;
    const points = segments.flat();
    const x = Math.min(...points.map((p) => p[0]));
    const y = Math.min(...points.map((p) => p[1]));
    const suffix = angle === 0 || Math.abs(angle) === 180 ? '' : meridian ? (angle < 0 ? 'W' : 'E') : (angle < 0 ? 'S' : 'N');
    const label = Math.abs(angle) + '°' + suffix;
    const size = st.small;
    if (meridian) {
      meridians.push({ angle, at: x, span: printWidth(label, size), item: S.text(x, y - 1.2, label, { size, v: 'b', name: '경도 눈금' }) });
    } else {
      parallels.push({ angle, at: y, span: size * 0.3528 * 1.25, item: S.text(x - 1.2, y, label, { size, anchor: 'r', name: '위도 눈금' }) });
    }
    for (const pts of segments) grid.push(S.line(pts, { stroke: 0.25, dash: 'sysDash', gray: '#707070', name: '위·경도선' }));
  }
  // 눈금 글자가 겹치면 적도와 본초 자오선에 가까운 눈금을 우선한다.
  for (const ticks of [meridians, parallels]) {
    const placed = [];
    // 한 칸씩 건너뛰어야 할 때 0°, 60°, 120°처럼 일정한 간격을 우선한다.
    const sparse = ticks.some((t,i) => i && Math.abs(t.at-ticks[i-1].at) < (t.span+ticks[i-1].span)/2 + 0.45);
    const priority = t => sparse && Math.abs(t.angle / (2*step) - Math.round(t.angle / (2*step))) > 1e-6 ? 1 : 0;
    ticks.sort((a, b) => priority(a)-priority(b) || Math.abs(a.angle) - Math.abs(b.angle));
    for (const tick of ticks) {
      if (placed.some((p) => Math.abs(p.at - tick.at) < (p.span + tick.span) / 2 + 0.45)) continue;
      placed.push(tick);
      grid.push(tick.item);
    }
  }
  return S.group('위·경도선과 눈금', grid);
}

function scaleBar(proj, W, H, st) {
  // 거리는 원래 지도 안에서 측정하고 표시는 지도 밖의 전용 띠에 둔다.
  const y = H - 3, x0 = 3;
  const a = proj.invert([x0, y]), b = proj.invert([x0 + 10, y]);
  const kmPer10 = (geoDistance(a, b) * 6371);
  const nice = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000].find((v) => (v / kmPer10) * 10 >= 8) || 1000;
  const len = (nice / kmPer10) * 10;
  const base=H+5.5;
  return S.group('축척', [
    S.line([[x0, base - 1], [x0, base], [x0 + len, base], [x0 + len, base - 1]], { stroke: 0.3, name: '축척 막대' }),
    S.text(x0, base - 2.5, '0', { size: st.small - 1, name:'축척 숫자' }), S.text(x0 + len, base - 2.5, `${nice}km`, { size: st.small - 1, name:'축척 숫자' }),
  ]);
}
function rowLegend(labels, H, st) {
  const items = [];
  let x = 0;
  labels.forEach((l, i) => {
    items.push(S.rect(x, H + 2, 3.2, 2.8, { fill: CLASS_FILLS[i], stroke: 0.2, name: `범례 칸 ${l}` }));
    items.push(S.text(x + 5, H + 3.4, l, { size: st.small, anchor: 'l', name: `범례 ${l}` }));
    x += 5 + Math.max(printWidth(l,st.small),textWidth(l,st.small)) + 3;
  });
  return S.group('범례', items);
}
function classLegend(labels, W, H, st) {
  const items = [];
  const lw = Math.max(...labels.map((l) => textWidth(l, st.small))) + 6;
  labels.forEach((l, i) => {
    const y = H - 4 - (labels.length - 1 - i) * 4;
    items.push(S.rect(W - lw - 1, y - 1.4, 3.2, 2.8, { fill: CLASS_FILLS[i], stroke: 0.2, name: `범례 칸 ${l}` }));
    items.push(S.text(W - lw + 4.2, y, l, { size: st.small, anchor: 'l', name: `범례 ${l}` }));
  });
  return S.group('범례', items);
}
