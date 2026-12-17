import {
  Prisma,
  type MarketplaceCredential,
  type MarketplaceSyncJob,
  type Channel,
  type SyncJobType,
} from "@prisma/client";
import { BATCH6_AUDIT_ACTIONS, PHASE_3_3_AUDIT_ACTIONS } from "@oms/shared";
import { prisma } from "../client";
import {
  createCredentialVault,
  createEnvCredentialCipherProvider,
  type LocalCredentialCipherProvider,
} from "../security/credential-vault";
import { loadCredentialKeyRingFromEnv } from "../security/key-ring";
import { withSerializableRetry } from "../transactions/retry";
import {
  assertWorkerExecutionContext,
  ContextAuthorizationError,
  resolveSystemAccountContextInternal,
  type TenantContext,
} from "../transactions/tenant-context";
import {
  DomainConflictError,
  DomainNotFoundError,
  DomainValidationError,
  recordServiceAuditEvent,
  requireNonEmptyId,
  requireServiceTenantContext,
  translateServiceError,
} from "./errors";

function redactWorkerErrorMessage(message: unknown): string | null {
  if (typeof message !== "string") {
    return null;
  }
  const trimmed = message.trim();
  if (trimmed.length === 0) {
    return null;
  }
  return trimmed
    .replace(/postgres(?:ql)?:\/\/[^\s"'`]+/gi, "postgresql://[REDACTED]")
    .replace(/(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 [REDACTED]")
    .replace(
      /(token|secret|password|authorization|encryptedpayload|hmac|apikey|api_key)\s*[:=]\s*[^\s,;]+/gi,
      "$1=[REDACTED]"
    )
    .slice(0, 500);
}

const DEFAULT_WORKER_LEASE_DURATION_MS = 60_000;
const DEFAULT_WORKER_OAUTH_LOCK_DURATION_MS = 60_000;
const MIN_LOCK_DURATION_MS = 1_000;
const MAX_LOCK_DURATION_MS = 300_000;

const REDACTED_CREDENTIAL_SELECT = {
  id: true,
  workspaceId: true,
  marketplaceAccountId: true,
  version: true,
  isActive: true,
  keyVersion: true,
  expiresAt: true,
  rotatedAt: true,
  revokedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

export type WorkerRedactedCredentialRecord = Omit<MarketplaceCredential, "encryptedPayload"> & {
  readonly payloadRedacted: true;
};

export interface ClaimedGlobalSyncJob {
  readonly job: MarketplaceSyncJob;
  readonly tenantContext: TenantContext;
}

export interface ClaimGlobalPendingSyncJobsInput {
  readonly workerId: string;
  readonly supportedJobTypes: readonly SyncJobType[];
  readonly supportedChannels: readonly Channel[];
  readonly limit?: number;
  readonly leaseDurationMs?: number;
}

export interface AssertTokenRefreshJobExecutableInput {
  readonly syncJobId: string;
  readonly workerId: string;
  readonly leaseGeneration: number;
}

export interface HeartbeatTokenRefreshJobAndLockInput {
  readonly syncJobId: string;
  readonly workerId: string;
  readonly leaseGeneration: number;
  readonly lockOwner: string;
  readonly tokenRefreshGeneration: number;
  readonly leaseDurationMs?: number;
  readonly oauthLockDurationMs?: number;
}

export interface HeartbeatTokenRefreshJobAndLockResult {
  readonly job: MarketplaceSyncJob;
  readonly tokenRefreshExpiresAt: Date;
}

export interface CompleteTokenRefreshJobAndCredentialInput {
  readonly syncJobId: string;
  readonly workerId: string;
  readonly leaseGeneration: number;
  readonly lockOwner: string;
  readonly tokenRefreshGeneration: number;
  readonly payload: Record<string, unknown>;
  readonly expiresAt?: Date | string | null;
}

export interface CompleteTokenRefreshJobAndCredentialResult {
  readonly job: MarketplaceSyncJob;
  readonly marketplaceAccountId: string;
  readonly workspaceId: string;
  readonly deactivatedCredentialCount: number;
  readonly credential: WorkerRedactedCredentialRecord;
}

export interface ReleaseUnsupportedJobClaimInput {
  readonly syncJobId: string;
  readonly workspaceId: string;
  readonly workerId: string;
  readonly leaseGeneration: number;
}

export interface ReapGlobalExhaustedSyncJobsInput {
  readonly supportedJobTypes: readonly SyncJobType[];
  readonly supportedChannels: readonly Channel[];
  readonly limit?: number;
  readonly reason?: string;
}

export interface WorkerSyncServiceDependencies {
  readonly getCipherProvider?: () => LocalCredentialCipherProvider;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function requirePositiveSafeInt(value: unknown, fieldName: string, min = 0): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min) {
    throw new DomainValidationError(`${fieldName} must be an integer >= ${min}`);
  }
  return value;
}

function requireBoundedDurationMs(
  value: number | undefined,
  fallback: number,
  fieldName: string
): number {
  if (value === undefined) {
    return fallback;
  }
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < MIN_LOCK_DURATION_MS ||
    value > MAX_LOCK_DURATION_MS
  ) {
    throw new DomainValidationError(
      `${fieldName} must be an integer between ${MIN_LOCK_DURATION_MS} and ${MAX_LOCK_DURATION_MS}`
    );
  }
  return value;
}

function parseOptionalNullableDate(
  value: Date | string | null | undefined,
  fieldName: string
): Date | null {
  if (value === undefined || value === null) {
    return null;
  }
  const parsed = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (!Number.isFinite(parsed.getTime())) {
    throw new DomainValidationError(`${fieldName} must be null or a valid Date/ISO string`);
  }
  return parsed;
}

function assertTokenRefreshEligibilityFromRows(input: {
  ownerRole: string;
  ownerStatus: string;
  accountIsActive: boolean;
  accountStatus: string;
}) {
  if (input.ownerRole !== "BUSINESS_OWNER" || input.ownerStatus !== "ACTIVE") {
    throw new ContextAuthorizationError(
      "ACCOUNT_SUSPENDED",
      "Workspace business owner is suspended or inactive; token refresh is blocked",
      403
    );
  }
  if (
    input.accountIsActive !== true ||
    input.accountStatus === "DISCONNECTED" ||
    input.accountStatus === "SUSPENDED"
  ) {
    throw new ContextAuthorizationError(
      "SYSTEM_ACCOUNT_INELIGIBLE",
      "Marketplace account is inactive, disconnected, or suspended for token refresh",
      403
    );
  }
}

interface LockedTokenRefreshState {
  readonly accountId: string;
  readonly accountWorkspaceId: string;
  readonly accountIsActive: boolean;
  readonly accountStatus: string;
  readonly tokenRefreshLockOwner: string | null;
  readonly tokenRefreshGeneration: number;
  readonly tokenRefreshExpiresAt: Date | null;
  readonly ownerRole: string;
  readonly ownerStatus: string;
  readonly job: MarketplaceSyncJob;
}

async function lockTokenRefreshHierarchyInTx(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  syncJobId: string
): Promise<LockedTokenRefreshState> {
  const preflightJob = await tx.marketplaceSyncJob.findFirst({
    where: { id: syncJobId, workspaceId },
    select: { id: true, marketplaceAccountId: true },
  });
  if (!preflightJob) {
    throw new DomainNotFoundError("Sync job not found in workspace", "SYNC_JOB_NOT_FOUND");
  }

  // Acquire MarketplaceAccount and MarketplaceSyncJob FOR UPDATE before reading User status/role
  // so READ COMMITTED sees any concurrent Business Owner suspension that serialized on MarketplaceAccount.
  const acctRows = await tx.$queryRaw<
    Array<{
      id: string;
      workspaceId: string;
      isActive: boolean;
      status: string;
      tokenRefreshLockOwner: string | null;
      tokenRefreshGeneration: number;
      tokenRefreshExpiresAt: Date | null;
    }>
  >`
    SELECT "id",
           "workspaceId",
           "isActive",
           "status"::text AS "status",
           "tokenRefreshLockOwner",
           "tokenRefreshGeneration",
           "tokenRefreshExpiresAt"
    FROM "MarketplaceAccount"
    WHERE "id" = ${preflightJob.marketplaceAccountId}
      AND "workspaceId" = ${workspaceId}
    FOR UPDATE
  `;
  if (acctRows.length !== 1) {
    throw new DomainNotFoundError(
      "Marketplace account not found in workspace",
      "MARKETPLACE_ACCOUNT_NOT_FOUND"
    );
  }

  const jobRows = await tx.$queryRaw<MarketplaceSyncJob[]>`
    SELECT *
    FROM "MarketplaceSyncJob"
    WHERE "id" = ${syncJobId}
      AND "workspaceId" = ${workspaceId}
    FOR UPDATE
  `;
  if (jobRows.length !== 1) {
    throw new DomainNotFoundError("Sync job not found in workspace", "SYNC_JOB_NOT_FOUND");
  }

  const ownerRows = await tx.$queryRaw<Array<{ role: string; status: string }>>`
    SELECT u."role"::text AS "role", u."status"::text AS "status"
    FROM "Workspace" w
    INNER JOIN "User" u ON u."id" = w."ownerId"
    WHERE w."id" = ${workspaceId}
  `;
  if (ownerRows.length !== 1) {
    throw new DomainNotFoundError("Workspace owner not found", "WORKSPACE_NOT_FOUND");
  }

  const owner = ownerRows[0]!;
  const acct = acctRows[0]!;
  const job = jobRows[0]!;

  return {
    accountId: acct.id,
    accountWorkspaceId: acct.workspaceId,
    accountIsActive: acct.isActive,
    accountStatus: acct.status,
    tokenRefreshLockOwner: acct.tokenRefreshLockOwner,
    tokenRefreshGeneration: acct.tokenRefreshGeneration,
    tokenRefreshExpiresAt: acct.tokenRefreshExpiresAt,
    ownerRole: owner.role,
    ownerStatus: owner.status,
    job,
  };
}

function assertJobLeaseActive(
  job: MarketplaceSyncJob,
  workerId: string,
  leaseGeneration: number,
  nowMs: number
) {
  if (job.jobType !== "TOKEN_REFRESH") {
    throw new DomainConflictError(
      "Job is not a TOKEN_REFRESH job",
      "SYNC_JOB_TYPE_MISMATCH"
    );
  }
  if (
    job.status !== "RUNNING" ||
    job.lockedBy !== workerId ||
    job.leaseGeneration !== leaseGeneration ||
    !job.leaseExpiresAt ||
    job.leaseExpiresAt.getTime() <= nowMs
  ) {
    throw new DomainConflictError(
      "Sync job lease ownership or generation was lost",
      "SYNC_JOB_LEASE_LOST"
    );
  }
}

function assertOAuthLockActive(
  state: LockedTokenRefreshState,
  lockOwner: string,
  tokenRefreshGeneration: number,
  nowMs: number
) {
  if (
    state.tokenRefreshLockOwner !== lockOwner ||
    state.tokenRefreshGeneration !== tokenRefreshGeneration ||
    !state.tokenRefreshExpiresAt ||
    state.tokenRefreshExpiresAt.getTime() <= nowMs
  ) {
    throw new DomainConflictError(
      "OAuth token refresh lock ownership or generation was lost",
      "OAUTH_REFRESH_LOCK_LOST"
    );
  }
}

export function createWorkerSyncServiceInternal(deps: WorkerSyncServiceDependencies = {}) {
  function resolveVault() {
    const provider = deps.getCipherProvider
      ? deps.getCipherProvider()
      : createEnvCredentialCipherProvider(process.env);
    return createCredentialVault(provider);
  }

  async function claimGlobalPendingSyncJobsForWorker(
    workerCtx: unknown,
    input: ClaimGlobalPendingSyncJobsInput
  ): Promise<ClaimedGlobalSyncJob[]> {
    const verifiedWorker = assertWorkerExecutionContext(workerCtx);
    const workerId = requireNonEmptyId(input?.workerId, "workerId");
    if (workerId !== verifiedWorker.workerId) {
      throw new ContextAuthorizationError(
        "WORKER_ID_MISMATCH",
        "SECURITY_VIOLATION: Claim workerId does not match verified WorkerExecutionContext",
        403
      );
    }

    const supportedJobTypes = Array.isArray(input?.supportedJobTypes)
      ? [...new Set(input.supportedJobTypes)]
      : [];
    const supportedChannels = Array.isArray(input?.supportedChannels)
      ? [...new Set(input.supportedChannels)]
      : [];

    // Safe empty-set short-circuit before touching SQL (never emit invalid `IN ()`)
    if (supportedJobTypes.length === 0 || supportedChannels.length === 0) {
      return [];
    }

    const rawLimit = input?.limit ?? 10;
    if (typeof rawLimit !== "number" || !Number.isSafeInteger(rawLimit) || rawLimit < 1 || rawLimit > 25) {
      throw new DomainValidationError("limit must be an integer between 1 and 25");
    }
    const leaseDurationMs = requireBoundedDurationMs(
      input?.leaseDurationMs,
      DEFAULT_WORKER_LEASE_DURATION_MS,
      "leaseDurationMs"
    );

    try {
      return await withSerializableRetry(() =>
        prisma.$transaction(async (tx) => {
          const claimedRows = await tx.$queryRaw<MarketplaceSyncJob[]>`
            WITH candidate AS (
              SELECT j."id"
              FROM "MarketplaceSyncJob" j
              INNER JOIN "MarketplaceAccount" a
                ON a."workspaceId" = j."workspaceId"
               AND a."id" = j."marketplaceAccountId"
              INNER JOIN "Workspace" w
                ON w."id" = a."workspaceId"
              INNER JOIN "User" u
                ON u."id" = w."ownerId"
              WHERE j."jobType"::text IN (${Prisma.join(supportedJobTypes)})
                AND a."channel"::text IN (${Prisma.join(supportedChannels)})
                AND u."role" = 'BUSINESS_OWNER'
                AND u."status" = 'ACTIVE'
                AND a."isActive" = true
                AND (
                  (j."jobType" = 'TOKEN_REFRESH' AND a."status" IN ('CONNECTED', 'ERROR'))
                  OR (
                    j."jobType" <> 'TOKEN_REFRESH'
                    AND a."status" = 'CONNECTED'
                    AND a."syncEnabled" = true
                  )
                )
                AND j."attempts" < j."maxAttempts"
                AND (
                  (j."status" = 'QUEUED' AND j."scheduledAt" <= NOW())
                  OR (
                    j."status" = 'RUNNING'
                    AND j."leaseExpiresAt" IS NOT NULL
                    AND j."leaseExpiresAt" <= NOW()
                  )
                )
              ORDER BY j."scheduledAt" ASC, j."createdAt" ASC, j."id" ASC
              LIMIT ${rawLimit}
              FOR UPDATE OF j SKIP LOCKED
            )
            UPDATE "MarketplaceSyncJob" target
            SET "status" = 'RUNNING',
                "lockedBy" = ${workerId},
                "leaseGeneration" = target."leaseGeneration" + 1,
                "leaseExpiresAt" = NOW() + (${leaseDurationMs} * interval '1 millisecond'),
                "attempts" = target."attempts" + 1,
                "startedAt" = COALESCE(target."startedAt", NOW()),
                "updatedAt" = NOW()
            FROM candidate
            WHERE target."id" = candidate."id"
            RETURNING target.*
          `;

          const results: ClaimedGlobalSyncJob[] = [];
          for (const job of claimedRows) {
            const resolved = await resolveSystemAccountContextInternal({
              marketplaceAccountId: job.marketplaceAccountId,
              tx,
            });
            await recordServiceAuditEvent(tx, {
              context: resolved.tenantContext,
              action: BATCH6_AUDIT_ACTIONS.SYNC_JOB_CLAIMED,
              resource: "MarketplaceSyncJob",
              resourceId: job.id,
              metadata: {
                marketplaceAccountId: job.marketplaceAccountId,
                jobType: job.jobType,
                workerId,
                leaseGeneration: job.leaseGeneration,
                attempts: job.attempts,
                maxAttempts: job.maxAttempts,
              },
            });
            results.push({
              job,
              tenantContext: resolved.tenantContext,
            });
          }

          return results;
        })
      );
    } catch (err) {
      translateServiceError(err);
    }
  }

  async function assertTokenRefreshJobExecutableInternal(
    ctx: unknown,
    input: AssertTokenRefreshJobExecutableInput
  ): Promise<MarketplaceSyncJob> {
    const tenantCtx = requireServiceTenantContext(ctx);
    const syncJobId = requireNonEmptyId(input?.syncJobId, "syncJobId");
    const workerId = requireNonEmptyId(input?.workerId, "workerId");
    const leaseGeneration = requirePositiveSafeInt(input?.leaseGeneration, "leaseGeneration", 1);

    try {
      return await withSerializableRetry(() =>
        prisma.$transaction(async (tx) => {
          const state = await lockTokenRefreshHierarchyInTx(tx, tenantCtx.workspaceId, syncJobId);
          assertTokenRefreshEligibilityFromRows(state);
          assertJobLeaseActive(state.job, workerId, leaseGeneration, Date.now());
          return state.job;
        })
      );
    } catch (err) {
      translateServiceError(err);
    }
  }

  async function heartbeatTokenRefreshJobAndLockInternal(
    ctx: unknown,
    input: HeartbeatTokenRefreshJobAndLockInput
  ): Promise<HeartbeatTokenRefreshJobAndLockResult> {
    const tenantCtx = requireServiceTenantContext(ctx);
    const syncJobId = requireNonEmptyId(input?.syncJobId, "syncJobId");
    const workerId = requireNonEmptyId(input?.workerId, "workerId");
    const leaseGeneration = requirePositiveSafeInt(input?.leaseGeneration, "leaseGeneration", 1);
    const lockOwner = requireNonEmptyId(input?.lockOwner, "lockOwner");
    const tokenRefreshGeneration = requirePositiveSafeInt(
      input?.tokenRefreshGeneration,
      "tokenRefreshGeneration",
      1
    );
    const leaseDurationMs = requireBoundedDurationMs(
      input?.leaseDurationMs,
      DEFAULT_WORKER_LEASE_DURATION_MS,
      "leaseDurationMs"
    );
    const oauthLockDurationMs = requireBoundedDurationMs(
      input?.oauthLockDurationMs,
      DEFAULT_WORKER_OAUTH_LOCK_DURATION_MS,
      "oauthLockDurationMs"
    );

    try {
      return await withSerializableRetry(() =>
        prisma.$transaction(async (tx) => {
          const state = await lockTokenRefreshHierarchyInTx(tx, tenantCtx.workspaceId, syncJobId);
          const nowMs = Date.now();
          assertTokenRefreshEligibilityFromRows(state);
          assertJobLeaseActive(state.job, workerId, leaseGeneration, nowMs);
          assertOAuthLockActive(state, lockOwner, tokenRefreshGeneration, nowMs);

          const refreshedAcctRows = await tx.$queryRaw<Array<{ tokenRefreshExpiresAt: Date }>>`
            UPDATE "MarketplaceAccount"
            SET "tokenRefreshExpiresAt" = NOW() + (${oauthLockDurationMs} * interval '1 millisecond'),
                "updatedAt" = NOW()
            WHERE "id" = ${state.accountId}
              AND "workspaceId" = ${tenantCtx.workspaceId}
              AND "tokenRefreshLockOwner" = ${lockOwner}
              AND "tokenRefreshGeneration" = ${tokenRefreshGeneration}
              AND "tokenRefreshExpiresAt" IS NOT NULL
              AND "tokenRefreshExpiresAt" > NOW()
            RETURNING "tokenRefreshExpiresAt"
          `;
          if (refreshedAcctRows.length !== 1) {
            throw new DomainConflictError(
              "OAuth token refresh lock ownership or generation was lost",
              "OAUTH_REFRESH_LOCK_LOST"
            );
          }

          const refreshedJobRows = await tx.$queryRaw<MarketplaceSyncJob[]>`
            UPDATE "MarketplaceSyncJob"
            SET "leaseExpiresAt" = NOW() + (${leaseDurationMs} * interval '1 millisecond'),
                "updatedAt" = NOW()
            WHERE "id" = ${syncJobId}
              AND "workspaceId" = ${tenantCtx.workspaceId}
              AND "lockedBy" = ${workerId}
              AND "leaseGeneration" = ${leaseGeneration}
              AND "status" = 'RUNNING'
              AND "leaseExpiresAt" IS NOT NULL
              AND "leaseExpiresAt" > NOW()
            RETURNING *
          `;
          if (refreshedJobRows.length !== 1) {
            throw new DomainConflictError(
              "Sync job lease ownership or generation was lost",
              "SYNC_JOB_LEASE_LOST"
            );
          }

          return {
            job: refreshedJobRows[0]!,
            tokenRefreshExpiresAt: refreshedAcctRows[0]!.tokenRefreshExpiresAt,
          };
        })
      );
    } catch (err) {
      translateServiceError(err);
    }
  }

  async function completeTokenRefreshJobAndCredentialInternal(
    ctx: unknown,
    input: CompleteTokenRefreshJobAndCredentialInput
  ): Promise<CompleteTokenRefreshJobAndCredentialResult> {
    const tenantCtx = requireServiceTenantContext(ctx);
    const syncJobId = requireNonEmptyId(input?.syncJobId, "syncJobId");
    const workerId = requireNonEmptyId(input?.workerId, "workerId");
    const leaseGeneration = requirePositiveSafeInt(input?.leaseGeneration, "leaseGeneration", 1);
    const lockOwner = requireNonEmptyId(input?.lockOwner, "lockOwner");
    const tokenRefreshGeneration = requirePositiveSafeInt(
      input?.tokenRefreshGeneration,
      "tokenRefreshGeneration",
      1
    );
    if (!isPlainRecord(input?.payload) || Object.keys(input.payload).length === 0) {
      throw new DomainValidationError("payload must be a non-empty plain JSON object");
    }
    const expiresAt = parseOptionalNullableDate(input?.expiresAt, "expiresAt");
    const vault = resolveVault();

    try {
      return await withSerializableRetry(() =>
        prisma.$transaction(async (tx) => {
          const state = await lockTokenRefreshHierarchyInTx(tx, tenantCtx.workspaceId, syncJobId);
          const nowMs = Date.now();
          assertTokenRefreshEligibilityFromRows(state);
          assertJobLeaseActive(state.job, workerId, leaseGeneration, nowMs);
          assertOAuthLockActive(state, lockOwner, tokenRefreshGeneration, nowMs);

          const latestAgg = await tx.marketplaceCredential.aggregate({
            where: {
              workspaceId: tenantCtx.workspaceId,
              marketplaceAccountId: state.accountId,
            },
            _max: { version: true },
          });
          const nextVersion = (latestAgg._max.version ?? 0) + 1;

          // Synchronous AES-256-GCM encryption bound to persisted nextVersion
          const sealed = vault.encryptForCredential({
            workspaceId: tenantCtx.workspaceId,
            marketplaceAccountId: state.accountId,
            credentialVersion: nextVersion,
            payload: input.payload,
          });

          const now = new Date();
          const deactivated = await tx.marketplaceCredential.updateMany({
            where: {
              workspaceId: tenantCtx.workspaceId,
              marketplaceAccountId: state.accountId,
              isActive: true,
            },
            data: {
              isActive: false,
              rotatedAt: now,
            },
          });

          const inserted = await tx.marketplaceCredential.create({
            data: {
              workspaceId: tenantCtx.workspaceId,
              marketplaceAccountId: state.accountId,
              version: nextVersion,
              isActive: true,
              encryptedPayload: sealed.encryptedPayload,
              keyVersion: sealed.keyVersion,
              expiresAt,
            },
            select: REDACTED_CREDENTIAL_SELECT,
          });

          // Clear OAuth refresh lock and lastError; recover ERROR -> CONNECTED; NEVER touch lastSyncedAt
          await tx.$executeRaw`
            UPDATE "MarketplaceAccount"
            SET "tokenRefreshLockOwner" = NULL,
                "tokenRefreshExpiresAt" = NULL,
                "lastError" = NULL,
                "status" = CASE
                  WHEN "status" = 'ERROR' THEN 'CONNECTED'::"AccountStatus"
                  ELSE "status"
                END,
                "updatedAt" = NOW()
            WHERE "id" = ${state.accountId}
              AND "workspaceId" = ${tenantCtx.workspaceId}
              AND "tokenRefreshLockOwner" = ${lockOwner}
              AND "tokenRefreshGeneration" = ${tokenRefreshGeneration}
          `;

          const completedJobs = await tx.$queryRaw<MarketplaceSyncJob[]>`
            UPDATE "MarketplaceSyncJob"
            SET "status" = 'COMPLETED',
                "lockedBy" = NULL,
                "leaseExpiresAt" = NULL,
                "leaseGeneration" = "leaseGeneration" + 1,
                "completedAt" = NOW(),
                "lastError" = NULL,
                "updatedAt" = NOW()
            WHERE "id" = ${syncJobId}
              AND "workspaceId" = ${tenantCtx.workspaceId}
              AND "lockedBy" = ${workerId}
              AND "leaseGeneration" = ${leaseGeneration}
              AND "status" = 'RUNNING'
              AND "leaseExpiresAt" IS NOT NULL
              AND "leaseExpiresAt" > NOW()
            RETURNING *
          `;
          if (completedJobs.length !== 1) {
            throw new DomainConflictError(
              "Sync job lease ownership or generation was lost",
              "SYNC_JOB_LEASE_LOST"
            );
          }

          const completedJob = completedJobs[0]!;

          await recordServiceAuditEvent(tx, {
            context: tenantCtx,
            action: BATCH6_AUDIT_ACTIONS.OAUTH_CREDENTIAL_ROTATED,
            resource: "MarketplaceCredential",
            resourceId: inserted.id,
            metadata: {
              marketplaceAccountId: state.accountId,
              version: inserted.version,
              keyVersion: inserted.keyVersion,
              deactivatedCredentialCount: deactivated.count,
              tokenRefreshGeneration,
            },
          });

          await recordServiceAuditEvent(tx, {
            context: tenantCtx,
            action: BATCH6_AUDIT_ACTIONS.SYNC_JOB_COMPLETED,
            resource: "MarketplaceSyncJob",
            resourceId: completedJob.id,
            metadata: {
              marketplaceAccountId: completedJob.marketplaceAccountId,
              jobType: completedJob.jobType,
              workerId,
              leaseGeneration: completedJob.leaseGeneration,
            },
          });

          return {
            job: completedJob,
            marketplaceAccountId: state.accountId,
            workspaceId: tenantCtx.workspaceId,
            deactivatedCredentialCount: deactivated.count,
            credential: {
              ...inserted,
              payloadRedacted: true as const,
            },
          };
        })
      );
    } catch (err) {
      translateServiceError(err);
    }
  }

  async function releaseUnsupportedJobClaimInternal(
    workerCtx: unknown,
    input: ReleaseUnsupportedJobClaimInput
  ): Promise<MarketplaceSyncJob> {
    const verifiedWorker = assertWorkerExecutionContext(workerCtx);
    const syncJobId = requireNonEmptyId(input?.syncJobId, "syncJobId");
    const workspaceId = requireNonEmptyId(input?.workspaceId, "workspaceId");
    const workerId = requireNonEmptyId(input?.workerId, "workerId");
    const leaseGeneration = requirePositiveSafeInt(input?.leaseGeneration, "leaseGeneration", 1);

    if (workerId !== verifiedWorker.workerId) {
      throw new ContextAuthorizationError(
        "WORKER_ID_MISMATCH",
        "SECURITY_VIOLATION: Release workerId does not match verified WorkerExecutionContext",
        403
      );
    }

    try {
      return await withSerializableRetry(() =>
        prisma.$transaction(async (tx) => {
          const releasedRows = await tx.$queryRaw<MarketplaceSyncJob[]>`
            UPDATE "MarketplaceSyncJob"
            SET "status" = 'QUEUED',
                "lockedBy" = NULL,
                "leaseExpiresAt" = NULL,
                "attempts" = GREATEST(0, "attempts" - 1),
                "leaseGeneration" = "leaseGeneration" + 1,
                "updatedAt" = NOW()
            WHERE "id" = ${syncJobId}
              AND "workspaceId" = ${workspaceId}
              AND "lockedBy" = ${workerId}
              AND "leaseGeneration" = ${leaseGeneration}
              AND "status" = 'RUNNING'
              AND "leaseExpiresAt" IS NOT NULL
              AND "leaseExpiresAt" > NOW()
            RETURNING *
          `;

          if (releasedRows.length !== 1) {
            throw new DomainConflictError(
              "Unsupported job lease ownership or generation was lost before release",
              "SYNC_JOB_LEASE_LOST"
            );
          }

          const released = releasedRows[0]!;
          const resolved = await resolveSystemAccountContextInternal({
            marketplaceAccountId: released.marketplaceAccountId,
            tx,
          });

          await recordServiceAuditEvent(tx, {
            context: resolved.tenantContext,
            action: PHASE_3_3_AUDIT_ACTIONS.WORKER_UNSUPPORTED_JOB_RELEASED,
            resource: "MarketplaceSyncJob",
            resourceId: released.id,
            metadata: {
              marketplaceAccountId: released.marketplaceAccountId,
              jobType: released.jobType,
              workerId,
              leaseGeneration: released.leaseGeneration,
              attempts: released.attempts,
            },
          });

          return released;
        })
      );
    } catch (err) {
      translateServiceError(err);
    }
  }

  async function reapGlobalExhaustedSyncJobsForWorker(
    workerCtx: unknown,
    input: ReapGlobalExhaustedSyncJobsInput
  ): Promise<MarketplaceSyncJob[]> {
    assertWorkerExecutionContext(workerCtx);

    const supportedJobTypes = Array.isArray(input?.supportedJobTypes)
      ? [...new Set(input.supportedJobTypes)]
      : [];
    const supportedChannels = Array.isArray(input?.supportedChannels)
      ? [...new Set(input.supportedChannels)]
      : [];

    // Safe empty-set short-circuit before touching SQL (never reap dormant jobs or emit `IN ()`)
    if (supportedJobTypes.length === 0 || supportedChannels.length === 0) {
      return [];
    }

    const rawLimit = input?.limit ?? 50;
    if (typeof rawLimit !== "number" || !Number.isSafeInteger(rawLimit) || rawLimit < 1 || rawLimit > 200) {
      throw new DomainValidationError("limit must be an integer between 1 and 200");
    }

    const fallbackReason =
      redactWorkerErrorMessage(input?.reason) ??
      "Sync job lease expired after reaching maximum retry attempts";

    try {
      return await withSerializableRetry(() =>
        prisma.$transaction(async (tx) => {
          const reapedRows = await tx.$queryRaw<MarketplaceSyncJob[]>`
            WITH candidate AS (
              SELECT j."id"
              FROM "MarketplaceSyncJob" j
              INNER JOIN "MarketplaceAccount" a
                ON a."workspaceId" = j."workspaceId"
               AND a."id" = j."marketplaceAccountId"
              WHERE j."jobType"::text IN (${Prisma.join(supportedJobTypes)})
                AND a."channel"::text IN (${Prisma.join(supportedChannels)})
                AND j."status" = 'RUNNING'
                AND j."leaseExpiresAt" IS NOT NULL
                AND j."leaseExpiresAt" <= NOW()
                AND j."attempts" >= j."maxAttempts"
              ORDER BY j."leaseExpiresAt" ASC, j."id" ASC
              LIMIT ${rawLimit}
              FOR UPDATE OF j SKIP LOCKED
            )
            UPDATE "MarketplaceSyncJob" target
            SET "status" = 'FAILED',
                "lockedBy" = NULL,
                "leaseExpiresAt" = NULL,
                "leaseGeneration" = target."leaseGeneration" + 1,
                "completedAt" = NOW(),
                "lastError" = COALESCE(target."lastError", ${fallbackReason}),
                "updatedAt" = NOW()
            FROM candidate
            WHERE target."id" = candidate."id"
            RETURNING target.*
          `;

          for (const job of reapedRows) {
            const resolved = await resolveSystemAccountContextInternal({
              marketplaceAccountId: job.marketplaceAccountId,
              tx,
            });
            await recordServiceAuditEvent(tx, {
              context: resolved.tenantContext,
              action: BATCH6_AUDIT_ACTIONS.SYNC_JOB_EXHAUSTED_REAPED,
              resource: "MarketplaceSyncJob",
              resourceId: job.id,
              metadata: {
                marketplaceAccountId: job.marketplaceAccountId,
                jobType: job.jobType,
                attempts: job.attempts,
                maxAttempts: job.maxAttempts,
                leaseGeneration: job.leaseGeneration,
                lastError: job.lastError,
              },
            });
          }

          return reapedRows;
        })
      );
    } catch (err) {
      translateServiceError(err);
    }
  }

  return {
    claimGlobalPendingSyncJobsForWorker,
    assertTokenRefreshJobExecutableInternal,
    heartbeatTokenRefreshJobAndLockInternal,
    completeTokenRefreshJobAndCredentialInternal,
    releaseUnsupportedJobClaimInternal,
    reapGlobalExhaustedSyncJobsForWorker,
  };
}

const defaultWorkerSyncService = createWorkerSyncServiceInternal();

export function assertCredentialVaultConfigReadyInternal(
  env: Record<string, string | undefined> = process.env
): { readonly activeKeyVersion: string } {
  const ring = loadCredentialKeyRingFromEnv(env);
  return { activeKeyVersion: ring.activeKeyVersion };
}

export async function claimGlobalPendingSyncJobsForWorker(
  workerCtx: unknown,
  input: ClaimGlobalPendingSyncJobsInput
): Promise<ClaimedGlobalSyncJob[]> {
  return defaultWorkerSyncService.claimGlobalPendingSyncJobsForWorker(workerCtx, input);
}

export async function assertTokenRefreshJobExecutableInternal(
  ctx: unknown,
  input: AssertTokenRefreshJobExecutableInput
): Promise<MarketplaceSyncJob> {
  return defaultWorkerSyncService.assertTokenRefreshJobExecutableInternal(ctx, input);
}

export async function heartbeatTokenRefreshJobAndLockInternal(
  ctx: unknown,
  input: HeartbeatTokenRefreshJobAndLockInput
): Promise<HeartbeatTokenRefreshJobAndLockResult> {
  return defaultWorkerSyncService.heartbeatTokenRefreshJobAndLockInternal(ctx, input);
}

export async function completeTokenRefreshJobAndCredentialInternal(
  ctx: unknown,
  input: CompleteTokenRefreshJobAndCredentialInput
): Promise<CompleteTokenRefreshJobAndCredentialResult> {
  return defaultWorkerSyncService.completeTokenRefreshJobAndCredentialInternal(ctx, input);
}

export async function releaseUnsupportedJobClaimInternal(
  workerCtx: unknown,
  input: ReleaseUnsupportedJobClaimInput
): Promise<MarketplaceSyncJob> {
  return defaultWorkerSyncService.releaseUnsupportedJobClaimInternal(workerCtx, input);
}

export async function reapGlobalExhaustedSyncJobsForWorker(
  workerCtx: unknown,
  input: ReapGlobalExhaustedSyncJobsInput
): Promise<MarketplaceSyncJob[]> {
  return defaultWorkerSyncService.reapGlobalExhaustedSyncJobsForWorker(workerCtx, input);
}
