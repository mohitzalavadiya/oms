import {
  Prisma,
  type Order,
  type OrderItem,
  type RefundDisputeStatus,
  type RefundItem,
  type RefundStatus,
  type RefundTransaction,
  type ReturnItem,
  type ReturnRequest,
} from "@prisma/client";
import {
  PHASE_3_5_AUDIT_ACTIONS,
  createRefundTransactionInputSchema,
  recordRefundRecoveryInputSchema,
  updateRefundDisputeStatusInputSchema,
  updateRefundStatusInputSchema,
  type CreateRefundTransactionInput,
  type RecordRefundRecoveryInput,
  type UpdateRefundDisputeStatusInput,
  type UpdateRefundStatusInput,
} from "@oms/shared";
import { prisma } from "../client";
import {
  IdempotencyConflictError,
  createAuditLogIdempotencyResolver,
  withIdempotency,
} from "../transactions/idempotency";
import { withSerializableRetry } from "../transactions/retry";
import type { TenantContext } from "../transactions/tenant-context";
import {
  DomainConflictError,
  DomainNotFoundError,
  DomainValidationError,
  recordServiceAuditEvent,
  requireServiceTenantContext,
  translateServiceError,
  validateServiceDto,
} from "./errors";

export interface OrderItemCeilingDetail {
  orderItemId: string;
  activeLinePaise: number;
  cancelledLinePaise: number;
  allocatedAdjustmentPaise: number;
  ceilingPaise: number;
  ceilingDecimal: Prisma.Decimal;
}

export interface OrderRefundAllocationSummary {
  fullLineSumPaise: number;
  activeLineSumPaise: number;
  sharedOrderAdjustmentPaise: number;
  activeSharedAdjustmentPaise: number;
  activeOrderCeilingPaise: number;
  activeOrderCeilingDecimal: Prisma.Decimal;
  itemsByOrderItemId: Map<string, OrderItemCeilingDetail>;
}

export interface RefundTransactionWithItems extends RefundTransaction {
  items: RefundItem[];
}

export interface RefundMutationResult {
  idempotent: boolean;
  refundTransaction: RefundTransactionWithItems;
}

const COMMITTED_REFUND_STATUSES = new Set<RefundStatus>([
  "REQUESTED",
  "APPROVED",
  "PENDING",
  "INITIATED",
  "COMPLETED",
]);

const VALID_REFUND_STATUS_TRANSITIONS: Record<RefundStatus, readonly RefundStatus[]> = {
  REQUESTED: ["APPROVED", "REJECTED"],
  APPROVED: ["PENDING", "INITIATED"],
  PENDING: ["INITIATED", "FAILED"],
  INITIATED: ["COMPLETED", "FAILED"],
  FAILED: ["PENDING"],
  COMPLETED: [],
  REJECTED: [],
  REVERSED: [],
};

export function toPaise(amount: Prisma.Decimal | string | number | null | undefined): number {
  if (amount === null || amount === undefined) return 0;
  const num = typeof amount === "number" ? amount : Number(amount.toString());
  return Math.round(num * 100);
}

export function paiseToDecimal(paise: number): Prisma.Decimal {
  const sign = paise < 0 ? "-" : "";
  const abs = Math.abs(Math.trunc(paise));
  const rupees = Math.floor(abs / 100);
  const rem = abs % 100;
  return new Prisma.Decimal(`${sign}${rupees}.${String(rem).padStart(2, "0")}`);
}

/**
 * Pure §6.1 Mathematically Complete Order-Item Refundable Ceiling Allocation
 * with deterministic largest-remainder paise rounding (`rem DESC, OrderItem.id ASC`).
 */
export function computeOrderItemRefundableCeilings(
  order: Pick<Order, "totalAmount">,
  orderItems: ReadonlyArray<Pick<OrderItem, "id" | "quantity" | "cancelledQty" | "lineTotal">>
): OrderRefundAllocationSummary {
  const activeMeta: Array<{
    id: string;
    activeLinePaise: number;
    cancelledLinePaise: number;
    allocatedAdjustmentPaise: number;
  }> = [];

  let fullLineSumPaise = 0;
  let activeLineSumPaise = 0;

  for (const oi of orderItems) {
    const lineTotalPaise = toPaise(oi.lineTotal);
    fullLineSumPaise += lineTotalPaise;
    const eligibleQty = oi.quantity - oi.cancelledQty;
    let activeLinePaise = 0;
    if (oi.quantity > 0 && eligibleQty > 0) {
      activeLinePaise = Math.round((lineTotalPaise * eligibleQty) / oi.quantity);
    }
    const cancelledLinePaise = lineTotalPaise - activeLinePaise;
    activeLineSumPaise += activeLinePaise;
    activeMeta.push({
      id: oi.id,
      activeLinePaise,
      cancelledLinePaise,
      allocatedAdjustmentPaise: 0,
    });
  }

  const orderTotalPaise = toPaise(order.totalAmount);
  const sharedOrderAdjustmentPaise = orderTotalPaise - fullLineSumPaise;
  const activeSharedAdjustmentPaise =
    fullLineSumPaise > 0
      ? Math.round((sharedOrderAdjustmentPaise * activeLineSumPaise) / fullLineSumPaise)
      : 0;

  if (activeLineSumPaise > 0 && activeSharedAdjustmentPaise !== 0) {
    const shares = activeMeta
      .filter((m) => m.activeLinePaise > 0)
      .map((m) => {
        const exact = (activeSharedAdjustmentPaise * m.activeLinePaise) / activeLineSumPaise;
        const base = Math.trunc(exact);
        const rem = Math.abs(exact - base);
        return { item: m, base, rem };
      });

    let allocatedSum = 0;
    for (const s of shares) {
      s.item.allocatedAdjustmentPaise = s.base;
      allocatedSum += s.base;
    }

    const remainingPaise = activeSharedAdjustmentPaise - allocatedSum;
    const step = remainingPaise >= 0 ? 1 : -1;
    const count = Math.abs(remainingPaise);

    shares.sort((a, b) => {
      if (b.rem !== a.rem) return b.rem - a.rem;
      return a.item.id < b.item.id ? -1 : a.item.id > b.item.id ? 1 : 0;
    });

    for (let i = 0; i < count && i < shares.length; i += 1) {
      shares[i]!.item.allocatedAdjustmentPaise += step;
    }
  }

  const itemsByOrderItemId = new Map<string, OrderItemCeilingDetail>();
  let activeOrderCeilingPaise = 0;

  for (const m of activeMeta) {
    const ceilingPaise = Math.max(0, m.activeLinePaise + m.allocatedAdjustmentPaise);
    activeOrderCeilingPaise += ceilingPaise;
    itemsByOrderItemId.set(m.id, {
      orderItemId: m.id,
      activeLinePaise: m.activeLinePaise,
      cancelledLinePaise: m.cancelledLinePaise,
      allocatedAdjustmentPaise: m.allocatedAdjustmentPaise,
      ceilingPaise,
      ceilingDecimal: paiseToDecimal(ceilingPaise),
    });
  }

  return {
    fullLineSumPaise,
    activeLineSumPaise,
    sharedOrderAdjustmentPaise,
    activeSharedAdjustmentPaise,
    activeOrderCeilingPaise,
    activeOrderCeilingDecimal: paiseToDecimal(activeOrderCeilingPaise),
    itemsByOrderItemId,
  };
}

