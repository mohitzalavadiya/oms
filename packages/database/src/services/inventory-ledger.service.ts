import { randomUUID } from "node:crypto";
import {
  Prisma,
  type InventoryBalance,
  type InventoryMovement,
  type MovementSourceType,
  type QcDisposition,
  type StockBucket,
} from "@prisma/client";
import {
  CATALOG_INVENTORY_AUDIT_ACTIONS,
  damageCorrectionInputSchema,
  damageWriteoffInputSchema,
  manualStockAdjustmentInputSchema,
  openingStockInputSchema,
  safetyStockAdjustmentInputSchema,
  stockReceiptInputSchema,
  type DamageCorrectionInput,
  type DamageWriteoffInput,
  type DerivedInventoryQuantities,
  type InventoryBalanceQuantities,
  type ManualStockAdjustmentInput,
  type OpeningStockInput,
  type SafetyStockAdjustmentInput,
  type StockReceiptInput,
} from "@oms/shared";
import { prisma } from "../client";
import {
  IdempotencyConflictError,
  createInventoryMovementIdempotencyResolver,
  withIdempotency,
  type TargetAwareIdempotencyResolver,
} from "../transactions/idempotency";
import { withSerializableRetry } from "../transactions/retry";
import type { TenantContext } from "../transactions/tenant-context";
import {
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

/**
 * Pure frozen §5.1 sellable quantity formula: `onHandQty - damagedQty`.
 */
export function computeSellableQty(balance: InventoryBalanceQuantities): number {
  return balance.onHandQty - balance.damagedQty;
}

/**
 * Pure frozen §5.1 & §6 internal reservation formula:
 * `max(0, onHandQty - damagedQty - reservedQty)`.
 * Intentionally does NOT subtract `safetyStockQty` per frozen specification.
 */
export function computeInternalReservableQty(balance: InventoryBalanceQuantities): number {
  return Math.max(0, balance.onHandQty - balance.damagedQty - balance.reservedQty);
}

/**
 * Pure frozen §5.1 marketplace-publishable quantity formula:
 * `max(0, onHandQty - damagedQty - reservedQty - safetyStockQty)`.
 */
export function computeMarketplaceAvailableQty(balance: InventoryBalanceQuantities): number {
  return Math.max(
    0,
    balance.onHandQty - balance.damagedQty - balance.reservedQty - balance.safetyStockQty
  );
}

/**
 * Attaches derived frozen inventory quantities onto a stored balance snapshot.
 */
export function toInventoryBalanceSummary<T extends InventoryBalanceQuantities>(
  balance: T
): T & DerivedInventoryQuantities {
  return {
    ...balance,
    sellableQty: computeSellableQty(balance),
    internalReservableQty: computeInternalReservableQty(balance),
    marketplaceAvailableQty: computeMarketplaceAvailableQty(balance),
  };
}

export interface AppliedMovementResult {
  movement: InventoryMovement;
  balance: InventoryBalance;
}

export interface BucketReconciliationEntry {
  stockBucket: StockBucket;
  storedQty: number;
  ledgerSumQty: number;
  discrepancyQty: number;
}

export interface InventoryReconciliationReport {
  workspaceId: string;
  warehouseId: string;
  productVariantId: string;
  hasStoredBalance: boolean;
  isReconciled: boolean;
  stored: InventoryBalanceQuantities;
  ledgerSums: InventoryBalanceQuantities;
  discrepancies: string[];
  buckets: BucketReconciliationEntry[];
}

function getBucketQuantity(balance: InventoryBalanceQuantities, stockBucket: StockBucket): number {
  switch (stockBucket) {
    case "ON_HAND":
      return balance.onHandQty;
    case "DAMAGED":
      return balance.damagedQty;
    case "RESERVED":
      return balance.reservedQty;
    case "SAFETY_STOCK":
      return balance.safetyStockQty;
  }
}

function computeNextBalanceQuantities(
  balance: InventoryBalanceQuantities,
  stockBucket: StockBucket,
  qtyDelta: number
): { beforeQty: number; afterQty: number; next: InventoryBalanceQuantities } {
  const beforeQty = getBucketQuantity(balance, stockBucket);
  const afterQty = beforeQty + qtyDelta;

  if (!Number.isSafeInteger(afterQty) || afterQty < 0) {
    throw new InvalidInventoryInvariantError(
      `Insufficient ${stockBucket} quantity: ${beforeQty} + (${qtyDelta}) cannot be negative`,
      "NEGATIVE_STOCK_BUCKET"
    );
  }

  const next: InventoryBalanceQuantities = {
    onHandQty: stockBucket === "ON_HAND" ? afterQty : balance.onHandQty,
    damagedQty: stockBucket === "DAMAGED" ? afterQty : balance.damagedQty,
    reservedQty: stockBucket === "RESERVED" ? afterQty : balance.reservedQty,
    safetyStockQty: stockBucket === "SAFETY_STOCK" ? afterQty : balance.safetyStockQty,
  };

  if (next.damagedQty > next.onHandQty) {
    throw new InvalidInventoryInvariantError(
      `Damaged quantity (${next.damagedQty}) cannot exceed on-hand physical quantity (${next.onHandQty})`,
      "DAMAGED_EXCEEDS_ON_HAND"
    );
  }

  return { beforeQty, afterQty, next };
}

/**
 * Verifies inside `tx` that every variant in `variantIds` belongs to `workspaceId`.
 */
export async function assertWorkspaceVariantsExistInTx(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  variantIds: readonly string[]
): Promise<Map<string, { id: string; workspaceId: string; isActive: boolean }>> {
  const distinctIds = [...new Set(variantIds)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if (distinctIds.length === 0) {
    return new Map();
  }

  const found = await tx.productVariant.findMany({
    where: {
      workspaceId,
      id: { in: distinctIds },
    },
    select: {
      id: true,
      workspaceId: true,
      isActive: true,
    },
  });

  if (found.length !== distinctIds.length) {
    throw new DomainNotFoundError(
      "Product variant was not found in this workspace",
      "VARIANT_NOT_FOUND"
    );
  }

  return new Map(found.map((v) => [v.id, v]));
}

/**
 * Zero-initializes missing `InventoryBalance` rows (`0, 0, 0, 0`) and acquires
 * `FOR UPDATE` locks strictly ordered by `productVariantId ASC` to prevent AB-BA deadlocks.
 */
export async function ensureAndLockInventoryBalancesInTx(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  warehouseId: string,
  variantIds: readonly string[]
): Promise<Map<string, InventoryBalance>> {
  const distinctSorted = [...new Set(variantIds)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if (distinctSorted.length === 0) {
    return new Map();
  }

  await assertWorkspaceVariantsExistInTx(tx, workspaceId, distinctSorted);

  for (const productVariantId of distinctSorted) {
    const newId = `ib_${randomUUID().replaceAll("-", "")}`;
    await tx.$executeRaw`
      INSERT INTO "InventoryBalance" (
        "id", "workspaceId", "warehouseId", "productVariantId",
        "onHandQty", "damagedQty", "reservedQty", "safetyStockQty",
        "createdAt", "updatedAt"
      )
      VALUES (
        ${newId}, ${workspaceId}, ${warehouseId}, ${productVariantId},
        0, 0, 0, 0,
        NOW(), NOW()
      )
      ON CONFLICT ("warehouseId", "productVariantId") DO NOTHING
    `;
  }

  const lockedRows = await tx.$queryRaw<InventoryBalance[]>`
    SELECT
      "id",
      "workspaceId",
      "warehouseId",
      "productVariantId",
      "onHandQty",
      "damagedQty",
      "reservedQty",
      "safetyStockQty",
      "createdAt",
      "updatedAt"
    FROM "InventoryBalance"
    WHERE "workspaceId" = ${workspaceId}
      AND "warehouseId" = ${warehouseId}
      AND "productVariantId" = ANY(${distinctSorted}::text[])
    ORDER BY "productVariantId" ASC
    FOR UPDATE
  `;

  if (lockedRows.length !== distinctSorted.length) {
    throw new DomainNotFoundError(
      "Unable to lock workspace inventory balance for variant",
      "INVENTORY_BALANCE_LOCK_MISSING"
    );
  }

  return new Map(lockedRows.map((row) => [row.productVariantId, row]));
}

/**
 * Convenience single-variant wrapper ensuring `(0, 0, 0, 0)` initialization and `FOR UPDATE` lock.
 */
export async function ensureAndLockInventoryBalanceInTx(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  warehouseId: string,
  productVariantId: string
): Promise<InventoryBalance> {
  const map = await ensureAndLockInventoryBalancesInTx(tx, workspaceId, warehouseId, [
    productVariantId,
  ]);
  const balance = map.get(productVariantId);
  if (!balance) {
    throw new DomainNotFoundError(
      "Unable to lock workspace inventory balance",
      "INVENTORY_BALANCE_LOCK_MISSING"
    );
  }
  return balance;
}

export interface ApplyLockedMovementParams {
  warehouseId: string;
  productVariantId: string;
  stockBucket: StockBucket;
  qtyDelta: number;
  sourceEventType: MovementSourceType;
  sourceEntityType: string;
  sourceEntityId: string;
  sourceEventId: string;
  idempotencyKey: string;
  notes?: string | null;
}

/**
 * Atomically updates a locked `InventoryBalance` bucket and inserts an append-only
 * `InventoryMovement` row in the same database transaction.
 */
export async function applyLockedBucketMovementInTx(
  tx: Prisma.TransactionClient,
  tenantCtx: TenantContext,
  lockedBalance: InventoryBalance,
  params: ApplyLockedMovementParams
): Promise<AppliedMovementResult> {
  const verifiedCtx = requireServiceTenantContext(tenantCtx);

  if (!Number.isSafeInteger(params.qtyDelta) || params.qtyDelta === 0) {
    throw new DomainValidationError("qtyDelta must be a non-zero safe integer");
  }
  if (
    lockedBalance.workspaceId !== verifiedCtx.workspaceId ||
    lockedBalance.warehouseId !== params.warehouseId ||
    lockedBalance.productVariantId !== params.productVariantId
  ) {
    throw new InvalidInventoryInvariantError(
      "Locked inventory balance does not match movement workspace, warehouse, and variant",
      "BALANCE_IDENTITY_MISMATCH"
    );
  }

  const { beforeQty, afterQty, next } = computeNextBalanceQuantities(
    lockedBalance,
    params.stockBucket,
    params.qtyDelta
  );

  const updatedBalance = await tx.inventoryBalance.update({
    where: {
      workspaceId_id: {
        workspaceId: verifiedCtx.workspaceId,
        id: lockedBalance.id,
      },
    },
    data: {
      onHandQty: next.onHandQty,
      damagedQty: next.damagedQty,
      reservedQty: next.reservedQty,
      safetyStockQty: next.safetyStockQty,
    },
  });

  const movement = await tx.inventoryMovement.create({
    data: {
      workspaceId: verifiedCtx.workspaceId,
      warehouseId: params.warehouseId,
      productVariantId: params.productVariantId,
      stockBucket: params.stockBucket,
      qtyDelta: params.qtyDelta,
      beforeQty,
      afterQty,
      sourceEventType: params.sourceEventType,
      sourceEntityType: params.sourceEntityType,
      sourceEntityId: params.sourceEntityId,
      sourceEventId: params.sourceEventId,
      idempotencyKey: params.idempotencyKey,
      notes: params.notes ?? null,
      actorId: verifiedCtx.actorId,
    },
  });

  return { movement, balance: updatedBalance };
}

/**
 * Ensures a zero-initialized `InventoryBalance` (`0,0,0,0`) exists for a verified
 * workspace warehouse + product variant without mutating stock quantities.
 */
export async function ensureInventoryBalance(
  ctx: TenantContext,
  input: { warehouseId?: string; productVariantId: string }
) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const variantId = requireNonEmptyId(input?.productVariantId, "productVariantId");
  const requestedWarehouseId =
    input?.warehouseId !== undefined
      ? requireNonEmptyId(input.warehouseId, "warehouseId")
      : undefined;

  try {
    return await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const warehouse = await resolveWorkspaceWarehouseInTx(
          tx,
          tenantCtx.workspaceId,
          requestedWarehouseId
        );
        const balance = await ensureAndLockInventoryBalanceInTx(
          tx,
          tenantCtx.workspaceId,
          warehouse.id,
          variantId
        );
        return toInventoryBalanceSummary(balance);
      })
    );
  } catch (err) {
    translateServiceError(err);
  }
}

