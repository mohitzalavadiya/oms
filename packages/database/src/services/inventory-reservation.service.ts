import {
  Prisma,
  type InventoryBalance,
  type InventoryMovement,
  type InventoryReservation,
  type InventoryShortage,
  type ShortageStatus,
} from "@prisma/client";
import {
  CATALOG_INVENTORY_AUDIT_ACTIONS,
  cancelShortageSchema,
  consumeOrderItemReservationSchema,
  releaseOrderItemReservationSchema,
  reserveOrderItemInputSchema,
  reserveOrderItemsBatchSchema,
  resolveShortagesSchema,
  type CancelShortageInput,
  type ConsumeOrderItemReservationInput,
  type ReleaseOrderItemReservationInput,
  type ReserveOrderItemInput,
  type ReserveOrderItemsBatchInput,
  type ResolveShortagesInput,
} from "@oms/shared";
import { prisma } from "../client";
import {
  IdempotencyConflictError,
  createInventoryMovementIdempotencyResolver,
  createInventoryReservationIdempotencyResolver,
  matchesDeclaredUniqueTarget,
  withIdempotency,
} from "../transactions/idempotency";
import { withSerializableRetry } from "../transactions/retry";
import type { TenantContext } from "../transactions/tenant-context";
import {
  DomainConflictError,
  DomainNotFoundError,
  DomainValidationError,
  InsufficientInventoryError,
  InvalidInventoryInvariantError,
  recordServiceAuditEvent,
  requireNonEmptyId,
  requireServiceTenantContext,
  resolveWorkspaceWarehouseInTx,
  translateServiceError,
  validateServiceDto,
} from "./errors";
import {
  applyLockedBucketMovementInTx,
  buildDualMovementIdempotencyHelper,
  computeInternalReservableQty,
  ensureAndLockInventoryBalanceInTx,
  ensureAndLockInventoryBalancesInTx,
  findEquivalentMovementInActiveTx,
  toInventoryBalanceSummary,
} from "./inventory-ledger.service";

export interface LockedOrderItemRow {
  id: string;
  workspaceId: string;
  orderId: string;
  productVariantId: string | null;
  quantity: number;
  cancelledQty: number;
}

interface LockedShipmentItemAllocationRow {
  id: string;
  workspaceId: string;
  shipmentId: string;
  orderItemId: string;
  allocatedQty: number;
  packedQty: number;
  dispatchedQty: number;
  cancelledQty: number;
}

export interface OrderItemReservationLineResult {
  idempotent: boolean;
  orderItemId: string;
  productVariantId: string;
  requestedQty: number;
  reservedQty: number;
  shortageQty: number;
  reservation: InventoryReservation | null;
  shortage: InventoryShortage | null;
  movement: InventoryMovement | null;
}

export interface FifoAllocationDetail {
  reservationId: string;
  allocatedQty: number;
  remainingAfterQty: number;
}

export interface ReleaseOrderItemReservationsInTxParams {
  warehouseId: string;
  qty: number;
  idempotencyKey: string;
  sourceEventId?: string;
  notes?: string | null;
  enforceInTxIdempotency?: boolean;
}

export interface ConsumeOrderItemReservationsInTxParams {
  warehouseId: string;
  qty: number;
  idempotencyKey: string;
  sourceEntityType?: string;
  sourceEntityId?: string;
  sourceEventId?: string;
  notes?: string | null;
  enforceInTxIdempotency?: boolean;
}

export interface CancelInventoryShortageInTxOptions {
  reason?: string | null;
}

export interface LockedOrderRow {
  id: string;
  workspaceId: string;
  marketplaceAccountId: string;
  orderStatus: string;
  paymentMethod: string;
  codCollectionStatus: string;
  totalAmount: Prisma.Decimal;
  codCollectedAmount: Prisma.Decimal;
}

export interface ReversalAllocationConsumeInput {
  reservationId: string;
  reversedQty: number;
}

export interface ReverseConsumedOrderItemReservationsInTxParams {
  warehouseId: string;
  reversalDispatchItemId: string;
  allocations: readonly ReversalAllocationConsumeInput[];
  idempotencyKey: string;
  sourceEventId?: string;
  notes?: string | null;
  enforceInTxIdempotency?: boolean;
}

interface ValidatedReserveItemSpec {
  orderItemId: string;
  productVariantId: string;
  requestedQty: number;
  idempotencyKey: string;
  shortageIdempotencyKey: string;
  sourceEventId: string;
}

const INVENTORY_RESERVATION_UNIQUE_TARGET = {
  prismaModelName: "InventoryReservation",
  qualifiedConstraintTargets: [
    "InventoryReservation_idempotencyKey_key",
    "InventoryReservation_workspaceId_idempotencyKey_key",
  ],
  modelScopedFieldTargets: [
    ["idempotencyKey"],
    ["workspaceId", "idempotencyKey"],
  ],
} as const;

const INVENTORY_SHORTAGE_UNIQUE_TARGET = {
  prismaModelName: "InventoryShortage",
  qualifiedConstraintTargets: [
    "InventoryShortage_orderItemId_key",
    "InventoryShortage_idempotencyKey_key",
  ],
  modelScopedFieldTargets: [
    ["orderItemId"],
    ["idempotencyKey"],
  ],
} as const;

const INVENTORY_ZERO_AUDIT_UNIQUE_TARGET = {
  prismaModelName: "AuditLog",
  qualifiedConstraintTargets: ["AuditLog_idempotencyKey_key"],
  modelScopedFieldTargets: [["idempotencyKey"]],
} as const;

function buildZeroStockReservationAuditIdempotencyKey(idempotencyKey: string): string {
  return `inv_zero_res:${idempotencyKey}`;
}

function assertReservationTransactionClient(tx: unknown): Prisma.TransactionClient {
  if (typeof tx !== "object" || tx === null) {
    throw new DomainValidationError(
      "A valid database transaction client is required",
      "INVALID_TRANSACTION_CLIENT"
    );
  }
  const candidate = tx as Record<string, unknown>;
  if (
    typeof candidate.$queryRaw !== "function" ||
    typeof candidate.inventoryReservation !== "object" ||
    candidate.inventoryReservation === null ||
    typeof candidate.inventoryShortage !== "object" ||
    candidate.inventoryShortage === null ||
    typeof candidate.inventoryBalance !== "object" ||
    candidate.inventoryBalance === null ||
    typeof candidate.inventoryMovement !== "object" ||
    candidate.inventoryMovement === null
  ) {
    throw new DomainValidationError(
      "A valid database transaction client is required",
      "INVALID_TRANSACTION_CLIENT"
    );
  }
  return tx as Prisma.TransactionClient;
}

export async function lockOrderItemsInAscendingOrderInTx(
  tx: Prisma.TransactionClient,
  tenantCtx: TenantContext,
  orderItemIds: readonly string[]
): Promise<Map<string, LockedOrderItemRow>> {
  const verifiedCtx = requireServiceTenantContext(tenantCtx);
  assertReservationTransactionClient(tx);
  return lockOrderItemsInAscendingOrder(tx, verifiedCtx.workspaceId, orderItemIds);
}

/**
 * Internal tx-aware helper acquiring `FOR UPDATE` locks on `Order` rows strictly ordered
 * by `id ASC` in the global §7.0 lock hierarchy (`InventoryBalance -> Order -> InventoryShortage -> OrderItem`).
 */
export async function lockOrdersInAscendingOrderInTx(
  tx: Prisma.TransactionClient,
  tenantCtx: TenantContext,
  orderIds: readonly string[]
): Promise<Map<string, LockedOrderRow>> {
  const verifiedCtx = requireServiceTenantContext(tenantCtx);
  assertReservationTransactionClient(tx);
  const sortedIds = [...new Set(orderIds)]
    .filter((id) => typeof id === "string" && id.length > 0)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if (sortedIds.length === 0) {
    return new Map();
  }

  const rows = await tx.$queryRaw<LockedOrderRow[]>`
    SELECT
      "id",
      "workspaceId",
      "marketplaceAccountId",
      "orderStatus",
      "paymentMethod",
      "codCollectionStatus",
      "totalAmount",
      "codCollectedAmount"
    FROM "Order"
    WHERE "workspaceId" = ${verifiedCtx.workspaceId}
      AND "id" = ANY(${sortedIds}::text[])
    ORDER BY "id" ASC
    FOR UPDATE
  `;

  if (rows.length !== sortedIds.length) {
    throw new DomainNotFoundError(
      "Order was not found in this workspace",
      "ORDER_NOT_FOUND"
    );
  }

  return new Map(rows.map((r) => [r.id, r]));
}

/**
 * Internal tx-aware helper acquiring `FOR UPDATE` locks on `InventoryReservation` rows
 * in global §7.0 ascending order (`createdAt ASC, id ASC`) prior to `Shipment` / `ShipmentItem` locks.
 */
export async function lockOrderItemReservationsInTx(
  tx: Prisma.TransactionClient,
  tenantCtx: TenantContext,
  orderItemIds: readonly string[]
): Promise<InventoryReservation[]> {
  const verifiedCtx = requireServiceTenantContext(tenantCtx);
  assertReservationTransactionClient(tx);
  const distinctIds = [...new Set(orderItemIds)]
    .filter((id) => typeof id === "string" && id.length > 0)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if (distinctIds.length === 0) {
    return [];
  }

  return tx.$queryRaw<InventoryReservation[]>`
    SELECT
      "id",
      "workspaceId",
      "orderItemId",
      "inventoryBalanceId",
      "warehouseId",
      "productVariantId",
      "reservedQty",
      "releasedQty",
      "consumedQty",
      "idempotencyKey",
      "createdAt",
      "updatedAt"
    FROM "InventoryReservation"
    WHERE "workspaceId" = ${verifiedCtx.workspaceId}
      AND "orderItemId" = ANY(${distinctIds}::text[])
    ORDER BY "createdAt" ASC, "id" ASC
    FOR UPDATE
  `;
}

export async function lockOrderItemShortagesInTx(
  tx: Prisma.TransactionClient,
  tenantCtx: TenantContext,
  orderItemIds: readonly string[]
): Promise<InventoryShortage[]> {
  const verifiedCtx = requireServiceTenantContext(tenantCtx);
  assertReservationTransactionClient(tx);
  const distinctIds = [...new Set(orderItemIds)].filter((id) => typeof id === "string" && id.length > 0);
  if (distinctIds.length === 0) {
    return [];
  }

  return tx.$queryRaw<InventoryShortage[]>`
    SELECT
      "id", "workspaceId", "orderId", "orderItemId", "warehouseId",
      "productVariantId", "shortageQty", "resolvedQty", "status",
      "idempotencyKey", "detectedAt", "resolvedAt", "createdAt", "updatedAt"
    FROM "InventoryShortage"
    WHERE "workspaceId" = ${verifiedCtx.workspaceId}
      AND "orderItemId" = ANY(${distinctIds}::text[])
    ORDER BY "detectedAt" ASC, "id" ASC
    FOR UPDATE
  `;
}

async function lockOrderItemsInAscendingOrder(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  orderItemIds: readonly string[]
): Promise<Map<string, LockedOrderItemRow>> {
  const sortedIds = [...new Set(orderItemIds)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if (sortedIds.length === 0) {
    return new Map();
  }

  const rows = await tx.$queryRaw<LockedOrderItemRow[]>`
    SELECT
      "id",
      "workspaceId",
      "orderId",
      "productVariantId",
      "quantity",
      "cancelledQty"
    FROM "OrderItem"
    WHERE "workspaceId" = ${workspaceId}
      AND "id" = ANY(${sortedIds}::text[])
    ORDER BY "id" ASC
    FOR UPDATE
  `;

  if (rows.length !== sortedIds.length) {
    throw new DomainNotFoundError(
      "Order item was not found in this workspace",
      "ORDER_ITEM_NOT_FOUND"
    );
  }

  return new Map(rows.map((r) => [r.id, r]));
}

function asMetadataRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    return null;
  }
  return value as Record<string, unknown>;
}

async function resolveReservationReplayProofOutsideTx(resRow: InventoryReservation): Promise<{
  auditMeta: Record<string, unknown> | null;
  shortage: InventoryShortage | null;
  movement: InventoryMovement | null;
}> {
  const [auditRow, shortage, movement] = await Promise.all([
    prisma.auditLog.findFirst({
      where: {
        workspaceId: resRow.workspaceId,
        resource: "InventoryReservation",
        resourceId: resRow.id,
        action: CATALOG_INVENTORY_AUDIT_ACTIONS.INVENTORY_RESERVATION_CREATED,
      },
      orderBy: { createdAt: "desc" },
      select: { metadata: true },
    }),
    prisma.inventoryShortage.findUnique({
      where: { orderItemId: resRow.orderItemId },
    }),
    prisma.inventoryMovement.findUnique({
      where: { idempotencyKey: `mov:${resRow.idempotencyKey}` },
    }),
  ]);

  return {
    auditMeta: asMetadataRecord(auditRow?.metadata),
    shortage,
    movement,
  };
}

