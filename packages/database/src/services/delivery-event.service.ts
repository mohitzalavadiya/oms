import type { Prisma, ReturnItem, ReturnRequest } from "@prisma/client";
import {
  PHASE_3_2_AUDIT_ACTIONS,
  correctCarrierHandoverSchema,
  correctDeliveryConfirmedSchema,
  initiateRtoSchema,
  recordCarrierHandoverSchema,
  recordCarrierReturnToSellerSchema,
  recordDeliveryConfirmedSchema,
  recordDeliveryFailedSchema,
  recordDeliveryRetrySchema,
  recordRtoReceivedSchema,
  type CorrectCarrierHandoverInput,
  type CorrectDeliveryConfirmedInput,
  type DeliveryCorrectionDestination,
  type DeliverySourceState,
  type DispatchCustodySnapshot,
  type InitiateRtoInput,
  type RecordCarrierHandoverInput,
  type RecordCarrierReturnToSellerInput,
  type RecordDeliveryConfirmedInput,
  type RecordDeliveryFailedInput,
  type RecordDeliveryRetryInput,
  type RecordRtoReceivedInput,
} from "@oms/shared";
import { prisma } from "../client";
import { appendTransactionalAuditEvent, type TransactionalAuditClient } from "../transactions/audit-strict";
import {
  IdempotencyConflictError,
  createAuditLogIdempotencyResolver,
  withIdempotency,
  type AuditLogIdempotentRecord,
  type ExpectedAuditLogIdempotentRequest,
} from "../transactions/idempotency";
import { withSerializableRetry } from "../transactions/retry";
import type { TenantContext } from "../transactions/tenant-context";
import {
  DomainConflictError,
  DomainNotFoundError,
  DomainValidationError,
  InvalidInventoryInvariantError,
  recordServiceAuditEvent,
  requireNonEmptyId,
  requireServiceTenantContext,
  translateServiceError,
  validateServiceDto,
} from "./errors";
import {
  applyShipmentStateAndStatusInTx,
  computeShipmentHandoverStatus,
  fetchShipmentFullOutsideTx,
  lockCustodyAuditLogsForDispatchesInTx,
  lockShipmentDispatchItemsForItemsInTx,
  lockShipmentsAndItemsInAscendingOrderInTx,
  projectDispatchCustodyFromAuditEvents,
  type LockedCustodyAuditLogRow,
  type LockedShipmentDispatchItemRow,
  type ProjectedDispatchCustody,
} from "./shipment-helpers.internal";

export { computeShipmentHandoverStatus };

const MAX_AUDIT_IDEMPOTENCY_KEY_LENGTH = 255;

const AUDIT_LOG_UNIQUE_TARGET = {
  prismaModelName: "AuditLog",
  qualifiedConstraintTargets: ["AuditLog_idempotencyKey_key"],
  modelScopedFieldTargets: [["idempotencyKey"]],
} as const;

const auditLogIdempotencyResolver = createAuditLogIdempotencyResolver<
  AuditLogRecordSummary,
  ExpectedAuditLogIdempotentRequest
>({
  ...AUDIT_LOG_UNIQUE_TARGET,
  findExistingOutsideTx: async (expected) => {
    const existing = await prisma.auditLog.findUnique({
      where: { idempotencyKey: expected.idempotencyKey },
      select: {
        id: true,
        workspaceId: true,
        actorId: true,
        action: true,
        resource: true,
        resourceId: true,
        idempotencyKey: true,
        metadata: true,
        createdAt: true,
      },
    });
    return existing;
  },
});

export interface AuditLogRecordSummary extends AuditLogIdempotentRecord {
  actorId: string | null;
  createdAt: Date;
}

export interface DeliveryEventTransitionResult {
  idempotent: boolean;
  auditEvent: AuditLogRecordSummary;
  shipment: NonNullable<Awaited<ReturnType<typeof fetchShipmentFullOutsideTx>>>;
  dispatchCustody: DispatchCustodySnapshot | null;
}

export interface ShipmentDeliveryCustodySummary {
  shipment: NonNullable<Awaited<ReturnType<typeof fetchShipmentFullOutsideTx>>>;
  totals: {
    dispatchedQty: number;
    handedOverQty: number;
    awaitingHandoverQty: number;
    carrierInTransitQty: number;
    deliveredQty: number;
    deliveryFailedQty: number;
    rtoInitiatedQty: number;
    rtoReceivedQty: number;
    pendingRtoReceiptQty: number;
    maxReversibleQty: number;
  };
  dispatches: DispatchCustodySnapshot[];
}

interface ReviewAuditSpec {
  action:
    | typeof PHASE_3_2_AUDIT_ACTIONS.HANDOVER_CONFLICT_REVIEW_REQUIRED
    | typeof PHASE_3_2_AUDIT_ACTIONS.DELIVERY_ATTRIBUTION_REVIEW_REQUIRED;
  resource: "ShipmentDispatchItem" | "ShipmentItem";
  resourceId: string;
  metadata: Record<string, unknown>;
}

class ReviewRequiredConflictError extends DomainConflictError {
  readonly reviewAudit: ReviewAuditSpec;

  constructor(message: string, code: string, reviewAudit: ReviewAuditSpec) {
    super(message, code);
    this.name = "ReviewRequiredConflictError";
    this.reviewAudit = reviewAudit;
  }
}

function normalizeOptionalReason(value: string | null | undefined): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseOptionalEventAt(value: string | Date | undefined): Date | undefined {
  if (value === undefined) {
    return undefined;
  }
  const parsed = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (!Number.isFinite(parsed.getTime())) {
    throw new DomainValidationError("eventAt must be a valid Date or ISO string");
  }
  return parsed;
}

function validateIdempotencyKeyBounds(key: string): string {
  const trimmed = key.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_AUDIT_IDEMPOTENCY_KEY_LENGTH) {
    throw new DomainValidationError(
      `Assembled idempotencyKey must be between 1 and ${MAX_AUDIT_IDEMPOTENCY_KEY_LENGTH} characters`
    );
  }
  if (!/^[\x21-\x7E]+$/.test(trimmed)) {
    throw new DomainValidationError(
      "Idempotency key must contain printable non-whitespace ASCII characters"
    );
  }
  return trimmed;
}

function toDispatchCustodySnapshot(
  projected: ProjectedDispatchCustody
): DispatchCustodySnapshot {
  return {
    dispatchItemId: projected.dispatchItemId,
    shipmentId: projected.shipmentId,
    shipmentItemId: projected.shipmentItemId,
    dispatchedQty: projected.dispatchedQty,
    reversedQty: projected.reversedQty,
    unreversedQty: projected.unreversedQty,
    confirmedHandoverQty: projected.confirmedHandoverQty,
    handoverCorrectionNetQty: projected.handoverCorrectionNetQty,
    returnedToSellerQty: projected.returnedToSellerQty,
    effectiveHandedOverQty: projected.effectiveHandedOverQty,
    awaitingHandoverQty: projected.awaitingHandoverQty,
    carrierInTransitQty: projected.carrierInTransitQty,
    deliveredQty: projected.deliveredQty,
    deliveryFailedQty: projected.deliveryFailedQty,
    rtoInitiatedQty: projected.rtoInitiatedQty,
    rtoReceivedQty: projected.rtoReceivedQty,
    pendingRtoReceiptQty: projected.pendingRtoReceiptQty,
    maxReversibleQty: projected.maxReversibleQty,
  };
}

type Batch5TransitionAction =
  | typeof PHASE_3_2_AUDIT_ACTIONS.CARRIER_HANDOVER_CONFIRMED
  | typeof PHASE_3_2_AUDIT_ACTIONS.CARRIER_HANDOVER_CORRECTED
  | typeof PHASE_3_2_AUDIT_ACTIONS.CARRIER_RETURN_TO_SELLER
  | typeof PHASE_3_2_AUDIT_ACTIONS.DELIVERY_CONFIRMED
  | typeof PHASE_3_2_AUDIT_ACTIONS.DELIVERY_FAILED
  | typeof PHASE_3_2_AUDIT_ACTIONS.DELIVERY_RETRY_ATTEMPTED
  | typeof PHASE_3_2_AUDIT_ACTIONS.RTO_INITIATED
  | typeof PHASE_3_2_AUDIT_ACTIONS.RTO_RECEIVED
  | typeof PHASE_3_2_AUDIT_ACTIONS.DELIVERY_CORRECTED;

interface MetadataBuildParams {
  action: Batch5TransitionAction;
  shipmentId: string;
  shipmentItemId: string;
  dispatchItemId: string;
  qty: number;
  qtyDelta: number;
  eventId?: string;
  clientUuid?: string;
  sourceState?: DeliverySourceState;
  correctionDestination?: DeliveryCorrectionDestination;
  targetAuditLogId?: string;
  targetIdempotencyKey?: string | null;
  explicitEventAt?: Date;
  reason?: string;
}

/**
 * Validates and builds strictly formatted Batch 5 `AuditLog.metadata` (F.9 + negative-qty guard).
 * Never emits negative `qty` and omits volatile timestamps when `eventAt` was not supplied by caller.
 */
