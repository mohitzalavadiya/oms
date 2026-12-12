import { randomUUID } from "node:crypto";
import {
  Prisma,
  type InventoryBalance,
  type ShipmentDispatchItem,
  type ShipmentInternalStatus,
} from "@prisma/client";
import {
  ORDER_SHIPMENT_AUDIT_ACTIONS,
  allocateShipmentItemsSchema,
  createShipmentSchema,
  dispatchShipmentItemInputSchema,
  dispatchShipmentSchema,
  markShipmentReadyToDispatchSchema,
  packShipmentItemQuantitySchema,
  packShipmentItemsSchema,
  removeShipmentItemSchema,
  reverseShipmentDispatchItemInputSchema,
  reverseShipmentDispatchSchema,
  shipmentAllocationItemSchema,
  updateShipmentMetadataSchema,
  type AllocateShipmentItemsInput,
  type CreateShipmentInput,
  type DispatchReservationAllocation,
  type DispatchShipmentInput,
  type MarkShipmentReadyToDispatchInput,
  type PackShipmentItemsInput,
  type RemoveShipmentItemInput,
  type ReversalReservationAllocation,
  type ReverseShipmentDispatchInput,
  type UpdateShipmentMetadataInput,
} from "@oms/shared";
import { prisma } from "../client";
import {
  roundDimensionCm,
  roundNonNegativeMoneyInr,
  roundWeightKg,
} from "../transactions/decimals";
import {
  IdempotencyConflictError,
  areCanonicalValuesEqual,
  createAuditLogIdempotencyResolver,
  createShipmentDispatchItemIdempotencyResolver,
  matchesDeclaredUniqueTarget,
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
  resolveWorkspaceWarehouseInTx,
  translateServiceError,
  validateServiceDto,
} from "./errors";
import { resolvePointInTimeVariantCostInTx } from "./catalog.service";
import { ensureAndLockInventoryBalancesInTx } from "./inventory-ledger.service";
import {
  consumeOrderItemReservationsInTx,
  lockOrderItemReservationsInTx,
  lockOrderItemsInAscendingOrderInTx,
  lockOrdersInAscendingOrderInTx,
  reverseConsumedOrderItemReservationsInTx,
} from "./inventory-reservation.service";
import {
  applyShipmentStateAndStatusInTx,
  computeShipmentInternalStatus,
  fetchShipmentFullOutsideTx,
  isShipmentReady,
  lockCustodyAuditLogsForDispatchesInTx,
  lockShipmentDispatchItemsForItemsInTx,
  lockShipmentsAndItemsInAscendingOrderInTx,
  projectDispatchCustodyFromAuditEvents,
  sortTextIdsAsc,
  type LockedShipmentDispatchItemRow,
} from "./shipment-helpers.internal";

const SHIPMENT_EXTERNAL_UNIQUE_TARGET = {
  prismaModelName: "Shipment",
  qualifiedConstraintTargets: ["Shipment_order_external_shipment_key"],
  modelScopedFieldTargets: [["orderId", "externalShipmentId"]],
} as const;

const SHIPMENT_DISPATCH_ITEM_UNIQUE_TARGET = {
  prismaModelName: "ShipmentDispatchItem",
  qualifiedConstraintTargets: [
    "ShipmentDispatchItem_idempotencyKey_key",
    "ShipmentDispatchItem_workspaceId_idempotencyKey_key",
  ],
  modelScopedFieldTargets: [["idempotencyKey"], ["workspaceId", "idempotencyKey"]],
} as const;

const INVENTORY_MOVEMENT_UNIQUE_TARGET = {
  prismaModelName: "InventoryMovement",
  qualifiedConstraintTargets: ["InventoryMovement_idempotencyKey_key"],
  modelScopedFieldTargets: [["idempotencyKey"]],
} as const;

const AUDIT_LOG_UNIQUE_TARGET = {
  prismaModelName: "AuditLog",
  qualifiedConstraintTargets: ["AuditLog_idempotencyKey_key"],
  modelScopedFieldTargets: [["idempotencyKey"]],
} as const;

function normalizeOptionalString(value: string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function stripIgnoredAuditMetadataKeys(
  metadata: unknown,
  ignoredKeys?: readonly string[]
): Record<string, unknown> | null {
  if (!isPlainObject(metadata)) {
    return null;
  }
  if (!ignoredKeys || ignoredKeys.length === 0) {
    return metadata;
  }
  const ignoredSet = new Set(ignoredKeys);
  const filtered: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(metadata)) {
    if (!ignoredSet.has(key)) {
      filtered[key] = val;
    }
  }
  return filtered;
}

const AUDIT_LOG_IDEMPOTENCY_SELECT = {
  id: true,
  workspaceId: true,
  action: true,
  resource: true,
  resourceId: true,
  idempotencyKey: true,
  metadata: true,
} as const;

function findAuditLogByIdempotencyKeyInClient(
  client: unknown,
  idempotencyKey: string
): Promise<AuditLogIdempotentRecord | null> {
  const auditClient = (
    client as {
      auditLog?: {
        findUnique?: (args: {
          where: { idempotencyKey: string };
          select: typeof AUDIT_LOG_IDEMPOTENCY_SELECT;
        }) => Promise<AuditLogIdempotentRecord | null>;
      };
    } | null
  )?.auditLog;

  if (typeof auditClient?.findUnique !== "function") {
    return Promise.resolve(null);
  }
  return auditClient.findUnique({
    where: { idempotencyKey },
    select: AUDIT_LOG_IDEMPOTENCY_SELECT,
  });
}

async function runWithOptionalAuditIdempotency<TResult>(params: {
  workspaceId: string;
  action: string;
  resource: string;
  resourceId: string;
  idempotencyKey?: string;
  expectedMetadata: Record<string, unknown>;
  ignoredMetadataKeys?: readonly string[];
  onExistingAuditRecovered?: (metadata: unknown) => void;
  executeTransaction: (
    verifyIdempotentInTx: (tx: Prisma.TransactionClient) => Promise<AuditLogIdempotentRecord | null>
  ) => Promise<unknown>;
  buildResult: (idempotent: boolean) => Promise<TResult>;
}): Promise<TResult> {
  const {
    workspaceId,
    action,
    resource,
    resourceId,
    idempotencyKey,
    expectedMetadata,
    ignoredMetadataKeys,
    onExistingAuditRecovered,
    executeTransaction,
    buildResult,
  } = params;

  const noopVerifyInTx = async (): Promise<AuditLogIdempotentRecord | null> => null;

  if (!idempotencyKey) {
    await executeTransaction(noopVerifyInTx);
    return buildResult(false);
  }

  const baseResolver = createAuditLogIdempotencyResolver({
    findExistingOutsideTx: (req) => findAuditLogByIdempotencyKeyInClient(prisma, req.idempotencyKey),
  });

  const expectedAuditRequest: ExpectedAuditLogIdempotentRequest = {
    workspaceId,
    action,
    resource,
    resourceId,
    idempotencyKey,
    metadata: expectedMetadata,
  };

  const resolver = {
    ...baseResolver,
    isEquivalent(existing: AuditLogIdempotentRecord, expected: ExpectedAuditLogIdempotentRequest) {
      return baseResolver.isEquivalent(
        ignoredMetadataKeys && ignoredMetadataKeys.length > 0 && isPlainObject(existing.metadata)
          ? {
              ...existing,
              metadata: stripIgnoredAuditMetadataKeys(existing.metadata, ignoredMetadataKeys),
            }
          : existing,
        expected
      );
    },
  };

  const existingBeforeTx = await resolver.findExisting(expectedAuditRequest);

  if (existingBeforeTx) {
    if (!resolver.isEquivalent(existingBeforeTx, expectedAuditRequest)) {
      throw new IdempotencyConflictError(
        "AUDIT_LOG",
        "Idempotency key already used with different workspace, resource, or payload"
      );
    }
    onExistingAuditRecovered?.(existingBeforeTx.metadata);
    return buildResult(true);
  }

  let recoveredInTx = false;

  const verifyIdempotentInTx = async (
    tx: Prisma.TransactionClient
  ): Promise<AuditLogIdempotentRecord | null> => {
    // Reset per-attempt in case Serializable retry re-enters the callback.
    recoveredInTx = false;
    const existingInTx = await findAuditLogByIdempotencyKeyInClient(tx, idempotencyKey);
    if (!existingInTx) {
      return null;
    }
    if (!resolver.isEquivalent(existingInTx, expectedAuditRequest)) {
      throw new IdempotencyConflictError(
        "AUDIT_LOG",
        "Idempotency key already used with different workspace, resource, or payload"
      );
    }
    recoveredInTx = true;
    onExistingAuditRecovered?.(existingInTx.metadata);
    return existingInTx;
  };

  const exec = await withIdempotency<AuditLogIdempotentRecord, ExpectedAuditLogIdempotentRequest>({
    expected: expectedAuditRequest,
    resolver,
    executeTransaction: () =>
      executeTransaction(verifyIdempotentInTx) as Promise<AuditLogIdempotentRecord>,
  });

  if (exec.idempotent && exec.record) {
    onExistingAuditRecovered?.(exec.record.metadata);
  }

  return buildResult(exec.idempotent || recoveredInTx);
}

/**
 * Validates original `DISPATCH` `reservationAllocationsJson` strictly (§7.3).
 * Fails closed with `409 INVALID_ALLOCATION_SNAPSHOT` rather than reconstructing from live stock.
 */
function parseAndValidateDispatchAllocationsSnapshot(
  rawJson: unknown,
  expected: {
    workspaceId: string;
    orderItemId: string;
    productVariantId: string;
    expectedTotalQty: number;
  }
): DispatchReservationAllocation[] {
  if (!Array.isArray(rawJson) || rawJson.length === 0) {
    throw new DomainConflictError(
      "Original DISPATCH reservationAllocationsJson must be a non-empty array",
      "INVALID_ALLOCATION_SNAPSHOT"
    );
  }

  const parsed: DispatchReservationAllocation[] = [];
  for (const entry of rawJson) {
    if (!isPlainObject(entry)) {
      throw new DomainConflictError(
        "Malformed entry in DISPATCH reservationAllocationsJson",
        "INVALID_ALLOCATION_SNAPSHOT"
      );
    }

    const reservationId = entry.reservationId;
    const orderItemId = entry.orderItemId;
    const productVariantId = entry.productVariantId;
    const workspaceId = entry.workspaceId;
    const consumedQty = entry.consumedQty;
    const attributedDispatchQty = entry.attributedDispatchQty;
    const allocationSeq = entry.allocationSeq;

    if (
      typeof reservationId !== "string" ||
      reservationId.trim().length === 0 ||
      orderItemId !== expected.orderItemId ||
      productVariantId !== expected.productVariantId ||
      workspaceId !== expected.workspaceId ||
      typeof consumedQty !== "number" ||
      !Number.isSafeInteger(consumedQty) ||
      consumedQty <= 0 ||
      typeof attributedDispatchQty !== "number" ||
      !Number.isSafeInteger(attributedDispatchQty) ||
      attributedDispatchQty <= 0 ||
      typeof allocationSeq !== "number" ||
      !Number.isSafeInteger(allocationSeq) ||
      allocationSeq < 0
    ) {
      throw new DomainConflictError(
        "Invalid field or mismatched lineage in DISPATCH reservationAllocationsJson",
        "INVALID_ALLOCATION_SNAPSHOT"
      );
    }

    parsed.push({
      reservationId,
      orderItemId,
      productVariantId,
      workspaceId,
      consumedQty,
      attributedDispatchQty,
      allocationSeq,
    });
  }

  parsed.sort((a, b) => a.allocationSeq - b.allocationSeq);
  let totalAttributed = 0;
  for (let i = 0; i < parsed.length; i += 1) {
    if (parsed[i].allocationSeq !== i) {
      throw new DomainConflictError(
        "DISPATCH reservationAllocationsJson allocationSeq values must be contiguous from 0",
        "INVALID_ALLOCATION_SNAPSHOT"
      );
    }
    totalAttributed += parsed[i].attributedDispatchQty;
  }

  if (totalAttributed !== expected.expectedTotalQty) {
    throw new DomainConflictError(
      `DISPATCH reservationAllocationsJson sum (${totalAttributed}) does not match dispatchQty (${expected.expectedTotalQty})`,
      "INVALID_ALLOCATION_SNAPSHOT"
    );
  }

  return parsed;
}

/**
 * Validates immutable `REVERSAL` `reservationAllocationsJson` snapshots strictly (§7.3).
 */
