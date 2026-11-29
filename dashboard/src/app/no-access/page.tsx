import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { ShieldAlert } from "lucide-react";

export const metadata = { title: "Access required" };
export const dynamic = "force-dynamic";

async function signOut() {
  "use server";
  const supabase = await createClient();
  await supabase.auth.signOut();
  redirect("/auth/sign-in");
}

export default async function NoAccessPage({
  searchParams,
}: {
  searchParams: Promise<{ reason?: string; returnUrl?: string }>;
}) {
  const { reason } = await searchParams;
  const supabase = await createClient();
  let email: string | null = null;

  try {
    const { data } = await supabase.auth.getUser();
    if (!data.user) {
      redirect("/auth/sign-in");
    }
    email = data.user.email ?? null;
  } catch {
    redirect("/auth/sign-in");
  }

  const message =
    reason === "admin_required"
      ? "Your account does not have administrator access to this organization."
      : "Your account is signed in, but it is not linked to an organization yet. Ask an administrator to invite you, then sign in again.";

  return (
    <div
      style={{
        minHeight: "100vh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "32px 24px",
        background: "#0a0a0a",
      }}
    >
      <div
        className="card"
        style={{
          width: "100%",
          maxWidth: 440,
          padding: "28px 28px 24px",
          display: "flex",
          flexDirection: "column",
          gap: 14,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <ShieldAlert style={{ width: 18, height: 18, color: "var(--status-warning)" }} />
          <h1 style={{ fontSize: 17, fontWeight: 600, color: "var(--text-primary)" }}>
            Organization access required
          </h1>
        </div>

        <p style={{ fontSize: 13, lineHeight: 1.6, color: "var(--text-secondary)" }}>
          {message}
        </p>

        {email && (
          <p
            style={{
              fontSize: 12,
              color: "var(--text-tertiary)",
              fontFamily: "monospace",
              overflowWrap: "anywhere",
            }}
          >
            Signed in as {email}
          </p>
        )}

        <form action={signOut} style={{ marginTop: 6 }}>
          <button type="submit" className="btn btn-secondary">
            Sign out
          </button>
        </form>
      </div>
    </div>
  );
}
