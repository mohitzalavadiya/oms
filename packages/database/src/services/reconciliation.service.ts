import {
  type BankReconciliationMatch,
  type FinancialTransaction,
  type MarketplaceAccount,
  type Order,
  type ReconciliationDiscrepancy,
  type RefundTransaction,
  type SettlementBatch,
} from "@prisma/client";
import {
  PHASE_3_6_AUDIT_ACTIONS,
  reconcileSettlementBatchInputSchema,
  reopenDiscrepancyInputSchema,
  reverseFinancialTransactionInputSchema,
  updateDiscrepancyStatusInputSchema,
  type ReconcileSettlementBatchInput,
  type ReopenDiscrepancyInput,
  type ReverseFinancialTransactionInput,
  type UpdateDiscrepancyStatusInput,
} from "@oms/shared";
import { prisma } from "../client";
import { withSerializableRetry } from "../transactions/retry";
import type { TenantContext } from "../transactions/tenant-context";
import {
  DomainConflictError,
  DomainNotFoundError,
  recordServiceAuditEvent,
  requireServiceTenantContext,
  translateServiceError,
  validateServiceDto,
} from "./errors";
import { paiseToDecimal, toPaise } from "./refund.service";

const BATCH_LEVEL_FEE_TYPES = new Set([
  "COMMISSION",
  "CLOSING_FEE",
  "SHIPPING_FEE",
  "REVERSE_SHIPPING_FEE",
  "PENALTY",
  "TAX_WITHHOLDING_TCS",
  "TAX_WITHHOLDING_TDS",
  "ADJUSTMENT_CREDIT",
  "ADJUSTMENT_DEBIT",
]);

export interface ReconcileSettlementBatchResult {
  settlementBatch: SettlementBatch;
  autoMatchedCount: number;
  notApplicableCount: number;
  unmatchedCount: number;
  discrepanciesOpenedCount: number;
}

