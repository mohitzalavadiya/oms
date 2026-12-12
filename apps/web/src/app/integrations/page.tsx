import { requireWorkspace } from "@/lib/auth/session";
import { toWorkspaceShellContext } from "@/lib/auth/shell-context";
import { ShellContextProvider } from "@/components/layout/ShellContextProvider";
import {
  getMeeshoManualImportProfile,
  listWorkspaceMarketplaceConnections,
} from "@oms/database";
import { serializeMarketplaceConnectionAccount } from "@/lib/integrations/serializers";
import { serializeMeeshoManualProfile } from "@/lib/integrations/meesho-handlers";
import IntegrationsClient from "./IntegrationsClient";

export const dynamic = "force-dynamic";

export default async function IntegrationsPage() {
  const session = await requireWorkspace();
  const [data, meeshoProfile] = await Promise.all([
    listWorkspaceMarketplaceConnections(session.tenantContext),
    getMeeshoManualImportProfile(session.tenantContext),
  ]);
  const serializedAccounts = data.accounts.map(serializeMarketplaceConnectionAccount);

  return (
    <ShellContextProvider value={toWorkspaceShellContext(session)}>
      <IntegrationsClient
        accounts={serializedAccounts}
        channelCapabilities={[...data.channelCapabilities]}
        meeshoProfile={
          meeshoProfile ? serializeMeeshoManualProfile(meeshoProfile) : null
        }
      />
    </ShellContextProvider>
  );
}
