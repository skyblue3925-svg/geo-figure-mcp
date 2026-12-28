// 한글은 복합 경로를 지원하지 않아 외곽 링 하나/선분 하나가 편집 개체 하나다.
// 파일을 쓰기 전에 인쇄 단위와 원본 도형을 연결한다. 단위는 mm.
import { flattenShapes, bounds, printWidth } from './scene.js';

const unit = x => Math.round(x * 283.465);
export function hwpLayout(figure) {
  const objects = [];
  let left = 0, top = 0, right = 0, bottom = 0;
  function add(item, box, points) {
    const { x, y, w, h } = box;
    const X = unit(x), Y = unit(y), W = Math.max(1, unit(w)), H = Math.max(1, unit(h));
    left = Math.min(left, X);
    top = Math.min(top, Y);
    right = Math.max(right, X + W);
    bottom = Math.max(bottom, Y + H);
    objects.push({ item, points, x, y, X, Y, W, H });
  }
  for (const it of flattenShapes(figure.items)) {
    if (it.t === 'poly') {
      const start = objects.length;
      const areas = it.rings.map(ringArea);
      for (const [i, ring] of it.rings.entries()) {
        if (it.rings.some((outer, j) => areas[j] > areas[i] && inside(ring[0], outer))) continue;
        const box = bounds([{ t: 'line', pts: ring }]);
        if (box.w < 0.05 && box.h < 0.05 && !it.requiredArea) continue;
        const p = it.worldArea ? ring : simplifyLine(ring, 0.02);
        // 단순화로 삼각형조차 남지 않으면 원래 경계를 유지한다.
        const points = p.length < 3 ? ring : p;
        if (points.length >= 3) add(it, box, points);
      }
      if (objects.length === start && (it.requiredArea || areas.some(a => a > 0.0025))) {
        throw new Error('HWPX 출력 검산 오류 · 영역 소실 · ' + (it.name || '다각형'));
      }
    } else if (it.t === 'line') {
      const p = it.keepVertices ? it.pts : simplifyLine(it.pts);
      for (let i = 1; i < p.length; i++) {
        const points = [p[i - 1], p[i]];
        add(it.arrow && i < p.length - 1 ? { ...it, arrow: false } : it, bounds([{ t: 'line', pts: points }]), points);
      }
    } else if (it.t === 'text') {
      const width = Math.max(hwpTextWidth(it.str, it.size), printWidth(it.str, it.size));
      const tight = it.halo || it.box;
      const w = figure.paper && !tight ? Math.max(5,width+3) : tight ? width + 1.6 : width * 1.3 + 3, h = it.size * 0.3528 * 1.45;
      const dx = figure.paper && !tight ? width/2 : tight ? w / 2 - 0.3 : width * 0.46;
      const x = it.x - w / 2 + (it.anchor === 'l' ? dx : it.anchor === 'r' ? -dx : 0);
      const y = it.v === 't' ? it.y : it.v === 'b' ? it.y - h : it.y - h / 2;
      add(it, { x, y, w, h });
    } else if (it.t === 'rect' || it.t === 'ellipse') add(it, it);
    else throw new Error('HWPX 출력 검산 오류 · 지원하지 않는 도형');
  }
  // 개체를 두 번 그리지 않고 정수 좌표만 평행 이동한다.
  if (left || top) for (const obj of objects) { obj.X -= left; obj.Y -= top; }
  return { objects, originX:left, W: Math.max(unit(figure.w), right - left), H: Math.max(unit(figure.h), bottom - top) };
}
// 한글 글꼴(함초롬) 폭 어림 — 잘리지 않게 넉넉히
export const hwpTextWidth = (str, size) => [...String(str)].reduce((w, ch) => w + (/[ㄱ-힣一-鿿]/.test(ch) ? 1 : /[ ]/.test(ch) ? 0.4 : 0.62), 0) * size * 0.3528;

// 꺾은선 점 줄이기(거의 일직선인 점 제거) — 한글 선 개체 수를 줄인다
function simplifyLine(pts, tol = 0.05) {
  if (pts.length < 3) return pts;
  const keep = new Array(pts.length).fill(false); keep[0] = keep[pts.length - 1] = true;
  const st = [[0, pts.length - 1]];
  while (st.length) {
    const [a, b] = st.pop();
    let m = -1, md = tol;
    for (let i = a + 1; i < b; i++) {
      const [x, y] = pts[i], [x1, y1] = pts[a], [x2, y2] = pts[b];
      const d = Math.abs((y2 - y1) * x - (x2 - x1) * y + x2 * y1 - y2 * x1) / (Math.hypot(x2 - x1, y2 - y1) || 1);
      if (d > md) { md = d; m = i; }
    }
    if (m > 0) { keep[m] = true; st.push([a, m], [m, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}
const ringArea = (r) => Math.abs(r.reduce((a, p, i) => { const q = r[(i + 1) % r.length]; return a + p[0] * q[1] - q[0] * p[1]; }, 0) / 2);
export function inside([x, y], r) { let c = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const [xi, yi] = r[i], [xj, yj] = r[j]; if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c; } return c; }
