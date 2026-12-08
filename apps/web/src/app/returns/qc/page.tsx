import { requireWorkspace } from "@/lib/auth/session";
import { toWorkspaceShellContext } from "@/lib/auth/shell-context";
import { ShellContextProvider } from "@/components/layout/ShellContextProvider";
import { listQcQueueAndInspections } from "@oms/database";
import { serializeDate } from "@/lib/returns/serializers";
import {
  QcQueueClient,
  type AwaitingQcRow,
  type QcInspectionRow,
} from "./QcQueueClient";

export const dynamic = "force-dynamic";

interface QcQueuePageProps {
  searchParams: Promise<{
    search?: string;
    disposition?: string;
    status?: string;
    page?: string;
  }>;
}

export default async function QcQueuePage({ searchParams }: QcQueuePageProps) {
  const session = await requireWorkspace();
  const params = await searchParams;
  const page = Math.max(1, Number(params.page ?? "1") || 1);
  const search = params.search?.trim() || undefined;
  const disposition = params.disposition?.trim() || undefined;
  const status = params.status?.trim() || undefined;

  const result = await listQcQueueAndInspections(session.tenantContext, {
    search,
    disposition: disposition as never,
    status: status as never,
    page,
    pageSize: 20,
  });

  const awaitingQc: AwaitingQcRow[] = result.awaitingQc.map((ri) => {
    const inspectedQty =
      ri.restockedQty + ri.damagedQty + ri.rejectedQty + ri.scrappedQty;
    return {
      returnItemId: ri.id,
      returnRequestId: ri.returnRequest.id,
      returnNumber: ri.returnRequest.returnNumber,
      returnType: ri.returnRequest.returnType,
      orderId: ri.returnRequest.order.id,
      externalOrderId: ri.returnRequest.order.externalOrderId,
      channel: ri.returnRequest.order.channel,
      externalSku: ri.orderItem.externalSku,
      title: ri.orderItem.title ?? ri.orderItem.externalSku,
      productVariantId: ri.orderItem.productVariantId,
      receivedQty: ri.receivedQty,
      inspectedQty,
      remainingQty: Math.max(0, ri.receivedQty - inspectedQty),
    };
  });

  const inspections: QcInspectionRow[] = result.inspections.map((insp) => ({
    id: insp.id,
    disposition: insp.disposition,
    status: insp.status,
    rejectedCustodyStatus: insp.rejectedCustodyStatus,
    inspectedQty: insp.inspectedQty,
    inspectedAt: serializeDate(insp.inspectedAt),
    returnRequestId: insp.returnItem.returnRequest.id,
    returnNumber: insp.returnItem.returnRequest.returnNumber,
    returnType: insp.returnItem.returnRequest.returnType,
    internalSku: insp.productVariant?.internalSku ?? insp.returnItem.orderItem.externalSku,
    title:
      insp.productVariant?.title ??
      insp.returnItem.orderItem.title ??
      insp.returnItem.orderItem.externalSku,
    evidenceCount: insp.qcEvidence.length,
  }));

  return (
    <ShellContextProvider value={toWorkspaceShellContext(session)}>
      <QcQueueClient
        awaitingQc={awaitingQc}
        inspections={inspections}
        totalInspections={result.totalInspections}
        page={result.page}
        pageSize={result.pageSize}
        initialFilters={{
          search: search ?? "",
          disposition: disposition ?? "ALL",
          status: status ?? "ALL",
        }}
      />
    </ShellContextProvider>
  );
}