function isExistingReservationProofEquivalent(
  resRow: InventoryReservation,
  movement: InventoryMovement | null,
  shortage: InventoryShortage | null,
  shortageByKey: InventoryShortage | null,
  auditMeta: Record<string, unknown> | null,
  req: {
    workspaceId: string;
    orderItemId: string;
    warehouseId: string;
    productVariantId: string;
    requestedQty: number;
    idempotencyKey: string;
    shortageIdempotencyKey: string;
    sourceEventId: string;
  }
): { matches: boolean; recordedShortage: InventoryShortage | null } {
  if (
    resRow.workspaceId !== req.workspaceId ||
    resRow.orderItemId !== req.orderItemId ||
    resRow.warehouseId !== req.warehouseId ||
    resRow.productVariantId !== req.productVariantId ||
    resRow.idempotencyKey !== req.idempotencyKey
  ) {
    return { matches: false, recordedShortage: null };
  }

  if (
    !movement ||
    movement.workspaceId !== req.workspaceId ||
    movement.warehouseId !== req.warehouseId ||
    movement.productVariantId !== req.productVariantId ||
    movement.stockBucket !== "RESERVED" ||
    movement.qtyDelta !== resRow.reservedQty ||
    movement.sourceEventType !== "ORDER_RESERVE" ||
    movement.sourceEntityType !== "InventoryReservation" ||
    movement.sourceEntityId !== resRow.id ||
    movement.sourceEventId !== req.sourceEventId
  ) {
    return { matches: false, recordedShortage: null };
  }

  if (!auditMeta) {
    return { matches: false, recordedShortage: null };
  }

  const recordedRequestedQty = auditMeta.requestedQty;
  const recordedShortageQty = auditMeta.shortageQty;
  const recordedResKey = auditMeta.reservationIdempotencyKey;
  const recordedShortageKey = auditMeta.shortageIdempotencyKey;
  const recordedSourceEventId = auditMeta.sourceEventId;

  if (
    recordedRequestedQty !== req.requestedQty ||
    recordedResKey !== req.idempotencyKey ||
    recordedShortageKey !== req.shortageIdempotencyKey ||
    recordedSourceEventId !== req.sourceEventId ||
    typeof recordedShortageQty !== "number"
  ) {
    return { matches: false, recordedShortage: null };
  }

  if (recordedShortageQty > 0) {
    if (
      !shortage ||
      shortage.workspaceId !== req.workspaceId ||
      shortage.orderItemId !== req.orderItemId ||
      shortage.warehouseId !== req.warehouseId ||
      shortage.productVariantId !== req.productVariantId ||
      shortage.idempotencyKey !== req.shortageIdempotencyKey ||
      shortage.shortageQty !== recordedShortageQty ||
      resRow.reservedQty + shortage.shortageQty !== req.requestedQty ||
      (shortageByKey !== null && shortageByKey.id !== shortage.id)
    ) {
      return { matches: false, recordedShortage: null };
    }
    return { matches: true, recordedShortage: shortage };
  }

  if (
    resRow.reservedQty !== req.requestedQty ||
    (shortageByKey !== null && shortageByKey.orderItemId !== req.orderItemId)
  ) {
    return { matches: false, recordedShortage: null };
  }
  return { matches: true, recordedShortage: null };
}

async function reserveSingleItemInsideTx(
  tx: Prisma.TransactionClient,
  tenantCtx: TenantContext,
  warehouseId: string,
  lockedOrderItem: LockedOrderItemRow,
  balanceMap: Map<string, InventoryBalance>,
  spec: ValidatedReserveItemSpec
): Promise<OrderItemReservationLineResult> {
  if (!lockedOrderItem.productVariantId) {
    throw new DomainConflictError(
      "Cannot reserve inventory for an unmapped order item",
      "UNMAPPED_ORDER_ITEM"
    );
  }
  if (lockedOrderItem.productVariantId !== spec.productVariantId) {
    throw new DomainConflictError(
      "Order item product variant mismatch",
      "ORDER_ITEM_VARIANT_MISMATCH"
    );
  }

  const lockedBalance = balanceMap.get(spec.productVariantId);
  if (!lockedBalance) {
    throw new DomainNotFoundError(
      "Locked inventory balance not found for variant",
      "INVENTORY_BALANCE_LOCK_MISSING"
    );
  }

  const existingResByKey = await tx.inventoryReservation.findUnique({
    where: { idempotencyKey: spec.idempotencyKey },
  });
  const existingShortageByOrderItem = await tx.inventoryShortage.findUnique({
    where: { orderItemId: lockedOrderItem.id },
  });
  const existingShortageByKey =
    existingShortageByOrderItem &&
    existingShortageByOrderItem.idempotencyKey === spec.shortageIdempotencyKey
      ? existingShortageByOrderItem
      : await tx.inventoryShortage.findUnique({
          where: { idempotencyKey: spec.shortageIdempotencyKey },
        });

  if (existingResByKey) {
    const [existingMovement, resAudit] = await Promise.all([
      tx.inventoryMovement.findUnique({
        where: { idempotencyKey: `mov:${spec.idempotencyKey}` },
      }),
      tx.auditLog.findFirst({
        where: {
          workspaceId: tenantCtx.workspaceId,
          resource: "InventoryReservation",
          resourceId: existingResByKey.id,
          action: CATALOG_INVENTORY_AUDIT_ACTIONS.INVENTORY_RESERVATION_CREATED,
        },
        orderBy: { createdAt: "desc" },
        select: { metadata: true },
      }),
    ]);

    const auditMeta = asMetadataRecord(resAudit?.metadata);
    const { matches, recordedShortage } = isExistingReservationProofEquivalent(
      existingResByKey,
      existingMovement,
      existingShortageByOrderItem,
      existingShortageByKey,
      auditMeta,
      {
        workspaceId: tenantCtx.workspaceId,
        orderItemId: lockedOrderItem.id,
        warehouseId,
        productVariantId: spec.productVariantId,
        requestedQty: spec.requestedQty,
        idempotencyKey: spec.idempotencyKey,
        shortageIdempotencyKey: spec.shortageIdempotencyKey,
        sourceEventId: spec.sourceEventId,
      }
    );

    if (!matches) {
      throw new IdempotencyConflictError(
        "INVENTORY_RESERVATION",
        "Existing reservation or shortage conflicts with requested reservation identity or payload"
      );
    }

    return {
      idempotent: true,
      orderItemId: lockedOrderItem.id,
      productVariantId: spec.productVariantId,
      requestedQty: spec.requestedQty,
      reservedQty: existingResByKey.reservedQty,
      shortageQty: recordedShortage?.shortageQty ?? 0,
      reservation: existingResByKey,
      shortage: recordedShortage,
      movement: existingMovement,
    };
  }

  const existingAuditLookup = await evaluateZeroStockAuditReplayOrConflict({
    auditDelegate: tx.auditLog,
    shortageByOrderItem: existingShortageByOrderItem,
    shortageByKey: existingShortageByKey,
    findShortageById: (id) =>
      tx.inventoryShortage.findUnique({
        where: { id },
      }),
    req: {
      workspaceId: tenantCtx.workspaceId,
      orderItemId: lockedOrderItem.id,
      warehouseId,
      productVariantId: spec.productVariantId,
      requestedQty: spec.requestedQty,
      idempotencyKey: spec.idempotencyKey,
      shortageIdempotencyKey: spec.shortageIdempotencyKey,
      sourceEventId: spec.sourceEventId,
    },
  });

  if (existingAuditLookup.kind === "IDEMPOTENCY_CONFLICT") {
    throw new IdempotencyConflictError("INVENTORY_RESERVATION", existingAuditLookup.reason);
  }
  if (existingAuditLookup.kind === "REPLAY") {
    return existingAuditLookup.lineResult;
  }

  // Non-replay request: enforce OrderItem lifecycle commitment bounds under held FOR UPDATE locks.
  const maxOrderableQty = lockedOrderItem.quantity - lockedOrderItem.cancelledQty;
  if (spec.requestedQty > maxOrderableQty) {
    throw new DomainValidationError(
      `Requested reservation (${spec.requestedQty}) exceeds active order item quantity (${maxOrderableQty})`,
      "EXCEEDS_ORDER_ITEM_QUANTITY"
    );
  }

  const existingReservations = await tx.inventoryReservation.findMany({
    where: {
      workspaceId: tenantCtx.workspaceId,
      orderItemId: lockedOrderItem.id,
    },
    select: {
      reservedQty: true,
      releasedQty: true,
    },
  });

  // Frozen commitment equation:
  // - Each reservation counts (reservedQty - releasedQty) = remainingReserved + consumedQty,
  //   preserving consumed commitments while allowing re-reservation of released qty if uncancelled.
  // - Active shortage counts only remaining unresolved shortfall (shortageQty - resolvedQty) for
  //   OPEN/PARTIALLY_RESOLVED shortages so resolved shortages (whose units sit in InventoryReservation)
  //   are never double-counted and RESOLVED/CANCELLED shortages contribute 0 outstanding commitment.
  const committedFromReservations = existingReservations.reduce(
    (sum, r) => sum + (r.reservedQty - r.releasedQty),
    0
  );
  const outstandingShortageCommitment =
    existingShortageByOrderItem &&
    (existingShortageByOrderItem.status === "OPEN" ||
      existingShortageByOrderItem.status === "PARTIALLY_RESOLVED")
      ? Math.max(
          0,
          existingShortageByOrderItem.shortageQty - existingShortageByOrderItem.resolvedQty
        )
      : 0;
  const totalExistingCommitment = committedFromReservations + outstandingShortageCommitment;
  const remainingOrderableCommitment = maxOrderableQty - totalExistingCommitment;

  if (spec.requestedQty > remainingOrderableCommitment) {
    throw new DomainConflictError(
      `Requested reservation (${spec.requestedQty}) exceeds remaining order item commitment capacity (${Math.max(0, remainingOrderableCommitment)})`,
      "EXCEEDS_ORDER_ITEM_QUANTITY"
    );
  }

  // Frozen §5.1 & §6 formula: internalReservableQty excludes safetyStockQty.
  const internalReservableQty = computeInternalReservableQty(lockedBalance);
  const toReserve = Math.min(spec.requestedQty, internalReservableQty);
  const shortageDelta = spec.requestedQty - toReserve;

  if (shortageDelta > 0 && existingShortageByOrderItem !== null) {
    throw new DomainConflictError(
      "An inventory shortage record already exists for this order item",
      "ORDER_ITEM_SHORTAGE_ALREADY_EXISTS"
    );
  }

  let reservation: InventoryReservation | null = null;
  let movement: InventoryMovement | null = null;
  let shortage: InventoryShortage | null = null;

  if (toReserve > 0) {
    reservation = await tx.inventoryReservation.create({
      data: {
        workspaceId: tenantCtx.workspaceId,
        orderItemId: lockedOrderItem.id,
        inventoryBalanceId: lockedBalance.id,
        warehouseId,
        productVariantId: spec.productVariantId,
        reservedQty: toReserve,
        releasedQty: 0,
        consumedQty: 0,
        idempotencyKey: spec.idempotencyKey,
      },
    });

    const moveRes = await applyLockedBucketMovementInTx(tx, tenantCtx, lockedBalance, {
      warehouseId,
      productVariantId: spec.productVariantId,
      stockBucket: "RESERVED",
      qtyDelta: toReserve,
      sourceEventType: "ORDER_RESERVE",
      sourceEntityType: "InventoryReservation",
      sourceEntityId: reservation.id,
      sourceEventId: spec.sourceEventId,
      idempotencyKey: `mov:${spec.idempotencyKey}`,
    });

    movement = moveRes.movement;
    balanceMap.set(spec.productVariantId, moveRes.balance);

    await recordServiceAuditEvent(tx, {
      context: tenantCtx,
      action: CATALOG_INVENTORY_AUDIT_ACTIONS.INVENTORY_RESERVATION_CREATED,
      resource: "InventoryReservation",
      resourceId: reservation.id,
      metadata: {
        orderItemId: lockedOrderItem.id,
        warehouseId,
        productVariantId: spec.productVariantId,
        requestedQty: spec.requestedQty,
        reservedQty: toReserve,
        shortageQty: shortageDelta,
        reservationIdempotencyKey: spec.idempotencyKey,
        shortageIdempotencyKey: spec.shortageIdempotencyKey,
        sourceEventId: spec.sourceEventId,
      },
    });
  }

  if (shortageDelta > 0) {
    shortage = await tx.inventoryShortage.create({
      data: {
        workspaceId: tenantCtx.workspaceId,
        orderId: lockedOrderItem.orderId,
        orderItemId: lockedOrderItem.id,
        warehouseId,
        productVariantId: spec.productVariantId,
        shortageQty: shortageDelta,
        resolvedQty: 0,
        status: "OPEN",
        idempotencyKey: spec.shortageIdempotencyKey,
      },
    });

    await recordServiceAuditEvent(tx, {
      context: tenantCtx,
      action: CATALOG_INVENTORY_AUDIT_ACTIONS.INVENTORY_SHORTAGE_RECORDED,
      resource: "InventoryShortage",
      resourceId: shortage.id,
      ...(toReserve === 0
        ? { idempotencyKey: buildZeroStockReservationAuditIdempotencyKey(spec.idempotencyKey) }
        : {}),
      metadata: {
        orderId: lockedOrderItem.orderId,
        orderItemId: lockedOrderItem.id,
        warehouseId,
        productVariantId: spec.productVariantId,
        requestedQty: spec.requestedQty,
        reservedQty: toReserve,
        shortageQty: shortageDelta,
        reservationIdempotencyKey: spec.idempotencyKey,
        shortageIdempotencyKey: spec.shortageIdempotencyKey,
        sourceEventId: spec.sourceEventId,
      },
    });
  }

  return {
    idempotent: false,
    orderItemId: lockedOrderItem.id,
    productVariantId: spec.productVariantId,
    requestedQty: spec.requestedQty,
    reservedQty: toReserve,
    shortageQty: shortageDelta,
    reservation,
    shortage,
    movement,
  };
}

