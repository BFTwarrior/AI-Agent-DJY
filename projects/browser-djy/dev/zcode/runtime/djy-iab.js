import { render } from "../../../src/cursor.js";
import { randomUUID } from "node:crypto";
// ZCode provides the browser object. Node CLI must never silently substitute Edge.
import { allowed } from "./policy.js";
import { snapshot } from "./snapshot.js";
import { dispatch } from "./dispatch.js";
const MAX_WHEEL_DELTA = 120;
export { allowed as allowedUrl };
function viewportOf(tab) {
  return tab.viewportSize() ?? { width: 0, height: 0 };
}

// Agent pointer overlay, ported from the Browser-DJY extension overlay.js.
// An IAB cannot host an extension layer, but page-context evaluate can inject the
// same Shadow DOM arrow, and its dataset keeps the pointer state across kernels.
function pointerId(tab) {
  return "djy-iab-" + tab.id;
}

async function readPointer(tab) {
  return tab.playwright.evaluate(id => {
    const host = document.querySelector('[data-djy-browser-pointer="' + id + '"]');
    if (!host) return { x: 30, y: 32, pressed: false };
    return {
      x: Number(host.dataset.x ?? 30),
      y: Number(host.dataset.y ?? 32),
      pressed: host.dataset.pressed === "true",
    };
  }, pointerId(tab));
}

async function paintPointer(tab, state) {
  const cursor = await tab.playwright.evaluate(render, { id: pointerId(tab), state });
  if (!cursor) throw Error("document_not_ready");
  if (cursor.shape) Object.assign(state, cursor);
  return cursor;
}

function checkPoint({ x, y }, viewport) {
  if (!Number.isInteger(x) || !Number.isInteger(y)) throw new Error("bad_point");
  if (x < 0 || y < 0 || x >= viewport.width || y >= viewport.height) throw new Error("outside_viewport");
}

function keysOf(keys) {
  if (!keys) return undefined;
  return Array.isArray(keys) ? keys : [keys];
}

export async function rightClickAt(tab, x, y) {
  const marker = "data-djy-" + randomUUID();
  const selector = "[" + marker + "]";
  let confirmed;
  try {
    await tab.playwright.evaluate(({ x, y, marker }) => {
      const target = document.elementFromPoint(x, y);
      if (!target) throw Error("no_element_at_point");
      const hitbox = document.createElement("div");
      hitbox.setAttribute(marker, "");
      hitbox.setAttribute("aria-hidden", "true");
      hitbox.style.cssText = "all:initial;position:fixed;left:" + (x - 1) + "px;top:" + (y - 1) +
        "px;width:2px;height:2px;margin:0;padding:0;border:0;opacity:0;background:transparent;" +
        "z-index:2147483647;pointer-events:auto!important";
      // Locator APIs in some hosts reject a position argument. Remove the
      // locator target during pointerdown and check the subsequent native event.
      let observed = false;
      const down = event => {
        if (event.target === hitbox && event.button === 2) hitbox.remove();
      };
      const menu = event => {
        if (event.isTrusted && event.button === 2 && event.target === target &&
            event.clientX === x && event.clientY === y) observed = true;
      };
      const dispose = () => {
        clearTimeout(timer);
        document.removeEventListener("pointerdown", down, true);
        document.removeEventListener("contextmenu", menu, true);
        hitbox.remove();
        delete document[marker];
        return observed;
      };
      // Also clean up if the host dies between evaluate and click.
      const timer = setTimeout(dispose, 15000);
      document[marker] = dispose;
      document.documentElement.append(hitbox);
      document.addEventListener("pointerdown", down, true);
      document.addEventListener("contextmenu", menu, true);
    }, { x, y, marker });
    await tab.playwright.locator(selector).click({ button: "right" });
  } finally {
    // A rejected click may still have sent input. Never issue a second click.
    confirmed = await tab.playwright.evaluate(marker => document[marker]?.(), marker);
  }
  if (!confirmed) throw Error("right_click_unconfirmed");
}

