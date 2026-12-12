import {
  Prisma,
  type DispatchEntryType,
  type ShipmentHandoverStatus,
  type ShipmentInternalStatus,
} from "@prisma/client";
import { PHASE_3_2_AUDIT_ACTIONS } from "@oms/shared";
import { prisma } from "../client";
import { DomainNotFoundError, InvalidInventoryInvariantError } from "./errors";

export interface ShipmentReadinessState {
  readinessVersion: number;
  readyVersion: number | null;
  readyAt: Date | null;
}

export interface ShipmentItemStatusQuantities {
  allocatedQty: number;
  packedQty: number;
  dispatchedQty: number;
  handedOverQty: number;
  cancelledQty: number;
  deliveredQty: number;
  deliveryFailedQty: number;
  rtoInitiatedQty: number;
  rtoReceivedQty: number;
}

export interface LockedShipmentRow {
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
  weightKg: Prisma.Decimal | null;
  lengthCm: Prisma.Decimal | null;
  widthCm: Prisma.Decimal | null;
  heightCm: Prisma.Decimal | null;
  dispatchedAt: Date | null;
  handedOverAt: Date | null;
  deliveredAt: Date | null;
  rtoInitiatedAt: Date | null;
  rtoReceivedAt: Date | null;
  readinessVersion: number;
  readyVersion: number | null;
  readyAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface LockedShipmentItemRow extends ShipmentItemStatusQuantities {
  id: string;
  workspaceId: string;
  shipmentId: string;
  orderItemId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface LockedShipmentDispatchItemRow {
  id: string;
  workspaceId: string;
  shipmentId: string;
  shipmentItemId: string;
  orderItemId: string;
  entryType: DispatchEntryType;
  parentDispatchItemId: string | null;
  dispatchEventId: string;
  dispatchSequence: number;
  dispatchQty: number;
  dispatchUnitCostSnapshot: Prisma.Decimal;
  currency: string;
  reservationAllocationsJson: Prisma.JsonValue;
  idempotencyKey: string;
  dispatchedAt: Date;
}

export async function fetchShipmentFullOutsideTx(
  workspaceId: string,
  shipmentId: string
) {
  return prisma.shipment.findFirst({
    where: {
      id: shipmentId,
      workspaceId,
    },
    include: {
      items: {
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      },
      dispatchItems: {
        orderBy: [{ dispatchedAt: "asc" }, { dispatchSequence: "asc" }, { id: "asc" }],
      },
    },
  });
}

export async function lockShipmentDispatchItemsForItemsInTx(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  shipmentItemIds: readonly string[]
): Promise<LockedShipmentDispatchItemRow[]> {
  const sortedIds = sortTextIdsAsc(shipmentItemIds);
  if (sortedIds.length === 0) {
    return [];
  }

  return tx.$queryRaw<LockedShipmentDispatchItemRow[]>`
    SELECT
      "id", "workspaceId", "shipmentId", "shipmentItemId", "orderItemId",
      "entryType", "parentDispatchItemId", "dispatchEventId", "dispatchSequence",
      "dispatchQty", "dispatchUnitCostSnapshot", "currency",
      "reservationAllocationsJson", "idempotencyKey", "dispatchedAt"
    FROM "ShipmentDispatchItem"
    WHERE "workspaceId" = ${workspaceId}
      AND "shipmentItemId" = ANY(${sortedIds}::text[])
    ORDER BY "id" ASC
    FOR UPDATE
  `;
}

export interface LockedCustodyAuditLogRow {
  id: string;
  action: string;
  resourceId: string | null;
  idempotencyKey: string | null;
  metadata: Prisma.JsonValue;
  createdAt: Date;
}

export const BATCH5_CUSTODY_AUDIT_ACTIONS = [
  PHASE_3_2_AUDIT_ACTIONS.CARRIER_HANDOVER_CONFIRMED,
  PHASE_3_2_AUDIT_ACTIONS.CARRIER_HANDOVER_CORRECTED,
  PHASE_3_2_AUDIT_ACTIONS.CARRIER_RETURN_TO_SELLER,
  PHASE_3_2_AUDIT_ACTIONS.DELIVERY_CONFIRMED,
  PHASE_3_2_AUDIT_ACTIONS.DELIVERY_FAILED,
  PHASE_3_2_AUDIT_ACTIONS.RTO_INITIATED,
  PHASE_3_2_AUDIT_ACTIONS.RTO_RECEIVED,
  PHASE_3_2_AUDIT_ACTIONS.DELIVERY_CORRECTED,
] as const;

export async function lockCustodyAuditLogsForDispatchesInTx(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  dispatchItemIds: readonly string[]
): Promise<LockedCustodyAuditLogRow[]> {
  const sortedIds = sortTextIdsAsc(dispatchItemIds);
  if (sortedIds.length === 0) {
    return [];
  }

  return tx.$queryRaw<LockedCustodyAuditLogRow[]>`
    SELECT
      "id", "action", "resourceId", "idempotencyKey", "metadata", "createdAt"
    FROM "AuditLog"
    WHERE "workspaceId" = ${workspaceId}
      AND "resource" = 'ShipmentDispatchItem'
      AND "resourceId" = ANY(${sortedIds}::text[])
      AND "action" = ANY(${[...BATCH5_CUSTODY_AUDIT_ACTIONS]}::text[])
    ORDER BY "id" ASC
    FOR UPDATE
  `;
}

export interface HandoverTargetBalance {
  auditLogId: string;
  idempotencyKey: string | null;
  originalQty: number;
  cumulativeDelta: number;
  effectiveQty: number;
}

export interface DeliveryTargetBalance {
  auditLogId: string;
  idempotencyKey: string | null;
  originalQty: number;
  correctedQty: number;
  remainingCorrectableQty: number;
}

export interface ProjectedDispatchCustody {
  dispatchItemId: string;
  shipmentId: string;
  shipmentItemId: string;
  dispatchedQty: number;
  reversedQty: number;
  unreversedQty: number;
  confirmedHandoverQty: number;
  handoverCorrectionNetQty: number;
  returnedToSellerQty: number;
  effectiveHandedOverQty: number;
  awaitingHandoverQty: number;
  carrierInTransitQty: number;
  deliveredQty: number;
  deliveryFailedQty: number;
  rtoInitiatedQty: number;
  rtoReceivedQty: number;
  pendingRtoReceiptQty: number;
  maxReversibleQty: number;
  handoverTargets: Map<string, HandoverTargetBalance>;
  deliveryTargets: Map<string, DeliveryTargetBalance>;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function readStrictPositiveIntMeta(meta: Record<string, unknown>, action: string): number {
  const raw = meta.qty;
  if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw <= 0) {
    throw new InvalidInventoryInvariantError(
      `AuditLog (${action}) metadata.qty must be a strictly positive integer`,
      "INVALID_AUDIT_LEDGER_METADATA"
    );
  }
  return raw;
}

function readStrictNonZeroSignedIntDelta(meta: Record<string, unknown>, action: string): number {
  const raw = meta.qtyDelta;
  if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw === 0) {
    throw new InvalidInventoryInvariantError(
      `AuditLog (${action}) metadata.qtyDelta must be a non-zero safe integer`,
      "INVALID_AUDIT_LEDGER_METADATA"
    );
  }
  return raw;
}

function readStrictNonEmptyTargetAuditLogId(
  meta: Record<string, unknown>,
  action: string
): string {
  const raw = meta.targetAuditLogId;
  if (typeof raw !== "string" || raw.trim().length === 0) {
    throw new InvalidInventoryInvariantError(
      `AuditLog (${action}) metadata.targetAuditLogId is required`,
      "INVALID_AUDIT_LEDGER_METADATA"
    );
  }
  return raw;
}

function readStrictSourceState(
  meta: Record<string, unknown>,
  action: string
): "IN_TRANSIT" | "FAILED" {
  const raw = meta.sourceState;
  if (raw !== "IN_TRANSIT" && raw !== "FAILED") {
    throw new InvalidInventoryInvariantError(
      `AuditLog (${action}) metadata.sourceState must be IN_TRANSIT or FAILED`,
      "INVALID_AUDIT_LEDGER_METADATA"
    );
  }
  return raw;
}

function readStrictCorrectionDestination(
  meta: Record<string, unknown>,
  action: string
): "CARRIER_IN_TRANSIT" | "RTO_INITIATED" {
  const raw = meta.correctionDestination;
  if (raw !== "CARRIER_IN_TRANSIT" && raw !== "RTO_INITIATED") {
    throw new InvalidInventoryInvariantError(
      `AuditLog (${action}) metadata.correctionDestination must be CARRIER_IN_TRANSIT or RTO_INITIATED`,
      "INVALID_AUDIT_LEDGER_METADATA"
    );
  }
  return raw;
}

export function projectDispatchCustodyFromAuditEvents(params: {
  dispatchRow: LockedShipmentDispatchItemRow;
  priorReversals: readonly LockedShipmentDispatchItemRow[];
  auditEvents: readonly LockedCustodyAuditLogRow[];
}): ProjectedDispatchCustody {
  const { dispatchRow, priorReversals, auditEvents } = params;
  const reversedQty = priorReversals.reduce((sum, r) => sum + r.dispatchQty, 0);
  const unreversedQty = dispatchRow.dispatchQty - reversedQty;
  if (unreversedQty < 0) {
    throw new InvalidInventoryInvariantError(
      "Cumulative reversals exceed original DISPATCH quantity",
      "INVALID_QUANTITY_INVARIANT"
    );
  }

  let confirmedHandoverQty = 0;
  let handoverCorrectionNetQty = 0;
  let returnedToSellerQty = 0;
  let effectiveHandedOverQty = 0;
  let deliveredQty = 0;
  let deliveryFailedQty = 0;
  let rtoInitiatedQty = 0;
  let rtoReceivedQty = 0;

  const handoverTargets = new Map<string, HandoverTargetBalance>();
  const deliveryTargets = new Map<string, DeliveryTargetBalance>();

  for (const ev of auditEvents) {
    if (!isPlainRecord(ev.metadata)) {
      throw new InvalidInventoryInvariantError(
        `AuditLog (${ev.action}) metadata must be a plain JSON object`,
        "INVALID_AUDIT_LEDGER_METADATA"
      );
    }
    const meta = ev.metadata;

    switch (ev.action) {
      case PHASE_3_2_AUDIT_ACTIONS.CARRIER_HANDOVER_CONFIRMED: {
        const qty = readStrictPositiveIntMeta(meta, ev.action);
        confirmedHandoverQty += qty;
        effectiveHandedOverQty += qty;
        handoverTargets.set(ev.id, {
          auditLogId: ev.id,
          idempotencyKey: ev.idempotencyKey ?? null,
          originalQty: qty,
          cumulativeDelta: 0,
          effectiveQty: qty,
        });
        break;
      }
      case PHASE_3_2_AUDIT_ACTIONS.CARRIER_HANDOVER_CORRECTED: {
        const qtyDelta = readStrictNonZeroSignedIntDelta(meta, ev.action);
        const absQty = readStrictPositiveIntMeta(meta, ev.action);
        if (absQty !== Math.abs(qtyDelta)) {
          throw new InvalidInventoryInvariantError(
            "CARRIER_HANDOVER_CORRECTED metadata.qty must equal Math.abs(qtyDelta)",
            "INVALID_AUDIT_LEDGER_METADATA"
          );
        }
        const targetId = readStrictNonEmptyTargetAuditLogId(meta, ev.action);
        const target = handoverTargets.get(targetId);
        if (!target) {
          throw new InvalidInventoryInvariantError(
            "CARRIER_HANDOVER_CORRECTED references unknown targetAuditLogId",
            "INVALID_AUDIT_LEDGER_METADATA"
          );
        }
        target.cumulativeDelta += qtyDelta;
        target.effectiveQty = target.originalQty + target.cumulativeDelta;
        if (target.effectiveQty < 0 || target.effectiveQty > target.originalQty) {
          throw new InvalidInventoryInvariantError(
            "CARRIER_HANDOVER_CORRECTED cumulative corrections breach [0, originalQty]",
            "INVALID_QUANTITY_INVARIANT"
          );
        }
        handoverCorrectionNetQty += qtyDelta;
        effectiveHandedOverQty += qtyDelta;
        break;
      }
      case PHASE_3_2_AUDIT_ACTIONS.CARRIER_RETURN_TO_SELLER: {
        const qty = readStrictPositiveIntMeta(meta, ev.action);
        returnedToSellerQty += qty;
        effectiveHandedOverQty -= qty;
        break;
      }
      case PHASE_3_2_AUDIT_ACTIONS.DELIVERY_CONFIRMED: {
        const qty = readStrictPositiveIntMeta(meta, ev.action);
        const sourceState = readStrictSourceState(meta, ev.action);
        deliveredQty += qty;
        if (sourceState === "FAILED") {
          deliveryFailedQty -= qty;
        }
        deliveryTargets.set(ev.id, {
          auditLogId: ev.id,
          idempotencyKey: ev.idempotencyKey ?? null,
          originalQty: qty,
          correctedQty: 0,
          remainingCorrectableQty: qty,
        });
        break;
      }
      case PHASE_3_2_AUDIT_ACTIONS.DELIVERY_FAILED: {
        const qty = readStrictPositiveIntMeta(meta, ev.action);
        deliveryFailedQty += qty;
        break;
      }
      case PHASE_3_2_AUDIT_ACTIONS.RTO_INITIATED: {
        const qty = readStrictPositiveIntMeta(meta, ev.action);
        const sourceState = readStrictSourceState(meta, ev.action);
        rtoInitiatedQty += qty;
        if (sourceState === "FAILED") {
          deliveryFailedQty -= qty;
        }
        break;
      }
      case PHASE_3_2_AUDIT_ACTIONS.RTO_RECEIVED: {
        const qty = readStrictPositiveIntMeta(meta, ev.action);
        rtoReceivedQty += qty;
        break;
      }
      case PHASE_3_2_AUDIT_ACTIONS.DELIVERY_CORRECTED: {
        const qty = readStrictPositiveIntMeta(meta, ev.action);
        const targetId = readStrictNonEmptyTargetAuditLogId(meta, ev.action);
        const dest = readStrictCorrectionDestination(meta, ev.action);
        const target = deliveryTargets.get(targetId);
        if (!target) {
          throw new InvalidInventoryInvariantError(
            "DELIVERY_CORRECTED references unknown targetAuditLogId",
            "INVALID_AUDIT_LEDGER_METADATA"
          );
        }
        target.correctedQty += qty;
        target.remainingCorrectableQty = target.originalQty - target.correctedQty;
        if (target.remainingCorrectableQty < 0) {
          throw new InvalidInventoryInvariantError(
            "DELIVERY_CORRECTED cumulative corrections exceed target originalQty",
            "INVALID_QUANTITY_INVARIANT"
          );
        }
        deliveredQty -= qty;
        if (dest === "RTO_INITIATED") {
          rtoInitiatedQty += qty;
        }
        break;
      }
      default:
        break;
    }
  }

  const awaitingHandoverQty = unreversedQty - effectiveHandedOverQty;
  const carrierInTransitQty =
    effectiveHandedOverQty - deliveredQty - deliveryFailedQty - rtoInitiatedQty;
  const pendingRtoReceiptQty = rtoInitiatedQty - rtoReceivedQty;

  if (
    effectiveHandedOverQty < 0 ||
    awaitingHandoverQty < 0 ||
    deliveredQty < 0 ||
    deliveryFailedQty < 0 ||
    rtoInitiatedQty < 0 ||
    rtoReceivedQty < 0 ||
    pendingRtoReceiptQty < 0 ||
    carrierInTransitQty < 0
  ) {
    throw new InvalidInventoryInvariantError(
      "Dispatch custody ledger quantities violate frozen §7.2 bounds",
      "INVALID_QUANTITY_INVARIANT"
    );
  }

  const maxReversibleQty = Math.max(
    0,
    Math.min(
      awaitingHandoverQty,
      unreversedQty - deliveredQty - deliveryFailedQty - rtoInitiatedQty
    )
  );

  return {
    dispatchItemId: dispatchRow.id,
    shipmentId: dispatchRow.shipmentId,
    shipmentItemId: dispatchRow.shipmentItemId,
    dispatchedQty: dispatchRow.dispatchQty,
    reversedQty,
    unreversedQty,
    confirmedHandoverQty,
    handoverCorrectionNetQty,
    returnedToSellerQty,
    effectiveHandedOverQty,
    awaitingHandoverQty,
    carrierInTransitQty,
    deliveredQty,
    deliveryFailedQty,
    rtoInitiatedQty,
    rtoReceivedQty,
    pendingRtoReceiptQty,
    maxReversibleQty,
    handoverTargets,
    deliveryTargets,
  };
}

export function computeShipmentHandoverStatus(params: {
  sumDispatched: number;
  sumHandedOver: number;
  sumRtoReceived: number;
  hasActiveCarrierReturnHistory: boolean;
}): ShipmentHandoverStatus {
  const { sumDispatched, sumHandedOver, sumRtoReceived, hasActiveCarrierReturnHistory } = params;
  if (sumDispatched <= 0) {
    return "PENDING_HANDOVER";
  }
  if (sumRtoReceived === sumDispatched) {
    return "RETURNED_TO_SELLER";
  }
  if (sumHandedOver === sumDispatched) {
    return "HANDED_OVER";
  }
  if (sumHandedOver > 0) {
    return "PARTIALLY_HANDED_OVER";
  }
  return hasActiveCarrierReturnHistory ? "RETURNED_TO_SELLER" : "PENDING_HANDOVER";
}

async function hasActiveUnreversedCarrierReturnInTx(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  shipmentId: string
): Promise<boolean> {
  const rows = await tx.$queryRaw<Array<{ hasReturn: boolean }>>`
    SELECT EXISTS (
      SELECT 1
      FROM "ShipmentDispatchItem" d
      WHERE d."workspaceId" = ${workspaceId}
        AND d."shipmentId" = ${shipmentId}
        AND d."entryType" = 'DISPATCH'
        AND d."dispatchQty" > COALESCE((
          SELECT SUM(r."dispatchQty")
          FROM "ShipmentDispatchItem" r
          WHERE r."workspaceId" = ${workspaceId}
            AND r."parentDispatchItemId" = d."id"
            AND r."entryType" = 'REVERSAL'
        ), 0)
        AND EXISTS (
          SELECT 1
          FROM "AuditLog" a
          WHERE a."workspaceId" = ${workspaceId}
            AND a."resource" = 'ShipmentDispatchItem'
            AND a."resourceId" = d."id"
            AND a."action" = 'CARRIER_RETURN_TO_SELLER'
        )
    ) AS "hasReturn"
  `;
  return Boolean(rows[0]?.hasReturn);
}

/**
 * Evaluates authoritative Phase 3.1J F.8 readiness validity (`readyAt != null && readyVersion === readinessVersion`).
 */
export function isShipmentReady(state: ShipmentReadinessState): boolean {
  return (
    state.readinessVersion >= 0 &&
    state.readyAt !== null &&
    state.readyVersion !== null &&
    state.readyVersion === state.readinessVersion
  );
}

/**
 * Computes deterministic 14-priority cached `Shipment.internalStatus` projection
 * strictly obeying Phase 3.1J §7.6 quantities and F.8 persisted readiness rules.
 */
export function computeShipmentInternalStatus(params: {
  readinessVersion: number;
  readyVersion: number | null;
  readyAt: Date | null;
  items: readonly ShipmentItemStatusQuantities[];
}): ShipmentInternalStatus {
  const { readinessVersion, readyVersion, readyAt, items } = params;

  if (!Number.isSafeInteger(readinessVersion) || readinessVersion < 0) {
    throw new InvalidInventoryInvariantError(
      "Shipment readinessVersion cannot be negative",
      "INVALID_QUANTITY_INVARIANT"
    );
  }

  const pairValid =
    (readyAt === null && readyVersion === null) ||
    (readyAt !== null && readyVersion !== null);
  if (!pairValid || (readyVersion !== null && readyVersion !== readinessVersion)) {
    throw new InvalidInventoryInvariantError(
      "Shipment readyVersion and readyAt must be paired and match readinessVersion",
      "INVALID_QUANTITY_INVARIANT"
    );
  }

  if (items.length === 0) {
    return "PENDING";
  }

  let sumAllocated = 0;
  let sumCancelled = 0;
  let sumPacked = 0;
  let sumDispatched = 0;
  let sumHandedOver = 0;
  let sumDelivered = 0;
  let sumDeliveryFailed = 0;
  let sumRtoInitiated = 0;
  let sumRtoReceived = 0;
  let sumRemainingUndispatched = 0;
  let sumInTransit = 0;

  for (const si of items) {
    const ints = [
      si.allocatedQty,
      si.packedQty,
      si.dispatchedQty,
      si.handedOverQty,
      si.cancelledQty,
      si.deliveredQty,
      si.deliveryFailedQty,
      si.rtoInitiatedQty,
      si.rtoReceivedQty,
    ];
    if (ints.some((v) => !Number.isSafeInteger(v) || v < 0) || si.allocatedQty <= 0) {
      throw new InvalidInventoryInvariantError(
        "ShipmentItem contains negative or non-positive allocated quantities",
        "INVALID_QUANTITY_INVARIANT"
      );
    }
    if (
      si.packedQty > si.allocatedQty - si.cancelledQty ||
      si.dispatchedQty > si.packedQty ||
      si.handedOverQty > si.dispatchedQty ||
      si.cancelledQty > si.allocatedQty - si.dispatchedQty ||
      si.deliveredQty + si.deliveryFailedQty + si.rtoInitiatedQty > si.handedOverQty ||
      si.rtoReceivedQty > si.rtoInitiatedQty
    ) {
      throw new InvalidInventoryInvariantError(
        "ShipmentItem counters violate frozen quantity bounds",
        "INVALID_QUANTITY_INVARIANT"
      );
    }

    sumAllocated += si.allocatedQty;
    sumCancelled += si.cancelledQty;
    sumPacked += si.packedQty;
    sumDispatched += si.dispatchedQty;
    sumHandedOver += si.handedOverQty;
    sumDelivered += si.deliveredQty;
    sumDeliveryFailed += si.deliveryFailedQty;
    sumRtoInitiated += si.rtoInitiatedQty;
    sumRtoReceived += si.rtoReceivedQty;
    sumRemainingUndispatched += si.allocatedQty - si.cancelledQty - si.dispatchedQty;
    sumInTransit += si.dispatchedQty - si.deliveredQty - si.deliveryFailedQty - si.rtoInitiatedQty;
  }

  if (
    sumDelivered + sumDeliveryFailed + sumRtoInitiated > sumHandedOver ||
    sumHandedOver > sumDispatched ||
    sumRtoReceived > sumRtoInitiated ||
    sumInTransit !== sumDispatched - sumDelivered - sumDeliveryFailed - sumRtoInitiated ||
    sumInTransit < 0
  ) {
    throw new InvalidInventoryInvariantError(
      "Aggregate ShipmentItem quantities violate §7.6 invariants",
      "INVALID_QUANTITY_INVARIANT"
    );
  }

  const ready = isShipmentReady({ readinessVersion, readyVersion, readyAt });

  // Priority 1: All items cancelled
  if (sumAllocated === sumCancelled) {
    return "CANCELLED";
  }

  // Priorities 2–4: Zero dispatched pre-dispatch states
  if (sumDispatched === 0) {
    if (sumPacked === 0) {
      return "PENDING";
    }
    const activeAllocated = sumAllocated - sumCancelled;
    if (sumPacked < activeAllocated) {
      return "PARTIALLY_PACKED";
    }
    return ready ? "READY_TO_DISPATCH" : "PACKED";
  }

  // Priority 5: Partial dispatch (active undispatched remains)
  if (sumRemainingUndispatched > 0) {
    return "PARTIALLY_DISPATCHED";
  }

  // Priorities 6–14: Fully dispatched (sumRemainingUndispatched === 0)
  if (sumDelivered === sumDispatched) {
    return "DELIVERED";
  }

  if (sumRtoReceived === sumDispatched) {
    return "RTO_DELIVERED";
  }

  if (
    sumDelivered > 0 &&
    sumRtoInitiated > 0 &&
    sumInTransit + sumDeliveryFailed === 0 &&
    sumRtoReceived === sumRtoInitiated
  ) {
    return "MIXED_DELIVERED_AND_RTO";
  }

  if (
    sumRtoInitiated > 0 &&
    (sumRtoReceived < sumRtoInitiated || sumInTransit + sumDeliveryFailed > 0)
  ) {
    return "RTO_IN_PROGRESS";
  }

  if (sumDelivered > 0 && sumRtoInitiated === 0 && sumInTransit + sumDeliveryFailed > 0) {
    return "PARTIALLY_DELIVERED";
  }

  if (
    sumDeliveryFailed > 0 &&
    sumInTransit === 0 &&
    sumDelivered + sumRtoInitiated === 0
  ) {
    return "DELIVERY_FAILED_AWAITING_RETRY";
  }

  if (sumDelivered + sumDeliveryFailed + sumRtoInitiated === 0 && sumHandedOver === 0) {
    return "DISPATCHED";
  }

  if (
    sumDelivered + sumDeliveryFailed + sumRtoInitiated === 0 &&
    sumHandedOver > 0 &&
    sumHandedOver < sumDispatched
  ) {
    return "PARTIALLY_HANDED_OVER";
  }

  if (sumInTransit > 0 && sumDelivered + sumRtoInitiated === 0) {
    return "IN_TRANSIT";
  }

  throw new InvalidInventoryInvariantError(
    "Unable to derive deterministic Shipment.internalStatus from quantity totals",
    "INVALID_QUANTITY_INVARIANT"
  );
}

export function sortTextIdsAsc(ids: readonly string[]): string[] {
  return [...new Set(ids)]
    .filter((id) => typeof id === "string" && id.length > 0)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * Acquires `FOR UPDATE` locks across `Shipment (id ASC)` and `ShipmentItem (id ASC)`
 * strictly preserving parent-before-child ordering in the global §7.0 lock hierarchy.
 */
export async function lockShipmentsAndItemsInAscendingOrderInTx(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  targetShipmentIds: readonly string[],
  relatedOrderItemIds: readonly string[] = []
): Promise<{
  shipmentsById: Map<string, LockedShipmentRow>;
  itemsByShipmentId: Map<string, LockedShipmentItemRow[]>;
  itemsById: Map<string, LockedShipmentItemRow>;
}> {
  const distinctTargetShipmentIds = sortTextIdsAsc(targetShipmentIds);
  const distinctOrderItemIds = sortTextIdsAsc(relatedOrderItemIds);

  const shipmentIdSet = new Set<string>(distinctTargetShipmentIds);
  if (distinctOrderItemIds.length > 0) {
    const discovered = await tx.$queryRaw<Array<{ shipmentId: string }>>`
      SELECT DISTINCT "shipmentId"
      FROM "ShipmentItem"
      WHERE "workspaceId" = ${workspaceId}
        AND "orderItemId" = ANY(${distinctOrderItemIds}::text[])
    `;
    for (const row of discovered) {
      if (row.shipmentId) {
        shipmentIdSet.add(row.shipmentId);
      }
    }
  }

  const allShipmentIds = sortTextIdsAsc([...shipmentIdSet]);
  if (allShipmentIds.length === 0) {
    return {
      shipmentsById: new Map(),
      itemsByShipmentId: new Map(),
      itemsById: new Map(),
    };
  }

  const lockedShipments = await tx.$queryRaw<LockedShipmentRow[]>`
    SELECT
      "id", "workspaceId", "orderId", "warehouseId", "externalShipmentId",
      "internalStatus", "handoverStatus", "carrierName", "awbNumber", "trackingUrl", "labelUrl",
      "weightKg", "lengthCm", "widthCm", "heightCm",
      "dispatchedAt", "handedOverAt", "deliveredAt", "rtoInitiatedAt", "rtoReceivedAt",
      "readinessVersion", "readyVersion", "readyAt", "createdAt", "updatedAt"
    FROM "Shipment"
    WHERE "workspaceId" = ${workspaceId}
      AND "id" = ANY(${allShipmentIds}::text[])
    ORDER BY "id" ASC
    FOR UPDATE
  `;

  if (lockedShipments.length !== allShipmentIds.length) {
    throw new DomainNotFoundError(
      "One or more shipments were not found in this workspace",
      "SHIPMENT_NOT_FOUND"
    );
  }

  const lockedItems = await tx.$queryRaw<LockedShipmentItemRow[]>`
    SELECT
      "id", "workspaceId", "shipmentId", "orderItemId",
      "allocatedQty", "packedQty", "dispatchedQty", "handedOverQty",
      "cancelledQty", "deliveredQty", "deliveryFailedQty", "rtoInitiatedQty", "rtoReceivedQty",
      "createdAt", "updatedAt"
    FROM "ShipmentItem"
    WHERE "workspaceId" = ${workspaceId}
      AND "shipmentId" = ANY(${allShipmentIds}::text[])
    ORDER BY "id" ASC
    FOR UPDATE
  `;

  const shipmentsById = new Map<string, LockedShipmentRow>();
  const itemsByShipmentId = new Map<string, LockedShipmentItemRow[]>();
  const itemsById = new Map<string, LockedShipmentItemRow>();

  for (const s of lockedShipments) {
    shipmentsById.set(s.id, s);
    itemsByShipmentId.set(s.id, []);
  }

  for (const si of lockedItems) {
    const list = itemsByShipmentId.get(si.shipmentId);
    if (list) {
      list.push(si);
    }
    itemsById.set(si.id, si);
  }

  return { shipmentsById, itemsByShipmentId, itemsById };
}

/**
 * Updates `Shipment` readiness (`F.8`), `dispatchedAt` (`F.9`), and cached `internalStatus`
 * (`§7.6`) atomically while holding `Shipment` and `ShipmentItem` `FOR UPDATE` locks.
 */
export async function applyShipmentStateAndStatusInTx(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  shipment: LockedShipmentRow,
  shipmentItems: readonly ShipmentItemStatusQuantities[],
  options: {
    invalidateReadiness?: boolean;
    approveReadinessAt?: Date;
    setFirstDispatchedAt?: Date;
    setFirstHandedOverAt?: Date;
    setFirstDeliveredAt?: Date;
    setFirstRtoInitiatedAt?: Date;
    setFirstRtoReceivedAt?: Date;
    hasActiveCarrierReturnHistory?: boolean;
  } = {}
): Promise<{
  readinessVersion: number;
  readyVersion: number | null;
  readyAt: Date | null;
  internalStatus: ShipmentInternalStatus;
  handoverStatus: ShipmentHandoverStatus;
  dispatchedAt: Date | null;
  handedOverAt: Date | null;
  deliveredAt: Date | null;
  rtoInitiatedAt: Date | null;
  rtoReceivedAt: Date | null;
}> {
  if (options.invalidateReadiness && options.approveReadinessAt) {
    throw new InvalidInventoryInvariantError(
      "Cannot simultaneously invalidate and approve shipment readiness"
    );
  }

  let nextReadinessVersion = shipment.readinessVersion;
  let nextReadyVersion = shipment.readyVersion;
  let nextReadyAt = shipment.readyAt;

  if (options.invalidateReadiness) {
    nextReadinessVersion = shipment.readinessVersion + 1;
    nextReadyVersion = null;
    nextReadyAt = null;
  } else if (options.approveReadinessAt) {
    nextReadyVersion = shipment.readinessVersion;
    nextReadyAt = options.approveReadinessAt;
  }

  const nextInternalStatus = computeShipmentInternalStatus({
    readinessVersion: nextReadinessVersion,
    readyVersion: nextReadyVersion,
    readyAt: nextReadyAt,
    items: shipmentItems,
  });

  let sumDispatched = 0;
  let sumHandedOver = 0;
  let sumRtoReceived = 0;
  for (const si of shipmentItems) {
    sumDispatched += si.dispatchedQty;
    sumHandedOver += si.handedOverQty;
    sumRtoReceived += si.rtoReceivedQty;
  }

  let hasActiveCarrierReturnHistory = options.hasActiveCarrierReturnHistory;
  if (
    hasActiveCarrierReturnHistory === undefined &&
    sumDispatched > 0 &&
    sumHandedOver === 0 &&
    sumRtoReceived < sumDispatched &&
    shipment.handoverStatus !== "PENDING_HANDOVER"
  ) {
    hasActiveCarrierReturnHistory = await hasActiveUnreversedCarrierReturnInTx(
      tx,
      workspaceId,
      shipment.id
    );
  }

  const nextHandoverStatus = computeShipmentHandoverStatus({
    sumDispatched,
    sumHandedOver,
    sumRtoReceived,
    hasActiveCarrierReturnHistory: Boolean(hasActiveCarrierReturnHistory),
  });

  // Decision 2 & F.9: Monotonic first-occurrence timestamps; retain even after reversals, returns, or corrections.
  const nextDispatchedAt =
    shipment.dispatchedAt ?? options.setFirstDispatchedAt ?? null;
  const nextHandedOverAt =
    shipment.handedOverAt ?? options.setFirstHandedOverAt ?? null;
  const nextDeliveredAt =
    shipment.deliveredAt ?? options.setFirstDeliveredAt ?? null;
  const nextRtoInitiatedAt =
    shipment.rtoInitiatedAt ?? options.setFirstRtoInitiatedAt ?? null;
  const nextRtoReceivedAt =
    shipment.rtoReceivedAt ?? options.setFirstRtoReceivedAt ?? null;

  const readinessChanged =
    nextReadinessVersion !== shipment.readinessVersion ||
    nextReadyVersion !== shipment.readyVersion ||
    (nextReadyAt?.getTime() ?? null) !== (shipment.readyAt?.getTime() ?? null);
  const statusChanged = nextInternalStatus !== shipment.internalStatus;
  const handoverStatusChanged = nextHandoverStatus !== shipment.handoverStatus;
  const timestampsChanged =
    (nextDispatchedAt?.getTime() ?? null) !== (shipment.dispatchedAt?.getTime() ?? null) ||
    (nextHandedOverAt?.getTime() ?? null) !== (shipment.handedOverAt?.getTime() ?? null) ||
    (nextDeliveredAt?.getTime() ?? null) !== (shipment.deliveredAt?.getTime() ?? null) ||
    (nextRtoInitiatedAt?.getTime() ?? null) !== (shipment.rtoInitiatedAt?.getTime() ?? null) ||
    (nextRtoReceivedAt?.getTime() ?? null) !== (shipment.rtoReceivedAt?.getTime() ?? null);

  if (readinessChanged || statusChanged || handoverStatusChanged || timestampsChanged) {
    await tx.shipment.update({
      where: {
        workspaceId_id: {
          workspaceId,
          id: shipment.id,
        },
      },
      data: {
        readinessVersion: nextReadinessVersion,
        readyVersion: nextReadyVersion,
        readyAt: nextReadyAt,
        internalStatus: nextInternalStatus,
        handoverStatus: nextHandoverStatus,
        dispatchedAt: nextDispatchedAt,
        handedOverAt: nextHandedOverAt,
        deliveredAt: nextDeliveredAt,
        rtoInitiatedAt: nextRtoInitiatedAt,
        rtoReceivedAt: nextRtoReceivedAt,
      },
    });
  }

  return {
    readinessVersion: nextReadinessVersion,
    readyVersion: nextReadyVersion,
    readyAt: nextReadyAt,
    internalStatus: nextInternalStatus,
    handoverStatus: nextHandoverStatus,
    dispatchedAt: nextDispatchedAt,
    handedOverAt: nextHandedOverAt,
    deliveredAt: nextDeliveredAt,
    rtoInitiatedAt: nextRtoInitiatedAt,
    rtoReceivedAt: nextRtoReceivedAt,
  };
}
