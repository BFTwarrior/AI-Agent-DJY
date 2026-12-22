// Protocol 10. Each extension port owns a separate process and private Unix socket.
import { createServer } from "node:net";
import { createHash, randomUUID } from "node:crypto";
import { endianness } from "node:os";
import { once } from "node:events";
import { lstatSync, unlinkSync } from "node:fs";
import origins from "../origins.json" with { type: "json" };
import { socketRoot } from "./unix.js";
import { allowed } from "./policy.js";

process.umask(0o077);
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const token = /^[a-f0-9]{64}$/;
let meta, url, lease, pending, server;
const send = message => {
  const body = Buffer.from(JSON.stringify(message));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length);
  process.stdout.write(Buffer.concat([header, body]));
};
const reply = (socket, body) => socket.end(JSON.stringify(body) + "\n");

function forward(job, timeout) {
  const id = randomUUID();
  pending.id = id;
  pending.timer = setTimeout(() => {
    if (pending?.id !== id) return;
    // An unacknowledged commit may be durable. Keep ownership until reconnect or expiry.
    if (pending.acquire && !pending.prepared) lease = pending.previous;
    reply(pending.socket, {error:"link_timeout"});
    pending = null;
  }, timeout);
  send({...job, id});
}

function dispatch(socket, job) {
  const fail = error => reply(socket, {error});
  if (typeof job?.capability !== "string" || !token.test(job.capability)) return fail("missing_session");
  const caller = createHash("sha256").update(job.capability).digest("hex");
  delete job.capability;
  const {host, launcherId, browser} = meta;
  const launcher = host === "launcher";
  if ("matchUrl" in job && (launcher || job.matchUrl !== url || job.launcherId !== launcherId))
    return fail("wrong_target");
  const now = Date.now();
  if (!pending && lease?.expires <= now) lease = null;
  const other = lease && lease.owner !== caller;
  if (job.list) return reply(socket, other ? {browser, host, ownership:"occupied", ready:false}
    : {...meta, ready:!pending, ownership:lease ? "mine" : "free"});
  if (other) return fail("tab_owned_by_other");
  if (pending) return fail("link_busy");
  if (launcher !== !!(job.open || job.manage) || job.commitLease || job.connected) return fail("wrong_channel");
  const releasing = !!(job.release || job.disconnect);
  if ((releasing || job.recover) && !lease) return fail("not_owner");
  const wait = job.input?.action === "wait";
  const probe = wait && !job.capture && !job.steps && !job.acquire && !releasing;
  pending = {socket, previous:lease, acquire:!launcher && job.acquire, releasing};
  const grant = {owner:caller, expires:now + 900000};
  if (!launcher && !probe && !releasing) lease = grant;
  const duration = job.input?.durationMs;
  const timedWait = wait && Number.isInteger(duration) && duration > 0 && duration <= 30000;
  forward({...job, owner:null, expires:0, ...(launcher ? grant : lease)},
    pending.acquire ? 5000 : timedWait ? duration + 4000 : 44000);
}

function receive(message) {
  if (message.id === "00000000-0000-0000-0000-000000000000") {
    if (url && allowed(message.tabUrl) && new URL(url).origin === new URL(message.tabUrl).origin)
      url = message.tabUrl;
    return;
  }
  if (!pending || message.id !== pending.id) return;
  const {result} = message;
  if (result?.unclaimed || ((pending.acquire || pending.releasing) && (!result || result.error))) {
    lease = pending.previous;
  } else if (pending.acquire) {
    if (!pending.prepared) {
      pending.prepared = message;
      clearTimeout(pending.timer);
      return forward({preparedId:message.id, commitLease:true, ...lease}, 5000);
    }
    if (!result.committed) return;
    message = pending.prepared;
  } else if (pending.releasing && (result?.released || result?.disconnected)) lease = null;
  clearTimeout(pending.timer);
  reply(pending.socket, message);
  pending = null;
}

function accept(socket) {
  socket.on("error", () => socket.destroy());
  socket.setTimeout(5000, () => socket.destroy());
  let raw = "";
  socket.setEncoding("utf8");
  socket.on("data", chunk => {
    raw += chunk;
    if (Buffer.byteLength(raw) > 512 * 1024) return socket.destroy();
    if (!raw.includes("\n")) return;
    socket.pause();
    socket.setTimeout(0);
    try { dispatch(socket, JSON.parse(raw)); }
    catch { socket.destroy(); }
  });
}

async function start(hello) {
  const {browser, host, connectionId, launcherId, bridgeVersion, owner, expires} = hello;
  if (hello.protocol !== 10 || !Object.hasOwn(origins, browser) ||
      process.argv[2] !== "chrome-extension://" + origins[browser] + "/" ||
      !uuid.test(connectionId) || !uuid.test(launcherId)) throw Error("invalid_hello");
  if (host !== "launcher") {
    url = hello.url;
    if (!allowed(url) || new URL(url).hostname !== host) throw Error("invalid_url");
    if (owner != null) {
      if (!token.test(owner) || !Number.isSafeInteger(expires)) throw Error("invalid_lease");
      lease = {owner, expires};
    }
  }
  meta = {browser, host, launcherId, bridgeVersion, connectionId};
  const path = socketRoot() + "DJY.v10." + connectionId;
  server = createServer(accept);
  server.maxConnections = 16;
  server.listen(path);
  await once(server, "listening");
  const inode = lstatSync(path).ino;
  process.on("exit", () => {
    if (lstatSync(path, {throwIfNoEntry:false})?.ino === inode) unlinkSync(path);
  });
  send({connected:true, protocol:10});
}

for (const signal of ["SIGINT","SIGTERM","SIGHUP"]) process.on(signal, () => process.exit(0));
// Frames may be fragmented or coalesced. Allocate once per bounded frame.
try {
  if (endianness() !== "LE") throw Error("unsupported_architecture");
  let header = true, buffer = Buffer.alloc(4), offset = 0;
  for await (let chunk of process.stdin) {
    while (chunk.length) {
      const n = chunk.copy(buffer, offset);
      offset += n;
      chunk = chunk.subarray(n);
      if (offset !== buffer.length) continue;
      offset = 0;
      if (header) {
        const size = buffer.readUInt32LE();
        if (!size || size > 64000000) throw Error("invalid_length");
        buffer = Buffer.allocUnsafe(size);
      } else {
        const message = JSON.parse(buffer.toString("utf8"));
        if (!meta) await start(message);
        else receive(message);
        buffer = Buffer.alloc(4);
      }
      header = !header;
    }
  }
  process.exit(0);
} catch { process.exit(2); }
