<#
.SYNOPSIS
    ScriptRunner Authorized Windows Agent Uninstaller
.DESCRIPTION
    Stops and removes the ScriptRunner Windows Service and cleans up installed
    files. Runs without prompting; no window is launched by this script.

.PARAMETER Silent
    Suppress progress output (unattended removal).

.PARAMETER KeepState
    Keep the device identity and runtime state so a reinstall reuses the same
    device registration.
#>
[CmdletBinding()]
param(
    [string]$InstallDir = "$env:ProgramFiles\ScriptRunnerAgent",
    [string]$StateDir = "$env:ProgramData\ScriptRunnerAgent",
    [switch]$KeepState,
    [switch]$Silent
)

$ErrorActionPreference = "Stop"
$serviceName = "ScriptRunnerAgent"
$logDir = Join-Path $env:ProgramData "ScriptRunner\Logs"
$logFile = Join-Path $logDir "installer.log"

function Write-InstallerLog {
    param([string]$Message)
    try {
        New-Item -ItemType Directory -Force -Path $logDir | Out-Null
        Add-Content -Path $logFile -Value "[$(Get-Date -Format o)] [powershell] $Message"
    } catch { }
}

function Write-Step {
    param([string]$Message, [string]$Color = "Yellow")
    Write-InstallerLog $Message
    if (-not $Silent) { Write-Host $Message -ForegroundColor $Color }
}

Write-InstallerLog "=== PowerShell uninstallation started ==="

if (-not $Silent) {
    Write-Host "==========================================================" -ForegroundColor Cyan
    Write-Host "  ScriptRunner Windows Agent Removal" -ForegroundColor Cyan
    Write-Host "==========================================================" -ForegroundColor Cyan
}

# Require Administrator (normal UAC requirements are preserved)
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
    Write-InstallerLog "FAILED: administrator privileges are required (5)."
    Write-Error "Administrator privileges are required to uninstall the ScriptRunner Windows Service."
    exit 5
}

$service = Get-Service -Name $serviceName -ErrorAction SilentlyContinue

if ($service) {
    Write-Step "[*] Stopping $serviceName service..."
    if ($service.Status -ne "Stopped") {
        Stop-Service -Name $serviceName -Force -ErrorAction SilentlyContinue
        Start-Sleep -Seconds 2
    }

    Write-Step "[*] Deleting service registration..."
    & sc.exe delete $serviceName | Out-Null
    if ($LASTEXITCODE -ne 0) {
        Write-InstallerLog "WARNING: sc.exe delete exited with $LASTEXITCODE."
    }
    Start-Sleep -Seconds 2
} else {
    Write-Step "[!] Service $serviceName is not registered."
}

# Remove the detached worker if it is still running.
Get-Process -Name "ScriptRunnerAgent" -ErrorAction SilentlyContinue | ForEach-Object {
    try { $_.Kill(); $_.WaitForExit(2000) } catch { }
}

if (Test-Path $InstallDir) {
    Write-Step "[*] Removing binaries from $InstallDir..."
    Remove-Item -Path $InstallDir -Recurse -Force -ErrorAction SilentlyContinue
}

if ($KeepState) {
    Write-Step "[*] Keeping device state at $StateDir."
} elseif (Test-Path $StateDir) {
    Write-Step "[*] Removing state data from $StateDir..."
    Remove-Item -Path $StateDir -Recurse -Force -ErrorAction SilentlyContinue
}

Write-Step "[+] ScriptRunner Agent successfully uninstalled." -Color Green
Write-InstallerLog "=== PowerShell uninstallation completed successfully ==="
exit 0
