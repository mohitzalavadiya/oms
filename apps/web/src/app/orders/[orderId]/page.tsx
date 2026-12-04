import { notFound } from "next/navigation";
import {
  DomainNotFoundError,
  getOrderById,
  getWorkspaceWarehouse,
  listOrderItemReservations,
  listProducts,
} from "@oms/database";
import { requireWorkspace } from "@/lib/auth/session";
import { toWorkspaceShellContext } from "@/lib/auth/shell-context";
import {
  serializeOrderDetail,
  serializeOrderReservation,
  type SerializedOrderReservation,
} from "@/lib/orders/serializers";
import { ShellContextProvider } from "@/components/layout/ShellContextProvider";
import OrderDetailClient from "./OrderDetailClient";

export const dynamic = "force-dynamic";

interface OrderDetailsPageProps {
  params: Promise<{ orderId: string }>;
}

export default async function OrderDetailsPage({
  params,
}: OrderDetailsPageProps) {
  const session = await requireWorkspace();
  const { orderId } = await params;

  let order;
  try {
    order = await getOrderById(session.tenantContext, orderId);
  } catch (err: unknown) {
    if (err instanceof DomainNotFoundError) {
      notFound();
    }
    throw err;
  }

  const [products, warehouse, reservationsByItem] = await Promise.all([
    listProducts(session.tenantContext, { status: "ACTIVE", limit: 200 }),
    getWorkspaceWarehouse(session.tenantContext),
    Promise.all(
      order.items.map(async (item) => {
        const res = await listOrderItemReservations(session.tenantContext, item.id);
        return [item.id, res.map(serializeOrderReservation)] as const;
      })
    ),
  ]);

  const activeVariantOptions = products.flatMap((p) =>
    p.variants
      .filter((v) => v.isActive)
      .map((v) => ({
        id: v.id,
        internalSku: v.internalSku,
        productTitle: p.title,
        variantTitle: v.title,
      }))
  );

  const reservationsByItemId: Record<string, SerializedOrderReservation[]> =
    Object.fromEntries(reservationsByItem);

  return (
    <ShellContextProvider value={toWorkspaceShellContext(session)}>
      <OrderDetailClient
        order={serializeOrderDetail(order)}
        reservationsByItemId={reservationsByItemId}
        activeVariantOptions={activeVariantOptions}
        warehouseId={warehouse?.id ?? null}
      />
    </ShellContextProvider>
  );
}
