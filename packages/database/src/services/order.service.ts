import { randomUUID } from "node:crypto";
import {
  Prisma,
  type Channel,
  type InventoryBalance,
  type InventoryMovement,
  type OrderStatus,
  type PaymentMethod,
  type CodCollectionStatus,
} from "@prisma/client";
import {
  ORDER_INGESTION_SOURCES,
  ORDER_SHIPMENT_AUDIT_ACTIONS,
  cancelOrderItemsSchema,
  cancelOrderItemQuantitySchema,
  cancelOrderSchema,
  ingestMarketplaceOrderBatchEntrySchema,
  ingestMarketplaceOrderBatchSchema,
  ingestMarketplaceOrderSchema,
  ingestOrderItemInputSchema,
  mapOrderItemSkuSchema,
  updateOrderCodStatusSchema,
  type CancelOrderInput,
  type CancelOrderItemsInput,
  type MapOrderItemSkuInput,
  type OrderIngestBatchInput,
  type OrderIngestInput,
  type OrderIngestionSource,
  type UpdateOrderCodStatusInput,
} from "@oms/shared";
import { prisma } from "../client";
import {
  roundNonNegativeMoneyInr,
  toDecimal,
} from "../transactions/decimals";
import {
  IdempotencyConflictError,
  areCanonicalValuesEqual,
  createAuditLogIdempotencyResolver,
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
import { assertEligibleVariantForOrderMappingInTx } from "./catalog.service";
import { ensureAndLockInventoryBalancesInTx } from "./inventory-ledger.service";
import {
  cancelInventoryShortageInTx,
  lockOrderItemReservationsInTx,
  lockOrderItemShortagesInTx,
  lockOrderItemsInAscendingOrderInTx,
  lockOrdersInAscendingOrderInTx,
  releaseOrderItemReservationsInTx,
} from "./inventory-reservation.service";
import {
  applyShipmentStateAndStatusInTx,
  lockShipmentsAndItemsInAscendingOrderInTx,
  sortTextIdsAsc,
} from "./shipment-helpers.internal";

function toNullableJsonInput(
  value: Record<string, unknown> | null | undefined
): Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput | undefined {
  if (value === undefined) return undefined;
  if (value === null) return Prisma.JsonNull;
  return value as Prisma.InputJsonValue;
}

const ORDER_UNIQUE_ACCOUNT_EXTERNAL_ORDER_TARGET = {
  prismaModelName: "Order",
  qualifiedConstraintTargets: ["Order_marketplaceAccountId_externalOrderId_key"],
  modelScopedFieldTargets: [["marketplaceAccountId", "externalOrderId"]],
} as const;

/**
 * Enforces the approved F.1 COD / PREPAID matrix using exact `Prisma.Decimal` math.
 */
function assertValidCodPaymentMatrix(params: {
  paymentMethod: PaymentMethod;
  codCollectionStatus: CodCollectionStatus;
  totalAmount: Prisma.Decimal;
  codCollectedAmount: Prisma.Decimal;
}): void {
  const { paymentMethod, codCollectionStatus, totalAmount, codCollectedAmount } = params;

  if (codCollectedAmount.isNegative()) {
    throw new DomainValidationError(
      "codCollectedAmount cannot be negative",
      "INVALID_PAYMENT_COD_COMBINATION"
    );
  }

  if (paymentMethod === "PREPAID") {
    if (codCollectionStatus !== "NOT_APPLICABLE" || !codCollectedAmount.isZero()) {
      throw new DomainValidationError(
        "PREPAID orders require codCollectionStatus = NOT_APPLICABLE and codCollectedAmount = 0.00",
        "INVALID_PAYMENT_COD_COMBINATION"
      );
    }
    return;
  }

  if (codCollectionStatus === "NOT_APPLICABLE") {
    throw new DomainValidationError(
      "COD orders cannot use codCollectionStatus = NOT_APPLICABLE",
      "INVALID_PAYMENT_COD_COMBINATION"
    );
  }

  if (codCollectionStatus === "UNVERIFIED") {
    if (!codCollectedAmount.isZero()) {
      throw new DomainValidationError(
        "COD UNVERIFIED orders require codCollectedAmount = 0.00",
        "INVALID_PAYMENT_COD_COMBINATION"
      );
    }
    return;
  }

  if (codCollectionStatus === "PARTIALLY_COLLECTED") {
    if (!codCollectedAmount.gt(0) || !codCollectedAmount.lt(totalAmount)) {
      throw new DomainValidationError(
        "COD PARTIALLY_COLLECTED requires 0 < codCollectedAmount < totalAmount",
        "INVALID_PAYMENT_COD_COMBINATION"
      );
    }
    return;
  }

  if (codCollectionStatus === "COLLECTED") {
    if (!codCollectedAmount.equals(totalAmount)) {
      throw new DomainValidationError(
        "COD COLLECTED requires codCollectedAmount == totalAmount",
        "INVALID_PAYMENT_COD_COMBINATION"
      );
    }
    return;
  }

  throw new DomainValidationError(
    "Unsupported payment method / COD collection status combination",
    "INVALID_PAYMENT_COD_COMBINATION"
  );
}

interface NormalizedIngestItem {
  externalLineKey: string;
  externalSku: string;
  productVariantId: string | null;
  title: string | null;
  quantity: number;
  unitPrice: Prisma.Decimal;
  discountAmount: Prisma.Decimal;
  taxAmount: Prisma.Decimal;
  lineTotal: Prisma.Decimal;
  estimatedUnitCostSnapshot: Prisma.Decimal | null;
  currency: "INR";
  rawPayloadJson: Record<string, unknown> | null;
}

interface NormalizedOrderIngestPayload {
  marketplaceAccountId: string;
  ingestionSource: OrderIngestionSource;
  externalOrderId: string;
  paymentMethod: PaymentMethod;
  codCollectionStatus: CodCollectionStatus;
  currency: "INR";
  subtotalAmount: Prisma.Decimal;
  discountAmount: Prisma.Decimal;
  taxAmount: Prisma.Decimal;
  shippingAmount: Prisma.Decimal;
  totalAmount: Prisma.Decimal;
  codCollectedAmount: Prisma.Decimal;
  customerName: string | null;
  shippingAddressJson: Record<string, unknown> | null;
  orderedAt: Date;
  rawPayloadJson: Record<string, unknown> | null;
  items: NormalizedIngestItem[];
}

function normalizeAndValidateIngestInput(
  dto: Awaited<ReturnType<typeof validateServiceDto<typeof ingestMarketplaceOrderSchema>>>
): NormalizedOrderIngestPayload {
  const paymentMethod = dto.paymentMethod as PaymentMethod;
  const codCollectionStatus = (dto.codCollectionStatus ??
    (paymentMethod === "PREPAID" ? "NOT_APPLICABLE" : "UNVERIFIED")) as CodCollectionStatus;

  const subtotalAmount = roundNonNegativeMoneyInr(dto.subtotalAmount, "subtotalAmount");
  const discountAmount = roundNonNegativeMoneyInr(dto.discountAmount ?? "0.00", "discountAmount");
  const taxAmount = roundNonNegativeMoneyInr(dto.taxAmount ?? "0.00", "taxAmount");
  const shippingAmount = roundNonNegativeMoneyInr(dto.shippingAmount ?? "0.00", "shippingAmount");
  const totalAmount = roundNonNegativeMoneyInr(dto.totalAmount, "totalAmount");
  const codCollectedAmount = roundNonNegativeMoneyInr(
    dto.codCollectedAmount ?? "0.00",
    "codCollectedAmount"
  );

  // F.10 exact Decimal checks without imposing unapproved totalAmount === SUM(lineTotal).
  const orderedAt = dto.orderedAt instanceof Date ? dto.orderedAt : new Date(String(dto.orderedAt));
  if (!Number.isFinite(orderedAt.getTime())) {
    throw new DomainValidationError("orderedAt must be a valid timestamp");
  }

  assertValidCodPaymentMatrix({
    paymentMethod,
    codCollectionStatus,
    totalAmount,
    codCollectedAmount,
  });

  const seenLineKeys = new Set<string>();
  const normalizedItems: NormalizedIngestItem[] = dto.items.map((raw) => {
    const externalLineKey = raw.externalLineKey.trim();
    if (seenLineKeys.has(externalLineKey)) {
      throw new DomainValidationError(
        `Duplicate externalLineKey "${externalLineKey}" in order items`,
        "DUPLICATE_EXTERNAL_LINE_KEY"
      );
    }
    seenLineKeys.add(externalLineKey);

    const normalizedTitle =
      raw.title === undefined || raw.title === null || raw.title.trim().length === 0
        ? null
        : raw.title.trim();
    const productVariantId =
      raw.productVariantId === undefined || raw.productVariantId === null
        ? null
        : raw.productVariantId.trim();

    return {
      externalLineKey,
      externalSku: raw.externalSku.trim(),
      productVariantId,
      title: normalizedTitle,
      quantity: raw.quantity,
      unitPrice: roundNonNegativeMoneyInr(raw.unitPrice, "unitPrice"),
      discountAmount: roundNonNegativeMoneyInr(raw.discountAmount ?? "0.00", "item.discountAmount"),
      taxAmount: roundNonNegativeMoneyInr(raw.taxAmount ?? "0.00", "item.taxAmount"),
      lineTotal: roundNonNegativeMoneyInr(raw.lineTotal, "lineTotal"),
      estimatedUnitCostSnapshot:
        raw.estimatedUnitCostSnapshot === undefined || raw.estimatedUnitCostSnapshot === null
          ? null
          : roundNonNegativeMoneyInr(
              raw.estimatedUnitCostSnapshot,
              "estimatedUnitCostSnapshot"
            ),
      currency: "INR",
      rawPayloadJson: raw.rawPayloadJson ?? null,
    };
  });

  normalizedItems.sort((a, b) =>
    a.externalLineKey < b.externalLineKey ? -1 : a.externalLineKey > b.externalLineKey ? 1 : 0
  );

  const customerName =
    dto.customerName === undefined ||
    dto.customerName === null ||
    dto.customerName.trim().length === 0
      ? null
      : dto.customerName.trim();

  return {
    marketplaceAccountId: dto.marketplaceAccountId.trim(),
    ingestionSource: (dto.ingestionSource ??
      ORDER_INGESTION_SOURCES.MARKETPLACE_API) as OrderIngestionSource,
    externalOrderId: dto.externalOrderId.trim(),
    paymentMethod,
    codCollectionStatus,
    currency: "INR",
    subtotalAmount,
    discountAmount,
    taxAmount,
    shippingAmount,
    totalAmount,
    codCollectedAmount,
    customerName,
    shippingAddressJson: dto.shippingAddressJson ?? null,
    orderedAt,
    rawPayloadJson: dto.rawPayloadJson ?? null,
    items: normalizedItems,
  };
}

function buildComparableOrderIngestSnapshot(
  payload: NormalizedOrderIngestPayload,
  channel: string
) {
  return {
    marketplaceAccountId: payload.marketplaceAccountId,
    channel,
    externalOrderId: payload.externalOrderId,
    currency: payload.currency,
    paymentMethod: payload.paymentMethod,
    codCollectionStatus: payload.codCollectionStatus,
    codCollectedAmount: payload.codCollectedAmount.toFixed(2),
    subtotalAmount: payload.subtotalAmount.toFixed(2),
    discountAmount: payload.discountAmount.toFixed(2),
    taxAmount: payload.taxAmount.toFixed(2),
    shippingAmount: payload.shippingAmount.toFixed(2),
    totalAmount: payload.totalAmount.toFixed(2),
    customerName: payload.customerName,
    shippingAddressJson: payload.shippingAddressJson,
    orderedAt: payload.orderedAt.toISOString(),
    items: payload.items.map((item) => ({
      externalLineKey: item.externalLineKey,
      externalSku: item.externalSku,
      productVariantId: item.productVariantId,
      title: item.title,
      quantity: item.quantity,
      unitPrice: item.unitPrice.toFixed(2),
      discountAmount: item.discountAmount.toFixed(2),
      taxAmount: item.taxAmount.toFixed(2),
      lineTotal: item.lineTotal.toFixed(2),
      estimatedUnitCostSnapshot: item.estimatedUnitCostSnapshot
        ? item.estimatedUnitCostSnapshot.toFixed(2)
        : null,
      currency: item.currency,
    })),
  };
}

async function fetchOrderWithItemsOutsideTx(
  workspaceId: string,
  orderId: string
) {
  return prisma.order.findFirst({
    where: {
      id: orderId,
      workspaceId,
    },
    include: {
      items: {
        orderBy: [{ externalLineKey: "asc" }, { id: "asc" }],
      },
    },
  });
}

async function evaluateOrderReplayOrConflictOutsideTx(
  params: {
    workspaceId: string;
    accountChannel: string;
    normalized: NormalizedOrderIngestPayload;
  },
  db: Pick<Prisma.TransactionClient, "order" | "auditLog"> = prisma
) {
  const { workspaceId, accountChannel, normalized } = params;

  const existingOrder = await db.order.findUnique({
    where: {
      marketplaceAccountId_externalOrderId: {
        marketplaceAccountId: normalized.marketplaceAccountId,
        externalOrderId: normalized.externalOrderId,
      },
    },
    include: {
      items: {
        orderBy: [{ externalLineKey: "asc" }, { id: "asc" }],
      },
    },
  });

  if (!existingOrder) {
    return null;
  }

  if (existingOrder.workspaceId !== workspaceId) {
    throw new DomainConflictError(
      "Order ingestion payload conflicts with an existing marketplace order record",
      "ORDER_REPLAY_CONFLICT"
    );
  }

  // Always compare immutable/comparable live Order columns & sorted OrderItem definitions (F.3)
  const incomingSnapshot = buildComparableOrderIngestSnapshot(normalized, accountChannel);
  const existingLiveCoreMatches =
    existingOrder.channel === accountChannel &&
    existingOrder.currency === incomingSnapshot.currency &&
    existingOrder.paymentMethod === incomingSnapshot.paymentMethod &&
    toDecimal(existingOrder.subtotalAmount).equals(normalized.subtotalAmount) &&
    toDecimal(existingOrder.discountAmount).equals(normalized.discountAmount) &&
    toDecimal(existingOrder.taxAmount).equals(normalized.taxAmount) &&
    toDecimal(existingOrder.shippingAmount).equals(normalized.shippingAmount) &&
    toDecimal(existingOrder.totalAmount).equals(normalized.totalAmount) &&
    (existingOrder.customerName ?? null) === normalized.customerName &&
    areCanonicalValuesEqual(
      existingOrder.shippingAddressJson ?? null,
      normalized.shippingAddressJson
    ) &&
    existingOrder.orderedAt.getTime() === normalized.orderedAt.getTime() &&
    existingOrder.items.length === normalized.items.length;

  if (!existingLiveCoreMatches) {
    throw new DomainConflictError(
      "Order ingestion payload conflicts with existing order identity",
      "ORDER_REPLAY_CONFLICT"
    );
  }

  const existingItemsSorted = [...existingOrder.items].sort((a, b) =>
    a.externalLineKey < b.externalLineKey ? -1 : a.externalLineKey > b.externalLineKey ? 1 : 0
  );

  for (let idx = 0; idx < existingItemsSorted.length; idx += 1) {
    const existingItem = existingItemsSorted[idx];
    const incomingItem = normalized.items[idx];

    const estCostMatches =
      existingItem.estimatedUnitCostSnapshot === null && incomingItem.estimatedUnitCostSnapshot === null
        ? true
        : existingItem.estimatedUnitCostSnapshot !== null &&
            incomingItem.estimatedUnitCostSnapshot !== null
          ? toDecimal(existingItem.estimatedUnitCostSnapshot).equals(
              incomingItem.estimatedUnitCostSnapshot
            )
          : false;

    const lineCoreMatches =
      existingItem.externalLineKey === incomingItem.externalLineKey &&
      existingItem.externalSku === incomingItem.externalSku &&
      (existingItem.title ?? null) === incomingItem.title &&
      existingItem.quantity === incomingItem.quantity &&
      toDecimal(existingItem.unitPrice).equals(incomingItem.unitPrice) &&
      toDecimal(existingItem.discountAmount).equals(incomingItem.discountAmount) &&
      toDecimal(existingItem.taxAmount).equals(incomingItem.taxAmount) &&
      toDecimal(existingItem.lineTotal).equals(incomingItem.lineTotal) &&
      estCostMatches &&
      existingItem.currency === incomingItem.currency;

    if (!lineCoreMatches) {
      throw new DomainConflictError(
        `Order item "${incomingItem.externalLineKey}" conflicts with existing order line`,
        "ORDER_REPLAY_CONFLICT"
      );
    }

    // Dedicated mapOrderItemSku may have populated productVariantId after initial ingest;
    // reject explicit mapping change on replay, while tolerating null on replay of originally-unmapped lines.
    if (
      incomingItem.productVariantId !== null &&
      existingItem.productVariantId !== incomingItem.productVariantId
    ) {
      throw new DomainConflictError(
        `Order item "${incomingItem.externalLineKey}" variant conflicts with existing order line`,
        "ORDER_REPLAY_CONFLICT"
      );
    }
  }

  // Compare initial COD / mapping ingestion snapshot from ORDER_INGESTED audit record if present,
  // preserving compatibility when COD status or SKU mapping evolved via dedicated operations.
  const ingestAudit = await db.auditLog.findFirst({
    where: {
      workspaceId,
      resource: "Order",
      resourceId: existingOrder.id,
      action: ORDER_SHIPMENT_AUDIT_ACTIONS.ORDER_INGESTED,
    },
    orderBy: { createdAt: "asc" },
    select: { metadata: true },
  });

  const auditRecord =
    ingestAudit &&
    typeof ingestAudit.metadata === "object" &&
    ingestAudit.metadata !== null &&
    !Array.isArray(ingestAudit.metadata)
      ? (ingestAudit.metadata as Record<string, unknown>)
      : null;

  if (auditRecord && auditRecord.ingestionPayload !== undefined) {
    if (!areCanonicalValuesEqual(auditRecord.ingestionPayload, incomingSnapshot)) {
      throw new DomainConflictError(
        "Order ingestion payload conflicts with existing order ingestion snapshot",
        "ORDER_REPLAY_CONFLICT"
      );
    }
  } else {
    const codMatchesLive =
      existingOrder.codCollectionStatus === normalized.codCollectionStatus &&
      toDecimal(existingOrder.codCollectedAmount).equals(normalized.codCollectedAmount);
    const variantsMatchLive = existingItemsSorted.every(
      (ex, i) => (ex.productVariantId ?? null) === normalized.items[i].productVariantId
    );
    if (!codMatchesLive || !variantsMatchLive) {
      throw new DomainConflictError(
        "Order ingestion payload conflicts with existing order COD or SKU state",
        "ORDER_REPLAY_CONFLICT"
      );
    }
  }

  return existingOrder;
}

async function executeSingleNormalizedOrderIngest(
  tenantCtx: ReturnType<typeof requireServiceTenantContext>,
  normalized: NormalizedOrderIngestPayload
) {
  const accountOutsideTx = await prisma.marketplaceAccount.findFirst({
    where: {
      id: normalized.marketplaceAccountId,
      workspaceId: tenantCtx.workspaceId,
    },
    select: {
      id: true,
      workspaceId: true,
      channel: true,
    },
  });
  if (!accountOutsideTx) {
    throw new DomainNotFoundError(
      "Marketplace account not found in workspace",
      "MARKETPLACE_ACCOUNT_NOT_FOUND"
    );
  }

  const preExisting = await evaluateOrderReplayOrConflictOutsideTx({
    workspaceId: tenantCtx.workspaceId,
    accountChannel: accountOutsideTx.channel,
    normalized,
  });
  if (preExisting) {
    return {
      idempotent: true as const,
      order: preExisting,
    };
  }

  try {
    const createdOrder = await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const account = await tx.marketplaceAccount.findFirst({
          where: {
            id: normalized.marketplaceAccountId,
            workspaceId: tenantCtx.workspaceId,
          },
          select: {
            id: true,
            workspaceId: true,
            channel: true,
          },
        });
        if (!account) {
          throw new DomainNotFoundError(
            "Marketplace account not found in workspace",
            "MARKETPLACE_ACCOUNT_NOT_FOUND"
          );
        }

        // F.4: Validate any supplied non-null productVariantId against active variant + active product + listing parity
        const validatedVariantIds = new Set<string>();
        for (const item of normalized.items) {
          if (item.productVariantId !== null) {
            if (!validatedVariantIds.has(item.productVariantId)) {
              await assertEligibleVariantForOrderMappingInTx(
                tx,
                tenantCtx.workspaceId,
                item.productVariantId
              );
              validatedVariantIds.add(item.productVariantId);
            }

            const existingListing = await tx.marketplaceListing.findUnique({
              where: {
                marketplaceAccountId_externalSku: {
                  marketplaceAccountId: account.id,
                  externalSku: item.externalSku,
                },
              },
              select: {
                workspaceId: true,
                productVariantId: true,
                isActive: true,
              },
            });
            if (existingListing) {
              if (existingListing.workspaceId !== tenantCtx.workspaceId) {
                throw new DomainNotFoundError(
                  "Marketplace account not found in workspace",
                  "MARKETPLACE_ACCOUNT_NOT_FOUND"
                );
              }
              if (
                existingListing.productVariantId !== null &&
                existingListing.productVariantId !== item.productVariantId
              ) {
                throw new DomainConflictError(
                  `Marketplace listing for externalSku "${item.externalSku}" is mapped to a different variant`,
                  "LISTING_VARIANT_MISMATCH"
                );
              }
            }
          }
        }

        // F.5: Orders always start in OrderStatus.PENDING and derive channel from MarketplaceAccount.
        const order = await tx.order.create({
          data: {
            workspaceId: tenantCtx.workspaceId,
            marketplaceAccountId: account.id,
            channel: account.channel,
            externalOrderId: normalized.externalOrderId,
            orderStatus: "PENDING",
            paymentMethod: normalized.paymentMethod,
            codCollectionStatus: normalized.codCollectionStatus,
            currency: "INR",
            subtotalAmount: normalized.subtotalAmount,
            discountAmount: normalized.discountAmount,
            taxAmount: normalized.taxAmount,
            shippingAmount: normalized.shippingAmount,
            totalAmount: normalized.totalAmount,
            codCollectedAmount: normalized.codCollectedAmount,
            customerName: normalized.customerName,
            shippingAddressJson: toNullableJsonInput(normalized.shippingAddressJson),
            orderedAt: normalized.orderedAt,
            rawPayloadJson: toNullableJsonInput(normalized.rawPayloadJson),
            items: {
              create: normalized.items.map((item) => ({
                productVariantId: item.productVariantId,
                externalLineKey: item.externalLineKey,
                externalSku: item.externalSku,
                title: item.title,
                quantity: item.quantity,
                cancelledQty: 0,
                unitPrice: item.unitPrice,
                discountAmount: item.discountAmount,
                taxAmount: item.taxAmount,
                lineTotal: item.lineTotal,
                estimatedUnitCostSnapshot: item.estimatedUnitCostSnapshot,
                currency: "INR",
                rawPayloadJson: toNullableJsonInput(item.rawPayloadJson),
              })),
            },
          },
          include: {
            items: {
              orderBy: [{ externalLineKey: "asc" }, { id: "asc" }],
            },
          },
        });

        await recordServiceAuditEvent(tx, {
          context: tenantCtx,
          action: ORDER_SHIPMENT_AUDIT_ACTIONS.ORDER_INGESTED,
          resource: "Order",
          resourceId: order.id,
          metadata: {
            marketplaceAccountId: account.id,
            channel: account.channel,
            externalOrderId: order.externalOrderId,
            ingestionSource: normalized.ingestionSource,
            orderStatus: order.orderStatus,
            itemCount: order.items.length,
            ingestionPayload: buildComparableOrderIngestSnapshot(
              normalized,
              account.channel
            ),
          },
        });

        return order;
      })
    );

    return {
      idempotent: false as const,
      order: createdOrder,
    };
  } catch (err) {
    if (!matchesDeclaredUniqueTarget(err, ORDER_UNIQUE_ACCOUNT_EXTERNAL_ORDER_TARGET)) {
      throw err;
    }

    // Expected P2002 caught strictly outside the aborted transaction.
    const existing = await evaluateOrderReplayOrConflictOutsideTx({
      workspaceId: tenantCtx.workspaceId,
      accountChannel: accountOutsideTx.channel,
      normalized,
    });
    if (!existing) {
      throw err;
    }

    return {
      idempotent: true as const,
      order: existing,
    };
  }
}

