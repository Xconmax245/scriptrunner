import { createServiceClient } from "@/lib/supabase/server";
import { requireSuperAdmin } from "@/lib/auth/authorization";
import { OrganizationsManager, OrgItem } from "@/components/admin/OrganizationsManager";

export const metadata = { title: "Manage Organizations — Super Admin" };
export const dynamic = "force-dynamic";

export default async function AdminOrganizationsPage() {
  await requireSuperAdmin();
  const service = createServiceClient();

  const { data: orgs } = await service
    .from("organizations")
    .select(`
      id, name, slug, status, created_at, suspended_at, suspension_reason,
      subscriptions (
        id, device_limit, status,
        subscription_plans (name, slug, max_devices)
      )
    `)
    .order("created_at", { ascending: false });

  const initialOrgs: OrgItem[] = (orgs || []).map((o) => {
    const subscription = Array.isArray(o.subscriptions) ? o.subscriptions[0] : o.subscriptions;
    const plan = subscription
      ? Array.isArray(subscription.subscription_plans)
        ? subscription.subscription_plans[0]
        : subscription.subscription_plans
      : null;

    return {
      id: o.id,
      name: o.name,
      slug: o.slug,
      status: o.status || "active",
      created_at: o.created_at,
      suspended_at: o.suspended_at,
      suspension_reason: o.suspension_reason,
      subscriptions: subscription ? { ...subscription, subscription_plans: plan ?? null } : null,
    };
  });

  return (
    <div>
      <OrganizationsManager initialOrgs={initialOrgs} />
    </div>
  );
}
