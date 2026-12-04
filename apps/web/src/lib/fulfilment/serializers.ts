import type {
  AuditLogRecordSummary,
  PicklistShipmentEntry,
  PicklistSkuLineSummary,
  Shipment,
  ShipmentDeliveryCustodySummary,
  ShipmentDispatchItem,
  ShipmentHandoverStatus,
  ShipmentInternalStatus,
  ShipmentItem,
  WorkspacePicklistBatch,
} from "@oms/database";

export interface SerializedShipmentItem {
  id: string;
  shipmentId: string;
  orderItemId: string;
  allocatedQty: number;
  packedQty: number;
  dispatchedQty: number;
  rtoReceivedQty: number;
}

export interface SerializedShipmentDispatchItem {
  id: string;
  shipmentId: string;
  shipmentItemId: string;
  dispatchEventId: string;
  entryType: string;
  qty: number;
  parentDispatchItemId: string | null;
  createdAt: string;
}

export interface SerializedShipmentSummary {
  id: string;
  workspaceId: string;
  orderId: string;
  warehouseId: string;
  externalShipmentId: string | null;
  internalStatus: ShipmentInternalStatus;
  handoverStatus: ShipmentHandoverStatus;
  carrierName: string | null;
  awbNumber: string | null;
  trackingUrl: string | null;
  labelUrl: string | null;
  weightKg: string | null;
  lengthCm: string | null;
  widthCm: string | null;
  heightCm: string | null;
  isReady: boolean;
  readinessVersion: number;
  readyVersion: number | null;
  readyAt: string | null;
  dispatchedAt: string | null;
  handedOverAt: string | null;
  deliveredAt: string | null;
  rtoInitiatedAt: string | null;
  rtoReceivedAt: string | null;
  createdAt: string;
  items: SerializedShipmentItem[];
}

export interface SerializedShipmentDetail extends SerializedShipmentSummary {
  dispatchItems: SerializedShipmentDispatchItem[];
}

export interface SerializedPicklistBatch {
  pickBatchId: string;
  workspaceId: string;
  warehouseId: string;
  warehouseCode: string;
  warehouseName: string;
  internalStatus: ShipmentInternalStatus;
  shipmentCount: number;
  totalAllocatedQty: number;
  totalPackedQty: number;
  totalRemainingToPackQty: number;
  shipments: Array<
    Omit<PicklistShipmentEntry, "createdAt"> & { createdAt: string }
  >;
  skuLines: PicklistSkuLineSummary[];
}

export interface SerializedDeliveryEventLog {
  id: string;
  action: string;
  resourceId: string | null;
  actorId: string | null;
  createdAt: string;
  metadata: Record<string, unknown> | null;
}

export interface SerializedCustodySummary {
  shipmentId: string;
  handoverStatus: ShipmentHandoverStatus;
  items: Array<{
    shipmentItemId: string;
    dispatchedQty: number;
    handedOverQty: number;
    inTransitQty: number;
    deliveredQty: number;
    deliveryFailedQty: number;
    rtoInProgressQty: number;
    rtoReceivedQty: number;
  }>;
}