export interface MovementEquivalenceTarget {
  workspaceId: string;
  warehouseId: string;
  productVariantId: string;
  stockBucket: string;
  qtyDelta: number;
  sourceEventType: string;
  sourceEntityType: string;
  sourceEntityId: string;
  sourceEventId: string;
  idempotencyKey: string;
}

export interface DualMovementResolvedRecord extends InventoryMovement {
  __companionMovement: InventoryMovement | null;
}

/**
 * Checks inside an active, locked transaction whether an idempotent movement record
 * has already committed. Throws 409 `IdempotencyConflictError` if identity/payload
 * differs, or returns the existing record so callers skip redundant mutations and
 * avoid false insufficient-stock rejections on zero-headroom retries.
 */
export async function findEquivalentMovementInActiveTx<
  TRecord extends InventoryMovement,
  TExpected,
>(
  expected: TExpected,
  isEquivalent: (existing: TRecord, req: TExpected) => boolean,
  findExistingInActiveTx: (req: TExpected) => Promise<TRecord | null>
): Promise<TRecord | null> {
  const existing = await findExistingInActiveTx(expected);
  if (!existing) {
    return null;
  }
  if (!isEquivalent(existing, expected)) {
    throw new IdempotencyConflictError(
      "INVENTORY_MOVEMENT",
      "Existing record does not match expected workspace, record identity, or canonical payload"
    );
  }
  return existing;
}

/**
 * Builds an idempotency resolver and active-tx lookup pair for operations that
 * atomically emit a primary `InventoryMovement` plus one mandatory companion movement
 * (e.g. `DAMAGE_WRITEOFF` or `SHIPMENT_DISPATCH` affecting two buckets).
 */
export function buildDualMovementIdempotencyHelper<
  TExpected extends MovementEquivalenceTarget,
>(expectedCompanion: MovementEquivalenceTarget): {
  resolver: TargetAwareIdempotencyResolver<DualMovementResolvedRecord, TExpected>;
  findUsing: (
    db: Pick<Prisma.TransactionClient, "inventoryMovement">,
    req: TExpected
  ) => Promise<DualMovementResolvedRecord | null>;
} {
  const baseResolver = createInventoryMovementIdempotencyResolver<
    InventoryMovement,
    TExpected
  >({
    findExistingOutsideTx: (req) =>
      prisma.inventoryMovement.findUnique({
        where: { idempotencyKey: req.idempotencyKey },
      }),
  });

  const findUsing = async (
    db: Pick<Prisma.TransactionClient, "inventoryMovement">,
    req: TExpected
  ): Promise<DualMovementResolvedRecord | null> => {
    const primary = await db.inventoryMovement.findUnique({
      where: { idempotencyKey: req.idempotencyKey },
    });
    if (!primary) {
      return null;
    }
    const companion = await db.inventoryMovement.findUnique({
      where: { idempotencyKey: expectedCompanion.idempotencyKey },
    });
    return {
      ...primary,
      __companionMovement: companion,
    };
  };

  const resolver: TargetAwareIdempotencyResolver<DualMovementResolvedRecord, TExpected> = {
    targetKind: baseResolver.targetKind,
    prismaModelName: baseResolver.prismaModelName,
    qualifiedConstraintTargets: baseResolver.qualifiedConstraintTargets,
    modelScopedFieldTargets: baseResolver.modelScopedFieldTargets,
    findExisting: (req) => findUsing(prisma, req),
    isEquivalent(existing, req) {
      if (!baseResolver.isEquivalent(existing, req)) {
        return false;
      }
      if (!existing.__companionMovement) {
        return false;
      }
      return baseResolver.isEquivalent(existing.__companionMovement, {
        ...req,
        ...expectedCompanion,
      });
    },
  };

  return { resolver, findUsing };
}