function isZeroStockShortageProofEquivalent(
  shortageByKey: InventoryShortage,
  shortageByOrderItem: InventoryShortage | null,
  auditMeta: Record<string, unknown> | null,
  req: {
    workspaceId: string;
    orderItemId: string;
    warehouseId: string;
    productVariantId: string;
    requestedQty: number;
    idempotencyKey: string;
    shortageIdempotencyKey: string;
    sourceEventId: string;
  }
): boolean {
  const shortageIdentityMatches =
    shortageByKey.workspaceId === req.workspaceId &&
    shortageByKey.orderItemId === req.orderItemId &&
    shortageByKey.warehouseId === req.warehouseId &&
    shortageByKey.productVariantId === req.productVariantId &&
    shortageByKey.idempotencyKey === req.shortageIdempotencyKey &&
    (shortageByOrderItem === null || shortageByOrderItem.id === shortageByKey.id);

  // A zero-reservation shortage replay MUST prove identical reservation key, shortage key,
  // sourceEventId, requestedQty, and reservedQty === 0; never accept `!existingResByKey` alone.
  const fullRequestMatches =
    auditMeta !== null &&
    auditMeta.reservationIdempotencyKey === req.idempotencyKey &&
    auditMeta.shortageIdempotencyKey === req.shortageIdempotencyKey &&
    auditMeta.sourceEventId === req.sourceEventId &&
    auditMeta.requestedQty === req.requestedQty &&
    auditMeta.reservedQty === 0 &&
    shortageByKey.shortageQty === req.requestedQty;

  return shortageIdentityMatches && fullRequestMatches;
}

type AuditLookupDelegate = {
  findFirst?: Prisma.TransactionClient["auditLog"]["findFirst"];
  findMany?: Prisma.TransactionClient["auditLog"]["findMany"];
};

async function findShortageRecordedAuditRows(
  auditDelegate: AuditLookupDelegate | undefined,
  workspaceId: string,
  shortageId: string
): Promise<Array<{ idempotencyKey?: string | null; metadata?: Prisma.JsonValue | null }>> {
  const where = {
    workspaceId,
    resource: "InventoryShortage",
    resourceId: shortageId,
    action: CATALOG_INVENTORY_AUDIT_ACTIONS.INVENTORY_SHORTAGE_RECORDED,
  };
  if (typeof auditDelegate?.findMany === "function") {
    return auditDelegate.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: 2,
      select: { idempotencyKey: true, metadata: true },
    });
  }
  if (typeof auditDelegate?.findFirst === "function") {
    const single = await auditDelegate.findFirst({
      where,
      orderBy: { createdAt: "desc" },
      select: { idempotencyKey: true, metadata: true },
    });
    return single ? [single] : [];
  }
  return [];
}

/**
 * Resolves zero-stock shortage idempotency evidence cleanly using indexed AuditLog
 * idempotency keys and per-OrderItem shortage AuditLog metadata. Fails closed with
 * IDEMPOTENCY_CONFLICT when evidence is ambiguous or when the reservation idempotencyKey
 * was previously used on a differing request (including a changed shortage key or order item).
 */
async function evaluateZeroStockAuditReplayOrConflict(params: {
  auditDelegate: AuditLookupDelegate | undefined;
  shortageByOrderItem: InventoryShortage | null;
  shortageByKey: InventoryShortage | null;
  findShortageById: (id: string) => Promise<InventoryShortage | null>;
  req: {
    workspaceId: string;
    orderItemId: string;
    warehouseId: string;
    productVariantId: string;
    requestedQty: number;
    idempotencyKey: string;
    shortageIdempotencyKey: string;
    sourceEventId: string;
  };
}): Promise<
  | { kind: "REPLAY"; lineResult: OrderItemReservationLineResult }
  | { kind: "IDEMPOTENCY_CONFLICT"; reason: string }
  | { kind: "NOT_MATCHED" }
> {
  const { auditDelegate, shortageByOrderItem, shortageByKey, findShortageById, req } = params;
  const expectedAuditKey = buildZeroStockReservationAuditIdempotencyKey(req.idempotencyKey);

  const zeroAuditByResKey =
    typeof auditDelegate?.findFirst === "function"
      ? await auditDelegate.findFirst({
          where: { idempotencyKey: expectedAuditKey },
          select: {
            workspaceId: true,
            resource: true,
            resourceId: true,
            action: true,
            idempotencyKey: true,
            metadata: true,
          },
        })
      : null;

  if (zeroAuditByResKey && zeroAuditByResKey.idempotencyKey === expectedAuditKey) {
    if (
      zeroAuditByResKey.workspaceId !== req.workspaceId ||
      zeroAuditByResKey.resource !== "InventoryShortage" ||
      zeroAuditByResKey.action !== CATALOG_INVENTORY_AUDIT_ACTIONS.INVENTORY_SHORTAGE_RECORDED ||
      !zeroAuditByResKey.resourceId
    ) {
      return {
        kind: "IDEMPOTENCY_CONFLICT",
        reason: "Existing zero-stock reservation key conflicts with another audit resource or workspace",
      };
    }

    const shortageForAudit =
      shortageByOrderItem?.id === zeroAuditByResKey.resourceId
        ? shortageByOrderItem
        : shortageByKey?.id === zeroAuditByResKey.resourceId
          ? shortageByKey
          : await findShortageById(zeroAuditByResKey.resourceId);

    if (!shortageForAudit) {
      return {
        kind: "IDEMPOTENCY_CONFLICT",
        reason: "Existing zero-stock audit record references a missing shortage record",
      };
    }

    const auditRows = await findShortageRecordedAuditRows(
      auditDelegate,
      shortageForAudit.workspaceId,
      shortageForAudit.id
    );
    if (auditRows.length > 1) {
      return {
        kind: "IDEMPOTENCY_CONFLICT",
        reason: "Ambiguous inventory shortage audit evidence for zero-stock replay",
      };
    }

    const auditMeta = asMetadataRecord(
      auditRows.length === 1 ? auditRows[0].metadata : zeroAuditByResKey.metadata
    );
    const matches = isZeroStockShortageProofEquivalent(
      shortageForAudit,
      shortageByOrderItem,
      auditMeta,
      req
    );
    if (!matches) {
      return {
        kind: "IDEMPOTENCY_CONFLICT",
        reason: "Existing shortage conflicts with supplied reservation key, shortage key, or payload",
      };
    }

    return {
      kind: "REPLAY",
      lineResult: {
        idempotent: true,
        orderItemId: req.orderItemId,
        productVariantId: req.productVariantId,
        requestedQty: req.requestedQty,
        reservedQty: 0,
        shortageQty: shortageForAudit.shortageQty,
        reservation: null,
        shortage: shortageForAudit,
        movement: null,
      },
    };
  }

  if (shortageByKey) {
    const auditRows = await findShortageRecordedAuditRows(
      auditDelegate,
      req.workspaceId,
      shortageByKey.id
    );
    if (auditRows.length > 1) {
      return {
        kind: "IDEMPOTENCY_CONFLICT",
        reason: "Ambiguous inventory shortage audit evidence for zero-stock replay",
      };
    }
    const auditMeta = auditRows.length === 1 ? asMetadataRecord(auditRows[0].metadata) : null;
    const matches = isZeroStockShortageProofEquivalent(
      shortageByKey,
      shortageByOrderItem,
      auditMeta,
      req
    );
    if (!matches) {
      return {
        kind: "IDEMPOTENCY_CONFLICT",
        reason: "Existing shortage conflicts with supplied reservation key, shortage key, or payload",
      };
    }

    return {
      kind: "REPLAY",
      lineResult: {
        idempotent: true,
        orderItemId: req.orderItemId,
        productVariantId: req.productVariantId,
        requestedQty: req.requestedQty,
        reservedQty: 0,
        shortageQty: shortageByKey.shortageQty,
        reservation: null,
        shortage: shortageByKey,
        movement: null,
      },
    };
  }

  if (shortageByOrderItem) {
    if (shortageByOrderItem.workspaceId !== req.workspaceId) {
      return {
        kind: "IDEMPOTENCY_CONFLICT",
        reason: "Existing order-item shortage belongs to a different workspace",
      };
    }

    const auditRows = await findShortageRecordedAuditRows(
      auditDelegate,
      req.workspaceId,
      shortageByOrderItem.id
    );
    const matchesReservationKey = auditRows.some(
      (row) => asMetadataRecord(row.metadata)?.reservationIdempotencyKey === req.idempotencyKey
    );
    if (matchesReservationKey || auditRows.length > 1) {
      return {
        kind: "IDEMPOTENCY_CONFLICT",
        reason:
          auditRows.length > 1 && !matchesReservationKey
            ? "Ambiguous inventory shortage audit evidence prevents safe reservation-key verification"
            : "Existing zero-stock shortage conflicts with supplied shortage idempotency key or payload",
      };
    }
  }

  return { kind: "NOT_MATCHED" };
}

type OutsideTxSpecRecoveryOutcome =
  | { kind: "REPLAY"; lineResult: OrderItemReservationLineResult }
  | { kind: "IDEMPOTENCY_CONFLICT"; reason: string }
  | { kind: "SHORTAGE_ALREADY_EXISTS" }
  | { kind: "NOT_FOUND" };

