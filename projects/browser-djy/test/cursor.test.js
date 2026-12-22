import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { render } from "../src/cursor.js";
function probe(cursor,pressed=false,extra={}) {
  const el = {cursor,...extra};
  const doc = {elementFromPoint:()=>el,defaultView:{getComputedStyle:n=>n}};
  return Function("document","return ("+render.toString()+")")(doc)({readOnly:true,state:{x:5,y:6,pressed}});
}
test("CSS resize directions and special cursors survive hit testing",()=>{
  for(const shape of "auto default pointer text vertical-text crosshair cell alias copy grab grabbing move all-scroll wait progress help not-allowed no-drop zoom-in zoom-out none context-menu ew-resize ns-resize nwse-resize nesw-resize n-resize s-resize e-resize w-resize nw-resize ne-resize sw-resize se-resize col-resize row-resize".split(" "))
    assert.equal(probe(shape).shape,shape==="auto"?"default":shape);
});
test("grab transitions on press, respecting explicit styles and release",()=>{
  assert.equal(probe("grab",true).shape,"grabbing");
  assert.equal(probe("pointer",true).shape,"pointer");
  assert.equal(probe("grab").shape,"grab");
});
test("cursor URLs never appear in the action result",()=>{
  assert.deepEqual(probe('url("https://invalid.test/a,b") 2 3, crosshair'),{shape:"crosshair",cursorSource:"custom-fallback"});
});
test("open shadow trees and inaccessible frames",()=>{
  assert.equal(probe("auto",false,{shadowRoot:{elementFromPoint:()=>({cursor:"move"})}}).shape,"move");
  assert.equal(probe("auto",false,{localName:"iframe"}).cursorSource,"frame-fallback");
});
test("extension renderers match the standalone renderer",()=>{
  for (const name of ["chrome","edge"])
    assert.deepEqual(readFileSync(new URL("../dev/extensions/"+name+"/overlay.js",import.meta.url)),readFileSync(new URL("../src/cursor.js",import.meta.url)));
});
test("stationary updates, hotspot, CSS none, animation and cleanup",()=>{
  const timers=[];
  const el={cursor:"default"};
  let animation=0;
  const widths=[],laps=[];
  const make=()=>({
    dataset:{},style:{},setAttribute(k,v){if(k==="stroke-width")widths.push(+v);},append(p){p.previousSibling=this.last;this.last=p;},
    cloneNode:make,animate(frames,opts){animation++;if(frames[0].strokeDashoffset)laps.push(opts.duration);},
    attachShadow(){return this.shadowRoot={replaceChildren(...children){this.firstChild=children[0];this.count=children.length;}};}
  });
  let host;
  const doc={elementFromPoint:()=>el,defaultView:{getComputedStyle:n=>n},
    querySelector:()=>host,createElement:make,createElementNS:make,
    documentElement:{append(h){host=h;h.isConnected=true;}}};
  const paint=Function("document","setTimeout","return ("+render.toString()+")")(doc,fn=>timers.push(fn));
  const args={id:"abc",state:{x:40,y:20,visible:true},label:"Agent"};
  paint(args);
  assert.equal(host.shadowRoot.count,1);
  assert.equal(animation,7);
  assert.ok(Math.abs(widths[0]*1.16-1)<0.01);
  assert.deepEqual(laps,Array(7).fill(4800));
  assert.equal(host.shadowRoot.firstChild.style.left,"-4px");
  assert.equal(host.shadowRoot.firstChild.style.transformOrigin,"4px 3px");
  el.cursor="pointer"; timers.shift()();
  assert.equal(host.shadowRoot.firstChild.style.left,"-12px");
  assert.equal(host.shadowRoot.firstChild.style.transform,"scale(0.78)");
  assert.equal(host.shadowRoot.firstChild.style.transformOrigin,"12px 3px");
  assert.ok(Math.abs(widths.at(-1)*0.78-1)<0.01);
  el.cursor="none"; timers.shift()();
  assert.equal(host.shadowRoot.count,1);
  el.cursor="wait"; paint(args);
  assert.equal(animation,22);
  assert.ok(Math.abs((widths.at(-2)-widths.at(-1))*0.76/2-1)<0.01);
  el.cursor="text"; paint(args);
  assert.ok(Math.abs((widths.at(-2)-widths.at(-1))*0.57/2-1)<0.01);
  timers.shift()();
  timers.shift()();
  assert.equal(timers.length,1);
  host.isConnected=false;timers.shift()();
  assert.equal(timers.length,0);
});
