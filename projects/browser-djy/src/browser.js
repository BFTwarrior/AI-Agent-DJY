import { sequence } from "./sequence.js";
import { snapshot } from "./snapshot.js";
import { allowed } from "./policy.js";
import { linkedCommand } from "./link.js";
import { createSlotConfig } from "./config.js";
import { schemas, pointerIdForTarget } from "./contract.js";
import { withPage } from "./cdp.js";
import { createPointerExpression } from "./overlay.js";
import { runInput } from "./input.js";
import { saveState, useSession } from "./session.js";
import { sleep } from "./humanize.js";
import { validateViewport } from "./validation.js";

async function pages(connection, state) {
  const { targetInfos } = await connection.send("Target.getTargets");
  return targetInfos.filter(t => (!state.context || t.browserContextId === state.context) && t.type === "page" && /^(https?:\/\/|about:blank$)/.test(t.url))
    .map(({ targetId, title, url }) => ({ targetId, title, url }));
}

async function openPage(connection, state, url, initial) {
  const current = await pages(connection, state);
  if (current.length >= 10 && !initial) throw Error("page_limit");
  if (initial) {
    const context = await connection.send("Target.createBrowserContext");
    state.context = context.browserContextId;
  }
  const { targetId } = await connection.send("Target.createTarget", {
    url: "about:blank", browserContextId: state.context, background: !initial,
  });
  const blank = initial && current.find(page => page.url === "about:blank");
  if (blank) await connection.send("Target.closeTarget", { targetId: blank.targetId });
  if (url) {
    await withPage(connection, targetId, async ({ send }) => {
      const result = await send("Page.navigate", { url });
      if (result.errorText) throw Error("navigation_failed");
    });
  }
  return targetId;
}

async function prepare(tab, config, state, targetId) {
  if (!await tab.evaluate("location.href").then(url => url === "about:blank" || allowed(url))) throw Error("unsupported_url");
  const metrics = await tab.evaluate("({width:innerWidth,height:innerHeight,dpr:devicePixelRatio})");
  const { width, height, dpr } = metrics;
  validateViewport(width, height);
  const pointer = state.pointers[targetId] ??= {
    x: 24, y: 24, visible: true, pressed: false,
    pointerId: pointerIdForTarget("slot-" + config.slot, targetId),
  };
  pointer.x = Math.min(pointer.x, width - 1);
  pointer.y = Math.min(pointer.y, height - 1);
  const paint = async (view = pointer) => {
    const expression = createPointerExpression(pointer.pointerId, view);
    const cursor = await tab.evaluate(expression);
    if (!cursor?.shape) throw Error("document_not_ready");
    Object.assign(pointer, cursor);
    return cursor;
  };
  await paint();
  const send = event => tab.send("Input.dispatchMouseEvent", event);
  const history = async action => {
    for (const type of ["rawKeyDown", "keyUp"]) {
      await tab.send("Input.dispatchKeyEvent", {
        type, code: "KeyZ", key: action === "redo" ? "Z" : "z",
        windowsVirtualKeyCode: 90, modifiers: (process.platform === "darwin" ? 4 : 2) | (action === "redo" ? 8 : 0),
      });
    }
  };
  return { history, insertText: text => tab.send("Input.insertText", { text }), pointer, viewport: { width, height, dpr }, paint, send };
}

async function operate(connection, state, config, targetId, name, args) {
  return withPage(connection, targetId, async tab => {
    // withPage detaches this target session in finally, including on timeout.
    const hidden = await tab.evaluate("document.hidden || !document.hasFocus()");
    if (hidden) {
      // Wake only this target before input, never retry a dispatched action.
      await tab.send("Page.setWebLifecycleState", {state:"active"});
      await tab.send("Emulation.setFocusEmulationEnabled", {enabled:true});
    }
    try {
      return await operatePage(tab, state, config, targetId, name, args);
    } finally {
      if (hidden) await tab.send("Emulation.setFocusEmulationEnabled", {enabled:false}).catch(() => {});
    }
  });
}

async function operatePage(tab, state, config, targetId, name, args) {
  const page = await prepare(tab, config, state, targetId);
  const result = { targetId, pointer: page.pointer, viewport: page.viewport };
  if (name === "browser_sequence") {
    const stamp = () => tab.evaluate("JSON.stringify([location.href,performance.timeOrigin,innerWidth,innerHeight])");
    const before = await stamp();
    if (!allowed(JSON.parse(before)[0])) throw Error("inactive_target");
    const check = async () => {
      if (await stamp() !== before) throw Error("navigation_changed");
    };
    const act = async input => {
      await runInput(page,input,{enabled:input.action==="drag",jitterPx:0});
      return {pointer:page.pointer};
    };
    const capture = () => snapshot(page.pointer,args.hidePointer,page.paint,async () => {
      const {data} = await tab.send("Page.captureScreenshot",{format:"png",fromSurface:true});
      return {type:"image",mimeType:"image/png",data};
    });
    return {...result,...await sequence(args,check,act,capture)};
  }
  if (name === "browser_pointer_action") {
    Object.assign(result, await runInput(page, args.input, args.timing));
  }
  if (name === "browser_capture") {
    Object.assign(result, await snapshot(page.pointer, args.hidePointer, page.paint, async () => {
      const { data } = await tab.send("Page.captureScreenshot", { format: "png", fromSurface: true });
      return { type: "image", mimeType: "image/png", data };
    }));
  }
  return result;
}

async function dispatch(name, args, config, connection, state) {
  const apply = id => operate(connection, state, config, id, name, args);
  if (name === "browser_start" || name === "browser_open_page") {
    const targetId = await openPage(connection, state, args.url, name === "browser_start");
    for (let i = 0; i < 20; i++) {
      try {
        return { ...await apply(targetId), product: state.product, sessionId: state.sessionId };
      } catch (error) {
        if (i === 19) throw error;
        await sleep(100);
      }
    }
  }
  const targets = await pages(connection, state);
  for (const id of Object.keys(state.pointers)) {
    if (!targets.some(t => t.targetId === id)) delete state.pointers[id];
  }
  if (name === "browser_list_pages") {
    return { pages: targets.map(t => ({ ...t, pointer: state.pointers[t.targetId] ?? null })) };
  }
  if (!targets.some(t => t.targetId === args.targetId)) throw Error("unknown_target");
  return apply(args.targetId);
}

export async function execute(name, raw) {
  if (!Object.hasOwn(schemas, name)) throw Error("unknown_command");
  const args = schemas[name].parse(raw);
  if (name.startsWith("browser_link_")) return linkedCommand(name,args);
  const config = createSlotConfig(args);
  return useSession(config, name, args, async (connection, state) => {
    try { return await dispatch(name, args, config, connection, state); }
    finally { await saveState(config, state); }
  });
}

export function errorCode(error) {
  if (error.name === "ZodError") return "invalid_arguments";
  return /^[a-zA-Z0-9_]+$/.test(error.message) ? error.message : "operation_failed";
}
