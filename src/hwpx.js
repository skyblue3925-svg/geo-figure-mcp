import { printPaper } from './print-geometry.js';
import { tableAppendix } from './hwpx-table.js';
// 장면 → HWPX. 그림 한 장 = 한글 '묶음 개체' 하나. 안의 다각형·선·글상자는 묶음을 풀면 하나씩 고칠 수 있다.
// 글꼴은 한글 기본 글꼴(함초롬)을 기본으로 써서 어느 PC 에서도 바뀌지 않게 한다.
import fs from 'node:fs';
import { zipSync, strToU8 } from 'fflate';
import { DEFAULT_STYLE } from './scene.js';
import { hwpLayout, hwpTextWidth as textWidth } from './hwp-layout.js';
import { verifyHwpx } from './output-audit.js';
const TPL = new URL('../templates/hwpx/', import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, TPL), 'utf8');
const MM = 283.465;
const u = (mm) => Math.round(mm * MM);
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const HATCH = { slash: 'SLASH', backslash: 'BACK_SLASH', cross: 'CROSS', diagcross: 'CROSS_DIAGONAL', horz: 'HORIZONTAL', vert: 'VERTICAL' };
const PAGE_W = 59528, PAGE_H = 84186, ML = u(20), MT = u(15);

export function buildHwpx(figs, opts = {}) {
  const style = { ...DEFAULT_STYLE, ...(opts.style || {}) };
  let header = read('Contents/header.xml');
  // ---- 글꼴: 템플릿 0=함초롬돋움, 1=함초롬바탕. 다른 글꼴이면 추가한다
  const fontId = (face) => {
    const m = header.match(/<hh:fontface lang="HANGUL" fontCnt="\d+">([\s\S]*?)<\/hh:fontface>/);
    const found = [...m[1].matchAll(/<hh:font id="(\d+)" face="([^"]+)"/g)].find((x) => x[2] === face);
    if (found) return +found[1];
    let id;
    header = header.replace(/<hh:fontface lang="(\w+)" fontCnt="(\d+)">([\s\S]*?)<\/hh:fontface>/g, (all, lang, cnt, body) => {
      id = +cnt;
      return `<hh:fontface lang="${lang}" fontCnt="${id + 1}">${body}<hh:font id="${id}" face="${esc(face)}" type="TTF" isEmbedded="0"><hh:typeInfo familyType="FCAT_GOTHIC" weight="6" proportion="4" contrast="0" strokeVariation="1" armStyle="1" letterform="1" midline="1" xHeight="1"/></hh:font></hh:fontface>`;
    });
    return id;
  };
  const CH = new Map();
  const charPr = (size, bold, face = style.font, color = '#000000') => {
    const k = `${size}|${bold}|${face}|${color}`;
    if (CH.has(k)) return CH.get(k);
    const f = fontId(face);
    const m = header.match(/<hh:charProperties itemCnt="(\d+)">/);
    const id = +m[1];
    const a = (v) => `hangul="${v}" latin="${v}" hanja="${v}" japanese="${v}" other="${v}" symbol="${v}" user="${v}"`;
    const xml = `<hh:charPr id="${id}" height="${Math.round(size * 100)}" textColor="${color}" shadeColor="none" useFontSpace="0" useKerning="0" symMark="NONE" borderFillIDRef="2"><hh:fontRef ${a(f)}/><hh:ratio ${a(100)}/><hh:spacing ${a(0)}/><hh:relSz ${a(100)}/><hh:offset ${a(0)}/>${bold ? '<hh:bold/>' : ''}<hh:underline type="NONE" shape="SOLID" color="#000000"/><hh:strikeout shape="NONE" color="#000000"/><hh:outline type="NONE"/><hh:shadow type="NONE" color="#C0C0C0" offsetX="10" offsetY="10"/></hh:charPr>`;
    header = header.replace(m[0], `<hh:charProperties itemCnt="${id + 1}">`).replace('</hh:charProperties>', xml + '</hh:charProperties>');
    CH.set(k, id);
    return id;
  };
  const PP = new Map();
  // fixed: 줄 높이를 HWPUNIT 로 고정(그림 자리 비우기)
  const paraPr = (align, line = 100, next = 0, fixed = 0, wrapWords = false) => {
    const k = `${align}|${line}|${next}|${fixed}|${wrapWords}`;
    if (PP.has(k)) return PP.get(k);
    const m = header.match(/<hh:paraProperties itemCnt="(\d+)">/);
    const id = +m[1];
    const mg = (s) => `<hh:margin><hc:intent value="0" unit="HWPUNIT"/><hc:left value="0" unit="HWPUNIT"/><hc:right value="0" unit="HWPUNIT"/><hc:prev value="0" unit="HWPUNIT"/><hc:next value="${next * s}" unit="HWPUNIT"/></hh:margin>${fixed ? `<hh:lineSpacing type="FIXED" value="${fixed * s}" unit="HWPUNIT"/>` : `<hh:lineSpacing type="PERCENT" value="${line}" unit="HWPUNIT"/>`}`;
    const xml = `<hh:paraPr id="${id}" tabPrIDRef="0" condense="0" fontLineHeight="0" snapToGrid="0" suppressLineNumbers="0" checked="0" textDir="LTR"><hh:align horizontal="${align}" vertical="BASELINE"/><hh:heading type="NONE" idRef="0" level="0"/><hh:breakSetting breakLatinWord="${wrapWords ? 'BREAK_WORD' : 'KEEP_WORD'}" breakNonLatinWord="${wrapWords ? 'BREAK_WORD' : 'KEEP_WORD'}" widowOrphan="0" keepWithNext="0" keepLines="0" pageBreakBefore="0" lineWrap="BREAK"/><hh:autoSpacing eAsianEng="0" eAsianNum="0"/><hp:switch><hp:case hp:required-namespace="http://www.hancom.co.kr/hwpml/2016/HwpUnitChar">${mg(1)}</hp:case><hp:default>${mg(2)}</hp:default></hp:switch><hh:border borderFillIDRef="2" offsetLeft="0" offsetRight="0" offsetTop="0" offsetBottom="0" connect="0" ignoreMargin="0"/></hh:paraPr>`;
    header = header.replace(m[0], `<hh:paraProperties itemCnt="${id + 1}">`).replace('</hh:paraProperties>', xml + '</hh:paraProperties>');
    PP.set(k, id);
    return id;
  };

  let nid = 1700000000;
  const next = () => ++nid;
  const I = 'e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"';
  const lineShape = (w, o = {}) => `<hp:lineShape color="${o.gray || '#000000'}" width="${w ? Math.max(u(w), 12) : 0}" style="${!w ? 'NONE' : o.dash ? 'DASH' : 'SOLID'}" endCap="FLAT" headStyle="NORMAL" tailStyle="${o.arrow ? 'ARROW' : 'NORMAL'}" headfill="1" tailfill="1" headSz="MEDIUM_MEDIUM" tailSz="MEDIUM_MEDIUM" outlineStyle="NORMAL" alpha="0"/>`;
  const fillBrush = (f) => {
    if (!f || f.k === 'none') return '';
    if (f.k === 'solid') return `<hc:fillBrush><hc:winBrush faceColor="${f.gray}" hatchColor="#000000" alpha="0"/></hc:fillBrush>`;
    return `<hc:fillBrush><hc:winBrush faceColor="${f.gray || '#FFFFFF'}" hatchColor="#000000" hatchStyle="${HATCH[f.p] || 'SLASH'}" alpha="0"/></hc:fillBrush>`;
  };
  const shadow = '<hp:shadow type="NONE" color="#B2B2B2" offsetX="0" offsetY="0" alpha="0"/>';
  // All exported shape offsets are relative to the outer figure.
  const childMatrices = (`<hc:scaMatrix ${I}/><hc:rotMatrix ${I}/>`).repeat(2);
  const headU = (tag, Xa, Ya, W, H, extra = '') => {
    const X = Xa, Y = Ya;
    return `<hp:${tag} id="0" zOrder="0" numberingType="NONE" textWrap="IN_FRONT_OF_TEXT" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" href="" groupLevel="1" instid="${next()}"${extra}><hp:offset x="${X}" y="${Y}"/><hp:orgSz width="${W}" height="${H}"/><hp:curSz width="0" height="0"/><hp:flip horizontal="0" vertical="0"/><hp:rotationInfo angle="0" centerX="${Math.round(W / 2)}" centerY="${Math.round(H / 2)}" rotateimage="1"/><hp:renderingInfo><hc:transMatrix e1="1" e2="0" e3="${X}" e4="0" e5="1" e6="${Y}"/>${childMatrices}</hp:renderingInfo>`;
  };
  function emit({ item: it, points, x, y, X, Y, W, H }) {
    const head = (tag, extra) => headU(tag, X, Y, W, H, extra);
    const pt = (tag, p) => `<hc:${tag} x="${u(p[0]-x)}" y="${u(p[1]-y)}"/>`;
    if (it.t === 'poly') {
      return head('polygon') + lineShape(it.stroke) + fillBrush(it.fill) + shadow +
        points.map(p => pt('pt', p)).join('') + pt('pt', points[0]) + '</hp:polygon>';
    }
    if (it.t === 'line') {
      return head('line', ' isReverseHV="0"') + lineShape(it.stroke, it) + shadow +
        pt('startPt', points[0]) + pt('endPt', points[1]) + '</hp:line>';
    }
    const rect = head('rect', ` ratio="${it.t === 'ellipse' ? 50 : 0}"`);
    const corners = `<hc:pt0 x="0" y="0"/><hc:pt1 x="${W}" y="0"/><hc:pt2 x="${W}" y="${H}"/><hc:pt3 x="0" y="${H}"/>`;
    if (it.t !== 'text') return rect + lineShape(it.stroke) + fillBrush(it.fill) + shadow + corners + '</hp:rect>';
    const bg = it.box || it.halo ? fillBrush({ k: 'solid', gray: '#FFFFFF' }) : '';
    const body = `<hp:p id="0" paraPrIDRef="${paraPr('CENTER')}" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="${charPr(it.size, it.bold, style.font, it.color || '#000000')}"><hp:t>${esc(it.str)}</hp:t></hp:run></hp:p>`;
    return rect + lineShape(0) + bg + shadow + `<hp:drawText lastWidth="${W}" name="" editable="0"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="CENTER" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">${body}</hp:subList><hp:textMargin left="0" right="0" top="0" bottom="0"/></hp:drawText>` + corners + '</hp:rect>';
  }

  const P = (inner, pp, pageBreak = false) => `<hp:p id="0" paraPrIDRef="${pp}" styleIDRef="0" pageBreak="${Number(pageBreak)}" columnBreak="0" merged="0">${inner}</hp:p>`;
  const cTitle = charPr(10, true), cBody = charPr(10, false);
  const paper=printPaper(figs,opts);
  const layouts = figs.map(hwpLayout);
  const drawings = figs.map((f, k) => {
    const { objects, W, H } = layouts[k];
    const cont = `<hp:container id="${next()}" zOrder="${k}" numberingType="PICTURE" textWrap="IN_FRONT_OF_TEXT" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" href="" groupLevel="0" instid="${next()}"><hp:offset x="0" y="0"/><hp:orgSz width="${W}" height="${H}"/><hp:curSz width="0" height="0"/><hp:flip horizontal="0" vertical="0"/><hp:rotationInfo angle="0" centerX="${Math.round(W / 2)}" centerY="${Math.round(H / 2)}" rotateimage="1"/><hp:renderingInfo><hc:transMatrix ${I}/><hc:scaMatrix ${I}/><hc:rotMatrix ${I}/></hp:renderingInfo>${objects.map(emit).join('')}<hp:sz width="${W}" widthRelTo="ABSOLUTE" height="${H}" heightRelTo="ABSOLUTE" protect="0"/><hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="${paper?0:1}" allowOverlap="1" holdAnchorAndSO="0" vertRelTo="${paper?'PAPER':'PARA'}" horzRelTo="${paper?'PAPER':'COLUMN'}" vertAlign="TOP" horzAlign="LEFT" vertOffset="${paper?u(18):0}" horzOffset="${paper?u(10)+layouts[k].originX:0}"/><hp:outMargin left="0" right="0" top="0" bottom="${u(4)}"/><hp:shapeComment>${esc(f.title || '그림')}</hp:shapeComment></hp:container>`;
    return { f, cont, W, H };
  });

  const landscape = !paper && drawings.some(({ W }) => W > PAGE_W - 2 * ML);
  // 쪽에 다 안 들어가는 그림은 제목부터 다음 쪽으로 넘긴다(넘치면 한글이 그림을 앞 그림 위에 겹쳐 놓는다)
  const usable = (landscape ? PAGE_W : PAGE_H) - 2 * MT - u(5) - u(7) - u(6);
  const question = opts.question;
  const choiceLines = question?.choices.map((s, i) => '①②③④⑤'[i] + ' ' + s);
  if (question) {
    const pageWidth = (landscape ? PAGE_H : PAGE_W) - 2 * ML;
    const lines = [question.stem, ...(question.caption ? [question.caption] : []), ...choiceLines];
    if (drawings.length !== 1 || drawings[0].W > pageWidth || drawings[0].H + u(8 + (question.caption ? 6 : 0) + 3 + 5 * 5.6) > usable ||
        lines.some(line => u(textWidth(line, 10)) > pageWidth - u(3))) {
      throw new Error('문항과 그림이 A4 한 쪽에 들어가지 않습니다. 그림 크기나 기호 길이를 줄이세요.');
    }
  }
  const body = [];
  let used = 0;
  drawings.forEach(({ f, cont, H }, k) => {
    const first = k === 0 ? secPr(landscape,paper) : '';
    const need = u(8) + H + u(8);
    const brk = k > 0 && (paper || used + need > usable);
    used = brk ? need : used + need;
    body.push(P(`<hp:run charPrIDRef="${cTitle}">${first}<hp:t>${esc(question?.stem ?? f.title ?? '')}</hp:t></hp:run>`, paraPr('LEFT', 130, u(2))).replace('pageBreak="0"', `pageBreak="${brk ? 1 : 0}"`));
    if (question?.caption) {
      body.push(P(`<hp:run charPrIDRef="${cBody}"><hp:t>${esc(question.caption)}</hp:t></hp:run>`, paraPr('LEFT', 100, 0, u(6))));
    }
    // 그림은 '글 앞으로' 띄우고, 그림 높이만큼 고정 높이 문단으로 자리를 비운다 → 묶음을 풀어도 조각이 밀리지 않는다
    body.push(P(`<hp:run charPrIDRef="${cBody}">${cont}<hp:t/></hp:run>`, paraPr('LEFT', 100, paper ? 0 : u(question ? 3 : 8), paper ? u(5) : H)));
  });
  if (question) {
    for (const line of choiceLines) {
      body.push(P(`<hp:run charPrIDRef="${cBody}"><hp:t>${esc(line)}</hp:t></hp:run>`, paraPr('LEFT', 100, 0, u(5.6))));
    }
  }
  if (opts.tables?.length) {
    body.push(...tableAppendix(opts.tables, { width: (landscape ? PAGE_H : PAGE_W) - 2 * ML,
      usable, next, P, charPr, paraPr, esc, firstSection: drawings.length ? '' : secPr(landscape) }));
  }
  if (opts.keyText) {
    opts.keyText.split('\n').forEach((l, i) => body.push(`<hp:p id="0" paraPrIDRef="${paraPr('LEFT', 150)}" styleIDRef="0" pageBreak="${i === 0 ? 1 : 0}" columnBreak="0" merged="0"><hp:run charPrIDRef="${i === 0 ? cTitle : cBody}"><hp:t>${esc(l)}</hp:t></hp:run></hp:p>`));
  }

  const NS = header.match(/<hh:head (.*?) version=/)[1];
  const sec = `<?xml version="1.0" encoding="UTF-8" standalone="yes" ?><hs:sec ${NS}>${body.join('')}</hs:sec>`;
  const hpf = `<?xml version="1.0" encoding="UTF-8" standalone="yes" ?><opf:package ${NS} version="" unique-identifier="" id=""><opf:metadata><opf:title>지리 시험 자료</opf:title><opf:language>ko</opf:language></opf:metadata><opf:manifest><opf:item id="header" href="Contents/header.xml" media-type="application/xml"/><opf:item id="section0" href="Contents/section0.xml" media-type="application/xml"/><opf:item id="settings" href="settings.xml" media-type="application/xml"/></opf:manifest><opf:spine><opf:itemref idref="header" linear="yes"/><opf:itemref idref="section0" linear="yes"/></opf:spine></opf:package>`;
  const files = {
    mimetype: [strToU8('application/hwp+zip'), { level: 0 }],
    'version.xml': strToU8(read('version.xml')),
    'Contents/header.xml': strToU8(header),
    'Contents/section0.xml': strToU8(sec),
    'Contents/content.hpf': strToU8(hpf),
    'settings.xml': strToU8(read('settings.xml')),
    'META-INF/container.xml': strToU8(read('META-INF/container.xml')),
    'META-INF/manifest.xml': strToU8(read('META-INF/manifest.xml')),
    'META-INF/container.rdf': strToU8(read('META-INF/container.rdf')),
    'Preview/PrvText.txt': strToU8(figs.map((f) => f.title).join('\n')),
  };
  const bytes = zipSync(files, { level: 6 });
  verifyHwpx(bytes, figs, opts, layouts);
  return bytes;
}

