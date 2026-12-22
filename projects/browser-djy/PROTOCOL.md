# Browser control contract

## External transport

CLI consumes one UTF-8 JSON object per line. Responses use {"ok":true,"result":{}} or {"ok":false,"error":"..."}. MCP uses stdio tools named browser_link_* with the same arguments minus command. Images may be separate MCP content. CLI image data appears under result.image. Use src/link.js (linkSchemas) and src/validation.js (actionSchema) as the executable contract. Objects reject unknown keys.

Example requests below are individual JSON lines. Substitute values from the previous results. The UUIDs and tab ID are placeholders. See INSTALL.md for stable sessions. Do not paste this entire sequence as a batch.

~~~jsonl
{"command":"link_list"}
{"command":"link_resolve","browser":"edge","site":"example.com","title":"Example Domain"}
{"command":"link_acquire","browser":"edge","launcherId":"11111111-1111-4111-8111-111111111111","url":"https://example.com/","existingOnly":true,"tabId":17}
{"command":"link_capture","connectionId":"22222222-2222-4222-8222-222222222222","hidePointer":false}
{"command":"link_action","connectionId":"22222222-2222-4222-8222-222222222222","input":{"action":"move","x":50,"y":60}}
{"command":"link_release_all","browser":"edge"}
~~~

| Command | Arguments and result semantics |
| --- | --- |
| link_list | Returns launchers and tabs visible to this caller. Check browser, launcherId, ready and bridgeVersion. Occupied entries can be redacted. |
| link_resolve | browser plus at least one of site (hostname), title or active true. Optional launcherId. Status is resolved, ambiguous or no_match. A resolved target includes url, tabId and launcherId. |
| link_acquire | browser, url, optional launcherId. existingOnly true prevents creation and is required with tabId. Otherwise a missing exact match can create a tab. Retain the newest connectionId. |
| link_open | browser, url, optional launcherId and temporary flag. External bridges reuse the unique exact URL. The temporary flag applies only on creation. Multiple eligible matches require explicit selection. |
| link_recover | browser, exact current url and optional launcherId. Recover an owned connection without replaying input. |
| link_capture | connectionId and optional hidePointer for this frame. Inspect viewport, pointerInImage and returned image. |
| link_action | connectionId and input. Optional modifier none, ctrl or shift. For wheel set allowWheel true at the top level. |
| link_release, link_disconnect | connectionId. Prefer release for normal task completion. Discard the old channel after disconnection. |
| link_release_all | Optional browser filter. Inspect released, failed and launchers. Zero launchers cannot confirm browser cleanup. |
| link_close, link_cleanup | Close takes connectionId. Cleanup takes browser, optional launcherId and dryRun (defaults true). Preserve protected and user tabs. Review the preview and user scope before actual cleanup. |

Coordinates are viewport CSS pixels. move, click, double_click, right_click and presses take x and y. drag adds endX and endY. long_press accepts 500–10000 ms and short_press 1–499 ms via durationMs. wheel requires nonzero integer delta with absolute value at most 120 on this link path. wait takes durationMs 1–30000. type takes text and requires correct focus. set_visibility takes visible. undo and redo dispatch Ctrl+Z and Ctrl+Shift+Z (Command on macOS). Verify the application state after input. A successful dispatch cannot guarantee the site acted on it.

## Ownership and protocol 10

1. Use one identity per conversation and one MCP process per conversation. The Python bridge derives the capability using a conversation identity and a DPAPI-protected installation key under runtime/identity. A CLI session file is private. Do not print the capability or distribute the installation key.
2. Node sends a single LF-terminated UTF-8 job to DJY.v10.<connectionId> under the Windows named pipe namespace or /tmp/djy-<private-id>/ on Unix. The Unix host caps incoming local jobs at 512 KiB including LF. NativeHost.cs accepts fewer than 8192 bytes before LF including serialized metadata. The native limit can be tighter than the action schema, especially for Unicode. Never split or retry uncertain input automatically.
3. Native Messaging uses a four-byte little-endian length followed by UTF-8 JSON. An initial hello identifies protocol, browser, host, connectionId, launcherId and bridgeVersion. Tab state also carries URL and lease metadata. Protocol 10 is independent of package version. The native host checks identity, serializes pending jobs and forwards a fingerprint instead of the capability.
4. Native tab acquisition reserves ownership and uses a prepared result followed by commitLease acknowledgement. Job IDs correlate replies. Lease lifetime is 15 minutes. Short CLI process exit deliberately preserves the lease. Explicitly release using the same identity and installation. Other conversations must never take over an occupied tab.
5. Keep the connection on same-origin path, fragment or query changes. Re-capture after loading. A different scheme, host or port requires a fresh target decision. Reject stale commands after navigation. HTTP(S) scope is further constrained by policy.js. Browser settings pages are outside this transport.

