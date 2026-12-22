import { sequence } from "../../../src/sequence.js";
import { embeddedPlan } from "../../../src/validation.js";
import { logEvent } from "../../../src/log.js";
import { embeddedDirectory, hostName, withLeases } from "./leases.js";
import { allowed } from "./policy.js";

// A tab id identifies the target, never the caller. Only the host supplies session identity.
export async function dispatch(request, env, driver) {
  const started = Date.now();
  const stateDir = embeddedDirectory();
  const info = { host: hostName, command: request.command, action: request.input?.action,
    connectionId: request.connectionId, ignoredDirectory: !!env?.stateDir && env.stateDir !== stateDir };
  await logEvent("iab_start", info);
  try {
    // Callers cannot change the lease namespace between acquire and input.
    const result = await execute(request, { ...env, stateDir }, driver);
    await logEvent("iab_ok", { ...info, connectionId: result.connectionId ?? info.connectionId,
      reused: result.reused, released: result.released, pointerCleanupFailed: result.pointerCleanupFailed,
      elapsedMs: Date.now() - started });
    return result;
  } catch (error) {
    const code = /^[a-z_]{2,64}$/.test(error?.message) ? error.message : "host_error";
    await logEvent("iab_error", { ...info, error: code, elapsedMs: Date.now() - started });
    throw error;
  }
}


function resolveTarget(tabs, { site, title, active }, mine) {
  const normalize = value => String(value ?? "").trim().toLowerCase();
  const hostname = normalize(site).replace(/\.$/, "");
  const words = normalize(title);
  const candidates = tabs.filter(tab => {
    if (!allowed(tab.url) || tab.pendingUrl || (active && !tab.active)) return false;
    const host = normalize(new URL(tab.url).hostname);
    return (!hostname || host === hostname || host.endsWith("." + hostname)) &&
      (!words || normalize(tab.title).includes(words));
  });
  const owned = candidates.filter(tab => mine(tab.id));
  const matches = owned.length ? owned : candidates;
  if (!matches.length) return { status: "no_match" };
  if (matches.length !== 1) return {
    status: "ambiguous",
    choices: matches.slice(0, 10).map(tab => ({
      title: String(tab.title ?? "").slice(0, 160),
      page: new URL(tab.url).origin + new URL(tab.url).pathname,
    })),
  };
  const [tab] = matches;
  return { status: "resolved", url: tab.url, tabId: tab.id };
}