async function recoverSingleReservationSpecOutsideTx(
  tenantCtx: TenantContext,
  warehouseId: string,
  spec: ValidatedReserveItemSpec,
  options: { allowShortageCollision: boolean }
): Promise<OutsideTxSpecRecoveryOutcome> {
  const [resByKey, shortageByOrderItem, shortageByKey] = await Promise.all([
    prisma.inventoryReservation.findUnique({
      where: { idempotencyKey: spec.idempotencyKey },
    }),
    prisma.inventoryShortage.findUnique({
      where: { orderItemId: spec.orderItemId },
    }),
    prisma.inventoryShortage.findUnique({
      where: { idempotencyKey: spec.shortageIdempotencyKey },
    }),
  ]);

  if (resByKey) {
    const proof = await resolveReservationReplayProofOutsideTx(resByKey);
    const { matches, recordedShortage } = isExistingReservationProofEquivalent(
      resByKey,
      proof.movement,
      proof.shortage,
      shortageByKey,
      proof.auditMeta,
      {
        workspaceId: tenantCtx.workspaceId,
        orderItemId: spec.orderItemId,
        warehouseId,
        productVariantId: spec.productVariantId,
        requestedQty: spec.requestedQty,
        idempotencyKey: spec.idempotencyKey,
        shortageIdempotencyKey: spec.shortageIdempotencyKey,
        sourceEventId: spec.sourceEventId,
      }
    );

    if (!matches) {
      return {
        kind: "IDEMPOTENCY_CONFLICT",
        reason:
          "Existing reservation or shortage conflicts with requested reservation identity or payload",
      };
    }

    return {
      kind: "REPLAY",
      lineResult: {
        idempotent: true,
        orderItemId: spec.orderItemId,
        productVariantId: spec.productVariantId,
        requestedQty: spec.requestedQty,
        reservedQty: resByKey.reservedQty,
        shortageQty: recordedShortage?.shortageQty ?? 0,
        reservation: resByKey,
        shortage: recordedShortage,
        movement: proof.movement,
      },
    };
  }

  const zeroAuditLookup = await evaluateZeroStockAuditReplayOrConflict({
    auditDelegate: prisma.auditLog,
    shortageByOrderItem,
    shortageByKey,
    findShortageById: (id) =>
      prisma.inventoryShortage.findUnique({
        where: { id },
      }),
    req: {
      workspaceId: tenantCtx.workspaceId,
      orderItemId: spec.orderItemId,
      warehouseId,
      productVariantId: spec.productVariantId,
      requestedQty: spec.requestedQty,
      idempotencyKey: spec.idempotencyKey,
      shortageIdempotencyKey: spec.shortageIdempotencyKey,
      sourceEventId: spec.sourceEventId,
    },
  });

  if (zeroAuditLookup.kind === "IDEMPOTENCY_CONFLICT") {
    return {
      kind: "IDEMPOTENCY_CONFLICT",
      reason: zeroAuditLookup.reason,
    };
  }
  if (zeroAuditLookup.kind === "REPLAY") {
    return {
      kind: "REPLAY",
      lineResult: zeroAuditLookup.lineResult,
    };
  }

  if (
    options.allowShortageCollision &&
    shortageByOrderItem &&
    shortageByOrderItem.workspaceId === tenantCtx.workspaceId
  ) {
    return { kind: "SHORTAGE_ALREADY_EXISTS" };
  }

  return { kind: "NOT_FOUND" };
}

function isExpectedReservationOrShortageP2002(err: unknown): {
  matched: boolean;
  isShortageCollision: boolean;
} {
  const isReservationCollision = matchesDeclaredUniqueTarget(
    err,
    INVENTORY_RESERVATION_UNIQUE_TARGET
  );
  const isShortageCollision = matchesDeclaredUniqueTarget(
    err,
    INVENTORY_SHORTAGE_UNIQUE_TARGET
  );
  const isZeroAuditCollision = matchesDeclaredUniqueTarget(
    err,
    INVENTORY_ZERO_AUDIT_UNIQUE_TARGET
  );
  return {
    matched: isReservationCollision || isShortageCollision || isZeroAuditCollision,
    isShortageCollision,
  };
}

async function resolveSpecsForReservationPreflight(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  warehouseIdInput: string | undefined,
  items: readonly ReserveOrderItemInput[]
): Promise<{
  warehouseId: string;
  variantIds: string[];
  specsByOrderItem: Map<string, ValidatedReserveItemSpec>;
}> {
  const warehouse = await resolveWorkspaceWarehouseInTx(
    tx,
    workspaceId,
    warehouseIdInput
  );

  const orderItemIds = items.map((i) => i.orderItemId);
  const existingItems = await tx.orderItem.findMany({
    where: {
      workspaceId,
      id: { in: orderItemIds },
    },
    select: {
      id: true,
      workspaceId: true,
      orderId: true,
      productVariantId: true,
    },
  });
  if (existingItems.length !== orderItemIds.length) {
    throw new DomainNotFoundError(
      orderItemIds.length === 1
        ? "Order item was not found in this workspace"
        : "One or more order items were not found in this workspace",
      "ORDER_ITEM_NOT_FOUND"
    );
  }

  const itemMetaMap = new Map(existingItems.map((i) => [i.id, i]));
  const specsByOrderItem = new Map<string, ValidatedReserveItemSpec>();
  const variantIds: string[] = [];

  for (const item of items) {
    const meta = itemMetaMap.get(item.orderItemId)!;
    if (!meta.productVariantId) {
      throw new DomainConflictError(
        "Cannot reserve inventory for an unmapped order item",
        "UNMAPPED_ORDER_ITEM"
      );
    }
    if (item.productVariantId !== undefined && meta.productVariantId !== item.productVariantId) {
      throw new DomainConflictError(
        "Order item product variant mismatch",
        "ORDER_ITEM_VARIANT_MISMATCH"
      );
    }
    const resKey = item.idempotencyKey ?? `res:initial:${item.orderItemId}`;
    const shortageKey = item.shortageIdempotencyKey ?? `shortage:${item.orderItemId}`;
    specsByOrderItem.set(item.orderItemId, {
      orderItemId: item.orderItemId,
      productVariantId: meta.productVariantId,
      requestedQty: item.requestedQty,
      idempotencyKey: resKey,
      shortageIdempotencyKey: shortageKey,
      sourceEventId: item.sourceEventId ?? resKey,
    });
    variantIds.push(meta.productVariantId);
  }

  return {
    warehouseId: warehouse.id,
    variantIds,
    specsByOrderItem,
  };
}

/**
 * Reserves `MIN(requestedQty, internalReservableQty)` for a single workspace `OrderItem`
 * (excluding `safetyStockQty`) and records `InventoryShortage` for any unmet remainder.
 * Enforces `P2002` idempotency recovery strictly outside rolled-back transactions, including
 * concurrent zero-stock `InventoryShortage` collisions.
 */
export async function reserveInventoryForOrderItem(
  ctx: TenantContext,
  input: ReserveOrderItemInput
) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(reserveOrderItemInputSchema, input);

  const resKey = dto.idempotencyKey ?? `res:initial:${dto.orderItemId}`;
  const shortageKey = dto.shortageIdempotencyKey ?? `shortage:${dto.orderItemId}`;
  const sourceEventId = dto.sourceEventId ?? resKey;

  try {
    const preflight = await prisma.$transaction((tx) =>
      resolveSpecsForReservationPreflight(tx, tenantCtx.workspaceId, dto.warehouseId, [dto])
    );
    const spec = preflight.specsByOrderItem.get(dto.orderItemId)!;

    const expected = {
      workspaceId: tenantCtx.workspaceId,
      orderItemId: dto.orderItemId,
      warehouseId: preflight.warehouseId,
      productVariantId: spec.productVariantId,
      reservedQty: dto.requestedQty,
      idempotencyKey: resKey,
      shortageIdempotencyKey: shortageKey,
      sourceEventId,
    };

    const baseResolver = createInventoryReservationIdempotencyResolver<
      InventoryReservation,
      typeof expected
    >({
      findExistingOutsideTx: (req) =>
        prisma.inventoryReservation.findUnique({
          where: { idempotencyKey: req.idempotencyKey },
        }),
    });

    interface ReservationEnvelope extends InventoryReservation {
      __lineResult?: OrderItemReservationLineResult;
      __proofMatches?: boolean;
    }

    const reservationResolver = {
      ...baseResolver,
      async findExisting(req: typeof expected): Promise<ReservationEnvelope | null> {
        const resRow = await baseResolver.findExisting(req);
        if (!resRow) return null;

        const [proof, shortageByKey] = await Promise.all([
          resolveReservationReplayProofOutsideTx(resRow),
          prisma.inventoryShortage.findUnique({
            where: { idempotencyKey: req.shortageIdempotencyKey },
          }),
        ]);

        const { matches, recordedShortage } = isExistingReservationProofEquivalent(
          resRow,
          proof.movement,
          proof.shortage,
          shortageByKey,
          proof.auditMeta,
          {
            workspaceId: req.workspaceId,
            orderItemId: req.orderItemId,
            warehouseId: req.warehouseId,
            productVariantId: req.productVariantId,
            requestedQty: req.reservedQty,
            idempotencyKey: req.idempotencyKey,
            shortageIdempotencyKey: req.shortageIdempotencyKey,
            sourceEventId: req.sourceEventId,
          }
        );

        return {
          ...resRow,
          __proofMatches: matches,
          __lineResult: {
            idempotent: true,
            orderItemId: resRow.orderItemId,
            productVariantId: resRow.productVariantId,
            requestedQty: req.reservedQty,
            reservedQty: resRow.reservedQty,
            shortageQty: recordedShortage?.shortageQty ?? 0,
            reservation: resRow,
            shortage: recordedShortage,
            movement: proof.movement,
          },
        };
      },
      isEquivalent(existing: ReservationEnvelope, req: typeof expected): boolean {
        if (existing.__proofMatches !== true) {
          return false;
        }
        return baseResolver.isEquivalent(
          {
            ...existing,
            reservedQty: existing.__lineResult?.requestedQty ?? existing.reservedQty,
          },
          req
        );
      },
    };

    let line: OrderItemReservationLineResult;
    let outsideIdempotent = false;

    try {
      const exec = await withIdempotency({
        expected,
        resolver: reservationResolver,
        executeTransaction: () =>
          withSerializableRetry(() =>
            prisma.$transaction(async (tx) => {
              const warehouse = await resolveWorkspaceWarehouseInTx(
                tx,
                tenantCtx.workspaceId,
                preflight.warehouseId
              );
              // Global lock hierarchy: InventoryBalance (productVariantId ASC) -> OrderItem (id ASC)
              const balanceMap = await ensureAndLockInventoryBalancesInTx(
                tx,
                tenantCtx.workspaceId,
                warehouse.id,
                [spec.productVariantId]
              );
              const itemMap = await lockOrderItemsInAscendingOrder(tx, tenantCtx.workspaceId, [
                dto.orderItemId,
              ]);
              const lockedItem = itemMap.get(dto.orderItemId)!;

              const lineResult = await reserveSingleItemInsideTx(
                tx,
                tenantCtx,
                warehouse.id,
                lockedItem,
                balanceMap,
                spec
              );

              return {
                ...(lineResult.reservation ?? {
                  id: `shortage_only:${lockedItem.id}`,
                  workspaceId: tenantCtx.workspaceId,
                  orderItemId: lockedItem.id,
                  inventoryBalanceId: balanceMap.get(spec.productVariantId)!.id,
                  warehouseId: warehouse.id,
                  productVariantId: spec.productVariantId,
                  reservedQty: 0,
                  releasedQty: 0,
                  consumedQty: 0,
                  idempotencyKey: resKey,
                  createdAt: new Date(),
                  updatedAt: new Date(),
                }),
                __lineResult: lineResult,
              };
            })
          ),
      });

      line = exec.record.__lineResult!;
      outsideIdempotent = exec.idempotent;
    } catch (err) {
      const collision = isExpectedReservationOrShortageP2002(err);
      if (!collision.matched) {
        throw err;
      }

      // Failed transaction is already rolled back; inspect shortage/zero-audit replay/conflict strictly outside tx.
      const recovered = await recoverSingleReservationSpecOutsideTx(
        tenantCtx,
        preflight.warehouseId,
        spec,
        { allowShortageCollision: collision.isShortageCollision }
      );
      if (recovered.kind === "IDEMPOTENCY_CONFLICT") {
        throw new IdempotencyConflictError("INVENTORY_RESERVATION", recovered.reason);
      }
      if (recovered.kind === "SHORTAGE_ALREADY_EXISTS") {
        throw new DomainConflictError(
          "An inventory shortage record already exists for this order item",
          "ORDER_ITEM_SHORTAGE_ALREADY_EXISTS"
        );
      }
      if (recovered.kind !== "REPLAY") {
        throw err;
      }

      line = recovered.lineResult;
      outsideIdempotent = true;
    }

    const latestBalance = await prisma.inventoryBalance.findUnique({
      where: {
        warehouseId_productVariantId: {
          warehouseId: preflight.warehouseId,
          productVariantId: spec.productVariantId,
        },
      },
    });
    if (!latestBalance || latestBalance.workspaceId !== tenantCtx.workspaceId) {
      throw new DomainNotFoundError("Inventory balance not found in workspace");
    }

    return {
      ...line,
      idempotent: outsideIdempotent || line.idempotent,
      balance: toInventoryBalanceSummary(latestBalance),
    };
  } catch (err) {
    translateServiceError(err);
  }
}

/**
 * Reserves inventory across multiple order lines in one atomic transaction while sorting
 * distinct `productVariantId`s in ascending order prior to `FOR UPDATE` locking to prevent
 * AB-BA deadlocks under concurrent multi-SKU reservations (§6 Step 3-4), with outside-tx `P2002`
 * idempotency recovery across the entire batch.
 */
