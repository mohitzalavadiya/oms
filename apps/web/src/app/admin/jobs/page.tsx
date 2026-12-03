import { requirePlatformAdmin } from "@/lib/auth/session";
import { toAdminShellContext } from "@/lib/auth/shell-context";
import { ShellContextProvider } from "@/components/layout/ShellContextProvider";
import AdminJobsClient from "./AdminJobsClient";

export const dynamic = "force-dynamic";

export default async function AdminJobsPage() {
  const session = await requirePlatformAdmin();
  return (
    <ShellContextProvider value={toAdminShellContext(session)}>
      <AdminJobsClient />
    </ShellContextProvider>
  );
}