function parseAndValidateReversalAllocationsSnapshot(
  rawJson: unknown,
  expected: {
    workspaceId: string;
    parentDispatchItemId: string;
    orderItemId: string;
    productVariantId: string;
    expectedTotalQty: number;
  }
): ReversalReservationAllocation[] {
  if (!Array.isArray(rawJson) || rawJson.length === 0) {
    throw new DomainConflictError(
      "Prior REVERSAL reservationAllocationsJson must be a non-empty array",
      "INVALID_ALLOCATION_SNAPSHOT"
    );
  }

  const parsed: ReversalReservationAllocation[] = [];
  let sumReversed = 0;

  for (const entry of rawJson) {
    if (!isPlainObject(entry)) {
      throw new DomainConflictError(
        "Malformed entry in REVERSAL reservationAllocationsJson",
        "INVALID_ALLOCATION_SNAPSHOT"
      );
    }

    const parentDispatchItemId = entry.parentDispatchItemId;
    const parentAllocationSeq = entry.parentAllocationSeq;
    const reservationId = entry.reservationId;
    const orderItemId = entry.orderItemId;
    const productVariantId = entry.productVariantId;
    const workspaceId = entry.workspaceId;
    const reversedQty = entry.reversedQty;
    const reversalSeq = entry.reversalSeq;

    if (
      parentDispatchItemId !== expected.parentDispatchItemId ||
      typeof parentAllocationSeq !== "number" ||
      !Number.isSafeInteger(parentAllocationSeq) ||
      parentAllocationSeq < 0 ||
      typeof reservationId !== "string" ||
      reservationId.trim().length === 0 ||
      orderItemId !== expected.orderItemId ||
      productVariantId !== expected.productVariantId ||
      workspaceId !== expected.workspaceId ||
      typeof reversedQty !== "number" ||
      !Number.isSafeInteger(reversedQty) ||
      reversedQty <= 0 ||
      typeof reversalSeq !== "number" ||
      !Number.isSafeInteger(reversalSeq) ||
      reversalSeq < 0
    ) {
      throw new DomainConflictError(
        "Invalid field or lineage in prior REVERSAL reservationAllocationsJson",
        "INVALID_ALLOCATION_SNAPSHOT"
      );
    }

    sumReversed += reversedQty;
    parsed.push({
      parentDispatchItemId,
      parentAllocationSeq,
      reservationId,
      orderItemId,
      productVariantId,
      workspaceId,
      reversedQty,
      reversalSeq,
    });
  }

  if (sumReversed !== expected.expectedTotalQty) {
    throw new DomainConflictError(
      `Prior REVERSAL reservationAllocationsJson sum (${sumReversed}) does not match dispatchQty (${expected.expectedTotalQty})`,
      "INVALID_ALLOCATION_SNAPSHOT"
    );
  }

  return parsed;
}

interface ComputedDispatchCustody {
  unreversedQty: number;
  effectiveHandedOver: number;
  deliveredQty: number;
  deliveryFailedQty: number;
  rtoInitiatedQty: number;
  maxReversible: number;
}

async function computePerDispatchCustodyInTx(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  dispatchRow: LockedShipmentDispatchItemRow,
  priorReversals: readonly LockedShipmentDispatchItemRow[]
): Promise<ComputedDispatchCustody> {
  // Read/lock any Batch 5 outcome/handover AuditLog events referencing this dispatch row after locking ShipmentDispatchItem (§7.0).
  const auditEvents = await lockCustodyAuditLogsForDispatchesInTx(tx, workspaceId, [
    dispatchRow.id,
  ]);
  const projected = projectDispatchCustodyFromAuditEvents({
    dispatchRow,
    priorReversals,
    auditEvents,
  });

  return {
    unreversedQty: projected.unreversedQty,
    effectiveHandedOver: projected.effectiveHandedOverQty,
    deliveredQty: projected.deliveredQty,
    deliveryFailedQty: projected.deliveryFailedQty,
    rtoInitiatedQty: projected.rtoInitiatedQty,
    maxReversible: projected.maxReversibleQty,
  };
}

/**
 * Creates a workspace-scoped `Shipment` and optional pre-dispatch `ShipmentItem` allocations
 * with persisted F.8 initial readiness `(readinessVersion=0, readyVersion=null, readyAt=null)`.
 */
export async function createShipment(ctx: TenantContext, input: CreateShipmentInput) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(createShipmentSchema, input, {
    nestedArrayField: "items",
    nestedItemSchema: shipmentAllocationItemSchema,
  });

  const requestedItems = (dto.items ?? []).map((item) => ({
    orderItemId: item.orderItemId,
    allocatedQty: item.allocatedQty,
  }));
  const seenOrderItemIds = new Set<string>();
  for (const item of requestedItems) {
    if (seenOrderItemIds.has(item.orderItemId)) {
      throw new DomainValidationError(
        `Duplicate orderItemId "${item.orderItemId}" in shipment items`,
        "DUPLICATE_ORDER_ITEM_ID"
      );
    }
    seenOrderItemIds.add(item.orderItemId);
  }

  const normalizedExternalShipmentId = normalizeOptionalString(dto.externalShipmentId) ?? null;
  const normalizedWeightKg =
    dto.weightKg === undefined || dto.weightKg === null
      ? null
      : roundWeightKg(dto.weightKg, "weightKg");
  const normalizedLengthCm =
    dto.lengthCm === undefined || dto.lengthCm === null
      ? null
      : roundDimensionCm(dto.lengthCm, "lengthCm");
  const normalizedWidthCm =
    dto.widthCm === undefined || dto.widthCm === null
      ? null
      : roundDimensionCm(dto.widthCm, "widthCm");
  const normalizedHeightCm =
    dto.heightCm === undefined || dto.heightCm === null
      ? null
      : roundDimensionCm(dto.heightCm, "heightCm");

  const sortedRequestedItems = [...requestedItems].sort((a, b) =>
    a.orderItemId < b.orderItemId ? -1 : a.orderItemId > b.orderItemId ? 1 : 0
  );
  const requestedOrderItemIds = sortTextIdsAsc(sortedRequestedItems.map((i) => i.orderItemId));

  const evaluateExternalShipmentReplayOrConflictOutsideTx = async (warehouseId: string) => {
    if (!normalizedExternalShipmentId) return null;
    const existing = await prisma.shipment.findFirst({
      where: {
        orderId: dto.orderId,
        externalShipmentId: normalizedExternalShipmentId,
      },
      include: {
        items: {
          orderBy: [{ orderItemId: "asc" }],
        },
        dispatchItems: {
          orderBy: [{ dispatchedAt: "asc" }, { dispatchSequence: "asc" }, { id: "asc" }],
        },
      },
    });
    if (!existing) return null;

    if (
      existing.workspaceId !== tenantCtx.workspaceId ||
      existing.warehouseId !== warehouseId ||
      existing.orderId !== dto.orderId
    ) {
      throw new DomainConflictError(
        "Shipment conflicts with an existing externalShipmentId on this order",
        "SHIPMENT_REPLAY_CONFLICT"
      );
    }

    const existingItemsNorm = [...existing.items]
      .sort((a, b) => (a.orderItemId < b.orderItemId ? -1 : a.orderItemId > b.orderItemId ? 1 : 0))
      .map((i) => ({ orderItemId: i.orderItemId, allocatedQty: i.allocatedQty }));

    const decimalOptEq = (
      a: Prisma.Decimal | null,
      b: Prisma.Decimal | null
    ) => (a === null && b === null) || (a !== null && b !== null && a.equals(b));

    const metadataMatches =
      (existing.carrierName ?? null) === (normalizeOptionalString(dto.carrierName) ?? null) &&
      (existing.awbNumber ?? null) === (normalizeOptionalString(dto.awbNumber) ?? null) &&
      (existing.trackingUrl ?? null) === (normalizeOptionalString(dto.trackingUrl) ?? null) &&
      (existing.labelUrl ?? null) === (normalizeOptionalString(dto.labelUrl) ?? null) &&
      decimalOptEq(existing.weightKg, normalizedWeightKg) &&
      decimalOptEq(existing.lengthCm, normalizedLengthCm) &&
      decimalOptEq(existing.widthCm, normalizedWidthCm) &&
      decimalOptEq(existing.heightCm, normalizedHeightCm);

    if (
      !metadataMatches ||
      !areCanonicalValuesEqual(existingItemsNorm, sortedRequestedItems)
    ) {
      throw new DomainConflictError(
        "Shipment externalShipmentId replay conflicts with existing shipment items or metadata",
        "SHIPMENT_REPLAY_CONFLICT"
      );
    }

    return existing;
  };

  try {
    const preWarehouse = await prisma.warehouse.findUnique({
      where: { workspaceId: tenantCtx.workspaceId },
      select: { id: true, isActive: true },
    });
    if (!preWarehouse) {
      throw new DomainNotFoundError(
        "Workspace warehouse has not been provisioned",
        "WAREHOUSE_NOT_PROVISIONED"
      );
    }
    if (dto.warehouseId !== undefined && dto.warehouseId !== preWarehouse.id) {
      throw new DomainNotFoundError(
        "Warehouse was not found in this workspace",
        "WAREHOUSE_NOT_FOUND"
      );
    }
    if (!preWarehouse.isActive) {
      throw new DomainConflictError("Workspace warehouse is inactive", "WAREHOUSE_INACTIVE");
    }

    const preExisting = await evaluateExternalShipmentReplayOrConflictOutsideTx(preWarehouse.id);
    if (preExisting) {
      return {
        idempotent: true as const,
        shipment: preExisting,
      };
    }

    const created = await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const warehouse = await resolveWorkspaceWarehouseInTx(
          tx,
          tenantCtx.workspaceId,
          dto.warehouseId
        );

        // Global lock hierarchy: Order -> OrderItem -> InventoryReservation -> Shipment -> ShipmentItem
        const orderMap = await lockOrdersInAscendingOrderInTx(tx, tenantCtx, [dto.orderId]);
        const lockedOrder = orderMap.get(dto.orderId)!;
        if (lockedOrder.orderStatus === "CANCELLED") {
          throw new DomainConflictError(
            "Cannot create shipment for a cancelled order",
            "ORDER_ALREADY_CANCELLED"
          );
        }

        if (requestedOrderItemIds.length > 0) {
          const itemMap = await lockOrderItemsInAscendingOrderInTx(
            tx,
            tenantCtx,
            requestedOrderItemIds
          );
          const lockedReservations = await lockOrderItemReservationsInTx(
            tx,
            tenantCtx,
            requestedOrderItemIds
          );
          const shipmentLocks = await lockShipmentsAndItemsInAscendingOrderInTx(
            tx,
            tenantCtx.workspaceId,
            [],
            requestedOrderItemIds
          );

          const remainingReservedByOrderItem = new Map<string, number>();
          for (const r of lockedReservations) {
            const avail = r.reservedQty - r.releasedQty - r.consumedQty;
            remainingReservedByOrderItem.set(
              r.orderItemId,
              (remainingReservedByOrderItem.get(r.orderItemId) ?? 0) + avail
            );
          }

          const existingUndispatchedByOrderItem = new Map<string, number>();
          for (const si of shipmentLocks.itemsById.values()) {
            const undispatched = si.allocatedQty - si.cancelledQty - si.dispatchedQty;
            existingUndispatchedByOrderItem.set(
              si.orderItemId,
              (existingUndispatchedByOrderItem.get(si.orderItemId) ?? 0) + undispatched
            );
          }

          for (const reqItem of sortedRequestedItems) {
            const oi = itemMap.get(reqItem.orderItemId);
            if (!oi) {
              throw new DomainNotFoundError(
                "Order item was not found in this workspace",
                "ORDER_ITEM_NOT_FOUND"
              );
            }
            if (oi.orderId !== lockedOrder.id) {
              throw new DomainConflictError(
                "Order item does not belong to the specified order",
                "SHIPMENT_ORDER_MISMATCH"
              );
            }
            if (oi.productVariantId === null) {
              throw new DomainConflictError(
                "Unmapped order item cannot be allocated to a shipment",
                "UNMAPPED_ORDER_ITEM_NOT_ALLOCATABLE"
              );
            }

            const remainingReserved = remainingReservedByOrderItem.get(oi.id) ?? 0;
            const alreadyAllocated = existingUndispatchedByOrderItem.get(oi.id) ?? 0;
            const unallocatedReserved = remainingReserved - alreadyAllocated;
            if (reqItem.allocatedQty > unallocatedReserved) {
              throw new DomainConflictError(
                `Requested allocatedQty (${reqItem.allocatedQty}) exceeds unallocated reserved quantity (${Math.max(0, unallocatedReserved)})`,
                "INSUFFICIENT_RESERVATION_TO_ALLOCATE"
              );
            }
          }
        }

        const shipment = await tx.shipment.create({
          data: {
            workspaceId: tenantCtx.workspaceId,
            orderId: lockedOrder.id,
            warehouseId: warehouse.id,
            externalShipmentId: normalizedExternalShipmentId,
            internalStatus: "PENDING",
            handoverStatus: "PENDING_HANDOVER",
            carrierName: normalizeOptionalString(dto.carrierName) ?? null,
            awbNumber: normalizeOptionalString(dto.awbNumber) ?? null,
            trackingUrl: normalizeOptionalString(dto.trackingUrl) ?? null,
            labelUrl: normalizeOptionalString(dto.labelUrl) ?? null,
            weightKg: normalizedWeightKg,
            lengthCm: normalizedLengthCm,
            widthCm: normalizedWidthCm,
            heightCm: normalizedHeightCm,
            readinessVersion: 0,
            readyVersion: null,
            readyAt: null,
            ...(sortedRequestedItems.length > 0
              ? {
                  items: {
                    create: sortedRequestedItems.map((item) => ({
                      orderItemId: item.orderItemId,
                      allocatedQty: item.allocatedQty,
                    })),
                  },
                }
              : {}),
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

        await recordServiceAuditEvent(tx, {
          context: tenantCtx,
          action: ORDER_SHIPMENT_AUDIT_ACTIONS.SHIPMENT_CREATED,
          resource: "Shipment",
          resourceId: shipment.id,
          metadata: {
            orderId: shipment.orderId,
            warehouseId: shipment.warehouseId,
            externalShipmentId: shipment.externalShipmentId,
            readinessVersion: shipment.readinessVersion,
            internalStatus: shipment.internalStatus,
            itemCount: shipment.items.length,
          },
        });

        return shipment;
      })
    );

    return {
      idempotent: false as const,
      shipment: created,
    };
  } catch (err) {
    if (
      normalizedExternalShipmentId &&
      matchesDeclaredUniqueTarget(err, SHIPMENT_EXTERNAL_UNIQUE_TARGET)
    ) {
      try {
        const warehouse = await prisma.warehouse.findUnique({
          where: { workspaceId: tenantCtx.workspaceId },
          select: { id: true },
        });
        if (warehouse) {
          const recovered = await evaluateExternalShipmentReplayOrConflictOutsideTx(warehouse.id);
          if (recovered) {
            return {
              idempotent: true as const,
              shipment: recovered,
            };
          }
        }
      } catch (recoveryErr) {
        translateServiceError(recoveryErr);
      }
    }

    translateServiceError(err);
  }
}

