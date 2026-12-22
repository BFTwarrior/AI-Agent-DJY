import test, { after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import origins from "../origins.json" with { type: "json" };

const root = fileURLToPath(new URL("..", import.meta.url));
const logDir = join(root, "runtime", "reconnect-" + randomUUID());
process.env.DJY_LOG_DIR = logDir;
const [{ execute }, { owner }, { logFile }] = await Promise.all([
  import("../src/browser.js"), import("../src/identity.js"), import("../src/log.js"),
]);
after(() => rm(logDir, { recursive: true, force: true }));

function native(t, browser, extra = {}) {
  const connectionId = extra.connectionId ?? randomUUID();
  const win = process.platform === "win32";
  const target = fileURLToPath(new URL(win ? "../DJY.Host.exe" : "../src/unix-host.js", import.meta.url));
  const child = spawn(win ? target : process.execPath, [...(win ? [] : [target]), "chrome-extension://" + origins[browser] + "/"], {
    windowsHide: true,
  });
  let bytes = Buffer.alloc(0);
  child.stdout.on("data", chunk => {
    bytes = Buffer.concat([bytes, chunk]);
    while (bytes.length >= 4 && bytes.length >= 4 + bytes.readUInt32LE()) {
      const size = bytes.readUInt32LE();
      child.emit("frame", JSON.parse(bytes.subarray(4, size + 4)));
      bytes = bytes.subarray(size + 4);
    }
  });
  const send = message => {
    const data = Buffer.from(JSON.stringify(message));
    const header = Buffer.alloc(4);
    header.writeUInt32LE(data.length);
    child.stdin.write(Buffer.concat([header, data]));
  };
  const ready = once(child, "frame");
  t.after(() => child.stdin.end());
  send({ protocol: 10, connectionId, browser, launcherId: connectionId, url: "http://localhost/", host: extra.url ? new URL(extra.url).hostname : "localhost", ...extra });
  return { child, send, connectionId, ready };
}

function wireTab(tab) {
  const state = { acquisitions: 0, inputs: 0 };
  tab.child.on("frame", job => {
    if (job.connected && job.protocol === 10) return;
    if (job.commitLease) {
      tab.send({ id: job.id, result: { committed: true } });
    } else if (job.acquire) {
      state.acquisitions++;
      tab.send({ id: job.id, result: {
        browser: "edge", connectionId: tab.connectionId, host: "localhost", ready: true, reused: true,
      } });
    } else if (job.input) {
      state.inputs++;
      tab.send({ id: job.id, result: { action: job.input.action } });
    } else {
      tab.send({ id: job.id, result: { error: "unexpected_job" } });
    }
  });
  return state;
}

function launcherFor(t, onRecover) {
  const launcher = native(t, "edge", { host: "launcher" });
  const state = { opens: 0, recoveries: 0 };
  launcher.child.on("frame", async job => {
    if (job.connected && job.protocol === 10) return;
    if (job.manage === "recover") {
      state.recoveries++;
      const result = await onRecover(job);
      launcher.send({ id: job.id, result });
    } else if (job.open) {
      state.opens++;
      launcher.send({ id: job.id, result: { error: "unexpected_open" } });
    } else {
      launcher.send({ id: job.id, result: { error: "unexpected_job" } });
    }
  });
  return { ...launcher, state };
}

test("same-session concurrent and repeated acquire reuse one exact tab", async t => {
  const url = "https://example.org/reconnect-same?secret=one#private";
  const launcher = launcherFor(t, async () => ({ error: "unexpected_recover" }));
  await launcher.ready;
  const tab = native(t, "edge", { launcherId: launcher.connectionId, url });
  const counts = wireTab(tab);
  await tab.ready;

  const args = { browser: "edge", launcherId: launcher.connectionId, url };
  const [first, concurrent] = await Promise.all([
    execute("browser_link_acquire", args), execute("browser_link_acquire", args),
  ]);
  const repeated = await execute("browser_link_open", {...args, temporary:true});

  assert.equal(first.connectionId, tab.connectionId);
  assert.equal(concurrent.connectionId, first.connectionId);
  assert.equal(repeated.connectionId, first.connectionId);
  assert.equal(counts.acquisitions, 2);
  assert.equal(launcher.state.opens, 0);
  assert.equal(launcher.state.recoveries, 0);
});

test("a stale owned ID reconnects to the same tab without replaying input", async t => {
  const url = "https://example.org/reconnect-owned?secret=two#private";
  let restored;
  let restoredCounts;
  const launcher = launcherFor(t, async job => {
    assert.equal(job.url, url);
    restored = native(t, "edge", {
      launcherId: launcher.connectionId, url, owner, expires: Date.now() + 600000,
    });
    restoredCounts = wireTab(restored);
    await restored.ready;
    return { browser: "edge", connectionId: restored.connectionId, host: "localhost", ready: true, reused: true };
  });
  await launcher.ready;
  const old = native(t, "edge", {
    launcherId: launcher.connectionId, url, owner, expires: Date.now() + 600000,
  });
  wireTab(old);
  await old.ready;
  const args = { browser: "edge", launcherId: launcher.connectionId, url };
  const initial = await execute("browser_link_acquire", args);
  assert.equal(initial.connectionId, old.connectionId);

  const oldExit = once(old.child, "exit");
  old.child.stdin.end();
  await oldExit;

  const recovered = await execute("browser_link_acquire", args);
  assert.equal(recovered.connectionId, restored.connectionId);
  assert.notEqual(recovered.connectionId, old.connectionId);
  assert.equal(launcher.state.recoveries, 1);
  assert.equal(launcher.state.opens, 0);

  await assert.rejects(execute("browser_link_action", {
    connectionId: old.connectionId, input: { action: "type", text: "send once" },
  }), /link_closed/);
  assert.equal(restoredCounts.inputs, 0);
  await execute("browser_link_action", {
    connectionId: recovered.connectionId, input: { action: "type", text: "send once" },
  });
  assert.equal(restoredCounts.inputs, 1);
});

test("an unconfirmed old lease fails closed instead of opening another tab", async t => {
  const url = "https://example.org/reconnect-unconfirmed?secret=three#private";
  const launcher = launcherFor(t, async () => ({ error: "no_owned_tab" }));
  await launcher.ready;
  const old = native(t, "edge", {
    launcherId: launcher.connectionId, url, owner, expires: Date.now() + 600000,
  });
  wireTab(old);
  await old.ready;
  const args = { browser: "edge", launcherId: launcher.connectionId, url };
  await execute("browser_link_acquire", args);

  const oldExit = once(old.child, "exit");
  old.child.stdin.end();
  await oldExit;

  await assert.rejects(execute("browser_link_acquire", args), /link_reconnect_unconfirmed/);
  assert.equal(launcher.state.recoveries, 1);
  assert.equal(launcher.state.opens, 0);
});

test("lifecycle logs contain no query, fragment, or connection identifiers", async () => {
  const raw = await readFile(logFile, "utf8");
  assert.match(raw, /link_acquire_start/);
  assert.match(raw, /link_reconnect_ok/);
  assert.doesNotMatch(raw, /secret=one|secret=two|secret=three|#private/);
  assert.doesNotMatch(raw, /[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/i);
});
