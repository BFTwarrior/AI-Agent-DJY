import manifest from "../package.json" with { type: "json" };
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { execute, errorCode } from "./browser.js";
import { schemas } from "./contract.js";
import { logEvent } from "./log.js";

const descriptions = {
  browser_sequence: "Fast path for 1-12 known inputs on one target. No intermediate images. Optional captureAfter. Check status and completed. Never replay uncertain input.",
  browser_link_sequence: "Fast path for 1-12 known inputs on one target. No intermediate images. Optional captureAfter. Check status and completed. Never replay uncertain input.",
  browser_link_recover: "Recover an exact URL already leased to this session. Never opens a tab.",
  browser_link_close: "Close only an unchanged tab created and still leased by this session.",
  browser_link_cleanup: "Preview eligible temporary and duplicate tabs, including released temporary tabs created by this conversation. Pass dryRun:false to close them.",
  browser_link_resolve: "Find a unique open tab matching the user's site or title. Set active only if the task refers to the current tab. Read-only.",
  browser_link_acquire: "Acquire an exact URL in this browser profile. If occupied, stop without opening another tab. Never retry uncertain opens.",
  browser_link_open: "Reuse the exact authorized HTTP(S) URL or open it only if absent. Returns connectionId. temporary:true applies to newly created tabs only. Do not retry an uncertain open.",
  browser_link_list: "List authorized existing tabs. Use the returned connectionId, not a slot.",
  browser_link_capture: "Capture the selected authorized tab as PNG. Set hidePointer=true only for a clean frame.",
  browser_link_action: "Pointer input targets your leased tab without selecting it. Wait works in the background. Wheel requires allowWheel and delta up to 120.",
  browser_link_release: "Release your lease without closing the tab.",
  browser_link_release_all: "Release every tab leased by this conversation without closing tabs.",
  browser_link_disconnect: "Revoke the selected extension link without closing its tab.",
  browser_start: "Start a dedicated Edge or Chrome slot. Keep the returned sessionId private.",
  browser_status: "Check whether a browser slot is in use.",
  browser_list_pages: "List HTTP(S) and blank tabs with their last stored pointer state, without touching any page.",
  browser_open_page: "Open an HTTP(S) tab in this session. Returns a new targetId.",
  browser_pointer_action: "Send viewport CSS pixel input to one targetId. Wheel delta is signed, positive scrolls down. Times in ms.",
  browser_capture: "Return a PNG of this tab and CSS viewport size and pointer state. Optional hidePointer applies once.",
  browser_stop: "Close this dedicated browser session including all its tabs.",
};

serveStdio(() => {
  const server = new McpServer({ name: "Browser-DJY", version: manifest.version });
  for (const [name, inputSchema] of Object.entries(schemas)) {
    server.registerTool(name, { description: descriptions[name], inputSchema }, async args => {
      try {
        await logEvent("mcp_start", { command: name, action: args.input?.action, connectionId: args.connectionId });
        const { image, ...data } = await execute(name, args);
        await logEvent("mcp_ok", { command: name, connectionId: data.connectionId, reused: data.reused, released: data.released, failed: data.failed });
        const content = [{ type: "text", text: JSON.stringify(data) }];
        if (image) content.push(image);
        return { content, structuredContent: data };
      } catch (error) {
        await logEvent("mcp_error", { command: name, error: errorCode(error) });
        return { isError: true, content: [{ type: "text", text: errorCode(error) }] };
      }
    });
  }
  return server;
});
