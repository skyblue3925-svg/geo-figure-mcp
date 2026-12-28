import fs from 'node:fs';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import {strToU8,strFromU8,zipSync,unzipSync} from 'fflate';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {createServer} from '../src/tools.js';
import {DEFAULT_STYLE} from '../src/scene.js';
import {printSheets,printPreviews} from '../src/print-layout.js';
import {checkSheet} from '../src/print-geometry.js';
import {buildHwpx} from '../src/hwpx.js';
import {buildPptx} from '../src/pptx.js';
import {verifyHwpx,verifyPptx} from '../src/output-audit.js';

const data=JSON.parse(fs.readFileSync(new URL('./exam-layout.json',import.meta.url)));
const ids=Object.keys(data).sort((a,b)=>'KWG'.indexOf(a[0])-'KWG'.indexOf(b[0])||a.slice(1)-b.slice(1));
const figures=ids.map(k=>data[k]);
const original=structuredClone(figures);
const change=(bytes,file,from,to)=>{
  const z=unzipSync(bytes),before=strFromU8(z[file]),after=before.replace(from,to);
  assert.notEqual(before,after);
  z[file]=strToU8(after);
  return zipSync(z);
};
for(const [paper,w,h] of [['A4',210,297],['B4',257,364],['A3',297,420]]) {
  const pages=await printSheets(figures,DEFAULT_STYLE,paper);
  assert.equal(printPreviews(pages,true).length,Math.ceil(pages.length/4));
  assert.equal(printPreviews(pages,false).length,pages.length);
  assert.deepEqual(pages.flatMap(p=>p.slots.map(s=>s.index)),ids.map((_,i)=>i+1));
  for(const page of pages) {
    assert.equal(page.w,w-20);
    assert.equal(page.h,h-30);
    for(const [i,slot] of page.slots.entries()) {
      const items=page.items.slice(page.slots[i-1]?.stop??2,slot.stop);
      const spec=figures[slot.index-1];
      const points=(spec.parts||[spec]).flatMap(p=>(p.chart||p.map).points||[]);
      const dots=items.filter(t=>t.pointLabel!=null);
      assert.deepEqual(dots.map(d=>d.pointLabel).sort(),points.map(p=>p.label).sort());
      const chart=spec.chart;
      const axes=items.filter(t=>t.name==='축');
      for(const p of chart?.points||[]) {
        const dot=dots.find(t=>t.pointLabel===p.label);
        for(const j of [0,1]) {
          const actual=j?dot.y+dot.h/2:dot.x+dot.w/2;
          let expected;
          if(chart.type==='triangle'){
            expected=items.find(t=>t.name==='삼각형').rings[0].reduce((n,v,k)=>n+v[j]*p.values[k]/100,0);
          } else {
            const ticks=j?chart.yTicks:chart.xTicks;
            const [a,b]=axes.find(t=>t.pts[0][j]!==t.pts[1][j]).pts;
            expected=a[j]+(b[j]-a[j])*((j?p.y:p.x)-ticks[0])/(ticks.at(-1)-ticks[0]);
          }
          assert.ok(Math.abs(actual-expected)<1e-6,paper+ids[slot.index-1]+p.label);
        }
      }
    }
  }
  const tiny=structuredClone(pages[0]);
  tiny.items.find(t=>t.t==='text').size=4;
  assert.throws(()=>checkSheet(tiny),/글자/);
  const overflow=structuredClone(pages[0]);
  overflow.items[2].x=w;
  assert.throws(()=>checkSheet(overflow),/여백/);
  const hw=buildHwpx(pages),ppt=buildPptx(pages);
  if(paper==='A4'){
    const sample=await printSheets([data.G3,data.G3,data.G3],DEFAULT_STYLE,paper);
    const small=buildHwpx(sample),sec='Contents/section0.xml';
    for(const [a,b] of [['pageBreak="1"','pageBreak="0"'],['vertRelTo="PAPER"','vertRelTo="PARA"'],['landscape="WIDELY"','landscape="NARROWLY"']])
      assert.throws(()=>verifyHwpx(change(small,sec,a,b),sample),/검산/);
    assert.throws(()=>verifyPptx(change(buildPptx(sample),'ppt/presentation.xml',/sldSz cx="\d+"/,'sldSz cx="1"'),sample),/검산/);
  }
  console.log(paper,pages.length,'pages',hw.length,ppt.length);
}
assert.deepEqual(figures,original);

const [c,s]=InMemoryTransport.createLinkedPair();
const client=new Client({name:'print',version:'1'}), server=createServer();
await server.connect(s);
await client.connect(c);
const outDir=fs.mkdtempSync(path.join(os.tmpdir(),'geo-print-'));
try{
  const call=async(name,args,fail=false)=>{
    const r=await client.callTool({name,arguments:{...args,responseMode:'compact'}});
    assert.equal(!!r.isError,fail,r.content.at(-1).text);
    return r.content.at(-1).text;
  };
  const previewId=(await call('preview_figures',{figures:[data.G3],paper:'A4'})).split(' ').at(-1);
  assert.deepEqual(JSON.parse(await call('check_figure',{previewId})),{issueCount:0,print:{paper:'A4',pages:1}});
  const next=(await call('preview_figures',{previewId,paper:'B4'})).split(' ').at(-1);
  assert.notEqual(previewId,next);
  await call('make_figures',{previewId,paper:'B4',confirmed:true,outDir},true);
  const {files}=JSON.parse(await call('make_figures',{previewId:next,confirmed:true,outDir}));
  assert.equal(files.length,2);
  const saved=JSON.parse(fs.readFileSync(path.join(outDir,'지리자료.geo-figure.json')));
  assert.equal(saved.paper,'B4');
  const dup=structuredClone(data.G3);
  dup.chart.points[1]={...dup.chart.points[0],label:'B'};
  assert.ok(JSON.parse(await call('check_figure',{figures:[dup],paper:'A4'})).issueCount>0);
} finally {
  await client.close(); await server.close();
  fs.rmSync(outDir,{recursive:true,force:true});
}
console.log('print layout and output audit passed');
