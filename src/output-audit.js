import { printPaper } from './print-geometry.js';
// 생성 직후의 바이트만 검사한다. 사용자 파일이나 외부 경로는 열지 않는다.
import { labelIssue } from './label-layout.js';
import { unzipSync } from 'fflate';
import { SaxesParser } from 'saxes';
import { bounds, flattenShapes, shift, printWidth } from './scene.js';
import { hwpLayout, inside } from './hwp-layout.js';

const u = x => Math.round(x * 283.465);
const e = x => Math.round(x * 36000);
const decoder = new TextDecoder('utf-8', { fatal: true });
const hwpPatterns = { slash:'SLASH', backslash:'BACK_SLASH', cross:'CROSS', diagcross:'CROSS_DIAGONAL', horz:'HORIZONTAL', vert:'VERTICAL' };
const pptPatterns = { slash:'wdUpDiag', backslash:'wdDnDiag', cross:'smGrid', diagcross:'openDmnd', horz:'narHorz', vert:'narVert', dots:'pct20' };

function inspect(bytes, format, select, check) {
  let where = '';
  const at = (page, index) => { where = ' · ' + page + '번 그림' + (index ? ' · ' + index + '번 개체' : ''); };
  function require(ok, reason) {
    if (!ok) throw Object.assign(new Error(format + ' 출력 검산 오류' + where + ' · ' + reason), { code: 'invalidDocumentOutput' });
  }
  try {
    const parts = unzipSync(bytes, { filter: f => select.test(f.name) });
    function parse(path, open, close, text, pathData) {
      require(parts[path], '필수 구성 누락 ' + path);
      const parser = new SaxesParser();
      parser.on('doctype', () => require(false, '허용되지 않은 XML 선언'));
      parser.on('opentag', t => open(t.name, t.attributes));
      if (close) parser.on('closetag', t => close(t.name));
      if (text) parser.on('text', text);
      const xml = decoder.decode(parts[path]);
      let from = 0;
      if (pathData) {
        let pos;
        const ppt = format === 'PPTX';
        while ((pos = xml.indexOf(ppt ? '<a:path ' : '<hc:pt ', from)) !== -1) {
          const start = ppt ? xml.indexOf('>', pos) + 1 : pos;
          require(start >= pos && start > from, '경로 구조');
          parser.write(xml.slice(from, start));
          from = pathData(xml, start);
        }
      }
      parser.write(xml.slice(from)).close();
      delete parts[path];
    }
    check(parse, require, at, Object.keys(parts));
  } catch (err) {
    if (err.code === 'invalidDocumentOutput') throw err;
    require(false, '압축 파일 또는 XML 손상');
  }
}

function paint(item, hwp) {
  if (item.t === 'text') return item.box || (hwp && item.halo) ? '#FFFFFF' : '';
  const f = item.fill;
  if (!f || f.k === 'none') return '';
  const pattern = hwp ? hwpPatterns[f.p] || 'SLASH' : pptPatterns[f.p] || 'wdUpDiag';
  return (f.gray || '#FFFFFF').toUpperCase() + (f.k === 'solid' ? '' : pattern);
}

// 한글은 구멍을 표현하지 못한다. 앞서 그린 국가의 주 영역을 나중에 칠하는
// 다른 국가가 완전히 덮는지 확인한다. 작은 섬부터 전수 쌍 비교하지 않는다.
function checkEnclaves(objects, require) {
  const main = new Map();
  for (const o of objects) {
    if (!o.item.worldArea) continue;
    const old = main.get(o.item);
    if (!old || o.W * o.H > old.W * old.H) main.set(o.item, o);
  }
  const seen = [];
  for (const o of objects) {
    if (!o.item.worldArea) continue;
    if (o.item.fill?.k !== 'none') for (const small of seen) {
      if (small.item === o.item || small.X < o.X || small.Y < o.Y ||
          small.X + small.W > o.X + o.W + 1 || small.Y + small.H > o.Y + o.H + 1) continue;
      if (small.points.every(p => inside(p, o.points))) require(false, small.item.name + ' 영역 가림');
    }
    if (main.get(o.item) === o) seen.push(o);
  }
}

