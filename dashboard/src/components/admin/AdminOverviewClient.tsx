"use client";

import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Activity,
  AlertCircle,
  ArrowUpRight,
  Building2,
  Check,
  CheckCircle2,
  Copy,
  CreditCard,
  Gauge,
  Monitor,
  PauseCircle,
  PlayCircle,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  X,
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
  jobs24h: number;
  failedJobs24h: number;
}

export interface AdminEndpointSummary {
  id: string;
  hostname: string;
  orgId: string;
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

interface Stats {
  totalOrgs: number;
  activeOrgs: number;
  suspendedOrgs: number;
  onlineDevices: number;
  enrolledDevices: number;
  jobs24h: number;
  failedJobs24h: number;
  activeSubs: number;
  generatedAt: string;
}

interface Props {
  orgs: AdminOrgSummary[];
  endpoints: AdminEndpointSummary[];
  auditEvents: AdminAuditSummary[];
  stats: Stats;
}

type StatusFilter = "all" | "active" | "suspended";
type SortBy = "recent" | "name" | "usage";
type EndpointFilter = "all" | "online" | "offline";

const cardStyle = { padding: 16 } as const;

function relativeTime(value: string | null): string {
  if (!value) return "never";
  const diffMs = Date.now() - new Date(value).getTime();
  if (Number.isNaN(diffMs)) return "never";
  const seconds = Math.round(diffMs / 1000);
  if (seconds < 45) return "just now";
  if (seconds < 3600) return `${Math.round(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.round(seconds / 3600)}h ago`;
  return `${Math.round(seconds / 86400)}d ago`;
}

function clockTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "—"
    : date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function quotaPct(enrolled: number, limit: number): number {
  if (!Number.isFinite(limit) || limit <= 0) return 0;
  return Math.min(100, Math.round((enrolled / limit) * 100));
}

function quotaColor(pct: number): string {
  if (pct >= 90) return "var(--status-error)";
  if (pct >= 75) return "var(--status-warning)";
  return "var(--status-online)";
}

function StatCard({
  label,
  value,
  suffix,
  sub,
  icon,
  barPct,
}: {
  label: string;
  value: number | string;
  suffix?: string;
  sub: string;
  icon: ReactNode;
  barPct?: number;
}) {
  return (
    <div className="card" style={cardStyle}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <span
          style={{
            fontSize: 10.5,
            fontWeight: 600,
            letterSpacing: "0.08em",
            textTransform: "uppercase",
            color: "var(--text-tertiary)",
          }}
        >
          {label}
        </span>
        <span
          style={{
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            width: 26,
            height: 26,
            borderRadius: 8,
            background: "rgba(16, 185, 129, 0.10)",
            color: "var(--status-online)",
          }}
        >
          {icon}
        </span>
      </div>

      <div style={{ display: "flex", alignItems: "baseline", gap: 5, marginTop: 8 }}>
        <span style={{ fontSize: 26, fontWeight: 700, letterSpacing: "-0.02em" }}>{value}</span>
        {suffix && <span style={{ fontSize: 13, color: "var(--text-tertiary)", fontWeight: 500 }}>{suffix}</span>}
      </div>

      {typeof barPct === "number" && (
        <div style={{ marginTop: 10, height: 3, borderRadius: 999, background: "rgba(255,255,255,0.07)" }}>
          <div
            style={{
              height: "100%",
              width: `${Math.max(0, Math.min(100, barPct))}%`,
              borderRadius: 999,
              background: quotaColor(barPct),
              transition: "width 240ms ease",
            }}
          />
        </div>
      )}

      <div style={{ fontSize: 11.5, color: "var(--text-tertiary)", marginTop: 8 }}>{sub}</div>
    </div>
  );
}

function Panel({
  title,
  meta,
  actions,
  children,
}: {
  title: string;
  meta?: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="card" style={{ overflow: "hidden", display: "flex", flexDirection: "column" }}>
      <div
        style={{
          padding: "12px 16px",
          borderBottom: "1px solid var(--border-subtle)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          flexWrap: "wrap",
        }}
      >
        <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
          <h2 style={{ fontSize: 13.5, fontWeight: 600, letterSpacing: "-0.01em" }}>{title}</h2>
          {meta && <span style={{ fontSize: 11.5, color: "var(--text-tertiary)" }}>{meta}</span>}
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div
      role="dialog"
      aria-modal="true"
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(0, 0, 0, 0.72)",
        backdropFilter: "blur(6px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        zIndex: 100,
        padding: 20,
      }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="card" style={{ width: "100%", maxWidth: 560, padding: 22 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 16 }}>
          <h3 style={{ fontSize: 15.5, fontWeight: 700 }}>{title}</h3>
          <button type="button" onClick={onClose} className="btn btn-ghost btn-sm" aria-label="Close">
            <X size={15} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

function EmptyState({ colSpan, text }: { colSpan: number; text: string }) {
  return (
    <tr>
      <td colSpan={colSpan} style={{ padding: 26, textAlign: "center", color: "var(--text-tertiary)", fontSize: 12.5 }}>
        {text}
      </td>
    </tr>
  );
}

function generatePassword(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%";
  const bytes = new Uint32Array(18);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (n) => alphabet[n % alphabet.length]).join("");
}

export function AdminOverviewClient({ orgs: initialOrgs, endpoints, auditEvents, stats }: Props) {
  const router = useRouter();
  const [orgs, setOrgs] = useState(initialOrgs);

  const [tenantQuery, setTenantQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [sortBy, setSortBy] = useState<SortBy>("recent");

  const [endpointQuery, setEndpointQuery] = useState("");
  const [endpointFilter, setEndpointFilter] = useState<EndpointFilter>("all");
  const [endpointOrg, setEndpointOrg] = useState("all");

  const [auditQuery, setAuditQuery] = useState("");

  const [showProvision, setShowProvision] = useState(false);
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [planSlug, setPlanSlug] = useState("pro");
  const [deviceLimit, setDeviceLimit] = useState("50");
  const [ownerEmail, setOwnerEmail] = useState("");
  const [ownerPassword, setOwnerPassword] = useState("");

  const [quotaOrg, setQuotaOrg] = useState<AdminOrgSummary | null>(null);
  const [quotaValue, setQuotaValue] = useState("50");

  const [submitting, setSubmitting] = useState(false);
  const [savingQuota, setSavingQuota] = useState(false);
  const [busyOrgId, setBusyOrgId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: "ok" | "err"; text: string } | null>(null);
  const [provisionedCreds, setProvisionedCreds] = useState<{ email: string; password: string; org: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    setOrgs(initialOrgs);
  }, [initialOrgs]);

  const filteredOrgs = useMemo(() => {
    const query = tenantQuery.trim().toLowerCase();
    const list = orgs.filter((org) => {
      const matchesQuery =
        !query || org.name.toLowerCase().includes(query) || org.slug.toLowerCase().includes(query);
      const matchesStatus =
        statusFilter === "all" || (statusFilter === "suspended" ? org.status === "suspended" : org.status !== "suspended");
      return matchesQuery && matchesStatus;
    });

    return [...list].sort((a, b) => {
      if (sortBy === "name") return a.name.localeCompare(b.name);
      if (sortBy === "usage") {
        return quotaPct(b.enrolledCount, b.deviceLimit) - quotaPct(a.enrolledCount, a.deviceLimit);
      }
      return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
    });
  }, [orgs, tenantQuery, statusFilter, sortBy]);

  const tenantOptions = useMemo(
    () => Array.from(new Set(endpoints.map((endpoint) => endpoint.orgName))).sort((a, b) => a.localeCompare(b)),
    [endpoints]
  );

  const filteredEndpoints = useMemo(() => {
    const query = endpointQuery.trim().toLowerCase();
    return endpoints
      .filter((endpoint) => {
        const matchesQuery =
          !query ||
          endpoint.hostname.toLowerCase().includes(query) ||
          endpoint.orgName.toLowerCase().includes(query);
        const matchesState =
          endpointFilter === "all" || (endpointFilter === "online" ? endpoint.isOnline : !endpoint.isOnline);
        const matchesOrg = endpointOrg === "all" || endpoint.orgName === endpointOrg;
        return matchesQuery && matchesState && matchesOrg;
      })
      .slice(0, 12);
  }, [endpoints, endpointQuery, endpointFilter, endpointOrg]);

  const filteredAudit = useMemo(() => {
    const query = auditQuery.trim().toLowerCase();
    if (!query) return auditEvents;
    return auditEvents.filter(
      (event) =>
        event.action.toLowerCase().includes(query) ||
        event.orgName.toLowerCase().includes(query) ||
        event.actorType.toLowerCase().includes(query)
    );
  }, [auditEvents, auditQuery]);

  const onlinePct = stats.enrolledDevices > 0 ? Math.round((stats.onlineDevices / stats.enrolledDevices) * 100) : 0;
  const successPct =
    stats.jobs24h > 0 ? Math.round(((stats.jobs24h - stats.failedJobs24h) / stats.jobs24h) * 100) : 100;
  const quotaTotal = orgs.reduce((sum, org) => sum + org.deviceLimit, 0);
  const quotaUsed = orgs.reduce((sum, org) => sum + org.enrolledCount, 0);
  const fleetPct = quotaPct(quotaUsed, quotaTotal);

  const handleNameChange = (value: string) => {
    setName(value);
    setSlug(
      value
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/(^-|-$)/g, "")
    );
  };

