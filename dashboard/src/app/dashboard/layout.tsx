import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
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
    try {
      const { data } = await supabase
        .from("organization_members")
        .select("organization_id, role, organizations(id, name, slug)")
        .eq("user_id", user.id)
        .order("created_at", { ascending: true });
      memberships = data ?? [];
    } catch {
      // Ignore query error
    }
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
    // The user is authenticated but has no organization membership.
    // Redirect to a "no access" page rather than fabricating a fake org.
    // This prevents client-side rendering of tenant data for unauthorized users.
    redirect("/auth/sign-in?error=no_organization");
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