/**
 * Computes authoritative order-level refund ceiling per D3.5-8 (COD) and D3.5-10 (Prepaid).
 */
export function resolveApprovedOrderRefundCeilingPaise(params: {
  order: Pick<Order, "paymentMethod" | "codCollectionStatus" | "codCollectedAmount" | "rawPayloadJson">;
  activeOrderCeilingPaise: number;
  prepaidCaptureVerified?: boolean;
  prepaidCaptureReference?: string | null;
  marketplaceContractualEvidence?: string | null;
}): number {
  const { order, activeOrderCeilingPaise } = params;

  if (order.paymentMethod === "COD") {
    if (
      order.codCollectionStatus === "UNVERIFIED" ||
      order.codCollectionStatus === "NOT_APPLICABLE"
    ) {
      throw new DomainConflictError(
        `COD refund capacity is 0.00 while codCollectionStatus is ${order.codCollectionStatus}`,
        "COD_COLLECTION_UNVERIFIED"
      );
    }
    return Math.min(activeOrderCeilingPaise, toPaise(order.codCollectedAmount));
  }

  // PREPAID (D3.5-10): fail closed unless verified capture evidence or verified marketplace contractual evidence
  const rawPayload = (order.rawPayloadJson ?? {}) as Record<string, unknown>;
  const hasVerifiedMarketplaceContract =
    Boolean(params.marketplaceContractualEvidence) ||
    rawPayload.contractualRefundVerified === true;
  const hasVerifiedManualCapture =
    params.prepaidCaptureVerified === true && Boolean(params.prepaidCaptureReference);

  if (!hasVerifiedMarketplaceContract && !hasVerifiedManualCapture) {
    throw new DomainConflictError(
      "Prepaid refund blocked: verified capture or marketplace contractual evidence is required",
      "PREPAID_CAPTURE_UNVERIFIED"
    );
  }

  return activeOrderCeilingPaise;
}

function computeCommittedCapacities(
  transactions: ReadonlyArray<RefundTransaction>,
  refundItems: ReadonlyArray<RefundItem>
): {
  committedOrderPaise: number;
  committedByOrderItemPaise: Map<string, number>;
} {
  const committedTxIds = new Set<string>();
  let committedOrderPaise = 0;

  for (const rt of transactions) {
    if (COMMITTED_REFUND_STATUSES.has(rt.status)) {
      committedTxIds.add(rt.id);
      committedOrderPaise += toPaise(rt.totalRefundAmount) - toPaise(rt.recoveredAmount);
    }
  }

  const committedByOrderItemPaise = new Map<string, number>();
  for (const ri of refundItems) {
    if (!committedTxIds.has(ri.refundTransactionId)) continue;
    const outstanding = toPaise(ri.amount) - toPaise(ri.recoveredAmount);
    committedByOrderItemPaise.set(
      ri.orderItemId,
      (committedByOrderItemPaise.get(ri.orderItemId) ?? 0) + outstanding
    );
  }

  return { committedOrderPaise, committedByOrderItemPaise };
}

async function lockOrderRefundGraphInTx(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  orderId: string,
  options?: {
    returnRequestId?: string | null;
    returnItemIds?: string[];
  }
): Promise<{
  order: Order;
  orderItems: OrderItem[];
  returnRequest: ReturnRequest | null;
  returnItemsById: Map<string, ReturnItem>;
  transactions: RefundTransaction[];
  refundItems: RefundItem[];
}> {
  // §8.2 Lock Order:
  // Order -> OrderItem (id ASC) -> ReturnRequest? -> ReturnItem? (id ASC) -> RefundTransaction (id ASC) -> RefundItem (id ASC)
  const orders = await tx.$queryRaw<Order[]>`
    SELECT * FROM "Order"
    WHERE "workspaceId" = ${workspaceId} AND "id" = ${orderId}
    FOR UPDATE
  `;
  const order = orders[0];
  if (!order) {
    throw new DomainNotFoundError("Order not found in workspace", "ORDER_NOT_FOUND");
  }

  const orderItems = await tx.$queryRaw<OrderItem[]>`
    SELECT * FROM "OrderItem"
    WHERE "workspaceId" = ${workspaceId} AND "orderId" = ${orderId}
    ORDER BY "id" ASC
    FOR UPDATE
  `;

  let returnRequest: ReturnRequest | null = null;
  if (options?.returnRequestId) {
    const reqs = await tx.$queryRaw<ReturnRequest[]>`
      SELECT * FROM "ReturnRequest"
      WHERE "workspaceId" = ${workspaceId}
        AND "id" = ${options.returnRequestId}
      FOR UPDATE
    `;
    returnRequest = reqs[0] ?? null;
    if (!returnRequest || returnRequest.orderId !== order.id) {
      throw new DomainNotFoundError(
        "ReturnRequest not found for this Order in workspace",
        "RETURN_REQUEST_NOT_FOUND"
      );
    }
  }

  const returnItemsById = new Map<string, ReturnItem>();
  const uniqueReturnItemIds = Array.from(new Set(options?.returnItemIds ?? [])).sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0
  );
  if (uniqueReturnItemIds.length > 0) {
    const ris = await tx.$queryRaw<ReturnItem[]>`
      SELECT * FROM "ReturnItem"
      WHERE "workspaceId" = ${workspaceId}
        AND "id" = ANY(${uniqueReturnItemIds}::text[])
      ORDER BY "id" ASC
      FOR UPDATE
    `;
    for (const ri of ris) {
      returnItemsById.set(ri.id, ri);
    }
  }

  const transactions = await tx.$queryRaw<RefundTransaction[]>`
    SELECT * FROM "RefundTransaction"
    WHERE "workspaceId" = ${workspaceId} AND "orderId" = ${orderId}
    ORDER BY "id" ASC
    FOR UPDATE
  `;

  const refundItems = await tx.$queryRaw<RefundItem[]>`
    SELECT * FROM "RefundItem"
    WHERE "workspaceId" = ${workspaceId} AND "orderId" = ${orderId}
    ORDER BY "id" ASC
    FOR UPDATE
  `;

  return { order, orderItems, returnRequest, returnItemsById, transactions, refundItems };
}

interface CanonicalRefundItemPayload {
  orderItemId: string;
  returnItemId: string | null;
  quantity: number;
  amountPaise: number;
}

