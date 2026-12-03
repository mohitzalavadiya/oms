import { requirePlatformAdmin } from "@/lib/auth/session";
import { toAdminShellContext } from "@/lib/auth/shell-context";
import { ShellContextProvider } from "@/components/layout/ShellContextProvider";
import AdminMarketplacesClient from "./AdminMarketplacesClient";

export const dynamic = "force-dynamic";

export default async function AdminMarketplacesPage() {
  const session = await requirePlatformAdmin();
  return (
    <ShellContextProvider value={toAdminShellContext(session)}>
      <AdminMarketplacesClient />
    </ShellContextProvider>
  );
}