/**
 * Package-internal helper for Meesho manual file import: reuses full F.1–F.5 & F.10
 * validation/normalization and Order+OrderItem creation while executing an explicit
 * caller-supplied `lockAndVerifyAccountInTx` (`User FOR SHARE -> MarketplaceAccount FOR UPDATE`)
 * inside the transaction before replay checks or order creation.
 *
 * NOT exported from `@oms/database` public barrel (`services/index.ts`).
 */
export async function ingestMeeshoManualOrderWithLock(
  ctx: TenantContext,
  input: OrderIngestInput,
  lockAndVerifyAccountInTx: (tx: Prisma.TransactionClient) => Promise<{
    id: string;
    workspaceId: string;
    channel: Channel;
  }>
) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(ingestMarketplaceOrderSchema, input, {
    nestedArrayField: "items",
    nestedItemSchema: ingestOrderItemInputSchema,
  });
  const normalized = normalizeAndValidateIngestInput(dto);

  try {
    return await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const account = await lockAndVerifyAccountInTx(tx);
        if (account.id !== normalized.marketplaceAccountId) {
          throw new DomainConflictError(
            "Marketplace account mismatch during Meesho import",
            "MARKETPLACE_ACCOUNT_MISMATCH"
          );
        }

        const existing = await evaluateOrderReplayOrConflictOutsideTx(
          {
            workspaceId: tenantCtx.workspaceId,
            accountChannel: account.channel,
            normalized,
          },
          tx
        );
        if (existing) {
          return {
            idempotent: true as const,
            order: existing,
          };
        }

        const validatedVariantIds = new Set<string>();
        for (const item of normalized.items) {
          if (item.productVariantId !== null) {
            if (!validatedVariantIds.has(item.productVariantId)) {
              await assertEligibleVariantForOrderMappingInTx(
                tx,
                tenantCtx.workspaceId,
                item.productVariantId
              );
              validatedVariantIds.add(item.productVariantId);
            }

            const existingListing = await tx.marketplaceListing.findUnique({
              where: {
                marketplaceAccountId_externalSku: {
                  marketplaceAccountId: account.id,
                  externalSku: item.externalSku,
                },
              },
              select: {
                workspaceId: true,
                productVariantId: true,
              },
            });
            if (existingListing) {
              if (existingListing.workspaceId !== tenantCtx.workspaceId) {
                throw new DomainNotFoundError(
                  "Marketplace account not found in workspace",
                  "MARKETPLACE_ACCOUNT_NOT_FOUND"
                );
              }
              if (
                existingListing.productVariantId !== null &&
                existingListing.productVariantId !== item.productVariantId
              ) {
                throw new DomainConflictError(
                  `Marketplace listing for externalSku "${item.externalSku}" is mapped to a different variant`,
                  "LISTING_VARIANT_MISMATCH"
                );
              }
            }
          }
        }

        const order = await tx.order.create({
          data: {
            workspaceId: tenantCtx.workspaceId,
            marketplaceAccountId: account.id,
            channel: account.channel,
            externalOrderId: normalized.externalOrderId,
            orderStatus: "PENDING",
            paymentMethod: normalized.paymentMethod,
            codCollectionStatus: normalized.codCollectionStatus,
            currency: "INR",
            subtotalAmount: normalized.subtotalAmount,
            discountAmount: normalized.discountAmount,
            taxAmount: normalized.taxAmount,
            shippingAmount: normalized.shippingAmount,
            totalAmount: normalized.totalAmount,
            codCollectedAmount: normalized.codCollectedAmount,
            customerName: normalized.customerName,
            shippingAddressJson: toNullableJsonInput(normalized.shippingAddressJson),
            orderedAt: normalized.orderedAt,
            rawPayloadJson: toNullableJsonInput(normalized.rawPayloadJson),
            items: {
              create: normalized.items.map((item) => ({
                productVariantId: item.productVariantId,
                externalLineKey: item.externalLineKey,
                externalSku: item.externalSku,
                title: item.title,
                quantity: item.quantity,
                cancelledQty: 0,
                unitPrice: item.unitPrice,
                discountAmount: item.discountAmount,
                taxAmount: item.taxAmount,
                lineTotal: item.lineTotal,
                estimatedUnitCostSnapshot: item.estimatedUnitCostSnapshot,
                currency: "INR",
                rawPayloadJson: toNullableJsonInput(item.rawPayloadJson),
              })),
            },
          },
          include: {
            items: {
              orderBy: [{ externalLineKey: "asc" }, { id: "asc" }],
            },
          },
        });

        await recordServiceAuditEvent(tx, {
          context: tenantCtx,
          action: ORDER_SHIPMENT_AUDIT_ACTIONS.ORDER_INGESTED,
          resource: "Order",
          resourceId: order.id,
          metadata: {
            marketplaceAccountId: account.id,
            channel: account.channel,
            externalOrderId: order.externalOrderId,
            ingestionSource: normalized.ingestionSource,
            orderStatus: order.orderStatus,
            itemCount: order.items.length,
            ingestionPayload: buildComparableOrderIngestSnapshot(
              normalized,
              account.channel
            ),
          },
        });

        return {
          idempotent: false as const,
          order,
        };
      })
    );
  } catch (err) {
    translateServiceError(err);
  }
}

