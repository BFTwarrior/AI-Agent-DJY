# Handoff for Browser-DJY 1.1.6

Browser-DJY combines portable Windows runtimes with Node.js 24+ entry points for Linux and macOS. It provides visible-pointer control of an existing page through a CLI, stdio MCP, native messaging hosts, and embedded Codex/ZCode adapters. The product name is **Browser-DJY**, the technical namespace is **DJY**, and the lowercase package/module/path token is **djy**.

The source tree is intended to be auditable on its own. Binary release archives, portable Python, `node_modules`, and generated runtime state are excluded from Git and distributed through Releases or recreated locally. No previous conversation, Git history or original build directory is required for the documented offline workflow.

## Rename map

The legacy names below are retained only as migration references. Active code, filenames, manifests, scripts, tests and current documentation use the new names.

| Area | Legacy | Browser-DJY 1.1.6 |
| --- | --- | --- |
| Product / display name | `BrowserYDJ` | `Browser-DJY` |
| Package / module / identifier | `browserydj` | `djy` |
| Environment variable prefix | `BROWSERYDJ_*` | `DJY_*` |
| Native Messaging host | `com.browserydj.bridge` | `com.djy.bridge` |
| Unix state directory | `~/.browserydj` | `~/.djy` |
| Unix socket directory | `/tmp/ydj-<private-id>` | `/tmp/djy-<private-id>` |
| Windows pipe prefix | `BrowserYDJ.v10.` | `DJY.v10.` |
| Windows log mutex | `BrowserYDJ.log.` | `DJY.log.` |
| Windows host binary | `BrowserYDJ.Host.exe` | `DJY.Host.exe` |
| Root Python entry | `browserydj.py` | `djy.py` |
| Vendored bridge module | `browser_use.browserydj` | `browser_use.djy` |
| ZCode adapter | `dev/zcode/runtime/browserydj-iab.js` | `dev/zcode/runtime/djy-iab.js` |
| Skill directory | `skill/browserydj/` | `skill/djy/` |
| MCP server name | `BrowserYDJ` | `Browser-DJY` |
| Pointer DOM marker | `data-browserydj-browser-pointer` | `data-djy-browser-pointer` |
| Pointer ID prefix | `browserydj-pointer-` | `djy-pointer-` |
| Log file | `browserydj.jsonl` | `djy.jsonl` |
| Codex package | `browserydj-codex` | `djy-codex` |
| Codex/ZCode package | `browserydj` | `djy` |
| Windows identity registry | `HKCU\Software\BrowserYDJ\IdentityV1` | `HKCU\Software\Browser-DJY\IdentityV1` |

The Edge and Chrome `key` fields were not changed. Their extension IDs remain:
`edge: nnkcihbckpiipicfdncmabelpkmbkmjf`, `chrome: pllknbkgnfabpahmmhjfghcemeonhoaf`.
The bridge manifests remain version **1.1.4** and the native protocol remains **10**.

## Architecture

### External browser path (Windows)

```text
cli.cmd (--json-lines) or mcp.cmd (--cli-mcp)
  -> djy.py -> bundled browser_use.cli -> browser_use.djy
  -> bin\node.exe src/mcp-server.js over stdio MCP
  -> src/link.js -> named pipe DJY.v10.<connectionId> -> DJY.Host.exe
  -> browser Native Messaging host com.djy.bridge
  -> dev/extensions/<browser>/worker.js
  -> leased tab through chrome.tabs and chrome.debugger
```

`DJY.Host.exe` enforces protocol 10, redacts capabilities, serializes pending jobs, and owns the native lease state. `src/mcp-server.js` exposes the same contract as the CLI. `src/link.js` is the Node transport and discovery layer. The extension worker is the only code that talks to the browser tab.

### External browser path (Linux and macOS)

