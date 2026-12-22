// Use the Codex host's published IAB API only. Never search for CDP ports or switch browser.
import { render } from "../../../src/cursor.js";
import { dispatch } from "./dispatch.js";
import { setTimeout as delay } from "node:timers/promises";

const viewport = tab => tab.playwright.evaluate(() => ({
  width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio,
}));

export async function connect({ agent, sessionId, stateDir } = {}) {
  if (!agent?.browsers?.list) throw Error("codex_host_missing");
  const choices = (await agent.browsers.list()).filter(b => b.type === "iab");
  if (choices.length !== 1) throw Error(choices.length ? "ambiguous_iab" : "codex_iab_unavailable");
  const browser = await agent.browsers.get(choices[0].id);
  const env = { browser, stateDir, sessionId: sessionId || process.env.DJY_SESSION_ID || process.env.CODEX_THREAD_ID ||
    process.env.CODEX_SESSION_ID || choices[0].metadata?.codexSessionId };
  if (!env.sessionId?.trim()) throw Error("missing_session");
  const points = new Map();
  // Read-only evaluate cannot inject an overlay. Keep a session-local last sent position.
  const pointer = async tab => {
    const state = { x:null, y:null, pressed:false, ...points.get(tab.id), source:"last_command" };
    if (state.x !== null) {
      try {
        const cursor = await tab.playwright.evaluate(render, {state, readOnly:true});
        if (cursor?.shape) return {...state, shape:cursor.shape, cursorSource:cursor.cursorSource};
      } catch { /* Some hosts restrict hit testing. Keep the action result. */ }
    }
    return {...state, shape:null, cursorSource:"host-managed"};
  };
  const driver = {
    async prepare(tab) { await tab.markHandoff?.(); },
    async capture(tab, hidePointer) {
      const size = await viewport(tab);
      const bytes = Buffer.from(await tab.screenshot());
      const mimeType = bytes[0] === 137 ? "image/png" : bytes[0] === 255 ? "image/jpeg" : null;
      if (!mimeType) throw Error("unknown_image_format");
      return { viewport:size, pointer:await pointer(tab), pointerInImage:null,
        pointerMode:"host_managed", hidePointerApplied:false,
        image:{type:"image",mimeType,data:bytes.toString("base64")} };
    },
    async action(tab, input, { modifier }) {
      const size = await viewport(tab);
      const point = (x,y) => {
        if (!Number.isInteger(x) || !Number.isInteger(y) || x<0 || y<0 ||
            x>=size.width || y>=size.height) throw Error("outside_viewport");
        return {x,y};
      };
      const {action, durationMs, text, delta} = input;
      const keys = modifier === "ctrl" ? ["Control"] : modifier === "shift" ? ["Shift"] : [];
      const api = tab.cua;
      if (action === "wait") {
        if (!Number.isInteger(durationMs) || durationMs<1 || durationMs>30000) throw Error("invalid_duration");
        await delay(durationMs);
      } else if (action === "type") {
        if (!text || typeof text !== "string" || text.length>16384) throw Error("invalid_text");
        await api.type({text});
      } else if (action === "undo" || action === "redo") {
        await api.keypress({keys: [process.platform === "darwin" ? "Meta" : "Control", ...(action === "redo" ? ["Shift"] : []), "z"]});
        return {action, dispatched:true, viewport:size, pointer:await pointer(tab)};
      } else if (action === "keypress") {
        if (!Array.isArray(input.keys) || !input.keys.length || !input.keys.every(k=>typeof k==="string" && k))
          throw Error("invalid_keys");
        await api.keypress({keys:input.keys});
      } else {
        if (["long_press","short_press","set_visibility"].includes(action)) throw Error("unsupported_iab_action");
        let pos = point(input.x,input.y);
        switch (action) {
          case "move": await api.move({...pos,keys}); break;
          case "click": case "right_click":
            await api.click({...pos,button:action==="click"?1:3,keypress:keys}); break;
          case "double_click": await api.double_click({...pos,keypress:keys}); break;
          case "drag": {
            const end = point(input.endX,input.endY);
            await api.drag({path:[pos,end],keys});
            pos = end;
            break;
          }
          case "wheel":
            if (!Number.isInteger(delta) || !delta || Math.abs(delta)>120) throw Error("invalid_wheel");
            await api.scroll({...pos,scrollX:0,scrollY:delta,keypress:keys}); break;
          default: throw Error("unsupported_iab_action");
        }
        points.set(tab.id,pos);
      }
      return {action,viewport:size,pointer:await pointer(tab)};
    },
  };
  return request => dispatch(request,env,driver);
}
