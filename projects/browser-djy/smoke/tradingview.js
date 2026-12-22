import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { execute } from "../src/browser.js";
import { createSlotConfig } from "../src/config.js";
import { CdpConnection, withPage } from "../src/cdp.js";
import { sleep } from "../src/humanize.js";

const slot = { browser: "chrome", slot: 27 };
const url = "https://www.tradingview.com/chart/";
const config = createSlotConfig(slot);
if (!(await execute("browser_status", slot)).running) await execute("browser_start", { ...slot, url });
const state = JSON.parse(await readFile(config.stateFile, "utf8"));
const session = { ...slot, sessionId: state.sessionId };
const { pages } = await execute("browser_list_pages", session);
const chart = pages.find(page => page.url === url);
assert.ok(chart, "Expected the public chart in the dedicated smoke slot");
const { targetId } = chart;
const page = { ...session, targetId };
const connection = await CdpConnection.open(state.ws);
try {
  await withPage(connection, targetId, async tab => {
    let point;
    for (let i = 0; i < 60 && !point; i++) {
      point = await tab.evaluate(`(() => {
        if (location.href !== "${url}") return null;
        for (const canvas of document.querySelectorAll('canvas')) {
          const r = canvas.getBoundingClientRect();
          if (r.width < 350 || r.height < 280) continue;
          const x = Math.round(r.x + r.width * .53), y = Math.round(r.y + r.height * .52);
          if (document.elementFromPoint(x,y)?.tagName === 'CANVAS') return {x,y};
        }
      })()`);
      if (!point) await sleep(500);
    }
    assert.ok(point, "No unobstructed chart canvas. Do not click a dialog.");
    await tab.evaluate(`window.__mxSmokeClick = null;
      window.addEventListener('click', e => {
        window.__mxSmokeClick = { trusted: e.isTrusted, tag: e.target.tagName, x: e.clientX, y: e.clientY };
      }, {capture:true,once:true}); true`);
    const action = input => execute("browser_pointer_action", { ...page, input });
    await action({ action: "move", ...point });
    assert.equal(await tab.evaluate(`location.href === "${url}" && document.elementFromPoint(${point.x},${point.y})?.tagName === "CANVAS"`), true);
    const result = await action({ action: "click", ...point });
    const event = await tab.evaluate("window.__mxSmokeClick");
    assert.deepEqual(event, { ...point, trusted: true, tag: "CANVAS" });
    await tab.evaluate("delete window.__mxSmokeClick");
    const { image, pointer } = await execute("browser_capture", page);
    const png = Buffer.from(image.data, "base64");
    assert.equal(png.toString("ascii", 1, 4), "PNG");
    assert.equal(await tab.evaluate(`document.querySelectorAll('[data-djy-browser-pointer]').length`), 1);
    assert.equal(await tab.evaluate(`document.querySelector('[data-djy-browser-pointer]').shadowRoot.querySelector('svg').checkVisibility()`), true);
    const color = await tab.evaluate(`(() => {
      const path = document.querySelector('[data-djy-browser-pointer]').shadowRoot.querySelector("path");
      return [getComputedStyle(path).fill, getComputedStyle(path).stroke];
    })()`);
    assert.deepEqual(color, ["rgb(0, 0, 0)", "rgb(255, 255, 255)"]);
    assert.equal(pointer.pressed, false);
    assert.equal(await tab.evaluate("location.href"), url);
    console.log(JSON.stringify({ product: state.product, targetId, event, elapsedMs: result.elapsedMs,
      viewport: result.viewport, pngBytes: png.length, color, pointer }));
  });
} finally { connection.close(); }
