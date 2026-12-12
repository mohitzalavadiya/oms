import React from "react";
import { requirePlatformAdmin } from "@/lib/auth/session";
import { toAdminShellContext } from "@/lib/auth/shell-context";
import { AdminShell } from "@/components/admin/AdminShell";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Platform Admin — OMS",
  description: "Internal Superadmin Operations & Multi-Tenant Infrastructure",
};

export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // Strict server-side authorization: only PLATFORM_ADMIN role is permitted.
  // Business Owners are redirected to /?error=forbidden
  // Unauthenticated users are redirected to /login
  const session = await requirePlatformAdmin();

  return <AdminShell shellContext={toAdminShellContext(session)}>{children}</AdminShell>;
}
