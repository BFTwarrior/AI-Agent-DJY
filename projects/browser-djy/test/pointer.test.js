import test from "node:test";
import assert from "node:assert/strict";
import { buildPointerPath, normalizeHumanization } from "../src/humanize.js";
import { validatePointerAction, validateViewport } from "../src/validation.js";

test("pointer paths start and end exactly at requested coordinates", () => {
  const path = buildPointerPath({ x: 10, y: 20 }, { x: 210, y: 120 }, { seed: "agent-1", jitterPx: 2 });
  assert.deepEqual(path[0], { x: 10, y: 20 });
  assert.deepEqual(path.at(-1), { x: 210, y: 120 });
  assert.ok(path.length >= 4);
  assert.ok(path.every((point) => Number.isInteger(point.x) && Number.isInteger(point.y)));
});

test("humanization stays within conservative timing bounds", () => {
  const options = normalizeHumanization({ moveMinMs: 12, moveMaxMs: 48, clickHoldMs: 20, jitterPx: 3 });
  assert.deepEqual(options, { enabled: true, moveMinMs: 12, moveMaxMs: 48, clickHoldMs: 20, jitterPx: 3 });
  assert.throws(() => normalizeHumanization({ moveMinMs: 50, moveMaxMs: 10 }), /invalid_humanization/);
});

test("pointer actions and viewport coordinates are bounded", () => {
  assert.deepEqual(validateViewport(1366, 768), { width: 1366, height: 768 });
  assert.throws(() => validateViewport(10, 10), /invalid_viewport/);
  assert.deepEqual(validatePointerAction({ action: "click", x: 100, y: 200 }), { action: "click", x: 100, y: 200 });
  assert.throws(() => validatePointerAction({ action: "drag", x: 1, y: 1 }), /invalid_pointer_action/);
});
