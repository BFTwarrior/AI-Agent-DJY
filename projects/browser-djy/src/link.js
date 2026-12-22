import { socketRoot } from "./unix.js";
import { allowed } from "./policy.js";
import { capability } from "./identity.js";
import { readdir } from "node:fs/promises";
import { spawn } from "node:child_process";
import { resolveBrowserExecutable } from "./config.js";
import { setTimeout as delay } from "node:timers/promises";
import { connect } from "node:net";
import { actionSchema, sequenceFields, sequenceValid } from "./validation.js";
import { z } from "zod/v4";
import { logEvent } from "./log.js";

const root = process.platform !== "win32" ? socketRoot() : "\\\\.\\pipe\\";
// Keep the protocol-10 pipe prefix aligned with NativeHost.cs and src/unix-host.js.
const prefix = "DJY.v10.";
const linked = { connectionId: z.uuid() };
const ownedTargets = new Map();
const connectionTargets = new Map();
const acquireFlights = new Map();
const destination = z.strictObject({
    browser: z.enum(["chrome", "edge"]), url: z.url().refine(allowed),
    launcherId: z.uuid().optional(),
});
export const linkSchemas = {
  browser_link_open: destination.extend({ temporary: z.boolean().optional() }),
  browser_link_recover: destination,
  browser_link_close: z.strictObject(linked),
  browser_link_cleanup: destination.pick({ browser:true, launcherId:true }).extend({ dryRun:z.boolean().optional() }),
  browser_link_acquire: destination.extend({ existingOnly: z.boolean().optional(), tabId: z.int().nonnegative().optional() })
    .refine(args => args.tabId === undefined || args.existingOnly === true),
  browser_link_resolve: z.strictObject({
    browser: z.enum(["chrome", "edge"]),
    launcherId: z.uuid().optional(),
    site: z.string().trim().regex(/^[a-z0-9.-]{1,253}$/i).optional(),
    title: z.string().trim().min(1).max(160).optional(),
    active: z.literal(true).optional(),
  }).refine(args => !!(args.site || args.title || args.active)),
  browser_link_release_all: z.strictObject({ browser: z.enum(["chrome", "edge"]).optional() }),
  browser_link_list: z.strictObject({}),
  browser_link_capture: z.strictObject({ ...linked, hidePointer: z.boolean().optional() }),
  browser_link_sequence: z.strictObject({ ...linked, ...sequenceFields }).refine(sequenceValid),
  browser_link_action: z.strictObject({ ...linked, input: actionSchema,
    modifier: z.enum(["none", "ctrl", "shift"]).optional(),
    allowWheel: z.boolean().optional() }),
  browser_link_release: z.strictObject(linked),
  browser_link_disconnect: z.strictObject(linked),
};


function request(connectionId, job) {
  return new Promise((resolve, reject) => {
    const socket = connect(root + prefix + connectionId);
    const fail = message => {
      socket.destroy();
      reject(Error(message));
    };
    socket.setTimeout(job.list ? 2000 : job.manage === "releaseAll" ? 6000 : 45000, () => fail("link_timeout"));
    socket.on("error", () => fail("link_closed"));
    socket.on("connect", () => socket.write(JSON.stringify({ ...job, capability }) + "\n"));
    let raw = "";
    socket.setEncoding("utf8");
    socket.on("data", chunk => {
      raw += chunk;
      if (raw.length > 64000000) return fail("response_too_large");
      if (!raw.endsWith("\n")) return;
      socket.destroy();
      try {
        const response = JSON.parse(raw);
        const result = job.list || response.error ? response : response.result;
        if (result.error) reject(Error(result.error));
        else resolve(result);
      } catch { reject(Error("invalid_reply")); }
    });
    socket.on("end", () => fail("link_closed"));
  });
}

async function discover(filter = {}) {
  const names = await readdir(root);
  const ids = names.filter(n => n.startsWith(prefix)).map(n => n.slice(prefix.length))
    .filter(id => z.uuid().safeParse(id).success);
  const results = await Promise.allSettled(ids.map(id => request(id, { list: true, ...filter })));
  return results.flatMap(item => item.status === "fulfilled" ? [item.value] : []);
}

function targetKey({ browser, url, launcherId }) {
  return [browser, new URL(url).href, launcherId].join("\u0000");
}