function canonicalizeRefundInputItems(
  items: CreateRefundTransactionInput["items"]
): CanonicalRefundItemPayload[] {
  return items
    .map((line) => ({
      orderItemId: line.orderItemId,
      returnItemId: line.returnItemId ?? null,
      quantity: line.quantity,
      amountPaise: toPaise(line.amount),
    }))
    .sort((a, b) => {
      if (a.orderItemId !== b.orderItemId) {
        return a.orderItemId < b.orderItemId ? -1 : 1;
      }
      const aRet = a.returnItemId ?? "";
      const bRet = b.returnItemId ?? "";
      return aRet < bRet ? -1 : aRet > bRet ? 1 : 0;
    });
}

function canonicalizeExistingRefundItems(items: RefundItem[]): CanonicalRefundItemPayload[] {
  return items
    .map((item) => ({
      orderItemId: item.orderItemId,
      returnItemId: item.returnItemId ?? null,
      quantity: item.quantity,
      amountPaise: toPaise(item.amount),
    }))
    .sort((a, b) => {
      if (a.orderItemId !== b.orderItemId) {
        return a.orderItemId < b.orderItemId ? -1 : 1;
      }
      const aRet = a.returnItemId ?? "";
      const bRet = b.returnItemId ?? "";
      return aRet < bRet ? -1 : aRet > bRet ? 1 : 0;
    });
}

function assertEquivalentRefundCreationPayload(params: {
  workspaceId: string;
  dto: CreateRefundTransactionInput;
  existingTx: RefundTransaction & { items: RefundItem[] };
  existingAuditMetadata: Record<string, unknown> | null;
  resolvedMarketplaceAccountId?: string | null;
}): void {
  const { workspaceId, dto, existingTx, existingAuditMetadata, resolvedMarketplaceAccountId } = params;

  if (existingTx.workspaceId !== workspaceId || existingTx.orderId !== dto.orderId) {
    throw new IdempotencyConflictError(
      "AUDIT_LOG",
      "RefundTransaction idempotencyKey belongs to a different workspace or order"
    );
  }

  const expectedItems = canonicalizeRefundInputItems(dto.items);
  const actualItems = canonicalizeExistingRefundItems(existingTx.items);
  const expectedHeaderAdjPaise = toPaise(dto.permittedHeaderAdjustmentAmount ?? "0.00");
  const expectedTotalPaise =
    expectedItems.reduce((sum, item) => sum + item.amountPaise, 0) + expectedHeaderAdjPaise;

  const conflict = (reason: string): never => {
    throw new IdempotencyConflictError(
      "AUDIT_LOG",
      `RefundTransaction idempotencyKey payload mismatch: ${reason}`
    );
  };

  if ((existingTx.returnRequestId ?? null) !== (dto.returnRequestId ?? null)) {
    conflict("returnRequestId differs");
  }
  if (
    resolvedMarketplaceAccountId !== undefined &&
    (existingTx.marketplaceAccountId ?? null) !== (resolvedMarketplaceAccountId ?? null)
  ) {
    conflict("marketplaceAccountId differs");
  } else if (
    dto.marketplaceAccountId !== undefined &&
    (existingTx.marketplaceAccountId ?? null) !== (dto.marketplaceAccountId ?? null)
  ) {
    conflict("marketplaceAccountId differs");
  }
  if ((existingTx.externalRefundId ?? null) !== (dto.externalRefundId ?? null)) {
    conflict("externalRefundId differs");
  }
  if (toPaise(existingTx.permittedHeaderAdjustmentAmount) !== expectedHeaderAdjPaise) {
    conflict("permittedHeaderAdjustmentAmount differs");
  }
  if ((existingTx.headerAdjustmentReason ?? null) !== (dto.headerAdjustmentReason ?? null)) {
    conflict("headerAdjustmentReason differs");
  }
  if (toPaise(existingTx.totalRefundAmount) !== expectedTotalPaise) {
    conflict("totalRefundAmount differs");
  }
  if (expectedItems.length !== actualItems.length) {
    conflict("items count differs");
  }
  for (let i = 0; i < expectedItems.length; i += 1) {
    const exp = expectedItems[i]!;
    const act = actualItems[i]!;
    if (
      exp.orderItemId !== act.orderItemId ||
      exp.returnItemId !== act.returnItemId ||
      exp.quantity !== act.quantity ||
      exp.amountPaise !== act.amountPaise
    ) {
      conflict(`item allocation ${i} differs`);
    }
  }

  if (existingAuditMetadata) {
    if (
      Boolean(existingAuditMetadata.prepaidCaptureVerified ?? false) !==
      Boolean(dto.prepaidCaptureVerified ?? false)
    ) {
      conflict("prepaidCaptureVerified differs");
    }
    if (
      (existingAuditMetadata.prepaidCaptureReference ?? null) !==
      (dto.prepaidCaptureReference ?? null)
    ) {
      conflict("prepaidCaptureReference differs");
    }
    if (
      (existingAuditMetadata.marketplaceContractualEvidence ?? null) !==
      (dto.marketplaceContractualEvidence ?? null)
    ) {
      conflict("marketplaceContractualEvidence differs");
    }
  }
}

/**
 * Batch 3 Operation 6: Create RefundTransaction + RefundItem allocations (§6.1–§6.3, D3.5-8, D3.5-10).
 */