/**
 * Ingests a marketplace-account-scoped `Order` (`MARKETPLACE_API` or `CSV_XLSX_IMPORT`)
 * enforcing F.1–F.5 & F.10 and safe outside-transaction `P2002` idempotent replay.
 */
export async function ingestMarketplaceOrder(
  ctx: TenantContext,
  input: OrderIngestInput
) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(ingestMarketplaceOrderSchema, input, {
    nestedArrayField: "items",
    nestedItemSchema: ingestOrderItemInputSchema,
  });
  const normalized = normalizeAndValidateIngestInput(dto);

  try {
    return await executeSingleNormalizedOrderIngest(tenantCtx, normalized);
  } catch (err) {
    translateServiceError(err);
  }
}

/**
 * Batch-ingests multiple orders scoped to one `MarketplaceAccount` (`MARKETPLACE_API` or
 * `CSV_XLSX_IMPORT`) using identical validation and F.3 replay/conflict semantics per order.
 */
export async function ingestMarketplaceOrdersBatch(
  ctx: TenantContext,
  input: OrderIngestBatchInput
) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const batchDto = await validateServiceDto(ingestMarketplaceOrderBatchSchema, input, {
    nestedArrayField: "orders",
    nestedItemSchema: ingestMarketplaceOrderBatchEntrySchema,
  });

  const seenExternalOrderIds = new Set<string>();
  const normalizedOrders: NormalizedOrderIngestPayload[] = [];

  try {
    for (const rawOrder of batchDto.orders) {
      const orderDto = await validateServiceDto(
        ingestMarketplaceOrderSchema,
        {
          marketplaceAccountId: batchDto.marketplaceAccountId,
          ingestionSource: batchDto.ingestionSource,
          ...rawOrder,
        },
        {
          nestedArrayField: "items",
          nestedItemSchema: ingestOrderItemInputSchema,
        }
      );
      const normalized = normalizeAndValidateIngestInput(orderDto);
      if (seenExternalOrderIds.has(normalized.externalOrderId)) {
        throw new DomainValidationError(
          `Duplicate externalOrderId "${normalized.externalOrderId}" in order batch`,
          "DUPLICATE_EXTERNAL_ORDER_ID"
        );
      }
      seenExternalOrderIds.add(normalized.externalOrderId);
      normalizedOrders.push(normalized);
    }

    const account = await prisma.marketplaceAccount.findFirst({
      where: {
        id: batchDto.marketplaceAccountId.trim(),
        workspaceId: tenantCtx.workspaceId,
      },
      select: { id: true },
    });
    if (!account) {
      throw new DomainNotFoundError(
        "Marketplace account not found in workspace",
        "MARKETPLACE_ACCOUNT_NOT_FOUND"
      );
    }

    const results = [];
    for (const normalized of normalizedOrders) {
      results.push(await executeSingleNormalizedOrderIngest(tenantCtx, normalized));
    }
    return results;
  } catch (err) {
    translateServiceError(err);
  }
}

