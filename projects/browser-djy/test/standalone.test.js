import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import manifest from "../package.json" with { type: "json" };
import lock from "../package-lock.json" with { type: "json" };
import { createSlotConfig } from "../src/config.js";

test("the standalone manifest and dependency lock agree", () => {
  assert.equal(manifest.name, "djy");
  assert.equal(lock.name, manifest.name);
  assert.equal(manifest.version, "1.1.6");
  assert.equal(lock.version, manifest.version);
  assert.equal(lock.packages[""].version, manifest.version);
  assert.deepEqual(lock.packages[""].dependencies, manifest.dependencies);
});

test("standalone runtime paths do not require a Browser-DJY checkout", () => {
  const config = createSlotConfig({ browser: "chrome", slot: 3, runtimeDir: "" });
  assert.ok(path.isAbsolute(config.stateFile));
  assert.doesNotMatch(config.dir, /[\\/]Browser-DJY[\\/]work[\\/]/i);
  const runtimeDir = path.resolve("example-runtime");
  const edge = createSlotConfig({ browser: "edge", slot: 4, runtimeDir });
  assert.equal(edge.dir, path.join(runtimeDir, "edge", "slot-4"));
});
