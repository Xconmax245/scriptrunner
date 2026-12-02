import { redirect } from "next/navigation";
import Link from "next/link";
import { requireSuperAdmin } from "@/lib/auth/authorization";
import { Shield, ArrowLeft } from "lucide-react";
import { AdminNav } from "@/components/admin/AdminNav";

export const dynamic = "force-dynamic";

export default async function SuperAdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  try {
    await requireSuperAdmin();
  } catch {
    redirect("/dashboard?error=Super+Admin+access+required");
  }

  return (
    <div style={{ minHeight: "100vh", background: "var(--bg-base)", color: "var(--text-primary)" }}>
      <header
        style={{
          borderBottom: "1px solid var(--border-subtle)",
          background: "rgba(10, 13, 11, 0.86)",
          backdropFilter: "blur(14px) saturate(140%)",
          position: "sticky",
          top: 0,
          zIndex: 50,
        }}
      >
        <div
          style={{
            maxWidth: 1320,
            margin: "0 auto",
            padding: "10px 20px",
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
          }}
        >
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 18 }}>
            <Link
              href="/admin"
              style={{ display: "flex", alignItems: "center", gap: 10, textDecoration: "none", color: "inherit" }}
            >
              <span
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  width: 30,
                  height: 30,
                  borderRadius: 9,
                  background: "rgba(16, 185, 129, 0.12)",
                  border: "1px solid var(--border-default)",
                  color: "var(--status-online)",
                }}
              >
                <Shield size={15} />
              </span>
              <span style={{ display: "flex", flexDirection: "column", lineHeight: 1.15 }}>
                <span style={{ fontSize: 13.5, fontWeight: 700, letterSpacing: "-0.01em" }}>ScriptRunner</span>
                <span
                  style={{
                    fontSize: 10,
                    fontWeight: 600,
                    letterSpacing: "0.09em",
                    textTransform: "uppercase",
                    color: "var(--text-tertiary)",
                  }}
                >
                  Root Console
                </span>
              </span>
            </Link>

            <AdminNav />
          </div>

          <Link href="/dashboard" className="btn btn-secondary btn-sm">
            <ArrowLeft size={13} /> Tenant Dashboard
          </Link>
        </div>
      </header>

      <main style={{ maxWidth: 1320, margin: "0 auto", padding: "20px 20px 40px" }}>{children}</main>
    </div>
  );
}
