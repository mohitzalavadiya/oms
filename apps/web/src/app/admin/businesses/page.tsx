import { requirePlatformAdmin } from "@/lib/auth/session";
import { toAdminShellContext } from "@/lib/auth/shell-context";
import { ShellContextProvider } from "@/components/layout/ShellContextProvider";
import { listBusinessesAdmin } from "@oms/database";
import { serializeAdminBusinessSummary } from "@/lib/admin/serializers";
import AdminBusinessesClient from "./AdminBusinessesClient";

export const dynamic = "force-dynamic";

export default async function AdminBusinessesPage() {
  const session = await requirePlatformAdmin();
  const businesses = await listBusinessesAdmin(session.platformAdminContext, {
    limit: 100,
  });

  return (
    <ShellContextProvider value={toAdminShellContext(session)}>
      <AdminBusinessesClient
        initialBusinesses={businesses.map(serializeAdminBusinessSummary)}
      />
    </ShellContextProvider>
  );
}