export async function reconcileSettlementBatch(
  ctx: TenantContext,
  input: ReconcileSettlementBatchInput
): Promise<ReconcileSettlementBatchResult> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(reconcileSettlementBatchInputSchema, input);

  try {
    return await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        // §10 Lock Order Step 1: MarketplaceAccount
        const accts = await tx.$queryRaw<MarketplaceAccount[]>`
          SELECT * FROM "MarketplaceAccount"
          WHERE "workspaceId" = ${tenantCtx.workspaceId}
            AND "id" = ${dto.marketplaceAccountId}
          FOR UPDATE
        `;
        const acct = accts[0];
        if (!acct) {
          throw new DomainNotFoundError(
            "MarketplaceAccount not found in workspace",
            "MARKETPLACE_ACCOUNT_NOT_FOUND"
          );
        }

        // §10 Lock Order Step 2: SettlementBatch
        const batches = await tx.$queryRaw<SettlementBatch[]>`
          SELECT * FROM "SettlementBatch"
          WHERE "workspaceId" = ${tenantCtx.workspaceId}
            AND "marketplaceAccountId" = ${acct.id}
            AND "id" = ${dto.settlementBatchId}
          FOR UPDATE
        `;
        const batch = batches[0];
        if (!batch) {
          throw new DomainNotFoundError(
            "SettlementBatch not found for MarketplaceAccount in workspace",
            "SETTLEMENT_BATCH_NOT_FOUND"
          );
        }

        const txs = await tx.$queryRaw<FinancialTransaction[]>`
          SELECT * FROM "FinancialTransaction"
          WHERE "workspaceId" = ${tenantCtx.workspaceId}
            AND "settlementBatchId" = ${batch.id}
            AND "status" IN ('POSTED', 'SETTLED')
          ORDER BY "id" ASC
          FOR UPDATE
        `;

        const extOrderIds = Array.from(
          new Set(
            txs
              .map((t) => t.externalOrderId)
              .filter((v): v is string => typeof v === "string" && v.length > 0)
          )
        ).sort();

        // §10 Lock Order Step 3: Order (id ASC)
        const orders =
          extOrderIds.length > 0
            ? await tx.$queryRaw<Order[]>`
                SELECT * FROM "Order"
                WHERE "workspaceId" = ${tenantCtx.workspaceId}
                  AND "marketplaceAccountId" = ${acct.id}
                  AND "externalOrderId" = ANY(${extOrderIds}::text[])
                ORDER BY "id" ASC
                FOR UPDATE
              `
            : [];
        const orderByExtId = new Map(orders.map((o) => [o.externalOrderId, o]));
        const orderIds = orders.map((o) => o.id).sort();

        // §10 Lock Order Step 4: RefundTransaction (id ASC)
        const refunds =
          orderIds.length > 0
            ? await tx.$queryRaw<RefundTransaction[]>`
                SELECT * FROM "RefundTransaction"
                WHERE "workspaceId" = ${tenantCtx.workspaceId}
                  AND "orderId" = ANY(${orderIds}::text[])
                  AND "status" <> 'FAILED'
                ORDER BY "id" ASC
                FOR UPDATE
              `
            : [];
        const refundTotalPaiseByOrderId = new Map<string, number>();
        for (const r of refunds) {
          refundTotalPaiseByOrderId.set(
            r.orderId,
            (refundTotalPaiseByOrderId.get(r.orderId) ?? 0) + toPaise(r.totalRefundAmount)
          );
        }

        let autoMatchedCount = 0;
        let notApplicableCount = 0;
        let unmatchedCount = 0;
        let discrepanciesOpenedCount = 0;

        const openDiscrepancyIfMissing = async (params: {
          idempotencyKey: string;
          category:
            | "UNMATCHED_ORDER"
            | "COD_UNVERIFIED"
            | "REFUND_MISMATCH";
          financialTransactionId?: string | null;
          orderId?: string | null;
          expectedPaise: number;
          actualPaise: number;
          notes: string;
        }) => {
          const existing = await tx.reconciliationDiscrepancy.findUnique({
            where: {
              workspaceId_idempotencyKey: {
                workspaceId: tenantCtx.workspaceId,
                idempotencyKey: params.idempotencyKey,
              },
            },
          });
          if (existing) return;
          const variancePaise = params.actualPaise - params.expectedPaise;
          await tx.reconciliationDiscrepancy.create({
            data: {
              workspaceId: tenantCtx.workspaceId,
              marketplaceAccountId: acct.id,
              settlementBatchId: batch.id,
              financialTransactionId: params.financialTransactionId ?? null,
              orderId: params.orderId ?? null,
              category: params.category,
              expectedAmount: paiseToDecimal(params.expectedPaise),
              actualAmount: paiseToDecimal(params.actualPaise),
              varianceAmount: paiseToDecimal(variancePaise),
              status: "OPEN",
              resolutionNotes: params.notes,
              idempotencyKey: params.idempotencyKey,
            },
          });
          discrepanciesOpenedCount += 1;
        };

        const refundDeductionPaiseByOrderId = new Map<string, number>();

        for (const t of txs) {
          if (!t.externalOrderId && BATCH_LEVEL_FEE_TYPES.has(t.transactionType)) {
            if (t.matchStatus !== "NOT_APPLICABLE") {
              await tx.financialTransaction.update({
                where: { workspaceId_id: { workspaceId: tenantCtx.workspaceId, id: t.id } },
                data: { matchStatus: "NOT_APPLICABLE" },
              });
            }
            notApplicableCount += 1;
            continue;
          }

          const order = t.externalOrderId ? orderByExtId.get(t.externalOrderId) : undefined;
          if (!order) {
            if (t.matchStatus !== "UNMATCHED") {
              await tx.financialTransaction.update({
                where: { workspaceId_id: { workspaceId: tenantCtx.workspaceId, id: t.id } },
                data: { matchStatus: "UNMATCHED" },
              });
            }
            unmatchedCount += 1;
            await openDiscrepancyIfMissing({
              idempotencyKey: `disc:unmatched:${tenantCtx.workspaceId}:${t.id}`,
              category: "UNMATCHED_ORDER",
              financialTransactionId: t.id,
              expectedPaise: 0,
              actualPaise: toPaise(t.amount),
              notes: `No matching Order found for externalOrderId=${t.externalOrderId ?? "NULL"}`,
            });
            continue;
          }

          // Optional OrderItem matching when rawRowJson provides externalOrderItemId
          const rawObj =
            t.rawRowJson && typeof t.rawRowJson === "object" && !Array.isArray(t.rawRowJson)
              ? (t.rawRowJson as Record<string, unknown>)
              : null;
          const extOrderItemId =
            typeof rawObj?.externalOrderItemId === "string" && rawObj.externalOrderItemId.trim()
              ? rawObj.externalOrderItemId.trim()
              : null;
          let matchedOrderItemId: string | null = t.orderItemId;
          if (extOrderItemId) {
            const item = await tx.orderItem.findFirst({
              where: {
                workspaceId: tenantCtx.workspaceId,
                orderId: order.id,
                externalItemId: extOrderItemId,
              },
              select: { id: true },
            });
            if (!item) {
              if (t.matchStatus !== "UNMATCHED") {
                await tx.financialTransaction.update({
                  where: { workspaceId_id: { workspaceId: tenantCtx.workspaceId, id: t.id } },
                  data: { matchStatus: "UNMATCHED", orderId: order.id },
                });
              }
              unmatchedCount += 1;
              await openDiscrepancyIfMissing({
                idempotencyKey: `disc:unmatched_item:${tenantCtx.workspaceId}:${t.id}`,
                category: "UNMATCHED_ORDER",
                financialTransactionId: t.id,
                orderId: order.id,
                expectedPaise: 0,
                actualPaise: toPaise(t.amount),
                notes: `Order ${order.externalOrderId} matched, but OrderItem externalItemId=${extOrderItemId} not found`,
              });
              continue;
            }
            matchedOrderItemId = item.id;
          }

          if (
            t.matchStatus !== "AUTO_MATCHED" ||
            t.orderId !== order.id ||
            t.orderItemId !== matchedOrderItemId
          ) {
            await tx.financialTransaction.update({
              where: { workspaceId_id: { workspaceId: tenantCtx.workspaceId, id: t.id } },
              data: {
                matchStatus: "AUTO_MATCHED",
                orderId: order.id,
                orderItemId: matchedOrderItemId,
              },
            });
          }
          autoMatchedCount += 1;

          const txPaise = toPaise(t.amount);
          if (
            order.paymentMethod === "COD" &&
            order.codCollectionStatus === "UNVERIFIED" &&
            txPaise > 0
          ) {
            await openDiscrepancyIfMissing({
              idempotencyKey: `disc:cod_unverified:${tenantCtx.workspaceId}:${t.id}`,
              category: "COD_UNVERIFIED",
              financialTransactionId: t.id,
              orderId: order.id,
              expectedPaise: 0,
              actualPaise: txPaise,
              notes: `Positive COD settlement credit (${t.amount.toString()}) while Order.codCollectionStatus is UNVERIFIED`,
            });
          }

          if (
            (t.transactionType === "REFUND_DEDUCTION" ||
              t.transactionType === "RTO_DEDUCTION") &&
            t.reversedTransactionId === null
          ) {
            refundDeductionPaiseByOrderId.set(
              order.id,
              (refundDeductionPaiseByOrderId.get(order.id) ?? 0) + Math.abs(txPaise)
            );
          }
        }

        // Refund reconciliation (zero double-counting): compare OMS RefundTransaction vs marketplace REFUND_DEDUCTION/RTO_DEDUCTION
        for (const [orderId, mpDeductionAbsPaise] of refundDeductionPaiseByOrderId.entries()) {
          const omsRefundPaise = refundTotalPaiseByOrderId.get(orderId) ?? 0;
          if (omsRefundPaise !== mpDeductionAbsPaise) {
            await openDiscrepancyIfMissing({
              idempotencyKey: `disc:refund_mismatch:${tenantCtx.workspaceId}:${batch.id}:${orderId}`,
              category: "REFUND_MISMATCH",
              orderId,
              expectedPaise: omsRefundPaise,
              actualPaise: mpDeductionAbsPaise,
              notes: `OMS RefundTransaction total (${paiseToDecimal(omsRefundPaise).toString()}) differs from marketplace refund/RTO deduction (${paiseToDecimal(mpDeductionAbsPaise).toString()})`,
            });
          }
        }

        const openDiscrepanciesCount = await tx.reconciliationDiscrepancy.count({
          where: {
            workspaceId: tenantCtx.workspaceId,
            settlementBatchId: batch.id,
            status: { in: ["OPEN", "UNDER_REVIEW", "DISPUTED"] },
          },
        });

        const activeMatches = await tx.bankReconciliationMatch.findMany({
          where: {
            workspaceId: tenantCtx.workspaceId,
            settlementBatchId: batch.id,
            status: "ACTIVE",
          },
        });
        const allocatedPaise = activeMatches.reduce(
          (acc, m) => acc + toPaise(m.matchedAmount),
          0
        );
        const payablePaise = toPaise(batch.expectedPayableAmount);

        let nextStatus = batch.status;
        if (openDiscrepanciesCount > 0) {
          nextStatus = "DISPUTED";
        } else if (payablePaise > 0 && allocatedPaise === payablePaise) {
          nextStatus = "RECONCILED";
        } else if (allocatedPaise > 0) {
          nextStatus = "PARTIALLY_RECONCILED";
        } else {
          nextStatus = "OPEN";
        }

        const updatedBatch = await tx.settlementBatch.update({
          where: { workspaceId_id: { workspaceId: tenantCtx.workspaceId, id: batch.id } },
          data: {
            status: nextStatus,
            reconciledAt: nextStatus === "RECONCILED" ? new Date() : null,
          },
        });

        await recordServiceAuditEvent(tx, {
          context: tenantCtx,
          action: PHASE_3_6_AUDIT_ACTIONS.SETTLEMENT_BATCH_RECONCILED,
          resource: "SettlementBatch",
          resourceId: updatedBatch.id,
          idempotencyKey: `sett:rec:${tenantCtx.workspaceId}:${dto.idempotencyKey}`,
          metadata: {
            autoMatchedCount,
            notApplicableCount,
            unmatchedCount,
            discrepanciesOpenedCount,
            status: updatedBatch.status,
          },
        });

        return {
          settlementBatch: updatedBatch,
          autoMatchedCount,
          notApplicableCount,
          unmatchedCount,
          discrepanciesOpenedCount,
        };
      })
    );
  } catch (err) {
    translateServiceError(err);
  }
}

