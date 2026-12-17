import {
  Prisma,
  type AccountStatus,
  type Channel,
  type SyncJobStatus,
  type SyncJobType,
  type UserStatus,
  type WebhookResolutionStatus,
} from "@prisma/client";
import {
  BATCH6_AUDIT_ACTIONS,
  adminCancelSyncJobSchema,
  adminGovernMarketplaceAccountSchema,
  adminListAuditLogsSchema,
  adminListBusinessesSchema,
  adminListMarketplaceAccountsSchema,
  adminListSyncJobsSchema,
  adminListWebhookEventsSchema,
  adminRequeueSyncJobSchema,
  adminSetBusinessOwnerStatusSchema,
  type AdminCancelSyncJobInput,
  type AdminGovernMarketplaceAccountInput,
  type AdminListAuditLogsInput,
  type AdminListBusinessesInput,
  type AdminListMarketplaceAccountsInput,
  type AdminListSyncJobsInput,
  type AdminListWebhookEventsInput,
  type AdminRequeueSyncJobInput,
  type AdminSetBusinessOwnerStatusInput,
} from "@oms/shared";
import { prisma } from "../client";
import { sanitizeStrictAuditMetadata } from "../transactions/audit-strict";
import { extractPrismaP2002Details } from "../transactions/idempotency";
import { withSerializableRetry } from "../transactions/retry";
import { assertPlatformAdminContext } from "../transactions/tenant-context";
import {
  DomainConflictError,
  DomainNotFoundError,
  DomainValidationError,
  recordServiceAuditEvent,
  requireNonEmptyId,
  translateServiceError,
  validateServiceDto,
} from "./errors";

const EXTRA_SENSITIVE_ADMIN_KEYS = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "set-cookie",
  "x-api-key",
  "x-auth-token",
  "x-secret",
  "x-hmac-secret",
  "x-flipkart-signature",
  "webhooksecret",
  "webhook_secret",
  "tokenrefreshlockowner",
  "signingsecret",
  "signing_secret",
  "appsecret",
  "app_secret",
]);

function redactDiagnosticText(value: string | null): string | null {
  if (value === null) {
    return null;
  }
  return value
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer [REDACTED]")
    .replace(
      /(token|secret|password|authorization|encryptedpayload|hmac|apikey|api_key)\s*[:=]\s*[^\s,;]+/gi,
      "$1=[REDACTED]"
    );
}

function redactAdminJsonValue(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) {
    return null;
  }
  if (depth > 6) {
    return "[TRUNCATED]";
  }
  if (typeof value === "string") {
    return redactDiagnosticText(value);
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactAdminJsonValue(item, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const normalized = k.toLowerCase();
      if (
        EXTRA_SENSITIVE_ADMIN_KEYS.has(normalized) ||
        normalized.includes("secret") ||
        normalized.includes("token") ||
        normalized.includes("password") ||
        normalized.includes("encrypted") ||
        normalized.includes("credential")
      ) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = redactAdminJsonValue(v, depth + 1);
      }
    }
    try {
      return sanitizeStrictAuditMetadata(out) ?? {};
    } catch {
      return out;
    }
  }
  return String(value);
}