export async function recordRefundTransaction(
  ctx: TenantContext,
  input: CreateRefundTransactionInput
): Promise<RefundMutationResult> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(createRefundTransactionInputSchema, input);

  const seenItemKeys = new Set<string>();
  for (const item of dto.items) {
    const k = `${item.orderItemId}::${item.returnItemId ?? ""}`;
    if (seenItemKeys.has(k)) {
      throw new DomainValidationError("Duplicate (orderItemId, returnItemId) in refund items");
    }
    seenItemKeys.add(k);
  }

  const returnItemIds = dto.items
    .map((i) => i.returnItemId)
    .filter((v): v is string => Boolean(v));

  try {
    const existingOutside = await prisma.refundTransaction.findUnique({
      where: { idempotencyKey: dto.idempotencyKey },
      include: { items: { orderBy: { id: "asc" } } },
    });
    if (existingOutside) {
      const existingAudit = await prisma.auditLog.findUnique({
        where: { idempotencyKey: `ref:create:${tenantCtx.workspaceId}:${dto.idempotencyKey}` },
        select: { metadata: true },
      });
      assertEquivalentRefundCreationPayload({
        workspaceId: tenantCtx.workspaceId,
        dto,
        existingTx: existingOutside,
        existingAuditMetadata:
          (existingAudit?.metadata as Record<string, unknown> | null | undefined) ?? null,
      });
      return { idempotent: true, refundTransaction: existingOutside };
    }

    let inTxIdempotent = false;
    const createdTx = await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        inTxIdempotent = false;

        // 1. Strict §8.2 lock order:
        // Order -> OrderItem (ASC) -> ReturnRequest? -> ReturnItem? (ASC) -> RefundTransaction (ASC) -> RefundItem (ASC)
        const {
          order,
          orderItems,
          returnRequest: returnReq,
          returnItemsById,
          transactions,
          refundItems,
        } = await lockOrderRefundGraphInTx(tx, tenantCtx.workspaceId, dto.orderId, {
          returnRequestId: dto.returnRequestId,
          returnItemIds,
        });

        const existingInTx = await tx.refundTransaction.findUnique({
          where: { idempotencyKey: dto.idempotencyKey },
          include: { items: { orderBy: { id: "asc" } } },
        });
        if (existingInTx) {
          const existingAudit = await tx.auditLog.findUnique({
            where: { idempotencyKey: `ref:create:${tenantCtx.workspaceId}:${dto.idempotencyKey}` },
            select: { metadata: true },
          });
          assertEquivalentRefundCreationPayload({
            workspaceId: tenantCtx.workspaceId,
            dto,
            existingTx: existingInTx,
            existingAuditMetadata:
              (existingAudit?.metadata as Record<string, unknown> | null | undefined) ?? null,
            resolvedMarketplaceAccountId:
              dto.marketplaceAccountId ?? order.marketplaceAccountId ?? null,
          });
          inTxIdempotent = true;
          return existingInTx;
        }

        const orderItemsById = new Map(orderItems.map((oi) => [oi.id, oi]));
        const allocation = computeOrderItemRefundableCeilings(order, orderItems);
        const approvedOrderCeilingPaise = resolveApprovedOrderRefundCeilingPaise({
          order,
          activeOrderCeilingPaise: allocation.activeOrderCeilingPaise,
          prepaidCaptureVerified: dto.prepaidCaptureVerified,
          prepaidCaptureReference: dto.prepaidCaptureReference,
          marketplaceContractualEvidence: dto.marketplaceContractualEvidence,
        });

        const { committedOrderPaise, committedByOrderItemPaise } = computeCommittedCapacities(
          transactions,
          refundItems
        );

        let sumItemAmountsPaise = 0;
        const proposedByOrderItemPaise = new Map<string, number>();

        for (const line of dto.items) {
          const oi = orderItemsById.get(line.orderItemId);
          if (!oi) {
            throw new DomainNotFoundError(
              `OrderItem ${line.orderItemId} not found on Order ${order.id}`,
              "ORDER_ITEM_NOT_FOUND"
            );
          }

          const eligibleQty = oi.quantity - oi.cancelledQty;
          if (eligibleQty <= 0 || line.quantity > eligibleQty) {
            throw new DomainConflictError(
              `RefundItem.quantity (${line.quantity}) exceeds eligible OrderItem quantity (${eligibleQty})`,
              "REFUND_QUANTITY_EXCEEDED"
            );
          }

          if (line.returnItemId) {
            const ri = returnItemsById.get(line.returnItemId);
            if (!ri || ri.orderItemId !== oi.id) {
              throw new DomainConflictError(
                `ReturnItem ${line.returnItemId} does not belong to OrderItem ${oi.id}`,
                "RETURN_ITEM_MISMATCH"
              );
            }
            if (returnReq && ri.returnRequestId !== returnReq.id) {
              throw new DomainConflictError(
                `ReturnItem ${line.returnItemId} does not belong to ReturnRequest ${returnReq.id}`,
                "RETURN_REQUEST_MISMATCH"
              );
            }
            if (line.quantity > ri.expectedQty) {
              throw new DomainConflictError(
                `RefundItem.quantity (${line.quantity}) exceeds ReturnItem expectedQty (${ri.expectedQty})`,
                "REFUND_QUANTITY_EXCEEDED"
              );
            }
          }

          const linePaise = toPaise(line.amount);
          sumItemAmountsPaise += linePaise;
          proposedByOrderItemPaise.set(
            oi.id,
            (proposedByOrderItemPaise.get(oi.id) ?? 0) + linePaise
          );
        }

        // Per-OrderItem ceiling check
        for (const [orderItemId, proposedPaise] of proposedByOrderItemPaise.entries()) {
          const itemCeiling = allocation.itemsByOrderItemId.get(orderItemId)?.ceilingPaise ?? 0;
          const existingCommitted = committedByOrderItemPaise.get(orderItemId) ?? 0;
          if (existingCommitted + proposedPaise > itemCeiling) {
            throw new DomainConflictError(
              `Refund allocation (${proposedPaise}p) exceeds remaining item ceiling (${itemCeiling - existingCommitted}p) for OrderItem ${orderItemId}`,
              "REFUND_CAPACITY_EXCEEDED"
            );
          }
        }

        const headerAdjPaise = toPaise(dto.permittedHeaderAdjustmentAmount ?? "0.00");
        const totalRefundPaise = sumItemAmountsPaise + headerAdjPaise;

        if (committedOrderPaise + totalRefundPaise > approvedOrderCeilingPaise) {
          throw new DomainConflictError(
            `Total refund commitment exceeds approved order refund ceiling`,
            "REFUND_CAPACITY_EXCEEDED"
          );
        }

        const rt = await tx.refundTransaction.create({
          data: {
            workspaceId: tenantCtx.workspaceId,
            orderId: order.id,
            returnRequestId: returnReq?.id ?? null,
            marketplaceAccountId: dto.marketplaceAccountId ?? order.marketplaceAccountId ?? null,
            status: "REQUESTED",
            disputeStatus: "NONE",
            totalRefundAmount: paiseToDecimal(totalRefundPaise),
            permittedHeaderAdjustmentAmount: paiseToDecimal(headerAdjPaise),
            headerAdjustmentReason: dto.headerAdjustmentReason ?? null,
            externalRefundId: dto.externalRefundId ?? null,
            idempotencyKey: dto.idempotencyKey,
            createdById: tenantCtx.actorId,
          },
        });

        const createdItems: RefundItem[] = [];
        for (const line of dto.items) {
          const ri = await tx.refundItem.create({
            data: {
              workspaceId: tenantCtx.workspaceId,
              orderId: order.id,
              refundTransactionId: rt.id,
              orderItemId: line.orderItemId,
              returnItemId: line.returnItemId ?? null,
              quantity: line.quantity,
              amount: new Prisma.Decimal(line.amount),
            },
          });
          createdItems.push(ri);
        }

        await recordServiceAuditEvent(tx, {
          context: tenantCtx,
          action: PHASE_3_5_AUDIT_ACTIONS.REFUND_TRANSACTION_CREATED,
          resource: "RefundTransaction",
          resourceId: rt.id,
          idempotencyKey: `ref:create:${tenantCtx.workspaceId}:${dto.idempotencyKey}`,
          metadata: {
            orderId: order.id,
            totalRefundAmount: rt.totalRefundAmount.toString(),
            permittedHeaderAdjustmentAmount: rt.permittedHeaderAdjustmentAmount.toString(),
            prepaidCaptureVerified: Boolean(dto.prepaidCaptureVerified),
            prepaidCaptureReference: dto.prepaidCaptureReference ?? null,
            marketplaceContractualEvidence: dto.marketplaceContractualEvidence ?? null,
          },
        });

        return {
          ...rt,
          items: createdItems.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
        };
      })
    );

    return { idempotent: inTxIdempotent, refundTransaction: createdTx };
  } catch (err) {
    translateServiceError(err);
  }
}

