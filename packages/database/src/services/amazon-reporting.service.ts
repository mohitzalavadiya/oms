import { prisma } from "../client";
import type { TenantContext } from "../transactions/tenant-context";
import { DomainValidationError, requireServiceTenantContext } from "./errors";

export interface SyncJobResultSummary {
  pagesFetched: number | null;
  chunksCompleted: number | null;
  ordersProcessed: number | null;
  cancelledCount: number | null;
}

export interface AmazonOperationalReport {
  workspaceId: string;
  dateRange: {
    from: string | null;
    to: string | null;
  };
  hasData: boolean;
  orders: {
    totalOrders: number;
    totalUnitsOrdered: number;
    totalOrderValueInr: string;
    cancelledOrders: number;
    statusBreakdown: Record<string, number>;
    paymentMix: {
      COD: { count: number; totalInr: string };
      PREPAID: { count: number; totalInr: string };
      OTHER: { count: number; totalInr: string };
    };
  };
  returns: {
    totalReturns: number;
    statusBreakdown: Record<string, number>;
  };
  settlements: {
    totalBatches: number;
    reconciledBatches: number;
    pendingOrDisputedBatches: number;
    expectedPayableInr: string;
    totalFinancialTransactions: number;
  };
}

function formatPaiseToInr(paise: number): string {
  return (paise / 100).toFixed(2);
}

function parseOptionalDate(val: Date | string | null | undefined, label: string): Date | null {
  if (val === undefined || val === null || val === "") return null;
  const d = val instanceof Date ? val : new Date(String(val));
  if (!Number.isFinite(d.getTime())) {
    throw new DomainValidationError(`Invalid ${label} date`, "INVALID_DATE_RANGE");
  }
  return d;
}