export interface AdminBusinessSummary {
  readonly workspaceId: string;
  readonly name: string;
  readonly legalName: string | null;
  readonly gstin: string | null;
  readonly state: string | null;
  readonly owner: {
    readonly id: string;
    readonly email: string;
    readonly fullName: string;
    readonly status: UserStatus;
    readonly role: string;
  };
  readonly counts: {
    readonly marketplaceAccounts: number;
    readonly orders: number;
    readonly shipments: number;
    readonly syncJobs: number;
  };
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface AdminRedactedCredentialSummary {
  readonly id: string;
  readonly version: number;
  readonly isActive: boolean;
  readonly keyVersion: string;
  readonly expiresAt: Date | null;
  readonly rotatedAt: Date | null;
  readonly revokedAt: Date | null;
  readonly createdAt: Date;
}

export interface AdminRedactedMarketplaceAccountSummary {
  readonly id: string;
  readonly workspaceId: string;
  readonly channel: Channel;
  readonly displayName: string;
  readonly externalSellerId: string;
  readonly externalShopId: string | null;
  readonly status: AccountStatus;
  readonly isActive: boolean;
  readonly syncEnabled: boolean;
  readonly lastSyncedAt: Date | null;
  readonly lastError: string | null;
  readonly tokenRefreshGeneration: number;
  readonly tokenRefreshExpiresAt: Date | null;
  readonly tokenRefreshLocked: boolean;
  readonly metadataJson: unknown;
  readonly credentials: readonly AdminRedactedCredentialSummary[];
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface AdminRedactedSyncJobSummary {
  readonly id: string;
  readonly workspaceId: string;
  readonly marketplaceAccountId: string;
  readonly jobType: SyncJobType;
  readonly status: SyncJobStatus;
  readonly payloadJson: unknown;
  readonly idempotencyKey: string | null;
  readonly lockedBy: string | null;
  readonly leaseGeneration: number;
  readonly leaseExpiresAt: Date | null;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly scheduledAt: Date;
  readonly startedAt: Date | null;
  readonly completedAt: Date | null;
  readonly lastError: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface AdminRedactedWebhookEventSummary {
  readonly id: string;
  readonly workspaceId: string | null;
  readonly marketplaceAccountId: string | null;
  readonly channel: Channel;
  readonly eventType: string;
  readonly externalEventId: string | null;
  readonly dedupKey: string;
  readonly resolutionStatus: WebhookResolutionStatus;
  readonly signatureVerified: boolean;
  readonly headersJson: unknown;
  readonly payloadJson: unknown;
  readonly errorMessage: string | null;
  readonly receivedAt: Date;
  readonly processedAt: Date | null;
}

export interface AdminRedactedAuditLogSummary {
  readonly id: string;
  readonly workspaceId: string | null;
  readonly actorId: string | null;
  readonly action: string;
  readonly resource: string;
  readonly resourceId: string | null;
  readonly idempotencyKey: string | null;
  readonly metadata: unknown;
  readonly createdAt: Date;
}

export interface AdminBusinessDetail extends AdminBusinessSummary {
  readonly email: string | null;
  readonly phone: string | null;
  readonly city: string | null;
  readonly pincode: string | null;
  readonly currency: string;
  readonly timezone: string;
  readonly marketplaceAccounts: readonly AdminRedactedMarketplaceAccountSummary[];
  readonly recentSyncJobs: readonly AdminRedactedSyncJobSummary[];
  readonly recentWebhookEvents: readonly AdminRedactedWebhookEventSummary[];
}

export interface AdminSetBusinessOwnerStatusResult {
  readonly targetUserId: string;
  readonly workspaceId: string | null;
  readonly previousUserStatus: UserStatus;
  readonly nextUserStatus: UserStatus;
}

function toRedactedAccountSummary(account: {
  id: string;
  workspaceId: string;
  channel: Channel;
  displayName: string;
  externalSellerId: string;
  externalShopId: string | null;
  status: AccountStatus;
  isActive: boolean;
  syncEnabled: boolean;
  lastSyncedAt: Date | null;
  lastError: string | null;
  tokenRefreshLockOwner: string | null;
  tokenRefreshGeneration: number;
  tokenRefreshExpiresAt: Date | null;
  metadataJson: Prisma.JsonValue | null;
  createdAt: Date;
  updatedAt: Date;
  credentials?: AdminRedactedCredentialSummary[];
}): AdminRedactedMarketplaceAccountSummary {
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
    lastSyncedAt: account.lastSyncedAt,
    lastError: redactDiagnosticText(account.lastError),
    tokenRefreshGeneration: account.tokenRefreshGeneration,
    tokenRefreshExpiresAt: account.tokenRefreshExpiresAt,
    tokenRefreshLocked: account.tokenRefreshLockOwner !== null,
    metadataJson: redactAdminJsonValue(account.metadataJson),
    credentials: account.credentials ?? [],
    createdAt: account.createdAt,
    updatedAt: account.updatedAt,
  };
}

function toRedactedSyncJobSummary(job: {
  id: string;
  workspaceId: string;
  marketplaceAccountId: string;
  jobType: SyncJobType;
  status: SyncJobStatus;
  payloadJson: Prisma.JsonValue | null;
  idempotencyKey: string | null;
  lockedBy: string | null;
  leaseGeneration: number;
  leaseExpiresAt: Date | null;
  attempts: number;
  maxAttempts: number;
  scheduledAt: Date;
  startedAt: Date | null;
  completedAt: Date | null;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
}): AdminRedactedSyncJobSummary {
  return {
    id: job.id,
    workspaceId: job.workspaceId,
    marketplaceAccountId: job.marketplaceAccountId,
    jobType: job.jobType,
    status: job.status,
    payloadJson: redactAdminJsonValue(job.payloadJson),
    idempotencyKey: job.idempotencyKey,
    lockedBy: job.lockedBy,
    leaseGeneration: job.leaseGeneration,
    leaseExpiresAt: job.leaseExpiresAt,
    attempts: job.attempts,
    maxAttempts: job.maxAttempts,
    scheduledAt: job.scheduledAt,
    startedAt: job.startedAt,
    completedAt: job.completedAt,
    lastError: redactDiagnosticText(job.lastError),
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
  };
}

function toRedactedWebhookSummary(event: {
  id: string;
  workspaceId: string | null;
  marketplaceAccountId: string | null;
  channel: Channel;
  eventType: string;
  externalEventId: string | null;
  dedupKey: string;
  resolutionStatus: WebhookResolutionStatus;
  signatureVerified: boolean;
  headersJson: Prisma.JsonValue | null;
  payloadJson: Prisma.JsonValue;
  errorMessage: string | null;
  receivedAt: Date;
  processedAt: Date | null;
}): AdminRedactedWebhookEventSummary {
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
    headersJson: redactAdminJsonValue(event.headersJson),
    payloadJson: redactAdminJsonValue(event.payloadJson),
    errorMessage: redactDiagnosticText(event.errorMessage),
    receivedAt: event.receivedAt,
    processedAt: event.processedAt,
  };
}

/**
 * Lists tenant businesses/workspaces with owner status and aggregate operational counts.
 * Requires verified `PlatformAdminContext`.
 */
export async function listBusinessesAdmin(
  ctx: unknown,
  input: AdminListBusinessesInput = {}
): Promise<AdminBusinessSummary[]> {
  assertPlatformAdminContext(ctx);
  const dto = await validateServiceDto(adminListBusinessesSchema, input);

  const search = dto.search?.trim();
  const limit = dto.limit ?? 50;
  const offset = dto.offset ?? 0;

  const rows = await prisma.workspace.findMany({
    where: {
      ...(dto.ownerStatus ? { owner: { status: dto.ownerStatus as UserStatus } } : {}),
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: "insensitive" } },
              { legalName: { contains: search, mode: "insensitive" } },
              { gstin: { contains: search, mode: "insensitive" } },
              { owner: { email: { contains: search, mode: "insensitive" } } },
            ],
          }
        : {}),
    },
    select: {
      id: true,
      name: true,
      legalName: true,
      gstin: true,
      state: true,
      createdAt: true,
      updatedAt: true,
      owner: {
        select: {
          id: true,
          email: true,
          fullName: true,
          status: true,
          role: true,
        },
      },
      _count: {
        select: {
          marketplaceAccounts: true,
          orders: true,
        },
      },
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit,
    skip: offset,
  });

  if (rows.length === 0) {
    return [];
  }

  const workspaceIds = rows.map((r) => r.id);
  const [shipmentCountsRaw, syncJobCountsRaw] = await Promise.all([
    prisma.shipment.groupBy({
      by: ["workspaceId"],
      where: { workspaceId: { in: workspaceIds } },
      _count: { _all: true },
    }),
    prisma.marketplaceSyncJob.groupBy({
      by: ["workspaceId"],
      where: { workspaceId: { in: workspaceIds } },
      _count: { _all: true },
    }),
  ]);

  const shipmentCountByWs = new Map(shipmentCountsRaw.map((r) => [r.workspaceId, r._count._all]));
  const syncJobCountByWs = new Map(syncJobCountsRaw.map((r) => [r.workspaceId, r._count._all]));

  return rows.map((row) => ({
    workspaceId: row.id,
    name: row.name,
    legalName: row.legalName,
    gstin: row.gstin,
    state: row.state,
    owner: row.owner,
    counts: {
      marketplaceAccounts: row._count.marketplaceAccounts,
      orders: row._count.orders,
      shipments: shipmentCountByWs.get(row.id) ?? 0,
      syncJobs: syncJobCountByWs.get(row.id) ?? 0,
    },
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }));
}

