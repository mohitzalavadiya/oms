import { notFound } from "next/navigation";
import { requireWorkspace } from "@/lib/auth/session";
import { toWorkspaceShellContext } from "@/lib/auth/shell-context";
import { ShellContextProvider } from "@/components/layout/ShellContextProvider";
import { getRefundTransactionDetail } from "@oms/database";
import { serializeDate, serializeDecimal } from "@/lib/returns/serializers";
import {
  RefundDetailClient,
  type RefundDetailData,
} from "./RefundDetailClient";

export const dynamic = "force-dynamic";

interface RefundDetailPageProps {
  params: Promise<{ refundTransactionId: string }>;
}

export default async function RefundDetailPage({ params }: RefundDetailPageProps) {
  const session = await requireWorkspace();
  const { refundTransactionId } = await params;

  let result;
  try {
    result = await getRefundTransactionDetail(session.tenantContext, refundTransactionId);
  } catch {
    notFound();
  }

  const rt = result.refundTransaction;
  const data: RefundDetailData = {
    id: rt.id,
    status: rt.status,
    disputeStatus: rt.disputeStatus,
    totalRefundAmount: serializeDecimal(rt.totalRefundAmount),
    permittedHeaderAdjustmentAmount: serializeDecimal(rt.permittedHeaderAdjustmentAmount),
    recoveredHeaderAdjustmentAmount: serializeDecimal(rt.recoveredHeaderAdjustmentAmount),
    recoveredAmount: serializeDecimal(rt.recoveredAmount),
    disputedAmount: serializeDecimal(rt.disputedAmount),
    headerAdjustmentReason: rt.headerAdjustmentReason,
    externalRefundId: rt.externalRefundId,
    retryCount: rt.retryCount,
    failureReason: rt.failureReason,
    createdAt: serializeDate(rt.createdAt),
    order: {
      id: rt.order.id,
      externalOrderId: rt.order.externalOrderId,
      channel: rt.order.channel,
      paymentMethod: rt.order.paymentMethod,
      codCollectionStatus: rt.order.codCollectionStatus,
      totalAmount: serializeDecimal(rt.order.totalAmount),
    },
    returnRequest: rt.returnRequest
      ? {
          id: rt.returnRequest.id,
          returnNumber: rt.returnRequest.returnNumber,
          returnType: rt.returnRequest.returnType,
          status: rt.returnRequest.status,
        }
      : null,
    items: rt.items.map((item) => ({
      id: item.id,
      orderItemId: item.orderItemId,
      externalSku: item.orderItem.externalSku,
      title: item.orderItem.title ?? item.orderItem.externalSku,
      quantity: item.quantity,
      amount: serializeDecimal(item.amount),
      recoveredAmount: serializeDecimal(item.recoveredAmount),
    })),
    eligibility: {
      approvedOrderCeiling: result.eligibility.approvedOrderCeiling,
      committedOrderRefunds: result.eligibility.committedOrderRefunds,
      remainingOrderCapacity: result.eligibility.remainingOrderCapacity,
      eligibilityBlockedReason: result.eligibility.eligibilityBlockedReason,
    },
    auditLogs: result.auditLogs.map((log) => ({
      id: log.id,
      action: log.action,
      createdAt: serializeDate(log.createdAt),
    })),
  };

  return (
    <ShellContextProvider value={toWorkspaceShellContext(session)}>
      <RefundDetailClient data={data} />
    </ShellContextProvider>
  );
}
