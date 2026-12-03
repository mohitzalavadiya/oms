import { requireWorkspace } from "@/lib/auth/session";
import { toWorkspaceShellContext } from "@/lib/auth/shell-context";
import { ShellContextProvider } from "@/components/layout/ShellContextProvider";
import SalesReportClient from "./SalesReportClient";

export const dynamic = "force-dynamic";

export default async function SalesReportPage() {
  const session = await requireWorkspace();
  return (
    <ShellContextProvider value={toWorkspaceShellContext(session)}>
      <SalesReportClient />
    </ShellContextProvider>
  );
}