function buildValidatedDeliveryAuditMetadata(
  params: MetadataBuildParams
): Record<string, unknown> {
  if (!Number.isSafeInteger(params.qty) || params.qty <= 0) {
    throw new DomainValidationError(
      `Delivery audit metadata qty for ${params.action} must be a positive safe integer`
    );
  }
  if (!Number.isSafeInteger(params.qtyDelta)) {
    throw new DomainValidationError(
      `Delivery audit metadata qtyDelta for ${params.action} must be a safe integer`
    );
  }

  switch (params.action) {
    case PHASE_3_2_AUDIT_ACTIONS.CARRIER_HANDOVER_CONFIRMED:
    case PHASE_3_2_AUDIT_ACTIONS.DELIVERY_FAILED:
    case PHASE_3_2_AUDIT_ACTIONS.RTO_RECEIVED:
      if (params.qtyDelta !== params.qty) {
        throw new DomainValidationError(`${params.action} requires qtyDelta === qty`);
      }
      break;
    case PHASE_3_2_AUDIT_ACTIONS.CARRIER_HANDOVER_CORRECTED:
      if (params.qtyDelta === 0 || Math.abs(params.qtyDelta) !== params.qty) {
        throw new DomainValidationError(
          "CARRIER_HANDOVER_CORRECTED requires non-zero qtyDelta matching |qtyDelta| === qty"
        );
      }
      if (!params.targetAuditLogId || !params.clientUuid) {
        throw new DomainValidationError(
          "CARRIER_HANDOVER_CORRECTED requires targetAuditLogId and clientUuid"
        );
      }
      break;
    case PHASE_3_2_AUDIT_ACTIONS.CARRIER_RETURN_TO_SELLER:
      if (params.qtyDelta !== -params.qty) {
        throw new DomainValidationError(
          "CARRIER_RETURN_TO_SELLER requires qty > 0 and qtyDelta === -qty"
        );
      }
      break;
    case PHASE_3_2_AUDIT_ACTIONS.DELIVERY_CONFIRMED:
    case PHASE_3_2_AUDIT_ACTIONS.RTO_INITIATED:
      if (params.qtyDelta !== params.qty) {
        throw new DomainValidationError(`${params.action} requires qtyDelta === qty`);
      }
      if (params.sourceState !== "IN_TRANSIT" && params.sourceState !== "FAILED") {
        throw new DomainValidationError(
          `${params.action} requires sourceState IN_TRANSIT or FAILED`
        );
      }
      break;
    case PHASE_3_2_AUDIT_ACTIONS.DELIVERY_RETRY_ATTEMPTED:
      if (params.qtyDelta !== 0) {
        throw new DomainValidationError("DELIVERY_RETRY_ATTEMPTED requires qtyDelta === 0");
      }
      break;
    case PHASE_3_2_AUDIT_ACTIONS.DELIVERY_CORRECTED:
      if (params.qtyDelta !== -params.qty) {
        throw new DomainValidationError(
          "DELIVERY_CORRECTED requires qty > 0 and qtyDelta === -qty"
        );
      }
      if (
        params.correctionDestination !== "CARRIER_IN_TRANSIT" &&
        params.correctionDestination !== "RTO_INITIATED"
      ) {
        throw new DomainValidationError(
          "DELIVERY_CORRECTED requires correctionDestination CARRIER_IN_TRANSIT or RTO_INITIATED"
        );
      }
      if (!params.targetAuditLogId || !params.clientUuid) {
        throw new DomainValidationError(
          "DELIVERY_CORRECTED requires targetAuditLogId and clientUuid"
        );
      }
      break;
  }

  const metadata: Record<string, unknown> = {
    shipmentId: params.shipmentId,
    shipmentItemId: params.shipmentItemId,
    dispatchItemId: params.dispatchItemId,
    qty: params.qty,
    qtyDelta: params.qtyDelta,
  };

  if (params.eventId !== undefined) {
    metadata.eventId = params.eventId;
  }
  if (params.clientUuid !== undefined) {
    metadata.clientUuid = params.clientUuid;
  }
  if (params.sourceState !== undefined) {
    metadata.sourceState = params.sourceState;
  }
  if (params.correctionDestination !== undefined) {
    metadata.correctionDestination = params.correctionDestination;
  }
  if (params.targetAuditLogId !== undefined) {
    metadata.targetAuditLogId = params.targetAuditLogId;
    metadata.targetIdempotencyKey = params.targetIdempotencyKey ?? null;
  }
  if (params.explicitEventAt !== undefined) {
    metadata.eventAt = params.explicitEventAt.toISOString();
  }
  if (params.reason !== undefined) {
    metadata.reason = params.reason;
  }

  return metadata;
}

function buildBatch5IdempotencyKey(params: {
  action: Batch5TransitionAction;
  workspaceId: string;
  dispatchItemId: string;
  eventId?: string;
  clientUuid?: string;
  sourceState?: DeliverySourceState;
  targetAuditLogId?: string;
  explicitIdempotencyKey?: string;
}): string {
  if (params.explicitIdempotencyKey !== undefined) {
    return validateIdempotencyKeyBounds(params.explicitIdempotencyKey);
  }

  const {
    action,
    workspaceId,
    dispatchItemId,
    eventId,
    clientUuid,
    sourceState,
    targetAuditLogId,
  } = params;

  switch (action) {
    case PHASE_3_2_AUDIT_ACTIONS.CARRIER_HANDOVER_CONFIRMED:
      return validateIdempotencyKeyBounds(`handover:${workspaceId}:${dispatchItemId}:${eventId}`);
    case PHASE_3_2_AUDIT_ACTIONS.CARRIER_HANDOVER_CORRECTED:
      return validateIdempotencyKeyBounds(
        `handover:corr:${workspaceId}:${dispatchItemId}:${targetAuditLogId}:${clientUuid}`
      );
    case PHASE_3_2_AUDIT_ACTIONS.CARRIER_RETURN_TO_SELLER:
      return validateIdempotencyKeyBounds(
        `handover:return:${workspaceId}:${dispatchItemId}:${eventId}`
      );
    case PHASE_3_2_AUDIT_ACTIONS.DELIVERY_CONFIRMED:
      return validateIdempotencyKeyBounds(
        `deliv:success:${workspaceId}:${dispatchItemId}:${sourceState}:${eventId}`
      );
    case PHASE_3_2_AUDIT_ACTIONS.DELIVERY_FAILED:
      return validateIdempotencyKeyBounds(`deliv:fail:${workspaceId}:${dispatchItemId}:${eventId}`);
    case PHASE_3_2_AUDIT_ACTIONS.DELIVERY_RETRY_ATTEMPTED:
      return validateIdempotencyKeyBounds(`deliv:retry:${workspaceId}:${dispatchItemId}:${eventId}`);
    case PHASE_3_2_AUDIT_ACTIONS.RTO_INITIATED:
      return validateIdempotencyKeyBounds(
        `deliv:rto:${workspaceId}:${dispatchItemId}:${sourceState}:${eventId}`
      );
    case PHASE_3_2_AUDIT_ACTIONS.RTO_RECEIVED:
      return validateIdempotencyKeyBounds(
        `deliv:rtorecv:${workspaceId}:${dispatchItemId}:${eventId}`
      );
    case PHASE_3_2_AUDIT_ACTIONS.DELIVERY_CORRECTED:
      return validateIdempotencyKeyBounds(
        `deliv:corr:${workspaceId}:${dispatchItemId}:${targetAuditLogId}:${clientUuid}`
      );
  }
}

async function persistPostRollbackReviewAudit(
  tenantCtx: TenantContext,
  reviewAudit: ReviewAuditSpec
): Promise<void> {
  // Executed strictly outside any aborted/rolled-back transaction and intentionally omits idempotencyKey.
  await withSerializableRetry(() =>
    prisma.$transaction(async (reviewTx) => {
      await appendTransactionalAuditEvent(reviewTx as unknown as TransactionalAuditClient, {
        context: tenantCtx,
        action: reviewAudit.action,
        resource: reviewAudit.resource,
        resourceId: reviewAudit.resourceId,
        metadata: reviewAudit.metadata,
      });
    })
  );
}

function projectAllShipmentDispatches(
  dispatchRows: readonly LockedShipmentDispatchItemRow[],
  auditEvents: readonly LockedCustodyAuditLogRow[]
): {
  dispatchesById: Map<string, LockedShipmentDispatchItemRow>;
  originalDispatchesByShipmentItemId: Map<string, LockedShipmentDispatchItemRow[]>;
  projectedByDispatchId: Map<string, ProjectedDispatchCustody>;
} {
  const dispatchesById = new Map<string, LockedShipmentDispatchItemRow>();
  const originalDispatchesByShipmentItemId = new Map<string, LockedShipmentDispatchItemRow[]>();
  const reversalsByParentId = new Map<string, LockedShipmentDispatchItemRow[]>();
  const auditEventsByDispatchId = new Map<string, LockedCustodyAuditLogRow[]>();

  for (const row of dispatchRows) {
    dispatchesById.set(row.id, row);
    if (row.entryType === "DISPATCH") {
      const list = originalDispatchesByShipmentItemId.get(row.shipmentItemId) ?? [];
      list.push(row);
      originalDispatchesByShipmentItemId.set(row.shipmentItemId, list);
    } else if (row.entryType === "REVERSAL" && row.parentDispatchItemId) {
      const revList = reversalsByParentId.get(row.parentDispatchItemId) ?? [];
      revList.push(row);
      reversalsByParentId.set(row.parentDispatchItemId, revList);
    }
  }

  for (const ev of auditEvents) {
    if (!ev.resourceId) continue;
    const list = auditEventsByDispatchId.get(ev.resourceId) ?? [];
    list.push(ev);
    auditEventsByDispatchId.set(ev.resourceId, list);
  }

  const projectedByDispatchId = new Map<string, ProjectedDispatchCustody>();
  for (const row of dispatchRows) {
    if (row.entryType !== "DISPATCH") continue;
    const projected = projectDispatchCustodyFromAuditEvents({
      dispatchRow: row,
      priorReversals: reversalsByParentId.get(row.id) ?? [],
      auditEvents: auditEventsByDispatchId.get(row.id) ?? [],
    });
    projectedByDispatchId.set(row.id, projected);
  }

  return {
    dispatchesById,
    originalDispatchesByShipmentItemId,
    projectedByDispatchId,
  };
}