export async function reserveInventoryForOrderItemsBatch(
  ctx: TenantContext,
  input: ReserveOrderItemsBatchInput
) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(reserveOrderItemsBatchSchema, input, {
    nestedArrayField: "items",
    nestedItemSchema: reserveOrderItemInputSchema,
  });

  const seenOrderItemIds = new Set<string>();
  for (const item of dto.items) {
    if (seenOrderItemIds.has(item.orderItemId)) {
      throw new DomainValidationError(
        `Duplicate orderItemId "${item.orderItemId}" in batch reservation request`
      );
    }
    seenOrderItemIds.add(item.orderItemId);
  }

  try {
    const preflight = await prisma.$transaction((tx) =>
      resolveSpecsForReservationPreflight(tx, tenantCtx.workspaceId, dto.warehouseId, dto.items)
    );
    const orderItemIds = dto.items.map((i) => i.orderItemId);
    const sortedOrderItemIds = [...orderItemIds].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

    try {
      return await withSerializableRetry(() =>
        prisma.$transaction(async (tx) => {
          const warehouse = await resolveWorkspaceWarehouseInTx(
            tx,
            tenantCtx.workspaceId,
            preflight.warehouseId
          );

          // Strict deadlock-free ascending lock order: InventoryBalance (productVariantId ASC) -> OrderItem (id ASC)
          const balanceMap = await ensureAndLockInventoryBalancesInTx(
            tx,
            tenantCtx.workspaceId,
            warehouse.id,
            preflight.variantIds
          );
          const lockedItemMap = await lockOrderItemsInAscendingOrder(
            tx,
            tenantCtx.workspaceId,
            orderItemIds
          );

          const resultsByOrderItem = new Map<string, OrderItemReservationLineResult>();

          for (const orderItemId of sortedOrderItemIds) {
            const lockedItem = lockedItemMap.get(orderItemId)!;
            const spec = preflight.specsByOrderItem.get(orderItemId)!;
            const lineRes = await reserveSingleItemInsideTx(
              tx,
              tenantCtx,
              warehouse.id,
              lockedItem,
              balanceMap,
              spec
            );
            resultsByOrderItem.set(orderItemId, lineRes);
          }

          return {
            warehouseId: warehouse.id,
            results: dto.items.map((i) => resultsByOrderItem.get(i.orderItemId)!),
            balances: [...balanceMap.values()].map((b) => toInventoryBalanceSummary(b)),
          };
        })
      );
    } catch (err) {
      const collision = isExpectedReservationOrShortageP2002(err);
      if (!collision.matched) {
        throw err;
      }

      // Failed batch transaction has rolled back atomically; evaluate recovery strictly outside tx.
      const outcomes = await Promise.all(
        dto.items.map((item) =>
          recoverSingleReservationSpecOutsideTx(
            tenantCtx,
            preflight.warehouseId,
            preflight.specsByOrderItem.get(item.orderItemId)!,
            { allowShortageCollision: collision.isShortageCollision }
          )
        )
      );

      for (const outcome of outcomes) {
        if (outcome.kind === "IDEMPOTENCY_CONFLICT") {
          throw new IdempotencyConflictError("INVENTORY_RESERVATION", outcome.reason);
        }
        if (outcome.kind === "SHORTAGE_ALREADY_EXISTS") {
          throw new DomainConflictError(
            "An inventory shortage record already exists for this order item",
            "ORDER_ITEM_SHORTAGE_ALREADY_EXISTS"
          );
        }
      }

      const replayCount = outcomes.filter((o) => o.kind === "REPLAY").length;
      if (replayCount === 0) {
        throw err;
      }
      if (replayCount !== outcomes.length) {
        throw new IdempotencyConflictError(
          "INVENTORY_RESERVATION",
          "Existing partial reservation state conflicts with batch reservation replay"
        );
      }

      const distinctSortedVariants = [...new Set(preflight.variantIds)].sort((a, b) =>
        a < b ? -1 : a > b ? 1 : 0
      );
      const latestBalances = await prisma.inventoryBalance.findMany({
        where: {
          workspaceId: tenantCtx.workspaceId,
          warehouseId: preflight.warehouseId,
          productVariantId: { in: distinctSortedVariants },
        },
        orderBy: { productVariantId: "asc" },
      });
      if (latestBalances.length !== distinctSortedVariants.length) {
        throw new DomainNotFoundError("Inventory balance not found in workspace");
      }

      return {
        warehouseId: preflight.warehouseId,
        results: outcomes.map((o) => (o as { kind: "REPLAY"; lineResult: OrderItemReservationLineResult }).lineResult),
        balances: latestBalances.map((b) => toInventoryBalanceSummary(b)),
      };
    }
  } catch (err) {
    translateServiceError(err);
  }
}

async function lockFifoOrderItemReservationsInTx(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  orderItemId: string,
  expectedBalance: InventoryBalance
): Promise<InventoryReservation[]> {
  const lockedReservations = await tx.$queryRaw<InventoryReservation[]>`
    SELECT
      "id",
      "workspaceId",
      "orderItemId",
      "inventoryBalanceId",
      "warehouseId",
      "productVariantId",
      "reservedQty",
      "releasedQty",
      "consumedQty",
      "idempotencyKey",
      "createdAt",
      "updatedAt"
    FROM "InventoryReservation"
    WHERE "workspaceId" = ${workspaceId}
      AND "orderItemId" = ${orderItemId}
    ORDER BY "createdAt" ASC, "id" ASC
    FOR UPDATE
  `;

  for (const res of lockedReservations) {
    if (
      res.workspaceId !== workspaceId ||
      res.orderItemId !== orderItemId ||
      res.inventoryBalanceId !== expectedBalance.id ||
      res.warehouseId !== expectedBalance.warehouseId ||
      res.productVariantId !== expectedBalance.productVariantId
    ) {
      throw new InvalidInventoryInvariantError(
        "Reservation does not match workspace, balance, warehouse, or product variant",
        "RESERVATION_LINEAGE_MISMATCH"
      );
    }
  }

  return lockedReservations;
}

function validateLockedBalanceAndOrderItemInTx(
  tenantCtx: unknown,
  tx: unknown,
  warehouseId: string,
  lockedBalance: InventoryBalance,
  lockedOrderItem: LockedOrderItemRow,
  qty: number,
  idempotencyKey: string
): {
  verifiedCtx: TenantContext;
  validatedTx: Prisma.TransactionClient;
  productVariantId: string;
} {
  const verifiedCtx = requireServiceTenantContext(tenantCtx);
  const validatedTx = assertReservationTransactionClient(tx);

  requireNonEmptyId(warehouseId, "warehouseId");
  requireNonEmptyId(idempotencyKey, "idempotencyKey");
  if (!Number.isSafeInteger(qty) || qty <= 0) {
    throw new DomainValidationError("qty must be a positive safe integer");
  }
  if (lockedOrderItem.workspaceId !== verifiedCtx.workspaceId) {
    throw new InvalidInventoryInvariantError(
      "Locked order item does not belong to verified workspace",
      "ORDER_ITEM_WORKSPACE_MISMATCH"
    );
  }
  if (!lockedOrderItem.productVariantId) {
    throw new DomainConflictError(
      "Cannot modify reservations for an unmapped order item",
      "UNMAPPED_ORDER_ITEM"
    );
  }
  if (
    lockedBalance.workspaceId !== verifiedCtx.workspaceId ||
    lockedBalance.warehouseId !== warehouseId ||
    lockedBalance.productVariantId !== lockedOrderItem.productVariantId
  ) {
    throw new InvalidInventoryInvariantError(
      "Locked inventory balance does not match order item, warehouse, or workspace",
      "BALANCE_IDENTITY_MISMATCH"
    );
  }

  return {
    verifiedCtx,
    validatedTx,
    productVariantId: lockedOrderItem.productVariantId,
  };
}

/**
 * Enforces `undispatchedAllocated <= remainingReserved` after the requested release or consume,
 * acquiring any required `Shipment -> ShipmentItem` locks strictly downstream of
 * `InventoryReservation` inside the Phase 3.1J §7.0 global lock order.
 */
async function assertShipmentAllocationProtectionInTx(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  orderItemId: string,
  remainingReservedTotal: number,
  requestedQty: number,
  operation: "RELEASE" | "CONSUME"
): Promise<void> {
  if (remainingReservedTotal < requestedQty) {
    throw new InsufficientInventoryError(
      `Cannot ${operation.toLowerCase()} ${requestedQty} units; only ${remainingReservedTotal} remaining reserved`,
      operation === "RELEASE"
        ? "INSUFFICIENT_RESERVATION_TO_RELEASE"
        : "INSUFFICIENT_RESERVATION_TO_CONSUME"
    );
  }

  const shipmentRefRows = await tx.$queryRaw<Array<{ shipmentId: string }>>`
    SELECT DISTINCT "shipmentId"
    FROM "ShipmentItem"
    WHERE "workspaceId" = ${workspaceId}
      AND "orderItemId" = ${orderItemId}
  `;

  if (shipmentRefRows.length === 0) {
    return;
  }

  const sortedShipmentIds = [...new Set(shipmentRefRows.map((r) => r.shipmentId))].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0
  );

  // Global §7.0 relative lock order: Shipment (id ASC) -> ShipmentItem (id ASC)
  const lockedShipments = await tx.$queryRaw<Array<{ id: string; workspaceId: string }>>`
    SELECT "id", "workspaceId"
    FROM "Shipment"
    WHERE "workspaceId" = ${workspaceId}
      AND "id" = ANY(${sortedShipmentIds}::text[])
    ORDER BY "id" ASC
    FOR UPDATE
  `;

  if (lockedShipments.length !== sortedShipmentIds.length) {
    throw new InvalidInventoryInvariantError(
      "Referenced shipment for order item allocation was not found in workspace",
      "SHIPMENT_LINEAGE_MISMATCH"
    );
  }
  const lockedShipmentIdSet = new Set(lockedShipments.map((s) => s.id));

  const lockedShipmentItems = await tx.$queryRaw<LockedShipmentItemAllocationRow[]>`
    SELECT
      "id",
      "workspaceId",
      "shipmentId",
      "orderItemId",
      "allocatedQty",
      "packedQty",
      "dispatchedQty",
      "cancelledQty"
    FROM "ShipmentItem"
    WHERE "workspaceId" = ${workspaceId}
      AND "orderItemId" = ${orderItemId}
    ORDER BY "id" ASC
    FOR UPDATE
  `;

  let undispatchedAllocated = 0;
  for (const si of lockedShipmentItems) {
    if (
      si.workspaceId !== workspaceId ||
      si.orderItemId !== orderItemId ||
      !lockedShipmentIdSet.has(si.shipmentId)
    ) {
      throw new InvalidInventoryInvariantError(
        "Shipment item does not match expected workspace, order item, or locked shipment",
        "SHIPMENT_ITEM_LINEAGE_MISMATCH"
      );
    }
    if (
      si.allocatedQty <= 0 ||
      si.cancelledQty < 0 ||
      si.dispatchedQty < 0 ||
      si.packedQty < 0 ||
      si.cancelledQty + si.dispatchedQty > si.allocatedQty
    ) {
      throw new InvalidInventoryInvariantError(
        "Shipment item allocation quantities violate bounds",
        "INVALID_SHIPMENT_ITEM_BOUNDS"
      );
    }
    undispatchedAllocated += si.allocatedQty - si.cancelledQty - si.dispatchedQty;
  }

  if (undispatchedAllocated > remainingReservedTotal) {
    throw new InvalidInventoryInvariantError(
      `Active undispatched shipment allocations (${undispatchedAllocated}) exceed remaining reserved quantity (${remainingReservedTotal})`,
      "ALLOCATION_EXCEEDS_RESERVATION"
    );
  }

  const maxUnallocatedAllowed = remainingReservedTotal - undispatchedAllocated;
  if (requestedQty > maxUnallocatedAllowed) {
    throw new DomainConflictError(
      `Cannot ${operation.toLowerCase()} ${requestedQty} units; ${undispatchedAllocated} of ${remainingReservedTotal} reserved units are committed to active shipment allocations`,
      "SHIPMENT_ALLOCATION_CONFLICT"
    );
  }
}

