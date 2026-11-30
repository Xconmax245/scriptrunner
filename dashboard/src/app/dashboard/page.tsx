import { createServiceClient } from "@/lib/supabase/server";
import { adminPageContext } from "@/lib/rmm/page-auth";
import { OverviewStats } from "@/components/dashboard/OverviewStats";
import { RecentJobs } from "@/components/dashboard/RecentJobs";
import { RecentAudit } from "@/components/dashboard/RecentAudit";
import { PageTransition } from "@/components/layout/PageTransition";
import { AutoRefresh } from "@/components/layout/AutoRefresh";
import type { EnrollmentStatus, JobState, ActorType } from "@/types/database";

export const metadata = { title: "Overview" };

export default async function DashboardPage() {
  const admin = await adminPageContext("/dashboard");
  const supabase = createServiceClient();
  const orgId = admin.organizationId;

  interface QueryResult {
    data: unknown[] | null;
  }

  let devicesRes: QueryResult = { data: [] };
  let jobsRes: QueryResult = { data: [] };
  let auditRes: QueryResult = { data: [] };
  let alertsRes: QueryResult = { data: [] };
  let deploymentsRes: QueryResult = { data: [] };
  let monitorStateRes: QueryResult = { data: [] };

  try {
    const results = await Promise.all([
      supabase
        .from("devices")
        .select("id, enrollment_status, last_seen_at")
        // SECURITY: query strictly scoped to the verified organization.
        // Do NOT use .or() with other org IDs or null — that leaks cross-org data.
        .eq("organization_id", orgId),
      supabase
        .from("jobs")
        .select("id, state, created_at, device_id, devices(display_name)")
        .eq("organization_id", orgId)
        .order("created_at", { ascending: false })
        .limit(10),
      supabase
        .from("audit_events")
        .select("id, action, actor_type, actor_id, timestamp, metadata")
        .eq("organization_id", orgId)
        .order("timestamp", { ascending: false })
        .limit(10),
      supabase
        .from("alerts")
        .select("id, device_id, severity, status")
        .eq("organization_id", orgId)
        .neq("status", "resolved")
        .limit(500),
      supabase
        .from("deployment_jobs")
        .select("id, state")
        .eq("organization_id", orgId)
        .limit(500),
      supabase
        .from("monitor_state")
        .select("device_id, last_status, devices!inner(organization_id)")
        .eq("devices.organization_id", orgId)
        .in("last_status", ["warning", "critical", "error"])
        .limit(1000),
    ]);
    devicesRes = results[0];
    jobsRes = results[1];
    auditRes = results[2];
    alertsRes = results[3];
    deploymentsRes = results[4];
    monitorStateRes = results[5];
  } catch {
    // Tables may be empty or unmigrated
  }

  const devices = (devicesRes.data ?? []) as Array<{
    id: string;
    enrollment_status: EnrollmentStatus;
    last_seen_at: string | null;
  }>;

  const jobs = (
    (jobsRes.data ?? []) as Array<{
      id: string;
      state: JobState;
      created_at: string;
      device_id: string;
      devices: { display_name: string } | { display_name: string }[] | null;
    }>
  ).map((j) => ({
    id: j.id,
    state: j.state,
    created_at: j.created_at,
    device_id: j.device_id,
    devices: (Array.isArray(j.devices) ? j.devices[0] : j.devices) as { display_name: string } | null,
  }));

  const auditEvents = (auditRes.data ?? []) as Array<{
    id: string;
    action: string;
    actor_type: ActorType;
    actor_id: string | null;
    timestamp: string;
    metadata: unknown;
  }>;

  const alerts = (alertsRes.data ?? []) as Array<{ id: string; device_id: string; severity: string; status: string }>;
  const deployments = (deploymentsRes.data ?? []) as Array<{ id: string; state: string }>;
  const failingMonitorDevices = (monitorStateRes.data ?? []) as Array<{ device_id: string; last_status: string }>;

  const now = new Date();
  const onlineThresholdMs = 5 * 60 * 1000;
  const onlineCount = devices.filter(
    (d) =>
      d.enrollment_status === "enrolled" &&
      d.last_seen_at &&
      now.getTime() - new Date(d.last_seen_at).getTime() < onlineThresholdMs
  ).length;

  const stats = {
    totalDevices: devices.filter((d) => d.enrollment_status === "enrolled").length,
    onlineDevices: onlineCount,
    offlineDevices: devices.filter((d) => d.enrollment_status === "enrolled").length - onlineCount,
    queuedJobs: jobs.filter((j) => ["queued", "waiting_for_device", "claimed"].includes(j.state)).length,
    runningJobs: jobs.filter((j) => j.state === "running").length,
    recentSucceeded: jobs.filter((j) => j.state === "succeeded").length,
    recentFailed: jobs.filter((j) => ["failed", "timed_out"].includes(j.state)).length,
    activeAlerts: alerts.length,
    activeDeployments: deployments.filter((d) =>
      ["pending", "queued", "downloading", "validating", "installing", "verifying"].includes(d.state)
    ).length,
    unhealthyDevices: new Set([
      ...alerts.filter((a) => a.severity === "critical").map((a) => a.device_id),
      ...failingMonitorDevices.map((m) => m.device_id),
      ...devices
        .filter((d) =>
          d.enrollment_status === "enrolled" &&
          (!d.last_seen_at || now.getTime() - new Date(d.last_seen_at).getTime() >= onlineThresholdMs)
        )
        .map((d) => d.id),
    ]).size,
  };

  return (
    <PageTransition>
      <AutoRefresh intervalMs={10000} />
      <div style={{ maxWidth: 1200, margin: "0 auto", display: "flex", flexDirection: "column", gap: 24 }}>
        <OverviewStats stats={stats} />
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(400px, 1fr))", gap: 20 }}>
          <RecentJobs jobs={jobs as Parameters<typeof RecentJobs>[0]["jobs"]} />
          <RecentAudit events={auditEvents} />
        </div>
      </div>
    </PageTransition>
  );
}
