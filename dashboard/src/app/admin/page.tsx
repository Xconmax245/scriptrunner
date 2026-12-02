import { createServiceClient } from "@/lib/supabase/server";
import { AutoRefresh } from "@/components/layout/AutoRefresh";
import {
  AdminOverviewClient,
  type AdminOrgSummary,
  type AdminEndpointSummary,
  type AdminAuditSummary,
} from "@/components/admin/AdminOverviewClient";

export const metadata = { title: "Root Console — ScriptRunner" };
export const dynamic = "force-dynamic";

export default async function SuperAdminOverviewPage() {
  const service = createServiceClient();
  const since24h = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const onlineThresholdMs = 90 * 1000;
  const now = Date.now();

  const [
    { data: orgsData },
    { data: devicesData },
    { count: activeSubs },
    { data: jobsData },
    { data: auditData },
  ] = await Promise.all([
    service
      .from("organizations")
      .select(
        `
        id, name, slug, status, created_at,
        subscriptions (status, device_limit, subscription_plans(name))
      `
      )
      .order("created_at", { ascending: false }),
    service
      .from("devices")
      .select("id, organization_id, hostname, display_name, operating_system, agent_version, enrollment_status, last_seen_at, organizations(name)")
      .eq("enrollment_status", "enrolled")
      .order("last_seen_at", { ascending: false, nullsFirst: false }),
    service.from("subscriptions").select("id", { count: "exact", head: true }).eq("status", "active"),
    // Jobs are stored with a `state` enum, not a status column: filtering on
    // `status` silently errored, which is why the console always reported
    // "0 failed". Read the last 24h of jobs once and derive both totals here.
    service
      .from("jobs")
      .select("id, state, organization_id, created_at")
      .gte("created_at", since24h)
      .order("created_at", { ascending: false })
      .limit(2000),
    service
      .from("audit_events")
      .select("id, action, actor_type, timestamp, organizations(name)")
      .order("timestamp", { ascending: false })
      .limit(25),
  ]);

  const devices = devicesData ?? [];
  const jobs = jobsData ?? [];
  const orgCounts = new Map<string, { enrolled: number; online: number; jobs24h: number; failedJobs: number }>();
  const isOnline = (lastSeenAt: string | null) =>
    !!lastSeenAt && now - new Date(lastSeenAt).getTime() < onlineThresholdMs;
  const isFailure = (state: string) => state === "failed" || state === "timed_out";

  for (const job of jobs) {
    const curr = orgCounts.get(job.organization_id) ?? { enrolled: 0, online: 0, jobs24h: 0, failedJobs: 0 };
    curr.jobs24h += 1;
    if (isFailure(job.state)) curr.failedJobs += 1;
    orgCounts.set(job.organization_id, curr);
  }

  let totalOnline = 0;
  const endpoints: AdminEndpointSummary[] = devices.map((d) => {
    const online = isOnline(d.last_seen_at);
    if (online) totalOnline += 1;
    const orgRel = d.organizations as { name?: string } | { name?: string }[] | null;
    const orgName = Array.isArray(orgRel) ? orgRel[0]?.name : orgRel?.name;
    return {
      id: d.id,
      hostname: d.hostname || d.display_name || "Unnamed device",
      orgId: d.organization_id,
      orgName: orgName || "Unknown",
      operatingSystem: d.operating_system || "Windows",
      agentVersion: d.agent_version || "1.0.0",
      isOnline: online,
      lastSeenAt: d.last_seen_at,
    };
  });

  for (const d of devices) {
    const curr = orgCounts.get(d.organization_id) ?? { enrolled: 0, online: 0, jobs24h: 0, failedJobs: 0 };
    curr.enrolled += 1;
    if (isOnline(d.last_seen_at)) curr.online += 1;
    orgCounts.set(d.organization_id, curr);
  }

  const orgs: AdminOrgSummary[] = (orgsData ?? []).map((o) => {
    const sub = Array.isArray(o.subscriptions) ? o.subscriptions[0] : o.subscriptions;
    const plan = sub
      ? Array.isArray(sub.subscription_plans)
        ? sub.subscription_plans[0]
        : sub.subscription_plans
      : null;
    const counts = orgCounts.get(o.id) ?? { enrolled: 0, online: 0, jobs24h: 0, failedJobs: 0 };
    return {
      id: o.id,
      name: o.name,
      slug: o.slug,
      status: (o as { status?: string }).status || "active",
      created_at: o.created_at,
      planName: plan?.name || "Free",
      deviceLimit: sub?.device_limit || 5,
      enrolledCount: counts.enrolled,
      onlineCount: counts.online,
      jobs24h: counts.jobs24h,
      failedJobs24h: counts.failedJobs,
    };
  });

  const auditEvents: AdminAuditSummary[] = (auditData ?? []).map((ev) => {
    const orgRel = ev.organizations as { name?: string } | { name?: string }[] | null;
    const orgName = Array.isArray(orgRel) ? orgRel[0]?.name : orgRel?.name;
    return {
      id: ev.id,
      action: ev.action,
      actorType: ev.actor_type,
      orgName: orgName || "Platform",
      createdAt: ev.timestamp,
    };
  });

  return (
    <>
      <AutoRefresh intervalMs={10000} />
      <AdminOverviewClient
        orgs={orgs}
        endpoints={endpoints}
        auditEvents={auditEvents}
        stats={{
          totalOrgs: orgs.length,
          activeOrgs: orgs.filter((o) => o.status !== "suspended").length,
          suspendedOrgs: orgs.filter((o) => o.status === "suspended").length,
          onlineDevices: totalOnline,
          enrolledDevices: devices.length,
          jobs24h: jobs.length,
          failedJobs24h: jobs.filter((j) => isFailure(j.state)).length,
          activeSubs: activeSubs ?? 0,
          generatedAt: new Date().toISOString(),
        }}
      />
    </>
  );
}
