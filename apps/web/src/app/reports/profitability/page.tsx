import { requireWorkspace } from "@/lib/auth/session";
import { toWorkspaceShellContext } from "@/lib/auth/shell-context";
import { ShellContextProvider } from "@/components/layout/ShellContextProvider";
import ProfitabilityReportsClient from "./ProfitabilityReportsClient";

export const dynamic = "force-dynamic";

export default async function ProfitabilityReportsPage() {
  const session = await requireWorkspace();
  return (
    <ShellContextProvider value={toWorkspaceShellContext(session)}>
      <ProfitabilityReportsClient />
    </ShellContextProvider>
  );
}