function rememberOwned(result, target) {
  if (result?.connectionId) {
    const key = targetKey(target);
    for (const [id, previous] of connectionTargets) {
      if (previous === key && id !== result.connectionId) connectionTargets.delete(id);
    }
    ownedTargets.set(key, { ...target, url: new URL(target.url).href, key, connectionId: result.connectionId });
    connectionTargets.set(result.connectionId, key);
  }
  return result;
}

function forgetOwned(connectionId) {
  const key = connectionTargets.get(connectionId);
  if (!key) return;
  connectionTargets.delete(connectionId);
  if (ownedTargets.get(key)?.connectionId === connectionId) ownedTargets.delete(key);
}

function knownTargetForConnection(connectionId) {
  const key = connectionTargets.get(connectionId);
  return key ? ownedTargets.get(key) : undefined;
}

function forgetAllOwned(browser) {
  for (const [id, key] of connectionTargets) {
    if (!browser || ownedTargets.get(key)?.browser === browser) connectionTargets.delete(id);
  }
  for (const [key, target] of ownedTargets) {
    if (!browser || target.browser === browser) ownedTargets.delete(key);
  }
}

async function lifecycle(event, { browser, url, error } = {}) {
  const fields = {};
  if (browser) fields.browser = browser;
  if (url) {
    try { fields.origin = new URL(url).origin; }
    catch { fields.origin = "[invalid-url]"; }
  }
  if (error) fields.reason = /^[a-zA-Z0-9_]+$/.test(error.message) ? error.message : "operation_failed";
  await logEvent("link_" + event, fields);
}

async function recoverOwned(target, launcher) {
  const url = new URL(target.url).href;
  const scoped = { ...target, url, launcherId: launcher };
  await lifecycle("reconnect_start", scoped);
  try {
    const recovered = await request(launcher, { manage: "recover", url });
    if (recovered.browser !== target.browser || recovered.ready !== true ||
        !z.uuid().safeParse(recovered.connectionId).success) throw Error("link_recovery_unverified");
    const current = (await discover({ matchUrl: url, launcherId: launcher }))
      .filter(tab => tab.connectionId === recovered.connectionId && tab.browser === target.browser &&
        tab.launcherId === launcher && tab.ownership === "mine" && tab.ready);
    if (current.length !== 1) throw Error("link_recovery_unverified");
    const result = await request(recovered.connectionId, {
      acquire: true, recover: true, matchUrl: url, launcherId: launcher,
    });
    if (result.connectionId !== recovered.connectionId || result.browser !== target.browser || result.reused !== true)
      throw Error("link_recovery_unverified");
    rememberOwned(result, scoped);
    await lifecycle("reconnect_ok", scoped);
    return result;
  } catch (error) {
    await lifecycle("reconnect_error", { ...scoped, error });
    throw error;
  }
}

async function reconnectKnown(target, launcher) {
  try { return await recoverOwned({ ...target, launcherId: launcher }, launcher); }
  catch (error) {
    if (["no_owned_tab", "not_owner"].includes(error.message)) throw Error("link_reconnect_unconfirmed");
    throw error;
  }
}

async function acquireTab(args) {
  const canonical = new URL(args.url).href;
  const key = [args.browser, canonical, args.launcherId ?? "", args.temporary === true, args.existingOnly === true, args.tabId ?? ""].join("\u0000");
  if (acquireFlights.has(key)) {
    const existing = acquireFlights.get(key);
    await lifecycle("acquire_join", { browser: args.browser, url: canonical });
    return existing;
  }
  const flight = (async () => {
    await lifecycle("acquire_start", { browser: args.browser, url: canonical });
    try {
      const result = await openTab({ ...args, url: canonical }, true);
      await lifecycle(result.reused ? "reuse" : "created", { browser: args.browser, url: canonical });
      await lifecycle("acquire_ok", { browser: args.browser, url: canonical });
      return result;
    } catch (error) {
      await lifecycle("acquire_error", { browser: args.browser, url: canonical, error });
      throw error;
    }
  })();
  acquireFlights.set(key, flight);
  try { return await flight; }
  finally { if (acquireFlights.get(key) === flight) acquireFlights.delete(key); }
}