/**
 * Returns redacted business/workspace detail including connected marketplace metadata,
 * recent sync jobs, and recent webhook summaries (without secrets/tokens/encrypted payloads).
 */
export async function getBusinessDetailAdmin(
  ctx: unknown,
  targetWorkspaceId: string
): Promise<AdminBusinessDetail> {
  assertPlatformAdminContext(ctx);
  const workspaceId = requireNonEmptyId(targetWorkspaceId, "targetWorkspaceId");

  const [ws, shipmentCount, syncJobCount, recentSyncJobs] = await Promise.all([
    prisma.workspace.findUnique({
      where: { id: workspaceId },
      select: {
        id: true,
        name: true,
        legalName: true,
        email: true,
        phone: true,
        city: true,
        pincode: true,
        state: true,
        gstin: true,
        currency: true,
        timezone: true,
        createdAt: true,
        updatedAt: true,
        owner: {
          select: {
            id: true,
            email: true,
            fullName: true,
            status: true,
            role: true,
          },
        },
        _count: {
          select: {
            marketplaceAccounts: true,
            orders: true,
          },
        },
        marketplaceAccounts: {
          select: {
            id: true,
            workspaceId: true,
            channel: true,
            displayName: true,
            externalSellerId: true,
            externalShopId: true,
            status: true,
            isActive: true,
            syncEnabled: true,
            lastSyncedAt: true,
            lastError: true,
            tokenRefreshLockOwner: true,
            tokenRefreshGeneration: true,
            tokenRefreshExpiresAt: true,
            metadataJson: true,
            createdAt: true,
            updatedAt: true,
            credentials: {
              select: {
                id: true,
                version: true,
                isActive: true,
                keyVersion: true,
                expiresAt: true,
                rotatedAt: true,
                revokedAt: true,
                createdAt: true,
              },
              orderBy: [{ version: "desc" }],
            },
          },
          orderBy: [{ createdAt: "desc" }],
        },
        webhookEvents: {
          orderBy: [{ receivedAt: "desc" }],
          take: 25,
        },
      },
    }),
    prisma.shipment.count({ where: { workspaceId } }),
    prisma.marketplaceSyncJob.count({ where: { workspaceId } }),
    prisma.marketplaceSyncJob.findMany({
      where: { workspaceId },
      orderBy: [{ createdAt: "desc" }],
      take: 25,
    }),
  ]);

  if (!ws) {
    throw new DomainNotFoundError("Workspace not found", "WORKSPACE_NOT_FOUND");
  }

  return {
    workspaceId: ws.id,
    name: ws.name,
    legalName: ws.legalName,
    gstin: ws.gstin,
    state: ws.state,
    email: ws.email,
    phone: ws.phone,
    city: ws.city,
    pincode: ws.pincode,
    currency: ws.currency,
    timezone: ws.timezone,
    owner: ws.owner,
    counts: {
      marketplaceAccounts: ws._count.marketplaceAccounts,
      orders: ws._count.orders,
      shipments: shipmentCount,
      syncJobs: syncJobCount,
    },
    createdAt: ws.createdAt,
    updatedAt: ws.updatedAt,
    marketplaceAccounts: ws.marketplaceAccounts.map(toRedactedAccountSummary),
    recentSyncJobs: recentSyncJobs.map(toRedactedSyncJobSummary),
    recentWebhookEvents: ws.webhookEvents.map(toRedactedWebhookSummary),
  };
}

