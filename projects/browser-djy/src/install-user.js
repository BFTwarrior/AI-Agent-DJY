import { manifests } from "./unix.js";
import { userInfo, homedir } from "node:os";
import { statSync } from "node:fs";
import { dirname, resolve, isAbsolute, join } from "node:path";
import { execFileSync } from "node:child_process";

// Never infer an account from HOME or USER when sudo supplied a numeric identity.
export function installTarget(uid, {SUDO_UID, SUDO_GID, SUDO_USER}) {
  if (uid !== 0 || [SUDO_UID,SUDO_GID,SUDO_USER].every(v => v === undefined)) return null;
  const valid = v => /^(0|[1-9]\d{0,9})$/.test(v) && Number(v) < 4294967295;
  if (!valid(SUDO_UID) || !valid(SUDO_GID) || !SUDO_USER || SUDO_USER.startsWith("-") ||
      (SUDO_UID === "0") !== (SUDO_USER === "root")) throw Error("invalid_sudo_identity");
  if (SUDO_UID === "0") return null;
  return {uid:Number(SUDO_UID),gid:Number(SUDO_GID),name:SUDO_USER};
}

// Missing XDG directories are allowed only below a root-owned parent.
// Root installs also guard ~/.djy, native manifests and Main/runtime/unix.
function rootPath(path) {
  if (!isAbsolute(path)) throw Error("expected_absolute_path");
  let current = resolve(path);
  for (;;) {
    const st = statSync(current,{throwIfNoEntry:false});
    if (st && (!st.isDirectory() || st.uid !== 0 || ((st.mode & 0o002) && !(st.mode & 0o1000))))
      throw Error("unsafe_root_directory: " + current);
    if (current === dirname(current)) return;
    current = dirname(current);
  }
}

export function selectInstallUser(remove) {
  const target = installTarget(process.getuid(),process.env);
  if (target) {
    const id = flag => execFileSync("/usr/bin/id",[flag,target.name],{encoding:"utf8"}).trim();
    if (id("-u") !== String(target.uid) || id("-g") !== String(target.gid))
      throw Error("invalid_sudo_identity");
    // Drop supplementary groups and root credentials before creating even the installer lock.
    process.initgroups(target.name,target.gid);
    process.setgid(target.gid);
    process.setuid(target.uid);
    const account = userInfo();
    if (account.uid !== target.uid || process.geteuid() !== target.uid ||
        process.getegid() !== target.gid || account.username !== target.name)
      throw Error("sudo_drop_failed");
    process.env.HOME = account.homedir;
    process.env.USER = process.env.LOGNAME = account.username;
    delete process.env.XDG_CONFIG_HOME;
    console.error("Browser-DJY: using original sudo account " + account.username);
  } else if (process.getuid() === 0) {
    console.error("WARNING: Browser-DJY is installing or removing per-user files as root. " +
      "Use a trusted private Main and a root-owned HOME. Browser sandbox settings are unchanged.");
    const home = homedir();
    rootPath(home);
    rootPath(join(home,".djy"));
    const candidates = manifests(process.platform);
    for (const path of Object.values(candidates)) rootPath(dirname(path));
    if (!remove) rootPath(join(import.meta.dirname,"../runtime/unix"));
  }
}