async function runSingleBucketLedgerOperation(
  ctx: TenantContext,
  config: {
    warehouseId?: string;
    productVariantId: string;
    stockBucket: StockBucket;
    qtyDelta: number;
    sourceEventType: MovementSourceType;
    sourceEntityType: string;
    sourceEntityId: string;
    sourceEventId: string;
    idempotencyKey: string;
    notes?: string | null;
  }
) {
  const tenantCtx = requireServiceTenantContext(ctx);

  try {
    const resolvedMeta = await prisma.$transaction(async (tx) => {
      const warehouse = await resolveWorkspaceWarehouseInTx(
        tx,
        tenantCtx.workspaceId,
        config.warehouseId
      );
      await assertWorkspaceVariantsExistInTx(tx, tenantCtx.workspaceId, [
        config.productVariantId,
      ]);
      return { warehouseId: warehouse.id };
    });

    const expected = {
      workspaceId: tenantCtx.workspaceId,
      warehouseId: resolvedMeta.warehouseId,
      productVariantId: config.productVariantId,
      stockBucket: config.stockBucket,
      qtyDelta: config.qtyDelta,
      sourceEventType: config.sourceEventType,
      sourceEntityType: config.sourceEntityType,
      sourceEntityId: config.sourceEntityId,
      sourceEventId: config.sourceEventId,
      idempotencyKey: config.idempotencyKey,
    };

    const findByKey = (
      db: Pick<Prisma.TransactionClient, "inventoryMovement">,
      req: typeof expected
    ) =>
      db.inventoryMovement.findUnique({
        where: { idempotencyKey: req.idempotencyKey },
      });

    const resolver = createInventoryMovementIdempotencyResolver<
      InventoryMovement,
      typeof expected
    >({
      findExistingOutsideTx: (req) => findByKey(prisma, req),
    });

    let inTxIdempotent = false;

    const exec = await withIdempotency({
      expected,
      resolver,
      executeTransaction: () =>
        withSerializableRetry(() =>
          prisma.$transaction(async (tx) => {
            inTxIdempotent = false;
            const warehouse = await resolveWorkspaceWarehouseInTx(
              tx,
              tenantCtx.workspaceId,
              resolvedMeta.warehouseId
            );
            const lockedBalance = await ensureAndLockInventoryBalanceInTx(
              tx,
              tenantCtx.workspaceId,
              warehouse.id,
              config.productVariantId
            );

            const existingInTx = await findEquivalentMovementInActiveTx(
              expected,
              resolver.isEquivalent,
              (req) => findByKey(tx, req)
            );
            if (existingInTx) {
              inTxIdempotent = true;
              return existingInTx;
            }

            const { movement, balance } = await applyLockedBucketMovementInTx(
              tx,
              tenantCtx,
              lockedBalance,
              {
                warehouseId: warehouse.id,
                productVariantId: config.productVariantId,
                stockBucket: config.stockBucket,
                qtyDelta: config.qtyDelta,
                sourceEventType: config.sourceEventType,
                sourceEntityType: config.sourceEntityType,
                sourceEntityId: config.sourceEntityId,
                sourceEventId: config.sourceEventId,
                idempotencyKey: config.idempotencyKey,
                notes: config.notes,
              }
            );

            await recordServiceAuditEvent(tx, {
              context: tenantCtx,
              action: CATALOG_INVENTORY_AUDIT_ACTIONS.INVENTORY_MOVEMENT_RECORDED,
              resource: "InventoryMovement",
              resourceId: movement.id,
              metadata: {
                warehouseId: warehouse.id,
                productVariantId: config.productVariantId,
                stockBucket: config.stockBucket,
                qtyDelta: config.qtyDelta,
                beforeQty: movement.beforeQty,
                afterQty: movement.afterQty,
                sourceEventType: config.sourceEventType,
                onHandQty: balance.onHandQty,
                damagedQty: balance.damagedQty,
                reservedQty: balance.reservedQty,
                safetyStockQty: balance.safetyStockQty,
              },
            });

            return movement;
          })
        ),
    });

    const latestBalance = await prisma.inventoryBalance.findUnique({
      where: {
        warehouseId_productVariantId: {
          warehouseId: resolvedMeta.warehouseId,
          productVariantId: config.productVariantId,
        },
      },
    });
    if (!latestBalance || latestBalance.workspaceId !== tenantCtx.workspaceId) {
      throw new DomainNotFoundError("Inventory balance not found in workspace");
    }

    return {
      idempotent: exec.idempotent || inTxIdempotent,
      movement: exec.record,
      balance: toInventoryBalanceSummary(latestBalance),
    };
  } catch (err) {
    translateServiceError(err);
  }
}

interface OpeningStockResolvedRecord extends InventoryMovement {
  __companionSafetyMovement: InventoryMovement | null;
}

/**
 * Imports initial stock exclusively via append-only `OPENING_STOCK` (`ON_HAND +qty`)
 * and optional `SAFETY_STOCK_ADJUSTMENT` (`SAFETY_STOCK +qty`) inside a single
 * idempotent PostgreSQL transaction (per frozen §5.1 Worked Example 1).
 */
