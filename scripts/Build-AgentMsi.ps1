<#
.SYNOPSIS
    Builds a per-organization Windows Installer (.msi) package for the agent.

.DESCRIPTION
    The MSI wraps the already-published, signed ScriptRunnerAgent.exe together
    with an organization-specific appsettings.json and README.txt. Installation
    deploys the binary to %ProgramFiles%\ScriptRunnerAgent, writes the
    configuration beside it and registers/starts the ScriptRunnerAgent service.

    The packaged configuration carries the organization's enrollment key, so the
    service enrolls without any manual configuration. Build one MSI per
    organization; never share an MSI between organizations.

    Requires the WiX Toolset v5 CLI (`dotnet tool install --global wix`).

.PARAMETER AgentExe
    Published agent executable. Default: agent\publish\ScriptRunnerAgent.exe

.PARAMETER ConfigPath
    appsettings.json containing the organization endpoint and enrollment key.

.PARAMETER ReadmePath
    README.txt packaged next to the binary.

.PARAMETER OutputPath
    Destination .msi file.

.PARAMETER ProductName
    Display name shown in Apps & features.

.PARAMETER Version
    Numeric product version (default: the value in ScriptRunnerAgent.csproj).

.PARAMETER UpgradeCode
    Stable GUID shared by every build of the same product line so an MSI upgrade
    replaces the previous installation instead of stacking beside it.

.EXAMPLE
    pwsh scripts\Build-AgentMsi.ps1 -ConfigPath out\appsettings.json -OutputPath out\agent.msi
#>
[CmdletBinding()]
param(
    [string]$AgentExe,
    [Parameter(Mandatory = $true)][string]$ConfigPath,
    [Parameter(Mandatory = $true)][string]$ReadmePath,
    [Parameter(Mandatory = $true)][string]$OutputPath,
    [string]$ProductName = "ScriptRunner Endpoint Agent",
    [string]$Version,
    [string]$UpgradeCode = "F3B0A4C6-2D58-4E71-9C3A-7B6E5D1F8A92"
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$source = Join-Path $root "agent/Installer/msi/AgentMsi.wxs"

if (-not $AgentExe) {
    $AgentExe = Join-Path $root "agent/publish/ScriptRunnerAgent.exe"
}

if (-not $Version) {
    $project = Join-Path $root "agent/ScriptRunnerAgent.csproj"
    [xml]$csproj = Get-Content -Path $project
    $Version = ($csproj.Project.PropertyGroup | Where-Object { $_.Version } | Select-Object -First 1).Version
    if (-not $Version) { $Version = "1.0.0" }
}

foreach ($required in @($source, $AgentExe, $ConfigPath, $ReadmePath)) {
    if (-not (Test-Path $required)) {
        throw "$required not found. Build the agent first: dotnet publish agent\ScriptRunnerAgent.csproj -c Release -o agent\publish"
    }
}

# Resolve the WiX CLI. A `dotnet tool install --global wix` puts wix.exe in the
# user's .dotnet\tools directory, which is not always on PATH in CI shells.
$wixCommand = Get-Command wix -ErrorAction SilentlyContinue
$wix = if ($wixCommand) { $wixCommand.Source } else { $null }
if (-not $wix) {
    $candidate = Join-Path $env:USERPROFILE ".dotnet/tools/wix.exe"
    if (Test-Path $candidate) { $wix = $candidate }
}
if (-not $wix) {
    throw "The WiX Toolset CLI was not found. Install it with: dotnet tool install --global wix"
}

$outputDir = Split-Path -Parent $OutputPath
if ($outputDir) { New-Item -ItemType Directory -Force -Path $outputDir | Out-Null }
if (Test-Path $OutputPath) { Remove-Item $OutputPath -Force }

# Absolute paths: wix runs with its own working directory, and relative source
# paths in the .wxs would resolve against the wrong folder.
$AgentExe = (Resolve-Path $AgentExe).Path
$ConfigPath = (Resolve-Path $ConfigPath).Path
$ReadmePath = (Resolve-Path $ReadmePath).Path

& $wix build $source `
    -arch x64 `
    -d "AgentExe=$AgentExe" `
    -d "ConfigJson=$ConfigPath" `
    -d "Readme=$ReadmePath" `
    -d "Version=$Version" `
    -d "ProductName=$ProductName" `
    -d "UpgradeCode=$UpgradeCode" `
    -o $OutputPath `
    -bindpath (Split-Path -Parent $AgentExe)

if ($LASTEXITCODE -ne 0) {
    throw "wix build failed with exit code $LASTEXITCODE."
}
if (-not (Test-Path $OutputPath)) {
    throw "wix build reported success but $OutputPath does not exist."
}

Write-Host "Built $OutputPath ($([math]::Round((Get-Item $OutputPath).Length / 1MB, 2)) MB, version $Version)."
