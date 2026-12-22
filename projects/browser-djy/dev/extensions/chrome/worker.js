import { allowed } from "./policy.js";
import { snapshot } from "./snapshot.js";
import browser from "./browser.js";
import { sequence } from "./sequence.js";
import { render } from "./overlay.js";
import { runInput } from "./input.js";

const live = new Map();
const pendingAttachments = new Map();
const pendingDetaches = new Map();
const pendingInput = new Map();
const badge = (tabId, text) => chrome.action.setBadgeText({ tabId, text }).catch(() => {});
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const launcher = { connectionId: crypto.randomUUID(), host: "launcher" };
let enabled = false;

// Only these pages may be attached without an explicit target.
function automatic(url) {
  if (!allowed(url)) return false;
  const u = new URL(url);
  if (u.username || u.password || url.length > 4096) return false;
  return (["https://cn.tradingview.com", "https://www.tradingview.com"].includes(u.origin)
      && u.pathname.startsWith("/chart/")) ||
    ["http://127.0.0.1:1420", "http://localhost:1420", "http://127.0.0.1:1421", "http://localhost:1421"].includes(u.origin);
}

// Separate temporary provenance from a renewable control lease. Session storage
// survives worker suspension, but never carries tab IDs across browser restarts.
const temporaryTabs = new Map();
const tempKey = id => "temporary-" + id;
function forgetTemporary(id) {
  temporaryTabs.delete(id);
  return updateLeaseStorage(id, async () => {
    // Fail closed in memory. If removal fails, replace the stored grant with
    // a tombstone so a restarted worker cannot recover stale cleanup rights.
    try { await chrome.storage.session.remove(tempKey(id)); }
    catch {
      console.warn("Browser-DJY temporary removal failed, revoking saved claim");
      try { await chrome.storage.session.set({[tempKey(id)]:{revoked:true}}); }
      catch {
        try { await chrome.storage.session.remove(tempKey(id)); }
        catch { console.error("Browser-DJY temporary storage unavailable, reload extension before cleanup"); }
      }
    }
  });
}

const leases = new Map();
const leaseKey = id => "lease-" + id;
const leaseWrites = new Map();

function updateLeaseStorage(id, work) {
  const pending = (leaseWrites.get(id) ?? Promise.resolve()).catch(() => {}).then(work);
  leaseWrites.set(id, pending);
  return pending.finally(() => {
    if (leaseWrites.get(id) === pending) leaseWrites.delete(id);
  });
}

function currentLease(id) {
  const lease = leases.get(id);
  return lease?.expires > Date.now() ? lease : null;
}

function setLease(id, lease) {
  return updateLeaseStorage(id, () => storeLease(id, lease));
}

async function storeLease(id, lease) {
  if (lease && !enabled) throw Error("disabled");
  if (!lease) {
    await chrome.storage.session.remove(leaseKey(id));
    leases.delete(id);
    clearTimeout(live.get(id)?.leaseTimer);
    return;
  }
  // Preserve creation provenance only across uninterrupted renewals by the same owner.
  const old = currentLease(id);
  if (old?.owner === lease.owner && old.createdUrl) {
    lease = { ...lease, createdUrl:old.createdUrl, temporary:old.temporary };
  }
  const record = temporaryTabs.get(id);
  if (record && record.owner === lease.owner && !old && !lease.createdUrl) {
    const tab = await chrome.tabs.get(id);
    if (temporaryTabs.get(id) === record && tab.url === record.url && !tab.active && !tab.pinned)
      lease = {...lease, createdUrl:record.url, temporary:true};
  }
  if (record && record.owner !== lease.owner) {
    temporaryTabs.delete(id);
    await chrome.storage.session.remove(tempKey(id));
  }
  if (lease.temporary && lease.createdUrl && !old && !record) {
    const entry = {owner:lease.owner, url:lease.createdUrl};
    temporaryTabs.set(id,entry);
    try { await chrome.storage.session.set({ [tempKey(id)]:entry }); }
    catch (error) { temporaryTabs.delete(id); throw error; }
  }
  await chrome.storage.session.set({ [leaseKey(id)]: lease });
  leases.set(id, lease);
  const state = live.get(id);
  if (state) scheduleDebuggerCleanup(state);
}

async function persistProvenanceChange(id, item) {
  try {
    await updateLeaseStorage(id, async () => {
      if (leases.get(id) === item) await chrome.storage.session.set({ [leaseKey(id)]:item });
    });
  } catch {
    console.warn("Browser-DJY could not update tab provenance");
  }
}

