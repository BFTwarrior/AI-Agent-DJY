# Changelog

## 1.1.6

- Rebranded the distribution to **Browser-DJY 1.1.6** (formerly BrowserYDJ). Product labels, package names, filenames, native host registration, environment variables, state paths, code identifiers and documentation now use Browser-DJY / DJY.
- Native Messaging host is `com.djy.bridge`; Unix state is `~/.djy`; environment variables use the `DJY_` prefix; the Windows identity registry key is `HKCU\Software\Browser-DJY\IdentityV1`.
- Rebuilt `DJY.Host.exe` from `NativeHost.cs` so the assembly name and the named-pipe prefix (`DJY.v10.`) match the renamed runtime.
- The Edge and Chrome manifest signing keys and extension IDs are unchanged. Both bridge manifests remain bridge version 1.1.4 and native protocol 10.
- Allow group-writable root-owned directories during direct root installation on Unix, such as a 2770 HOME. World-writable directories without the sticky bit, non-root ownership and non-directories are still rejected.
- Main-only update. Both extension manifests remain at 1.1.4 and protocol 10.

## 1.1.5

- Allow direct root installation and removal on Unix, including root-only containers. Warn on root use and check directory ownership before writing.
- Under sudo, return to the verified original user before files or locks are created. Reject incomplete or mismatched sudo identity.
- Main-only update. Both extension manifests remain at 1.1.4 and protocol 10.

## 1.1.4

- Add Linux and macOS per-user Native Messaging manifests, private Unix sockets, CLI, MCP and release hooks. Keep protocol 10 and the Windows portable installation.
- Use Command for undo/redo on macOS. Resolve stable macOS application bundles and use filesystem slot locks on Darwin.
- Serialize Unix log rotation and run native ownership, recovery and timeout fixtures against the current platform host.
- See INSTALL.md for Node prerequisites, optional skill and hook setup, and the limits of host-specific verification.

## 1.1.3

- Reuse exact URLs for external link_open and link_acquire. Do not create a replacement when an existing match is occupied, excluded, frozen or discarded.
- Try one in-place thaw before renderer input or capture. Preserve the original target and stop on failed recovery.
- Track the actual Edge browser process after a dedicated slot launch handoff.
- Record temporary creation separately from control leases for explicit cleanup in the same browser session. Protect borrowed tabs and user-adopted temporary pages.
- Carry the Windows user identity forward before changing registrations. Upgrade both Main and the selected bridge. Protocol 10 stays unchanged.

## 1.1.2
- Set the rainbow rim to one CSS pixel per edge after cursor scaling. Slow each lap to 4.8 seconds.
- Target background and minimized Edge and Chrome pages without selecting them. Use temporary renderer focus and reuse one overlay. Update Main and the extension. Protocol 10 is unchanged.

## 1.1.1
- Merge Codex Interrupt, Stop and SessionEnd release hooks on Windows installation. Clear profile leases when pausing the extension. Stop owned sequences and defer cleanup for outstanding operations.

- Black cursor with seven moving color bands along SVG contours. No caption. Slightly larger arrow around the original hotspot. System cursor untouched.
- Ordered sequences with one optional final frame, partial completion and interruption checks. Extension shortcut Alt+Shift+Y invokes profile pause. Update Main and the browser extension together. Native protocol remains 10.

## 1.1.0

- Windows-style black cursors with white outlines, context-sensitive hotspots, animated busy states, grab transitions and stationary hover updates.
- Add pointer.shape and pointer.cursorSource on supported samples. Codex appearance remains host-managed. See PROTOCOL.md for fallback behavior.
- Update both Main and the selected browser extension to 1.1.0 for these features. Protocol 10 and extension keys are unchanged.

## 1.0.2

This release requires bridge version 1.0.2 for external tab control features. Future Main updates may reuse this bridge.

- Activate the leased tab before capture or input. Wait and lease management do not select tabs.
- Use one Chrome DevTools Protocol session for viewport reads, the pointer overlay and screenshots. Identify renderer timeouts by stage.
- Keep pointer cleanup and screenshot visibility on the same channel. Stop work if the document changes.

- Resolve an open tab by task context and continue with the existing lease after same-origin navigation.
- Add undo and redo actions for page-level edit history.

## 1.0.1

- Pin embedded leases to one directory per host and load ZCode from the installed Main folder.
- Remove unsupported locator position arguments and aim the right button at a two-pixel hit target.
- Join concurrent exact-URL acquisitions in a transport, check ownership during recovery and reject ambiguous recovery.
- Retry a timed-out viewport read once before sending input. Never replay a pointer operation automatically.
- Record embedded, MCP and Stop events in the shared rotating diagnostic log. Use hashed connection references.
- After upgrading, regenerate both the ZCode skill and Stop hook and load the matching extension. See INSTALL.md.

## 1.0.0

- English-first distribution based on patched 0.1.1.
- Includes ZCode Stop hook setup and conversation-scoped bulk release.
- Defers external debugger attachment until screenshot or input and detaches on release.
- Keeps CLI ownership across short invocations and reuses exact-URL tabs.
- Includes Edge, Chrome, Codex and ZCode adapters and rolling diagnostic logging.