/**
 * Suspends or reinstates a `BUSINESS_OWNER` user (`User.status`).
 * Explicitly forbids modifying `PLATFORM_ADMIN` accounts or impersonating tenant contexts.
 */
export async function setBusinessOwnerStatusAdmin(
  ctx: unknown,
  input: AdminSetBusinessOwnerStatusInput
): Promise<AdminSetBusinessOwnerStatusResult> {
  const adminCtx = assertPlatformAdminContext(ctx);
  const dto = await validateServiceDto(adminSetBusinessOwnerStatusSchema, input);

  const targetUserId = dto.targetUserId.trim();
  const nextUserStatus = dto.nextUserStatus as UserStatus;
  const reason = dto.reason.trim();

  if (targetUserId === adminCtx.actorId) {
    throw new DomainConflictError(
      "Platform Admin cannot alter their own user status via Business Owner governance",
      "ADMIN_SELF_MODIFICATION_FORBIDDEN"
    );
  }

  try {
    return await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const lockedUsers = await tx.$queryRaw<
          Array<{
            id: string;
            role: string;
            status: UserStatus;
          }>
        >`
          SELECT "id", "role", "status"
          FROM "User"
          WHERE "id" = ${targetUserId}
          FOR UPDATE
        `;

        if (lockedUsers.length !== 1) {
          throw new DomainNotFoundError("Target user not found", "USER_NOT_FOUND");
        }

        const targetUser = lockedUsers[0]!;
        if (targetUser.role !== "BUSINESS_OWNER") {
          throw new DomainConflictError(
            "Only BUSINESS_OWNER accounts may be suspended or reinstated through this operation",
            "ADMIN_TARGET_ROLE_FORBIDDEN"
          );
        }

        const workspace = await tx.workspace.findUnique({
          where: { ownerId: targetUser.id },
          select: { id: true },
        });

        if (targetUser.status !== nextUserStatus) {
          await tx.user.update({
            where: { id: targetUser.id },
            data: { status: nextUserStatus },
          });
        }

        if (workspace?.id) {
          // Serialize suspension/reinstatement against in-flight worker transactions holding MarketplaceAccount FOR UPDATE
          await tx.$queryRaw<Array<{ id: string }>>`
            SELECT "id"
            FROM "MarketplaceAccount"
            WHERE "workspaceId" = ${workspace.id}
            ORDER BY "id" ASC
            FOR UPDATE
          `;
        }

        await recordServiceAuditEvent(tx, {
          context: adminCtx,
          action:
            nextUserStatus === "SUSPENDED"
              ? BATCH6_AUDIT_ACTIONS.ADMIN_BUSINESS_OWNER_SUSPENDED
              : BATCH6_AUDIT_ACTIONS.ADMIN_BUSINESS_OWNER_REINSTATED,
          resource: "User",
          resourceId: targetUser.id,
          metadata: {
            targetWorkspaceId: workspace?.id ?? null,
            previousUserStatus: targetUser.status,
            nextUserStatus,
            reason,
          },
        });

        return {
          targetUserId: targetUser.id,
          workspaceId: workspace?.id ?? null,
          previousUserStatus: targetUser.status,
          nextUserStatus,
        };
      })
    );
  } catch (err) {
    translateServiceError(err);
  }
}

