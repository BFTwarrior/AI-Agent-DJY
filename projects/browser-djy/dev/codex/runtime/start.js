import { connect } from "./codex.js";

// Accept both bootstrap shapes without launching any external browser.
export async function start({ clientURL, stateDir, agent = globalThis.agent, sessionId } = {}) {
  if (!agent?.browsers) {
    if (!clientURL) throw Error("codex_client_missing");
    const { setupBrowserRuntime } = await import(clientURL);
    const runtime = await setupBrowserRuntime({ globals: globalThis });
    agent = runtime?.browsers ? runtime : globalThis.agent;
  }
  return connect({agent, stateDir, sessionId});
}