/**
 * Batch 3 Operation 7: RefundTransaction lifecycle transitions & locked `FAILED -> PENDING` retry revalidation (§6.3, §7).
 */
export async function updateRefundStatus(
  ctx: TenantContext,
  input: UpdateRefundStatusInput
): Promise<RefundMutationResult> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(updateRefundStatusInputSchema, input);

  const auditIdempotencyKey = `ref:status:${tenantCtx.workspaceId}:${dto.idempotencyKey}`;
  const resolver = createAuditLogIdempotencyResolver({
    findExistingOutsideTx: (expected) =>
      prisma.auditLog.findUnique({ where: { idempotencyKey: expected.idempotencyKey } }),
  });

  const expected = {
    workspaceId: tenantCtx.workspaceId,
    action: PHASE_3_5_AUDIT_ACTIONS.REFUND_STATUS_UPDATED,
    resource: "RefundTransaction",
    resourceId: dto.refundTransactionId,
    idempotencyKey: auditIdempotencyKey,
    metadata: {
      refundTransactionId: dto.refundTransactionId,
      nextStatus: dto.nextStatus,
    },
  };

  try {
    const preRt = await prisma.refundTransaction.findUnique({
      where: {
        workspaceId_id: { workspaceId: tenantCtx.workspaceId, id: dto.refundTransactionId },
      },
      select: { id: true, orderId: true },
    });
    if (!preRt) {
      throw new DomainNotFoundError(
        "RefundTransaction not found in workspace",
        "REFUND_TRANSACTION_NOT_FOUND"
      );
    }

    let inTxIdempotent = false;
    const exec = await withIdempotency({
      expected,
      resolver,
      executeTransaction: () =>
        withSerializableRetry(() =>
          prisma.$transaction(async (tx) => {
            inTxIdempotent = false;

            const { order, orderItems, transactions, refundItems } =
              await lockOrderRefundGraphInTx(tx, tenantCtx.workspaceId, preRt.orderId);

            const rt = transactions.find((t) => t.id === dto.refundTransactionId);
            if (!rt) {
              throw new DomainNotFoundError(
                "RefundTransaction not found in workspace",
                "REFUND_TRANSACTION_NOT_FOUND"
              );
            }

            const existingAudit = await tx.auditLog.findUnique({
              where: { idempotencyKey: auditIdempotencyKey },
            });
            if (existingAudit) {
              if (!resolver.isEquivalent(existingAudit, expected)) {
                throw new IdempotencyConflictError(
                  "AUDIT_LOG",
                  "updateRefundStatus idempotencyKey mismatch"
                );
              }
              inTxIdempotent = true;
              return existingAudit;
            }

            const nextStatus = dto.nextStatus as RefundStatus;
            const allowed = VALID_REFUND_STATUS_TRANSITIONS[rt.status];
            if (!allowed.includes(nextStatus)) {
              throw new DomainConflictError(
                `Invalid RefundTransaction status transition ${rt.status} -> ${nextStatus}`,
                "INVALID_REFUND_STATUS_TRANSITION"
              );
            }

            // Locked FAILED -> PENDING retry capacity revalidation (§6.3)
            if (rt.status === "FAILED" && nextStatus === "PENDING") {
              const allocation = computeOrderItemRefundableCeilings(order, orderItems);
              const creationAudit = await tx.auditLog.findUnique({
                where: {
                  idempotencyKey: `ref:create:${tenantCtx.workspaceId}:${rt.idempotencyKey}`,
                },
                select: { metadata: true },
              });
              const creationMeta = (creationAudit?.metadata ?? {}) as Record<string, unknown>;

              const approvedOrderCeilingPaise = resolveApprovedOrderRefundCeilingPaise({
                order,
                activeOrderCeilingPaise: allocation.activeOrderCeilingPaise,
                prepaidCaptureVerified: creationMeta.prepaidCaptureVerified === true,
                prepaidCaptureReference:
                  typeof creationMeta.prepaidCaptureReference === "string"
                    ? creationMeta.prepaidCaptureReference
                    : null,
                marketplaceContractualEvidence:
                  typeof creationMeta.marketplaceContractualEvidence === "string"
                    ? creationMeta.marketplaceContractualEvidence
                    : null,
              });

              const { committedOrderPaise, committedByOrderItemPaise } = computeCommittedCapacities(
                transactions,
                refundItems
              );

              const failedItems = refundItems.filter((ri) => ri.refundTransactionId === rt.id);
              const failedByOrderItem = new Map<string, number>();
              let failedTotalOutstanding =
                toPaise(rt.permittedHeaderAdjustmentAmount) -
                toPaise(rt.recoveredHeaderAdjustmentAmount);

              for (const ri of failedItems) {
                const itemOutstanding = toPaise(ri.amount) - toPaise(ri.recoveredAmount);
                failedTotalOutstanding += itemOutstanding;
                failedByOrderItem.set(
                  ri.orderItemId,
                  (failedByOrderItem.get(ri.orderItemId) ?? 0) + itemOutstanding
                );
              }

              for (const [oiId, failedOiPaise] of failedByOrderItem.entries()) {
                const itemCeiling = allocation.itemsByOrderItemId.get(oiId)?.ceilingPaise ?? 0;
                const existingCommitted = committedByOrderItemPaise.get(oiId) ?? 0;
                if (existingCommitted + failedOiPaise > itemCeiling) {
                  throw new DomainConflictError(
                    `Cannot retry FAILED refund: remaining capacity exceeded for OrderItem ${oiId}`,
                    "REFUND_CAPACITY_EXCEEDED"
                  );
                }
              }

              if (committedOrderPaise + failedTotalOutstanding > approvedOrderCeilingPaise) {
                throw new DomainConflictError(
                  "Cannot retry FAILED refund: aggregate order refund ceiling exceeded",
                  "REFUND_CAPACITY_EXCEEDED"
                );
              }
            }

            await tx.refundTransaction.update({
              where: { workspaceId_id: { workspaceId: tenantCtx.workspaceId, id: rt.id } },
              data: {
                status: nextStatus,
                ...(rt.status === "FAILED" && nextStatus === "PENDING"
                  ? { retryCount: rt.retryCount + 1, failureReason: null }
                  : {}),
                ...(nextStatus === "FAILED" && dto.failureReason
                  ? { failureReason: dto.failureReason }
                  : {}),
              },
            });

            return recordServiceAuditEvent(tx, {
              context: tenantCtx,
              action: PHASE_3_5_AUDIT_ACTIONS.REFUND_STATUS_UPDATED,
              resource: "RefundTransaction",
              resourceId: rt.id,
              idempotencyKey: auditIdempotencyKey,
              metadata: {
                ...expected.metadata,
                previousStatus: rt.status,
              },
            });
          })
        ),
    });

    const hydrated = await prisma.refundTransaction.findUniqueOrThrow({
      where: { workspaceId_id: { workspaceId: tenantCtx.workspaceId, id: dto.refundTransactionId } },
      include: { items: { orderBy: { id: "asc" } } },
    });
    return {
      idempotent: exec.idempotent || inTxIdempotent,
      refundTransaction: hydrated,
    };
  } catch (err) {
    translateServiceError(err);
  }
}

