import { requireWorkspace } from "@/lib/auth/session";
import { toWorkspaceShellContext } from "@/lib/auth/shell-context";
import { ShellContextProvider } from "@/components/layout/ShellContextProvider";
import SubscriptionBillingClient from "./SubscriptionBillingClient";

export const dynamic = "force-dynamic";

export default async function SubscriptionBillingPage() {
  const session = await requireWorkspace();
  return (
    <ShellContextProvider value={toWorkspaceShellContext(session)}>
      <SubscriptionBillingClient />
    </ShellContextProvider>
  );
}
