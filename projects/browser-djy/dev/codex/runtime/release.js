// Load the same capability module as the MCP transport, without launching an MCP server.
import {readFileSync,existsSync} from "node:fs";
import {withLeases,embeddedDirectory} from "./leases.js";
import {logEvent} from "../../../src/log.js";
const {session,event} = JSON.parse(readFileSync(0,"utf8"));
const external = !!process.env.DJY_CAPABILITY;
const [tabs,embedded] = await Promise.allSettled([
  external ? import("../../../src/link.js").then(m=>m.linkedCommand("browser_link_release_all",{testLauncher:process.env.DJY_TEST_LAUNCHER})) : null,
  existsSync(embeddedDirectory()) ? withLeases({sessionId:session,stopHook:true}, l=>l.releaseAll()) : 0
]);
const failed = tabs.status==="rejected" || embedded.status==="rejected" || !!tabs.value?.failed;
await logEvent("codex_release",{trigger:event,failed,externalConfirmed:!!tabs.value?.launchers && !failed,
  released:tabs.value?.released ?? 0,embeddedReleased:embedded.value ?? 0});
if (failed) process.exitCode=1;