interface TransitionSpec {
  action: Batch5TransitionAction;
  shipmentId: string;
  shipmentItemId?: string | null;
  dispatchItemId?: string | null;
  targetAuditLogId?: string;
  expectedTargetAction?:
    | typeof PHASE_3_2_AUDIT_ACTIONS.CARRIER_HANDOVER_CONFIRMED
    | typeof PHASE_3_2_AUDIT_ACTIONS.DELIVERY_CONFIRMED;
  eventId?: string;
  clientUuid?: string;
  qty: number;
  qtyDelta: number;
  sourceState?: DeliverySourceState;
  correctionDestination?: DeliveryCorrectionDestination;
  explicitEventAt?: Date;
  explicitIdempotencyKey?: string;
  reason?: string;
}

async function resolveTargetForExecutionOutsideTx(params: {
  workspaceId: string;
  spec: TransitionSpec;
}): Promise<{
  shipmentItemId: string;
  dispatchItemId: string;
  attributionWasOmitted: boolean;
  targetIdempotencyKey: string | null;
}> {
  const { workspaceId, spec } = params;

  // Target-driven resolution for corrections (`targetAuditLogId`).
  if (spec.targetAuditLogId !== undefined) {
    const targetLog = await prisma.auditLog.findFirst({
      where: {
        id: spec.targetAuditLogId,
        workspaceId,
      },
      select: {
        id: true,
        action: true,
        resource: true,
        resourceId: true,
        idempotencyKey: true,
      },
    });

    if (!targetLog) {
      throw new DomainNotFoundError(
        "Target audit log event was not found in this workspace",
        "TARGET_AUDIT_LOG_NOT_FOUND"
      );
    }

    if (
      targetLog.resource !== "ShipmentDispatchItem" ||
      targetLog.action !== spec.expectedTargetAction ||
      !targetLog.resourceId
    ) {
      throw new DomainConflictError(
        `Target audit log must be a ${spec.expectedTargetAction} event on a ShipmentDispatchItem`,
        "INVALID_CORRECTION_TARGET"
      );
    }

    if (spec.dispatchItemId && spec.dispatchItemId !== targetLog.resourceId) {
      throw new DomainConflictError(
        "Target audit log does not belong to the specified dispatchItemId",
        "CORRECTION_TARGET_MISMATCH"
      );
    }

    const dispatchRow = await prisma.shipmentDispatchItem.findFirst({
      where: {
        id: targetLog.resourceId,
        workspaceId,
      },
      select: {
        id: true,
        shipmentId: true,
        shipmentItemId: true,
        entryType: true,
      },
    });

    if (!dispatchRow) {
      throw new DomainNotFoundError(
        "Target dispatch row was not found in this workspace",
        "DISPATCH_ITEM_NOT_FOUND"
      );
    }
    if (dispatchRow.entryType !== "DISPATCH") {
      throw new DomainConflictError(
        "Target audit log must reference an original DISPATCH entry",
        "INVALID_DISPATCH_ENTRY_TYPE"
      );
    }
    if (dispatchRow.shipmentId !== spec.shipmentId) {
      throw new DomainConflictError(
        "Target audit log does not belong to the specified shipmentId",
        "CORRECTION_TARGET_MISMATCH"
      );
    }
    if (spec.shipmentItemId && spec.shipmentItemId !== dispatchRow.shipmentItemId) {
      throw new DomainConflictError(
        "Target audit log does not belong to the specified shipmentItemId",
        "CORRECTION_TARGET_MISMATCH"
      );
    }

    return {
      shipmentItemId: dispatchRow.shipmentItemId,
      dispatchItemId: dispatchRow.id,
      attributionWasOmitted: false,
      targetIdempotencyKey: targetLog.idempotencyKey ?? null,
    };
  }

  // Non-correction events ALWAYS have required `shipmentItemId`.
  const shipmentItemId = spec.shipmentItemId!;

  if (spec.dispatchItemId) {
    return {
      shipmentItemId,
      dispatchItemId: spec.dispatchItemId,
      attributionWasOmitted: false,
      targetIdempotencyKey: null,
    };
  }

  // Decision 3 pre-resolution when `dispatchItemId` is omitted: verify tenant shipment + item first.
  const shipment = await prisma.shipment.findFirst({
    where: { id: spec.shipmentId, workspaceId },
    select: { id: true },
  });
  if (!shipment) {
    throw new DomainNotFoundError("Shipment was not found in this workspace", "SHIPMENT_NOT_FOUND");
  }

  const shipmentItem = await prisma.shipmentItem.findFirst({
    where: {
      id: shipmentItemId,
      shipmentId: spec.shipmentId,
      workspaceId,
    },
    select: { id: true },
  });
  if (!shipmentItem) {
    throw new DomainNotFoundError(
      "ShipmentItem was not found on the target shipment",
      "SHIPMENT_ITEM_NOT_FOUND"
    );
  }

  const dispatches = await prisma.shipmentDispatchItem.findMany({
    where: {
      workspaceId,
      shipmentId: spec.shipmentId,
      shipmentItemId,
      entryType: "DISPATCH",
    },
    select: { id: true },
    orderBy: [{ dispatchSequence: "asc" }, { id: "asc" }],
  });

  if (dispatches.length === 0) {
    throw new DomainConflictError(
      "No dispatch batch exists for this shipment item",
      "NO_DISPATCH_FOR_SHIPMENT_ITEM"
    );
  }

  if (dispatches.length > 1) {
    throw new ReviewRequiredConflictError(
      "dispatchItemId is required when multiple DISPATCH rows exist for this ShipmentItem",
      "AMBIGUOUS_DISPATCH_ATTRIBUTION",
      {
        action: PHASE_3_2_AUDIT_ACTIONS.DELIVERY_ATTRIBUTION_REVIEW_REQUIRED,
        resource: "ShipmentItem",
        resourceId: shipmentItem.id,
        metadata: {
          shipmentId: spec.shipmentId,
          shipmentItemId: shipmentItem.id,
          attemptedAction: spec.action,
          ...(spec.eventId ? { eventId: spec.eventId } : {}),
          totalOriginalDispatchCount: dispatches.length,
          candidateDispatchItemIds: dispatches.map((d) => d.id),
        },
      }
    );
  }

  return {
    shipmentItemId,
    dispatchItemId: dispatches[0].id,
    attributionWasOmitted: true,
    targetIdempotencyKey: null,
  };
}

