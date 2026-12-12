import type { RedactedMarketplaceConnectionAccount } from "@oms/database";
import type {
  SerializedMarketplaceConnectionAccount,
  SerializedSyncHistoryJob,
} from "@/app/integrations/types";

export function serializeMarketplaceConnectionAccount(
  acct: RedactedMarketplaceConnectionAccount
): SerializedMarketplaceConnectionAccount {
  return {
    id: acct.id,
    workspaceId: acct.workspaceId,
    channel: acct.channel,
    displayName: acct.displayName,
    externalSellerId: acct.externalSellerId,
    externalShopId: acct.externalShopId,
    status: acct.status,
    isActive: acct.isActive,
    syncEnabled: acct.syncEnabled,
    lastSyncedAt: acct.lastSyncedAt ? acct.lastSyncedAt.toISOString() : null,
    lastError: acct.lastError,
    createdAt: acct.createdAt.toISOString(),
    updatedAt: acct.updatedAt.toISOString(),
    credentials: acct.credentials.map((cred) => ({
      id: cred.id,
      version: cred.version,
      keyVersion: cred.keyVersion,
      isActive: cred.isActive,
      expiresAt: cred.expiresAt ? cred.expiresAt.toISOString() : null,
      rotatedAt: cred.rotatedAt ? cred.rotatedAt.toISOString() : null,
      revokedAt: cred.revokedAt ? cred.revokedAt.toISOString() : null,
      createdAt: cred.createdAt.toISOString(),
    })),
    syncJobs: acct.syncJobs.map((job) => ({
      id: job.id,
      jobType: job.jobType,
      status: job.status,
      attempts: job.attempts,
      maxAttempts: job.maxAttempts,
      scheduledAt: job.scheduledAt.toISOString(),
      completedAt: job.completedAt ? job.completedAt.toISOString() : null,
      lastError: job.lastError,
      createdAt: job.createdAt.toISOString(),
    })),
  };
}

export function serializeSyncHistoryJob(
  job: {
    id: string;
    marketplaceAccountId: string;
    jobType: SerializedSyncHistoryJob["jobType"];
    status: SerializedSyncHistoryJob["status"];
    attempts: number;
    maxAttempts: number;
    scheduledAt: Date;
    startedAt: Date | null;
    completedAt: Date | null;
    lastError: string | null;
    createdAt: Date;
  },
  accountMeta?: { channel: SerializedSyncHistoryJob["channel"]; displayName: string | null },
  resultSummary?: SerializedSyncHistoryJob["resultSummary"]
): SerializedSyncHistoryJob {
  return {
    id: job.id,
    marketplaceAccountId: job.marketplaceAccountId,
    channel: accountMeta?.channel ?? null,
    displayName: accountMeta?.displayName ?? null,
    jobType: job.jobType,
    status: job.status,
    attempts: job.attempts,
    maxAttempts: job.maxAttempts,
    scheduledAt: job.scheduledAt.toISOString(),
    startedAt: job.startedAt ? job.startedAt.toISOString() : null,
    completedAt: job.completedAt ? job.completedAt.toISOString() : null,
    lastError: job.lastError,
    createdAt: job.createdAt.toISOString(),
    resultSummary: resultSummary ?? null,
  };
}
