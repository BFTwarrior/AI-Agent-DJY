# Development on Windows

## Linux and macOS

Read INSTALL.md and TESTING.md. Use system Node 24+ and the included node_modules. Update both workers together. Use dev/unix-smoke.mjs only in an isolated account. The Windows compiler, registration and Python fixtures below are specific to Windows.

Use a fresh, writable Main extraction with a short path on x64 Windows. Run PowerShell from the folder containing package.json. The archive includes Node 24+, Python, dependencies, browser adapters and the native binary. The build requires the Windows .NET Framework 4.x x64 compiler at the path below and System.Web.Extensions.dll. PowerShell 7 is needed for the ZCode installers. No Python dependencies or npm packages need downloading for this workflow.

~~~powershell
$ErrorActionPreference = 'Stop'
Get-Location
.\bin\node.exe --version
.\python\python.exe -V
Get-Item "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
.\test.cmd
if ($LASTEXITCODE) { throw 'Baseline failed' }
~~~

## Change workflow

1. Read dev/HANDOFF.md and ARCHITECTURE.md. Keep a pristine extraction for comparison. Test in a copy that has never been installed. Running install.cmd would change the current user's browser registrations and Codex skill.
2. Add a focused fixture. For a new action, check src/validation.js, src/link.js, src/mcp-server.js, both workers and both embedded dispatchers. Match their supported capabilities and add explicit errors for unsupported hosts. Document the request and expected observable result in PROTOCOL.md.
3. For the Python bridge, edit dev/browser-use/browser_use/djy.py and synchronize the imported copy using the first command below. If changing a worker, synchronize just worker.js using the second command after reviewing differences. Apply only the relevant command. Do not copy one entire extension or vendor tree over another.

~~~powershell
Copy-Item dev/browser-use/browser_use/djy.py python/Lib/site-packages/browser_use/djy.py
Copy-Item dev/extensions/edge/worker.js dev/extensions/chrome/worker.js
~~~

4. Keep dev/codex/runtime and dev/zcode/runtime versions of dispatch.js, leases.js and policy.js identical. The host-specific entry points differ. Check src/policy.js and browser-side policy copies separately for policy changes.
5. Rebuild after any NativeHost.cs change. Run the wrapper only in a development copy. It compiles to a temporary folder under Main/runtime and replaces Main/DJY.Host.exe on success. It never registers the host. If the binary is in use, switch to a clean copy. Do not stop an unrelated browser or host.

~~~powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\dev\build.ps1
if ($LASTEXITCODE) { throw 'Native build failed' }
~~~

6. Run both suites in TESTING.md, then use RELEASE.md. No Git repository is required. Preserve package-lock.json and third-party notices. Use the release inventory to review additions and deletions. Logs, host registrations, session keys and downloaded artifacts belong outside the inventory.

For 1.1.6 copy src/cursor.js into dev/extensions/edge/overlay.js and dev/extensions/chrome/overlay.js after each renderer change. The packager checks byte equality. The renderer must remain self-contained for serialization. The three snapshot consumers and standalone snapshot must preserve hidden-frame semantics. Avoid retaining cursor URLs, document text or element references in responses.
