import { requirePlatformAdmin } from "@/lib/auth/session";
import { toAdminShellContext } from "@/lib/auth/shell-context";
import { ShellContextProvider } from "@/components/layout/ShellContextProvider";
import AdminSettingsClient from "./AdminSettingsClient";

export const dynamic = "force-dynamic";

export default async function AdminSettingsPage() {
  const session = await requirePlatformAdmin();
  return (
    <ShellContextProvider value={toAdminShellContext(session)}>
      <AdminSettingsClient />
    </ShellContextProvider>
  );
}