export async function listMarketplaceAccountsAdmin(
  ctx: unknown,
  input: AdminListMarketplaceAccountsInput = {}
): Promise<AdminRedactedMarketplaceAccountSummary[]> {
  assertPlatformAdminContext(ctx);
  const dto = await validateServiceDto(adminListMarketplaceAccountsSchema, input);

  const accounts = await prisma.marketplaceAccount.findMany({
    where: {
      ...(dto.targetWorkspaceId ? { workspaceId: dto.targetWorkspaceId.trim() } : {}),
      ...(dto.channel ? { channel: dto.channel as Channel } : {}),
      ...(dto.accountStatus ? { status: dto.accountStatus as AccountStatus } : {}),
    },
    select: {
      id: true,
      workspaceId: true,
      channel: true,
      displayName: true,
      externalSellerId: true,
      externalShopId: true,
      status: true,
      isActive: true,
      syncEnabled: true,
      lastSyncedAt: true,
      lastError: true,
      tokenRefreshLockOwner: true,
      tokenRefreshGeneration: true,
      tokenRefreshExpiresAt: true,
      metadataJson: true,
      createdAt: true,
      updatedAt: true,
      credentials: {
        select: {
          id: true,
          version: true,
          isActive: true,
          keyVersion: true,
          expiresAt: true,
          rotatedAt: true,
          revokedAt: true,
          createdAt: true,
        },
        orderBy: [{ version: "desc" }],
      },
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: dto.limit ?? 50,
    skip: dto.offset ?? 0,
  });

  return accounts.map(toRedactedAccountSummary);
}

/**
 * Enables/disables or suspends/reinstates a `MarketplaceAccount` operationally and
 * appends a transactional Platform Admin audit record.
 */
export async function governMarketplaceAccountAdmin(
  ctx: unknown,
  input: AdminGovernMarketplaceAccountInput
): Promise<AdminRedactedMarketplaceAccountSummary> {
  const adminCtx = assertPlatformAdminContext(ctx);
  const dto = await validateServiceDto(adminGovernMarketplaceAccountSchema, input);

  if (
    dto.nextAccountStatus === undefined &&
    dto.isActive === undefined &&
    dto.syncEnabled === undefined
  ) {
    throw new DomainValidationError(
      "At least one governance field (nextAccountStatus, isActive, syncEnabled) must be specified"
    );
  }

  const marketplaceAccountId = dto.marketplaceAccountId.trim();
  const reason = dto.reason.trim();

  try {
    return await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const lockedRows = await tx.$queryRaw<
          Array<{
            id: string;
            workspaceId: string;
            status: AccountStatus;
            isActive: boolean;
            syncEnabled: boolean;
          }>
        >`
          SELECT "id", "workspaceId", "status", "isActive", "syncEnabled"
          FROM "MarketplaceAccount"
          WHERE "id" = ${marketplaceAccountId}
          FOR UPDATE
        `;

        if (lockedRows.length !== 1) {
          throw new DomainNotFoundError(
            "Marketplace account not found",
            "MARKETPLACE_ACCOUNT_NOT_FOUND"
          );
        }

        const prev = lockedRows[0]!;
        const updated = await tx.marketplaceAccount.update({
          where: {
            workspaceId_id: {
              workspaceId: prev.workspaceId,
              id: prev.id,
            },
          },
          data: {
            ...(dto.nextAccountStatus !== undefined
              ? { status: dto.nextAccountStatus as AccountStatus }
              : {}),
            ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
            ...(dto.syncEnabled !== undefined ? { syncEnabled: dto.syncEnabled } : {}),
          },
          select: {
            id: true,
            workspaceId: true,
            channel: true,
            displayName: true,
            externalSellerId: true,
            externalShopId: true,
            status: true,
            isActive: true,
            syncEnabled: true,
            lastSyncedAt: true,
            lastError: true,
            tokenRefreshLockOwner: true,
            tokenRefreshGeneration: true,
            tokenRefreshExpiresAt: true,
            metadataJson: true,
            createdAt: true,
            updatedAt: true,
            credentials: {
              select: {
                id: true,
                version: true,
                isActive: true,
                keyVersion: true,
                expiresAt: true,
                rotatedAt: true,
                revokedAt: true,
                createdAt: true,
              },
              orderBy: [{ version: "desc" }],
            },
          },
        });

        await recordServiceAuditEvent(tx, {
          context: adminCtx,
          action: BATCH6_AUDIT_ACTIONS.ADMIN_MARKETPLACE_ACCOUNT_GOVERNED,
          resource: "MarketplaceAccount",
          resourceId: updated.id,
          metadata: {
            targetWorkspaceId: updated.workspaceId,
            previousStatus: prev.status,
            nextStatus: updated.status,
            previousIsActive: prev.isActive,
            nextIsActive: updated.isActive,
            previousSyncEnabled: prev.syncEnabled,
            nextSyncEnabled: updated.syncEnabled,
            reason,
          },
        });

        return toRedactedAccountSummary(updated);
      })
    );
  } catch (err) {
    translateServiceError(err);
  }
}