Embedded hosts accept command objects in-process. Use their own SKILL.md and dispatch.js for supported fields. Their tab identifiers and lease stores are distinct from external native channels.

## Cursor metadata in 1.1.6

A rendered action or capture can return pointer.shape (CSS keyword) and pointer.cursorSource (css, auto, custom-fallback, frame-fallback). Read a fresh capture for the current sample after a wait, scroll, keyboard action or DOM change. Cached coordinates refer to the last agent position. hidePointer remains optional and scoped to a single frame. CSS none hides the glyph. No caption is created. The system cursor remains independent. A pressed grab becomes grabbing. Browser-DJY uses CSS pixel coordinates, vector paths and shape-specific hotspots. DPR affects rasterization. The overlay follows page zoom and does not read OS theme, accessibility settings or the hardware cursor.

The renderer checks computed CSS and approximates auto from editable controls, text geometry and anchors. A stationary visible overlay samples at roughly 120 ms in foreground pages. It respects the fallback keyword of custom URL cursors without loading their images. Inaccessible child frames use the outer frame style. Canvas-drawn shapes, native chrome, closed shadow roots and transformed frames may differ from native hit testing. Codex embedded cursor appearance is host-managed and shape can be null. ZCode reports drag endpoints and cannot sample intermediate host drag positions. Only live application checks can confirm visual fidelity.

## Fast sequences

CLI example after acquiring the exact tab (replace the UUID and coordinates):

~~~json
{"command":"link_sequence","connectionId":"22222222-2222-4222-8222-222222222222","steps":[{"action":"click","x":120,"y":60},{"action":"type","text":"example"},{"action":"move","x":300,"y":200}],"captureAfter":true}
~~~

Use browser_link_sequence over MCP or link_sequence inside the selected embedded adapter. For dedicated slots use sequence (MCP browser_sequence) with browser, slot, sessionId and targetId instead of connectionId. Up to 12 validated inputs, 6000 serialized UTF-8 bytes for steps and 5000 ms total requested waits/holds. Wheel requires allowWheel:true at the top level. No intermediate screenshots. captureAfter defaults to false. Set hidePointer:true only with a final capture. A 15-second inter-step budget does not cancel an in-flight action.

Read status even when the CLI envelope is successful. complete includes completed and elapsedMs. stopped includes phase, reason, completed and uncertain. A failed input might have reached the page. Never replay a batch after a stop, timeout or missing reply. Inspect the current page. A final capture failure does not reverse previous input.

Use short plans only for predictable, reversible operations. A sequence checks page identity between steps (URL and document epoch on the extension, URL and timing/viewport stamp on slots, URL and time origin when exposed on embedded hosts). A same-URL DOM change can still move a target. End the plan before a transition that requires interpretation. Do not queue destructive actions or approval decisions. The extension pause command affects the whole browser profile and may close the channel before a result is returned.

## Background control in 1.1.6

Edge and Chrome extensions and dedicated slots target an existing page without bringing it forward. Use the same commands and identifiers. Focus emulation may trigger page focus handlers. Frozen, discarded or suspended renderers and native dialogs may prevent input or fresh frames. Check results before retrying. Never open a duplicate or restore a window as an automatic fallback. Use short sequences without intermediate captures and release the lease when done. Embedded hosts manage their own windows.

## External recovery and cleanup

Keep the same conversation identity. Re-list after upgrade and reuse a unique eligible exact URL. Never loop on link_open. When a lease expires, use link_acquire with existingOnly true. A failed thaw, ambiguous URL or discarded renderer requires inspection. Do not reload or close pages as a fallback. A successful wake may return thawed true.

Preview link_cleanup before dryRun false. Only the original creator can reclaim eligible released temporary tabs in the same browser session. Activation, pinning, a different URL, another owner or explicit unlock revoke that temporary claim. Session storage does not survive an extension reload. Existing tabs from older versions have no retroactive cleanup rights. Releasing a lease leaves the page open. Look for link_reuse, link_created, link_thawed, link_wake_error and link_cleanup_result in the local log.