/**
 * Fetches a single `Shipment` (including items and dispatch history) scoped to `ctx.workspaceId`.
 */
export async function getShipmentById(ctx: TenantContext, shipmentId: string) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const normalizedShipmentId = requireNonEmptyId(shipmentId, "shipmentId");

  const shipment = await fetchShipmentFullOutsideTx(tenantCtx.workspaceId, normalizedShipmentId);
  if (!shipment) {
    throw new DomainNotFoundError(
      "Shipment was not found in this workspace",
      "SHIPMENT_NOT_FOUND"
    );
  }
  return shipment;
}

/**
 * Lists workspace `Shipment`s strictly scoped to `ctx.workspaceId`.
 */
export async function listShipments(
  ctx: TenantContext,
  options: {
    orderId?: string;
    internalStatus?: ShipmentInternalStatus;
    limit?: number;
  } = {}
) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const take = Math.min(Math.max(options.limit ?? 50, 1), 200);
  const orderId =
    options.orderId !== undefined ? requireNonEmptyId(options.orderId, "orderId") : undefined;

  return prisma.shipment.findMany({
    where: {
      workspaceId: tenantCtx.workspaceId,
      ...(orderId ? { orderId } : {}),
      ...(options.internalStatus ? { internalStatus: options.internalStatus } : {}),
    },
    include: {
      items: {
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      },
    },
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    take,
  });
}

/**
 * Adds or adjusts pre-dispatch `ShipmentItem` allocations under held §7.0 locks, enforcing
 * `shipment.orderId === orderItem.orderId`, reservation backing, and F.8 readiness invalidation
 * (preserving readiness on no-op inputs).
 */
export async function allocateShipmentItems(
  ctx: TenantContext,
  input: AllocateShipmentItemsInput
) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(allocateShipmentItemsSchema, input, {
    nestedArrayField: "items",
    nestedItemSchema: shipmentAllocationItemSchema,
  });

  const seenOrderItemIds = new Set<string>();
  for (const entry of dto.items) {
    if (seenOrderItemIds.has(entry.orderItemId)) {
      throw new DomainValidationError(
        `Duplicate orderItemId "${entry.orderItemId}" in allocation items`,
        "DUPLICATE_ORDER_ITEM_ID"
      );
    }
    seenOrderItemIds.add(entry.orderItemId);
  }

  const sortedIncoming = [...dto.items].sort((a, b) =>
    a.orderItemId < b.orderItemId ? -1 : a.orderItemId > b.orderItemId ? 1 : 0
  );

  try {
    const preShipment = await prisma.shipment.findFirst({
      where: {
        id: dto.shipmentId,
        workspaceId: tenantCtx.workspaceId,
      },
      include: {
        items: { select: { orderItemId: true } },
      },
    });
    if (!preShipment) {
      throw new DomainNotFoundError(
        "Shipment was not found in this workspace",
        "SHIPMENT_NOT_FOUND"
      );
    }

    const involvedOrderItemIds = sortTextIdsAsc([
      ...preShipment.items.map((i) => i.orderItemId),
      ...sortedIncoming.map((i) => i.orderItemId),
    ]);

    const auditMeta = {
      shipmentId: dto.shipmentId,
      items: sortedIncoming.map((i) => ({
        orderItemId: i.orderItemId,
        allocatedQty: i.allocatedQty,
      })),
    };

    let changedResult = false;

    const result = await runWithOptionalAuditIdempotency({
      workspaceId: tenantCtx.workspaceId,
      action: ORDER_SHIPMENT_AUDIT_ACTIONS.SHIPMENT_ITEMS_ALLOCATED,
      resource: "Shipment",
      resourceId: dto.shipmentId,
      idempotencyKey: dto.idempotencyKey,
      expectedMetadata: auditMeta,
      ignoredMetadataKeys: ["changed"],
      onExistingAuditRecovered: (metadata) => {
        if (isPlainObject(metadata) && typeof metadata.changed === "boolean") {
          changedResult = metadata.changed;
        }
      },
      executeTransaction: (verifyIdempotentInTx) =>
        withSerializableRetry(() =>
          prisma.$transaction(async (tx) => {
            // Global lock hierarchy: Order -> OrderItem -> InventoryReservation -> Shipment -> ShipmentItem
            const orderMap = await lockOrdersInAscendingOrderInTx(tx, tenantCtx, [
              preShipment.orderId,
            ]);
            const lockedOrder = orderMap.get(preShipment.orderId)!;
            const orderItemMap = await lockOrderItemsInAscendingOrderInTx(
              tx,
              tenantCtx,
              involvedOrderItemIds
            );
            const lockedReservations = await lockOrderItemReservationsInTx(
              tx,
              tenantCtx,
              involvedOrderItemIds
            );
            const shipmentLocks = await lockShipmentsAndItemsInAscendingOrderInTx(
              tx,
              tenantCtx.workspaceId,
              [dto.shipmentId],
              involvedOrderItemIds
            );

            // Re-check idempotency after acquiring all required §7.0 locks and before state/capacity guards.
            const existingIdempotentAudit = await verifyIdempotentInTx(tx);
            if (existingIdempotentAudit) {
              return existingIdempotentAudit;
            }

            const lockedShipment = shipmentLocks.shipmentsById.get(dto.shipmentId);
            if (!lockedShipment) {
              throw new DomainNotFoundError(
                "Shipment was not found in this workspace",
                "SHIPMENT_NOT_FOUND"
              );
            }
            if (lockedOrder.orderStatus === "CANCELLED") {
              throw new DomainConflictError(
                "Cannot modify shipment allocations for a cancelled order",
                "ORDER_ALREADY_CANCELLED"
              );
            }

            const targetItems = [...(shipmentLocks.itemsByShipmentId.get(dto.shipmentId) ?? [])];
            if (targetItems.some((si) => si.dispatchedQty > 0)) {
              throw new DomainConflictError(
                "Cannot modify shipment allocations after dispatch has begun",
                "SHIPMENT_ALREADY_DISPATCHED"
              );
            }

            const remainingReservedByOrderItem = new Map<string, number>();
            for (const r of lockedReservations) {
              const avail = r.reservedQty - r.releasedQty - r.consumedQty;
              remainingReservedByOrderItem.set(
                r.orderItemId,
                (remainingReservedByOrderItem.get(r.orderItemId) ?? 0) + avail
              );
            }

            const totalUndispatchedAllocatedByOrderItem = new Map<string, number>();
            for (const si of shipmentLocks.itemsById.values()) {
              const undispatched = si.allocatedQty - si.cancelledQty - si.dispatchedQty;
              totalUndispatchedAllocatedByOrderItem.set(
                si.orderItemId,
                (totalUndispatchedAllocatedByOrderItem.get(si.orderItemId) ?? 0) + undispatched
              );
            }

            const existingTargetByOrderItem = new Map(
              targetItems.map((si) => [si.orderItemId, si])
            );

            let hasActualChange = false;
            const pendingOps: Array<
              | { kind: "CREATE"; orderItemId: string; allocatedQty: number }
              | { kind: "UPDATE"; existingId: string; orderItemId: string; allocatedQty: number }
            > = [];

            for (const req of sortedIncoming) {
              const oi = orderItemMap.get(req.orderItemId);
              if (!oi) {
                throw new DomainNotFoundError(
                  "Order item was not found in this workspace",
                  "ORDER_ITEM_NOT_FOUND"
                );
              }
              if (oi.orderId !== lockedShipment.orderId) {
                throw new DomainConflictError(
                  "Order item belongs to a different order than the shipment",
                  "SHIPMENT_ORDER_MISMATCH"
                );
              }
              if (oi.productVariantId === null) {
                throw new DomainConflictError(
                  "Unmapped order item cannot be allocated to a shipment",
                  "UNMAPPED_ORDER_ITEM_NOT_ALLOCATABLE"
                );
              }

              const existing = existingTargetByOrderItem.get(req.orderItemId);
              const remainingReserved = remainingReservedByOrderItem.get(oi.id) ?? 0;
              const currentlyAllocated = totalUndispatchedAllocatedByOrderItem.get(oi.id) ?? 0;

              if (existing) {
                if (req.allocatedQty < existing.packedQty + existing.cancelledQty) {
                  throw new DomainConflictError(
                    "allocatedQty cannot be reduced below packedQty + cancelledQty",
                    "ALLOCATION_BELOW_PACKED_OR_CANCELLED"
                  );
                }

                const delta = req.allocatedQty - existing.allocatedQty;
                if (delta > 0) {
                  const unallocatedReserved = remainingReserved - currentlyAllocated;
                  if (delta > unallocatedReserved) {
                    throw new DomainConflictError(
                      `Additional allocatedQty (${delta}) exceeds unallocated reserved quantity (${Math.max(0, unallocatedReserved)})`,
                      "INSUFFICIENT_RESERVATION_TO_ALLOCATE"
                    );
                  }
                }

                if (delta !== 0) {
                  hasActualChange = true;
                  totalUndispatchedAllocatedByOrderItem.set(oi.id, currentlyAllocated + delta);
                  pendingOps.push({
                    kind: "UPDATE",
                    existingId: existing.id,
                    orderItemId: oi.id,
                    allocatedQty: req.allocatedQty,
                  });
                }
              } else {
                const unallocatedReserved = remainingReserved - currentlyAllocated;
                if (req.allocatedQty > unallocatedReserved) {
                  throw new DomainConflictError(
                    `Requested allocatedQty (${req.allocatedQty}) exceeds unallocated reserved quantity (${Math.max(0, unallocatedReserved)})`,
                    "INSUFFICIENT_RESERVATION_TO_ALLOCATE"
                  );
                }

                hasActualChange = true;
                totalUndispatchedAllocatedByOrderItem.set(
                  oi.id,
                  currentlyAllocated + req.allocatedQty
                );
                pendingOps.push({
                  kind: "CREATE",
                  orderItemId: oi.id,
                  allocatedQty: req.allocatedQty,
                });
              }
            }

            changedResult = hasActualChange;

            if (!hasActualChange) {
              // F.8 no-op preservation: never increment readinessVersion or clear valid readiness.
              if (dto.idempotencyKey) {
                return recordServiceAuditEvent(tx, {
                  context: tenantCtx,
                  action: ORDER_SHIPMENT_AUDIT_ACTIONS.SHIPMENT_ITEMS_ALLOCATED,
                  resource: "Shipment",
                  resourceId: lockedShipment.id,
                  idempotencyKey: dto.idempotencyKey,
                  metadata: { ...auditMeta, changed: false },
                });
              }
              return null;
            }

            for (const op of pendingOps) {
              if (op.kind === "UPDATE") {
                const updated = await tx.shipmentItem.update({
                  where: {
                    workspaceId_id: {
                      workspaceId: tenantCtx.workspaceId,
                      id: op.existingId,
                    },
                  },
                  data: { allocatedQty: op.allocatedQty },
                });
                const idx = targetItems.findIndex((i) => i.id === op.existingId);
                if (idx !== -1) {
                  targetItems[idx] = updated;
                }
              } else {
                const createdSi = await tx.shipmentItem.create({
                  data: {
                    workspaceId: tenantCtx.workspaceId,
                    shipmentId: lockedShipment.id,
                    orderItemId: op.orderItemId,
                    allocatedQty: op.allocatedQty,
                  },
                });
                targetItems.push(createdSi);
              }
            }

            await applyShipmentStateAndStatusInTx(
              tx,
              tenantCtx.workspaceId,
              lockedShipment,
              targetItems,
              { invalidateReadiness: true }
            );

            return recordServiceAuditEvent(tx, {
              context: tenantCtx,
              action: ORDER_SHIPMENT_AUDIT_ACTIONS.SHIPMENT_ITEMS_ALLOCATED,
              resource: "Shipment",
              resourceId: lockedShipment.id,
              idempotencyKey: dto.idempotencyKey,
              metadata: { ...auditMeta, changed: true },
            });
          })
        ),
      buildResult: async (idempotent) => {
        const latest = await fetchShipmentFullOutsideTx(tenantCtx.workspaceId, dto.shipmentId);
        return {
          idempotent,
          changed: changedResult,
          shipment: latest!,
        };
      },
    });

    return result;
  } catch (err) {
    translateServiceError(err);
  }
}

/**
 * Removes an unpacked, uncancelled, undispatched `ShipmentItem` from a `Shipment` pre-dispatch
 * and atomically invalidates persisted readiness (F.8).
 */
