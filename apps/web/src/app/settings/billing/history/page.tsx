import { requireWorkspace } from "@/lib/auth/session";
import { toWorkspaceShellContext } from "@/lib/auth/shell-context";
import { ShellContextProvider } from "@/components/layout/ShellContextProvider";
import BillingHistoryClient from "./BillingHistoryClient";

export const dynamic = "force-dynamic";

export default async function BillingHistoryPage() {
  const session = await requireWorkspace();
  return (
    <ShellContextProvider value={toWorkspaceShellContext(session)}>
      <BillingHistoryClient />
    </ShellContextProvider>
  );
}
