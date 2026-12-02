"use client";

import React, { useState } from "react";
import {
  Download,
  Key,
  Copy,
  Check,
  ShieldCheck,
  RotateCcw,
  Plus,
  Laptop,
  CheckCircle2,
  Info,
} from "lucide-react";

export interface EnrollmentKeyItem {
  id: string;
  name: string;
  key_prefix: string;
  created_at: string;
  expires_at: string | null;
  revoked_at: string | null;
  last_used_at: string | null;
  use_count: number;
  max_enrollments?: number | null;
}

interface Props {
  organizationId: string;
  organizationName: string;
  initialKeys: EnrollmentKeyItem[];
  deviceCount: number;
  deviceLimit: number;
  planName: string;
}

export function DownloadsManager({
  organizationId,
  organizationName,
  initialKeys,
  deviceCount,
  deviceLimit,
  planName,
}: Props) {
  const [keys, setKeys] = useState<EnrollmentKeyItem[]>(initialKeys);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [keyName, setKeyName] = useState("");
  const [expiryHours, setExpiryHours] = useState<number>(720); // 30 days
  const [maxEnrollments, setMaxEnrollments] = useState<number>(25);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [createdKeySecret, setCreatedKeySecret] = useState<string | null>(null);
  const [installCommand, setInstallCommand] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [downloading, setDownloading] = useState<"exe" | "zip" | "msi" | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  const handleCopy = (text: string, label: string) => {
    navigator.clipboard.writeText(text);
    setCopiedKey(label);
    setTimeout(() => setCopiedKey(null), 2500);
  };

  const handleCreateKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!keyName.trim()) return;

    setIsSubmitting(true);
    setErrorMsg(null);

    try {
      const res = await fetch("/api/enrollment-keys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          organization_id: organizationId,
          name: keyName.trim(),
          expires_in_hours: expiryHours > 0 ? expiryHours : undefined,
          max_enrollments: maxEnrollments > 0 ? maxEnrollments : undefined,
        }),
      });

      const data = await res.json();
      if (!res.ok || data.error) {
        setErrorMsg(data.error || "Failed to create enrollment key.");
      } else {
        setCreatedKeySecret(data.enrollment_key);
        setInstallCommand(data.install_command);
        setKeys((prev) => [
          {
            id: data.key.id,
            name: data.key.name,
            key_prefix: data.key.key_prefix,
            created_at: data.key.created_at,
            expires_at: data.key.expires_at,
            revoked_at: null,
            last_used_at: null,
            use_count: 0,
            max_enrollments: maxEnrollments,
          },
          ...prev,
        ]);
        setKeyName("");
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to create key.");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRevokeKey = async (keyId: string) => {
    if (!confirm("Are you sure you want to revoke this enrollment key? Any PCs that have not yet enrolled will no longer be able to use it.")) {
      return;
    }

    setRevokingId(keyId);
    try {
      const res = await fetch(`/api/enrollment-keys/${keyId}/revoke`, {
        method: "POST",
      });

      if (res.ok) {
        setKeys((prev) =>
          prev.map((k) => (k.id === keyId ? { ...k, revoked_at: new Date().toISOString() } : k))
        );
      }
    } catch (err) {
      console.error("Revoke error:", err);
    } finally {
      setRevokingId(null);
    }
  };

  // Downloads the installer bundle through fetch so a JSON error response is
  // shown in the page instead of being saved as a file with the .zip name.
  const downloadInstaller = async (format: "exe" | "zip" | "msi" = "zip", key?: string) => {
    setDownloading(format);
    setDownloadError(null);
    try {
      // Cache-bust: an installer served from a stale response can carry an
      // enrollment key that has since been revoked, which fails at install time.
      const params = new URLSearchParams({ format, t: String(Date.now()) });
      if (key) params.set("key", key);
      const res = await fetch(`/api/agent/installer?${params.toString()}`, {
        cache: "no-store",
      });

      if (!res.ok) {
        const payload = await res.json().catch(() => null);
        setDownloadError(
          payload?.error ?? `Installer download failed (HTTP ${res.status}).`
        );
        return;
      }

      const contentType = res.headers.get("content-type") ?? "";
      if (contentType.includes("application/json")) {
        const payload = await res.json().catch(() => null);
        // A large bundle is served from Storage through a short-lived signed
        // URL. Navigating to it (instead of fetching it) keeps the browser from
        // failing the cross-origin CORS check; the URL carries an attachment
        // disposition, so the page is not replaced by the download.
        if (payload?.url) {
          window.location.assign(payload.url);
          return;
        }
        setDownloadError(payload?.error ?? "Installer download failed.");
        return;
      }

      const blob = await res.blob();
      const disposition = res.headers.get("content-disposition") ?? "";
      const filename =
        /filename="?([^";]+)"?/.exec(disposition)?.[1] ??
        (format === "exe"
          ? "ScriptRunnerAgent.exe"
          : format === "msi"
            ? "ScriptRunner-Agent.msi"
            : "ScriptRunner-Installer.zip");

      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setDownloadError(err instanceof Error ? err.message : "Installer download failed.");
    } finally {
      setDownloading(null);
    }
  };

  const activeKeysCount = keys.filter(
    (k) => !k.revoked_at && (!k.expires_at || new Date(k.expires_at).getTime() > Date.now())
  ).length;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
      {/* Top Banner / Stats */}
      <div
        className="card"
        style={{
          padding: "24px 28px",
          background: "linear-gradient(135deg, rgba(37, 99, 235, 0.08) 0%, rgba(30, 58, 138, 0.04) 100%)",
          border: "1px solid rgba(59, 130, 246, 0.2)",
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 20,
        }}
      >
        <div style={{ maxWidth: 640 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                background: "rgba(16, 185, 129, 0.15)",
                color: "#10b981",
                fontSize: 11,
                fontWeight: 600,
                padding: "3px 10px",
                borderRadius: 999,
                border: "1px solid rgba(16, 185, 129, 0.3)",
              }}
            >
              <ShieldCheck style={{ width: 13, height: 13 }} /> Multi-Tenant Secured
            </span>
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                background: "rgba(59, 130, 246, 0.12)",
                color: "#60a5fa",
                fontSize: 11,
                fontWeight: 600,
                padding: "3px 10px",
                borderRadius: 999,
                border: "1px solid rgba(59, 130, 246, 0.25)",
              }}
            >
              Plan: {planName}
            </span>
          </div>

          <h2 style={{ fontSize: 22, fontWeight: 700, marginTop: 10, marginBottom: 6 }}>
            Install ScriptRunner on Windows PCs
          </h2>
          <p style={{ fontSize: 13, color: "var(--text-secondary)", lineHeight: 1.5 }}>
            Download the pre-configured zero-touch installer bundle for <strong>{organizationName}</strong>.
            Double-click the executable on any target Windows endpoint to enroll automatically in seconds.
          </p>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 10, minWidth: 220 }}>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, color: "var(--text-tertiary)" }}>
            <span>Devices Enrolled:</span>
            <strong>
              {deviceCount} / {deviceLimit}
            </strong>
          </div>
          <div
            style={{
              height: 6,
              background: "rgba(255, 255, 255, 0.1)",
              borderRadius: 3,
              overflow: "hidden",
            }}
          >
            <div
              style={{
                height: "100%",
                width: `${Math.min(100, (deviceCount / Math.max(1, deviceLimit)) * 100)}%`,
                background: deviceCount >= deviceLimit ? "#ef4444" : "#3b82f6",
                borderRadius: 3,
                transition: "width 0.3s ease",
              }}
            />
          </div>

          <button
            type="button"
            onClick={() => void downloadInstaller("exe")}
            disabled={downloading !== null}
            className="btn btn-primary"
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              gap: 8,
              padding: "12px 20px",
              fontSize: 14,
              fontWeight: 600,
              textDecoration: "none",
            }}
          >
            <Download style={{ width: 16, height: 16 }} />
            {downloading === "exe" ? "Preparing .exe…" : "Download Single .EXE (Zero-Setup)"}
          </button>

          <button
            type="button"
            onClick={() => void downloadInstaller("zip")}
            disabled={downloading !== null}
            className="btn btn-secondary"
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              gap: 8,
              padding: "12px 20px",
              fontSize: 14,
              fontWeight: 600,
              textDecoration: "none",
            }}
          >
            <Download style={{ width: 16, height: 16 }} />
            {downloading === "zip" ? "Preparing installer…" : "Download Installer Package (.ZIP)"}
          </button>

          <button
            type="button"
            onClick={() => void downloadInstaller("msi")}
            disabled={downloading !== null}
            className="btn btn-secondary"
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              gap: 8,
              padding: "12px 20px",
              fontSize: 14,
              fontWeight: 600,
              textDecoration: "none",
            }}
          >
            <Download style={{ width: 16, height: 16 }} />
            {downloading === "msi" ? "Preparing .msi…" : "Download Windows Installer (.MSI)"}
          </button>

          <p style={{ fontSize: 11, color: "var(--text-tertiary)", margin: 0 }}>
            Use the .msi for Group Policy, Intune or any MSI-based deployment tool.
            It installs the same pre-configured agent and service.
          </p>

          {downloadError && (
            <p style={{ fontSize: 11.5, color: "#f87171", lineHeight: 1.4 }}>{downloadError}</p>
          )}
        </div>
      </div>

      {/* Created Key Banner Modal (shown once when new key is created) */}
      {createdKeySecret && (
        <div
          className="card"
          style={{
            padding: 20,
            background: "rgba(16, 185, 129, 0.08)",
            border: "1px solid rgba(16, 185, 129, 0.4)",
          }}
        >
          <div style={{ display: "flex", alignItems: "flex-start", gap: 12 }}>
            <CheckCircle2 style={{ width: 22, height: 22, color: "#10b981", flexShrink: 0, marginTop: 2 }} />
            <div style={{ flex: 1 }}>
              <h3 style={{ fontSize: 15, fontWeight: 700, color: "#10b981", margin: 0 }}>
                New Enrollment Key Generated Successfully
              </h3>
              <p style={{ fontSize: 12, color: "var(--text-secondary)", marginTop: 4 }}>
                This plaintext key is shown only once and is never stored in plaintext on our servers:
              </p>

              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  marginTop: 10,
                  background: "rgba(0, 0, 0, 0.3)",
                  padding: "8px 12px",
                  borderRadius: 6,
                  fontFamily: "monospace",
                  fontSize: 13,
                }}
              >
                <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", wordBreak: "break-all" }}>
                  {createdKeySecret}
                </span>
                <button
                  type="button"
                  onClick={() => handleCopy(createdKeySecret, "secret")}
                  className="btn btn-sm btn-secondary"
                  style={{ display: "flex", alignItems: "center", gap: 4 }}
                >
                  {copiedKey === "secret" ? <Check style={{ width: 13, height: 13 }} /> : <Copy style={{ width: 13, height: 13 }} />}
                  {copiedKey === "secret" ? "Copied" : "Copy Key"}
                </button>
              </div>

              {installCommand && (
                <div style={{ marginTop: 12 }}>
                  <div style={{ fontSize: 11, fontWeight: 600, color: "var(--text-tertiary)", marginBottom: 4 }}>
                    SILENT POWERSHELL COMMAND:
                  </div>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 8,
                      background: "rgba(0, 0, 0, 0.3)",
                      padding: "8px 12px",
                      borderRadius: 6,
                      fontFamily: "monospace",
                      fontSize: 12,
                    }}
                  >
                    <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", wordBreak: "break-all" }}>
                      {installCommand}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleCopy(installCommand, "cmd")}
                      className="btn btn-sm btn-secondary"
                      style={{ display: "flex", alignItems: "center", gap: 4 }}
                    >
                      {copiedKey === "cmd" ? <Check style={{ width: 13, height: 13 }} /> : <Copy style={{ width: 13, height: 13 }} />}
                      {copiedKey === "cmd" ? "Copied" : "Copy Command"}
                    </button>
                  </div>
                </div>
              )}

              <div style={{ marginTop: 14 }}>
                <button
                  type="button"
                  onClick={() => void downloadInstaller("zip", createdKeySecret ?? undefined)}
                  disabled={downloading !== null}
                  className="btn btn-sm btn-primary"
                  style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
                >
                  <Download style={{ width: 13, height: 13 }} /> Download Installer ZIP (fleet key included)
                </button>
                <button
                  type="button"
                  onClick={() => setCreatedKeySecret(null)}
                  className="btn btn-sm btn-ghost"
                  style={{ marginLeft: 10 }}
                >
                  Dismiss
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Grid: Instructions + Create Key Form */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(360px, 1fr))", gap: 20 }}>
        {/* Step-by-Step Instructions */}
        <div className="card" style={{ padding: 22 }}>
          <h3 style={{ fontSize: 15, fontWeight: 700, marginBottom: 14, display: "flex", alignItems: "center", gap: 8 }}>
            <Laptop style={{ width: 16, height: 16, color: "#3b82f6" }} /> Deployment Instructions
          </h3>

          <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            <div style={{ display: "flex", gap: 12 }}>
              <div
                style={{
                  width: 24,
                  height: 24,
                  borderRadius: "50%",
                  background: "#3b82f6",
                  color: "#fff",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontSize: 12,
                  fontWeight: 700,
                  flexShrink: 0,
                }}
              >
                1
              </div>
              <div>
                <strong style={{ fontSize: 13 }}>Download & Extract</strong>
                <p style={{ fontSize: 12, color: "var(--text-tertiary)", marginTop: 2 }}>
                  Download the ZIP package above and extract it on the destination Windows PC,
                  or push the .MSI through Group Policy, Intune or your deployment tool.
                </p>
              </div>
            </div>

            <div style={{ display: "flex", gap: 12 }}>
              <div
                style={{
                  width: 24,
                  height: 24,
                  borderRadius: "50%",
                  background: "#3b82f6",
                  color: "#fff",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontSize: 12,
                  fontWeight: 700,
                  flexShrink: 0,
                }}
              >
                2
              </div>
              <div>
                <strong style={{ fontSize: 13 }}>Double-Click ScriptRunnerAgent.exe</strong>
                <p style={{ fontSize: 12, color: "var(--text-tertiary)", marginTop: 2 }}>
                  Accept the Windows UAC elevation prompt. The zero-terminal installer deploys the service and completes in ~5 seconds.
                </p>
              </div>
            </div>

            <div style={{ display: "flex", gap: 12 }}>
              <div
                style={{
                  width: 24,
                  height: 24,
                  borderRadius: "50%",
                  background: "#3b82f6",
                  color: "#fff",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontSize: 12,
                  fontWeight: 700,
                  flexShrink: 0,
                }}
              >
                3
              </div>
              <div>
                <strong style={{ fontSize: 13 }}>Automatic Dashboard Registration</strong>
                <p style={{ fontSize: 12, color: "var(--text-tertiary)", marginTop: 2 }}>
                  The computer immediately appears in your <strong>Devices</strong> list with full remote terminal, telemetry, and software deployment capabilities.
                </p>
              </div>
            </div>
          </div>

          <div
            style={{
              marginTop: 18,
              padding: 12,
              background: "rgba(255, 255, 255, 0.03)",
              borderRadius: 8,
              border: "1px solid var(--border)",
              fontSize: 11,
              color: "var(--text-secondary)",
              display: "flex",
              alignItems: "flex-start",
              gap: 8,
            }}
          >
            <Info style={{ width: 14, height: 14, color: "#60a5fa", flexShrink: 0, marginTop: 1 }} />
            <span>
              <strong>Security Architecture:</strong> Enrollment keys are rate-limited and revocable. Once enrolled, the computer authenticates with its own private device API key. Revoking an enrollment key does not disconnect computers that have already enrolled.
            </span>
          </div>
        </div>

        {/* Create Key Form */}
        <div className="card" style={{ padding: 22 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
            <h3 style={{ fontSize: 15, fontWeight: 700, margin: 0, display: "flex", alignItems: "center", gap: 8 }}>
              <Key style={{ width: 16, height: 16, color: "#3b82f6" }} /> Create Custom Enrollment Key
            </h3>
          </div>

          <form onSubmit={handleCreateKey} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div>
              <label style={{ fontSize: 12, fontWeight: 600, display: "block", marginBottom: 4 }}>
                Key Label / Department
              </label>
              <input
                type="text"
                className="input"
                placeholder="e.g. Finance Workstations, Sales Laptops"
                value={keyName}
                onChange={(e) => setKeyName(e.target.value)}
                required
                style={{ width: "100%" }}
              />
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <div>
                <label style={{ fontSize: 12, fontWeight: 600, display: "block", marginBottom: 4 }}>
                  Expires In
                </label>
                <select
                  className="input"
                  value={expiryHours}
                  onChange={(e) => setExpiryHours(Number(e.target.value))}
                  style={{ width: "100%" }}
                >
                  <option value={24}>24 Hours</option>
                  <option value={168}>7 Days</option>
                  <option value={720}>30 Days</option>
                  <option value={2160}>90 Days</option>
                  <option value={8760}>1 Year</option>
                </select>
              </div>

              <div>
                <label style={{ fontSize: 12, fontWeight: 600, display: "block", marginBottom: 4 }}>
                  Device Limit (Max)
                </label>
                <input
                  type="number"
                  min={1}
                  max={500}
                  className="input"
                  value={maxEnrollments}
                  onChange={(e) => setMaxEnrollments(Number(e.target.value))}
                  style={{ width: "100%" }}
                />
              </div>
            </div>

            {errorMsg && (
              <div style={{ fontSize: 12, color: "#f87171" }}>{errorMsg}</div>
            )}

            <button
              type="submit"
              disabled={isSubmitting || !keyName.trim()}
              className="btn btn-secondary"
              style={{
                marginTop: 6,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                gap: 6,
              }}
            >
              {isSubmitting ? <RotateCcw className="animate-spin" style={{ width: 14, height: 14 }} /> : <Plus style={{ width: 14, height: 14 }} />}
              Generate Custom Key
            </button>
          </form>
        </div>
      </div>

      {/* Keys Management Table */}
      <div className="card" style={{ overflow: "hidden" }}>
        <div style={{ padding: "16px 20px", borderBottom: "1px solid var(--border)", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div>
            <h3 style={{ fontSize: 15, fontWeight: 700, margin: 0 }}>Enrollment Keys</h3>
            <p style={{ fontSize: 12, color: "var(--text-tertiary)", margin: "2px 0 0" }}>
              {activeKeysCount} active keys · Revoked or expired keys block future PC enrollments
            </p>
          </div>
        </div>

        <div style={{ overflowX: "auto" }}>
          <table>
            <thead>
              <tr>
                <th>Key Name</th>
                <th>Prefix</th>
                <th>Status</th>
                <th>Enrollments</th>
                <th>Expires</th>
                <th>Created</th>
                <th style={{ textAlign: "right" }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {keys.length === 0 ? (
                <tr>
                  <td colSpan={7} style={{ textAlign: "center", padding: 30, color: "var(--text-tertiary)" }}>
                    No enrollment keys generated yet. Click above to create one or download the installer bundle.
                  </td>
                </tr>
              ) : (
                keys.map((k) => {
                  const isRevoked = !!k.revoked_at;
                  const isExpired = !!k.expires_at && new Date(k.expires_at).getTime() <= Date.now();
                  const isLimitReached = !!k.max_enrollments && k.use_count >= k.max_enrollments;
                  const isActive = !isRevoked && !isExpired && !isLimitReached;

                  return (
                    <tr key={k.id}>
                      <td style={{ fontWeight: 600 }}>{k.name}</td>
                      <td>
                        <code style={{ fontSize: 12, background: "rgba(255,255,255,0.06)", padding: "2px 6px", borderRadius: 4 }}>
                          {k.key_prefix}...
                        </code>
                      </td>
                      <td>
                        {isRevoked ? (
                          <span className="badge badge-danger">Revoked</span>
                        ) : isExpired ? (
                          <span className="badge badge-warning">Expired</span>
                        ) : isLimitReached ? (
                          <span className="badge badge-warning">Limit Reached</span>
                        ) : (
                          <span className="badge badge-success">Active</span>
                        )}
                      </td>
                      <td>
                        {k.use_count} {k.max_enrollments ? `/ ${k.max_enrollments}` : ""}
                      </td>
                      <td style={{ fontSize: 12, color: "var(--text-tertiary)" }}>
                        {k.expires_at ? new Date(k.expires_at).toLocaleDateString() : "Never"}
                      </td>
                      <td style={{ fontSize: 12, color: "var(--text-tertiary)" }}>
                        {new Date(k.created_at).toLocaleDateString()}
                      </td>
                      <td style={{ textAlign: "right" }}>
                        {isActive && (
                          <button
                            type="button"
                            onClick={() => handleRevokeKey(k.id)}
                            disabled={revokingId === k.id}
                            className="btn btn-sm btn-danger"
                          >
                            {revokingId === k.id ? "Revoking..." : "Revoke"}
                          </button>
                        )}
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
