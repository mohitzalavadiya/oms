import { requirePlatformAdmin } from "@/lib/auth/session";
import { toAdminShellContext } from "@/lib/auth/shell-context";
import { ShellContextProvider } from "@/components/layout/ShellContextProvider";
import { listMarketplaceAccountsAdmin } from "@oms/database";
import { serializeAdminMarketplaceAccount } from "@/lib/admin/serializers";
import AdminMarketplacesClient from "./AdminMarketplacesClient";

export const dynamic = "force-dynamic";

export default async function AdminMarketplacesPage() {
  const session = await requirePlatformAdmin();
  const accounts = await listMarketplaceAccountsAdmin(
    session.platformAdminContext,
    { limit: 100 }
  );

  return (
    <ShellContextProvider value={toAdminShellContext(session)}>
      <AdminMarketplacesClient
        initialAccounts={accounts.map(serializeAdminMarketplaceAccount)}
      />
    </ShellContextProvider>
  );
}
