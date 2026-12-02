import { redirect } from "next/navigation";
import Link from "next/link";
import { requireSuperAdmin } from "@/lib/auth/authorization";
import { Shield, Building2, CreditCard, LayoutDashboard, ArrowLeft } from "lucide-react";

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
          borderBottom: "1px solid var(--border-default)",
          background: "var(--bg-surface)",
          padding: "12px 24px",
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          position: "sticky",
          top: 0,
          zIndex: 50,
          backdropFilter: "blur(12px)",
        }}
      >
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 16 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                background: "rgba(16, 185, 129, 0.12)",
                color: "var(--status-online)",
                border: "1px solid var(--border-strong)",
                padding: "3px 8px",
                borderRadius: "var(--radius-sm)",
                fontSize: 11,
                fontWeight: 700,
                letterSpacing: "0.05em",
                textTransform: "uppercase",
              }}
            >
              <Shield style={{ width: 12, height: 12 }} /> Root Console
            </span>
            <span style={{ fontSize: 15, fontWeight: 700, letterSpacing: "-0.02em", color: "var(--text-primary)" }}>
              ScriptRunner
            </span>
          </div>

          <nav style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 4 }}>
            <Link
              href="/admin"
              className="btn btn-sm btn-ghost"
              style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12.5 }}
            >
              <LayoutDashboard style={{ width: 13, height: 13 }} /> Overview
            </Link>
            <Link
              href="/admin/organizations"
              className="btn btn-sm btn-ghost"
              style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12.5 }}
            >
              <Building2 style={{ width: 13, height: 13 }} /> Tenants
            </Link>
            <Link
              href="/admin/subscriptions"
              className="btn btn-sm btn-ghost"
              style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12.5 }}
            >
              <CreditCard style={{ width: 13, height: 13 }} /> Plans
            </Link>
          </nav>
        </div>

        <Link
          href="/dashboard"
          className="btn btn-sm btn-secondary"
          style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12 }}
        >
          <ArrowLeft style={{ width: 13, height: 13 }} /> Tenant Dashboard
        </Link>
      </header>

      <main style={{ maxWidth: 1280, margin: "0 auto", padding: "24px 20px" }}>
        {children}
      </main>
    </div>
  );
}