export async function listSyncJobsAdmin(
  ctx: unknown,
  input: AdminListSyncJobsInput = {}
): Promise<AdminRedactedSyncJobSummary[]> {
  assertPlatformAdminContext(ctx);
  const dto = await validateServiceDto(adminListSyncJobsSchema, input);

  const jobs = await prisma.marketplaceSyncJob.findMany({
    where: {
      ...(dto.targetWorkspaceId ? { workspaceId: dto.targetWorkspaceId.trim() } : {}),
      ...(dto.marketplaceAccountId
        ? { marketplaceAccountId: dto.marketplaceAccountId.trim() }
        : {}),
      ...(dto.jobType ? { jobType: dto.jobType as SyncJobType } : {}),
      ...(dto.jobStatus ? { status: dto.jobStatus as SyncJobStatus } : {}),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: dto.limit ?? 50,
    skip: dto.offset ?? 0,
  });

  return jobs.map(toRedactedSyncJobSummary);
}

/**
 * Cancels an active (`QUEUED` or `RUNNING`) sync job under `FOR UPDATE` lock, bumping
 * `leaseGeneration` so any currently executing worker is fenced out from committing completion.
 */
export async function cancelSyncJobAdmin(
  ctx: unknown,
  input: AdminCancelSyncJobInput
): Promise<AdminRedactedSyncJobSummary> {
  const adminCtx = assertPlatformAdminContext(ctx);
  const dto = await validateServiceDto(adminCancelSyncJobSchema, input);

  const syncJobId = dto.syncJobId.trim();
  const reason = dto.reason.trim();

  try {
    return await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const lockedRows = await tx.$queryRaw<
          Array<{
            id: string;
            workspaceId: string;
            marketplaceAccountId: string;
            status: SyncJobStatus;
            leaseGeneration: number;
          }>
        >`
          SELECT "id", "workspaceId", "marketplaceAccountId", "status", "leaseGeneration"
          FROM "MarketplaceSyncJob"
          WHERE "id" = ${syncJobId}
          FOR UPDATE
        `;

        if (lockedRows.length !== 1) {
          throw new DomainNotFoundError("Sync job not found", "SYNC_JOB_NOT_FOUND");
        }

        const prev = lockedRows[0]!;
        if (prev.status !== "QUEUED" && prev.status !== "RUNNING") {
          throw new DomainConflictError(
            `Only QUEUED or RUNNING sync jobs can be cancelled (current status: ${prev.status})`,
            "SYNC_JOB_INVALID_ADMIN_TRANSITION"
          );
        }

        const cancelled = await tx.marketplaceSyncJob.update({
          where: {
            workspaceId_id: {
              workspaceId: prev.workspaceId,
              id: prev.id,
            },
          },
          data: {
            status: "CANCELLED",
            lockedBy: null,
            leaseExpiresAt: null,
            leaseGeneration: { increment: 1 },
            completedAt: new Date(),
            lastError: redactDiagnosticText(`Cancelled by Platform Admin: ${reason}`),
          },
        });

        await recordServiceAuditEvent(tx, {
          context: adminCtx,
          action: BATCH6_AUDIT_ACTIONS.ADMIN_SYNC_JOB_CANCELLED,
          resource: "MarketplaceSyncJob",
          resourceId: cancelled.id,
          metadata: {
            targetWorkspaceId: cancelled.workspaceId,
            marketplaceAccountId: cancelled.marketplaceAccountId,
            previousStatus: prev.status,
            priorLeaseGeneration: prev.leaseGeneration,
            leaseGeneration: cancelled.leaseGeneration,
            reason,
          },
        });

        return toRedactedSyncJobSummary(cancelled);
      })
    );
  } catch (err) {
    translateServiceError(err);
  }
}

