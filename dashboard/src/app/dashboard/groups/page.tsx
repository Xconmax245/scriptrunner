import { createServiceClient } from "@/lib/supabase/server";
import { adminPageContext } from "@/lib/rmm/page-auth";
import { updateGroupMembershipAction } from "@/lib/rmm/actions";
import { Notice } from "@/components/rmm/Notice";
import { GroupForm } from "@/components/groups/GroupForm";
import { PageTransition } from "@/components/layout/PageTransition";
import { FolderTree } from "lucide-react";

export const metadata = { title: "Device groups" };
export const dynamic = "force-dynamic";

const FIELD_LABEL: Record<string, string> = {
  hostname: "Hostname",
  display_name: "Display name",
  os: "OS",
  os_version: "OS version",
  os_build: "OS build",
  agent_version: "Agent version",
  manufacturer: "Manufacturer",
  model: "Model",
  tag: "Tag",
};

const OP_LABEL: Record<string, string> = {
  eq: "is",
  neq: "is not",
  contains: "contains",
  not_contains: "does not contain",
  starts_with: "starts with",
  in: "is one of",
};

/** Human-readable summary of a dynamic group's rules. */
function describeRules(rules: unknown): string {
  if (!rules || typeof rules !== "object") return "No rules — this group matches nothing.";
  const { match, rules: list } = rules as { match?: string; rules?: unknown };
  if (!Array.isArray(list) || list.length === 0) return "No rules — this group matches nothing.";

  const parts = list
    .filter((rule): rule is { field?: string; op?: string; value?: string; values?: string[] } =>
      !!rule && typeof rule === "object")
    .map((rule) => {
      const field = FIELD_LABEL[rule.field ?? ""] ?? rule.field ?? "field";
      const op = OP_LABEL[rule.op ?? "eq"] ?? rule.op;
      const value = Array.isArray(rule.values) ? rule.values.join(", ") : rule.value ?? "";
      return `${field} ${op} “${value}”`;
    });

  if (parts.length === 0) return "No valid rules — this group matches nothing.";
  return `${match === "any" ? "Any" : "All"} of: ${parts.join(match === "any" ? " or " : " and ")}`;
}

