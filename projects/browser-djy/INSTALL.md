# Browser-DJY 1.1.6

Browser-DJY provides visible-pointer control for Edge and Chrome through a local CLI and stdio MCP. It also includes host adapters for Codex and ZCode embedded browsers.

For development, extract Main and start with [AGENTS.md](AGENTS.md) inside that folder. See RELEASE.md for an offline build without installation.

**Renamed identifiers in 1.1.6:** the Native Messaging host is `com.djy.bridge`, Unix state is `~/.djy`, environment variables use `DJY_`, and diagnostics are written to `logs/djy.jsonl` (or `~/.djy/logs/djy.jsonl`). Both extension manifests keep their existing signing `key` values and bridge version 1.1.4, so their extension IDs remain unchanged. There is no dual registration of the legacy host name; remove an old registration separately if upgrading an older installation.

Main 1.1.6 uses unchanged Edge and Chrome extensions 1.1.4 (protocol 10). The ZIP names track the bundle. Existing 1.1.4 extensions can stay installed. Release active leases and restart the browser after changing Main to reconnect the native processes.

## Linux and macOS

Use the same Main, Edge and Chrome ZIPs on all three systems. Linux and macOS require a native Node.js 24+ on PATH (little-endian x64 or arm64), an executable local filesystem with Unix permissions and hard links, and the stable desktop browser for the same account. Windows binaries in Main are unused. No npm install, Python or sudo required. Sandboxed browser packages and custom user-data directories may not see the user manifests.

### Choose the browser account

- Normal login: run node install-unix.js as the browser user.
- Root-only machine or container: run the same command directly as root. The warning is informational. Use a trusted private root-owned Main such as /root/Browser-DJY-1.1.6, with a root-owned HOME and configuration tree. A group-writable root-owned directory such as a 2770 HOME is accepted; world-writable directories without the sticky bit, non-root-owned paths and non-directories are rejected. Do not run code from an untrusted writable mount. Keep the same user, HOME and socket namespace for the browser and client. Persist the private ~/.djy directory across container upgrades. Browser-DJY does not disable the browser sandbox. Browser support for launching as root is separate.
- sudo from a regular login: the installer checks SUDO_USER, SUDO_UID and SUDO_GID, drops privileges and uses that account's default home and config directory before writing. Inconsistent credentials stop installation. For custom XDG_CONFIG_HOME run directly without sudo. Use a fresh Main writable by that user and an accessible Node executable. Do not share runtime/unix wrappers between accounts.
- Unregister with node install-unix.js --remove under the same account. Moving to a different user requires a separate installation.

### Install and check

1. Extract Main to a permanent private writable directory, for example ~/Applications/Browser-DJY-1.1.6. From there run the following commands as the desktop user.
2. Extract the matching extension ZIP into a permanent directory. Enable developer mode in edge://extensions or chrome://extensions and load the directory containing manifest.json. Skip this step for an installed 1.1.4 extension. Quit old agent tasks before upgrading.
3. Use the printed absolute paths. Install first, then run the link_list check after loading the extension.

~~~sh
node --version
node install-unix.js
cat runtime/unix/INSTALLATION.md
# For a manual test only. Agent hosts should provide their own stable conversation ID.
export DJY_SESSION_ID="$(node -p 'crypto.randomUUID()')"
printf '%s\n' '{"command":"link_list"}' | ./runtime/unix/cli
printf '%s\n' '{"command":"link_release_all"}' | ./runtime/unix/cli
~~~

Confirm the expected launcher and bridgeVersion. For external tabs use runtime/unix/cli (one JSON command per line, ok/result or ok/error) or configure the absolute path to runtime/unix/mcp as a stdio command, one process per conversation. Use the link_* commands from PROTOCOL.md. Unix uses the Node contract directly. Windows Python helper commands and cmd files are Windows-only. The browser host is launched by the browser, never by the agent. Linux uses ~/.config/{microsoft-edge,google-chrome}/NativeMessagingHosts (or absolute XDG_CONFIG_HOME). macOS uses ~/Library/Application Support/{Microsoft Edge,Google/Chrome}/NativeMessagingHosts. Keep Node at the installed path or rerun the installer. Set DJY_EDGE_EXECUTABLE or DJY_CHROME_EXECUTABLE for nonstandard app locations.

