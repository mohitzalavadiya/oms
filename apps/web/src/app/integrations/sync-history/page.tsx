import { requireWorkspace } from "@/lib/auth/session";
import { toWorkspaceShellContext } from "@/lib/auth/shell-context";
import { ShellContextProvider } from "@/components/layout/ShellContextProvider";
import {
  listSyncJobDiagnostics,
  listSyncJobs,
  listWorkspaceMarketplaceConnections,
} from "@oms/database";
import { serializeSyncHistoryJob } from "@/lib/integrations/serializers";
import SyncHistoryClient from "./SyncHistoryClient";

export const dynamic = "force-dynamic";

export default async function SyncHistoryPage() {
  const session = await requireWorkspace();
  const [jobs, connections] = await Promise.all([
    listSyncJobs(session.tenantContext, { limit: 100 }),
    listWorkspaceMarketplaceConnections(session.tenantContext),
  ]);

  const accountById = new Map(
    connections.accounts.map((acct) => [
      acct.id,
      { channel: acct.channel, displayName: acct.displayName },
    ])
  );

  const diagnosticsByJobId = await listSyncJobDiagnostics(
    session.tenantContext,
    jobs.map((j) => j.id)
  );

  const serializedJobs = jobs.map((job) =>
    serializeSyncHistoryJob(
      job,
      accountById.get(job.marketplaceAccountId),
      diagnosticsByJobId[job.id] ?? null
    )
  );

  return (
    <ShellContextProvider value={toWorkspaceShellContext(session)}>
      <SyncHistoryClient jobs={serializedJobs} />
    </ShellContextProvider>
  );
}
