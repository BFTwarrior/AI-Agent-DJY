# Troubleshooting

## Unix startup

Check runtime/unix/INSTALLATION.md and the manifest printed at installation. Check Node, HOME, filesystem permissions, shared /tmp namespace, executable mount flags and the extension ID. A Linux subsystem cannot directly register the browser of its Windows host. Unix locks recover automatically after the owning PID exits. A reused live PID can delay recovery. Preserve ~/.djy/ipc-id across upgrades. Never delete active sockets, user.key or browser profiles to fix discovery.

First identify the exact installation used by the agent. Check the installed skill's paths, current browser, extension source directory and link_list. Compare registration with the intended Main directory. These PowerShell checks only read registration.

~~~powershell
foreach ($browser in 'Microsoft\Edge','Google\Chrome') {
  $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey("Software\$browser\NativeMessagingHosts\com.djy.bridge")
  if ($key) { try { $key.GetValue('') } finally { $key.Dispose() } }
}
Get-Content .\logs\djy.jsonl -Tail 30
~~~

| Symptom | Diagnosis and recovery |
| --- | --- |
| extension_offline or no launcher | Verify the browser is running, extension enabled, matching extension ID in origins.json and registered native-host.json path and executable. A newer extension can still point to an older Main. Follow INSTALL.md only for an authorized installation. |
| choose_launcher_id, ambiguous, no_match | Supply the requested profile's launcherId and narrow site/title hints. Recheck the current URL. A browser settings tab is outside HTTP(S). Do not guess or create duplicate tabs. |
| tab_owned_by_other, not_owner | Compare conversation identity, private session file, installation root and embedded host. Restore the original identity. Release from the owning conversation or allow expiry. Never delete another session's lease. |
| link_closed, link_reconnect_unconfirmed | Inspect link_list and recover with current exact URL and launcher. Retain the newest returned ID. A new CLI process cannot use the previous process's reconnect cache. Stop on multiple_owned_tabs. |
| link_busy or input_timeout | The original operation may still be pending. Allow it to settle. Check for pressed state and actual page effects before the next command. Do not blindly retry input. |
| page_timeout on older workers | A timed-out script may still run in a background tab. Confirm actual loaded worker and bridge version. 1.1.6 uses temporary focus emulation. The worker tries one thaw on a frozen renderer. Inspect tab_frozen, thaw_timeout, thaw_failed or tab_discarded. Do not open a replacement or retry uncertain input. The user can resume the tab before retrying. Check background_focus_timeout, debugger_attach_timeout, frame_lookup_timeout, page_context_timeout, viewport_timeout, pointer_render_timeout and screenshot_timeout separately. |
| Invalid request or missing response | Validate fields, identity and UTF-8 byte size against PROTOCOL.md. A valid action object may exceed native pipe capacity. First try a small read-only query. |
| Wheel unexpectedly zooms a chart | A chart can map wheel to zoom. Inspect app state, avoid wheel for pointer movement and require deliberate allowWheel. |
| Embedded right-click fails | Check the installed adapter import, refresh the generated skill after relocation and verify event coordinates. Older locator position options failed on ZCode. Do not patch only a generated skill copy. |
| Task ended but page still occupied | CLI EOF is intentionally persistent. Inspect release counts and Stop delivery. Custom sessions need explicit release. A stale overlay and an active lease are separate symptoms. |
| Build or package fails | Use a new extraction. Check compiler, path length, lock version, mirrors, inventory and output path. Do not disable identity checks or overwrite a known-good archive. |

Default diagnostic file is logs/djy.jsonl. Rotation retains recent entries at a 30 MiB threshold. Temporary rotation can require additional space. Missing events do not prove an action never ran. Share only reviewed, redacted excerpts with timestamps, error names and surface versions.
