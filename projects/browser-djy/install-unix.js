// Install for the browser account only, including root-only containers.
import { selectInstallUser } from "./src/install-user.js";
import fs from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import origins from "./origins.json" with { type: "json" };
import { manifests, privateDir, unixLock } from "./src/unix.js";

const root = import.meta.dirname;
const remove = process.argv[2] === "--remove";
if (process.argv.length !== (remove ? 3 : 2) || !["linux","darwin"].includes(process.platform) ||
    Number(process.versions.node.split(".")[0]) < 24)
  throw Error("Run node install-unix.js [--remove] on Linux/macOS with Node 24+");
process.umask(0o077);
selectInstallUser(remove);
if (!remove) fs.accessSync(process.execPath,fs.constants.X_OK);
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
const bin = join(root, "runtime", "unix");
const host = join(bin, "native-host");
// Keep this Native Messaging host name aligned with register.ps1, worker.js and the docs.
const file = "com.djy.bridge";
const plans = [];
const publish = (path, content, mode) => plans.push({path,content,mode});
function replace(path, content, mode) {
  const tmp = path + "." + randomUUID();
  try {
    fs.writeFileSync(tmp, content, {flag:"wx", mode});
    fs.chmodSync(tmp,mode);
    fs.renameSync(tmp, path);
  } finally { fs.rmSync(tmp,{force:true}); }
}
const lock = unixLock("installer");
try {
  if (!remove) {
    privateDir(bin);
    for (const mode of ["cli","mcp","stop","zstop","native-host"]) {
      const native = mode === "native-host";
      const script = join(root, "src", native ? "unix-host.js" : "unix-entry.js");
      const cmd = quote(process.execPath) + " " + (mode === "zstop"
        ? quote(join(root,"dev/zcode/runtime/on-stop.js")) : quote(script) + (native ? "" : " " + mode));
      publish(join(bin,mode), '#!/bin/sh\nexec ' + cmd + ' "$@"\n', 0o700);
    }
    const record = ["# Browser-DJY installation", "Main: " + root, "Node: " + process.execPath,
      "External CLI: " + join(bin,"cli"), "External MCP: " + join(bin,"mcp"),
      "Codex hook: " + join(bin,"stop"), "ZCode hook: " + join(bin,"zstop"),
      "Embedded Codex: " + join(root,"dev/codex/runtime/start.js"),
      "Embedded ZCode: " + join(root,"dev/zcode/runtime/djy-iab.js")].join("\n\n");
    publish(join(bin,"INSTALLATION.md"), record + "\n", 0o600);
    const skill = fs.readFileSync(join(root,"skill/djy/SKILL.md"),"utf8");
    publish(join(bin,"SKILL.md"),skill.replace("<!-- INSTALLATION -->", () => record),0o600);
    console.log("Browser-DJY CLI/MCP and hooks:", bin);
    console.log("Embedded adapters:", join(root,"dev/codex/runtime/start.js"), join(root,"dev/zcode/runtime/djy-iab.js"));
  }
  for (const [browser,path] of Object.entries(manifests(process.platform))) {
    const previous = fs.lstatSync(path,{throwIfNoEntry:false});
    if (previous) {
      if (!previous.isFile()) throw Error("Unexpected manifest type: " + path);
      const old = JSON.parse(fs.readFileSync(path,"utf8"));
      if (old.name !== file) throw Error("Unrelated manifest: " + path);
      if (remove) {
        if (old.path === host) publish(path,null);
        continue;
      }
      if (old.path !== host) publish(path + ".bak-" + randomUUID(),fs.readFileSync(path),0o600);
    }
    if (remove) continue;
    fs.mkdirSync(join(path,".."),{recursive:true});
    publish(path, JSON.stringify({name:file, description:"Browser-DJY",path:host,type:"stdio",
      allowed_origins:["chrome-extension://" + origins[browser] + "/"]},null,2) + "\n", 0o600);
    console.log(browser,path);
  }

  // Preflight both registrations before modifying any file, then undo in reverse on failure.
  for (const plan of plans) {
    const stat = fs.lstatSync(plan.path,{throwIfNoEntry:false});
    if (stat && !stat.isFile()) throw Error("Unexpected target: " + plan.path);
    if (stat) plan.old = {content:fs.readFileSync(plan.path),mode:stat.mode & 0o777};
    fs.accessSync(join(plan.path,".."),fs.constants.W_OK);
  }
  const applied = [];
  try {
    for (const plan of plans) {
      if (plan.content === null) fs.unlinkSync(plan.path);
      else replace(plan.path,plan.content,plan.mode);
      applied.push(plan);
    }
  } catch (error) {
    const errors = [error];
    for (const {path,old} of applied.reverse()) {
      try {
        if (old) replace(path,old.content,old.mode);
        else fs.unlinkSync(path);
      } catch (failure) { errors.push(failure); }
    }
    throw new AggregateError(errors,"Installation failed. Check rollback details.");
  }
  console.log(remove ? "Unregistered" : "Installed");
} finally { lock.close(); }
