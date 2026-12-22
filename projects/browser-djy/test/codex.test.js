import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { start } from "../dev/codex/runtime/start.js";

test("Codex refuses external-only and ambiguous hosts",async()=>{
  for (const types of [["extension"],["iab","iab"]]) {
    const browsers = {list:async()=>types.map(type=>({type})), get:()=>assert.fail()};
    await assert.rejects(start({agent:{browsers}}),/unavailable|ambiguous/);
  }
  for (const file of ["dispatch.js","leases.js","policy.js"]) {
    const read = dir => readFile(new URL("../dev/"+dir+"/runtime/"+file,import.meta.url),"utf8");
    assert.equal(await read("codex"),await read("zcode"));
  }
});

test("Codex actions, reuse and ownership",async t=>{
  const stateDir=await mkdtemp(new URL("../codex-test-",import.meta.url));
  t.after(()=>rm(stateDir,{recursive:true,force:true}));
  const url="https://example.org/", events=[], open=[];
  function create(){
    let address="about:blank";
    const tab={id:String(open.length+1),url:async()=>address,goto:async u=>{address=u;},
      close:async()=>open.splice(open.indexOf(tab),1),screenshot:async()=>Buffer.from([137,80,78,71]),markHandoff:async()=>{},
      playwright:{evaluate:async()=>({width:800,height:600,dpr:1}),waitForLoadState:async()=>{}},
      cua:new Proxy({},{get:(_,key)=>async arg=>events.push([key,arg])})};
    open.push(tab);
    return tab;
  }
  const tabs={list:async()=>Promise.all(open.map(async t=>({id:t.id,url:await t.url()}))),
    get:async id=>open.find(t=>t.id===id),new:async()=>create()};
  const agent={browsers:{list:async()=>[{type:"extension",id:"edge"},{type:"iab",id:"internal"}],
    get:async id=>{assert.equal(id,"internal");return {tabs};}}};
  const a=await start({agent,stateDir,sessionId:"A"}), b=await start({agent,stateDir,sessionId:"B"});
  const req={command:"link_acquire",url};
  const {connectionId}=await a(req);
  assert.equal((await a(req)).reused,true);
  assert.equal((await b({command:"link_list"})).tabs.length,0);
  const capture={command:"link_capture",connectionId};
  await assert.rejects(b(capture),/tab_owned_by_other/);
  const act=(action,args={})=>a({command:"link_action",connectionId,input:{action,x:4,y:5,...args}});
  await act("right_click");
  assert.equal(events[0][1].button,3);
  await act("drag",{endX:18,endY:16});
  const shot=await a({...capture,hidePointer:true});
  assert.equal(shot.pointer.x,18);
  assert.equal(shot.pointerInImage,null);
  assert.equal(shot.hidePointerApplied,false);
  await assert.rejects(act("wheel",{delta:20}),/opt_in/);
  await assert.rejects(act("long_press"),/unsupported/);
  await assert.rejects(act("click",{x:900}),/outside/);
  await act("type",{text:"中文"});
  assert.deepEqual(events.at(-1),["type",{text:"中文"}]);
  assert.equal((await a({command:"link_recover",url})).connectionId,connectionId);
  await assert.rejects(b({command:"link_recover",url}),/no_owned_tab/);
  const plan={command:"link_sequence",connectionId,steps:[{action:"move",x:8,y:7},{action:"move",x:7,y:9}],captureAfter:true};
  await assert.rejects(b(plan),/tab_owned_by_other/);
  const run=await a(plan);
  assert.equal(run.completed,2);
  assert.equal(run.pointer.y,9);
  assert.equal(run.image.mimeType,"image/png");
  const previous = open[0].playwright.evaluate;
  let timeOrigin=12;
  open[0].playwright.evaluate=async()=>timeOrigin++;
  const reloaded=await a(plan);
  assert.equal(reloaded.reason,"navigation_changed");
  assert.equal(reloaded.completed,0);
  open[0].playwright.evaluate=previous;
  const other = await a({command:"link_open",url,temporary:true});
  await assert.rejects(a({command:"link_recover",url}),/multiple_owned_tabs/);
  await assert.rejects(a(req),/multiple_owned_tabs/);
  await assert.rejects(b({command:"link_close",connectionId:other.connectionId}),/protected_tab/);
  assert.equal((await a({command:"link_cleanup"})).candidates.length,1);
  assert.equal(open.length,2);
  assert.equal((await a({command:"link_cleanup",dryRun:false})).closed,1);
  await a({command:"link_release",connectionId});
  assert.equal((await b(req)).reused,true);
  assert.equal(open.length,1);
  await assert.rejects(b({command:"link_close",connectionId}),/protected_tab/);
  await open[0].goto("https://example.org/other");
  assert.equal((await b(capture)).url,"https://example.org/other");
  assert.equal((await b({command:"link_resolve",site:"example.org"})).status,"resolved");
  await b({command:"link_action",connectionId,input:{action:"undo"}});
  assert.deepEqual(events.at(-1), ["keypress",{keys:[process.platform === "darwin" ? "Meta" : "Control","z"]}]);
  await open[0].goto("https://example.com/other");
  await assert.rejects(b(capture),/navigation_changed/);
});
