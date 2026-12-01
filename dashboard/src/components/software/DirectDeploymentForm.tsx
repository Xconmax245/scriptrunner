"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import {
  Upload,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  RotateCcw,
  X,
  Laptop,
  FileText,
  Clock,
  ShieldCheck,
  Check,
  RefreshCw,
  Rocket,
  Info,
  WifiOff,
} from "lucide-react";

export interface EnrolledDevice {
  id: string;
  hostname: string | null;
  display_name: string;
  operating_system: string | null;
  agent_version?: string | null;
  isOnline: boolean;
}

export interface DeploymentItem {
  id: string;
  package_name: string;
  version: string;
  package_format: string;
  file_name: string;
  file_size_bytes: number;
  sha256: string;
  device_id: string;
  device_hostname?: string;
  state: string;
  progress: number;
  exit_code?: number | null;
  output?: string | null;
  error_summary?: string | null;
  reboot_required?: boolean;
  created_at: string;
}

interface Props {
  devices: EnrolledDevice[];
  initialDeployments?: DeploymentItem[];
  preselectedDeviceId?: string;
  hiddenDuplicateCount?: number;
  deploymentReady?: boolean;
}

type InstallerKind = "msi" | "nsis" | "inno" | "exe";

const ACTIVE_STATES = [
  "queued",
  "waiting_for_device",
  "downloading",
  "validating",
  "installing",
  "verifying",
];

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function statusInfo(state: string, progress: number) {
  switch (state) {
    case "queued":
      return { label: "Queued", color: "#c084fc", bg: "rgba(168,85,247,0.12)" };
    case "waiting_for_device":
      return { label: "Waiting for device", color: "#fbbf24", bg: "rgba(251,191,36,0.12)" };
    case "downloading":
      return { label: `Downloading ${progress}%`, color: "#fbbf24", bg: "rgba(251,191,36,0.12)" };
    case "validating":
      return { label: `Verifying package ${progress}%`, color: "#38bdf8", bg: "rgba(56,189,248,0.12)" };
    case "installing":
      return { label: `Installing ${progress}%`, color: "#60a5fa", bg: "rgba(96,165,250,0.15)" };
    case "verifying":
      return { label: `Checking result ${progress}%`, color: "#c084fc", bg: "rgba(192,132,252,0.15)" };
    case "succeeded":
      return { label: "Installed", color: "#34d399", bg: "rgba(52,211,153,0.15)" };
    case "reboot_required":
      return { label: "Installed · restart needed", color: "#fbbf24", bg: "rgba(251,191,36,0.15)" };
    case "cancelled":
      return { label: "Cancelled", color: "#9ca3af", bg: "rgba(156,163,175,0.15)" };
    case "blocked":
      return { label: "Blocked", color: "#f87171", bg: "rgba(248,113,113,0.15)" };
    case "failed":
    default:
      return { label: "Failed", color: "#f87171", bg: "rgba(248,113,113,0.15)" };
  }
}

