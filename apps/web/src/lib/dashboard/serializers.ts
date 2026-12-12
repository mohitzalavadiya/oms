import type {
  AccountStatus,
  Channel,
  OrderStatus,
  PaymentMethod,
  WorkspaceDashboardSummary,
} from "@oms/database";

export interface SerializedDashboardChannel {
  channel: Channel;
  totalAccounts: number;
  connectedAccounts: number;
  syncEnabledAccounts: number;
  lastSyncedAt: string | null;
}

export interface SerializedDashboardRecentOrder {
  id: string;
  externalOrderId: string;
  channel: Channel;
  orderStatus: OrderStatus;
  paymentMethod: PaymentMethod;
  totalAmount: string;
  currency: string;
  customerName: string | null;
  orderedAt: string;
}

export interface SerializedDashboardSummary {
  workspaceId: string;
  marketplaces: {
    connectedCount: number;
    totalCount: number;
    channels: SerializedDashboardChannel[];
  };
  orders: {
    totalCount: number;
    pendingActionCount: number;
    byStatus: Record<OrderStatus, number>;
    recentOrders: SerializedDashboardRecentOrder[];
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

export function serializeWorkspaceDashboardSummary(
  summary: WorkspaceDashboardSummary
): SerializedDashboardSummary {
  return {
    workspaceId: summary.workspaceId,
    marketplaces: {
      connectedCount: summary.marketplaces.connectedCount,
      totalCount: summary.marketplaces.totalCount,
      channels: summary.marketplaces.channels.map((ch) => ({
        channel: ch.channel,
        totalAccounts: ch.totalAccounts,
        connectedAccounts: ch.connectedAccounts,
        syncEnabledAccounts: ch.syncEnabledAccounts,
        lastSyncedAt: ch.lastSyncedAt ? ch.lastSyncedAt.toISOString() : null,
      })),
    },
    orders: {
      totalCount: summary.orders.totalCount,
      pendingActionCount: summary.orders.pendingActionCount,
      byStatus: { ...summary.orders.byStatus },
      recentOrders: summary.orders.recentOrders.map((order) => ({
        ...order,
        orderedAt: order.orderedAt.toISOString(),
      })),
    },
    fulfilment: { ...summary.fulfilment },
    catalog: { ...summary.catalog },
    inventory: { ...summary.inventory },
    setupChecklist: { ...summary.setupChecklist },
  };
}

export type { AccountStatus };
