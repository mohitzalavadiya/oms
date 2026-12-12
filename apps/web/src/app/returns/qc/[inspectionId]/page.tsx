import { notFound } from "next/navigation";
import { requireWorkspace } from "@/lib/auth/session";
import { toWorkspaceShellContext } from "@/lib/auth/shell-context";
import { ShellContextProvider } from "@/components/layout/ShellContextProvider";
import { getReturnInspectionDetail } from "@oms/database";
import { serializeDate, serializeDecimal } from "@/lib/returns/serializers";
import {
  QcInspectionDetailClient,
  type QcInspectionDetailData,
} from "./QcInspectionDetailClient";

export const dynamic = "force-dynamic";

interface QcInspectionDetailPageProps {
  params: Promise<{ inspectionId: string }>;
}

export default async function QcInspectionDetailPage({
  params,
}: QcInspectionDetailPageProps) {
  const session = await requireWorkspace();
  const { inspectionId } = await params;

  let row;
  try {
    row = await getReturnInspectionDetail(session.tenantContext, inspectionId);
  } catch {
    notFound();
  }

  const data: QcInspectionDetailData = {
    id: row.id,
    disposition: row.disposition,
    status: row.status,
    rejectedCustodyStatus: row.rejectedCustodyStatus,
    inspectedQty: row.inspectedQty,
    notes: row.notes,
    inspectedAt: serializeDate(row.inspectedAt),
    reversedAt: serializeDate(row.reversedAt),
    reversalReason: row.notes,
    returnRequest: {
      id: row.returnItem.returnRequest.id,
      returnNumber: row.returnItem.returnRequest.returnNumber,
      returnType: row.returnItem.returnRequest.returnType,
      orderId: row.returnItem.returnRequest.order.id,
      externalOrderId: row.returnItem.returnRequest.order.externalOrderId,
      channel: row.returnItem.returnRequest.order.channel,
    },
    product: {
      internalSku: row.productVariant?.internalSku ?? row.returnItem.orderItem.externalSku,
      title:
        row.productVariant?.title ??
        row.returnItem.orderItem.title ??
        row.returnItem.orderItem.externalSku,
    },
    warehouse: {
      code: row.warehouse.code,
      name: row.warehouse.name,
    },
    movements: row.movements.map((m) => ({
      id: m.id,
      movementRole: m.movementRole,
      stockBucket: m.inventoryMovement.stockBucket,
      qtyDelta: m.inventoryMovement.qtyDelta,
      beforeQty: m.inventoryMovement.beforeQty,
      afterQty: m.inventoryMovement.afterQty,
      sourceEventType: m.inventoryMovement.sourceEventType,
      createdAt: serializeDate(m.inventoryMovement.createdAt),
    })),
    dispatchAllocations: row.dispatchAllocations.map((a) => ({
      id: a.id,
      allocationSeq: a.allocationSeq,
      allocatedQty: a.allocatedQty,
      unitCostSnapshot: serializeDecimal(a.unitCostSnapshot),
    })),
    qcEvidence: row.qcEvidence.map((e) => ({
      id: e.id,
      mimeType: e.mimeType,
      fileSizeBytes: e.fileSizeBytes,
      caption: e.caption,
      storageBucket: e.storageBucket,
      createdAt: serializeDate(e.createdAt),
    })),
  };

  return (
    <ShellContextProvider value={toWorkspaceShellContext(session)}>
      <QcInspectionDetailClient data={data} />
    </ShellContextProvider>
  );
}
