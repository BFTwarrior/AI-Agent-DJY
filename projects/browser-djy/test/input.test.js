import test from "node:test";
import assert from "node:assert/strict";
import { runInput } from "../src/input.js";
import { validatePointerAction } from "../src/validation.js";

test("reject ambiguous presses and invalid waits", () => {
  for (const action of ["long_press", "short_press", "wait"]) {
    assert.throws(() => validatePointerAction({ action, durationMs: -1, x: 1, y: 1 }));
  }
  assert.throws(() => validatePointerAction({ action: "short_press", x: 1, y: 2, durationMs: 900 }));
  assert.equal(validatePointerAction({ action: "long_press", x: 1, y: 2 }).durationMs, 800);
  assert.equal(validatePointerAction({ action: "wait", durationMs: 1 }).durationMs, 1);
});

function fixture() {
  const events = [];
  const page = {
    pointer: { x: 1, y: 2, pressed: false, visible: true },
    viewport: { width: 650, height: 390 },
    paint: async () => {},
    send: async event => events.push(event),
  };
  return { page, events };
}

test("drag releases even after a transport error", async () => {
  const { page, events } = fixture();
  page.send = async event => {
    events.push(event);
    if (event.type === "mouseMoved" && event.buttons) throw Error("move_failed");
  };
  await assert.rejects(runInput(page, { action: "drag", x: 1, y: 2, endX: 70, endY: 50 }, { enabled: false }), /move_failed/);
  assert.equal(events.at(-1).type, "mouseReleased");
  assert.equal(page.pointer.pressed, false);
});

test("viewport overflow fails before any input", async () => {
  const { page, events } = fixture();
  await assert.rejects(runInput(page, { action: "drag", x: 10, y: 10, endX: 650, endY: 20 }), /outside_viewport/);
  assert.deepEqual(events, []);
});

test("double click uses successive counts, wheel preserves direction, wait sends nothing", async () => {
  const { page, events } = fixture();
  const at = { x: 7, y: 8 };
  for (const action of ["double_click", "wheel", "wait"]) {
    const params = action === "wait" ? { durationMs: 2 } : { ...at, ...(action === "wheel" && { delta: -120 }) };
    await runInput(page, { action, ...params }, { enabled: false });
  }
  assert.deepEqual(events.filter(e => e.clickCount).map(e => e.clickCount), [1, 1, 2, 2]);
  assert.equal(events.at(-1).deltaY, -120);
});

test("stationary clicks do not move off small chart controls", async () => {
  const { page, events } = fixture();
  await runInput(page, { action: "click", x: 1, y: 2 }, { jitterPx: 8 });
  assert.ok(events.every(e => e.x === 1 && e.y === 2));
});

test("wait alone emits neither mouse motion nor clicks", async () => {
  const { page, events } = fixture();
  await runInput(page, { action: "wait", durationMs: 10 });
  assert.deepEqual(events, []);
});