const hpShape = new Set(['hp:polygon', 'hp:line', 'hp:rect']);
export function verifyHwpx(bytes, figs, opts = {}, layouts = figs.map(hwpLayout)) {
  inspect(bytes, 'HWPX', /^Contents\/(?:section\d+\.xml|header\.xml|content\.hpf)$/, (parse, require, at, names) => {
    require(names.length === 3, '본문 수');
    let section = false, linked = false;
    parse('Contents/content.hpf', (n, a) => {
      if (n === 'opf:item' && a.id === 'section0' && a.href === 'Contents/section0.xml') section = true;
      if (n === 'opf:itemref' && a.idref === 'section0') linked = true;
    });
    require(section && linked, '본문 연결');
    const fonts = new Map();
    parse('Contents/header.xml', (n, a) => { if (n === 'hh:charPr') fonts.set(a.id, a); });
    const paper=printPaper(figs,opts);
    const landscape = !paper && layouts.some(l => l.W > 59528 - 2 * u(20));
    const q = opts.question;
    const titles = figs.flatMap(f => [q?.stem ?? f.title ?? '', ...(q?.caption ? [q.caption] : [])]);
    const choices = q ? q.choices.map((s,i) => '①②③④⑤'[i] + ' ' + s) : [];
    const body = [];
    let breaks = 0, page = 0, layout, index, obj, objFlags, item, points, fill, flags, label, reading, table = false, pageSize = false;
    parse('Contents/section0.xml', (n, a) => {
      if (paper && n==='hp:p' && a.pageBreak==='1') breaks++;
      if (paper && n==='hp:margin' && a.header!=null) require(['left','right','top','bottom'].every(k=>+a[k]===u(10)), '시험지 여백');
      if (n === 'hp:pagePr') {
        pageSize = +a.width === (paper?u(paper.w):59528) && +a.height === (paper?u(paper.h):84186) && a.landscape === (landscape ? 'NARROWLY' : 'WIDELY');
      }
      if (n === 'hp:tbl') table = true;
      if (n === 'hp:pic' || n === 'hp:ole') require(false, '예상하지 않은 이미지 개체');
      if (n === 'hp:t' && !table) { reading = true; label = ''; }
      if (n === 'hp:container') {
        at(++page);
        require(!layout && layouts[page - 1] && a.groupLevel === '0' && a.lock === '0', '그림 묶음');
        layout = layouts[page - 1];
        if (paper) require(breaks===page-1 && layout.originX>=-u(4) && layout.W+layout.originX<=u(paper.width+4) && layout.H<=u(paper.height+1), '시험지 쪽 나눔 또는 인쇄 영역');
        else require(layout.W <= (landscape ? 84186 : 59528) - 2 * u(20) &&
          layout.H <= (landscape ? 59528 : 84186) - 2 * u(15) - u(5) - u(7), '그림이 인쇄 영역을 벗어납니다. 크기를 줄이세요.');
        const conflict = !paper && labelIssue(figs[page-1].items);
        require(!conflict, conflict?.message);
        checkEnclaves(layout.objects, require);
        index = 0;
        flags = new Set();
      }
      if (!layout) return;
      if (hpShape.has(n)) {
        at(page, ++index);
        require(!obj && layout.objects[index - 1] && a.groupLevel === '1' && a.lock === '0', '도형 수 또는 묶음 깊이');
        obj = layout.objects[index - 1];
        item = obj.item;
        require(n === (item.t === 'poly' ? 'hp:polygon' : item.t === 'line' ? 'hp:line' : 'hp:rect'), '도형 순서 또는 종류');
        if (n === 'hp:rect') require(a.ratio === (item.t === 'ellipse' ? '50' : '0'), '기호 모양');
        points = 0;
        fill = '';
        objFlags = new Set();
      }
      if (n === 'hp:orgSz' || n === 'hp:sz') {
        const ref = obj || layout;
        require(+a.width === ref.W && +a.height === ref.H, '도형 크기');
        (obj ? objFlags : flags).add(n);
      }
      if (n === 'hp:pos') {
        if(paper) require(a.vertRelTo==='PAPER' && a.horzRelTo==='PAPER' && a.flowWithText==='0' &&
          +a.vertOffset===u(18) && +a.horzOffset===u(10)+layout.originX, '인쇄 위치');
        else require(a.vertOffset === '0' && a.horzOffset === '0', '그림 위치');
        flags.add(n);
      }
      if (n === 'hc:scaMatrix' || n === 'hc:rotMatrix' || n === 'hc:transMatrix') {
        require(a.e1 === '1' && a.e2 === '0' && a.e4 === '0' && a.e5 === '1' &&
          +a.e3 === (n === 'hc:transMatrix' && obj ? obj.X : 0) && +a.e6 === (n === 'hc:transMatrix' && obj ? obj.Y : 0), '좌표 변환');
        if (obj) objFlags.add(n);
      }
      if (n === 'hp:flip') require(a.horizontal === '0' && a.vertical === '0', '도형 반전');
      if (n === 'hp:rotationInfo') require(a.angle === '0', '도형 회전');
      if (n === 'hp:curSz') require(a.width === '0' && a.height === '0', '도형 배율');
      if (!obj) return;
      if (n === 'hp:drawText') {
        require(item.t === 'text' && +a.lastWidth === obj.W && obj.W >= u(printWidth(item.str,item.size)+(paper?1.55:0)), '글상자 잘림');
        objFlags.add(n);
      }
      if (n === 'hp:textMargin') {
        require([a.left,a.right,a.top,a.bottom].every(v=>v==='0'), '글상자 여백');
        objFlags.add(n);
      }
      if (n === 'hp:offset') {
        require(+a.x === obj.X && +a.y === obj.Y, '도형 위치');
        objFlags.add(n);
      } else if (n === 'hp:lineShape') {
        const w = item.stroke;
        require(+a.width === (w ? Math.max(12, u(w)) : 0) && a.style === (!w ? 'NONE' : item.t === 'line' && item.dash ? 'DASH' : 'SOLID') &&
          a.color === (item.gray || '#000000') && a.alpha === '0' && a.tailStyle === (item.arrow ? 'ARROW' : 'NORMAL'), '경계선 또는 선 모양');
        objFlags.add(n);
      } else if (n === 'hc:winBrush') {
        require(a.alpha === '0' && a.hatchColor === '#000000', '채움 투명도 또는 무늬');
        fill += a.faceColor.toUpperCase() + (a.hatchStyle || '');
      } else if (n === 'hp:run') {
        const font = fonts.get(a.charPrIDRef);
        require(font && +font.height === Math.round(item.size * 100) && font.textColor === (item.color || '#000000'), '글자 크기 또는 색');
        objFlags.add(n);
      } else if (n === 'hc:startPt' || n === 'hc:endPt') {
        const p = obj.points?.[points];
        require(item.t === 'line' && n === (points ? 'hc:endPt' : 'hc:startPt') && p &&
          +a.x === u(p[0] - obj.x) && +a.y === u(p[1] - obj.y), '꼭짓점 또는 선 좌표');
        points++;
      } else if (/^hc:pt[0-3]$/.test(n)) {
        require(n === 'hc:pt' + points && +a.x === (points === 1 || points === 2 ? obj.W : 0) &&
          +a.y === (points >= 2 ? obj.H : 0), '사각형 좌표');
        points++;
      }
    }, n => {
      if (n === 'hp:tbl') table = false;
      if (n === 'hp:t' && reading) {
        if (obj) {
          require(item.t === 'text' && label === item.str.replace(/\r\n?/g,'\n'), '글자 또는 기호');
          objFlags.add(n);
        } else if (label) body.push(label);
        reading = false;
      }
      if (hpShape.has(n)) {
        require(obj && objFlags.size === (item.t === 'text' ? 10 : 6), '도형 속성 누락');
        require(points === (obj.points ? obj.points.length + Number(item.t === 'poly') : 4), '꼭짓점 수');
        require(fill === paint(item, true), '채움색 또는 무늬');
        obj = null;
      }
      if (n === 'hp:container') {
        require(index === layout.objects.length && flags.size === 3, '도형 수 또는 그림 크기');
        layout = null;
      }
    }, t => { if (reading) label += t; }, (xml, start) => {
      require(obj && item.t === 'poly' && points === 0, '다각형 구조');
      const step = /<hc:pt x="(-?\d+)" y="(-?\d+)"\/>/y;
      step.lastIndex = start;
      for (; points <= obj.points.length; points++) {
        const m = step.exec(xml);
        const p = obj.points[points] || obj.points[0];
        require(m && +m[1] === u(p[0] - obj.x) && +m[2] === u(p[1] - obj.y), '꼭짓점 좌표 또는 경계 누락');
      }
      require(xml.startsWith('</hp:polygon>', step.lastIndex), '다각형 닫기');
      return step.lastIndex;
    });
    require(page === figs.length && pageSize, '그림 수 또는 용지 방향');
    const expected = [...titles, ...choices].filter(Boolean);
    const key = (opts.keyText?.split('\n') || []).filter(Boolean);
    require((opts.tables?.length ? body.length >= expected.length + key.length : body.length === expected.length + key.length) &&
      expected.every((s,i) => body[i] === s.replace(/\r\n?/g,'\n')) &&
      key.every((s,i) => body[body.length - key.length + i] === s.replace(/\r\n?/g,'\n')), '제목 또는 문항 본문');
  });
}