/**
 * Batch 3 Operation 8: Dispute lifecycle update (`NONE <-> DISPUTED`) without restoring refund capacity (§6.3).
 */
export async function updateRefundDisputeStatus(
  ctx: TenantContext,
  input: UpdateRefundDisputeStatusInput
): Promise<RefundMutationResult> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(updateRefundDisputeStatusInputSchema, input);

  const auditIdempotencyKey = `ref:disp:${tenantCtx.workspaceId}:${dto.idempotencyKey}`;
  const resolver = createAuditLogIdempotencyResolver({
    findExistingOutsideTx: (expected) =>
      prisma.auditLog.findUnique({ where: { idempotencyKey: expected.idempotencyKey } }),
  });

  const expected = {
    workspaceId: tenantCtx.workspaceId,
    action: PHASE_3_5_AUDIT_ACTIONS.REFUND_DISPUTE_UPDATED,
    resource: "RefundTransaction",
    resourceId: dto.refundTransactionId,
    idempotencyKey: auditIdempotencyKey,
    metadata: {
      refundTransactionId: dto.refundTransactionId,
      disputeStatus: dto.disputeStatus,
      disputedAmount: dto.disputedAmount,
    },
  };

  try {
    const preRt = await prisma.refundTransaction.findUnique({
      where: {
        workspaceId_id: { workspaceId: tenantCtx.workspaceId, id: dto.refundTransactionId },
      },
      select: { id: true, orderId: true },
    });
    if (!preRt) {
      throw new DomainNotFoundError(
        "RefundTransaction not found in workspace",
        "REFUND_TRANSACTION_NOT_FOUND"
      );
    }

    let inTxIdempotent = false;
    const exec = await withIdempotency({
      expected,
      resolver,
      executeTransaction: () =>
        withSerializableRetry(() =>
          prisma.$transaction(async (tx) => {
            inTxIdempotent = false;
            const { transactions } = await lockOrderRefundGraphInTx(
              tx,
              tenantCtx.workspaceId,
              preRt.orderId
            );
            const rt = transactions.find((t) => t.id === dto.refundTransactionId);
            if (!rt) {
              throw new DomainNotFoundError(
                "RefundTransaction not found in workspace",
                "REFUND_TRANSACTION_NOT_FOUND"
              );
            }

            const existingAudit = await tx.auditLog.findUnique({
              where: { idempotencyKey: auditIdempotencyKey },
            });
            if (existingAudit) {
              if (!resolver.isEquivalent(existingAudit, expected)) {
                throw new IdempotencyConflictError(
                  "AUDIT_LOG",
                  "updateRefundDisputeStatus idempotencyKey mismatch"
                );
              }
              inTxIdempotent = true;
              return existingAudit;
            }

            if (rt.status !== "COMPLETED") {
              throw new DomainConflictError(
                `Dispute status can only be updated when RefundTransaction is COMPLETED (found ${rt.status})`,
                "INVALID_REFUND_DISPUTE_STATE"
              );
            }

            const totalPaise = toPaise(rt.totalRefundAmount);
            const recoveredPaise = toPaise(rt.recoveredAmount);
            const disputedPaise = toPaise(dto.disputedAmount);
            const targetDispute = dto.disputeStatus as RefundDisputeStatus;

            if (targetDispute === "DISPUTED" && (disputedPaise <= 0 || disputedPaise > totalPaise - recoveredPaise)) {
              throw new DomainConflictError(
                "disputedAmount must be > 0 and <= totalRefundAmount - recoveredAmount for DISPUTED",
                "INVALID_DISPUTED_AMOUNT"
              );
            }
            if (targetDispute === "NONE" && (disputedPaise !== 0 || recoveredPaise !== 0)) {
              throw new DomainConflictError(
                "disputeStatus NONE requires disputedAmount = 0 and recoveredAmount = 0",
                "INVALID_DISPUTED_AMOUNT"
              );
            }

            await tx.refundTransaction.update({
              where: { workspaceId_id: { workspaceId: tenantCtx.workspaceId, id: rt.id } },
              data: {
                disputeStatus: targetDispute,
                disputedAmount: paiseToDecimal(disputedPaise),
              },
            });

            return recordServiceAuditEvent(tx, {
              context: tenantCtx,
              action: PHASE_3_5_AUDIT_ACTIONS.REFUND_DISPUTE_UPDATED,
              resource: "RefundTransaction",
              resourceId: rt.id,
              idempotencyKey: auditIdempotencyKey,
              metadata: {
                ...expected.metadata,
                ...(dto.reason ? { reason: dto.reason } : {}),
              },
            });
          })
        ),
    });

    const hydrated = await prisma.refundTransaction.findUniqueOrThrow({
      where: { workspaceId_id: { workspaceId: tenantCtx.workspaceId, id: dto.refundTransactionId } },
      include: { items: { orderBy: { id: "asc" } } },
    });
    return {
      idempotent: exec.idempotent || inTxIdempotent,
      refundTransaction: hydrated,
    };
  } catch (err) {
    translateServiceError(err);
  }
}

/**
 * Batch 3 Operation 9: Explicit partial/full recovery allocation (`recordRefundRecovery`, §6.3).
 * Protected by service validation + PostgreSQL `RefundItem_identity_immutable_trg` + deferred `RefundTransaction_recovery_reconcile_trg`.
 */
