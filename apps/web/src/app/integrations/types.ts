import type { MarketplaceChannelCapability } from "@oms/shared";

export interface SerializedCredentialMetadata {
  readonly id: string;
  readonly version: number;
  readonly keyVersion: string;
  readonly isActive: boolean;
  readonly expiresAt: string | null;
  readonly rotatedAt: string | null;
  readonly revokedAt: string | null;
  readonly createdAt: string;
}

export interface SerializedSyncJobSummary {
  readonly id: string;
  readonly jobType: "ORDER_SYNC" | "INVENTORY_PUSH" | "LISTING_SYNC" | "SHIPMENT_SYNC" | "TOKEN_REFRESH";
  readonly status: "QUEUED" | "RUNNING" | "COMPLETED" | "FAILED" | "CANCELLED";
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly scheduledAt: string;
  readonly completedAt: string | null;
  readonly lastError: string | null;
  readonly createdAt: string;
}

export interface SerializedMarketplaceConnectionAccount {
  readonly id: string;
  readonly workspaceId: string;
  readonly channel: "AMAZON" | "FLIPKART" | "MEESHO";
  readonly displayName: string;
  readonly externalSellerId: string;
  readonly externalShopId: string | null;
  readonly status: "CONNECTED" | "DISCONNECTED" | "ERROR" | "SUSPENDED";
  readonly isActive: boolean;
  readonly syncEnabled: boolean;
  readonly lastSyncedAt: string | null;
  readonly lastError: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly credentials: readonly SerializedCredentialMetadata[];
  readonly syncJobs: readonly SerializedSyncJobSummary[];
}

export interface SerializedSyncJobResultSummary {
  readonly pagesFetched: number | null;
  readonly chunksCompleted: number | null;
  readonly ordersProcessed: number | null;
  readonly cancelledCount: number | null;
}

export interface SerializedSyncHistoryJob {
  readonly id: string;
  readonly marketplaceAccountId: string;
  readonly channel: "AMAZON" | "FLIPKART" | "MEESHO" | null;
  readonly displayName: string | null;
  readonly jobType: "ORDER_SYNC" | "INVENTORY_PUSH" | "LISTING_SYNC" | "SHIPMENT_SYNC" | "TOKEN_REFRESH";
  readonly status: "QUEUED" | "RUNNING" | "COMPLETED" | "FAILED" | "CANCELLED";
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly scheduledAt: string;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  readonly lastError: string | null;
  readonly createdAt: string;
  readonly resultSummary?: SerializedSyncJobResultSummary | null;
}

export type ChannelCapabilityItem = MarketplaceChannelCapability;
