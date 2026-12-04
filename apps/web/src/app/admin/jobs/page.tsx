import { requirePlatformAdmin } from "@/lib/auth/session";
import { toAdminShellContext } from "@/lib/auth/shell-context";
import { ShellContextProvider } from "@/components/layout/ShellContextProvider";
import { listSyncJobsAdmin, listWebhookEventsAdmin } from "@oms/database";
import {
  serializeAdminSyncJob,
  serializeAdminWebhookEvent,
} from "@/lib/admin/serializers";
import AdminJobsClient from "./AdminJobsClient";

export const dynamic = "force-dynamic";

export default async function AdminJobsPage() {
  const session = await requirePlatformAdmin();
  const ctx = session.platformAdminContext;

  const [syncJobs, webhookEvents] = await Promise.all([
    listSyncJobsAdmin(ctx, { limit: 100 }),
    listWebhookEventsAdmin(ctx, { limit: 50 }),
  ]);

  return (
    <ShellContextProvider value={toAdminShellContext(session)}>
      <AdminJobsClient
        initialJobs={syncJobs.map(serializeAdminSyncJob)}
        initialWebhookEvents={webhookEvents.map(serializeAdminWebhookEvent)}
      />
    </ShellContextProvider>
  );
}
