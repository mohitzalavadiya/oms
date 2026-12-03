import { requireWorkspace } from "@/lib/auth/session";
import { toWorkspaceShellContext } from "@/lib/auth/shell-context";
import { ShellContextProvider } from "@/components/layout/ShellContextProvider";
import ProductReportsClient from "./ProductReportsClient";

export const dynamic = "force-dynamic";

export default async function ProductReportsPage() {
  const session = await requireWorkspace();
  return (
    <ShellContextProvider value={toWorkspaceShellContext(session)}>
      <ProductReportsClient />
    </ShellContextProvider>
  );
}