export async function importOpeningStock(
  ctx: TenantContext,
  input: OpeningStockInput
) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(openingStockInputSchema, input);
  const safetyQty = dto.safetyStockQty ?? 0;

  try {
    const resolvedMeta = await prisma.$transaction(async (tx) => {
      const warehouse = await resolveWorkspaceWarehouseInTx(
        tx,
        tenantCtx.workspaceId,
        dto.warehouseId
      );
      await assertWorkspaceVariantsExistInTx(tx, tenantCtx.workspaceId, [dto.productVariantId]);
      return { warehouseId: warehouse.id };
    });

    const safetyIdempotencyKey = `${dto.idempotencyKey}:safety_stock`;
    const sourceEventId = dto.sourceEventId ?? dto.idempotencyKey;

    const expected = {
      workspaceId: tenantCtx.workspaceId,
      warehouseId: resolvedMeta.warehouseId,
      productVariantId: dto.productVariantId,
      stockBucket: "ON_HAND" as StockBucket,
      qtyDelta: dto.onHandQty,
      sourceEventType: "OPENING_STOCK" as MovementSourceType,
      sourceEntityType: "OpeningStockImport",
      sourceEntityId: dto.productVariantId,
      sourceEventId,
      idempotencyKey: dto.idempotencyKey,
      expectedSafetyStockQty: safetyQty,
    };

    const findOpeningUsing = async (
      db: Pick<Prisma.TransactionClient, "inventoryMovement">,
      req: typeof expected
    ): Promise<OpeningStockResolvedRecord | null> => {
      const primary = await db.inventoryMovement.findUnique({
        where: { idempotencyKey: req.idempotencyKey },
      });
      if (!primary) return null;
      const companion = await db.inventoryMovement.findUnique({
        where: { idempotencyKey: `${req.idempotencyKey}:safety_stock` },
      });
      return {
        ...primary,
        __companionSafetyMovement: companion,
      };
    };

    const baseResolver = createInventoryMovementIdempotencyResolver<
      InventoryMovement,
      typeof expected
    >({
      findExistingOutsideTx: (req) =>
        prisma.inventoryMovement.findUnique({
          where: { idempotencyKey: req.idempotencyKey },
        }),
    });

    const openingResolver: TargetAwareIdempotencyResolver<
      OpeningStockResolvedRecord,
      typeof expected
    > = {
      targetKind: baseResolver.targetKind,
      prismaModelName: baseResolver.prismaModelName,
      qualifiedConstraintTargets: baseResolver.qualifiedConstraintTargets,
      modelScopedFieldTargets: baseResolver.modelScopedFieldTargets,
      findExisting: (req) => findOpeningUsing(prisma, req),
      isEquivalent(existing, req) {
        if (!baseResolver.isEquivalent(existing, req)) {
          return false;
        }
        const companion = existing.__companionSafetyMovement;
        if (req.expectedSafetyStockQty === 0) {
          return companion === null;
        }
        if (!companion) {
          return false;
        }
        return baseResolver.isEquivalent(companion, {
          ...req,
          stockBucket: "SAFETY_STOCK",
          qtyDelta: req.expectedSafetyStockQty,
          sourceEventType: "SAFETY_STOCK_ADJUSTMENT",
          sourceEntityType: "OpeningStockImport",
          sourceEntityId: req.sourceEntityId,
          sourceEventId: req.sourceEventId,
          idempotencyKey: `${req.idempotencyKey}:safety_stock`,
        });
      },
    };

    let inTxIdempotent = false;

    const exec = await withIdempotency({
      expected,
      resolver: openingResolver,
      executeTransaction: () =>
        withSerializableRetry(() =>
          prisma.$transaction(async (tx) => {
            inTxIdempotent = false;
            const warehouse = await resolveWorkspaceWarehouseInTx(
              tx,
              tenantCtx.workspaceId,
              resolvedMeta.warehouseId
            );
            let lockedBalance = await ensureAndLockInventoryBalanceInTx(
              tx,
              tenantCtx.workspaceId,
              warehouse.id,
              dto.productVariantId
            );

            const existingInTx = await findEquivalentMovementInActiveTx(
              expected,
              openingResolver.isEquivalent,
              (req) => findOpeningUsing(tx, req)
            );
            if (existingInTx) {
              inTxIdempotent = true;
              return existingInTx;
            }

            if (safetyQty === 0) {
              const conflictingCompanion = await tx.inventoryMovement.findUnique({
                where: { idempotencyKey: safetyIdempotencyKey },
                select: { id: true },
              });
              if (conflictingCompanion) {
                throw new IdempotencyConflictError(
                  "INVENTORY_MOVEMENT",
                  "Companion safety-stock idempotency key is already in use"
                );
              }
            }

            const primaryResult = await applyLockedBucketMovementInTx(
              tx,
              tenantCtx,
              lockedBalance,
              {
                warehouseId: warehouse.id,
                productVariantId: dto.productVariantId,
                stockBucket: "ON_HAND",
                qtyDelta: dto.onHandQty,
                sourceEventType: "OPENING_STOCK",
                sourceEntityType: "OpeningStockImport",
                sourceEntityId: dto.productVariantId,
                sourceEventId,
                idempotencyKey: dto.idempotencyKey,
                notes: dto.notes,
              }
            );
            lockedBalance = primaryResult.balance;

            let safetyMovement: InventoryMovement | null = null;
            if (safetyQty > 0) {
              const safetyResult = await applyLockedBucketMovementInTx(
                tx,
                tenantCtx,
                lockedBalance,
                {
                  warehouseId: warehouse.id,
                  productVariantId: dto.productVariantId,
                  stockBucket: "SAFETY_STOCK",
                  qtyDelta: safetyQty,
                  sourceEventType: "SAFETY_STOCK_ADJUSTMENT",
                  sourceEntityType: "OpeningStockImport",
                  sourceEntityId: dto.productVariantId,
                  sourceEventId,
                  idempotencyKey: safetyIdempotencyKey,
                  notes: dto.notes,
                }
              );
              safetyMovement = safetyResult.movement;
              lockedBalance = safetyResult.balance;
            }

            await recordServiceAuditEvent(tx, {
              context: tenantCtx,
              action: CATALOG_INVENTORY_AUDIT_ACTIONS.INVENTORY_MOVEMENT_RECORDED,
              resource: "InventoryMovement",
              resourceId: primaryResult.movement.id,
              metadata: {
                warehouseId: warehouse.id,
                productVariantId: dto.productVariantId,
                openingOnHandQty: dto.onHandQty,
                safetyStockQty: safetyQty,
                safetyMovementId: safetyMovement?.id ?? null,
                sourceEventType: "OPENING_STOCK",
              },
            });

            return {
              ...primaryResult.movement,
              __companionSafetyMovement: safetyMovement,
            };
          })
        ),
    });

    const { __companionSafetyMovement, ...openingMovement } = exec.record;
    if (safetyQty > 0 && !__companionSafetyMovement) {
      throw new IdempotencyConflictError(
        "INVENTORY_MOVEMENT",
        "Missing companion safety-stock movement for opening stock operation"
      );
    }
    if (safetyQty === 0 && __companionSafetyMovement !== null) {
      throw new IdempotencyConflictError(
        "INVENTORY_MOVEMENT",
        "Unexpected companion safety-stock movement exists for zero-safety-stock request"
      );
    }

    const latestBalance = await prisma.inventoryBalance.findUnique({
      where: {
        warehouseId_productVariantId: {
          warehouseId: resolvedMeta.warehouseId,
          productVariantId: dto.productVariantId,
        },
      },
    });
    if (!latestBalance || latestBalance.workspaceId !== tenantCtx.workspaceId) {
      throw new DomainNotFoundError("Inventory balance not found in workspace");
    }

    return {
      idempotent: exec.idempotent || inTxIdempotent,
      openingMovement: openingMovement as InventoryMovement,
      safetyStockMovement: __companionSafetyMovement,
      balance: toInventoryBalanceSummary(latestBalance),
    };
  } catch (err) {
    translateServiceError(err);
  }
}

/**
 * Records positive physical stock receipt (`ON_HAND +qty`) atomically with idempotency.
 */
export async function recordStockReceipt(
  ctx: TenantContext,
  input: StockReceiptInput
) {
  const dto = await validateServiceDto(stockReceiptInputSchema, input);
  return runSingleBucketLedgerOperation(ctx, {
    warehouseId: dto.warehouseId,
    productVariantId: dto.productVariantId,
    stockBucket: "ON_HAND",
    qtyDelta: dto.qty,
    sourceEventType: "STOCK_RECEIPT",
    sourceEntityType: dto.sourceEntityType ?? "StockReceipt",
    sourceEntityId: dto.sourceEntityId ?? dto.productVariantId,
    sourceEventId: dto.sourceEventId ?? dto.idempotencyKey,
    idempotencyKey: dto.idempotencyKey,
    notes: dto.notes,
  });
}

/**
 * Records signed non-zero manual adjustment to physical `ON_HAND` stock.
 */
export async function recordManualStockAdjustment(
  ctx: TenantContext,
  input: ManualStockAdjustmentInput
) {
  const dto = await validateServiceDto(manualStockAdjustmentInputSchema, input);
  return runSingleBucketLedgerOperation(ctx, {
    warehouseId: dto.warehouseId,
    productVariantId: dto.productVariantId,
    stockBucket: "ON_HAND",
    qtyDelta: dto.qtyDelta,
    sourceEventType: "MANUAL_ADJUSTMENT",
    sourceEntityType: dto.sourceEntityType ?? "ManualAdjustment",
    sourceEntityId: dto.sourceEntityId ?? dto.productVariantId,
    sourceEventId: dto.sourceEventId ?? dto.idempotencyKey,
    idempotencyKey: dto.idempotencyKey,
    notes: dto.notes,
  });
}

/**
 * Adjusts `DAMAGED` sub-bucket on existing shelf inventory without altering physical
 * `ON_HAND` count (per §5.1 Worked Example 7), keeping `0 <= damagedQty <= onHandQty`.
 */
export async function recordDamageCorrection(
  ctx: TenantContext,
  input: DamageCorrectionInput
) {
  const dto = await validateServiceDto(damageCorrectionInputSchema, input);
  return runSingleBucketLedgerOperation(ctx, {
    warehouseId: dto.warehouseId,
    productVariantId: dto.productVariantId,
    stockBucket: "DAMAGED",
    qtyDelta: dto.qtyDelta,
    sourceEventType: "DAMAGE_CORRECTION",
    sourceEntityType: dto.sourceEntityType ?? "DamageCorrection",
    sourceEntityId: dto.sourceEntityId ?? dto.productVariantId,
    sourceEventId: dto.sourceEventId ?? dto.idempotencyKey,
    idempotencyKey: dto.idempotencyKey,
    notes: dto.notes,
  });
}

/**
 * Permanently writes off `qty` damaged units by decrementing `DAMAGED` first and
 * `ON_HAND` second inside one transaction (maintaining `damagedQty <= onHandQty`).
 */
