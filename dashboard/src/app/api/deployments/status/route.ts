import { NextRequest, NextResponse } from "next/server";
import {
  getAllDeployments,
  cancelDeployment,
  retryDeployment,
  getDeploymentById,
} from "@/lib/rmm/deploymentStore";
import { requireAdmin, httpErrorResponse, HttpError } from "@/lib/auth/authorization";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const admin = await requireAdmin();
    const list = await getAllDeployments(admin.organizationId);
    return NextResponse.json({ deployments: list });
  } catch (error) {
    if (error instanceof HttpError) {
      return httpErrorResponse(error);
    }
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Internal server error" },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const admin = await requireAdmin();
    const body = await req.json().catch(() => ({}));
    const { action, job_id } = body;

    if (!job_id) {
      return NextResponse.json({ error: "job_id is required" }, { status: 400 });
    }

    if (action === "cancel") {
      const ok = await cancelDeployment(job_id, admin.organizationId);
      return NextResponse.json({ success: ok });
    }

    if (action === "retry") {
      const ok = await retryDeployment(job_id, admin.organizationId);
      return NextResponse.json({ success: ok });
    }

    if (action === "get") {
      const job = await getDeploymentById(job_id, admin.organizationId);
      if (!job) {
        return NextResponse.json({ error: "Deployment not found" }, { status: 404 });
      }
      return NextResponse.json({ job });
    }

    return NextResponse.json({ error: "Unsupported action" }, { status: 400 });
  } catch (error) {
    if (error instanceof HttpError) {
      return httpErrorResponse(error);
    }
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Internal server error" },
      { status: 500 }
    );
  }
}