async function applyFifoReservationMutationInTx(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  reservations: readonly InventoryReservation[],
  qty: number,
  field: "releasedQty" | "consumedQty"
): Promise<FifoAllocationDetail[]> {
  let remaining = qty;
  const allocations: FifoAllocationDetail[] = [];

  for (const res of reservations) {
    if (remaining === 0) break;
    const availableOnRes = res.reservedQty - res.releasedQty - res.consumedQty;
    if (availableOnRes <= 0) continue;

    const take = Math.min(remaining, availableOnRes);
    await tx.inventoryReservation.update({
      where: {
        workspaceId_id: {
          workspaceId,
          id: res.id,
        },
      },
      data:
        field === "releasedQty"
          ? { releasedQty: res.releasedQty + take }
          : { consumedQty: res.consumedQty + take },
    });
    remaining -= take;
    allocations.push({
      reservationId: res.id,
      allocatedQty: take,
      remainingAfterQty: availableOnRes - take,
    });
  }

  if (remaining > 0) {
    throw new InsufficientInventoryError(
      `Cannot ${field === "releasedQty" ? "release" : "consume"} ${qty} units; only ${qty - remaining} remaining reserved`,
      field === "releasedQty"
        ? "INSUFFICIENT_RESERVATION_TO_RELEASE"
        : "INSUFFICIENT_RESERVATION_TO_CONSUME"
    );
  }

  return allocations;
}

/**
 * Internal transaction-composable helper for releasing `qty` reserved units FIFO inside a
 * caller-owned transaction holding `InventoryBalance` and `OrderItem` locks.
 */
export async function releaseOrderItemReservationsInTx(
  tx: Prisma.TransactionClient,
  tenantCtx: TenantContext,
  lockedBalance: InventoryBalance,
  lockedOrderItem: LockedOrderItemRow,
  params: ReleaseOrderItemReservationsInTxParams
): Promise<{
  idempotent: boolean;
  releasedQty: number;
  allocations: FifoAllocationDetail[];
  movement: InventoryMovement;
  balance: InventoryBalance;
}> {
  const { verifiedCtx, validatedTx, productVariantId } =
    validateLockedBalanceAndOrderItemInTx(
      tenantCtx,
      tx,
      params.warehouseId,
      lockedBalance,
      lockedOrderItem,
      params.qty,
      params.idempotencyKey
    );

  const sourceEventId = params.sourceEventId ?? params.idempotencyKey;
  const expected = {
    workspaceId: verifiedCtx.workspaceId,
    warehouseId: params.warehouseId,
    productVariantId,
    stockBucket: "RESERVED" as const,
    qtyDelta: -params.qty,
    sourceEventType: "RESERVATION_RELEASE" as const,
    sourceEntityType: "OrderItem",
    sourceEntityId: lockedOrderItem.id,
    sourceEventId,
    idempotencyKey: params.idempotencyKey,
  };

  if (params.enforceInTxIdempotency !== false) {
    const resolver = createInventoryMovementIdempotencyResolver<
      InventoryMovement,
      typeof expected
    >({
      findExistingOutsideTx: (req) =>
        prisma.inventoryMovement.findUnique({
          where: { idempotencyKey: req.idempotencyKey },
        }),
    });

    const existingInTx = await findEquivalentMovementInActiveTx(
      expected,
      resolver.isEquivalent,
      (req) =>
        validatedTx.inventoryMovement.findUnique({
          where: { idempotencyKey: req.idempotencyKey },
        })
    );
    if (existingInTx) {
      return {
        idempotent: true,
        releasedQty: params.qty,
        allocations: [],
        movement: existingInTx,
        balance: lockedBalance,
      };
    }
  }

  const reservations = await lockFifoOrderItemReservationsInTx(
    validatedTx,
    verifiedCtx.workspaceId,
    lockedOrderItem.id,
    lockedBalance
  );

  const totalRemainingReserved = reservations.reduce(
    (sum, r) => sum + (r.reservedQty - r.releasedQty - r.consumedQty),
    0
  );

  await assertShipmentAllocationProtectionInTx(
    validatedTx,
    verifiedCtx.workspaceId,
    lockedOrderItem.id,
    totalRemainingReserved,
    params.qty,
    "RELEASE"
  );

  const allocations = await applyFifoReservationMutationInTx(
    validatedTx,
    verifiedCtx.workspaceId,
    reservations,
    params.qty,
    "releasedQty"
  );

  const moveRes = await applyLockedBucketMovementInTx(validatedTx, verifiedCtx, lockedBalance, {
    warehouseId: params.warehouseId,
    productVariantId,
    stockBucket: "RESERVED",
    qtyDelta: -params.qty,
    sourceEventType: "RESERVATION_RELEASE",
    sourceEntityType: "OrderItem",
    sourceEntityId: lockedOrderItem.id,
    sourceEventId,
    idempotencyKey: params.idempotencyKey,
    notes: params.notes,
  });

  await recordServiceAuditEvent(validatedTx, {
    context: verifiedCtx,
    action: CATALOG_INVENTORY_AUDIT_ACTIONS.INVENTORY_RESERVATION_RELEASED,
    resource: "OrderItem",
    resourceId: lockedOrderItem.id,
    metadata: {
      warehouseId: params.warehouseId,
      productVariantId,
      releasedQty: params.qty,
      allocations: allocations.map((a) => ({ ...a })),
      movementId: moveRes.movement.id,
    },
  });

  return {
    idempotent: false,
    releasedQty: params.qty,
    allocations,
    movement: moveRes.movement,
    balance: moveRes.balance,
  };
}

/**
 * Releases `qty` reserved units FIFO across active `InventoryReservation` rows for an
 * `OrderItem`, decrementing `InventoryBalance.reservedQty` and recording `RESERVATION_RELEASE`.
 * Protects units already committed to active undispatched `ShipmentItem` allocations.
 */
export async function releaseOrderItemReservations(
  ctx: TenantContext,
  input: ReleaseOrderItemReservationInput
) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(releaseOrderItemReservationSchema, input);

  try {
    const preflight = await prisma.$transaction(async (tx) => {
      const warehouse = await resolveWorkspaceWarehouseInTx(
        tx,
        tenantCtx.workspaceId,
        dto.warehouseId
      );
      const orderItem = await tx.orderItem.findFirst({
        where: { id: dto.orderItemId, workspaceId: tenantCtx.workspaceId },
        select: { id: true, productVariantId: true },
      });
      if (!orderItem || !orderItem.productVariantId) {
        throw new DomainNotFoundError(
          "Mapped order item was not found in this workspace",
          "ORDER_ITEM_NOT_FOUND"
        );
      }
      return {
        warehouseId: warehouse.id,
        productVariantId: orderItem.productVariantId,
      };
    });

    const sourceEventId = dto.sourceEventId ?? dto.idempotencyKey;
    const expected = {
      workspaceId: tenantCtx.workspaceId,
      warehouseId: preflight.warehouseId,
      productVariantId: preflight.productVariantId,
      stockBucket: "RESERVED" as const,
      qtyDelta: -dto.qty,
      sourceEventType: "RESERVATION_RELEASE" as const,
      sourceEntityType: "OrderItem",
      sourceEntityId: dto.orderItemId,
      sourceEventId,
      idempotencyKey: dto.idempotencyKey,
    };

    const resolver = createInventoryMovementIdempotencyResolver<
      InventoryMovement,
      typeof expected
    >({
      findExistingOutsideTx: (req) =>
        prisma.inventoryMovement.findUnique({
          where: { idempotencyKey: req.idempotencyKey },
        }),
    });

    let capturedAllocations: FifoAllocationDetail[] = [];
    let inTxIdempotent = false;

    const exec = await withIdempotency({
      expected,
      resolver,
      executeTransaction: () =>
        withSerializableRetry(() =>
          prisma.$transaction(async (tx) => {
            inTxIdempotent = false;
            capturedAllocations = [];
            const warehouse = await resolveWorkspaceWarehouseInTx(
              tx,
              tenantCtx.workspaceId,
              preflight.warehouseId
            );
            const lockedBalance = await ensureAndLockInventoryBalanceInTx(
              tx,
              tenantCtx.workspaceId,
              warehouse.id,
              preflight.productVariantId
            );
            const itemMap = await lockOrderItemsInAscendingOrder(tx, tenantCtx.workspaceId, [
              dto.orderItemId,
            ]);
            const lockedItem = itemMap.get(dto.orderItemId)!;
            if (lockedItem.productVariantId !== preflight.productVariantId) {
              throw new InvalidInventoryInvariantError("Order item variant mismatch");
            }

            const result = await releaseOrderItemReservationsInTx(
              tx,
              tenantCtx,
              lockedBalance,
              lockedItem,
              {
                warehouseId: warehouse.id,
                qty: dto.qty,
                idempotencyKey: dto.idempotencyKey,
                sourceEventId,
                notes: dto.notes,
                enforceInTxIdempotency: true,
              }
            );
            inTxIdempotent = result.idempotent;
            capturedAllocations = result.allocations;
            return result.movement;
          })
        ),
    });

    const latestBalance = await prisma.inventoryBalance.findUnique({
      where: {
        warehouseId_productVariantId: {
          warehouseId: preflight.warehouseId,
          productVariantId: preflight.productVariantId,
        },
      },
    });
    if (!latestBalance || latestBalance.workspaceId !== tenantCtx.workspaceId) {
      throw new DomainNotFoundError("Inventory balance not found in workspace");
    }

    return {
      idempotent: exec.idempotent || inTxIdempotent,
      releasedQty: dto.qty,
      allocations: capturedAllocations,
      movement: exec.record,
      balance: toInventoryBalanceSummary(latestBalance),
    };
  } catch (err) {
    translateServiceError(err);
  }
}

/**
 * Internal transaction-composable helper for consuming `qty` reserved units FIFO (both
 * `RESERVED` and `ON_HAND` buckets) inside a caller-owned transaction holding `InventoryBalance`
 * and `OrderItem` locks.
 */
export async function consumeOrderItemReservationsInTx(
  tx: Prisma.TransactionClient,
  tenantCtx: TenantContext,
  lockedBalance: InventoryBalance,
  lockedOrderItem: LockedOrderItemRow,
  params: ConsumeOrderItemReservationsInTxParams
): Promise<{
  idempotent: boolean;
  consumedQty: number;
  allocations: FifoAllocationDetail[];
  reservedMovement: InventoryMovement;
  onHandMovement: InventoryMovement;
  balance: InventoryBalance;
}> {
  const { verifiedCtx, validatedTx, productVariantId } =
    validateLockedBalanceAndOrderItemInTx(
      tenantCtx,
      tx,
      params.warehouseId,
      lockedBalance,
      lockedOrderItem,
      params.qty,
      params.idempotencyKey
    );

  const sourceEntityType = params.sourceEntityType ?? "OrderItem";
  const sourceEntityId = params.sourceEntityId ?? lockedOrderItem.id;
  const sourceEventId = params.sourceEventId ?? params.idempotencyKey;
  const onHandKey = `${params.idempotencyKey}:on_hand`;

  const expected = {
    workspaceId: verifiedCtx.workspaceId,
    warehouseId: params.warehouseId,
    productVariantId,
    stockBucket: "RESERVED" as const,
    qtyDelta: -params.qty,
    sourceEventType: "SHIPMENT_DISPATCH" as const,
    sourceEntityType,
    sourceEntityId,
    sourceEventId,
    idempotencyKey: params.idempotencyKey,
  };

  const { resolver, findUsing } = buildDualMovementIdempotencyHelper<typeof expected>({
    ...expected,
    stockBucket: "ON_HAND",
    idempotencyKey: onHandKey,
  });

  if (params.enforceInTxIdempotency !== false) {
    const existingInTx = await findEquivalentMovementInActiveTx(
      expected,
      resolver.isEquivalent,
      (req) => findUsing(validatedTx, req)
    );
    if (existingInTx) {
      return {
        idempotent: true,
        consumedQty: params.qty,
        allocations: [],
        reservedMovement: existingInTx,
        onHandMovement: existingInTx.__companionMovement!,
        balance: lockedBalance,
      };
    }
  }

  const reservations = await lockFifoOrderItemReservationsInTx(
    validatedTx,
    verifiedCtx.workspaceId,
    lockedOrderItem.id,
    lockedBalance
  );

  const totalRemainingReserved = reservations.reduce(
    (sum, r) => sum + (r.reservedQty - r.releasedQty - r.consumedQty),
    0
  );

  await assertShipmentAllocationProtectionInTx(
    validatedTx,
    verifiedCtx.workspaceId,
    lockedOrderItem.id,
    totalRemainingReserved,
    params.qty,
    "CONSUME"
  );

  const allocations = await applyFifoReservationMutationInTx(
    validatedTx,
    verifiedCtx.workspaceId,
    reservations,
    params.qty,
    "consumedQty"
  );

  const reservedMove = await applyLockedBucketMovementInTx(
    validatedTx,
    verifiedCtx,
    lockedBalance,
    {
      warehouseId: params.warehouseId,
      productVariantId,
      stockBucket: "RESERVED",
      qtyDelta: -params.qty,
      sourceEventType: "SHIPMENT_DISPATCH",
      sourceEntityType,
      sourceEntityId,
      sourceEventId,
      idempotencyKey: params.idempotencyKey,
      notes: params.notes,
    }
  );

  const onHandMove = await applyLockedBucketMovementInTx(
    validatedTx,
    verifiedCtx,
    reservedMove.balance,
    {
      warehouseId: params.warehouseId,
      productVariantId,
      stockBucket: "ON_HAND",
      qtyDelta: -params.qty,
      sourceEventType: "SHIPMENT_DISPATCH",
      sourceEntityType,
      sourceEntityId,
      sourceEventId,
      idempotencyKey: onHandKey,
      notes: params.notes,
    }
  );

  await recordServiceAuditEvent(validatedTx, {
    context: verifiedCtx,
    action: CATALOG_INVENTORY_AUDIT_ACTIONS.INVENTORY_RESERVATION_CONSUMED,
    resource: "OrderItem",
    resourceId: lockedOrderItem.id,
    metadata: {
      warehouseId: params.warehouseId,
      productVariantId,
      consumedQty: params.qty,
      allocations: allocations.map((a) => ({ ...a })),
      reservedMovementId: reservedMove.movement.id,
      onHandMovementId: onHandMove.movement.id,
    },
  });

  return {
    idempotent: false,
    consumedQty: params.qty,
    allocations,
    reservedMovement: reservedMove.movement,
    onHandMovement: onHandMove.movement,
    balance: onHandMove.balance,
  };
}