/**
 * Fetches a single `Order` with its `OrderItem`s and `Shipment`s strictly within `ctx.workspaceId`.
 */
export async function getOrderById(ctx: TenantContext, orderId: string) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const normalizedOrderId = requireNonEmptyId(orderId, "orderId");

  const order = await prisma.order.findFirst({
    where: {
      id: normalizedOrderId,
      workspaceId: tenantCtx.workspaceId,
    },
    include: {
      items: {
        orderBy: [{ externalLineKey: "asc" }, { id: "asc" }],
      },
      shipments: {
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        include: {
          items: {
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          },
        },
      },
    },
  });

  if (!order) {
    throw new DomainNotFoundError("Order was not found in this workspace", "ORDER_NOT_FOUND");
  }

  return order;
}

/**
 * Lists workspace `Order`s strictly scoped to `ctx.workspaceId`.
 */
export async function listOrders(
  ctx: TenantContext,
  options: {
    marketplaceAccountId?: string;
    orderStatus?: OrderStatus;
    limit?: number;
  } = {}
) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const take = Math.min(Math.max(options.limit ?? 50, 1), 200);
  const marketplaceAccountId =
    options.marketplaceAccountId !== undefined
      ? requireNonEmptyId(options.marketplaceAccountId, "marketplaceAccountId")
      : undefined;

  return prisma.order.findMany({
    where: {
      workspaceId: tenantCtx.workspaceId,
      ...(marketplaceAccountId ? { marketplaceAccountId } : {}),
      ...(options.orderStatus ? { orderStatus: options.orderStatus } : {}),
    },
    include: {
      items: {
        orderBy: [{ externalLineKey: "asc" }, { id: "asc" }],
      },
    },
    orderBy: [{ orderedAt: "desc" }, { id: "asc" }],
    take,
  });
}

/**
 * Maps an unmapped `OrderItem` (`F.4`) to an eligible workspace `ProductVariant` whose
 * parent `Product` is `ACTIVE`, verifying `MarketplaceAccount` / `MarketplaceListing` ownership.
 */