async function runAction(tab, input, options = {}) {
  const viewport = viewportOf(tab);
  const cua = tab.cua;
  const started = Date.now();
  const { action } = input;
  const pointer = await readPointer(tab);
  if (action === "undo" || action === "redo") {
    await cua.keypress({keys: [process.platform === "darwin" ? "Meta" : "Control", ...(action === "redo" ? ["Shift"] : []), "z"]});
    await paintPointer(tab,pointer);
    return { action, dispatched: true, pointer };
  }
  if (action === "wait") {
    const ms = Math.min(Math.max(input.durationMs ?? 100, 1), 30000);
    await tab.playwright.waitForTimeout(ms);
    await paintPointer(tab,pointer);
  } else if (action === "set_visibility") {
    // The arrow may never be hidden; only a screenshot may omit it (hidePointer on link_capture).
    throw new Error("pointer_always_visible");
  } else {
    // Only pointer actions need coordinates; type/keypress are keyboard-only.
    if (action !== "type" && action !== "keypress") {
      checkPoint(input, viewport);
      if (action === "drag") checkPoint({ x: input.endX, y: input.endY }, viewport);
    }
    const modifiers = options.modifier && options.modifier !== "none" ? [options.modifier === "ctrl" ? "Control" : "Shift"] : undefined;
    const keypress = input.keys ? keysOf(input.keys) : undefined;
    if (action === "move") {
      await cua.move({ x: input.x, y: input.y, keys: keypress });
      Object.assign(pointer, { x: input.x, y: input.y });
    } else if (action === "click" || action === "double_click" || action === "right_click" || action === "long_press" || action === "short_press") {
      Object.assign(pointer, { x: input.x, y: input.y, pressed: true });
      await paintPointer(tab, pointer);
      try {
        if (action === "right_click") {
          await rightClickAt(tab, input.x, input.y);
        } else {
          const hold = action === "long_press" ? (input.durationMs ?? 800) : action === "short_press" ? (input.durationMs ?? 80) : input.durationMs;
          if (action === "double_click") await cua.double_click({ x: input.x, y: input.y, keys: keypress ?? modifiers });
          else await cua.click({ x: input.x, y: input.y, keys: keypress ?? modifiers, durationMs: hold });
        }
      } finally {
        pointer.pressed = false;
        await paintPointer(tab, pointer);
      }
    } else if (action === "drag") {
      Object.assign(pointer, { x:input.x, y:input.y, pressed:true });
      await paintPointer(tab,pointer);
      try {
        await cua.drag({ path: [{ x: input.x, y: input.y }, { x: input.endX, y: input.endY }], keys: keypress });
        Object.assign(pointer, { x: input.endX, y: input.endY });
      } finally {
        pointer.pressed = false;
        await paintPointer(tab,pointer);
      }
      return { action, elapsedMs: Date.now() - started, pointer };
    } else if (action === "wheel") {
      const delta = input.delta;
      if (!Number.isInteger(delta) || !delta || Math.abs(delta) > MAX_WHEEL_DELTA) {
        throw new Error("wheel_requires_opt_in_max_120");
      }
      await cua.scroll({ x: input.x, y: input.y, scrollX: 0, scrollY: delta });
      Object.assign(pointer, { x: input.x, y: input.y });
    } else if (action === "type") {
      await cua.type({ text: input.text ?? "" });
    } else if (action === "keypress") {
      await cua.keypress({ keys: keysOf(input.keys) ?? [] });
    } else {
      throw new Error("unsupported_action: " + action);
    }
    await paintPointer(tab, pointer);
  }
  return { action, elapsedMs: Date.now() - started, pointer };
}

async function capture(tab, hidePointer) {
  const pointer = { ...await readPointer(tab), visible: true };
  const shot = await snapshot(pointer, hidePointer, view => paintPointer(tab, view), async () => ({
    type: "image", mimeType: "image/png", data: Buffer.from(await tab.screenshot()).toString("base64"),
  }));
  return { viewport: viewportOf(tab), ...shot };
}

export function runCommand(request, env) {
  return dispatch(request, env, {
    prepare: async tab => paintPointer(tab, await readPointer(tab)),
    clearPointer: tab => tab.playwright.evaluate(id => {
      document.querySelector('[data-djy-browser-pointer="' + id + '"]')?.remove();
    }, pointerId(tab)),
    capture,
    action: async (tab, input, options) => ({
      ...await runAction(tab, input, options), viewport: viewportOf(tab),
    }),
  });
}
