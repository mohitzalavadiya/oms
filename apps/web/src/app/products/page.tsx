import {
  listProducts,
  listWorkspaceInventoryBalances,
} from "@oms/database";
import { requireWorkspace } from "@/lib/auth/session";
import { toWorkspaceShellContext } from "@/lib/auth/shell-context";
import { serializeProductWithVariants } from "@/lib/catalog/serializers";
import { ShellContextProvider } from "@/components/layout/ShellContextProvider";
import ProductsClient from "./ProductsClient";

export const dynamic = "force-dynamic";

export default async function ProductsPage() {
  const session = await requireWorkspace();
  const [products, balances] = await Promise.all([
    listProducts(session.tenantContext, { limit: 200 }),
    listWorkspaceInventoryBalances(session.tenantContext, { limit: 500 }),
  ]);

  const sellableByProductId: Record<string, number> = {};
  for (const bal of balances) {
    sellableByProductId[bal.productVariant.productId] =
      (sellableByProductId[bal.productVariant.productId] ?? 0) + bal.sellableQty;
  }

  return (
    <ShellContextProvider value={toWorkspaceShellContext(session)}>
      <ProductsClient
        products={products.map(serializeProductWithVariants)}
        sellableByProductId={sellableByProductId}
      />
    </ShellContextProvider>
  );
}