/**
 * Internal transaction-composable helper for pre-handover dispatch reversal (§7.3 / F.9):
 * restores exact `InventoryReservation.consumedQty` entries and increments both `RESERVED`
 * and `ON_HAND` buckets atomically via append-only `DISPATCH_REVERSAL` movements inside a
 * caller-owned transaction already holding §7.0 locks.
 */
export async function reverseConsumedOrderItemReservationsInTx(
  tx: Prisma.TransactionClient,
  tenantCtx: TenantContext,
  lockedBalance: InventoryBalance,
  lockedOrderItem: LockedOrderItemRow,
  params: ReverseConsumedOrderItemReservationsInTxParams
): Promise<{
  idempotent: boolean;
  reversedQty: number;
  reservedMovement: InventoryMovement;
  onHandMovement: InventoryMovement;
  balance: InventoryBalance;
}> {
  if (!Array.isArray(params.allocations) || params.allocations.length === 0) {
    throw new DomainValidationError("allocations must be a non-empty array");
  }

  let totalReversedQty = 0;
  for (const alloc of params.allocations) {
    if (
      typeof alloc.reservationId !== "string" ||
      alloc.reservationId.trim().length === 0 ||
      !Number.isSafeInteger(alloc.reversedQty) ||
      alloc.reversedQty <= 0
    ) {
      throw new DomainValidationError("Each reversal allocation requires positive integer reversedQty");
    }
    totalReversedQty += alloc.reversedQty;
  }

  const { verifiedCtx, validatedTx, productVariantId } =
    validateLockedBalanceAndOrderItemInTx(
      tenantCtx,
      tx,
      params.warehouseId,
      lockedBalance,
      lockedOrderItem,
      totalReversedQty,
      params.idempotencyKey
    );

  const reversalDispatchItemId = requireNonEmptyId(
    params.reversalDispatchItemId,
    "reversalDispatchItemId"
  );
  const sourceEventId = params.sourceEventId ?? params.idempotencyKey;
  const onHandKey = `${params.idempotencyKey}:on_hand`;

  const expected = {
    workspaceId: verifiedCtx.workspaceId,
    warehouseId: params.warehouseId,
    productVariantId,
    stockBucket: "RESERVED" as const,
    qtyDelta: totalReversedQty,
    sourceEventType: "DISPATCH_REVERSAL" as const,
    sourceEntityType: "ShipmentDispatchItem",
    sourceEntityId: reversalDispatchItemId,
    sourceEventId,
    idempotencyKey: params.idempotencyKey,
  };

  const { resolver, findUsing } = buildDualMovementIdempotencyHelper<typeof expected>({
    ...expected,
    stockBucket: "ON_HAND",
    idempotencyKey: onHandKey,
  });

  if (params.enforceInTxIdempotency !== false) {
    const existingInTx = await findEquivalentMovementInActiveTx(
      expected,
      resolver.isEquivalent,
      (req) => findUsing(validatedTx, req)
    );
    if (existingInTx) {
      return {
        idempotent: true,
        reversedQty: totalReversedQty,
        reservedMovement: existingInTx,
        onHandMovement: existingInTx.__companionMovement!,
        balance: lockedBalance,
      };
    }
  }

  const lockedReservations = await lockFifoOrderItemReservationsInTx(
    validatedTx,
    verifiedCtx.workspaceId,
    lockedOrderItem.id,
    lockedBalance
  );
  const reservationById = new Map(lockedReservations.map((res) => [res.id, res]));

  for (const alloc of params.allocations) {
    const res = reservationById.get(alloc.reservationId);
    if (
      !res ||
      res.workspaceId !== verifiedCtx.workspaceId ||
      res.orderItemId !== lockedOrderItem.id ||
      res.productVariantId !== productVariantId ||
      res.inventoryBalanceId !== lockedBalance.id
    ) {
      throw new InvalidInventoryInvariantError(
        "Reversal allocation reservation does not match order item, variant, and balance",
        "INVALID_ALLOCATION_SNAPSHOT"
      );
    }

    if (res.consumedQty < alloc.reversedQty) {
      throw new InvalidInventoryInvariantError(
        `Cannot reverse ${alloc.reversedQty} consumed units from reservation ${res.id}; only ${res.consumedQty} consumed`,
        "INSUFFICIENT_CONSUMED_RESERVATION_TO_REVERSE"
      );
    }

    const updatedConsumed = res.consumedQty - alloc.reversedQty;
    await validatedTx.inventoryReservation.update({
      where: {
        workspaceId_id: {
          workspaceId: verifiedCtx.workspaceId,
          id: res.id,
        },
      },
      data: {
        consumedQty: updatedConsumed,
      },
    });
    res.consumedQty = updatedConsumed;
  }

  const reservedMove = await applyLockedBucketMovementInTx(
    validatedTx,
    verifiedCtx,
    lockedBalance,
    {
      warehouseId: params.warehouseId,
      productVariantId,
      stockBucket: "RESERVED",
      qtyDelta: totalReversedQty,
      sourceEventType: "DISPATCH_REVERSAL",
      sourceEntityType: "ShipmentDispatchItem",
      sourceEntityId: reversalDispatchItemId,
      sourceEventId,
      idempotencyKey: params.idempotencyKey,
      notes: params.notes,
    }
  );

  const onHandMove = await applyLockedBucketMovementInTx(
    validatedTx,
    verifiedCtx,
    reservedMove.balance,
    {
      warehouseId: params.warehouseId,
      productVariantId,
      stockBucket: "ON_HAND",
      qtyDelta: totalReversedQty,
      sourceEventType: "DISPATCH_REVERSAL",
      sourceEntityType: "ShipmentDispatchItem",
      sourceEntityId: reversalDispatchItemId,
      sourceEventId,
      idempotencyKey: onHandKey,
      notes: params.notes,
    }
  );

  return {
    idempotent: false,
    reversedQty: totalReversedQty,
    reservedMovement: reservedMove.movement,
    onHandMovement: onHandMove.movement,
    balance: onHandMove.balance,
  };
}

/**
 * Consumes `qty` reserved units FIFO across active `InventoryReservation` rows for an
 * `OrderItem`, decrementing both `InventoryBalance.reservedQty` and `InventoryBalance.onHandQty`
 * via append-only `SHIPMENT_DISPATCH` movements inside one transaction (per §5.1 Example 3).
 * Protects units already committed to active undispatched `ShipmentItem` allocations.
 */
export async function consumeOrderItemReservations(
  ctx: TenantContext,
  input: ConsumeOrderItemReservationInput
) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(consumeOrderItemReservationSchema, input);

  try {
    const preflight = await prisma.$transaction(async (tx) => {
      const warehouse = await resolveWorkspaceWarehouseInTx(
        tx,
        tenantCtx.workspaceId,
        dto.warehouseId
      );
      const orderItem = await tx.orderItem.findFirst({
        where: { id: dto.orderItemId, workspaceId: tenantCtx.workspaceId },
        select: { id: true, productVariantId: true },
      });
      if (!orderItem || !orderItem.productVariantId) {
        throw new DomainNotFoundError(
          "Mapped order item was not found in this workspace",
          "ORDER_ITEM_NOT_FOUND"
        );
      }
      return {
        warehouseId: warehouse.id,
        productVariantId: orderItem.productVariantId,
      };
    });

    const sourceEntityType = dto.sourceEntityType ?? "OrderItem";
    const sourceEntityId = dto.sourceEntityId ?? dto.orderItemId;
    const sourceEventId = dto.sourceEventId ?? dto.idempotencyKey;
    const onHandKey = `${dto.idempotencyKey}:on_hand`;

    const expected = {
      workspaceId: tenantCtx.workspaceId,
      warehouseId: preflight.warehouseId,
      productVariantId: preflight.productVariantId,
      stockBucket: "RESERVED" as const,
      qtyDelta: -dto.qty,
      sourceEventType: "SHIPMENT_DISPATCH" as const,
      sourceEntityType,
      sourceEntityId,
      sourceEventId,
      idempotencyKey: dto.idempotencyKey,
    };

    const { resolver } = buildDualMovementIdempotencyHelper<typeof expected>({
      ...expected,
      stockBucket: "ON_HAND",
      idempotencyKey: onHandKey,
    });

    let capturedAllocations: FifoAllocationDetail[] = [];
    let inTxIdempotent = false;

    const exec = await withIdempotency({
      expected,
      resolver,
      executeTransaction: () =>
        withSerializableRetry(() =>
          prisma.$transaction(async (tx) => {
            inTxIdempotent = false;
            capturedAllocations = [];
            const warehouse = await resolveWorkspaceWarehouseInTx(
              tx,
              tenantCtx.workspaceId,
              preflight.warehouseId
            );
            const lockedBalance = await ensureAndLockInventoryBalanceInTx(
              tx,
              tenantCtx.workspaceId,
              warehouse.id,
              preflight.productVariantId
            );
            const itemMap = await lockOrderItemsInAscendingOrder(tx, tenantCtx.workspaceId, [
              dto.orderItemId,
            ]);
            const lockedItem = itemMap.get(dto.orderItemId)!;
            if (lockedItem.productVariantId !== preflight.productVariantId) {
              throw new InvalidInventoryInvariantError("Order item variant mismatch");
            }

            const result = await consumeOrderItemReservationsInTx(
              tx,
              tenantCtx,
              lockedBalance,
              lockedItem,
              {
                warehouseId: warehouse.id,
                qty: dto.qty,
                idempotencyKey: dto.idempotencyKey,
                sourceEntityType,
                sourceEntityId,
                sourceEventId,
                notes: dto.notes,
                enforceInTxIdempotency: true,
              }
            );
            inTxIdempotent = result.idempotent;
            capturedAllocations = result.allocations;
            return {
              ...result.reservedMovement,
              __companionMovement: result.onHandMovement,
            };
          })
        ),
    });

    const { __companionMovement, ...reservedMovement } = exec.record;
    const onHandMovement =
      __companionMovement ??
      (await prisma.inventoryMovement.findUnique({
        where: { idempotencyKey: onHandKey },
      }));
    if (!onHandMovement) {
      throw new IdempotencyConflictError(
        "INVENTORY_MOVEMENT",
        "Missing companion ON_HAND consume movement"
      );
    }

    const latestBalance = await prisma.inventoryBalance.findUnique({
      where: {
        warehouseId_productVariantId: {
          warehouseId: preflight.warehouseId,
          productVariantId: preflight.productVariantId,
        },
      },
    });
    if (!latestBalance || latestBalance.workspaceId !== tenantCtx.workspaceId) {
      throw new DomainNotFoundError("Inventory balance not found in workspace");
    }

    return {
      idempotent: exec.idempotent || inTxIdempotent,
      consumedQty: dto.qty,
      allocations: capturedAllocations,
      reservedMovement: reservedMovement as InventoryMovement,
      onHandMovement,
      balance: toInventoryBalanceSummary(latestBalance),
    };
  } catch (err) {
    translateServiceError(err);
  }
}

