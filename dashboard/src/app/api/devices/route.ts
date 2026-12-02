import { NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { httpErrorResponse, requireMember } from "@/lib/auth/authorization";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const member = await requireMember();
    const service = createServiceClient();

    const { data, error } = await service
      .from("devices")
      .select("*")
      .eq("organization_id", member.organizationId)
      .order("created_at", { ascending: false });

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    const now = Date.now();
    const onlineThresholdMs = 90 * 1000;

    const devices = (data ?? []).map((d) => {
      const meta = (d.metadata ?? {}) as { service_status?: string; is_elevated?: boolean };
      return {
        ...d,
        service_status: (d as { service_status?: string | null }).service_status ?? meta.service_status ?? "running",
        is_elevated: (d as { is_elevated?: boolean | null }).is_elevated ?? meta.is_elevated ?? false,
        isOnline:
          d.enrollment_status === "enrolled" &&
          !!d.last_seen_at &&
          now - new Date(d.last_seen_at).getTime() < onlineThresholdMs,
      };
    });

    return NextResponse.json(
      { devices },
      { headers: { "Cache-Control": "no-store, max-age=0" } }
    );
  } catch (error) {
    return httpErrorResponse(error);
  }
}
