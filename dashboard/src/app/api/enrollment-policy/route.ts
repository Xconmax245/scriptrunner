import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createServiceClient } from "@/lib/supabase/server";
import {
  describeValidationError,
  httpErrorResponse,
  requireAdmin,
} from "@/lib/auth/authorization";

const schema = z.object({
  // z.guid() (not .uuid()): Zod 4's .uuid() enforces RFC 9562 version/variant
  // bits and rejects valid-looking ids such as the seeded dev org
  // 00000000-0000-0000-0000-000000000001.
  organization_id: z.guid(),
  auto_authorize_devices: z.boolean().optional(),
  terminal_inactivity_secs: z.number().int().min(60).max(86400).optional(),
  terminal_max_secs: z.number().int().min(60).max(86400).optional(),
});

export async function PATCH(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null);
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: describeValidationError(parsed.error), details: parsed.error.flatten() },
        { status: 422 }
      );
    }

    const admin = await requireAdmin(parsed.data.organization_id);
    const service = createServiceClient();

    const updates: Record<string, unknown> = {
      organization_id: admin.organizationId,
    };
    if (parsed.data.auto_authorize_devices !== undefined) {
      updates.auto_authorize_devices = parsed.data.auto_authorize_devices;
    }
    if (parsed.data.terminal_inactivity_secs !== undefined) {
      updates.terminal_inactivity_secs = parsed.data.terminal_inactivity_secs;
    }
    if (parsed.data.terminal_max_secs !== undefined) {
      updates.terminal_max_secs = parsed.data.terminal_max_secs;
    }

    // Use upsert so this works even if the org has no settings row yet.
    const { error } = await service
      .from("organization_settings")
      .upsert(updates, { onConflict: "organization_id" });

    if (error) {
      console.error("Failed to update enrollment policy:", error.message);
      return NextResponse.json(
        { error: "Failed to update policy", detail: error.message },
        { status: 500 }
      );
    }

    await service.from("audit_events").insert({
      organization_id: admin.organizationId,
      actor_type: "user",
      actor_id: admin.userId,
      action: "organization.enrollment_policy_updated",
      target_type: "organization_settings",
      target_id: admin.organizationId,
      metadata: updates,
    });

    return NextResponse.json({ success: true, policy: updates });
  } catch (error) {
    return httpErrorResponse(error);
  }
}