async function runJob(state, job) {
  const lease = job.owner && { owner: job.owner, expires: job.expires };
  if (state === launcher) {
    if (!lease) throw Error("missing_session");
    if (job.manage) return manage(job, lease);
    return openTab(job.open, lease, job.temporary === true, job.existingOnly === true);
  }
  const existing = currentLease(state.tabId);
  if (job.matchUrl && job.matchUrl !== state.url)
    return { unclaimed: true, error: "navigation_changed" };
  if ((job.steps || job.recover || ["undo", "redo"].includes(job.input?.action)) && !existing)
    return { unclaimed: true, error: "not_owner" };
  if (existing && existing.owner !== job.owner) throw Error("tab_owned_by_other");
  if (!lease && job.input?.action !== "wait") throw Error("missing_session");
  if (job.release || job.disconnect) {
    await releaseTab(state.tabId);
    return job.release ? { released: true } : { disconnected: true };
  }
  try {
    await guard(state);
  } catch (error) {
    return { unclaimed: true, error: error.message };
  }
  if (job.acquire) {
    state.prepared = { id: job.id, owner: job.owner };
    return { browser, connectionId: state.connectionId, host: state.host, url: state.url, ready: true, reused: true };
  }
  if (lease && lease.expires !== existing?.expires) await setLease(state.tabId, lease);
  if (job.steps) {
    const epoch = state.documentEpoch, url = state.url;
    const check = async () => {
      await guard(state);
      if (state.interruptOwner === job.owner || !enabled || currentLease(state.tabId)?.owner !== job.owner)
        throw Error("sequence_interrupted");
      if (state.documentEpoch !== epoch || state.url !== url) throw Error("navigation_changed");
    };
    return sequence(job, check,
      input => handle(state, {input, allowWheel:job.allowWheel, fast:true, checkBatch:check}),
      () => handle(state, {capture:true, hidePointer:job.hidePointer, fast:true, checkBatch:check}));
  }
  return handle(state, job);
}

// Keep this native host name aligned with register.ps1 and install-unix.js.
function channel(state) {
  if (!enabled || state.closing || state.port) return;
  const port = chrome.runtime.connectNative("com.djy.bridge");
  state.port = port;
  const timeout = setTimeout(() => {
    if (state.port === port && !state.ready) {
      port.disconnect();
      lost();
    }
  }, 6000);
  function lost() {
    clearTimeout(timeout);
    if (state.port !== port) return;
    state.port = null;
    state.prepared = null;
    state.ready = false;
    if (state.closing || !enabled) return;
    if (state.tabId) void badge(state.tabId, "…");
    state.delay = Math.min(15000, (state.delay || 250) * 2);
    setTimeout(() => channel(state), state.delay);
  }
  port.onDisconnect.addListener(() => { void chrome.runtime.lastError; lost(); });
  port.onMessage.addListener(async job => {
    if (state.port !== port) return;
    // Accept only the matching prepared request and acknowledge after storage succeeds.
    if (job.commitLease) {
      const prepared = state.prepared;
      if (!prepared || prepared.id !== job.preparedId || prepared.owner !== job.owner || state.closing) return;
      state.busy = true;
      state.prepared = null;
      state.committingOwner = job.owner;
      const previous = currentLease(state.tabId);
      let result;
      try {
        await setLease(state.tabId, { owner: job.owner, expires: job.expires });
        result = { committed: true };
      } catch {
        if (previous) leases.set(state.tabId, previous);
        else leases.delete(state.tabId);
        result = { error: "lease_storage_failed" };
      } finally {
        state.busy = false;
        state.committingOwner = null;
      }
      if (state.port === port && !state.closing) port.postMessage({ id: job.id, result });
      return;
    }
    if (job.connected && job.protocol === 10) {
      clearTimeout(timeout);
      state.ready = true;
      if (state === launcher) void scan();
      state.delay = 0;
      if (state.tabId) void badge(state.tabId, "ON");
      return;
    }
    let result;
    try {
      if (state.busy) throw Error("link_busy");
      state.prepared = null;
      state.busy = true;
      state.runningOwner = job.owner;
      try {
        state.thawed = false;
        result = await runJob(state, job);
        if (state.thawed && result) result.thawed = true;
      } finally {
        state.interruptOwner = null;
        state.runningOwner = null;
        state.busy = false;
        if (state.releaseWhenIdle) {
          const owner = state.releaseWhenIdle;
          state.releaseWhenIdle = null;
          if (currentLease(state.tabId)?.owner === owner && !state.closing) {
            state.busy = true;
            try { await releaseTab(state.tabId); await stop(state); }
            finally { state.busy = false; }
          }
        }
      }
    } catch (error) { result = { error: error.message }; }
    if (state.port === port) {
      try { port.postMessage({ id: job.id, result }); }
      catch { port.postMessage({ id: job.id, result: { error: "response_too_large" } }); }
    }
    if (result?.disconnected && state !== launcher) {
      await exclude(state.tabId);
      await sleep(80);
      await stop(state);
    }
  });
  port.postMessage({ protocol: 10, bridgeVersion: chrome.runtime.getManifest().version, url: state.url, launcherId: launcher.connectionId, owner:currentLease(state.tabId)?.owner, expires:currentLease(state.tabId)?.expires, browser, host: state.host, connectionId: state.connectionId });
}

async function stop(state) {
  if (!state) return;
  if (state === launcher) return detach(state);
  if (state.cleanup) return state.cleanup;
  state.cleanup = detach(state);
  return state.cleanup;
}

async function detach(state) {
  state.closing = true;
  state.cancelWait?.();
  clearTimeout(state.leaseTimer);
  state.port?.disconnect();
  state.port = null;
  state.ready = false;
  if (state === launcher) return;
  const { tabId } = state;
  await detachDebugger(state).catch(() => {});
  await badge(tabId, "");
  if (live.get(tabId) === state) live.delete(tabId);
}

