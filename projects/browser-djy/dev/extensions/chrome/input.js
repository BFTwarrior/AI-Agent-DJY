import { buildPointerPath, movementDelay, normalizeHumanization, sleep } from "./humanize.js";

function bounded({ x, y }, { width, height }) {
  return { x: Math.max(0, Math.min(x, width - 1)), y: Math.max(0, Math.min(y, height - 1)) };
}

function checkPoint(point, viewport) {
  const { x, y } = bounded(point, viewport);
  if (!Number.isInteger(x) || !Number.isInteger(y) || point.x !== x || point.y !== y) throw Error("outside_viewport");
}

async function move(page, end, timing) {
  const { pointer, viewport } = page;
  const stationary = pointer.x === end.x && pointer.y === end.y;
  const path = timing.enabled && !stationary ? buildPointerPath(pointer, end, timing).slice(1) : [end];
  const total = movementDelay(path.length, timing);
  const started = performance.now();
  for (const [index, step] of path.entries()) {
    const point = bounded(step, viewport);
    if (index < path.length - 1 && pointer.x === point.x && pointer.y === point.y) continue;
    const remaining = total * (index + 1) / path.length - (performance.now() - started);
    if (remaining > 0) await sleep(remaining);
    await page.send({ type: "mouseMoved", ...point, buttons: pointer.pressed ? 1 : 0,
      button: pointer.pressed ? "left" : "none" });
    Object.assign(pointer, point);
    await page.paint();
  }
}

async function press(page, input, timing, clickCount) {
  const { pointer } = page;
  const right = input.action === "right_click";
  const button = right ? "right" : "left";
  const hold = input.durationMs ?? (timing.enabled ? timing.clickHoldMs : 0);
  try {
    await page.send({ type: "mousePressed", button, clickCount, buttons: right ? 2 : 1, x: pointer.x, y: pointer.y });
    pointer.pressed = true;
    await page.paint();
    if (hold) await sleep(hold);
    if (input.action === "drag") await move(page, { x: input.endX, y: input.endY }, timing);
  } finally {
    pointer.pressed = false;
    try {
      await page.send({ type: "mouseReleased", button, clickCount, buttons: 0, x: pointer.x, y: pointer.y });
    } finally {
      await page.paint();
    }
  }
}

export async function runInput(page, request, options) {
  const input = request;
  if (!["move", "click", "double_click", "right_click", "drag", "wheel", "long_press",
        "short_press", "wait", "set_visibility"].includes(input.action)) throw Error("invalid_pointer_action");
  const duration = { wait: [1,30000], long_press: [500,10000], short_press: [1,499] }[input.action];
  if (duration && (!Number.isInteger(input.durationMs) || input.durationMs < duration[0] ||
      input.durationMs > duration[1])) throw Error("invalid_duration");
  if (!duration && input.durationMs !== undefined) throw Error("invalid_duration");
  if (input.action === "set_visibility" && typeof input.visible !== "boolean") throw Error("invalid_visibility");
  const timing = normalizeHumanization(options);
  const { action, x, y } = input;
  const started = performance.now();
  if (action === "wait") {
    await sleep(input.durationMs);
  } else if (action === "set_visibility") {
    page.pointer.visible = input.visible;
    await page.paint();
  } else {
    checkPoint(input, page.viewport);
    if (action === "drag") checkPoint({ x: input.endX, y: input.endY }, page.viewport);
    await move(page, { x, y }, timing);
    if (action === "wheel") {
      await page.send({ type: "mouseWheel", x, y, deltaX: 0, deltaY: input.delta, buttons: 0 });
    } else if (action !== "move") {
      await press(page, input, timing, 1);
      if (action === "double_click") {
        if (timing.enabled) await sleep(70);
        await press(page, input, timing, 2);
      }
    }
  }
  return { action, elapsedMs: Math.round(performance.now() - started) };
}