export async function recordDamageWriteoff(
  ctx: TenantContext,
  input: DamageWriteoffInput
) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(damageWriteoffInputSchema, input);

  try {
    const resolvedMeta = await prisma.$transaction(async (tx) => {
      const warehouse = await resolveWorkspaceWarehouseInTx(
        tx,
        tenantCtx.workspaceId,
        dto.warehouseId
      );
      await assertWorkspaceVariantsExistInTx(tx, tenantCtx.workspaceId, [dto.productVariantId]);
      return { warehouseId: warehouse.id };
    });

    const sourceEntityType = dto.sourceEntityType ?? "DamageWriteoff";
    const sourceEntityId = dto.sourceEntityId ?? dto.productVariantId;
    const sourceEventId = dto.sourceEventId ?? dto.idempotencyKey;
    const onHandKey = `${dto.idempotencyKey}:on_hand`;

    const expected = {
      workspaceId: tenantCtx.workspaceId,
      warehouseId: resolvedMeta.warehouseId,
      productVariantId: dto.productVariantId,
      stockBucket: "DAMAGED" as const,
      qtyDelta: -dto.qty,
      sourceEventType: "DAMAGE_WRITEOFF" as const,
      sourceEntityType,
      sourceEntityId,
      sourceEventId,
      idempotencyKey: dto.idempotencyKey,
    };

    const { resolver, findUsing } = buildDualMovementIdempotencyHelper<typeof expected>({
      ...expected,
      stockBucket: "ON_HAND",
      idempotencyKey: onHandKey,
    });

    let inTxIdempotent = false;

    const exec = await withIdempotency({
      expected,
      resolver,
      executeTransaction: () =>
        withSerializableRetry(() =>
          prisma.$transaction(async (tx) => {
            inTxIdempotent = false;
            const warehouse = await resolveWorkspaceWarehouseInTx(
              tx,
              tenantCtx.workspaceId,
              resolvedMeta.warehouseId
            );
            let lockedBalance = await ensureAndLockInventoryBalanceInTx(
              tx,
              tenantCtx.workspaceId,
              warehouse.id,
              dto.productVariantId
            );

            const existingInTx = await findEquivalentMovementInActiveTx(
              expected,
              resolver.isEquivalent,
              (req) => findUsing(tx, req)
            );
            if (existingInTx) {
              inTxIdempotent = true;
              return existingInTx;
            }

            const damagedRes = await applyLockedBucketMovementInTx(
              tx,
              tenantCtx,
              lockedBalance,
              {
                warehouseId: warehouse.id,
                productVariantId: dto.productVariantId,
                stockBucket: "DAMAGED",
                qtyDelta: -dto.qty,
                sourceEventType: "DAMAGE_WRITEOFF",
                sourceEntityType,
                sourceEntityId,
                sourceEventId,
                idempotencyKey: dto.idempotencyKey,
                notes: dto.notes,
              }
            );
            lockedBalance = damagedRes.balance;

            const onHandRes = await applyLockedBucketMovementInTx(
              tx,
              tenantCtx,
              lockedBalance,
              {
                warehouseId: warehouse.id,
                productVariantId: dto.productVariantId,
                stockBucket: "ON_HAND",
                qtyDelta: -dto.qty,
                sourceEventType: "DAMAGE_WRITEOFF",
                sourceEntityType,
                sourceEntityId,
                sourceEventId,
                idempotencyKey: onHandKey,
                notes: dto.notes,
              }
            );
            lockedBalance = onHandRes.balance;

            await recordServiceAuditEvent(tx, {
              context: tenantCtx,
              action: CATALOG_INVENTORY_AUDIT_ACTIONS.INVENTORY_MOVEMENT_RECORDED,
              resource: "InventoryMovement",
              resourceId: damagedRes.movement.id,
              metadata: {
                warehouseId: warehouse.id,
                productVariantId: dto.productVariantId,
                sourceEventType: "DAMAGE_WRITEOFF",
                writeoffQty: dto.qty,
                onHandMovementId: onHandRes.movement.id,
                onHandQty: lockedBalance.onHandQty,
                damagedQty: lockedBalance.damagedQty,
              },
            });

            return {
              ...damagedRes.movement,
              __companionMovement: onHandRes.movement,
            };
          })
        ),
    });

    const { __companionMovement, ...damagedMovement } = exec.record;
    const onHandMovement =
      __companionMovement ??
      (await prisma.inventoryMovement.findUnique({
        where: { idempotencyKey: onHandKey },
      }));
    if (!onHandMovement) {
      throw new IdempotencyConflictError(
        "INVENTORY_MOVEMENT",
        "Missing companion ON_HAND writeoff movement"
      );
    }

    const latestBalance = await prisma.inventoryBalance.findUnique({
      where: {
        warehouseId_productVariantId: {
          warehouseId: resolvedMeta.warehouseId,
          productVariantId: dto.productVariantId,
        },
      },
    });
    if (!latestBalance || latestBalance.workspaceId !== tenantCtx.workspaceId) {
      throw new DomainNotFoundError("Inventory balance not found in workspace");
    }

    return {
      idempotent: exec.idempotent || inTxIdempotent,
      damagedMovement: damagedMovement as InventoryMovement,
      onHandMovement,
      balance: toInventoryBalanceSummary(latestBalance),
    };
  } catch (err) {
    translateServiceError(err);
  }
}

/**
 * Adjusts logical marketplace-withholding `SAFETY_STOCK` without reducing physical `onHandQty`
 * or `internalReservableQty` (per frozen §5.1 & §6).
 */
export async function adjustSafetyStock(
  ctx: TenantContext,
  input: SafetyStockAdjustmentInput
) {
  const dto = await validateServiceDto(safetyStockAdjustmentInputSchema, input);
  return runSingleBucketLedgerOperation(ctx, {
    warehouseId: dto.warehouseId,
    productVariantId: dto.productVariantId,
    stockBucket: "SAFETY_STOCK",
    qtyDelta: dto.qtyDelta,
    sourceEventType: "SAFETY_STOCK_ADJUSTMENT",
    sourceEntityType: dto.sourceEntityType ?? "SafetyStockAdjustment",
    sourceEntityId: dto.sourceEntityId ?? dto.productVariantId,
    sourceEventId: dto.sourceEventId ?? dto.idempotencyKey,
    idempotencyKey: dto.idempotencyKey,
    notes: dto.notes,
  });
}

/**
 * Reads current balance and derived quantities (`sellableQty`, `internalReservableQty`,
 * `marketplaceAvailableQty`) scoped strictly to `ctx.workspaceId`.
 */
export async function getInventoryBalance(
  ctx: TenantContext,
  input: { warehouseId?: string; productVariantId: string }
) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const variantId = requireNonEmptyId(input?.productVariantId, "productVariantId");
  const requestedWarehouseId =
    input?.warehouseId !== undefined
      ? requireNonEmptyId(input.warehouseId, "warehouseId")
      : undefined;

  const warehouse = await prisma.warehouse.findUnique({
    where: { workspaceId: tenantCtx.workspaceId },
  });
  if (!warehouse || (requestedWarehouseId !== undefined && warehouse.id !== requestedWarehouseId)) {
    throw new DomainNotFoundError("Warehouse was not found in this workspace");
  }

  const variant = await prisma.productVariant.findFirst({
    where: { id: variantId, workspaceId: tenantCtx.workspaceId },
    select: { id: true },
  });
  if (!variant) {
    throw new DomainNotFoundError("Product variant not found in workspace");
  }

  const balance = await prisma.inventoryBalance.findUnique({
    where: {
      warehouseId_productVariantId: {
        warehouseId: warehouse.id,
        productVariantId: variant.id,
      },
    },
  });

  if (!balance) {
    return toInventoryBalanceSummary({
      id: null as string | null,
      workspaceId: tenantCtx.workspaceId,
      warehouseId: warehouse.id,
      productVariantId: variant.id,
      onHandQty: 0,
      damagedQty: 0,
      reservedQty: 0,
      safetyStockQty: 0,
    });
  }

  return toInventoryBalanceSummary(balance);
}

/**
 * Append-only read query for workspace `InventoryMovement` history.
 */
export async function listInventoryMovements(
  ctx: TenantContext,
  options: {
    warehouseId?: string;
    productVariantId?: string;
    stockBucket?: StockBucket;
    limit?: number;
  } = {}
) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const take = Math.min(Math.max(options.limit ?? 100, 1), 500);
  const warehouseId =
    options.warehouseId !== undefined
      ? requireNonEmptyId(options.warehouseId, "warehouseId")
      : undefined;
  const productVariantId =
    options.productVariantId !== undefined
      ? requireNonEmptyId(options.productVariantId, "productVariantId")
      : undefined;

  return prisma.inventoryMovement.findMany({
    where: {
      workspaceId: tenantCtx.workspaceId,
      ...(warehouseId ? { warehouseId } : {}),
      ...(productVariantId ? { productVariantId } : {}),
      ...(options.stockBucket ? { stockBucket: options.stockBucket } : {}),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take,
  });
}