// 큰 지도에서 가장 많은 <a:pt>는 정해진 명령 문법에 한해 직접 검사한다.
// 모든 점과 닫기 명령을 순서대로 소비한다. 미확인 문자열은 건너뛰지 않는다.
function checkPath(xml, start, rings, box, closed, require) {
  const step = /<a:(moveTo|lnTo)><a:pt x="(-?\d+)" y="(-?\d+)"\/><\/a:\1>/y;
  step.lastIndex = start;
  require(rings?.length, '경로 누락');
  for (const ring of rings) {
    require(ring.length, '빈 경로');
    for (let i = 0; i < ring.length; i++) {
      const match = step.exec(xml);
      require(match && match[1] === (i ? 'lnTo' : 'moveTo') &&
        +match[2] === e(ring[i][0] - box.x) && +match[3] === e(ring[i][1] - box.y), '꼭짓점 또는 선 좌표');
    }
    if (closed) {
      require(xml.startsWith('<a:close/>', step.lastIndex), '닫힌 경계');
      step.lastIndex += '<a:close/>'.length;
    }
  }
  require(xml.startsWith('</a:path>', step.lastIndex), '경계선 또는 꼭짓점 수');
  return step.lastIndex;
}

function pptBox(it) {
  if (it.t !== 'text') return bounds([it]);
  const w = printWidth(it.str, it.size) + 1.2, h = it.size * 0.3528 * 1.3;
  const x = it.anchor === 'l' ? it.x - 0.3 : it.anchor === 'r' ? it.x - w + 0.3 : it.x - w / 2;
  const y = it.v === 't' ? it.y : it.v === 'b' ? it.y - h : it.y - h / 2;
  return { x, y, w, h };
}