function evaluateAndComputeUpdatesInTx(params: {
  spec: TransitionSpec;
  shipmentId: string;
  shipmentItemId: string;
  dispatchRow: LockedShipmentDispatchItemRow;
  projected: ProjectedDispatchCustody;
  effectiveEventAt: Date;
}): {
  itemDeltas: {
    handedOverQtyDelta: number;
    deliveredQtyDelta: number;
    deliveryFailedQtyDelta: number;
    rtoInitiatedQtyDelta: number;
    rtoReceivedQtyDelta: number;
  };
  returnsInTransitIncrement: boolean;
  timestampOptions: {
    setFirstHandedOverAt?: Date;
    setFirstDeliveredAt?: Date;
    setFirstRtoInitiatedAt?: Date;
    setFirstRtoReceivedAt?: Date;
  };
} {
  const { spec, shipmentId, shipmentItemId, dispatchRow, projected, effectiveEventAt } = params;

  const conflictReview = (
    message: string,
    code: string,
    extra: Record<string, unknown> = {}
  ): ReviewRequiredConflictError =>
    new ReviewRequiredConflictError(message, code, {
      action: PHASE_3_2_AUDIT_ACTIONS.HANDOVER_CONFLICT_REVIEW_REQUIRED,
      resource: "ShipmentDispatchItem",
      resourceId: dispatchRow.id,
      metadata: {
        shipmentId,
        shipmentItemId,
        dispatchItemId: dispatchRow.id,
        attemptedAction: spec.action,
        ...(spec.eventId ? { eventId: spec.eventId } : {}),
        ...(spec.clientUuid ? { clientUuid: spec.clientUuid } : {}),
        ...(spec.targetAuditLogId ? { targetAuditLogId: spec.targetAuditLogId } : {}),
        requestedQty: spec.qty,
        requestedQtyDelta: spec.qtyDelta,
        unreversedQty: projected.unreversedQty,
        effectiveHandedOverQty: projected.effectiveHandedOverQty,
        awaitingHandoverQty: projected.awaitingHandoverQty,
        carrierInTransitQty: projected.carrierInTransitQty,
        ...extra,
      },
    });

  switch (spec.action) {
    case PHASE_3_2_AUDIT_ACTIONS.CARRIER_HANDOVER_CONFIRMED: {
      if (projected.unreversedQty <= 0 || spec.qty > projected.awaitingHandoverQty) {
        throw conflictReview(
          `Handover quantity (${spec.qty}) exceeds remaining awaiting-handover quantity (${projected.awaitingHandoverQty}) for dispatch item ${dispatchRow.id}`,
          "HANDOVER_EXCEEDS_UNREVERSED_DISPATCH"
        );
      }
      return {
        itemDeltas: {
          handedOverQtyDelta: spec.qty,
          deliveredQtyDelta: 0,
          deliveryFailedQtyDelta: 0,
          rtoInitiatedQtyDelta: 0,
          rtoReceivedQtyDelta: 0,
        },
        returnsInTransitIncrement: false,
        timestampOptions: { setFirstHandedOverAt: effectiveEventAt },
      };
    }

    case PHASE_3_2_AUDIT_ACTIONS.CARRIER_HANDOVER_CORRECTED: {
      const targetState = projected.handoverTargets.get(spec.targetAuditLogId!);
      if (!targetState) {
        throw new DomainConflictError(
          "Target CARRIER_HANDOVER_CONFIRMED audit log was not found on this dispatch item",
          "INVALID_CORRECTION_TARGET"
        );
      }

      const nextTargetEffectiveQty = targetState.effectiveQty + spec.qtyDelta;
      if (nextTargetEffectiveQty > targetState.originalQty) {
        throw conflictReview(
          `Positive handover correction (${spec.qtyDelta}) exceeds original confirmed handover quantity (${targetState.originalQty}; current effective=${targetState.effectiveQty})`,
          "HANDOVER_CORRECTION_EXCEEDS_ORIGINAL",
          {
            targetOriginalQty: targetState.originalQty,
            targetCumulativeCorrections: targetState.cumulativeDelta,
            targetEffectiveQty: targetState.effectiveQty,
          }
        );
      }
      if (nextTargetEffectiveQty < 0) {
        throw conflictReview(
          `Negative handover correction (${spec.qtyDelta}) reduces target handover event below 0 (current effective=${targetState.effectiveQty})`,
          "HANDOVER_CORRECTION_BELOW_ZERO",
          {
            targetOriginalQty: targetState.originalQty,
            targetCumulativeCorrections: targetState.cumulativeDelta,
            targetEffectiveQty: targetState.effectiveQty,
          }
        );
      }

      if (spec.qtyDelta > 0 && spec.qtyDelta > projected.awaitingHandoverQty) {
        throw conflictReview(
          `Positive handover correction (${spec.qtyDelta}) exceeds remaining awaiting-handover quantity (${projected.awaitingHandoverQty})`,
          "HANDOVER_EXCEEDS_UNREVERSED_DISPATCH",
          {
            targetOriginalQty: targetState.originalQty,
            targetEffectiveQty: targetState.effectiveQty,
          }
        );
      }

      if (spec.qtyDelta < 0 && Math.abs(spec.qtyDelta) > projected.carrierInTransitQty) {
        throw conflictReview(
          `Negative handover correction (${spec.qtyDelta}) exceeds current carrier-in-transit custody (${projected.carrierInTransitQty})`,
          "HANDOVER_CORRECTION_EXCEEDS_IN_TRANSIT",
          {
            targetOriginalQty: targetState.originalQty,
            targetEffectiveQty: targetState.effectiveQty,
          }
        );
      }

      return {
        itemDeltas: {
          handedOverQtyDelta: spec.qtyDelta,
          deliveredQtyDelta: 0,
          deliveryFailedQtyDelta: 0,
          rtoInitiatedQtyDelta: 0,
          rtoReceivedQtyDelta: 0,
        },
        returnsInTransitIncrement: false,
        timestampOptions: {},
      };
    }

    case PHASE_3_2_AUDIT_ACTIONS.CARRIER_RETURN_TO_SELLER: {
      if (spec.qty > projected.carrierInTransitQty) {
        throw conflictReview(
          `Carrier return-to-seller quantity (${spec.qty}) exceeds carrier-in-transit custody (${projected.carrierInTransitQty})`,
          "CARRIER_RETURN_EXCEEDS_IN_TRANSIT"
        );
      }
      return {
        itemDeltas: {
          handedOverQtyDelta: -spec.qty,
          deliveredQtyDelta: 0,
          deliveryFailedQtyDelta: 0,
          rtoInitiatedQtyDelta: 0,
          rtoReceivedQtyDelta: 0,
        },
        returnsInTransitIncrement: true,
        timestampOptions: {},
      };
    }

    case PHASE_3_2_AUDIT_ACTIONS.DELIVERY_CONFIRMED: {
      if (spec.sourceState === "IN_TRANSIT") {
        if (spec.qty > projected.carrierInTransitQty) {
          throw new DomainConflictError(
            `Delivery confirmation (${spec.qty}) from IN_TRANSIT exceeds carrier-in-transit quantity (${projected.carrierInTransitQty})`,
            "INSUFFICIENT_CARRIER_IN_TRANSIT"
          );
        }
        return {
          itemDeltas: {
            handedOverQtyDelta: 0,
            deliveredQtyDelta: spec.qty,
            deliveryFailedQtyDelta: 0,
            rtoInitiatedQtyDelta: 0,
            rtoReceivedQtyDelta: 0,
          },
          returnsInTransitIncrement: false,
          timestampOptions: { setFirstDeliveredAt: effectiveEventAt },
        };
      }

      if (spec.qty > projected.deliveryFailedQty) {
        throw new DomainConflictError(
          `Delivery confirmation (${spec.qty}) from FAILED exceeds failed-awaiting-retry quantity (${projected.deliveryFailedQty})`,
          "INSUFFICIENT_DELIVERY_FAILED"
        );
      }
      return {
        itemDeltas: {
          handedOverQtyDelta: 0,
          deliveredQtyDelta: spec.qty,
          deliveryFailedQtyDelta: -spec.qty,
          rtoInitiatedQtyDelta: 0,
          rtoReceivedQtyDelta: 0,
        },
        returnsInTransitIncrement: false,
        timestampOptions: { setFirstDeliveredAt: effectiveEventAt },
      };
    }

    case PHASE_3_2_AUDIT_ACTIONS.DELIVERY_FAILED: {
      if (spec.qty > projected.carrierInTransitQty) {
        throw new DomainConflictError(
          `Delivery failure (${spec.qty}) exceeds carrier-in-transit quantity (${projected.carrierInTransitQty})`,
          "INSUFFICIENT_CARRIER_IN_TRANSIT"
        );
      }
      return {
        itemDeltas: {
          handedOverQtyDelta: 0,
          deliveredQtyDelta: 0,
          deliveryFailedQtyDelta: spec.qty,
          rtoInitiatedQtyDelta: 0,
          rtoReceivedQtyDelta: 0,
        },
        returnsInTransitIncrement: false,
        timestampOptions: {},
      };
    }

    case PHASE_3_2_AUDIT_ACTIONS.DELIVERY_RETRY_ATTEMPTED: {
      if (spec.qty > projected.deliveryFailedQty) {
        throw new DomainConflictError(
          `Delivery retry attempt (${spec.qty}) exceeds failed-awaiting-retry quantity (${projected.deliveryFailedQty})`,
          "INSUFFICIENT_DELIVERY_FAILED"
        );
      }
      return {
        itemDeltas: {
          handedOverQtyDelta: 0,
          deliveredQtyDelta: 0,
          deliveryFailedQtyDelta: 0,
          rtoInitiatedQtyDelta: 0,
          rtoReceivedQtyDelta: 0,
        },
        returnsInTransitIncrement: false,
        timestampOptions: {},
      };
    }

    case PHASE_3_2_AUDIT_ACTIONS.RTO_INITIATED: {
      if (spec.sourceState === "IN_TRANSIT") {
        if (spec.qty > projected.carrierInTransitQty) {
          throw new DomainConflictError(
            `RTO initiation (${spec.qty}) from IN_TRANSIT exceeds carrier-in-transit quantity (${projected.carrierInTransitQty})`,
            "INSUFFICIENT_CARRIER_IN_TRANSIT"
          );
        }
        return {
          itemDeltas: {
            handedOverQtyDelta: 0,
            deliveredQtyDelta: 0,
            deliveryFailedQtyDelta: 0,
            rtoInitiatedQtyDelta: spec.qty,
            rtoReceivedQtyDelta: 0,
          },
          returnsInTransitIncrement: false,
          timestampOptions: { setFirstRtoInitiatedAt: effectiveEventAt },
        };
      }

      if (spec.qty > projected.deliveryFailedQty) {
        throw new DomainConflictError(
          `RTO initiation (${spec.qty}) from FAILED exceeds failed-awaiting-retry quantity (${projected.deliveryFailedQty})`,
          "INSUFFICIENT_DELIVERY_FAILED"
        );
      }
      return {
        itemDeltas: {
          handedOverQtyDelta: 0,
          deliveredQtyDelta: 0,
          deliveryFailedQtyDelta: -spec.qty,
          rtoInitiatedQtyDelta: spec.qty,
          rtoReceivedQtyDelta: 0,
        },
        returnsInTransitIncrement: false,
        timestampOptions: { setFirstRtoInitiatedAt: effectiveEventAt },
      };
    }

    case PHASE_3_2_AUDIT_ACTIONS.RTO_RECEIVED: {
      if (spec.qty > projected.pendingRtoReceiptQty) {
        throw new DomainConflictError(
          `RTO receipt (${spec.qty}) exceeds pending RTO quantity (${projected.pendingRtoReceiptQty})`,
          "INSUFFICIENT_PENDING_RTO"
        );
      }
      return {
        itemDeltas: {
          handedOverQtyDelta: 0,
          deliveredQtyDelta: 0,
          deliveryFailedQtyDelta: 0,
          rtoInitiatedQtyDelta: 0,
          rtoReceivedQtyDelta: spec.qty,
        },
        returnsInTransitIncrement: false,
        timestampOptions: { setFirstRtoReceivedAt: effectiveEventAt },
      };
    }

    case PHASE_3_2_AUDIT_ACTIONS.DELIVERY_CORRECTED: {
      const targetState = projected.deliveryTargets.get(spec.targetAuditLogId!);
      if (!targetState) {
        throw new DomainConflictError(
          "Target DELIVERY_CONFIRMED audit log was not found on this dispatch item",
          "INVALID_CORRECTION_TARGET"
        );
      }

      if (spec.qty > targetState.remainingCorrectableQty || spec.qty > projected.deliveredQty) {
        throw new DomainConflictError(
          `Delivery correction (${spec.qty}) exceeds remaining correctable quantity (${targetState.remainingCorrectableQty}) for target event ${spec.targetAuditLogId}`,
          "DELIVERY_CORRECTION_EXCEEDS_CORRECTABLE"
        );
      }

      if (spec.correctionDestination === "RTO_INITIATED") {
        return {
          itemDeltas: {
            handedOverQtyDelta: 0,
            deliveredQtyDelta: -spec.qty,
            deliveryFailedQtyDelta: 0,
            rtoInitiatedQtyDelta: spec.qty,
            rtoReceivedQtyDelta: 0,
          },
          returnsInTransitIncrement: false,
          timestampOptions: { setFirstRtoInitiatedAt: effectiveEventAt },
        };
      }

      return {
        itemDeltas: {
          handedOverQtyDelta: 0,
          deliveredQtyDelta: -spec.qty,
          deliveryFailedQtyDelta: 0,
          rtoInitiatedQtyDelta: 0,
          rtoReceivedQtyDelta: 0,
        },
        returnsInTransitIncrement: false,
        timestampOptions: {},
      };
    }
  }
}

