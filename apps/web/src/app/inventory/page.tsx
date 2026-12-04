import {
  getWorkspaceWarehouse,
  listProducts,
  listWorkspaceInventoryBalances,
} from "@oms/database";
import { requireWorkspace } from "@/lib/auth/session";
import { toWorkspaceShellContext } from "@/lib/auth/shell-context";
import {
  serializeWarehouse,
  serializeWorkspaceInventoryBalance,
} from "@/lib/inventory/serializers";
import { ShellContextProvider } from "@/components/layout/ShellContextProvider";
import InventoryClient from "./InventoryClient";

export const dynamic = "force-dynamic";

export default async function InventoryPage() {
  const session = await requireWorkspace();
  const [warehouse, balances, products] = await Promise.all([
    getWorkspaceWarehouse(session.tenantContext),
    listWorkspaceInventoryBalances(session.tenantContext, { limit: 500 }),
    listProducts(session.tenantContext, { limit: 200 }),
  ]);

  const variantOptions = products.flatMap((p) =>
    p.variants.map((v) => ({
      id: v.id,
      internalSku: v.internalSku,
      title: v.title,
      productTitle: p.title,
    }))
  );

  return (
    <ShellContextProvider value={toWorkspaceShellContext(session)}>
      <InventoryClient
        warehouse={warehouse ? serializeWarehouse(warehouse) : null}
        balances={balances.map(serializeWorkspaceInventoryBalance)}
        variantOptions={variantOptions}
      />
    </ShellContextProvider>
  );
}
