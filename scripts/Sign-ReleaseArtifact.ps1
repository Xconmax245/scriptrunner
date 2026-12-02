<#
.SYNOPSIS
    Publishes, signs, and verifies the ScriptRunner release executable.

.DESCRIPTION
    The certificate/private key is never stored in this repository. The
    certificate can be supplied through a PFX path or selected by signtool
    from the Windows certificate store/HSM.
#>
[CmdletBinding()]
param(
    [string]$CertificatePath,
    [string]$CertificatePassword,
    [string]$TimestampUrl = "http://timestamp.digicert.com",
    [string]$SignToolPath
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$project = Join-Path $root "agent\ScriptRunnerAgent.csproj"
$publishDir = Join-Path $root "agent\publish"
$exePath = Join-Path $publishDir "ScriptRunnerAgent.exe"

if (-not $SignToolPath) {
    $SignToolPath = (Get-Command signtool.exe -ErrorAction SilentlyContinue).Source
}
if (-not $SignToolPath -or -not (Test-Path -LiteralPath $SignToolPath)) {
    throw "signtool.exe was not found. Install the Windows SDK or pass -SignToolPath."
}

Write-Host "Publishing clean Release artifact..."
& dotnet publish $project -c Release -r win-x64 --self-contained true -o $publishDir
if ($LASTEXITCODE -ne 0) { throw "dotnet publish failed with exit code $LASTEXITCODE." }

if (-not (Test-Path -LiteralPath $exePath)) { throw "Expected executable was not produced: $exePath" }

$signArgs = @("sign", "/fd", "sha256", "/tr", $TimestampUrl, "/td", "sha256", "/v")
if ($CertificatePath) {
    if (-not (Test-Path -LiteralPath $CertificatePath)) { throw "Certificate not found: $CertificatePath" }
    $signArgs += @("/f", $CertificatePath)
    if ($CertificatePassword) { $signArgs += @("/p", $CertificatePassword) }
} else {
    $signArgs += "/a"
}
$signArgs += $exePath

Write-Host "Signing $exePath ..."
& $SignToolPath @signArgs
if ($LASTEXITCODE -ne 0) { throw "signtool sign failed with exit code $LASTEXITCODE." }

& $SignToolPath verify /pa /all /v $exePath
if ($LASTEXITCODE -ne 0) { throw "Signature verification failed." }

$signature = Get-AuthenticodeSignature -LiteralPath $exePath
if ($signature.Status -ne "Valid") { throw "PowerShell verification failed: $($signature.Status)" }
$hash = (Get-FileHash -LiteralPath $exePath -Algorithm SHA256).Hash
Write-Host "SIGNED AND VERIFIED"
Write-Host "Path: $exePath"
Write-Host "SHA-256: $hash"
Write-Host "Publisher: $($signature.SignerCertificate.Subject)"
