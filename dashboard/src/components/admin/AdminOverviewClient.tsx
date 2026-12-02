"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Building2,
  Monitor,
  Activity,
  CreditCard,
  Plus,
  PauseCircle,
  PlayCircle,
  CheckCircle2,
  AlertCircle,
  ArrowUpRight,
  Copy,
  Check,
} from "lucide-react";

export interface AdminOrgSummary {
  id: string;
  name: string;
  slug: string;
  status: string;
  created_at: string;
  planName: string;
  deviceLimit: number;
  enrolledCount: number;
  onlineCount: number;
}

export interface AdminEndpointSummary {
  id: string;
  hostname: string;
  orgName: string;
  operatingSystem: string;
  agentVersion: string;
  isOnline: boolean;
  lastSeenAt: string | null;
}

export interface AdminAuditSummary {
  id: string;
  action: string;
  actorType: string;
  orgName: string;
  createdAt: string;
}

interface Props {
  orgs: AdminOrgSummary[];
  endpoints: AdminEndpointSummary[];
  auditEvents: AdminAuditSummary[];
  stats: {
    totalOrgs: number;
    activeOrgs: number;
    onlineDevices: number;
    enrolledDevices: number;
    jobs24h: number;
    failedJobs24h: number;
    activeSubs: number;
  };
}

