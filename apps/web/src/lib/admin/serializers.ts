import type {
  AdminBusinessDetail,
  AdminBusinessSummary,
  AdminRedactedAuditLogSummary,
  AdminRedactedCredentialSummary,
  AdminRedactedMarketplaceAccountSummary,
  AdminRedactedSyncJobSummary,
  AdminRedactedWebhookEventSummary,
} from "@oms/database";

export interface SerializedAdminBusinessSummary {
  id: string;
  workspaceId: string;
  name: string;
  legalName: string | null;
  gstin: string | null;
  state: string | null;
  owner: {
    id: string;
    email: string;
    fullName: string;
    status: string;
    role: string;
  };
  counts: {
    marketplaceAccounts: number;
    orders: number;
    shipments: number;
    syncJobs: number;
  };
  createdAt: string;
  updatedAt: string;
}

export interface SerializedAdminRedactedCredentialSummary {
  id: string;
  version: number;
  isActive: boolean;
  keyVersion: string;
  expiresAt: string | null;
  rotatedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface SerializedAdminRedactedMarketplaceAccountSummary {
  id: string;
  workspaceId: string;
  channel: string;
  displayName: string;
  externalSellerId: string;
  externalShopId: string | null;
  status: string;
  isActive: boolean;
  syncEnabled: boolean;
  lastSyncedAt: string | null;
  lastError: string | null;
  tokenRefreshGeneration: number;
  tokenRefreshExpiresAt: string | null;
  tokenRefreshLocked: boolean;
  metadataJson: unknown;
  credentials: SerializedAdminRedactedCredentialSummary[];
  createdAt: string;
  updatedAt: string;
}

export interface SerializedAdminRedactedSyncJobSummary {
  id: string;
  workspaceId: string;
  marketplaceAccountId: string;
  jobType: string;
  status: string;
  payloadJson: unknown;
  idempotencyKey: string | null;
  lockedBy: string | null;
  leaseGeneration: number;
  leaseExpiresAt: string | null;
  attempts: number;
  maxAttempts: number;
  scheduledAt: string;
  startedAt: string | null;
  completedAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SerializedAdminRedactedWebhookEventSummary {
  id: string;
  workspaceId: string | null;
  marketplaceAccountId: string | null;
  channel: string;
  eventType: string;
  externalEventId: string | null;
  dedupKey: string;
  resolutionStatus: string;
  signatureVerified: boolean;
  headersJson: unknown;
  payloadJson: unknown;
  errorMessage: string | null;
  receivedAt: string;
  processedAt: string | null;
}

export interface SerializedAdminRedactedAuditLogSummary {
  id: string;
  workspaceId: string | null;
  actorId: string | null;
  action: string;
  resource: string;
  resourceId: string | null;
  idempotencyKey: string | null;
  metadata: unknown;
  createdAt: string;
}

export interface SerializedAdminBusinessDetail extends SerializedAdminBusinessSummary {
  email: string | null;
  phone: string | null;
  city: string | null;
  pincode: string | null;
  currency: string;
  timezone: string;
  marketplaceAccounts: SerializedAdminRedactedMarketplaceAccountSummary[];
  recentSyncJobs: SerializedAdminRedactedSyncJobSummary[];
  recentWebhookEvents: SerializedAdminRedactedWebhookEventSummary[];
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function toNullableIso(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  return toIso(value);
}

export function serializeAdminBusinessSummary(
  business: AdminBusinessSummary
): SerializedAdminBusinessSummary {
  return {
    id: business.workspaceId,
    workspaceId: business.workspaceId,
    name: business.name,
    legalName: business.legalName,
    gstin: business.gstin,
    state: business.state,
    owner: {
      id: business.owner.id,
      email: business.owner.email,
      fullName: business.owner.fullName,
      status: business.owner.status,
      role: business.owner.role,
    },
    counts: {
      marketplaceAccounts: business.counts.marketplaceAccounts,
      orders: business.counts.orders,
      shipments: business.counts.shipments,
      syncJobs: business.counts.syncJobs,
    },
    createdAt: toIso(business.createdAt),
    updatedAt: toIso(business.updatedAt),
  };
}

export function serializeAdminCredentialSummary(
  credential: AdminRedactedCredentialSummary
): SerializedAdminRedactedCredentialSummary {
  return {
    id: credential.id,
    version: credential.version,
    isActive: credential.isActive,
    keyVersion: credential.keyVersion,
    expiresAt: toNullableIso(credential.expiresAt),
    rotatedAt: toNullableIso(credential.rotatedAt),
    revokedAt: toNullableIso(credential.revokedAt),
    createdAt: toIso(credential.createdAt),
  };
}

export function serializeAdminMarketplaceAccount(
  account: AdminRedactedMarketplaceAccountSummary
): SerializedAdminRedactedMarketplaceAccountSummary {
  return {
    id: account.id,
    workspaceId: account.workspaceId,
    channel: account.channel,
    displayName: account.displayName,
    externalSellerId: account.externalSellerId,
    externalShopId: account.externalShopId,
    status: account.status,
    isActive: account.isActive,
    syncEnabled: account.syncEnabled,
    lastSyncedAt: toNullableIso(account.lastSyncedAt),
    lastError: account.lastError,
    tokenRefreshGeneration: account.tokenRefreshGeneration,
    tokenRefreshExpiresAt: toNullableIso(account.tokenRefreshExpiresAt),
    tokenRefreshLocked: account.tokenRefreshLocked,
    metadataJson: account.metadataJson ?? null,
    credentials: account.credentials.map(serializeAdminCredentialSummary),
    createdAt: toIso(account.createdAt),
    updatedAt: toIso(account.updatedAt),
  };
}

export function serializeAdminSyncJob(
  job: AdminRedactedSyncJobSummary
): SerializedAdminRedactedSyncJobSummary {
  return {
    id: job.id,
    workspaceId: job.workspaceId,
    marketplaceAccountId: job.marketplaceAccountId,
    jobType: job.jobType,
    status: job.status,
    payloadJson: job.payloadJson ?? null,
    idempotencyKey: job.idempotencyKey,
    lockedBy: job.lockedBy,
    leaseGeneration: job.leaseGeneration,
    leaseExpiresAt: toNullableIso(job.leaseExpiresAt),
    attempts: job.attempts,
    maxAttempts: job.maxAttempts,
    scheduledAt: toIso(job.scheduledAt),
    startedAt: toNullableIso(job.startedAt),
    completedAt: toNullableIso(job.completedAt),
    lastError: job.lastError,
    createdAt: toIso(job.createdAt),
    updatedAt: toIso(job.updatedAt),
  };
}

export function serializeAdminWebhookEvent(
  event: AdminRedactedWebhookEventSummary
): SerializedAdminRedactedWebhookEventSummary {
  return {
    id: event.id,
    workspaceId: event.workspaceId,
    marketplaceAccountId: event.marketplaceAccountId,
    channel: event.channel,
    eventType: event.eventType,
    externalEventId: event.externalEventId,
    dedupKey: event.dedupKey,
    resolutionStatus: event.resolutionStatus,
    signatureVerified: event.signatureVerified,
    headersJson: event.headersJson ?? null,
    payloadJson: event.payloadJson ?? null,
    errorMessage: event.errorMessage,
    receivedAt: toIso(event.receivedAt),
    processedAt: toNullableIso(event.processedAt),
  };
}

export function serializeAdminAuditLog(
  log: AdminRedactedAuditLogSummary
): SerializedAdminRedactedAuditLogSummary {
  return {
    id: log.id,
    workspaceId: log.workspaceId,
    actorId: log.actorId,
    action: log.action,
    resource: log.resource,
    resourceId: log.resourceId,
    idempotencyKey: log.idempotencyKey,
    metadata: log.metadata ?? null,
    createdAt: toIso(log.createdAt),
  };
}

export function serializeAdminBusinessDetail(
  detail: AdminBusinessDetail
): SerializedAdminBusinessDetail {
  return {
    ...serializeAdminBusinessSummary(detail),
    email: detail.email,
    phone: detail.phone,
    city: detail.city,
    pincode: detail.pincode,
    currency: detail.currency,
    timezone: detail.timezone,
    marketplaceAccounts: detail.marketplaceAccounts.map(serializeAdminMarketplaceAccount),
    recentSyncJobs: detail.recentSyncJobs.map(serializeAdminSyncJob),
    recentWebhookEvents: detail.recentWebhookEvents.map(serializeAdminWebhookEvent),
  };
}
