// Simulate both browser extension APIs for isolated lifecycle regression tests.
import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";

function event() {
  const listeners = [];
  return { addListener(fn) { listeners.push(fn); },
    emit(...args) { return Promise.all(listeners.map(fn => fn(...args))); } };
}

for (const browser of ["Edge","Chrome"]) {
  test(browser + " existing background tabs, independent wait, new tab, pause and disconnect", async () => {
    const tabs = [
      { id: 1, url: "http://localhost:1420/" },
      { id: 2, url: "https://cn.tradingview.com/chart/AAPL/" },
      { id: 3, url: "https://cn.tradingview.com/account", active: true },
      { id: 4, url: "http://localhost:1420/", incognito: true },
      { id: 5, url: "http://localhost:1422/" }
    ].map(tab => ({ active: false, status: "complete", ...tab }));
    const ports = [];
    const attached = new Set();
    const updates = [];
    const runtime = {
      onInstalled: event(), onStartup: event(), onMessage: event(),
      id: "test", getPlatformInfo: async () => ({os:"win"}), getURL: name => name, getManifest: () => ({version:"1.1.4"}),
      connectNative() {
        const port = {
          onMessage: event(), onDisconnect: event(),
          disconnect() { port.closed = true; },
          postMessage(message) {
            if (message.connectionId) {
              port.hello = message;
              queueMicrotask(() => port.onMessage.emit({connected:true,protocol:10}));
            } else if (message.tabUrl) port.tabUrl = message.tabUrl;
            else port.reply = message.result;
          }
        };
        ports.push(port);
        return port;
      }
    };
    const saved = {};
    const storage = {
      get: async () => ({...saved}),
      set: async fields => { Object.assign(saved, fields); },
      remove: async key => { delete saved[key]; }
    };
    globalThis.chrome = {
      commands:{onCommand:event()},
      runtime, storage: { local: storage, session: storage },
      action: { setBadgeText: async () => {} },
      scripting: { executeScript: async () => [{ result: {width: 900,height: 700} }] },
      debugger: {
        onDetach: event(),
        attach: async ({tabId}) => { assert.ok(!attached.has(tabId)); attached.add(tabId); },
        detach: async ({tabId}) => attached.delete(tabId)
      },
      tabs: {
        onRemoved: event(), onUpdated: event(), onActivated: event(),
        query: async () => tabs, get: async id => tabs.find(t => t.id === id),
        create: async options => {
          const tab = {id: 7, status: "complete", ...options};
          tabs.push(tab);
          return tab;
        },
        update: async (id, change) => {
          updates.push(id);
          const tab = await chrome.tabs.get(id);
          Object.assign(tab, change);
          await chrome.tabs.onUpdated.emit(id, change, tab);
          return tab;
        }
      }
    };
    await import("./extensions/" + browser.toLowerCase() + "/worker.js");
    await sleep(150);
    assert.equal(attached.size,0);
    assert.equal(ports.length, 3);
    assert.equal(ports[0].hello.bridgeVersion,"1.1.4");
    assert.equal(new Set(ports.map(p => p.hello.connectionId)).size, 3);
    const executeScript = chrome.scripting.executeScript;
    chrome.scripting.executeScript = async () => { throw Error("renderer unavailable"); };
    await Promise.all(ports.slice(1).map(async port => {
      await port.onMessage.emit({id: "probe", input: {action: "wait",durationMs: 200}});
      assert.equal(port.reply.action, "wait");
    }));
    chrome.scripting.executeScript = executeScript;
    assert.deepEqual(updates, []);
    assert.deepEqual(ports.slice(1).map(p => p.reply.page.tabId).sort(), [1, 2]);
    const getTab = chrome.tabs.get;
    chrome.tabs.get = () => new Promise(() => {});
    const probe = {id: "hung", input: {action: "wait",durationMs: 200}};
    await ports[1].onMessage.emit(probe);
    assert.equal(ports[1].reply.error, "page_timeout");
    chrome.tabs.get = getTab;
    await ports[1].onMessage.emit({...probe,id: "retry"});
    assert.equal(ports[1].reply.action, "wait");
    const firstOpen = ports[0].onMessage.emit({id: "open",owner:"a".repeat(64),expires:Date.now()+900000,open: "http://localhost:1421/"});
    await ports[0].onMessage.emit({id:"busy", owner:"b".repeat(64),expires:Date.now()+900000, open:"http://localhost:1421/"});
    assert.equal(ports[0].reply.error,"link_busy");
    await firstOpen;
    assert.equal(ports[0].reply.connectionId, ports[3].hello.connectionId);
    assert.equal(ports.length,4);
    assert.equal(ports[3].hello.owner, "a".repeat(64));
    assert.equal(tabs.at(-1).active, false);
    await ports[3].onMessage.emit({id:"foreign", owner:"b".repeat(64), capture:true});
    assert.equal(ports[3].reply.error, "tab_owned_by_other");
    const frames = [], keys = [], focus = [], mouse = [];
    let wakes = 0, blockWake = false;
    let minimized = false, failReset = false;
    chrome.windows = { get: async () => ({state:minimized?"minimized":"normal",focused:!minimized}) };
    const backgroundTab = tabs.at(-1);
    backgroundTab.windowId = 22;
    let contexts = 0, cleaned = 0, hung = 0, stall = false;
    const ownerForTest = "a".repeat(64);
    const job = {id:"capture",owner:ownerForTest,expires:Date.now()+900000};
    await ports[0].onMessage.emit({...job,manage:"resolve",site:"localhost"});
    assert.equal(ports[0].reply.url,"http://localhost:1421/");
    assert.equal(ports[0].reply.tabId,7);
    await ports[0].onMessage.emit({...job,manage:"acquireExisting",url:"http://localhost:1421/",tabId:7});
    assert.equal(ports[0].reply.connectionId,ports[3].hello.connectionId);
    await ports[0].onMessage.emit({...job,manage:"acquireExisting",url:"http://localhost:1421/",tabId:2});
    assert.equal(ports[0].reply.error,"no_matching_tab");
    await ports[0].onMessage.emit({...job,owner:"b".repeat(64),manage:"resolve",site:"localhost"});
    assert.equal(ports[0].reply.status,"ambiguous");
    await ports[0].onMessage.emit({...job,manage:"acquireExisting",url:"https://example.com/missing"});
    assert.equal(ports[0].reply.error,"no_matching_tab");
    chrome.scripting.executeScript = () => assert.fail("legacy renderer");
    chrome.debugger.sendCommand = async ({tabId}, method, params) => {
      assert.ok(attached.has(tabId));
      if (method === "Page.setWebLifecycleState") {
        assert.equal(tabId,7);
        assert.equal(params.state,"active");
        wakes++;
        if (!blockWake) backgroundTab.frozen=false;
        return {};
      }
      if (method === "Emulation.setFocusEmulationEnabled") {
        assert.ok([2,7,9].includes(tabId));
        if (!params.enabled && failReset) throw Error("reset_failed");
        focus.push(params.enabled);
        return {};
      }
      if (method === "Input.dispatchMouseEvent") {
        assert.ok([2,7,9].includes(tabId));
        assert.equal(focus.at(-1),true);
        mouse.push(params.type);
        return {};
      }
      if (method === "Page.getFrameTree") return {frameTree:{frame:{id:"top"}}};
      if (method === "Page.createIsolatedWorld") return {executionContextId:++contexts};
      if (method === "Page.captureScreenshot") {
        assert.ok([2,7,9].includes(tabId));
        assert.ok(!tabs.find(t=>t.id===tabId).active || minimized);
        assert.equal(focus.at(-1),true);
        return {data:"AA=="};
      }
      if (method === "Input.dispatchKeyEvent") {
        keys.push([tabId,params.type,params.modifiers]);
        return {};
      }
      assert.equal(method,"Runtime.evaluate");
      assert.ok(params.contextId > 0);
      if (params.expression.includes("innerWidth"))
        return {result:{value:{width:900,height:700,dpr:1}}};
      if (params.expression.startsWith("(function removePointer")) cleaned++;
      else {
        if (stall) {
          hung++;
          return new Promise(() => {});
        }
        frames.push(params.expression.includes('"visible":true'));
      }
      return {result:{value:{shape:"pointer",cursorSource:"css"}}};
    };
    const originalAttach = chrome.debugger.attach;
    let finishAttach, finishDetach;
    const originalDetach = chrome.debugger.detach;
    const timerBeforeAttach = globalThis.setTimeout;
    try {
      chrome.debugger.attach = ({tabId}) => new Promise(resolve => {
        finishAttach = () => { attached.add(tabId); resolve(); };
      });
      globalThis.setTimeout = (fn, ms, ...args) => timerBeforeAttach(fn, ms === 3500 ? 10 : ms, ...args);
      await ports[3].onMessage.emit({...job,capture:true});
      assert.equal(ports[3].reply.error,"debugger_attach_timeout");
      await ports[3].onMessage.emit({...job,capture:true});
      assert.equal(ports[3].reply.error,"debugger_attach_pending");
      chrome.debugger.detach = ({tabId}) => new Promise(resolve => {
        finishDetach = async () => {
          attached.delete(tabId);
          await chrome.debugger.onDetach.emit({tabId},"target_closed");
          resolve();
        };
      });
      finishAttach();
      await sleep(1550);
      await ports[3].onMessage.emit({...job,capture:true});
      assert.equal(ports[3].reply.error,"debugger_attach_pending");
      assert.ok(!ports[3].closed);
      await finishDetach();
      await sleep(20);
      assert.ok(!attached.has(7));
    } finally {
      globalThis.setTimeout = timerBeforeAttach;
      chrome.debugger.attach = originalAttach;
      chrome.debugger.detach = originalDetach;
    }
    for (const hidePointer of [undefined,true,false]) {
      await ports[3].onMessage.emit({...job,capture:true,hidePointer});
      assert.equal(ports[3].reply.pointerInImage,!hidePointer);
    }
    assert.deepEqual(frames,[true,false,true,true]);
    assert.equal(contexts,1);
    await ports[3].onMessage.emit({...job,steps:[{action:"wait",durationMs:2},{action:"wait",durationMs:1}],captureAfter:true,hidePointer:true});
    assert.equal(ports[3].reply.completed,2);
    assert.equal(ports[3].reply.pointerInImage,false);
    assert.equal(ports[3].reply.status,"complete");
    assert.deepEqual(focus,[true,false,true,false,true,false,true,false]);
    assert.equal(backgroundTab.active,false);
    minimized = true;
    backgroundTab.active = true;
    await ports[3].onMessage.emit({...job,steps:[{action:"click",x:30,y:30}],captureAfter:true});
    assert.equal(ports[3].reply.status,"complete");
    assert.equal(mouse.filter(t=>t==="mousePressed").length,1);
    assert.deepEqual(focus.slice(-4),[true,false,true,false]);
    assert.equal(updates.length,1); // Only the initial URL assignment.
    backgroundTab.active = false;
    minimized = false;
    backgroundTab.discarded = true;
    await ports[3].onMessage.emit({...job,capture:true});
    assert.equal(ports[3].reply.error,"tab_discarded");
    backgroundTab.discarded = false;
    backgroundTab.frozen = true;
    await ports[3].onMessage.emit({...job,capture:true});
    assert.ok(ports[3].reply.image);
    assert.equal(ports[3].reply.thawed,true);
    assert.equal(wakes,1);
    assert.equal(backgroundTab.active,false);
    backgroundTab.frozen = true;
    blockWake = true;
    const previousMouse = mouse.length;
    await ports[3].onMessage.emit({...job,input:{action:"click",x:30,y:30}});
    assert.equal(ports[3].reply.error,"tab_frozen");
    assert.equal(wakes,2);
    assert.equal(mouse.length,previousMouse);
    assert.equal(tabs.length,6);
    blockWake = false;
    backgroundTab.frozen = false;
    const id = ports[3].hello.connectionId;
    const nextPage = "http://localhost:1421/dashboard?view=two";
    await chrome.tabs.update(7,{status:"loading"});
    await ports[3].onMessage.emit({...job,input:{action:"undo"}});
    assert.equal(ports[3].reply.error,"tab_changed_or_inactive");
    assert.equal(keys.length,0);
    await chrome.tabs.update(7,{url:nextPage,status:"complete"});
    await sleep(30);
    assert.equal(ports[3].tabUrl,nextPage);
    assert.equal(ports[3].hello.connectionId,id);
    assert.ok(!ports[3].closed);
    await ports[3].onMessage.emit({...job,capture:true});
    assert.equal(ports[3].reply.url,nextPage);
    assert.equal(contexts,2);
    await ports[3].onMessage.emit({...job,owner:"b".repeat(64),input:{action:"undo"}});
    assert.equal(ports[3].reply.error,"tab_owned_by_other");
    for (const action of ["undo","redo"]) {
      await ports[3].onMessage.emit({...job,input:{action}});
      assert.equal(ports[3].reply.dispatched,true);
    }
    assert.deepEqual(keys,[[7,"rawKeyDown",2],[7,"keyUp",2],[7,"rawKeyDown",10],[7,"keyUp",10]]);
    runtime.getPlatformInfo = async () => ({os:"mac"});
    for (const action of ["undo","redo"]) await ports[3].onMessage.emit({...job,input:{action}});
    assert.deepEqual(keys.slice(-4),[[7,"rawKeyDown",4],[7,"keyUp",4],[7,"rawKeyDown",12],[7,"keyUp",12]]);
    runtime.getPlatformInfo = async () => ({os:"win"});
    const timer = globalThis.setTimeout;
    stall = true;
    try {
      globalThis.setTimeout = (fn, ms, ...args) => timer(fn, ms === 5000 ? 10 : ms, ...args);
      await ports[3].onMessage.emit({...job,capture:true});
      assert.equal(ports[3].reply.error,"pointer_render_timeout");
      assert.equal(hung,1);
      assert.equal(focus.at(-1),false);
    } finally {
      globalThis.setTimeout = timer;
      stall = false;
    }
    const originalSend = chrome.debugger.sendCommand;
    let finishInput, inputCalls = 0;
    const inputTimer = globalThis.setTimeout;
    try {
      chrome.debugger.sendCommand = (...args) => {
        if (args[1] !== "Input.dispatchKeyEvent") return originalSend(...args);
        if (args[2].type === "keyUp") {
          inputCalls++;
          return originalSend(...args);
        }
        inputCalls++;
        return new Promise(resolve => { finishInput = resolve; });
      };
      globalThis.setTimeout = (fn, ms, ...args) => inputTimer(fn, ms === 3000 ? 10 : ms, ...args);
      await ports[3].onMessage.emit({...job,input:{action:"undo"}});
      assert.equal(ports[3].reply.error,"keyboard_timeout");
      await ports[3].onMessage.emit({...job,input:{action:"redo"}});
      assert.equal(ports[3].reply.error,"input_pending");
      assert.equal(inputCalls,1);
      finishInput({});
      await sleep(0);
      assert.equal(inputCalls,2);
      assert.deepEqual(keys.at(-1),[7,"keyUp",2]);
    } finally {
      globalThis.setTimeout = inputTimer;
      chrome.debugger.sendCommand = originalSend;
    }
    const detachTimer = globalThis.setTimeout;
    let settleDetach;
    try {
      chrome.debugger.detach = ({tabId}) => new Promise(resolve => {
        settleDetach = async () => {
          attached.delete(tabId);
          await chrome.debugger.onDetach.emit({tabId},"target_closed");
          resolve();
        };
      });
      globalThis.setTimeout = (fn, ms, ...args) => detachTimer(fn, ms === 1500 ? 10 : ms, ...args);
      await ports[3].onMessage.emit({...job,release:true});
      assert.equal(ports[3].reply.error,"debugger_detach_timeout");
      await ports[3].onMessage.emit({...job,capture:true});
      assert.equal(ports[3].reply.error,"debugger_attach_pending");
      await settleDetach();
      await sleep(0);
    } finally {
      globalThis.setTimeout = detachTimer;
      chrome.debugger.detach = originalDetach;
    }
    await ports[3].onMessage.emit({...job,capture:true});
    assert.ok(ports[3].reply.image);
    await ports[3].onMessage.emit({...job,release:true});
    assert.equal(ports[3].reply.released,true);
    assert.equal(cleaned,2);
    assert.ok(!attached.has(7));
    assert.ok(tabs.some(tab => tab.id === 7));
    failReset = true;
    await ports[3].onMessage.emit({...job,capture:true});
    assert.ok(ports[3].reply.image);
    assert.ok(!attached.has(7));
    failReset = false;
    await ports[3].onMessage.emit({...job,release:true});
    const originalUpdate = chrome.tabs.update;
    chrome.tabs.create = async options => {
      const tab = {id: 8,status:"complete", ...options};
      tabs.push(tab);
      return tab;
    };
    chrome.tabs.update = (id,change) => originalUpdate(id,{url:"https://example.org/redirect"});
    await ports[0].onMessage.emit({id:"redirect", owner:"a".repeat(64),expires:Date.now()+900000,
      exact:true, open:"http://localhost:1421/new"});
    assert.equal(ports[0].reply.error, "navigation_changed");
    assert.ok(!attached.has(8));
    await ports[0].onMessage.emit({id:"retry", owner:"a".repeat(64),expires:Date.now()+900000,
      exact:true, open:"http://localhost:1421/new"});
    assert.equal(ports[0].reply.error,"check_previous_open");
    assert.equal(tabs.filter(t=>t.id===8).length,1);
    tabs.pop();
    chrome.tabs.update = originalUpdate;
    const popup = action => new Promise(resolve => runtime.onMessage.emit(
      {action,tabId: 1}, {id:"test",url:"popup.html"}, resolve));
    const tabOne = ports.find(p => p.hello.host === "localhost");
    const owner = "a".repeat(64);
    const expires = Date.now()+900000;
    await tabOne.onMessage.emit({id:"prepare", acquire:true,owner,expires});
    await tabOne.onMessage.emit({id:"stale", preparedId:"old",commitLease:true,owner,expires});
    assert.ok(!(await popup("status")).leaseUntil);
    await tabOne.onMessage.emit({id:"commit",preparedId:"prepare",commitLease:true,owner,expires});
    assert.ok(tabOne.reply.committed);
    assert.equal(saved["lease-1"].owner, owner);
    assert.ok((await popup("status")).leaseUntil);
    await popup("unlock");
    await sleep(150);
    assert.ok(tabOne.closed);
    assert.equal(saved["lease-1"], undefined);
    assert.ok(!(await popup("status")).leaseUntil);
    await popup("disconnect");
    await chrome.tabs.onActivated.emit({tabId:1});
    await sleep(20);
    assert.ok(!attached.has(1));
    await chrome.commands.onCommand.emit("pause-control");
    assert.equal(attached.size,0);
    await popup("resume");
    await sleep(160);
    assert.equal(attached.size,0);
    await chrome.tabs.update(2,{url:"https://cn.tradingview.com/account"});
    await sleep(20);
    assert.equal(attached.size,0);
    await chrome.tabs.update(2,{url:"https://cn.tradingview.com/chart/B/"});
    await sleep(150);
    assert.ok(ports.some(port => !port.closed && (port.tabUrl ?? port.hello.url) === "https://cn.tradingview.com/chart/B/"));
    const ordinary = { id: 9, url: "https://xiangqi.plyyard.com/zh/board/", status: "loading" };
    tabs.push(ordinary);
    const ask = {id:"existing", owner, expires:Date.now()+900000, exact:true, open:ordinary.url};
    const launch = ports.findLast(p => !p.closed && p.hello.host === "launcher");
    await launch.onMessage.emit(ask);
    assert.equal(launch.reply.error,"target_pending");
    ordinary.status = "complete";
    await launch.onMessage.emit(ask);
    assert.equal(launch.reply.reused,true);
    assert.ok(!attached.has(9));
    await launch.onMessage.emit(ask);
    assert.equal(launch.reply.reused,true);
    assert.equal(tabs.filter(t => t.url === ordinary.url).length,1);
    const lifecycle = async job => {
      await launch.onMessage.emit({id:"manage",owner,expires:Date.now()+900000,...job});
      return launch.reply;
    };
    const target = ports.findLast(p=>p.hello.url===ordinary.url).hello.connectionId;
    assert.equal((await lifecycle({manage:"close",target})).error,"protected_tab");
    assert.equal((await lifecycle({manage:"recover",url:ordinary.url})).connectionId,target);
    assert.equal((await lifecycle({manage:"recover",url:ordinary.url,owner:"b".repeat(64)})).error,"no_owned_tab");
    let next = 20;
    chrome.tabs.update = originalUpdate;
    chrome.tabs.create = async opts => {
      const tab={id:next++,status:"complete",...opts};
      tabs.push(tab);
      return tab;
    };
    chrome.tabs.remove = async id => {
      const pos=tabs.findIndex(t=>t.id===id);
      assert.ok(pos>=0);
      tabs.splice(pos,1);
      await chrome.tabs.onRemoved.emit(id);
    };
    assert.equal((await lifecycle({open:ordinary.url,temporary:true})).connectionId,target);
    assert.equal((await lifecycle({open:ordinary.url,owner:"b".repeat(64)})).error,"tab_owned_by_other");
    assert.equal(next,20);
    const temp = await lifecycle({open:"https://example.org/",temporary:true});
    assert.equal((await lifecycle({open:"https://example.org/",temporary:true})).connectionId,temp.connectionId);
    assert.equal(next,21);
    assert.equal((await lifecycle({manage:"close",target:temp.connectionId,owner:"b".repeat(64)})).error,"not_owner");
    const preview = await lifecycle({manage:"cleanup"});
    assert.equal(preview.closed,0);
    assert.equal(preview.candidates.length,1);
    const created = tabs.find(t=>t.id===20);
    created.pinned = true;
    assert.equal((await lifecycle({manage:"close",target:temp.connectionId})).error,"protected_tab");
    created.pinned = false;
    const tempPort = ports.findLast(p=>p.hello.connectionId===temp.connectionId);
    await tempPort.onMessage.emit({id:"release",owner,expires,release:true});
    assert.equal(tempPort.reply.released,true);
    assert.equal((await lifecycle({manage:"cleanup",owner:"b".repeat(64)})).candidates.length,0);
    created.frozen = true;
    assert.equal((await lifecycle({manage:"cleanup",dryRun:false})).closed,1);
    assert.equal(tabs.filter(t=>t.url===ordinary.url).length,1);
    const expired = await lifecycle({open:"https://example.org/expired",temporary:true,expires:Date.now()+300});
    await sleep(350);
    assert.equal((await lifecycle({manage:"cleanup"})).candidates.length,1);
    await chrome.tabs.update(21,{url:"https://example.org/changed"});
    await chrome.tabs.update(21,{url:"https://example.org/expired"});
    assert.equal((await lifecycle({manage:"cleanup"})).candidates.length,0);
    const adopted = await lifecycle({open:"https://example.org/adopted",temporary:true});
    const removeSaved = storage.remove;
    storage.remove = async key => {
      if (key==="temporary-22") throw Error("simulated_storage_error");
      return removeSaved(key);
    };
    await chrome.tabs.onActivated.emit({tabId:22});
    storage.remove = removeSaved;
    assert.deepEqual(saved["temporary-22"],{revoked:true});
    assert.equal((await lifecycle({manage:"cleanup"})).candidates.length,0);
    assert.equal((await lifecycle({manage:"close",target:adopted.connectionId})).error,"protected_tab");
    const adoptedPort = ports.findLast(p=>p.hello.connectionId===adopted.connectionId);
    await adoptedPort.onMessage.emit({id:"release",owner,expires,release:true});
    assert.equal((await lifecycle({manage:"cleanup"})).candidates.length,0);
    const foreign = "b".repeat(64);
    const foreignTab = ports.findLast(port => !port.closed && (port.tabUrl ?? port.hello.url) === "https://cn.tradingview.com/chart/B/");
    await foreignTab.onMessage.emit({id:"capture",owner:foreign,expires,capture:true});
    assert.ok(attached.has(2));
    const ownedTab = ports.findLast(port => port.hello.connectionId === target);
    await ownedTab.onMessage.emit({id:"capture",owner,expires,capture:true});
    assert.ok(attached.has(9));
    const waiting = ownedTab.onMessage.emit({id:"long-wait",owner,expires,input:{action:"wait",durationMs:4000}});
    await sleep(30);
    assert.deepEqual(await lifecycle({manage:"releaseAll"}), {released:1,failed:0});
    await waiting;
    assert.equal(ownedTab.reply.error,"wait_interrupted");
    assert.ok(!attached.has(9));
    assert.ok(attached.has(2));
    assert.ok(ownedTab.closed);
    assert.equal((await lifecycle({exact:true,open:ordinary.url})).reused,true);
    assert.ok(saved["lease-2"]);
    await popup("pause");
    assert.equal(Object.keys(saved).filter(key=>key.startsWith("lease-")).length,0);
    assert.equal(attached.size,0);
    assert.ok(ports.every(port => port.closed));
  });
}
