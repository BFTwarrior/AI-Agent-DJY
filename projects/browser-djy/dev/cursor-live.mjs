// Only Browser-DJY slot commands control these disposable local pages.
import {mkdtemp, mkdir} from "node:fs/promises";
import {resolve,join} from "node:path";
import {execute} from "../src/browser.js";
import {createServer} from "node:http";
import {once} from "node:events";
import assert from "node:assert/strict";
const browser = process.argv[2];
assert.ok(["edge","chrome"].includes(browser));
const base = resolve(process.env.DJY_BROWSER_RUNTIME || "../cursor-fixtures");
await mkdir(base,{recursive:true});
process.env.DJY_BROWSER_RUNTIME = await mkdtemp(join(base,"isolated-"));
const shapes = "default pointer text crosshair grab grabbing move ew-resize ns-resize nwse-resize nesw-resize not-allowed wait progress help zoom-in zoom-out copy alias context-menu vertical-text cell none".split(" ");
const html = '<!doctype html><style>body{background:#838383;margin:0;display:grid;grid-template-columns:repeat(5,100px)}div,input{height:65px;min-width:0;box-sizing:border-box}</style>'+
  shapes.map(s=>'<div style="cursor:'+s+'">'+s+'</div>').join("")+
  '<input oninput="this.style.cursor=this.value===&quot;djy&quot;?&quot;copy&quot;:&quot;help&quot;"><div style="cursor:pointer" onmouseenter="this.style.cursor=\'help\'"></div>';
const server = createServer((req,res)=>{res.setHeader("Content-Type","text/html");res.end(html);});
server.listen(0,"127.0.0.1");
await once(server,"listening");
const slot = {browser,slot:29};
let session;
try {
  const start = await execute("browser_start",{...slot,url:"http://127.0.0.1:"+server.address().port+"/"});
  session = {...slot,sessionId:start.sessionId};
  const page = {...session,targetId:start.targetId};
  const move = input => execute("browser_pointer_action",{...page,timing:{enabled:false},input});
  const capture = hidePointer => execute("browser_capture",{...page,hidePointer});
  await move({action:"wait",durationMs:350});
  const cell = i => ({x:i%5*100+40,y:Math.floor(i/5)*65+32});
  for(const [i,shape] of [...shapes,"text","help"].entries()){
    const input={action:"move",...cell(i)};
    const result = await move(input);
    if(shape==="default" && process.env.DJY_CURSOR_SAMPLE==="1") {
      const {writeFile}=await import("node:fs/promises");
      for(const hide of [false,true]) {
        const sample=await capture(hide);
        await writeFile("../"+browser+"-"+hide+".png",Buffer.from(sample.image.data,"base64"));
      }
    }
    if(shape==="none") assert.equal((await capture(false)).pointerInImage,false);
    assert.equal(result.pointer.shape,shape,JSON.stringify(input)+" "+result.pointer.shape+" expected "+shape);
  }
  const end = cell(shapes.indexOf("pointer"));
  const drag = await move({action:"drag",...cell(shapes.indexOf("grab")),endX:end.x,endY:end.y});
  assert.equal(drag.pointer.x,end.x);
  assert.equal(drag.pointer.y,end.y);
  assert.equal(drag.pointer.pressed,false);
  assert.equal(drag.pointer.shape,"pointer");
  const frames = [];
  for (const hide of [false,true,false]) {
    const shot=await capture(hide);
    assert.equal(shot.pointerInImage,!hide);
    assert.equal(shot.pointer.shape,"pointer");
    frames.push(shot.image.data);
  }
  assert.notEqual(frames[0],frames[1]);
  assert.notEqual(frames[1],frames[2]);
  await move({action:"wait",durationMs:200});
  const later = await capture(false);
  assert.ok(frames[2]!==later.image.data,"Expected moving rainbow");
  assert.equal(later.pointer.shape,"pointer");
  const steps = [0,1,2,3,4].map(i=>({action:"move",...cell(i)}));
  const started = performance.now();
  for (const step of steps) { await move(step); await capture(false); }
  const separateMs = Math.round(performance.now()-started);
  const batchStart = performance.now();
  const batch = await execute("browser_sequence",{...page,steps,captureAfter:true});
  const sequenceMs = Math.round(performance.now()-batchStart);
  assert.equal(batch.completed,5);
  assert.equal(batch.status,"complete");
  assert.equal(batch.pointer.shape,"grab");
  assert.ok(batch.image.data);
  const field = cell(shapes.length);
  const edited = await execute("browser_sequence",{...page,steps:[
    {action:"click",...field},{action:"type",text:"djy"},{action:"move",...field}
  ]});
  assert.equal(edited.status,"complete");
  assert.equal(edited.pointer.shape,"copy");
  assert.equal(edited.image,undefined);
  console.log(JSON.stringify({textVerified:true,browser,product:start.product,dpr:start.viewport.dpr,targets:25,drag:true,restored:true,animated:true,separateMs,sequenceMs}));
} finally {
  server.close();
  if(session) await execute("browser_stop",session);
}
