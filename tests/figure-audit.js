import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../src/tools.js';
import { unzipSync, strFromU8 } from 'fflate';
import { barChart, triangleChart } from '../src/charts.js';

import { choices, countPart, countValues, da, energy, energyFigure, ga, months, na, pop, ra, regions } from './fixtures/figure-audit.js';

const server = createServer();
const client = new Client({ name: 'figure-audit-test', version: '1' });
const [a,b] = InMemoryTransport.createLinkedPair();
const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'geo-figure-audit-'));
try {
  await server.connect(b);
  await client.connect(a);
  async function rpc(name, args, error = false) {
    const r = await client.callTool({ name, arguments: args });
    assert.equal(Boolean(r.isError), error, r.content[0]?.text);
    return r.content;
  }
  const json = async (name, args) => JSON.parse((await rpc(name, args))[0].text);
  const preview = async (figure) => {
    const content = await rpc('preview_figures', { figures: [figure] });
    assert.ok(content.some(v => v.type === 'image' && v.mimeType === 'image/png'));
    return { previewId: content.at(-1).text.match(/previewId: (\w+)/)[1],
      warning: content.some(v => v.type === 'text' && v.text.includes('시안 검산 오류')) };
  };
  const observed = await json('check_figure', { observations: {
    fills: energy.flatMap(([where, rows]) => rows.map(([entity, value, fill]) => ({ entity, where: where + ' ' + value + '%', fill }))),
    counts: countValues.map((value, i) => ({ where: months[i], value })),
  } });
  assert.equal(observed.source, 'observations');
  assert.deepEqual(observed.issues.filter(x => x.code === 'entityFillMismatch').map(x => x.entity).sort(), ['A', 'C', 'D', '캐나다']);
  assert.deepEqual(observed.issues.filter(x => x.code === 'invalidCount').map(x => x.where), ['3월', '9월', '10월', '11월', '12월']);
  for (const figure of [energyFigure, countPart]) {
    const { previewId, warning } = await preview(figure);
    assert.ok(warning);
    const { issues } = await json('check_figure', { previewId });
    assert.equal(issues.filter(issue => issue.code === (figure === energyFigure ? 'entityFillMismatch' : 'invalidCount')).length,
      figure === energyFigure ? 4 : 5);
    await rpc('make_figures', { previewId, outDir, confirmed: true }, true);
    assert.deepEqual(fs.readdirSync(outDir), []);
  }
  const alias = { ...energyFigure, parts: structuredClone(energyFigure.parts) };
  alias.parts[0].chart.series[0].entityId = 'US';
  alias.parts[1].chart.series[0].entityId = 'US';
  alias.parts[2].chart.series.find(v => v.name === 'A').entityId = 'US';
  assert.ok((await json('check_figure', { figures: [alias] })).issues.some(v => v.entity === 'US'));
  const countBar = { chart: { type: 'bar', unit: '건', categories: ['A', 'B', 'C'], series: [{ name: '발생', values: [0, -1, 0.5] }] } };
  assert.equal((await json('check_figure', { figures: [countBar] })).issueCount, 2);
  countBar.chart.unit = '천 건';
  countBar.chart.series[0].values = [0, 1, 0.5];
  assert.equal((await json('check_figure', { figures: [countBar] })).issueCount, 0);

  const average = structuredClone(countPart);
  average.chart.yLabel = '월평균 발생 건수(건)';
  assert.equal((await json('check_figure', { figures: [average] })).issueCount, 0);
  const someMap = { parts: [
    { map: { region: 'world', classes: { China: 0 }, entityIds: { China: 'CHN' } } },
    { chart: { type: 'bar', categories: ['2024'], series: [{ name: 'D', entityId: 'CHN', values: [1], fill: { k: 'solid', gray: '#A6A6A6' } }] } },
  ] };
  assert.equal((await json('check_figure', { figures: [someMap] })).issues[0].entity, 'CHN');

  const bar = (values, options = {}) => ({ type: 'bar', categories: ['가', '나', '다'],
    valueLabels: 'all', series: [{ name: '값', values }], ...options });
  const triangle = (c) => ({ type: 'triangle', points: [{ label: '산업구조 A', a: 50, b: 30, c }] });
  const cumulative = (last, options = {}) => ({ type: 'scatter', yLabel: '누적 발생 건수(건)', ...options,
    points: [{ x: 3, y: last, label: '3월' }, { x: 1, y: 2, label: '1월' }, { x: 2, y: 5, label: '2월' }] });
  const stacked = (last, options = {}) => ({ type: 'stacked', unit: '%', categories: ['지역 A'],
    series: [50, 30, last].map((value, i) => ({ name: String(i + 1), values: [value] })), ...options });
  const cases = [
    ['missingBarValue', bar([2, null, 0]), bar([2, 1, 0])],
    ['invalidTrianglePercent', triangle(10), triangle(20)],
    ['decreasingCumulativeCount', cumulative(3), cumulative(5)],
    ['invalidStackedPercent', stacked(12, { max: 100 }), stacked(20, { percent: true })],
    ['invalidBarAxisMax', bar([12, 8, 4], { max: 10 }), bar([12, 8, 4], { max: 12 })],
  ];

  const missing = barChart(cases[0][1]);
  const missingGroup = missing.find(item => item.name === '막대 나');
  assert.deepEqual(missingGroup.items.map(item => [item.t, item.str]), [['text', '—'], ['text', '나']]);
  assert.ok(missing.some(item => item.str === '—: 자료 없음'));
  assert.ok(missing.find(item => item.name === '막대 다').items.some(item => item.name === '값' && item.str === '0'));
  const short = barChart(bar([2]));
  assert.equal(short.filter(item => item.items?.some(child => child.name === '결측값')).length, 2);
  const incompleteStack = stacked(null, { max: 100 });
  assert.ok(barChart(incompleteStack).find(item => item.name === '막대 지역 A').items.every(item => item.t === 'text'));

  assert.ok(!triangleChart(cases[1][1]).some(item => item.name === '점 산업구조 A'));
  const dot = triangleChart(cases[1][2]).find(item => item.name === '점 산업구조 A').items[0];
  assert.ok(Math.abs(dot.x + 0.9 - (22 + 55 * 0.2 + 55 * 0.5 * 0.3)) < 1e-8);
  assert.ok(Math.abs(dot.y + 0.9 - (6 + (55 * Math.sqrt(3) / 2) * 0.7)) < 1e-8);
  assert.ok(triangleChart({ type: 'triangle', points: [{ label: 'B', values: [0, 100, 0] }] }).some(item => item.name === '점 B'));

  const expanded = barChart(cases[4][1]);
  assert.ok(expanded.find(item => item.name === '막대 가').items[0].y >= expanded[0].items[0].pts[1][1]);
  const negativeStack = { type: 'stacked', max: 10, categories: ['가'],
    series: [{ name: '앞', values: [12] }, { name: '뒤', values: [-4] }] };
  const [negativeIssue] = (await json('check_figure', { figures: [{ chart: negativeStack }] })).issues;
  assert.equal(negativeIssue.code, 'invalidBarAxisMax');
  assert.equal(negativeIssue.required, 12);

  const badPreviews = [];
  for (const [code, bad, good] of cases) {
    const invalid = await preview({ chart: bad });
    badPreviews.push(invalid.previewId);
    assert.ok(invalid.warning, code);
    const fault = await json('check_figure', { previewId: invalid.previewId });
    assert.deepEqual(fault.issues.map(issue => issue.code), [code]);
    await rpc('make_figures', { previewId: invalid.previewId, outDir, confirmed: true }, true);
    await rpc('make_figures', { figures: [{ chart: bad }], outDir, confirmed: true }, true);
    assert.deepEqual(fs.readdirSync(outDir), []);

    const valid = await preview({ chart: good });
    assert.ok(!valid.warning, code);
    assert.equal((await json('check_figure', { previewId: valid.previewId })).issueCount, 0);
    const files = (await json('make_figures', { previewId: valid.previewId, name: code,
      formats: ['hwpx', 'pptx'], outDir, confirmed: true })).files;
    assert.equal(files.length, 2);
    for (const file of files) {
      const entry = file.endsWith('.hwpx') ? 'Contents/section0.xml' : 'ppt/slides/slide1.xml';
      const xml = strFromU8(unzipSync(fs.readFileSync(file))[entry]);
      assert.doesNotMatch(xml, /자료 없음/);
      if (code === 'missingBarValue') assert.match(xml, /<[^:>]+:t>0<\//);
      if (code === 'invalidTrianglePercent') assert.match(xml, /산업구조 A/);
    }
    for (const file of fs.readdirSync(outDir)) fs.unlinkSync(path.join(outDir, file));
  }

  const badBatch = await json('check_questions_batch', { confirmed: true, outDir,
    items: badPreviews.map(previewId => ({ kind: 'chart', previewId, choices })) });
  assert.deepEqual(badBatch, cases.map(() => ({ revise: [1, 2, 3, 4, 5] })));
  assert.deepEqual(fs.readdirSync(outDir), []);
  assert.equal((await json('check_figure', { figures: [
    { chart: cumulative(3, { cumulative: false }) }, { chart: stacked(12, { max: 100, percent: false }) },
    { chart: bar([2, 5, 3], { unit: '건' }) },
  ] })).issueCount, 0);
  const cumulativeBar = bar([2, 5, 3], { cumulative: true });
  const cumulativeScatter = { ...cumulative(3, { cumulative: true }), yLabel: undefined };
  const ordered = await json('check_figure', { figures: [{ chart: cumulativeBar }, { chart: cumulativeScatter }] });
  assert.deepEqual(ordered.issues.map(issue => issue.code), ['decreasingCumulativeCount', 'decreasingCumulativeCount']);
  assert.equal((await json('check_figure', { observations: { cumulativeCounts: true, counts: [
    { where: '1월', value: 2 }, { where: '2월', value: 5 }, { where: '3월', value: 3 },
  ] } })).issues[0].code, 'decreasingCumulativeCount');
  console.log('Five chart audit regressions: invalid previews rejected; valid previews exported in HWPX and PPTX.');

  const old = (await preview(pop([ga, na, da, ra], regions))).previewId;
  const changed = (await preview(pop([na, da, ra, ga], regions))).previewId;
  const reorder = (await preview(pop([ra, da, na, ga], [...regions].reverse()))).previewId;
  const check = (args) => json('check_chart_question', { responseMode: 'compact', ...args });
  const first = await check({ previewId: old, choices });
  assert.equal(first.answer, 1);
  const retry = await check({ previewId: changed, previousQuestionId: first.questionId });
  assert.equal(retry.previousAnswer, 1);
  assert.equal(retry.answer, null);
  assert.deepEqual(retry.correctChoices, [2, 5]);
  assert.equal(retry.questionId, undefined);
  await rpc('make_figures', { previewId: changed, questionId: first.questionId, confirmed: true, outDir }, true);
  const stable = await check({ previewId: reorder, previousQuestionId: first.questionId });
  assert.equal(stable.answer, 1);
  assert.notEqual(stable.questionId, first.questionId);
  assert.equal((await json('make_figures', { previewId: reorder, questionId: stable.questionId, confirmed: true, outDir })).files.length, 1);
  const energyPreview = (await preview(energyFigure)).previewId;
  const countPreview = (await preview(countPart)).previewId;
  const item = previewId => ({ kind: 'previous', previewId, previousQuestionId: first.questionId });
  const items = [item(energyPreview), item(countPreview), item(reorder), item(changed)];
  await rpc('check_questions_batch', { items, confirmed: false, outDir }, true);
  await rpc('check_questions_batch', { items: [...items, item('expired')], confirmed: true, outDir }, true);
  const result = await json('check_questions_batch', { items, confirmed: true, outDir });
  assert.equal(result.length, 4);
  assert.deepEqual(result.slice(0, 2), [{ revise: [1, 2, 3, 4, 5] }, { revise: [1, 2, 3, 4, 5] }]);
  assert.deepEqual(result[3], { revise: [2, 5] });
  assert.deepEqual(Object.keys(result[2]), ['hwpx']);
  assert.ok(fs.statSync(result[2].hwpx).size > 1000);
  const repeat = await json('check_questions_batch', { items, confirmed: true, outDir });
  assert.notEqual(repeat[2].hwpx, result[2].hwpx);
  const fresh = await json('check_questions_batch', { items: [{ kind: 'chart', previewId: changed, choices }], confirmed: true, outDir });
  assert.deepEqual(fresh, [{ revise: [2,5] }]);
  console.log('PNG-derived cases: 4 country fill mismatches, 5 non-integer count positions, edited answer set 1 -> 2 and 5; independent permutation stays 1.');
} finally {
  await client.close();
  await server.close();
  fs.rmSync(outDir, { recursive: true, force: true });
}
