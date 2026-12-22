#Requires -Version 7
param([switch]$Preview)
$ErrorActionPreference = 'Stop'
$runtime = (Resolve-Path -LiteralPath "$PSScriptRoot\..\..").Path
$runner = Join-Path $runtime 'bin\node.exe'
$script = Join-Path $PSScriptRoot 'runtime\on-stop.js'
foreach ($file in $runner, $script) {
  if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw "Missing $file" }
}
$config = Join-Path $env:USERPROFILE '.zcode\cli\config.json'
$original = $null
$settings = if (Test-Path -LiteralPath $config) {
  $original = [IO.File]::ReadAllText($config)
  $original | ConvertFrom-Json -AsHashtable -Depth 100
} else { @{} }
if (!$settings.Contains('hooks')) { $settings.hooks = @{} }
if (!$settings.hooks.Contains('events')) { $settings.hooks.events = @{} }
if ($settings.hooks.events.Count -gt 0 -and !$settings.hooks.enabled) {
  throw 'Existing ZCode hooks are disabled. Enable them in ZCode or install Browser-DJY as a separate plugin.'
}
$settings.hooks.enabled = $true
$stop = @($settings.hooks.events.Stop | Where-Object { $_ })
$argsPath = $script.Replace('\','/')
foreach ($entry in $stop) {
  $entry.hooks = @($entry.hooks | Where-Object {
    $_.type -ne 'process' -or @($_.args | Where-Object {
      $_ -match 'Browser-DJY[^\\/]*[\\/](?:.*[\\/])?dev[\\/]zcode[\\/]runtime[\\/]on-stop\.js$'
    }).Count -eq 0
  })
}
$settings.hooks.events.Stop = @($stop | Where-Object {$_.hooks.Count -gt 0}) + @(@{
  hooks = @(@{ type='process'; command=$runner.Replace('\','/'); args=@($argsPath); timeoutMs=15000 })
})
if ($Preview) { Write-Output $script; return }
$backupDir = Join-Path $runtime ('runtime\backups\' + (Get-Date -Format yyyyMMdd-HHmmss-fff))
$null = New-Item -ItemType Directory -Path $backupDir -Force
$null = New-Item -ItemType Directory -Path (Split-Path -Parent $config) -Force
$temp = "$config.djy-$PID.tmp"
[IO.File]::WriteAllText($temp, ($settings | ConvertTo-Json -Depth 100), [Text.UTF8Encoding]::new($false))
if (Test-Path -LiteralPath $config) {
  if ([IO.File]::ReadAllText($config) -cne $original) {
    [IO.File]::Delete($temp)
    throw 'ZCode configuration changed during installation. Run this installer again.'
  }
  [IO.File]::WriteAllText((Join-Path $backupDir 'zcode-config.json'), $original, [Text.UTF8Encoding]::new($false))
  [IO.File]::Move($temp, $config, $true)
}
else { [IO.File]::Move($temp, $config) }
Write-Output "Registered Browser-DJY Stop hook at $script"