/**
 * Read-only non-destructive reconciliation per frozen §5.1 Rules 3-4:
 * independently sums `InventoryMovement` rows per `stockBucket`, compares each
 * stored `InventoryBalance` column, flags negative/invalid totals, and never mutates data.
 */
export async function reconcileInventoryBalance(
  ctx: TenantContext,
  input: { warehouseId?: string; productVariantId: string }
): Promise<InventoryReconciliationReport> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const variantId = requireNonEmptyId(input?.productVariantId, "productVariantId");
  const requestedWarehouseId =
    input?.warehouseId !== undefined
      ? requireNonEmptyId(input.warehouseId, "warehouseId")
      : undefined;

  const warehouse = await prisma.warehouse.findUnique({
    where: { workspaceId: tenantCtx.workspaceId },
    select: { id: true },
  });
  if (!warehouse || (requestedWarehouseId !== undefined && warehouse.id !== requestedWarehouseId)) {
    throw new DomainNotFoundError("Warehouse was not found in this workspace");
  }

  const variant = await prisma.productVariant.findFirst({
    where: { id: variantId, workspaceId: tenantCtx.workspaceId },
    select: { id: true },
  });
  if (!variant) {
    throw new DomainNotFoundError("Product variant not found in workspace");
  }

  const storedRow = await prisma.inventoryBalance.findUnique({
    where: {
      warehouseId_productVariantId: {
        warehouseId: warehouse.id,
        productVariantId: variant.id,
      },
    },
  });

  const bucketAggs = await prisma.inventoryMovement.groupBy({
    by: ["stockBucket"],
    where: {
      workspaceId: tenantCtx.workspaceId,
      warehouseId: warehouse.id,
      productVariantId: variant.id,
    },
    _sum: {
      qtyDelta: true,
    },
  });

  const sumByBucket = new Map<StockBucket, number>(
    bucketAggs.map((row) => [row.stockBucket, row._sum.qtyDelta ?? 0])
  );

  const stored: InventoryBalanceQuantities = storedRow
    ? {
        onHandQty: storedRow.onHandQty,
        damagedQty: storedRow.damagedQty,
        reservedQty: storedRow.reservedQty,
        safetyStockQty: storedRow.safetyStockQty,
      }
    : {
        onHandQty: 0,
        damagedQty: 0,
        reservedQty: 0,
        safetyStockQty: 0,
      };

  const ledgerSums: InventoryBalanceQuantities = {
    onHandQty: sumByBucket.get("ON_HAND") ?? 0,
    damagedQty: sumByBucket.get("DAMAGED") ?? 0,
    reservedQty: sumByBucket.get("RESERVED") ?? 0,
    safetyStockQty: sumByBucket.get("SAFETY_STOCK") ?? 0,
  };

  const bucketOrder: StockBucket[] = ["ON_HAND", "DAMAGED", "RESERVED", "SAFETY_STOCK"];
  const discrepancies: string[] = [];
  const buckets: BucketReconciliationEntry[] = bucketOrder.map((stockBucket) => {
    const s = getBucketQuantity(stored, stockBucket);
    const l = getBucketQuantity(ledgerSums, stockBucket);
    const discrepancyQty = s - l;
    if (l < 0) {
      discrepancies.push(`Negative ledger sum detected for ${stockBucket}: ${l}`);
    }
    if (discrepancyQty !== 0) {
      discrepancies.push(`Bucket mismatch on ${stockBucket}: stored=${s}, ledgerSum=${l}`);
    }
    return {
      stockBucket,
      storedQty: s,
      ledgerSumQty: l,
      discrepancyQty,
    };
  });

  if (ledgerSums.damagedQty > ledgerSums.onHandQty) {
    discrepancies.push(
      `Ledger damaged sum (${ledgerSums.damagedQty}) exceeds on-hand sum (${ledgerSums.onHandQty})`
    );
  }

  return {
    workspaceId: tenantCtx.workspaceId,
    warehouseId: warehouse.id,
    productVariantId: variant.id,
    hasStoredBalance: Boolean(storedRow),
    isReconciled: discrepancies.length === 0,
    stored,
    ledgerSums,
    discrepancies,
    buckets,
  };
}

export type InventoryStockStatus = "IN_STOCK" | "LOW_STOCK" | "OUT_OF_STOCK";

export interface ListWorkspaceInventoryBalancesOptions {
  warehouseId?: string;
  productVariantId?: string;
  stockStatus?: InventoryStockStatus;
  search?: string;
  limit?: number;
}

export interface WorkspaceInventoryBalanceRecord extends DerivedInventoryQuantities {
  id: string;
  workspaceId: string;
  warehouseId: string;
  productVariantId: string;
  onHandQty: number;
  reservedQty: number;
  damagedQty: number;
  safetyStockQty: number;
  stockStatus: InventoryStockStatus;
  updatedAt: Date;
  warehouse: {
    id: string;
    code: string;
    name: string;
  };
  productVariant: {
    id: string;
    productId: string;
    internalSku: string;
    title: string | null;
    isActive: boolean;
    product: {
      id: string;
      title: string;
      status: string;
    };
  };
}

/**
 * Derives operational stock status from frozen inventory quantities.
 */
export function deriveInventoryStockStatus(
  quantities: Pick<
    InventoryBalanceQuantities,
    "onHandQty" | "damagedQty" | "reservedQty" | "safetyStockQty"
  >
): InventoryStockStatus {
  const internalReservableQty = computeInternalReservableQty(quantities);
  if (internalReservableQty <= 0) {
    return "OUT_OF_STOCK";
  }

  const marketplaceAvailableQty = computeMarketplaceAvailableQty(quantities);
  if (
    marketplaceAvailableQty <= 0 ||
    (quantities.safetyStockQty > 0 && internalReservableQty <= quantities.safetyStockQty)
  ) {
    return "LOW_STOCK";
  }

  return "IN_STOCK";
}

/**
 * Lists workspace-scoped inventory balances joined with variant, product, and warehouse metadata,
 * attaching frozen derived quantities (`sellableQty`, `internalReservableQty`, `marketplaceAvailableQty`).
 */
export async function listWorkspaceInventoryBalances(
  ctx: TenantContext,
  options: ListWorkspaceInventoryBalancesOptions = {}
): Promise<WorkspaceInventoryBalanceRecord[]> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const take = Math.min(Math.max(options.limit ?? 100, 1), 500);
  const warehouseId =
    options.warehouseId !== undefined
      ? requireNonEmptyId(options.warehouseId, "warehouseId")
      : undefined;
  const productVariantId =
    options.productVariantId !== undefined
      ? requireNonEmptyId(options.productVariantId, "productVariantId")
      : undefined;
  const trimmedSearch = options.search?.trim();

  const rows = await prisma.inventoryBalance.findMany({
    where: {
      workspaceId: tenantCtx.workspaceId,
      ...(warehouseId ? { warehouseId } : {}),
      ...(productVariantId ? { productVariantId } : {}),
      ...(trimmedSearch
        ? {
            productVariant: {
              OR: [
                { internalSku: { contains: trimmedSearch, mode: "insensitive" } },
                { title: { contains: trimmedSearch, mode: "insensitive" } },
                { product: { title: { contains: trimmedSearch, mode: "insensitive" } } },
              ],
            },
          }
        : {}),
    },
    include: {
      warehouse: {
        select: {
          id: true,
          code: true,
          name: true,
        },
      },
      productVariant: {
        select: {
          id: true,
          productId: true,
          internalSku: true,
          title: true,
          isActive: true,
          product: {
            select: {
              id: true,
              title: true,
              status: true,
            },
          },
        },
      },
    },
    orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
    ...(options.stockStatus ? {} : { take }),
  });

  const enriched = rows.map((row) => {
    const withDerived = toInventoryBalanceSummary(row);
    return {
      ...withDerived,
      stockStatus: deriveInventoryStockStatus(row),
    };
  });

  if (options.stockStatus) {
    return enriched
      .filter((entry) => entry.stockStatus === options.stockStatus)
      .slice(0, take);
  }

  return enriched;
}

// =============================================================================
// Phase 3.5 Batch 1: Return QC Ledger & Deterministic Replay Helpers
// =============================================================================

