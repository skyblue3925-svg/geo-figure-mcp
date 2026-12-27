import fs from 'node:fs';
import assert from 'node:assert/strict';
import { makeFigure } from '../src/build.js';
import { flattenShapes, DEFAULT_STYLE } from '../src/scene.js';
import { buildHwpx } from '../src/hwpx.js';
import { buildPptx } from '../src/pptx.js';
import { labelIssue } from '../src/label-layout.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../src/tools.js';
import { referenceStore } from '../src/references.js';

const cases=JSON.parse(fs.readFileSync(new URL('./exam-layout.json', import.meta.url)));
const [c,s]=InMemoryTransport.createLinkedPair();
const server=createServer(), client=new Client({name:'exam-layout',version:'1'});
await server.connect(s);
await client.connect(c);
const check=async args=>{
  const r=await client.callTool({name:'check_figure',arguments:{...args,responseMode:'compact'}});
  assert.ok(!r.isError,r.content[0].text);
  return JSON.parse(r.content[0].text);
};
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-6,`${a} != ${b}`);
try {
  assert.equal(Object.keys(cases).length,24);
  for(const [k,spec] of Object.entries(cases)){
    const original=structuredClone(spec);
    const fig=await makeFigure(spec,DEFAULT_STYLE);
    const flat=flattenShapes(fig.items);
    const dots=flat.filter(o=>o.pointLabel!=null);
    const pointData=(spec.parts??[spec]).flatMap(p=>(p.map??p.chart).points??[]);
    assert.deepEqual(dots.map(p=>p.pointLabel).sort(),pointData.map(p=>p.label).sort(),k);
    for(const [i,a] of dots.entries())for(const b of dots.slice(i+1)){
      const dist=Math.hypot(a.x-b.x+(a.w-b.w)/2,a.y-b.y+(a.h-b.h)/2);
      assert.ok(dist-(a.w+b.w+a.stroke+b.stroke)/2>=0.31999,k);
    }
    if(spec.chart?.xTicks){
      const {xTicks:x,yTicks:y,points}=spec.chart;
      const pos=point=>dots.find(t=>t.pointLabel===point.label);
      const axes=flat.filter(t=>t.name==='축');
      const horizontal=axes.find(t=>t.pts[0][1]===t.pts[1][1]);
      const vertical=axes.find(t=>t.pts[0][0]===t.pts[1][0]);
      const axis=(a,i,t,v)=>a.pts[0][i]+(a.pts[1][i]-a.pts[0][i])*(v-t[0])/(t.at(-1)-t[0]);
      for(const p of points){
        const dot=pos(p);
        close(dot.x+dot.w/2,axis(horizontal,0,x,p.x));
        close(dot.y+dot.h/2,axis(vertical,1,y,p.y));
      }
    }
    if(k==='G5'){
      const vertices=flat.find(t=>t.name==='삼각형').rings[0];
      for(const [i,{values}] of spec.chart.points.entries()){
        const at=j=>vertices.reduce((n,v,u)=>n+v[j]*values[u]/100,0);
        close(dots[i].x+dots[i].w/2,at(0));
        close(dots[i].y+dots[i].h/2,at(1));
      }
    }
    if(k==='W4'||k==='W5')assert.ok(flat.some(t=>t.name==='확대도 테두리'));
    if(['K2','K5','W3','W6'].includes(k)){
      const bottom=Math.max(...flat.filter(o=>o.t==='poly').flatMap(o=>o.rings.map(r=>r.reduce((n,p)=>Math.max(n,p[1]),-Infinity))));
      // 작은 국가의 별도 확대도는 주 지도 아래에 이어진다.
      const scale=flat.filter(t=>t.name==='축척 숫자');
      assert.equal(scale.length,2);
      if(k!=='W3') assert.ok(scale.every(t=>t.y>bottom));
    }
    assert.equal(labelIssue(fig.items),null);
    buildHwpx([fig]); buildPptx([fig]);
    assert.deepEqual(spec,original);
    if(k==='G10'){
      Object.assign(dots[1],{x:dots[0].x,y:dots[0].y});
      assert.equal(labelIssue(fig.items).code,'overlappingPoints');
      for(const make of [buildHwpx,buildPptx])assert.throws(()=>make([fig]),/점 겹침/);
    }
    if(k==='G5'){
      const t=flat.find(o=>o.pointText);
      const [x,y]=flat.find(o=>o.name==='삼각형').rings[0][0];
      Object.assign(t,{x,y});
      assert.equal(labelIssue(fig.items).code,'lineThroughLabel');
    }
    if(k==='G6'){
      const t=flat.find(o=>o.name==='연령');
      t.x-=4;
      assert.equal(labelIssue(fig.items).code,'labelClearance');
    }
  }
  const sameMap=structuredClone(cases.W5);
  const [a,b]=sameMap.map.points;
  b.lon=a.lon; b.lat=a.lat;
  assert.equal((await check({figures:[sameMap]})).issues[0].code,'overlappingPoints');
  const bad=structuredClone(cases.G3);
  const p=bad.chart.points;
  p[1]={...p[0],label:'B'};
  assert.equal((await check({figures:[bad]})).issues[0].code,'overlappingPoints');
  const reject=await client.callTool({name:'make_figures',arguments:{figures:[bad],confirmed:true,formats:['hwpx','pptx']}});
  assert.ok(reject.isError);
  assert.match(reject.content[0].text,/점 겹침/);
  const preview=await client.callTool({name:'preview_figures',arguments:{figures:[cases.G10],responseMode:'compact'}});
  const id=preview.content.at(-1).text.match(/^previewId: ([a-f0-9]+)$/)[1];
  assert.deepEqual(await check({previewId:id}),{issueCount:0});
  let now=0;
  const refs=referenceStore(4,8,()=>now);
  const first=refs.put(1,['a']);
  refs.put(2,['b']);
  const last=refs.put(3,['c']);
  assert.equal(refs.drawings(first),undefined);
  assert.equal(refs.get(first),1);
  assert.deepEqual(refs.drawings(last),['c']);
  now+=1800000;
  assert.equal(refs.drawings(last),undefined);
} finally {
  await client.close(); await server.close();
}
console.log('Exam layout passed: 24 cases × HWPX/PPTX, point positions, export guards, compact mode and cache eviction.');