export function AdminOverviewClient({ orgs: initialOrgs, endpoints, auditEvents, stats }: Props) {
  const router = useRouter();
  const [orgs, setOrgs] = useState(initialOrgs);

  useEffect(() => {
    setOrgs(initialOrgs);
  }, [initialOrgs]);
  const [showCreate, setShowCreate] = useState(false);

  // Quick provisioning form state
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [planSlug, setPlanSlug] = useState("pro");
  const [deviceLimit, setDeviceLimit] = useState("50");
  const [ownerEmail, setOwnerEmail] = useState("");
  const [ownerPassword, setOwnerPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [busyOrgId, setBusyOrgId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: "ok" | "err"; text: string } | null>(null);
  const [provisionedCreds, setProvisionedCreds] = useState<{ email: string; password: string; org: string } | null>(null);
  const [copied, setCopied] = useState(false);

  const handleNameChange = (val: string) => {
    setName(val);
    setSlug(
      val
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/(^-|-$)/g, "")
    );
  };

  const handleCreateTenant = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setFeedback(null);
    setProvisionedCreds(null);
    try {
      const res = await fetch("/api/admin/organizations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create",
          name,
          slug,
          plan_slug: planSlug,
          device_limit: Number(deviceLimit) || 50,
          owner_email: ownerEmail.trim() || undefined,
          owner_password: ownerPassword || undefined,
        }),
      });
      const payload = await res.json();
      if (!res.ok) {
        setFeedback({ type: "err", text: payload.error || "Failed to provision tenant." });
        return;
      }
      if (payload.organization) {
        setOrgs((prev) => [
          {
            id: payload.organization.id,
            name: payload.organization.name,
            slug: payload.organization.slug,
            status: "active",
            created_at: new Date().toISOString(),
            planName: planSlug.charAt(0).toUpperCase() + planSlug.slice(1),
            deviceLimit: Number(deviceLimit) || 50,
            enrolledCount: 0,
            onlineCount: 0,
          },
          ...prev,
        ]);
      }
      if (payload.client_user) {
        setProvisionedCreds({
          email: payload.client_user.email,
          password: ownerPassword,
          org: name,
        });
      }
      setFeedback({ type: "ok", text: `Provisioned "${name}" successfully.` });
      setName("");
      setSlug("");
      setOwnerEmail("");
      setOwnerPassword("");
      setShowCreate(false);
      router.refresh();
    } catch (err) {
      setFeedback({ type: "err", text: err instanceof Error ? err.message : "Network error" });
    } finally {
      setSubmitting(false);
    }
  };

  const toggleOrgStatus = async (org: AdminOrgSummary) => {
    const nextStatus = org.status === "suspended" ? "active" : "suspended";
    setBusyOrgId(org.id);
    setFeedback(null);
    try {
      const res = await fetch("/api/admin/organizations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update_status",
          organization_id: org.id,
          status: nextStatus,
        }),
      });
      if (!res.ok) {
        const payload = await res.json().catch(() => ({}));
        setFeedback({ type: "err", text: payload.error || "Status update failed" });
        return;
      }
      setOrgs((prev) => prev.map((o) => (o.id === org.id ? { ...o, status: nextStatus } : o)));
      router.refresh();
    } finally {
      setBusyOrgId(null);
    }
  };

  const copyCreds = () => {
    if (!provisionedCreds) return;
    navigator.clipboard.writeText(
      `Organization: ${provisionedCreds.org}\nLogin URL: ${window.location.origin}/auth/sign-in\nEmail: ${provisionedCreds.email}\nPassword: ${provisionedCreds.password}`
    );
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      {/* Top Action Bar */}
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
        }}
      >
        <div>
          <h1 style={{ fontSize: 20, fontWeight: 700, letterSpacing: "-0.02em", color: "var(--text-primary)" }}>
            Platform Control
          </h1>
          <p style={{ fontSize: 12.5, color: "var(--text-secondary)", marginTop: 2 }}>
            Provision client tenants, issue login credentials, and monitor fleet telemetry.
          </p>
        </div>

        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
          <button
            type="button"
            onClick={() => setShowCreate((v) => !v)}
            className="btn btn-primary btn-sm"
            style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
          >
            <Plus style={{ width: 14, height: 14 }} />
            {showCreate ? "Close Form" : "Provision Client"}
          </button>
          <Link href="/admin/organizations" className="btn btn-secondary btn-sm">
            All Tenants
          </Link>
        </div>
      </div>

      {/* Feedback & Provisioned Credentials */}
      {feedback && (
        <div
          className="card"
          style={{
            padding: "10px 14px",
            display: "flex",
            alignItems: "center",
            gap: 8,
            fontSize: 12.5,
            borderColor: feedback.type === "ok" ? "rgba(16,185,129,0.35)" : "rgba(239,68,68,0.35)",
            color: feedback.type === "ok" ? "var(--status-online)" : "var(--status-error)",
          }}
        >
          {feedback.type === "ok" ? <CheckCircle2 size={14} /> : <AlertCircle size={14} />}
          <span>{feedback.text}</span>
        </div>
      )}

      {provisionedCreds && (
        <div
          className="card"
          style={{
            padding: 16,
            borderColor: "var(--border-strong)",
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
          }}
        >
          <div style={{ fontSize: 12.5 }}>
            <div style={{ fontWeight: 600, color: "var(--status-online)", marginBottom: 4 }}>
              Client Login Ready — {provisionedCreds.org}
            </div>
            <div style={{ fontFamily: "'JetBrains Mono', monospace", color: "var(--text-secondary)" }}>
              Email: <strong style={{ color: "var(--text-primary)" }}>{provisionedCreds.email}</strong> &middot; Password:{" "}
              <strong style={{ color: "var(--text-primary)" }}>{provisionedCreds.password}</strong>
            </div>
          </div>
          <button type="button" onClick={copyCreds} className="btn btn-secondary btn-sm">
            {copied ? <Check size={13} /> : <Copy size={13} />}
            {copied ? "Copied" : "Copy Credentials"}
          </button>
        </div>
      )}

      {/* Quick Provision Client Form */}
      {showCreate && (
        <form
          onSubmit={handleCreateTenant}
          className="card"
          style={{ padding: 18, display: "flex", flexDirection: "column", gap: 14 }}
        >
          <div style={{ fontSize: 13.5, fontWeight: 600, color: "var(--text-primary)" }}>
            Provision New Client Organization &amp; Login
          </div>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))",
              gap: 12,
            }}
          >
            <div>
              <label className="label">Organization Name</label>
              <input
                required
                className="input"
                placeholder="Acme Security"
                value={name}
                onChange={(e) => handleNameChange(e.target.value)}
              />
            </div>
            <div>
              <label className="label">Slug</label>
              <input
                required
                className="input"
                placeholder="acme-security"
                value={slug}
                onChange={(e) => setSlug(e.target.value)}
              />
            </div>
            <div>
              <label className="label">Plan</label>
              <select className="input" value={planSlug} onChange={(e) => setPlanSlug(e.target.value)}>
                <option value="starter">Starter</option>
                <option value="pro">Pro</option>
                <option value="enterprise">Enterprise</option>
              </select>
            </div>
            <div>
              <label className="label">Device Limit</label>
              <input
                type="number"
                min={1}
                className="input"
                value={deviceLimit}
                onChange={(e) => setDeviceLimit(e.target.value)}
              />
            </div>
            <div>
              <label className="label">Client Login Email (optional)</label>
              <input
                type="email"
                name="client_owner_email"
                autoComplete="off"
                className="input"
                placeholder="client@company.com"
                value={ownerEmail}
                onChange={(e) => setOwnerEmail(e.target.value)}
              />
            </div>
            <div>
              <label className="label">Client Password (min 8 chars)</label>
              <input
                type="password"
                name="client_owner_password"
                autoComplete="new-password"
                minLength={8}
                className="input"
                placeholder="••••••••"
                value={ownerPassword}
                onChange={(e) => setOwnerPassword(e.target.value)}
              />
            </div>
          </div>
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <button type="button" onClick={() => setShowCreate(false)} className="btn btn-ghost btn-sm">
              Cancel
            </button>
            <button type="submit" disabled={submitting} className="btn btn-primary btn-sm">
              {submitting ? "Provisioning..." : "Create Tenant & Login"}
            </button>
          </div>
        </form>
      )}

      {/* Telemetry Strip */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))", gap: 12 }}>
        <div className="card" style={{ padding: 16 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span className="label">Tenants</span>
            <Building2 size={14} style={{ color: "var(--status-online)" }} />
          </div>
          <div style={{ fontSize: 24, fontWeight: 700, marginTop: 6 }}>{stats.totalOrgs}</div>
          <div style={{ fontSize: 11.5, color: "var(--text-tertiary)" }}>{stats.activeOrgs} active</div>
        </div>

        <div className="card" style={{ padding: 16 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span className="label">Endpoints</span>
            <Monitor size={14} style={{ color: "var(--status-online)" }} />
          </div>
          <div style={{ fontSize: 24, fontWeight: 700, marginTop: 6 }}>
            <span style={{ color: "var(--status-online)" }}>{stats.onlineDevices}</span>
            <span style={{ fontSize: 14, color: "var(--text-tertiary)", fontWeight: 500 }}>
              {" "}
              / {stats.enrolledDevices}
            </span>
          </div>
          <div style={{ fontSize: 11.5, color: "var(--text-tertiary)" }}>Online now / enrolled</div>
        </div>

        <div className="card" style={{ padding: 16 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span className="label">Jobs (24h)</span>
            <Activity size={14} style={{ color: "var(--status-online)" }} />
          </div>
          <div style={{ fontSize: 24, fontWeight: 700, marginTop: 6 }}>{stats.jobs24h}</div>
          <div style={{ fontSize: 11.5, color: stats.failedJobs24h > 0 ? "var(--status-error)" : "var(--text-tertiary)" }}>
            {stats.failedJobs24h} failed
          </div>
        </div>

        <div className="card" style={{ padding: 16 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span className="label">Subscriptions</span>
            <CreditCard size={14} style={{ color: "var(--status-online)" }} />
          </div>
          <div style={{ fontSize: 24, fontWeight: 700, marginTop: 6 }}>{stats.activeSubs}</div>
          <div style={{ fontSize: 11.5, color: "var(--text-tertiary)" }}>Active plans</div>
        </div>
      </div>

      {/* Tenants Table */}
      <div className="card" style={{ overflow: "hidden" }}>
        <div
          style={{
            padding: "12px 16px",
            borderBottom: "1px solid var(--border-subtle)",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
          }}
        >
          <span style={{ fontSize: 13.5, fontWeight: 600 }}>Tenant Organizations</span>
          <Link
            href="/admin/organizations"
            style={{ fontSize: 12, color: "var(--status-online)", display: "inline-flex", alignItems: "center", gap: 4 }}
          >
            Full Manager <ArrowUpRight size={13} />
          </Link>
        </div>
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5 }}>
            <thead>
              <tr style={{ borderBottom: "1px solid var(--border-subtle)", color: "var(--text-tertiary)", textAlign: "left" }}>
                <th style={{ padding: "10px 16px" }}>Organization</th>
                <th style={{ padding: "10px 16px" }}>Status</th>
                <th style={{ padding: "10px 16px" }}>Plan / Quota</th>
                <th style={{ padding: "10px 16px" }}>Endpoints</th>
                <th style={{ padding: "10px 16px", textAlign: "right" }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {orgs.map((org) => (
                <tr key={org.id} style={{ borderBottom: "1px solid var(--border-subtle)" }}>
                  <td style={{ padding: "10px 16px" }}>
                    <div style={{ fontWeight: 600, color: "var(--text-primary)" }}>{org.name}</div>
                    <div style={{ fontSize: 11, color: "var(--text-tertiary)", fontFamily: "monospace" }}>
                      {org.slug}
                    </div>
                  </td>
                  <td style={{ padding: "10px 16px" }}>
                    <span className={`badge ${org.status === "suspended" ? "badge-error" : "badge-online"}`}>
                      {org.status === "suspended" ? "Suspended" : "Active"}
                    </span>
                  </td>
                  <td style={{ padding: "10px 16px", color: "var(--text-secondary)" }}>
                    {org.planName} &middot; {org.deviceLimit.toLocaleString()} max
                  </td>
                  <td style={{ padding: "10px 16px", fontFamily: "monospace" }}>
                    <span style={{ color: org.onlineCount > 0 ? "var(--status-online)" : "var(--text-tertiary)" }}>
                      {org.onlineCount} online
                    </span>{" "}
                    <span style={{ color: "var(--text-tertiary)" }}>/ {org.enrolledCount}</span>
                  </td>
                  <td style={{ padding: "10px 16px", textAlign: "right" }}>
                    <button
                      type="button"
                      disabled={busyOrgId === org.id}
                      onClick={() => toggleOrgStatus(org)}
                      className="btn btn-ghost btn-sm"
                      style={{
                        color: org.status === "suspended" ? "var(--status-online)" : "var(--status-warning)",
                      }}
                    >
                      {org.status === "suspended" ? (
                        <>
                          <PlayCircle size={13} /> Activate
                        </>
                      ) : (
                        <>
                          <PauseCircle size={13} /> Suspend
                        </>
                      )}
                    </button>
                  </td>
                </tr>
              ))}
              {orgs.length === 0 && (
                <tr>
                  <td colSpan={5} style={{ padding: 24, textAlign: "center", color: "var(--text-tertiary)" }}>
                    No organizations yet. Click &ldquo;Provision Client&rdquo; above to create one.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Bottom Split: Live Endpoints + Audit Feed */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(340px, 1fr))", gap: 16 }}>
        <div className="card" style={{ overflow: "hidden" }}>
          <div style={{ padding: "12px 16px", borderBottom: "1px solid var(--border-subtle)", fontSize: 13.5, fontWeight: 600 }}>
            Recent Fleet Endpoints
          </div>
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
              <thead>
                <tr style={{ borderBottom: "1px solid var(--border-subtle)", color: "var(--text-tertiary)", textAlign: "left" }}>
                  <th style={{ padding: "8px 14px" }}>Host</th>
                  <th style={{ padding: "8px 14px" }}>Tenant</th>
                  <th style={{ padding: "8px 14px" }}>State</th>
                </tr>
              </thead>
              <tbody>
                {endpoints.map((ep) => (
                  <tr key={ep.id} style={{ borderBottom: "1px solid var(--border-subtle)" }}>
                    <td style={{ padding: "8px 14px" }}>
                      <div style={{ fontWeight: 600, fontFamily: "monospace" }}>{ep.hostname}</div>
                      <div style={{ fontSize: 11, color: "var(--text-tertiary)" }}>
                        {ep.operatingSystem} &middot; v{ep.agentVersion}
                      </div>
                    </td>
                    <td style={{ padding: "8px 14px", color: "var(--text-secondary)" }}>{ep.orgName}</td>
                    <td style={{ padding: "8px 14px" }}>
                      <span className={`badge ${ep.isOnline ? "badge-online" : "badge-default"}`}>
                        {ep.isOnline ? "Online" : "Offline"}
                      </span>
                    </td>
                  </tr>
                ))}
                {endpoints.length === 0 && (
                  <tr>
                    <td colSpan={3} style={{ padding: 20, textAlign: "center", color: "var(--text-tertiary)" }}>
                      No enrolled endpoints yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="card" style={{ overflow: "hidden" }}>
          <div style={{ padding: "12px 16px", borderBottom: "1px solid var(--border-subtle)", fontSize: 13.5, fontWeight: 600 }}>
            Audit Stream
          </div>
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
              <thead>
                <tr style={{ borderBottom: "1px solid var(--border-subtle)", color: "var(--text-tertiary)", textAlign: "left" }}>
                  <th style={{ padding: "8px 14px" }}>Event</th>
                  <th style={{ padding: "8px 14px" }}>Tenant</th>
                  <th style={{ padding: "8px 14px" }}>Actor</th>
                </tr>
              </thead>
              <tbody>
                {auditEvents.map((ev) => (
                  <tr key={ev.id} style={{ borderBottom: "1px solid var(--border-subtle)" }}>
                    <td style={{ padding: "8px 14px", fontFamily: "monospace", color: "var(--status-online)" }}>
                      {ev.action}
                    </td>
                    <td style={{ padding: "8px 14px", color: "var(--text-secondary)" }}>{ev.orgName}</td>
                    <td style={{ padding: "8px 14px", color: "var(--text-tertiary)" }}>{ev.actorType}</td>
                  </tr>
                ))}
                {auditEvents.length === 0 && (
                  <tr>
                    <td colSpan={3} style={{ padding: 20, textAlign: "center", color: "var(--text-tertiary)" }}>
                      No audit events recorded.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