async function detachDebugger(state) {
  if (!state.attached && !state.pointerPainted) return;
  const { tabId, id } = state;
  state.detaching = true;
  try {
    if (state.pointerPainted && state.attached)
      await evaluate(state, pageExpression(removePointer, id), "pointer_cleanup_timeout", 1000).catch(() => {});
    if (state.attached) await bounded(detachSession(state), 1500, "debugger_detach_timeout");
    state.attached = false;
    state.pointerPainted = false;
    state.contextId = undefined;
  } finally {
    state.detaching = false;
  }
}

async function releaseTab(tabId) {
  const state = live.get(tabId);
  if (state) await detachDebugger(state);
  await setLease(tabId, null);
}

function scheduleDebuggerCleanup(state, delay) {
  clearTimeout(state.leaseTimer);
  if (!state.attached || state.closing) return;
  const expires = leases.get(state.tabId)?.expires ?? Date.now();
  state.leaseTimer = setTimeout(async () => {
    if (state.closing) return;
    if (state.busy || state.prepared || currentLease(state.tabId)) {
      scheduleDebuggerCleanup(state, Math.max(500, (leases.get(state.tabId)?.expires ?? 0) - Date.now()));
      return;
    }
    state.busy = true;
    try { await releaseTab(state.tabId); }
    catch { scheduleDebuggerCleanup(state, 5000); }
    finally { state.busy = false; }
  }, delay ?? Math.max(1, expires - Date.now()));
}

function detachSession(state) {
  const { tabId } = state;
  if (pendingDetaches.has(tabId)) return pendingDetaches.get(tabId);
  // A higher-level timeout can end a request, but only the browser can finish
  // detaching. Keep that operation associated with the physical tab until then.
  const completion = Promise.resolve().then(() => chrome.debugger.detach({ tabId }))
    .then(() => {
      state.attached = false;
      state.contextId = undefined;
      state.pointerPainted = false;
    })
    .finally(() => pendingDetaches.delete(tabId));
  pendingDetaches.set(tabId, completion);
  return completion;
}

async function attachDebugger(state) {
  const tabId = state.tabId;
  if (pendingAttachments.has(tabId) || pendingDetaches.has(tabId)) throw Error("debugger_attach_pending");
  if (state.attached) return;
  await guard(state);
  const attempt = { expired: false };
  pendingAttachments.set(tabId, attempt);
  const attaching = chrome.debugger.attach({ tabId }, "1.3").then(async () => {
    if (attempt.expired || state.closing) {
      // A late reply must not re-enable this session or leak a debugger.
      state.detaching = true;
      try {
        await detachSession(state).catch(() => {});
      } finally { state.detaching = false; }
      return;
    }
    state.attached = true;
  }).finally(() => {
    if (pendingAttachments.get(tabId) === attempt) pendingAttachments.delete(tabId);
  });
  try {
    await bounded(attaching, 3500, "debugger_attach_timeout");
  } catch (error) {
    attempt.expired = true;
    throw error;
  }
  if (state.closing || !state.attached) {
    throw Error("link_closed");
  }
  scheduleDebuggerCleanup(state);
}

async function attach(tab) {
  if (!enabled || !allowed(tab.url) || tab.incognito) throw Error("bad_tab");
  if (live.size >= 10) throw Error("too_many_tabs");
  if (live.has(tab.id)) throw Error("link_busy");
  const state = { tabId: tab.id, url: tab.url, host: new URL(tab.url).hostname,
    connectionId: crypto.randomUUID(), id: "djy-" + browser + "-" + tab.id,
    pointer: { x: 30, y: 32, visible: true, pressed: false } };
  live.set(tab.id, state);
  try {
    await guard(state);
    channel(state);
    for (let n = 0; n < 60 && !state.ready && !state.closing; n++) await sleep(100);
    if (!state.ready) throw Error("host_offline");
    return { connectionId: state.connectionId, host: state.host, browser, url: state.url, ready: true };
  } catch (error) { await stop(state); throw error; }
}