async function computeDispatchCustodyOutsideTx(
  workspaceId: string,
  dispatchItemId: string
): Promise<DispatchCustodySnapshot | null> {
  const rows = await prisma.shipmentDispatchItem.findMany({
    where: {
      workspaceId,
      OR: [{ id: dispatchItemId }, { parentDispatchItemId: dispatchItemId }],
    },
    orderBy: [{ id: "asc" }],
  });

  const dispatchRow = rows.find((r) => r.id === dispatchItemId && r.entryType === "DISPATCH");
  if (!dispatchRow) {
    return null;
  }

  const priorReversals = rows
    .filter((r) => r.entryType === "REVERSAL" && r.parentDispatchItemId === dispatchItemId)
    .map((r) => ({
      ...r,
      reservationAllocationsJson: r.reservationAllocationsJson as Prisma.JsonValue,
    }));

  const auditLogs = await prisma.auditLog.findMany({
    where: {
      workspaceId,
      resource: "ShipmentDispatchItem",
      resourceId: dispatchItemId,
      action: {
        in: [
          PHASE_3_2_AUDIT_ACTIONS.CARRIER_HANDOVER_CONFIRMED,
          PHASE_3_2_AUDIT_ACTIONS.CARRIER_HANDOVER_CORRECTED,
          PHASE_3_2_AUDIT_ACTIONS.CARRIER_RETURN_TO_SELLER,
          PHASE_3_2_AUDIT_ACTIONS.DELIVERY_CONFIRMED,
          PHASE_3_2_AUDIT_ACTIONS.DELIVERY_FAILED,
          PHASE_3_2_AUDIT_ACTIONS.RTO_INITIATED,
          PHASE_3_2_AUDIT_ACTIONS.RTO_RECEIVED,
          PHASE_3_2_AUDIT_ACTIONS.DELIVERY_CORRECTED,
        ],
      },
    },
    select: {
      id: true,
      action: true,
      resourceId: true,
      idempotencyKey: true,
      metadata: true,
      createdAt: true,
    },
    orderBy: [{ id: "asc" }],
  });

  const projected = projectDispatchCustodyFromAuditEvents({
    dispatchRow: {
      ...dispatchRow,
      reservationAllocationsJson: dispatchRow.reservationAllocationsJson as Prisma.JsonValue,
    },
    priorReversals,
    auditEvents: auditLogs,
  });

  return toDispatchCustodySnapshot(projected);
}