export function verifyPptx(bytes, figs, opts = {}) {
  inspect(bytes, 'PPTX', /^ppt\/(?:presentation\.xml|_rels\/presentation\.xml\.rels|slides\/slide\d+\.xml)$/, (parse, require, at, names) => {
    const key = opts.keyText?.split('\n') || [];
    const count = figs.length + Number(!!opts.keyText);
    const rel = new Map();
    parse('ppt/_rels/presentation.xml.rels', (n,a) => { if (n === 'Relationship') rel.set(a.Id, a.Target); });
    const keyW = key.map((l,i) => printWidth(l, i ? 9 : 11) + 3);
    const paper=printPaper(figs,opts);
    const W = paper ? e(paper.w) : e(20 + Math.max(0, ...keyW, ...figs.map(f => Math.max(f.w, printWidth(f.title || '',9) + 1.2))));
    const H = paper ? e(paper.h) : e(Math.max(28 + Math.max(...figs.map(f => f.h)), opts.keyText ? key.length * 5 + 20 : 0));
    let slides = 0, size = false;
    parse('ppt/presentation.xml', (n,a) => {
      if (n === 'p:sldId') require(rel.get(a['r:id']) === 'slides/slide' + (++slides) + '.xml', '슬라이드 연결 또는 순서');
      if (n === 'p:sldSz') size = +a.cx === W && +a.cy === H;
    });
    require(slides === count && names.length === slides + 2 && size, '슬라이드 수 또는 크기');
    for (let page = 1; page <= slides; page++) {
      at(page);
      const fig = figs[page - 1];
      const text = (str, y, size) => ({ t: 'text', x: 10, y, size, str, anchor: 'l', v: 't' });
      const items = fig ? shift(flattenShapes(fig.items), 10, 18) : [];
      const conflict = !paper && fig && labelIssue(items);
      require(!conflict, conflict?.message);
      const shapes = fig ? [text(fig.title || '', 10, 9), ...items] : key.map((s,i) => text(s, 10 + i*5, i ? 9 : 11));
      const group = items.length > 1 ? bounds(items) : null;
      let inGroup = false, groups = 0, index = 0, it, box, fill, line, label, reading, mode, fontColor, dash, arrow;
      let rings, flags, pathChecked;
      const ids = new Set(), groupFlags = new Set();
      parse('ppt/slides/slide' + page + '.xml', (n,a) => {
        if (n === 'p:pic' || n === 'p:graphicFrame') require(false, '예상하지 않은 이미지 개체');
        if (n === 'p:grpSp') {
          require(group && !inGroup && ++groups === 1, '묶음 깊이');
          inGroup = true;
        }
        if (n === 'p:cNvPr') {
          require(!ids.has(a.id) && (!a.hidden || a.hidden === '0' || a.hidden === 'false'), '중복 또는 숨김 개체');
          ids.add(a.id);
        }
        if (n === 'p:sp') {
          at(page, ++index);
          require(!it && shapes[index - 1] && inGroup === (!!group && index > 1), '도형 수 또는 묶음');
          it = shapes[index - 1];
          box = pptBox(it);
          if (it.t === 'text') require(box.x >= 0 && box.y >= 0 && e(box.x+box.w) <= W && e(box.y+box.h) <= H, '글상자가 슬라이드를 벗어납니다.');
          flags = new Set();
          fill = line = label = fontColor = mode = dash = arrow = '';
          rings = it.t === 'poly' ? it.rings : it.t === 'line' ? [it.pts] : null;
          pathChecked = false;
        }
        if (!it && !inGroup) return;
        const ref = it ? box : group;
        if (n === 'a:xfrm') require(!a.rot && !a.flipH && !a.flipV, '회전 또는 반전');
        if (n === 'a:off' || n === 'a:chOff') {
          require(+a.x === e(ref.x) && +a.y === e(ref.y), '도형 위치');
          (it ? flags : groupFlags).add(n);
        }
        if (n === 'a:ext' || n === 'a:chExt' || n === 'a:path') {
          require(+(a.cx ?? a.w) === e(Math.max(ref.w, 0.01)) && +(a.cy ?? a.h) === e(Math.max(ref.h, 0.01)), '도형 크기');
          (it ? flags : groupFlags).add(n);
        }
        if (!it) return;
        if (n === 'a:bodyPr') {
          require(a.wrap === 'none' && [a.lIns,a.rIns,a.tIns,a.bIns].every(v=>v==='0'), '글상자 잘림 또는 줄바꿈');
          flags.add(n);
        }
        if (n === 'a:prstGeom') {
          require(a.prst === (it.t === 'text' ? 'rect' : it.t), '도형 종류');
          flags.add(n);
        } else if (n === 'a:ln') {
          if (mode !== 'font') {
            require(+(a.w ?? 0) === e(it.stroke || 0), '선 굵기');
            flags.add(n);
          }
          mode = mode === 'font' ? 'halo' : 'line';
        } else if (n === 'a:prstDash') dash = a.val;
        else if (n === 'a:tailEnd') arrow = a.type;
        else if (n === 'a:rPr') {
          mode = 'font';
          require(+a.sz === Math.round(it.size * 100), '글자 크기');
          flags.add(n);
        } else if (n === 'a:pattFill') fill += a.prst;
        else if (n === 'a:fgClr') mode = 'pattern';
        else if (n === 'a:srgbClr') {
          const color = '#' + a.val;
          if (mode === 'line') line += color;
          else if (mode === 'font') fontColor += color;
          else if (mode === 'pattern') require(color === '#000000', '무늬 색');
          else if (mode === 'halo') require(color === '#FFFFFF', '글자 윤곽선');
          else fill = color + fill;
        } else if (n === 'a:alpha') require(a.val === '100000', '투명도');
        else if (n === 'a:t') { reading = true; flags.add(n); }
      }, n => {
        if (n === 'p:grpSp') inGroup = false;
        if (n === 'a:t') reading = false;
        if (n === 'a:ln') mode = mode === 'halo' ? 'font' : '';
        if (n === 'a:rPr' || n === 'a:fgClr') mode = '';
        if (n !== 'p:sp') return;
        require(flags.has('a:off') && flags.has('a:ext') && flags.has(rings ? 'a:path' : 'a:prstGeom'), '도형 속성 누락');
        if (rings) require(pathChecked, '경로 누락');
        if (it.t === 'text') {
          require(flags.has('a:bodyPr') && flags.has('a:t') && label === it.str.replace(/\r\n?/g,'\n') && fontColor === (it.color || '#000000').toUpperCase(), '글자 또는 기호');
        } else {
          require(flags.has('a:ln') && line === (it.stroke ? (it.gray || '#000000').toUpperCase() : '') &&
            dash === (it.stroke && it.dash ? it.dash === true ? 'dash' : it.dash : '') &&
            arrow === (it.stroke && it.arrow ? 'triangle' : ''), '경계선 또는 선 모양');
        }
        require(fill === paint(it, false), '채움색 또는 무늬');
        it = null;
      }, t => { if (reading) label += t; }, (xml, start) => {
        require(it && !pathChecked && flags.has('a:path'), '경로 구조');
        pathChecked = true;
        return checkPath(xml, start, rings, box, it.t === 'poly', require);
      });
      require(index === shapes.length && (!group || groupFlags.size === 4), '도형 수 또는 묶음 변환');
    }
  });
}
