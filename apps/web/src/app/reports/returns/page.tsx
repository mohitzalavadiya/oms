import { requireWorkspace } from "@/lib/auth/session";
import { toWorkspaceShellContext } from "@/lib/auth/shell-context";
import { ShellContextProvider } from "@/components/layout/ShellContextProvider";
import ReturnsReportsClient from "./ReturnsReportsClient";

export const dynamic = "force-dynamic";

export default async function ReturnsReportsPage() {
  const session = await requireWorkspace();
  return (
    <ShellContextProvider value={toWorkspaceShellContext(session)}>
      <ReturnsReportsClient />
    </ShellContextProvider>
  );
}
