import { requireWorkspace } from "@/lib/auth/session";
import { toWorkspaceShellContext } from "@/lib/auth/shell-context";
import { ShellContextProvider } from "@/components/layout/ShellContextProvider";
import { listOrders, listRefundTransactions } from "@oms/database";
import { serializeDate, serializeDecimal } from "@/lib/returns/serializers";
import {
  RefundsListClient,
  type OrderOptionForRefund,
  type RefundListRow,
} from "./RefundsListClient";

export const dynamic = "force-dynamic";

interface RefundsPageProps {
  searchParams: Promise<{
    search?: string;
    status?: string;
    disputeStatus?: string;
    orderId?: string;
    page?: string;
  }>;
}

export default async function RefundsPage({ searchParams }: RefundsPageProps) {
  const session = await requireWorkspace();
  const params = await searchParams;
  const page = Math.max(1, Number(params.page ?? "1") || 1);
  const search = params.search?.trim() || undefined;
  const status = params.status?.trim() || undefined;
  const disputeStatus = params.disputeStatus?.trim() || undefined;
  const orderId = params.orderId?.trim() || undefined;

  const [refundsResult, ordersResult] = await Promise.all([
    listRefundTransactions(session.tenantContext, {
      search,
      status: status as never,
      disputeStatus: disputeStatus as never,
      orderId,
      page,
      pageSize: 20,
    }),
    listOrders(session.tenantContext, { limit: 50 }),
  ]);

  const rows: RefundListRow[] = refundsResult.items.map((rt) => ({
    id: rt.id,
    externalRefundId: rt.externalRefundId,
    status: rt.status,
    disputeStatus: rt.disputeStatus,
    totalRefundAmount: serializeDecimal(rt.totalRefundAmount),
    recoveredAmount: serializeDecimal(rt.recoveredAmount),
    disputedAmount: serializeDecimal(rt.disputedAmount),
    createdAt: serializeDate(rt.createdAt),
    order: {
      id: rt.order.id,
      externalOrderId: rt.order.externalOrderId,
      channel: rt.order.channel,
      paymentMethod: rt.order.paymentMethod,
      codCollectionStatus: rt.order.codCollectionStatus,
    },
    returnRequest: rt.returnRequest
      ? {
          id: rt.returnRequest.id,
          returnNumber: rt.returnRequest.returnNumber,
        }
      : null,
    itemCount: rt.items.length,
  }));

  const orderOptions: OrderOptionForRefund[] = ordersResult.map((o) => ({
    id: o.id,
    externalOrderId: o.externalOrderId,
    channel: o.channel,
    paymentMethod: o.paymentMethod,
  }));

  return (
    <ShellContextProvider value={toWorkspaceShellContext(session)}>
      <RefundsListClient
        rows={rows}
        total={refundsResult.total}
        page={refundsResult.page}
        pageSize={refundsResult.pageSize}
        initialFilters={{
          search: search ?? "",
          status: status ?? "ALL",
          disputeStatus: disputeStatus ?? "ALL",
          orderId: orderId ?? "",
        }}
        orderOptions={orderOptions}
      />
    </ShellContextProvider>
  );
}
