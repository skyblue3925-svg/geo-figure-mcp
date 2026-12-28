import {requestMaps} from './maps.js';
import {makeFigure} from './build.js';
import {S, flattenShapes, shift, printWidth} from './scene.js';
import {sheetSize, ink, checkSheet} from './print-geometry.js';

// Data audit and drawing must use the same map at its final physical size.
// Cache only within this call. A change of format gets a new projection.
export function figureProject(style,paper) {
  const project=requestMaps(style);
  if (!paper) return project;
  const {col}=sheetSize(paper);
  const fitted=new WeakMap();
  return map=>{
    if (!fitted.has(map)) {
      const resized=fitPart({map},col,style).map;
      fitted.set(map,resized);
    }
    return project(fitted.get(map));
  };
}

function fitPart(p,max,style) {
  if (p.map) {
    const m=p.map;
    if (m.width!=null && !(Number.isFinite(m.width) && m.width>0)) throw new Error('지도 너비를 확인하세요.');
    const width=Math.min(m.width || style.width, max-(m.region==='world'?10:3));
    if (width===m.width) return p;
    const height = m.height && m.width ? m.height*width/m.width : m.height;
    return {...p,map:{...m,width,height}};
  }
  const chart={...p.chart};
  const xy=['scatter','bubble'].includes(chart.type);
  chart.width=Math.min(chart.width||style.width,max-(xy?11:3));
  if (chart.type==='climate') {
    chart.cols=Math.min(chart.cols||Math.min(2,chart.stations.length),Math.max(1,Math.floor(chart.width/42)));
  }
  if (chart.type==='triangle') chart.side=max-10;
  return {...p,chart};
}

function wrap(str,size,width) {
  const lines=[];
  let line='';
  for(const ch of str) {
    if(ch==='\n'||printWidth(line+ch,size)>width) {
      lines.push(line.trimEnd()); line='';
    }
    if(ch!=='\n') line+=ch;
  }
  return [...lines,line];
}

async function prepare(spec,index,st,col,project) {
  const parts=spec.parts || [spec];
  const style={...st, size:Math.max(st.size,8), small:Math.max(st.small,7), printColumn:true};
  const useProject=project && style.size===st.size && style.small===st.small;
  const adjusted=parts.map(p=>useProject && p.map && p.map.type!=='contour' ? p : fitPart(p,col,style));
  const draft={...spec,layout:'column',parts:adjusted};
  const render=async s=> {
    const fig=await makeFigure(draft,s,s.size===st.size && s.small===st.small?project:undefined);
    const flat=flattenShapes(fig.items);
    for(const t of flat) if(t.t==='text' && t.size<6) t.size=6;
    return {flat,b:ink(flat)};
  };
  let {flat,b}=await render(style);
  if(b.w>col-0.5 && parts.every(p=>p.chart?.type==='bar')) {
    ({flat,b}=await render({...style,small:6.5}));
  }
  if(b.w>col-0.5) throw new Error('단 너비 초과 '+b.w.toFixed(1)+' mm / '+col+' mm');
  const lines=wrap(index+'. '+(spec.title||'자료'),9,col-3);
  const title=lines.map((s,i)=>S.text(1.5,3+i*4.5,s,{size:9,bold:true,anchor:'l',name:'자료 제목'}));
  const top=4+lines.length*4.5;
  return {index,h:top+b.h+2,items:[...title,...shift(flat,(col-b.w)/2-b.x,top-b.y)]};
}

// Flow whole figures down each column. Never shrink an assembled office group.
export async function printSheets(specs,st,paper,project) {
  const {width:w,height:h,col}=sheetSize(paper);
  if (!specs.length) throw new Error('그림을 하나 이상 지정하세요.');
  const pages=[];
  let page,column=0,y=0;
  for(const [i,spec] of specs.entries()) {
    let block;
    try {
      block=await prepare(spec,i+1,st,col,project);
      if (block.h>h-4) throw new Error('단 높이 초과');
    } catch(e) {
      throw Object.assign(new Error(paper+' '+(i+1)+'번 · '+e.message),{code:e.code||'printLayout'});
    }
    if (page && y+block.h>h-1) { column++; y=3; }
    if (!page || column>1) {
      column=0; y=3;
      page={paper,w,h,title:'지리 자료  ·  '+paper+'     '+(pages.length+1),slots:[],items:[
        S.line([[0,0],[w,0]],{name:'머리선',stroke:0.35}),
        S.line([[w/2,2],[w/2,h-1]],{name:'단 구분선',stroke:0.18})
      ]};
      pages.push(page);
    }
    page.items.push(...shift(block.items,column*(col+8),y));
    page.slots.push({index:block.index,column,stop:page.items.length});
    y+=block.h+5;
  }
  pages.forEach(checkSheet);
  return pages;
}

// Render the paper margin and heading as well. A contact sheet needs a single font scan.
export function printPreviews(pages,compact) {
  const {w,h}=sheetSize(pages[0].paper);
  const step=compact ? 4 : 1;
  const views=[];
  for(let start=0;start<pages.length;start+=step) {
    const batch=pages.slice(start,start+step),cols=Math.min(2,batch.length);
    const items=[];
    for(const [i,f] of batch.entries()) {
      const x=i%cols*w,y=Math.floor(i/cols)*h;
      items.push(S.rect(x,y,w,h,{stroke:0.3,name:'용지'}),
        S.text(x+10,y+10,f.title,{anchor:'l',v:'t',size:10,bold:true}),
        ...shift(f.items,x+10,y+18));
    }
    views.push({items,w:w*cols,h:h*Math.ceil(batch.length/cols),pixels:batch.length===1?960:1200});
  }
  return views;
}
