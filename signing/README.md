# Code Signing & Authenticode Procedures

This guide details code-signing practices for the ScriptRunner agent binaries, installers, and packages.

---

## 1. Security Architecture Principles

- **Never embed certificates or private keys in the repository**: Private keys, `.pfx` or `.p12` certificates, and passwords must never be committed to source control.
- **Build-Time Signing**: Authenticode signing is performed exclusively in a secure CI/CD runner or dedicated HSM/signing machine.
- **Revocable Enrollment Credentials**: Downloaded installer packages embed only revocable enrollment tokens with strict device count and expiration limits, rather than platform master secrets.

---

## 2. Windows Authenticode Signing (SignTool)

To sign `ScriptRunnerAgent.exe` with a corporate EV or standard Code Signing Certificate:

### Prerequisites:
- Windows SDK with `signtool.exe` (installed with Visual Studio or Windows SDK)
- Standard or EV Code Signing Certificate (`.pfx` file or Hardware Token)
- Public timestamp server (e.g., DigiCert or Sectigo RFC 3161 timestamp authority)

### Command:
```cmd
signtool.exe sign /f "C:\Path\To\Certificate.pfx" /p "YOUR_CERT_PASSWORD" /tr http://timestamp.digicert.com /td sha256 /fd sha256 /v "C:\Path\To\ScriptRunnerAgent.exe"
```

### Verification:
```cmd
signtool.exe verify /pa /v "C:\Path\To\ScriptRunnerAgent.exe"
```
Or via PowerShell:
```powershell
Get-AuthenticodeSignature -FilePath ".\ScriptRunnerAgent.exe"
```

---

## 3. Remote Software Deployment Signature Verification

The ScriptRunner agent includes built-in Authenticode verification in `agent/Deployment/SoftwareDeploymentExecutor.cs`.

When `RequirePackageSignature: true` is configured in `appsettings.json`, or when a package specifies a `signature_subject`, the agent validates the package binary before execution:
1. Validates that the downloaded file's SHA-256 hash matches the database metadata.
2. Executes `Get-AuthenticodeSignature` on Windows to ensure the binary is signed by a trusted publisher.
3. If the signature is missing, invalid, or belongs to a different subject, installation is aborted immediately with `signature_invalid`.
