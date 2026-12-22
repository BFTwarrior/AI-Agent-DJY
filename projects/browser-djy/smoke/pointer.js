import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { cli, mcp } from "./client.js";
import { createSlotConfig } from "../src/config.js";
import { CdpConnection, withPage } from "../src/cdp.js";
import { sleep } from "../src/humanize.js";

const html = `<!doctype html><meta charset="utf-8"><title>Browser-DJY pointer test</title>
<style>body{font:22px system-ui;margin:40px;color:#163154;user-select:none}pre{font-size:16px}</style>
<h2>Browser-DJY · Pointer test</h2><pre></pre>
<script>
window.events = [];
for (const kind of ["pointermove","pointerdown","pointerup","click","dblclick","contextmenu","wheel"]) {
  addEventListener(kind, e => {
    if (kind === "contextmenu" || kind === "wheel") e.preventDefault();
    events.push({kind, trusted:e.isTrusted, x:e.clientX, y:e.clientY, buttons:e.buttons,
      button:e.button, delta:e.deltaY, at:performance.now()});
    if (kind !== "pointermove") document.querySelector("pre").textContent +=
      kind + "   (" + e.clientX + ", " + e.clientY + ")    " + Math.round(performance.now()) + " ms\\n";
  }, {passive:false});
}
</script>`;

async function gestures(action, read) {
  const at = { x: 120, y: 140 };
  const run = (name, params = {}) => action({ action: name, ...at, ...params });
  await run("wheel", { delta: 120 });
  await run("wheel", { delta: -90 });
  await run("drag", { endX: 380, endY: 240 });
  await run("click");
  await run("right_click");
  await run("double_click");
  await run("long_press", { durationMs: 800 });
  await run("short_press", { durationMs: 80 });
  const start = await read("performance.now()");
  const count = await read("events.length");
  const waited = await action({ action: "wait", durationMs: 300 });
  const waitMs = Math.round(await read("performance.now()") - start);
  const events = await read("events");
  assert.ok(events.slice(count).every(e => e.kind === "pointermove" && e.buttons === 0), "unexpected action while waiting");
  assert.ok(waitMs >= 290 && waited.elapsedMs >= 290);
  const of = name => events.filter(event => event.kind === name);
  assert.ok(events.every(e => e.trusted));
  assert.deepEqual(of("wheel").map(e => e.delta), [120, -90]);
  const drag = of("pointermove").filter(e => e.buttons === 1);
  assert.ok(drag.length >= 3 && drag.every((e, i) => !i || Math.abs(e.x - drag[i - 1].x) < 60));
  assert.deepEqual([drag.at(-1).x, drag.at(-1).y], [380, 240]);
  const down = of("pointerdown"), up = of("pointerup");
  assert.deepEqual(down.map(e => e.button), [0, 0, 2, 0, 0, 0, 0]);
  assert.equal(down.length, up.length);
  assert.equal(of("contextmenu").length, 1);
  assert.ok(of("click").length >= 5 && of("dblclick").length >= 1);
  const hold = i => Math.round(up.at(i).at - down.at(i).at);
  assert.ok(hold(-2) >= 780 && hold(-1) >= 65 && hold(-1) < 500);
  assert.equal(waited.pointer.pressed, false);
  assert.deepEqual([waited.pointer.x, waited.pointer.y], [at.x, at.y]);
  return { trustedEvents: events.length, dragPoints: drag.length, longMs: hold(-2), shortMs: hold(-1), waitMs,
    wheel: of("wheel").map(e => e.delta), contextMenus: of("contextmenu").length, doubleClicks: of("dblclick").length };
}

async function verify(browser, url, client) {
  const slot = { browser, slot: Number(process.env.DJY_TEST_SLOT || process.env.MARKETX_TEST_SLOT || 28) };
  const started = (await client.call("browser_start", { ...slot, url })).structuredContent;
  const auth = { ...slot, sessionId: started.sessionId };
  const target = { ...auth, targetId: started.targetId };
  const file = createSlotConfig(slot).stateFile;
  const state = JSON.parse(await readFile(file, "utf8"));
  const c = await CdpConnection.open(state.ws);
  const call = async (name, args) => (await client.call("browser_" + name, args)).structuredContent;
  const action = input => call("pointer_action", { ...target, input });
  try {
    await assert.rejects(call("stop", { ...slot, sessionId: randomUUID() }), /wrong_session/);
    await assert.rejects(call("capture", { ...auth, targetId: "unknown" }), /unknown_target/);
    await withPage(c, started.targetId, async tab => {
      for (let i = 0; i < 40 && !await tab.evaluate("!!window.events"); i++) await sleep(50);
      const report = await gestures(action, tab.evaluate);
      const second = await call("open_page", { ...auth, url: url + "second" });
      assert.notEqual(started.pointer.pointerId, second.pointer.pointerId);
      const other = { ...auth, targetId: second.targetId };
      cli("pointer_action", { ...other, input: { action: "move", x: 302, y: 181 } });
      await action({ action: "set_visibility", visible: false });
      const { pages } = cli("list_pages", auth);
      const first = pages.find(p => p.targetId === started.targetId).pointer;
      const next = pages.find(p => p.targetId === other.targetId).pointer;
      assert.deepEqual([first.x, first.y, first.visible, next.x, next.y, next.visible], [120, 140, false, 302, 181, true]);
      assert.equal(await tab.evaluate("document.querySelector('[data-djy-browser-pointer]').style.display"), "none");
      await action({ action: "set_visibility", visible: true });
      await tab.send("Page.reload");
      await sleep(500);
      await call("list_pages", auth);
      assert.equal(await tab.evaluate("document.querySelectorAll('[data-djy-browser-pointer]').length"), 0);
      const capture = await client.call("browser_capture", target);
      assert.equal(capture.content[1].mimeType, "image/png");
      assert.ok(capture.content[1].data.startsWith("iVBOR"));
      assert.equal(await tab.evaluate("document.querySelectorAll('[data-djy-browser-pointer]').length"), 1);
      assert.equal(capture.structuredContent.pointer.x, 120);
      console.log(JSON.stringify({ browser, slot: slot.slot, product: started.product, ...report, tabs: pages.length, reload: true }));
    });
    const { targetInfos } = await c.send("Target.getTargets");
    const allPages = targetInfos.filter(t => t.type === "page");
    assert.equal(allPages.length, 2);
    assert.ok(allPages.every(t => t.url.startsWith(url)));
  } finally {
    c.close();
    const result = await call("stop", auth);
    assert.equal(result.stopped, true);
    assert.equal(cli("status", slot).running, false);
  }
}

const server = createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(html);
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const client = await mcp();
try {
  const url = "http://127.0.0.1:" + server.address().port + "/";
  for (const browser of ["chrome", "edge"]) await verify(browser, url, client);
} finally {
  client.close();
  server.close();
  server.closeAllConnections();
}
