import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { unzipSync, strFromU8 } from 'fflate';
import { listRegions, makeMap, renderMap } from '../src/maps.js';
import { auditFigureData, requireCleanFigureData } from '../src/figure-audit.js';
import { bundleData } from '../src/data.js';
import { makeLinkedFigure } from '../src/linked.js';
import { makeFigure, exportFigures } from '../src/build.js';

const base = { level: 'sigungu' };
const busan = { ...base, within: ['부산광역시'], detail: 'low' };
const short = { ...busan, labels: { 중구: 'A' }, classes: { 중구: 2 } };
const seoul = { ...base, within: ['서울특별시'], labels: { '서울 중구': 'A' } };
function reject(map, code) {
  const figures = [{ map }];
  assert.equal(auditFigureData(figures).issues[0]?.code, code);
  assert.throws(() => requireCleanFigureData(figures), /그림 검산 오류/);
  assert.throws(() => makeMap(map), { code });
}

for (const [edition, count, provinces] of [['2025', 229, 17], ['2026', 230, 16]]) {
  assert.equal(listRegions({ edition: Number(edition) }).length, provinces);
  const expected = listRegions({ ...base, edition });
  assert.equal(expected.length, count);
  for (const detail of ['low', 'mid', 'high']) {
    const scene = makeMap({ ...base, edition, detail });
    assert.deepEqual(scene[0].items.map(a => a.name), expected);
    const island = scene[0].items.find(a => a.name === '부산 영도구');
    const xs = island.rings.flat().map(p => p[0]);
    assert.ok(Math.max(...xs) - Math.min(...xs) < 5);
  }
  for (const sido of listRegions({ edition })) {
    const spec = { ...base, edition, within: [sido], detail: 'low' };
    const names = listRegions(spec);
    const map = makeMap(spec);
    const visible = map[0].items.filter(a => names.includes(a.name));
    assert.equal(visible.length, names.length);
    if (sido === '서울') assert.ok(visible.every(a => a.rings.flat().length > 4));
    assert.ok(map[1].items.some(item => item.name === sido + ' 경계' && item.stroke === 0.7));
  }
  const island = makeMap({ ...busan, edition, classes: { '부산 영도구': 4 } });
  assert.ok(island.find(g => g.name === '축척').items.some(i => i.str === '5km'));
}

const resolved = renderMap(short);
assert.deepEqual(resolved.spec.labels, { '부산 중구': 'A' });
assert.deepEqual(resolved.spec.classes, { '부산 중구': 2 });
assert.deepEqual(resolved.items, makeMap({ ...busan, labels: { '부산광역시 중구': 'A' }, classes: { '부산 중구': 2 } }));
assert.deepEqual(makeMap(seoul), makeMap({ ...seoul, within: ['서울시'] }));
reject({ ...base, classes: { 중구: 2 } }, 'ambiguousMapRegion');
reject({ ...base, labels: { 중구: 'A' } }, 'ambiguousMapRegion');
reject({ ...busan, labels: { '서울 중구': 'A' } }, 'unknownMapRegion');
reject({ ...busan, labels: { 중구: 'A', '부산 중구': 'B' } }, 'duplicateMapRegion');
reject({ ...base, labels: { '경기 화성시': 'A', '경기 수원시': 'A' } }, 'duplicateMapLabel');
reject({ ...short, points: [{ label: 'A', lon: 129, lat: 35.1 }] }, 'duplicateMapLabel');
reject({ ...short, legend: ['하', '상'] }, 'invalidMapClass');
for (const value of [-1, 1.5, 6, null]) reject({ ...busan, classes: { 중구: value } }, 'invalidMapClass');
for (const within of [[], ['서울시', '서울'], ['서울', '오타']]) reject({ ...base, within }, 'invalidMapScope');
reject({ ...base, bbox: [126, 35, 126, 37] }, 'invalidMapBounds');
reject({ ...base, labels: { '서울 중구': 'A' }, bbox: [128.9, 35, 129.2, 35.3] }, 'missingMapLabel');
reject({ ...base, points: [{ lon: NaN, lat: 37 }] }, 'invalidMapPoint');
reject({ ...base, period: '2020', edition: '2026' }, 'invalidMapEdition');
reject({ ...base, period: '2020', classes: { '대구 군위군': 1 } }, 'unknownMapRegion');

const indicator = '주간 인구 지수';
const query = { key: 'daytime-population', period: '2020', items: [indicator] };
const old = bundleData({ ...query, within: ['경상북도'] });
assert.equal(old.rows.length, 23);
assert.equal(old.rows.find(r => r.code === '37310').mapName, '경북 군위군');
assert.equal(bundleData({ ...query, within: ['대구'] }).rows.length, 8);
assert.throws(() => bundleData({ ...query, regions: ['중구'] }), /시·도/);
assert.equal(bundleData({ ...query, within: ['부산'], regions: ['중구'] }).rows[0].mapName, '부산 중구');
const linked = makeLinkedFigure(old, { within: ['경북'], indicator, breaks: [100], labels: { 군위군: 'A' } });
assert.equal(linked.parts[0].map.period, '2020');
assert.equal(auditFigureData([linked]).issueCount, 0);
delete linked.parts[0].map.period;
assert.equal(auditFigureData([linked]).issues[0].code, 'invalidMapPeriod');
for (const period of ['202306', '202307', '202306']) {
  const regions = listRegions({ ...base, period });
  assert.ok(regions.includes((period === '202306' ? '경북' : '대구') + ' 군위군'));
}
const outline = period => makeMap({ period, within: ['대구'] })[0].items.find(i => i.name === '대구').rings;
assert.notDeepEqual(outline('202306'), outline('202307'));

const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'geo-admin-'));
try {
  for (const [name, map] of Object.entries({ short, seoul })) {
    const drawing = await makeFigure({ map });
    for (const file of exportFigures([drawing], { name, outDir })) {
      const zip = unzipSync(fs.readFileSync(file));
      const xml = strFromU8(zip[file.endsWith('.hwpx') ? 'Contents/section0.xml' : 'ppt/slides/slide1.xml']);
      assert.doesNotMatch(xml, /NaN|Infinity/);
      assert.equal(xml.match(/>A</g)?.length, 1);
    }
  }
} finally {
  fs.rmSync(outDir, { recursive: true, force: true });
}
console.log('Administrative map regression tests passed: 459 regions × 3 details, 33 zooms, historical boundaries and HWPX/PPTX.');