export async function reverseFinancialTransaction(
  ctx: TenantContext,
  input: ReverseFinancialTransactionInput
): Promise<FinancialTransaction> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(reverseFinancialTransactionInputSchema, input);

  try {
    return await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const origRows = await tx.$queryRaw<FinancialTransaction[]>`
          SELECT * FROM "FinancialTransaction"
          WHERE "workspaceId" = ${tenantCtx.workspaceId}
            AND "id" = ${dto.financialTransactionId}
          FOR UPDATE
        `;
        const orig = origRows[0];
        if (!orig) {
          throw new DomainNotFoundError(
            "FinancialTransaction not found in workspace",
            "FINANCIAL_TRANSACTION_NOT_FOUND"
          );
        }
        if (orig.reversedTransactionId !== null) {
          throw new DomainConflictError(
            "Cannot reverse a compensating reversal transaction",
            "CANNOT_REVERSE_REVERSAL"
          );
        }

        const existingReversal = await tx.financialTransaction.findFirst({
          where: {
            workspaceId: tenantCtx.workspaceId,
            reversedTransactionId: orig.id,
          },
        });
        if (existingReversal) {
          return existingReversal;
        }

        const targetBatchId = dto.targetSettlementBatchId || orig.settlementBatchId;
        if (!targetBatchId) {
          throw new DomainConflictError(
            "Target SettlementBatch is required for financial transaction reversal",
            "SETTLEMENT_BATCH_REQUIRED"
          );
        }
        const targetBatches = await tx.$queryRaw<SettlementBatch[]>`
          SELECT * FROM "SettlementBatch"
          WHERE "workspaceId" = ${tenantCtx.workspaceId}
            AND "marketplaceAccountId" = ${orig.marketplaceAccountId}
            AND "id" = ${targetBatchId}
          FOR UPDATE
        `;
        if (!targetBatches[0]) {
          throw new DomainNotFoundError(
            "Target SettlementBatch not found for MarketplaceAccount in workspace",
            "SETTLEMENT_BATCH_NOT_FOUND"
          );
        }

        const negPaise = -toPaise(orig.amount);
        const reversal = await tx.financialTransaction.create({
          data: {
            workspaceId: tenantCtx.workspaceId,
            marketplaceAccountId: orig.marketplaceAccountId,
            settlementBatchId: targetBatchId,
            orderId: orig.orderId,
            externalOrderId: orig.externalOrderId,
            externalTransactionId: orig.externalTransactionId
              ? `REV:${orig.externalTransactionId}`
              : null,
            reversedTransactionId: orig.id,
            transactionType: orig.transactionType,
            status: orig.status,
            matchStatus: orig.matchStatus,
            amount: paiseToDecimal(negPaise),
            currency: orig.currency,
            occurredAt: new Date(),
            rawRowJson: { reason: dto.reason, reversedTransactionId: orig.id },
            rowHash: `rev:${orig.id}`,
            idempotencyKey: `rev:${dto.idempotencyKey}`,
          },
        });

        const batchTxs = await tx.financialTransaction.findMany({
          where: {
            workspaceId: tenantCtx.workspaceId,
            settlementBatchId: targetBatchId,
            status: { in: ["POSTED", "SETTLED"] },
          },
          select: { amount: true },
        });
        let grossCreditsPaise = 0;
        let totalDeductionsPaise = 0;
        for (const bt of batchTxs) {
          const p = toPaise(bt.amount);
          if (p > 0) grossCreditsPaise += p;
          else if (p < 0) totalDeductionsPaise += p;
        }
        await tx.settlementBatch.update({
          where: { workspaceId_id: { workspaceId: tenantCtx.workspaceId, id: targetBatchId } },
          data: {
            grossCreditsAmount: paiseToDecimal(grossCreditsPaise),
            totalDeductionsAmount: paiseToDecimal(totalDeductionsPaise),
            expectedPayableAmount: paiseToDecimal(grossCreditsPaise + totalDeductionsPaise),
          },
        });

        await recordServiceAuditEvent(tx, {
          context: tenantCtx,
          action: PHASE_3_6_AUDIT_ACTIONS.FINANCIAL_TRANSACTION_REVERSED,
          resource: "FinancialTransaction",
          resourceId: reversal.id,
          idempotencyKey: `sett:ft:rev:${tenantCtx.workspaceId}:${dto.idempotencyKey}`,
          metadata: {
            originalTransactionId: orig.id,
            targetSettlementBatchId: targetBatchId,
            amount: reversal.amount.toString(),
            reason: dto.reason,
          },
        });

        return reversal;
      })
    );
  } catch (err) {
    translateServiceError(err);
  }
}

