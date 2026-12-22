import { randomUUID } from "node:crypto";
import { readdirSync, renameSync, unlinkSync, rmdirSync, readFileSync, writeFileSync, linkSync } from "node:fs";
import { mkdirSync, lstatSync } from "node:fs";
import { posix as paths } from "node:path";
import { homedir } from "node:os";

export function privateDir(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = lstatSync(dir);
  if (!st.isDirectory() || st.uid !== process.getuid() || (st.mode & 0o077))
    throw Error("Expected a private user directory (0700): " + dir);
  return dir;
}

// Private state lives under ~/.djy. The short /tmp/djy-<private-id> socket directory
// stays stable across GUI/shell environments and below Darwin's socket path limit.
let root;
export function socketRoot() {
  if (root) return root;
  const dir = privateDir(paths.join(homedir(), ".djy"));
  const file = paths.join(dir,"ipc-id");
  if (!lstatSync(file,{throwIfNoEntry:false})) {
    const tmp = file + "." + randomUUID();
    writeFileSync(tmp, randomUUID().replaceAll("-",""), {flag:"wx",mode:0o600});
    try { linkSync(tmp,file); }
    catch (e) { if (e.code !== "EEXIST") throw e; }
    finally { unlinkSync(tmp); }
  }
  const id = readFileSync(file,"utf8");
  if (!/^[a-f0-9]{32}$/.test(id)) throw Error("invalid_ipc_id");
  root = privateDir("/tmp/djy-" + id) + "/";
  return root;
}

// Rename a nonempty directory atomically. Each owner removes only its unique marker.
// Even competing stale-lock collectors cannot unlink the next owner's marker.
export function unixLock(name) {
  const target = socketRoot() + name;
  const marker = process.pid + "-" + randomUUID();
  const candidate = socketRoot() + marker;
  const busy = () => Object.assign(Error("lock_busy"),{code:"EADDRINUSE"});
  function drop(dir, entry) {
    try { unlinkSync(paths.join(dir,entry)); }
    catch (e) { if (e.code !== "ENOENT") throw e; }
    try { rmdirSync(dir); }
    catch (e) { if (!["ENOENT","ENOTEMPTY","EEXIST"].includes(e.code)) throw e; }
  }
  const stat = lstatSync(target,{throwIfNoEntry:false});
  if (stat) {
    if (!stat.isDirectory()) throw busy();
    let files;
    try { files = readdirSync(target); }
    catch (e) { if (e.code !== "ENOENT") throw e; }
    for (const entry of files || []) {
      const match = /^([1-9][0-9]*)-[a-f0-9-]{36}$/.exec(entry);
      if (!match) throw busy();
      try { process.kill(Number(match[1]),0); throw busy(); }
      catch (e) { if (e.code !== "ESRCH") throw busy(); }
      drop(target,entry);
    }
  }
  mkdirSync(candidate,{mode:0o700});
  try {
    writeFileSync(paths.join(candidate,marker),"",{flag:"wx",mode:0o600});
    renameSync(candidate,target);
  } catch (e) {
    drop(candidate,marker);
    if (["EEXIST","ENOTEMPTY"].includes(e.code)) throw busy();
    throw e;
  }
  return {close:() => drop(target,marker)};
}

export function manifests(platform, home = homedir(), config = process.env.XDG_CONFIG_HOME) {
  const mac = platform === "darwin";
  const base = mac ? paths.join(home, "Library/Application Support") : config && paths.isAbsolute(config) ? config : paths.join(home, ".config");
  const file = dir => paths.join(base, dir, "NativeMessagingHosts/com.djy.bridge.json");
  return { edge: file(mac ? "Microsoft Edge" : "microsoft-edge"),
    chrome: file(mac ? "Google/Chrome" : "google-chrome") };
}
