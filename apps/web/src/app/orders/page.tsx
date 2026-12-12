import { listOrders } from "@oms/database";
import { requireWorkspace } from "@/lib/auth/session";
import { toWorkspaceShellContext } from "@/lib/auth/shell-context";
import { serializeOrderSummary } from "@/lib/orders/serializers";
import { ShellContextProvider } from "@/components/layout/ShellContextProvider";
import OrdersClient from "./OrdersClient";

export const dynamic = "force-dynamic";

export default async function OrdersPage() {
  const session = await requireWorkspace();
  const orders = await listOrders(session.tenantContext, { limit: 200 });

  return (
    <ShellContextProvider value={toWorkspaceShellContext(session)}>
      <OrdersClient orders={orders.map(serializeOrderSummary)} />
    </ShellContextProvider>
  );
}
