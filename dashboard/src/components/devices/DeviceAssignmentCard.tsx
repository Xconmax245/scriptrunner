"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Pencil, Check, X, User } from "lucide-react";

export interface DeviceProfileValues {
  assigned_to: string | null;
  email: string | null;
  department: string | null;
  location: string | null;
  asset_tag: string | null;
  notes: string | null;
}

const FIELDS: Array<{
  key: keyof DeviceProfileValues;
  label: string;
  placeholder: string;
  maxLength: number;
  multiline?: boolean;
}> = [
  { key: "assigned_to", label: "Assigned to", placeholder: "e.g. Jane Doe", maxLength: 120 },
  { key: "email", label: "Contact email", placeholder: "e.g. jane.doe@acme.test", maxLength: 160 },
  { key: "department", label: "Department", placeholder: "e.g. Finance", maxLength: 120 },
  { key: "location", label: "Location", placeholder: "e.g. Lagos HQ · Floor 3", maxLength: 160 },
  { key: "asset_tag", label: "Asset tag", placeholder: "e.g. AST-00412", maxLength: 64 },
  { key: "notes", label: "Notes", placeholder: "Warranty, purchase date, anything worth knowing", maxLength: 1000, multiline: true },
];

export function DeviceAssignmentCard({
  deviceId,
  initialProfile,
  updatedAt,
  canManage,
}: {
  deviceId: string;
  initialProfile: DeviceProfileValues;
  updatedAt: string | null;
  canManage: boolean;
}) {
  const router = useRouter();
  const [profile, setProfile] = useState<DeviceProfileValues>(initialProfile);
  const [savedAt, setSavedAt] = useState<string | null>(updatedAt);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<DeviceProfileValues>(initialProfile);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const filled = FIELDS.filter((field) => profile[field.key]);

  const startEditing = () => {
    setDraft(profile);
    setError(null);
    setEditing(true);
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const response = await fetch(`/api/devices/${deviceId}/profile`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(draft),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        setError(payload?.error ?? `Could not save profile (HTTP ${response.status})`);
        return;
      }
      setProfile(payload.profile as DeviceProfileValues);
      setSavedAt(payload.updated_at as string);
      setEditing(false);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save profile");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="card" style={{ padding: "18px 20px" }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          flexWrap: "wrap",
          marginBottom: 10,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <User style={{ width: 14, height: 14, color: "var(--text-tertiary)" }} />
          <h2 style={{ fontSize: 13, fontWeight: 600 }}>Ownership &amp; assignment</h2>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          {savedAt && (
            <span style={{ fontSize: 11, color: "var(--text-tertiary)" }}>
              updated {new Date(savedAt).toLocaleString()}
            </span>
          )}
          {canManage && !editing && (
            <button type="button" className="btn btn-secondary btn-sm" onClick={startEditing}>
              <Pencil style={{ width: 12, height: 12 }} />
              {filled.length ? "Edit" : "Add details"}
            </button>
          )}
        </div>
      </div>

      {editing ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
              gap: 10,
            }}
          >
            {FIELDS.filter((field) => !field.multiline).map((field) => (
              <div key={field.key}>
                <label htmlFor={`profile-${field.key}`} className="label">
                  {field.label}
                </label>
                <input
                  id={`profile-${field.key}`}
                  className="input"
                  maxLength={field.maxLength}
                  placeholder={field.placeholder}
                  value={draft[field.key] ?? ""}
                  onChange={(event) =>
                    setDraft((current) => ({ ...current, [field.key]: event.target.value }))
                  }
                />
              </div>
            ))}
          </div>
          <div>
            <label htmlFor="profile-notes" className="label">
              Notes
            </label>
            <textarea
              id="profile-notes"
              className="input"
              rows={3}
              maxLength={1000}
              placeholder="Warranty, purchase date, anything worth knowing"
              value={draft.notes ?? ""}
              onChange={(event) =>
                setDraft((current) => ({ ...current, notes: event.target.value }))
              }
            />
          </div>

          {error && <p style={{ fontSize: 11.5, color: "var(--status-error)" }}>{error}</p>}

          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" className="btn btn-primary btn-sm" onClick={save} disabled={saving}>
              <Check style={{ width: 12, height: 12 }} />
              {saving ? "Saving…" : "Save details"}
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setEditing(false)}
              disabled={saving}
            >
              <X style={{ width: 12, height: 12 }} />
              Cancel
            </button>
          </div>
        </div>
      ) : filled.length === 0 ? (
        <p style={{ fontSize: 12, color: "var(--text-tertiary)" }}>
          Nobody is assigned to this device yet. Add an owner, department and location so it is clear
          who to contact about this PC.
        </p>
      ) : (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
            gap: 12,
          }}
        >
          {filled.map((field) => (
            <div key={field.key} style={{ minWidth: 0 }}>
              <p className="label">{field.label}</p>
              <p
                style={{
                  fontSize: 12,
                  color: "var(--text-secondary)",
                  whiteSpace: field.multiline ? "pre-wrap" : undefined,
                  overflowWrap: "anywhere",
                }}
              >
                {field.key === "email" ? (
                  <a href={`mailto:${profile.email}`} style={{ color: "var(--accent-primary)" }}>
                    {profile.email}
                  </a>
                ) : (
                  profile[field.key]
                )}
              </p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
