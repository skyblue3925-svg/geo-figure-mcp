import { renderMap } from './maps.js';
import { koreanPeriod, mapError } from './korea.js';
import { z } from 'zod';
import { CLASS_FILLS, SERIES_FILLS } from './scene.js';
import { barChartData, chartNumber, isFullPercent, triangleData } from './charts.js';

const label = z.string().trim().min(1).max(120);
const solidOrHatch = z.object({
  k: z.enum(['solid', 'hatch']),
  p: z.string().optional(),
  gray: z.string().regex(/^#[0-9a-f]{6}$/i).optional(),
});
export const auditObservations = z.strictObject({
  fills: z.array(z.strictObject({ entity: label, where: label, fill: solidOrHatch })).max(300).optional(),
  counts: z.array(z.strictObject({ where: label, value: z.number() })).max(300).optional(),
  cumulativeCounts: z.boolean().optional().describe('counts가 한 기간의 시간순 누적값이면 true'),
});

const average = /평균|average|\bmean\b/i;
const cumulativeCount = /누적\s*[^()（）]*?(?:건수|횟수)|\bcumulative\b/i;
const isCumulative = (chart, ...labels) => chart.cumulative ?? labels.some(text => cumulativeCount.test(text ?? ''));
const isCountLabel = label => !average.test(label) && /^(?:건|.*[（(]\s*건\s*[)）])$/.test(label.trim());

function fillCode(fill) {
  const color = (fill.gray ?? '#FFFFFF').toUpperCase();
  return fill.k === 'hatch' ? 'hatch:' + (fill.p || 'slash') + ':' + color : fill.k + ':' + color;
}

export function auditFigureData(figures, observations = {}, project = renderMap) {
  const issues = [];
  const auditFills = entries => {
    const byEntity = new Map();
    for (const { entity, where, fill } of entries) {
      const code = fillCode(fill);
      if (!byEntity.has(entity)) byEntity.set(entity, new Map());
      const styles = byEntity.get(entity);
      if (!styles.has(code)) styles.set(code, where);
    }
    for (const [entity, styles] of byEntity) {
      if (styles.size > 1) issues.push({ code: 'entityFillMismatch', entity,
        styles: [...styles].map(([fill, where]) => ({ fill, where })) });
    }
  };
  const auditCounts = (entries, cumulative = false) => {
    let previous;
    for (const { where, value, time } of entries) {
      if (value == null) continue;
      if (!Number.isSafeInteger(value) || value < 0) {
        issues.push({ code: 'invalidCount', where, value });
        continue;
      }
      if (cumulative && time !== null) {
        if (previous && value < previous.value) {
          issues.push({ code: 'decreasingCumulativeCount', where, value, previous });
        }
        previous = { where, value };
      }
    }
  };
  if (observations.fills) auditFills(observations.fills);
  if (observations.counts) auditCounts(observations.counts, observations.cumulativeCounts);
  for (const [i, figure] of figures.entries()) {
    const fills = [];
    for (const [j, part] of (figure.parts || [figure]).entries()) {
      const location = '그림 ' + (i + 1) + ' 자료 ' + (j + 1) + (part.caption ? ' ' + part.caption : '');
      let map = part.map;
      if (map && map.type !== 'contour') {
        try {
          const period = figure.link?.mapPart === j && figure.link?.kind !== 'climate' && figure.link?.metadata?.period;
          if (period && koreanPeriod(period) !== koreanPeriod(map.period ?? period))
            mapError('invalidMapPeriod', '지도와 연결 통계의 기준 시점이 다릅니다.');
          if (period && !map.period && koreanPeriod(period) < 202307 &&
              (!map.within || map.within.some(v => /대구|경북|경상북/.test(v))))
            mapError('invalidMapPeriod', '군위군 편입 이전 자료입니다. 연결 지도를 다시 생성하세요.');
          map = project(map).spec;
        } catch (error) {
          issues.push({ code: error.code || 'invalidMap', where: location, message: error.message });
        }
      }
      for (const [region, entity] of Object.entries(map?.entityIds ?? {})) {
        const fill = CLASS_FILLS[map.classes?.[region]];
        if (entity && fill) fills.push({ entity, where: location + ' / ' + region, fill });
      }
      const chart = part.chart;
      if (!chart) continue;
      if (['bar', 'stacked', 'deviation'].includes(chart.type)) {
        const { percent, limit, max, values } = barChartData(chart);
        const categories = chart.categories ?? [];
        const seriesList = chart.series ?? [];
        for (const [m, row] of values.entries()) {
          const where = location + ' / ' + categories[m];
          const missing = seriesList.filter((_, k) => row[k] === null).map(series => series.name);
          if (missing.length) issues.push({ code: 'missingBarValue', where, series: missing });
          else if (percent) {
            const total = row.reduce((sum, value) => sum + value, 0);
            if (!isFullPercent(total) || row.some(value => value < 0 || value > 100)) {
              issues.push({ code: 'invalidStackedPercent', where, total });
            }
          }
        }
        if (chart.max != null && (limit === null || max - limit > 1e-10 * Math.max(max, Math.abs(limit)))) {
          issues.push({ code: 'invalidBarAxisMax', where: location, max: chart.max, required: max });
        }
        for (const [k, series] of seriesList.entries()) {
          const entity = series.entityId || (figure.audit?.entityFills === true ? series.name : '');
          if (entity && entity !== '기타' && values.some(row => row[k] !== null && row[k] !== 0)) {
            fills.push({ entity, where: location, fill: series.fill || SERIES_FILLS[k % SERIES_FILLS.length] });
          }
          const inferred = chart.type !== 'deviation' && !average.test(series.name ?? '') &&
            (chart.cumulative === true || isCountLabel(String(series.unit ?? chart.unit ?? chart.yLabel ?? '')));
          if (series.measure === 'count' || (series.measure === undefined && inferred)) {
            auditCounts(values.map((row, m) => ({
              where: location + ' / ' + (series.name || '') + ' / ' + categories[m], value: row[k],
            })), isCumulative(chart, chart.yLabel, series.name, part.caption, figure.title));
          }
        }
      }
      if (['scatter', 'bubble'].includes(chart.type)) {
        const countAxis = chart.countAxis ?? (chart.cumulative === true && !isCountLabel(String(chart.xLabel ?? '')) ? 'y' : null);
        for (const axis of ['x', 'y']) {
          if (countAxis !== axis && !isCountLabel(String(chart[axis + 'Label'] ?? ''))) continue;
          const cumulative = isCumulative(chart, chart[axis + 'Label'], part.caption, figure.title);
          const timeAxis = axis === 'y' ? 'x' : 'y';
          const entries = (chart.points ?? []).map((point, m) => ({
            where: location + ' / ' + axis + ' / ' + (point.label || m + 1),
            value: point[axis], time: chartNumber(point[timeAxis]),
          }));
          if (cumulative) entries.sort((a, b) => (a.time ?? Infinity) - (b.time ?? Infinity));
          auditCounts(entries, cumulative);
        }
      }
      if (chart.type === 'triangle') {
        for (const [m, point] of (chart.points ?? []).entries()) {
          const { components, total, valid } = triangleData(point);
          if (!valid) issues.push({ code: 'invalidTrianglePercent', where: location + ' / ' + (point.label || m + 1),
            components, total });
        }
      }
    }
    auditFills(fills);
  }
  return { issueCount: issues.length, issues };
}

export function requireCleanFigureData(figures, project) {
  const { issueCount, issues } = auditFigureData(figures, {}, project);
  if (!issueCount) return;
  const description = issues.slice(0, 4).map(issue => {
    switch (issue.code) {
      default: return issue.where + ' ' + issue.message;
      case 'entityFillMismatch': return issue.entity + '의 색·무늬가 자료별로 다름';
      case 'invalidCount': return issue.where + '의 건수 ' + issue.value + ' (0 이상의 정수 필요)';
      case 'decreasingCumulativeCount': return issue.where + '의 누적 건수가 ' + issue.previous.value + '에서 ' + issue.value + '로 감소';
      case 'missingBarValue': return issue.where + '의 값 누락·비수치 (' + issue.series.join(', ') + ')';
      case 'invalidStackedPercent': return issue.where + '의 구성비는 0~100%이고 합계가 100%여야 함 (현재 합계 ' + issue.total + '%)';
      case 'invalidTrianglePercent': return issue.where + '의 세 비율은 0~100%이고 합계가 100%여야 함';
      case 'invalidBarAxisMax': return issue.where + '의 축 상한 ' + issue.max + ' (최소 ' + issue.required + ' 필요)';
    }
  });
  throw new Error('그림 검산 오류 ' + issueCount + '건 · ' + description.join(' / ') + '. check_figure를 호출해 확인하세요.');
}
