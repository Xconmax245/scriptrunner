import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { createServiceClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function sha256hex(input: string): string {
  return crypto.createHash("sha256").update(input, "utf8").digest("hex");
}

function json(payload: unknown, status = 200) {
  return NextResponse.json(payload, { status, headers: corsHeaders });
}

export async function OPTIONS() {
  return new NextResponse("ok", { headers: corsHeaders });
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== "object") {
      return json({ error: "Invalid JSON" }, 400);
    }

    const enrollment_key = String(body.enrollment_key || "");
    const install_id = String(body.install_id || "");
    const device_id = String(body.device_id || "");
    const hostname = String(body.hostname || "");
    const operating_system = String(body.operating_system || "");
    const agent_version = String(body.agent_version || "");

    if (!enrollment_key || !install_id || !device_id || !hostname) {
      return json({ error: "Validation failed" }, 422);
    }

    const apiKey = crypto.randomBytes(32).toString("hex");
    const apiKeyHash = sha256hex(apiKey);
    const apiKeyPrefix = apiKey.substring(0, 8);
    const keyHash = sha256hex(enrollment_key);

    const supabase = createServiceClient();
    const { data, error } = await supabase.rpc("enroll_device_with_key", {
      p_key_hash: keyHash,
      p_install_id: install_id,
      p_device_id: device_id,
      p_hostname: hostname,
      p_os: operating_system,
      p_agent_version: agent_version,
      p_api_key_hash: apiKeyHash,
      p_api_key_prefix: apiKeyPrefix,
    });

    if (error) {
      console.error("enroll_device_with_key failed:", error.message);

      // Enrollment fails closed. The only exception is an explicitly enabled,
      // non-production development bypass that also requires a configured
      // organization id. A missing/unknown key never enrolls a production
      // device and never falls back to a default organization.
      const devOrgId = process.env.DEV_ORGANIZATION_ID;
      const devOrgIdValid =
        !!devOrgId &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(devOrgId);
      const allowDevBypass =
        process.env.ALLOW_DEV_ENROLLMENT_BYPASS === "true" &&
        process.env.NODE_ENV !== "production" &&
        devOrgIdValid;

      if (!allowDevBypass) {
        return json({ error: "Enrollment failed" }, 500);
      }

      const targetOrgId = devOrgId as string;
      const { error: upsertErr } = await supabase
        .from("devices")
        .upsert(
          {
            id: device_id,
            organization_id: targetOrgId,
            display_name: hostname,
            hostname,
            operating_system,
            agent_version,
            enrollment_status: "enrolled",
            api_key_hash: apiKeyHash,
            api_key_prefix: apiKeyPrefix,
            last_seen_at: new Date().toISOString(),
          },
          { onConflict: "id" }
        )
        .select()
        .single();

      if (upsertErr) {
        return json({ error: "Enrollment failed", details: upsertErr.message }, 500);
      }

      return json(
        {
          device_id,
          organization_id: targetOrgId,
          enrollment_status: "enrolled",
          api_key: apiKey,
          api_key_prefix: apiKeyPrefix,
          server_time: new Date().toISOString(),
        },
        201
      );
    }

    const row = Array.isArray(data) ? data[0] : data;
    const result = row?.result as string | undefined;

    if (result === "invalid_key" || result === "key_revoked" || result === "key_expired") {
      return json({ error: "Enrollment key is not valid", code: result }, 401);
    }

    if (result !== "ok" || !row?.device_id) {
      return json({ error: "Enrollment failed", code: result ?? "unknown" }, 500);
    }

    return json(
      {
        device_id: row.device_id,
        organization_id: row.organization_id,
        enrollment_status: row.enrollment_status,
        api_key: apiKey,
        api_key_prefix: apiKeyPrefix,
        server_time: new Date().toISOString(),
      },
      201
    );
  } catch (err) {
    console.error("enroll-device error:", err);
    return json({ error: "Internal server error" }, 500);
  }
}
