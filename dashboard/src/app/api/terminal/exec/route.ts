/**
 * POST /api/terminal/exec
 *
 * Executes a one-off PowerShell command on an explicitly selected device.
 *
 * SECURITY:
 * - Requires an authenticated owner/administrator of the device's organization.
 * - `device_id` is mandatory. There is no "most recently enrolled device"
 *   fallback: selecting a device implicitly was cross-tenant device access.
 * - The target device is loaded and then re-checked through requireAdmin() with
 *   the device's own organization id, so a caller cannot target another tenant.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createServiceClient } from "@/lib/supabase/server";
import { executeCommandOnDevice } from "@/lib/terminal/terminalStore";
import {
  clientIp,
  httpErrorResponse,
  requireAdmin,
  requireUser,
} from "@/lib/auth/authorization";

export const dynamic = "force-dynamic";

const schema = z.object({
  device_id: z.string().uuid(),
  command: z.string().min(1).max(131072),
  timeout_seconds: z.number().int().min(1).max(600).optional(),
});

export async function POST(req: NextRequest) {
  try {
    const parsed = schema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: "A device_id and a non-empty command are required" },
        { status: 422 }
      );
    }

    const { device_id, command, timeout_seconds } = parsed.data;

    // Authenticate before the device lookup so anonymous callers cannot probe
    // device ids.
    await requireUser();

    const supabase = createServiceClient();
    const { data: device, error: deviceErr } = await supabase
      .from("devices")
      .select("id, organization_id, hostname, display_name, enrollment_status")
      .eq("id", device_id)
      .maybeSingle();

    if (deviceErr || !device) {
      return NextResponse.json({ error: "Device not found" }, { status: 404 });
    }

    const admin = await requireAdmin(device.organization_id);

    if (device.enrollment_status !== "enrolled") {
      return NextResponse.json(
        {
          error: `Target device ${device.hostname || device.display_name || device.id} is not enrolled (status: ${device.enrollment_status})`,
        },
        { status: 403 }
      );
    }

    const result = await executeCommandOnDevice({
      deviceId: device.id,
      organizationId: device.organization_id,
      command: command.trim(),
      timeoutSeconds: timeout_seconds ?? 30,
      actorUserId: admin.userId,
    });

    // Audit the dashboard-initiated command independently of the transport that
    // executed it.
    await supabase.from("audit_events").insert({
      organization_id: device.organization_id,
      actor_type: "user",
      actor_id: admin.userId,
      action: "terminal.command_executed",
      target_type: "device",
      target_id: device.id,
      metadata: {
        command: command.trim().slice(0, 500),
        exit_code: result.exitCode,
        duration_ms: result.durationMs,
        target_hostname: device.hostname || device.display_name || null,
        source: result.source ?? null,
      },
      ip_address: clientIp(req),
    });

    return NextResponse.json({
      success: result.success,
      command: result.command,
      stdout: result.stdout,
      stderr: result.stderr,
      exitCode: result.exitCode,
      durationMs: result.durationMs,
      target: result.target,
      source: result.source,
      fallbackReason: result.fallbackReason,
      timestamp: result.timestamp,
    });
  } catch (error) {
    return httpErrorResponse(error);
  }
}
