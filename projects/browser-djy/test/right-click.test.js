import test from "node:test";
import assert from "node:assert/strict";
import { rightClickAt } from "../dev/zcode/runtime/djy-iab.js";

function createPage() {
  const hitboxes = [];
  const listeners = new Map();
  const contextmenus = [];
  const target = { name: "original-target" };
  const document = {
    documentElement: {
      append(hitbox) {
        hitbox.parentNode = this;
        hitboxes.push(hitbox);
      },
    },
    createElement() {
      const attributes = new Set();
      const hitbox = {
        attributes,
        setAttribute(name) {
          attributes.add(name);
        },
        remove() {
          const index = hitboxes.indexOf(this);
          if (index !== -1) hitboxes.splice(index, 1);
          this.parentNode = null;
        },
      };
      hitbox.style = {};
      Object.defineProperty(hitbox.style, "cssText", {
        set(value) {
          const read = name => Number(new RegExp(name + ":(-?\\d+(?:\\.\\d+)?)px").exec(value)[1]);
          hitbox.rect = { left: read("left"), top: read("top"), width: read("width"), height: read("height") };
        },
      });
      return hitbox;
    },
    elementFromPoint(x, y) {
      const hitbox = [...hitboxes].reverse().find(node =>
        x >= node.rect.left && x < node.rect.left + node.rect.width &&
        y >= node.rect.top && y < node.rect.top + node.rect.height);
      return hitbox ?? target;
    },
    querySelector(selector) {
      const marker = /^\[(.+)\]$/.exec(selector)?.[1];
      return hitboxes.find(node => node.attributes.has(marker));
    },
    addEventListener(type, listener, capture) {
      assert.equal(capture, true);
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(listener);
    },
    removeEventListener(type, listener, capture) {
      assert.equal(capture, true);
      listeners.get(type)?.delete(listener);
    },
  };
  return {
    document,
    target,
    hitboxes,
    contextmenus,
    async evaluate(fn, arg) {
      const previous = globalThis.document;
      globalThis.document = document;
      try {
        return await fn(arg);
      } finally {
        if (previous === undefined) delete globalThis.document;
        else globalThis.document = previous;
      }
    },
    dispatchPointerDown(hitbox, x, y) {
      const previous = globalThis.document;
      globalThis.document = document;
      try {
        for (const listener of listeners.get("pointerdown") ?? []) {
          listener({ target: hitbox, button: 2, clientX: x, clientY: y });
        }
      } finally {
        if (previous === undefined) delete globalThis.document;
        else globalThis.document = previous;
      }
    },
    dispatchMenu(event) {
      for (const listener of listeners.get("contextmenu") ?? []) listener(event);
    },
    listenerCount() {
      return [...listeners.values()].reduce((count, entries) => count + entries.size, 0);
    },
  };
}

function createTab(page, { failBeforePointerDown = false, offset = 0 } = {}) {
  let requestedPoint;
  return {
    tab: {
      playwright: {
        evaluate: (fn, arg) => page.evaluate(fn, arg),
        locator(selector) {
          return {
            async click(options) {
              assert.deepEqual(options, { button: "right" });
              const hitbox = page.document.querySelector(selector);
              assert.ok(hitbox);
              const x = hitbox.rect.left + hitbox.rect.width / 2;
              const y = hitbox.rect.top + hitbox.rect.height / 2;
              requestedPoint = { x, y };
              if (failBeforePointerDown) throw Error("click_failed");
              page.dispatchPointerDown(hitbox, x, y);
              const contextmenuTarget = page.document.elementFromPoint(x, y);
              page.dispatchMenu({ target: contextmenuTarget, isTrusted: true, button: 2, clientX: x + offset, clientY: y });
              page.contextmenus.push({ target: contextmenuTarget, button: 2, clientX: x, clientY: y });
            },
          };
        },
      },
    },
    requestedPoint: () => requestedPoint,
  };
}

test("right click uses the exact coordinate and reaches the underlying contextmenu target", async () => {
  const page = createPage();
  const { tab, requestedPoint } = createTab(page);

  await rightClickAt(tab, 42, 27);

  assert.deepEqual(requestedPoint(), { x: 42, y: 27 });
  assert.deepEqual(page.contextmenus, [{ target: page.target, button: 2, clientX: 42, clientY: 27 }]);
  assert.equal(page.hitboxes.length, 0);
  assert.equal(page.listenerCount(), 0);
});

test("right click removes the hitbox and capture listener when the locator fails", async () => {
  const page = createPage();
  const { tab } = createTab(page, { failBeforePointerDown: true });

  await assert.rejects(rightClickAt(tab, 8, 11), /click_failed/);

  assert.equal(page.hitboxes.length, 0);
  assert.equal(page.listenerCount(), 0);
});

test("right click reports coordinate drift and clears listeners without replay", async () => {
  const page = createPage();
  const {tab} = createTab(page, {offset: 10});
  await assert.rejects(rightClickAt(tab, 30, 60), /right_click_unconfirmed/);
  assert.equal(page.contextmenus.length, 1);
  assert.equal(page.listenerCount(), 0);
  assert.equal(page.hitboxes.length, 0);
});