`install-unix.js` creates per-user Native Messaging manifests and shell wrappers under `runtime/unix/`. The browser launches that wrapper as the native host; `src/unix-host.js` mirrors `NativeHost.cs`. `src/unix.js` discovers sockets under `~/.djy` and `/tmp/djy-<private-id>/`. `src/unix-entry.js` loads the Unix identity and then the shared CLI or MCP server. The browser account must be the same account as the client, unless a verified sudo drop is in progress.

### Embedded paths

- Codex: `dev/codex/runtime/start.js` and `codex.js` execute inside the host Node REPL; `dev/codex/runtime/release.js` is the lifecycle hook path.
- ZCode: `dev/zcode/runtime/djy-iab.js` executes inside the ZCode host; `dev/zcode/runtime/on-stop.js` is the Stop fallback.
- Both adapters share equivalent `dispatch.js`, `leases.js`, and `policy.js` files. Embedded state lives under `runtime/codex-iab` or `runtime/zcode-iab`.

### Workspace paths

- Main source: the directory containing `package.json`, `src/`, `dev/`, `NativeHost.cs` and `djy.py`.
- Extensions: `dev/extensions/edge` and `dev/extensions/chrome`.
- Generated Unix runtime: `runtime/unix` (never commit it).
- Shared project browser/agent state: `~/.djy` on Unix; `runtime/` inside the extracted Main on Windows.

## Installation

### Windows release bundle

1. Extract `Browser-DJY-1.1.6.zip`, then extract `Browser-DJY-1.1.6-Main.zip` to a permanent writable directory.
2. Run `install.cmd` from Main. It registers `com.djy.bridge`, migrates the protected identity key, and installs the Codex skill.
3. Extract the matching `Browser-DJY-1.1.6-Edge-Extension.zip` or `Browser-DJY-1.1.6-Chrome-Extension.zip`, enable developer mode in the browser, and load the folder containing `manifest.json`.
4. For ZCode, use the PowerShell 7 scripts under `dev/zcode/`.
5. Verify with `'{"command":"link_list"}' | & .\cli.cmd`.

### Linux and macOS from source

```sh
node --version                 # Node 24+ required
node install-unix.js
cat runtime/unix/INSTALLATION.md
export DJY_SESSION_ID="$(node -p 'crypto.randomUUID()')"
printf '%s\n' '{"command":"link_list"}' | ./runtime/unix/cli
printf '%s\n' '{"command":"link_release_all"}' | ./runtime/unix/cli
node install-unix.js --remove
```

The installer writes private per-user manifests for `com.djy.bridge` and creates wrappers in `runtime/unix/`. Direct root installation is supported for root-only containers, including a group-writable root-owned HOME (for example mode 2770). World-writable directories without the sticky bit, non-root ownership, and non-directories are rejected. Under sudo, the installer verifies and returns to the original account before writing. Use a separate writable Main copy per account.

### Tests and packaging

- Node regression suite: `npm test` (Node 24+; requires the installed `node_modules` or `npm ci`).
- Unix isolated smoke: `DJY_ISOLATED_TEST=1 node dev/unix-smoke.mjs` in a disposable account.
- Build the release bundle from a Windows development copy using `dev/build.ps1` and `dev/package.py`; see [RELEASE.md](../RELEASE.md).
- Packaging is intentionally separate from registration, browser reload, and publication.

## Protocol summary

- Native Messaging framing is a four-byte little-endian length followed by UTF-8 JSON.
- Protocol version is `10`; it is independent of the product/package version.
- The CLI consumes one JSON object per line and returns `{"ok":true,"result":...}` or `{"ok":false,"error":"..."}`.
- MCP tool names use `browser_link_*`; images may be returned as MCP content. `src/link.js` and `src/validation.js` are the executable contract.
- The initial hello carries protocol, browser, host, connectionId, launcherId, bridgeVersion, owner and expiry. The host fingerprints the session capability and never forwards the raw value.
- Tab acquisition uses a prepared result followed by a `commitLease` acknowledgement. Lease duration is 15 minutes. Job IDs correlate replies.
- Named input limits: Unix accepts up to 512 KiB including the terminating LF; `NativeHost.cs` accepts fewer than 8192 bytes before LF. Never split or retry an uncertain input automatically.
- Main commands include `link_list`, `link_resolve`, `link_acquire`, `link_open`, `link_recover`, `link_capture`, `link_action`, `link_sequence`, `link_release`, `link_disconnect`, `link_release_all`, `link_close`, and `link_cleanup`.
- Background control scopes focus emulation to a single render or input and resets it in `finally`. It never restores the window or selects an existing tab. See [PROTOCOL.md](../PROTOCOL.md) for the full contract.