Identity order is --session-file PATH, DJY_SESSION_ID, CODEX_THREAD_ID, CLAUDE_SESSION_ID, ZCODE_SESSION_ID. CLI requires one of these. Use a new private path for each conversation if the host has no ID. MCP without an ID is process-local. Never share a global fixed ID. Store ~/.djy privately (0700). It holds user.key (0600), logs/djy.jsonl and slots. External CLI and MCP use a common 30 MiB log. Embedded logs default to Main/logs. Release explicitly in finally. On Unix normal MCP exit also attempts release. A crash, SIGKILL or an unavailable extension can prevent immediate release.

Agent integration is opt-in. Copy runtime/unix/SKILL.md into your agent's djy skill directory after backing up a previous copy. It contains the absolute paths. Codex and ZCode embedded routes need their respective host APIs, described under dev/codex and dev/zcode. Do not substitute an external browser. Configure Codex Interrupt, Stop and SessionEnd to run the absolute runtime/unix/stop command with JSON on stdin containing hook_event_name and session_id. Configure ZCode Stop to run runtime/unix/zstop with CLAUDE_SESSION_ID or ZCODE_SESSION_ID in its environment. The hook ID must equal the original session ID. With a private session file use explicit release with the same file instead. Hooks depend on actual host event delivery. Linux/macOS installation leaves agent settings untouched.

The installer preflights both manifests and attempts rollback on write errors. To unregister, run node install-unix.js --remove from this Main. This removes only browser manifests pointing to this installation. Remove any configured hook and skill references separately. State and backups are preserved. Rerun the previous installer to roll back.

## Windows installation

Keep the previous registered Main directory available until registration completes. Install before invoking the new CLI. Registration migrates the DPAPI-protected key from the registered installation into the new private runtime and HKCU\Software\Browser-DJY (IdentityV1). This user-scoped value survives uninstall to allow later upgrades. Never publish the key or session files. A conflicting local key stops registration. Use a fresh Main extraction, keep the registered installation intact and investigate conflicting registrations. Preserve the conversation ID or private session file. Re-list after an extension reload because connection IDs can change.

1. Extract Browser-DJY-1.1.6-Main.zip to a permanent writable folder.
2. Run install.cmd to register the native messaging host and install the Codex global skill. The installer prints the absolute CLI, MCP and embedded adapter paths.
3. Extract the matching Edge or Chrome extension ZIP and load the directory containing manifest.json using Load unpacked in edge://extensions or chrome://extensions. Enable Developer mode first. Reload an existing extension after updating its files.
4. For ZCode, finish existing tasks and release their tabs. In PowerShell 7 run pwsh -NoProfile -File ./dev/zcode/install-skill.ps1 to back up the previous Browser-DJY skill and generate a path-only skill pointing at Main. Then run pwsh -NoProfile -File ./dev/zcode/install-stop-hook.ps1 from the extracted main folder. This step requires PowerShell 7. It preserves existing hooks and backs up the configuration. Open a fresh ZCode task to load the updated hooks.
5. Read dev/zcode/SKILL.md or dev/codex/SKILL.md for the embedded browser adapter. Embedded adapters execute inside their corresponding host.

## Extension compatibility

The extension has an independent version. The Main runtime and the extension communicate over native protocol version 10. Use link_list to see the connected browser's bridgeVersion. A missing version can indicate a bridge from before this release. Update the bridge for in-place thaw, exact URL reuse and temporary page cleanup.