export async function mapOrderItemSku(
  ctx: TenantContext,
  input: MapOrderItemSkuInput
) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(mapOrderItemSkuSchema, input);

  try {
    return await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const preItem = await tx.orderItem.findFirst({
          where: {
            id: dto.orderItemId,
            workspaceId: tenantCtx.workspaceId,
          },
          select: { id: true, orderId: true },
        });
        if (!preItem) {
          throw new DomainNotFoundError(
            "Order item was not found in this workspace",
            "ORDER_ITEM_NOT_FOUND"
          );
        }

        // Global lock hierarchy: Order -> OrderItem
        const orderMap = await lockOrdersInAscendingOrderInTx(tx, tenantCtx, [preItem.orderId]);
        const lockedOrder = orderMap.get(preItem.orderId)!;
        const itemMap = await lockOrderItemsInAscendingOrderInTx(tx, tenantCtx, [preItem.id]);
        const lockedItem = itemMap.get(preItem.id)!;

        if (lockedOrder.orderStatus === "CANCELLED") {
          throw new DomainConflictError(
            "Cannot map SKU for a cancelled order",
            "ORDER_ALREADY_CANCELLED"
          );
        }

        const itemMeta = await tx.orderItem.findUnique({
          where: {
            workspaceId_id: {
              workspaceId: tenantCtx.workspaceId,
              id: lockedItem.id,
            },
          },
          select: {
            id: true,
            externalSku: true,
            cancelledQty: true,
            productVariantId: true,
          },
        });
        if (!itemMeta) {
          throw new DomainNotFoundError(
            "Order item was not found in this workspace",
            "ORDER_ITEM_NOT_FOUND"
          );
        }

        if (
          itemMeta.productVariantId !== null &&
          itemMeta.productVariantId !== dto.productVariantId
        ) {
          const [resCount, shortageCount, shipmentItemCount] = await Promise.all([
            tx.inventoryReservation.count({
              where: { workspaceId: tenantCtx.workspaceId, orderItemId: lockedItem.id },
            }),
            tx.inventoryShortage.count({
              where: { workspaceId: tenantCtx.workspaceId, orderItemId: lockedItem.id },
            }),
            tx.shipmentItem.count({
              where: { workspaceId: tenantCtx.workspaceId, orderItemId: lockedItem.id },
            }),
          ]);
          if (
            itemMeta.cancelledQty > 0 ||
            resCount > 0 ||
            shortageCount > 0 ||
            shipmentItemCount > 0
          ) {
            throw new DomainConflictError(
              "Cannot change mapped SKU after cancellations, reservations, shortages, or shipments exist",
              "ORDER_ITEM_MAPPING_LOCKED"
            );
          }
        }

        // Validate ProductVariant ownership, isActive, and Product.status === ACTIVE (F.4)
        await assertEligibleVariantForOrderMappingInTx(
          tx,
          tenantCtx.workspaceId,
          dto.productVariantId
        );

        if (dto.marketplaceListingId) {
          const listing = await tx.marketplaceListing.findFirst({
            where: {
              id: dto.marketplaceListingId,
              workspaceId: tenantCtx.workspaceId,
            },
            select: {
              id: true,
              workspaceId: true,
              marketplaceAccountId: true,
              externalSku: true,
              productVariantId: true,
              isActive: true,
            },
          });
          if (!listing) {
            throw new DomainNotFoundError(
              "Marketplace listing was not found in this workspace",
              "LISTING_NOT_FOUND"
            );
          }
          if (listing.marketplaceAccountId !== lockedOrder.marketplaceAccountId) {
            throw new DomainConflictError(
              "Marketplace listing belongs to a different marketplace account than the order",
              "MARKETPLACE_ACCOUNT_MISMATCH"
            );
          }
          if (listing.externalSku !== itemMeta.externalSku) {
            throw new DomainConflictError(
              "Marketplace listing externalSku does not match order item externalSku",
              "LISTING_SKU_MISMATCH"
            );
          }
          if (!listing.isActive) {
            throw new DomainConflictError(
              "Marketplace listing is inactive",
              "LISTING_INACTIVE"
            );
          }
          if (
            listing.productVariantId !== null &&
            listing.productVariantId !== dto.productVariantId
          ) {
            throw new DomainConflictError(
              "Marketplace listing is already mapped to a different product variant",
              "LISTING_VARIANT_MISMATCH"
            );
          }
        } else {
          const existingAccountListing = await tx.marketplaceListing.findUnique({
            where: {
              marketplaceAccountId_externalSku: {
                marketplaceAccountId: lockedOrder.marketplaceAccountId,
                externalSku: itemMeta.externalSku,
              },
            },
            select: {
              workspaceId: true,
              productVariantId: true,
              isActive: true,
            },
          });
          if (existingAccountListing) {
            if (existingAccountListing.workspaceId !== tenantCtx.workspaceId) {
              throw new DomainNotFoundError(
                "Marketplace listing was not found in this workspace",
                "LISTING_NOT_FOUND"
              );
            }
            if (!existingAccountListing.isActive) {
              throw new DomainConflictError(
                "Marketplace listing for this SKU is inactive",
                "LISTING_INACTIVE"
              );
            }
            if (
              existingAccountListing.productVariantId !== null &&
              existingAccountListing.productVariantId !== dto.productVariantId
            ) {
              throw new DomainConflictError(
                "Marketplace listing for this SKU is mapped to a different product variant",
                "LISTING_VARIANT_MISMATCH"
              );
            }
          }
        }

        if (itemMeta.productVariantId === dto.productVariantId) {
          const current = await tx.orderItem.findUnique({
            where: {
              workspaceId_id: {
                workspaceId: tenantCtx.workspaceId,
                id: lockedItem.id,
              },
            },
          });
          return {
            idempotent: true as const,
            orderItem: current!,
          };
        }

        const updated = await tx.orderItem.update({
          where: {
            workspaceId_id: {
              workspaceId: tenantCtx.workspaceId,
              id: lockedItem.id,
            },
          },
          data: {
            productVariantId: dto.productVariantId,
          },
        });

        await recordServiceAuditEvent(tx, {
          context: tenantCtx,
          action: ORDER_SHIPMENT_AUDIT_ACTIONS.ORDER_ITEM_MAPPED,
          resource: "OrderItem",
          resourceId: updated.id,
          metadata: {
            orderId: lockedOrder.id,
            marketplaceListingId: dto.marketplaceListingId ?? null,
            previousProductVariantId: itemMeta.productVariantId,
            productVariantId: updated.productVariantId,
          },
        });

        return {
          idempotent: false as const,
          orderItem: updated,
        };
      })
    );
  } catch (err) {
    translateServiceError(err);
  }
}

const ORDER_AUDIT_LOG_IDEMPOTENCY_SELECT = {
  id: true,
  workspaceId: true,
  action: true,
  resource: true,
  resourceId: true,
  idempotencyKey: true,
  metadata: true,
} as const;

function findOrderAuditLogInClient(
  client: unknown,
  idempotencyKey: string
): Promise<AuditLogIdempotentRecord | null> {
  const auditClient = (
    client as {
      auditLog?: {
        findUnique?: (args: {
          where: { idempotencyKey: string };
          select: typeof ORDER_AUDIT_LOG_IDEMPOTENCY_SELECT;
        }) => Promise<AuditLogIdempotentRecord | null>;
      };
    } | null
  )?.auditLog;

  if (typeof auditClient?.findUnique !== "function") {
    return Promise.resolve(null);
  }
  return auditClient.findUnique({
    where: { idempotencyKey },
    select: ORDER_AUDIT_LOG_IDEMPOTENCY_SELECT,
  });
}

function createOrderAuditResolver() {
  return createAuditLogIdempotencyResolver({
    findExistingOutsideTx: (req) => findOrderAuditLogInClient(prisma, req.idempotencyKey),
  });
}

async function verifyOrderAuditIdempotencyInClient(
  client: unknown,
  resolver: ReturnType<typeof createAuditLogIdempotencyResolver>,
  expectedAudit: ExpectedAuditLogIdempotentRequest,
  conflictMessage: string
): Promise<AuditLogIdempotentRecord | null> {
  const existingAudit = await findOrderAuditLogInClient(client, expectedAudit.idempotencyKey);
  if (!existingAudit) {
    return null;
  }
  if (!resolver.isEquivalent(existingAudit, expectedAudit)) {
    throw new IdempotencyConflictError("AUDIT_LOG", conflictMessage);
  }
  return existingAudit;
}

/**
 * Updates COD collection status and collected amount strictly within the approved F.1 matrix.
 */
