import { unixLock } from "./unix.js";
import { appendFile, mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { createServer } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import path from "node:path";

const MAX_BYTES = 30 * 1024 * 1024;
const logDir = path.resolve(process.env.DJY_LOG_DIR || path.join(import.meta.dirname, "..", "logs"));
const logFile = path.join(logDir, "djy.jsonl");
let queue = Promise.resolve();

function cleanUrl(value) {
  if (typeof value !== "string") return value;
  try { const url = new URL(value); url.username = ""; url.password = ""; url.search = ""; url.hash = ""; return url.href; }
  catch { return "[invalid-url]"; }
}
function safe(value, key = "") {
  const lower = key.toLowerCase();
  if (value == null) return value;
  if (/session|password|secret|cookie|authorization|credential|image|keyboard|^keys$/.test(lower)) return "[redacted]";
  if (/^(connectionid|launcherid|tabid|targetid)$/.test(lower))
    return createHash("sha256").update(String(value)).digest("hex").slice(0, 12);
  if (lower.includes("url")) return cleanUrl(value);
  if (lower.includes("text") || lower.includes("token") || lower.includes("capability")) return "[redacted]";
  if (Array.isArray(value)) return value.slice(0, 20).map(item => safe(item));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).slice(0, 40).map(([k, v]) => [k, safe(v, k)]));
  return value;
}
// Serialize rotation across writers. Unix volumes may take longer to replace a 30 MiB file.
// It carries no messages. A bounded wait prevents diagnostics from blocking input.
const mutex = process.platform !== "win32"
  ? "log-" + createHash("sha256").update(logFile).digest("hex").slice(0,24)
  : "\\\\.\\pipe\\DJY.log." + createHash("sha256").update(logFile.toLowerCase()).digest("hex");
async function appendRecord(record) {
  await mkdir(logDir, { recursive: true });
  let lock;
  for (let i = 0; ; i++) {
    try {
      if (process.platform !== "win32") {
        lock = unixLock(mutex);
        break;
      }
      lock = createServer(socket => socket.destroy());
      await new Promise((resolve, reject) => {
        lock.once("error", reject);
        lock.listen(mutex, resolve);
      });
      break;
    } catch (error) {
      if (!["EADDRINUSE", "EACCES"].includes(error.code) || i >= (process.platform === 'win32' ? 60 : 300)) throw error;
      await sleep(10);
    }
  }
  try {
    await appendFile(logFile, record, "utf8");
    await trim();
  } finally { lock?.close(); }
}
async function trim() {
  const info = await stat(logFile).catch(() => null);
  if (!info || info.size <= MAX_BYTES) return;
  const bytes = await readFile(logFile);
  const tail = bytes.subarray(Math.max(0, bytes.length - MAX_BYTES));
  const start = tail.indexOf(0x0a);
  const kept = start >= 0 ? tail.subarray(start + 1) : tail;
  const temp = logFile + ".tmp-" + process.pid;
  await writeFile(temp, kept);
  await rename(temp, logFile);
}
export function logEvent(event, fields = {}) {
  const record = JSON.stringify({ ts: new Date().toISOString(), event, ...safe(fields) }) + "\n";
  queue = queue.then(() => appendRecord(record)).catch(() => {});
  return queue;
}
export { logFile, MAX_BYTES };
