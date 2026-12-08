import { requireWorkspace } from "@/lib/auth/session";
import { toWorkspaceShellContext } from "@/lib/auth/shell-context";
import { ShellContextProvider } from "@/components/layout/ShellContextProvider";
import { listOrders, listReturnRequests } from "@oms/database";
import { serializeDate } from "@/lib/returns/serializers";
import { ReturnsListClient, type ReturnListRow, type OrderOptionForReturn } from "./ReturnsListClient";

export const dynamic = "force-dynamic";

interface ReturnsPageProps {
  searchParams: Promise<{
    search?: string;
    status?: string;
    returnType?: string;
    orderId?: string;
    page?: string;
  }>;
}

export default async function ReturnsPage({ searchParams }: ReturnsPageProps) {
  const session = await requireWorkspace();
  const params = await searchParams;
  const page = Math.max(1, Number(params.page ?? "1") || 1);
  const status = params.status?.trim() || undefined;
  const returnType = params.returnType?.trim() || undefined;
  const search = params.search?.trim() || undefined;
  const orderId = params.orderId?.trim() || undefined;

  const [returnsResult, ordersResult] = await Promise.all([
    listReturnRequests(session.tenantContext, {
      search,
      status: status as never,
      returnType: returnType as never,
      orderId,
      page,
      pageSize: 20,
    }),
    listOrders(session.tenantContext, { limit: 50 }),
  ]);

  const rows: ReturnListRow[] = returnsResult.items.map((r) => ({
    id: r.id,
    returnNumber: r.returnNumber,
    returnType: r.returnType,
    status: r.status,
    externalReturnId: r.externalReturnId,
    reasonCode: r.reasonCode,
    requestedAt: serializeDate(r.requestedAt),
    order: {
      id: r.order.id,
      externalOrderId: r.order.externalOrderId,
      channel: r.order.channel,
      paymentMethod: r.order.paymentMethod,
    },
    totalExpectedQty: r.items.reduce((acc, item) => acc + item.expectedQty, 0),
    totalReceivedQty: r.items.reduce((acc, item) => acc + item.receivedQty, 0),
    totalShortQty: r.items.reduce((acc, item) => acc + item.shortReceivedQty, 0),
    shipmentCount: r.shipments.length,
    latestAwb: r.shipments[r.shipments.length - 1]?.awbNumber ?? null,
    latestShipmentStatus: r.shipments[r.shipments.length - 1]?.status ?? null,
  }));

  const orderOptions: OrderOptionForReturn[] = ordersResult.map((o) => ({
    id: o.id,
    externalOrderId: o.externalOrderId,
    channel: o.channel,
    items: o.items.map((oi) => ({
      id: oi.id,
      externalSku: oi.externalSku,
      title: oi.title ?? oi.externalSku,
      eligibleQty: Math.max(0, oi.quantity - oi.cancelledQty),
    })),
  }));

  return (
    <ShellContextProvider value={toWorkspaceShellContext(session)}>
      <ReturnsListClient
        rows={rows}
        total={returnsResult.total}
        page={returnsResult.page}
        pageSize={returnsResult.pageSize}
        initialFilters={{
          search: search ?? "",
          status: status ?? "ALL",
          returnType: returnType ?? "ALL",
          orderId: orderId ?? "",
        }}
        orderOptions={orderOptions}
      />
    </ShellContextProvider>
  );
}