export async function updateOrderCodStatus(
  ctx: TenantContext,
  input: UpdateOrderCodStatusInput
) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(updateOrderCodStatusSchema, input);
  const nextCollected = roundNonNegativeMoneyInr(dto.codCollectedAmount, "codCollectedAmount");
  const nextStatus = dto.codCollectionStatus as CodCollectionStatus;

  const expectedMeta = {
    orderId: dto.orderId,
    codCollectionStatus: nextStatus,
    codCollectedAmount: nextCollected.toFixed(2),
  };

  try {
    if (dto.idempotencyKey) {
      const resolver = createOrderAuditResolver();
      const expectedAudit: ExpectedAuditLogIdempotentRequest = {
        workspaceId: tenantCtx.workspaceId,
        action: ORDER_SHIPMENT_AUDIT_ACTIONS.ORDER_COD_STATUS_UPDATED,
        resource: "Order",
        resourceId: dto.orderId,
        idempotencyKey: dto.idempotencyKey,
        metadata: expectedMeta,
      };
      const conflictMessage =
        "Existing COD status update audit record conflicts with requested COD payload";

      const existingBeforeTx = await verifyOrderAuditIdempotencyInClient(
        prisma,
        resolver,
        expectedAudit,
        conflictMessage
      );
      if (existingBeforeTx) {
        const existingOrder = await fetchOrderWithItemsOutsideTx(tenantCtx.workspaceId, dto.orderId);
        return {
          idempotent: true as const,
          order: existingOrder!,
        };
      }

      let inTxIdempotent = false;

      const exec = await withIdempotency({
        expected: expectedAudit,
        resolver,
        executeTransaction: () =>
          withSerializableRetry(() =>
            prisma.$transaction(async (tx) => {
              inTxIdempotent = false;
              const orderMap = await lockOrdersInAscendingOrderInTx(tx, tenantCtx, [dto.orderId]);
              const lockedOrder = orderMap.get(dto.orderId)!;

              // Re-check idempotency after acquiring the Order FOR UPDATE lock and before CANCELLED/matrix checks.
              const existingInTx = await verifyOrderAuditIdempotencyInClient(
                tx,
                resolver,
                expectedAudit,
                conflictMessage
              );
              if (existingInTx) {
                inTxIdempotent = true;
                return existingInTx;
              }

              if (lockedOrder.orderStatus === "CANCELLED") {
                throw new DomainConflictError(
                  "Cannot update COD status for a cancelled order",
                  "ORDER_ALREADY_CANCELLED"
                );
              }

              assertValidCodPaymentMatrix({
                paymentMethod: lockedOrder.paymentMethod as PaymentMethod,
                codCollectionStatus: nextStatus,
                totalAmount: toDecimal(lockedOrder.totalAmount),
                codCollectedAmount: nextCollected,
              });

              await tx.order.update({
                where: {
                  workspaceId_id: {
                    workspaceId: tenantCtx.workspaceId,
                    id: lockedOrder.id,
                  },
                },
                data: {
                  codCollectionStatus: nextStatus,
                  codCollectedAmount: nextCollected,
                },
              });

              return recordServiceAuditEvent(tx, {
                context: tenantCtx,
                action: ORDER_SHIPMENT_AUDIT_ACTIONS.ORDER_COD_STATUS_UPDATED,
                resource: "Order",
                resourceId: lockedOrder.id,
                idempotencyKey: dto.idempotencyKey,
                metadata: expectedMeta,
              });
            })
          ),
      });

      const updatedOrder = await fetchOrderWithItemsOutsideTx(tenantCtx.workspaceId, dto.orderId);
      return {
        idempotent: exec.idempotent || inTxIdempotent,
        order: updatedOrder!,
      };
    }

    const updatedOrder = await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const orderMap = await lockOrdersInAscendingOrderInTx(tx, tenantCtx, [dto.orderId]);
        const lockedOrder = orderMap.get(dto.orderId)!;

        if (lockedOrder.orderStatus === "CANCELLED") {
          throw new DomainConflictError(
            "Cannot update COD status for a cancelled order",
            "ORDER_ALREADY_CANCELLED"
          );
        }

        assertValidCodPaymentMatrix({
          paymentMethod: lockedOrder.paymentMethod as PaymentMethod,
          codCollectionStatus: nextStatus,
          totalAmount: toDecimal(lockedOrder.totalAmount),
          codCollectedAmount: nextCollected,
        });

        const updated = await tx.order.update({
          where: {
            workspaceId_id: {
              workspaceId: tenantCtx.workspaceId,
              id: lockedOrder.id,
            },
          },
          data: {
            codCollectionStatus: nextStatus,
            codCollectedAmount: nextCollected,
          },
          include: {
            items: {
              orderBy: [{ externalLineKey: "asc" }, { id: "asc" }],
            },
          },
        });

        await recordServiceAuditEvent(tx, {
          context: tenantCtx,
          action: ORDER_SHIPMENT_AUDIT_ACTIONS.ORDER_COD_STATUS_UPDATED,
          resource: "Order",
          resourceId: lockedOrder.id,
          metadata: expectedMeta,
        });

        return updated;
      })
    );

    return {
      idempotent: false as const,
      order: updatedOrder,
    };
  } catch (err) {
    translateServiceError(err);
  }
}

interface ItemCancellationRequest {
  orderItemId: string;
  cancelQty: number;
}

interface PartitionAllocationBreakdown {
  orderItemId: string;
  cancelQty: number;
  takenShortage: number;
  takenUncommitted: number;
  takenUnallocatedReserved: number;
  takenUndispatchedAllocated: number;
  releasedMovements: InventoryMovement[];
}

