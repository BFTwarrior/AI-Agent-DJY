#Requires -Version 7
param([switch]$Preview)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path "$PSScriptRoot\..\..").Path
$adapter = Join-Path $PSScriptRoot 'runtime\djy-iab.js'
if (!(Test-Path -LiteralPath $adapter -PathType Leaf)) { throw 'Missing ZCode adapter' }
$target = Join-Path $env:USERPROFILE '.zcode\skills\djy'
$template = [IO.File]::ReadAllText("$root\skill\djy\SKILL.md")
$details = @"
## ZCode installation

Main directory $root
External Edge / Chrome CLI $root\cli.cmd
External stdio MCP $root\mcp.cmd
For the embedded browser read $PSScriptRoot\SKILL.md and use the host browser object.
Import runCommand from $(([uri]$adapter).AbsoluteUri)
Use runCommand(request, { browser }) with the host session identity. Do not copy the runtime or set stateDir.
Use link_release_all in the same host before reporting completion. Stop is a fallback.
Diagnostics $root\logs\djy.jsonl
"@
if (!$template.Contains('<!-- INSTALLATION -->')) { throw 'Invalid skill template' }
$text = $template.Replace('<!-- INSTALLATION -->', $details)
if ($Preview) { Write-Output $details; return }
$backup = $null
if (Test-Path -LiteralPath $target) {
  $item = Get-Item -LiteralPath $target -Force
  $file = Join-Path $target 'SKILL.md'
  if ($item.LinkType -or !(Test-Path -LiteralPath $file -PathType Leaf) -or
      [IO.File]::ReadAllText($file) -notmatch '(?m)^name:\s*djy\s*$') {
    throw "Inspect unrelated skill or junction at $target before migration."
  }
  # Rename on the same volume, outside the active skills directory. Keep all local edits.
  $backup = Join-Path "$env:USERPROFILE\.zcode" ("djy-backup-" + [guid]::NewGuid())
  $null = New-Item -Type Directory -Path (Split-Path $backup) -Force
  Move-Item -LiteralPath $target -Destination $backup -ErrorAction Stop
  Write-Output "Previous skill backed up to $backup"
}
try {
  $null = New-Item -Type Directory -Path $target -Force
  [IO.File]::WriteAllText("$target\SKILL.md",$text,[Text.UTF8Encoding]::new($false))
  if ([IO.File]::ReadAllText("$target\SKILL.md") -cne $text) { throw 'Skill verification failed' }
} catch {
  if ($backup) {
    if (Test-Path -LiteralPath $target) { Move-Item -LiteralPath $target -Destination "$backup.failed" }
    Move-Item -LiteralPath $backup -Destination $target
  }
  throw
}
Write-Output $details
