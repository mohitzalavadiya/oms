import { requireWorkspace } from "@/lib/auth/session";
import { toWorkspaceShellContext } from "@/lib/auth/shell-context";
import { ShellContextProvider } from "@/components/layout/ShellContextProvider";
import SyncHistoryClient from "./SyncHistoryClient";

export const dynamic = "force-dynamic";

export default async function SyncHistoryPage() {
  const session = await requireWorkspace();
  return (
    <ShellContextProvider value={toWorkspaceShellContext(session)}>
      <SyncHistoryClient />
    </ShellContextProvider>
  );
}
