"use client";

import { useMemo, useState } from "react";
import { createGroupAction } from "@/lib/rmm/actions";
import { Plus, Trash2 } from "lucide-react";

const FIELDS: Array<[string, string]> = [
  ["hostname", "Hostname"],
  ["os", "Operating system"],
  ["os_version", "OS version"],
  ["os_build", "OS build"],
  ["agent_version", "Agent version"],
  ["manufacturer", "Manufacturer"],
  ["model", "Model"],
  ["tag", "Tag"],
];

const OPERATORS: Array<[string, string]> = [
  ["contains", "contains"],
  ["eq", "equals"],
  ["neq", "does not equal"],
  ["not_contains", "does not contain"],
  ["starts_with", "starts with"],
];

interface Rule {
  field: string;
  op: string;
  value: string;
}

export function GroupForm() {
  const [open, setOpen] = useState(false);
  const [type, setType] = useState<"static" | "dynamic">("static");
  const [match, setMatch] = useState<"all" | "any">("all");
  const [rules, setRules] = useState<Rule[]>([{ field: "os", op: "contains", value: "" }]);

  const rulesJson = useMemo(() => {
    const usable = rules
      .filter((rule) => rule.value.trim().length > 0)
      .map((rule) => ({ field: rule.field, op: rule.op, value: rule.value.trim() }));
    return JSON.stringify({ match, rules: usable });
  }, [match, rules]);

  const updateRule = (index: number, patch: Partial<Rule>) =>
    setRules((prev) => prev.map((rule, i) => (i === index ? { ...rule, ...patch } : rule)));

  if (!open) {
    return (
      <button type="button" className="btn btn-primary" onClick={() => setOpen(true)}>
        <Plus style={{ width: 15, height: 15 }} /> New group
      </button>
    );
  }

  return (
    <div className="card" style={{ padding: "20px 22px" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: 16 }}>
        <h2 style={{ fontSize: 14, fontWeight: 700, margin: 0 }}>New group</h2>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>

      <form action={createGroupAction} style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        <input type="hidden" name="group_type" value={type} />
        <input type="hidden" name="dynamic_rules" value={type === "dynamic" ? rulesJson : "{}"} />

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 14 }}>
          <div>
            <label className="label" htmlFor="group-name">Name</label>
            <input id="group-name" name="name" className="input" required maxLength={120} placeholder="e.g. Finance laptops" />
          </div>
          <div>
            <label className="label" htmlFor="group-description">Description (optional)</label>
            <input id="group-description" name="description" className="input" maxLength={500} />
          </div>
        </div>

        <div>
          <span className="label">Membership</span>
          <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
            {([
              ["static", "Pick devices myself"],
              ["dynamic", "Match devices automatically"],
            ] as const).map(([value, label]) => (
              <button
                key={value}
                type="button"
                onClick={() => setType(value)}
                className={`btn btn-sm ${type === value ? "btn-primary" : "btn-secondary"}`}
              >
                {label}
              </button>
            ))}
          </div>
          <p style={{ fontSize: 11.5, color: "var(--text-tertiary)", marginTop: 6 }}>
            {type === "static"
              ? "Add the devices after creating the group."
              : "Rules are evaluated against each device whenever the group is used."}
          </p>
        </div>

        {type === "dynamic" && (
          <div style={{ borderTop: "1px solid var(--border-subtle)", paddingTop: 14 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 10 }}>
              <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>A device joins when</span>
              <select className="input" style={{ width: "auto" }} value={match} onChange={(e) => setMatch(e.target.value as "all" | "any")}>
                <option value="all">all</option>
                <option value="any">any</option>
              </select>
              <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>of these rules match:</span>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {rules.map((rule, index) => (
                <div key={index} style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <select
                    className="input"
                    style={{ flex: "1 1 150px" }}
                    value={rule.field}
                    onChange={(e) => updateRule(index, { field: e.target.value })}
                    aria-label="Field"
                  >
                    {FIELDS.map(([value, label]) => (
                      <option key={value} value={value}>{label}</option>
                    ))}
                  </select>
                  <select
                    className="input"
                    style={{ flex: "1 1 130px" }}
                    value={rule.op}
                    onChange={(e) => updateRule(index, { op: e.target.value })}
                    aria-label="Operator"
                  >
                    {OPERATORS.map(([value, label]) => (
                      <option key={value} value={value}>{label}</option>
                    ))}
                  </select>
                  <input
                    className="input"
                    style={{ flex: "2 1 180px" }}
                    value={rule.value}
                    onChange={(e) => updateRule(index, { value: e.target.value })}
                    placeholder="value"
                    aria-label="Value"
                  />
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => setRules((prev) => prev.filter((_, i) => i !== index))}
                    disabled={rules.length === 1}
                    aria-label="Remove rule"
                  >
                    <Trash2 style={{ width: 13, height: 13 }} />
                  </button>
                </div>
              ))}
            </div>

            <button
              type="button"
              className="btn btn-ghost btn-sm"
              style={{ marginTop: 8 }}
              onClick={() => setRules((prev) => [...prev, { field: "hostname", op: "contains", value: "" }])}
            >
              <Plus style={{ width: 13, height: 13 }} /> Add rule
            </button>
          </div>
        )}

        <div style={{ display: "flex", justifyContent: "flex-end", borderTop: "1px solid var(--border-subtle)", paddingTop: 14 }}>
          <button className="btn btn-primary" type="submit">Create group</button>
        </div>
      </form>
    </div>
  );
}
