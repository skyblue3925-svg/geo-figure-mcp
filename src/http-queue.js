import { Worker } from 'node:worker_threads';

// One resident worker owns all preview IDs. Only the HTTP thread handles health,
// authentication, quotas and file downloads. Never build multiple atlases at once.
export function startQueue(file, workerData, { capacity=6, deadline=115000 }={}) {
  const pending=[];
  let worker, active, generation=0, ready=false;
  const unavailable=(status,message)=>Object.assign(new Error(message),{status});
  function launch() {
    generation++;
    ready=false;
    worker=new Worker(file,{workerData,resourceLimits:{maxOldGenerationSizeMb:224,maxYoungGenerationSizeMb:24}});
    worker.on('message',reply=>{
      if(reply.ready){ready=true;runNext();return;}
      const job=active;
      if(!job) return;
      active=undefined;
      clearTimeout(job.timer);
      job.resolve(reply);
      runNext();
    });
    worker.on('error',err=>console.error('MCP worker:',err.code||err.name));
    worker.once('exit',code=>{
      ready=false;
      if(active) {
        clearTimeout(active.timer);
        active.reject(unavailable(503,'작업이 중단되었습니다. 시안을 다시 생성하세요.'));
        active=undefined;
      }
      console.error('MCP worker exited',code);
      // Avoid a crash loop if a dependency is missing at startup.
      setTimeout(launch,1000);
    });
  }
  function runNext(){
    if(!ready || active) return;
    while(pending.length){
      const job=pending.shift();
      clearTimeout(job.timer);
      if(job.expired()) {job.resolve(null);continue;}
      active=job;
      job.timer=setTimeout(()=>{
        ready=false;
        worker.terminate();
      },deadline);
      try {
        worker.postMessage(job.payload);
      } catch (error) {
        clearTimeout(job.timer);
        active=undefined;
        job.reject(error);
        continue;
      }
      job.payload=null;
      return;
    }
  }
  launch();
  return {
    status:()=>({ready,generation}),
    full:()=>pending.length>=capacity,
    dispatch(payload,expired) {
      return new Promise((resolve,reject)=>{
        const job={payload,resolve,reject,expired};
        job.timer=setTimeout(()=>{
          const i=pending.indexOf(job);
          if(i>=0) {
            pending.splice(i,1);
            reject(unavailable(503,'대기 시간이 길어졌습니다. 잠시 후 다시 요청하세요.'));
          }
        },45000);
        pending.push(job);
        runNext();
      });
    }
  };
}