// A leased user page is never disposable. Only a tab created by this owner at this
// exact URL can be closed. The launcher survives chrome.tabs.remove().
async function closeOwned(state, owner, cleanup = false) {
  if (!state || state.busy || state.prepared || state.closing) throw Error("link_busy");
  state.busy = true;
  try {
    const tab = await guard(state);
    const lease = currentLease(tab.id);
    if (!lease || lease.owner !== owner) throw Error("not_owner");
    if (lease.temporary && temporaryTabs.get(tab.id)?.owner !== owner) throw Error("protected_tab");
    if (cleanup && (tab.active || tab.audible)) throw Error("protected_tab");
    if (lease.createdUrl !== tab.url || tab.pinned || tab.incognito) throw Error("protected_tab");
    await chrome.tabs.remove(tab.id);
    await setLease(tab.id, null);
    return {closed:true};
  } finally { state.busy = false; }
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

async function manage(job, lease) {
  const mine = id => currentLease(id)?.owner === lease.owner;
  if (job.manage === "acquireExisting")
    return openTab(job.url, lease, false, true, job.tabId);
  if (job.manage === "resolve") {
    if (!job.site && !job.title && job.active !== true) throw Error("target_hint_required");
    const query = job.active ? { active: true, lastFocusedWindow: true } : {};
    const tabs = (await bounded(chrome.tabs.query(query), 1500, "tab_lookup_timeout"))
      .filter(tab => !tab.incognito && !excluded.has(tab.id) &&
        (!currentLease(tab.id) || mine(tab.id)));
    return resolveTarget(tabs, job, mine);
  }
  if (job.manage === "releaseAll") {
    let released = 0;
    let failed = 0;
    const owned = new Set([...leases].filter(([, entry]) => entry.owner === lease.owner && entry.expires > Date.now()).map(([tabId]) => tabId));
    for (const state of live.values()) {
      if (state.prepared?.owner === lease.owner || state.committingOwner === lease.owner ||
          state.runningOwner === lease.owner) owned.add(state.tabId);
    }
    await Promise.all([...owned].map(async tabId => {
      let state = live.get(tabId);
      if (state?.runningOwner === lease.owner && state.busy) {
        state.interruptOwner = lease.owner;
        state.cancelWait?.();
      }
      for (let attempt = 0; attempt < 10 && (state?.busy || state?.prepared || state?.closing); attempt++) {
        await sleep(150);
        state = live.get(tabId);
      }
      // A long press or wait can outlive the host hook. Complete release
      // from the worker when that owner's pending operation settles.
      if (state?.busy && !state.closing && state.runningOwner === lease.owner)
        state.releaseWhenIdle = lease.owner;
      // Recheck ownership after waiting for a preceding operation or manual release.
      if (state?.busy || state?.prepared || state?.closing) {
        failed++;
        return;
      }
      if (leases.get(tabId)?.owner !== lease.owner) return;
      if (state) state.busy = true;
      try {
        await releaseTab(tabId);
        released++;
        // Close the old pipe, whose native host still remembers the lease.
        // Keep the tab available to the launcher for a future acquire.
        if (state) await stop(state);
      } catch {
        failed++;
      } finally {
        if (state) state.busy = false;
      }
    }));
    return { released, failed };
  }
  if (job.manage === "close") {
    const state = [...live.values()].find(s => s.connectionId === job.target);
    if (!state || !mine(state.tabId)) throw Error("not_owner");
    return closeOwned(state, lease.owner);
  }
  const tabs = (await chrome.tabs.query({})).filter(t => mine(t.id) && !t.incognito &&
    !excluded.has(t.id) && !t.pendingUrl && allowed(t.url));
  if (job.manage === "recover") {
    const matches = tabs.filter(t => t.url === job.url);
    if (matches.length > 1) throw Error("multiple_owned_tabs");
    const tab = matches.find(t => t.status === "complete");
    if (!tab || !mine(tab.id)) throw Error("no_owned_tab");
    const state = live.get(tab.id);
    if (!state) return { ...await attach(tab), reused:true };
    if (!state.ready || state.busy || state.prepared) throw Error("link_busy");
    await guard(state);
    if (!mine(tab.id)) throw Error("not_owner");
    return {browser,connectionId:state.connectionId,host:state.host,reused:true,ready:true};
  }
  if (job.manage !== "cleanup") throw Error("unknown_command");
  const keep = new Map();
  const candidates = [];
  // Preserve borrowed pages and one ordinary page for each exact URL.
  for (const tab of tabs) {
    const item = currentLease(tab.id);
    if (tab.active || tab.audible || tab.pinned || item?.createdUrl !== tab.url) keep.set(tab.url,tab.id);
  }
  for (const tab of tabs) {
    const item = currentLease(tab.id);
    const state = live.get(tab.id);
    if (!state || state.busy || state.closing || tab.active || tab.audible || tab.pinned || item?.createdUrl !== tab.url || (item.temporary && !temporaryTabs.has(tab.id))) continue;
    if (!item.temporary && !keep.has(tab.url)) { keep.set(tab.url,tab.id); continue; }
    candidates.push({state, reason:item.temporary ? "temporary" : "duplicate"});
  }
  const result = { dryRun:job.dryRun !== false, candidates:[], closed:0 };
  // Released/expired temporary pages can only be reclaimed by their creator.
  // Never acquire a page for cleanup or close a page adopted by the user.
  for (const [id,record] of [...temporaryTabs]) {
    if (record.owner !== lease.owner || currentLease(id)) continue;
    const state = live.get(id);
    if (opening.has(id) || state?.busy || state?.prepared || state?.closing) continue;
    opening.add(id);
    if (state) state.busy = true;
    try {
      const tab = await chrome.tabs.get(id);
      if (!enabled || tab.active || tab.pinned || tab.incognito || tab.audible || tab.pendingUrl ||
          tab.status !== "complete" || tab.url !== record.url || currentLease(id) ||
          temporaryTabs.get(id) !== record || live.get(id) !== state || excluded.has(id)) continue;
      const entry = {reason:"released_temporary", connectionId:state?.connectionId};
      result.candidates.push(entry);
      if (!result.dryRun) {
        try { await chrome.tabs.remove(id); }
        catch (error) { entry.skipped = true; throw error; }
        result.closed++;
        await forgetTemporary(id);
      }
    } catch { result.failed = (result.failed || 0) + 1; }
    finally {
      opening.delete(id);
      if (state) state.busy = false;
    }
  }
  for (const {state,reason} of candidates) {
    const entry = {connectionId:state.connectionId,reason};
    result.candidates.push(entry);
    if (result.dryRun) continue;
    try {
      if (reason === "duplicate") {
        const survivor = await chrome.tabs.get(keep.get(state.url));
        if (!survivor || survivor.url !== state.url || !mine(survivor.id)) throw Error("keeper_changed");
      }
      await closeOwned(state,lease.owner,true);
      result.closed++;
    } catch { entry.skipped = true; }
  }
  return result;
}

async function openTab(url, lease, temporary, existingOnly, tabId) {
  if (!enabled || !allowed(url)) throw Error("unsupported_url");
  // Recheck at the launcher: another caller may have opened the URL since discovery.
  {
    const target = new URL(url).href;
    const same = (await chrome.tabs.query({})).filter(t =>
      (tabId === undefined || t.id === tabId) &&
      (t.url === target || t.pendingUrl === target) && !t.incognito);
    const available = same.filter(t => !excluded.has(t.id) &&
      (!currentLease(t.id) || currentLease(t.id).owner === lease.owner));
    if (same.length && !available.length)
      throw Error(same.every(t => excluded.has(t.id)) ? "tab_excluded" : "tab_owned_by_other");
    const owned = available.filter(t => currentLease(t.id)?.owner === lease.owner);
    const candidates = owned.length ? owned : available;
    if (candidates.length > 1) throw Error("multiple_matching_tabs");
    if (candidates[0]?.discarded) throw Error("tab_discarded");
    if (candidates.length) tabId = candidates[0].id;
    const match = candidates.find(t => t.url === target && t.status === "complete" &&
      !t.pendingUrl && !t.discarded && !live.has(t.id) && !opening.has(t.id));
    if (tabId !== undefined && candidates.length === 1) {
      const [tab] = candidates;
      const state = live.get(tabId);
      if (state) {
        if (!state.ready || state.busy || state.prepared || state.closing) throw Error("target_pending");
        state.busy = true;
        try {
          if ((await guard(state)).url !== target) throw Error("navigation_changed");
          const old = currentLease(tabId);
          if (old && old.owner !== lease.owner) throw Error("tab_owned_by_other");
          // The tab host might retain an earlier owner. Reconnect only if it
          // was free, so its native ownership matches the committed lease.
          if (!old) {
            opening.add(tabId);
            try {
              await stop(state);
              if ((await chrome.tabs.get(tabId)).url !== target) throw Error("navigation_changed");
              await setLease(tabId, lease);
              try { return { ...await attach(tab), reused: true }; }
              catch (error) { await setLease(tabId, null); throw error; }
            } finally { opening.delete(tabId); }
          }
          await setLease(tabId, lease);
          return { browser, connectionId: state.connectionId, host: state.host, url: target, ready: true, reused: true };
        } finally { state.busy = false; }
      }
    }
    if (!match && candidates.length) throw Error("target_pending");
    if (match) {
      opening.add(match.id);
      try {
        await setLease(match.id, lease);
        return { ...await attach(match), reused: true };
      } catch (error) {
        await setLease(match.id, null);
        throw error;
      } finally { opening.delete(match.id); }
    }
  }
  if (existingOnly) throw Error("no_matching_tab");
  if (live.size >= 10) throw Error("too_many_tabs");
  // A timed-out or redirected creation can still leave a real tab. Debounce only while it exists.
  const digest = await crypto.subtle.digest("SHA-256",new TextEncoder().encode(new URL(url).href));
  const key = "recent-" + lease.owner + "-" + [...new Uint8Array(digest)].join(".");
  const recent = (await chrome.storage.session.get(key))[key];
  if (recent?.until > Date.now() && await chrome.tabs.get(recent.id).catch(() => null))
    throw Error("check_previous_open");
  // Reserve the tab ID before navigation to avoid duplicate discovery during loading.
  const tab = await chrome.tabs.create({ url: "about:blank", active: false });
  opening.add(tab.id);
  try {
    await chrome.storage.session.set({ [key]: { id: tab.id, until: Date.now() + 45000 } });
    await chrome.tabs.update(tab.id, { url });
    const origin = new URL(url).origin;
    for (let i = 0; i < 350; i++) {
      await sleep(100);
      if (!enabled) throw Error("disabled");
      const current = await chrome.tabs.get(tab.id);
      if (current.status !== "complete" || !current.url || current.url === "about:blank") continue;
      if (!allowed(current.url) || new URL(current.url).origin !== origin) throw Error("navigation_changed");
      if (current.active || current.pinned || current.url !== new URL(url).href)
        await setLease(tab.id, lease);
      else await setLease(tab.id, { ...lease, createdUrl:current.url, temporary });
      try {
        const attached = await attach(current);
        await chrome.storage.session.remove(key);
        return attached;
      } catch (error) {
        await setLease(tab.id, null);
        throw error;
      }
    }
    throw Error("page_load_timeout");
  } finally {
    opening.delete(tab.id);
  }
}

const excluded = new Set();
const opening = new Set();

function exclude(tabId) {
  if (temporaryTabs.has(tabId)) void forgetTemporary(tabId);
  excluded.add(tabId);
  return chrome.storage.session.set({ excluded: [...excluded] });
}

async function discoverTab(tab) {
  if (!enabled || !launcher.ready || !tab || tab.incognito || tab.discarded ||
      tab.status !== "complete" || tab.pendingUrl || !automatic(tab.url) || opening.has(tab.id) ||
      excluded.has(tab.id) || live.has(tab.id) || live.size >= 10) return;
  try {
    await attach(tab);
  } catch (error) {
    console.warn("Browser-DJY attach", tab.id, error.message);
  }
}

async function scan() {
  if (!enabled || !launcher.ready) return;
  const tabs = await chrome.tabs.query({});
  tabs.sort((a, b) => Number(b.active) - Number(a.active));
  await Promise.all(tabs.map(discoverTab));
}

async function refreshTab(tabId) {
  await initialized;
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  const state = live.get(tabId);
  if (state && (state.closing || !tab)) await stop(state);
  else if (state && tab.url !== state.url && !tab.pendingUrl && tab.status !== "loading") {
    if (!allowed(tab.url) || new URL(tab.url).origin !== new URL(state.url).origin) {
      // Revoke immediately so an old job cannot continue on the new origin.
      state.closing = true;
      opening.add(tabId);
      try {
        await stop(state);
        await setLease(tabId, null);
      } finally { opening.delete(tabId); }
    } else {
      state.url = tab.url;
      state.documentEpoch = (state.documentEpoch ?? 0) + 1;
      // Update the host's exact URL check while preserving the tab connection.
      state.port?.postMessage({ id: "00000000-0000-0000-0000-000000000000", tabUrl: tab.url });
    }
  }
  await discoverTab(tab);
}

chrome.debugger.onDetach.addListener(({ tabId }, reason) => {
  const state = live.get(tabId);
  if (!state || state.closing || state.detaching || pendingDetaches.has(tabId) || pendingAttachments.get(tabId)?.expired) return;
  state.attached = false;
  if (reason === "canceled_by_user") void exclude(tabId);
  void stop(state);
});
chrome.tabs.onRemoved.addListener(tabId => {
  void forgetTemporary(tabId);
  void setLease(tabId, null);
  if (excluded.delete(tabId)) void chrome.storage.session.set({ excluded: [...excluded] });
  const state = live.get(tabId);
  if (state) void stop(state).then(scan);
});
chrome.tabs.onActivated.addListener(({ tabId }) => {
  const revoke = temporaryTabs.has(tabId) ? forgetTemporary(tabId) : undefined;
  void refreshTab(tabId);
  return revoke;
});
chrome.tabs.onUpdated.addListener((id, change, tab) => {
  const item = currentLease(id);
  if (temporaryTabs.has(id) && (change.pinned || (change.url && change.url !== temporaryTabs.get(id).url)))
    void forgetTemporary(id);
  if (change.url && item?.createdUrl && change.url !== item.createdUrl) {
    delete item.createdUrl;
    delete item.temporary;
    // Cross-URL reuse must never regain prior creation provenance after a reload.
    void persistProvenanceChange(id, item);
  }
  const state = live.get(id);
  if (state && !state.closing) {
    if (change.status === "loading") {
      state.loading = true;
      state.documentEpoch = (state.documentEpoch ?? 0) + 1;
      state.contextId = undefined;
      state.pointerPainted = false;
    }
    if (change.status === "complete") {
      state.loading = false;
    }
  }
  if (change.url || change.status === "complete") void refreshTab(id).catch(() => {});
});

async function guard(state) {
  const tab = await bounded(chrome.tabs.get(state.tabId), 1500);
  if (state.closing || live.get(state.tabId) !== state || tab.url !== state.url ||
      state.loading || tab.status === "loading" || tab.pendingUrl)
    throw Error("tab_changed_or_inactive");
  if (tab.discarded) throw Error("tab_discarded");
  // Frozen tabs still support identity checks, cleanup and lease management.
  return tab;
}

async function bounded(request, ms = 5000, code = "page_timeout") {
  let timer;
  try {
    return await Promise.race([request, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error(code)), ms);
    })]);
  } finally { clearTimeout(timer); }
}

