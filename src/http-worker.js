import {parentPort,workerData} from 'node:worker_threads';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {WebStandardStreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import {createServer} from './tools.js';
import {createReferences} from './references.js';

const {FILES,PUBLIC_URL,KEEP_MIN}=workerData;
const references = createReferences(true);
const publish = {
  newDir: () => { const d = path.join(FILES, crypto.randomBytes(12).toString('hex')); fs.mkdirSync(d, { recursive: true }); return d; },
  keepText: KEEP_MIN >= 60 ? `${Math.round(KEEP_MIN / 60)}시간` : `${KEEP_MIN}분`,
  url: (p) => { const rel = path.relative(FILES, p).split(path.sep); return `${PUBLIC_URL}/files/${rel.map(encodeURIComponent).join('/')}`; },
};

setInterval(()=>{
  references.previews.purge();
  references.questions.purge();
  references.datasets.purge();
},300000).unref();

async function handle({headers,body}) {
  const mcp=createServer({remote:true,publish,references});
  const transport=new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator:undefined,enableJsonResponse:true
  });
  try {
    await mcp.connect(transport);
    const req=new Request(PUBLIC_URL+'/mcp',{method:'POST',headers});
    const res=await transport.handleRequest(req,{parsedBody:body});
    return {status:res.status,headers:Object.fromEntries(res.headers),data:await res.arrayBuffer()};
  } finally {
    await mcp.close();
  }
}
parentPort.on('message',async request=>{
  try {
    const response=await handle(request);
    parentPort.postMessage(response,[response.data]);
  } catch(err) {
    console.error('MCP request failed',err.code||err.name);
    parentPort.postMessage({status:500});
  }
});
parentPort.postMessage({ready:true});
