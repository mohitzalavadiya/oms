import { getWorkspaceDashboardSummary } from "@oms/database";
import { requireWorkspace } from "@/lib/auth/session";
import { toWorkspaceShellContext } from "@/lib/auth/shell-context";
import { serializeWorkspaceDashboardSummary } from "@/lib/dashboard/serializers";
import { ShellContextProvider } from "@/components/layout/ShellContextProvider";
import DashboardOverviewClient from "./DashboardOverviewClient";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const session = await requireWorkspace();
  const summary = await getWorkspaceDashboardSummary(session.tenantContext);
  const serializedSummary = serializeWorkspaceDashboardSummary(summary);

  return (
    <ShellContextProvider value={toWorkspaceShellContext(session)}>
      <DashboardOverviewClient summary={serializedSummary} />
    </ShellContextProvider>
  );
}
