"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Building2, CreditCard, LayoutDashboard } from "lucide-react";

const items = [
  { href: "/admin", label: "Overview", icon: LayoutDashboard },
  { href: "/admin/organizations", label: "Tenants", icon: Building2 },
  { href: "/admin/subscriptions", label: "Plans", icon: CreditCard },
];

export function AdminNav() {
  const pathname = usePathname();

  return (
    <nav
      style={{
        display: "flex",
        alignItems: "center",
        gap: 2,
        padding: 3,
        borderRadius: 10,
        border: "1px solid var(--border-subtle)",
        background: "rgba(255, 255, 255, 0.02)",
      }}
    >
      {items.map(({ href, label, icon: Icon }) => {
        const active = href === "/admin" ? pathname === "/admin" : pathname.startsWith(href);
        return (
          <Link
            key={href}
            href={href}
            aria-current={active ? "page" : undefined}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              padding: "6px 12px",
              borderRadius: 8,
              fontSize: 12.5,
              fontWeight: active ? 600 : 500,
              textDecoration: "none",
              color: active ? "var(--text-primary)" : "var(--text-tertiary)",
              background: active ? "var(--bg-overlay)" : "transparent",
              border: `1px solid ${active ? "var(--border-default)" : "transparent"}`,
              transition: "color 150ms ease, background 150ms ease, border-color 150ms ease",
            }}
          >
            <Icon size={13} />
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