export interface LedgerVector {
  onHandQty: number;
  damagedQty: number;
  reservedQty: number;
  safetyStockQty: number;
}

export interface ReturnQcDispositionMovementParams {
  warehouseId: string;
  productVariantId: string;
  returnInspectionId: string;
  disposition: QcDisposition;
  qty: number;
  idempotencyKey: string;
  sourceEventId?: string;
  notes?: string | null;
}

export interface ReturnQcDispositionMovementResult {
  balance: InventoryBalance;
  movements: InventoryMovement[];
}

export interface ReplayInspectionReversalResult {
  beforeVector: LedgerVector;
  afterVector: LedgerVector;
  minReservableSinceInspection: number;
  minDamagedSinceInspection: number;
  finalVector: LedgerVector;
}

export interface ReturnQcReversalPair {
  originalMovementId: string;
  reversalMovement: InventoryMovement;
}

export interface ReturnQcReversalResult {
  balance: InventoryBalance;
  pairs: ReturnQcReversalPair[];
  replay: ReplayInspectionReversalResult;
}

function addToVector(vector: LedgerVector, bucket: StockBucket, delta: number): void {
  switch (bucket) {
    case "ON_HAND":
      vector.onHandQty += delta;
      break;
    case "DAMAGED":
      vector.damagedQty += delta;
      break;
    case "RESERVED":
      vector.reservedQty += delta;
      break;
    case "SAFETY_STOCK":
      vector.safetyStockQty += delta;
      break;
  }
}

function getFromVector(vector: LedgerVector, bucket: StockBucket): number {
  switch (bucket) {
    case "ON_HAND":
      return vector.onHandQty;
    case "DAMAGED":
      return vector.damagedQty;
    case "RESERVED":
      return vector.reservedQty;
    case "SAFETY_STOCK":
      return vector.safetyStockQty;
  }
}

function cloneVector(vector: LedgerVector): LedgerVector {
  return {
    onHandQty: vector.onHandQty,
    damagedQty: vector.damagedQty,
    reservedQty: vector.reservedQty,
    safetyStockQty: vector.safetyStockQty,
  };
}

function computeVectorReservable(vector: LedgerVector): number {
  return vector.onHandQty - vector.damagedQty - vector.reservedQty;
}

/**
 * Pure deterministic §5.3 full-vector ledger replay starting from zero-initialized
 * `(0, 0, 0, 0)` origin across all movements ordered by `(createdAt ASC, id ASC)`.
 */
export function replayInventoryLedgerHistory(params: {
  movements: ReadonlyArray<{
    id: string;
    stockBucket: StockBucket;
    qtyDelta: number;
    beforeQty: number;
    afterQty: number;
    sourceEventType: MovementSourceType;
    sourceEntityId: string;
    sourceEventId: string;
    createdAt: Date;
  }>;
  originalMovementIds: readonly string[];
  currentBalance: LedgerVector;
}): ReplayInspectionReversalResult {
  if (params.movements.length === 0) {
    throw new InvalidInventoryInvariantError(
      "Cannot verify fungible baseline: inventory ledger has no movements",
      "INSPECTION_REVERSAL_LEDGER_INCONSISTENT"
    );
  }
  if (params.originalMovementIds.length === 0) {
    throw new InvalidInventoryInvariantError(
      "Cannot verify fungible baseline: no original inspection movements provided",
      "INSPECTION_REVERSAL_LEDGER_INCONSISTENT"
    );
  }

  const origIdSet = new Set(params.originalMovementIds);
  const matchedOrigIds = new Set<string>();
  const running: LedgerVector = {
    onHandQty: 0,
    damagedQty: 0,
    reservedQty: 0,
    safetyStockQty: 0,
  };

  let beforeVector: LedgerVector | null = null;
  let afterVector: LedgerVector | null = null;
  let seenAllOriginal = false;
  let minReservableSinceInspection = Number.POSITIVE_INFINITY;
  let minDamagedSinceInspection = Number.POSITIVE_INFINITY;

  // Group movements from the same atomic event so multi-bucket transitions are evaluated at tx boundaries.
  let idx = 0;
  while (idx < params.movements.length) {
    const first = params.movements[idx]!;
    const groupStartVector = cloneVector(running);
    let groupEndIdx = idx;
    let groupTouchesOriginal = false;

    while (groupEndIdx < params.movements.length) {
      const m = params.movements[groupEndIdx]!;
      const sameGroup =
        m.sourceEventType === first.sourceEventType &&
        m.sourceEntityId === first.sourceEntityId &&
        m.sourceEventId === first.sourceEventId &&
        m.createdAt.getTime() === first.createdAt.getTime();
      if (!sameGroup) {
        break;
      }

      const expectedBefore = getFromVector(running, m.stockBucket);
      if (m.beforeQty !== expectedBefore) {
        throw new InvalidInventoryInvariantError(
          `Ledger continuity mismatch on movement ${m.id}: expected beforeQty ${expectedBefore}, found ${m.beforeQty}`,
          "INSPECTION_REVERSAL_LEDGER_INCONSISTENT"
        );
      }
      const expectedAfter = expectedBefore + m.qtyDelta;
      if (m.afterQty !== expectedAfter || m.afterQty < 0) {
        throw new InvalidInventoryInvariantError(
          `Ledger afterQty invariant failed on movement ${m.id}: ${m.afterQty}`,
          "INSPECTION_REVERSAL_LEDGER_INCONSISTENT"
        );
      }

      addToVector(running, m.stockBucket, m.qtyDelta);

      if (origIdSet.has(m.id)) {
        matchedOrigIds.add(m.id);
        groupTouchesOriginal = true;
      }

      groupEndIdx += 1;
    }

    if (groupTouchesOriginal) {
      if (beforeVector === null) {
        beforeVector = groupStartVector;
      }
      if (matchedOrigIds.size === origIdSet.size && !seenAllOriginal) {
        seenAllOriginal = true;
        afterVector = cloneVector(running);
        minReservableSinceInspection = computeVectorReservable(afterVector);
        minDamagedSinceInspection = afterVector.damagedQty;
      }
    } else if (seenAllOriginal) {
      const reservable = computeVectorReservable(running);
      if (reservable < minReservableSinceInspection) {
        minReservableSinceInspection = reservable;
      }
      if (running.damagedQty < minDamagedSinceInspection) {
        minDamagedSinceInspection = running.damagedQty;
      }
    }

    idx = groupEndIdx;
  }

  if (matchedOrigIds.size !== origIdSet.size || beforeVector === null || afterVector === null) {
    throw new InvalidInventoryInvariantError(
      "Original inspection movement(s) missing from inventory ledger history",
      "INSPECTION_REVERSAL_LEDGER_INCONSISTENT"
    );
  }

  if (
    running.onHandQty !== params.currentBalance.onHandQty ||
    running.damagedQty !== params.currentBalance.damagedQty ||
    running.reservedQty !== params.currentBalance.reservedQty ||
    running.safetyStockQty !== params.currentBalance.safetyStockQty
  ) {
    throw new InvalidInventoryInvariantError(
      "Replayed ledger vector does not reconcile with stored InventoryBalance",
      "INSPECTION_REVERSAL_LEDGER_INCONSISTENT"
    );
  }

  return {
    beforeVector,
    afterVector,
    minReservableSinceInspection,
    minDamagedSinceInspection,
    finalVector: cloneVector(running),
  };
}

/**
 * Posts atomic Phase 3.5 §5.1 QC disposition inventory movements inside an active
 * transaction where `InventoryBalance` is already locked `FOR UPDATE`.
 */
