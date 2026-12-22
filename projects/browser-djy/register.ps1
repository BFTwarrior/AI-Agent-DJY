param([switch]$Uninstall)
$ErrorActionPreference = 'Stop'
$hostName = 'com.djy.bridge'
$manifest = Join-Path $PSScriptRoot 'native-host.json'
$program = Join-Path $PSScriptRoot 'DJY.Host.exe'
if (!$Uninstall) {
  if (!(Test-Path -LiteralPath $program -PathType Leaf)) { throw 'Missing DJY.Host.exe' }
  # Resolve the previous registration before writing either browser key.
  & "$PSScriptRoot\python\python.exe" -B -X utf8 "$PSScriptRoot\dev\migrate-identity.py"
  if ($LASTEXITCODE) { throw 'Identity migration failed. Existing browser registration preserved.' }
  $ids = Get-Content -LiteralPath "$PSScriptRoot\origins.json" -Raw | ConvertFrom-Json
  $config = @{
    name=$hostName
    description='Browser-DJY 1.1.6'
    path=$program
    type='stdio'
    allowed_origins=@("chrome-extension://$($ids.edge)/", "chrome-extension://$($ids.chrome)/")
  }
  [IO.File]::WriteAllText($manifest, ($config | ConvertTo-Json), [Text.UTF8Encoding]::new($false))
}
foreach ($browser in 'Google\Chrome','Microsoft\Edge') {
  $path = "Software\$browser\NativeMessagingHosts\$hostName"
  $registry = [Microsoft.Win32.Registry]::CurrentUser
  if ($Uninstall) {
    $key = $registry.OpenSubKey($path, $true)
    if ($key) {
      try { if ($key.GetValue('') -eq $manifest) { $key.DeleteValue('') } }
      finally { $key.Dispose() }
    }
  } else {
    $key = $registry.CreateSubKey($path)
    try { $key.SetValue('', $manifest) }
    finally { $key.Dispose() }
  }
}
Write-Output 'Browser-DJY registration updated for the current user.'
