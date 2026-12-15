import {mkdtemp,mkdir,readFile,writeFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {CodexAgentDriver} from '../../unified-agent-runtime/src/drivers/codex/index.ts';
import {AgentDriverRouter} from '../src/driver-router.ts';
import {OrchestrationWorker} from '../../orchestration-worker/src/index.ts';
import {openSQLiteRuntimeStore} from '../../orchestration-worker/src/runtime-store.ts';
import {createCodexExecutionOptionsResolver} from '../../unified-agent-runtime/src/drivers/codex/execution-options.ts';
// Subscription limits and model output are fixtures. Native Codex, event normalization,
// conversation transfer, and runtime persistence are exercised directly.
const projectRoot = path.resolve(import.meta.dirname, '../../..');
const root = await mkdtemp(path.join(tmpdir(),'noop-native-transfer-'));
const bodies=[];
const server=createServer(async(req,res)=>{
  let raw='';for await(const chunk of req) raw+=chunk;
  const body=JSON.parse(raw);bodies.push(body);
  if(req.url.startsWith('/a/') && JSON.stringify(body.input).includes('Now recall the word and finish.')){res.writeHead(429,{'Content-Type':'application/json'});res.end(JSON.stringify({error:{type:'usage_limit_reached',code:'usage_limit_reached',message:'Test account quota exhausted'}}));return;}
  const id='resp_'+bodies.length;
  const text=bodies.length===1?'The secret test word is lapis.':'I remember lapis from the earlier turn.';
  const msg={id:'msg_'+bodies.length,type:'message',status:'completed',role:'assistant',content:[{type:'output_text',text,annotations:[]}]};
  res.writeHead(200,{'Content-Type':'text/event-stream'});
  const ev=(type,data)=>res.write(`event: ${type}\ndata: ${JSON.stringify({type,...data})}\n\n`);
  ev('response.created',{response:{id,status:'in_progress',output:[]}});
  ev('response.output_item.added',{output_index:0,item:{...msg,status:'in_progress',content:[]}});
  ev('response.content_part.added',{item_id:msg.id,output_index:0,content_index:0,part:{type:'output_text',text:'',annotations:[]}});
  ev('response.output_text.delta',{item_id:msg.id,output_index:0,content_index:0,delta:text});
  ev('response.output_item.done',{output_index:0,item:msg});
  ev('response.completed',{response:{id,status:'completed',output:[msg],usage:{input_tokens:10,output_tokens:10,total_tokens:20}}});res.end();
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const port=server.address().port;
const binary=execFileSync('which',['codex'],{encoding:'utf8'}).trim();
const sha=createHash('sha256').update(await readFile(binary)).digest('hex');
process.env.NOOP_TEST_API_KEY='local-only';
const drivers=[];
for(const account of ['a','b']) {
 const home=path.join(root,account);await mkdir(home);
 const driver=new CodexAgentDriver({codexBinary:binary,codexBinarySha256:sha,codexHome:home,accountRef:account,pendingRequestCapacity:100,requestTimeoutMs:15000,shutdownTimeoutMs:2000,executionOptionsResolver:createCodexExecutionOptionsResolver({resolveWorkspace:()=>root}),configOverrides:['model_provider="local_test"','model="gpt-5.6-luna"',`model_providers.local_test={name="Local Test",base_url="http://127.0.0.1:${port}/${account}/v1",wire_api="responses",env_key="NOOP_TEST_API_KEY",request_max_retries=0,stream_max_retries=0}`,'features.shell_tool=false']});
 // Only subscription quota data is a fixture. Transport, turns, error events,
 // rollout transfer, router, worker, and SQLite persistence are real.
 driver.readAccountQuota=async()=>({fetchedAt:new Date().toISOString(),error:null,buckets:[{limitId:'codex',limitName:null,reached:null,primary:{usedPercent:account==='a'?100:10,windowDurationMins:300,resetsAt:2000000000},secondary:null,credits:null}]});
 drivers.push(driver);
}
const router=new AgentDriverRouter(drivers.map((driver,i)=>({driver,descriptor:driver.descriptor(),configRef:'codex-account:'+['a','b'][i]})));
const {store,close}=await openSQLiteRuntimeStore({databasePath:path.join(root,'runtime.sqlite'),runtimeId:'runtime-test',generation:1,bootId:'test'});
const worker=new OrchestrationWorker({driver:router,runtimeId:'runtime-test',runtimeGeneration:1,runtimeStore:store,workspaceResolver:()=>root});
let seq=0;const dispatch=async command=>{const result=await worker.dispatch({commandId:'cmd-'+(++seq),command});assert.equal(result.accepted,true,JSON.stringify(result));return result};
async function waitFor(predicate,label){const end=Date.now()+25000;while(Date.now()<end){const snapshot=await store.snapshot();if(predicate(snapshot))return snapshot;await new Promise(r=>setTimeout(r,50))}const snap=await store.snapshot();console.log(snap.outbox.map(x=>x.agentEvent.event).filter(x=>['warning.raised','turn.completed'].includes(x.type)));throw new Error('Timeout '+label)}
try{
 await dispatch({kind:'runtime.initialize',clientInfo:{name:'quota-smoke',version:'1'},capabilities:{}});
 await dispatch({kind:'session.start',sessionId:'chat-one',executionProfile:{profileVersion:'1',driver:{driverId:'codex',requiredContractVersion:'1',configRef:'codex-account:a'},workspaceRef:'workspace:test',modelRef:'codex/openai/gpt-5.6-luna',approvalPolicy:{policyRef:'never'},toolGrants:[],mcpServerRefs:[],credentialRefs:[]}});
 await dispatch({kind:'turn.dispatch',sessionId:'chat-one',turnId:'turn-one',input:{schemaVersion:'1',parts:[{type:'text',text:'Remember lapis.'}]},options:{modelRef:'codex/openai/gpt-5.6-luna'}});
 await waitFor(s=>s.outbox.some(x=>x.agentEvent.event.type==='turn.completed'&&x.agentEvent.event.turn.status==='completed'),'first completion');
 await dispatch({kind:'turn.dispatch',sessionId:'chat-one',turnId:'turn-two',input:{schemaVersion:'1',parts:[{type:'text',text:'Now recall the word and finish.'}]},options:{modelRef:'codex/openai/gpt-5.6-luna'}});
 const snapshot=await waitFor(s=>s.outbox.some(x=>x.agentEvent.event.type==='turn.completed'&&x.agentEvent.event.turn.turnId.startsWith('account-continuation:')&&x.agentEvent.event.turn.status==='completed'),'automatic continuation');
 assert.ok(snapshot.sessionBindings.every(binding=>binding.executionProfile.driver.configRef==='codex-account:b'));
 assert.equal(snapshot.sessionBindings.length,1);
 assert.ok(snapshot.outbox.some(x=>x.agentEvent.event.type==='thread.metadataChanged'&&x.agentEvent.event.accountRef==='b'));
 assert.ok(JSON.stringify(bodies.at(-1).input).includes('Remember lapis.'));
 const report={result:'passed',verification:'real native Codex and runtime, local mock model endpoint and quota fixtures',requests:bodies.length,familySessions:snapshot.sessionBindings.length,persistedAccount:snapshot.sessionBindings[0].executionProfile.driver.configRef,turnResults:snapshot.outbox.filter(x=>x.agentEvent.event.type==='turn.completed').map(x=>x.agentEvent.event.turn.status),notices:snapshot.outbox.filter(x=>x.agentEvent.event.type==='warning.raised').map(x=>x.agentEvent.event.warning.code),root};
 await writeFile(path.join(root,'verification.json'),JSON.stringify(report,null,2));console.log(report);
}finally{await router.shutdown('test-finished');await close();server.close();}
