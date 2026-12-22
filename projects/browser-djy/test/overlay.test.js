import test from "node:test";
import assert from "node:assert/strict";
import { createPointerExpression } from "../src/overlay.js";

test("pointer expressions carry an isolated target pointer id", () => {
  const expression = createPointerExpression("slot-1-page-a", { x: 10, y: 20, visible: true }, {
    label: "Agent 1",
  });
  assert.match(expression, /slot-1-page-a/);
  assert.match(expression, /data-djy-browser-pointer/);
  assert.doesNotMatch(expression, /Agent 1|caption/);
});
