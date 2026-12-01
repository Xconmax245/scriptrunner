import { createServiceClient } from "@/lib/supabase/server";
import { formatRelative } from "@/lib/rmm/page-auth";
import { DeviceAssignmentCard } from "./DeviceAssignmentCard";

/**
 * Human-facing device details: who and where the machine is, its network
 * identity, and the hardware facts that are collected but were not surfaced
 * anywhere else. Everything is rendered from collected data; missing values are
 * shown as "not reported" rather than invented.
 */

interface InventoryHardware {
  manufacturer?: string | null;
  model?: string | null;
  serial_number?: string | null;
  device_id?: string | null;
  domain?: string | null;
  workgroup?: string | null;
  part_of_domain?: boolean | null;
  logged_on_user?: string | null;
  time_zone?: string | null;
  time_zone_offset_minutes?: number | null;
  ram_bytes?: number | string | null;
  memory_modules?: Array<{
    slot?: string | null;
    manufacturer?: string | null;
    part_number?: string | null;
    capacity_bytes?: number | string | null;
    speed_mhz?: number | null;
  }>;
  motherboard?: {
    manufacturer?: string | null;
    model?: string | null;
    version?: string | null;
    serial_number?: string | null;
  } | null;
  bios?: {
    manufacturer?: string | null;
    version?: string | null;
    release_date?: string | null;
  } | null;
  gpus?: Array<{
    name?: string | null;
    driver_version?: string | null;
    adapter_ram_bytes?: number | string | null;
  }>;
  battery?: {
    name?: string | null;
    charge_percent?: number | null;
    status?: string | null;
    estimated_runtime_minutes?: number | null;
  } | null;
  storage?: Array<{
    model?: string | null;
    serial_number?: string | null;
    media_type?: string | null;
    bus_type?: string | null;
    size_bytes?: number | string | null;
    health?: string | null;
  }>;
}

interface InventoryOs {
  product_name?: string | null;
  edition?: string | null;
  version?: string | null;
  build?: string | null;
  ubr?: string | null;
  architecture?: string | null;
  install_date?: string | null;
  uptime_seconds?: number | string | null;
  last_boot_time?: string | null;
  pending_reboot?: boolean | null;
  pending_reboot_reasons?: string[];
}

interface InventoryNetwork {
  interfaces?: Array<{
    name?: string | null;
    description?: string | null;
    status?: string | null;
    type?: string | null;
    mac_address?: string | null;
    ipv4?: string[];
    ipv6?: string[];
    gateways?: string[];
    dns_servers?: string[];
    speed_bits_per_second?: number | string | null;
  }>;
}

export interface DeviceProfileSource {
  id: string;
  display_name: string;
  hostname: string | null;
  operating_system: string | null;
  agent_version: string | null;
  last_seen_at: string | null;
  created_at: string;
  enrolled_at?: string | null;
  metadata?: unknown;
}

export interface DeviceProfileValues {
  assigned_to: string | null;
  email: string | null;
  department: string | null;
  location: string | null;
  asset_tag: string | null;
  notes: string | null;
}

const EMPTY_PROFILE: DeviceProfileValues = {
  assigned_to: null,
  email: null,
  department: null,
  location: null,
  asset_tag: null,
  notes: null,
};

function gb(value: number | string | null | undefined, digits = 1): string | null {
  const bytes = Number(value);
  if (!Number.isFinite(bytes) || bytes <= 0) return null;
  return `${(bytes / 1024 ** 3).toFixed(digits)} GB`;
}

function speed(value: number | string | null | undefined): string | null {
  const bits = Number(value);
  if (!Number.isFinite(bits) || bits <= 0) return null;
  if (bits >= 1e9) return `${(bits / 1e9).toFixed(1)} Gbps`;
  return `${Math.round(bits / 1e6)} Mbps`;
}

function Row({ label, value, mono }: { label: string; value: string | null; mono?: boolean }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", gap: 12, padding: "4px 0" }}>
      <span style={{ fontSize: 11.5, color: "var(--text-tertiary)" }}>{label}</span>
      <span
        style={{
          fontSize: 11.5,
          color: value ? "var(--text-secondary)" : "var(--text-disabled)",
          fontFamily: mono ? "monospace" : undefined,
          textAlign: "right",
          overflowWrap: "anywhere",
        }}
      >
        {value ?? "not reported"}
      </span>
    </div>
  );
}

