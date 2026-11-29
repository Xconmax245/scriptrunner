import { redirect } from "next/navigation";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { Sidebar } from "@/components/layout/Sidebar";
import { TopBar } from "@/components/layout/TopBar";
import { AOSProvider } from "@/components/layout/AOSProvider";

interface MembershipRow {
  role: string;
  organizations:
    | { id: string; name: string; slug: string }
    | { id: string; name: string; slug: string }[]
    | null;
}

interface OrganizationOption {
  id: string;
  name: string;
  slug: string;
  role: string;
}

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const supabase = await createClient();
  let user: { id: string; email?: string } | null = null;
  try {
    const { data } = await supabase.auth.getUser();
    user = data.user;
  } catch {
    // Ignore auth error
  }

  let memberships: MembershipRow[] = [];
  if (user) {
    // Resolve the signed-in user's own memberships with the server-side client.
    // The user-scoped query depends on the organization_members RLS policy; if
    // that policy is misconfigured the query fails and the layout would treat a
    // valid member as having no organization (which used to cause a redirect
    // loop). The service client bypasses RLS, and the filter below scopes it to
    // exactly the authenticated user's ID — never another tenant's data.
    const service = createServiceClient();
    const { data, error } = await service
      .from("organization_members")
      .select("organization_id, role, organizations(id, name, slug)")
      .eq("user_id", user.id)
      .order("created_at", { ascending: true });
    if (error) {
      console.error("Dashboard membership lookup failed:", error.message);
    }
    memberships = (data ?? []) as MembershipRow[];
  }

  const organizations: OrganizationOption[] = memberships
    .map((m) => {
      const org = Array.isArray(m.organizations) ? m.organizations[0] : m.organizations;
      if (!org) return null;
      return {
        id: org.id,
        name: org.name,
        slug: org.slug,
        role: m.role || "owner",
      };
    })
    .filter((o): o is OrganizationOption => Boolean(o));

  if (!user) {
    redirect("/auth/sign-in");
  }

  if (organizations.length === 0) {
    // The user is authenticated but has no organization membership. Send them
    // to a real page instead of /auth/sign-in: middleware redirects signed-in
    // users away from auth routes, which would create a redirect loop.
    redirect("/no-access?reason=no_organization");
  }

  const userEmail = user.email || "admin@scriptrunner.internal";

  return (
    <AOSProvider>
      <div
        style={{
          display: "flex",
          height: "100vh",
          overflow: "hidden",
          background: "var(--bg-base)",
        }}
      >
        <Sidebar organizations={organizations} userEmail={userEmail} />
        <div
          style={{
            flex: 1,
            display: "flex",
            flexDirection: "column",
            minWidth: 0,
            overflow: "hidden",
          }}
        >
          <TopBar />
          <main
            style={{
              flex: 1,
              overflowY: "auto",
              padding: "28px 32px",
            }}
          >
            {children}
          </main>
        </div>
      </div>
    </AOSProvider>
  );
}
