import { redirect } from "next/navigation";
import { HttpError, requireAdmin, type AdminContext } from "@/lib/auth/authorization";

/**
 * Page-level guard for RMM screens. Unauthenticated or non-administrator users
 * never see tenant data: they are redirected to the sign-in page instead of
 * rendering service-role query results.
 */
export async function adminPageContext(nextPath: string): Promise<AdminContext> {
  try {
    return await requireAdmin();
  } catch (error) {
    // Unauthenticated users go to sign-in; authenticated users who lack admin
    // membership go to /no-access. Sending the latter to /auth/sign-in would
    // bounce them straight back here (middleware redirects signed-in users
    // away from auth pages) and cause an infinite redirect loop.
    if (error instanceof HttpError && error.status === 401) {
      redirect(`/auth/sign-in?returnUrl=${encodeURIComponent(nextPath)}`);
    }
    redirect(`/no-access?reason=admin_required&returnUrl=${encodeURIComponent(nextPath)}`);
  }
}

/**
 * Page-level guard for a specific organization. Used by detail pages that only
 * discover the owning organization after loading the record: the caller must
 * still be an owner/administrator of that exact organization.
 */
export async function adminPageContextForOrganization(
  organizationId: string,
  nextPath: string
): Promise<AdminContext> {
  try {
    return await requireAdmin(organizationId);
  } catch (error) {
    if (error instanceof HttpError && error.status === 401) {
      redirect(`/auth/sign-in?returnUrl=${encodeURIComponent(nextPath)}`);
    }
    redirect(`/no-access?reason=admin_required&returnUrl=${encodeURIComponent(nextPath)}`);
  }
}

export function formatWhen(value: string | null | undefined): string {
  if (!value) return "Never";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Unknown";
  return date.toLocaleString();
}

export function formatRelative(value: string | null | undefined): string {
  if (!value) return "Never";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Unknown";
  const seconds = Math.round((Date.now() - date.getTime()) / 1000);
  if (seconds < 60) return `${Math.max(0, seconds)}s ago`;
  if (seconds < 3600) return `${Math.round(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.round(seconds / 3600)}h ago`;
  return `${Math.round(seconds / 86400)}d ago`;
}

export function severityBadge(severity: string): string {
  if (severity === "critical") return "badge badge-error";
  if (severity === "warning") return "badge badge-warning";
  return "badge badge-default";
}

export function stateBadge(state: string): string {
  if (["succeeded", "ok", "enrolled", "online"].includes(state)) return "badge badge-online";
  if (["failed", "critical", "error", "revoked", "blocked"].includes(state)) return "badge badge-error";
  if (["warning", "reboot_required", "pending", "queued", "waiting_for_device"].includes(state)) {
    return "badge badge-warning";
  }
  return "badge badge-default";
}