export async function recordRefundRecovery(
  ctx: TenantContext,
  input: RecordRefundRecoveryInput
): Promise<RefundMutationResult> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(recordRefundRecoveryInputSchema, input);

  const seenRefundItemIds = new Set<string>();
  for (const alloc of dto.itemAllocations ?? []) {
    if (seenRefundItemIds.has(alloc.refundItemId)) {
      throw new DomainValidationError("Duplicate refundItemId in recovery itemAllocations");
    }
    seenRefundItemIds.add(alloc.refundItemId);
  }

  const auditIdempotencyKey = `ref:rec:${tenantCtx.workspaceId}:${dto.idempotencyKey}`;
  const resolver = createAuditLogIdempotencyResolver({
    findExistingOutsideTx: (expected) =>
      prisma.auditLog.findUnique({ where: { idempotencyKey: expected.idempotencyKey } }),
  });

  const expected = {
    workspaceId: tenantCtx.workspaceId,
    action: PHASE_3_5_AUDIT_ACTIONS.REFUND_RECOVERY_RECORDED,
    resource: "RefundTransaction",
    resourceId: dto.refundTransactionId,
    idempotencyKey: auditIdempotencyKey,
    metadata: {
      refundTransactionId: dto.refundTransactionId,
      recoveryReference: dto.recoveryReference,
      recoveryAmount: dto.recoveryAmount,
      headerAdjustmentRecoveryAmount: dto.headerAdjustmentRecoveryAmount ?? "0.00",
      itemAllocations: (dto.itemAllocations ?? []).map((a) => ({
        refundItemId: a.refundItemId,
        amount: a.amount,
      })),
    },
  };

  try {
    const preRt = await prisma.refundTransaction.findUnique({
      where: {
        workspaceId_id: { workspaceId: tenantCtx.workspaceId, id: dto.refundTransactionId },
      },
      select: { id: true, orderId: true },
    });
    if (!preRt) {
      throw new DomainNotFoundError(
        "RefundTransaction not found in workspace",
        "REFUND_TRANSACTION_NOT_FOUND"
      );
    }

    let inTxIdempotent = false;
    const exec = await withIdempotency({
      expected,
      resolver,
      executeTransaction: () =>
        withSerializableRetry(() =>
          prisma.$transaction(async (tx) => {
            inTxIdempotent = false;

            const { transactions, refundItems } = await lockOrderRefundGraphInTx(
              tx,
              tenantCtx.workspaceId,
              preRt.orderId
            );
            const rt = transactions.find((t) => t.id === dto.refundTransactionId);
            if (!rt) {
              throw new DomainNotFoundError(
                "RefundTransaction not found in workspace",
                "REFUND_TRANSACTION_NOT_FOUND"
              );
            }

            const existingAudit = await tx.auditLog.findUnique({
              where: { idempotencyKey: auditIdempotencyKey },
            });
            if (existingAudit) {
              if (!resolver.isEquivalent(existingAudit, expected)) {
                throw new IdempotencyConflictError(
                  "AUDIT_LOG",
                  "recordRefundRecovery idempotencyKey mismatch"
                );
              }
              inTxIdempotent = true;
              return existingAudit;
            }

            // Reject duplicate recoveryReference under a different idempotencyKey
            const priorRecoveries = await tx.auditLog.findMany({
              where: {
                workspaceId: tenantCtx.workspaceId,
                action: PHASE_3_5_AUDIT_ACTIONS.REFUND_RECOVERY_RECORDED,
                resource: "RefundTransaction",
                resourceId: rt.id,
              },
              select: { metadata: true },
            });
            for (const prior of priorRecoveries) {
              const pMeta = (prior.metadata ?? {}) as Record<string, unknown>;
              if (pMeta.recoveryReference === dto.recoveryReference) {
                throw new DomainConflictError(
                  `Duplicate recoveryReference ${dto.recoveryReference}`,
                  "DUPLICATE_RECOVERY_REFERENCE"
                );
              }
            }

            if (rt.status !== "COMPLETED") {
              throw new DomainConflictError(
                `Recovery can only be recorded for COMPLETED RefundTransaction (found ${rt.status})`,
                "INVALID_REFUND_RECOVERY_STATE"
              );
            }

            const recoveryPaise = toPaise(dto.recoveryAmount);
            const headerAdjRecPaise = toPaise(dto.headerAdjustmentRecoveryAmount ?? "0.00");
            const itemAllocs = dto.itemAllocations ?? [];
            const sumItemRecPaise = itemAllocs.reduce((sum, a) => sum + toPaise(a.amount), 0);

            if (sumItemRecPaise + headerAdjRecPaise !== recoveryPaise) {
              throw new DomainConflictError(
                "SUM(itemAllocations.amount) + headerAdjustmentRecoveryAmount must equal recoveryAmount",
                "RECOVERY_ALLOCATION_MISMATCH"
              );
            }

            const rtItemsById = new Map(
              refundItems
                .filter((ri) => ri.refundTransactionId === rt.id)
                .map((ri) => [ri.id, ri])
            );

            for (const alloc of itemAllocs) {
              const ri = rtItemsById.get(alloc.refundItemId);
              if (!ri) {
                throw new DomainNotFoundError(
                  `RefundItem ${alloc.refundItemId} not found on RefundTransaction`,
                  "REFUND_ITEM_NOT_FOUND"
                );
              }
              const allocPaise = toPaise(alloc.amount);
              const nextItemRecovered = toPaise(ri.recoveredAmount) + allocPaise;
              if (nextItemRecovered > toPaise(ri.amount)) {
                throw new DomainConflictError(
                  `Recovery allocation exceeds remaining unrecovered amount on RefundItem ${ri.id}`,
                  "REFUND_OVER_RECOVERY"
                );
              }
              if (allocPaise > 0) {
                await tx.refundItem.update({
                  where: { workspaceId_id: { workspaceId: tenantCtx.workspaceId, id: ri.id } },
                  data: { recoveredAmount: paiseToDecimal(nextItemRecovered) },
                });
              }
            }

            const nextHeaderRecPaise =
              toPaise(rt.recoveredHeaderAdjustmentAmount) + headerAdjRecPaise;
            if (nextHeaderRecPaise > toPaise(rt.permittedHeaderAdjustmentAmount)) {
              throw new DomainConflictError(
                "Header adjustment recovery exceeds permittedHeaderAdjustmentAmount",
                "REFUND_OVER_RECOVERY"
              );
            }

            const totalPaise = toPaise(rt.totalRefundAmount);
            const nextRecoveredPaise = toPaise(rt.recoveredAmount) + recoveryPaise;
            if (nextRecoveredPaise > totalPaise) {
              throw new DomainConflictError(
                "Total recovery exceeds totalRefundAmount",
                "REFUND_OVER_RECOVERY"
              );
            }

            const isFull = nextRecoveredPaise === totalPaise;
            const maxAllowedDisputed = totalPaise - nextRecoveredPaise;
            const nextDisputedPaise = isFull
              ? 0
              : dto.nextDisputedAmount !== undefined
                ? toPaise(dto.nextDisputedAmount)
                : Math.min(toPaise(rt.disputedAmount), maxAllowedDisputed);

            if (nextDisputedPaise < 0 || nextDisputedPaise > maxAllowedDisputed) {
              throw new DomainConflictError(
                "nextDisputedAmount must be within 0..(totalRefundAmount - recoveredAmount)",
                "INVALID_DISPUTED_AMOUNT"
              );
            }

            await tx.refundTransaction.update({
              where: { workspaceId_id: { workspaceId: tenantCtx.workspaceId, id: rt.id } },
              data: {
                recoveredHeaderAdjustmentAmount: paiseToDecimal(nextHeaderRecPaise),
                recoveredAmount: paiseToDecimal(nextRecoveredPaise),
                disputedAmount: paiseToDecimal(nextDisputedPaise),
                disputeStatus: isFull ? "FULLY_RECOVERED" : "PARTIALLY_RECOVERED",
                status: isFull ? "REVERSED" : "COMPLETED",
              },
            });

            return recordServiceAuditEvent(tx, {
              context: tenantCtx,
              action: PHASE_3_5_AUDIT_ACTIONS.REFUND_RECOVERY_RECORDED,
              resource: "RefundTransaction",
              resourceId: rt.id,
              idempotencyKey: auditIdempotencyKey,
              metadata: {
                ...expected.metadata,
                ...(dto.notes ? { notes: dto.notes } : {}),
              },
            });
          })
        ),
    });

    const hydrated = await prisma.refundTransaction.findUniqueOrThrow({
      where: { workspaceId_id: { workspaceId: tenantCtx.workspaceId, id: dto.refundTransactionId } },
      include: { items: { orderBy: { id: "asc" } } },
    });
    return {
      idempotent: exec.idempotent || inTxIdempotent,
      refundTransaction: hydrated,
    };
  } catch (err) {
    translateServiceError(err);
  }
}

