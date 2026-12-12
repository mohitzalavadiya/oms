import { notFound } from "next/navigation";
import {
  DomainNotFoundError,
  getProductById,
  listVariantCostHistory,
  listWorkspaceInventoryBalances,
} from "@oms/database";
import { requireWorkspace } from "@/lib/auth/session";
import { toWorkspaceShellContext } from "@/lib/auth/shell-context";
import {
  serializeCostHistoryEntry,
  serializeProductWithVariants,
  type SerializedProductCostHistory,
} from "@/lib/catalog/serializers";
import { serializeWorkspaceInventoryBalance } from "@/lib/inventory/serializers";
import { ShellContextProvider } from "@/components/layout/ShellContextProvider";
import ProductDetailClient from "./ProductDetailClient";

export const dynamic = "force-dynamic";

interface ProductDetailPageProps {
  params: Promise<{ productId: string }>;
}

export default async function ProductDetailPage({
  params,
}: ProductDetailPageProps) {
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

  const [balances, costEntriesByVariant] = await Promise.all([
    listWorkspaceInventoryBalances(session.tenantContext, { limit: 500 }),
    Promise.all(
      product.variants.map(async (variant) => {
        const entries = await listVariantCostHistory(
          session.tenantContext,
          variant.id
        );
        return [
          variant.id,
          entries.map(serializeCostHistoryEntry),
        ] as const;
      })
    ),
  ]);

  const variantIds = new Set(product.variants.map((v) => v.id));
  const productBalances = balances
    .filter((b) => variantIds.has(b.productVariantId))
    .map(serializeWorkspaceInventoryBalance);

  const costHistoryByVariantId: Record<string, SerializedProductCostHistory[]> =
    Object.fromEntries(costEntriesByVariant);

  return (
    <ShellContextProvider value={toWorkspaceShellContext(session)}>
      <ProductDetailClient
        product={serializeProductWithVariants(product)}
        balances={productBalances}
        costHistoryByVariantId={costHistoryByVariantId}
      />
    </ShellContextProvider>
  );
}