export function DirectDeploymentForm({
  devices,
  initialDeployments = [],
  preselectedDeviceId,
  hiddenDuplicateCount = 0,
  deploymentReady = true,
}: Props) {
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [fileHash, setFileHash] = useState("");
  const [fileFormat, setFileFormat] = useState<"msi" | "exe" | null>(null);
  const [installerKind, setInstallerKind] = useState<InstallerKind | null>(null);
  const [installArgs, setInstallArgs] = useState("");
  const [isComputingHash, setIsComputingHash] = useState(false);
  const [selectedDeviceIds, setSelectedDeviceIds] = useState<string[]>(() => {
    if (preselectedDeviceId && devices.some((d) => d.id === preselectedDeviceId)) {
      return [preselectedDeviceId];
    }
    const firstOnline = devices.find((d) => d.isOnline);
    return firstOnline ? [firstOnline.id] : [];
  });
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [deployments, setDeployments] = useState<DeploymentItem[]>(initialDeployments);
  const [expandedLogId, setExpandedLogId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const fetchDeployments = useCallback(async () => {
    try {
      const res = await fetch("/api/deployments/status");
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data.deployments)) setDeployments(data.deployments);
    } catch {
      // Keep the last known state; the next poll retries.
    }
  }, []);

  useEffect(() => {
    fetchDeployments();
    const interval = setInterval(fetchDeployments, 4000);
    return () => clearInterval(interval);
  }, [fetchDeployments]);

  const handleFileChange = async (file: File | null) => {
    if (!file) {
      setSelectedFile(null);
      setFileHash("");
      setFileFormat(null);
      setInstallerKind(null);
      setInstallArgs("");
      return;
    }

    const ext = file.name.slice(file.name.lastIndexOf(".")).toLowerCase();
    if (ext !== ".msi" && ext !== ".exe") {
      setStatusMessage({ type: "error", text: "Choose a .msi or .exe installer." });
      return;
    }

    const format = ext === ".msi" ? "msi" : "exe";
    setStatusMessage(null);
    setSelectedFile(file);
    setFileFormat(format);
    setIsComputingHash(true);

    let kind: InstallerKind = format;
    try {
      // Detect the common Windows installer frameworks so EXE packages get the
      // correct silent switches instead of opening a visible wizard.
      if (format === "exe") {
        const head = await file.slice(0, 2 * 1024 * 1024).arrayBuffer();
        const text = new TextDecoder("latin1").decode(new Uint8Array(head));
        if (/Nullsoft|NSIS/i.test(text)) kind = "nsis";
        else if (/Inno Setup/i.test(text)) kind = "inno";
      }
    } catch {
      kind = format;
    }

    setInstallerKind(kind);
    setInstallArgs(
      kind === "msi"
        ? "/qn /norestart"
        : kind === "nsis"
          ? "/S"
          : kind === "inno"
            ? "/VERYSILENT /SUPPRESSMSGBOXES /NORESTART"
            : ""
    );

    try {
      const buffer = await file.arrayBuffer();
      const hashBuffer = await crypto.subtle.digest("SHA-256", buffer);
      setFileHash(
        Array.from(new Uint8Array(hashBuffer))
          .map((b) => b.toString(16).padStart(2, "0"))
          .join("")
      );
    } catch {
      setFileHash("");
    } finally {
      setIsComputingHash(false);
    }
  };

  const toggleDevice = (id: string) => {
    setSelectedDeviceIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const onlineIds = devices.filter((d) => d.isOnline).map((d) => d.id);
  const allOnlineSelected = onlineIds.length > 0 && onlineIds.every((id) => selectedDeviceIds.includes(id));
  const selectedOfflineCount = devices.filter(
    (d) => selectedDeviceIds.includes(d.id) && !d.isOnline
  ).length;

  const handleDeploy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFile) {
      setStatusMessage({ type: "error", text: "Choose an installer first." });
      return;
    }
    if (selectedDeviceIds.length === 0) {
      setStatusMessage({ type: "error", text: "Select at least one device." });
      return;
    }

    if (!fileHash) {
      setStatusMessage({ type: "error", text: "The installer checksum is still being calculated. Try again in a moment." });
      return;
    }

    setIsSubmitting(true);
    setStatusMessage(null);

    try {
      // 1. Ask the server for a signed Storage URL. The installer is uploaded
      // straight from the browser because serverless request bodies are capped
      // at ~4.5 MB (HTTP 413 FUNCTION_PAYLOAD_TOO_LARGE), which is smaller than
      // most real installers.
      const targetRes = await fetch("/api/deployments/upload-url", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ file_name: selectedFile.name, size_bytes: selectedFile.size }),
      });
      const target = await targetRes.json().catch(() => null);
      if (!targetRes.ok || !target?.storage_path || !target?.token) {
        setStatusMessage({
          type: "error",
          text: target?.error || `Could not prepare the installer upload (HTTP ${targetRes.status}).`,
        });
        return;
      }

      // 2. Upload the binary directly to Storage.
      const supabase = createClient();
      const { error: uploadError } = await supabase.storage
        .from(target.bucket || "packages")
        .uploadToSignedUrl(target.storage_path, target.token, selectedFile, {
          contentType: "application/octet-stream",
          upsert: true,
        });

      if (uploadError) {
        setStatusMessage({
          type: "error",
          text: `Installer upload failed: ${uploadError.message}`,
        });
        return;
      }

      // 3. Queue the deployment against the uploaded package.
      const res = await fetch("/api/deployments/deploy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          storage_path: target.storage_path,
          file_name: selectedFile.name,
          file_size_bytes: selectedFile.size,
          sha256: fileHash,
          device_ids: selectedDeviceIds,
          install_args: installArgs.trim() || undefined,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || data?.error) {
        setStatusMessage({
          type: "error",
          text: data?.error || `Deployment submission failed (HTTP ${res.status}).`,
        });
        return;
      }

      setStatusMessage({ type: "success", text: data.message || "Deployment queued." });
      setSelectedFile(null);
      setFileHash("");
      setFileFormat(null);
      setInstallerKind(null);
      setInstallArgs("");
      if (fileInputRef.current) fileInputRef.current.value = "";
      fetchDeployments();
    } catch (err) {
      setStatusMessage({
        type: "error",
        text: err instanceof Error ? err.message : "Network error submitting deployment.",
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const changeDeployment = async (jobId: string, action: "cancel" | "retry") => {
    try {
      await fetch("/api/deployments/status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, job_id: jobId }),
      });
      fetchDeployments();
    } catch {
      // Polling will reconcile.
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {!deploymentReady && (
        <div
          style={{
            padding: "11px 14px",
            borderRadius: "var(--radius-md)",
            border: "1px solid rgba(251,191,36,0.3)",
            background: "rgba(251,191,36,0.08)",
            color: "var(--status-warning)",
            fontSize: 12.5,
            lineHeight: 1.5,
          }}
        >
          <strong>Deployment database schema is missing.</strong> Apply Supabase migrations{" "}
          006–011 in order, then reload this page. Remote installation cannot start until the
          deployment tables exist.
        </div>
      )}

      {statusMessage && (
        <div
          style={{
            padding: "11px 14px",
            borderRadius: "var(--radius-md)",
            border: `1px solid ${statusMessage.type === "success" ? "rgba(52,211,153,0.3)" : "rgba(248,113,113,0.3)"}`,
            background: statusMessage.type === "success" ? "rgba(52,211,153,0.08)" : "rgba(248,113,113,0.08)",
            color: statusMessage.type === "success" ? "#34d399" : "#f87171",
            fontSize: 12.5,
            display: "flex",
            alignItems: "flex-start",
            justifyContent: "space-between",
            gap: 10,
          }}
        >
          <div style={{ display: "flex", alignItems: "flex-start", gap: 8 }}>
            {statusMessage.type === "success" ? (
              <CheckCircle2 style={{ width: 15, height: 15, flexShrink: 0, marginTop: 1 }} />
            ) : (
              <AlertTriangle style={{ width: 15, height: 15, flexShrink: 0, marginTop: 1 }} />
            )}
            <span>{statusMessage.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setStatusMessage(null)}
            style={{ background: "none", border: "none", color: "inherit", cursor: "pointer", padding: 0 }}
            aria-label="Dismiss"
          >
            <X style={{ width: 14, height: 14 }} />
          </button>
        </div>
      )}

      <form onSubmit={handleDeploy} className="card" style={{ padding: "22px 24px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 18 }}>
          <div
            style={{
              width: 34,
              height: 34,
              borderRadius: 8,
              background: "rgba(59,130,246,0.12)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              color: "#60a5fa",
            }}
          >
            <Upload style={{ width: 17, height: 17 }} />
          </div>
          <div>
            <h2 style={{ fontSize: 15, fontWeight: 700, margin: 0 }}>Install software silently</h2>
            <p style={{ fontSize: 12, color: "var(--text-tertiary)", margin: "2px 0 0" }}>
              {devices.length === 0
                ? "No enrolled devices yet."
                : `${devices.filter((d) => d.isOnline).length} of ${devices.length} devices online.`}
            </p>
          </div>
        </div>

        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))",
            gap: 18,
          }}
        >
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") fileInputRef.current?.click();
              }}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                if (e.dataTransfer.files?.[0]) handleFileChange(e.dataTransfer.files[0]);
              }}
              onClick={() => fileInputRef.current?.click()}
              style={{
                border: "1.5px dashed var(--border-default)",
                borderRadius: "var(--radius-lg)",
                padding: "22px 18px",
                textAlign: "center",
                cursor: "pointer",
                background: selectedFile ? "rgba(59,130,246,0.04)" : "var(--bg-base)",
                minHeight: 150,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".msi,.exe"
                style={{ display: "none" }}
                onChange={(e) => handleFileChange(e.target.files?.[0] || null)}
              />

              {!selectedFile ? (
                <div>
                  <Upload style={{ width: 28, height: 28, color: "var(--text-tertiary)", margin: "0 auto 8px" }} />
                  <p style={{ fontSize: 13, fontWeight: 600 }}>Drop an installer or click to browse</p>
                  <p style={{ fontSize: 11, color: "var(--text-tertiary)", marginTop: 4 }}>
                    Supported: .msi and .exe
                  </p>
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 6, minWidth: 0 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, maxWidth: "100%" }}>
                    <FileText style={{ width: 18, height: 18, color: "#60a5fa", flexShrink: 0 }} />
                    <span
                      style={{
                        fontSize: 13,
                        fontWeight: 600,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {selectedFile.name}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleFileChange(null);
                      }}
                      className="btn btn-ghost btn-sm"
                      style={{ padding: "2px 5px", height: "auto", flexShrink: 0 }}
                      aria-label="Remove file"
                    >
                      <X style={{ width: 13, height: 13 }} />
                    </button>
                  </div>
                  <span style={{ fontSize: 11, color: "var(--text-tertiary)" }}>
                    {formatBytes(selectedFile.size)}
                    {installerKind === "nsis" && " · NSIS installer"}
                    {installerKind === "inno" && " · Inno Setup installer"}
                  </span>
                  {isComputingHash ? (
                    <span style={{ fontSize: 10.5, color: "var(--text-tertiary)" }}>Hashing…</span>
                  ) : fileHash ? (
                    <span
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 4,
                        fontSize: 10,
                        color: "var(--text-tertiary)",
                        fontFamily: "monospace",
                      }}
                    >
                      <Check style={{ width: 11, height: 11, color: "#34d399" }} />
                      {fileHash.slice(0, 10)}…{fileHash.slice(-6)}
                    </span>
                  ) : null}
                </div>
              )}
            </div>

            {fileFormat && (
              <div>
                <label className="label" htmlFor="install-args" style={{ marginBottom: 4 }}>
                  Silent install arguments
                </label>
                <input
                  id="install-args"
                  value={installArgs}
                  onChange={(e) => setInstallArgs(e.target.value)}
                  className="input"
                  placeholder={fileFormat === "msi" ? "/qn /norestart" : "/S or /VERYSILENT"}
                  style={{ fontFamily: "monospace", fontSize: 12 }}
                />
                <p style={{ fontSize: 10.5, color: "var(--text-tertiary)", marginTop: 4, lineHeight: 1.5 }}>
                  {installerKind === "msi"
                    ? "MSI runs with Windows Installer silent flags."
                    : installArgs
                      ? "These flags are passed directly to the installer."
                      : "Unknown EXE: add your vendor's silent switches, or the installer may show a window."}
                </p>
              </div>
            )}
          </div>

          <div style={{ display: "flex", flexDirection: "column" }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 7 }}>
              <span className="label" style={{ margin: 0 }}>Target devices</span>
              <button
                type="button"
                onClick={() =>
                  setSelectedDeviceIds(
                    allOnlineSelected
                      ? selectedDeviceIds.filter((id) => !onlineIds.includes(id))
                      : Array.from(new Set([...selectedDeviceIds, ...onlineIds]))
                  )
                }
                className="btn btn-ghost btn-sm"
                style={{ fontSize: 11, padding: "2px 8px", height: "auto" }}
                disabled={onlineIds.length === 0}
              >
                {allOnlineSelected ? "Clear online" : `Select online (${onlineIds.length})`}
              </button>
            </div>

            <div
              style={{
                border: "1px solid var(--border-default)",
                borderRadius: "var(--radius-md)",
                background: "var(--bg-base)",
                maxHeight: 190,
                overflowY: "auto",
              }}
            >
              {devices.length === 0 ? (
                <div style={{ padding: 18, textAlign: "center", color: "var(--text-tertiary)", fontSize: 12 }}>
                  Install the agent on a Windows PC to deploy software.
                </div>
              ) : (
                devices.map((device) => {
                  const checked = selectedDeviceIds.includes(device.id);
                  return (
                    <label
                      key={device.id}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 10,
                        padding: "9px 12px",
                        borderBottom: "1px solid var(--border-subtle)",
                        cursor: "pointer",
                        background: checked ? "rgba(59,130,246,0.06)" : "transparent",
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleDevice(device.id)}
                        style={{ width: 15, height: 15, accentColor: "#3b82f6", flexShrink: 0 }}
                      />
                      <span
                        style={{
                          width: 7,
                          height: 7,
                          borderRadius: "50%",
                          background: device.isOnline ? "#34d399" : "#64748b",
                          flexShrink: 0,
                        }}
                      />
                      <span style={{ flex: 1, minWidth: 0 }}>
                        <span
                          style={{
                            display: "block",
                            fontSize: 12.5,
                            fontWeight: 600,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {device.hostname || device.display_name}
                        </span>
                        <span style={{ display: "block", fontSize: 10.5, color: "var(--text-tertiary)" }}>
                          {device.isOnline ? "Online" : "Offline · will install when reconnected"}
                        </span>
                      </span>
                    </label>
                  );
                })
              )}
            </div>

            {hiddenDuplicateCount > 0 && (
              <p style={{ fontSize: 10.5, color: "var(--text-tertiary)", marginTop: 5 }}>
                Showing the latest enrollment per hostname ({hiddenDuplicateCount} stale duplicate
                {hiddenDuplicateCount === 1 ? "" : "s"} hidden).
              </p>
            )}
            {selectedOfflineCount > 0 && (
              <p
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 5,
                  fontSize: 10.5,
                  color: "var(--status-warning)",
                  marginTop: 5,
                }}
              >
                <WifiOff style={{ width: 12, height: 12 }} />
                {selectedOfflineCount} offline device{selectedOfflineCount === 1 ? "" : "s"} selected — queued until the agent reconnects.
              </p>
            )}
          </div>
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            marginTop: 18,
            paddingTop: 16,
            borderTop: "1px solid var(--border-subtle)",
          }}
        >
          <span style={{ fontSize: 11.5, color: "var(--text-tertiary)" }}>
            {selectedDeviceIds.length} selected
            {selectedDeviceIds.length > 0 &&
              ` · ${selectedDeviceIds.length - selectedOfflineCount} online`}
          </span>
          <button
            type="submit"
            disabled={
              isSubmitting ||
              isComputingHash ||
              !deploymentReady ||
              !selectedFile ||
              selectedDeviceIds.length === 0
            }
            className="btn btn-primary"
            style={{ display: "inline-flex", alignItems: "center", gap: 7, padding: "9px 18px" }}
          >
            {isSubmitting ? (
              <>
                <RefreshCw style={{ width: 15, height: 15, animation: "spin 1s linear infinite" }} />
                Queuing…
              </>
            ) : (
              <>
                <Rocket style={{ width: 15, height: 15 }} />
                Install on {selectedDeviceIds.length || 0} device{selectedDeviceIds.length === 1 ? "" : "s"}
              </>
            )}
          </button>
        </div>
      </form>

      <div className="card" style={{ padding: "18px 20px" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Laptop style={{ width: 16, height: 16, color: "var(--text-secondary)" }} />
            <h3 style={{ fontSize: 13.5, fontWeight: 700, margin: 0 }}>Deployment activity</h3>
          </div>
          <button
            type="button"
            onClick={fetchDeployments}
            className="btn btn-ghost btn-sm"
            style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 11 }}
          >
            <RefreshCw style={{ width: 11, height: 11 }} />
            Refresh
          </button>
        </div>

        {deployments.length === 0 ? (
          <div style={{ padding: "26px 12px", textAlign: "center", color: "var(--text-tertiary)" }}>
            <Info style={{ width: 24, height: 24, margin: "0 auto 6px", opacity: 0.5 }} />
            <p style={{ fontSize: 12.5 }}>No deployments yet.</p>
            <p style={{ fontSize: 11, marginTop: 3 }}>Choose an installer and a device above.</p>
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column" }}>
            {deployments.map((job) => {
              const status = statusInfo(job.state, job.progress);
              const active = ACTIVE_STATES.includes(job.state);
              const expanded = expandedLogId === job.id;
              return (
                <div
                  key={job.id}
                  style={{
                    borderTop: "1px solid var(--border-subtle)",
                    padding: "10px 2px",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                    <div style={{ flex: 1, minWidth: 180 }}>
                      <div style={{ fontSize: 12.5, fontWeight: 600 }}>
                        {job.package_name}{" "}
                        <span style={{ fontWeight: 400, color: "var(--text-tertiary)" }}>v{job.version}</span>
                      </div>
                      <div style={{ fontSize: 10.5, color: "var(--text-tertiary)", marginTop: 1 }}>
                        {job.device_hostname || "Windows device"} ·{" "}
                        {new Date(job.created_at).toLocaleString([], {
                          month: "short",
                          day: "numeric",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </div>
                    </div>

                    <span
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 4,
                        padding: "3px 8px",
                        borderRadius: 9999,
                        background: status.bg,
                        color: status.color,
                        fontSize: 10.5,
                        fontWeight: 600,
                        whiteSpace: "nowrap",
                      }}
                    >
                      {job.state === "succeeded" ? (
                        <CheckCircle2 style={{ width: 11, height: 11 }} />
                      ) : job.state === "failed" || job.state === "blocked" ? (
                        <XCircle style={{ width: 11, height: 11 }} />
                      ) : job.state === "waiting_for_device" ? (
                        <Clock style={{ width: 11, height: 11 }} />
                      ) : job.state === "reboot_required" ? (
                        <AlertTriangle style={{ width: 11, height: 11 }} />
                      ) : job.state === "cancelled" ? (
                        <X style={{ width: 11, height: 11 }} />
                      ) : job.state === "verifying" || job.state === "validating" ? (
                        <ShieldCheck style={{ width: 11, height: 11 }} />
                      ) : (
                        <RefreshCw
                          style={{
                            width: 11,
                            height: 11,
                            animation: active ? "spin 1.5s linear infinite" : undefined,
                          }}
                        />
                      )}
                      {status.label}
                    </span>

                    <div style={{ display: "flex", gap: 4 }}>
                      {(job.output || job.error_summary) && (
                        <button
                          type="button"
                          onClick={() => setExpandedLogId(expanded ? null : job.id)}
                          className="btn btn-ghost btn-sm"
                          style={{ fontSize: 10.5, padding: "2px 7px", height: "auto" }}
                        >
                          {expanded ? "Hide log" : "Log"}
                        </button>
                      )}
                      {(job.state === "failed" || job.state === "blocked") && (
                        <button
                          type="button"
                          onClick={() => changeDeployment(job.id, "retry")}
                          className="btn btn-secondary btn-sm"
                          style={{ fontSize: 10.5, padding: "2px 7px", height: "auto" }}
                        >
                          <RotateCcw style={{ width: 10, height: 10, marginRight: 3 }} />
                          Retry
                        </button>
                      )}
                      {(job.state === "queued" || job.state === "waiting_for_device") && (
                        <button
                          type="button"
                          onClick={() => changeDeployment(job.id, "cancel")}
                          className="btn btn-ghost btn-sm"
                          style={{ fontSize: 10.5, padding: "2px 7px", height: "auto", color: "#f87171" }}
                        >
                          Cancel
                        </button>
                      )}
                    </div>
                  </div>

                  {active && (
                    <div
                      style={{
                        height: 3,
                        borderRadius: 99,
                        background: "var(--bg-overlay)",
                        marginTop: 7,
                        overflow: "hidden",
                      }}
                    >
                      <div
                        style={{
                          width: `${Math.max(job.progress, 4)}%`,
                          height: "100%",
                          background: "#60a5fa",
                          transition: "width 500ms ease",
                        }}
                      />
                    </div>
                  )}

                  {expanded && (
                    <div style={{ marginTop: 8, padding: "8px 10px", background: "#090d16", borderRadius: 6 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", gap: 10, fontSize: 10, color: "var(--text-tertiary)", marginBottom: 5 }}>
                        <span>Exit code: {job.exit_code ?? "n/a"}</span>
                        <span style={{ fontFamily: "monospace", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          SHA-256 {job.sha256.slice(0, 16)}…
                        </span>
                      </div>
                      {job.error_summary && (
                        <p style={{ color: "#f87171", fontSize: 11, marginBottom: 5 }}>{job.error_summary}</p>
                      )}
                      <pre
                        style={{
                          margin: 0,
                          maxHeight: 180,
                          overflow: "auto",
                          whiteSpace: "pre-wrap",
                          fontSize: 10.5,
                          fontFamily: "monospace",
                          color: "#e2e8f0",
                        }}
                      >
                        {job.output || "No output recorded."}
                      </pre>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
