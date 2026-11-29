import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { requireAdmin, httpErrorResponse, HttpError } from "@/lib/auth/authorization";
import { storePackageFile, DetectionRule } from "@/lib/rmm/deploymentStore";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const admin = await requireAdmin();
    const supabase = createServiceClient();

    const { data: packages, error } = await supabase
      .from("software_packages")
      .select(`
        id, name, description, publisher, created_at, updated_at,
        software_package_versions (
          id, version, package_format, architecture, file_size_bytes, sha256,
          approval_status, approved_at, requires_reboot, install_args, created_at
        )
      `)
      .eq("organization_id", admin.organizationId)
      .order("created_at", { ascending: false });

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ packages: packages ?? [] });
  } catch (error) {
    return httpErrorResponse(error);
  }
}

export async function POST(req: NextRequest) {
  try {
    const admin = await requireAdmin();
    const formData = await req.formData();

    const file = formData.get("file") as File | null;
    const name = (formData.get("name") as string | null) || undefined;
    const version = (formData.get("version") as string | null) || undefined;
    const installArgs = (formData.get("install_args") as string | null) || undefined;
    const uninstallArgs = (formData.get("uninstall_args") as string | null) || undefined;
    const rebootPolicy = (formData.get("reboot_policy") as string | null) || "never";
    const detectionRuleRaw = formData.get("detection_rule") as string | null;

    if (!file || file.size === 0) {
      return NextResponse.json({ error: "Please select an installer file." }, { status: 400 });
    }

    let parsedDetectionRule: DetectionRule | undefined;
    if (detectionRuleRaw) {
      try {
        parsedDetectionRule = JSON.parse(detectionRuleRaw);
      } catch {}
    }

    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    const stored = await storePackageFile(buffer, file.name, {
      name,
      version,
      installArgs,
      uninstallArgs,
      detectionRule: parsedDetectionRule,
      requiresReboot: rebootPolicy === "if_required" || rebootPolicy === "always",
      organizationId: admin.organizationId,
      adminUserId: admin.userId,
    });

    const supabase = createServiceClient();
    await supabase.from("audit_events").insert({
      organization_id: admin.organizationId,
      actor_type: "user",
      actor_id: admin.userId,
      action: "package.created",
      target_type: "software_package",
      target_id: stored.packageId,
      metadata: {
        name: stored.packageName,
        version: stored.version,
        format: stored.packageFormat,
        file_size_bytes: stored.fileSizeBytes,
        sha256: stored.sha256,
      },
    });

    return NextResponse.json({ success: true, package: stored }, { status: 201 });
  } catch (error) {
    if (error instanceof HttpError) {
      return httpErrorResponse(error);
    }
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Package upload failed." },
      { status: 500 }
    );
  }
}