/**
 * Requeues a `FAILED` or `CANCELLED` sync job back to `QUEUED` (`attempts = 0`), respecting
 * `MarketplaceSyncJob_active_account_job_key`.
 */
export async function requeueSyncJobAdmin(
  ctx: unknown,
  input: AdminRequeueSyncJobInput
): Promise<AdminRedactedSyncJobSummary> {
  const adminCtx = assertPlatformAdminContext(ctx);
  const dto = await validateServiceDto(adminRequeueSyncJobSchema, input);

  const syncJobId = dto.syncJobId.trim();
  const reason = dto.reason.trim();
  const scheduledAt =
    dto.scheduledAt === undefined
      ? new Date()
      : dto.scheduledAt instanceof Date
      ? dto.scheduledAt
      : new Date(dto.scheduledAt);

  try {
    return await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const lockedRows = await tx.$queryRaw<
          Array<{
            id: string;
            workspaceId: string;
            marketplaceAccountId: string;
            jobType: SyncJobType;
            status: SyncJobStatus;
          }>
        >`
          SELECT "id", "workspaceId", "marketplaceAccountId", "jobType", "status"
          FROM "MarketplaceSyncJob"
          WHERE "id" = ${syncJobId}
          FOR UPDATE
        `;

        if (lockedRows.length !== 1) {
          throw new DomainNotFoundError("Sync job not found", "SYNC_JOB_NOT_FOUND");
        }

        const prev = lockedRows[0]!;
        if (prev.status !== "FAILED" && prev.status !== "CANCELLED") {
          throw new DomainConflictError(
            `Only FAILED or CANCELLED sync jobs can be requeued (current status: ${prev.status})`,
            "SYNC_JOB_INVALID_ADMIN_TRANSITION"
          );
        }

        const requeued = await tx.marketplaceSyncJob.update({
          where: {
            workspaceId_id: {
              workspaceId: prev.workspaceId,
              id: prev.id,
            },
          },
          data: {
            status: "QUEUED",
            attempts: 0,
            lockedBy: null,
            leaseExpiresAt: null,
            leaseGeneration: { increment: 1 },
            scheduledAt,
            startedAt: null,
            completedAt: null,
            lastError: null,
          },
        });

        await recordServiceAuditEvent(tx, {
          context: adminCtx,
          action: BATCH6_AUDIT_ACTIONS.ADMIN_SYNC_JOB_REQUEUED,
          resource: "MarketplaceSyncJob",
          resourceId: requeued.id,
          metadata: {
            targetWorkspaceId: requeued.workspaceId,
            marketplaceAccountId: requeued.marketplaceAccountId,
            jobType: requeued.jobType,
            previousStatus: prev.status,
            scheduledAt: scheduledAt.toISOString(),
            reason,
          },
        });

        return toRedactedSyncJobSummary(requeued);
      })
    );
  } catch (err) {
    const p2002 = extractPrismaP2002Details(err);
    if (
      p2002 &&
      (p2002.constraintName === "MarketplaceSyncJob_active_account_job_key" ||
        p2002.modelName === "MarketplaceSyncJob")
    ) {
      throw new DomainConflictError(
        "Cannot requeue sync job because another QUEUED or RUNNING job already exists for this account and jobType",
        "SYNC_JOB_ALREADY_ACTIVE"
      );
    }
    translateServiceError(err);
  }
}