export async function removeShipmentItem(
  ctx: TenantContext,
  input: RemoveShipmentItemInput
) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(removeShipmentItemSchema, input);

  const auditMeta = {
    shipmentId: dto.shipmentId,
    shipmentItemId: dto.shipmentItemId,
  };

  try {
    return await runWithOptionalAuditIdempotency({
      workspaceId: tenantCtx.workspaceId,
      action: ORDER_SHIPMENT_AUDIT_ACTIONS.SHIPMENT_ITEM_REMOVED,
      resource: "Shipment",
      resourceId: dto.shipmentId,
      idempotencyKey: dto.idempotencyKey,
      expectedMetadata: auditMeta,
      ignoredMetadataKeys: ["orderItemId", "removedAllocatedQty"],
      executeTransaction: (verifyIdempotentInTx) =>
        withSerializableRetry(() =>
          prisma.$transaction(async (tx) => {
            const locks = await lockShipmentsAndItemsInAscendingOrderInTx(
              tx,
              tenantCtx.workspaceId,
              [dto.shipmentId]
            );

            // Re-check idempotency under held locks before SHIPMENT_ALREADY_DISPATCHED / SHIPMENT_ITEM_NOT_FOUND.
            const existingIdempotentAudit = await verifyIdempotentInTx(tx);
            if (existingIdempotentAudit) {
              return existingIdempotentAudit;
            }

            const lockedShipment = locks.shipmentsById.get(dto.shipmentId);
            if (!lockedShipment) {
              throw new DomainNotFoundError(
                "Shipment was not found in this workspace",
                "SHIPMENT_NOT_FOUND"
              );
            }

            const items = [...(locks.itemsByShipmentId.get(dto.shipmentId) ?? [])];
            if (items.some((si) => si.dispatchedQty > 0)) {
              throw new DomainConflictError(
                "Cannot remove shipment item after dispatch has occurred",
                "SHIPMENT_ALREADY_DISPATCHED"
              );
            }

            const target = items.find((si) => si.id === dto.shipmentItemId);
            if (!target) {
              throw new DomainNotFoundError(
                "Shipment item was not found in this shipment",
                "SHIPMENT_ITEM_NOT_FOUND"
              );
            }

            if (
              target.packedQty > 0 ||
              target.dispatchedQty > 0 ||
              target.handedOverQty > 0 ||
              target.cancelledQty > 0
            ) {
              throw new DomainConflictError(
                "Cannot remove shipment item that has packed, cancelled, dispatched, or handed-over quantities",
                "SHIPMENT_ITEM_NOT_REMOVABLE"
              );
            }

            await tx.shipmentItem.delete({
              where: {
                workspaceId_id: {
                  workspaceId: tenantCtx.workspaceId,
                  id: target.id,
                },
              },
            });

            const remainingItems = items.filter((si) => si.id !== target.id);
            await applyShipmentStateAndStatusInTx(
              tx,
              tenantCtx.workspaceId,
              lockedShipment,
              remainingItems,
              { invalidateReadiness: true }
            );

            return recordServiceAuditEvent(tx, {
              context: tenantCtx,
              action: ORDER_SHIPMENT_AUDIT_ACTIONS.SHIPMENT_ITEM_REMOVED,
              resource: "Shipment",
              resourceId: lockedShipment.id,
              idempotencyKey: dto.idempotencyKey,
              metadata: {
                ...auditMeta,
                orderItemId: target.orderItemId,
                removedAllocatedQty: target.allocatedQty,
              },
            });
          })
        ),
      buildResult: async (idempotent) => {
        const latest = await fetchShipmentFullOutsideTx(tenantCtx.workspaceId, dto.shipmentId);
        return {
          idempotent,
          shipment: latest!,
        };
      },
    });
  } catch (err) {
    translateServiceError(err);
  }
}

/**
 * Updates `ShipmentItem.packedQty` monotonically upward (`packedQty <= allocatedQty - cancelledQty`),
 * invalidating F.8 readiness atomically on actual changes while preserving readiness on no-ops.
 * Rejects any decrease in `packedQty` cleanly (no unapproved standalone unpack operation).
 */
export async function packShipmentItems(
  ctx: TenantContext,
  input: PackShipmentItemsInput
) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(packShipmentItemsSchema, input, {
    nestedArrayField: "items",
    nestedItemSchema: packShipmentItemQuantitySchema,
  });

  const seenSiIds = new Set<string>();
  for (const item of dto.items) {
    if (seenSiIds.has(item.shipmentItemId)) {
      throw new DomainValidationError(
        `Duplicate shipmentItemId "${item.shipmentItemId}" in pack request`,
        "DUPLICATE_SHIPMENT_ITEM_ID"
      );
    }
    seenSiIds.add(item.shipmentItemId);
  }

  const sortedItems = [...dto.items].sort((a, b) =>
    a.shipmentItemId < b.shipmentItemId ? -1 : a.shipmentItemId > b.shipmentItemId ? 1 : 0
  );

  const auditMeta = {
    shipmentId: dto.shipmentId,
    items: sortedItems.map((i) => ({
      shipmentItemId: i.shipmentItemId,
      packedQty: i.packedQty,
    })),
  };

  let changedResult = false;

  try {
    return await runWithOptionalAuditIdempotency({
      workspaceId: tenantCtx.workspaceId,
      action: ORDER_SHIPMENT_AUDIT_ACTIONS.SHIPMENT_ITEMS_PACKED,
      resource: "Shipment",
      resourceId: dto.shipmentId,
      idempotencyKey: dto.idempotencyKey,
      expectedMetadata: auditMeta,
      ignoredMetadataKeys: ["changed"],
      onExistingAuditRecovered: (metadata) => {
        if (isPlainObject(metadata) && typeof metadata.changed === "boolean") {
          changedResult = metadata.changed;
        }
      },
      executeTransaction: (verifyIdempotentInTx) =>
        withSerializableRetry(() =>
          prisma.$transaction(async (tx) => {
            // Global lock hierarchy: Shipment (id ASC) -> ShipmentItem (id ASC)
            const locks = await lockShipmentsAndItemsInAscendingOrderInTx(
              tx,
              tenantCtx.workspaceId,
              [dto.shipmentId]
            );

            // Re-check idempotency under held locks before quantity/unpack/existence checks.
            const existingIdempotentAudit = await verifyIdempotentInTx(tx);
            if (existingIdempotentAudit) {
              return existingIdempotentAudit;
            }

            const lockedShipment = locks.shipmentsById.get(dto.shipmentId);
            if (!lockedShipment) {
              throw new DomainNotFoundError(
                "Shipment was not found in this workspace",
                "SHIPMENT_NOT_FOUND"
              );
            }

            const allShipmentItems = [...(locks.itemsByShipmentId.get(dto.shipmentId) ?? [])];
            const itemById = new Map(allShipmentItems.map((si) => [si.id, si]));

            let hasActualChange = false;
            const updates: Array<{ id: string; nextPackedQty: number }> = [];

            for (const req of sortedItems) {
              const si = itemById.get(req.shipmentItemId);
              if (!si || si.shipmentId !== lockedShipment.id) {
                throw new DomainNotFoundError(
                  "Shipment item was not found in this shipment",
                  "SHIPMENT_ITEM_NOT_FOUND"
                );
              }
              if (req.packedQty < si.packedQty) {
                throw new DomainConflictError(
                  "Cannot decrease packedQty; standalone unpack operation is not supported",
                  "UNPACK_NOT_SUPPORTED"
                );
              }
              const maxPackable = si.allocatedQty - si.cancelledQty;
              if (req.packedQty > maxPackable) {
                throw new DomainConflictError(
                  `packedQty (${req.packedQty}) exceeds allocatedQty - cancelledQty (${maxPackable})`,
                  "PACKED_EXCEEDS_ALLOCATED"
                );
              }

              if (req.packedQty !== si.packedQty) {
                hasActualChange = true;
                si.packedQty = req.packedQty;
                updates.push({ id: si.id, nextPackedQty: req.packedQty });
              }
            }

            changedResult = hasActualChange;

            if (!hasActualChange) {
              if (dto.idempotencyKey) {
                return recordServiceAuditEvent(tx, {
                  context: tenantCtx,
                  action: ORDER_SHIPMENT_AUDIT_ACTIONS.SHIPMENT_ITEMS_PACKED,
                  resource: "Shipment",
                  resourceId: lockedShipment.id,
                  idempotencyKey: dto.idempotencyKey,
                  metadata: { ...auditMeta, changed: false },
                });
              }
              return null;
            }

            for (const upd of updates) {
              await tx.shipmentItem.update({
                where: {
                  workspaceId_id: {
                    workspaceId: tenantCtx.workspaceId,
                    id: upd.id,
                  },
                },
                data: {
                  packedQty: upd.nextPackedQty,
                },
              });
            }

            await applyShipmentStateAndStatusInTx(
              tx,
              tenantCtx.workspaceId,
              lockedShipment,
              allShipmentItems,
              { invalidateReadiness: true }
            );

            return recordServiceAuditEvent(tx, {
              context: tenantCtx,
              action: ORDER_SHIPMENT_AUDIT_ACTIONS.SHIPMENT_ITEMS_PACKED,
              resource: "Shipment",
              resourceId: lockedShipment.id,
              idempotencyKey: dto.idempotencyKey,
              metadata: { ...auditMeta, changed: true },
            });
          })
        ),
      buildResult: async (idempotent) => {
        const latest = await fetchShipmentFullOutsideTx(tenantCtx.workspaceId, dto.shipmentId);
        return {
          idempotent,
          changed: changedResult,
          shipment: latest!,
        };
      },
    });
  } catch (err) {
    translateServiceError(err);
  }
}

/**
 * Updates shipping metadata (`carrierName`, `awbNumber`, `trackingUrl`, `labelUrl`, dimensions/weight,
 * `externalShipmentId`). Per Phase 3.1J §7.0 / F.8, metadata updates NEVER establish or invalidate readiness.
 */
export async function updateShipmentMetadata(
  ctx: TenantContext,
  input: UpdateShipmentMetadataInput
) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(updateShipmentMetadataSchema, input);

  try {
    return await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const locks = await lockShipmentsAndItemsInAscendingOrderInTx(
          tx,
          tenantCtx.workspaceId,
          [dto.shipmentId]
        );
        const lockedShipment = locks.shipmentsById.get(dto.shipmentId);
        if (!lockedShipment) {
          throw new DomainNotFoundError(
            "Shipment was not found in this workspace",
            "SHIPMENT_NOT_FOUND"
          );
        }

        const updateData: Prisma.ShipmentUpdateInput = {
          ...(dto.externalShipmentId !== undefined
            ? { externalShipmentId: normalizeOptionalString(dto.externalShipmentId) ?? null }
            : {}),
          ...(dto.carrierName !== undefined
            ? { carrierName: normalizeOptionalString(dto.carrierName) ?? null }
            : {}),
          ...(dto.awbNumber !== undefined
            ? { awbNumber: normalizeOptionalString(dto.awbNumber) ?? null }
            : {}),
          ...(dto.trackingUrl !== undefined
            ? { trackingUrl: normalizeOptionalString(dto.trackingUrl) ?? null }
            : {}),
          ...(dto.labelUrl !== undefined
            ? { labelUrl: normalizeOptionalString(dto.labelUrl) ?? null }
            : {}),
          ...(dto.weightKg !== undefined
            ? {
                weightKg:
                  dto.weightKg === null ? null : roundWeightKg(dto.weightKg, "weightKg"),
              }
            : {}),
          ...(dto.lengthCm !== undefined
            ? {
                lengthCm:
                  dto.lengthCm === null ? null : roundDimensionCm(dto.lengthCm, "lengthCm"),
              }
            : {}),
          ...(dto.widthCm !== undefined
            ? {
                widthCm: dto.widthCm === null ? null : roundDimensionCm(dto.widthCm, "widthCm"),
              }
            : {}),
          ...(dto.heightCm !== undefined
            ? {
                heightCm:
                  dto.heightCm === null ? null : roundDimensionCm(dto.heightCm, "heightCm"),
              }
            : {}),
        };

        const updated = await tx.shipment.update({
          where: {
            workspaceId_id: {
              workspaceId: tenantCtx.workspaceId,
              id: lockedShipment.id,
            },
          },
          data: updateData,
          include: {
            items: {
              orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            },
            dispatchItems: {
              orderBy: [{ dispatchedAt: "asc" }, { dispatchSequence: "asc" }, { id: "asc" }],
            },
          },
        });

        await recordServiceAuditEvent(tx, {
          context: tenantCtx,
          action: ORDER_SHIPMENT_AUDIT_ACTIONS.SHIPMENT_METADATA_UPDATED,
          resource: "Shipment",
          resourceId: updated.id,
          metadata: {
            carrierName: updated.carrierName,
            awbNumber: updated.awbNumber,
            trackingUrl: updated.trackingUrl,
            labelUrl: updated.labelUrl,
            externalShipmentId: updated.externalShipmentId,
          },
        });

        return updated;
      })
    );
  } catch (err) {
    translateServiceError(err);
  }
}

/**
 * Explicit F.8 readiness approval: locks `Shipment -> ShipmentItem`, validates frozen
 * prerequisites, sets `readyVersion = readinessVersion` and `readyAt`, appends strict
 * transactional `AuditLog`, and updates cached `Shipment.internalStatus` to `READY_TO_DISPATCH`.
 */
