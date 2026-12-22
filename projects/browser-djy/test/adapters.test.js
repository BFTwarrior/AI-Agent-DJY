import test from "node:test";
import assert from "node:assert/strict";
import { cli, mcp } from "../smoke/client.js";
import { publicToolNames, schemas } from "../src/contract.js";
import { exclusive } from "../src/session.js";

test("stdio handshake lists all tools and matches an independent CLI process", async () => {
  const client = await mcp();
  try {
    assert.equal(client.serverInfo.name, "Browser-DJY");
  assert.equal(client.serverInfo.version, "1.1.6");
    const result = await client.request("tools/list", {});
    assert.deepEqual(result.tools.map(t => t.name), publicToolNames);
    const slot = { browser: "edge", slot: 31 };
    const status = await client.call("browser_status", slot);
    assert.deepEqual(status.structuredContent, cli("status", slot));
    await assert.rejects(client.call("browser_stop", slot));
    assert.throws(() => cli("stop", slot), /invalid_arguments/);
  } finally { client.close(); }
});

test("reject file URLs and client-provided CDP addresses", () => {
  const slot = { browser: "chrome", slot: 1 };
  for (const url of ["file:///tmp/x", "javascript:alert(1)", "https://a:b@example.org"]) {
    assert.equal(schemas.browser_start.safeParse({ ...slot, url }).success, false);
  }
  assert.equal(schemas.browser_start.safeParse({ ...slot, port: 9222 }).success, false);
});

test("parallel clients cannot interleave commands on one browser slot", async () => {
  const slot = { browser: "edge", slot: 30 };
  await exclusive(slot, async () => {
    await assert.rejects(exclusive(slot, async () => {}), /slot_busy/);
    await exclusive({ ...slot, browser: "chrome" }, async () => {});
  });
});
