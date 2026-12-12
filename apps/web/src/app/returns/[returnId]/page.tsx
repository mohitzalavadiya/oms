import { notFound } from "next/navigation";
import { requireWorkspace } from "@/lib/auth/session";
import { toWorkspaceShellContext } from "@/lib/auth/shell-context";
import { ShellContextProvider } from "@/components/layout/ShellContextProvider";
import { getReturnRequestDetail } from "@oms/database";
import { serializeDate, serializeDecimal } from "@/lib/returns/serializers";
import { ReturnDetailClient, type ReturnDetailData } from "./ReturnDetailClient";

export const dynamic = "force-dynamic";

interface ReturnDetailPageProps {
  params: Promise<{ returnId: string }>;
}

export default async function ReturnDetailPage({ params }: ReturnDetailPageProps) {
  const session = await requireWorkspace();
  const { returnId } = await params;

  let detail;
  try {
    detail = await getReturnRequestDetail(session.tenantContext, returnId);
  } catch {
    notFound();
  }

  const serialized: ReturnDetailData = {
    id: detail.id,
    returnNumber: detail.returnNumber,
    returnType: detail.returnType,
    status: detail.status,
    externalReturnId: detail.externalReturnId,
    reasonCode: detail.reasonCode,
    reasonNotes: detail.reasonNotes,
    requestedAt: serializeDate(detail.requestedAt),
    closedAt: serializeDate(detail.closedAt),
    order: {
      id: detail.order.id,
      externalOrderId: detail.order.externalOrderId,
      channel: detail.order.channel,
      paymentMethod: detail.order.paymentMethod,
      totalAmount: serializeDecimal(detail.order.totalAmount),
    },
    items: detail.items.map((item) => ({
      id: item.id,
      orderItemId: item.orderItemId,
      externalSku: item.orderItem.externalSku,
      title: item.orderItem.title ?? item.orderItem.externalSku,
      expectedQty: item.expectedQty,
      receivedQty: item.receivedQty,
      shortReceivedQty: item.shortReceivedQty,
      restockedQty: item.restockedQty,
      damagedQty: item.damagedQty,
      rejectedQty: item.rejectedQty,
      scrappedQty: item.scrappedQty,
      inspections: item.inspections.map((insp) => ({
        id: insp.id,
        disposition: insp.disposition,
        status: insp.status,
        inspectedQty: insp.inspectedQty,
        inspectedAt: serializeDate(insp.inspectedAt),
      })),
    })),
    shipments: detail.shipments.map((s) => ({
      id: s.id,
      carrierName: s.carrierName,
      awbNumber: s.awbNumber,
      trackingUrl: s.trackingUrl,
      status: s.status,
      notes: s.notes,
      deliveredAt: serializeDate(s.deliveredAt),
      items: s.items.map((si) => ({
        id: si.id,
        returnItemId: si.returnItemId,
        expectedQty: si.expectedQty,
        shippedQty: si.shippedQty,
        receivedQty: si.receivedQty,
        shortReceivedQty: si.shortReceivedQty,
      })),
    })),
    refundTransactions: detail.refundTransactions.map((rt) => ({
      id: rt.id,
      status: rt.status,
      disputeStatus: rt.disputeStatus,
      totalRefundAmount: serializeDecimal(rt.totalRefundAmount),
      recoveredAmount: serializeDecimal(rt.recoveredAmount),
      disputedAmount: serializeDecimal(rt.disputedAmount),
      createdAt: serializeDate(rt.createdAt),
    })),
  };

  return (
    <ShellContextProvider value={toWorkspaceShellContext(session)}>
      <ReturnDetailClient data={serialized} />
    </ShellContextProvider>
  );
}