export async function markShipmentReadyToDispatch(
  ctx: TenantContext,
  input: MarkShipmentReadyToDispatchInput
) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(markShipmentReadyToDispatchSchema, input);

  const auditMeta = {
    shipmentId: dto.shipmentId,
  };

  try {
    return await runWithOptionalAuditIdempotency({
      workspaceId: tenantCtx.workspaceId,
      action: ORDER_SHIPMENT_AUDIT_ACTIONS.SHIPMENT_MARKED_READY_TO_DISPATCH,
      resource: "Shipment",
      resourceId: dto.shipmentId,
      idempotencyKey: dto.idempotencyKey,
      expectedMetadata: auditMeta,
      ignoredMetadataKeys: ["readinessVersion", "readyVersion"],
      executeTransaction: (verifyIdempotentInTx) =>
        withSerializableRetry(() =>
          prisma.$transaction(async (tx) => {
            // Global lock hierarchy: Shipment (id ASC) -> ShipmentItem (id ASC)
            const locks = await lockShipmentsAndItemsInAscendingOrderInTx(
              tx,
              tenantCtx.workspaceId,
              [dto.shipmentId]
            );

            // Re-check idempotency under held locks before readiness/packed/dispatch state guards.
            const existingIdempotentAudit = await verifyIdempotentInTx(tx);
            if (existingIdempotentAudit) {
              return existingIdempotentAudit;
            }

            const lockedShipment = locks.shipmentsById.get(dto.shipmentId);
            if (!lockedShipment) {
              throw new DomainNotFoundError(
                "Shipment was not found in this workspace",
                "SHIPMENT_NOT_FOUND"
              );
            }

            const items = locks.itemsByShipmentId.get(dto.shipmentId) ?? [];
            if (items.length === 0) {
              throw new DomainConflictError(
                "Cannot mark empty shipment ready to dispatch",
                "SHIPMENT_HAS_NO_ITEMS"
              );
            }

            let sumAllocated = 0;
            let sumCancelled = 0;
            let sumPacked = 0;
            let sumDispatched = 0;

            for (const si of items) {
              sumAllocated += si.allocatedQty;
              sumCancelled += si.cancelledQty;
              sumPacked += si.packedQty;
              sumDispatched += si.dispatchedQty;
            }

            const activeAllocated = sumAllocated - sumCancelled;
            if (activeAllocated <= 0) {
              throw new DomainConflictError(
                "Cannot mark shipment ready when all allocated quantities are cancelled",
                "SHIPMENT_ALL_ITEMS_CANCELLED"
              );
            }
            if (sumDispatched > 0) {
              throw new DomainConflictError(
                "Cannot mark already-dispatched shipment ready to dispatch",
                "SHIPMENT_ALREADY_DISPATCHED"
              );
            }
            if (sumPacked <= 0 || sumPacked !== activeAllocated) {
              throw new DomainConflictError(
                `Shipment must be fully packed (${sumPacked}/${activeAllocated}) before marking ready to dispatch`,
                "SHIPMENT_NOT_FULLY_PACKED"
              );
            }

            const approvalTime = new Date();
            const updatedState = await applyShipmentStateAndStatusInTx(
              tx,
              tenantCtx.workspaceId,
              lockedShipment,
              items,
              { approveReadinessAt: approvalTime }
            );

            return recordServiceAuditEvent(tx, {
              context: tenantCtx,
              action: ORDER_SHIPMENT_AUDIT_ACTIONS.SHIPMENT_MARKED_READY_TO_DISPATCH,
              resource: "Shipment",
              resourceId: lockedShipment.id,
              idempotencyKey: dto.idempotencyKey,
              metadata: {
                ...auditMeta,
                readinessVersion: updatedState.readinessVersion,
                readyVersion: updatedState.readyVersion,
              },
            });
          })
        ),
      buildResult: async (idempotent) => {
        const latest = await fetchShipmentFullOutsideTx(tenantCtx.workspaceId, dto.shipmentId);
        return {
          idempotent,
          shipment: latest!,
        };
      },
    });
  } catch (err) {
    translateServiceError(err);
  }
}

interface NormalizedDispatchLine {
  shipmentItemId: string;
  dispatchQty: number;
  idempotencyKey: string;
}

async function findExistingDispatchIdempotentMatchInClient(
  client: unknown,
  workspaceId: string,
  shipmentId: string,
  dispatchEventId: string,
  sortedLines: readonly NormalizedDispatchLine[],
  dispatchAuditKey: string
) {
  const sdiClient = (
    client as {
      shipmentDispatchItem?: {
        findMany?: (args: {
          where: { idempotencyKey: { in: string[] } };
        }) => Promise<ShipmentDispatchItem[]>;
      };
    } | null
  )?.shipmentDispatchItem;

  const existingDispatchRows =
    typeof sdiClient?.findMany === "function"
      ? await sdiClient.findMany({
          where: {
            idempotencyKey: { in: sortedLines.map((l) => l.idempotencyKey) },
          },
        })
      : [];

  const existingAudit = await findAuditLogByIdempotencyKeyInClient(client, dispatchAuditKey);

  if (existingDispatchRows.length === 0 && !existingAudit) {
    return null;
  }

  if (existingDispatchRows.length !== sortedLines.length) {
    throw new IdempotencyConflictError(
      "SHIPMENT_DISPATCH_ITEM",
      "Dispatch idempotency keys partially or unevenly match existing dispatch records"
    );
  }

  const byKey = new Map(existingDispatchRows.map((row) => [row.idempotencyKey, row]));
  for (const line of sortedLines) {
    const existing = byKey.get(line.idempotencyKey);
    if (!existing) {
      throw new IdempotencyConflictError(
        "SHIPMENT_DISPATCH_ITEM",
        "Missing expected ShipmentDispatchItem record during idempotency recovery"
      );
    }

    const resolver = createShipmentDispatchItemIdempotencyResolver({
      findExistingOutsideTx: async () => existing as never,
    });
    const matchesResolver = resolver.isEquivalent(existing as never, {
      workspaceId,
      shipmentItemId: line.shipmentItemId,
      entryType: "DISPATCH",
      dispatchQty: line.dispatchQty,
      parentDispatchItemId: null,
      idempotencyKey: line.idempotencyKey,
      reservationAllocationsJson: existing.reservationAllocationsJson,
    });

    if (
      !matchesResolver ||
      existing.shipmentId !== shipmentId ||
      existing.dispatchEventId !== dispatchEventId ||
      !Array.isArray(existing.reservationAllocationsJson) ||
      existing.reservationAllocationsJson.length === 0
    ) {
      throw new IdempotencyConflictError(
        "SHIPMENT_DISPATCH_ITEM",
        "Existing ShipmentDispatchItem record conflicts with requested dispatch payload"
      );
    }
  }

  if (existingAudit) {
    const auditResolver = createAuditLogIdempotencyResolver({
      findExistingOutsideTx: async () => existingAudit,
    });
    const expectedAuditMeta = {
      shipmentId,
      dispatchEventId,
      items: sortedLines.map((l) => ({
        shipmentItemId: l.shipmentItemId,
        dispatchQty: l.dispatchQty,
        idempotencyKey: l.idempotencyKey,
      })),
    };
    if (
      !auditResolver.isEquivalent(existingAudit, {
        workspaceId,
        action: ORDER_SHIPMENT_AUDIT_ACTIONS.DISPATCH_RECORDED,
        resource: "Shipment",
        resourceId: shipmentId,
        idempotencyKey: dispatchAuditKey,
        metadata: expectedAuditMeta,
      })
    ) {
      throw new IdempotencyConflictError(
        "AUDIT_LOG",
        "Dispatch AuditLog idempotencyKey conflicts with requested dispatch payload"
      );
    }
  }

  return {
    orderedRows: sortedLines.map((l) => byKey.get(l.idempotencyKey)!),
  };
}

async function recoverOrConflictDispatchOutsideTx(
  workspaceId: string,
  shipmentId: string,
  dispatchEventId: string,
  sortedLines: readonly NormalizedDispatchLine[],
  dispatchAuditKey: string
) {
  const matched = await findExistingDispatchIdempotentMatchInClient(
    prisma,
    workspaceId,
    shipmentId,
    dispatchEventId,
    sortedLines,
    dispatchAuditKey
  );
  if (!matched) {
    return null;
  }

  const shipment = await fetchShipmentFullOutsideTx(workspaceId, shipmentId);
  return {
    idempotent: true as const,
    shipment: shipment!,
    dispatchItems: matched.orderedRows,
  };
}

/**
 * Implements F.7 (`ProductCostHistory` point-in-time cost snapshot), F.8 (first-dispatch
 * readiness gate vs subsequent partial dispatch), and Phase 3.1J §7.4 Transition `#1` (`DISPATCH`).
 */
