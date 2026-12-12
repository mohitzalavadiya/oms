import type {
  AccountStatus,
  Channel,
  MarketplaceSyncJob,
  SyncJobStatus,
  SyncJobType,
} from "@prisma/client";
import {
  connectMarketplaceAccountSchema,
  disconnectMarketplaceAccountSchema,
  getMarketplaceConnectionSchema,
  MARKETPLACE_CHANNEL_CAPABILITIES,
  PHASE_3_3_AUDIT_ACTIONS,
  setMarketplaceSyncEnabledSchema,
  type ConnectOrReconnectMarketplaceAccountInput,
  type DisconnectMarketplaceAccountInput,
  type GetWorkspaceMarketplaceConnectionInput,
  type MarketplaceChannelCapability,
  type SetMarketplaceAccountSyncEnabledInput,
} from "@oms/shared";
import { prisma } from "../client";
import { withSerializableRetry } from "../transactions/retry";
import { ContextAuthorizationError } from "../transactions/tenant-context";
import {
  DomainConflictError,
  DomainNotFoundError,
  DomainValidationError,
  ProviderUnavailableError,
  recordServiceAuditEvent,
  requireServiceTenantContext,
  translateServiceError,
  validateServiceDto,
} from "./errors";

export interface RedactedCredentialMetadata {
  readonly id: string;
  readonly version: number;
  readonly keyVersion: string;
  readonly isActive: boolean;
  readonly expiresAt: Date | null;
  readonly rotatedAt: Date | null;
  readonly revokedAt: Date | null;
  readonly createdAt: Date;
}

export interface RedactedSyncJobSummary {
  readonly id: string;
  readonly jobType: SyncJobType;
  readonly status: SyncJobStatus;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly scheduledAt: Date;
  readonly completedAt: Date | null;
  readonly lastError: string | null;
  readonly createdAt: Date;
}

export interface RedactedMarketplaceConnectionAccount {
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
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly credentials: readonly RedactedCredentialMetadata[];
  readonly syncJobs: readonly RedactedSyncJobSummary[];
}

export interface ListWorkspaceMarketplaceConnectionsResult {
  readonly workspaceId: string;
  readonly channelCapabilities: readonly MarketplaceChannelCapability[];
  readonly accounts: readonly RedactedMarketplaceConnectionAccount[];
}

export interface GetWorkspaceMarketplaceConnectionResult {
  readonly workspaceId: string;
  readonly channelCapabilities: readonly MarketplaceChannelCapability[];
  readonly account: RedactedMarketplaceConnectionAccount;
}

export interface DisconnectMarketplaceAccountResult {
  readonly alreadyDisconnected: boolean;
  readonly revokedCredentialCount: number;
  readonly cancelledJobCount: number;
  readonly account: Omit<
    RedactedMarketplaceConnectionAccount,
    "credentials" | "syncJobs"
  >;
}

export interface SetMarketplaceAccountSyncEnabledResult {
  readonly changed: boolean;
  readonly account: Omit<
    RedactedMarketplaceConnectionAccount,
    "credentials" | "syncJobs"
  >;
}

const REDACTED_CREDENTIAL_META_SELECT = {
  id: true,
  version: true,
  keyVersion: true,
  isActive: true,
  expiresAt: true,
  rotatedAt: true,
  revokedAt: true,
  createdAt: true,
} as const;

const REDACTED_SYNC_JOB_SELECT = {
  id: true,
  jobType: true,
  status: true,
  attempts: true,
  maxAttempts: true,
  scheduledAt: true,
  completedAt: true,
  lastError: true,
  createdAt: true,
} as const;

const REDACTED_ACCOUNT_BASE_SELECT = {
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
  createdAt: true,
  updatedAt: true,
} as const;

function getChannelCapabilitiesList(): readonly MarketplaceChannelCapability[] {
  return Object.values(MARKETPLACE_CHANNEL_CAPABILITIES);
}

/**
 * Lists all marketplace accounts in the verified tenant workspace with
 * redacted credential metadata and recent sync job summaries (never `encryptedPayload`).
 */
