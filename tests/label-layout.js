import assert from 'node:assert/strict';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { examples, proof } from './label-samples.js';
import { makeFigure } from '../src/build.js';
import { labelIssue, arrangeChart } from '../src/label-layout.js';
import { S, DEFAULT_STYLE, flattenShapes } from '../src/scene.js';
import { buildHwpx } from '../src/hwpx.js';
import { buildPptx } from '../src/pptx.js';
import { verifyHwpx, verifyPptx } from '../src/output-audit.js';
import { requestMaps } from '../src/maps.js';
import { barChart } from '../src/charts.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../src/tools.js';

const raw=proof(false), repaired=proof();
assert.equal(labelIssue(raw.items.slice(0,-1)).code,'overlappingLabels');
assert.equal(labelIssue(raw.items.slice(-2)).code,'coveredLabel');
assert.equal(labelIssue(repaired.items),null);
for (const [build,verify,part,from,to] of [
  [buildHwpx,verifyHwpx,'Contents/section0.xml',/lastWidth="\d+"/,'lastWidth="1"'],
  [buildPptx,verifyPptx,'ppt/slides/slide1.xml','wrap="none"','wrap="square"'],
]) {
  assert.throws(()=>build([{...raw,items:raw.items.slice(0,-1)}]),/글자 겹침/);
  const z=unzipSync(build([repaired]));
  z[part]=strToU8(strFromU8(z[part]).replace(from,to));
  assert.throws(()=>verify(zipSync(z),[repaired]),/글상자/);
}
const initial=structuredClone(examples);
for (const spec of Object.values(examples)) {
  const f=await makeFigure(spec,DEFAULT_STYLE);
  assert.equal(labelIssue(f.items),null);
  buildHwpx([f]); buildPptx([f]);
}
assert.deepEqual(examples,initial);
const project=requestMaps(DEFAULT_STYLE);
const map=project(examples.map.map);
assert.equal(project(examples.map.map),map);
const marks=flattenShapes(map.items);
for (const name of Object.values(examples.map.map.labels)) {
  const line=marks.find(s=>s.name==='지시선 '+name);
  const dot=marks.find(s=>s.name==='기호 위치 '+name);
  assert.ok(line && dot);
  assert.deepEqual(line.pts[0],[dot.x+dot.w/2,dot.y+dot.h/2]);
  assert.equal(marks.filter(t=>t.str===name).length,1);
}
const bars=barChart(examples.bar.chart);
const columns=()=>flattenShapes(bars).filter(t=>t.t==='rect');
const before=structuredClone(columns());
assert.equal(labelIssue(bars).code,'overlappingLabels');
arrangeChart(bars);
assert.deepEqual(columns(),before);
assert.equal(labelIssue(bars),null);
const names=flattenShapes(bars).filter(t=>t.name?.startsWith('항목 '));
assert.deepEqual(names.map(t=>t.str),examples.bar.chart.categories);
assert.equal(new Set(names.map(t=>t.y)).size,2);
for (const [i,t] of names.entries()) assert.ok(Math.abs(t.x-before[i].x-before[i].w/2)<1e-6);
assert.equal(labelIssue([S.text(1,1,'가\n나')]).code,'clippedLabel');
const bad={chart:{type:'bar',categories:['시\n군'],series:[{name:'계',values:[2]}]}};
const [c,s]=InMemoryTransport.createLinkedPair();
const server=createServer(),client=new Client({name:'labels',version:'1'});
await server.connect(s);
await client.connect(c);
try {
  const call=(name,args)=>client.callTool({name,arguments:args});
  const check=async figures=>JSON.parse((await call('check_figure',{figures})).content[0].text);
  assert.equal((await check([examples.bar])).issueCount,0);
  assert.equal((await check([bad])).issues[0].code,'clippedLabel');
  const getId=r=>r.content.at(-1).text.match(/previewId:\s*([a-f0-9]+)/)[1];
  const id=getId(await call('preview_figures',{figures:[examples.map]}));
  const checkId=async previewId=>JSON.parse((await call('check_figure',{previewId})).content[0].text);
  assert.deepEqual(await checkId(id),await check([examples.map]));
  const edited=getId(await call('preview_figures',{edit:{previewId:id,labels:{서울:'가',인천:'나',경기:'다'}}}));
  assert.notEqual(edited,id);
  assert.equal((await checkId(edited)).issueCount,0);
  assert.equal((await checkId(id)).issueCount,0);
  const reject=await call('make_figures',{figures:[bad],confirmed:true,formats:['hwpx','pptx']});
  assert.equal(reject.isError,true);
  assert.match(reject.content[0].text,/줄바꿈/);
} finally { await client.close(); await server.close(); }
console.log('Label layout passed: placement, clipping, visibility, unchanged data and MCP validation.');
