import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { buildHwpx } from '../src/hwpx.js';
import { buildPptx } from '../src/pptx.js';
import { verifyHwpx, verifyPptx } from '../src/output-audit.js';
import { flattenShapes, figure, S } from '../src/scene.js';
import { exportFigures, makeFigure } from '../src/build.js';
import { samples } from './output-samples.js';

const figs = await samples();
const section = 'Contents/section0.xml';
const slide = i => 'ppt/slides/slide' + i + '.xml';
let rejected = 0;
function rejects(run, reason) {
  assert.throws(run, e => e.code === 'invalidDocumentOutput' && reason.test(e.message), String(reason));
  rejected++;
}
function corrupt(verify, file, part, find, replacement, reason) {
  const parts = unzipSync(file);
  const orig = strFromU8(parts[part]);
  const changed = orig.replace(find, replacement);
  assert.notEqual(changed, orig, String(find));
  parts[part] = strToU8(changed);
  rejects(() => verify(zipSync(parts), figs), reason);
}
const hw = buildHwpx(figs);
const ppt = buildPptx(figs);
const h = (...args) => corrupt(verifyHwpx, hw, section, ...args);
const p = (i, ...args) => corrupt(verifyPptx, ppt, slide(i), ...args);
verifyHwpx(hw, figs);
verifyPptx(ppt, figs);

// 지난 사례와 같은 상태를 압축 파일에 직접 만든다.
h('width="198" style="SOLID"', 'width="34" style="SOLID"', /경계선/);
p(1, '<a:ln w="25200">', '<a:ln w="4320">', /굵기/);
h('<hp:t>A</hp:t>', '<hp:t>B</hp:t>', /기호/);
p(1, '<a:t>A</a:t>', '<a:t>B</a:t>', /기호/);
h('hatchStyle="SLASH"', 'hatchStyle="CROSS"', /무늬/);
p(1, 'prst="wdUpDiag"', 'prst="smGrid"', /무늬/);
h(/(산마리노<\/hp:t>[\s\S]*?)faceColor="#404040"/, '$1faceColor="#FFFFFF"', /채움/);
p(2, 'val="404040"', 'val="FFFFFF"', /채움/);
h(/<hc:pt x="\d+"/, '<hc:pt x="999999"', /좌표/);
p(2, /<a:pt x="\d+"/, '<a:pt x="999999"', /좌표/);
p(2, '<a:close/>', '', /닫힌 경계/);
h('<hc:pt1 x="', '<hc:pt1 x="99', /좌표/);
h(/<hp:orgSz width="(\d+)" height="11339"/, '<hp:orgSz width="$1" height="5669"', /크기/);
p(3, 'cy="1440000"', 'cy="720000"', /크기/);
h('horizontal="0" vertical="0"', 'horizontal="1" vertical="0"', /반전/);
p(2, 'name="San Marino"', 'name="San Marino" hidden="true"', /숨김/);
h('groupLevel="1"', 'groupLevel="2"', /묶음/);
p(3, '<p:grpSp>', '<p:grpSp><p:grpSp>', /묶음/);
h('landscape="WIDELY"', 'landscape="NARROWLY"', /용지/);
p(3, /<p:sp>[\s\S]*?<\/p:sp>/, '', /묶음|도형/);
h(/<hp:polygon [\s\S]*?<\/hp:polygon>/, '', /도형|크기|위치/);
h('</hs:sec>', '', /XML/);
corrupt(verifyPptx, ppt, 'ppt/_rels/presentation.xml.rels', 'slide2.xml', 'slide1.xml', /연결/);
for (const [check, data] of [[verifyHwpx, hw], [verifyPptx, ppt]]) {
  rejects(() => check(data.subarray(0, data.length - 30), figs), /압축|누락|수/);
}

const backwards = { ...figs[1], items: flattenShapes(figs[1].items) };
const italy = backwards.items.findIndex(o => o.name === 'Italy');
const san = backwards.items.findIndex(o => o.name === 'San Marino');
assert.ok(italy >= 0 && san > italy);
[backwards.items[italy], backwards.items[san]] = [backwards.items[san], backwards.items[italy]];
rejects(() => buildHwpx([backwards]), /San Marino 영역 가림/);

// HWPX 검산 실패 시 먼저 만든 PPTX도 기존 파일을 대체하면 안 된다.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'geo-output-'));
try {
  const existing = path.join(dir, 'audit.pptx');
  fs.writeFileSync(existing, 'original');
  rejects(() => exportFigures([backwards], { outDir: dir, name: 'audit' }), /가림/);
  assert.equal(fs.readFileSync(existing, 'utf8'), 'original');
  assert.deepEqual(fs.readdirSync(dir), ['audit.pptx']);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
rejects(() => buildHwpx([figure({ items: [S.rect(0, 0, 290, 10)] })]), /인쇄 영역/);
const marks = figure({ title: '기호 & 색', items: [
  S.line([[0, 0], [5, 5], [10, 1]], { arrow: true, dash: true }),
  S.dot(5, 3, 1), S.text(0, 0, 'A < B & C', { halo: true, bold: true }),
] });
const question = { stem: '옳은 것은?', caption: '보기', choices: ['가', '나', '다', '라', '마'] };
const qfile = buildHwpx([marks], { question });
verifyHwpx(qfile, [marks], { question });
rejects(() => verifyHwpx(qfile, [marks], { question: { ...question, choices: question.choices.toReversed() } }), /문항/);
buildPptx([marks], { keyText: '정답\n①' });
for (const map of [{region:'world'}, {level:'sigungu', detail:'low'}]) {
  const fig = await makeFigure({ map });
  buildHwpx([fig]);
  buildPptx([fig]);
}
console.log('Document audit passed: ' + rejected + ' rejected cases, native shapes, question, world and national maps.');
