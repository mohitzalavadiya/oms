import { requireWorkspace } from "@/lib/auth/session";
import { toWorkspaceShellContext } from "@/lib/auth/shell-context";
import { ShellContextProvider } from "@/components/layout/ShellContextProvider";
import InventoryReportsClient from "./InventoryReportsClient";

export const dynamic = "force-dynamic";

export default async function InventoryReportsPage() {
  const session = await requireWorkspace();
  return (
    <ShellContextProvider value={toWorkspaceShellContext(session)}>
      <InventoryReportsClient />
    </ShellContextProvider>
  );
}