export async function listWorkspaceMarketplaceConnections(
  ctx: unknown
): Promise<ListWorkspaceMarketplaceConnectionsResult> {
  const tenantCtx = requireServiceTenantContext(ctx);

  try {
    const accounts = await prisma.marketplaceAccount.findMany({
      where: { workspaceId: tenantCtx.workspaceId },
      orderBy: [{ channel: "asc" }, { createdAt: "asc" }],
      select: {
        ...REDACTED_ACCOUNT_BASE_SELECT,
        credentials: {
          orderBy: { version: "desc" },
          select: REDACTED_CREDENTIAL_META_SELECT,
        },
        syncJobs: {
          orderBy: { createdAt: "desc" },
          take: 5,
          select: REDACTED_SYNC_JOB_SELECT,
        },
      },
    });

    return {
      workspaceId: tenantCtx.workspaceId,
      channelCapabilities: getChannelCapabilitiesList(),
      accounts,
    };
  } catch (err) {
    translateServiceError(err);
  }
}

/**
 * Retrieves a single workspace-scoped marketplace account with redacted
 * credential version history and recent sync job summaries.
 */
export async function getWorkspaceMarketplaceConnection(
  ctx: unknown,
  input: GetWorkspaceMarketplaceConnectionInput
): Promise<GetWorkspaceMarketplaceConnectionResult> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(getMarketplaceConnectionSchema, input);
  const marketplaceAccountId = dto.marketplaceAccountId.trim();

  try {
    const account = await prisma.marketplaceAccount.findFirst({
      where: {
        id: marketplaceAccountId,
        workspaceId: tenantCtx.workspaceId,
      },
      select: {
        ...REDACTED_ACCOUNT_BASE_SELECT,
        credentials: {
          orderBy: { version: "desc" },
          select: REDACTED_CREDENTIAL_META_SELECT,
        },
        syncJobs: {
          orderBy: { createdAt: "desc" },
          take: 20,
          select: REDACTED_SYNC_JOB_SELECT,
        },
      },
    });

    if (!account) {
      throw new DomainNotFoundError(
        "Marketplace account not found in workspace",
        "MARKETPLACE_ACCOUNT_NOT_FOUND"
      );
    }

    return {
      workspaceId: tenantCtx.workspaceId,
      channelCapabilities: getChannelCapabilitiesList(),
      account,
    };
  } catch (err) {
    translateServiceError(err);
  }
}

/**
 * Provider-neutral fail-closed gate for marketplace connection establishment (`D11`).
 *
 * Amazon India, Flipkart, and Meesho connection flows are disabled pending verified
 * official authentication/onboarding contracts. Never creates fake accounts or credentials.
 */
export async function connectOrReconnectMarketplaceAccount(
  ctx: unknown,
  input: ConnectOrReconnectMarketplaceAccountInput
): Promise<never> {
  requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(connectMarketplaceAccountSchema, input);
  const capability = dto.channel
    ? MARKETPLACE_CHANNEL_CAPABILITIES[dto.channel]
    : undefined;

  if (!dto.channel || dto.channel === "MEESHO" || !capability) {
    throw new DomainValidationError(
      "Meesho marketplace integration is unavailable pending Supplier API verification",
      "UNSUPPORTED_MARKETPLACE_CHANNEL"
    );
  }

  throw new ProviderUnavailableError(
    `${capability.displayName} connection flow is disabled pending official authentication contract verification`,
    "MARKETPLACE_CONNECTION_UNVERIFIED"
  );
}

/**
 * Safely disconnects an existing workspace-scoped marketplace account:
 * locks User (FOR SHARE) -> MarketplaceAccount (FOR UPDATE), revokes active
 * credentials, clears OAuth refresh lock & bumps tokenRefreshGeneration,
 * cancels QUEUED sync jobs (bumping leaseGeneration), and records audit.
 */
