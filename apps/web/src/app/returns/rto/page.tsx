import { requireWorkspace } from "@/lib/auth/session";
import { toWorkspaceShellContext } from "@/lib/auth/shell-context";
import { ShellContextProvider } from "@/components/layout/ShellContextProvider";
import RtoOverviewClient from "./RtoOverviewClient";

export const dynamic = "force-dynamic";

export default async function RtoOverviewPage() {
  const session = await requireWorkspace();
  return (
    <ShellContextProvider value={toWorkspaceShellContext(session)}>
      <RtoOverviewClient />
    </ShellContextProvider>
  );
}