export interface ListRefundTransactionsOptions {
  search?: string;
  status?: RefundStatus;
  disputeStatus?: RefundDisputeStatus;
  orderId?: string;
  page?: number;
  pageSize?: number;
}

export async function listRefundTransactions(
  ctx: TenantContext,
  options: ListRefundTransactionsOptions = {}
) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const page = Math.max(1, options.page ?? 1);
  const pageSize = Math.min(Math.max(1, options.pageSize ?? 20), 100);
  const trimmedSearch = options.search?.trim();

  const where: Prisma.RefundTransactionWhereInput = {
    workspaceId: tenantCtx.workspaceId,
    ...(options.status ? { status: options.status } : {}),
    ...(options.disputeStatus ? { disputeStatus: options.disputeStatus } : {}),
    ...(options.orderId ? { orderId: options.orderId } : {}),
    ...(trimmedSearch
      ? {
          OR: [
            { id: { contains: trimmedSearch, mode: "insensitive" } },
            { externalRefundId: { contains: trimmedSearch, mode: "insensitive" } },
            { order: { externalOrderId: { contains: trimmedSearch, mode: "insensitive" } } },
          ],
        }
      : {}),
  };

  const [total, items] = await Promise.all([
    prisma.refundTransaction.count({ where }),
    prisma.refundTransaction.findMany({
      where,
      include: {
        order: {
          select: {
            id: true,
            externalOrderId: true,
            channel: true,
            paymentMethod: true,
            codCollectionStatus: true,
            totalAmount: true,
          },
        },
        returnRequest: {
          select: { id: true, returnNumber: true, returnType: true },
        },
        items: { orderBy: { id: "asc" } },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
  ]);

  return { items, total, page, pageSize };
}

export async function getOrderRefundEligibilitySummary(
  ctx: TenantContext,
  orderId: string
) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const order = await prisma.order.findUnique({
    where: { workspaceId_id: { workspaceId: tenantCtx.workspaceId, id: orderId } },
    include: {
      items: { orderBy: { id: "asc" } },
      refundTransactions: {
        include: { items: { orderBy: { id: "asc" } } },
      },
    },
  });
  if (!order) {
    throw new DomainNotFoundError("Order not found in workspace", "ORDER_NOT_FOUND");
  }

  const allocation = computeOrderItemRefundableCeilings(order, order.items);
  const allRefundItems = order.refundTransactions.flatMap((t) => t.items);
  const { committedOrderPaise, committedByOrderItemPaise } = computeCommittedCapacities(
    order.refundTransactions,
    allRefundItems
  );

  let approvedCeilingPaise: number | null = null;
  let eligibilityBlockedReason: string | null = null;

  if (order.paymentMethod === "COD") {
    if (order.codCollectionStatus === "UNVERIFIED" || order.codCollectionStatus === "NOT_APPLICABLE") {
      approvedCeilingPaise = 0;
      eligibilityBlockedReason = `COD collection is ${order.codCollectionStatus}; ceiling is ₹0.00 until COD collection is verified.`;
    } else {
      approvedCeilingPaise = Math.min(
        allocation.activeOrderCeilingPaise,
        toPaise(order.codCollectedAmount)
      );
    }
  } else {
    approvedCeilingPaise = allocation.activeOrderCeilingPaise;
    eligibilityBlockedReason =
      "Prepaid orders require verified payment capture reference or verified marketplace contractual evidence.";
  }

  return {
    orderId: order.id,
    externalOrderId: order.externalOrderId,
    channel: order.channel,
    paymentMethod: order.paymentMethod,
    codCollectionStatus: order.codCollectionStatus,
    codCollectedAmount: order.codCollectedAmount.toString(),
    activeOrderCeiling: allocation.activeOrderCeilingDecimal.toString(),
    approvedOrderCeiling: paiseToDecimal(approvedCeilingPaise).toString(),
    committedOrderRefunds: paiseToDecimal(committedOrderPaise).toString(),
    remainingOrderCapacity: paiseToDecimal(
      Math.max(0, approvedCeilingPaise - committedOrderPaise)
    ).toString(),
    eligibilityBlockedReason,
    items: order.items.map((oi) => {
      const ceilingPaise = allocation.itemsByOrderItemId.get(oi.id)?.ceilingPaise ?? 0;
      const committedPaise = committedByOrderItemPaise.get(oi.id) ?? 0;
      return {
        orderItemId: oi.id,
        externalSku: oi.externalSku,
        title: oi.title,
        eligibleQty: oi.quantity - oi.cancelledQty,
        itemCeiling: paiseToDecimal(ceilingPaise).toString(),
        committedAmount: paiseToDecimal(committedPaise).toString(),
        remainingCapacity: paiseToDecimal(Math.max(0, ceilingPaise - committedPaise)).toString(),
      };
    }),
  };
}

export async function getRefundTransactionDetail(
  ctx: TenantContext,
  refundTransactionId: string
) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const rt = await prisma.refundTransaction.findUnique({
    where: {
      workspaceId_id: {
        workspaceId: tenantCtx.workspaceId,
        id: refundTransactionId,
      },
    },
    include: {
      order: {
        select: {
          id: true,
          externalOrderId: true,
          channel: true,
          paymentMethod: true,
          codCollectionStatus: true,
          codCollectedAmount: true,
          totalAmount: true,
        },
      },
      returnRequest: {
        select: { id: true, returnNumber: true, returnType: true, status: true },
      },
      items: {
        orderBy: { id: "asc" },
        include: {
          orderItem: true,
          returnItem: true,
        },
      },
    },
  });
  if (!rt) {
    throw new DomainNotFoundError(
      "RefundTransaction not found in workspace",
      "REFUND_TRANSACTION_NOT_FOUND"
    );
  }

  const [eligibility, recoveryLogs] = await Promise.all([
    getOrderRefundEligibilitySummary(tenantCtx, rt.orderId),
    prisma.auditLog.findMany({
      where: {
        workspaceId: tenantCtx.workspaceId,
        resource: "RefundTransaction",
        resourceId: rt.id,
        action: {
          in: [
            PHASE_3_5_AUDIT_ACTIONS.REFUND_TRANSACTION_CREATED,
            PHASE_3_5_AUDIT_ACTIONS.REFUND_STATUS_UPDATED,
            PHASE_3_5_AUDIT_ACTIONS.REFUND_DISPUTE_UPDATED,
            PHASE_3_5_AUDIT_ACTIONS.REFUND_RECOVERY_RECORDED,
          ],
        },
      },
      orderBy: { createdAt: "desc" },
    }),
  ]);

  return { refundTransaction: rt, eligibility, auditLogs: recoveryLogs };
}
