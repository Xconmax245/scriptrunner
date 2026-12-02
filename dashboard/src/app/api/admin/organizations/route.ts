import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { requireSuperAdmin, httpErrorResponse } from "@/lib/auth/authorization";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await requireSuperAdmin();
    const service = createServiceClient();

    const { data: orgs, error } = await service
      .from("organizations")
      .select(`
        id, name, slug, status, suspended_at, suspension_reason, created_at,
        subscriptions (
          id, plan_id, status, device_limit,
          subscription_plans (id, name, slug, max_devices)
        )
      `)
      .order("created_at", { ascending: false });

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ organizations: orgs ?? [] });
  } catch (error) {
    return httpErrorResponse(error);
  }
}

export async function POST(req: NextRequest) {
  try {
    const adminUser = await requireSuperAdmin();
    const body = await req.json().catch(() => ({}));
    const { action } = body;
    const service = createServiceClient();

    if (action === "create") {
      const { name, slug, plan_slug = "pro", device_limit, owner_email, owner_password } = body;
      if (!name || !slug) {
        return NextResponse.json({ error: "Organization name and slug are required" }, { status: 400 });
      }
      if (owner_email && (!owner_password || String(owner_password).length < 8)) {
        return NextResponse.json({ error: "Client password must be at least 8 characters" }, { status: 400 });
      }

      // Check plan
      const { data: plan } = await service
        .from("subscription_plans")
        .select("id, max_devices")
        .eq("slug", plan_slug)
        .maybeSingle();

      const finalLimit = device_limit || plan?.max_devices || 50;

      // Create org
      const { data: org, error: orgErr } = await service
        .from("organizations")
        .insert({
          name: name.trim(),
          slug: slug.trim().toLowerCase(),
          status: "active",
        })
        .select("id, name, slug")
        .single();

      if (orgErr || !org) {
        return NextResponse.json({ error: orgErr?.message || "Failed to create organization" }, { status: 400 });
      }

      // Create subscription
      if (plan) {
        await service.from("subscriptions").insert({
          organization_id: org.id,
          plan_id: plan.id,
          status: "active",
          device_limit: finalLimit,
          current_period_start: new Date().toISOString(),
          current_period_end: new Date(Date.now() + 365 * 24 * 3600 * 1000).toISOString(),
        });
      }

      // Create organization settings
      await service.from("organization_settings").insert({
        organization_id: org.id,
        auto_authorize_devices: true,
      });

      // Add super admin as owner so it can be managed
      await service.from("organization_members").insert({
        organization_id: org.id,
        user_id: adminUser.id,
        role: "owner",
      });

      let provisionedUser: { id: string; email: string } | null = null;
      if (owner_email) {
        const cleanEmail = String(owner_email).trim().toLowerCase();
        let targetUserId: string | null = null;

        const { data: createdUser, error: userErr } = await service.auth.admin.createUser({
          email: cleanEmail,
          password: String(owner_password),
          email_confirm: true,
        });

        if (createdUser?.user) {
          targetUserId = createdUser.user.id;
        } else if (userErr?.message?.toLowerCase().includes("already")) {
          const { data: listed } = await service.auth.admin.listUsers({ perPage: 1000 });
          const existing = listed?.users?.find((u) => u.email?.toLowerCase() === cleanEmail);
          if (existing) {
            targetUserId = existing.id;
          }
        }

        if (!targetUserId) {
          return NextResponse.json(
            { error: `Organization created, but client login failed: ${userErr?.message || "Unknown error"}` },
            { status: 400 }
          );
        }

        await service.from("organization_members").upsert(
          {
            organization_id: org.id,
            user_id: targetUserId,
            role: "owner",
          },
          { onConflict: "organization_id,user_id" }
        );
        provisionedUser = { id: targetUserId, email: cleanEmail };
      }

      // Audit event
      await service.from("audit_events").insert({
        organization_id: org.id,
        actor_type: "super_admin",
        actor_id: adminUser.id,
        action: "organization.created",
        target_type: "organization",
        target_id: org.id,
        metadata: {
          name: org.name,
          slug: org.slug,
          plan: plan_slug,
          device_limit: finalLimit,
          client_email: provisionedUser?.email ?? null,
        },
      });

      return NextResponse.json(
        { success: true, organization: org, client_user: provisionedUser },
        { status: 201 }
      );
    }

    if (action === "update_status") {
      const { organization_id, status, reason } = body;
      if (!organization_id || !["active", "suspended"].includes(status)) {
        return NextResponse.json({ error: "Invalid organization ID or status" }, { status: 400 });
      }

      const { error } = await service
        .from("organizations")
        .update({
          status,
          suspended_at: status === "suspended" ? new Date().toISOString() : null,
          suspended_by: status === "suspended" ? adminUser.id : null,
          suspension_reason: status === "suspended" ? reason || "Suspended by Super Admin" : null,
        })
        .eq("id", organization_id);

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 500 });
      }

      await service.from("audit_events").insert({
        organization_id,
        actor_type: "super_admin",
        actor_id: adminUser.id,
        action: status === "suspended" ? "organization.suspended" : "organization.activated",
        target_type: "organization",
        target_id: organization_id,
        metadata: { reason },
      });

      return NextResponse.json({ success: true });
    }

    if (action === "update_limit") {
      const { organization_id, device_limit } = body;
      const limit = Number(device_limit);
      if (!organization_id || !Number.isInteger(limit) || limit < 1) {
        return NextResponse.json({ error: "Valid organization ID and device limit are required" }, { status: 400 });
      }

      const { error } = await service
        .from("subscriptions")
        .update({ device_limit: limit, updated_at: new Date().toISOString() })
        .eq("organization_id", organization_id);

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 500 });
      }

      await service.from("audit_events").insert({
        organization_id,
        actor_type: "super_admin",
        actor_id: adminUser.id,
        action: "organization.device_limit_updated",
        target_type: "subscription",
        target_id: organization_id,
        metadata: { new_device_limit: limit },
      });

      return NextResponse.json({ success: true });
    }

    return NextResponse.json({ error: "Unsupported action" }, { status: 400 });
  } catch (error) {
    return httpErrorResponse(error);
  }
}