/**
 * Resolves `OPEN` and `PARTIALLY_RESOLVED` `InventoryShortage` rows FIFO (`detectedAt ASC, id ASC`)
 * for a variant using `internalReservableQty` (never subtracting `safetyStockQty`), creating
 * `InventoryReservation`s keyed as `res:shortage:{shortageId}:{resolutionSequence}`.
 */
export async function resolveShortagesFifo(
  ctx: TenantContext,
  input: ResolveShortagesInput
) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(resolveShortagesSchema, input);

  try {
    return await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const warehouse = await resolveWorkspaceWarehouseInTx(
          tx,
          tenantCtx.workspaceId,
          dto.warehouseId
        );
        let lockedBalance = await ensureAndLockInventoryBalanceInTx(
          tx,
          tenantCtx.workspaceId,
          warehouse.id,
          dto.productVariantId
        );

        const internalReservable = computeInternalReservableQty(lockedBalance);
        let availablePool =
          dto.maxUnitsToAllocate !== undefined
            ? Math.min(internalReservable, dto.maxUnitsToAllocate)
            : internalReservable;

        if (availablePool <= 0) {
          return {
            warehouseId: warehouse.id,
            productVariantId: dto.productVariantId,
            allocatedTotalQty: 0,
            resolutions: [] as Array<{
              shortage: InventoryShortage;
              reservation: InventoryReservation;
              movement: InventoryMovement;
              allocatedQty: number;
            }>,
            balance: toInventoryBalanceSummary(lockedBalance),
          };
        }

        const lockedShortages = await tx.$queryRaw<InventoryShortage[]>`
          SELECT
            "id", "workspaceId", "orderId", "orderItemId", "warehouseId",
            "productVariantId", "shortageQty", "resolvedQty", "status",
            "idempotencyKey", "detectedAt", "resolvedAt", "createdAt", "updatedAt"
          FROM "InventoryShortage"
          WHERE "workspaceId" = ${tenantCtx.workspaceId}
            AND "warehouseId" = ${warehouse.id}
            AND "productVariantId" = ${dto.productVariantId}
            AND "status" IN ('OPEN'::"ShortageStatus", 'PARTIALLY_RESOLVED'::"ShortageStatus")
          ORDER BY "detectedAt" ASC, "id" ASC
          FOR UPDATE
        `;

        if (lockedShortages.length === 0) {
          return {
            warehouseId: warehouse.id,
            productVariantId: dto.productVariantId,
            allocatedTotalQty: 0,
            resolutions: [],
            balance: toInventoryBalanceSummary(lockedBalance),
          };
        }

        const orderItemMap = await lockOrderItemsInAscendingOrder(
          tx,
          tenantCtx.workspaceId,
          lockedShortages.map((s) => s.orderItemId)
        );

        const resolutions: Array<{
          shortage: InventoryShortage;
          reservation: InventoryReservation;
          movement: InventoryMovement;
          allocatedQty: number;
        }> = [];
        let allocatedTotalQty = 0;

        for (const shortage of lockedShortages) {
          if (availablePool <= 0) break;

          const linkedItem = orderItemMap.get(shortage.orderItemId)!;
          if (
            linkedItem.orderId !== shortage.orderId ||
            linkedItem.productVariantId !== shortage.productVariantId
          ) {
            throw new InvalidInventoryInvariantError(
              "Shortage does not match linked order item order or variant",
              "SHORTAGE_LINEAGE_MISMATCH"
            );
          }

          const unmetQty = shortage.shortageQty - shortage.resolvedQty;
          if (unmetQty <= 0) {
            throw new InvalidInventoryInvariantError(
              "Shortage status does not match remaining unresolved quantity",
              "INVALID_SHORTAGE_STATE"
            );
          }

          const allocate = Math.min(availablePool, unmetQty);
          if (allocate <= 0) continue;

          const priorResolutionCount = await tx.inventoryReservation.count({
            where: {
              workspaceId: tenantCtx.workspaceId,
              orderItemId: shortage.orderItemId,
              idempotencyKey: { startsWith: `res:shortage:${shortage.id}:` },
            },
          });
          const resolutionSequence = priorResolutionCount + 1;
          const resIdempotencyKey = `res:shortage:${shortage.id}:${resolutionSequence}`;

          const reservation = await tx.inventoryReservation.create({
            data: {
              workspaceId: tenantCtx.workspaceId,
              orderItemId: shortage.orderItemId,
              inventoryBalanceId: lockedBalance.id,
              warehouseId: warehouse.id,
              productVariantId: dto.productVariantId,
              reservedQty: allocate,
              releasedQty: 0,
              consumedQty: 0,
              idempotencyKey: resIdempotencyKey,
            },
          });

          const moveRes = await applyLockedBucketMovementInTx(tx, tenantCtx, lockedBalance, {
            warehouseId: warehouse.id,
            productVariantId: dto.productVariantId,
            stockBucket: "RESERVED",
            qtyDelta: allocate,
            sourceEventType: "ORDER_RESERVE",
            sourceEntityType: "InventoryReservation",
            sourceEntityId: reservation.id,
            sourceEventId: dto.sourceEventId ?? resIdempotencyKey,
            idempotencyKey: `mov:${resIdempotencyKey}`,
          });
          lockedBalance = moveRes.balance;

          const nextResolved = shortage.resolvedQty + allocate;
          const nextStatus: ShortageStatus =
            nextResolved === shortage.shortageQty ? "RESOLVED" : "PARTIALLY_RESOLVED";
          const updatedShortage = await tx.inventoryShortage.update({
            where: {
              workspaceId_id: {
                workspaceId: tenantCtx.workspaceId,
                id: shortage.id,
              },
            },
            data: {
              resolvedQty: nextResolved,
              status: nextStatus,
              resolvedAt: nextStatus === "RESOLVED" ? new Date() : null,
            },
          });

          await recordServiceAuditEvent(tx, {
            context: tenantCtx,
            action: CATALOG_INVENTORY_AUDIT_ACTIONS.INVENTORY_SHORTAGE_RESOLVED,
            resource: "InventoryShortage",
            resourceId: updatedShortage.id,
            metadata: {
              orderItemId: shortage.orderItemId,
              reservationId: reservation.id,
              resolutionSequence,
              allocatedQty: allocate,
              resolvedQty: nextResolved,
              shortageQty: shortage.shortageQty,
              status: nextStatus,
            },
          });

          availablePool -= allocate;
          allocatedTotalQty += allocate;
          resolutions.push({
            shortage: updatedShortage,
            reservation,
            movement: moveRes.movement,
            allocatedQty: allocate,
          });
        }

        return {
          warehouseId: warehouse.id,
          productVariantId: dto.productVariantId,
          allocatedTotalQty,
          resolutions,
          balance: toInventoryBalanceSummary(lockedBalance),
        };
      })
    );
  } catch (err) {
    translateServiceError(err);
  }
}

/**
 * Internal transaction-composable helper for cancelling a pre-locked `OPEN` or
 * `PARTIALLY_RESOLVED` `InventoryShortage` inside a caller-owned transaction without
 * nested commits or bypassing Option A shortage permanence rules.
 */
export async function cancelInventoryShortageInTx(
  tx: Prisma.TransactionClient,
  tenantCtx: TenantContext,
  lockedShortage: InventoryShortage,
  options: CancelInventoryShortageInTxOptions = {}
): Promise<InventoryShortage> {
  const verifiedCtx = requireServiceTenantContext(tenantCtx);
  const validatedTx = assertReservationTransactionClient(tx);

  if (lockedShortage.workspaceId !== verifiedCtx.workspaceId) {
    throw new InvalidInventoryInvariantError(
      "Inventory shortage does not belong to verified workspace",
      "SHORTAGE_WORKSPACE_MISMATCH"
    );
  }

  if (lockedShortage.status === "RESOLVED" || lockedShortage.status === "CANCELLED") {
    throw new DomainConflictError(
      `Cannot cancel inventory shortage in status ${lockedShortage.status}`,
      "INVALID_SHORTAGE_TRANSITION"
    );
  }

  if (lockedShortage.resolvedQty < 0 || lockedShortage.shortageQty <= lockedShortage.resolvedQty) {
    throw new InvalidInventoryInvariantError(
      "Shortage status does not match remaining unresolved quantity",
      "INVALID_SHORTAGE_STATE"
    );
  }

  const updated = await validatedTx.inventoryShortage.update({
    where: {
      workspaceId_id: {
        workspaceId: verifiedCtx.workspaceId,
        id: lockedShortage.id,
      },
    },
    data: { status: "CANCELLED" },
  });

  await recordServiceAuditEvent(validatedTx, {
    context: verifiedCtx,
    action: CATALOG_INVENTORY_AUDIT_ACTIONS.INVENTORY_SHORTAGE_CANCELLED,
    resource: "InventoryShortage",
    resourceId: updated.id,
    metadata: {
      orderItemId: updated.orderItemId,
      previousStatus: lockedShortage.status,
      resolvedQty: updated.resolvedQty,
      shortageQty: updated.shortageQty,
      reason: options.reason ?? null,
    },
  });

  return updated;
}

/**
 * Transitions an `OPEN` or `PARTIALLY_RESOLVED` shortage to `CANCELLED`.
 * Rejects cancelling already-`RESOLVED` or `CANCELLED` shortages cleanly.
 */
export async function cancelInventoryShortage(
  ctx: TenantContext,
  input: CancelShortageInput
) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(cancelShortageSchema, input);

  try {
    return await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const shortage = dto.shortageId
          ? await tx.inventoryShortage.findFirst({
              where: { id: dto.shortageId, workspaceId: tenantCtx.workspaceId },
            })
          : await tx.inventoryShortage.findFirst({
              where: {
                orderItemId: dto.orderItemId!,
                workspaceId: tenantCtx.workspaceId,
              },
            });

        if (!shortage) {
          throw new DomainNotFoundError(
            "Inventory shortage was not found in this workspace",
            "SHORTAGE_NOT_FOUND"
          );
        }

        const lockedRows = await tx.$queryRaw<InventoryShortage[]>`
          SELECT
            "id", "workspaceId", "orderId", "orderItemId", "warehouseId",
            "productVariantId", "shortageQty", "resolvedQty", "status",
            "idempotencyKey", "detectedAt", "resolvedAt", "createdAt", "updatedAt"
          FROM "InventoryShortage"
          WHERE "workspaceId" = ${tenantCtx.workspaceId} AND "id" = ${shortage.id}
          FOR UPDATE
        `;
        const locked = lockedRows[0];
        if (!locked) {
          throw new DomainNotFoundError("Inventory shortage was not found in this workspace");
        }

        return cancelInventoryShortageInTx(tx, tenantCtx, locked, {
          reason: dto.reason,
        });
      })
    );
  } catch (err) {
    translateServiceError(err);
  }
}

/**
 * Lists `InventoryReservation` records for a workspace `OrderItem` in FIFO order.
 */
export async function listOrderItemReservations(
  ctx: TenantContext,
  orderItemId: string
) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const normalizedOrderItemId = requireNonEmptyId(orderItemId, "orderItemId");

  const orderItem = await prisma.orderItem.findFirst({
    where: { id: normalizedOrderItemId, workspaceId: tenantCtx.workspaceId },
    select: { id: true },
  });
  if (!orderItem) {
    throw new DomainNotFoundError(
      "Order item was not found in this workspace",
      "ORDER_ITEM_NOT_FOUND"
    );
  }

  return prisma.inventoryReservation.findMany({
    where: {
      workspaceId: tenantCtx.workspaceId,
      orderItemId: orderItem.id,
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
}

/**
 * Lists `InventoryShortage` records scoped strictly to `ctx.workspaceId` in FIFO order.
 */
export async function listVariantShortages(
  ctx: TenantContext,
  options: {
    warehouseId?: string;
    productVariantId?: string;
    statuses?: ShortageStatus[];
  } = {}
) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const warehouseId =
    options.warehouseId !== undefined
      ? requireNonEmptyId(options.warehouseId, "warehouseId")
      : undefined;
  const productVariantId =
    options.productVariantId !== undefined
      ? requireNonEmptyId(options.productVariantId, "productVariantId")
      : undefined;

  return prisma.inventoryShortage.findMany({
    where: {
      workspaceId: tenantCtx.workspaceId,
      ...(warehouseId ? { warehouseId } : {}),
      ...(productVariantId ? { productVariantId } : {}),
      ...(options.statuses && options.statuses.length > 0
        ? { status: { in: options.statuses } }
        : {}),
    },
    orderBy: [{ detectedAt: "asc" }, { id: "asc" }],
  });
}
