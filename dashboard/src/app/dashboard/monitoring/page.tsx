import { createServiceClient } from "@/lib/supabase/server";
import { adminPageContext, formatRelative, severityBadge, stateBadge } from "@/lib/rmm/page-auth";
import { deleteMonitorAction, updateMonitorAction } from "@/lib/rmm/actions";
import { Notice } from "@/components/rmm/Notice";
import { MonitorForm } from "@/components/monitoring/MonitorForm";
import { PageTransition } from "@/components/layout/PageTransition";
import { Activity, Trash2 } from "lucide-react";

interface MonitorStateRow {
  monitor_id: string;
  last_status: string | null;
  last_message: string | null;
  last_run_at: string | null;
}

const KIND_LABEL: Record<string, string> = {
  cpu: "CPU usage",
  memory: "Memory usage",
  disk: "Disk free space",
  process: "Process",
  service: "Windows service",
  event_log: "Event log",
  file: "File",
  directory: "Folder",
  registry: "Registry",
  powershell: "PowerShell",
  ping: "Ping",
  tcp: "TCP port",
  hardware: "Hardware",
  os: "OS property",
  custom_metric: "Metric threshold",
};

export const metadata = { title: "Monitoring" };
export const dynamic = "force-dynamic";

export default async function MonitoringPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { error } = await searchParams;
  const admin = await adminPageContext("/dashboard/monitoring");
  const supabase = createServiceClient();

  const [{ data: monitors }, { data: devices }, { data: groups }] = await Promise.all([
    supabase
      .from("monitors")
      .select("*")
      .eq("organization_id", admin.organizationId)
      .order("created_at", { ascending: false }),
    supabase
      .from("devices")
      .select("id, hostname, display_name, enrollment_status")
      .eq("organization_id", admin.organizationId)
      .order("display_name"),
    supabase
      .from("device_groups")
      .select("id, name, group_type")
      .eq("organization_id", admin.organizationId)
      .order("name"),
  ]);

  const monitorIds = (monitors ?? []).map((m) => m.id);
  const { data: states } = monitorIds.length
    ? await supabase.from("monitor_state").select("*").in("monitor_id", monitorIds)
    : { data: [] as MonitorStateRow[] };

  const stateByMonitor = new Map<string, MonitorStateRow[]>();
  for (const state of states ?? []) {
    const list = stateByMonitor.get(state.monitor_id) ?? [];
    list.push(state);
    stateByMonitor.set(state.monitor_id, list);
  }

  const deviceName = (id: string | null) => {
    if (!id) return null;
    const device = (devices ?? []).find((d) => d.id === id);
    return device?.hostname ?? device?.display_name ?? "Unknown device";
  };

  const groupName = (id: string | null) =>
    id ? (groups ?? []).find((g) => g.id === id)?.name ?? "Unknown group" : null;

  const failingCount = (monitorId: string) =>
    (stateByMonitor.get(monitorId) ?? []).filter((s) =>
      ["warning", "critical", "error"].includes(s.last_status ?? "")
    ).length;

  const totalFailing = (monitors ?? []).filter(
    (monitor) => monitor.enabled && failingCount(monitor.id) > 0
  ).length;

  const deviceOptions = (devices ?? []).map((d) => ({
    id: d.id,
    label: d.hostname ?? d.display_name,
  }));
  const groupOptions = (groups ?? []).map((g) => ({ id: g.id, name: g.name }));

  return (
    <PageTransition>
      <div style={{ maxWidth: 980, margin: "0 auto", display: "flex", flexDirection: "column", gap: 18 }}>
        <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
          <div>
            <h1 style={{ fontSize: 20, fontWeight: 700, margin: 0, letterSpacing: "-0.02em" }}>Monitoring</h1>
            <p style={{ fontSize: 12, color: "var(--text-tertiary)", marginTop: 4 }}>
              {(monitors ?? []).length === 0
                ? "Endpoint checks run on the agent; sustained breaches raise alerts."
                : `${(monitors ?? []).length} check${(monitors ?? []).length === 1 ? "" : "s"} · ${
                    totalFailing === 0 ? "all healthy" : `${totalFailing} failing`
                  }`}
            </p>
          </div>
        </div>

        <Notice error={error} />

        <MonitorForm devices={deviceOptions} groups={groupOptions} />

        {(monitors ?? []).length === 0 ? (
          <div className="card" style={{ padding: 36, textAlign: "center", color: "var(--text-tertiary)" }}>
            <Activity style={{ width: 22, height: 22, margin: "0 auto 8px", opacity: 0.6 }} />
            <p style={{ fontSize: 13, fontWeight: 600, color: "var(--text-secondary)" }}>No checks configured yet</p>
            <p style={{ fontSize: 12, marginTop: 4 }}>
              Start with something obvious — a service that must be running, or free disk space on C:.
            </p>
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {(monitors ?? []).map((monitor) => {
              const current = stateByMonitor.get(monitor.id) ?? [];
              const failing = monitor.enabled ? failingCount(monitor.id) : 0;
              const lastRun = current[0]?.last_run_at ?? null;
              const scope =
                deviceName(monitor.device_id) ?? groupName(monitor.group_id) ?? "Every device";
              const statusLabel = !monitor.enabled
                ? "Disabled"
                : failing > 0
                  ? `${failing} failing`
                  : "Healthy";
              const statusTone = !monitor.enabled ? "unknown" : failing > 0 ? "warning" : "ok";
              const lastMessage = failing > 0
                ? current.find((s) => ["warning", "critical", "error"].includes(s.last_status ?? ""))?.last_message
                : current[0]?.last_message ?? current[0]?.last_status;

              return (
                <div key={monitor.id} className="card" style={{ padding: "14px 18px" }}>
                  <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 14, flexWrap: "wrap" }}>
                    <div style={{ minWidth: 220, flex: 1 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        <span style={{ fontSize: 13.5, fontWeight: 600 }}>{monitor.name}</span>
                        <span className={stateBadge(statusTone)}>{statusLabel}</span>
                        {monitor.severity !== "warning" && (
                          <span className={severityBadge(monitor.severity)}>{monitor.severity}</span>
                        )}
                      </div>
                      <p style={{ fontSize: 11.5, color: "var(--text-tertiary)", marginTop: 4 }}>
                        {KIND_LABEL[monitor.kind] ?? monitor.kind} · {scope} · every {monitor.interval_seconds}s
                        {lastRun ? ` · checked ${formatRelative(lastRun)}` : " · not checked yet"}
                      </p>
                      {lastMessage && (
                        <p
                          style={{
                            fontSize: 11.5,
                            color: failing > 0 ? "var(--status-warning)" : "var(--text-secondary)",
                            marginTop: 5,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                            maxWidth: 620,
                          }}
                          title={lastMessage}
                        >
                          {lastMessage}
                        </p>
                      )}
                    </div>

                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <form action={updateMonitorAction}>
                        <input type="hidden" name="monitor_id" value={monitor.id} />
                        <input type="hidden" name="severity" value={monitor.severity} />
                        <input type="hidden" name="interval_seconds" value={monitor.interval_seconds} />
                        <input type="hidden" name="breach_samples" value={monitor.breach_samples} />
                        <input type="hidden" name="enabled" value={monitor.enabled ? "" : "on"} />
                        <button className="btn btn-secondary btn-sm" type="submit">
                          {monitor.enabled ? "Pause" : "Resume"}
                        </button>
                      </form>
                      <form action={deleteMonitorAction}>
                        <input type="hidden" name="monitor_id" value={monitor.id} />
                        <button className="btn btn-ghost btn-sm" type="submit" aria-label={`Delete ${monitor.name}`}>
                          <Trash2 style={{ width: 13, height: 13 }} />
                        </button>
                      </form>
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