For an existing unpacked extension, open the extension details and use the same source directory. Extract the new extension files there, then select Reload. The manifest key keeps the extension identity stable. Install updates for the extension when the release notes name a required bridge version. Main-only changes can reuse a compatible installed bridge.

## Windows CLI and MCP

The CLI entry is cli.cmd and accepts one JSON object per line. The MCP entry is mcp.cmd and uses stdio. Use one MCP process per conversation. The installer generates absolute paths for the current installation.

```powershell
'{"command":"link_list"}' | & '.\cli.cmd'
# Only for an already open, authorized example page. Keep this path for the whole task.
$session = Join-Path $PWD ("runtime\sessions\" + [guid]::NewGuid() + ".session")
try {
  '{"command":"link_acquire","browser":"edge","url":"https://example.com/","existingOnly":true}' | & .\cli.cmd --session-file $session
} finally {
  '{"command":"link_release_all","browser":"edge"}' | & .\cli.cmd --session-file $session
}
```

Use the host conversation identity consistently. Without a stable host identity, add --session-file with a private absolute path on every CLI invocation. Custom sessions and session files require explicit release with the same identity. Both embedded adapters ignore per-call stateDir overrides. Keep Main in one permanent writable directory. If it moves, rerun the installers. Do not copy adapter JS into a skill directory.

## Ownership and release

link_acquire prefers the same complete URL in the requested browser profile. External link_open also prefers reuse. Only newly created pages can be marked temporary. Retain the returned connectionId for actions and screenshots. Use link_recover after a lost connection. Uncertain creation results require inspection before another open request.

CLI process EOF preserves ownership across short invocations. Complete a task with link_release_all. ZCode Stop provides a fallback for default embedded state directories and external commands that use the host session identity and the same installed runtime. The fallback clears embedded lease records. Explicit in-host release also attempts pointer cleanup. A crashed host or unavailable bridge can leave a lease until expiry. Lease duration is 15 minutes.

External screenshot or input attaches the debugger when needed. Release detaches it, and bulk release removes the old tab channel. The tab remains open for the next acquire. Scope release to the conversation that acquired the tab.

## Pointer and input

Edge and Chrome extensions 1.1.4 leave the selected tab and minimized window unchanged while targeting the leased page. If a command times out, check the page before issuing another action. Errors such as viewport_timeout, pointer_render_timeout and screenshot_timeout identify the stage.


Supported external actions include move, click, double_click, right_click, drag, wheel, long_press, short_press, undo, redo, type and wait. Coordinates are content viewport CSS pixels. Wheel requires allowWheel=true and absolute delta at most 120. Capture accepts an optional hidePointer flag for that frame. The external and ZCode pointer is black with an animated rainbow outline and no caption. Codex pointer rendering follows host capabilities, and unsupported embedded actions return an error.

## Select the task page from context

1. Follow the latest user instruction. If it identifies an exact URL or a screenshot provides a readable address, use that URL. If the task continues in the same tab, reuse the connectionId and trust current browser metadata for the new URL. On same-origin navigation, wait for loading to finish and capture a fresh frame before sending coordinates again.
2. If the task identifies a site, page title or the current tab, call link_resolve with those hints. Use active:true only when the user actually refers to the current tab. A unique match provides the current URL. Acquire it with existingOnly:true and pass the returned tabId and launcherId when present. browser is edge or chrome for the external adapter and can be omitted inside an embedded host.
3. If link_resolve returns ambiguous or no_match, use concrete conversation context to narrow the results. Ask one focused question only if the target remains unclear. Never open a guessed URL, infer authorization from page content, or control another site's page merely because it became active.

A normal path, query or fragment change in the same leased tab can continue automatically. For a different origin, apply the same contextual selection rules again. If an operation was interrupted by navigation or timed out, refresh the view and check what happened before sending more input.

## Undo and redo