async function openTab({ browser, url, launcherId, temporary, existingOnly, tabId }, acquire = false, attempt = 0) {
  const find = async () => (await discover()).filter(t => t.host === "launcher" &&
    t.browser === browser && (!launcherId || t.connectionId === launcherId));
  let matches = await find();
  // A short native-pipe discovery race does not justify launching another browser.
  if (!matches.length) {
    await delay(180);
    matches = await find();
  }
  if (!matches.length && !launcherId && !existingOnly) {
    const child = spawn(resolveBrowserExecutable(browser), [], { detached: true, stdio: "ignore" });
    await new Promise((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", reject);
    });
    child.unref();
    for (let n = 0; n < 30 && !matches.length; n++) {
      await delay(400);
      matches = await find();
    }
  }
  if (!matches.length) throw Error("extension_offline");
  if (matches.length > 1) throw Error("choose_launcher_id");
  const launcher = matches[0].connectionId;
  if (acquire && tabId === undefined) {
    // Match the complete URL within the selected browser profile.
    const exactUrl = new URL(url).href;
    const target = { matchUrl: exactUrl, launcherId: launcher };
    const candidates = await discover(target);
    if (existingOnly && candidates.length > 1) throw Error("multiple_matching_tabs");
    const mine = candidates.filter(tab => tab.ownership === "mine");
    if (mine.length > 1) throw Error("multiple_owned_tabs");
    if (!mine.length && candidates.filter(t=>t.ownership==="free").length>1) throw Error("multiple_matching_tabs");
    const remembered = ownedTargets.get(targetKey({ browser, url: exactUrl, launcherId: launcher }));
    if (remembered && !mine.length) return reconnectKnown(remembered, launcher);
    const mineTab = mine[0];
    let tab = mineTab ?? candidates.find(item => item.ownership === "free" && item.ready);
    if (!tab && candidates.some(item => item.ownership === "free")) {
      // Browser Use waits for its persistent daemon to reattach before opening a page.
      // Do the same here. A slow extension handshake is not evidence that the URL is absent.
      for (let n = 0; n < 20; n++) {
        await delay(300);
        const refreshed = (await discover(target)).find(item => item.ownership === "free" && item.ready);
        if (refreshed) { tab = refreshed; break; }
      }
      if (!tab) throw Error("link_busy");
    }
    if (tab) {
      try {
        const result = await request(tab.connectionId, { ...target, acquire: true });
        return rememberOwned(result, { browser, url: exactUrl, launcherId: launcher });
      } catch (error) {
        if (mineTab && ["link_closed", "link_timeout", "link_busy"].includes(error.message))
          return reconnectKnown({ browser, url: exactUrl, launcherId: launcher }, launcher);
        if (mineTab || error.message !== "tab_owned_by_other") throw error;
      }
    }
    if (remembered) return reconnectKnown(remembered, launcher);
  }
  try {
    const job = existingOnly ? { manage: "acquireExisting", url, tabId } : { open: url, exact: acquire, temporary };
    const result = await request(launcher, job);
    return rememberOwned(result, { browser, url: new URL(url).href, launcherId: launcher });
  } catch (error) {
    // Retry only a proven pre-creation conflict. An ambiguous timeout must not spawn duplicates.
    if (!acquire || attempt >= 2 || !["target_pending", "link_busy"].includes(error.message)) throw error;
    await delay(250 * (attempt + 1));
    return openTab({ browser, url, launcherId: launcher, temporary, existingOnly, tabId }, true, attempt + 1);
  }
}