function removePointer(id) {
  document.querySelector('[data-djy-browser-pointer="' + id + '"]')?.remove();
  return true;
}

function pageExpression(fn, ...args) {
  return "(" + fn.toString() + ")(" + args.map(arg => JSON.stringify(arg)).join(",") + ")";
}

// Emulate focus only in the leased renderer. Never select a tab or restore a window.
// Wait steps bypass this scope. No extra targets, streaming frames or keepalive loops.
async function withRendererFocus(state, tab, work) {
  if (tab.active) {
    const win = await bounded(chrome.windows.get(tab.windowId), 1500, "window_lookup_timeout");
    if (win.focused && win.state !== "minimized") return work();
  }
  const focus = enabled => cdp(state, "Emulation.setFocusEmulationEnabled",
    {enabled}, 1500, "background_focus_timeout");
  try {
    await focus(true);
    return await work();
  } finally {
    // Reset even after a timeout. Detach on reset failure without masking an input
    // that may already have succeeded, so callers never replay it for cleanup.
    if (state.attached && !state.detaching && !state.closing) {
      try { await focus(false); }
      catch {
        console.warn("Browser-DJY focus reset failed, detaching debugger");
        await detachDebugger(state).catch(() => console.warn("Browser-DJY detach failed"));
      }
    }
  }
}