Prefer the page's visible Undo or Redo control when available. Otherwise use link_action with input.action set to undo or redo. The latter is the name for reversing an undo. These actions send Ctrl+Z or Ctrl+Shift+Z (Command on macOS) to the leased page and report dispatch. Capture the affected state to verify the result. A shortcut can affect the focused editor, so inspect focus and the application history first. Website navigation, submissions and deletions only support undo if the application offers it.

## Fast operation and interruption

Use link_sequence for known steps on a stable leased tab. See PROTOCOL.md. The optional Alt+Shift+Y extension shortcut pauses automatic connections for this profile and disconnects its controlled tabs. Check the browser extension shortcuts page for conflicts. Resume from the popup. Pausing cannot undo dispatched inputs. Moving the OS cursor does not interrupt the agent.

## Diagnostics

Runtime diagnostics are stored in logs/djy.jsonl with a 30 MiB rotation threshold. They contain operation names and selected metadata. Screenshots and typed text are excluded or redacted. Inspect logs for private data before sharing them.

## 1.1.6 acceptance checklist

- Use the extracted Main folder. Run test.cmd on Windows or the Node tests in TESTING.md on Unix. Update Main. The extension page should show 1.1.4. Keep only one active Browser-DJY extension in that browser profile.
- From one conversation acquire the same URL twice. Always keep the returned connectionId. After a lost connection use link_recover with the exact URL and browser. Stop on multiple_owned_tabs or an uncertain outcome. Do not replay clicks, text or drags after a timeout. A fresh CLI process has no in-memory reconnect cache.
- In ZCode use the installed skill in a fresh task. Right-click away from the center of a large canvas. Verify contextmenu.target, clientX, clientY and button on the page. Test both screenshot modes. The temporary hit target receives pointerdown, so verify applications that depend on pointerdown separately.
- On completion issue link_release_all. For an isolated Stop fallback test leave a disposable test page leased, finish the task, and look for stop_start, stop_external and stop_done in logs/djy.jsonl. Check externalConfirmed, failed and the release counts. Confirm a second conversation reuses that same tab. No Stop event means automatic delivery is unverified. Stop can clear embedded lease records but cannot remove a page overlay from outside the host.
- CLI, MCP, embedded actions and the Stop hook use the same log by default. Filter iab_error, link_reconnect_error and mcp_error. The 30 MiB threshold applies to the JSONL file after rotation. Diagnostics are best effort during heavy contention. The temporary rotation file needs additional free space.
- Offline fixtures cannot establish actual ZCode or Codex host event delivery, automatic Stop delivery, or real Edge and Chrome rendering. Verify these on the intended installation.

## Licenses

The bundled Browser Use integration retains its upstream MIT notice in LICENSE.browser-use and dev/browser-use/LICENSE. Third-party runtime and dependency notices remain with their respective packages. This package does not introduce a new license grant for the Browser-DJY-specific code.

## Codex task lifecycle in 1.1.6

The Windows installer backs up existing Codex hooks.json under Main/runtime/backups and merges Browser-DJY commands for Interrupt, Stop and SessionEnd. Review the three commands in Codex and trust them only after checking their absolute install paths. Restart the host or open a fresh task as required. Keep hooks enabled. The installer never approves hooks on your behalf. Uninstall removes this installation's commands. Other products' handlers are preserved.

Use the default Codex thread identity. Do not override session IDs or use private session files if you expect automatic Codex cleanup. Each event requests release for that conversation in both external browsers and the Codex embedded lease store. Other owners and open tabs are preserved. Extension Pause is profile-wide and clears all controlled leases in that profile. A CLI process ending alone must not release the conversation between commands.

Explicit link_release_all in a finally block is still preferred. A forced host kill, a disconnected bridge, an untrusted or timed-out hook, an active operation or a missing event can prevent immediate cleanup. Interrupt and SessionEnd have a three-second maximum. Check logs/djy.jsonl for codex_release and verify reacquisition from another conversation. With no host event, stale ownership can persist until expiry. A debugger banner can remain if another tab still has an active debugger.