export async function disconnectMarketplaceAccount(
  ctx: unknown,
  input: DisconnectMarketplaceAccountInput
): Promise<DisconnectMarketplaceAccountResult> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(disconnectMarketplaceAccountSchema, input);
  const marketplaceAccountId = dto.marketplaceAccountId.trim();
  const reason = dto.reason?.trim() || "Disconnected by business owner";

  try {
    return await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const ownerRows = await tx.$queryRaw<Array<{ role: string; status: string }>>`
          SELECT u."role"::text AS "role", u."status"::text AS "status"
          FROM "Workspace" w
          INNER JOIN "User" u ON u."id" = w."ownerId"
          WHERE w."id" = ${tenantCtx.workspaceId}
          FOR SHARE OF u
        `;
        if (ownerRows.length !== 1) {
          throw new DomainNotFoundError("Workspace owner not found", "WORKSPACE_NOT_FOUND");
        }
        if (ownerRows[0]!.role !== "BUSINESS_OWNER" || ownerRows[0]!.status !== "ACTIVE") {
          throw new ContextAuthorizationError(
            "ACCOUNT_SUSPENDED",
            "Workspace business owner is suspended or inactive",
            403
          );
        }

        const lockedAccts = await tx.$queryRaw<
          Array<{
            id: string;
            workspaceId: string;
            status: string;
            syncEnabled: boolean;
            tokenRefreshLockOwner: string | null;
          }>
        >`
          SELECT "id",
                 "workspaceId",
                 "status"::text AS "status",
                 "syncEnabled",
                 "tokenRefreshLockOwner"
          FROM "MarketplaceAccount"
          WHERE "id" = ${marketplaceAccountId}
            AND "workspaceId" = ${tenantCtx.workspaceId}
          FOR UPDATE
        `;
        if (lockedAccts.length !== 1) {
          throw new DomainNotFoundError(
            "Marketplace account not found in workspace",
            "MARKETPLACE_ACCOUNT_NOT_FOUND"
          );
        }

        const current = lockedAccts[0]!;
        const [activeCredCount, queuedJobCount] = await Promise.all([
          tx.marketplaceCredential.count({
            where: {
              workspaceId: tenantCtx.workspaceId,
              marketplaceAccountId,
              isActive: true,
            },
          }),
          tx.marketplaceSyncJob.count({
            where: {
              workspaceId: tenantCtx.workspaceId,
              marketplaceAccountId,
              status: "QUEUED",
            },
          }),
        ]);

        if (
          current.status === "DISCONNECTED" &&
          current.syncEnabled === false &&
          current.tokenRefreshLockOwner === null &&
          activeCredCount === 0 &&
          queuedJobCount === 0
        ) {
          const unchanged = await tx.marketplaceAccount.findFirstOrThrow({
            where: { id: marketplaceAccountId, workspaceId: tenantCtx.workspaceId },
            select: REDACTED_ACCOUNT_BASE_SELECT,
          });
          return {
            alreadyDisconnected: true,
            revokedCredentialCount: 0,
            cancelledJobCount: 0,
            account: unchanged,
          };
        }

        const now = new Date();
        await tx.$executeRaw`
          UPDATE "MarketplaceAccount"
          SET "status" = 'DISCONNECTED'::"AccountStatus",
              "syncEnabled" = false,
              "tokenRefreshLockOwner" = NULL,
              "tokenRefreshExpiresAt" = NULL,
              "tokenRefreshGeneration" = "tokenRefreshGeneration" + 1,
              "updatedAt" = NOW()
          WHERE "id" = ${marketplaceAccountId}
            AND "workspaceId" = ${tenantCtx.workspaceId}
        `;

        const revokedCreds = await tx.marketplaceCredential.updateMany({
          where: {
            workspaceId: tenantCtx.workspaceId,
            marketplaceAccountId,
            isActive: true,
          },
          data: {
            isActive: false,
            revokedAt: now,
          },
        });

        const cancelledJobs = await tx.$queryRaw<Array<Pick<MarketplaceSyncJob, "id">>>`
          UPDATE "MarketplaceSyncJob"
          SET "status" = 'CANCELLED'::"SyncJobStatus",
              "lockedBy" = NULL,
              "leaseExpiresAt" = NULL,
              "leaseGeneration" = "leaseGeneration" + 1,
              "completedAt" = NOW(),
              "updatedAt" = NOW()
          WHERE "workspaceId" = ${tenantCtx.workspaceId}
            AND "marketplaceAccountId" = ${marketplaceAccountId}
            AND "status" = 'QUEUED'
          RETURNING "id"
        `;

        const updatedAccount = await tx.marketplaceAccount.findFirstOrThrow({
          where: { id: marketplaceAccountId, workspaceId: tenantCtx.workspaceId },
          select: REDACTED_ACCOUNT_BASE_SELECT,
        });

        await recordServiceAuditEvent(tx, {
          context: tenantCtx,
          action: PHASE_3_3_AUDIT_ACTIONS.MARKETPLACE_ACCOUNT_DISCONNECTED,
          resource: "MarketplaceAccount",
          resourceId: updatedAccount.id,
          metadata: {
            channel: updatedAccount.channel,
            previousStatus: current.status,
            revokedCredentialCount: revokedCreds.count,
            cancelledJobCount: cancelledJobs.length,
            reason,
          },
        });

        return {
          alreadyDisconnected: false,
          revokedCredentialCount: revokedCreds.count,
          cancelledJobCount: cancelledJobs.length,
          account: updatedAccount,
        };
      })
    );
  } catch (err) {
    translateServiceError(err);
  }
}

