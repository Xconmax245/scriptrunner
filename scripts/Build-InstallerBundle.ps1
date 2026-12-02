<#
.SYNOPSIS
    Builds organization-specific ScriptRunner installer bundles and publishes
    them to Supabase Storage.

.DESCRIPTION
    The dashboard serves installer downloads from the `packages` Storage bucket.
    On serverless hosting there is no agent/publish directory to assemble a
    bundle from, so the bundle is built here - on the release machine - where
    reading the 36 MB agent and uploading the ZIP is fast and reliable.

    For every target organization this script mints a fresh enrollment key,
    packs

        ScriptRunnerAgent.exe
        appsettings.json      (organization endpoint + that key)
        install-service.ps1
        README.txt

    and uploads the archive to installers/bundles/<slug>.zip, which the
    /api/agent/installer route serves for that organization. The same files are
    also compiled into a Windows Installer package and uploaded to
    installers/bundles/<slug>.msi, so administrators can deploy the agent with
    group policy or a software-deployment tool instead of running the EXE.
    When exactly one organization is built it also refreshes
    installers/ScriptRunner-Installer.zip, the fallback bundle used for
    organizations that have no bundle yet.

    The MSI is built with the WiX Toolset CLI:
        dotnet tool install --global wix

    The plaintext key only ever exists inside the uploaded ZIP. Re-run the script
    when a key is revoked, expires, or reaches its enrollment limit.

.PARAMETER OrgSlug
    Build a single organization. Default: every active organization.

.PARAMETER AppUrl
    Public dashboard URL the agent enrolls against.

.PARAMETER ExpiryDays
    Lifetime of the generated enrollment key (default 90 days).

.PARAMETER MaxEnrollments
    Enrollment limit for the generated key (default 50).

.PARAMETER AllowUnsignedRelease
    Publish the agent even though it has no valid Authenticode signature. Only
    for internal/dev builds on a machine without the code-signing certificate;
    a production release must be signed and published with the default gate on.

.EXAMPLE
    pwsh scripts\Build-InstallerBundle.ps1

.EXAMPLE
    pwsh scripts\Build-InstallerBundle.ps1 -OrgSlug acme-dev
