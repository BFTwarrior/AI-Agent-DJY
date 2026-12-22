import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";

export const hostName = basename(fileURLToPath(new URL("../", import.meta.url)));
export function embeddedDirectory() {
  return join(fileURLToPath(new URL("../../../runtime/", import.meta.url)), hostName + "-iab", process.env.NODE_TEST_CONTEXT ? "test-" + process.pid : "");
}

const digest = value => createHash("sha256").update(String(value)).digest("hex");

// One shared writable directory per installation, including fresh ZCode JS kernels.
// A short queue protects lookup + acquisition + the whole action from concurrent release.
export async function withLeases(env, work) {
  const id = env.sessionId ?? (process.env.CLAUDE_SESSION_ID?.trim() || process.env.ZCODE_SESSION_ID?.trim() ||
    process.env.DJY_SESSION_ID?.trim());
  if (typeof id !== "string" || !id.trim()) throw Error("missing_session");
  const owner = digest(id.trim());
  const dir = env.stateDir || embeddedDirectory();
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const lock = join(dir, "busy");
  const file = join(dir, "leases.json");
  for (let i = 0; ; i++) {
    try { await writeFile(lock, String(process.pid), { flag: "wx" }); break; }
    catch (e) {
      if (e.code !== "EEXIST") throw e;
      // If a previous kernel crashed, report only after the OS confirms its PID is gone.
      if (i === 0) {
        const pid = Number(await readFile(lock, "utf8").catch(() => ""));
        if (Number.isSafeInteger(pid) && pid > 0) {
          try { process.kill(pid, 0); }
          catch (err) { if (err.code === "ESRCH") throw Error("stale_lock"); }
        }
      }
      if (i >= (env.stopHook ? 320 : 80)) throw Error("link_busy");
      await sleep(25);
    }
  }
  try {
    const data = JSON.parse(await readFile(file, "utf8").catch(e => {
      if (e.code === "ENOENT") return "{}";
      throw e;
    }));
    for (const key of Object.keys(data)) if (data[key].expires <= Date.now()) delete data[key];
    const save = async () => {
      const temp = file + "." + randomUUID();
      await writeFile(temp, JSON.stringify(data), { mode: 0o600 });
      await rename(temp, file);
    };
    const status = key => !(data[digest(key)]?.expires > Date.now()) ? "free" : data[digest(key)].owner === owner ? "mine" : "occupied";
    const require = key => {
      if (status(key) !== "mine") throw Error(status(key) === "occupied" ? "tab_owned_by_other" : "not_owner");
      return data[digest(key)].urlHash;
    };
    return await work({
      status, require, matches: (key, url) => require(key) === digest(url),
      sameOrigin(key, url) {
        const exact = require(key) === digest(url);
        return exact || data[digest(key)].originHash === digest(new URL(url).origin);
      },
      pending(key, url) {
        const entry = data[digest(key)];
        return entry?.owner === owner && entry.pending === digest(url) && entry.until > Date.now();
      },
      created(key, url) {
        const lease = data[digest(key)];
        if (status(key) !== "mine" || lease.created !== digest(url)) return null;
        return {temporary:lease.temporary};
      },
      async claim(key, url, opening = false, temporary = false, completed = false) {
        if (status(key) === "occupied") throw Error("tab_owned_by_other");
        const created = status(key) === "mine" ? data[digest(key)].created : null;
        const old = data[digest(key)];
        data[digest(key)] = { owner, urlHash: digest(url), originHash: digest(new URL(url).origin), expires: Date.now() + 900000 };
        if (!opening && (completed && old?.pending && old.owner === owner || created === digest(url))) {
          Object.assign(data[digest(key)], {created:digest(url), temporary:old.temporary});
        }
        if (opening) Object.assign(data[digest(key)], {temporary, pending:digest(url), until: Date.now()+45000});
        await save();
      },
      async release(key) { require(key); delete data[digest(key)]; await save(); },
      async releaseAll() {
        const owned = Object.keys(data).filter(key => data[key].owner === owner);
        for (const key of owned) delete data[key];
        if (owned.length) await save();
        return owned.length;
      },
    });
  } finally { await unlink(lock); }
}
