import { checkWorldOutput } from '../src/world.js';
import assert from 'node:assert/strict';
import { makeMap, listRegions, renderMap } from '../src/maps.js';
import { auditFigureData, requireCleanFigureData } from '../src/figure-audit.js';
import { makeFigure, exportFigures } from '../src/build.js';
import { flattenShapes } from '../src/scene.js';
import { unzipSync, strFromU8 } from 'fflate';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const world = { region: 'world', width: 125, height: 82 };
const sg = { ...world, bbox: [100.9,0,106,3], classes: { Singapore: 1 } };
const san = { ...world, bbox: [11.4,43,13.5,44.5], classes: { Italy: 2, 'San Marino': 5 } };
const fiji = { ...world, bbox: [170,-24,190,-12], classes: { Fiji: 5 }, labels: { Fiji: 'A' } };
const eu = { ...world, labels: { Netherlands: 'A', Belgium: 'B', Luxembourg: 'C', France: 'D', Germany: 'E' } };
const brazil = { ...world, bbox: [-125,5,-61,54], classes: { Brazil: 4 }, labels: { Brazil: 'A' } };
const areas = m => makeMap(m)[0].items;
const expectBad = (m, code) => {
  const figures = [{map:m}];
  assert.equal(auditFigureData(figures).issues[0]?.code, code);
  assert.throws(() => makeMap(m), { code });
  assert.throws(() => requireCleanFigureData(figures), /그림 검산 오류/);
};
assert.ok(listRegions(world).includes('Singapore'));
for (const detail of ['low','mid','high']) {
  for (const [name, bbox] of [['Singapore',sg.bbox],['Bahrain',[49,24,52,27]],['Vatican',[12.38,41.85,12.54,41.96]],['Maldives',[71,-2,75,9]],['San Marino',san.bbox]]) {
    const m = { ...world, detail, bbox, classes: { [name]:5 }, labels: { [name]:'A' } };
    assert.ok(areas(m).some(a => a.name === name && a.fill.gray === '#404040'));
    assert.equal(auditFigureData([{map:m}]).issueCount,0);
  }
}
assert.ok(areas(fiji).length < 12);
assert.deepEqual(makeMap(fiji), makeMap({ ...fiji,bbox:[170,-24,-170,-12] }));
assert.ok(flattenShapes(makeMap(fiji)).some(s => s.str === '180°'));
assert.ok(areas(san).findIndex(a=>a.name==='Italy') < areas(san).findIndex(a=>a.name==='San Marino'));
assert.equal(renderMap({ ...world, classes:{410:2} }).spec.classes['South Korea'],2);
expectBad({ ...world, labels:{410:'A','South Korea':'B'} },'duplicateMapRegion');
expectBad({ ...world, classes:{410:4,'South Korea':2} },'duplicateMapRegion');
expectBad({ ...world, classes:{'036':2} },'ambiguousMapRegion');
expectBad({ ...world, bbox:[0,41,15,54], classes:{ Japan:5 } },'missingMapRegion');
expectBad({ ...world, bbox:[0,41,15,54], points:[{lon:139.69,lat:35.68,label:'A'}] },'invalidMapPoint');
expectBad(brazil,'missingMapRegion');
assert.equal(auditFigureData([{map:{ ...brazil,bbox:[-85,-35,-33,15] }}]).issueCount,0);
for (const style of ['halo','circle','box','plain']) {
  const scene = makeMap({ ...eu, labelStyle:style });
  const letters = flattenShapes(scene).filter(s => /^[ABCDE]$/.test(s.str));
  assert.equal(letters.length,5);
  for (const a of letters) for (const b of letters) if (a!==b)
    assert.ok(Math.hypot(a.x-b.x,a.y-b.y) > 3);
}
const selected = makeMap(sg);
const singapore = selected[0].items.find(i => i.name === 'Singapore');
singapore.fill = {k:'solid',gray:'#FFFFFF'};
assert.throws(() => checkWorldOutput(sg,selected),{code:'invalidMapFill'});
assert.throws(() => checkWorldOutput(sg,[]),{code:'missingMapRegion'});
assert.throws(() => checkWorldOutput(eu,[]),{code:'missingMapLabel'});
assert.equal(areas({...world,bbox:[-180,-90,180,90]}).length,241);
assert.equal(areas(world).length,177);
assert.ok(makeMap(eu).some(g=>g.name==='확대'));
assert.ok(makeMap({...world,classes:{Singapore:4}}).some(g=>g.name==='확대'));
assert.ok(flattenShapes(makeMap({...world,labels:{Japan:'J'}})).some(s=>s.name==='지시선 J'));
assert.throws(()=>makeMap({...world,bbox:[180,-2,-180,2]}),{code:'invalidMapBounds'});
const outDir=fs.mkdtempSync(path.join(os.tmpdir(),'world-map-'));
try {
  const figs=await Promise.all([sg,san].map(map=>makeFigure({map})));
  for(const filename of exportFigures(figs,{name:'test',outDir})){
    const zip=unzipSync(fs.readFileSync(filename));
    const hwpx=filename.endsWith('hwpx');
    const xml=hwpx ? strFromU8(zip['Contents/section0.xml']) : [1,2].map(i=>strFromU8(zip['ppt/slides/slide'+i+'.xml'])).join('');
    assert.doesNotMatch(xml,/NaN|Infinity/);
    if(hwpx){
      assert.match(xml,/hatchStyle=/);
      assert.ok(xml.indexOf('#C8C8C8')>=0 && xml.indexOf('#C8C8C8')<xml.indexOf('#404040'));
    }else for(const name of ['Singapore','San Marino','Italy']) assert.ok(xml.includes(name));
  }
} finally { fs.rmSync(outDir,{recursive:true,force:true}); }
console.log('World map tests passed: microstates, borders, aliases, clipping, labels and document geometry.');
