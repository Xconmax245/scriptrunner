import { NextRequest, NextResponse } from "next/server";
import { createPackageUploadTarget, isSupportedInstallerFile } from "@/lib/rmm/deploymentStore";
import { requireAdmin, httpErrorResponse, HttpError } from "@/lib/auth/authorization";

export const dynamic = "force-dynamic";

/**
 * Issues a short-lived signed Storage URL so the browser can upload an
 * installer directly to Supabase. Serverless request bodies are capped (Vercel
 * rejects anything over ~4.5 MB with HTTP 413 FUNCTION_PAYLOAD_TOO_LARGE), so
 * posting the binary to an API route made almost every real installer
 * impossible to deploy.
 */
export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => null)) as
      | { organization_id?: string; file_name?: string; size_bytes?: number }
      | null;

    const admin = await requireAdmin(body?.organization_id);
    const fileName = typeof body?.file_name === "string" ? body.file_name.trim() : "";
    const sizeBytes = Number(body?.size_bytes ?? 0);

    if (!fileName) {
      return NextResponse.json({ error: "The installer file name is required." }, { status: 400 });
    }

    if (!isSupportedInstallerFile(fileName)) {
      return NextResponse.json(
        { error: "Only Windows Installer (.msi) and executable (.exe) packages can be deployed." },
        { status: 400 }
      );
    }

    if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
      return NextResponse.json({ error: "The selected installer is empty." }, { status: 400 });
    }

    const target = await createPackageUploadTarget(fileName, admin.organizationId);

    return NextResponse.json({
      success: true,
      bucket: target.bucket,
      storage_path: target.storagePath,
      token: target.token,
    });
  } catch (error) {
    if (error instanceof HttpError) {
      return httpErrorResponse(error);
    }
    console.error("Deployment upload target failed:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Could not prepare the installer upload." },
      { status: 500 }
    );
  }
}
