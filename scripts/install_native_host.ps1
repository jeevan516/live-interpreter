<#
.SYNOPSIS
  Registers (or removes) the Live Interpreter native messaging host for Chrome, for the current user only.

.DESCRIPTION
  Lets the Chrome extension start the local interpreter server on demand.
  Writes the host manifest to %LOCALAPPDATA%\LiveInterpreter\ and one per-user registry value under
  HKCU\Software\Google\Chrome\NativeMessagingHosts\com.live_interpreter.host. Nothing is installed system-wide,
  no admin rights are needed. Run it again after moving the repository folder.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\scripts\install_native_host.ps1
  powershell -ExecutionPolicy Bypass -File .\scripts\install_native_host.ps1 -Uninstall
#>
param(
    [switch]$Uninstall,
    [string]$ExtensionId = 'ngfaaeflagppjhidbcijijmpffaiohll'
)

$ErrorActionPreference = 'Stop'
$HostName = 'com.live_interpreter.host'
$RegKey = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$HostName"
$TargetDir = Join-Path $env:LOCALAPPDATA 'LiveInterpreter'
$ManifestPath = Join-Path $TargetDir "$HostName.json"

if ($Uninstall) {
    if (Test-Path $RegKey) { Remove-Item -Path $RegKey -Recurse -Force; Write-Host "Removed $RegKey" }
    if (Test-Path $ManifestPath) { Remove-Item -Path $ManifestPath -Force; Write-Host "Removed $ManifestPath" }
    Write-Host 'Native host uninstalled.'
    return
}

if ($ExtensionId -notmatch '^[a-p]{32}$') { throw "Not a valid Chrome extension ID: $ExtensionId" }
$RepoRoot = Split-Path -Parent $PSScriptRoot
$HostCmd = Join-Path $RepoRoot 'native-host\live_interpreter_host.cmd'
if (-not (Test-Path $HostCmd)) { throw "Host wrapper not found: $HostCmd" }

New-Item -ItemType Directory -Force -Path $TargetDir | Out-Null
$manifest = [ordered]@{
    name            = $HostName
    description     = 'Starts the local Live Interpreter server on demand'
    path            = $HostCmd
    type            = 'stdio'
    allowed_origins = @("chrome-extension://$ExtensionId/")
}
# UTF-8 without BOM (Chrome rejects a BOM)
[System.IO.File]::WriteAllText($ManifestPath, ($manifest | ConvertTo-Json), (New-Object System.Text.UTF8Encoding($false)))

New-Item -Path $RegKey -Force | Out-Null
Set-ItemProperty -Path $RegKey -Name '(default)' -Value $ManifestPath

Write-Host "Installed native host '$HostName' for extension $ExtensionId"
Write-Host "  manifest: $ManifestPath"
Write-Host "  registry: $RegKey"
Write-Host 'Reload the extension in chrome://extensions, then open the side panel: the server starts by itself.'