async function executeAtomicOrderCancellation(params: {
  tenantCtx: ReturnType<typeof requireServiceTenantContext>;
  orderId: string;
  warehouseId?: string;
  mode: "FULL_ORDER" | "ITEMS";
  requestedItems: readonly ItemCancellationRequest[] | null;
  reason: string | null;
  idempotencyKey?: string;
}) {
  const { tenantCtx, orderId, warehouseId, mode, requestedItems, reason, idempotencyKey } = params;

  // Read-only preflight outside lock acquisition
  const preOrder = await prisma.order.findFirst({
    where: {
      id: orderId,
      workspaceId: tenantCtx.workspaceId,
    },
    include: {
      items: {
        orderBy: [{ id: "asc" }],
      },
    },
  });

  if (!preOrder) {
    throw new DomainNotFoundError("Order was not found in this workspace", "ORDER_NOT_FOUND");
  }

  const normalizedRequests: ItemCancellationRequest[] =
    mode === "FULL_ORDER"
      ? preOrder.items
          .map((item) => ({
            orderItemId: item.id,
            cancelQty: item.quantity - item.cancelledQty,
          }))
          .filter((entry) => entry.cancelQty > 0)
      : [...(requestedItems ?? [])].sort((a, b) =>
          a.orderItemId < b.orderItemId ? -1 : a.orderItemId > b.orderItemId ? 1 : 0
        );

  const action =
    mode === "FULL_ORDER"
      ? ORDER_SHIPMENT_AUDIT_ACTIONS.ORDER_CANCELLED
      : ORDER_SHIPMENT_AUDIT_ACTIONS.ORDER_ITEM_CANCELLED;

  const auditExpectedMetadata = {
    orderId,
    mode,
    reason,
    items:
      mode === "FULL_ORDER"
        ? preOrder.items
            .map((i) => ({ orderItemId: i.id, quantity: i.quantity }))
            .sort((a, b) =>
              a.orderItemId < b.orderItemId ? -1 : a.orderItemId > b.orderItemId ? 1 : 0
            )
        : normalizedRequests.map((r) => ({
            orderItemId: r.orderItemId,
            cancelQty: r.cancelQty,
          })),
  };

  const cancellationAuditResolver = idempotencyKey ? createOrderAuditResolver() : null;
  const expectedCancellationAudit: ExpectedAuditLogIdempotentRequest | null = idempotencyKey
    ? {
        workspaceId: tenantCtx.workspaceId,
        action,
        resource: "Order",
        resourceId: orderId,
        idempotencyKey,
        metadata: auditExpectedMetadata,
      }
    : null;
  const cancellationConflictMessage =
    "Existing cancellation audit record conflicts with requested order cancellation";

  if (expectedCancellationAudit && cancellationAuditResolver) {
    const existingAudit = await verifyOrderAuditIdempotencyInClient(
      prisma,
      cancellationAuditResolver,
      expectedCancellationAudit,
      cancellationConflictMessage
    );
    if (existingAudit) {
      const orderSnapshot = await fetchOrderWithItemsOutsideTx(tenantCtx.workspaceId, orderId);
      return {
        idempotent: true as const,
        order: orderSnapshot!,
        orderStatus: orderSnapshot!.orderStatus,
        cancelledOrderToCancelled: orderSnapshot!.orderStatus === "CANCELLED",
        partitions: [] as PartitionAllocationBreakdown[],
      };
    }
  }

  if (preOrder.orderStatus === "CANCELLED") {
    throw new DomainConflictError("Order is already cancelled", "ORDER_ALREADY_CANCELLED");
  }

  if (normalizedRequests.length === 0) {
    throw new DomainConflictError(
      "Order has no remaining uncancelled item quantities",
      "NO_CANCELLABLE_QUANTITY"
    );
  }

  const seenReqIds = new Set<string>();
  const orderItemsById = new Map(preOrder.items.map((item) => [item.id, item]));
  const variantIdsSet = new Set<string>();
  const targetOrderItemIds: string[] = [];

  for (const req of normalizedRequests) {
    if (seenReqIds.has(req.orderItemId)) {
      throw new DomainValidationError(
        `Duplicate orderItemId "${req.orderItemId}" in cancellation request`,
        "DUPLICATE_ORDER_ITEM_ID"
      );
    }
    seenReqIds.add(req.orderItemId);
    const existingItem = orderItemsById.get(req.orderItemId);
    if (!existingItem) {
      throw new DomainNotFoundError(
        "Order item does not belong to the specified order in this workspace",
        "ORDER_ITEM_NOT_FOUND"
      );
    }
    targetOrderItemIds.push(existingItem.id);
    if (existingItem.productVariantId !== null) {
      variantIdsSet.add(existingItem.productVariantId);
    }
  }

  const sortedTargetOrderItemIds = sortTextIdsAsc(targetOrderItemIds);
  const allOrderItemIdsSorted = sortTextIdsAsc(preOrder.items.map((i) => i.id));
  const sortedVariantIds = sortTextIdsAsc([...variantIdsSet]);
  const txBaseKey = idempotencyKey ?? `ord_can_${randomUUID().replaceAll("-", "")}`;

  let capturedPartitions: PartitionAllocationBreakdown[] = [];
  let inTxIdempotent = false;

  const runCoreTransaction = async () =>
    withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        inTxIdempotent = false;
        const warehouse = await resolveWorkspaceWarehouseInTx(
          tx,
          tenantCtx.workspaceId,
          warehouseId
        );

        // Global §7.0 lock order:
        // InventoryBalance (variantId ASC) -> Order (id ASC) -> InventoryShortage (detectedAt ASC, id ASC)
        // -> OrderItem (id ASC) -> InventoryReservation (createdAt ASC, id ASC)
        // -> Shipment (id ASC) -> ShipmentItem (id ASC)
        const balanceMap: Map<string, InventoryBalance> =
          sortedVariantIds.length > 0
            ? await ensureAndLockInventoryBalancesInTx(
                tx,
                tenantCtx.workspaceId,
                warehouse.id,
                sortedVariantIds
              )
            : new Map();

        const orderMap = await lockOrdersInAscendingOrderInTx(tx, tenantCtx, [orderId]);
        const lockedOrder = orderMap.get(orderId)!;

        const lockedShortages = await lockOrderItemShortagesInTx(
          tx,
          tenantCtx,
          sortedTargetOrderItemIds
        );
        const shortageByOrderItemId = new Map(lockedShortages.map((s) => [s.orderItemId, s]));

        const lockedOrderItemsMap = await lockOrderItemsInAscendingOrderInTx(
          tx,
          tenantCtx,
          allOrderItemIdsSorted
        );

        const lockedReservations = await lockOrderItemReservationsInTx(
          tx,
          tenantCtx,
          sortedTargetOrderItemIds
        );
        const reservationsByOrderItemId = new Map<string, typeof lockedReservations>();
        for (const r of lockedReservations) {
          const list = reservationsByOrderItemId.get(r.orderItemId) ?? [];
          list.push(r);
          reservationsByOrderItemId.set(r.orderItemId, list);
        }

        const shipmentLocks = await lockShipmentsAndItemsInAscendingOrderInTx(
          tx,
          tenantCtx.workspaceId,
          [],
          allOrderItemIdsSorted
        );

        // Re-check cancellation idempotency under held §7.0 locks before terminal/quantity checks.
        if (expectedCancellationAudit && cancellationAuditResolver) {
          const existingAuditInTx = await verifyOrderAuditIdempotencyInClient(
            tx,
            cancellationAuditResolver,
            expectedCancellationAudit,
            cancellationConflictMessage
          );
          if (existingAuditInTx) {
            inTxIdempotent = true;
            return existingAuditInTx;
          }
        }

        if (lockedOrder.orderStatus === "CANCELLED") {
          throw new DomainConflictError("Order is already cancelled", "ORDER_ALREADY_CANCELLED");
        }

        if (mode === "FULL_ORDER") {
          for (const si of shipmentLocks.itemsById.values()) {
            if (si.dispatchedQty > 0 || si.handedOverQty > 0) {
              throw new DomainConflictError(
                "Cannot execute full pre-dispatch order cancellation when items have already been dispatched",
                "ORDER_HAS_DISPATCHED_ITEMS"
              );
            }
          }
        }

        const shipmentItemsByOrderItemId = new Map<
          string,
          Array<{
            id: string;
            shipmentId: string;
            allocatedQty: number;
            packedQty: number;
            dispatchedQty: number;
            handedOverQty: number;
            cancelledQty: number;
          }>
        >();
        for (const si of shipmentLocks.itemsById.values()) {
          const list = shipmentItemsByOrderItemId.get(si.orderItemId) ?? [];
          list.push(si);
          shipmentItemsByOrderItemId.set(si.orderItemId, list);
        }

        const impactedShipmentIds = new Set<string>();
        const localPartitions: PartitionAllocationBreakdown[] = [];

        for (const req of normalizedRequests) {
          const oi = lockedOrderItemsMap.get(req.orderItemId);
          if (!oi || oi.orderId !== lockedOrder.id) {
            throw new DomainNotFoundError(
              "Order item was not found in this order",
              "ORDER_ITEM_NOT_FOUND"
            );
          }

          const orderableBefore = oi.quantity - oi.cancelledQty;
          if (req.cancelQty <= 0 || req.cancelQty > orderableBefore) {
            throw new DomainConflictError(
              `Requested cancelQty (${req.cancelQty}) exceeds remaining orderable quantity (${orderableBefore})`,
              "EXCEEDS_ORDER_ITEM_QUANTITY"
            );
          }

          if (mode === "FULL_ORDER" && req.cancelQty !== orderableBefore) {
            throw new DomainConflictError(
              "Order item quantities changed concurrently; retry full order cancellation",
              "CONCURRENT_ORDER_MUTATION"
            );
          }

          const itemReservations = reservationsByOrderItemId.get(oi.id) ?? [];
          const reservedNet = itemReservations.reduce(
            (sum, r) => sum + (r.reservedQty - r.releasedQty),
            0
          );
          const remainingReserved = itemReservations.reduce(
            (sum, r) => sum + (r.reservedQty - r.releasedQty - r.consumedQty),
            0
          );

          const shortage = shortageByOrderItemId.get(oi.id) ?? null;
          const unmetShortage =
            shortage && (shortage.status === "OPEN" || shortage.status === "PARTIALLY_RESOLVED")
              ? shortage.shortageQty - shortage.resolvedQty
              : 0;

          if (unmetShortage < 0) {
            throw new InvalidInventoryInvariantError(
              "Shortage resolvedQty exceeds shortageQty",
              "INVALID_SHORTAGE_STATE"
            );
          }

          const uncommittedQty = orderableBefore - (reservedNet + unmetShortage);
          if (uncommittedQty < 0) {
            throw new InvalidInventoryInvariantError(
              "Order item commitments exceed orderable quantity",
              "INVALID_COMMITMENT_STATE"
            );
          }

          const itemShipmentRows = shipmentItemsByOrderItemId.get(oi.id) ?? [];
          let activeAllocated = 0;
          let undispatchedAllocated = 0;
          let unpackedUndispatched = 0;

          for (const si of itemShipmentRows) {
            const active = si.allocatedQty - si.cancelledQty;
            const undispatched = active - si.dispatchedQty;
            const unpacked = active - si.packedQty;
            if (active < 0 || undispatched < 0 || unpacked < 0) {
              throw new InvalidInventoryInvariantError(
                "ShipmentItem counters violate frozen bounds",
                "INVALID_QUANTITY_INVARIANT"
              );
            }
            activeAllocated += active;
            undispatchedAllocated += undispatched;
            unpackedUndispatched += unpacked;
          }

          if (activeAllocated > reservedNet || undispatchedAllocated > remainingReserved) {
            throw new InvalidInventoryInvariantError(
              `Active undispatched shipment allocations (${undispatchedAllocated}) exceed remaining reserved quantity (${remainingReserved})`,
              "ALLOCATION_EXCEEDS_RESERVATION"
            );
          }

          const unallocatedReserved = remainingReserved - undispatchedAllocated;

          // Approved F.6 exact `shortage_first` partition:
          // 1. unmetShortage -> 2. uncommittedQty -> 3. unallocatedReserved -> 4. undispatchedAllocated (unpack_first)
          let remainingToCancel = req.cancelQty;
          let takenShortage = 0;

          if (unmetShortage > 0) {
            if (remainingToCancel < unmetShortage) {
              throw new DomainConflictError(
                `Partial cancellation (${remainingToCancel}) cannot overlap only part of unmet inventory shortage (${unmetShortage})`,
                "PARTIAL_SHORTAGE_CANCELLATION_NOT_SUPPORTED"
              );
            }
            takenShortage = unmetShortage;
            remainingToCancel -= takenShortage;
          }

          const takenUncommitted = Math.min(remainingToCancel, uncommittedQty);
          remainingToCancel -= takenUncommitted;

          const takenUnallocatedReserved = Math.min(remainingToCancel, unallocatedReserved);
          remainingToCancel -= takenUnallocatedReserved;

          let takenUndispatchedAllocated = 0;
          if (remainingToCancel > 0) {
            if (remainingToCancel > undispatchedAllocated) {
              throw new DomainConflictError(
                `Cannot cancel ${remainingToCancel} already-dispatched units pre-dispatch`,
                "EXCEEDS_UNDISPATCHED_QUANTITY"
              );
            }
            if (remainingToCancel > unpackedUndispatched) {
              throw new DomainConflictError(
                "Cannot cancel packed undispatched shipment quantities without an approved unpack operation",
                "PACKED_QUANTITY_UNPACK_REQUIRED"
              );
            }

            takenUndispatchedAllocated = remainingToCancel;
            let shipmentRem = takenUndispatchedAllocated;
            for (const si of itemShipmentRows) {
              if (shipmentRem === 0) break;
              const availableUnpacked = si.allocatedQty - si.cancelledQty - si.packedQty;
              if (availableUnpacked <= 0) continue;

              const takeSi = Math.min(shipmentRem, availableUnpacked);
              const nextCancelled = si.cancelledQty + takeSi;

              await tx.shipmentItem.update({
                where: {
                  workspaceId_id: {
                    workspaceId: tenantCtx.workspaceId,
                    id: si.id,
                  },
                },
                data: {
                  cancelledQty: nextCancelled,
                },
              });

              const lockedRow = shipmentLocks.itemsById.get(si.id);
              if (lockedRow) {
                lockedRow.cancelledQty = nextCancelled;
              }
              si.cancelledQty = nextCancelled;
              impactedShipmentIds.add(si.shipmentId);
              shipmentRem -= takeSi;
            }

            remainingToCancel = 0;
          }

          if (takenShortage > 0 && shortage) {
            await cancelInventoryShortageInTx(tx, tenantCtx, shortage, {
              reason: reason ?? "Order cancellation",
            });
          }

          const totalToRelease = takenUnallocatedReserved + takenUndispatchedAllocated;
          const releasedMovements: InventoryMovement[] = [];

          if (totalToRelease > 0) {
            if (oi.productVariantId === null) {
              throw new InvalidInventoryInvariantError(
                "Reserved inventory cannot exist for unmapped order item",
                "UNMAPPED_ITEM_RESERVATION_CONFLICT"
              );
            }

            const lockedBalance = balanceMap.get(oi.productVariantId);
            if (!lockedBalance) {
              throw new DomainNotFoundError(
                "Inventory balance lock missing for variant",
                "INVENTORY_BALANCE_LOCK_MISSING"
              );
            }

            const releaseRes = await releaseOrderItemReservationsInTx(
              tx,
              tenantCtx,
              lockedBalance,
              oi,
              {
                warehouseId: warehouse.id,
                qty: totalToRelease,
                idempotencyKey: `${txBaseKey}:rel:${oi.id}`,
                sourceEventId: txBaseKey,
                notes: reason,
              }
            );
            balanceMap.set(oi.productVariantId, releaseRes.balance);
            releasedMovements.push(releaseRes.movement);
          }

          const nextItemCancelledQty = oi.cancelledQty + req.cancelQty;
          await tx.orderItem.update({
            where: {
              workspaceId_id: {
                workspaceId: tenantCtx.workspaceId,
                id: oi.id,
              },
            },
            data: {
              cancelledQty: nextItemCancelledQty,
            },
          });
          oi.cancelledQty = nextItemCancelledQty;

          localPartitions.push({
            orderItemId: oi.id,
            cancelQty: req.cancelQty,
            takenShortage,
            takenUncommitted,
            takenUnallocatedReserved,
            takenUndispatchedAllocated,
            releasedMovements,
          });
        }

        // Atomically invalidate readiness & recompute §7.6 internalStatus on impacted shipments
        for (const shipmentId of sortTextIdsAsc([...impactedShipmentIds])) {
          const shipment = shipmentLocks.shipmentsById.get(shipmentId)!;
          const shipmentItems = shipmentLocks.itemsByShipmentId.get(shipmentId) ?? [];
          await applyShipmentStateAndStatusInTx(tx, tenantCtx.workspaceId, shipment, shipmentItems, {
            invalidateReadiness: true,
          });
        }

        // F.5: Only full pre-dispatch cancellation sets Order.orderStatus = CANCELLED
        const allItemsCancelled = [...lockedOrderItemsMap.values()].every(
          (item) => item.cancelledQty === item.quantity
        );
        const anyDispatchedOnOrder = [...shipmentLocks.itemsById.values()].some(
          (si) => si.dispatchedQty > 0
        );
        const nextOrderStatus: OrderStatus =
          allItemsCancelled && !anyDispatchedOnOrder ? "CANCELLED" : "PENDING";

        if (nextOrderStatus !== lockedOrder.orderStatus) {
          await tx.order.update({
            where: {
              workspaceId_id: {
                workspaceId: tenantCtx.workspaceId,
                id: lockedOrder.id,
              },
            },
            data: {
              orderStatus: nextOrderStatus,
            },
          });
        }

        capturedPartitions = localPartitions;

        return recordServiceAuditEvent(tx, {
          context: tenantCtx,
          action,
          resource: "Order",
          resourceId: lockedOrder.id,
          idempotencyKey,
          metadata: auditExpectedMetadata,
        });
      })
    );

  if (expectedCancellationAudit && cancellationAuditResolver) {
    const exec = await withIdempotency({
      expected: expectedCancellationAudit,
      resolver: cancellationAuditResolver,
      executeTransaction: runCoreTransaction,
    });

    const orderSnapshot = await fetchOrderWithItemsOutsideTx(tenantCtx.workspaceId, orderId);
    return {
      idempotent: exec.idempotent || inTxIdempotent,
      order: orderSnapshot!,
      orderStatus: orderSnapshot!.orderStatus,
      cancelledOrderToCancelled: orderSnapshot!.orderStatus === "CANCELLED",
      partitions: capturedPartitions,
    };
  }

  await runCoreTransaction();
  const orderSnapshot = await fetchOrderWithItemsOutsideTx(tenantCtx.workspaceId, orderId);
  return {
    idempotent: false as const,
    order: orderSnapshot!,
    orderStatus: orderSnapshot!.orderStatus,
    cancelledOrderToCancelled: orderSnapshot!.orderStatus === "CANCELLED",
    partitions: capturedPartitions,
  };
}

