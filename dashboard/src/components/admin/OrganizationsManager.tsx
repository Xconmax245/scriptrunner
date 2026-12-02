"use client";

import React, { useState } from "react";
import {
  Plus,
  Edit,
  X,
  Search,
} from "lucide-react";

export interface OrgItem {
  id: string;
  name: string;
  slug: string;
  status: "active" | "suspended";
  created_at: string;
  suspended_at?: string | null;
  suspension_reason?: string | null;
  subscriptions?: {
    id: string;
    device_limit: number;
    status: string;
    subscription_plans?: {
      name: string;
      slug: string;
      max_devices: number;
    } | null;
  } | null;
  device_count?: number;
}

interface Props {
  initialOrgs: OrgItem[];
}

export function OrganizationsManager({ initialOrgs }: Props) {
  const [orgs, setOrgs] = useState<OrgItem[]>(initialOrgs);
  const [search, setSearch] = useState("");
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newSlug, setNewSlug] = useState("");
  const [newPlan, setNewPlan] = useState("pro");
  const [newLimit, setNewLimit] = useState(50);
  const [ownerEmail, setOwnerEmail] = useState("");
  const [ownerPassword, setOwnerPassword] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  // Edit limit modal
  const [editingOrg, setEditingOrg] = useState<OrgItem | null>(null);
  const [editLimitVal, setEditLimitVal] = useState<number>(50);

  const filtered = orgs.filter(
    (o) =>
      o.name.toLowerCase().includes(search.toLowerCase()) ||
      o.slug.toLowerCase().includes(search.toLowerCase())
  );

  const handleCreateOrg = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmitting(true);
    setStatusMessage(null);

    try {
      const res = await fetch("/api/admin/organizations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create",
          name: newName.trim(),
          slug: newSlug.trim().toLowerCase(),
          plan_slug: newPlan,
          device_limit: newLimit,
          owner_email: ownerEmail.trim() || undefined,
          owner_password: ownerPassword || undefined,
        }),
      });

      const data = await res.json();
      if (!res.ok || data.error) {
        setStatusMessage(data.error || "Failed to create organization");
      } else {
        setOrgs((prev) => [
          {
            id: data.organization.id,
            name: data.organization.name,
            slug: data.organization.slug,
            status: "active",
            created_at: new Date().toISOString(),
            subscriptions: {
              id: "sub-new",
              device_limit: newLimit,
              status: "active",
              subscription_plans: {
                name: newPlan.toUpperCase(),
                slug: newPlan,
                max_devices: newLimit,
              },
            },
          },
          ...prev,
        ]);
        setIsModalOpen(false);
        setNewName("");
        setNewSlug("");
      }
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : "Network error");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleToggleStatus = async (org: OrgItem) => {
    const nextStatus = org.status === "suspended" ? "active" : "suspended";
    const promptMsg =
      nextStatus === "suspended"
        ? "Suspend this organization? All devices will immediately be blocked from enrolling or running jobs."
        : "Re-activate this organization?";

    if (!confirm(promptMsg)) return;

    try {
      const res = await fetch("/api/admin/organizations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update_status",
          organization_id: org.id,
          status: nextStatus,
          reason: nextStatus === "suspended" ? "Administrative suspension" : null,
        }),
      });

      if (res.ok) {
        setOrgs((prev) =>
          prev.map((o) => (o.id === org.id ? { ...o, status: nextStatus } : o))
        );
      }
    } catch {}
  };

  const handleSaveLimit = async () => {
    if (!editingOrg) return;
    try {
      const res = await fetch("/api/admin/organizations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update_limit",
          organization_id: editingOrg.id,
          device_limit: editLimitVal,
        }),
      });

      if (res.ok) {
        setOrgs((prev) =>
          prev.map((o) =>
            o.id === editingOrg.id
              ? {
                  ...o,
                  subscriptions: o.subscriptions
                    ? { ...o.subscriptions, device_limit: editLimitVal }
                    : null,
                }
              : o
          )
        );
        setEditingOrg(null);
      }
    } catch {}
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      {/* Top Bar */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 14 }}>
        <div>
          <h2 style={{ fontSize: 20, fontWeight: 700, margin: 0 }}>Organizations</h2>
          <p style={{ fontSize: 13, color: "var(--text-tertiary)", marginTop: 2 }}>
            Manage commercial accounts, device quotas, and account status.
          </p>
        </div>

        <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
          <div style={{ position: "relative" }}>
            <Search style={{ width: 14, height: 14, position: "absolute", left: 10, top: 10, color: "var(--text-tertiary)" }} />
            <input
              type="text"
              placeholder="Search organizations..."
              className="input"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              style={{ paddingLeft: 32, fontSize: 13, width: 220 }}
            />
          </div>

          <button
            type="button"
            onClick={() => setIsModalOpen(true)}
            className="btn btn-primary"
            style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13 }}
          >
            <Plus style={{ width: 14, height: 14 }} /> New Organization
          </button>
        </div>
      </div>

      {/* Table */}
      <div className="card" style={{ overflow: "hidden" }}>
        <div style={{ overflowX: "auto" }}>
          <table>
            <thead>
              <tr>
                <th>Organization Name</th>
                <th>Slug</th>
                <th>Status</th>
                <th>Plan</th>
                <th>Device Limit</th>
                <th>Created</th>
                <th style={{ textAlign: "right" }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={7} style={{ textAlign: "center", padding: 30, color: "var(--text-tertiary)" }}>
                    No organizations match your query.
                  </td>
                </tr>
              ) : (
                filtered.map((o) => {
                  const sub = Array.isArray(o.subscriptions) ? o.subscriptions[0] : o.subscriptions;
                  const planName = sub?.subscription_plans?.name || "Enterprise";
                  const limit = sub?.device_limit ?? 10000;
                  const isSuspended = o.status === "suspended";

                  return (
                    <tr key={o.id}>
                      <td>
                        <div style={{ fontWeight: 600 }}>{o.name}</div>
                        <div style={{ fontSize: 11, color: "var(--text-tertiary)", fontFamily: "monospace" }}>
                          {o.id}
                        </div>
                      </td>
                      <td>
                        <code style={{ fontSize: 12, background: "rgba(255,255,255,0.06)", padding: "2px 6px", borderRadius: 4 }}>
                          {o.slug}
                        </code>
                      </td>
                      <td>
                        {isSuspended ? (
                          <span className="badge badge-danger">Suspended</span>
                        ) : (
                          <span className="badge badge-success">Active</span>
                        )}
                      </td>
                      <td style={{ fontSize: 13 }}>{planName}</td>
                      <td>
                        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                          <strong>{limit.toLocaleString()}</strong>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingOrg(o);
                              setEditLimitVal(limit);
                            }}
                            className="btn btn-ghost btn-sm"
                            style={{ padding: "2px 6px" }}
                            title="Edit Device Limit"
                          >
                            <Edit style={{ width: 12, height: 12 }} />
                          </button>
                        </div>
                      </td>
                      <td style={{ fontSize: 12, color: "var(--text-tertiary)" }}>
                        {new Date(o.created_at).toLocaleDateString()}
                      </td>
                      <td style={{ textAlign: "right" }}>
                        <div style={{ display: "inline-flex", gap: 6 }}>
                          <button
                            type="button"
                            onClick={() => handleToggleStatus(o)}
                            className={`btn btn-sm ${isSuspended ? "btn-secondary" : "btn-danger"}`}
                          >
                            {isSuspended ? "Re-Activate" : "Suspend"}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* New Organization Modal */}
      {isModalOpen && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0, 0, 0, 0.75)",
            backdropFilter: "blur(4px)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 100,
            padding: 20,
          }}
        >
          <div className="card" style={{ maxWidth: 480, width: "100%", padding: 24 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16 }}>
              <h3 style={{ fontSize: 17, fontWeight: 700, margin: 0 }}>Create Customer Organization</h3>
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                className="btn btn-ghost btn-sm"
              >
                <X style={{ width: 16, height: 16 }} />
              </button>
            </div>

            <form onSubmit={handleCreateOrg} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              <div>
                <label style={{ fontSize: 12, fontWeight: 600, display: "block", marginBottom: 4 }}>
                  Company / Organization Name
                </label>
                <input
                  type="text"
                  className="input"
                  placeholder="e.g. Acme Corporation"
                  value={newName}
                  onChange={(e) => {
                    setNewName(e.target.value);
                    if (!newSlug) {
                      setNewSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "-"));
                    }
                  }}
                  required
                  style={{ width: "100%" }}
                />
              </div>

              <div>
                <label style={{ fontSize: 12, fontWeight: 600, display: "block", marginBottom: 4 }}>
                  URL Slug (lowercase, alphanumeric, hyphens)
                </label>
                <input
                  type="text"
                  className="input"
                  placeholder="e.g. acme-corp"
                  value={newSlug}
                  onChange={(e) => setNewSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "-"))}
                  required
                  style={{ width: "100%" }}
                />
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
                <div>
                  <label style={{ fontSize: 12, fontWeight: 600, display: "block", marginBottom: 4 }}>
                    Subscription Plan
                  </label>
                  <select
                    className="input"
                    value={newPlan}
                    onChange={(e) => {
                      setNewPlan(e.target.value);
                      if (e.target.value === "starter") setNewLimit(10);
                      else if (e.target.value === "pro") setNewLimit(50);
                      else if (e.target.value === "business") setNewLimit(250);
                      else setNewLimit(10000);
                    }}
                    style={{ width: "100%" }}
                  >
                    <option value="starter">Starter (10 devices)</option>
                    <option value="pro">Professional (50 devices)</option>
                    <option value="business">Business (250 devices)</option>
                    <option value="enterprise">Enterprise (Unlimited)</option>
                  </select>
                </div>

                <div>
                  <label style={{ fontSize: 12, fontWeight: 600, display: "block", marginBottom: 4 }}>
                    Max Device Limit
                  </label>
                  <input
                    type="number"
                    min={1}
                    className="input"
                    value={newLimit}
                    onChange={(e) => setNewLimit(Number(e.target.value))}
                    style={{ width: "100%" }}
                  />
                </div>
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
                <div>
                  <label style={{ fontSize: 12, fontWeight: 600, display: "block", marginBottom: 4 }}>
                    Client Login Email (optional)
                  </label>
                  <input
                    type="email"
                    className="input"
                    placeholder="client@company.com"
                    value={ownerEmail}
                    onChange={(e) => setOwnerEmail(e.target.value)}
                    style={{ width: "100%" }}
                  />
                </div>

                <div>
                  <label style={{ fontSize: 12, fontWeight: 600, display: "block", marginBottom: 4 }}>
                    Client Password (min 8 chars)
                  </label>
                  <input
                    type="password"
                    minLength={8}
                    className="input"
                    placeholder="••••••••"
                    value={ownerPassword}
                    onChange={(e) => setOwnerPassword(e.target.value)}
                    style={{ width: "100%" }}
                  />
                </div>
              </div>

              {statusMessage && (
                <div style={{ fontSize: 12, color: "#f87171" }}>{statusMessage}</div>
              )}

              <div style={{ display: "flex", justifyContent: "flex-end", gap: 10, marginTop: 10 }}>
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="btn btn-secondary"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting || !newName.trim() || !newSlug.trim()}
                  className="btn btn-primary"
                >
                  {isSubmitting ? "Creating..." : "Create Organization"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Limit Modal */}
      {editingOrg && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0, 0, 0, 0.75)",
            backdropFilter: "blur(4px)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 100,
            padding: 20,
          }}
        >
          <div className="card" style={{ maxWidth: 400, width: "100%", padding: 22 }}>
            <h3 style={{ fontSize: 16, fontWeight: 700, margin: "0 0 12px" }}>
              Edit Device Limit — {editingOrg.name}
            </h3>
            <p style={{ fontSize: 12, color: "var(--text-secondary)", marginBottom: 14 }}>
              Set the maximum billable devices permitted to concurrently enroll for this organization:
            </p>

            <div>
              <label style={{ fontSize: 12, fontWeight: 600, display: "block", marginBottom: 4 }}>
                Device Limit
              </label>
              <input
                type="number"
                min={1}
                className="input"
                value={editLimitVal}
                onChange={(e) => setEditLimitVal(Number(e.target.value))}
                style={{ width: "100%" }}
              />
            </div>

            <div style={{ display: "flex", justifyContent: "flex-end", gap: 10, marginTop: 18 }}>
              <button
                type="button"
                onClick={() => setEditingOrg(null)}
                className="btn btn-secondary btn-sm"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveLimit}
                className="btn btn-primary btn-sm"
              >
                Save Limit
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