const PERMITTED_DISCREPANCY_TRANSITIONS: Record<string, ReadonlySet<string>> = {
  OPEN: new Set(["UNDER_REVIEW", "RESOLVED", "WRITTEN_OFF", "DISPUTED"]),
  UNDER_REVIEW: new Set(["RESOLVED", "WRITTEN_OFF"]),
  DISPUTED: new Set(["RESOLVED", "WRITTEN_OFF"]),
};

export async function updateDiscrepancyStatus(
  ctx: TenantContext,
  input: UpdateDiscrepancyStatusInput
): Promise<ReconciliationDiscrepancy> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(updateDiscrepancyStatusInputSchema, input);

  try {
    return await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<ReconciliationDiscrepancy[]>`
          SELECT * FROM "ReconciliationDiscrepancy"
          WHERE "workspaceId" = ${tenantCtx.workspaceId}
            AND "id" = ${dto.discrepancyId}
          FOR UPDATE
        `;
        const disc = rows[0];
        if (!disc) {
          throw new DomainNotFoundError(
            "ReconciliationDiscrepancy not found in workspace",
            "DISCREPANCY_NOT_FOUND"
          );
        }
        if (disc.status === dto.status) {
          return disc;
        }
        const allowed = PERMITTED_DISCREPANCY_TRANSITIONS[disc.status];
        if (!allowed || !allowed.has(dto.status)) {
          throw new DomainConflictError(
            `Cannot transition ReconciliationDiscrepancy from ${disc.status} to ${dto.status}`,
            "INVALID_DISCREPANCY_TRANSITION"
          );
        }

        const isTerminal = dto.status === "RESOLVED" || dto.status === "WRITTEN_OFF";
        const updated = await tx.reconciliationDiscrepancy.update({
          where: { workspaceId_id: { workspaceId: tenantCtx.workspaceId, id: disc.id } },
          data: {
            status: dto.status,
            resolutionType: dto.resolutionType ?? disc.resolutionType,
            resolutionNotes: dto.resolutionNotes,
            resolvedById: isTerminal ? tenantCtx.actorId : disc.resolvedById,
            resolvedAt: isTerminal ? new Date() : disc.resolvedAt,
          },
        });

        await recordServiceAuditEvent(tx, {
          context: tenantCtx,
          action: isTerminal
            ? PHASE_3_6_AUDIT_ACTIONS.RECONCILIATION_DISCREPANCY_RESOLVED
            : PHASE_3_6_AUDIT_ACTIONS.RECONCILIATION_DISCREPANCY_UPDATED,
          resource: "ReconciliationDiscrepancy",
          resourceId: updated.id,
          idempotencyKey: `sett:disc:upd:${tenantCtx.workspaceId}:${dto.idempotencyKey}`,
          metadata: {
            fromStatus: disc.status,
            toStatus: dto.status,
            resolutionType: updated.resolutionType,
            resolutionNotes: dto.resolutionNotes,
          },
        });

        return updated;
      })
    );
  } catch (err) {
    translateServiceError(err);
  }
}

