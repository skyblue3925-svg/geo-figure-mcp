import { bounds, printWidth } from './scene.js';
import { labelBox, requireLabels } from './label-layout.js';

// All measurements are physical millimetres. B4 is the 257 × 364 mm school stock.
const sizes = { A4:[210,297], B4:[257,364], A3:[297,420] };
export function sheetSize(code) {
  if (!Object.hasOwn(sizes,code)) throw new Error('지원하지 않는 시험지 판형');
  const [w,h] = sizes[code];
  const width = w-20, height = h-30;
  return { w,h,width,height,col:(width-8)/2 };
}

export function ink(items) {
  const b = bounds(items);
  let x=b.x, y=b.y, r=x+b.w, end=y+b.h;
  for (const t of items) if (t.t==='text') {
    const [l,top,right,bottom] = labelBox(t);
    x=Math.min(x,l); y=Math.min(y,top);
    r=Math.max(r,right); end=Math.max(end,bottom);
  }
  return {x,y,w:r-x,h:end-y};
}

export function checkSheet(f) {
  const {width,height,col} = sheetSize(f.paper);
  const fail = message => { throw Object.assign(new Error('인쇄 검산 · '+message),{code:'printLayout'}); };
  if (f.w!==width || f.h!==height || !f.slots?.length) fail('판형 불일치');
  const bottom = [0,0];
  let first=2;
  for(const slot of f.slots) {
    const {column,stop} = slot;
    const group = f.items.slice(first,stop);
    if(!group.length || ![0,1].includes(column)) fail('단 구성 오류');
    first=stop;
    const b=ink(group), x=column*(col+8);
    if (![b.x,b.y,b.w,b.h].every(Number.isFinite) || b.x<x || b.x+b.w>x+col ||
        b.y<bottom[column] || b.y+b.h>height) fail(slot.index+'번 단 경계 또는 여백 초과');
    for(const t of group) {
      if (t.t==='text' && !(t.size>=6 && printWidth(t.str,t.size)<=col)) fail('글자 크기 또는 폭');
      if (t.pointLabel!=null && !(t.w>=0.4799 && t.h>=0.4799)) fail('기호 지름 0.48 mm 미만');
    }
    bottom[column]=b.y+b.h+2;
  }
  if(first!==f.items.length) fail('미배치 도형');
  requireLabels(f.items);
}

export function printPaper(figs,opts) {
  const code=figs[0]?.paper;
  if(!code) return;
  if(opts.question || opts.tables?.length || opts.keyText) throw new Error('2단 인쇄는 그림 전용입니다. 정답과 자료표는 따로 저장하세요.');
  for (const f of figs) {
    if (f.paper!==code) throw new Error('판형을 통일하세요.');
    checkSheet(f);
  }
  return sheetSize(code);
}
