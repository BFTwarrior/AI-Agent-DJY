import { socketRoot } from "../src/unix.js";
const pipe = (process.platform === "win32" ? "\\\\.\\pipe\\" : socketRoot()) + "DJY.v10.";
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import ids from "../origins.json" with { type: "json" };
import { execute } from "../src/browser.js";
import { schemas } from "../src/contract.js";

test("explicit targets accept web URLs without credentials", () => {
  const valid = url => schemas.browser_link_open.safeParse({ browser: "edge", url }).success;
  assert.ok(valid("https://cn.tradingview.com/chart/?symbol=NASDAQ%3AAAPL"));
  assert.ok(valid("http://localhost:1421/"));
  assert.ok(valid("https://xiangqi.plyyard.com/zh/board/"));
  for (const url of ["file:///test", "edge://settings", "chrome://settings", "javascript:void(0)",
    "https://foo@www.tradingview.com/chart/"]) assert.equal(valid(url), false);
});

function native(t, browser, origin, extra = {}) {
  const win = process.platform === "win32";
  const target = fileURLToPath(new URL(win ? "../DJY.Host.exe" : "../src/unix-host.js", import.meta.url));
  const child = spawn(win ? target : process.execPath, [...(win ? [] : [target]), "chrome-extension://" + origin + "/"], { windowsHide: true });
  t.after(() => child.stdin.end());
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
  const connectionId = randomUUID();
  const ready = once(child, "frame");
  send({ protocol: 10, connectionId, browser, launcherId: connectionId, url: "http://localhost/", host: extra.url ? new URL(extra.url).hostname : "localhost", ...extra });
  return { child, send, connectionId, ready };
}

test("wrong extension identity is rejected", { timeout: 5000 }, async t => {
  const { child } = native(t, "edge", ids.chrome);
  assert.equal((await once(child, "exit"))[0], 2);
});

test("launcher accepts bulk release without requiring its own lease", async t => {
  const { child, send, connectionId, ready } = native(t, "edge", ids.edge, { host: "launcher" });
  await ready;
  const { connect } = await import("node:net");
  const socket = connect(pipe + connectionId);
  t.after(() => socket.destroy());
  await once(socket, "connect");
  const frame = once(child, "frame");
  const response = once(socket, "data");
  socket.write(JSON.stringify({ manage: "releaseAll", capability: "a".repeat(64) }) + "\n");
  await Promise.race([frame, response]).then(([job]) => {
    assert.equal(job.manage, "releaseAll");
    send({ id: job.id, result: { released: 1, failed: 0 } });
  });
  assert.deepEqual(JSON.parse((await response)[0]).result, { released: 1, failed: 0 });
});

for (const browser of ["edge", "chrome"]) {
  test(browser + " native handshake, wheel guard, single pending job and large reply", { timeout: 8000 }, async t => {
    const { child, send, connectionId, ready } = native(t, browser, ids[browser]);
    assert.equal((await ready)[0].connected, true);
    const list = await execute("browser_link_list", {});
    assert.ok(list.tabs.some(t => t.connectionId === connectionId && t.ready));
    await assert.rejects(execute("browser_link_action", {
      connectionId, input: { action: "wheel", x: 1, y: 2, delta: 120 },
    }), /wheel_requires_opt_in/);
    const frame = once(child, "frame");
    const capture = execute("browser_link_capture", { connectionId });
    const [job] = await frame;
    assert.ok(job.capture);
    await assert.rejects(execute("browser_link_capture", { connectionId }), /link_busy/);
    send({ id: randomUUID(), result: { error: "unexpected" } });
    send({ id: job.id, result: { payload: "x".repeat(1500000) } });
    assert.equal((await capture).payload.length, 1500000);
  });
}