export async function dispatchShipment(ctx: TenantContext, input: DispatchShipmentInput) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(dispatchShipmentSchema, input, {
    nestedArrayField: "items",
    nestedItemSchema: dispatchShipmentItemInputSchema,
  });

  const seenSiIds = new Set<string>();
  const seenKeys = new Set<string>();
  const normalizedLines: NormalizedDispatchLine[] = dto.items.map((item) => {
    if (seenSiIds.has(item.shipmentItemId)) {
      throw new DomainValidationError(
        `Duplicate shipmentItemId "${item.shipmentItemId}" in dispatch request`,
        "DUPLICATE_SHIPMENT_ITEM_ID"
      );
    }
    seenSiIds.add(item.shipmentItemId);
    const lineKey = item.idempotencyKey ?? `sdi:${item.shipmentItemId}:${dto.dispatchEventId}`;
    if (seenKeys.has(lineKey)) {
      throw new DomainValidationError(
        `Duplicate idempotencyKey "${lineKey}" across dispatch lines`,
        "DUPLICATE_IDEMPOTENCY_KEY"
      );
    }
    seenKeys.add(lineKey);
    return {
      shipmentItemId: item.shipmentItemId,
      dispatchQty: item.dispatchQty,
      idempotencyKey: lineKey,
    };
  });

  normalizedLines.sort((a, b) =>
    a.shipmentItemId < b.shipmentItemId ? -1 : a.shipmentItemId > b.shipmentItemId ? 1 : 0
  );

  const dispatchAuditKey = `disp:${tenantCtx.workspaceId}:${dto.shipmentId}:${dto.dispatchEventId}`;

  try {
    const recoveredBeforeTx = await recoverOrConflictDispatchOutsideTx(
      tenantCtx.workspaceId,
      dto.shipmentId,
      dto.dispatchEventId,
      normalizedLines,
      dispatchAuditKey
    );
    if (recoveredBeforeTx) {
      return recoveredBeforeTx;
    }

    // Read-only preflight outside locks
    const preShipment = await prisma.shipment.findFirst({
      where: {
        id: dto.shipmentId,
        workspaceId: tenantCtx.workspaceId,
      },
      include: {
        items: {
          include: {
            orderItem: {
              select: {
                id: true,
                orderId: true,
                productVariantId: true,
              },
            },
          },
        },
      },
    });
    if (!preShipment) {
      throw new DomainNotFoundError(
        "Shipment was not found in this workspace",
        "SHIPMENT_NOT_FOUND"
      );
    }

    const preShipmentItemsById = new Map(preShipment.items.map((si) => [si.id, si]));
    const preVariantIds: string[] = [];
    const preOrderItemIds: string[] = [];

    for (const line of normalizedLines) {
      const si = preShipmentItemsById.get(line.shipmentItemId);
      if (!si) {
        throw new DomainNotFoundError(
          "Shipment item was not found in this shipment",
          "SHIPMENT_ITEM_NOT_FOUND"
        );
      }
      if (!si.orderItem.productVariantId) {
        throw new DomainConflictError(
          "Order item must be mapped to an active variant before dispatch",
          "UNMAPPED_ORDER_ITEM_NOT_ALLOCATABLE"
        );
      }
      preOrderItemIds.push(si.orderItemId);
      preVariantIds.push(si.orderItem.productVariantId);
    }

    const sortedVariantIds = sortTextIdsAsc(preVariantIds);
    const sortedOrderItemIds = sortTextIdsAsc(preOrderItemIds);

    const dispatchTxOutcome = await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const warehouse = await resolveWorkspaceWarehouseInTx(
          tx,
          tenantCtx.workspaceId,
          preShipment.warehouseId
        );

        // Strict Phase 3.1J §7.0 Global Lock Hierarchy:
        // InventoryBalance (productVariantId ASC) -> Order (id ASC) -> OrderItem (id ASC)
        // -> InventoryReservation (createdAt ASC, id ASC) -> Shipment (id ASC)
        // -> ShipmentItem (id ASC) -> ShipmentDispatchItem (id ASC)
        const balanceMap: Map<string, InventoryBalance> =
          await ensureAndLockInventoryBalancesInTx(
            tx,
            tenantCtx.workspaceId,
            warehouse.id,
            sortedVariantIds
          );
        const orderMap = await lockOrdersInAscendingOrderInTx(tx, tenantCtx, [
          preShipment.orderId,
        ]);
        const lockedOrder = orderMap.get(preShipment.orderId)!;
        const orderItemMap = await lockOrderItemsInAscendingOrderInTx(
          tx,
          tenantCtx,
          sortedOrderItemIds
        );
        await lockOrderItemReservationsInTx(tx, tenantCtx, sortedOrderItemIds);

        const shipmentLocks = await lockShipmentsAndItemsInAscendingOrderInTx(
          tx,
          tenantCtx.workspaceId,
          [dto.shipmentId],
          sortedOrderItemIds
        );
        const lockedShipment = shipmentLocks.shipmentsById.get(dto.shipmentId);
        if (!lockedShipment) {
          throw new DomainNotFoundError(
            "Shipment was not found in this workspace",
            "SHIPMENT_NOT_FOUND"
          );
        }

        const targetShipmentItems = [
          ...(shipmentLocks.itemsByShipmentId.get(dto.shipmentId) ?? []),
        ];
        if (targetShipmentItems.length === 0) {
          throw new DomainConflictError(
            "Cannot dispatch empty shipment",
            "SHIPMENT_HAS_NO_ITEMS"
          );
        }

        const existingDispatchHistory = await lockShipmentDispatchItemsForItemsInTx(
          tx,
          tenantCtx.workspaceId,
          normalizedLines.map((l) => l.shipmentItemId)
        );

        // Re-check dispatch idempotency under held §7.0 locks before state/readiness/capacity guards.
        const existingDispatchMatchInTx = await findExistingDispatchIdempotentMatchInClient(
          tx,
          tenantCtx.workspaceId,
          lockedShipment.id,
          dto.dispatchEventId,
          normalizedLines,
          dispatchAuditKey
        );
        if (existingDispatchMatchInTx) {
          return {
            idempotent: true as const,
            dispatchIds: existingDispatchMatchInTx.orderedRows.map((row) => row.id),
          };
        }

        const maxSequenceByShipmentItem = new Map<string, number>();
        for (const row of existingDispatchHistory) {
          const prevMax = maxSequenceByShipmentItem.get(row.shipmentItemId) ?? 0;
          if (row.dispatchSequence > prevMax) {
            maxSequenceByShipmentItem.set(row.shipmentItemId, row.dispatchSequence);
          }
        }

        if (lockedOrder.orderStatus === "CANCELLED") {
          throw new DomainConflictError(
            "Cannot dispatch shipment for a cancelled order",
            "ORDER_ALREADY_CANCELLED"
          );
        }

        const sumExistingDispatched = targetShipmentItems.reduce(
          (sum, si) => sum + si.dispatchedQty,
          0
        );
        const sumAllocated = targetShipmentItems.reduce((sum, si) => sum + si.allocatedQty, 0);
        const sumCancelled = targetShipmentItems.reduce((sum, si) => sum + si.cancelledQty, 0);
        const sumPacked = targetShipmentItems.reduce((sum, si) => sum + si.packedQty, 0);

        if (sumAllocated <= sumCancelled) {
          throw new DomainConflictError(
            "Cannot dispatch cancelled shipment",
            "SHIPMENT_ALL_ITEMS_CANCELLED"
          );
        }

        // F.8 first dispatch gate (`SUM(dispatchedQty) == 0`); partial dispatch (`> 0`) proceeds without re-approval.
        if (sumExistingDispatched === 0) {
          if (!isShipmentReady(lockedShipment)) {
            throw new DomainConflictError(
              "Shipment is not marked ready to dispatch or persisted readiness is stale",
              "SHIPMENT_NOT_READY"
            );
          }
          if (sumPacked <= 0 || sumPacked !== sumAllocated - sumCancelled) {
            throw new DomainConflictError(
              "Shipment items must be fully packed before first dispatch",
              "SHIPMENT_NOT_FULLY_PACKED"
            );
          }
        }

        // Server-assigned actual dispatch timestamp (F.7)
        const dispatchTime = new Date();
        const targetById = new Map(targetShipmentItems.map((si) => [si.id, si]));
        const insertedIds: string[] = [];

        for (const line of normalizedLines) {
          const si = targetById.get(line.shipmentItemId);
          if (!si || si.shipmentId !== lockedShipment.id) {
            throw new DomainNotFoundError(
              "Shipment item was not found in this shipment",
              "SHIPMENT_ITEM_NOT_FOUND"
            );
          }

          const remainingDispatchable = si.packedQty - si.dispatchedQty;
          if (line.dispatchQty > remainingDispatchable) {
            throw new DomainConflictError(
              `Requested dispatchQty (${line.dispatchQty}) exceeds packedQty - dispatchedQty (${remainingDispatchable})`,
              "EXCEEDS_PACKED_DISPATCH_LIMIT"
            );
          }

          const lockedOrderItem = orderItemMap.get(si.orderItemId);
          if (!lockedOrderItem || lockedOrderItem.productVariantId === null) {
            throw new DomainConflictError(
              "Order item must be mapped to an active variant before dispatch",
              "UNMAPPED_ORDER_ITEM_NOT_ALLOCATABLE"
            );
          }
          const variantId = lockedOrderItem.productVariantId;

          const lockedBalance = balanceMap.get(variantId);
          if (!lockedBalance) {
            throw new DomainNotFoundError(
              "Inventory balance lock missing for variant",
              "INVENTORY_BALANCE_LOCK_MISSING"
            );
          }

          // F.7 Point-in-time cost snapshot lookup (never silent ₹0 fallback)
          const costHistoryEntry = await resolvePointInTimeVariantCostInTx(
            tx,
            tenantCtx.workspaceId,
            variantId,
            dispatchTime
          );
          let dispatchUnitCostSnapshot: Prisma.Decimal;
          if (costHistoryEntry) {
            dispatchUnitCostSnapshot = roundNonNegativeMoneyInr(
              costHistoryEntry.costPrice,
              "dispatchUnitCostSnapshot"
            );
          } else {
            const oiCostRow = await tx.orderItem.findUnique({
              where: {
                workspaceId_id: {
                  workspaceId: tenantCtx.workspaceId,
                  id: lockedOrderItem.id,
                },
              },
              select: { estimatedUnitCostSnapshot: true },
            });
            if (
              oiCostRow?.estimatedUnitCostSnapshot === null ||
              oiCostRow?.estimatedUnitCostSnapshot === undefined
            ) {
              throw new DomainConflictError(
                "Dispatch unit cost unavailable: no qualifying ProductCostHistory entry and no OrderItem.estimatedUnitCostSnapshot",
                "DISPATCH_COST_UNAVAILABLE"
              );
            }
            dispatchUnitCostSnapshot = roundNonNegativeMoneyInr(
              oiCostRow.estimatedUnitCostSnapshot,
              "estimatedUnitCostSnapshot"
            );
          }

          // Update ShipmentItem.dispatchedQty BEFORE calling consumeOrderItemReservationsInTx
          // so assertShipmentAllocationProtectionInTx sees the reduced undispatched allocated count.
          const nextDispatched = si.dispatchedQty + line.dispatchQty;
          await tx.shipmentItem.update({
            where: {
              workspaceId_id: {
                workspaceId: tenantCtx.workspaceId,
                id: si.id,
              },
            },
            data: {
              dispatchedQty: nextDispatched,
            },
          });
          si.dispatchedQty = nextDispatched;

          const dispatchItemId = `sdi_${randomUUID().replaceAll("-", "")}`;
          const consumeRes = await consumeOrderItemReservationsInTx(
            tx,
            tenantCtx,
            lockedBalance,
            lockedOrderItem,
            {
              warehouseId: warehouse.id,
              qty: line.dispatchQty,
              idempotencyKey: `sdi_cons:${line.idempotencyKey}`,
              sourceEntityType: "ShipmentDispatchItem",
              sourceEntityId: dispatchItemId,
              sourceEventId: dto.dispatchEventId,
              enforceInTxIdempotency: false,
            }
          );
          balanceMap.set(variantId, consumeRes.balance);

          const allocationSnapshot: DispatchReservationAllocation[] =
            consumeRes.allocations.map((alloc, seq) => ({
              reservationId: alloc.reservationId,
              orderItemId: lockedOrderItem.id,
              productVariantId: variantId,
              workspaceId: tenantCtx.workspaceId,
              consumedQty: alloc.allocatedQty,
              attributedDispatchQty: alloc.allocatedQty,
              allocationSeq: seq,
            }));

          const nextSeq = (maxSequenceByShipmentItem.get(si.id) ?? 0) + 1;
          maxSequenceByShipmentItem.set(si.id, nextSeq);

          const dispatchItem = await tx.shipmentDispatchItem.create({
            data: {
              id: dispatchItemId,
              workspaceId: tenantCtx.workspaceId,
              shipmentId: lockedShipment.id,
              shipmentItemId: si.id,
              orderItemId: lockedOrderItem.id,
              entryType: "DISPATCH",
              parentDispatchItemId: null,
              dispatchEventId: dto.dispatchEventId,
              dispatchSequence: nextSeq,
              dispatchQty: line.dispatchQty,
              dispatchUnitCostSnapshot,
              currency: "INR",
              reservationAllocationsJson:
                allocationSnapshot as unknown as Prisma.InputJsonValue,
              idempotencyKey: line.idempotencyKey,
              dispatchedAt: dispatchTime,
            },
          });
          insertedIds.push(dispatchItem.id);
        }

        // Preserve readiness on dispatch; set dispatchedAt once; recompute §7.6 internalStatus.
        await applyShipmentStateAndStatusInTx(
          tx,
          tenantCtx.workspaceId,
          lockedShipment,
          targetShipmentItems,
          { setFirstDispatchedAt: dispatchTime }
        );

        await recordServiceAuditEvent(tx, {
          context: tenantCtx,
          action: ORDER_SHIPMENT_AUDIT_ACTIONS.DISPATCH_RECORDED,
          resource: "Shipment",
          resourceId: lockedShipment.id,
          idempotencyKey: dispatchAuditKey,
          metadata: {
            shipmentId: lockedShipment.id,
            dispatchEventId: dto.dispatchEventId,
            items: normalizedLines.map((l) => ({
              shipmentItemId: l.shipmentItemId,
              dispatchQty: l.dispatchQty,
              idempotencyKey: l.idempotencyKey,
            })),
          },
        });

        return {
          idempotent: false as const,
          dispatchIds: insertedIds,
        };
      })
    );

    const [latestShipment, dispatchItems] = await Promise.all([
      fetchShipmentFullOutsideTx(tenantCtx.workspaceId, dto.shipmentId),
      prisma.shipmentDispatchItem.findMany({
        where: {
          workspaceId: tenantCtx.workspaceId,
          id: { in: dispatchTxOutcome.dispatchIds },
        },
        orderBy: [{ shipmentItemId: "asc" }, { dispatchSequence: "asc" }],
      }),
    ]);

    return {
      idempotent: dispatchTxOutcome.idempotent,
      shipment: latestShipment!,
      dispatchItems,
    };
  } catch (err) {
    if (
      matchesDeclaredUniqueTarget(err, SHIPMENT_DISPATCH_ITEM_UNIQUE_TARGET) ||
      matchesDeclaredUniqueTarget(err, AUDIT_LOG_UNIQUE_TARGET) ||
      matchesDeclaredUniqueTarget(err, INVENTORY_MOVEMENT_UNIQUE_TARGET)
    ) {
      try {
        const recovered = await recoverOrConflictDispatchOutsideTx(
          tenantCtx.workspaceId,
          dto.shipmentId,
          dto.dispatchEventId,
          normalizedLines,
          dispatchAuditKey
        );
        if (recovered) {
          return recovered;
        }
      } catch (recoveryErr) {
        translateServiceError(recoveryErr);
      }
    }

    translateServiceError(err);
  }
}

interface NormalizedReversalLine {
  parentDispatchItemId: string;
  reverseQty: number;
  idempotencyKey: string;
}

async function findExistingReversalIdempotentMatchInClient(
  client: unknown,
  workspaceId: string,
  shipmentId: string,
  reversalEventId: string,
  reason: string | null,
  sortedLines: readonly NormalizedReversalLine[],
  reversalAuditKey: string
) {
  const sdiClient = (
    client as {
      shipmentDispatchItem?: {
        findMany?: (args: {
          where: { idempotencyKey: { in: string[] } };
        }) => Promise<ShipmentDispatchItem[]>;
      };
    } | null
  )?.shipmentDispatchItem;

  const existingReversalRows =
    typeof sdiClient?.findMany === "function"
      ? await sdiClient.findMany({
          where: {
            idempotencyKey: { in: sortedLines.map((l) => l.idempotencyKey) },
          },
        })
      : [];

  const existingAudit = await findAuditLogByIdempotencyKeyInClient(client, reversalAuditKey);

  if (existingReversalRows.length === 0 && !existingAudit) {
    return null;
  }

  if (existingReversalRows.length !== sortedLines.length) {
    throw new IdempotencyConflictError(
      "SHIPMENT_DISPATCH_ITEM",
      "Dispatch reversal idempotency keys partially or unevenly match existing reversal records"
    );
  }

  const byKey = new Map(existingReversalRows.map((row) => [row.idempotencyKey, row]));
  for (const line of sortedLines) {
    const existing = byKey.get(line.idempotencyKey);
    if (!existing) {
      throw new IdempotencyConflictError(
        "SHIPMENT_DISPATCH_ITEM",
        "Missing expected REVERSAL ShipmentDispatchItem during idempotency recovery"
      );
    }
    const resolver = createShipmentDispatchItemIdempotencyResolver({
      findExistingOutsideTx: async () => existing as never,
    });
    const matchesResolver = resolver.isEquivalent(existing as never, {
      workspaceId,
      shipmentItemId: existing.shipmentItemId,
      entryType: "REVERSAL",
      dispatchQty: line.reverseQty,
      parentDispatchItemId: line.parentDispatchItemId,
      idempotencyKey: line.idempotencyKey,
      reservationAllocationsJson: existing.reservationAllocationsJson,
    });
    if (
      !matchesResolver ||
      existing.shipmentId !== shipmentId ||
      existing.dispatchEventId !== reversalEventId ||
      !Array.isArray(existing.reservationAllocationsJson) ||
      existing.reservationAllocationsJson.length === 0
    ) {
      throw new IdempotencyConflictError(
        "SHIPMENT_DISPATCH_ITEM",
        "Existing REVERSAL ShipmentDispatchItem conflicts with requested reversal payload"
      );
    }
  }

  if (existingAudit) {
    const auditResolver = createAuditLogIdempotencyResolver({
      findExistingOutsideTx: async () => existingAudit,
    });
    const expectedAuditMeta = {
      shipmentId,
      reversalEventId,
      reason,
      items: sortedLines.map((l) => ({
        parentDispatchItemId: l.parentDispatchItemId,
        reverseQty: l.reverseQty,
        idempotencyKey: l.idempotencyKey,
      })),
    };
    if (
      !auditResolver.isEquivalent(existingAudit, {
        workspaceId,
        action: ORDER_SHIPMENT_AUDIT_ACTIONS.DISPATCH_REVERSED,
        resource: "Shipment",
        resourceId: shipmentId,
        idempotencyKey: reversalAuditKey,
        metadata: expectedAuditMeta,
      })
    ) {
      throw new IdempotencyConflictError(
        "AUDIT_LOG",
        "Dispatch reversal AuditLog idempotencyKey conflicts with requested reversal payload"
      );
    }
  }

  return {
    orderedRows: sortedLines.map((l) => byKey.get(l.idempotencyKey)!),
  };
}

async function recoverOrConflictReversalOutsideTx(
  workspaceId: string,
  shipmentId: string,
  reversalEventId: string,
  reason: string | null,
  sortedLines: readonly NormalizedReversalLine[],
  reversalAuditKey: string
) {
  const matched = await findExistingReversalIdempotentMatchInClient(
    prisma,
    workspaceId,
    shipmentId,
    reversalEventId,
    reason,
    sortedLines,
    reversalAuditKey
  );
  if (!matched) {
    return null;
  }

  const shipment = await fetchShipmentFullOutsideTx(workspaceId, shipmentId);
  return {
    idempotent: true as const,
    shipment: shipment!,
    reversalItems: matched.orderedRows,
  };
}

