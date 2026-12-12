import { notFound } from "next/navigation";
import { DomainNotFoundError, getProductById } from "@oms/database";
import { requireWorkspace } from "@/lib/auth/session";
import { toWorkspaceShellContext } from "@/lib/auth/shell-context";
import { serializeProductWithVariants } from "@/lib/catalog/serializers";
import { ShellContextProvider } from "@/components/layout/ShellContextProvider";
import EditProductClient from "./EditProductClient";

export const dynamic = "force-dynamic";

interface EditProductPageProps {
  params: Promise<{ productId: string }>;
}

export default async function EditProductPage({ params }: EditProductPageProps) {
  const session = await requireWorkspace();
  const { productId } = await params;

  let product;
  try {
    product = await getProductById(session.tenantContext, productId);
  } catch (err: unknown) {
    if (err instanceof DomainNotFoundError) {
      notFound();
    }
    throw err;
  }

  return (
    <ShellContextProvider value={toWorkspaceShellContext(session)}>
      <EditProductClient product={serializeProductWithVariants(product)} />
    </ShellContextProvider>
  );
}
