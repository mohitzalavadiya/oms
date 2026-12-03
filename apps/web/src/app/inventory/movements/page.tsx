import { requireWorkspace } from "@/lib/auth/session";
import { toWorkspaceShellContext } from "@/lib/auth/shell-context";
import { ShellContextProvider } from "@/components/layout/ShellContextProvider";
import StockMovementsClient from "./StockMovementsClient";

export const dynamic = "force-dynamic";

export default async function StockMovementsPage() {
  const session = await requireWorkspace();
  return (
    <ShellContextProvider value={toWorkspaceShellContext(session)}>
      <StockMovementsClient />
    </ShellContextProvider>
  );
}