async function execute(request, env, driver) {
  const browser = env?.browser;
  if (!browser?.tabs || (request.browser && request.browser !== "iab")) throw Error("browser_not_set");
  const command = request.command.replace(/^browser_/, "");
  const { connectionId, url } = request;
  if (request.hidePointer !== undefined && (!["link_capture","link_sequence"].includes(command) || typeof request.hidePointer !== "boolean")) throw Error("invalid_hidePointer");
  if (request.temporary !== undefined && (command !== "link_open" || typeof request.temporary !== "boolean"))
    throw Error("invalid_temporary");
  if (request.dryRun !== undefined && (command !== "link_cleanup" || typeof request.dryRun !== "boolean"))
    throw Error("invalid_dryRun");
  return withLeases(env, async leases => {
    if (command === "link_release_all") {
      let pointerCleanupFailed = 0;
      if (driver.clearPointer) {
        const tabs = await browser.tabs.list().catch(() => {
          pointerCleanupFailed++;
          return [];
        });
        const cleanup = await Promise.allSettled(tabs.filter(tab => leases.status(tab.id) === "mine")
          .map(async tab => driver.clearPointer(await browser.tabs.get(tab.id))));
        pointerCleanupFailed += cleanup.filter(result => result.status === "rejected").length;
      }
      return { released: await leases.releaseAll(), pointerCleanupFailed };
    }
    let tabs = await browser.tabs.list();
    const info = t => ({ connectionId: t.id, browser: "iab", host: new URL(t.url).hostname,
      url: t.url, ready: true, ownership: leases.status(t.id) });
    if (command === "link_resolve") {
      if (!request.site && !request.title && request.active !== true) throw Error("target_hint_required");
      return resolveTarget(tabs.filter(tab => leases.status(tab.id) !== "occupied"),
        request, id => leases.status(id) === "mine");
    }
    if (command === "link_list") {
      return { tabs: tabs.filter(t => allowed(t.url) && leases.status(t.id) !== "occupied").map(info),
        launchers: [{ browser: "iab", launcherId: "iab", ready: true }] };
    }
    // The shared lease lock serializes selection, URL recheck and close across kernels.
    async function closeOwned(t) {
      if (!t || !allowed(t.url) || t.pinned || !leases.created(t.id,t.url)) throw Error("protected_tab");
      const handle = await browser.tabs.get(t.id);
      if (typeof handle.close !== "function") throw Error("close_unavailable");
      if (await handle.url() !== t.url || !leases.created(t.id,t.url)) throw Error("navigation_changed");
      await handle.close();
      await leases.release(t.id);
      return {closed:true};
    }
    if (command === "link_close") return closeOwned(tabs.find(t => t.id === connectionId));
    if (command === "link_cleanup") {
      const owned = tabs.filter(t => allowed(t.url) && leases.status(t.id) === "mine");
      const keep = new Map(owned.filter(t => t.pinned || !leases.created(t.id,t.url)).map(t=>[t.url,t]));
      const result = {dryRun:request.dryRun !== false, candidates:[],closed:0};
      for (const t of owned) {
        const item = leases.created(t.id,t.url);
        if (!item || t.pinned) continue;
        if (!item.temporary && !keep.has(t.url)) { keep.set(t.url,t); continue; }
        const entry = {connectionId:t.id,reason:item.temporary ? "temporary" : "duplicate"};
        result.candidates.push(entry);
        if (result.dryRun) continue;
        try {
          if (!item.temporary) {
            const survivor = await browser.tabs.get(keep.get(t.url).id);
            if (await survivor.url() !== t.url) throw Error("keeper_changed");
          }
          await closeOwned(t);
          result.closed++;
        } catch { entry.skipped = true; }
      }
      return result;
    }
    if (command === "link_recover") {
      if (!allowed(url)) throw Error("unsupported_url");
      const candidates = tabs.filter(t => t.url === new URL(url).href && leases.status(t.id) === "mine" && leases.sameOrigin(t.id,t.url));
      if (candidates.length > 1) throw Error("multiple_owned_tabs");
      const [t] = candidates;
      if (!t) throw Error("no_owned_tab");
      const tab = await browser.tabs.get(t.id);
      if (await tab.url() !== t.url) throw Error("navigation_changed");
      await leases.claim(t.id,t.url);
      await driver.prepare(tab);
      return {...info(t),reused:true};
    }
    if (command === "link_open" || command === "link_acquire") {
      if (!allowed(url)) throw Error("unsupported_url");
      const target = new URL(url).href;
      // Some hosts publish a new tab before they publish its URL.
      if (command === "link_acquire") {
        for (const ms of [150, 350]) {
          if (tabs.some(t => t.url === target && leases.status(t.id) !== "occupied")) break;
          await new Promise(resolve => setTimeout(resolve, ms));
          tabs = await browser.tabs.list();
        }
        if (tabs.some(t => t.pendingUrl === target && leases.status(t.id) !== "occupied"))
          throw Error("target_pending");
      }
      if (request.tabId != null && request.existingOnly !== true) throw Error("invalid_tab_id");
      const same = tabs.filter(t => t.url === target && (request.tabId == null || request.tabId === t.id));
      if (command === "link_acquire" && same.filter(t => leases.status(t.id) === "mine").length > 1)
        throw Error("multiple_owned_tabs");
      const match = command === "link_acquire" && (same.find(t => leases.status(t.id) === "mine")
        ?? same.find(t => leases.status(t.id) === "free"));
      if (request.existingOnly && same.filter(t => leases.status(t.id) !== "occupied").length > 1)
        throw Error("multiple_matching_tabs");
      if (request.existingOnly && !match) throw Error("no_matching_tab");
      if (!match && tabs.some(t => leases.pending(t.id, target)))
        throw Error("check_previous_open");
      if (!match && tabs.length >= 10) throw Error("too_many_tabs");
      const tab = match ? await browser.tabs.get(match.id) : await browser.tabs.new();
      if (!match) {
        await leases.claim(tab.id, target, true, request.temporary === true);
        await tab.goto(target);
        await tab.playwright.waitForLoadState({ state: "domcontentloaded" });
      }
      const actual = await tab.url();
      if (!allowed(actual) || new URL(actual).origin !== new URL(target).origin) throw Error("navigation_changed");
      await leases.claim(tab.id, actual, false, false, !match);
      await driver.prepare(tab);
      return { ...info({ id: tab.id, url: actual }), reused: !!match };
    }
    if (connectionId == null) throw Error("connectionId_required");
    leases.require(connectionId);
    if (command === "link_release" || command === "link_disconnect") {
      if (driver.clearPointer && tabs.some(t => t.id === connectionId)) {
        try { await driver.clearPointer(await browser.tabs.get(connectionId)); } catch {}
      }
      await leases.release(connectionId);
      return { [command === "link_release" ? "released" : "disconnected"]: true, keptTab: connectionId };
    }
    if (!tabs.some(t => t.id === connectionId)) throw Error("link_closed");
    const tab = await browser.tabs.get(connectionId);
    const target = await tab.url();
    const check = async () => {
      if (!allowed(target) || !leases.sameOrigin(connectionId, target) || await tab.url() !== target) throw Error("navigation_changed");
    };
    await check();
    await leases.claim(connectionId, target);
    if (command === "link_sequence") {
      const {steps,allowWheel,captureAfter,hidePointer} = request;
      const parsed = embeddedPlan.safeParse({steps,allowWheel,captureAfter,hidePointer});
      if (!parsed.success) throw Error("invalid_sequence");
      // Some embedded hosts expose only a limited read-only evaluate surface.
      const stamp = async () => {
        try {
          const value = await tab.playwright.evaluate(() => performance.timeOrigin);
          return Number.isFinite(value) ? value : null;
        } catch { return null; }
      };
      const documentStart = await stamp();
      const guard = async () => {
        await check();
        if (documentStart !== null && await stamp() !== documentStart) throw Error("navigation_changed");
      };
      return sequence(parsed.data, guard,
        input => driver.action(tab,input,{browser}), () => driver.capture(tab,hidePointer));
    }
    if (command === "link_capture") {
      const shot = await driver.capture(tab, request.hidePointer);
      await check();
      return { ...shot, url: target };
    }
    if (command !== "link_action" || !request.input) throw Error("invalid_arguments");
    const { input } = request;
    if (input.action === "wheel" && request.allowWheel !== true) throw Error("wheel_requires_opt_in_max_120");
    const result = await driver.action(tab, input, { modifier: request.modifier, browser });
    return { ...result, url: target };
  });
}
