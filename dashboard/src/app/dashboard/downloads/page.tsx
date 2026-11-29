import { createServiceClient } from "@/lib/supabase/server";
import { adminPageContext } from "@/lib/rmm/page-auth";
import { DownloadsManager, EnrollmentKeyItem } from "@/components/downloads/DownloadsManager";
import { PageTransition } from "@/components/layout/PageTransition";

export const metadata = { title: "Agent Downloads" };
export const dynamic = "force-dynamic";

export default async function DownloadsPage() {
  const admin = await adminPageContext("/dashboard/downloads");
  const supabase = createServiceClient();

  // 1. Fetch Organization
  const { data: org } = await supabase
    .from("organizations")
    .select("id, name, slug")
    .eq("id", admin.organizationId)
    .single();

  // 2. Fetch Subscription
  const { data: sub } = await supabase
    .from("subscriptions")
    .select("device_limit, status, subscription_plans(name)")
    .eq("organization_id", admin.organizationId)
    .maybeSingle();

  const planName =
    (sub?.subscription_plans as { name?: string } | null)?.name || "Enterprise";
  const deviceLimit = sub?.device_limit || 10000;

  // 3. Count Enrolled Devices
  const { count: enrolledCount } = await supabase
    .from("devices")
    .select("id", { count: "exact", head: true })
    .eq("organization_id", admin.organizationId)
    .eq("enrollment_status", "enrolled");

  // 4. Fetch Enrollment Keys
  const { data: keysData } = await supabase
    .from("organization_enrollment_keys")
    .select("id, name, key_prefix, created_at, expires_at, revoked_at, last_used_at, use_count, max_enrollments")
    .eq("organization_id", admin.organizationId)
    .order("created_at", { ascending: false });

  const initialKeys: EnrollmentKeyItem[] = (keysData || []).map((k) => ({
    id: k.id,
    name: k.name,
    key_prefix: k.key_prefix,
    created_at: k.created_at,
    expires_at: k.expires_at,
    revoked_at: k.revoked_at,
    last_used_at: k.last_used_at,
    use_count: k.use_count || 0,
    max_enrollments: k.max_enrollments,
  }));

  return (
    <PageTransition>
      <div style={{ maxWidth: 1200, margin: "0 auto" }}>
        <DownloadsManager
          organizationId={admin.organizationId}
          organizationName={org?.name || "Organization"}
          initialKeys={initialKeys}
          deviceCount={enrolledCount || 0}
          deviceLimit={deviceLimit}
          planName={planName}
        />
      </div>
    </PageTransition>
  );
}