  const refresh = () => {
    setRefreshing(true);
    router.refresh();
    window.setTimeout(() => setRefreshing(false), 700);
  };

  const handleCreateTenant = async (event: FormEvent) => {
    event.preventDefault();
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
            jobs24h: 0,
            failedJobs24h: 0,
          },
          ...prev,
        ]);
      }
      if (payload.client_user) {
        setProvisionedCreds({ email: payload.client_user.email, password: ownerPassword, org: name });
      }
      setFeedback({ type: "ok", text: `Provisioned "${name}" successfully.` });
      setName("");
      setSlug("");
      setOwnerEmail("");
      setOwnerPassword("");
      setShowProvision(false);
      router.refresh();
    } catch (error) {
      setFeedback({ type: "err", text: error instanceof Error ? error.message : "Network error" });
    } finally {
      setSubmitting(false);
    }
  };

  const toggleOrgStatus = async (org: AdminOrgSummary) => {
    const nextStatus = org.status === "suspended" ? "active" : "suspended";
    const confirmed = window.confirm(
      nextStatus === "suspended"
        ? `Suspend "${org.name}"? Every endpoint under this tenant is blocked from enrolling or running jobs immediately.`
        : `Re-activate "${org.name}" and restore its endpoints?`
    );
    if (!confirmed) return;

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
          reason: nextStatus === "suspended" ? "Suspended from Root Console" : null,
        }),
      });
      if (!res.ok) {
        const payload = await res.json().catch(() => ({}));
        setFeedback({ type: "err", text: payload.error || "Status update failed." });
        return;
      }
      setOrgs((prev) => prev.map((o) => (o.id === org.id ? { ...o, status: nextStatus } : o)));
      setFeedback({
        type: "ok",
        text: `${org.name} is now ${nextStatus === "suspended" ? "suspended" : "active"}.`,
      });
      router.refresh();
    } catch (error) {
      setFeedback({ type: "err", text: error instanceof Error ? error.message : "Network error" });
    } finally {
      setBusyOrgId(null);
    }
  };

  const saveQuota = async () => {
    if (!quotaOrg) return;
    const limit = Number(quotaValue);
    if (!Number.isInteger(limit) || limit < 1) {
      setFeedback({ type: "err", text: "Device limit must be a positive whole number." });
      return;
    }
    setSavingQuota(true);
    try {
      const res = await fetch("/api/admin/organizations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update_limit",
          organization_id: quotaOrg.id,
          device_limit: limit,
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFeedback({ type: "err", text: payload.error || "Could not update the device quota." });
        return;
      }
      setOrgs((prev) => prev.map((o) => (o.id === quotaOrg.id ? { ...o, deviceLimit: limit } : o)));
      setFeedback({ type: "ok", text: `${quotaOrg.name} quota set to ${limit.toLocaleString()} devices.` });
      setQuotaOrg(null);
      router.refresh();
    } catch (error) {
      setFeedback({ type: "err", text: error instanceof Error ? error.message : "Network error" });
    } finally {
      setSavingQuota(false);
    }
  };

  const copyCreds = () => {
    if (!provisionedCreds) return;
    navigator.clipboard.writeText(
      `Organization: ${provisionedCreds.org}\nLogin URL: ${window.location.origin}/auth/sign-in\nEmail: ${provisionedCreds.email}\nPassword: ${provisionedCreds.password}`
    );
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      <header
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "flex-end",
          justifyContent: "space-between",
          gap: 14,
        }}
      >
        <div>
          <h1 style={{ fontSize: 21, fontWeight: 700, letterSpacing: "-0.025em" }}>Platform Control</h1>
          <p style={{ fontSize: 12.5, color: "var(--text-secondary)", marginTop: 3 }}>
            Provision client tenants, manage quotas, and watch fleet health across every organization.
          </p>
        </div>

        <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              fontSize: 11.5,
              color: "var(--text-tertiary)",
              border: "1px solid var(--border-subtle)",
              borderRadius: 999,
              padding: "5px 10px",
            }}
          >
            <span
              style={{
                width: 6,
                height: 6,
                borderRadius: "50%",
                background: "var(--status-online)",
                boxShadow: "0 0 8px rgba(16,185,129,0.8)",
              }}
            />
            Live · {clockTime(stats.generatedAt)}
          </span>
          <button type="button" onClick={refresh} className="btn btn-secondary btn-sm" aria-label="Refresh data">
            <RefreshCw size={13} style={refreshing ? { animation: "spin 900ms linear infinite" } : undefined} />
            Refresh
          </button>
          <button type="button" onClick={() => setShowProvision(true)} className="btn btn-primary btn-sm">
            <Plus size={14} /> Provision Client
          </button>
        </div>
      </header>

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
              Client login ready — {provisionedCreds.org}
            </div>
            <div style={{ fontFamily: "'JetBrains Mono', monospace", color: "var(--text-secondary)" }}>
              {provisionedCreds.email} · <strong style={{ color: "var(--text-primary)" }}>{provisionedCreds.password}</strong>
            </div>
          </div>
          <button type="button" onClick={copyCreds} className="btn btn-secondary btn-sm">
            {copied ? <Check size={13} /> : <Copy size={13} />}
            {copied ? "Copied" : "Copy Credentials"}
          </button>
        </div>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(205px, 1fr))", gap: 12 }}>
        <StatCard
          label="Tenants"
          value={stats.totalOrgs}
          sub={`${stats.activeOrgs} active · ${stats.suspendedOrgs} suspended`}
          icon={<Building2 size={14} />}
        />
        <StatCard
          label="Endpoints"
          value={stats.onlineDevices}
          suffix={`/ ${stats.enrolledDevices}`}
          sub={`${onlinePct}% of enrolled fleet online now`}
          icon={<Monitor size={14} />}
          barPct={onlinePct}
        />
        <StatCard
          label="Jobs (24h)"
          value={stats.jobs24h}
          sub={stats.failedJobs24h > 0 ? `${stats.failedJobs24h} failed` : "no failures"}
          icon={<Activity size={14} />}
          barPct={successPct}
        />
        <StatCard
          label="Plans"
          value={stats.activeSubs}
          sub={`${quotaUsed.toLocaleString()} / ${quotaTotal.toLocaleString()} licensed seats used`}
          icon={<CreditCard size={14} />}
          barPct={fleetPct}
        />
      </div>

      <Panel
        title="Tenant Organizations"
        meta={`${filteredOrgs.length} of ${orgs.length}`}
        actions={
          <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
            <div style={{ position: "relative" }}>
              <Search
                size={13}
                style={{ position: "absolute", left: 9, top: 9, color: "var(--text-tertiary)" }}
              />
              <input
                className="input"
                placeholder="Search tenants"
                value={tenantQuery}
                onChange={(event) => setTenantQuery(event.target.value)}
                style={{ paddingLeft: 28, fontSize: 12, width: 170, height: 32 }}
              />
            </div>
            <select
              className="input"
              value={statusFilter}
              onChange={(event) => setStatusFilter(event.target.value as StatusFilter)}
              style={{ fontSize: 12, height: 32, width: 108 }}
              aria-label="Filter by status"
            >
              <option value="all">All status</option>
              <option value="active">Active</option>
              <option value="suspended">Suspended</option>
            </select>
            <select
              className="input"
              value={sortBy}
              onChange={(event) => setSortBy(event.target.value as SortBy)}
              style={{ fontSize: 12, height: 32, width: 126 }}
              aria-label="Sort tenants"
            >
              <option value="recent">Newest first</option>
              <option value="name">Name A–Z</option>
              <option value="usage">Quota usage</option>
            </select>
            <Link
              href="/admin/organizations"
              style={{
                fontSize: 12,
                color: "var(--status-online)",
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                whiteSpace: "nowrap",
              }}
            >
              Full manager <ArrowUpRight size={13} />
            </Link>
          </div>
        }
      >
        <div style={{ overflowX: "auto" }}>
          <table>
            <thead>
              <tr>
                <th>Organization</th>
                <th>Status</th>
                <th>Plan &amp; quota</th>
                <th>Endpoints</th>
                <th>Jobs (24h)</th>
                <th style={{ textAlign: "right" }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {filteredOrgs.map((org) => {
                const pct = quotaPct(org.enrolledCount, org.deviceLimit);
                const suspended = org.status === "suspended";
                return (
                  <tr key={org.id}>
                    <td>
                      <div style={{ fontWeight: 600 }}>{org.name}</div>
                      <div style={{ fontSize: 11, color: "var(--text-tertiary)", fontFamily: "'JetBrains Mono', monospace" }}>
                        {org.slug}
                      </div>
                    </td>
                    <td>
                      <span className={`badge ${suspended ? "badge-error" : "badge-online"}`}>
                        {suspended ? "Suspended" : "Active"}
                      </span>
                    </td>
                    <td style={{ minWidth: 160 }}>
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                        <span style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>{org.planName}</span>
                        <span style={{ fontSize: 11, fontFamily: "'JetBrains Mono', monospace", color: quotaColor(pct) }}>
                          {pct}%
                        </span>
                      </div>
                      <div style={{ marginTop: 5, height: 4, borderRadius: 999, background: "rgba(255,255,255,0.07)" }}>
                        <div
                          style={{
                            height: "100%",
                            width: `${pct}%`,
                            borderRadius: 999,
                            background: quotaColor(pct),
                          }}
                        />
                      </div>
                      <div style={{ fontSize: 10.5, color: "var(--text-tertiary)", marginTop: 4 }}>
                        {org.enrolledCount.toLocaleString()} / {org.deviceLimit.toLocaleString()} devices
                      </div>
                    </td>
                    <td style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 12.5 }}>
                      <span style={{ color: org.onlineCount > 0 ? "var(--status-online)" : "var(--text-tertiary)" }}>
                        {org.onlineCount}
                      </span>
                      <span style={{ color: "var(--text-tertiary)" }}> / {org.enrolledCount}</span>
                    </td>
                    <td style={{ fontSize: 12.5 }}>
                      <div>{org.jobs24h}</div>
                      <div
                        style={{
                          fontSize: 10.5,
                          color: org.failedJobs24h > 0 ? "var(--status-error)" : "var(--text-tertiary)",
                        }}
                      >
                        {org.failedJobs24h > 0 ? `${org.failedJobs24h} failed` : "healthy"}
                      </div>
                    </td>
                    <td style={{ textAlign: "right" }}>
                      <div style={{ display: "inline-flex", alignItems: "center", gap: 2 }}>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          title="Edit device quota"
                          onClick={() => {
                            setQuotaOrg(org);
                            setQuotaValue(String(org.deviceLimit));
                          }}
                        >
                          <Gauge size={13} /> Quota
                        </button>
                        <button
                          type="button"
                          disabled={busyOrgId === org.id}
                          onClick={() => void toggleOrgStatus(org)}
                          className="btn btn-ghost btn-sm"
                          style={{ color: suspended ? "var(--status-online)" : "var(--status-warning)" }}
                        >
                          {suspended ? <PlayCircle size={13} /> : <PauseCircle size={13} />}
                          {suspended ? "Activate" : "Suspend"}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {filteredOrgs.length === 0 && (
                <EmptyState
                  colSpan={6}
                  text={
                    orgs.length === 0
                      ? "No tenants yet. Use Provision Client to create the first organization."
                      : "No tenants match the current search and filters."
                  }
                />
              )}
            </tbody>
          </table>
        </div>
      </Panel>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(360px, 1fr))", gap: 14 }}>
        <Panel
          title="Fleet Endpoints"
          meta={`${stats.onlineDevices} online of ${stats.enrolledDevices}`}
          actions={
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <div style={{ position: "relative" }}>
                <Search
                  size={13}
                  style={{ position: "absolute", left: 9, top: 9, color: "var(--text-tertiary)" }}
                />
                <input
                  className="input"
                  placeholder="Host or tenant"
                  value={endpointQuery}
                  onChange={(event) => setEndpointQuery(event.target.value)}
                  style={{ paddingLeft: 28, fontSize: 12, width: 150, height: 32 }}
                />
              </div>
              <select
                className="input"
                value={endpointFilter}
                onChange={(event) => setEndpointFilter(event.target.value as EndpointFilter)}
                style={{ fontSize: 12, height: 32, width: 100 }}
                aria-label="Filter endpoints by state"
              >
                <option value="all">All</option>
                <option value="online">Online</option>
                <option value="offline">Offline</option>
              </select>
              <select
                className="input"
                value={endpointOrg}
                onChange={(event) => setEndpointOrg(event.target.value)}
                style={{ fontSize: 12, height: 32, width: 136 }}
                aria-label="Filter endpoints by tenant"
              >
                <option value="all">All tenants</option>
                {tenantOptions.map((tenant) => (
                  <option key={tenant} value={tenant}>
                    {tenant}
                  </option>
                ))}
              </select>
            </div>
          }
        >
          <div style={{ overflowX: "auto" }}>
            <table>
              <thead>
                <tr>
                  <th>Host</th>
                  <th>Tenant</th>
                  <th>State</th>
                  <th>Last seen</th>
                </tr>
              </thead>
              <tbody>
                {filteredEndpoints.map((endpoint) => (
                  <tr key={endpoint.id}>
                    <td>
                      <div style={{ fontWeight: 600, fontFamily: "'JetBrains Mono', monospace", fontSize: 12 }}>
                        {endpoint.hostname}
                      </div>
                      <div style={{ fontSize: 10.5, color: "var(--text-tertiary)" }}>
                        {endpoint.operatingSystem} · v{endpoint.agentVersion}
                      </div>
                    </td>
                    <td style={{ fontSize: 12, color: "var(--text-secondary)" }}>{endpoint.orgName}</td>
                    <td>
                      <span className={`badge ${endpoint.isOnline ? "badge-online" : "badge-default"}`}>
                        {endpoint.isOnline ? "Online" : "Offline"}
                      </span>
                    </td>
                    <td style={{ fontSize: 11.5, color: "var(--text-tertiary)" }}>
                      {relativeTime(endpoint.lastSeenAt)}
                    </td>
                  </tr>
                ))}
                {filteredEndpoints.length === 0 && (
                  <EmptyState colSpan={4} text="No endpoints match the current filters." />
                )}
              </tbody>
            </table>
          </div>
        </Panel>

        <Panel
          title="Audit Stream"
          meta={`${filteredAudit.length} recent events`}
          actions={
            <div style={{ position: "relative" }}>
              <Search
                size={13}
                style={{ position: "absolute", left: 9, top: 9, color: "var(--text-tertiary)" }}
              />
              <input
                className="input"
                placeholder="Action, tenant, actor"
                value={auditQuery}
                onChange={(event) => setAuditQuery(event.target.value)}
                style={{ paddingLeft: 28, fontSize: 12, width: 180, height: 32 }}
              />
            </div>
          }
        >
          <div style={{ overflowX: "auto", maxHeight: 340, overflowY: "auto" }}>
            <table>
              <thead>
                <tr>
                  <th>Event</th>
                  <th>Tenant</th>
                  <th>Actor</th>
                  <th>When</th>
                </tr>
              </thead>
              <tbody>
                {filteredAudit.map((event) => (
                  <tr key={event.id}>
                    <td style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 11.5, color: "var(--status-online)" }}>
                      {event.action}
                    </td>
                    <td style={{ fontSize: 12, color: "var(--text-secondary)" }}>{event.orgName}</td>
                    <td style={{ fontSize: 11.5, color: "var(--text-tertiary)" }}>{event.actorType}</td>
                    <td style={{ fontSize: 11.5, color: "var(--text-tertiary)", whiteSpace: "nowrap" }}>
                      {relativeTime(event.createdAt)}
                    </td>
                  </tr>
                ))}
                {filteredAudit.length === 0 && <EmptyState colSpan={4} text="No audit events match the search." />}
              </tbody>
            </table>
          </div>
        </Panel>
      </div>

      <div
        className="card"
        style={{
          padding: "12px 16px",
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          gap: 10,
          fontSize: 11.5,
          color: "var(--text-tertiary)",
        }}
      >
        <ShieldCheck size={13} style={{ color: "var(--status-online)" }} />
        <span>
          Root Console actions are recorded in the append-only audit stream. Suspending a tenant blocks enrollment and
          job execution immediately; per-endpoint credentials are unaffected.
        </span>
      </div>

      {showProvision && (
        <Modal title="Provision Client Organization" onClose={() => setShowProvision(false)}>
          <form onSubmit={handleCreateTenant} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 12 }}>
              <div>
                <label className="label">Organization name</label>
                <input
                  required
                  className="input"
                  placeholder="Acme Security"
                  value={name}
                  onChange={(event) => handleNameChange(event.target.value)}
                />
              </div>
              <div>
                <label className="label">Slug</label>
                <input
                  required
                  className="input"
                  placeholder="acme-security"
                  value={slug}
                  onChange={(event) => setSlug(event.target.value)}
                />
              </div>
              <div>
                <label className="label">Plan</label>
                <select
                  className="input"
                  value={planSlug}
                  onChange={(event) => {
                    const value = event.target.value;
                    setPlanSlug(value);
                    setDeviceLimit(value === "starter" ? "10" : value === "pro" ? "50" : value === "business" ? "250" : "10000");
                  }}
                >
                  <option value="starter">Starter</option>
                  <option value="pro">Pro</option>
                  <option value="business">Business</option>
                  <option value="enterprise">Enterprise</option>
                </select>
              </div>
              <div>
                <label className="label">Device limit</label>
                <input
                  type="number"
                  min={1}
                  className="input"
                  value={deviceLimit}
                  onChange={(event) => setDeviceLimit(event.target.value)}
                />
              </div>
            </div>

            <div
              style={{
                paddingTop: 14,
                borderTop: "1px solid var(--border-subtle)",
                fontSize: 11.5,
                color: "var(--text-tertiary)",
              }}
            >
              Optional client login — the owner account is created with the password below.
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 12 }}>
              <div>
                <label className="label">Client login email</label>
                <input
                  type="email"
                  name="client_owner_email"
                  autoComplete="off"
                  className="input"
                  placeholder="client@company.com"
                  value={ownerEmail}
                  onChange={(event) => setOwnerEmail(event.target.value)}
                />
              </div>
              <div>
                <label className="label">Client password</label>
                <div style={{ display: "flex", gap: 6 }}>
                  <input
                    type="password"
                    name="client_owner_password"
                    autoComplete="new-password"
                    minLength={8}
                    className="input"
                    placeholder="min 8 characters"
                    value={ownerPassword}
                    onChange={(event) => setOwnerPassword(event.target.value)}
                  />
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => setOwnerPassword(generatePassword())}
                    title="Generate a strong password"
                  >
                    Generate
                  </button>
                </div>
              </div>
            </div>

            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 4 }}>
              <button type="button" onClick={() => setShowProvision(false)} className="btn btn-ghost btn-sm">
                Cancel
              </button>
              <button type="submit" disabled={submitting} className="btn btn-primary btn-sm">
                {submitting ? "Provisioning..." : "Create Tenant & Login"}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {quotaOrg && (
        <Modal title={`Device quota — ${quotaOrg.name}`} onClose={() => setQuotaOrg(null)}>
          <p style={{ fontSize: 12.5, color: "var(--text-secondary)", marginBottom: 14 }}>
            Maximum billable devices allowed to enroll concurrently. Currently using{" "}
            <strong style={{ color: "var(--text-primary)" }}>{quotaOrg.enrolledCount.toLocaleString()}</strong> of{" "}
            {quotaOrg.deviceLimit.toLocaleString()}.
          </p>
          <label className="label">Device limit</label>
          <input
            type="number"
            min={1}
            className="input"
            value={quotaValue}
            onChange={(event) => setQuotaValue(event.target.value)}
          />
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 16 }}>
            <button type="button" onClick={() => setQuotaOrg(null)} className="btn btn-secondary btn-sm">
              Cancel
            </button>
            <button type="button" onClick={() => void saveQuota()} disabled={savingQuota} className="btn btn-primary btn-sm">
              {savingQuota ? "Saving..." : "Save quota"}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
