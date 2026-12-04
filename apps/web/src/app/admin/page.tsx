import { requirePlatformAdmin } from "@/lib/auth/session";
import { toAdminShellContext } from "@/lib/auth/shell-context";
import { ShellContextProvider } from "@/components/layout/ShellContextProvider";
import {
  listAuditLogsAdmin,
  listBusinessesAdmin,
  listMarketplaceAccountsAdmin,
  listSyncJobsAdmin,
  listWebhookEventsAdmin,
} from "@oms/database";
import {
  serializeAdminAuditLog,
  serializeAdminBusinessSummary,
  serializeAdminMarketplaceAccount,
  serializeAdminSyncJob,
  serializeAdminWebhookEvent,
} from "@/lib/admin/serializers";
import AdminDashboardClient from "./AdminDashboardClient";

export const dynamic = "force-dynamic";

export default async function AdminOverviewPage() {
  const session = await requirePlatformAdmin();
  const ctx = session.platformAdminContext;

  const [businesses, marketplaceAccounts, syncJobs, webhookEvents, auditLogs] =
    await Promise.all([
      listBusinessesAdmin(ctx, { limit: 100 }),
      listMarketplaceAccountsAdmin(ctx, { limit: 100 }),
      listSyncJobsAdmin(ctx, { limit: 100 }),
      listWebhookEventsAdmin(ctx, { limit: 50 }),
      listAuditLogsAdmin(ctx, { limit: 10 }),
    ]);

  return (
    <ShellContextProvider value={toAdminShellContext(session)}>
      <AdminDashboardClient
        businesses={businesses.map(serializeAdminBusinessSummary)}
        marketplaceAccounts={marketplaceAccounts.map(serializeAdminMarketplaceAccount)}
        syncJobs={syncJobs.map(serializeAdminSyncJob)}
        webhookEvents={webhookEvents.map(serializeAdminWebhookEvent)}
        recentAuditLogs={auditLogs.map(serializeAdminAuditLog)}
      />
    </ShellContextProvider>
  );
}
