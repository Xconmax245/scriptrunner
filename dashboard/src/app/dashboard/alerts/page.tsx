import Link from "next/link";
import { createServiceClient } from "@/lib/supabase/server";
import { adminPageContext, formatRelative, severityBadge } from "@/lib/rmm/page-auth";
import { acknowledgeAlertAction, resolveAlertAction } from "@/lib/rmm/actions";
import { Notice } from "@/components/rmm/Notice";
import { PageTransition } from "@/components/layout/PageTransition";
import { AlertTriangle, CheckCircle2, Eye } from "lucide-react";

export const metadata = { title: "Alerts" };
export const dynamic = "force-dynamic";

const FILTERS: Array<[string, string]> = [
  ["active", "Active"],
  ["resolved", "Resolved"],
  ["all", "All"],
];

export default async function AlertsPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; status?: string }>;
}) {
  const params = await searchParams;
  const error = params.error;
  const status = FILTERS.some(([value]) => value === params.status) ? params.status! : "active";
  const admin = await adminPageContext("/dashboard/alerts");
  const supabase = createServiceClient();

  let query = supabase
    .from("alerts")
    .select("*, monitors(name, kind), devices(display_name, hostname)")
    .eq("organization_id", admin.organizationId)
    .order("last_seen_at", { ascending: false })
    .limit(200);

  if (status === "active") query = query.in("status", ["open", "acknowledged"]);
  else if (status === "resolved") query = query.eq("status", "resolved");

  const [{ data: alerts }, { data: allAlerts }] = await Promise.all([
    query,
    supabase
      .from("alerts")
      .select("status, severity")
      .eq("organization_id", admin.organizationId)
      .limit(2000),
  ]);

  // Counts cover the whole organization, not just the selected filter.
  const counts = { active: 0, critical: 0, resolved: 0 };
  for (const alert of allAlerts ?? []) {
    if (alert.status === "resolved") counts.resolved++;
    else {
      counts.active++;
      if (alert.severity === "critical") counts.critical++;
    }
  }

  return (
    <PageTransition>
      <div style={{ maxWidth: 980, margin: "0 auto", display: "flex", flexDirection: "column", gap: 18 }}>
        <div>
          <h1 style={{ fontSize: 20, fontWeight: 700, margin: 0, letterSpacing: "-0.02em" }}>Alerts</h1>
          <p style={{ fontSize: 12, color: "var(--text-tertiary)", marginTop: 4 }}>
            {counts.active === 0
              ? "Everything is healthy — no open alerts."
              : `${counts.active} open${counts.critical > 0 ? `, ${counts.critical} critical` : ""}. Acknowledge to take ownership, resolve when the cause is gone.`}
          </p>
        </div>

        <Notice error={error} />

        <div style={{ display: "flex", gap: 6 }}>
          {FILTERS.map(([value, label]) => {
            const count = value === "active" ? counts.active : value === "resolved" ? counts.resolved : counts.active + counts.resolved;
            return (
              <Link
                key={value}
                href={`/dashboard/alerts?status=${value}`}
                className={`btn btn-sm ${status === value ? "btn-primary" : "btn-secondary"}`}
              >
                {label}
                <span style={{ opacity: 0.65, marginLeft: 6 }}>{count}</span>
              </Link>
            );
          })}
        </div>

        {(alerts ?? []).length === 0 ? (
          <div className="card" style={{ padding: 36, textAlign: "center", color: "var(--text-tertiary)" }}>
            <CheckCircle2 style={{ width: 22, height: 22, margin: "0 auto 8px", color: "#34d399" }} />
            <p style={{ fontSize: 13, fontWeight: 600, color: "var(--text-secondary)" }}>
              {status === "active" ? "No open alerts" : "Nothing here"}
            </p>
            <p style={{ fontSize: 12, marginTop: 4 }}>
              {status === "active"
                ? "Breaches from your monitors will appear here."
                : "Switch filters to see other alerts."}
            </p>
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {(alerts ?? []).map((alert) => {
              const device = Array.isArray(alert.devices) ? alert.devices[0] : alert.devices;
              const monitor = Array.isArray(alert.monitors) ? alert.monitors[0] : alert.monitors;
              const tone =
                alert.severity === "critical" ? "#f87171" : alert.severity === "warning" ? "#fbbf24" : "#94a3b8";

              return (
                <div key={alert.id} className="card" style={{ padding: "14px 18px" }}>
                  <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 14, flexWrap: "wrap" }}>
                    <div style={{ display: "flex", gap: 10, minWidth: 240, flex: 1 }}>
                      <AlertTriangle style={{ width: 16, height: 16, color: tone, flexShrink: 0, marginTop: 3 }} />
                      <div style={{ minWidth: 0 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                          <span className={severityBadge(alert.severity)}>{alert.severity}</span>
                          {alert.status !== "open" && (
                            <span className="badge badge-default">{alert.status}</span>
                          )}
                        </div>
                        <p style={{ fontSize: 13, fontWeight: 600, marginTop: 6 }}>{alert.summary}</p>
                        <p style={{ fontSize: 11.5, color: "var(--text-tertiary)", marginTop: 3 }}>
                          {monitor?.name ?? "Monitor"} · {device?.hostname ?? device?.display_name ?? "Unknown device"} · last seen{" "}
                          {formatRelative(alert.last_seen_at)}
                        </p>
                      </div>
                    </div>

                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <Link
                        href={`/dashboard/devices/${alert.device_id}`}
                        className="btn btn-ghost btn-sm"
                        title="Open device"
                      >
                        <Eye style={{ width: 13, height: 13 }} />
                      </Link>
                      {alert.status === "open" && (
                        <form action={acknowledgeAlertAction}>
                          <input type="hidden" name="alert_id" value={alert.id} />
                          <button className="btn btn-secondary btn-sm" type="submit">Acknowledge</button>
                        </form>
                      )}
                      {alert.status !== "resolved" && (
                        <form action={resolveAlertAction}>
                          <input type="hidden" name="alert_id" value={alert.id} />
                          <button className="btn btn-primary btn-sm" type="submit">Resolve</button>
                        </form>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </PageTransition>
  );
}