export function serializeShipmentSummary(
  shipment: Shipment & { items: ShipmentItem[] }
): SerializedShipmentSummary {
  return {
    id: shipment.id,
    workspaceId: shipment.workspaceId,
    orderId: shipment.orderId,
    warehouseId: shipment.warehouseId,
    externalShipmentId: shipment.externalShipmentId ?? null,
    internalStatus: shipment.internalStatus,
    handoverStatus: shipment.handoverStatus,
    carrierName: shipment.carrierName ?? null,
    awbNumber: shipment.awbNumber ?? null,
    trackingUrl: shipment.trackingUrl ?? null,
    labelUrl: shipment.labelUrl ?? null,
    weightKg: shipment.weightKg ? shipment.weightKg.toString() : null,
    lengthCm: shipment.lengthCm ? shipment.lengthCm.toString() : null,
    widthCm: shipment.widthCm ? shipment.widthCm.toString() : null,
    heightCm: shipment.heightCm ? shipment.heightCm.toString() : null,
    isReady:
      shipment.readyAt !== null &&
      shipment.readyVersion !== null &&
      shipment.readyVersion === shipment.readinessVersion,
    readinessVersion: shipment.readinessVersion,
    readyVersion: shipment.readyVersion ?? null,
    readyAt: shipment.readyAt ? shipment.readyAt.toISOString() : null,
    dispatchedAt: shipment.dispatchedAt ? shipment.dispatchedAt.toISOString() : null,
    handedOverAt: shipment.handedOverAt ? shipment.handedOverAt.toISOString() : null,
    deliveredAt: shipment.deliveredAt ? shipment.deliveredAt.toISOString() : null,
    rtoInitiatedAt: shipment.rtoInitiatedAt
      ? shipment.rtoInitiatedAt.toISOString()
      : null,
    rtoReceivedAt: shipment.rtoReceivedAt
      ? shipment.rtoReceivedAt.toISOString()
      : null,
    createdAt: shipment.createdAt.toISOString(),
    items: shipment.items.map((i) => ({
      id: i.id,
      shipmentId: i.shipmentId,
      orderItemId: i.orderItemId,
      allocatedQty: i.allocatedQty,
      packedQty: i.packedQty,
      dispatchedQty: i.dispatchedQty,
      rtoReceivedQty: i.rtoReceivedQty,
    })),
  };
}

export function serializeShipmentDetail(
  shipment: Shipment & {
    items: ShipmentItem[];
    dispatchItems: ShipmentDispatchItem[];
  }
): SerializedShipmentDetail {
  return {
    ...serializeShipmentSummary(shipment),
    dispatchItems: shipment.dispatchItems.map((d) => ({
      id: d.id,
      shipmentId: d.shipmentId,
      shipmentItemId: d.shipmentItemId,
      dispatchEventId: d.dispatchEventId,
      entryType: d.entryType,
      qty: d.dispatchQty,
      parentDispatchItemId: d.parentDispatchItemId ?? null,
      createdAt: d.dispatchedAt.toISOString(),
    })),
  };
}

export function serializePicklistBatch(
  batch: WorkspacePicklistBatch
): SerializedPicklistBatch {
  return {
    ...batch,
    shipments: batch.shipments.map((s) => ({
      ...s,
      createdAt: s.createdAt.toISOString(),
    })),
  };
}

export function serializeDeliveryEventLog(
  entry: AuditLogRecordSummary
): SerializedDeliveryEventLog {
  return {
    id: entry.id,
    action: entry.action,
    resourceId: entry.resourceId ?? null,
    actorId: entry.actorId ?? null,
    createdAt: entry.createdAt.toISOString(),
    metadata:
      entry.metadata &&
      typeof entry.metadata === "object" &&
      !Array.isArray(entry.metadata)
        ? (entry.metadata as Record<string, unknown>)
        : null,
  };
}

export function serializeCustodySummary(
  summary: ShipmentDeliveryCustodySummary
): SerializedCustodySummary {
  const byItem = new Map<
    string,
    {
      shipmentItemId: string;
      dispatchedQty: number;
      handedOverQty: number;
      inTransitQty: number;
      deliveredQty: number;
      deliveryFailedQty: number;
      rtoInProgressQty: number;
      rtoReceivedQty: number;
    }
  >();

  for (const d of summary.dispatches) {
    const existing = byItem.get(d.shipmentItemId) ?? {
      shipmentItemId: d.shipmentItemId,
      dispatchedQty: 0,
      handedOverQty: 0,
      inTransitQty: 0,
      deliveredQty: 0,
      deliveryFailedQty: 0,
      rtoInProgressQty: 0,
      rtoReceivedQty: 0,
    };
    existing.dispatchedQty += d.unreversedQty;
    existing.handedOverQty += d.effectiveHandedOverQty;
    existing.inTransitQty += d.carrierInTransitQty;
    existing.deliveredQty += d.deliveredQty;
    existing.deliveryFailedQty += d.deliveryFailedQty;
    existing.rtoInProgressQty += d.pendingRtoReceiptQty;
    existing.rtoReceivedQty += d.rtoReceivedQty;
    byItem.set(d.shipmentItemId, existing);
  }

  return {
    shipmentId: summary.shipment.id,
    handoverStatus: summary.shipment.handoverStatus,
    items: Array.from(byItem.values()),
  };
}
