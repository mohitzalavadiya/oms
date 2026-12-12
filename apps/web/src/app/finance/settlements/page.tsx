import { requireWorkspace } from "@/lib/auth/session";
import { toWorkspaceShellContext } from "@/lib/auth/shell-context";
import { ShellContextProvider } from "@/components/layout/ShellContextProvider";
import SettlementsListClient from "./SettlementsListClient";

export const dynamic = "force-dynamic";

export default async function SettlementsListPage() {
  const session = await requireWorkspace();
  return (
    <ShellContextProvider value={toWorkspaceShellContext(session)}>
      <SettlementsListClient />
    </ShellContextProvider>
  );
}
