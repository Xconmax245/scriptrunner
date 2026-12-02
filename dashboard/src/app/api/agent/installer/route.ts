import { NextRequest, NextResponse } from "next/server";
import fs from "fs/promises";
import fsSync from "fs";
import path from "path";
import crypto from "crypto";
import { gunzipSync } from "zlib";
import { createServiceClient } from "@/lib/supabase/server";
import { requireAdmin, httpErrorResponse } from "@/lib/auth/authorization";
import { createZipArchive } from "@/lib/installer/zipBuilder";

export const dynamic = "force-dynamic";

const POSSIBLE_EXE_PATHS = [
  path.join(process.cwd(), "..", "ScriptRunnerAgent.exe"),
  path.join(process.cwd(), "..", "agent", "publish", "ScriptRunnerAgent.exe"),
  path.join(process.cwd(), "..", "agent", "publish", "publish", "ScriptRunnerAgent.exe"),
  path.join(process.cwd(), "..", "agent", "bin", "Release", "net8.0-windows", "win-x64", "ScriptRunnerAgent.exe"),
  path.join(process.cwd(), "..", "agent", "bin", "Release", "net8.0-windows", "ScriptRunnerAgent.exe"),
  path.join(process.cwd(), "public", "ScriptRunnerAgent.exe"),
];

const POSSIBLE_PS1_PATHS = [
  path.join(process.cwd(), "..", "agent", "publish", "install-service.ps1"),
  path.join(process.cwd(), "..", "agent", "Installer", "install-service.ps1"),
];

const PACKAGE_BUCKET = process.env.PACKAGE_BUCKET || "packages";
// Enrollment keys minted by an installer download are deliberately rate-limited,
// so a leaked or re-shared installer cannot enroll an unbounded fleet. Both the
// single-EXE flow and the assembled ZIP bundle use these same limits.
const INSTALLER_KEY_DAYS = 90;
const INSTALLER_KEY_MAX_ENROLLMENTS = 50;
const installerKeyExpiry = () =>
  new Date(Date.now() + INSTALLER_KEY_DAYS * 24 * 3600 * 1000).toISOString();
// The self-contained single-file agent is ~71 MB and this project rejects
// uploads above ~50 MB, so the stored copy is gzipped (~30 MB). Serverless
// deployments have no agent/publish directory, which is why the bundle is
// assembled from Storage rather than from disk.
// Prebuilt bundle containing the agent, install-service.ps1 and an
// appsettings.json with the fleet enrollment key. Signing it is instant, unlike
// assembling a 31 MB archive inside a function.
const PREBUILT_BUNDLE = "installers/ScriptRunner-Installer.zip";
// One bundle per organization, published by scripts/Build-InstallerBundle.ps1.
const orgBundlePath = (slug: string) => `installers/bundles/${slug}.zip`;
// Windows Installer package for the same organization, published next to the ZIP.
const orgMsiPath = (slug: string) => `installers/bundles/${slug}.msi`;
const STORED_EXE_GZ = "installers/ScriptRunnerAgent.exe.gz";
const STORED_EXE = "installers/ScriptRunnerAgent.exe";
const STORED_PS1 = "installers/install-service.ps1";

async function loadStoredExe(
  service: ReturnType<typeof createServiceClient>
): Promise<Buffer | null> {
  // Older deployments stored the ~71 MB binary gzipped to stay under the
  // project's upload limit. The compressed single-file build fits directly.
  try {
    const { data, error } = await service.storage.from(PACKAGE_BUCKET).download(STORED_EXE_GZ);
    if (!error && data) return gunzipSync(Buffer.from(await data.arrayBuffer()));
  } catch {}

  try {
    const { data, error } = await service.storage.from(PACKAGE_BUCKET).download(STORED_EXE);
    if (!error && data) return Buffer.from(await data.arrayBuffer());
  } catch (err) {
    console.error("Stored agent binary could not be loaded:", err);
  }
  return null;
}