function cdp(state, method, params, timeout, code) {
  const { tabId } = state;
  if (!method.startsWith("Input."))
    return bounded(chrome.debugger.sendCommand({ tabId }, method, params), timeout, code);
  const previous = pendingInput.get(tabId);
  const release = params.type === "keyUp" || params.type === "mouseReleased";
  if (previous && !release) throw Error("input_pending");
  const epoch = state.documentEpoch;
  const send = () => chrome.debugger.sendCommand({ tabId }, method, params);
  // If a press timed out, keep its paired release behind the actual press.
  // Never send that release into a new document or a replacement connection.
  const completion = (previous ? previous.catch(() => {}).then(async () => {
    await guard(state);
    if (state.documentEpoch !== epoch || !state.attached) throw Error("navigation_changed");
    return send();
  }) : Promise.resolve().then(send)).finally(() => {
    if (pendingInput.get(tabId) === completion) pendingInput.delete(tabId);
  });
  pendingInput.set(tabId, completion);
  return bounded(completion, timeout, code);
}

async function ensureContext(state, checkDocument) {
  if (state.contextId !== undefined) return;
  const { frameTree } = await cdp(state, "Page.getFrameTree", {}, 3000, "frame_lookup_timeout");
  const frameId = frameTree?.frame?.id;
  if (!frameId) throw Error("frame_unavailable");
  await checkDocument();
  // Use the page DOM with built-in methods from an isolated JavaScript world.
  const { executionContextId } = await cdp(state, "Page.createIsolatedWorld",
    { frameId, worldName: "Browser-DJY" }, 3000, "page_context_timeout");
  await checkDocument();
  if (!Number.isInteger(executionContextId)) throw Error("page_context_unavailable");
  state.contextId = executionContextId;
}

