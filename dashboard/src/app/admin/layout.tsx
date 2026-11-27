import { redirect } from "next/navigation";
import Link from "next/link";
import { requireSuperAdmin } from "@/lib/auth/authorization";
import { ShieldAlert, Building2, CreditCard, LayoutDashboard, ArrowLeft, Activity } from "lucide-react";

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
    <div style={{ minHeight: "100vh", background: "#090d16", color: "#f8fafc" }}>
      {/* Top Super Admin Header */}
      <header
        style={{
          borderBottom: "1px solid rgba(239, 68, 68, 0.25)",
          background: "linear-gradient(90deg, rgba(15, 23, 42, 0.95) 0%, rgba(30, 27, 75, 0.95) 100%)",
          padding: "12px 24px",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          position: "sticky",
          top: 0,
          zIndex: 50,
          backdropFilter: "blur(8px)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 18 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                background: "rgba(239, 68, 68, 0.2)",
                color: "#f87171",
                border: "1px solid rgba(239, 68, 68, 0.4)",
                padding: "3px 8px",
                borderRadius: 4,
                fontSize: 11,
                fontWeight: 800,
                letterSpacing: "0.06em",
                textTransform: "uppercase",
              }}
            >
              <ShieldAlert style={{ width: 13, height: 13 }} /> Super Admin
            </span>
            <span style={{ fontSize: 16, fontWeight: 700, letterSpacing: "-0.01em" }}>
              ScriptRunner Platform Control
            </span>
          </div>

          <nav style={{ display: "flex", alignItems: "center", gap: 6, marginLeft: 16 }}>
            <Link
              href="/admin"
              className="btn btn-sm btn-ghost"
              style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13 }}
            >
              <LayoutDashboard style={{ width: 14, height: 14 }} /> Platform Overview
            </Link>
            <Link
              href="/admin/organizations"
              className="btn btn-sm btn-ghost"
              style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13 }}
            >
              <Building2 style={{ width: 14, height: 14 }} /> Organizations
            </Link>
            <Link
              href="/admin/subscriptions"
              className="btn btn-sm btn-ghost"
              style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13 }}
            >
              <CreditCard style={{ width: 14, height: 14 }} /> Subscriptions & Plans
            </Link>
          </nav>
        </div>

        <div>
          <Link
            href="/dashboard"
            className="btn btn-sm btn-secondary"
            style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12 }}
          >
            <ArrowLeft style={{ width: 13, height: 13 }} /> Customer Dashboard
          </Link>
        </div>
      </header>

      {/* Main Content Area */}
      <main style={{ maxWidth: 1300, margin: "0 auto", padding: "28px 24px" }}>
        {children}
      </main>
    </div>
  );
}
