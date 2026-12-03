import { requirePlatformAdmin } from "@/lib/auth/session";
import { toAdminShellContext } from "@/lib/auth/shell-context";
import { ShellContextProvider } from "@/components/layout/ShellContextProvider";
import AdminBusinessesClient from "./AdminBusinessesClient";

export const dynamic = "force-dynamic";

export default async function AdminBusinessesPage() {
  const session = await requirePlatformAdmin();
  return (
    <ShellContextProvider value={toAdminShellContext(session)}>
      <AdminBusinessesClient />
    </ShellContextProvider>
  );
}
