// Run only with an isolated HOME and no live extensions. No browser is started.
import {spawn, execFile} from "node:child_process";
import {promisify} from "node:util";
import {once} from "node:events";
import {rmSync,readFileSync, existsSync, statSync} from "node:fs";
import {randomUUID} from "node:crypto";
import {createInterface} from "node:readline";
import {join} from "node:path";
import assert from "node:assert/strict";
import {manifests, socketRoot} from "../src/unix.js";
import origins from "../origins.json" with {type:"json"};
const run = promisify(execFile);
const bin = join(import.meta.dirname,"../runtime/unix");
const children = [];
const session = randomUUID();
const sessionPath = join(process.env.HOME,randomUUID());
const env = {...process.env, DJY_SESSION_ID:session, CLAUDE_SESSION_ID:session};
const url = "https://example.org/fixture";
const launcherId = randomUUID();
const connectionId = randomUUID();
if (!process.env.DJY_ISOLATED_TEST) throw Error("Set DJY_ISOLATED_TEST only in a disposable account");
const watchdog = setTimeout(() => process.exit(1),60000);
let owner, commits=0, releases=0;
async function channel(browser,host,id) {
  const path = manifests(process.platform)[browser];
  const manifest = JSON.parse(readFileSync(path));
  assert.deepEqual(manifest.allowed_origins,["chrome-extension://" + origins[browser] + "/"]);
  const child = spawn(manifest.path,manifest.allowed_origins,{stdio:["pipe","pipe","inherit"]});
  children.push(child);
  const post = msg => {
    const body = Buffer.from(JSON.stringify(msg));
    const size = Buffer.alloc(4);
    size.writeUInt32LE(body.length);
    child.stdin.write(size);
    child.stdin.write(body);
  };
  let raw = Buffer.alloc(0);
  child.stdout.on("data",chunk => {
    raw = Buffer.concat([raw,chunk]);
    while (raw.length >= 4 && raw.length >= raw.readUInt32LE()+4) {
      const n = raw.readUInt32LE()+4;
      const job = JSON.parse(raw.subarray(4,n));
      raw = raw.subarray(n);
      assert.equal(job.capability,undefined);
      if (job.connected) { child.emit("ready"); continue; }
      let result;
      if (job.acquire) result={connectionId, browser, host, url, reused:true};
      else if (job.commitLease) { owner=job.owner; commits++; result={committed:true}; }
      else if (job.manage==="releaseAll") {
        if (job.owner === owner) releases++;
        result={released:Number(job.owner===owner),failed:0};
      } else if (job.release) result={released:true};
      else if (job.capture) result={pointerInImage:!job.hidePointer};
      else throw Error("unexpected job");
      post({id:job.id,result});
    }
  });
  const ready = once(child,"ready");
  post({protocol:10,browser,host,url,connectionId:id,launcherId:host==="launcher"?id:launcherId});
  await ready;
}
async function cli(command,opts={},args=[]) {
  const child = run(join(bin,"cli"),args,{env:{...env,...opts}});
  child.child.stdin.end(JSON.stringify(command)+"\n");
  return JSON.parse((await child.catch(e=>e)).stdout);
}
try {
  // Fail the second manifest write/removal and verify the first was restored byte-for-byte.
  const paths = manifests(process.platform);
  const original = readFileSync(paths.edge);
  const installer = new URL("../install-unix.js",import.meta.url).href;
  for (const method of ["renameSync","unlinkSync"]) {
    const fault = [
      'import fs from "node:fs";',
      'const key = ' + JSON.stringify(method) + ';',
      'const original = fs[key];',
      'fs[key] = (...args) => { if(args.at(-1) === ' + JSON.stringify(paths.chrome) +
      ') throw Error("fixture_failure"); return original(...args); };',
      'if(key === "unlinkSync") process.argv.push("--remove");',
      'await import(' + JSON.stringify(installer) + ');'
    ].join("\n");
    await assert.rejects(run(process.execPath,["--input-type=module","-e",fault,"installer"]),
      error => error.stderr.includes("Installation failed") && error.stderr.includes("fixture_failure"));
    assert.deepEqual(readFileSync(paths.edge),original);
  }
  assert.equal((await cli({command:"link_list"})).result.launchers.length,0);
  await channel("edge","launcher",launcherId);
  await channel("edge","example.org",connectionId);
  await channel("chrome","launcher",randomUUID());
  const acquire = {command:"link_acquire",browser:"edge",url,launcherId,existingOnly:true};
  const capture = {command:"link_capture",connectionId};
  assert.equal((await cli(acquire)).result.connectionId,connectionId);
  assert.equal((await cli(acquire)).result.connectionId,connectionId);
  assert.equal(commits,2);
  assert.equal((await cli(capture,{DJY_SESSION_ID:randomUUID()})).error,"tab_owned_by_other");
  assert.equal((await cli(capture)).result.pointerInImage,true);
  const mcp = spawn(join(bin,"mcp"),[],{env,stdio:["pipe","pipe","inherit"]});
  children.push(mcp);
  const lines = createInterface({input:mcp.stdout})[Symbol.asyncIterator]();
  const rpc = async (id,method,params) => {
    mcp.stdin.write(JSON.stringify({jsonrpc:"2.0",id,method,params})+"\n");
    if (id) return JSON.parse((await lines.next()).value).result;
  };
  assert.equal((await rpc(1,"initialize",{protocolVersion:"2025-06-18",capabilities:{},clientInfo:{name:"fixture",version:"1"}})).serverInfo.name,"Browser-DJY");
  await rpc(undefined,"notifications/initialized",{});
  const result = await rpc(2,"tools/call",{name:"browser_link_capture",arguments:{connectionId,hidePointer:true}});
  assert.equal(result.structuredContent.pointerInImage,false);
  for (const hook_event_name of ["Interrupt","Stop","SessionEnd"]) {
    const h = run(join(bin,"stop"),[],{env:{...env,DJY_SESSION_ID:randomUUID()}});
    h.child.stdin.end(JSON.stringify({hook_event_name,session_id:session}));
    await h;
  }
  await run(join(bin,"zstop"),[],{env});
  assert.equal(releases,8);
  const closed = once(mcp,"exit");
  mcp.stdin.end();
  assert.equal((await closed)[0],0);
  assert.equal(releases,10);
  const release = {command:"link_release",connectionId};
  assert.equal((await cli(release)).result.released,true);
  const args = ["--session-file",sessionPath];
  assert.equal((await cli(acquire,{},args)).result.reused,true);
  assert.equal(statSync(args[1]).mode & 0o077,0);
  assert.equal((await cli(capture)).error,"tab_owned_by_other");
  assert.equal((await cli(release,{},args)).result.released,true);
  console.log("PASS native manifests, CLI/MCP, isolation, hooks, release, session file");
} finally {
  rmSync(sessionPath,{force:true});
  for (const child of children) if (!child.stdin.writableEnded) child.stdin.end();
  await Promise.all(children.map(child=>child.exitCode===null ? once(child,"exit"):null));
  clearTimeout(watchdog);
  assert.ok(!existsSync(socketRoot()+"DJY.v10."+connectionId));
}