export default async function GroupsPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { error } = await searchParams;
  const admin = await adminPageContext("/dashboard/groups");
  const supabase = createServiceClient();

  const [{ data: groups }, { data: devices }, { data: members }] = await Promise.all([
    supabase.from("device_groups").select("*").eq("organization_id", admin.organizationId).order("name"),
    supabase
      .from("devices")
      .select("id, hostname, display_name, enrollment_status")
      .eq("organization_id", admin.organizationId)
      .order("display_name"),
    supabase.from("device_group_members").select("group_id, device_id, added_at"),
  ]);

  const dynamicCounts = new Map<string, string[]>();
  for (const group of groups ?? []) {
    if (group.group_type === "dynamic") {
      const { data } = await supabase.rpc("rmm_group_device_ids", { p_group_id: group.id });
      dynamicCounts.set(
        group.id,
        (data ?? [])
          .map((row: string | { rmm_group_device_ids?: unknown; id?: unknown } | null) =>
            typeof row === "string" ? row : row?.rmm_group_device_ids ?? row?.id
          )
          .filter((value: unknown): value is string => typeof value === "string")
      );
    }
  }

  const orgDeviceIds = new Set((devices ?? []).map((d) => d.id));
  const memberships = (members ?? []).filter((m) => orgDeviceIds.has(m.device_id));

  return (
    <PageTransition>
      <div style={{ maxWidth: 980, margin: "0 auto", display: "flex", flexDirection: "column", gap: 18 }}>
        <div>
          <h1 style={{ fontSize: 20, fontWeight: 700, margin: 0, letterSpacing: "-0.02em" }}>Device groups</h1>
          <p style={{ fontSize: 12, color: "var(--text-tertiary)", marginTop: 4 }}>
            Group devices to target monitors and deployments. Membership is either picked by hand or matched by rules.
          </p>
        </div>

        <Notice error={error} />

        <GroupForm />

        {(groups ?? []).length === 0 ? (
          <div className="card" style={{ padding: 36, textAlign: "center", color: "var(--text-tertiary)" }}>
            <FolderTree style={{ width: 22, height: 22, margin: "0 auto 8px", opacity: 0.6 }} />
            <p style={{ fontSize: 13, fontWeight: 600, color: "var(--text-secondary)" }}>No groups yet</p>
            <p style={{ fontSize: 12, marginTop: 4 }}>
              Create one to target a set of devices with monitors or software deployments.
            </p>
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {(groups ?? []).map((group) => {
              const staticMembers = memberships.filter((m) => m.group_id === group.id);
              const dynamicMembers = dynamicCounts.get(group.id) ?? [];
              const memberIds =
                group.group_type === "dynamic" ? dynamicMembers : staticMembers.map((m) => m.device_id);
              const isDynamic = group.group_type === "dynamic";
              const visibleMembers = memberIds.slice(0, 12);
              const hiddenMembers = memberIds.length - visibleMembers.length;

              return (
                <div key={group.id} className="card" style={{ padding: "16px 18px" }}>
                  <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                    <div style={{ minWidth: 220 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        <span style={{ fontSize: 13.5, fontWeight: 600 }}>{group.name}</span>
                        <span className="badge badge-default">{isDynamic ? "Automatic" : "Manual"}</span>
                        <span className="badge badge-default">
                          {memberIds.length} device{memberIds.length === 1 ? "" : "s"}
                        </span>
                      </div>
                      {group.description && (
                        <p style={{ fontSize: 11.5, color: "var(--text-tertiary)", marginTop: 4 }}>{group.description}</p>
                      )}
                      {isDynamic && (
                        <p style={{ fontSize: 11.5, color: "var(--text-secondary)", marginTop: 6 }}>
                          {describeRules(group.dynamic_rules)}
                        </p>
                      )}
                    </div>
                  </div>

                  {memberIds.length > 0 && (
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 12 }}>
                      {visibleMembers.map((deviceId) => {
                        const device = (devices ?? []).find((d) => d.id === deviceId);
                        const label = device?.hostname ?? device?.display_name ?? deviceId.slice(0, 8);
                        if (isDynamic) {
                          return (
                            <span key={deviceId} className="badge badge-default">{label}</span>
                          );
                        }
                        return (
                          <form key={deviceId} action={updateGroupMembershipAction}>
                            <input type="hidden" name="group_id" value={group.id} />
                            <input type="hidden" name="device_id" value={deviceId} />
                            <input type="hidden" name="remove" value="true" />
                            <button className="badge badge-default" type="submit" title="Remove from group">
                              {label} ×
                            </button>
                          </form>
                        );
                      })}
                      {hiddenMembers > 0 && (
                        <span className="badge badge-default">+{hiddenMembers} more</span>
                      )}
                    </div>
                  )}

                  {!isDynamic && (
                    <form action={updateGroupMembershipAction} style={{ display: "flex", gap: 8, marginTop: 12, maxWidth: 460 }}>
                      <input type="hidden" name="group_id" value={group.id} />
                      <select name="device_id" className="input" required style={{ flex: 1 }} defaultValue="">
                        <option value="" disabled>Add a device…</option>
                        {(devices ?? [])
                          .filter((d) => !staticMembers.some((m) => m.device_id === d.id))
                          .map((d) => (
                            <option key={d.id} value={d.id}>{d.hostname ?? d.display_name}</option>
                          ))}
                      </select>
                      <button className="btn btn-secondary btn-sm" type="submit">Add</button>
                    </form>
                  )}

                  {isDynamic && memberIds.length === 0 && (
                    <p style={{ fontSize: 11.5, color: "var(--text-tertiary)", marginTop: 10 }}>
                      No devices match these rules right now.
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </PageTransition>
  );
}