/**
 * Implements F.9 and frozen §7.3 pre-handover dispatch `REVERSAL`:
 * rejects handed-over quantities, validates original `reservationAllocationsJson`, restores
 * reservations in descending `allocationSeq`, retains `Shipment.dispatchedAt` and `packedQty`,
 * invalidates readiness when `SUM(dispatchedQty)` returns to `0`, and recomputes `§7.6` status.
 */
export async function reverseShipmentDispatch(
  ctx: TenantContext,
  input: ReverseShipmentDispatchInput
) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(reverseShipmentDispatchSchema, input, {
    nestedArrayField: "items",
    nestedItemSchema: reverseShipmentDispatchItemInputSchema,
  });

  const seenParentIds = new Set<string>();
  const seenKeys = new Set<string>();
  const normalizedLines: NormalizedReversalLine[] = dto.items.map((item) => {
    if (seenParentIds.has(item.parentDispatchItemId)) {
      throw new DomainValidationError(
        `Duplicate parentDispatchItemId "${item.parentDispatchItemId}" in reversal request`,
        "DUPLICATE_DISPATCH_ITEM_ID"
      );
    }
    seenParentIds.add(item.parentDispatchItemId);
    const lineKey =
      item.idempotencyKey ?? `sdi:rev:${item.parentDispatchItemId}:${dto.reversalEventId}`;
    if (seenKeys.has(lineKey)) {
      throw new DomainValidationError(
        `Duplicate idempotencyKey "${lineKey}" across reversal lines`,
        "DUPLICATE_IDEMPOTENCY_KEY"
      );
    }
    seenKeys.add(lineKey);
    return {
      parentDispatchItemId: item.parentDispatchItemId,
      reverseQty: item.reverseQty,
      idempotencyKey: lineKey,
    };
  });

  normalizedLines.sort((a, b) =>
    a.parentDispatchItemId < b.parentDispatchItemId
      ? -1
      : a.parentDispatchItemId > b.parentDispatchItemId
        ? 1
        : 0
  );

  const normalizedReason = normalizeOptionalString(dto.reason) ?? null;
  const reversalAuditKey = `rev:${tenantCtx.workspaceId}:${dto.shipmentId}:${dto.reversalEventId}`;

  try {
    const recoveredBeforeTx = await recoverOrConflictReversalOutsideTx(
      tenantCtx.workspaceId,
      dto.shipmentId,
      dto.reversalEventId,
      normalizedReason,
      normalizedLines,
      reversalAuditKey
    );
    if (recoveredBeforeTx) {
      return recoveredBeforeTx;
    }

    // Read-only preflight outside locks
    const preShipment = await prisma.shipment.findFirst({
      where: {
        id: dto.shipmentId,
        workspaceId: tenantCtx.workspaceId,
      },
      select: {
        id: true,
        orderId: true,
        warehouseId: true,
      },
    });
    if (!preShipment) {
      throw new DomainNotFoundError(
        "Shipment was not found in this workspace",
        "SHIPMENT_NOT_FOUND"
      );
    }

    const preParentDispatches = await prisma.shipmentDispatchItem.findMany({
      where: {
        workspaceId: tenantCtx.workspaceId,
        shipmentId: dto.shipmentId,
        id: { in: normalizedLines.map((l) => l.parentDispatchItemId) },
      },
      include: {
        orderItem: {
          select: {
            id: true,
            orderId: true,
            productVariantId: true,
          },
        },
      },
    });
    const preParentById = new Map(preParentDispatches.map((d) => [d.id, d]));

    const preOrderItemIds: string[] = [];
    const preVariantIds: string[] = [];
    const preShipmentItemIds: string[] = [];

    for (const line of normalizedLines) {
      const parent = preParentById.get(line.parentDispatchItemId);
      if (!parent) {
        throw new DomainNotFoundError(
          "Parent dispatch item was not found in this shipment",
          "DISPATCH_ITEM_NOT_FOUND"
        );
      }
      if (parent.entryType !== "DISPATCH") {
        throw new DomainConflictError(
          "Only DISPATCH records can be reversed",
          "INVALID_DISPATCH_REVERSAL_TARGET"
        );
      }
      if (!parent.orderItem.productVariantId) {
        throw new InvalidInventoryInvariantError(
          "Parent dispatch order item lacks productVariantId",
          "INVALID_ALLOCATION_SNAPSHOT"
        );
      }
      preOrderItemIds.push(parent.orderItemId);
      preVariantIds.push(parent.orderItem.productVariantId);
      preShipmentItemIds.push(parent.shipmentItemId);
    }

    const sortedVariantIds = sortTextIdsAsc(preVariantIds);
    const sortedOrderItemIds = sortTextIdsAsc(preOrderItemIds);

    const reversalTxOutcome = await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const warehouse = await resolveWorkspaceWarehouseInTx(
          tx,
          tenantCtx.workspaceId,
          preShipment.warehouseId
        );

        // Strict Phase 3.1J §7.0 Global Lock Hierarchy:
        // InventoryBalance -> Order -> OrderItem -> InventoryReservation -> Shipment -> ShipmentItem -> ShipmentDispatchItem (-> AuditLog)
        const balanceMap: Map<string, InventoryBalance> =
          await ensureAndLockInventoryBalancesInTx(
            tx,
            tenantCtx.workspaceId,
            warehouse.id,
            sortedVariantIds
          );
        await lockOrdersInAscendingOrderInTx(tx, tenantCtx, [preShipment.orderId]);
        const orderItemMap = await lockOrderItemsInAscendingOrderInTx(
          tx,
          tenantCtx,
          sortedOrderItemIds
        );
        await lockOrderItemReservationsInTx(tx, tenantCtx, sortedOrderItemIds);

        const shipmentLocks = await lockShipmentsAndItemsInAscendingOrderInTx(
          tx,
          tenantCtx.workspaceId,
          [dto.shipmentId],
          sortedOrderItemIds
        );
        const lockedShipment = shipmentLocks.shipmentsById.get(dto.shipmentId);
        if (!lockedShipment) {
          throw new DomainNotFoundError(
            "Shipment was not found in this workspace",
            "SHIPMENT_NOT_FOUND"
          );
        }

        const targetShipmentItems = [
          ...(shipmentLocks.itemsByShipmentId.get(dto.shipmentId) ?? []),
        ];
        const dispatchHistory = await lockShipmentDispatchItemsForItemsInTx(
          tx,
          tenantCtx.workspaceId,
          preShipmentItemIds
        );

        // Re-check reversal idempotency under held §7.0 locks before custody/handed-over/quantity guards.
        const existingReversalMatchInTx = await findExistingReversalIdempotentMatchInClient(
          tx,
          tenantCtx.workspaceId,
          lockedShipment.id,
          dto.reversalEventId,
          normalizedReason,
          normalizedLines,
          reversalAuditKey
        );
        if (existingReversalMatchInTx) {
          return {
            idempotent: true as const,
            reversalIds: existingReversalMatchInTx.orderedRows.map((row) => row.id),
          };
        }

        const dispatchById = new Map(dispatchHistory.map((d) => [d.id, d]));
        const reversalsByParentId = new Map<string, LockedShipmentDispatchItemRow[]>();

        // Phase 3.5 §5.4: Guard ACTIVE ReturnInspectionDispatchAllocation capacity
        const originalDispatchIds = dispatchHistory
          .filter((d) => d.entryType === "DISPATCH")
          .map((d) => d.id);
        const activeInspectionAllocByDispatchId = new Map<string, number>();
        if (originalDispatchIds.length > 0) {
          const activeAllocRows = await tx.$queryRaw<
            Array<{ shipmentDispatchItemId: string; allocatedQty: number }>
          >`
            SELECT a."shipmentDispatchItemId", a."allocatedQty"
            FROM "ReturnInspectionDispatchAllocation" a
            JOIN "ReturnInspection" i
              ON i."workspaceId" = a."workspaceId" AND i."id" = a."returnInspectionId"
            WHERE a."workspaceId" = ${tenantCtx.workspaceId}
              AND a."shipmentDispatchItemId" = ANY(${originalDispatchIds}::text[])
              AND i."status" = 'ACTIVE'
            ORDER BY a."id" ASC
            FOR UPDATE OF a
          `;
          for (const alloc of activeAllocRows) {
            activeInspectionAllocByDispatchId.set(
              alloc.shipmentDispatchItemId,
              (activeInspectionAllocByDispatchId.get(alloc.shipmentDispatchItemId) ?? 0) +
                alloc.allocatedQty
            );
          }
        }
        const maxSequenceByShipmentItem = new Map<string, number>();

        for (const row of dispatchHistory) {
          const prevMax = maxSequenceByShipmentItem.get(row.shipmentItemId) ?? 0;
          if (row.dispatchSequence > prevMax) {
            maxSequenceByShipmentItem.set(row.shipmentItemId, row.dispatchSequence);
          }
          if (row.entryType === "REVERSAL" && row.parentDispatchItemId) {
            const list = reversalsByParentId.get(row.parentDispatchItemId) ?? [];
            list.push(row);
            reversalsByParentId.set(row.parentDispatchItemId, list);
          }
        }

        const targetSiById = new Map(targetShipmentItems.map((si) => [si.id, si]));
        const reversalTime = new Date();
        const insertedReversalIds: string[] = [];

        for (const line of normalizedLines) {
          const parentDispatch = dispatchById.get(line.parentDispatchItemId);
          if (!parentDispatch || parentDispatch.shipmentId !== lockedShipment.id) {
            throw new DomainNotFoundError(
              "Parent dispatch item was not found in this shipment",
              "DISPATCH_ITEM_NOT_FOUND"
            );
          }
          if (parentDispatch.entryType !== "DISPATCH") {
            throw new DomainConflictError(
              "Only original DISPATCH records can be reversed",
              "INVALID_DISPATCH_REVERSAL_TARGET"
            );
          }

          const si = targetSiById.get(parentDispatch.shipmentItemId);
          if (!si || si.shipmentId !== lockedShipment.id) {
            throw new DomainNotFoundError(
              "Shipment item for parent dispatch was not found",
              "SHIPMENT_ITEM_NOT_FOUND"
            );
          }

          const lockedOrderItem = orderItemMap.get(parentDispatch.orderItemId);
          if (!lockedOrderItem || lockedOrderItem.productVariantId === null) {
            throw new InvalidInventoryInvariantError(
              "Order item lacks productVariantId for dispatch reversal",
              "INVALID_ALLOCATION_SNAPSHOT"
            );
          }
          const variantId = lockedOrderItem.productVariantId;

          const priorReversals = reversalsByParentId.get(parentDispatch.id) ?? [];
          const custody = await computePerDispatchCustodyInTx(
            tx,
            tenantCtx.workspaceId,
            parentDispatch,
            priorReversals
          );

          if (line.reverseQty > custody.maxReversible) {
            throw new DomainConflictError(
              `Cannot reverse ${line.reverseQty} units; maxReversible(${parentDispatch.id}) = ${custody.maxReversible}`,
              "HANDED_OVER_DISPATCH_NOT_REVERSIBLE"
            );
          }

          // Phase 3.5 §5.4: Prevent reversing dispatch units attributed to ACTIVE ReturnInspections
          const activeAllocatedQty = activeInspectionAllocByDispatchId.get(parentDispatch.id) ?? 0;
          const priorReversedQty = priorReversals.reduce((sum, r) => sum + r.dispatchQty, 0);
          const availableAttrQty = parentDispatch.dispatchQty - priorReversedQty - activeAllocatedQty;
          if (line.reverseQty > availableAttrQty) {
            throw new DomainConflictError(
              `Cannot reverse ${line.reverseQty} units on dispatch ${parentDispatch.id}: ${activeAllocatedQty} units are attributed to active return inspections`,
              "DISPATCH_COST_CAPACITY_CONSUMED"
            );
          }

          const remainingSiDispatched = si.dispatchedQty - line.reverseQty;
          if (remainingSiDispatched < si.handedOverQty || remainingSiDispatched < 0) {
            throw new DomainConflictError(
              "Cannot reverse quantities that have already been handed over to carrier",
              "HANDED_OVER_DISPATCH_NOT_REVERSIBLE"
            );
          }

          // Strict §7.3 snapshot validation & reverse allocationSeq math (fail closed on malformed JSON)
          const parsedParentAllocations = parseAndValidateDispatchAllocationsSnapshot(
            parentDispatch.reservationAllocationsJson,
            {
              workspaceId: tenantCtx.workspaceId,
              orderItemId: lockedOrderItem.id,
              productVariantId: variantId,
              expectedTotalQty: parentDispatch.dispatchQty,
            }
          );

          const alreadyReversedBySeq = new Map<number, number>();
          for (const rev of priorReversals) {
            const parsedRev = parseAndValidateReversalAllocationsSnapshot(
              rev.reservationAllocationsJson,
              {
                workspaceId: tenantCtx.workspaceId,
                parentDispatchItemId: parentDispatch.id,
                orderItemId: lockedOrderItem.id,
                productVariantId: variantId,
                expectedTotalQty: rev.dispatchQty,
              }
            );
            for (const entry of parsedRev) {
              alreadyReversedBySeq.set(
                entry.parentAllocationSeq,
                (alreadyReversedBySeq.get(entry.parentAllocationSeq) ?? 0) + entry.reversedQty
              );
            }
          }

          // Validate cumulative cap per allocation before computing new reversal slice
          for (const alloc of parsedParentAllocations) {
            const prevRev = alreadyReversedBySeq.get(alloc.allocationSeq) ?? 0;
            if (prevRev > alloc.attributedDispatchQty) {
              throw new DomainConflictError(
                "Prior reversal allocation sum exceeds original attributedDispatchQty",
                "INVALID_ALLOCATION_SNAPSHOT"
              );
            }
          }

          // Walk in descending parentAllocationSeq (§7.3)
          let remToReverse = line.reverseQty;
          const reversalAllocations: ReversalReservationAllocation[] = [];
          const descendingAllocations = [...parsedParentAllocations].sort(
            (a, b) => b.allocationSeq - a.allocationSeq
          );

          for (const alloc of descendingAllocations) {
            if (remToReverse === 0) break;
            const prevRev = alreadyReversedBySeq.get(alloc.allocationSeq) ?? 0;
            const availableForSeq = alloc.attributedDispatchQty - prevRev;
            if (availableForSeq <= 0) continue;

            const take = Math.min(remToReverse, availableForSeq);
            reversalAllocations.push({
              parentDispatchItemId: parentDispatch.id,
              parentAllocationSeq: alloc.allocationSeq,
              reservationId: alloc.reservationId,
              orderItemId: lockedOrderItem.id,
              productVariantId: variantId,
              workspaceId: tenantCtx.workspaceId,
              reversedQty: take,
              reversalSeq: reversalAllocations.length,
            });
            remToReverse -= take;
          }

          if (remToReverse !== 0) {
            throw new DomainConflictError(
              "Remaining unreversed reservation allocations are insufficient for requested reversal quantity",
              "INVALID_ALLOCATION_SNAPSHOT"
            );
          }

          const lockedBalance = balanceMap.get(variantId);
          if (!lockedBalance) {
            throw new DomainNotFoundError(
              "Inventory balance lock missing for variant",
              "INVENTORY_BALANCE_LOCK_MISSING"
            );
          }

          const reversalDispatchItemId = `sdi_${randomUUID().replaceAll("-", "")}`;
          const reverseRes = await reverseConsumedOrderItemReservationsInTx(
            tx,
            tenantCtx,
            lockedBalance,
            lockedOrderItem,
            {
              warehouseId: warehouse.id,
              reversalDispatchItemId,
              allocations: reversalAllocations.map((a) => ({
                reservationId: a.reservationId,
                reversedQty: a.reversedQty,
              })),
              idempotencyKey: `sdi_rev:${line.idempotencyKey}`,
              sourceEventId: dto.reversalEventId,
              notes: normalizedReason,
              enforceInTxIdempotency: false,
            }
          );
          balanceMap.set(variantId, reverseRes.balance);

          const nextSeq = (maxSequenceByShipmentItem.get(si.id) ?? 0) + 1;
          maxSequenceByShipmentItem.set(si.id, nextSeq);

          const reversalRecord = await tx.shipmentDispatchItem.create({
            data: {
              id: reversalDispatchItemId,
              workspaceId: tenantCtx.workspaceId,
              shipmentId: lockedShipment.id,
              shipmentItemId: si.id,
              orderItemId: lockedOrderItem.id,
              entryType: "REVERSAL",
              parentDispatchItemId: parentDispatch.id,
              dispatchEventId: dto.reversalEventId,
              dispatchSequence: nextSeq,
              dispatchQty: line.reverseQty,
              dispatchUnitCostSnapshot: parentDispatch.dispatchUnitCostSnapshot,
              currency: "INR",
              reservationAllocationsJson:
                reversalAllocations as unknown as Prisma.InputJsonValue,
              idempotencyKey: line.idempotencyKey,
              dispatchedAt: reversalTime,
            },
          });
          insertedReversalIds.push(reversalRecord.id);

          // Update ShipmentItem.dispatchedQty only; preserve packedQty (F.9).
          await tx.shipmentItem.update({
            where: {
              workspaceId_id: {
                workspaceId: tenantCtx.workspaceId,
                id: si.id,
              },
            },
            data: {
              dispatchedQty: remainingSiDispatched,
            },
          });
          si.dispatchedQty = remainingSiDispatched;
        }

        // F.8 & F.9: Invalidate readiness if SUM(dispatchedQty) returns to 0; always retain dispatchedAt; recompute §7.6 internalStatus.
        const postSumDispatched = targetShipmentItems.reduce(
          (sum, si) => sum + si.dispatchedQty,
          0
        );
        await applyShipmentStateAndStatusInTx(
          tx,
          tenantCtx.workspaceId,
          lockedShipment,
          targetShipmentItems,
          { invalidateReadiness: postSumDispatched === 0 }
        );

        await recordServiceAuditEvent(tx, {
          context: tenantCtx,
          action: ORDER_SHIPMENT_AUDIT_ACTIONS.DISPATCH_REVERSED,
          resource: "Shipment",
          resourceId: lockedShipment.id,
          idempotencyKey: reversalAuditKey,
          metadata: {
            shipmentId: lockedShipment.id,
            reversalEventId: dto.reversalEventId,
            reason: normalizedReason,
            items: normalizedLines.map((l) => ({
              parentDispatchItemId: l.parentDispatchItemId,
              reverseQty: l.reverseQty,
              idempotencyKey: l.idempotencyKey,
            })),
          },
        });

        return {
          idempotent: false as const,
          reversalIds: insertedReversalIds,
        };
      })
    );

    const [latestShipment, reversalItems] = await Promise.all([
      fetchShipmentFullOutsideTx(tenantCtx.workspaceId, dto.shipmentId),
      prisma.shipmentDispatchItem.findMany({
        where: {
          workspaceId: tenantCtx.workspaceId,
          id: { in: reversalTxOutcome.reversalIds },
        },
        orderBy: [{ shipmentItemId: "asc" }, { dispatchSequence: "asc" }],
      }),
    ]);

    return {
      idempotent: reversalTxOutcome.idempotent,
      shipment: latestShipment!,
      reversalItems,
    };
  } catch (err) {
    if (
      matchesDeclaredUniqueTarget(err, SHIPMENT_DISPATCH_ITEM_UNIQUE_TARGET) ||
      matchesDeclaredUniqueTarget(err, AUDIT_LOG_UNIQUE_TARGET) ||
      matchesDeclaredUniqueTarget(err, INVENTORY_MOVEMENT_UNIQUE_TARGET)
    ) {
      try {
        const recovered = await recoverOrConflictReversalOutsideTx(
          tenantCtx.workspaceId,
          dto.shipmentId,
          dto.reversalEventId,
          normalizedReason,
          normalizedLines,
          reversalAuditKey
        );
        if (recovered) {
          return recovered;
        }
      } catch (recoveryErr) {
        translateServiceError(recoveryErr);
      }
    }

    translateServiceError(err);
  }
}