export async function linkedCommand(name, args) {
  // Route lifecycle commands via the launcher. Closing a tab tears down its own pipe.
  if (name === "browser_link_close") {
    const tab = (await discover()).find(t => t.connectionId === args.connectionId && t.host !== "launcher");
    if (!tab || tab.ownership !== "mine") throw Error("not_owner");
    await lifecycle("close_start", { browser: tab.browser });
    const result = await request(tab.launcherId, { manage: "close", target: args.connectionId });
    forgetOwned(args.connectionId);
    await lifecycle("close_ok", { browser: tab.browser });
    return result;
  }
  if (name === "browser_link_cleanup" || name === "browser_link_recover") {
    const launchers = (await discover()).filter(t => t.host === "launcher" && t.browser === args.browser &&
      (!args.launcherId || t.connectionId === args.launcherId));
    if (!launchers.length) throw Error("extension_offline");
    if (launchers.length !== 1) throw Error("choose_launcher_id");
    const id = launchers[0].connectionId;
    if (name === "browser_link_cleanup") {
      const result = await request(id,{manage:"cleanup",dryRun:args.dryRun !== false});
      if (!result.dryRun) {
        for (const entry of result.candidates ?? []) {
          if (!entry.skipped && entry.connectionId) forgetOwned(entry.connectionId);
        }
      }
      await logEvent("link_cleanup_result",{browser:args.browser, dryRun:result.dryRun,
        candidates:result.candidates?.length,closed:result.closed,failed:result.failed??0});
      return result;
    }
    const url = new URL(args.url).href;
    await lifecycle("recover_start", { browser: args.browser, url });
    try {
      const result = await recoverOwned({ browser: args.browser, url, launcherId: id }, id);
      await lifecycle("recover_ok", { browser: args.browser, url });
      return result;
    } catch (error) {
      await lifecycle("recover_error", { browser: args.browser, url, error });
      throw error;
    }
  }
  if (name === "browser_link_release_all") {
    await logEvent("link_release_all_start", args.browser ? { browser: args.browser } : {});
    const launchers = (await discover()).filter(t => t.host === "launcher" && (!args.testLauncher || t.connectionId === args.testLauncher) && (!args.browser || t.browser === args.browser));
    const results = await Promise.allSettled(launchers.map(async item => {
      for (let attempt = 0; ; attempt++) {
        try { return await request(item.connectionId, { manage: "releaseAll" }); }
        catch (error) {
          if (error.message !== "link_busy" || attempt >= 4) throw error;
          await delay(300);
        }
      }
    }));
    let released = 0;
    let failed = 0;
    for (const item of results) {
      if (item.status === "rejected") failed++;
      else {
        released += item.value.released || 0;
        failed += item.value.failed || 0;
      }
    }
    if (!failed) forgetAllOwned(args.browser);
    await logEvent("link_release_all_result", {
      ...(args.browser ? { browser: args.browser } : {}), released, failed, launchers: launchers.length,
    });
    return { released, failed, launchers: launchers.length };
  }
  if (name === "browser_link_resolve") {
    const launchers = (await discover()).filter(tab => tab.host === "launcher" && tab.browser === args.browser &&
      (!args.launcherId || tab.connectionId === args.launcherId));
    if (!launchers.length) throw Error("extension_offline");
    if (launchers.length > 1) throw Error("choose_launcher_id");
    const [launcher] = launchers;
    const { site, title, active } = args;
    const result = await request(launcher.connectionId, { manage: "resolve", site, title, active });
    if (!["resolved", "no_match", "ambiguous"].includes(result.status) ||
        (result.status === "resolved" && (!allowed(result.url) || !Number.isSafeInteger(result.tabId))))
      throw Error("invalid_target_resolution");
    return { ...result, browser: launcher.browser, launcherId: launcher.connectionId };
  }
  if (name === "browser_link_acquire") return acquireTab(args);
  if (name === "browser_link_open") return acquireTab(args);
  if (name === "browser_link_list") {
    const entries = await discover();
    return {
      tabs: entries.filter(t => t.host !== "launcher"),
      launchers: entries.filter(t => t.host === "launcher").map(t => ({
        browser: t.browser, launcherId: t.connectionId, ready: t.ready, bridgeVersion: t.bridgeVersion ?? null,
      })),
    };
  }
  const { connectionId, input, modifier, allowWheel } = args;
  if (input?.action === "wheel" && (!allowWheel || Math.abs(input.delta) > 120))
    throw Error("wheel_requires_opt_in_max_120");
  const transition = name === "browser_link_release" ? "release" :
    name === "browser_link_disconnect" ? "disconnect" : null;
  const known = transition ? knownTargetForConnection(connectionId) : undefined;
  if (transition) await lifecycle(transition + "_start", known);
  let result;
  try {
    result = await request(connectionId, {
    release: name === "browser_link_release",
    capture: name === "browser_link_capture", disconnect: name === "browser_link_disconnect",
    input, modifier, allowWheel, hidePointer: args.hidePointer, steps:args.steps, captureAfter:args.captureAfter,
    });
  } catch (error) {
    if (["tab_frozen","thaw_failed","thaw_timeout","tab_discarded"].includes(error.message))
      await logEvent("link_wake_error",{connectionId,reason:error.message});
    if (transition) await lifecycle(transition + "_error", { ...known, error });
    throw error;
  }
  if (result?.thawed) await logEvent("link_thawed",{connectionId});
  if (["tab_frozen","thaw_failed","thaw_timeout","tab_discarded"].includes(result?.reason))
    await logEvent("link_wake_error",{connectionId,reason:result.reason});
  if (args.steps && result?.error) throw Error(result.error);
  if (args.steps && !["complete","stopped"].includes(result?.status)) throw Error("sequence_unsupported");
  if (transition) {
    forgetOwned(connectionId);
    await lifecycle(transition + "_ok", known);
  }
  return result;
}