async function loadStoredPs1(
  service: ReturnType<typeof createServiceClient>
): Promise<Buffer | null> {
  try {
    const { data, error } = await service.storage.from(PACKAGE_BUCKET).download(STORED_PS1);
    if (error || !data) return null;
    return Buffer.from(await data.arrayBuffer());
  } catch {
    return null;
  }
}

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const orgParam = searchParams.get("organization_id") || undefined;
    const keyParam = searchParams.get("key"); // plaintext key if generated directly in UI
    const keyId = searchParams.get("key_id");
    // "msi" serves the Windows Installer package instead of the ZIP bundle. It
    // always carries this organization's own key, so key=/key_id are ignored.
    const format = (searchParams.get("format") || "zip").toLowerCase();

    const admin = await requireAdmin(orgParam);
    const service = createServiceClient();

    // Fetch organization info
    const { data: org } = await service
      .from("organizations")
      .select("id, name, slug")
      .eq("id", admin.organizationId)
      .single();

    const reqHost = req.headers.get("x-forwarded-host") || req.headers.get("host") || "www.feargodooormm.xyz";
    const reqProto = req.headers.get("x-forwarded-proto") || (reqHost.includes("localhost") ? "http" : "https");
    const appUrl = `${reqProto}://${reqHost}`;
    const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InVoYmFkZm9wZm9sd3dvb3F6emJiIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTI2ODE1NDYsImV4cCI6MjEwODI1NzU0Nn0.3pEWvB4ulsAPt78COTjmqYFSgXWDP_7vbaR4KBu0MJ4";
    const safeOrgSlug = (org?.slug || org?.name || "scriptrunner").replace(/[^a-zA-Z0-9_-]/g, "_");
    const filename = `ScriptRunner-Installer-${safeOrgSlug}.zip`;

    if (format === "exe") {
      let enrollmentKey = keyParam;
      if (!enrollmentKey) {
        const generated = crypto.randomBytes(32).toString("hex");
        const keyHash = crypto.createHash("sha256").update(generated, "utf8").digest("hex");
        const keyPrefix = generated.substring(0, 8);
        const { error: keyErr } = await service.from("organization_enrollment_keys").insert({
          organization_id: admin.organizationId,
          name: `Single EXE (${new Date().toISOString().slice(0, 10)})`,
          key_hash: keyHash,
          key_prefix: keyPrefix,
          created_by: admin.userId,
          expires_at: installerKeyExpiry(),
          max_enrollments: INSTALLER_KEY_MAX_ENROLLMENTS,
        });
        if (keyErr) {
          console.error("Failed to create enrollment key for exe:", keyErr.message);
          return NextResponse.json({ error: "Failed to provision enrollment key" }, { status: 500 });
        }
        enrollmentKey = generated;
      }

      const exeFilename = `ScriptRunnerAgent-${enrollmentKey}.exe`;

      // Prefer local binary if present (self-hosted / dev)
      for (const exePath of POSSIBLE_EXE_PATHS) {
        if (fsSync.existsSync(/*turbopackIgnore: true*/ exePath)) {
          try {
            const buf = await fs.readFile(/*turbopackIgnore: true*/ exePath);
            return new NextResponse(new Uint8Array(buf), {
              status: 200,
              headers: {
                "Content-Type": "application/vnd.microsoft.portable-executable",
                "Content-Disposition": `attachment; filename="${exeFilename}"`,
                "Cache-Control": "no-store",
              },
            });
          } catch {}
        }
      }

      // Production: signed URL for uncompressed STORED_EXE preserves filename & Authenticode signature
      try {
        const { data: signed } = await service.storage
          .from(PACKAGE_BUCKET)
          .createSignedUrl(STORED_EXE, 3600, { download: exeFilename });
        if (signed?.signedUrl) {
          return NextResponse.json(
            { url: signed.signedUrl, filename: exeFilename },
            { headers: { "Cache-Control": "no-store" } }
          );
        }
      } catch {}

      const storedBuf = await loadStoredExe(service);
      if (storedBuf) {
        return new NextResponse(new Uint8Array(storedBuf), {
          status: 200,
          headers: {
            "Content-Type": "application/vnd.microsoft.portable-executable",
            "Content-Disposition": `attachment; filename="${exeFilename}"`,
            "Cache-Control": "no-store",
          },
        });
      }

      return NextResponse.json(
        { error: "Agent executable is not uploaded to storage yet." },
        { status: 404 }
      );
    }

    if (format === "msi") {
      const msiFilename = `ScriptRunner-Agent-${safeOrgSlug}.msi`;
      try {
        const { data: signed } = await service.storage
          .from(PACKAGE_BUCKET)
          .createSignedUrl(orgMsiPath(safeOrgSlug), 3600, { download: msiFilename });
        if (signed?.signedUrl) {
          return NextResponse.json(
            { url: signed.signedUrl, filename: msiFilename },
            { headers: { "Cache-Control": "no-store" } }
          );
        }
      } catch (msiErr) {
        console.error("Organization MSI installer unavailable:", msiErr);
      }

      return NextResponse.json(
        {
          error:
            "No .msi installer has been published for this organization yet. " +
            "Run scripts/Build-InstallerBundle.ps1 to build and upload it.",
        },
        { status: 404 }
      );
    }

    // Resolve the agent binary before creating a credential: a download served
    // from the prebuilt bundle never uses a newly generated key, and creating
    // one anyway left unused "Installer Package" keys on every click.
    let exeBuffer: Buffer | null = null;
    for (const exePath of POSSIBLE_EXE_PATHS) {
      if (fsSync.existsSync(/*turbopackIgnore: true*/ exePath)) {
        try {
          exeBuffer = await fs.readFile(/*turbopackIgnore: true*/ exePath);
          break;
        } catch {}
      }
    }

    // Production: prefer the bundle built for this organization. It already
    // carries that organization's own enrollment key, so it can be served
    // straight from Storage without assembling anything in the function.
    if (!exeBuffer) {
      try {
        const { data: signed } = await service.storage
          .from(PACKAGE_BUCKET)
          .createSignedUrl(orgBundlePath(safeOrgSlug), 3600, { download: filename });
        if (signed?.signedUrl) {
          return NextResponse.json({ url: signed.signedUrl, filename }, { headers: { "Cache-Control": "no-store" } });
        }
      } catch (orgBundleErr) {
        console.error("Organization installer bundle unavailable:", orgBundleErr);
      }
    }

    // No per-organization bundle yet: fall back to the shared prebuilt bundle.
    // Assembling here is not viable - fetching the 36 MB binary from Storage
    // alone measured ~19 s and the 31 MB upload back failed.
    if (!exeBuffer) {
      try {
        const { data: signed } = await service.storage
          .from(PACKAGE_BUCKET)
          .createSignedUrl(PREBUILT_BUNDLE, 3600, { download: filename });
        if (signed?.signedUrl) {
          // Returned as JSON, not a redirect: fetch() follows a redirect to the
          // Storage origin and fails the CORS check with "Failed to fetch".
          // The dashboard navigates to this URL instead.
          return NextResponse.json({ url: signed.signedUrl, filename }, { headers: { "Cache-Control": "no-store" } });
        }
      } catch (prebuiltErr) {
        console.error("Prebuilt installer bundle unavailable:", prebuiltErr);
      }

      // Last resort: assemble from the stored binary.
      exeBuffer = await loadStoredExe(service);
    }

    if (!exeBuffer) {
      // Redirect to a hosted installer when one is configured, and otherwise
      // return JSON (never a broken download) that the dashboard renders as an
      // error.
      const hostedInstaller = process.env.AGENT_INSTALLER_URL;
      if (hostedInstaller) {
        return NextResponse.json({ url: hostedInstaller, filename }, { headers: { "Cache-Control": "no-store" } });
      }
      return NextResponse.json(
        {
          error:
            "Agent binary is not bundled with this deployment. Build it with " +
            "`dotnet publish agent/ScriptRunnerAgent.csproj -c Release -o agent/publish`, " +
            "or set AGENT_INSTALLER_URL to a hosted installer ZIP.",
        },
        { status: 503 }
      );
    }

    // The archive is assembled below, so this organization's own enrollment key
    // is the one that ends up inside the downloaded installer.
    let enrollmentKey = keyParam;

    // If no plaintext key provided, look up or create an installer key
    if (!enrollmentKey) {
      if (keyId) {
        // We verify the key exists for this org
        const { data: keyRecord } = await service
          .from("organization_enrollment_keys")
          .select("id, organization_id, revoked_at, expires_at")
          .eq("id", keyId)
          .eq("organization_id", admin.organizationId)
          .maybeSingle();

        if (!keyRecord || keyRecord.revoked_at) {
          return NextResponse.json({ error: "Specified enrollment key is invalid or revoked." }, { status: 400 });
        }
      }

      // Generate a dedicated deployment installer key (valid for 90 days, 50 uses)
      const rawKey = crypto.randomBytes(32).toString("hex");
      const keyHash = crypto.createHash("sha256").update(rawKey, "utf8").digest("hex");
      const keyPrefix = rawKey.substring(0, 8);
      const expiresAt = installerKeyExpiry();

      await service.from("organization_enrollment_keys").insert({
        organization_id: admin.organizationId,
        name: `Installer Package (${new Date().toISOString().slice(0, 10)})`,
        key_hash: keyHash,
        key_prefix: keyPrefix,
        created_by: admin.userId,
        expires_at: expiresAt,
        max_enrollments: INSTALLER_KEY_MAX_ENROLLMENTS,
      });

      enrollmentKey = rawKey;
    }

    // 1. Generate customized appsettings.json
    const appSettingsObj = {
      ScriptRunner: {
        SupabaseUrl: appUrl,
        SupabaseAnonKey: anonKey,
        EnrollmentKey: enrollmentKey,
        DeviceId: "",
        DeviceApiKey: "",
        PollIntervalSeconds: 2,
        MaxBackoffSeconds: 30,
        HeartbeatIntervalSeconds: 15,
        EnableRemoteTerminal: true,
        TerminalClaimIntervalSeconds: 1,
        TerminalCommandTimeoutSeconds: 300,
        EnableRmm: true,
        RequirePackageSignature: false,
        OrganizationId: admin.organizationId,
        OrganizationName: org?.name || "Organization",
      },
      Logging: {
        LogLevel: {
          Default: "Information",
          "Microsoft.Hosting.Lifetime": "Information",
          "System.Net.Http.HttpClient": "Warning",
        },
      },
    };

    const appSettingsJson = JSON.stringify(appSettingsObj, null, 2);

    // 2. Locate install-service.ps1
    let ps1Buffer: Buffer | null = null;
    for (const ps1Path of POSSIBLE_PS1_PATHS) {
      if (fsSync.existsSync(/*turbopackIgnore: true*/ ps1Path)) {
        try {
          ps1Buffer = await fs.readFile(/*turbopackIgnore: true*/ ps1Path);
          break;
        } catch {}
      }
    }
    if (!ps1Buffer) {
      ps1Buffer = await loadStoredPs1(service);
    }

    // 4. Create README.txt
    const readmeText = `==================================================================
ScriptRunner Endpoint Agent — Quick Installation Guide
Organization: ${org?.name || admin.organizationId}
Generated: ${new Date().toUTCString()}
==================================================================

METHOD 1: Automatic Zero-Touch Install (Recommended)
1. Extract all contents of this ZIP file to a folder on the Windows computer.
2. Double-click "ScriptRunnerAgent.exe".
3. If prompted by Windows User Account Control (UAC), click "Yes".
4. The installation progress dialog will display and register your PC
   with the dashboard automatically within 10 seconds.

METHOD 2: Silent PowerShell Install (for System Administrators)
1. Open PowerShell as Administrator.
2. Navigate to the extracted folder:
   cd "\\path\\to\\extracted\\folder"
3. Run:
   powershell -ExecutionPolicy Bypass -File .\\install-service.ps1

SECURITY NOTE:
- This package is configured exclusively for organization: ${org?.name || admin.organizationId}.
- It contains a rate-limited, revocable enrollment credential.
- Once installed, the computer receives its own independent device credentials.
- Revoking this installer key will NOT disconnect computers that have already enrolled.
==================================================================
`;

    const zipEntries: Array<{ name: string; data: Buffer }> = [
      { name: "ScriptRunnerAgent.exe", data: exeBuffer },
      { name: "appsettings.json", data: Buffer.from(appSettingsJson, "utf8") },
      { name: "README.txt", data: Buffer.from(readmeText, "utf8") },
    ];

    if (ps1Buffer) {
      zipEntries.push({ name: "install-service.ps1", data: ps1Buffer });
    }

    const zipBuffer = createZipArchive(zipEntries);

    // The bundle is ~36 MB. Serverless functions cap the response body at a few
    // megabytes, so store the assembled archive and redirect to a short-lived
    // signed URL instead of streaming it through the function.
    const bundlePath = `installers/bundles/${safeOrgSlug}-${enrollmentKey.slice(0, 8)}.zip`;
    try {
      const { error: bundleError } = await service.storage
        .from(PACKAGE_BUCKET)
        .upload(bundlePath, zipBuffer, { contentType: "application/zip", upsert: true });

      if (!bundleError) {
        const { data: signed } = await service.storage
          .from(PACKAGE_BUCKET)
          .createSignedUrl(bundlePath, 3600, { download: filename });
        if (signed?.signedUrl) {
          return NextResponse.json({ url: signed.signedUrl, filename }, { headers: { "Cache-Control": "no-store" } });
        }
      } else {
        console.error("Installer bundle upload failed:", bundleError.message);
      }
    } catch (bundleErr) {
      console.error("Installer bundle upload failed:", bundleErr);
    }

    // Non-serverless hosts can return the archive directly.
    return new NextResponse(new Uint8Array(zipBuffer), {
      status: 200,
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Content-Length": zipBuffer.length.toString(),
        "Cache-Control": "no-store, no-cache, must-revalidate",
      },
    });
  } catch (error) {
    return httpErrorResponse(error);
  }
}
