"use client";

import { useMemo, useState } from "react";
import { createMonitorAction } from "@/lib/rmm/actions";
import { ChevronDown, Plus } from "lucide-react";

type DeviceOption = { id: string; label: string };
type GroupOption = { id: string; name: string };

interface FieldSpec {
  name: string;
  label: string;
  type: "text" | "number" | "select" | "textarea";
  options?: Array<[string, string]>;
  placeholder?: string;
  hint?: string;
  defaultValue: string;
  numeric?: boolean;
  required?: boolean;
}

const COMPARISON: Array<[string, string]> = [
  ["gte", "at or above"],
  ["gt", "above"],
  ["lte", "at or below"],
  ["lt", "below"],
];

const PRESENT_CONDITION: Array<[string, string]> = [
  ["exists", "must exist"],
  ["not_exists", "must NOT exist"],
];

const KINDS: Array<{ group: string; options: Array<[string, string]> }> = [
  {
    group: "Resources",
    options: [
      ["cpu", "CPU usage"],
      ["memory", "Memory usage"],
      ["disk", "Disk free space"],
      ["process", "Process running"],
    ],
  },
  {
    group: "Windows",
    options: [
      ["service", "Service state"],
      ["event_log", "Event log"],
      ["file", "File exists"],
      ["directory", "Folder exists"],
      ["registry", "Registry value"],
    ],
  },
  {
    group: "Network & inventory",
    options: [
      ["ping", "Ping host"],
      ["tcp", "TCP port"],
      ["os", "OS property"],
      ["hardware", "Hardware property"],
    ],
  },
  {
    group: "Advanced",
    options: [
      ["custom_metric", "Metric threshold"],
      ["powershell", "PowerShell script (admin opt-in)"],
    ],
  },
];

const KIND_LABEL: Record<string, string> = Object.fromEntries(
  KINDS.flatMap((group) => group.options)
);

function defaultsFor(kind: string): Record<string, string> {
  switch (kind) {
    case "cpu":
      return { threshold: "85", comparison: "gte" };
    case "memory":
      return { threshold: "90", comparison: "gte" };
    case "disk":
      return { volume: "C:", threshold: "90", comparison: "gte" };
    case "process":
      return { name: "", mode: "present", memory_mb: "" };
    case "service":
      return { service_name: "", expected_status: "running" };
    case "event_log":
      return { log_name: "System", level_max: "3", event_id: "", threshold: "1", window_minutes: "15" };
    case "file":
      return { path: "", condition: "exists" };
    case "directory":
      return { path: "", condition: "exists" };
    case "registry":
      return { path: "", value_name: "", condition: "exists", expected: "" };
    case "ping":
      return { target: "", timeout_ms: "3000" };
    case "tcp":
      return { host: "", port: "", timeout_ms: "3000" };
    case "os":
      return { property: "build", expected: "", comparison: "eq" };
    case "hardware":
      return { property: "model", expected: "", comparison: "eq" };
    case "custom_metric":
      return { metric: "cpu.percent", threshold: "80", comparison: "gte" };
    case "powershell":
      return { script: "", expected_exit_code: "0" };
    default:
      return {};
  }
}