/**
 * Cancels an entire eligible pre-dispatch `Order` following F.5 and F.6 (`shortage_first` &
 * `unpack_first`), transitioning `Order.orderStatus` from `PENDING` to `CANCELLED`.
 */
export async function cancelOrder(ctx: TenantContext, input: CancelOrderInput) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(cancelOrderSchema, input);

  try {
    return await executeAtomicOrderCancellation({
      tenantCtx,
      orderId: dto.orderId,
      warehouseId: dto.warehouseId,
      mode: "FULL_ORDER",
      requestedItems: null,
      reason: dto.reason ?? null,
      idempotencyKey: dto.idempotencyKey,
    });
  } catch (err) {
    translateServiceError(err);
  }
}

/**
 * Atomically cancels specified `OrderItem` quantities following F.5 & F.6 (`shortage_first` and
 * `unpack_first`), keeping `Order.orderStatus = PENDING` while uncancelled items remain.
 */
export async function cancelOrderItems(ctx: TenantContext, input: CancelOrderItemsInput) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(cancelOrderItemsSchema, input, {
    nestedArrayField: "items",
    nestedItemSchema: cancelOrderItemQuantitySchema,
  });

  try {
    return await executeAtomicOrderCancellation({
      tenantCtx,
      orderId: dto.orderId,
      warehouseId: dto.warehouseId,
      mode: "ITEMS",
      requestedItems: dto.items.map((item) => ({
        orderItemId: item.orderItemId,
        cancelQty: item.cancelQty,
      })),
      reason: dto.reason ?? null,
      idempotencyKey: dto.idempotencyKey,
    });
  } catch (err) {
    translateServiceError(err);
  }
}
