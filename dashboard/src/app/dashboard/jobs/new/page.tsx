import { createServiceClient } from "@/lib/supabase/server";
import { adminPageContext } from "@/lib/rmm/page-auth";
import { NewJobForm } from "@/components/jobs/NewJobForm";
import { PageTransition } from "@/components/layout/PageTransition";
import type { Database } from "@/types/database";

type DeviceRow = Database["public"]["Tables"]["devices"]["Row"];
type DeviceSummary = Pick<
  DeviceRow,
  "id" | "display_name" | "hostname" | "operating_system" | "last_seen_at" | "enrollment_status"
>;
type OrgSettings = Pick<
  Database["public"]["Tables"]["organization_settings"]["Row"],
  "default_timeout_secs" | "default_expiry_secs" | "max_script_bytes"
>;

export const metadata = { title: "New Job" };

export default async function NewJobPage() {
  const admin = await adminPageContext("/dashboard/jobs/new");
  const supabase = createServiceClient();
  const orgId = admin.organizationId;

  let devices: DeviceSummary[] = [];
  try {
    const { data } = await supabase
      .from("devices")
      .select("id, display_name, hostname, operating_system, last_seen_at, enrollment_status")
      .eq("organization_id", orgId)
      .eq("enrollment_status", "enrolled")
      .order("display_name", { ascending: true });
    devices = data ?? [];
  } catch {}

  const now = Date.now();
  const onlineThresholdMs = 5 * 60 * 1000;
  const devicesWithStatus = devices.map((d) => ({
    ...d,
    isOnline:
      !!d.last_seen_at &&
      now - new Date(d.last_seen_at).getTime() < onlineThresholdMs,
  }));

  let settings: OrgSettings | null = null;
  try {
    const { data } = await supabase
      .from("organization_settings")
      .select("default_timeout_secs, default_expiry_secs, max_script_bytes")
      .eq("organization_id", orgId)
      .single();
    settings = data;
  } catch {}

  return (
    <PageTransition>
      <div style={{ maxWidth: 1100, margin: "0 auto", display: "flex", flexDirection: "column", gap: 16 }}>
        <div>
          <h1 style={{ fontSize: 18, fontWeight: 700, color: "var(--text-primary)", letterSpacing: "-0.02em" }}>
            Dispatch PowerShell Job
          </h1>
          <p style={{ fontSize: 12, color: "var(--text-tertiary)", marginTop: 2 }}>
            Craft and run remote commands securely on enrolled target endpoints.
          </p>
        </div>
        <NewJobForm
          devices={devicesWithStatus}
          organizationId={orgId}
          defaultTimeout={settings?.default_timeout_secs ?? 300}
          defaultExpirySeconds={settings?.default_expiry_secs ?? 86400}
          maxScriptBytes={settings?.max_script_bytes ?? 131072}
        />
      </div>
    </PageTransition>
  );
}
