// Isolated Browser-DJY slots only. Window changes are limited to this test process.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { execute } from "../src/browser.js";
import { createSlotConfig } from "../src/config.js";
import { withPage } from "../src/cdp.js";
import { useSession } from "../src/session.js";

const browser = process.argv[2];
assert.ok(["edge","chrome"].includes(browser));
const fixture = await mkdtemp("../bg-slot-");
process.env.DJY_BROWSER_RUNTIME = fixture;
const slot = {browser, slot:28};
const server = createServer((req,res) => {
  res.setHeader("Content-Type","text/html");
  res.end('<title>idle</title><script>window.hiddenCount=0;window.freezes=window.resumes=0;document.addEventListener("freeze",()=>freezes++);document.addEventListener("resume",()=>resumes++);document.onvisibilitychange=()=>{if(document.hidden)hiddenCount++}</script><input style="width:200px;height:70px" oninput="document.title=this.value">');
});
server.listen(0,"127.0.0.1");
await once(server,"listening");
const url = "http://127.0.0.1:"+server.address().port+"/";
let session;
try {
  const first = await execute("browser_start",{...slot,url});
  session = {...slot, sessionId:first.sessionId};
  const visibility = targetId => useSession(createSlotConfig(slot),"browser_list_pages",session,connection =>
    withPage(connection,targetId,tab=>tab.evaluate("({hidden:document.hidden,count:window.hiddenCount})")));
  let baseline;
  for(let i=0;i<40;i++) {
    baseline = await visibility(first.targetId);
    if (!baseline.hidden && Number.isInteger(baseline.count)) break;
    await new Promise(r=>setTimeout(r,100));
  }
  assert.ok(Number.isInteger(baseline.count));
  console.log(browser,"fixture initial visibility",baseline.hidden ? "occluded" : "visible");
  const second = await execute("browser_open_page",{...session,url:url+"second"});
  const windowState = minimize => useSession(createSlotConfig(slot),"browser_list_pages",session,async connection => {
    const {windowId,bounds} = await connection.send("Browser.getWindowForTarget",{targetId:first.targetId});
    if (minimize) await connection.send("Browser.setWindowBounds",{windowId,bounds:{windowState:"minimized"}});
    return bounds.windowState;
  });
  // Simulate a browser freeze on the disposable hidden tab. Only this
  // harness sets frozen. Production never freezes a page or reloads it.
  const freeze = () => useSession(createSlotConfig(slot),"browser_list_pages",session,connection =>
    withPage(connection,second.targetId,tab=>tab.send("Page.setWebLifecycleState",{state:"frozen"})));
  const lifecycle = () => useSession(createSlotConfig(slot),"browser_list_pages",session,connection =>
    withPage(connection,second.targetId,tab=>tab.evaluate("({freezes:window.freezes,resumes:window.resumes})")));
  for (const [targetId,text] of [[second.targetId,"background"],[first.targetId,"minimized"]]) {
    if (targetId===first.targetId) {
      await windowState(true);
      // Wait for the OS transition before testing. Never minimize during input.
      for(let i=0;i<50;i++){
        await new Promise(r=>setTimeout(r,100));
        if (await windowState(false)==="minimized") break;
      }
    }
    await new Promise(r=>setTimeout(r,450));
    const before = await windowState(false);
    if (text==="minimized") assert.equal(before,"minimized");
    if (text==="background") assert.equal((await visibility(second.targetId)).hidden,true);
    if (text==="background") {
      await freeze();
      const counts = await lifecycle();
      assert.ok(counts.freezes > counts.resumes,"freeze not observed before action");
    }
    const result = await execute("browser_sequence",{...session,targetId,steps:[
      {action:"click",x:50,y:35},{action:"type",text}],captureAfter:true});
    assert.equal(result.status,"complete",result.reason);
    assert.ok(result.image?.data.length>150);
    const {pages} = await execute("browser_list_pages",session);
    assert.equal(pages.length,2);
    assert.equal(pages.find(p=>p.targetId===targetId).title,text);
    assert.equal(await windowState(false),before);
    if (text==="background") {
      assert.deepEqual(await visibility(first.targetId),baseline);
      assert.equal((await visibility(second.targetId)).hidden,true);
    }
    {
      const metrics = () => useSession(createSlotConfig(slot),"browser_list_pages",session,connection =>
        withPage(connection,targetId,async tab=>{
          await tab.send("HeapProfiler.collectGarbage");
          const {usedSize} = await tab.send("Runtime.getHeapUsage");
          const overlays = await tab.evaluate("document.querySelectorAll('[data-djy-browser-pointer]').length");
          return {usedSize,overlays};
        }));
      const start = await metrics();
      const steps = Array.from({length:10},(_,i)=>({action:"move",x:i%2 ? 30 : 260,y:30}));
      for(let n=0;n<10;n++){
        const run=await execute("browser_sequence",{...session,targetId,steps});
        assert.equal(run.status,"complete",run.reason);
        assert.equal(run.image,undefined);
      }
      const end = await metrics();
      assert.equal(end.overlays,1);
      // Loose fixture regression ceiling, independent of browser-wide RSS.
      assert.ok(end.usedSize-start.usedSize < 1024*1024,"Fixture retained over 1 MiB");
      if (text==="background") assert.deepEqual(await visibility(first.targetId),baseline);
      assert.equal(await windowState(false),before);
      console.log(browser,"100 moves, after GC",start,end);
    }
    if (text==="minimized" && process.argv.includes("--soak")) {
      await freeze();
      const started = Date.now();
      console.log(browser,"idle start",new Date(started).toISOString());
      await new Promise(r=>setTimeout(r,1801000));
      const counts = await lifecycle();
      assert.ok(counts.freezes > counts.resumes,"not frozen at end of soak");
      const run = await execute("browser_sequence",{...session,targetId:second.targetId,
        steps:[{action:"click",x:165,y:35},{action:"type",text:"x"}],captureAfter:true});
      assert.equal(run.status,"complete",run.reason);
      assert.ok(run.image?.data);
      const after = await execute("browser_list_pages",session);
      assert.equal(after.pages.length,2);
      assert.equal(after.pages.find(p=>p.targetId===second.targetId).title,"backgroundx");
      assert.equal(await windowState(false),"minimized");
      assert.ok((await lifecycle()).resumes > counts.resumes);
      console.log(browser,"idle PASS",Date.now()-started);
    }
    console.log(browser,first.product,text,"input verified, PNG bytes",Buffer.byteLength(result.image.data,"base64"),before);
  }
} finally {
  server.close();
  if(session) {
    await execute("browser_stop",session);
    await rm(fixture,{recursive:true,force:true,maxRetries:5});
  }
}
