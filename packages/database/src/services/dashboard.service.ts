import type {
  AccountStatus,
  Channel,
  OrderStatus,
  PaymentMethod,
  ShipmentInternalStatus,
} from "@prisma/client";
import { prisma } from "../client";
import type { TenantContext } from "../transactions/tenant-context";
import { requireServiceTenantContext } from "./errors";
import {
  computeInternalReservableQty,
  computeMarketplaceAvailableQty,
  computeSellableQty,
  deriveInventoryStockStatus,
} from "./inventory-ledger.service";

export interface DashboardChannelSummary {
  channel: Channel;
  totalAccounts: number;
  connectedAccounts: number;
  syncEnabledAccounts: number;
  lastSyncedAt: Date | null;
}

export interface DashboardRecentOrder {
  id: string;
  externalOrderId: string;
  channel: Channel;
  orderStatus: OrderStatus;
  paymentMethod: PaymentMethod;
  totalAmount: string;
  currency: string;
  customerName: string | null;
  orderedAt: Date;
}

export interface WorkspaceDashboardSummary {
  workspaceId: string;
  marketplaces: {
    connectedCount: number;
    totalCount: number;
    channels: DashboardChannelSummary[];
  };
  orders: {
    totalCount: number;
    pendingActionCount: number;
    byStatus: Record<OrderStatus, number>;
    recentOrders: DashboardRecentOrder[];
  };
  fulfilment: {
    pendingCount: number;
    packedCount: number;
    readyToDispatchCount: number;
    inTransitCount: number;
    deliveredCount: number;
    rtoCount: number;
  };
  catalog: {
    totalProducts: number;
    activeProducts: number;
    totalVariants: number;
    activeVariants: number;
  };
  inventory: {
    balanceRowCount: number;
    totalOnHandQty: number;
    totalDamagedQty: number;
    totalSellableQty: number;
    totalReservedQty: number;
    totalInternalReservableQty: number;
    totalMarketplaceAvailableQty: number;
    lowStockCount: number;
    outOfStockCount: number;
    openShortageCount: number;
  };
  setupChecklist: {
    hasConnectedMarketplace: boolean;
    hasCatalogProduct: boolean;
    hasInventoryStock: boolean;
  };
}

const SUPPORTED_CHANNELS: readonly Channel[] = ["AMAZON", "FLIPKART", "MEESHO"];

const EMPTY_ORDER_STATUS_COUNTS: Record<OrderStatus, number> = {
  PENDING: 0,
  CONFIRMED: 0,
  PROCESSING: 0,
  PACKED: 0,
  SHIPPED: 0,
  DELIVERED: 0,
  CANCELLED: 0,
  RTO: 0,
};

/**
 * Pure aggregator for workspace dashboard summary metrics from raw tenant-scoped query results.
 */
