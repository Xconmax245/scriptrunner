import { NextRequest, NextResponse } from "next/server";
import {
  assertUploadedPackage,
  createDeployments,
  isSupportedInstallerFile,
  storePackageFromStorage,
} from "@/lib/rmm/deploymentStore";
import { createServiceClient } from "@/lib/supabase/server";
import { requireAdmin, httpErrorResponse, HttpError } from "@/lib/auth/authorization";

export const dynamic = "force-dynamic";

interface DeployRequestBody {
  organization_id?: string;
  storage_path?: string;
  file_name?: string;
  file_size_bytes?: number;
  sha256?: string;
  device_ids?: string[];
  name?: string;
  version?: string;
  install_args?: string;
  reboot_policy?: string;
  timeout_seconds?: number;
}

/**
 * Creates the package record and the per-device deployment jobs for an
 * installer the browser already uploaded straight to Storage.
 *
 * Only metadata travels through this route: the binary never passes through the
 * serverless function, whose ~4.5 MB body cap (HTTP 413
 * FUNCTION_PAYLOAD_TOO_LARGE) made larger installers undeployable.
 */
export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => null)) as DeployRequestBody | null;
    if (!body) {
      return NextResponse.json({ error: "Invalid deployment request." }, { status: 400 });
    }

    // SECURITY: strictly authenticate the caller and ensure they are an admin of the org
    const admin = await requireAdmin(body.organization_id);
    const adminUserId = admin.userId;
    const organizationId = admin.organizationId;

    const storagePath = typeof body.storage_path === "string" ? body.storage_path.trim() : "";
    const fileName = typeof body.file_name === "string" ? body.file_name.trim() : "";
    const fileSizeBytes = Number(body.file_size_bytes ?? 0);
    const sha256 = typeof body.sha256 === "string" ? body.sha256.trim().toLowerCase() : "";
    const installArgs = typeof body.install_args === "string" ? body.install_args : undefined;
    const rebootPolicy = body.reboot_policy || "never";
    const timeoutSeconds = Number(body.timeout_seconds) || 600;

    if (!storagePath || !fileName) {
      return NextResponse.json({ error: "The installer upload is missing." }, { status: 400 });
    }

    if (!isSupportedInstallerFile(fileName)) {
      return NextResponse.json(
        { error: "Only Windows Installer (.msi) and executable (.exe) packages can be deployed." },
        { status: 400 }
      );
    }

    if (!Number.isFinite(fileSizeBytes) || fileSizeBytes <= 0) {
      return NextResponse.json({ error: "The selected installer is empty." }, { status: 400 });
    }

    if (!/^[0-9a-f]{64}$/.test(sha256)) {
      return NextResponse.json(
        { error: "The installer checksum is missing. Please choose the file again." },
        { status: 400 }
      );
    }

    let deviceIds: string[] = [];
    if (Array.isArray(body.device_ids)) {
      deviceIds = body.device_ids.filter((id) => typeof id === "string" && id.trim().length > 0);
    } else if (typeof body.device_ids === "string") {
      // Tolerate the comma-separated form used by older clients.
      deviceIds = (body.device_ids as string).split(",").map((s) => s.trim()).filter(Boolean);
    }

    const supabase = createServiceClient();

    // Query enrolled devices strictly scoped to this organization
    const { data: devices } = await supabase
      .from("devices")
      .select("id, hostname, display_name, last_seen_at")
      .eq("organization_id", organizationId)
      .eq("enrollment_status", "enrolled");

    const allDevices = devices || [];

    const now = Date.now();
    const isOnline = (lastSeen: string | null) =>
      !!lastSeen && now - new Date(lastSeen).getTime() < 3 * 60 * 1000;

    if (deviceIds.includes("all_online")) {
      deviceIds = allDevices.filter((d) => isOnline(d.last_seen_at)).map((d) => d.id);
      if (deviceIds.length === 0) {
        return NextResponse.json(
          { error: "No devices are online right now. Select specific devices to queue the install for later." },
          { status: 400 }
        );
      }
    }

    // Never silently pick a device the administrator did not select.
    if (deviceIds.length === 0) {
      return NextResponse.json({ error: "Select at least one target device." }, { status: 400 });
    }

    // Security check: ensure every targeted device belongs to this organization
    const orgDevices = new Map(allDevices.map((d) => [d.id, d]));
    const validDeviceIds = deviceIds.filter((id) => orgDevices.has(id));

    if (validDeviceIds.length === 0) {
      return NextResponse.json(
        { error: "No target devices from your organization are selected or available for deployment." },
        { status: 400 }
      );
    }

    // 1. Confirm the browser's direct upload landed before recording anything.
    await assertUploadedPackage(storagePath, organizationId, fileSizeBytes);

    // 2. Register the package + version against the uploaded binary
    const storedPkg = await storePackageFromStorage(
      { storagePath, originalFilename: fileName, fileSizeBytes, sha256 },
      {
        name: body.name,
        version: body.version,
        installArgs,
        requiresReboot: rebootPolicy === "if_required" || rebootPolicy === "always",
        timeoutSeconds,
        organizationId,
        adminUserId,
      }
    );

    // 3. Resolve target device hostnames and liveness
    const targets = validDeviceIds.map((id) => {
      const device = orgDevices.get(id)!;
      return {
        deviceId: id,
        hostname: device.hostname || device.display_name || "Windows Host",
        isOnline: isOnline(device.last_seen_at),
      };
    });
    const offlineTargets = targets.filter((t) => !t.isOnline).length;

    // 4. Create deployment jobs in database
    const createdJobs = await createDeployments(storedPkg, targets, organizationId, adminUserId);

    // 5. Audit event
    try {
      await supabase.from("audit_events").insert({
        organization_id: organizationId,
        actor_type: "user",
        actor_id: adminUserId,
        action: "software.deployed",
        target_type: "software_package",
        target_id: storedPkg.packageId,
        metadata: {
          package_name: storedPkg.packageName,
          version: storedPkg.version,
          format: storedPkg.packageFormat,
          file_name: fileName,
          file_size_bytes: fileSizeBytes,
          sha256: storedPkg.sha256,
          target_count: targets.length,
          target_device_ids: validDeviceIds,
        },
      });
    } catch {}

    return NextResponse.json({
      success: true,
      message:
        `Deployment queued for ${storedPkg.packageName} (${storedPkg.version}) on ${createdJobs.length} device(s).` +
        (offlineTargets > 0
          ? ` ${offlineTargets} offline device(s) will install automatically when their agent reconnects.`
          : " The agent picks it up on its next check-in."),
      package: storedPkg,
      jobs: createdJobs,
    });
  } catch (error) {
    if (error instanceof HttpError) {
      return httpErrorResponse(error);
    }
    console.error("Direct software deployment failed:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to initiate software deployment." },
      { status: 500 }
    );
  }
}
