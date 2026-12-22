import test from "node:test";
import assert from "node:assert/strict";
import { pointerIdForTarget, publicActions, publicToolNames } from "../src/contract.js";

test("CLI and MCP share one public action vocabulary", () => {
  assert.deepEqual(publicActions, ["move", "click", "double_click", "right_click", "drag", "wheel", "long_press", "short_press", "undo", "redo", "type", "wait", "set_visibility"]);
  assert.deepEqual(publicToolNames, [
    "browser_start",
    "browser_status",
    "browser_list_pages",
    "browser_open_page",
    "browser_sequence", "browser_pointer_action",
    "browser_capture",
    "browser_stop",
    "browser_link_open", "browser_link_recover", "browser_link_close", "browser_link_cleanup", "browser_link_acquire", "browser_link_resolve", "browser_link_release_all", "browser_link_list", "browser_link_capture", "browser_link_sequence", "browser_link_action", "browser_link_release", "browser_link_disconnect",
  ]);
});

test("each browser tab receives its own stable pointer id", () => {
  assert.equal(pointerIdForTarget("slot-2", "page-a"), "djy-pointer-slot-2-page-a");
  assert.notEqual(pointerIdForTarget("slot-2", "page-a"), pointerIdForTarget("slot-2", "page-b"));
});
