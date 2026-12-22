import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { secret, setIdentity } from "./unix-identity.js";
const [mode, ...args] = process.argv.slice(2);
let session = process.env.DJY_SESSION_ID || process.env.CODEX_THREAD_ID ||
  process.env.CLAUDE_SESSION_ID || process.env.ZCODE_SESSION_ID;
let event;
if (mode === "stop") {
  const payload = JSON.parse(readFileSync(0, "utf8"));
  event = payload.hook_event_name;
  if (!["Stop","Interrupt","SessionEnd"].includes(event)) process.exit(0);
  session = payload.session_id;
}
if (args.length) {
  if (args.length !== 2 || args[0] !== "--session-file" || !args[1] || mode === "stop")
    throw Error("expected --session-file PATH");
  session = secret(resolve(args[1]));
}
if (typeof session !== "string" || !session.trim()) {
  if (mode !== "mcp") {
    if (mode === "cli") console.log(JSON.stringify({ok:false,error:"missing_session"}));
    console.error("Set DJY_SESSION_ID per conversation or pass --session-file PATH");
    process.exit(1);
  }
  session = randomUUID();
}
session = session.trim();
setIdentity(session);
if (mode === "cli") await import("./cli.js");
else if (mode === "mcp") {
  await import("./mcp-server.js");
  // A dedicated MCP process ends with its conversation. Wait for in-flight work on EOF.
  const {linkedCommand} = await import("./link.js");
  let closing;
  const release = () => closing ??= linkedCommand("browser_link_release_all", {})
    .then(result => { if (result.failed) process.exitCode = 1; })
    .catch(() => { process.exitCode = 1; });
  process.once("beforeExit",release);
  for (const signal of ["SIGINT","SIGTERM"]) process.once(signal, async () => {
    await release();
    process.exit(process.exitCode || 0);
  });
}
else if (mode === "stop") {
  const { linkedCommand } = await import("./link.js");
  const { withLeases } = await import("../dev/codex/runtime/leases.js");
  const results = await Promise.allSettled([
    linkedCommand("browser_link_release_all", {}),
    withLeases({ sessionId: session, stopHook: true }, leases => leases.releaseAll())
  ]);
  const {logEvent} = await import("./log.js");
  const failed = results.some(r => r.status === "rejected" || r.value?.failed);
  await logEvent("stop_done",{trigger:event,failed,externalConfirmed:!!results[0].value?.launchers && !failed});
  if (failed) process.exitCode = 1;
} else throw Error("unknown mode");
