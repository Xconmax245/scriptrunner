import { createServiceClient } from "@/lib/supabase/server";
import { requireSuperAdmin } from "@/lib/auth/authorization";
import { Layers } from "lucide-react";

export const metadata = { title: "Manage Subscriptions — Super Admin" };
export const dynamic = "force-dynamic";

export default async function AdminSubscriptionsPage() {
  await requireSuperAdmin();
  const service = createServiceClient();

  const [{ data: plans }, { data: subscriptions }] = await Promise.all([
    service.from("subscription_plans").select("*").order("price_monthly", { ascending: true }),
    service
      .from("subscriptions")
      .select(`
        id, status, device_limit, current_period_start, current_period_end, created_at,
        organizations (id, name, slug, status),
        subscription_plans (id, name, slug, price_monthly, max_devices)
      `)
      .order("created_at", { ascending: false }),
  ]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
      {/* Header */}
      <div>
        <h2 style={{ fontSize: 22, fontWeight: 700, margin: 0 }}>Subscription & Plan Management</h2>
        <p style={{ fontSize: 13, color: "var(--text-tertiary)", marginTop: 4 }}>
          Commercial tiers, device quota allocations, and billing status for all platform customers.
        </p>
      </div>

      {/* Plan Cards */}
      <div>
        <h3 style={{ fontSize: 15, fontWeight: 700, marginBottom: 12, display: "flex", alignItems: "center", gap: 8 }}>
          <Layers style={{ width: 16, height: 16, color: "#8b5cf6" }} /> Subscription Plans
        </h3>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 16 }}>
          {(plans || []).map((p) => (
            <div
              key={p.id}
              className="card"
              style={{
                padding: 20,
                border: "1px solid rgba(255, 255, 255, 0.08)",
                display: "flex",
                flexDirection: "column",
                justifyContent: "space-between",
              }}
            >
              <div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <span style={{ fontSize: 16, fontWeight: 700 }}>{p.name}</span>
                  <span style={{ fontSize: 11, background: "rgba(255,255,255,0.06)", padding: "2px 6px", borderRadius: 4, fontFamily: "monospace" }}>
                    {p.slug}
                  </span>
                </div>

                <div style={{ fontSize: 24, fontWeight: 800, marginTop: 12, color: "#38bdf8" }}>
                  {p.price_monthly ? `$${p.price_monthly}` : "Custom"}
                  {p.price_monthly && <span style={{ fontSize: 12, fontWeight: 400, color: "var(--text-tertiary)" }}> /mo</span>}
                </div>

                <div style={{ fontSize: 12, color: "var(--text-secondary)", marginTop: 8 }}>
                  Up to <strong>{p.max_devices >= 10000 ? "Unlimited" : p.max_devices.toLocaleString()}</strong> devices
                </div>
              </div>

              <div style={{ marginTop: 16, paddingTop: 14, borderTop: "1px solid var(--border)", fontSize: 11, color: "var(--text-tertiary)" }}>
                <div>Remote Terminal: Included</div>
                <div>Software Deployment: {p.slug !== "starter" ? "Included" : "Add-on"}</div>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Subscriptions Table */}
      <div className="card" style={{ overflow: "hidden" }}>
        <div style={{ padding: "16px 20px", borderBottom: "1px solid var(--border)" }}>
          <h3 style={{ fontSize: 15, fontWeight: 700, margin: 0 }}>Active Customer Subscriptions</h3>
          <p style={{ fontSize: 12, color: "var(--text-tertiary)", margin: "2px 0 0" }}>
            Commercial contracts mapped to organizations
          </p>
        </div>

        <div style={{ overflowX: "auto" }}>
          <table>
            <thead>
              <tr>
                <th>Organization</th>
                <th>Plan</th>
                <th>Status</th>
                <th>Device Quota</th>
                <th>Billing Period</th>
                <th>Subscribed</th>
              </tr>
            </thead>
            <tbody>
              {(subscriptions || []).length === 0 ? (
                <tr>
                  <td colSpan={6} style={{ textAlign: "center", padding: 30, color: "var(--text-tertiary)" }}>
                    No subscriptions found.
                  </td>
                </tr>
              ) : (
                (subscriptions || []).map((sub) => {
                  const org = Array.isArray(sub.organizations) ? sub.organizations[0] : sub.organizations;
                  const plan = Array.isArray(sub.subscription_plans)
                    ? sub.subscription_plans[0]
                    : sub.subscription_plans;

                  return (
                    <tr key={sub.id}>
                      <td>
                        <div style={{ fontWeight: 600 }}>{org?.name || "Unknown"}</div>
                        <div style={{ fontSize: 11, color: "var(--text-tertiary)", fontFamily: "monospace" }}>
                          {org?.slug}
                        </div>
                      </td>
                      <td style={{ fontWeight: 600 }}>{plan?.name || "Custom"}</td>
                      <td>
                        <span className={`badge ${sub.status === "active" ? "badge-success" : "badge-warning"}`}>
                          {sub.status}
                        </span>
                      </td>
                      <td style={{ fontSize: 13 }}>
                        <strong>{sub.device_limit.toLocaleString()}</strong> devices
                      </td>
                      <td style={{ fontSize: 12, color: "var(--text-tertiary)" }}>
                        {sub.current_period_end
                          ? `Renews ${new Date(sub.current_period_end).toLocaleDateString()}`
                          : "Perpetual / Dev"}
                      </td>
                      <td style={{ fontSize: 12, color: "var(--text-tertiary)" }}>
                        {new Date(sub.created_at).toLocaleDateString()}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
