// An actual workload must not block Render's 5 s HTTP health probe.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';

export async function checkResponsiveness(base,token) {
  const cases=JSON.parse(await readFile(new URL('./exam-layout.json',import.meta.url),'utf8'));
  const figures=Object.entries(cases).filter(([k])=>/^[KW]/.test(k)).map(([,v])=>v);
  assert.equal(figures.length,12);
  const status=async()=>{
    const res=await fetch(base+'/health',{signal:AbortSignal.timeout(5000)});
    assert.equal(res.status,200);
    return res.json();
  };
  const first=await status();
  assert.ok(first.ok && first.instance && first.worker);
  const rpc=async(name,args,id)=>{
    const res=await fetch(base+'/mcp',{
      method:'POST',signal:AbortSignal.timeout(120000),
      headers:{Authorization:'Bearer '+token,Accept:'application/json, text/event-stream','Content-Type':'application/json'},
      body:JSON.stringify({jsonrpc:'2.0',id,method:'tools/call',params:{name,arguments:{responseMode:'compact',...args}}})
    });
    assert.equal(res.status,200);
    const body=await res.json();
    assert.equal(body.id,id);
    assert.ok(!body.result.isError,body.result.content.at(-1).text);
    return body.result.content.at(-1).text;
  };
  let finished=false,probes=0;
  const exercise=async()=>{
    const preview=await rpc('preview_figures',{figures,paper:'A4'},1001);
    const previewId=preview.match(/previewId: ([a-f0-9]+)/)?.[1];
    assert.ok(previewId);
    const checked=JSON.parse(await rpc('check_figure',{previewId},1002));
    assert.equal(checked.issueCount,0);
    assert.equal(checked.print.paper,'A4');
    const saved=JSON.parse(await rpc('make_figures',{previewId,confirmed:true},1003));
    assert.equal(saved.files.length,2);
    for(const url of saved.files) {
      assert.equal(new URL(url).origin,base);
      const response=await fetch(url);
      assert.equal(response.status,200);
      assert.ok((await response.arrayBuffer()).byteLength>10000);
    }
  };
  async function probe() {
    while(!finished) {
      await delay(100);
      const current=await status();
      assert.deepEqual(current,first);
      if(!finished) probes++;
    }
  }
  await Promise.all([exercise().finally(()=>{finished=true;}),probe()]);
  assert.ok(probes>0);
  assert.deepEqual(await status(),first);
  console.log('Remote 12-map print job passed with',probes,'concurrent health probes.');
}
