import { NextRequest, NextResponse } from "next/server";
import { storePackageFile, createDeployments, DetectionRule } from "@/lib/rmm/deploymentStore";
import { createServiceClient } from "@/lib/supabase/server";
import { requireAdmin, httpErrorResponse, HttpError } from "@/lib/auth/authorization";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const formData = await req.formData();
    const requestedOrgId = (formData.get("organization_id") as string | null) || undefined;
    
    // SECURITY: strictly authenticate the caller and ensure they are an admin of the org
    const admin = await requireAdmin(requestedOrgId);
    const adminUserId = admin.userId;
    const organizationId = admin.organizationId;

    const file = formData.get("file") as File | null;
    const deviceIdsRaw = formData.get("device_ids");
    const customName = (formData.get("name") as string | null) || undefined;
    const customVersion = (formData.get("version") as string | null) || undefined;
    const installArgs = (formData.get("install_args") as string | null) || undefined;
    const rebootPolicy = (formData.get("reboot_policy") as string | null) || "never";
    const timeoutSeconds = Number(formData.get("timeout_seconds")) || 600;
    const detectionRuleRaw = formData.get("detection_rule") as string | null;

    if (!file || file.size === 0) {
      return NextResponse.json({ error: "Please select an installer file." }, { status: 400 });
    }

    const ext = file.name.slice(file.name.lastIndexOf(".")).toLowerCase();
    if (![".msi", ".exe"].includes(ext)) {
      return NextResponse.json(
        { error: "Only Windows Installer (.msi) and executable (.exe) packages can be deployed." },
        { status: 400 }
      );
    }

    let deviceIds: string[] = [];
    if (typeof deviceIdsRaw === "string") {
      try {
        const parsed = JSON.parse(deviceIdsRaw);
        if (Array.isArray(parsed)) {
          deviceIds = parsed.filter((id) => typeof id === "string" && id.trim().length > 0);
        }
      } catch {
        deviceIds = deviceIdsRaw.split(",").map((s) => s.trim()).filter(Boolean);
      }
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

    let parsedDetectionRule: DetectionRule | undefined;
    if (detectionRuleRaw) {
      try {
        parsedDetectionRule = JSON.parse(detectionRuleRaw);
      } catch {}
    }

    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    // 1. Store package binary in Supabase Storage and database
    const storedPkg = await storePackageFile(buffer, file.name, {
      name: customName,
      version: customVersion,
      installArgs,
      detectionRule: parsedDetectionRule,
      requiresReboot: rebootPolicy === "if_required" || rebootPolicy === "always",
      timeoutSeconds,
      organizationId,
      adminUserId,
    });

    // 2. Resolve target device hostnames and liveness
    const targets = validDeviceIds.map((id) => {
      const device = orgDevices.get(id)!;
      return {
        deviceId: id,
        hostname: device.hostname || device.display_name || "Windows Host",
        isOnline: isOnline(device.last_seen_at),
      };
    });
    const offlineTargets = targets.filter((t) => !t.isOnline).length;

    // 3. Create deployment jobs in database
    const createdJobs = await createDeployments(storedPkg, targets, organizationId, adminUserId);

    // 4. Audit event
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
          file_name: file.name,
          file_size_bytes: file.size,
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
          : ""),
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
