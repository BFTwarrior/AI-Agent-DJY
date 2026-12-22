---
name: djy-zcode
description: Browser-DJY 1.1.6 embedded browser adapter for Zcode.
---

# Embedded browser setup

Read the main runtime's generated installation record for the absolute adapter path. Execute in the corresponding host browser runtime. Reuse its browser object and the host's stable conversation identity across calls. All conversations in the installation share one writable state directory. A stale busy file requires confirming its owning process has exited before recovery.

link_acquire reuses an exact URL. Inside this embedded adapter link_open explicitly creates a page. Prefer link_acquire. External Edge and Chrome extensions in 1.1.4 also reuse exact URLs on link_open. link_capture returns screenshot metadata and an image. link_action sends one action to the owned connectionId. link_release and link_release_all return ownership and preserve tabs. Release all owned pages before the final response. Use the same host identity through release. The adapter always uses runtime/zcode-iab under Main. Legacy per-call stateDir values are ignored.

Import runtime/djy-iab.js and call runCommand(request, {browser,sessionId}). Prefer the injected CLAUDE_SESSION_ID or ZCODE_SESSION_ID and the default adapter state directory for the Stop fallback. Register dev/zcode/install-stop-hook.ps1 with PowerShell 7. The Stop fallback can clear lease records after a task ends. Explicit release inside the host can also remove pointer overlays.

The host bootstrap is provided by its browser plugin scripts/browser-client.mjs. Call setupBrowserRuntime({globals:globalThis}) and obtain agent.browsers.get("iab"). Use the host's nodeRepl.emitImage for returned image bytes. hidePointer is optional for a single screenshot. Right-click uses the adapter's point locator. Unsupported host behavior must be reported.

Always use the newest returned connectionId. After disconnection call link_recover with the exact URL. Never blindly retry an input or open a replacement tab following an uncertain result. On multiple_owned_tabs inspect the existing tabs before continuing. Use the installed Main adapter directly. Omit stateDir. End with link_release_all and report any failures. The Stop hook is a fallback for ZCode host identities only.

## Fast operation

Prefer link_sequence for predictable runs of 2–12 inputs on one owned, stable page. Send steps as action objects, with captureAfter:true for one final observation. Use the existing connectionId. Stop the plan before any unpredictable layout change, navigation, confirmation or consequential action. Check status and completed even on transport success. Never replay a failed or uncertain run. Capture the current state before replanning. The dedicated slot command is sequence. See Main/PROTOCOL.md.
