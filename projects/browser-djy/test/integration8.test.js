import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { runCommand } from "../dev/zcode/runtime/djy-iab.js";
import { allowed, blockedDomains } from "../src/policy.js";
import { schemas } from "../src/contract.js";
import { snapshot } from "../src/snapshot.js";
import { withLeases } from "../dev/zcode/runtime/leases.js";
import { releaseEmbedded } from "../dev/zcode/runtime/on-stop.js";

test("ZCode task completion releases only its own leases and preserves tabs", async t => {
  const stateDir = await mkdtemp(new URL("../iab-stop-test-", import.meta.url));
  t.after(() => rm(stateDir, {recursive:true,force:true}));
  const a = {stateDir,sessionId:"stop-A"};
  const b = {stateDir,sessionId:"stop-B"};
  const url = "https://example.com/";
  await withLeases(a, leases => leases.claim("1", url));
  await withLeases(b, leases => leases.claim("2", url));
  assert.deepEqual(await releaseEmbedded(a.sessionId, [stateDir,stateDir]), [{status:"fulfilled",value:1}]);
  await withLeases(b, leases => {
    assert.equal(leases.status("1"), "free");
    assert.equal(leases.status("2"), "mine");
  });
  assert.deepEqual(await releaseEmbedded(a.sessionId, [stateDir]), [{status:"fulfilled",value:0}]);
});

test("common URL and frame rules are identical in distribution", async () => {
  for (const file of ["policy.js", "snapshot.js"]) {
    const read = path => readFile(new URL("../" + path + "/" + file, import.meta.url), "utf8");
    for (const dir of ["dev/zcode/runtime","dev/extensions/edge","dev/extensions/chrome"])
      assert.equal(await read(dir),await read("src"));
  }
  blockedDomains.push("example.org");
  try {
    assert.equal(allowed("https://a.example.org./path"),false);
    assert.equal(allowed("https://notexample.org/path"),true);
    assert.equal(allowed("file:///local"),false);
  } finally { blockedDomains.pop(); }
  const id = crypto.randomUUID();
  for (const schema of [schemas.browser_link_release,schemas.browser_link_disconnect])
    assert.ok(!schema.safeParse({connectionId:id,hidePointer:true}).success);
  assert.ok(schemas.browser_capture.safeParse({ browser:"edge", slot:0, targetId:"abc", sessionId:id, hidePointer:true }).success);
  assert.ok(!schemas.browser_link_capture.safeParse({connectionId:id,hidePointer:"true"}).success);
});

test("failed clean frame restores position and pressed state",async () => {
  const pointer = {x:14,y:33,visible:true,pressed:true};
  const views = [];
  await assert.rejects(snapshot(pointer,true,async v=>views.push(v), async()=>{throw Error("failed");}),/failed/);
  assert.deepEqual(views,[{...pointer,visible:false},pointer]);
});

test("IAB fresh kernels, same URL race, screenshot options, release and navigation",async t => {
  const stateDir = await mkdtemp(new URL("../iab-test-",import.meta.url));
  t.after(()=>rm(stateDir,{recursive:true,force:true}));
  const url = "https://xiangqi.plyyard.com/zh/board/";
  const handles = [];
  function add(address) {
    let cursor = { x:10,y:20,pressed:true };
    const tab = { id:String(handles.length+1), url:async()=>address, goto:async u=>{address=u;},
      viewportSize:()=>({width:900,height:600}),screenshot:async()=>Buffer.from(String(cursor.visible)),
      playwright:{waitForLoadState:async()=>{},evaluate:async (_,arg)=>{
        if (!arg.state) return cursor;
        cursor = arg.state;
        return true;
      }} };
    handles.push(tab);
    return tab;
  }
  const browser = {tabs:{new:async()=>add("about:blank"),get:async id=>handles.find(t=>t.id===id),
    list:async()=>Promise.all(handles.map(async t=>({id:t.id,url:await t.url()})))}};
  const a = {browser,stateDir,sessionId:"session-A"}, b = {...a,sessionId:"session-B"};
  const acquire = {command:"link_acquire",url};
  const original = add(url);
  await assert.rejects(runCommand({...acquire,url:"chrome://flags"},a),/unsupported_url/);
  const [one,two] = await Promise.all([runCommand(acquire,a), runCommand(acquire,b)]);
  assert.notEqual(one.connectionId,two.connectionId);
  const caller = one.connectionId === original.id ? a : b;
  const other = caller === a ? b : a;
  assert.equal(handles.length,2);
  const again = await import("../dev/zcode/runtime/djy-iab.js?fresh");
  assert.equal((await again.runCommand(acquire,caller)).connectionId,original.id);
  assert.equal(handles.length,2);
  const shot = {command:"link_capture",connectionId:original.id};
  await assert.rejects(again.runCommand(shot,other),/tab_owned_by_other/);
  for (const hidePointer of [undefined,true,false]) {
    const result = await again.runCommand({...shot,hidePointer},caller);
    assert.equal(result.pointerInImage,!hidePointer);
    assert.equal(Buffer.from(result.image.data,"base64").toString(),String(!hidePointer));
    assert.deepEqual(result.pointer,{x:10,y:20,pressed:true,visible:true});
  }
  original.cua = {move:async()=>{}};
  const batch = await runCommand({...shot,command:"link_sequence",steps:[{action:"move",x:11,y:17}],captureAfter:true},caller);
  assert.equal(batch.completed,1);
  assert.equal(batch.pointer.y,17);
  const evaluate = original.playwright.evaluate;
  let key, removed;
  original.playwright.evaluate = async (fn,arg) => {
    if (arg.marker) { key = arg.marker; return {x:3,y:4}; }
    if (arg === key) { removed = arg; return; }
    return evaluate(fn,arg);
  };
  original.playwright.locator = selector => ({click:async options=>{
    assert.equal(selector,"["+key+"]");
    assert.deepEqual(options,{button:"right"});
    throw Error("click_failed");
  }});
  await assert.rejects(runCommand({...shot,command:"link_action",input:{action:"right_click",x:20,y:30}},caller),/click_failed/);
  assert.match(key,/^data-djy-[0-9a-f-]{36}$/);
  assert.equal(removed,key);
  await original.goto("https://example.org/");
  await assert.rejects(runCommand(shot,caller),/navigation_changed/);
  await runCommand({...shot,command:"link_release"},caller);
  await assert.rejects(runCommand(shot,caller),/not_owner/);
});

test("IAB ambiguous opening does not create a second tab",async t => {
  const stateDir = await mkdtemp(new URL("../iab-test-",import.meta.url));
  t.after(()=>rm(stateDir,{recursive:true,force:true}));
  const tabs = [];
  const env = {stateDir,sessionId:"A",browser:{tabs:{list:async()=>tabs,new:async()=>{
    const tab = {id:String(tabs.length+1),url:"about:blank",goto:async()=>{throw Error("timeout");}};
    tabs.push(tab);
    return tab;
  }}}};
  const req = {command:"link_acquire",url:"https://example.org/"};
  await assert.rejects(runCommand(req,env),/timeout/);
  await assert.rejects(runCommand(req,env),/check_previous_open/);
  assert.equal(tabs.length,1);
});

test("type inserts text once without mouse input", async () => {
  const {runInput} = await import("../src/input.js");
  const seen = [];
  await runInput({insertText:async text=>seen.push(text)}, {action:"type",text:"象棋"}, {});
  assert.deepEqual(seen,["象棋"]);
});
