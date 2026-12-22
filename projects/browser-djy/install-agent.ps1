param([switch]$SkillsOnly, [switch]$Preview)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$version = (Get-Content -LiteralPath "$root\package.json" -Raw | ConvertFrom-Json).version
$ai = Join-Path ${env:ProgramFiles(x86)} 'AI\Browser-DJY'
$dest = Join-Path $ai 'djy'
$homeDir = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { "$HOME\.codex" }
$link = Join-Path $homeDir 'skills\djy'
foreach ($item in 'cli.cmd','mcp.cmd','bin\node.exe','python\python.exe','DJY.Host.exe','dev\codex\runtime\start.js','dev\zcode\runtime\djy-iab.js','skill\djy\SKILL.md') {
  if (!(Test-Path -LiteralPath "$root\$item" -PathType Leaf)) { throw "Missing $item in $root" }
}
# Refuse to overwrite unrelated directories or junctions. Restore the stable target if it was moved.
$entry = Get-Item -LiteralPath $link -Force -ErrorAction SilentlyContinue
if ($entry -and ($entry.LinkType -ne 'Junction' -or $entry.Target -ne $dest)) {
  throw "Existing skill uses a different path. Back up and inspect $link before migration."
}
$plugins = Join-Path $homeDir 'plugins\cache\openai-bundled\browser'
$client = Get-ChildItem -LiteralPath $plugins -Directory -ErrorAction SilentlyContinue |
  Where-Object { $_.Name -as [version] } | Sort-Object { [version]$_.Name } -Descending |
  ForEach-Object { Join-Path $_.FullName 'scripts\browser-client.mjs' } |
  Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
$clientUrl = if ($client) { ([uri]$client).AbsoluteUri } else { '' }
$adapter = ([uri]"$root\dev\codex\runtime\start.js").AbsoluteUri
$cli = "$root\cli.cmd".Replace("'","''")
$details = @"
## Local installation $version

- External Edge, Chrome and custom Chromium runtime at $root
- CLI at $root\cli.cmd. Stdio MCP at $root\mcp.cmd. Verify native host registration points to $root\native-host.json.
- Global skill at $dest\SKILL.md. Read this installation record to locate the runtime.
- ZCode embedded adapter at $root\dev\zcode\runtime\djy-iab.js. Read $root\dev\zcode\SKILL.md and call runCommand(request, env) inside the host.
- Codex embedded adapter at $root\dev\codex\runtime\start.js. Run the following bootstrap inside the host Node REPL and reuse djy. A missing clientURL requires an initialized host agent.

~~~js
const {start} = await import("$adapter")
const djy = await start({clientURL:"$clientUrl"})
nodeRepl.write((await djy({command:"link_list"})).launchers)
~~~

Invoke the external browser CLI from PowerShell. Acquire only the requested URL. Without a host conversation ID, supply a private absolute --session-file path on every call.

~~~powershell
'{"command":"link_list"}' | & '$cli'
'{"command":"link_acquire","browser":"edge","url":"https://xiangqi.plyyard.com/zh/board/"}' | & '$cli'
~~~
"@
$template = [IO.File]::ReadAllText("$root\skill\djy\SKILL.md")
if (!$template.Contains('<!-- INSTALLATION -->')) { throw 'Invalid skill template' }
$text = $template.Replace('<!-- INSTALLATION -->', $details)
if ($Preview) { Write-Output $details; return }
$null = New-Item -ItemType Directory -Path $dest -Force
$null = New-Item -ItemType Directory -Path "$homeDir\skills" -Force
$file = "$dest\SKILL.md"
if (Test-Path -LiteralPath $file) {
  $backup = Join-Path $root ("runtime\backups\" + (Get-Date -Format yyyyMMdd-HHmmss-fff))
  $null = New-Item -ItemType Directory -Path $backup -Force
  Copy-Item -LiteralPath $file -Destination $backup
  Write-Output "Backup $backup"
}
[IO.File]::WriteAllText($file,$text,[Text.UTF8Encoding]::new($false))
if (!$entry) { $null = New-Item -Path $link -ItemType Junction -Target $dest }
if ([IO.File]::ReadAllText("$link\SKILL.md") -ne $text) { throw 'Skill verification failed' }
if (!$SkillsOnly) { & "$root\register.ps1" }
& "$root\python\python.exe" -B -X utf8 "$root\dev\codex\hooks.py"
if ($LASTEXITCODE) { throw 'Could not install Codex lifecycle hooks' }
Write-Output "Review and trust the Browser-DJY hooks in Codex before testing."
Write-Output $details
foreach ($browser in 'Microsoft\Edge','Google\Chrome') {
  $key = Get-Item -LiteralPath "HKCU:\Software\$browser\NativeMessagingHosts\com.djy.bridge" -ErrorAction SilentlyContinue
  $actual = if ($key) { $key.GetValue('') } else { 'not registered' }
  Write-Output "$browser -> $actual"
  if (!$SkillsOnly -and $actual -ne "$root\native-host.json") { throw 'Registration mismatch' }
}
Write-Output 'Verify link_list and host availability separately. Do not report untested channels as ready.'
