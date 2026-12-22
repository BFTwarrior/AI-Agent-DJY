# Build only in a writable development copy. No registration or process termination.
$ErrorActionPreference = 'Stop'
$main = Split-Path $PSScriptRoot
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (!(Test-Path -LiteralPath $compiler)) { throw 'Install the Windows .NET Framework 4.x x64 compiler.' }
$work = Join-Path $main ('runtime\build-' + [guid]::NewGuid())
$oldTemp = $env:TEMP
$oldTmp = $env:TMP
try {
    [IO.Directory]::CreateDirectory($work) | Out-Null
    $env:TEMP = $work
    $env:TMP = $work
    $exe = Join-Path $work 'DJY.Host.exe'
    & $compiler /nologo /target:exe /optimize+ /platform:anycpu /reference:System.Web.Extensions.dll "/out:$exe" (Join-Path $main 'NativeHost.cs')
    if ($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath $exe)) { throw 'Native host build failed.' }
    Copy-Item -LiteralPath $exe -Destination (Join-Path $main 'DJY.Host.exe') -Force
    Get-FileHash -LiteralPath (Join-Path $main 'DJY.Host.exe')
} finally {
    $env:TEMP = $oldTemp
    $env:TMP = $oldTmp
    if (Test-Path -LiteralPath $work) {
        if (Test-Path -LiteralPath "$work\DJY.Host.exe") { Remove-Item -LiteralPath "$work\DJY.Host.exe" }
        [IO.Directory]::Delete($work)
    }
}
