// SGIS 지도 판과 군위군 편입 시점은 서로 다르다. 경계 병합 전에 적용한다.
export function mapError(code, message) {
  throw Object.assign(new Error(message), { code });
}

export function koreanPeriod(period) {
  if (period == null || period === '') return null;
  const match = /^(\d{4})(?:[-./]?(0[1-9]|1[0-2])(?:[-./]?\d\d)?)?$/.exec(String(period));
  if (!match) mapError('invalidMapPeriod', '통계 기준 시점을 YYYY 또는 YYYYMM으로 지정하세요.');
  // 연 단위 2026년 통계는 기존 내장 통계와 동일하게 개편 전 판을 쓴다.
  return Number(match[1] + (match[2] ?? (match[1] === '2026' ? '01' : '12')));
}

export function mapEdition(edition, period) {
  const date = koreanPeriod(period);
  const expected = date && date < 202607 ? '2025' : '2026';
  if (edition != null && (!['2025', '2026'].includes(String(edition)) || (date && String(edition) !== expected))) {
    mapError('invalidMapEdition', '자료 기준 시점에 맞는 지도 판을 지정하세요. ' + (date ? period + ' → ' + expected : '2025 또는 2026'));
  }
  return String(edition ?? expected);
}

const aliases = new Map(Object.entries({
  서울특별시: '서울', 서울시: '서울', 세종특별자치시: '세종', 세종시: '세종',
  부산광역시: '부산', 대구광역시: '대구', 인천광역시: '인천', 광주광역시: '광주', 대전광역시: '대전', 울산광역시: '울산',
  부산시: '부산', 대구시: '대구', 인천시: '인천', 대전시: '대전', 울산시: '울산',
  경기도: '경기', 강원도: '강원', 강원특별자치도: '강원', 충청북도: '충북', 충청남도: '충남',
  전라북도: '전북', 전북특별자치도: '전북', 전라남도: '전남', 전남광주통합특별시: '전남광주',
  경상북도: '경북', 경상남도: '경남', 제주도: '제주', 제주특별자치도: '제주',
}));

export function koreanName(value) {
  const [first, ...rest] = String(value).trim().split(/\s+/);
  return [aliases.get(first) ?? first, ...rest].join(' ');
}

export function normalizeScope(within) {
  if (within === undefined) return;
  if (!Array.isArray(within) || !within.length || within.some(v => typeof v !== 'string' || !v.trim()))
    mapError('invalidMapScope', 'within에는 시·도 이름을 하나 이상 지정하세요.');
  const scope = within.map(koreanName);
  if (new Set(scope).size !== scope.length) mapError('invalidMapScope', 'within의 시·도 이름이 중복됩니다.');
  return scope;
}

export function focusRegions(features, within) {
  if (!within) return features;
  const missing = within.filter(n => !features.some(f => f.sido === n));
  if (missing.length) mapError('invalidMapScope', '해당 지도 판에 없는 시·도 이름입니다. ' + missing.join(', ') + ' (list_regions로 확인)');
  return features.filter(f => within.includes(f.sido));
}

// 모든 속성이 같은 전칭으로 해석되어야 색, 기호, 흐름선이 다른 구에 붙지 않는다.
export function resolveKoreanMap(spec, focus) {
  const names = new Map();
  for (const f of focus) {
    for (const key of new Set([f.full, f.name])) {
      if (!names.has(key)) names.set(key, []);
      names.get(key).push(f.full);
    }
  }
  function resolve(key) {
    const matches = names.get(koreanName(key));
    if (!matches) mapError('unknownMapRegion', '지도 범위에 해당 지역이 없습니다. ' + key + '. list_regions로 해당 연도의 지역명을 확인하세요.');
    if (matches.length !== 1) mapError('ambiguousMapRegion', key + '의 시·도를 지정하세요. ' + matches.join(', '));
    return matches[0];
  }
  function convert(values) {
    if (!values) return;
    const out = {};
    for (const [key, value] of Object.entries(values)) {
      const name = resolve(key);
      if (Object.hasOwn(out, name)) mapError('duplicateMapRegion', '중복 지정한 지역 ' + name);
      out[name] = value;
    }
    return out;
  }
  return { ...spec, classes: convert(spec.classes), labels: convert(spec.labels), entityIds: convert(spec.entityIds),
    flows: spec.flows?.map(f => ({ ...f, from: resolve(f.from), to: resolve(f.to) })) };
}