export const PICKLIST_ELIGIBLE_SHIPMENT_STATUSES: readonly ShipmentInternalStatus[] = [
  "PENDING",
  "PARTIALLY_PACKED",
  "PACKED",
  "READY_TO_DISPATCH",
];

export interface PicklistSkuLineSummary {
  skuKey: string;
  internalSku: string | null;
  externalSku: string;
  title: string | null;
  allocatedQty: number;
  packedQty: number;
  remainingToPackQty: number;
  shipmentCount: number;
}

export interface PicklistShipmentEntry {
  shipmentId: string;
  orderId: string;
  externalOrderId: string;
  channel: string;
  internalStatus: ShipmentInternalStatus;
  isReady: boolean;
  allocatedQty: number;
  packedQty: number;
  createdAt: Date;
}

export interface WorkspacePicklistBatch {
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
  shipments: PicklistShipmentEntry[];
  skuLines: PicklistSkuLineSummary[];
}

export function buildPicklistBatchesFromShipments(
  workspaceId: string,
  shipments: Array<{
    id: string;
    orderId: string;
    warehouseId: string;
    internalStatus: ShipmentInternalStatus;
    readinessVersion: number;
    readyVersion: number | null;
    readyAt: Date | null;
    createdAt: Date;
    warehouse: { id: string; code: string; name: string };
    order: { id: string; externalOrderId: string; channel: string };
    items: Array<{
      allocatedQty: number;
      packedQty: number;
      orderItem: {
        externalSku: string;
        title: string | null;
        productVariant: { internalSku: string; title: string | null } | null;
      };
    }>;
  }>
): WorkspacePicklistBatch[] {
  const groups = new Map<
    string,
    {
      warehouseId: string;
      warehouseCode: string;
      warehouseName: string;
      internalStatus: ShipmentInternalStatus;
      shipments: PicklistShipmentEntry[];
      skuMap: Map<
        string,
        {
          skuKey: string;
          internalSku: string | null;
          externalSku: string;
          title: string | null;
          allocatedQty: number;
          packedQty: number;
          remainingToPackQty: number;
          shipmentIds: Set<string>;
        }
      >;
    }
  >();

  for (const s of shipments) {
    if (!PICKLIST_ELIGIBLE_SHIPMENT_STATUSES.includes(s.internalStatus)) {
      continue;
    }
    const batchId = `${s.warehouseId}__${s.internalStatus}`;
    let group = groups.get(batchId);
    if (!group) {
      group = {
        warehouseId: s.warehouse.id,
        warehouseCode: s.warehouse.code,
        warehouseName: s.warehouse.name,
        internalStatus: s.internalStatus,
        shipments: [],
        skuMap: new Map(),
      };
      groups.set(batchId, group);
    }

    let shipAllocated = 0;
    let shipPacked = 0;
    for (const item of s.items) {
      shipAllocated += item.allocatedQty;
      shipPacked += item.packedQty;
      const internalSku = item.orderItem.productVariant?.internalSku ?? null;
      const skuKey = internalSku ?? item.orderItem.externalSku;
      const existingSku = group.skuMap.get(skuKey);
      const rem = Math.max(0, item.allocatedQty - item.packedQty);
      if (existingSku) {
        existingSku.allocatedQty += item.allocatedQty;
        existingSku.packedQty += item.packedQty;
        existingSku.remainingToPackQty += rem;
        existingSku.shipmentIds.add(s.id);
      } else {
        group.skuMap.set(skuKey, {
          skuKey,
          internalSku,
          externalSku: item.orderItem.externalSku,
          title:
            item.orderItem.productVariant?.title ??
            item.orderItem.title ??
            null,
          allocatedQty: item.allocatedQty,
          packedQty: item.packedQty,
          remainingToPackQty: rem,
          shipmentIds: new Set([s.id]),
        });
      }
    }

    group.shipments.push({
      shipmentId: s.id,
      orderId: s.order.id,
      externalOrderId: s.order.externalOrderId,
      channel: s.order.channel,
      internalStatus: s.internalStatus,
      isReady: isShipmentReady(s),
      allocatedQty: shipAllocated,
      packedQty: shipPacked,
      createdAt: s.createdAt,
    });
  }

  const batches: WorkspacePicklistBatch[] = [];
  for (const [pickBatchId, g] of groups.entries()) {
    const skuLines: PicklistSkuLineSummary[] = Array.from(g.skuMap.values())
      .map((entry) => ({
        skuKey: entry.skuKey,
        internalSku: entry.internalSku,
        externalSku: entry.externalSku,
        title: entry.title,
        allocatedQty: entry.allocatedQty,
        packedQty: entry.packedQty,
        remainingToPackQty: entry.remainingToPackQty,
        shipmentCount: entry.shipmentIds.size,
      }))
      .sort((a, b) => a.skuKey.localeCompare(b.skuKey));

    const totalAllocatedQty = g.shipments.reduce((acc, s) => acc + s.allocatedQty, 0);
    const totalPackedQty = g.shipments.reduce((acc, s) => acc + s.packedQty, 0);
    batches.push({
      pickBatchId,
      workspaceId,
      warehouseId: g.warehouseId,
      warehouseCode: g.warehouseCode,
      warehouseName: g.warehouseName,
      internalStatus: g.internalStatus,
      shipmentCount: g.shipments.length,
      totalAllocatedQty,
      totalPackedQty,
      totalRemainingToPackQty: Math.max(0, totalAllocatedQty - totalPackedQty),
      shipments: g.shipments,
      skuLines,
    });
  }

  return batches.sort((a, b) => a.pickBatchId.localeCompare(b.pickBatchId));
}

/**
 * Groups workspace `Shipment` records (`PENDING`..`READY_TO_DISPATCH`) into picklist batches
 * by `(warehouseId, internalStatus)` without introducing a separate `Picklist` table.
 */
export async function listWorkspacePicklistBatches(
  ctx: TenantContext,
  options: { warehouseId?: string; limit?: number } = {}
): Promise<WorkspacePicklistBatch[]> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const take = Math.min(Math.max(options.limit ?? 200, 1), 500);
  const warehouseId =
    options.warehouseId !== undefined
      ? requireNonEmptyId(options.warehouseId, "warehouseId")
      : undefined;

  const shipments = await prisma.shipment.findMany({
    where: {
      workspaceId: tenantCtx.workspaceId,
      ...(warehouseId ? { warehouseId } : {}),
      internalStatus: { in: [...PICKLIST_ELIGIBLE_SHIPMENT_STATUSES] },
    },
    include: {
      warehouse: {
        select: { id: true, code: true, name: true },
      },
      order: {
        select: { id: true, externalOrderId: true, channel: true },
      },
      items: {
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        include: {
          orderItem: {
            select: {
              externalSku: true,
              title: true,
              productVariant: {
                select: { internalSku: true, title: true },
              },
            },
          },
        },
      },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take,
  });

  return buildPicklistBatchesFromShipments(tenantCtx.workspaceId, shipments);
}

export async function getWorkspacePicklistBatchById(
  ctx: TenantContext,
  pickBatchId: string
): Promise<WorkspacePicklistBatch> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const normalizedId = requireNonEmptyId(pickBatchId, "pickBatchId");
  const batches = await listWorkspacePicklistBatches(tenantCtx, { limit: 500 });
  const found = batches.find((b) => b.pickBatchId === normalizedId);
  if (!found) {
    throw new DomainNotFoundError(
      "Picklist batch was not found in this workspace",
      "PICKLIST_BATCH_NOT_FOUND"
    );
  }
  return found;
}

export { computeShipmentInternalStatus, isShipmentReady };