async function executeDeliveryTransition(
  ctx: TenantContext,
  spec: TransitionSpec
): Promise<DeliveryEventTransitionResult> {
  const tenantCtx = requireServiceTenantContext(ctx);

  try {
    const resolvedTarget = await resolveTargetForExecutionOutsideTx({
      workspaceId: tenantCtx.workspaceId,
      spec,
    });

    const idempotencyKey = buildBatch5IdempotencyKey({
      action: spec.action,
      workspaceId: tenantCtx.workspaceId,
      dispatchItemId: resolvedTarget.dispatchItemId,
      eventId: spec.eventId,
      clientUuid: spec.clientUuid,
      sourceState: spec.sourceState,
      targetAuditLogId: spec.targetAuditLogId,
      explicitIdempotencyKey: spec.explicitIdempotencyKey,
    });

    const auditMetadata = buildValidatedDeliveryAuditMetadata({
      action: spec.action,
      shipmentId: spec.shipmentId,
      shipmentItemId: resolvedTarget.shipmentItemId,
      dispatchItemId: resolvedTarget.dispatchItemId,
      qty: spec.qty,
      qtyDelta: spec.qtyDelta,
      eventId: spec.eventId,
      clientUuid: spec.clientUuid,
      sourceState: spec.sourceState,
      correctionDestination: spec.correctionDestination,
      targetAuditLogId: spec.targetAuditLogId,
      targetIdempotencyKey: resolvedTarget.targetIdempotencyKey,
      explicitEventAt: spec.explicitEventAt,
      reason: spec.reason,
    });

    const expected: ExpectedAuditLogIdempotentRequest = {
      workspaceId: tenantCtx.workspaceId,
      action: spec.action,
      resource: "ShipmentDispatchItem",
      resourceId: resolvedTarget.dispatchItemId,
      idempotencyKey,
      metadata: auditMetadata,
    };

    let preResolvedOrderId: string | null = null;
    let preResolvedOrderItemId: string | null = null;
    if (spec.action === PHASE_3_2_AUDIT_ACTIONS.DELIVERY_CORRECTED) {
      const preSi = await prisma.shipmentItem.findUnique({
        where: {
          workspaceId_id: {
            workspaceId: tenantCtx.workspaceId,
            id: resolvedTarget.shipmentItemId,
          },
        },
        select: {
          orderItemId: true,
          shipment: {
            select: {
              orderId: true,
            },
          },
        },
      });
      if (preSi) {
        preResolvedOrderId = preSi.shipment.orderId;
        preResolvedOrderItemId = preSi.orderItemId;
      }
    }

    let resolvedIdempotentInTx = false;

    const exec = await withIdempotency<AuditLogRecordSummary, ExpectedAuditLogIdempotentRequest>({
      expected,
      resolver: auditLogIdempotencyResolver,
      executeTransaction: () =>
        withSerializableRetry(() =>
          prisma.$transaction(async (tx) => {
            resolvedIdempotentInTx = false;
            const effectiveEventAt = spec.explicitEventAt ?? new Date();

            // 0. Global Lock Hierarchy (§8.1 / §4.1): for DELIVERY_CORRECTED, lock Order -> OrderItem before Shipment
            if (
              spec.action === PHASE_3_2_AUDIT_ACTIONS.DELIVERY_CORRECTED &&
              preResolvedOrderId &&
              preResolvedOrderItemId
            ) {
              await tx.$queryRaw`
                SELECT "id"
                FROM "Order"
                WHERE "workspaceId" = ${tenantCtx.workspaceId}
                  AND "id" = ${preResolvedOrderId}
                FOR UPDATE
              `;
              await tx.$queryRaw`
                SELECT "id"
                FROM "OrderItem"
                WHERE "workspaceId" = ${tenantCtx.workspaceId}
                  AND "orderId" = ${preResolvedOrderId}
                  AND "id" = ${preResolvedOrderItemId}
                ORDER BY "id" ASC
                FOR UPDATE
              `;
            }

            // 1. Global Lock Hierarchy: Shipment (id ASC) -> ShipmentItem (id ASC)
            const locks = await lockShipmentsAndItemsInAscendingOrderInTx(
              tx,
              tenantCtx.workspaceId,
              [spec.shipmentId]
            );
            const lockedShipment = locks.shipmentsById.get(spec.shipmentId);
            if (!lockedShipment) {
              throw new DomainNotFoundError(
                "Shipment was not found in this workspace",
                "SHIPMENT_NOT_FOUND"
              );
            }

            const targetShipmentItems = locks.itemsByShipmentId.get(lockedShipment.id) ?? [];
            const targetSi = locks.itemsById.get(resolvedTarget.shipmentItemId);
            if (!targetSi || targetSi.shipmentId !== lockedShipment.id) {
              throw new DomainNotFoundError(
                "ShipmentItem was not found on the target shipment",
                "SHIPMENT_ITEM_NOT_FOUND"
              );
            }

            if (
              spec.action === PHASE_3_2_AUDIT_ACTIONS.DELIVERY_CORRECTED &&
              (lockedShipment.orderId !== preResolvedOrderId ||
                targetSi.orderItemId !== preResolvedOrderItemId)
            ) {
              throw new DomainConflictError(
                "Shipment order lineage changed concurrently; please retry",
                "SHIPMENT_LINEAGE_CHANGED"
              );
            }

            // 2. Global Lock Hierarchy: ShipmentDispatchItem (id ASC)
            const lockedDispatches = await lockShipmentDispatchItemsForItemsInTx(
              tx,
              tenantCtx.workspaceId,
              targetShipmentItems.map((si) => si.id)
            );

            // 2b. Global Lock Hierarchy (§4.1 / §8.2): for DELIVERY_CORRECTED, lock ReturnRequest -> ReturnItem (ASC) before AuditLog
            let lockedReturnRequests: ReturnRequest[] = [];
            let lockedReturnItems: ReturnItem[] = [];
            if (spec.action === PHASE_3_2_AUDIT_ACTIONS.DELIVERY_CORRECTED) {
              const reqRefs = await tx.$queryRaw<Array<{ returnRequestId: string }>>`
                SELECT DISTINCT "returnRequestId"
                FROM "ReturnItem"
                WHERE "workspaceId" = ${tenantCtx.workspaceId}
                  AND "orderItemId" = ${targetSi.orderItemId}
                ORDER BY "returnRequestId" ASC
              `;
              const reqIds = reqRefs.map((r) => r.returnRequestId);
              if (reqIds.length > 0) {
                lockedReturnRequests = await tx.$queryRaw<ReturnRequest[]>`
                  SELECT *
                  FROM "ReturnRequest"
                  WHERE "workspaceId" = ${tenantCtx.workspaceId}
                    AND "id" = ANY(${reqIds}::text[])
                  ORDER BY "id" ASC
                  FOR UPDATE
                `;
                lockedReturnItems = await tx.$queryRaw<ReturnItem[]>`
                  SELECT *
                  FROM "ReturnItem"
                  WHERE "workspaceId" = ${tenantCtx.workspaceId}
                    AND "returnRequestId" = ANY(${reqIds}::text[])
                  ORDER BY "id" ASC
                  FOR UPDATE
                `;
              }
            }

            // 3. Global Lock Hierarchy: AuditLog (id ASC) for all dispatches on the shipment
            const allDispatchIds = lockedDispatches
              .filter((d) => d.entryType === "DISPATCH")
              .map((d) => d.id);
            const lockedAuditLogs = await lockCustodyAuditLogsForDispatchesInTx(
              tx,
              tenantCtx.workspaceId,
              allDispatchIds
            );

            const {
              dispatchesById,
              originalDispatchesByShipmentItemId,
              projectedByDispatchId,
            } = projectAllShipmentDispatches(lockedDispatches, lockedAuditLogs);

            // Decision 3 re-validation strictly under FOR UPDATE locks (handles concurrent second DISPATCH).
            if (resolvedTarget.attributionWasOmitted) {
              const lockedOriginalDispatches =
                originalDispatchesByShipmentItemId.get(targetSi.id) ?? [];
              if (lockedOriginalDispatches.length === 0) {
                throw new DomainConflictError(
                  "No dispatch batch exists for this shipment item",
                  "NO_DISPATCH_FOR_SHIPMENT_ITEM"
                );
              }
              if (lockedOriginalDispatches.length > 1) {
                throw new ReviewRequiredConflictError(
                  "dispatchItemId is required when multiple DISPATCH rows exist for this ShipmentItem",
                  "AMBIGUOUS_DISPATCH_ATTRIBUTION",
                  {
                    action: PHASE_3_2_AUDIT_ACTIONS.DELIVERY_ATTRIBUTION_REVIEW_REQUIRED,
                    resource: "ShipmentItem",
                    resourceId: targetSi.id,
                    metadata: {
                      shipmentId: lockedShipment.id,
                      shipmentItemId: targetSi.id,
                      attemptedAction: spec.action,
                      ...(spec.eventId ? { eventId: spec.eventId } : {}),
                      totalOriginalDispatchCount: lockedOriginalDispatches.length,
                      candidateDispatchItemIds: lockedOriginalDispatches.map((d) => d.id),
                    },
                  }
                );
              }
              if (lockedOriginalDispatches[0].id !== resolvedTarget.dispatchItemId) {
                throw new DomainConflictError(
                  "Dispatch attribution changed concurrently; please retry explicitly specifying dispatchItemId",
                  "DISPATCH_ATTRIBUTION_CHANGED"
                );
              }
            }

            const dispatchRow = dispatchesById.get(resolvedTarget.dispatchItemId);
            if (!dispatchRow) {
              throw new DomainNotFoundError(
                "Dispatch item was not found on this shipment",
                "DISPATCH_ITEM_NOT_FOUND"
              );
            }
            if (dispatchRow.entryType !== "DISPATCH") {
              throw new DomainConflictError(
                "Delivery and handover events must target an original DISPATCH entry",
                "INVALID_DISPATCH_ENTRY_TYPE"
              );
            }
            if (dispatchRow.shipmentItemId !== targetSi.id) {
              throw new DomainConflictError(
                "Dispatch item does not belong to the specified shipmentItemId",
                "DISPATCH_ITEM_MISMATCH"
              );
            }

            // Re-verify correction target lineage strictly under locked AuditLogs & Dispatches.
            if (spec.targetAuditLogId !== undefined) {
              const targetLocked = lockedAuditLogs.find((a) => a.id === spec.targetAuditLogId);
              if (!targetLocked || targetLocked.resourceId !== dispatchRow.id) {
                throw new DomainConflictError(
                  "Target audit log is not an active event on the specified dispatch item",
                  "INVALID_CORRECTION_TARGET"
                );
              }
              if (targetLocked.action !== spec.expectedTargetAction) {
                throw new DomainConflictError(
                  `Target audit log must be a ${spec.expectedTargetAction} event`,
                  "INVALID_CORRECTION_TARGET"
                );
              }
            }

            // Idempotent replay check after acquiring entity locks (handles concurrent & sequential full-qty replays cleanly).
            const existingByKey = await tx.auditLog.findUnique({
              where: { idempotencyKey },
              select: {
                id: true,
                workspaceId: true,
                actorId: true,
                action: true,
                resource: true,
                resourceId: true,
                idempotencyKey: true,
                metadata: true,
                createdAt: true,
              },
            });
            if (existingByKey) {
              if (!auditLogIdempotencyResolver.isEquivalent(existingByKey, expected)) {
                throw new IdempotencyConflictError(
                  "AUDIT_LOG",
                  "Existing record does not match expected workspace, record identity, or canonical payload"
                );
              }
              resolvedIdempotentInTx = true;
              return existingByKey;
            }

            const targetProjected = projectedByDispatchId.get(dispatchRow.id);
            if (!targetProjected) {
              throw new InvalidInventoryInvariantError(
                "Missing custody projection for locked dispatch item",
                "INVALID_QUANTITY_INVARIANT"
              );
            }

            const { itemDeltas, returnsInTransitIncrement, timestampOptions } =
              evaluateAndComputeUpdatesInTx({
                spec,
                shipmentId: lockedShipment.id,
                shipmentItemId: targetSi.id,
                dispatchRow,
                projected: targetProjected,
                effectiveEventAt,
              });

            // Phase 3.5 §4.1 Cross-Pool Guard: DELIVERY_CORRECTED must not reduce deliveredQty below active CIR reservations
            if (
              spec.action === PHASE_3_2_AUDIT_ACTIONS.DELIVERY_CORRECTED &&
              itemDeltas.deliveredQtyDelta < 0
            ) {
              const allOrderItemShipments = await tx.shipmentItem.findMany({
                where: {
                  workspaceId: tenantCtx.workspaceId,
                  orderItemId: targetSi.orderItemId,
                },
                select: {
                  deliveredQty: true,
                },
              });
              const totalDeliveredForOrderItem = allOrderItemShipments.reduce(
                (sum, row) => sum + row.deliveredQty,
                0
              );
              const reqById = new Map(lockedReturnRequests.map((r) => [r.id, r]));
              const activeCirQty = lockedReturnItems.reduce((sum, ri) => {
                if (ri.orderItemId !== targetSi.orderItemId) return sum;
                const parentReq = reqById.get(ri.returnRequestId);
                if (
                  parentReq &&
                  parentReq.returnType === "CUSTOMER_RETURN" &&
                  parentReq.status !== "CANCELLED" &&
                  parentReq.status !== "REJECTED"
                ) {
                  return sum + ri.expectedQty;
                }
                return sum;
              }, 0);

              if (totalDeliveredForOrderItem + itemDeltas.deliveredQtyDelta < activeCirQty) {
                throw new DomainConflictError(
                  `Cannot reduce delivered quantity (${totalDeliveredForOrderItem} -> ${
                    totalDeliveredForOrderItem + itemDeltas.deliveredQtyDelta
                  }) below active customer return quantity (${activeCirQty})`,
                  "DELIVERY_CORRECTION_BELOW_ACTIVE_CIR"
                );
              }
            }

            const nextHandedOverQty = targetSi.handedOverQty + itemDeltas.handedOverQtyDelta;
            const nextDeliveredQty = targetSi.deliveredQty + itemDeltas.deliveredQtyDelta;
            const nextDeliveryFailedQty =
              targetSi.deliveryFailedQty + itemDeltas.deliveryFailedQtyDelta;
            const nextRtoInitiatedQty = targetSi.rtoInitiatedQty + itemDeltas.rtoInitiatedQtyDelta;
            const nextRtoReceivedQty = targetSi.rtoReceivedQty + itemDeltas.rtoReceivedQtyDelta;

            // Assert exact ShipmentItem reconciliation against projected per-dispatch sums.
            const dispatchesOnSi = originalDispatchesByShipmentItemId.get(targetSi.id) ?? [];
            let sumSiDispatched = 0;
            let sumSiHandedOver = 0;
            let sumSiDelivered = 0;
            let sumSiDeliveryFailed = 0;
            let sumSiRtoInitiated = 0;
            let sumSiRtoReceived = 0;
            for (const d of dispatchesOnSi) {
              const p = projectedByDispatchId.get(d.id)!;
              sumSiDispatched += p.unreversedQty;
              sumSiHandedOver +=
                p.effectiveHandedOverQty + (d.id === dispatchRow.id ? itemDeltas.handedOverQtyDelta : 0);
              sumSiDelivered +=
                p.deliveredQty + (d.id === dispatchRow.id ? itemDeltas.deliveredQtyDelta : 0);
              sumSiDeliveryFailed +=
                p.deliveryFailedQty + (d.id === dispatchRow.id ? itemDeltas.deliveryFailedQtyDelta : 0);
              sumSiRtoInitiated +=
                p.rtoInitiatedQty + (d.id === dispatchRow.id ? itemDeltas.rtoInitiatedQtyDelta : 0);
              sumSiRtoReceived +=
                p.rtoReceivedQty + (d.id === dispatchRow.id ? itemDeltas.rtoReceivedQtyDelta : 0);
            }

            if (
              targetSi.dispatchedQty !== sumSiDispatched ||
              nextHandedOverQty !== sumSiHandedOver ||
              nextDeliveredQty !== sumSiDelivered ||
              nextDeliveryFailedQty !== sumSiDeliveryFailed ||
              nextRtoInitiatedQty !== sumSiRtoInitiated ||
              nextRtoReceivedQty !== sumSiRtoReceived
            ) {
              throw new InvalidInventoryInvariantError(
                "ShipmentItem custody counters fail to reconcile with per-dispatch AuditLog ledger",
                "INVALID_QUANTITY_INVARIANT"
              );
            }

            if (
              itemDeltas.handedOverQtyDelta !== 0 ||
              itemDeltas.deliveredQtyDelta !== 0 ||
              itemDeltas.deliveryFailedQtyDelta !== 0 ||
              itemDeltas.rtoInitiatedQtyDelta !== 0 ||
              itemDeltas.rtoReceivedQtyDelta !== 0
            ) {
              await tx.shipmentItem.update({
                where: {
                  workspaceId_id: {
                    workspaceId: tenantCtx.workspaceId,
                    id: targetSi.id,
                  },
                },
                data: {
                  handedOverQty: nextHandedOverQty,
                  deliveredQty: nextDeliveredQty,
                  deliveryFailedQty: nextDeliveryFailedQty,
                  rtoInitiatedQty: nextRtoInitiatedQty,
                  rtoReceivedQty: nextRtoReceivedQty,
                },
              });

              targetSi.handedOverQty = nextHandedOverQty;
              targetSi.deliveredQty = nextDeliveredQty;
              targetSi.deliveryFailedQty = nextDeliveryFailedQty;
              targetSi.rtoInitiatedQty = nextRtoInitiatedQty;
              targetSi.rtoReceivedQty = nextRtoReceivedQty;
            }

            const hasActiveCarrierReturnHistory = Array.from(projectedByDispatchId.values()).some(
              (p) =>
                p.unreversedQty > 0 &&
                (p.returnedToSellerQty > 0 ||
                  (returnsInTransitIncrement && p.dispatchItemId === dispatchRow.id))
            );

            await applyShipmentStateAndStatusInTx(
              tx,
              tenantCtx.workspaceId,
              lockedShipment,
              targetShipmentItems,
              {
                ...timestampOptions,
                hasActiveCarrierReturnHistory,
              }
            );

            return recordServiceAuditEvent<AuditLogRecordSummary>(tx, {
              context: tenantCtx,
              action: spec.action,
              resource: "ShipmentDispatchItem",
              resourceId: dispatchRow.id,
              idempotencyKey,
              requireIdempotencyKey: true,
              metadata: auditMetadata,
            });
          })
        ),
    });

    const [latestShipment, dispatchCustody] = await Promise.all([
      fetchShipmentFullOutsideTx(tenantCtx.workspaceId, spec.shipmentId),
      computeDispatchCustodyOutsideTx(tenantCtx.workspaceId, resolvedTarget.dispatchItemId),
    ]);

    return {
      idempotent: exec.idempotent || resolvedIdempotentInTx,
      auditEvent: exec.record,
      shipment: latestShipment!,
      dispatchCustody,
    };
  } catch (err) {
    if (err instanceof ReviewRequiredConflictError) {
      await persistPostRollbackReviewAudit(tenantCtx, err.reviewAudit);
      throw new DomainConflictError(err.message, err.reason);
    }
    translateServiceError(err);
  }
}

