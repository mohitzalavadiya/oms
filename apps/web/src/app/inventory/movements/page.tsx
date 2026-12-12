import { listInventoryMovements, listProducts } from "@oms/database";
import { requireWorkspace } from "@/lib/auth/session";
import { toWorkspaceShellContext } from "@/lib/auth/shell-context";
import { serializeInventoryMovement } from "@/lib/inventory/serializers";
import { ShellContextProvider } from "@/components/layout/ShellContextProvider";
import StockMovementsClient from "./StockMovementsClient";

export const dynamic = "force-dynamic";

export default async function StockMovementsPage() {
  const session = await requireWorkspace();
  const [movements, products] = await Promise.all([
    listInventoryMovements(session.tenantContext, { limit: 200 }),
    listProducts(session.tenantContext, { limit: 200 }),
  ]);

  const variantMetaById: Record<
    string,
    { internalSku: string; productTitle: string; productId: string }
  > = {};
  for (const p of products) {
    for (const v of p.variants) {
      variantMetaById[v.id] = {
        internalSku: v.internalSku,
        productTitle: p.title,
        productId: p.id,
      };
    }
  }

  return (
    <ShellContextProvider value={toWorkspaceShellContext(session)}>
      <StockMovementsClient
        movements={movements.map(serializeInventoryMovement)}
        variantMetaById={variantMetaById}
      />
    </ShellContextProvider>
  );
}