/** Only the inputs the chosen check actually uses are rendered. */
function fieldsFor(kind: string): FieldSpec[] {
  const text = (
    name: string,
    label: string,
    placeholder = "",
    hint?: string,
    required = false
  ): FieldSpec => ({
    name, label, type: "text", placeholder, hint, defaultValue: "", required,
  });
  const threshold = (label: string, value: string): FieldSpec[] => [
    { name: "threshold", label, type: "number", defaultValue: value, numeric: true },
    { name: "comparison", label: "Alert when", type: "select", options: COMPARISON, defaultValue: "gte" },
  ];

  switch (kind) {
    case "cpu":
      return threshold("CPU usage (%)", "85");
    case "memory":
      return threshold("Memory usage (%)", "90");
    case "disk":
      return [
        { name: "volume", label: "Drive", type: "text", defaultValue: "C:", placeholder: "C:" },
        ...threshold("Used space (%)", "90"),
      ];
    case "process":
      return [
        text("name", "Process name", "explorer", undefined, true),
        {
          name: "mode", label: "Raise an alert when", type: "select", defaultValue: "present",
          options: [["present", "the process is not running"], ["crash", "the process crashed"]],
        },
        { name: "memory_mb", label: "Also alert above memory (MB, optional)", type: "number", defaultValue: "", numeric: true },
      ];
    case "service":
      return [
        text("service_name", "Service name", "Spooler", "The short service name, not the display name.", true),
        {
          name: "expected_status", label: "Expected state", type: "select", defaultValue: "running",
          options: [["running", "Running"], ["stopped", "Stopped"]],
        },
      ];
    case "event_log":
      return [
        {
          name: "log_name", label: "Log", type: "select", defaultValue: "System",
          options: [["System", "System"], ["Application", "Application"], ["Security", "Security"]],
        },
        {
          name: "level_max", label: "Severity at or above", type: "select", defaultValue: "3",
          options: [["1", "Critical"], ["2", "Error"], ["3", "Warning"]],
        },
        { name: "event_id", label: "Event ID (optional)", type: "number", defaultValue: "", numeric: true },
        { name: "threshold", label: "Alert after N events", type: "number", defaultValue: "1", numeric: true },
        { name: "window_minutes", label: "Within (minutes)", type: "number", defaultValue: "15", numeric: true },
      ];
    case "file":
    case "directory":
      return [
        text("path", kind === "file" ? "Full file path" : "Full folder path",
          kind === "file" ? "C:\\ProgramData\\app\\ready.flag" : "C:\\ProgramData\\app", undefined, true),
        { name: "condition", label: "Condition", type: "select", options: PRESENT_CONDITION, defaultValue: "exists" },
      ];
    case "registry":
      return [
        text("path", "Registry path", "HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion", undefined, true),
        text("value_name", "Value name (blank = default value)", "CurrentBuild"),
        {
          name: "condition", label: "Condition", type: "select", defaultValue: "exists",
          options: [["exists", "value exists"], ["equals", "value equals"]],
        },
        text("expected", "Expected value (for ‘equals’)"),
      ];
    case "ping":
      return [
        text("target", "Host or IP", "8.8.8.8", undefined, true),
        { name: "timeout_ms", label: "Timeout (ms)", type: "number", defaultValue: "3000", numeric: true },
      ];
    case "tcp":
      return [
        text("host", "Host or IP", "127.0.0.1", undefined, true),
        { name: "port", label: "Port", type: "number", placeholder: "3389", defaultValue: "", numeric: true, required: true },
        { name: "timeout_ms", label: "Timeout (ms)", type: "number", defaultValue: "3000", numeric: true },
      ];
    case "os":
      return [
        {
          name: "property", label: "OS property", type: "select", defaultValue: "build",
          options: [["build", "Build"], ["version", "Version"], ["edition", "Edition"], ["product_name", "Product name"], ["pending_reboot", "Pending reboot"]],
        },
        { ...text("expected", "Expected value", "26100"), required: true },
        {
          name: "comparison", label: "Comparison", type: "select", defaultValue: "eq",
          options: [["eq", "equals"], ["neq", "does not equal"], ["contains", "contains"], ["starts_with", "starts with"]],
        },
      ];
    case "hardware":
      return [
        {
          name: "property", label: "Hardware property", type: "select", defaultValue: "model",
          options: [["model", "Model"], ["manufacturer", "Manufacturer"], ["serial_number", "Serial number"]],
        },
        { ...text("expected", "Expected value", "Latitude 7440"), required: true },
        {
          name: "comparison", label: "Comparison", type: "select", defaultValue: "eq",
          options: [["eq", "equals"], ["neq", "does not equal"], ["contains", "contains"], ["starts_with", "starts with"]],
        },
      ];
    case "custom_metric":
      return [
        {
          name: "metric", label: "Metric", type: "select", defaultValue: "cpu.percent",
          options: [["cpu.percent", "CPU usage (%)"], ["memory.percent", "Memory usage (%)"], ["disk.used_percent", "Disk usage (%)"]],
        },
        ...threshold("Threshold", "80"),
      ];
    case "powershell":
      return [
        {
          name: "script", label: "Script", type: "textarea", defaultValue: "", required: true,
          placeholder: "exit (Get-Service Spooler).Status -eq 'Running' ? 0 : 1",
          hint: "Requires the organization to allow custom PowerShell monitors.",
        },
        { name: "expected_exit_code", label: "Healthy exit code", type: "number", defaultValue: "0", numeric: true },
      ];
    default:
      return [];
  }
}

