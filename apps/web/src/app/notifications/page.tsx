import { requireWorkspace } from "@/lib/auth/session";
import { toWorkspaceShellContext } from "@/lib/auth/shell-context";
import { ShellContextProvider } from "@/components/layout/ShellContextProvider";
import NotificationCenterClient from "./NotificationCenterClient";

export const dynamic = "force-dynamic";

export default async function NotificationCenterPage() {
  const session = await requireWorkspace();
  return (
    <ShellContextProvider value={toWorkspaceShellContext(session)}>
      <NotificationCenterClient />
    </ShellContextProvider>
  );
}
