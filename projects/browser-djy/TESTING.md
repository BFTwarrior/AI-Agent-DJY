# Verification matrix

## Linux and macOS

Test a fresh private Main per account. As a regular user and in a disposable root-only container, install, run the isolated smoke fixture, check owner/mode (0700 launchers, 0600 manifests) and unregister. For sudo use a disposable user with matching UID/GID, run the installer under sudo, check both manifests under the original account and confirm the root profile was untouched. Inconsistent sudo variables must fail before writes. Test an untrusted root configuration directory and require refusal. Never modify system sudo policy for this test.

Run node --test test/*.test.js dev/tabs.test.mjs with Node 24+ in a fresh disposable Main. In a disposable account with no running browser extensions run node install-unix.js, then DJY_ISOLATED_TEST=1 node dev/unix-smoke.mjs and node install-unix.js --remove. The fixture starts real native processes, CLI and MCP and simulates both extension ports. Check launcher discovery, session reuse and isolation, hook delivery normal MCP shutdown and rollback after failure on the second manifest. For acceptance, repeat on real stable Chrome and Edge, checking an existing authorized tab, pointer, undo, minimized capture, release, re-acquisition and uninstall. Record OS and CPU. Simulated ports do not prove live browser integration.

## Offline gate

Run in Windows PowerShell from a writable, disposable Main extraction. Use a test account or environment without competing Browser-DJY launchers for deterministic results. The second command runs actual local processes with a simulated Chrome extension. Both suites can write state under Main. Neither requires installing the extension.

~~~powershell
.\test.cmd
if ($LASTEXITCODE) { throw 'Node regression failed' }
.\python\python.exe -B -X utf8 .\dev\isolation.py .
if ($LASTEXITCODE) { throw 'Native lifecycle regression failed' }
~~~

The 1.1.6 baseline has 64 Node cases including one Unix-only crash test, and a PASS lifecycle line from isolation.py. Run .\bin\node.exe --test dev/tabs.test.mjs to isolate worker fixtures. Check test/reconnect.test.js for reconnection and test/right-click.test.js for embedded input. A baseline count can increase with new coverage. Never change expectations simply to match a regression.

Run .\bin\node.exe dev/background-live.mjs edge and repeat with chrome. This starts isolated local slots, checks the original page visibility history, verifies the editor title and PNG response, then checks window state, overlay count and a 1 MiB retained JS heap growth ceiling after 100 moves in each case. Heap sampling forces garbage collection only on the disposable fixture. It does not measure browser RSS. The extension still needs separate live checks.

Run .\python\python.exe -B dev/test-identity.py for offline migration and conflict tests with synthetic DPAPI keys and simulated registry storage. Run .\python\python.exe -B dev/codex/test-release.py with a disposable runtime for hook verification.

Pass --soak after the browser name to dev/background-live.mjs. It requests a freeze on a disposable background tab, leaves the isolated window minimized for over 30 minutes, then verifies the original input, PNG, page count and window state. The fixture checks freeze and resume event counts before input and after wake. These checkpoints do not prove uninterrupted suspension throughout the idle period. An occluded initial page cannot demonstrate a visible foreground transition. Validate the installed bridge separately.

## Live acceptance on an authorized test installation

Use only the requested browser surface and a disposable HTTP(S) fixture page with a text editor, a same-origin link, scrollable content and visible event counters. Prepare the page before testing. Do not run test input on user data. Use the commands in PROTOCOL.md and the appropriate host setup. Record each surface separately as pass, fail or untested.

| Scenario | Required observation |
| --- | --- |
| Edge and Chrome independently | Verify manifest version and link_list launcher bridgeVersion. Resolve an already open page. Acquire with existingOnly and tabId twice. Verify the same tab and unchanged tab count. Use the latest connectionId. |
| Ownership | From session B attempt the exact owned target with existingOnly. Verify denial and no new tab. Release A and verify B acquires the original tab. Release B. |
| Navigation | Follow a same-origin path, query and fragment. Capture after load, verify current URL and same lease. A cross-origin navigation must prevent stale coordinates from acting on the new site. |
| Background and capture | Select a different tab, then capture the leased page. Confirm no activation or window restoration, check PNG, viewport and pointer location. Compare hidePointer false, true, false. Verify restoration on the third frame. |
| Pointer | Verify left and right click, double click, 60 ms and 600 ms presses, drag endpoints, opt-in wheel and wait using page events, timing and visible scroll. Verify contextmenu coordinates away from the element center. |
| Editor | Type a unique harmless string. Check the actual value after undo and redo. Record unsupported shortcuts separately from dispatch. |
| Codex and ZCode | Run the host bootstrap from its SKILL.md. Verify selection, ownership, screenshot modes and supported actions. Record missing host capabilities explicitly. |
| Completion | Run link_release_all with the same identity in finally. Verify counts and independent reacquisition. Check pointer cleanup and debugger detachment with no other leases. Keep the tab open. |
| ZCode Stop fallback | In a separate disposable task use the injected host identity, omit normal release only for this case, end the task and inspect stop_start, stop_external and stop_done. Verify reuse from a second task before expiry. A manual hook invocation cannot prove automatic delivery. |

Use fixtures for timeouts and races. Avoid deliberately hanging a live user session. After an uncertain input, inspect the page before continuing. Record the build hash, surface, versions, actual effect and release status. Redact personal URLs, text, image data and session identifiers.

## Cursor regression on installed browser binaries

From Main run .\bin\node.exe dev/cursor-live.mjs edge and then .\bin\node.exe dev/cursor-live.mjs chrome. Each run creates a unique slot 29 profile under DJY_BROWSER_RUNTIME or the sibling cursor-fixtures directory. The script serves a loopback-only page, launches a temporary browser through Browser-DJY, checks 25 targets, a drag, CSS none and screenshot visibility restoration, then stops its own session. It does not exercise installed extensions. On each actual extension separately verify the same CSS states, busy animation, stationary changes, grabs, hidden frames, tab separation and release. Compare hotspot alignment at 100%, 125% and 150% scaling. Record host differences.

For an optional arrow measurement on the local fixture set DJY_CURSOR_SAMPLE=1. The script writes two PNGs named after the browser and hide flag to the parent of Main. Compare the changed pixels near (40,32). Delete the temporary samples after verification. At DPR 1 the intended arrow silhouette is approximately 13 by 21 CSS pixels including the rainbow border. Scaling pivots at the declared hotspot. See dev/cursor-results.json for release checks and untested surfaces.

Run .\python\python.exe -B -X utf8 dev/codex/test-release.py from a disposable Windows Main extraction to simulate Interrupt, Stop and SessionEnd via registered command strings in an isolated CODEX_HOME. It starts a test native launcher and checks owner identity, foreign lease preservation, timing, idempotence and hook removal. Use an isolated user environment without unrelated launchers. For real acceptance acquire a local tab in Codex A, interrupt an active turn, verify codex_release and reacquire the original tab immediately in B. Repeat for normal completion and session end. Confirm another conversation remains unaffected. Separately use the extension Pause and Resume and verify the profile's old leases are absent.
