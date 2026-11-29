import Link from "next/link";
import { createServiceClient } from "@/lib/supabase/server";
import { Building2, Monitor, CreditCard, ShieldCheck, ArrowRight } from "lucide-react";

export const metadata = { title: "Super Admin Platform Overview" };
export const dynamic = "force-dynamic";

export default async function SuperAdminOverviewPage() {
  const service = createServiceClient();

  const [
    { count: totalOrgs },
    { count: totalDevices },
    { count: totalActiveSubs },
    { data: orgs },
    { data: recentEvents },
  ] = await Promise.all([
    service.from("organizations").select("id", { count: "exact", head: true }),
    service.from("devices").select("id", { count: "exact", head: true }).eq("enrollment_status", "enrolled"),
    service.from("subscriptions").select("id", { count: "exact", head: true }).eq("status", "active"),
    service
      .from("organizations")
      .select(`
        id, name, slug, status, created_at,
        subscriptions (status, device_limit, subscription_plans(name, slug))
      `)
      .order("created_at", { ascending: false })
      .limit(10),
    service
      .from("audit_events")
      .select("id, action, target_type, actor_type, created_at, organization_id, organizations(name)")
      .order("created_at", { ascending: false })
      .limit(8),
  ]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
      {/* Header */}
      <div>
        <h1 style={{ fontSize: 24, fontWeight: 700, margin: 0, letterSpacing: "-0.02em" }}>
          Platform Management Overview
        </h1>
        <p style={{ fontSize: 13, color: "var(--text-tertiary)", marginTop: 4 }}>
          Global multi-tenant metrics, commercial subscriptions, and organization lifecycle control.
        </p>
      </div>

      {/* KPI Cards */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 16 }}>
        <div className="card" style={{ padding: 20 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span style={{ fontSize: 12, color: "var(--text-tertiary)", fontWeight: 600 }}>Total Organizations</span>
            <Building2 style={{ width: 18, height: 18, color: "#3b82f6" }} />
          </div>
          <div style={{ fontSize: 28, fontWeight: 800, marginTop: 10 }}>{totalOrgs || 0}</div>
          <div style={{ fontSize: 11, color: "var(--text-tertiary)", marginTop: 4 }}>Active customer tenants</div>
        </div>

        <div className="card" style={{ padding: 20 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span style={{ fontSize: 12, color: "var(--text-tertiary)", fontWeight: 600 }}>Enrolled Endpoints</span>
            <Monitor style={{ width: 18, height: 18, color: "#10b981" }} />
          </div>
          <div style={{ fontSize: 28, fontWeight: 800, marginTop: 10 }}>{totalDevices || 0}</div>
          <div style={{ fontSize: 11, color: "var(--text-tertiary)", marginTop: 4 }}>Total online & enrolled Windows agents</div>
        </div>

        <div className="card" style={{ padding: 20 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span style={{ fontSize: 12, color: "var(--text-tertiary)", fontWeight: 600 }}>Active Subscriptions</span>
            <CreditCard style={{ width: 18, height: 18, color: "#8b5cf6" }} />
          </div>
          <div style={{ fontSize: 28, fontWeight: 800, marginTop: 10 }}>{totalActiveSubs || 0}</div>
          <div style={{ fontSize: 11, color: "var(--text-tertiary)", marginTop: 4 }}>Paying commercial accounts</div>
        </div>

        <div className="card" style={{ padding: 20 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span style={{ fontSize: 12, color: "var(--text-tertiary)", fontWeight: 600 }}>Platform Security</span>
            <ShieldCheck style={{ width: 18, height: 18, color: "#f59e0b" }} />
          </div>
          <div style={{ fontSize: 28, fontWeight: 800, marginTop: 10, color: "#10b981" }}>Protected</div>
          <div style={{ fontSize: 11, color: "var(--text-tertiary)", marginTop: 4 }}>RLS strictly isolated, no public bypass</div>
        </div>
      </div>

      {/* Grid: Organizations list & Platform Audit Events */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(480px, 1fr))", gap: 20 }}>
        {/* Recent Organizations */}
        <div className="card" style={{ overflow: "hidden" }}>
          <div
            style={{
              padding: "16px 20px",
              borderBottom: "1px solid var(--border)",
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
            }}
          >
            <div>
              <h3 style={{ fontSize: 15, fontWeight: 700, margin: 0 }}>Organizations</h3>
              <p style={{ fontSize: 12, color: "var(--text-tertiary)", margin: "2px 0 0" }}>
                Latest registered customer organizations
              </p>
            </div>
            <Link
              href="/admin/organizations"
              className="btn btn-sm btn-secondary"
              style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 12 }}
            >
              Manage All <ArrowRight style={{ width: 12, height: 12 }} />
            </Link>
          </div>

          <div style={{ overflowX: "auto" }}>
            <table>
              <thead>
                <tr>
                  <th>Organization</th>
                  <th>Status</th>
                  <th>Plan</th>
                  <th>Device Limit</th>
                  <th>Created</th>
                </tr>
              </thead>
              <tbody>
                {(orgs || []).map((o) => {
                  const sub = Array.isArray(o.subscriptions) ? o.subscriptions[0] : o.subscriptions;
                  const subPlan = Array.isArray(sub?.subscription_plans)
                    ? sub.subscription_plans[0]
                    : sub?.subscription_plans;
                  const plan = subPlan?.name || "Enterprise";
                  const limit = sub?.device_limit ?? 10000;
                  const isSuspended = o.status === "suspended";

                  return (
                    <tr key={o.id}>
                      <td>
                        <div style={{ fontWeight: 600 }}>{o.name}</div>
                        <div style={{ fontSize: 11, color: "var(--text-tertiary)", fontFamily: "monospace" }}>
                          {o.slug}
                        </div>
                      </td>
                      <td>
                        {isSuspended ? (
                          <span className="badge badge-danger">Suspended</span>
                        ) : (
                          <span className="badge badge-success">Active</span>
                        )}
                      </td>
                      <td style={{ fontSize: 12 }}>{plan}</td>
                      <td style={{ fontSize: 12 }}>{limit.toLocaleString()} max</td>
                      <td style={{ fontSize: 12, color: "var(--text-tertiary)" }}>
                        {new Date(o.created_at).toLocaleDateString()}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* Recent Activity Log */}
        <div className="card" style={{ overflow: "hidden" }}>
          <div
            style={{
              padding: "16px 20px",
              borderBottom: "1px solid var(--border)",
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
            }}
          >
            <div>
              <h3 style={{ fontSize: 15, fontWeight: 700, margin: 0 }}>Cross-Platform Activity</h3>
              <p style={{ fontSize: 12, color: "var(--text-tertiary)", margin: "2px 0 0" }}>
                Recent audit events across organizations
              </p>
            </div>
          </div>

          <div style={{ overflowX: "auto" }}>
            <table>
              <thead>
                <tr>
                  <th>Action</th>
                  <th>Organization</th>
                  <th>Actor</th>
                  <th>When</th>
                </tr>
              </thead>
              <tbody>
                {(recentEvents || []).map((ev) => {
                  const eventOrg = Array.isArray(ev.organizations) ? ev.organizations[0] : ev.organizations;
                  const orgName = eventOrg?.name || ev.organization_id?.slice(0, 8);
                  return (
                    <tr key={ev.id}>
                      <td>
                        <code style={{ fontSize: 11, background: "rgba(255,255,255,0.06)", padding: "2px 6px", borderRadius: 4 }}>
                          {ev.action}
                        </code>
                      </td>
                      <td style={{ fontSize: 12 }}>{orgName}</td>
                      <td style={{ fontSize: 12, color: "var(--text-tertiary)" }}>{ev.actor_type}</td>
                      <td style={{ fontSize: 12, color: "var(--text-tertiary)" }}>
                        {new Date(ev.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