export function buildWorkspaceDashboardSummary(input: {
  workspaceId: string;
  marketplaceAccounts: Array<{
    channel: Channel;
    status: AccountStatus;
    isActive: boolean;
    syncEnabled: boolean;
    lastSyncedAt: Date | null;
  }>;
  orderGroups: Array<{ orderStatus: OrderStatus; _count: { _all: number } }>;
  shipmentGroups: Array<{ internalStatus: ShipmentInternalStatus; _count: { _all: number } }>;
  totalProducts: number;
  activeProducts: number;
  totalVariants: number;
  activeVariants: number;
  inventoryBalances: Array<{
    onHandQty: number;
    damagedQty: number;
    reservedQty: number;
    safetyStockQty: number;
  }>;
  openShortageCount: number;
  recentOrders: Array<{
    id: string;
    externalOrderId: string;
    channel: Channel;
    orderStatus: OrderStatus;
    paymentMethod: PaymentMethod;
    totalAmount: { toString(): string };
    currency: string;
    customerName: string | null;
    orderedAt: Date;
  }>;
}): WorkspaceDashboardSummary {
  const byStatus: Record<OrderStatus, number> = { ...EMPTY_ORDER_STATUS_COUNTS };
  let totalOrders = 0;
  for (const row of input.orderGroups) {
    byStatus[row.orderStatus] = row._count._all;
    totalOrders += row._count._all;
  }

  const pendingActionCount =
    byStatus.PENDING + byStatus.CONFIRMED + byStatus.PROCESSING + byStatus.PACKED;

  const shipmentCounts = new Map<ShipmentInternalStatus, number>();
  for (const row of input.shipmentGroups) {
    shipmentCounts.set(row.internalStatus, row._count._all);
  }
  const sumShipments = (...statuses: ShipmentInternalStatus[]): number =>
    statuses.reduce((acc, st) => acc + (shipmentCounts.get(st) ?? 0), 0);

  const channels: DashboardChannelSummary[] = SUPPORTED_CHANNELS.map((channel) => {
    const accounts = input.marketplaceAccounts.filter((acc) => acc.channel === channel);
    const connected = accounts.filter((acc) => acc.status === "CONNECTED" && acc.isActive);
    const syncEnabled = connected.filter((acc) => acc.syncEnabled);
    const latestSync = accounts.reduce<Date | null>((latest, acc) => {
      if (!acc.lastSyncedAt) return latest;
      if (!latest || acc.lastSyncedAt.getTime() > latest.getTime()) {
        return acc.lastSyncedAt;
      }
      return latest;
    }, null);
    return {
      channel,
      totalAccounts: accounts.length,
      connectedAccounts: connected.length,
      syncEnabledAccounts: syncEnabled.length,
      lastSyncedAt: latestSync,
    };
  });

  const connectedMarketplacesCount = channels.reduce(
    (acc, ch) => acc + ch.connectedAccounts,
    0
  );

  let totalOnHandQty = 0;
  let totalDamagedQty = 0;
  let totalSellableQty = 0;
  let totalReservedQty = 0;
  let totalInternalReservableQty = 0;
  let totalMarketplaceAvailableQty = 0;
  let lowStockCount = 0;
  let outOfStockCount = 0;

  for (const bal of input.inventoryBalances) {
    totalOnHandQty += bal.onHandQty;
    totalDamagedQty += bal.damagedQty;
    totalSellableQty += computeSellableQty(bal);
    totalReservedQty += bal.reservedQty;
    totalInternalReservableQty += computeInternalReservableQty(bal);
    totalMarketplaceAvailableQty += computeMarketplaceAvailableQty(bal);
    const status = deriveInventoryStockStatus(bal);
    if (status === "LOW_STOCK") lowStockCount += 1;
    if (status === "OUT_OF_STOCK") outOfStockCount += 1;
  }

  return {
    workspaceId: input.workspaceId,
    marketplaces: {
      connectedCount: connectedMarketplacesCount,
      totalCount: input.marketplaceAccounts.length,
      channels,
    },
    orders: {
      totalCount: totalOrders,
      pendingActionCount,
      byStatus,
      recentOrders: input.recentOrders.map((order) => ({
        id: order.id,
        externalOrderId: order.externalOrderId,
        channel: order.channel,
        orderStatus: order.orderStatus,
        paymentMethod: order.paymentMethod,
        totalAmount: order.totalAmount.toString(),
        currency: order.currency,
        customerName: order.customerName,
        orderedAt: order.orderedAt,
      })),
    },
    fulfilment: {
      pendingCount: sumShipments("PENDING", "PARTIALLY_PACKED"),
      packedCount: sumShipments("PACKED"),
      readyToDispatchCount: sumShipments("READY_TO_DISPATCH", "PARTIALLY_DISPATCHED"),
      inTransitCount: sumShipments(
        "DISPATCHED",
        "PARTIALLY_HANDED_OVER",
        "IN_TRANSIT",
        "DELIVERY_FAILED_AWAITING_RETRY"
      ),
      deliveredCount: sumShipments("PARTIALLY_DELIVERED", "DELIVERED"),
      rtoCount: sumShipments("RTO_IN_PROGRESS", "RTO_DELIVERED", "MIXED_DELIVERED_AND_RTO"),
    },
    catalog: {
      totalProducts: input.totalProducts,
      activeProducts: input.activeProducts,
      totalVariants: input.totalVariants,
      activeVariants: input.activeVariants,
    },
    inventory: {
      balanceRowCount: input.inventoryBalances.length,
      totalOnHandQty,
      totalDamagedQty,
      totalSellableQty,
      totalReservedQty,
      totalInternalReservableQty,
      totalMarketplaceAvailableQty,
      lowStockCount,
      outOfStockCount,
      openShortageCount: input.openShortageCount,
    },
    setupChecklist: {
      hasConnectedMarketplace: connectedMarketplacesCount > 0,
      hasCatalogProduct: input.totalProducts > 0,
      hasInventoryStock: totalOnHandQty > 0,
    },
  };
}

/**
 * Fetches tenant-scoped workspace dashboard aggregates in parallel (no N+1 queries).
 */
export async function getWorkspaceDashboardSummary(
  ctx: TenantContext
): Promise<WorkspaceDashboardSummary> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const { workspaceId } = tenantCtx;

  const [
    marketplaceAccounts,
    orderGroups,
    shipmentGroups,
    totalProducts,
    activeProducts,
    totalVariants,
    activeVariants,
    inventoryBalances,
    openShortageCount,
    recentOrders,
  ] = await Promise.all([
    prisma.marketplaceAccount.findMany({
      where: { workspaceId },
      select: {
        channel: true,
        status: true,
        isActive: true,
        syncEnabled: true,
        lastSyncedAt: true,
      },
    }),
    prisma.order.groupBy({
      by: ["orderStatus"],
      where: { workspaceId },
      _count: { _all: true },
    }),
    prisma.shipment.groupBy({
      by: ["internalStatus"],
      where: { workspaceId },
      _count: { _all: true },
    }),
    prisma.product.count({ where: { workspaceId } }),
    prisma.product.count({ where: { workspaceId, status: "ACTIVE" } }),
    prisma.productVariant.count({ where: { workspaceId } }),
    prisma.productVariant.count({ where: { workspaceId, isActive: true } }),
    prisma.inventoryBalance.findMany({
      where: { workspaceId },
      select: {
        onHandQty: true,
        damagedQty: true,
        reservedQty: true,
        safetyStockQty: true,
      },
    }),
    prisma.inventoryShortage.count({
      where: {
        workspaceId,
        status: { in: ["OPEN", "PARTIALLY_RESOLVED"] },
      },
    }),
    prisma.order.findMany({
      where: { workspaceId },
      orderBy: [{ orderedAt: "desc" }, { id: "desc" }],
      take: 5,
      select: {
        id: true,
        externalOrderId: true,
        channel: true,
        orderStatus: true,
        paymentMethod: true,
        totalAmount: true,
        currency: true,
        customerName: true,
        orderedAt: true,
      },
    }),
  ]);

  return buildWorkspaceDashboardSummary({
    workspaceId,
    marketplaceAccounts,
    orderGroups,
    shipmentGroups,
    totalProducts,
    activeProducts,
    totalVariants,
    activeVariants,
    inventoryBalances,
    openShortageCount,
    recentOrders,
  });
}