function secPr(landscape,paper) {
  const mx=paper?u(10):ML, my=paper?u(10):MT;
  return '<hp:secPr id="" textDirection="HORIZONTAL" spaceColumns="1134" tabStop="8000" tabStopVal="4000" tabStopUnit="HWPUNIT" outlineShapeIDRef="1" memoShapeIDRef="0" textVerticalWidthHead="0" masterPageCnt="0">'
    + '<hp:grid lineGrid="0" charGrid="0" wonggojiFormat="0"/><hp:startNum pageStartsOn="BOTH" page="0" pic="0" tbl="0" equation="0"/>'
    + '<hp:visibility hideFirstHeader="0" hideFirstFooter="0" hideFirstMasterPage="0" border="SHOW_ALL" fill="SHOW_ALL" hideFirstPageNum="0" hideFirstEmptyLine="0" showLineNumber="0"/>'
    + '<hp:lineNumberShape restartType="0" countBy="0" distance="0" startNumber="0"/>'
    + `<hp:pagePr landscape="${landscape ? 'NARROWLY' : 'WIDELY'}" width="${paper?u(paper.w):PAGE_W}" height="${paper?u(paper.h):PAGE_H}" gutterType="LEFT_ONLY"><hp:margin header="${paper?0:u(5)}" footer="${paper?0:u(7)}" gutter="0" left="${mx}" right="${mx}" top="${my}" bottom="${my}"/></hp:pagePr>`
    + '<hp:footNotePr><hp:autoNumFormat type="DIGIT" userChar="" prefixChar="" suffixChar=")" supscript="0"/><hp:noteLine length="-1" type="SOLID" width="0.12 mm" color="#000000"/><hp:noteSpacing betweenNotes="283" belowLine="567" aboveLine="850"/><hp:numbering type="CONTINUOUS" newNum="1"/><hp:placement place="EACH_COLUMN" beneathText="0"/></hp:footNotePr>'
    + '<hp:endNotePr><hp:autoNumFormat type="DIGIT" userChar="" prefixChar="" suffixChar=")" supscript="0"/><hp:noteLine length="14692344" type="SOLID" width="0.12 mm" color="#000000"/><hp:noteSpacing betweenNotes="0" belowLine="567" aboveLine="850"/><hp:numbering type="CONTINUOUS" newNum="1"/><hp:placement place="END_OF_DOCUMENT" beneathText="0"/></hp:endNotePr>'
    + ['BOTH', 'EVEN', 'ODD'].map((t) => `<hp:pageBorderFill type="${t}" borderFillIDRef="1" textBorder="PAPER" headerInside="0" footerInside="0" fillArea="PAPER"><hp:offset left="1417" right="1417" top="1417" bottom="1417"/></hp:pageBorderFill>`).join('')
    + '</hp:secPr><hp:ctrl><hp:colPr id="" type="NEWSPAPER" layout="LEFT" colCount="1" sameSz="1" sameGap="0"/></hp:ctrl>';
}
