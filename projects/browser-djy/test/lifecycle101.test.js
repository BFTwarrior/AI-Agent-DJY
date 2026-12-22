import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm, stat, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const run = promisify(execFile);
const temp = async t => {
  const root = fileURLToPath(new URL("../runtime/", import.meta.url));
  await mkdir(root, {recursive:true});
  const dir = await mkdtemp(join(root, "check-"));
  t.after(() => rm(dir, {recursive:true,force:true}));
  return dir;
};

test("embedded ownership survives directory drift and Stop preserves the other caller", async t => {
  const dir = await temp(t);
  process.env.DJY_LOG_DIR = dir;
  const {dispatch} = await import("../dev/zcode/runtime/dispatch.js");
  const {embeddedDirectory} = await import("../dev/zcode/runtime/leases.js");
  const {releaseEmbedded} = await import("../dev/zcode/runtime/on-stop.js");
  const url = "https://example.org/?private=never-log";
  const id = crypto.randomUUID();
  const tab = {id,url:async()=>url};
  const browser = {tabs:{list:async()=>[{id,url}],get:async()=>tab,new:assert.fail}};
  const driver = {prepare:async()=>{},action:async()=>({ok:true})};
  const send = (sessionId,stateDir,command) => dispatch(command,{sessionId,stateDir,browser},driver);
  const a = crypto.randomUUID(), b = crypto.randomUUID();
  const act = {command:"link_action",connectionId:id,input:{action:"type",text:"never-log"}};
  assert.equal((await send(a,join(dir,"first"),{command:"link_acquire",url})).reused,true);
  assert.equal((await send(a,join(dir,"second"),act)).ok,true);
  await assert.rejects(send(b,dir,act),/tab_owned_by_other/);
  assert.equal((await releaseEmbedded(b,[embeddedDirectory()]))[0].value,0);
  assert.equal((await releaseEmbedded(a,[embeddedDirectory()]))[0].value,1);
  await assert.rejects(send(a,dir,act),/not_owner/);
  const log = await readFile(join(dir,"djy.jsonl"),"utf8");
  for (const secret of [id,a,b,"never-log"]) assert.ok(!log.includes(secret));
  assert.match(log,/ignoredDirectory":true/);
  assert.match(log,/iab_error/);
});

test("concurrent writers preserve complete recent JSONL records across the 30 MiB boundary",async t=>{
  const dir = await temp(t);
  const file = join(dir,"djy.jsonl");
  const cap = 30*1024*1024;
  const line = JSON.stringify({old:"x".repeat(1013)})+"\n";
  await writeFile(file,line.repeat(cap / line.length));
  const src = new URL("../src/log.js",import.meta.url).href;
  await Promise.all([1,2,3,4].map(n=>run(process.execPath,["--input-type=module","-e",
    'import {logEvent} from "' + src + '"; for(let i=0;i<3;i++) await logEvent("new",{writer:'+n+',i});'],
    {env:{...process.env,DJY_LOG_DIR:dir}})));
  assert.ok((await stat(file)).size<=cap);
  const records=(await readFile(file,"utf8")).trim().split("\n").map(line=>JSON.parse(line));
  assert.equal(records.filter(r=>r.event==="new").length,12);
  assert.equal(records.at(-1).event,"new");
});