/** Transition #2: Confirms physical carrier handover against an unreversed dispatch batch. */
export async function recordCarrierHandover(
  ctx: TenantContext,
  input: RecordCarrierHandoverInput
): Promise<DeliveryEventTransitionResult> {
  const dto = await validateServiceDto(recordCarrierHandoverSchema, input);
  return executeDeliveryTransition(ctx, {
    action: PHASE_3_2_AUDIT_ACTIONS.CARRIER_HANDOVER_CONFIRMED,
    shipmentId: dto.shipmentId,
    shipmentItemId: dto.shipmentItemId,
    dispatchItemId: dto.dispatchItemId ?? null,
    eventId: dto.eventId,
    qty: dto.qty,
    qtyDelta: dto.qty,
    explicitEventAt: parseOptionalEventAt(dto.eventAt),
    explicitIdempotencyKey: dto.idempotencyKey,
    reason: normalizeOptionalReason(dto.reason),
  });
}

/** Corrects an earlier `CARRIER_HANDOVER_CONFIRMED` log cumulatively bounded by `[0, originalQty]` (Decision 1). */
export async function correctCarrierHandover(
  ctx: TenantContext,
  input: CorrectCarrierHandoverInput
): Promise<DeliveryEventTransitionResult> {
  const dto = await validateServiceDto(correctCarrierHandoverSchema, input);
  return executeDeliveryTransition(ctx, {
    action: PHASE_3_2_AUDIT_ACTIONS.CARRIER_HANDOVER_CORRECTED,
    shipmentId: dto.shipmentId,
    shipmentItemId: dto.shipmentItemId ?? null,
    dispatchItemId: dto.dispatchItemId ?? null,
    targetAuditLogId: dto.targetAuditLogId,
    expectedTargetAction: PHASE_3_2_AUDIT_ACTIONS.CARRIER_HANDOVER_CONFIRMED,
    clientUuid: dto.clientUuid,
    qty: Math.abs(dto.qtyDelta),
    qtyDelta: dto.qtyDelta,
    explicitEventAt: parseOptionalEventAt(dto.eventAt),
    explicitIdempotencyKey: dto.idempotencyKey,
    reason: normalizeOptionalReason(dto.reason),
  });
}

/** Records a pre-delivery carrier return back to the seller bounded by `carrierInTransitQty(d)`. */
export async function recordCarrierReturnToSeller(
  ctx: TenantContext,
  input: RecordCarrierReturnToSellerInput
): Promise<DeliveryEventTransitionResult> {
  const dto = await validateServiceDto(recordCarrierReturnToSellerSchema, input);
  return executeDeliveryTransition(ctx, {
    action: PHASE_3_2_AUDIT_ACTIONS.CARRIER_RETURN_TO_SELLER,
    shipmentId: dto.shipmentId,
    shipmentItemId: dto.shipmentItemId,
    dispatchItemId: dto.dispatchItemId ?? null,
    eventId: dto.eventId,
    qty: dto.qty,
    qtyDelta: -dto.qty,
    explicitEventAt: parseOptionalEventAt(dto.eventAt),
    explicitIdempotencyKey: dto.idempotencyKey,
    reason: normalizeOptionalReason(dto.reason),
  });
}

/** Transition #3: Confirms customer delivery from `IN_TRANSIT` or `FAILED`. */
export async function recordDeliveryConfirmed(
  ctx: TenantContext,
  input: RecordDeliveryConfirmedInput
): Promise<DeliveryEventTransitionResult> {
  const dto = await validateServiceDto(recordDeliveryConfirmedSchema, input);
  return executeDeliveryTransition(ctx, {
    action: PHASE_3_2_AUDIT_ACTIONS.DELIVERY_CONFIRMED,
    shipmentId: dto.shipmentId,
    shipmentItemId: dto.shipmentItemId,
    dispatchItemId: dto.dispatchItemId ?? null,
    eventId: dto.eventId,
    qty: dto.qty,
    qtyDelta: dto.qty,
    sourceState: dto.sourceState as DeliverySourceState,
    explicitEventAt: parseOptionalEventAt(dto.eventAt),
    explicitIdempotencyKey: dto.idempotencyKey,
    reason: normalizeOptionalReason(dto.reason),
  });
}

/** Transition #4: Records a failed delivery attempt from `carrierInTransitQty(d)`. */
export async function recordDeliveryFailed(
  ctx: TenantContext,
  input: RecordDeliveryFailedInput
): Promise<DeliveryEventTransitionResult> {
  const dto = await validateServiceDto(recordDeliveryFailedSchema, input);
  return executeDeliveryTransition(ctx, {
    action: PHASE_3_2_AUDIT_ACTIONS.DELIVERY_FAILED,
    shipmentId: dto.shipmentId,
    shipmentItemId: dto.shipmentItemId,
    dispatchItemId: dto.dispatchItemId ?? null,
    eventId: dto.eventId,
    qty: dto.qty,
    qtyDelta: dto.qty,
    explicitEventAt: parseOptionalEventAt(dto.eventAt),
    explicitIdempotencyKey: dto.idempotencyKey,
    reason: normalizeOptionalReason(dto.reason),
  });
}

