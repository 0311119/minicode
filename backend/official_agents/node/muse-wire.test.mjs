import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EXPECTED_SCHEMA_FINGERPRINT } from "@muse-code/sdk";
import { runMuse, probeMuse } from "./muse.mjs";

test("real Muse SDK handshake, native session and approval decision travel over MSP", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "minicode-muse-wire-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const script = join(directory, "muse.mjs"), log = join(directory, "requests.ndjson");
  await writeFile(script, `
import {createInterface} from 'node:readline';
import {appendFileSync} from 'node:fs';
const send = (row) => process.stdout.write(JSON.stringify({jsonrpc:'2.0',...row})+'\\n');
const notify=(method,params)=>send({method,params});
let turnId;
createInterface({input:process.stdin}).on('line',line=>{
 const row=JSON.parse(line); appendFileSync(${JSON.stringify(log)},line+'\\n');
 if(!row.method || row.id==null) return;
 let result={};
 if(row.method==='initialize') result={schema:{version:1,fingerprint:${JSON.stringify(EXPECTED_SCHEMA_FINGERPRINT)}},serverInfo:{name:'fixture',version:'1.4.6'},sessionDurability:'durable',grantedCapabilities:[],experimentalApi:false,museHome:${JSON.stringify(directory)},platformFamily:'unix',platformOs:'linux',userAgent:'fixture'};
 if(row.method==='model/list') result={providerId:'meta',models:[{providerId:'meta',modelId:'model',displayLabel:'Native model'}]};
 if(row.method==='session/start'||row.method==='session/resume') result={session:{sessionId:'native-session'},viewCursor:'1'};
 if(row.method==='turn/start') {turnId=row.params.commandId;result={turnId,commandId:turnId,status:'accepted',disposition:'started',startedNewTurn:true};}
 if(row.method==='approval/decide') {
   if(row.params.choiceId!=='allow-once'||row.params.requirementId.sourceIndex!==7) throw Error('wrong native decision');
   result={commandId:row.params.commandId,status:'accepted',approvalId:'approval',terminal:true};
 }
 send({id:row.id,result});
 if(row.method==='turn/start') {
   notify('item/started',{sessionId:'native-session',viewCursor:'2',item:{itemId:'text',turnId,kind:'agentMessage',status:'inProgress',revision:1,text:''}});
   notify('item/delta',{sessionId:'native-session',viewCursor:'3',itemId:'text',delta:'Native reply'});
   send({id:17,method:'approval/request',params:{sessionId:'native-session',turnId,viewCursor:'4',approvalId:'approval',toolName:'write',rawArgs:'{"path":"a"}',currentRequirementId:{approvalId:'approval',sourceIndex:7},availableChoices:[{choiceId:'allow-once',decision:'approved',scope:'once',label:'Allow once'},{choiceId:'deny-once',decision:'denied',scope:'once',label:'Deny'}]}});
 }
 if(row.method==='approval/decide') {
   notify('item/completed',{sessionId:'native-session',viewCursor:'5',sourceRange:{first:1,last:1},item:{itemId:'text',turnId,kind:'agentMessage',status:'completed',revision:2,text:'Native reply'}});
   notify('turn/completed',{sessionId:'native-session',viewCursor:'6',sourceRange:{first:1,last:1},turnId,terminal:'completed'});
 }
});
`);
  const input = { action: "probe", spec: { command: process.execPath, args: [script], cwd: directory, env: { ...process.env, META_API_KEY: "must-be-removed" } }, model: "", prompt: "inspect", session_id: "" };
  const events = [], context = { emit: (row) => events.push(row), session() {}, onCancel() {}, approve: async () => ({ action: "approve" }) };
  const probe = await probeMuse(input, context);
  assert.equal(probe.auth.status, "unknown");
  assert.equal(probe.models[0].id, "model");
  const probeRequests = (await readFile(log, "utf8")).trim().split("\n").map(JSON.parse);
  assert.ok(!probeRequests.some((row) => row.method === "turn/start"));
  input.action = "run";
  const result = await runMuse(input, context);
  assert.equal(result.status, "completed");
  assert.equal(events.filter((row) => row.kind === "text_delta").map((row) => row.text).join(""), "Native reply");
  const requests = (await readFile(log, "utf8")).trim().split("\n").map(JSON.parse);
  assert.ok(requests.some((row) => row.id === 17 && row.result));
  assert.ok(requests.some((row) => row.method === "approval/decide"));
  assert.ok(!("modelId" in requests.find((row) => row.method === "session/start").params));
});