### Environment variables

- Identity: `DJY_SESSION_ID`, `DJY_CAPABILITY` (internal transport capability; never print it), `DJY_LOG_DIR`, `DJY_BROWSER_RUNTIME`.
- Browser selection: `DJY_EDGE_EXECUTABLE`, `DJY_CHROME_EXECUTABLE`, `DJY_BROWSER_EXECUTABLE`, and `DJY_<BROWSER>_EXECUTABLE`.
- Testing: `DJY_TEST_SLOT`, `DJY_TEST_LAUNCHER`, `DJY_ISOLATED_TEST`, `DJY_CURSOR_SAMPLE`, `DJY_RUNTIME`.
- Host-provided identities remain supported: `CODEX_THREAD_ID`, `CODEX_SESSION_ID`, `ZCODE_SESSION_ID`, `CLAUDE_SESSION_ID`, and `CLAUDE_CODE_SESSION_ID`.

## Storage and permissions

- Unix state directory: `~/.djy`, mode `0700`; contains `user.key` (mode `0600`), `logs/djy.jsonl`, and `slots/`.
- Unix IPC: `~/.djy/ipc-id` and `/tmp/djy-<private-id>/`; preserve them during upgrades.
- Windows identity: `HKCU\Software\Browser-DJY\IdentityV1`; protected key: `runtime/identity/user.key`.
- Logs rotate at 30 MiB. Screenshots, typed text, capabilities, session identifiers and secrets are redacted or excluded before writing; inspect logs before sharing anyway.
- Generated files (`runtime/`, `logs/`, `node_modules/`, `python/`, `DJY.Host.exe`) must not be committed.

## Known limitations and compatibility notes

- The native host rename to `com.djy.bridge` is intentional and breaking for the host registration. There is no automatic dual-registration or legacy-host fallback. Remove an old registration, reload the extension, and register the new host.
- The state directory rename to `~/.djy` does not automatically copy legacy user state. The extension signing keys and extension IDs are unchanged, but existing browser profiles should be reloaded after updating the unpacked extension.
- Edge and Chrome bridge manifests remain 1.1.4 even though the product package is 1.1.6; this is the documented Main-only compatibility baseline and native protocol 10 remains unchanged.
- Live Linux and macOS browser verification is still required. Synthetic Unix native-messaging and embedded fixtures do not prove real host event delivery or browser rendering.
- ZCode Stop delivery, installed extension navigation/background rendering, delayed mouse release on real pages, and actual editor undo/redo remain live-acceptance items.
- The release ZIP is not committed to Git. The repository stores source only by policy; build the bundle separately for distribution.
- `DJY.Host.exe` is a compiled Windows artifact built from `NativeHost.cs`; rebuild it on Windows with `dev/build.ps1` after changing the C# host. The checked-in source tree is authoritative.

## First assignment for a new maintainer

Read [ARCHITECTURE.md](../ARCHITECTURE.md), [PROTOCOL.md](../PROTOCOL.md), [TESTING.md](../TESTING.md) and [RELEASE.md](../RELEASE.md). Run `npm test` first, then exercise `node install-unix.js` and `link_list` in a disposable account. For a first regression improvement, exercise a late mouse press and its eventual release in `dev/tabs.test.mjs` alongside the delayed keyboard fixture. Preserve the pending-input fence and never replay uncertain input.