async function evaluate(state, expression, timeoutCode, timeout = 5000) {
  if (state.contextId === undefined) throw Error("page_context_unavailable");
  const reply = await cdp(state, "Runtime.evaluate",
    { expression, contextId: state.contextId, returnByValue: true }, timeout, timeoutCode);
  if (reply?.exceptionDetails) throw Error("page_evaluation_failed");
  return reply?.result?.value;
}

async function paint(state, pointer, checkTarget) {
  await checkTarget();
  // A lost reply can leave an overlay behind. Mark it before sending the command.
  state.pointerPainted = true;
  const ready = await evaluate(state, pageExpression(render, { id: state.id, state: pointer }), "pointer_render_timeout");
  if (!ready?.shape) throw Error("document_not_ready");
  Object.assign(state.pointer, ready);
  return ready;
}
async function handle(state, job) {
  const { tabId, pointer } = state;
  const send = (method, params) => cdp(state, method, params, 3000, "input_timeout");
  if (job.input?.action === "wait") {
    // Waiting only needs the tab identity, even when the renderer is suspended.
    // A background wait validates tab identity without relying on rendering or focus.
    const duration = job.input.durationMs;
    if (!Number.isInteger(duration) || duration < 1 || duration > 30000) throw Error("invalid_duration");
    const started = performance.now();
    try {
      await new Promise((resolve,reject) => {
        const timer = setTimeout(resolve,duration);
        state.cancelWait = () => { clearTimeout(timer); reject(Error("wait_interrupted")); };
        if (state.closing || state.interruptOwner) state.cancelWait();
      });
    } finally { state.cancelWait = null; }
    const result = {action:"wait",elapsedMs:Math.round(performance.now()-started)};
    const tab = await guard(state);
    const page = { active: tab.active, status: tab.status, tabId: tab.id, windowId: tab.windowId };
    return { ...result, pointer, page };
  }

  if (pendingInput.has(tabId)) throw Error("input_pending");
  const epoch = state.documentEpoch;
  const checkTarget = async () => {
    const tab = await guard(state);
    if (state.documentEpoch !== epoch) throw Error("navigation_changed");
    return tab;
  };
  const checkDocument = async () => {
    if (job.checkBatch) await job.checkBatch();
    if (state.interruptOwner || !enabled) throw Error("sequence_interrupted");
    return checkTarget();
  };
  await attachDebugger(state);
  let tab = await checkDocument();
  const thawed = !!tab.frozen;
  if (thawed) {
    // Exactly one wake attempt before input. Never retry the input itself.
    if (!state.runningOwner || currentLease(tabId)?.owner !== state.runningOwner) throw Error("not_owner");
    await cdp(state, "Page.setWebLifecycleState", {state:"active"}, 1800, "thaw_timeout")
      .catch(error => { throw Error(error.message==="thaw_timeout" ? "thaw_timeout" : "thaw_failed"); });
    for (let n=0;n<10;n++) {
      tab = await checkDocument();
      if (!tab.frozen) break;
      await sleep(60);
    }
    if (tab.frozen) throw Error("tab_frozen");
    if (currentLease(tabId)?.owner !== state.runningOwner || state.interruptOwner) throw Error("not_owner");
    state.thawed = true;
  }
  const checkReady = async () => {
    const current = await checkDocument();
    if (current.frozen) throw Error("tab_frozen");
    return current;
  };
  return withRendererFocus(state, tab, () => renderJob(state, job, send, checkTarget, checkReady));
}

