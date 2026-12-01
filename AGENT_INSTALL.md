# ScriptRunner Windows Agent — Installation & Setup Guide

This guide covers installing, enrolling, verifying, and removing the ScriptRunner Windows Agent on corporate Windows devices.

---

## 0. Silent / Unattended Installation

The customer-specific `ScriptRunnerSetup.exe` (the published agent executable, renamed) installs with **no wizard, no progress window, no console window and no user input**. It requests normal Windows UAC elevation, registers the Windows Service, enrolls the device with the organization, and exits with a Windows Installer compatible code.

```powershell
# Default behaviour is already silent:
.\ScriptRunnerSetup.exe

# Explicit silent switches (MSI-style switches are accepted):
.\ScriptRunnerSetup.exe /quiet /norestart
.\ScriptRunnerSetup.exe /qn /norestart

# Unattended install with a customer-specific configuration file:
.\ScriptRunnerSetup.exe /quiet /config="C:\Deploy\ScriptRunner\appsettings.json"

# Silent upgrade / reinstall (default: keeps the existing device identity):
.\ScriptRunnerSetup.exe /quiet

# Force a brand-new device registration (creates a second device record):
.\ScriptRunnerSetup.exe /quiet /freshidentity

# Silent uninstall:
.\ScriptRunnerSetup.exe /uninstall /quiet
.\ScriptRunnerSetup.exe /uninstall /quiet /keepstate
```

### Configuration and secrets

- Endpoint and enrollment configuration is read from `appsettings.json` next to the setup executable, or from the file passed with `/config=`.
- `appsettings.local.json` beside the executable is layered on top and is git-ignored, so a locally published build can carry this organization's enrollment key without editing the tracked `appsettings.json`:
  ```json
  { "ScriptRunner": { "EnrollmentKey": "<key from Dashboard > Downloads>" } }
  ```
  `dotnet publish` copies it automatically when the file exists.
- A double-click install with no enrollment key and no existing device identity now fails with error code 1603 and an on-screen message instead of silently installing a computer that can never appear in the dashboard.
- Enrollment credentials are **never** accepted as command-line arguments, so they cannot leak through the process command line, task schedulers or deployment tool logs.
- The enrollment key and the returned device credential are never written to `installer.log`. The installed `appsettings.json` and the state folder are ACL-restricted to Administrators, SYSTEM and the service account.
- Reinstalling or upgrading preserves `device.json`, so repeated installations do not create duplicate device registrations. Use `/freshidentity` only when a new registration is intended.

### Logging and exit codes

All installer output goes to `C:\ProgramData\ScriptRunner\Logs\installer.log` (start/completion, agent version, service result, enrollment result, failure reason and error code).

| Exit code | Meaning |
|-----------|---------|
| 0 | Installation/uninstall completed; service running |
| 2 | Unsupported command line |
| 5 | Administrator privileges required or UAC declined |
| 1603 | Fatal installation error (binary, configuration or service registration/start) |
| 3010 | Reboot required (reserved; the installer never reboots) |

If the enrollment call cannot reach the backend, installation still succeeds locally and the log records the warning; the service retries enrollment in the background. When enrollment succeeds during setup, a heartbeat is sent before the installer exits so the device appears in the dashboard immediately.

There is no WiX bundle or MSI project in this repository: `ScriptRunnerSetup.exe` is the bootstrapper and performs the silent install itself. It accepts `/quiet`, `/qn`, `/norestart` and `/config=` so an external MSI or deployment wrapper can call it without interactive UI.

---

## 1. System Requirements

- **Operating System**: Windows 11, Windows 10 (Build 1809+), or Windows Server 2019 / 2022 (x64 architecture).
- **Runtime**: .NET 8.0 Runtime or SDK (included if using self-contained bundle).
- **PowerShell**: PowerShell 7 (preferred) or Windows PowerShell 5.1.
- **Privileges**: Local Administrator privileges are required to install and register the Windows Service.
- **Network**: Outbound HTTPS (TCP port 443) connectivity to your company Supabase endpoint. No inbound ports required.

---

## 2. Enrollment & Installation Steps

### Step 1: Generate an Enrollment Invitation
1. Log into the ScriptRunner Web Dashboard as an **Administrator** or **Owner**.
2. Navigate to **Devices**.
3. Click **Enroll New Device**.
4. Enter the computer's display name (e.g. `Finance-Laptop-04`).
5. Choose token expiry (default: 24 hours).
6. Click **Generate Enrollment Invitation**.
7. Copy the generated **One-Time Token** or the complete PowerShell enrollment command.

### Step 2: Run Installer on Target Computer
Open an **elevated PowerShell console** (Run as Administrator) on the target Windows machine.

Navigate to the agent package directory:
```powershell
cd C:\Path\To\ScriptRunnerAgent
```

Run `install-service.ps1` with your Supabase URL and the single-use invitation token:
```powershell
.\install-service.ps1 `
    -SupabaseUrl "https://your-project.supabase.co" `
    -InvitationToken "<64-character-token-from-dashboard>"
```

The script will:
1. Contact Supabase Edge Function to redeem the invitation token.
2. Receive a unique device identity and secret API key.
3. Install binaries to `C:\Program Files\ScriptRunnerAgent` with anti-tampering NTFS ACLs.
4. Create the protected local state folder `C:\ProgramData\ScriptRunnerAgent\state`.
5. Register and start the `ScriptRunnerAgent` Windows Service.

---

## 3. Verification

### 3.1 Check Windows Service Status
```powershell
Get-Service ScriptRunnerAgent
```
Status should report `Running`.

### 3.2 Check Windows Event Log
ScriptRunner logs lifecycle events to the Windows Application Event Log:
```powershell
Get-EventLog -LogName Application -Source "ScriptRunnerAgent" -Newest 10
```

### 3.3 Check Web Dashboard
Return to **Dashboard > Devices**.
- The device should now appear with an **Online** status indicator.
- Heartbeat timestamp (`Last Seen`) will refresh automatically every 30 seconds.

---

## 4. Uninstallation / Removal

To completely stop and remove the agent from a computer:
1. Open an elevated PowerShell prompt.
2. Run the uninstaller script:
```powershell
cd "C:\Program Files\ScriptRunnerAgent"
.\uninstall-service.ps1
```
The uninstaller stops the running service, unregisters it from Windows Service Control Manager (`sc.exe delete`), and deletes the installation directories.

To revoke access centrally without local access to the computer:
- Navigate to **Dashboard > Devices > [Target Device]** and click **Revoke Device**.
- The server will immediately reject all subsequent requests from that computer.
