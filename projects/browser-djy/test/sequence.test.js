import {test} from "node:test";
import assert from "node:assert/strict";
import {sequence} from "../src/sequence.js";
import {embeddedPlan} from "../src/validation.js";
test("fail before input on oversized sequences or unapproved wheel",()=>{
  const wheel={action:"wheel",x:4,y:5,delta:100};
  for(const steps of [[],[wheel],Array(13).fill({action:"undo"}),[{action:"wait",durationMs:5001}]])
    assert.equal(embeddedPlan.safeParse({steps}).success,false);
  assert.ok(embeddedPlan.safeParse({steps:[wheel],allowWheel:true}).success);
});
test("navigation stops a sequence without replay or capture",async()=>{
  let calls=0;
  const out=await sequence({steps:[1,2],captureAfter:true},()=>{if(calls)throw Error("navigation_changed");},
    ()=>{calls++;return {};},()=>assert.fail());
  assert.equal(out.completed,1);
  assert.equal(out.reason,"navigation_changed");
  assert.equal(calls,1);
});
test("unknown input outcome is not retried",async()=>{
  let calls=0;
  const out=await sequence({steps:[1,2]},()=>{},()=>{calls++;throw Error("input_timeout");});
  assert.equal(out.uncertain,true);
  assert.equal(calls,1);
  assert.equal(out.completed,0);
});
test("a slow final capture finishes without starting more work",async()=>{
  let now=0;
  const result=await sequence({steps:[1],captureAfter:true},()=>{},()=>({}),()=>{
    now=16000;
    return {image:"done"};
  },()=>now);
  assert.equal(result.status,"complete");
  assert.equal(result.image,"done");
});
test("a rejected out-of-bounds coordinate reports zero acknowledged actions",async()=>{
  const result=await sequence({steps:[1]},()=>{},()=>{throw Error("outside_viewport");});
  assert.equal(result.completed,0);
  assert.equal(result.uncertain,false);
});
