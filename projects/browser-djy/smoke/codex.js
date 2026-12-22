import path from "node:path";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile } from "node:fs/promises";
import { rpc } from "./client.js";
import { createSlotConfig } from "../src/config.js";
import { publicToolNames } from "../src/contract.js";

const executable = process.argv[2];
assert.ok(executable && path.isAbsolute(executable), "Pass an absolute codex.exe path");
const slot = { browser: "chrome", slot: 27 };
const root = path.join(createSlotConfig(slot).dir, "..", "..", "codex-probe");
await mkdir(root, { recursive: true });
const home = await mkdtemp(path.join(root, "probe-"));
const temp = path.join(home, "tmp");
await mkdir(temp);
const config = "mcp_servers.djy={command=" + JSON.stringify(process.execPath) +
  ",args=[" + JSON.stringify(path.resolve("src/mcp-server.js")) + "]}";
const app = rpc(executable, ["app-server", "-c", config], {
  env: { ...process.env, CODEX_HOME: home, TEMP: temp, TMP: temp, RUST_LOG: "error" },
});
try {
  const info = await app.request("initialize", {
    clientInfo: { name: "djy_probe", title: "Browser-DJY", version: "1.1.6" },
    capabilities: { experimentalApi: true },
  });
  app.notify("initialized");
  const { thread } = await app.request("thread/start", { cwd: process.cwd(), ephemeral: true, approvalPolicy: "never" });
  const params = { threadId: thread.id, serverName: "djy" };
  const list = await app.request("mcpServerStatus/list", params);
  const server = list.data.find(item => item.name === params.serverName);
  assert.ok(server, "MCP server not found");
  assert.deepEqual(Object.keys(server.tools).sort(), [...publicToolNames].sort());
  const result = await app.request("mcpServer/tool/call", {
    threadId: thread.id, server: server.name, tool: "browser_status", arguments: slot,
  });
  const status = JSON.parse(result.content[0].text);
  assert.equal(typeof status.running, "boolean");
  let pngBytes;
  if (status.running && process.argv.includes("--chart")) {
    const state = JSON.parse(await readFile(createSlotConfig(slot).stateFile, "utf8"));
    const call = (tool, args) => app.request("mcpServer/tool/call", {
      threadId: thread.id, server: server.name, tool, arguments: { ...slot, sessionId: state.sessionId, ...args },
    });
    const inventory = await call("browser_list_pages", {});
    const { pages } = JSON.parse(inventory.content[0].text);
    const { targetId } = pages.find(t => t.url === "https://www.tradingview.com/chart/");
    const input = { action: "wait", durationMs: 75 };
    const waited = await call("browser_pointer_action", { targetId, input });
    assert.equal(JSON.parse(waited.content[0].text).action, "wait");
    const capture = await call("browser_capture", { targetId });
    assert.equal(capture.content[1].mimeType, "image/png");
    pngBytes = Buffer.from(capture.content[1].data, "base64").length;
    assert.ok(pngBytes > 1000);
  }
  console.log(JSON.stringify({ agent: info.userAgent, tools: Object.keys(server.tools).length, status, pngBytes }));
} finally { app.close(); }
