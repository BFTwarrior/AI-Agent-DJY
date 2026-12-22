import { unixLock } from "./unix.js";
import { owner } from "./identity.js";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile, unlink } from "node:fs/promises";
import path from "node:path";
import { createServer } from "node:net";
import { once } from "node:events";
import { CdpConnection } from "./cdp.js";
import { resolveBrowserExecutable } from "./config.js";
import { sleep } from "./humanize.js";

// macOS lacks abstract sockets. Use the same recoverable lock on both Unix platforms.
export async function exclusive(config, operation) {
  // Keep the cross-version mutex for shared browser profiles.
  const name = "marketx-browser-" + config.browser + "-" + config.slot;
  let lock;
  try {
    if (process.platform !== "win32") lock = unixLock(name);
    else {
      lock = createServer(socket => socket.destroy());
      lock.listen("\\\\.\\pipe\\" + name);
      await once(lock, "listening");
    }
  } catch {
    throw Error("slot_busy");
  }
  try { return await operation(); } finally { lock.close(); }
}

async function readState(config) {
  try { return JSON.parse(await readFile(config.stateFile, "utf8")); }
  catch (error) {
    if (error.code !== "ENOENT") throw error;
    return null;
  }
}

export async function saveState(config, state) {
  const temp = config.stateFile + ".tmp";
  await writeFile(temp, JSON.stringify(state), { mode: 0o600 });
  await rename(temp, config.stateFile);
}

function alive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code !== "ESRCH"; }
}

function activeFile(config) {
  return path.join(config.profileDir, "DevToolsActivePort");
}

async function address(config) {
  const [port, route] = (await readFile(activeFile(config), "utf8")).trim().split(/\r?\n/);
  if (!/^\d{1,5}$/.test(port) || !/^\/devtools\/browser\/[a-f0-9-]+$/i.test(route)) throw Error("invalid_debug_address");
  return "ws://127.0.0.1:" + port + route;
}

// The endpoint came from the freshly launched isolated profile. If setup
// fails after Edge hands off, the original child PID may already be gone.
export async function finishLaunch(connection, config, state) {
  try {
    const { product } = await connection.send("Browser.getVersion");
    const expected = config.browser === "chrome" ? "Chrome/" : "Edg/";
    if (!product.startsWith(expected)) throw Error("unexpected_browser");
    if (config.browser === "edge") {
      const processes = await connection.send("SystemInfo.getProcessInfo");
      const pid = processes.processInfo.find(item => item.type === "browser")?.id;
      if (!Number.isSafeInteger(pid) || pid <= 0 || !alive(pid)) throw Error("browser_pid_unavailable");
      state.pid = pid;
    }
    state.product = product;
    await saveState(config, state);
    return state;
  } catch (error) {
    await connection.send("Browser.close").catch(() => {});
    throw error;
  }
}

async function launch(config) {
  const executable = resolveBrowserExecutable(config.browser);
  await mkdir(config.profileDir, { recursive: true });
  await unlink(activeFile(config)).catch(error => { if (error.code !== "ENOENT") throw error; });
  const child = spawn(executable, [
    "--user-data-dir=" + config.profileDir, "--remote-debugging-address=127.0.0.1",
    "--remote-debugging-port=" + config.port, "--no-first-run", "--no-default-browser-check",
    "--disable-extensions", "--disable-sync", "--window-size=1366,900",
    config.browser === "edge" ? "--inprivate" : "--incognito", "about:blank",
  ], { stdio: "ignore", detached: true });
  await once(child, "spawn");
  child.unref();
  const state = { owner, sessionId: randomUUID(), pid: child.pid, pointers: {} };
  try {
    for (let i = 0; i < 150; i++) {
      // Edge may hand off its dedicated profile to another browser process.
      // Wait for the profile-specific endpoint instead of abandoning a live slot.
      if (child.exitCode !== null && config.browser !== "edge") throw Error("browser_exited");
      const ws = await address(config).catch(() => null);
      if (ws) {
        state.ws = ws;
        const connection = await CdpConnection.open(ws);
        try { return await finishLaunch(connection,config,state); }
        finally { connection.close(); }
      }
      await sleep(100);
    }
    throw Error("debug_port_unavailable");
  } catch (error) {
    if (child.exitCode === null) child.kill();
    throw error;
  }
}

export async function useSession(config, name, args, operation) {
  return exclusive(config, async () => {
    let state = await readState(config);
    const running = Boolean(state && alive(state.pid));
    if (name === "browser_status") return { running, browser: config.browser, slot: config.slot };
    if (name === "browser_start") {
      if (running) throw Error("slot_in_use");
      state = await launch(config);
    } else {
      if (!running) throw Error("session_not_running");
      // Require the original conversation owner as well as the slot session ID.
      if (state.owner !== owner) throw Error("slot_owned_by_other");
      if (state.sessionId !== args.sessionId) throw Error("wrong_session");
    }
    if (await address(config) !== state.ws) throw Error("session_changed");
    const connection = await CdpConnection.open(state.ws);
    try {
      if (name === "browser_stop") {
        await connection.send("Browser.close").catch(error => {
          if (error.message !== "cdp_closed") throw error;
        });
        for (let i = 0; i < 100 && alive(state.pid); i++) await sleep(50);
        if (alive(state.pid)) throw Error("close_unconfirmed");
        await unlink(config.stateFile);
        return { stopped: true };
      }
      return await operation(connection, state);
    } catch (error) {
      if (name === "browser_start") {
        await connection.send("Browser.close").catch(() => {});
      }
      throw error;
    } finally { connection.close(); }
  });
}
