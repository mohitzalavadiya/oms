import { notFound } from "next/navigation";
import {
  DomainNotFoundError,
  getOrderById,
  getShipmentById,
  getShipmentDeliveryCustodySummary,
  listDeliveryEventsForShipment,
} from "@oms/database";
import { requireWorkspace } from "@/lib/auth/session";
import { toWorkspaceShellContext } from "@/lib/auth/shell-context";
import {
  serializeCustodySummary,
  serializeDeliveryEventLog,
  serializeShipmentDetail,
} from "@/lib/fulfilment/serializers";
import { serializeOrderDetail } from "@/lib/orders/serializers";
import { ShellContextProvider } from "@/components/layout/ShellContextProvider";
import ShipmentDetailClient from "./ShipmentDetailClient";

export const dynamic = "force-dynamic";

interface ShipmentDetailPageProps {
  params: Promise<{ shipmentId: string }>;
}

export default async function ShipmentDetailPage({
  params,
}: ShipmentDetailPageProps) {
  const session = await requireWorkspace();
  const { shipmentId } = await params;

  let shipment;
  try {
    shipment = await getShipmentById(session.tenantContext, shipmentId);
  } catch (err: unknown) {
    if (err instanceof DomainNotFoundError) {
      notFound();
    }
    throw err;
  }

  const [order, custodySummary, deliveryLogs] = await Promise.all([
    getOrderById(session.tenantContext, shipment.orderId),
    getShipmentDeliveryCustodySummary(session.tenantContext, shipmentId),
    listDeliveryEventsForShipment(session.tenantContext, shipmentId),
  ]);

  const isEasyShipEligible =
    (order as { marketplace?: string }).marketplace === "AMAZON" &&
    Boolean((order as { isEasyShipEligible?: boolean }).isEasyShipEligible);

  return (
    <ShellContextProvider value={toWorkspaceShellContext(session)}>
      <ShipmentDetailClient
        shipment={serializeShipmentDetail(shipment)}
        order={serializeOrderDetail(order)}
        custody={serializeCustodySummary(custodySummary)}
        deliveryLogs={deliveryLogs.map(serializeDeliveryEventLog)}
        easyShip={{
          isEligible: isEasyShipEligible,
          externalShipmentId: shipment.awbNumber ?? null,
        }}
      />
    </ShellContextProvider>
  );
}
