import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import {
  HttpError,
  requireAdmin,
  requireUser,
} from "@/lib/auth/authorization";

export const dynamic = "force-dynamic";

const PACKAGE_BUCKET = process.env.PACKAGE_BUCKET || "packages";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;

    // Package binaries are never public. Authenticate before any lookup, then
    // require an owner/administrator of the package's owning organization.
    await requireUser();

    const supabase = createServiceClient();

    // Find the package version or deployment job by id
    let { data: version } = await supabase
      .from("software_package_versions")
      .select("id, organization_id, storage_path, package_format, version")
      .eq("id", id)
      .maybeSingle();

    if (!version) {
      // Maybe id is a deployment_job id
      const { data: job } = await supabase
        .from("deployment_jobs")
        .select("id, organization_id, package_version_id, software_package_versions (id, organization_id, storage_path, package_format, version)")
        .eq("id", id)
        .maybeSingle();

      if (job?.software_package_versions) {
        version = Array.isArray(job.software_package_versions)
          ? job.software_package_versions[0]
          : job.software_package_versions;
      }
    }

    if (!version || !version.storage_path) {
      return new NextResponse("Package not found", { status: 404 });
    }

    const admin = await requireAdmin(version.organization_id);
    if (admin.organizationId !== version.organization_id) {
      return new NextResponse("Forbidden", { status: 403 });
    }

    // Generate a short-lived 15-minute signed download URL
    const { data: signed, error: signErr } = await supabase.storage
      .from(PACKAGE_BUCKET)
      .createSignedUrl(version.storage_path, 900);

    if (signErr || !signed?.signedUrl) {
      console.error("Failed to generate signed package URL:", signErr?.message);
      return new NextResponse("Failed to generate download URL", { status: 500 });
    }

    // Redirect to the private signed Supabase Storage URL
    return NextResponse.redirect(signed.signedUrl, 307);
  } catch (error) {
    if (error instanceof HttpError) {
      return new NextResponse(error.message, { status: error.status });
    }
    console.error("Error serving package download:", error);
    return new NextResponse(error instanceof Error ? error.message : "Download error", { status: 500 });
  }
}
