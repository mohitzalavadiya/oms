import { requireWorkspace } from "@/lib/auth/session";
import { toWorkspaceShellContext } from "@/lib/auth/shell-context";
import { ShellContextProvider } from "@/components/layout/ShellContextProvider";
import EditProductClient from "./EditProductClient";

export const dynamic = "force-dynamic";

interface EditProductPageProps {
  params: Promise<{ productId: string }>;
}

export default async function EditProductPage({ params }: EditProductPageProps) {
  const session = await requireWorkspace();
  const { productId } = await params;

  return (
    <ShellContextProvider value={toWorkspaceShellContext(session)}>
      <EditProductClient productId={productId} />
    </ShellContextProvider>
  );
}