export async function getAmazonOperationalReport(
  ctx: TenantContext,
  input: { from?: Date | string | null; to?: Date | string | null } = {}
): Promise<AmazonOperationalReport> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const fromDate = parseOptionalDate(input.from, "from");
  const toDate = parseOptionalDate(input.to, "to");
  if (fromDate && toDate && fromDate.getTime() > toDate.getTime()) {
    throw new DomainValidationError("from date must be <= to date", "INVALID_DATE_RANGE");
  }

  const orderedAtFilter =
    fromDate || toDate
      ? {
          ...(fromDate ? { gte: fromDate } : {}),
          ...(toDate ? { lte: toDate } : {}),
        }
      : undefined;

  const [orders, itemAgg, returns, settlementBatches, financialTxCount] = await Promise.all([
    prisma.order.findMany({
      where: {
        workspaceId: tenantCtx.workspaceId,
        channel: "AMAZON",
        ...(orderedAtFilter ? { orderedAt: orderedAtFilter } : {}),
      },
      select: {
        id: true,
        orderStatus: true,
        paymentMethod: true,
        totalAmount: true,
      },
    }),
    prisma.orderItem.aggregate({
      where: {
        workspaceId: tenantCtx.workspaceId,
        order: {
          channel: "AMAZON",
          ...(orderedAtFilter ? { orderedAt: orderedAtFilter } : {}),
        },
      },
      _sum: { quantity: true },
    }),
    prisma.returnRequest.findMany({
      where: {
        workspaceId: tenantCtx.workspaceId,
        order: {
          channel: "AMAZON",
        },
      },
      select: {
        id: true,
        status: true,
      },
    }),
    prisma.settlementBatch.findMany({
      where: {
        workspaceId: tenantCtx.workspaceId,
        marketplaceAccount: {
          channel: "AMAZON",
        },
      },
      select: {
        id: true,
        status: true,
        expectedPayableAmount: true,
      },
    }),
    prisma.financialTransaction.count({
      where: {
        workspaceId: tenantCtx.workspaceId,
        marketplaceAccount: {
          channel: "AMAZON",
        },
      },
    }),
  ]);

  let totalOrderPaise = 0;
  let cancelledOrders = 0;
  const statusBreakdown: Record<string, number> = {};
  let codCount = 0;
  let codPaise = 0;
  let prepaidCount = 0;
  let prepaidPaise = 0;
  let otherCount = 0;
  let otherPaise = 0;

  for (const order of orders) {
    const paise = Math.round(Number(order.totalAmount) * 100);
    totalOrderPaise += paise;
    statusBreakdown[order.orderStatus] = (statusBreakdown[order.orderStatus] ?? 0) + 1;
    if (order.orderStatus === "CANCELLED") {
      cancelledOrders += 1;
    }
    if (order.paymentMethod === "COD") {
      codCount += 1;
      codPaise += paise;
    } else if (order.paymentMethod === "PREPAID") {
      prepaidCount += 1;
      prepaidPaise += paise;
    } else {
      otherCount += 1;
      otherPaise += paise;
    }
  }

  const returnStatusBreakdown: Record<string, number> = {};
  for (const ret of returns) {
    returnStatusBreakdown[ret.status] = (returnStatusBreakdown[ret.status] ?? 0) + 1;
  }

  let reconciledBatches = 0;
  let pendingOrDisputedBatches = 0;
  let expectedPayablePaise = 0;
  for (const batch of settlementBatches) {
    expectedPayablePaise += Math.round(Number(batch.expectedPayableAmount) * 100);
    if (batch.status === "RECONCILED") {
      reconciledBatches += 1;
    } else {
      pendingOrDisputedBatches += 1;
    }
  }

  const hasData =
    orders.length > 0 ||
    returns.length > 0 ||
    settlementBatches.length > 0 ||
    financialTxCount > 0;

  return {
    workspaceId: tenantCtx.workspaceId,
    dateRange: {
      from: fromDate ? fromDate.toISOString() : null,
      to: toDate ? toDate.toISOString() : null,
    },
    hasData,
    orders: {
      totalOrders: orders.length,
      totalUnitsOrdered: itemAgg._sum.quantity ?? 0,
      totalOrderValueInr: formatPaiseToInr(totalOrderPaise),
      cancelledOrders,
      statusBreakdown,
      paymentMix: {
        COD: { count: codCount, totalInr: formatPaiseToInr(codPaise) },
        PREPAID: { count: prepaidCount, totalInr: formatPaiseToInr(prepaidPaise) },
        OTHER: { count: otherCount, totalInr: formatPaiseToInr(otherPaise) },
      },
    },
    returns: {
      totalReturns: returns.length,
      statusBreakdown: returnStatusBreakdown,
    },
    settlements: {
      totalBatches: settlementBatches.length,
      reconciledBatches,
      pendingOrDisputedBatches,
      expectedPayableInr: formatPaiseToInr(expectedPayablePaise),
      totalFinancialTransactions: financialTxCount,
    },
  };
}

function toFiniteIntOrNull(val: unknown): number | null {
  return typeof val === "number" && Number.isFinite(val) ? val : null;
}

export async function listSyncJobDiagnostics(
  ctx: TenantContext,
  jobIds: readonly string[]
): Promise<Record<string, SyncJobResultSummary>> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const uniqueIds = [...new Set(jobIds.map((id) => id.trim()).filter(Boolean))];
  if (uniqueIds.length === 0) {
    return {};
  }

  const logs = await prisma.auditLog.findMany({
    where: {
      workspaceId: tenantCtx.workspaceId,
      resource: "MarketplaceSyncJob",
      action: "SYNC_JOB_COMPLETED",
      resourceId: { in: uniqueIds },
    },
    orderBy: { createdAt: "desc" },
    select: {
      resourceId: true,
      metadata: true,
    },
  });

  const out: Record<string, SyncJobResultSummary> = {};
  for (const log of logs) {
    if (!log.resourceId || out[log.resourceId]) continue;
    const meta = log.metadata as Record<string, unknown> | null;
    const summary =
      meta && typeof meta === "object" && meta.resultSummary && typeof meta.resultSummary === "object"
        ? (meta.resultSummary as Record<string, unknown>)
        : null;
    if (!summary) continue;
    out[log.resourceId] = {
      pagesFetched: toFiniteIntOrNull(summary.pagesFetched),
      chunksCompleted: toFiniteIntOrNull(summary.chunksCompleted),
      ordersProcessed: toFiniteIntOrNull(summary.ordersProcessed),
      cancelledCount: toFiniteIntOrNull(summary.cancelledCount),
    };
  }
  return out;
}