export async function applyReturnQcDispositionMovementsInTx(
  tx: Prisma.TransactionClient,
  tenantCtx: TenantContext,
  lockedBalance: InventoryBalance,
  params: ReturnQcDispositionMovementParams
): Promise<ReturnQcDispositionMovementResult> {
  if (!Number.isSafeInteger(params.qty) || params.qty <= 0) {
    throw new DomainValidationError("QC inspected quantity must be a positive integer");
  }

  if (params.disposition === "CLAIM_REJECTED") {
    return {
      balance: lockedBalance,
      movements: [],
    };
  }

  const sourceEventId = params.sourceEventId ?? params.idempotencyKey;
  const movements: InventoryMovement[] = [];
  let balance = lockedBalance;

  if (params.disposition === "RESTOCK") {
    const res = await applyLockedBucketMovementInTx(tx, tenantCtx, balance, {
      warehouseId: params.warehouseId,
      productVariantId: params.productVariantId,
      stockBucket: "ON_HAND",
      qtyDelta: params.qty,
      sourceEventType: "RETURN_RESTOCK",
      sourceEntityType: "ReturnInspection",
      sourceEntityId: params.returnInspectionId,
      sourceEventId,
      idempotencyKey: `${params.idempotencyKey}:restock:on_hand`,
      notes: params.notes ?? null,
    });
    return { balance: res.balance, movements: [res.movement] };
  }

  // DAMAGED, REPAIR, QUARANTINE, and SCRAP all begin with ON_HAND +q then DAMAGED +q
  const onHandIn = await applyLockedBucketMovementInTx(tx, tenantCtx, balance, {
    warehouseId: params.warehouseId,
    productVariantId: params.productVariantId,
    stockBucket: "ON_HAND",
    qtyDelta: params.qty,
    sourceEventType: "RETURN_DAMAGED",
    sourceEntityType: "ReturnInspection",
    sourceEntityId: params.returnInspectionId,
    sourceEventId,
    idempotencyKey: `${params.idempotencyKey}:damaged:on_hand`,
    notes: params.notes ?? null,
  });
  balance = onHandIn.balance;
  movements.push(onHandIn.movement);

  const damagedIn = await applyLockedBucketMovementInTx(tx, tenantCtx, balance, {
    warehouseId: params.warehouseId,
    productVariantId: params.productVariantId,
    stockBucket: "DAMAGED",
    qtyDelta: params.qty,
    sourceEventType: "RETURN_DAMAGED",
    sourceEntityType: "ReturnInspection",
    sourceEntityId: params.returnInspectionId,
    sourceEventId,
    idempotencyKey: `${params.idempotencyKey}:damaged:damaged`,
    notes: params.notes ?? null,
  });
  balance = damagedIn.balance;
  movements.push(damagedIn.movement);

  if (params.disposition === "SCRAP") {
    // D3.5-2: Atomic RETURN_DAMAGED +q followed by DAMAGE_WRITEOFF -q (DAMAGED first so damagedQty <= onHandQty holds)
    const damagedOut = await applyLockedBucketMovementInTx(tx, tenantCtx, balance, {
      warehouseId: params.warehouseId,
      productVariantId: params.productVariantId,
      stockBucket: "DAMAGED",
      qtyDelta: -params.qty,
      sourceEventType: "DAMAGE_WRITEOFF",
      sourceEntityType: "ReturnInspection",
      sourceEntityId: params.returnInspectionId,
      sourceEventId,
      idempotencyKey: `${params.idempotencyKey}:scrap_writeoff:damaged`,
      notes: params.notes ?? null,
    });
    balance = damagedOut.balance;
    movements.push(damagedOut.movement);

    const onHandOut = await applyLockedBucketMovementInTx(tx, tenantCtx, balance, {
      warehouseId: params.warehouseId,
      productVariantId: params.productVariantId,
      stockBucket: "ON_HAND",
      qtyDelta: -params.qty,
      sourceEventType: "DAMAGE_WRITEOFF",
      sourceEntityType: "ReturnInspection",
      sourceEntityId: params.returnInspectionId,
      sourceEventId,
      idempotencyKey: `${params.idempotencyKey}:scrap_writeoff:on_hand`,
      notes: params.notes ?? null,
    });
    balance = onHandOut.balance;
    movements.push(onHandOut.movement);
  }

  return { balance, movements };
}

/**
 * Verifies §5.3 deterministic fungible baseline under held `InventoryBalance FOR UPDATE`
 * before permitting a QC inspection reversal.
 */
export async function replayAndVerifyInspectionReversalBaselineInTx(
  tx: Prisma.TransactionClient,
  lockedBalance: InventoryBalance,
  params: {
    disposition: QcDisposition;
    inspectedQty: number;
    originalMovementIds: readonly string[];
  }
): Promise<ReplayInspectionReversalResult> {
  if (params.disposition === "SCRAP") {
    throw new InvalidInventoryInvariantError(
      "SCRAP disposition is irreversible once written off",
      "INSPECTION_REVERSAL_SCRAP_IRREVERSIBLE"
    );
  }

  const allMovements = await tx.inventoryMovement.findMany({
    where: {
      workspaceId: lockedBalance.workspaceId,
      warehouseId: lockedBalance.warehouseId,
      productVariantId: lockedBalance.productVariantId,
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      stockBucket: true,
      qtyDelta: true,
      beforeQty: true,
      afterQty: true,
      sourceEventType: true,
      sourceEntityId: true,
      sourceEventId: true,
      createdAt: true,
    },
  });

  const replay = replayInventoryLedgerHistory({
    movements: allMovements,
    originalMovementIds: params.originalMovementIds,
    currentBalance: lockedBalance,
  });

  if (params.disposition === "RESTOCK") {
    const afterReservable = computeVectorReservable(replay.afterVector);
    if (
      replay.minReservableSinceInspection < afterReservable ||
      computeInternalReservableQty(lockedBalance) < params.inspectedQty
    ) {
      throw new InvalidInventoryInvariantError(
        "Cannot reverse RESTOCK inspection: restocked reservable quantity was consumed or reserved after inspection",
        "INSPECTION_REVERSAL_STOCK_CONSUMED"
      );
    }
  } else if (
    params.disposition === "DAMAGED" ||
    params.disposition === "REPAIR" ||
    params.disposition === "QUARANTINE"
  ) {
    if (
      replay.minDamagedSinceInspection < replay.afterVector.damagedQty ||
      lockedBalance.damagedQty < params.inspectedQty ||
      lockedBalance.onHandQty < params.inspectedQty
    ) {
      throw new InvalidInventoryInvariantError(
        "Cannot reverse damaged/hold inspection: damaged quantity was corrected or written off after inspection",
        "INSPECTION_REVERSAL_STOCK_CONSUMED"
      );
    }
  }

  return replay;
}

/**
 * Executes §5.2 & §5.3 all-or-nothing QC inspection ledger reversal inside an active
 * transaction where `InventoryBalance` is already locked `FOR UPDATE`.
 */
export async function applyReturnQcReversalMovementsInTx(
  tx: Prisma.TransactionClient,
  tenantCtx: TenantContext,
  lockedBalance: InventoryBalance,
  params: {
    returnInspectionId: string;
    disposition: QcDisposition;
    inspectedQty: number;
    originalMovements: readonly InventoryMovement[];
    idempotencyKey: string;
    sourceEventId?: string;
    notes?: string | null;
  }
): Promise<ReturnQcReversalResult> {
  const replay = await replayAndVerifyInspectionReversalBaselineInTx(tx, lockedBalance, {
    disposition: params.disposition,
    inspectedQty: params.inspectedQty,
    originalMovementIds: params.originalMovements.map((m) => m.id),
  });

  // Post DAMAGED reversals before ON_HAND reversals so damagedQty <= onHandQty holds at every step.
  const orderedOriginals = [...params.originalMovements].sort((a, b) => {
    if (a.stockBucket === b.stockBucket) {
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    }
    if (a.stockBucket === "DAMAGED") return -1;
    if (b.stockBucket === "DAMAGED") return 1;
    return a.stockBucket.localeCompare(b.stockBucket);
  });

  const sourceEventId = params.sourceEventId ?? params.idempotencyKey;
  let balance = lockedBalance;
  const pairs: ReturnQcReversalPair[] = [];

  for (const orig of orderedOriginals) {
    const rev = await applyLockedBucketMovementInTx(tx, tenantCtx, balance, {
      warehouseId: orig.warehouseId,
      productVariantId: orig.productVariantId,
      stockBucket: orig.stockBucket,
      qtyDelta: -orig.qtyDelta,
      sourceEventType: "RETURN_INSPECTION_REVERSAL",
      sourceEntityType: "ReturnInspection",
      sourceEntityId: params.returnInspectionId,
      sourceEventId,
      idempotencyKey: `${params.idempotencyKey}:rev:${orig.id}`,
      notes: params.notes ?? null,
    });
    balance = rev.balance;
    pairs.push({
      originalMovementId: orig.id,
      reversalMovement: rev.movement,
    });
  }

  return { balance, pairs, replay };
}