export async function listWebhookEventsAdmin(
  ctx: unknown,
  input: AdminListWebhookEventsInput = {}
): Promise<AdminRedactedWebhookEventSummary[]> {
  assertPlatformAdminContext(ctx);
  const dto = await validateServiceDto(adminListWebhookEventsSchema, input);

  const events = await prisma.webhookEvent.findMany({
    where: {
      ...(dto.targetWorkspaceId ? { workspaceId: dto.targetWorkspaceId.trim() } : {}),
      ...(dto.channel ? { channel: dto.channel as Channel } : {}),
      ...(dto.resolutionStatus
        ? { resolutionStatus: dto.resolutionStatus as WebhookResolutionStatus }
        : {}),
    },
    orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
    take: dto.limit ?? 50,
    skip: dto.offset ?? 0,
  });

  return events.map(toRedactedWebhookSummary);
}

export async function listAuditLogsAdmin(
  ctx: unknown,
  input: AdminListAuditLogsInput = {}
): Promise<AdminRedactedAuditLogSummary[]> {
  assertPlatformAdminContext(ctx);
  const dto = await validateServiceDto(adminListAuditLogsSchema, input);

  const logs = await prisma.auditLog.findMany({
    where: {
      ...(dto.targetWorkspaceId ? { workspaceId: dto.targetWorkspaceId.trim() } : {}),
      ...(dto.action ? { action: dto.action.trim() } : {}),
      ...(dto.resource ? { resource: dto.resource.trim() } : {}),
    },
    select: {
      id: true,
      workspaceId: true,
      actorId: true,
      action: true,
      resource: true,
      resourceId: true,
      idempotencyKey: true,
      metadata: true,
      createdAt: true,
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: dto.limit ?? 50,
    skip: dto.offset ?? 0,
  });

  return logs.map((log) => ({
    ...log,
    metadata: redactAdminJsonValue(log.metadata),
  }));
}
