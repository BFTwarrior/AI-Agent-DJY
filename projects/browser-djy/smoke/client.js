import { spawn, spawnSync } from "node:child_process";
import { createInterface } from "node:readline";

export function cli(command, args) {
  const result = spawnSync(process.execPath, ["src/cli.js"], {
    input: JSON.stringify({ command, ...args }) + "\n", encoding: "utf8", maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  const response = JSON.parse(result.stdout);
  if (!response.ok) throw Error(response.error);
  return response.result;
}

export function rpc(command, args, options = {}) {
  const process = spawn(command, args, { stdio: ["pipe", "pipe", "inherit"], ...options });
  const pending = new Map();
  let nextId = 0;
  const fail = error => {
    for (const call of pending.values()) call.reject(error);
  };
  process.on("error", fail);
  process.on("exit", () => fail(Error("child_exited")));
  const lines = createInterface({ input: process.stdout });
  lines.on("line", line => {
    const message = JSON.parse(line);
    const call = pending.get(message.id);
    if (!call) return;
    if (message.error) call.reject(Error(message.error.message));
    else call.resolve(message.result);
  });
  const send = message => process.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  return {
    notify: method => send({ method }),
    async request(method, params) {
      const id = ++nextId;
      let timer;
      try {
        return await new Promise((resolve, reject) => {
          timer = setTimeout(() => reject(Error("rpc_timeout_" + method)), 20000);
          pending.set(id, { resolve, reject });
          send({ method, id, params });
        });
      } finally {
        clearTimeout(timer);
        pending.delete(id);
      }
    },
    close() {
      process.stdin.end();
      const timer = setTimeout(() => process.kill(), 2500);
      timer.unref();
    },
  };
}

export async function mcp() {
  const client = rpc(process.execPath, ["src/mcp-server.js"]);
  try {
    const { serverInfo } = await client.request("initialize", { protocolVersion: "2025-11-25", capabilities: {},
      clientInfo: { name: "djy-smoke", version: "1.1.6" } });
    client.notify("notifications/initialized");
    return { ...client, serverInfo, async call(name, args) {
      const result = await client.request("tools/call", { name, arguments: args });
      if (result.isError) throw Error(result.content[0].text);
      return result;
    } };
  } catch (error) {
    client.close();
    throw error;
  }
}