/** Transition #5: Logs a carrier re-attempt (`DELIVERY_RETRY_ATTEMPTED`) without altering custody quantities. */
export async function recordDeliveryRetryAttempted(
  ctx: TenantContext,
  input: RecordDeliveryRetryInput
): Promise<DeliveryEventTransitionResult> {
  const dto = await validateServiceDto(recordDeliveryRetrySchema, input);
  return executeDeliveryTransition(ctx, {
    action: PHASE_3_2_AUDIT_ACTIONS.DELIVERY_RETRY_ATTEMPTED,
    shipmentId: dto.shipmentId,
    shipmentItemId: dto.shipmentItemId,
    dispatchItemId: dto.dispatchItemId ?? null,
    eventId: dto.eventId,
    qty: dto.qty,
    qtyDelta: 0,
    explicitEventAt: parseOptionalEventAt(dto.eventAt),
    explicitIdempotencyKey: dto.idempotencyKey,
    reason: normalizeOptionalReason(dto.reason),
  });
}

/** Transition #6: Initiates Return-To-Origin (`RTO_INITIATED`) from `IN_TRANSIT` or `FAILED`. */
export async function initiateRto(
  ctx: TenantContext,
  input: InitiateRtoInput
): Promise<DeliveryEventTransitionResult> {
  const dto = await validateServiceDto(initiateRtoSchema, input);
  return executeDeliveryTransition(ctx, {
    action: PHASE_3_2_AUDIT_ACTIONS.RTO_INITIATED,
    shipmentId: dto.shipmentId,
    shipmentItemId: dto.shipmentItemId,
    dispatchItemId: dto.dispatchItemId ?? null,
    eventId: dto.eventId,
    qty: dto.qty,
    qtyDelta: dto.qty,
    sourceState: dto.sourceState as DeliverySourceState,
    explicitEventAt: parseOptionalEventAt(dto.eventAt),
    explicitIdempotencyKey: dto.idempotencyKey,
    reason: normalizeOptionalReason(dto.reason),
  });
}

/** Transition #7: Records seller receipt of an initiated RTO without mutating inventory stock or reservations. */
export async function recordRtoReceived(
  ctx: TenantContext,
  input: RecordRtoReceivedInput
): Promise<DeliveryEventTransitionResult> {
  const dto = await validateServiceDto(recordRtoReceivedSchema, input);
  return executeDeliveryTransition(ctx, {
    action: PHASE_3_2_AUDIT_ACTIONS.RTO_RECEIVED,
    shipmentId: dto.shipmentId,
    shipmentItemId: dto.shipmentItemId,
    dispatchItemId: dto.dispatchItemId ?? null,
    eventId: dto.eventId,
    qty: dto.qty,
    qtyDelta: dto.qty,
    explicitEventAt: parseOptionalEventAt(dto.eventAt),
    explicitIdempotencyKey: dto.idempotencyKey,
    reason: normalizeOptionalReason(dto.reason),
  });
}

/** Transition #8: Reverses an erroneous `DELIVERY_CONFIRMED` log into `CARRIER_IN_TRANSIT` or `RTO_INITIATED`. */
export async function correctDeliveryConfirmed(
  ctx: TenantContext,
  input: CorrectDeliveryConfirmedInput
): Promise<DeliveryEventTransitionResult> {
  const dto = await validateServiceDto(correctDeliveryConfirmedSchema, input);
  return executeDeliveryTransition(ctx, {
    action: PHASE_3_2_AUDIT_ACTIONS.DELIVERY_CORRECTED,
    shipmentId: dto.shipmentId,
    shipmentItemId: dto.shipmentItemId ?? null,
    dispatchItemId: dto.dispatchItemId ?? null,
    targetAuditLogId: dto.targetAuditLogId,
    expectedTargetAction: PHASE_3_2_AUDIT_ACTIONS.DELIVERY_CONFIRMED,
    clientUuid: dto.clientUuid,
    qty: dto.qty,
    qtyDelta: -dto.qty,
    correctionDestination: dto.correctionDestination as DeliveryCorrectionDestination,
    explicitEventAt: parseOptionalEventAt(dto.eventAt),
    explicitIdempotencyKey: dto.idempotencyKey,
    reason: normalizeOptionalReason(dto.reason),
  });
}

/** Read-only workspace-scoped delivery custody breakdown across all dispatches of a shipment. */
export async function getShipmentDeliveryCustodySummary(
  ctx: TenantContext,
  shipmentId: string
): Promise<ShipmentDeliveryCustodySummary> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const validShipmentId = requireNonEmptyId(shipmentId, "shipmentId");

  const shipment = await fetchShipmentFullOutsideTx(tenantCtx.workspaceId, validShipmentId);
  if (!shipment) {
    throw new DomainNotFoundError("Shipment was not found in this workspace", "SHIPMENT_NOT_FOUND");
  }

  const originalDispatches = shipment.dispatchItems.filter((d) => d.entryType === "DISPATCH");
  const dispatchIds = originalDispatches.map((d) => d.id);

  const auditLogs =
    dispatchIds.length === 0
      ? []
      : await prisma.auditLog.findMany({
          where: {
            workspaceId: tenantCtx.workspaceId,
            resource: "ShipmentDispatchItem",
            resourceId: { in: dispatchIds },
            action: {
              in: [
                PHASE_3_2_AUDIT_ACTIONS.CARRIER_HANDOVER_CONFIRMED,
                PHASE_3_2_AUDIT_ACTIONS.CARRIER_HANDOVER_CORRECTED,
                PHASE_3_2_AUDIT_ACTIONS.CARRIER_RETURN_TO_SELLER,
                PHASE_3_2_AUDIT_ACTIONS.DELIVERY_CONFIRMED,
                PHASE_3_2_AUDIT_ACTIONS.DELIVERY_FAILED,
                PHASE_3_2_AUDIT_ACTIONS.RTO_INITIATED,
                PHASE_3_2_AUDIT_ACTIONS.RTO_RECEIVED,
                PHASE_3_2_AUDIT_ACTIONS.DELIVERY_CORRECTED,
              ],
            },
          },
          select: {
            id: true,
            action: true,
            resourceId: true,
            idempotencyKey: true,
            metadata: true,
            createdAt: true,
          },
          orderBy: [{ id: "asc" }],
        });

  const { projectedByDispatchId } = projectAllShipmentDispatches(
    shipment.dispatchItems.map((d) => ({
      ...d,
      reservationAllocationsJson: d.reservationAllocationsJson as Prisma.JsonValue,
    })),
    auditLogs
  );

  const dispatches = originalDispatches.map((d) =>
    toDispatchCustodySnapshot(projectedByDispatchId.get(d.id)!)
  );

  const totals = dispatches.reduce(
    (acc, d) => ({
      dispatchedQty: acc.dispatchedQty + d.unreversedQty,
      handedOverQty: acc.handedOverQty + d.effectiveHandedOverQty,
      awaitingHandoverQty: acc.awaitingHandoverQty + d.awaitingHandoverQty,
      carrierInTransitQty: acc.carrierInTransitQty + d.carrierInTransitQty,
      deliveredQty: acc.deliveredQty + d.deliveredQty,
      deliveryFailedQty: acc.deliveryFailedQty + d.deliveryFailedQty,
      rtoInitiatedQty: acc.rtoInitiatedQty + d.rtoInitiatedQty,
      rtoReceivedQty: acc.rtoReceivedQty + d.rtoReceivedQty,
      pendingRtoReceiptQty: acc.pendingRtoReceiptQty + d.pendingRtoReceiptQty,
      maxReversibleQty: acc.maxReversibleQty + d.maxReversibleQty,
    }),
    {
      dispatchedQty: 0,
      handedOverQty: 0,
      awaitingHandoverQty: 0,
      carrierInTransitQty: 0,
      deliveredQty: 0,
      deliveryFailedQty: 0,
      rtoInitiatedQty: 0,
      rtoReceivedQty: 0,
      pendingRtoReceiptQty: 0,
      maxReversibleQty: 0,
    }
  );

  return {
    shipment,
    totals,
    dispatches,
  };
}

/** Read-only workspace-scoped chronological AuditLog events for a shipment's delivery & handover lifecycle. */
export async function listDeliveryEventsForShipment(
  ctx: TenantContext,
  shipmentId: string
): Promise<AuditLogRecordSummary[]> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const validShipmentId = requireNonEmptyId(shipmentId, "shipmentId");

  const shipment = await prisma.shipment.findFirst({
    where: {
      id: validShipmentId,
      workspaceId: tenantCtx.workspaceId,
    },
    select: {
      id: true,
      items: { select: { id: true } },
      dispatchItems: { select: { id: true } },
    },
  });

  if (!shipment) {
    throw new DomainNotFoundError("Shipment was not found in this workspace", "SHIPMENT_NOT_FOUND");
  }

  const dispatchIds = shipment.dispatchItems.map((d) => d.id);
  const itemIds = shipment.items.map((i) => i.id);

  if (dispatchIds.length === 0 && itemIds.length === 0) {
    return [];
  }

  return prisma.auditLog.findMany({
    where: {
      workspaceId: tenantCtx.workspaceId,
      OR: [
        ...(dispatchIds.length > 0
          ? [{ resource: "ShipmentDispatchItem", resourceId: { in: dispatchIds } }]
          : []),
        ...(itemIds.length > 0
          ? [{ resource: "ShipmentItem", resourceId: { in: itemIds } }]
          : []),
      ],
    },
    select: {
      id: true,
      workspaceId: true,
      actorId: true,
      action: true,
      resource: true,
      resourceId: true,
      idempotencyKey: true,
      metadata: true,
      createdAt: true,
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
}