export async function reopenDiscrepancy(
  ctx: TenantContext,
  input: ReopenDiscrepancyInput
): Promise<ReconciliationDiscrepancy> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(reopenDiscrepancyInputSchema, input);

  try {
    return await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<ReconciliationDiscrepancy[]>`
          SELECT * FROM "ReconciliationDiscrepancy"
          WHERE "workspaceId" = ${tenantCtx.workspaceId}
            AND "id" = ${dto.discrepancyId}
          FOR UPDATE
        `;
        const disc = rows[0];
        if (!disc) {
          throw new DomainNotFoundError(
            "ReconciliationDiscrepancy not found in workspace",
            "DISCREPANCY_NOT_FOUND"
          );
        }
        if (disc.status !== "RESOLVED" && disc.status !== "WRITTEN_OFF") {
          throw new DomainConflictError(
            `Only RESOLVED or WRITTEN_OFF discrepancies can be reopened (current: ${disc.status})`,
            "INVALID_DISCREPANCY_REOPEN"
          );
        }

        const reopened = await tx.reconciliationDiscrepancy.update({
          where: { workspaceId_id: { workspaceId: tenantCtx.workspaceId, id: disc.id } },
          data: {
            status: "OPEN",
            reopenCount: disc.reopenCount + 1,
            resolutionNotes: dto.reopenReason,
            resolvedById: null,
            resolvedAt: null,
          },
        });

        await recordServiceAuditEvent(tx, {
          context: tenantCtx,
          action: PHASE_3_6_AUDIT_ACTIONS.RECONCILIATION_DISCREPANCY_REOPENED,
          resource: "ReconciliationDiscrepancy",
          resourceId: reopened.id,
          idempotencyKey: `sett:disc:reopen:${tenantCtx.workspaceId}:${dto.idempotencyKey}`,
          metadata: {
            fromStatus: disc.status,
            reopenCount: reopened.reopenCount,
            reopenReason: dto.reopenReason,
          },
        });

        return reopened;
      })
    );
  } catch (err) {
    translateServiceError(err);
  }
}

