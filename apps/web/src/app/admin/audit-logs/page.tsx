import { requirePlatformAdmin } from "@/lib/auth/session";
import { toAdminShellContext } from "@/lib/auth/shell-context";
import { ShellContextProvider } from "@/components/layout/ShellContextProvider";
import { listAuditLogsAdmin } from "@oms/database";
import { serializeAdminAuditLog } from "@/lib/admin/serializers";
import AdminAuditLogsClient from "./AdminAuditLogsClient";

export const dynamic = "force-dynamic";

export default async function AdminAuditLogsPage() {
  const session = await requirePlatformAdmin();
  const logs = await listAuditLogsAdmin(session.platformAdminContext, {
    limit: 100,
  });

  return (
    <ShellContextProvider value={toAdminShellContext(session)}>
      <AdminAuditLogsClient initialLogs={logs.map(serializeAdminAuditLog)} />
    </ShellContextProvider>
  );
}
