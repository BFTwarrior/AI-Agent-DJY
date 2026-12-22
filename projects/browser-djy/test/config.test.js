import test from "node:test";
import assert from "node:assert/strict";
import {
  browserNames,
  createSlotConfig,
  normalizeBrowserName,
  resolveBrowserExecutable,
} from "../src/config.js";

test("supports Edge and Chrome with deterministic slot isolation", () => {
  assert.deepEqual(browserNames, ["edge", "chrome"]);
  assert.equal(normalizeBrowserName("EDGE"), "edge");
  assert.equal(normalizeBrowserName("chrome"), "chrome");
  const edge = createSlotConfig({ browser: "edge", slot: 2, runtimeDir: "D:/Codex/runtime" });
  const chrome = createSlotConfig({ browser: "chrome", slot: 2, runtimeDir: "D:/Codex/runtime" });
  assert.equal(edge.port, 0);
  assert.equal(chrome.port, 0);
  assert.notEqual(chrome.stateFile, edge.stateFile);
  assert.notEqual(edge.profileDir, chrome.profileDir);
  assert.match(edge.dir, /edge[\\/]slot-2$/);
  assert.match(chrome.dir, /chrome[\\/]slot-2$/);
});

test("rejects invalid browser and slot values", () => {
  assert.throws(() => normalizeBrowserName("firefox"), /browser_not_supported/);
  assert.throws(() => createSlotConfig({ browser: "edge", slot: -1 }), /invalid_agent_slot/);
  assert.throws(() => createSlotConfig({ browser: "edge", slot: 32 }), /invalid_agent_slot/);
});

test("explicit executable wins over platform defaults", () => {
  assert.equal(
    resolveBrowserExecutable("edge", { DJY_EDGE_EXECUTABLE: "C:/test/msedge.exe" }, "win32"),
    "C:/test/msedge.exe",
  );
});

test("the current executable override takes precedence, with a fallback for upgrades", () => {
  const env = { MARKETX_EDGE_EXECUTABLE: "C:/prior/msedge.exe" };
  assert.equal(resolveBrowserExecutable("edge", env, "win32"), "C:/prior/msedge.exe");
  env.DJY_EDGE_EXECUTABLE = "C:/new/msedge.exe";
  assert.equal(resolveBrowserExecutable("edge", env, "win32"), "C:/new/msedge.exe");
});

test("Edge launch handoff closes the isolated browser if PID lookup fails", async () => {
  const {finishLaunch} = await import("../src/session.js");
  const calls = [];
  const connection = {async send(method) {
    calls.push(method);
    if (method === "Browser.getVersion") return {product:"Edg/159"};
    if (method === "SystemInfo.getProcessInfo") return {processInfo:[]};
  }};
  await assert.rejects(finishLaunch(connection,{browser:"edge"},{}), /browser_pid_unavailable/);
  assert.deepEqual(calls,["Browser.getVersion","SystemInfo.getProcessInfo","Browser.close"]);
});

test("stable channel executable and native host locations", async () => {
  const { manifests } = await import("../src/unix.js");
  const home = "/Users/Test User";
  const mac = manifests("darwin",home);
  const linux = manifests("linux","/home/test","");
  const suffix = "/NativeMessagingHosts/com.djy.bridge.json";
  assert.equal(mac.edge, home + "/Library/Application Support/Microsoft Edge" + suffix);
  assert.equal(mac.chrome, home + "/Library/Application Support/Google/Chrome" + suffix);
  assert.equal(linux.edge, "/home/test/.config/microsoft-edge" + suffix);
  assert.equal(linux.chrome, "/home/test/.config/google-chrome" + suffix);
  assert.equal(resolveBrowserExecutable("edge", {}, "darwin"),"/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge");
  assert.equal(resolveBrowserExecutable("chrome", {}, "darwin"),"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
  assert.equal(resolveBrowserExecutable("edge", {}, "linux"), "microsoft-edge");
  assert.equal(resolveBrowserExecutable("chrome", {}, "linux"), "google-chrome");
});

test("Unix slot and log mutex excludes live owners and recovers after SIGKILL",
  {skip:process.platform === "win32"}, async () => {
    const {unixLock} = await import("../src/unix.js");
    const {spawn} = await import("node:child_process");
    const {once} = await import("node:events");
    const name = "crash-test-" + process.pid;
    const module = new URL("../src/unix.js",import.meta.url).href;
    const child = spawn(process.execPath,["--input-type=module","-e",
      "import {unixLock} from " + JSON.stringify(module) + ";unixLock(" + JSON.stringify(name) +
      "); console.log('ready');setInterval(()=>{},1000);"]);
    try {
      await once(child.stdout,"data");
      assert.throws(()=>unixLock(name),/lock_busy/);
    } finally {
      const done = once(child,"exit");
      child.kill("SIGKILL");
      await done;
    }
    const lock = unixLock(name);
    lock.close();
  });

test("installer distinguishes a direct login, root, root sudo and an originating user", async () => {
  const {installTarget} = await import("../src/install-user.js");
  const sudo = {SUDO_UID:"1000",SUDO_GID:"100",SUDO_USER:"alice"};
  assert.equal(installTarget(42,sudo),null);
  assert.equal(installTarget(0,{}),null);
  assert.equal(installTarget(0,{SUDO_UID:"0",SUDO_GID:"0",SUDO_USER:"root"}),null);
  assert.deepEqual(installTarget(0,sudo),{uid:1000,gid:100,name:"alice"});
  for (const bad of [{SUDO_USER:"alice"},{...sudo,SUDO_UID:"0"},{...sudo,SUDO_GID:"-1"},
    {...sudo,SUDO_UID:"4294967295"},{...sudo,SUDO_USER:"root"}])
    assert.throws(()=>installTarget(0,bad),/invalid_sudo_identity/);
});
