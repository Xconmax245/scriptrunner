import { createServiceClient } from "@/lib/supabase/server";
import { adminPageContext } from "@/lib/rmm/page-auth";
import { getAllDeployments } from "@/lib/rmm/deploymentStore";
import { DirectDeploymentForm } from "@/components/software/DirectDeploymentForm";
import { PageTransition } from "@/components/layout/PageTransition";
import { AutoRefresh } from "@/components/layout/AutoRefresh";
import type { Database } from "@/types/database";
import { Package } from "lucide-react";

type DeviceRow = Database["public"]["Tables"]["devices"]["Row"];
type DeviceSummary = Pick<
  DeviceRow,
  | "id"
  | "hostname"
  | "display_name"
  | "operating_system"
  | "agent_version"
  | "last_seen_at"
  | "enrollment_status"
>;

export const metadata = { title: "Software Deployment" };
export const dynamic = "force-dynamic";

export default async function SoftwarePage({
  searchParams,
}: {
  searchParams: Promise<{ device?: string; error?: string; message?: string }>;
}) {
  const { device: preselectedDeviceId } = await searchParams;
  const admin = await adminPageContext("/dashboard/software");
  const supabase = createServiceClient();

  let devices: DeviceSummary[] = [];
  try {
    const { data } = await supabase
      .from("devices")
      .select("id, hostname, display_name, operating_system, agent_version, last_seen_at, enrollment_status")
      .eq("organization_id", admin.organizationId)
      .eq("enrollment_status", "enrolled")
      .order("last_seen_at", { ascending: false, nullsFirst: false });
    devices = data ?? [];
  } catch (err) {
    console.warn("Software page device query error:", err);
  }

  // Repeated installs can leave several enrolled records for the same hostname.
  // Show the most recently active record per host and disclose what was hidden,
  // so deployments never target a stale duplicate.
  const uniqueByHost = new Map<string, DeviceSummary>();
  for (const device of devices) {
    const key = (device.hostname || device.display_name || device.id).trim().toLowerCase();
    if (!uniqueByHost.has(key)) uniqueByHost.set(key, device);
  }
  const hiddenDuplicateCount = devices.length - uniqueByHost.size;

  const now = Date.now();
  const enrolledDevices = Array.from(uniqueByHost.values())
    .map((d) => ({
      id: d.id,
      hostname: d.hostname,
      display_name: d.display_name,
      operating_system: d.operating_system,
      agent_version: d.agent_version,
      isOnline: !!d.last_seen_at && now - new Date(d.last_seen_at).getTime() < 3 * 60 * 1000,
    }))
    .sort((a, b) => Number(b.isOnline) - Number(a.isOnline) || a.display_name.localeCompare(b.display_name));

  const onlineCount = enrolledDevices.filter((d) => d.isOnline).length;

  // Surface a missing-schema deployment instead of failing with a generic 500
  // after the administrator has already uploaded a package.
  const { error: schemaError } = await supabase
    .from("software_package_versions")
    .select("id")
    .limit(1);
  const deploymentReady = !schemaError;

  const allDeployments = await getAllDeployments(admin.organizationId);
  const activeCount = allDeployments.filter((d) =>
    ["queued", "waiting_for_device", "downloading", "validating", "installing", "verifying"].includes(d.state)
  ).length;

  const initialDeviceId =
    preselectedDeviceId && enrolledDevices.some((d) => d.id === preselectedDeviceId)
      ? preselectedDeviceId
      : undefined;

  return (
    <PageTransition>
      <AutoRefresh intervalMs={10000} />
      <div style={{ maxWidth: 980, margin: "0 auto", display: "flex", flexDirection: "column", gap: 18 }}>
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Package style={{ width: 20, height: 20, color: "#60a5fa" }} />
            <h1 style={{ fontSize: 20, fontWeight: 700, margin: 0, letterSpacing: "-0.02em" }}>
              Software Deployment
            </h1>
          </div>
          <p style={{ fontSize: 12, color: "var(--text-tertiary)", marginTop: 4 }}>
            Upload an MSI or EXE, choose endpoints, and install silently.
          </p>
          <p style={{ fontSize: 11.5, color: "var(--text-tertiary)", marginTop: 6 }}>
            {enrolledDevices.length} device{enrolledDevices.length === 1 ? "" : "s"} · {onlineCount} online ·{" "}
            {activeCount} active deployment{activeCount === 1 ? "" : "s"}
            {hiddenDuplicateCount > 0 && (
              <span style={{ color: "var(--status-warning)" }}>
                {" "}· {hiddenDuplicateCount} duplicate enrollment{hiddenDuplicateCount === 1 ? "" : "s"} hidden
              </span>
            )}
          </p>
        </div>

        <DirectDeploymentForm
          devices={enrolledDevices}
          initialDeployments={allDeployments}
          preselectedDeviceId={initialDeviceId}
          hiddenDuplicateCount={hiddenDuplicateCount}
          deploymentReady={deploymentReady}
        />
      </div>
    </PageTransition>
  );
}