export function MonitorForm({ devices, groups }: { devices: DeviceOption[]; groups: GroupOption[] }) {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState("cpu");
  const [scope, setScope] = useState("org");
  const [values, setValues] = useState<Record<string, string>>(() => defaultsFor("cpu"));

  const fields = useMemo(() => fieldsFor(kind), [kind]);

  const configJson = useMemo(() => {
    const config: Record<string, string | number> = {};
    for (const field of fields) {
      const raw = values[field.name] ?? "";
      if (raw === "") continue;
      config[field.name] = field.numeric && Number.isFinite(Number(raw)) ? Number(raw) : raw;
    }
    return JSON.stringify(config);
  }, [fields, values]);

  const changeKind = (next: string) => {
    setKind(next);
    setValues(defaultsFor(next));
  };

  if (!open) {
    return (
      <button type="button" className="btn btn-primary" onClick={() => setOpen(true)}>
        <Plus style={{ width: 15, height: 15 }} /> New monitor
      </button>
    );
  }

  return (
    <div className="card" style={{ padding: "20px 22px", width: "100%" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: 16 }}>
        <h2 style={{ fontSize: 14, fontWeight: 700, margin: 0 }}>New monitor</h2>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>

      <form action={createMonitorAction} style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        <input type="hidden" name="kind" value={kind} />
        <input type="hidden" name="scope" value={scope} />
        <input type="hidden" name="config" value={configJson} />

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 14 }}>
          <div>
            <label className="label" htmlFor="monitor-name">Name</label>
            <input id="monitor-name" name="name" className="input" required maxLength={160} placeholder="e.g. Spooler must be running" />
          </div>
          <div>
            <label className="label" htmlFor="monitor-kind">What to check</label>
            <select id="monitor-kind" className="input" value={kind} onChange={(e) => changeKind(e.target.value)}>
              {KINDS.map((group) => (
                <optgroup key={group.group} label={group.group}>
                  {group.options.map(([value, label]) => (
                    <option key={value} value={value}>{label}</option>
                  ))}
                </optgroup>
              ))}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="monitor-scope">Where</label>
            <select id="monitor-scope" className="input" value={scope} onChange={(e) => setScope(e.target.value)}>
              <option value="org">Every device</option>
              <option value="device">One device</option>
              <option value="group">One device group</option>
            </select>
          </div>
        </div>

        {scope === "device" && (
          <div>
            <label className="label" htmlFor="monitor-device">Target device</label>
            <select id="monitor-device" name="device_id" className="input" required defaultValue="">
              <option value="" disabled>Choose a device…</option>
              {devices.map((device) => (
                <option key={device.id} value={device.id}>{device.label}</option>
              ))}
            </select>
          </div>
        )}

        {scope === "group" && (
          <div>
            <label className="label" htmlFor="monitor-group">Target group</label>
            <select id="monitor-group" name="group_id" className="input" required defaultValue="">
              <option value="" disabled>Choose a group…</option>
              {groups.map((group) => (
                <option key={group.id} value={group.id}>{group.name}</option>
              ))}
            </select>
            {groups.length === 0 && (
              <p style={{ fontSize: 11.5, color: "var(--text-tertiary)", marginTop: 4 }}>
                No device groups yet — create one under Device groups first.
              </p>
            )}
          </div>
        )}

        <div style={{ borderTop: "1px solid var(--border-subtle)", paddingTop: 14 }}>
          <p className="label" style={{ marginBottom: 10 }}>{KIND_LABEL[kind]} settings</p>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 14 }}>
            {fields.map((field) => (
              <div key={field.name} style={field.type === "textarea" ? { gridColumn: "1 / -1" } : undefined}>
                <label className="label" htmlFor={`field-${field.name}`}>{field.label}</label>
                {field.type === "select" ? (
                  <select
                    id={`field-${field.name}`}
                    className="input"
                    value={values[field.name] ?? field.defaultValue}
                    required={field.required}
                    onChange={(e) => setValues((prev) => ({ ...prev, [field.name]: e.target.value }))}
                  >
                    {field.options?.map(([value, label]) => (
                      <option key={value} value={value}>{label}</option>
                    ))}
                  </select>
                ) : field.type === "textarea" ? (
                  <textarea
                    id={`field-${field.name}`}
                    className="input"
                    rows={4}
                    spellCheck={false}
                    placeholder={field.placeholder}
                    required={field.required}
                    value={values[field.name] ?? ""}
                    onChange={(e) => setValues((prev) => ({ ...prev, [field.name]: e.target.value }))}
                    style={{ fontFamily: "monospace", fontSize: 12 }}
                  />
                ) : (
                  <input
                    id={`field-${field.name}`}
                    className="input"
                    type={field.type === "number" ? "number" : "text"}
                    placeholder={field.placeholder}
                    required={field.required}
                    value={values[field.name] ?? ""}
                    onChange={(e) => setValues((prev) => ({ ...prev, [field.name]: e.target.value }))}
                  />
                )}
                {field.hint && (
                  <p style={{ fontSize: 11, color: "var(--text-tertiary)", marginTop: 4 }}>{field.hint}</p>
                )}
              </div>
            ))}
          </div>
        </div>

        <details>
          <summary style={{ cursor: "pointer", fontSize: 12, color: "var(--text-secondary)", userSelect: "none" }}>
            Timing, severity and recovery
          </summary>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 14, marginTop: 12 }}>
            <div>
              <label className="label" htmlFor="monitor-interval">Check every (seconds)</label>
              <input id="monitor-interval" name="interval_seconds" type="number" min={15} max={86400} defaultValue={60} className="input" />
            </div>
            <div>
              <label className="label" htmlFor="monitor-timeout">Timeout (seconds)</label>
              <input id="monitor-timeout" name="timeout_seconds" type="number" min={1} max={600} defaultValue={30} className="input" />
            </div>
            <div>
              <label className="label" htmlFor="monitor-severity">Severity</label>
              <select id="monitor-severity" name="severity" className="input" defaultValue="warning">
                <option value="info">Info</option>
                <option value="warning">Warning</option>
                <option value="critical">Critical</option>
              </select>
            </div>
            <div>
              <label className="label" htmlFor="monitor-breach">Breaches before alerting</label>
              <input id="monitor-breach" name="breach_samples" type="number" min={1} max={60} defaultValue={1} className="input" />
            </div>
            <div>
              <label className="label" htmlFor="monitor-recovery">Healthy samples to recover</label>
              <input id="monitor-recovery" name="recovery_samples" type="number" min={1} max={60} defaultValue={1} className="input" />
            </div>
          </div>
          <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, marginTop: 14 }}>
            <input type="checkbox" name="auto_recovery" />
            Allow a bounded service restart when this check fails
          </label>
          <input type="hidden" name="recovery_action" value={'{"action":"restart"}'} />
        </details>

        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, borderTop: "1px solid var(--border-subtle)", paddingTop: 14 }}>
          <span style={{ fontSize: 11.5, color: "var(--text-tertiary)" }}>
            The agent evaluates this check; a sustained breach raises an alert.
          </span>
          <button className="btn btn-primary" type="submit">
            <ChevronDown style={{ width: 15, height: 15, transform: "rotate(-90deg)" }} /> Create monitor
          </button>
        </div>
      </form>
    </div>
  );
}