test("a silent extension releases its slot and a late reply cannot finish the next wait", { timeout: 9000 }, async t => {
  const { child, send, connectionId, ready } = native(t, "edge", ids.edge);
  await ready;
  const wait = () => execute("browser_link_action", { connectionId, input: { action: "wait", durationMs: 200 } });
  const first = once(child, "frame");
  const timedOut = assert.rejects(wait(), /link_timeout/);
  const [stale] = await first;
  await timedOut;
  const next = once(child, "frame");
  const retry = wait();
  const [current] = await next;
  send({ id: stale.id, result: { elapsedMs: 999 } });
  send({ id: current.id, result: { elapsedMs: 200 } });
  assert.equal((await retry).elapsedMs, 200);
});

test("rejected and unanswered acquire leave the tab free", { timeout: 10000 }, async t => {
  const launcherId = randomUUID();
  const url = "http://localhost:1421/";
  const launcher = native(t, "edge", ids.edge, { host: "launcher", connectionId: launcherId });
  const tab = native(t, "edge", ids.edge, { launcherId, url });
  await Promise.all([launcher.ready, tab.ready]);
  const acquire = () => execute("browser_link_acquire", { browser: "edge", launcherId, url });
  const ownership = async () => (await execute("browser_link_list", {})).tabs
    .find(item => item.connectionId === tab.connectionId)?.ownership;
  const frame = once(tab.child, "frame");
  const failed = assert.rejects(acquire(), /navigation_changed/);
  const [job] = await frame;
  tab.send({ id: job.id, result: { error: "navigation_changed" } });
  await failed;
  assert.equal(await ownership(), "free");
  await assert.rejects(acquire(), /link_timeout/);
  assert.equal(await ownership(), "free");
});

test("acquire waits for persisted lease, ignores stale replies and fails on lost port", { timeout: 8000 }, async t => {
  const launcherId = randomUUID();
  const url = "http://localhost:1420/";
  const launcher = native(t, "edge", ids.edge, { host: "launcher", connectionId: launcherId });
  const tab = native(t, "edge", ids.edge, { launcherId, url });
  await Promise.all([launcher.ready, tab.ready]);
  const acquire = () => execute("browser_link_acquire", { browser: "edge", launcherId, url });
  const frame = once(tab.child, "frame");
  const failed = assert.rejects(acquire(), /lease_storage_failed/);
  const [job] = await frame;
  const ack = once(tab.child, "frame");
  const success = { id: job.id, result: { reused: true } };
  tab.send(success);
  const [commit] = await ack;
  assert.equal(commit.preparedId, job.id);
  assert.notEqual(commit.id, job.id);
  tab.send(success);
  tab.send({ id: commit.id, result: { error: "lease_storage_failed" } });
  await failed;
  const second = once(tab.child, "frame");
  const lost = assert.rejects(acquire(), /link_closed/);
  const [retry] = await second;
  const committing = once(tab.child, "frame");
  tab.send({ id: retry.id, result: { reused: true } });
  await committing;
  tab.child.stdin.end();
  await lost;
});

test("a same-origin navigation updates exact matching while retaining the native connection", {timeout: 8000}, async t => {
  const launcherId = randomUUID();
  const tab = native(t, "edge", ids.edge, {launcherId, url:"https://example.org/old"});
  await tab.ready;
  const {connect} = await import("node:net");
  const probe = matchUrl => new Promise((resolve,reject) => {
    const socket = connect(pipe + tab.connectionId);
    socket.on("error",reject);
    socket.on("connect", () => socket.write(JSON.stringify({
      list:true, launcherId, matchUrl, capability:"a".repeat(64),
    }) + "\n"));
    let result = "";
    socket.on("data", chunk => { result += chunk; });
    socket.on("end", () => resolve(JSON.parse(result)));
  });
  const url = "https://example.org/current?mode=1";
  tab.send({id:"00000000-0000-0000-0000-000000000000",tabUrl:url});
  for (let i = 0; i < 20 && !(await probe(url)).ready; i++)
    await new Promise(resolve => setTimeout(resolve,20));
  assert.equal((await probe(url)).connectionId,tab.connectionId);
  assert.equal((await probe("https://example.org/old")).error,"wrong_target");
  tab.send({id:"00000000-0000-0000-0000-000000000000",tabUrl:"https://example.com/elsewhere"});
  assert.equal((await probe("https://example.com/elsewhere")).error,"wrong_target");
});
