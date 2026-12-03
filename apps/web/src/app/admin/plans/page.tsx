import { requirePlatformAdmin } from "@/lib/auth/session";
import { toAdminShellContext } from "@/lib/auth/shell-context";
import { ShellContextProvider } from "@/components/layout/ShellContextProvider";
import AdminPlansClient from "./AdminPlansClient";

export const dynamic = "force-dynamic";

export default async function AdminPlansPage() {
  const session = await requirePlatformAdmin();
  return (
    <ShellContextProvider value={toAdminShellContext(session)}>
      <AdminPlansClient />
    </ShellContextProvider>
  );
}