#>
[CmdletBinding()]
param(
    [string]$OrgSlug,
    [string]$AppUrl = "https://scriptrunner-dasboard.vercel.app",
    [int]$ExpiryDays = 90,
    [int]$MaxEnrollments = 50,
    [string]$Bucket = "packages",
    [switch]$AllowUnsignedRelease
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot

# Windows PowerShell 5.1 negotiates TLS 1.0 by default, which Supabase rejects.
# Without this, multi-megabyte uploads die mid-request with
# "The underlying connection was closed: An unexpected error occurred on a send."
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

function Import-EnvFile {
    param([string]$Path)
    if (-not (Test-Path $Path)) { return }
    foreach ($line in Get-Content -Path $Path) {
        $trimmed = $line.Trim()
        if (-not $trimmed -or $trimmed.StartsWith("#")) { continue }
        $index = $trimmed.IndexOf("=")
        if ($index -lt 1) { continue }
        $name = $trimmed.Substring(0, $index).Trim()
        $value = $trimmed.Substring($index + 1).Trim().Trim('"').Trim("'")
        if (-not [Environment]::GetEnvironmentVariable($name, "Process")) {
            [Environment]::SetEnvironmentVariable($name, $value, "Process")
        }
    }
}

Import-EnvFile (Join-Path $root "dashboard/.env.local")
Import-EnvFile (Join-Path $root ".env")

$baseUrl = if ($env:NEXT_PUBLIC_SUPABASE_URL) { $env:NEXT_PUBLIC_SUPABASE_URL } else { $env:SUPABASE_URL }
$serviceKey = $env:SUPABASE_SERVICE_ROLE_KEY
$anonKey = $env:NEXT_PUBLIC_SUPABASE_ANON_KEY
$createdBy = $env:NEXT_PUBLIC_ADMIN_USER_ID

if (-not $baseUrl -or -not $serviceKey) {
    throw "Supabase URL and service role key are required. Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in dashboard/.env.local."
}
if (-not $anonKey) {
    throw "NEXT_PUBLIC_SUPABASE_ANON_KEY is required; it is written into the agent appsettings.json."
}

$baseUrl = $baseUrl.TrimEnd("/")
$exePath = Join-Path $root "agent/publish/ScriptRunnerAgent.exe"
$ps1Path = Join-Path $root "agent/Installer/install-service.ps1"

foreach ($required in @($exePath, $ps1Path)) {
    if (-not (Test-Path $required)) {
        throw "$required not found. Build the agent first: dotnet publish agent\ScriptRunnerAgent.csproj -c Release -o agent\publish"
    }
}

# Never distribute an unsigned release binary. Signing is intentionally a
# separate step because the private key must stay on the release machine/HSM.
$signature = Get-AuthenticodeSignature -LiteralPath $exePath
if ($signature.Status -ne "Valid") {
    if (-not $AllowUnsignedRelease) {
        throw "Refusing to package $exePath because its Authenticode status is '$($signature.Status)'. Sign and verify the release executable first, or pass -AllowUnsignedRelease for an internal/dev build."
    }
    Write-Warning "Publishing an UNSIGNED agent because -AllowUnsignedRelease was supplied (Authenticode status: $($signature.Status)). Do not distribute this build outside development."
}
$exeHash = (Get-FileHash -LiteralPath $exePath -Algorithm SHA256).Hash
if ($signature.Status -eq "Valid") {
    Write-Host "Verified signed release executable: $exePath"
}
else {
    Write-Host "Packaging UNSIGNED release executable: $exePath"
}
Write-Host "SHA-256: $exeHash"

# Fail before anything is uploaded: a release that publishes ZIPs but no MSI is
# exactly the inconsistency this script now prevents.
$wixCommand = Get-Command wix -ErrorAction SilentlyContinue
$wixPath = if ($wixCommand) { $wixCommand.Source } else { $null }
if (-not $wixPath) {
    $candidate = Join-Path $env:USERPROFILE ".dotnet/tools/wix.exe"
    if (Test-Path $candidate) { $wixPath = $candidate }
}
if (-not $wixPath) {
    throw "The WiX Toolset CLI is required to publish the .msi installer. Install it with: dotnet tool install --global wix"
}

$msiScript = Join-Path $PSScriptRoot "Build-AgentMsi.ps1"
if (-not (Test-Path $msiScript)) {
    throw "$msiScript not found; it builds the .msi package from the published agent."
}

Add-Type -AssemblyName System.IO.Compression.FileSystem

$headers = @{ apikey = $serviceKey; Authorization = "Bearer $serviceKey" }

$query = "select=id,name,slug&status=eq.active&order=created_at.asc"
$orgs = @(Invoke-RestMethod -Method Get -Uri "$baseUrl/rest/v1/organizations?$query" -Headers $headers)
if ($OrgSlug) {
    $orgs = @($orgs | Where-Object { $_.slug -eq $OrgSlug })
}
if ($orgs.Count -eq 0) {
    throw "No matching active organization found$(if ($OrgSlug) { " for slug '$OrgSlug'" })."
}

function Send-StorageObject {
    param(
        [string]$ObjectPath,
        [string]$File,
        [string]$ContentType
    )
    $uploadHeaders = @{
        apikey        = $serviceKey
        Authorization = "Bearer $serviceKey"
        "x-upsert"    = "true"
    }
    $uri = "$baseUrl/storage/v1/object/$Bucket/$ObjectPath"

    # A dropped connection on a multi-megabyte upload used to abort the whole
    # release half-way through, leaving stale artifacts in Storage. Retry a few
    # times before failing.
    $lastError = $null
    for ($attempt = 1; $attempt -le 3; $attempt++) {
        try {
            Invoke-RestMethod -Method Post -Uri $uri -Headers $uploadHeaders -InFile $File -ContentType $ContentType -TimeoutSec 900 | Out-Null
            return
        }
        catch {
            $lastError = $_
            Write-Warning "upload attempt $attempt for $ObjectPath failed: $($_.Exception.Message)"
            Start-Sleep -Seconds (3 * $attempt)
        }
    }

    throw "Uploading $ObjectPath failed after 3 attempts: $($lastError.Exception.Message)"
}

$utf8 = New-Object System.Text.UTF8Encoding($false)
$tempRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("sr-bundle-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $tempRoot | Out-Null

$built = @()
$today = (Get-Date).ToUniversalTime().ToString("yyyy-MM-dd")

try {
    foreach ($org in $orgs) {
        $slug = if ($org.slug) { $org.slug } else { $org.name -replace '[^a-zA-Z0-9_-]', '_' }
        Write-Host ""
        Write-Host "== $($org.name) ($slug)"

        # Fresh enrollment key. Only the hash is stored; the plaintext key is
        # written into the bundle's appsettings.json and nowhere else.
        $keyBytes = New-Object byte[] 32
        [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($keyBytes)
        $rawKey = -join ($keyBytes | ForEach-Object { $_.ToString("x2") })
        $hashBytes = [System.Security.Cryptography.SHA256]::Create().ComputeHash([System.Text.Encoding]::UTF8.GetBytes($rawKey))
        $keyHash = -join ($hashBytes | ForEach-Object { $_.ToString("x2") })
        $keyPrefix = $rawKey.Substring(0, 8)

        $keyRow = [ordered]@{
            organization_id = $org.id
            name            = "Installer Bundle ($today)"
            key_hash        = $keyHash
            key_prefix      = $keyPrefix
            expires_at      = (Get-Date).ToUniversalTime().AddDays($ExpiryDays).ToString("yyyy-MM-ddTHH:mm:ssZ")
            max_enrollments = $MaxEnrollments
        }
        if ($createdBy) { $keyRow.created_by = $createdBy }

        $insertHeaders = @{
            apikey        = $serviceKey
            Authorization = "Bearer $serviceKey"
            Prefer        = "return=minimal"
        }
        Invoke-RestMethod -Method Post -Uri "$baseUrl/rest/v1/organization_enrollment_keys" `
            -Headers $insertHeaders -ContentType "application/json" -Body ($keyRow | ConvertTo-Json -Compress) | Out-Null

        $settings = [ordered]@{
            ScriptRunner = [ordered]@{
                SupabaseUrl                      = $AppUrl
                SupabaseAnonKey                  = $anonKey
                EnrollmentKey                    = $rawKey
                DeviceId                         = ""
                DeviceApiKey                     = ""
                PollIntervalSeconds              = 2
                MaxBackoffSeconds                = 30
                HeartbeatIntervalSeconds         = 15
                EnableRemoteTerminal             = $true
                TerminalClaimIntervalSeconds     = 1
                TerminalCommandTimeoutSeconds    = 300
                EnableRmm                        = $true
                RequirePackageSignature          = $false
                OrganizationId                   = $org.id
                OrganizationName                 = $org.name
            }
            Logging = @{
                LogLevel = @{
                    Default                          = "Information"
                    "Microsoft.Hosting.Lifetime"     = "Information"
                    "System.Net.Http.HttpClient"     = "Warning"
                }
            }
        }

        $readme = @"
==================================================================
ScriptRunner Endpoint Agent - Quick Installation Guide
Organization: $($org.name)
Generated: $((Get-Date).ToUniversalTime().ToString("r"))
==================================================================

METHOD 1: Automatic Zero-Touch Install (Recommended)
1. Extract all contents of this ZIP file to a folder on the Windows computer.
2. Double-click "ScriptRunnerAgent.exe".
3. If prompted by Windows User Account Control (UAC), click "Yes".
4. The installation complete automatically and the computer appears in the
   dashboard within seconds.

METHOD 2: Silent PowerShell Install (for System Administrators)
1. Open PowerShell as Administrator.
2. Navigate to the extracted folder:
   cd "\path\to\extracted\folder"
3. Run:
   powershell -ExecutionPolicy Bypass -File .\install-service.ps1

SECURITY NOTE:
- This package is configured exclusively for organization: $($org.name).
- It contains a rate-limited, revocable enrollment credential.
- Once installed, the computer receives its own independent device credentials.
==================================================================
"@

        $work = Join-Path $tempRoot $slug
        New-Item -ItemType Directory -Path $work -Force | Out-Null
        Copy-Item $exePath (Join-Path $work "ScriptRunnerAgent.exe") -Force
        Copy-Item $ps1Path (Join-Path $work "install-service.ps1") -Force
        [System.IO.File]::WriteAllText((Join-Path $work "appsettings.json"), ($settings | ConvertTo-Json -Depth 6), $utf8)
        [System.IO.File]::WriteAllText((Join-Path $work "README.txt"), $readme, $utf8)

        $zipPath = Join-Path $tempRoot "$slug.zip"
        [System.IO.Compression.ZipFile]::CreateFromDirectory(
            $work, $zipPath, [System.IO.Compression.CompressionLevel]::Optimal, $false)

        $sizeMb = [math]::Round((Get-Item $zipPath).Length / 1MB, 2)
        Write-Host "   key prefix $keyPrefix, expires $ExpiryDays days, $sizeMb MB"

        Send-StorageObject -ObjectPath "installers/bundles/$slug.zip" -File $zipPath -ContentType "application/zip"
        Write-Host "   uploaded installers/bundles/$slug.zip"

        # The MSI carries the same organization configuration, so deploying it
        # through GPO/Intune enrolls the PC exactly like running the EXE. It gets
        # its own README because the MSI contains no ZIP and installs the
        # service itself.
        $msiReadme = @"
==================================================================
ScriptRunner Endpoint Agent - Windows Installer Package
Organization: $($org.name)
Generated: $((Get-Date).ToUniversalTime().ToString("r"))
==================================================================

The agent binary, its configuration (including this organization's enrollment
key) and the ScriptRunnerAgent Windows Service are installed by this package.

INTERACTIVE INSTALL
1. Double-click the .msi file.
2. Accept the Windows User Account Control (UAC) prompt.
3. The computer appears in the dashboard within seconds.

SILENT / MANAGED DEPLOYMENT (Group Policy, Intune, SCCM, PDQ)
   msiexec /i "ScriptRunner-Agent-$slug.msi" /qn /norestart

   Relevant options:
   /qn          no user interface
   /norestart   never reboot the endpoint
   /l*v log.txt verbose installation log

   Uninstall:
   msiexec /x "ScriptRunner-Agent-$slug.msi" /qn /norestart

INSTALL LOCATION
   C:\Program Files\ScriptRunnerAgent\ScriptRunnerAgent.exe
   C:\Program Files\ScriptRunnerAgent\appsettings.json
   C:\ProgramData\ScriptRunnerAgent\state\   (device identity)

SECURITY NOTE:
- This package is configured exclusively for organization: $($org.name).
- It contains a rate-limited, revocable enrollment credential.
- Once installed, the computer receives its own independent device credentials.
- Revoking this installer key will NOT disconnect computers already enrolled.
==================================================================
"@
        $msiReadmePath = Join-Path $work "MSI-README.txt"
        [System.IO.File]::WriteAllText($msiReadmePath, $msiReadme, $utf8)

        $msiPath = Join-Path $tempRoot "$slug.msi"
        & $msiScript `
            -AgentExe $exePath `
            -ConfigPath (Join-Path $work "appsettings.json") `
            -ReadmePath $msiReadmePath `
            -OutputPath $msiPath `
            -ProductName "ScriptRunner Agent ($($org.name))"

        $msiMb = [math]::Round((Get-Item $msiPath).Length / 1MB, 2)
        Send-StorageObject -ObjectPath "installers/bundles/$slug.msi" -File $msiPath -ContentType "application/x-msi"
        Write-Host "   uploaded installers/bundles/$slug.msi ($msiMb MB)"

        $built += [pscustomobject]@{ Slug = $slug; Zip = $zipPath; Msi = $msiPath; KeyPrefix = $keyPrefix }
    }

    if ($built.Count -eq 1) {
        Send-StorageObject -ObjectPath "installers/ScriptRunner-Installer.zip" -File $built[0].Zip -ContentType "application/zip"
        Write-Host "uploaded installers/ScriptRunner-Installer.zip (fallback bundle)"
    }

    Send-StorageObject -ObjectPath "installers/ScriptRunnerAgent.exe" -File $exePath -ContentType "application/vnd.microsoft.portable-executable"
    Send-StorageObject -ObjectPath "installers/install-service.ps1" -File $ps1Path -ContentType "text/plain"
    Write-Host "uploaded installers/ScriptRunnerAgent.exe and installers/install-service.ps1"

    Write-Host ""
    Write-Host "Done. Revoke superseded 'Installer Bundle' keys in Dashboard > Downloads."
    foreach ($item in $built) {
        Write-Host "  $($item.Slug): key $($item.KeyPrefix)..."
    }
}
finally {
    Remove-Item $tempRoot -Recurse -Force -ErrorAction SilentlyContinue
}