/**
 * Toggles `syncEnabled` on an active `CONNECTED` marketplace account in the
 * verified workspace. Rejects suspended, inactive, disconnected, or error accounts.
 */
export async function setMarketplaceAccountSyncEnabled(
  ctx: unknown,
  input: SetMarketplaceAccountSyncEnabledInput
): Promise<SetMarketplaceAccountSyncEnabledResult> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(setMarketplaceSyncEnabledSchema, input);
  const marketplaceAccountId = dto.marketplaceAccountId.trim();
  const reason = dto.reason?.trim() || "Updated by business owner";

  try {
    return await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const ownerRows = await tx.$queryRaw<Array<{ role: string; status: string }>>`
          SELECT u."role"::text AS "role", u."status"::text AS "status"
          FROM "Workspace" w
          INNER JOIN "User" u ON u."id" = w."ownerId"
          WHERE w."id" = ${tenantCtx.workspaceId}
          FOR SHARE OF u
        `;
        if (ownerRows.length !== 1) {
          throw new DomainNotFoundError("Workspace owner not found", "WORKSPACE_NOT_FOUND");
        }
        if (ownerRows[0]!.role !== "BUSINESS_OWNER" || ownerRows[0]!.status !== "ACTIVE") {
          throw new ContextAuthorizationError(
            "ACCOUNT_SUSPENDED",
            "Workspace business owner is suspended or inactive",
            403
          );
        }

        const lockedAccts = await tx.$queryRaw<
          Array<{
            id: string;
            status: string;
            isActive: boolean;
            syncEnabled: boolean;
          }>
        >`
          SELECT "id",
                 "status"::text AS "status",
                 "isActive",
                 "syncEnabled"
          FROM "MarketplaceAccount"
          WHERE "id" = ${marketplaceAccountId}
            AND "workspaceId" = ${tenantCtx.workspaceId}
          FOR UPDATE
        `;
        if (lockedAccts.length !== 1) {
          throw new DomainNotFoundError(
            "Marketplace account not found in workspace",
            "MARKETPLACE_ACCOUNT_NOT_FOUND"
          );
        }

        const current = lockedAccts[0]!;
        if (!current.isActive || current.status !== "CONNECTED") {
          throw new DomainConflictError(
            "Sync can only be toggled on an active CONNECTED marketplace account",
            "MARKETPLACE_ACCOUNT_NOT_CONNECTED"
          );
        }

        if (current.syncEnabled === dto.syncEnabled) {
          const unchanged = await tx.marketplaceAccount.findFirstOrThrow({
            where: { id: marketplaceAccountId, workspaceId: tenantCtx.workspaceId },
            select: REDACTED_ACCOUNT_BASE_SELECT,
          });
          return {
            changed: false,
            account: unchanged,
          };
        }

        const updatedAccount = await tx.marketplaceAccount.update({
          where: {
            workspaceId_id: {
              workspaceId: tenantCtx.workspaceId,
              id: marketplaceAccountId,
            },
          },
          data: {
            syncEnabled: dto.syncEnabled,
          },
          select: REDACTED_ACCOUNT_BASE_SELECT,
        });

        await recordServiceAuditEvent(tx, {
          context: tenantCtx,
          action: PHASE_3_3_AUDIT_ACTIONS.MARKETPLACE_SYNC_TOGGLED,
          resource: "MarketplaceAccount",
          resourceId: updatedAccount.id,
          metadata: {
            channel: updatedAccount.channel,
            previousSyncEnabled: current.syncEnabled,
            nextSyncEnabled: updatedAccount.syncEnabled,
            reason,
          },
        });

        return {
          changed: true,
          account: updatedAccount,
        };
      })
    );
  } catch (err) {
    translateServiceError(err);
  }
}
