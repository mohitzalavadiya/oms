import { requirePlatformAdmin } from "@/lib/auth/session";
import { toAdminShellContext } from "@/lib/auth/shell-context";
import { ShellContextProvider } from "@/components/layout/ShellContextProvider";
import AdminAuditLogsClient from "./AdminAuditLogsClient";

export const dynamic = "force-dynamic";

export default async function AdminAuditLogsPage() {
  const session = await requirePlatformAdmin();
  return (
    <ShellContextProvider value={toAdminShellContext(session)}>
      <AdminAuditLogsClient />
    </ShellContextProvider>
  );
}