async function renderJob(state, job, send, checkTarget, checkDocument) {
  const { pointer } = state;
  await checkDocument();
  await ensureContext(state, checkDocument);
  const viewport = await evaluate(state,
    "({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio })", "viewport_timeout");
  if (![viewport?.width, viewport?.height, viewport?.dpr].every(n => Number.isFinite(n) && n > 0))
    throw Error("viewport_unavailable");
  await checkDocument();
  if (job.capture) {
    const shot = await snapshot(pointer, job.hidePointer, view => paint(state, view, checkTarget), async () => {
      await checkDocument();
      const { data } = await cdp(state, "Page.captureScreenshot", { format: "png", fromSurface: true },
        12000, "screenshot_timeout");
      await checkDocument();
      return { type: "image", mimeType: "image/png", data };
    });
    return { viewport, url: state.url, ...shot };
  }
  const input = job.input;
  if (input.action === "undo" || input.action === "redo") {
    await checkDocument();
    const redo = input.action === "redo";
    const key = { code: "KeyZ", key: redo ? "Z" : "z", windowsVirtualKeyCode: 90, modifiers: ((await chrome.runtime.getPlatformInfo()).os === "mac" ? 4 : 2) | (redo ? 8 : 0) };
    // The page decides whether the command changes its own undo history.
    try {
      await cdp(state, "Input.dispatchKeyEvent", { type: "rawKeyDown", ...key }, 3000, "keyboard_timeout");
    } finally {
      await checkTarget();
      await cdp(state, "Input.dispatchKeyEvent", { type: "keyUp", ...key }, 3000, "keyboard_timeout");
    }
    return { action: input.action, dispatched: true, url: state.url, viewport, pointer };
  }
  if (input.action === "type") {
    if (typeof input.text !== "string" || !input.text.length || input.text.length > 16384) throw Error("invalid_text");
    await checkDocument();
    await send("Input.insertText", { text: input.text });
    return { action: "type", url: state.url, viewport, pointer };
  }
  if (input.action === "wheel" && (job.allowWheel !== true || !Number.isInteger(input.delta) ||
      Math.abs(input.delta) > 120 || !input.delta)) throw Error("wheel_requires_opt_in_max_120");
  const page = { viewport, pointer, paint: () => paint(state, pointer, checkTarget),
    send: async event => {
      // If a sequence is interrupted mid-press, release the button on the original document.
      await (event.type === "mouseReleased" ? checkTarget() : checkDocument());
      const modifiers = job.modifier === "ctrl" ? 2 : job.modifier === "shift" ? 8 : 0;
      return send("Input.dispatchMouseEvent", { ...event, modifiers });
    }
  };
  const fast = job.fast && input.action !== "drag";
  const result = await runInput(page, input, fast ? {enabled:false} : { jitterPx: 0, moveMaxMs: 150 });
  await checkDocument();
  return { ...result, url: state.url, viewport, pointer };
}

async function initialize() {
  const saved = await chrome.storage.session.get(null);
  for (const [name, lease] of Object.entries(saved)) {
    if (name.startsWith("temporary-") && !lease?.revoked && lease?.owner && allowed(lease.url))
      temporaryTabs.set(Number(name.slice(10)),lease);
    if (name.startsWith("lease-") && lease?.expires > Date.now()) {
      leases.set(Number(name.slice(6)), lease);
    }
  }
  for (const id of saved.excluded ?? []) excluded.add(id);
  enabled = (await chrome.storage.local.get("enabled")).enabled !== false;
  if (enabled) channel(launcher);
  else await Promise.all([...leases.keys()].map(id => setLease(id,null)));
}
const initialized = initialize();
chrome.runtime.onStartup.addListener(() => {});
chrome.runtime.onInstalled.addListener(() => {});
async function request({ action, tabId }) {
  await initialized;
  if (action === "pause") {
    enabled = false;
    await Promise.allSettled([...temporaryTabs.keys()].map(forgetTemporary));
    await chrome.storage.local.set({ enabled });
    // Profile pause revokes all channels, including leases without a live port.
    const ids = new Set([...leases.keys(), ...leaseWrites.keys(), ...live.keys()]);
    await Promise.all([stop(launcher), ...Array.from(live.values(), stop),
      ...Array.from(ids, id => setLease(id, null))]);
  }
  if (action === "resume" || action === "retry") {
    enabled = true;
    await chrome.storage.local.set({ enabled });
    launcher.closing = false;
    channel(launcher);
    if (launcher.ready) void scan();
  }
  if (action === "pause" && tabId == null) return;
  const tab = await chrome.tabs.get(tabId);
  // Revoke the old channel before clearing ownership and rediscovering the page.
  if (action === "unlock") {
    await forgetTemporary(tabId);
    await stop(live.get(tabId));
    await setLease(tabId, null);
    await refreshTab(tabId);
  }
  if (action === "connect") {
    excluded.delete(tabId);
    await chrome.storage.session.set({ excluded: [...excluded] });
    await attach(tab);
  }
  if (action === "disconnect" && live.has(tabId)) {
    await setLease(tabId, null);
    await exclude(tabId);
    if (live.has(tabId)) await stop(live.get(tabId));
  }
  const readyCount = [...live.values()].filter(item => item.ready).length;
  const lease = currentLease(tabId);
  return { leaseUntil: lease?.expires, readyCount, total: live.size, enabled, online: !!launcher.ready, connected: !!live.get(tabId)?.ready,
    attached: !!live.get(tabId)?.attached, allowed: allowed(tab.url) && !tab.incognito };
}
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL("popup.html")) return false;
  request(message).then(respond, error => respond({ error: error.message }));
  return true;
});

// Browser-level shortcut. Resuming always requires the extension popup.
chrome.commands?.onCommand.addListener(command => {
  if (command === "pause-control") return request({action:"pause"});
});