export async function listSettlementBatches(
  ctx: TenantContext,
  options: { marketplaceAccountId?: string } = {}
): Promise<SettlementBatch[]> {
  const tenantCtx = requireServiceTenantContext(ctx);
  return prisma.settlementBatch.findMany({
    where: {
      workspaceId: tenantCtx.workspaceId,
      ...(options.marketplaceAccountId
        ? { marketplaceAccountId: options.marketplaceAccountId }
        : {}),
    },
    orderBy: [{ settlementDate: "desc" }, { id: "asc" }],
  });
}

export async function getSettlementBatchDetail(
  ctx: TenantContext,
  settlementBatchId: string
): Promise<
  SettlementBatch & {
    transactions: FinancialTransaction[];
    payoutMatches: BankReconciliationMatch[];
    discrepancies: ReconciliationDiscrepancy[];
  }
> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const row = await prisma.settlementBatch.findUnique({
    where: { workspaceId_id: { workspaceId: tenantCtx.workspaceId, id: settlementBatchId } },
    include: {
      transactions: { orderBy: [{ occurredAt: "asc" }, { id: "asc" }] },
      payoutMatches: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
      discrepancies: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
    },
  });
  if (!row) {
    throw new DomainNotFoundError(
      "SettlementBatch not found in workspace",
      "SETTLEMENT_BATCH_NOT_FOUND"
    );
  }
  return row;
}

export async function listReconciliationDiscrepancies(
  ctx: TenantContext,
  options: { marketplaceAccountId?: string; settlementBatchId?: string } = {}
): Promise<ReconciliationDiscrepancy[]> {
  const tenantCtx = requireServiceTenantContext(ctx);
  return prisma.reconciliationDiscrepancy.findMany({
    where: {
      workspaceId: tenantCtx.workspaceId,
      ...(options.marketplaceAccountId
        ? { marketplaceAccountId: options.marketplaceAccountId }
        : {}),
      ...(options.settlementBatchId ? { settlementBatchId: options.settlementBatchId } : {}),
    },
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
  });
}