export async function DeviceProfilePanel({
  device,
  canManage,
}: {
  device: DeviceProfileSource;
  canManage: boolean;
}) {
  const supabase = createServiceClient();
  const safe = <T,>(promise: PromiseLike<T>): Promise<T | { data: null }> =>
    Promise.resolve(promise).catch(() => ({ data: null }));

  const [inventoryResult, deviceResult] = await Promise.all([
    safe(
      supabase
        .from("device_inventory")
        .select("hardware, os, network, collected_at")
        .eq("device_id", device.id)
        .maybeSingle()
    ),
    safe(supabase.from("devices").select("metadata").eq("id", device.id).maybeSingle()),
  ]);

  const inventory = (inventoryResult?.data ?? null) as {
    hardware?: InventoryHardware;
    os?: InventoryOs;
    network?: InventoryNetwork;
    collected_at?: string;
  } | null;
  const fresh = deviceResult?.data as { metadata?: unknown } | null | undefined;
  const metadata = (fresh?.metadata ?? device.metadata ?? {}) as Record<string, unknown>;
  const profileRaw = (metadata.profile ?? {}) as Partial<DeviceProfileValues>;
  const profile: DeviceProfileValues = {
    ...EMPTY_PROFILE,
    ...Object.fromEntries(
      Object.entries(profileRaw).filter(([, value]) => typeof value === "string")
    ),
  };

  const fallbackInventory = (metadata.inventory ?? null) as
    | { hardware?: InventoryHardware; os?: InventoryOs; network?: InventoryNetwork; collected_at?: string }
    | null;

  const hardware: InventoryHardware = inventory?.hardware ?? fallbackInventory?.hardware ?? {};
  const os: InventoryOs = inventory?.os ?? fallbackInventory?.os ?? {};
  const network: InventoryNetwork = inventory?.network ?? fallbackInventory?.network ?? {};
  const collectedAt = inventory?.collected_at ?? fallbackInventory?.collected_at ?? null;

  const activeNics = (network.interfaces ?? []).filter(
    (nic) => (nic.status ?? "").toLowerCase() === "up"
  );

  const timeZone = hardware.time_zone
    ? hardware.time_zone_offset_minutes != null
      ? `${hardware.time_zone} (UTC${hardware.time_zone_offset_minutes >= 0 ? "+" : ""}${Math.round(hardware.time_zone_offset_minutes / 60)})`
      : hardware.time_zone
    : null;

  const domainLabel = hardware.part_of_domain
    ? hardware.domain
      ? `AD domain · ${hardware.domain}`
      : "AD domain joined"
    : hardware.workgroup
    ? `Workgroup · ${hardware.workgroup}`
    : hardware.domain ?? null;

  const executionAccount =
    (metadata.execution_account as string | undefined) ?? null;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div className="card" style={{ padding: "18px 20px" }}>
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "baseline",
            gap: 12,
            flexWrap: "wrap",
            marginBottom: 12,
          }}
        >
          <h2 style={{ fontSize: 13, fontWeight: 600 }}>Device profile</h2>
          <span style={{ fontSize: 11, color: "var(--text-tertiary)" }}>
            {collectedAt ? `inventory collected ${formatRelative(collectedAt)}` : "no inventory reported yet"}
          </span>
        </div>

        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))",
            gap: 18,
          }}
        >
          <div>
            <p className="label">Identity</p>
            <Row label="Host name" value={device.hostname} mono />
            <Row label="Display name" value={device.display_name} />
            <Row label="Signed-in user" value={hardware.logged_on_user ?? null} />
            <Row label="Agent account" value={executionAccount} mono />
            <Row label="Domain / workgroup" value={domainLabel} />
            <Row label="Time zone" value={timeZone} />
            <Row label="Machine serial" value={hardware.serial_number ?? null} mono />
            <Row label="Asset UUID" value={hardware.device_id ?? null} mono />
          </div>

          <div>
            <p className="label">Network</p>
            {activeNics.length === 0 ? (
              <p style={{ fontSize: 11.5, color: "var(--text-tertiary)" }}>
                No active adapter was reported. The device may be offline or connected through a VPN only.
              </p>
            ) : (
              activeNics.slice(0, 4).map((nic, index) => (
                <div
                  key={`${nic.name}-${index}`}
                  style={{
                    padding: "7px 0",
                    borderTop: index === 0 ? "none" : "1px solid var(--border-subtle)",
                  }}
                >
                  <p style={{ fontSize: 11.5, fontWeight: 600 }}>{nic.name ?? "Adapter"}</p>
                  <Row label="IPv4" value={nic.ipv4?.length ? nic.ipv4.join(", ") : null} mono />
                  <Row label="MAC" value={nic.mac_address ?? null} mono />
                  <Row
                    label="Gateway"
                    value={nic.gateways?.length ? nic.gateways.join(", ") : null}
                    mono
                  />
                  <Row
                    label="DNS"
                    value={nic.dns_servers?.length ? nic.dns_servers.slice(0, 3).join(", ") : null}
                    mono
                  />
                  <Row label="Link speed" value={speed(nic.speed_bits_per_second)} />
                </div>
              ))
            )}
          </div>

          <div>
            <p className="label">Hardware details</p>
            <Row
              label="BIOS"
              value={
                hardware.bios?.version
                  ? `${hardware.bios.version}${hardware.bios.release_date ? ` · ${new Date(hardware.bios.release_date).toLocaleDateString()}` : ""}`
                  : null
              }
            />
            <Row
              label="Motherboard"
              value={
                hardware.motherboard?.model
                  ? `${hardware.motherboard.manufacturer ?? ""} ${hardware.motherboard.model}`.trim()
                  : null
              }
            />
            <Row
              label="Installed RAM"
              value={
                hardware.ram_bytes
                  ? `${gb(hardware.ram_bytes)}${
                      hardware.memory_modules?.length
                        ? ` · ${hardware.memory_modules.length} module${hardware.memory_modules.length === 1 ? "" : "s"}`
                        : ""
                    }`
                  : null
              }
            />
            <Row
              label="Up time"
              value={
                os.uptime_seconds
                  ? `${Math.floor(Number(os.uptime_seconds) / 3600)}h ${Math.round(
                      (Number(os.uptime_seconds) % 3600) / 60
                    )}m`
                  : null
              }
            />
            <Row
              label="Last boot"
              value={os.last_boot_time ? new Date(os.last_boot_time).toLocaleString() : null}
            />
            <Row
              label="Pending reboot"
              value={
                os.pending_reboot == null
                  ? null
                  : os.pending_reboot
                  ? os.pending_reboot_reasons?.length
                    ? `yes · ${os.pending_reboot_reasons[0]}`
                    : "yes"
                  : "no"
              }
            />
            <Row
              label="Battery"
              value={
                hardware.battery?.charge_percent != null
                  ? `${hardware.battery.charge_percent}%${
                      hardware.battery.status ? ` · ${hardware.battery.status.replace(/_/g, " ")}` : ""
                    }`
                  : null
              }
            />
          </div>
        </div>

        {hardware.memory_modules && hardware.memory_modules.length > 0 && (
          <div style={{ marginTop: 14 }}>
            <p className="label">Memory modules</p>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              {hardware.memory_modules.map((module, index) => (
                <span key={`${module.slot}-${index}`} className="badge badge-default" title={module.part_number ?? ""}>
                  {module.slot ?? "slot"} · {gb(module.capacity_bytes) ?? "?"}
                  {module.speed_mhz ? ` · ${module.speed_mhz} MHz` : ""}
                </span>
              ))}
            </div>
          </div>
        )}

        {hardware.gpus && hardware.gpus.length > 0 && (
          <div style={{ marginTop: 12 }}>
            <p className="label">Graphics</p>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              {hardware.gpus.map((gpu, index) => (
                <span key={`${gpu.name}-${index}`} className="badge badge-default">
                  {gpu.name}
                  {gpu.driver_version ? ` · driver ${gpu.driver_version}` : ""}
                </span>
              ))}
            </div>
          </div>
        )}

        {hardware.storage && hardware.storage.length > 0 && (
          <div style={{ marginTop: 12 }}>
            <p className="label">Physical drives</p>
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              {hardware.storage.map((disk, index) => (
                <p key={`${disk.model}-${index}`} style={{ fontSize: 11.5, color: "var(--text-secondary)" }}>
                  <strong>{disk.model ?? "Drive"}</strong>
                  {disk.size_bytes ? ` · ${gb(disk.size_bytes, 0)}` : ""}
                  {disk.media_type ? ` · ${disk.media_type}` : ""}
                  {disk.health ? ` · ${disk.health}` : ""}
                  {disk.serial_number ? (
                    <span style={{ color: "var(--text-tertiary)", fontFamily: "monospace" }}>
                      {" "}
                      · {disk.serial_number}
                    </span>
                  ) : null}
                </p>
              ))}
            </div>
          </div>
        )}
      </div>

      <DeviceAssignmentCard
        deviceId={device.id}
        initialProfile={profile}
        updatedAt={(metadata.profile_updated_at as string | undefined) ?? null}
        canManage={canManage}
      />
    </div>
  );
}
