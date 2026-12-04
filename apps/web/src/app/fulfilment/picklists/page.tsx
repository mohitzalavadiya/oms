import { listWorkspacePicklistBatches } from "@oms/database";
import { requireWorkspace } from "@/lib/auth/session";
import { toWorkspaceShellContext } from "@/lib/auth/shell-context";
import { serializePicklistBatch } from "@/lib/fulfilment/serializers";
import { ShellContextProvider } from "@/components/layout/ShellContextProvider";
import PicklistsClient from "./PicklistsClient";

export const dynamic = "force-dynamic";

export default async function PicklistsPage() {
  const session = await requireWorkspace();
  const batches = await listWorkspacePicklistBatches(session.tenantContext, {
    limit: 500,
  });

  return (
    <ShellContextProvider value={toWorkspaceShellContext(session)}>
      <PicklistsClient batches={batches.map(serializePicklistBatch)} />
    </ShellContextProvider>
  );
}
