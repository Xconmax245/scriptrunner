/**
 * POST /api/devices/[id]/profile
 * Save the human-facing details of a device: who owns it, where it lives and
 * any free-form notes. Values are stored in devices.metadata.profile so no
 * schema migration is needed and the agent-reported metadata keys are preserved.
 *
 * Requires an authenticated administrator of the device's organization.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { revalidatePath } from "next/cache";
import { createServiceClient } from "@/lib/supabase/server";
import { clientIp, httpErrorResponse, requireAdmin, requireUser } from "@/lib/auth/authorization";

const optionalText = (max: number) =>
  z
    .string()
    .max(max)
    .optional()
    .transform((value) => {
      const trimmed = value?.trim();
      return trimmed ? trimmed : null;
    });

const schema = z.object({
  assigned_to: optionalText(120),
  email: optionalText(160),
  department: optionalText(120),
  location: optionalText(160),
  asset_tag: optionalText(64),
  notes: optionalText(1000),
});

type Profile = z.infer<typeof schema>;

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const body = schema.safeParse(await req.json().catch(() => null));
    if (!body.success) {
      return NextResponse.json(
        { error: "Invalid profile payload", details: body.error.flatten() },
        { status: 422 }
      );
    }

    await requireUser();

    const service = createServiceClient();
    const { data: device, error: fetchErr } = await service
      .from("devices")
      .select("id, organization_id, display_name, hostname, metadata")
      .eq("id", id)
      .maybeSingle();

    if (fetchErr || !device) {
      return NextResponse.json({ error: "Device not found" }, { status: 404 });
    }

    const admin = await requireAdmin(device.organization_id);
    const now = new Date().toISOString();

    const metadata =
      device.metadata && typeof device.metadata === "object"
        ? { ...(device.metadata as Record<string, unknown>) }
        : {};

    const profile: Profile = body.data;
    metadata.profile = profile;
    metadata.profile_updated_at = now;
    metadata.profile_updated_by = admin.userId;

    // devices.metadata is capped at 4096 bytes by a database constraint. Fail
    // with a clear message instead of a constraint violation.
    if (Buffer.byteLength(JSON.stringify(metadata), "utf8") > 4000) {
      return NextResponse.json(
        { error: "Profile is too large to store on this device" },
        { status: 413 }
      );
    }

    const { error: updateErr } = await service
      .from("devices")
      .update({ metadata, updated_at: now })
      .eq("id", id);

    if (updateErr) {
      console.error("Device profile update failed:", updateErr);
      return NextResponse.json(
        { error: updateErr.message || "Failed to save device profile" },
        { status: 500 }
      );
    }

    try {
      await service.from("audit_events").insert({
        organization_id: device.organization_id,
        actor_type: "user",
        actor_id: admin.userId,
        action: "device.profile_updated",
        target_type: "device",
        target_id: id,
        metadata: {
          device_name: device.display_name || device.hostname,
          assigned_to: profile.assigned_to,
          department: profile.department,
          location: profile.location,
        },
        ip_address: clientIp(req),
        timestamp: now,
      });
    } catch (auditErr) {
      console.warn("Failed to record audit event:", auditErr);
    }

    revalidatePath(`/dashboard/devices/${id}`);
    revalidatePath("/dashboard/devices");

    return NextResponse.json({
      success: true,
      profile,
      updated_at: now,
    });
  } catch (error) {
    console.error("Device profile update error:", error);
    return httpErrorResponse(error);
  }
}
