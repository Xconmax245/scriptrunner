import { createServiceClient } from "@/lib/supabase/server";
import { adminPageContext } from "@/lib/rmm/page-auth";
import { WorkingTerminal } from "@/components/terminal/WorkingTerminal";
import { PageTransition } from "@/components/layout/PageTransition";
import type { Database } from "@/types/database";

type DeviceRow = Database["public"]["Tables"]["devices"]["Row"];
type DeviceSummary = Pick<
  DeviceRow,
  "id" | "display_name" | "hostname" | "operating_system" | "last_seen_at" | "enrollment_status"
>;

export const metadata = { title: "Remote Terminal" };
export const dynamic = "force-dynamic";

export default async function TerminalPage() {
  const admin = await adminPageContext("/dashboard/terminal");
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
    isOnline: !!d.last_seen_at && now - new Date(d.last_seen_at).getTime() < onlineThresholdMs,
  }));

  return (
    <PageTransition>
      <div style={{ maxWidth: 1200, margin: "0 auto", display: "flex", flexDirection: "column", gap: 16 }}>
        <div>
          <h1 style={{ fontSize: 18, fontWeight: 700, color: "var(--text-primary)", letterSpacing: "-0.02em" }}>
            Live Remote Terminal
          </h1>
          <p style={{ fontSize: 12, color: "var(--text-tertiary)", marginTop: 2 }}>
            Interactive PowerShell console with instant command execution, live output, and audit logging.
          </p>
        </div>

        <WorkingTerminal devices={devicesWithStatus} />
      </div>
    </PageTransition>
  );
}
