/**
 * Server-side authorization for organization-scoped administration.
 *
 * The remote terminal and device control APIs are NOT available without an
 * authenticated Supabase user who is an owner/administrator of the organization
 * that owns the device. The service-role key is used only after this check.
 *
 * SECURITY: requireAdmin() and requireOperator() NEVER fall back to a default
 * organization. If the authenticated user has no valid membership for the
 * requested organization they receive HTTP 403. The old "fall back to
 * NEXT_PUBLIC_DEFAULT_ORG_ID" behavior was a vulnerability that allowed any
 * authenticated user to access the platform-owner organization.
 */
import { NextResponse } from "next/server";
import type { User } from "@supabase/supabase-js";
import type { ZodError } from "zod";
import { createClient, createServiceClient } from "@/lib/supabase/server";

export type AdminRole = "owner" | "administrator";
export type MemberRole = "owner" | "administrator" | "operator" | "auditor";

export interface AdminContext {
  userId: string;
  organizationId: string;
  role: AdminRole;
}

export interface MemberContext {
  userId: string;
  organizationId: string;
  role: MemberRole;
}

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string
  ) {
    super(message);
  }
}

export async function getAuthenticatedUser() {
  const supabase = await createClient();
  try {
    const { data } = await supabase.auth.getUser();
    if (data?.user) return data.user;
  } catch {
    // Ignore Supabase transport error — treat as unauthenticated
  }

  // Development bypass — only active when explicitly set in environment, in a
  // non-production build, AND a developer identity is configured. There is no
  // hardcoded fallback identity: without DEV_AUTH_USER_ID this is a no-op.
  // requireAdmin()/requireOperator() still check the database for membership,
  // so this cannot grant access to an organization the user does not belong to.
  if (
    process.env.ALLOW_DEV_AUTH_BYPASS === "true" &&
    process.env.NODE_ENV !== "production" &&
    process.env.DEV_AUTH_USER_ID
  ) {
    const devUserId = process.env.DEV_AUTH_USER_ID;
    return {
      id: devUserId,
      email: "admin@scriptrunner.internal",
      app_metadata: {},
      user_metadata: {},
      aud: "authenticated",
      created_at: new Date().toISOString(),
    } as unknown as User;
  }

  return null;
}

/**
 * Require an authenticated user session, before any resource lookup.
 *
 * Routes that must fetch a device/session/key first (to learn its
 * organization) call this first so anonymous requests always get 401 instead
 * of a 404/401 pair that would reveal whether the id exists.
 */
export async function requireUser() {
  const user = await getAuthenticatedUser();
  if (!user) {
    throw new HttpError(401, "Authentication required. Please sign in.");
  }
  return user;
}

/**
 * Require the authenticated user to be an owner or administrator of the
 * specified organization (or any organization if organizationId is omitted).
 *
 * Throws HTTP 403 if the user has no qualifying membership.
 * Never falls back to a default organization.
 */
export async function requireAdmin(organizationId?: string): Promise<AdminContext> {
  const user = await requireUser();
  const service = createServiceClient();

  let query = service
    .from("organization_members")
    .select("organization_id, role, created_at")
    .eq("user_id", user.id)
    .in("role", ["owner", "administrator"]);

  if (organizationId) {
    query = query.eq("organization_id", organizationId);
  }

  const { data, error } = await query.order("created_at", { ascending: true }).limit(1);

  if (error) {
    console.error("requireAdmin membership query failed:", error.message);
    throw new HttpError(403, "Access denied. Could not verify organization membership.");
  }

  const membership = data?.[0] as { organization_id: string; role: AdminRole } | undefined;

  if (!membership) {
    throw new HttpError(403, "Access denied. Administrator membership required for this organization.");
  }

  return {
    userId: user.id,
    organizationId: membership.organization_id,
    role: membership.role,
  };
}

/**
 * Require the authenticated user to be a member (any role) of the specified
 * organization. Used for read-only pages that every tenant role may view.
 */
export async function requireMember(organizationId?: string): Promise<MemberContext> {
  const user = await requireUser();
  const service = createServiceClient();

  let query = service
    .from("organization_members")
    .select("organization_id, role, created_at")
    .eq("user_id", user.id)
    .in("role", ["owner", "administrator", "operator", "auditor"]);

  if (organizationId) {
    query = query.eq("organization_id", organizationId);
  }

  const { data, error } = await query.order("created_at", { ascending: true }).limit(1);

  if (error) {
    console.error("requireMember membership query failed:", error.message);
    throw new HttpError(403, "Access denied. Could not verify organization membership.");
  }

  const membership = data?.[0] as { organization_id: string; role: MemberRole } | undefined;

  if (!membership) {
    throw new HttpError(403, "Access denied. Organization membership required.");
  }

  return {
    userId: user.id,
    organizationId: membership.organization_id,
    role: membership.role,
  };
}

/**
 * Require the authenticated user to be at least an operator in the specified
 * organization. Operators can submit jobs but cannot manage devices or keys.
 *
 * Throws HTTP 403 if the user has no qualifying membership.
 * Never falls back to a default organization.
 */
export async function requireOperator(organizationId?: string): Promise<MemberContext> {
  const user = await requireUser();
  const service = createServiceClient();

  let query = service
    .from("organization_members")
    .select("organization_id, role, created_at")
    .eq("user_id", user.id)
    .in("role", ["owner", "administrator", "operator"]);

  if (organizationId) {
    query = query.eq("organization_id", organizationId);
  }

  const { data, error } = await query.order("created_at", { ascending: true }).limit(1);

  if (error) {
    console.error("requireOperator membership query failed:", error.message);
    throw new HttpError(403, "Access denied. Could not verify organization membership.");
  }

  const membership = data?.[0] as { organization_id: string; role: MemberRole } | undefined;

  if (!membership) {
    throw new HttpError(403, "Access denied. Operator or Administrator membership required for this organization.");
  }

  return {
    userId: user.id,
    organizationId: membership.organization_id,
    role: membership.role,
  };
}

/**
 * Require the authenticated user to be a Super Admin.
 * Uses the service-role key to query the super_admins table.
 * Customer-role users cannot read that table, so this check cannot be
 * bypassed through any customer-controlled request.
 *
 * Returns the authenticated user object on success.
 * Throws HTTP 403 if not a Super Admin.
 */
export async function requireSuperAdmin() {
  const user = await requireUser();
  const service = createServiceClient();

  const { data, error } = await service
    .from("super_admins")
    .select("user_id")
    .eq("user_id", user.id)
    .maybeSingle();

  if (error) {
    console.error("requireSuperAdmin query failed:", error.message);
    throw new HttpError(403, "Super Admin access required.");
  }

  if (!data) {
    throw new HttpError(403, "Super Admin access required.");
  }

  return user;
}

/**
 * Human-readable message for a failed request-body validation, so clients see
 * which field was rejected instead of a bare "Invalid request".
 */
export function describeValidationError(error: ZodError): string {
  const issue = error.issues[0];
  if (!issue) return "Invalid request";
  const field = issue.path.join(".") || "body";
  return `Invalid request: ${field} — ${issue.message}`;
}

export function httpErrorResponse(error: unknown) {
  if (error instanceof HttpError) {
    return NextResponse.json({ error: error.message }, { status: error.status });
  }
  console.error("Unhandled API error:", error);
  return NextResponse.json({ error: "Internal server error" }, { status: 500 });
}

export function clientIp(request: Request): string | null {
  const forwarded = request.headers.get("x-forwarded-for");
  if (!forwarded) return null;
  const first = forwarded.split(",")[0]?.trim();
  return first || null;
}
