import { S, DEFAULT_STYLE } from '../src/scene.js';
import { arrangeFreeText } from '../src/label-layout.js';
import { makeFigure } from '../src/build.js';
import { buildHwpx } from '../src/hwpx.js';
import { buildPptx } from '../src/pptx.js';
import { unzipSync, zipSync, strFromU8, strToU8 } from 'fflate';
import fs from 'node:fs';
import path from 'node:path';

export const examples = {
  map: {title:'수도권 위치',map:{labels:{서울:'서울',인천:'인천',경기:'경기'},width:65,detail:'low',labelStyle:'plain'}},
  bar: {title:'시군별 지수 (예시값)',chart:{type:'bar',categories:['경기도 수원시','경기도 성남시','경기도 고양시','경기도 화성시','경기도 용인시'],width:60,series:[{name:'지수',values:[102,93,87,121,98]}]}},
  scatter: {title:'산점도 기호 (예시값)',chart:{type:'scatter',points:[{label:'A',x:5,y:5},{label:'B',x:5.3,y:5.1}],xTicks:[0,5,10],yTicks:[0,5,10]}}
};

// 이전 인쇄 실험을 재현한다. 실제 문구는 항상 원본에서 가져온다.
export function proof(repair=true) {

 const items=[S.rect(0,0,136,90,{stroke:0.3}),S.line([[50,0],[50,90]],{stroke:0.2})];
 const txt=(x,y,s,size=14)=>items.push(S.text(x,y,s,{size}));
 const label='경기도 주간 인구 지수';
 ['기호 간격 확보','기호 겹침','항목명 기준','좁은 글상자','다른 도형에 가림'].forEach((s,i)=>{
   const y=9+i*18;
   if(i)items.push(S.line([[0,y-9],[136,y-9]],{stroke:0.2}));
   txt(25,y,s,10);
   if(i<2){
    txt(88,y,'A',20);
    txt(i===0?98:89.2,y,'B',20);
   } else {
    txt(93,y,label);
    if(i===4)items.push(S.rect(96,y-5,35,10,{stroke:0,fill:{k:'solid',gray:'#FFFFFF'}}));
   }
 });

 return {title:'기호와 글자 출력 실험',items:repair ? arrangeFreeText(items) : items,w:136,h:90};
}

// 완성된 XML에서 검사할 글자만 숨긴다. 다시 배치하면 비교할 좌표가 바뀐다.
export function hideText(bytes,ext,labels) {
  const z=unzipSync(bytes);
  const key=ext==='hwpx' ? 'Contents/section0.xml' : 'ppt/slides/slide1.xml';
  let xml=strFromU8(z[key]);
  for (const s of labels) {
    if (!xml.includes('>'+s+'<')) throw Error('없는 기호 ' + s);
    xml=xml.replaceAll('>'+s+'<','><');
  }
  z[key]=strToU8(xml);
  if (ext==='hwpx') z.mimetype=[z.mimetype,{level:0}];
  return zipSync(z);
}

export async function saveLabelSamples(out) {
  for (const [name,spec] of Object.entries({ ...examples, proof:null })) {
    const scene = spec ? await makeFigure(spec,DEFAULT_STYLE) : proof();
    for (const [ext,build] of [['hwpx',buildHwpx],['pptx',buildPptx]]) {
      const data=build([scene]);
      const write=(suffix,bytes)=>fs.writeFileSync(path.join(out,name+suffix+'.'+ext),bytes);
      write('',data);
      const labels = name==='bar' ? spec.chart.categories : name==='map' ? Object.values(spec.map.labels) : ['A','B'];
      write('-left',hideText(data,ext,labels.filter((_,i)=>i%2)));
      write('-right',hideText(data,ext,labels.filter((_,i)=>!(i%2))));
      write('-empty',hideText(data,ext,labels));
    }
  }
}
