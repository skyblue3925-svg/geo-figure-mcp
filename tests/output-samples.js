import { makeFigure, exportFigures } from '../src/build.js';
import { DEFAULT_STYLE } from '../src/scene.js';

export const specs = {
  seoul: { title: '서울 자치구', map: { level: 'sigungu', within: ['서울특별시'], detail: 'low',
    classes: { '서울 중구': 5, '서울 종로구': 1 }, labels: { '서울 강남구': 'A' } } },
  san: { title: '산마리노', map: { region: 'world', width: 125, height: 82, detail: 'high',
    bbox: [11.4, 43, 13.5, 44.5], classes: { Italy: 2, 'San Marino': 5 } } },
  bars: { title: '막대 & 비교', chart: { type: 'bar', categories: ['가', '나'],
    series: [{ name: 'x', values: [1, 2] }] } },
};
export async function samples() {
  return Promise.all(Object.values(specs).map(spec => makeFigure(spec, DEFAULT_STYLE)));
}

export async function saveSamples(outDir) {
  const figs = await samples();
  for (const [i, name] of Object.keys(specs).entries()) {
    exportFigures([figs[i]], { name, outDir, style: DEFAULT_STYLE });
  }
}
