import { spawn } from "node:child_process";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { logEvent } from "../../../src/log.js";
import { withLeases, embeddedDirectory } from "./leases.js";

const root = fileURLToPath(new URL("../../../", import.meta.url));

export async function releaseEmbedded(sessionId, stateDirs) {
  return Promise.allSettled([...new Set(stateDirs)].map(async stateDir => {
    if (!await stat(stateDir).catch(error => {
      if (error.code !== "ENOENT") throw error;
      return null;
    })) return 0;
    return withLeases({ sessionId, stateDir, stopHook: true }, leases => leases.releaseAll());
  }));
}

async function releaseExternal(sessionId) {
  if (process.platform !== "win32") {
    const { setIdentity } = await import("../../../src/unix-identity.js");
    setIdentity(sessionId);
    return import("../../../src/link.js").then(m => m.linkedCommand("browser_link_release_all", {}))
      .then(result => {
        if (result.failed) throw Error("link_release_failed");
        return result;
      });
  }
  return new Promise((resolve, reject) => {
    const child = spawn(join(root, "python", "python.exe"),
      ["-B", "-X", "utf8", join(root, "djy.py"), "release_all"],
      { env: { ...process.env, DJY_SESSION_ID: sessionId }, stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    const timer = setTimeout(() => child.kill(), 12000);
    let output = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", chunk => { output += chunk; });
    child.once("error", error => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", code => {
      clearTimeout(timer);
      try {
        if (code !== 0) throw Error("link_release_failed");
        const reply = JSON.parse(output);
        if (reply.isError || !reply.structuredContent || reply.structuredContent.failed) throw Error("link_release_failed");
        resolve(reply.structuredContent);
      } catch (error) { reject(error); }
    });
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  // ZCode injects this per-session value into its Stop process hook.
  const sessionId = process.env.CLAUDE_SESSION_ID?.trim() || process.env.ZCODE_SESSION_ID?.trim() || process.env.DJY_SESSION_ID?.trim();
  await logEvent("stop_start", { identified: !!sessionId });
  if (sessionId) {
    const embedded = releaseEmbedded(sessionId, [
      embeddedDirectory(),
      join(root, "dev", "zcode", ".state"),
      join(homedir(), ".zcode", "skills", "djy", ".state"),
    ]);
    let externalConfirmed = false;
    const external = releaseExternal(sessionId).then(async ({launchers, released}) => {
      externalConfirmed = launchers > 0;
      await logEvent("stop_external", { launchers, released, confirmed: launchers > 0 });
      if (!launchers) console.error("Browser-DJY found no connected external browser bridge.");
    }).catch(async () => {
      await logEvent("stop_external", { confirmed: false, failed: true });
      console.error("Browser-DJY could not confirm release of all external browser leases.");
      process.exitCode = 1;
    });
    const results = await embedded;
    if (results.some(result => result.status === "rejected")) {
      console.error("Browser-DJY could not clear an embedded browser lease.");
      process.exitCode = 1;
    }
    await external;
    await logEvent("stop_done", {
      embeddedReleased: results.reduce((n, item) => n + (item.value || 0), 0),
      externalConfirmed, failed: !!process.exitCode
    });
  } else {
    await logEvent("stop_error", { error: "missing_session" });
    console.error("Browser-DJY did not receive a ZCode session ID.");
    process.exitCode = 1;
  }
}
