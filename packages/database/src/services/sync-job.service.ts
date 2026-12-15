import {
  Prisma,
  type MarketplaceCredential,
  type MarketplaceSyncJob,
  type SyncJobStatus,
  type SyncJobType,
} from "@prisma/client";
import {
  BATCH6_AUDIT_ACTIONS,
  acquireTokenRefreshLockSchema,
  assertSyncJobExecutableSchema,
  claimSyncJobsSchema,
  completeSyncJobSchema,
  completeTokenRefreshSchema,
  enqueueSyncJobSchema,
  expireExhaustedSyncJobsSchema,
  failSyncJobSchema,
  heartbeatSyncJobSchema,
  releaseTokenRefreshLockSchema,
  type AcquireTokenRefreshLockInput,
  type AssertSyncJobExecutableInput,
  type ClaimSyncJobsInput,
  type CompleteSyncJobInput,
  type CompleteTokenRefreshInput,
  type EnqueueSyncJobInput,
  type ExpireExhaustedSyncJobsInput,
  type FailSyncJobInput,
  type HeartbeatSyncJobInput,
  type ReleaseTokenRefreshLockInput,
} from "@oms/shared";
import { prisma } from "../client";
import {
  areCanonicalValuesEqual,
  extractPrismaP2002Details,
  IdempotencyConflictError,
} from "../transactions/idempotency";
import { withSerializableRetry } from "../transactions/retry";
import {
  assertSystemAccountEligibleForOutboundSyncInternal,
  ContextAuthorizationError,
  resolveSystemAccountContextInternal,
  type ResolvedSystemAccountContextResult,
  type TenantContext,
  type VerifiedSystemAccountSummary,
} from "../transactions/tenant-context";
import {
  DomainConflictError,
  DomainNotFoundError,
  DomainValidationError,
  recordServiceAuditEvent,
  requireNonEmptyId,
  requireServiceTenantContext,
  translateServiceError,
  validateServiceDto,
} from "./errors";

const DEFAULT_SYNC_JOB_MAX_ATTEMPTS = 5;
const DEFAULT_JOB_LEASE_DURATION_MS = 60_000;
const DEFAULT_TOKEN_REFRESH_LOCK_DURATION_MS = 30_000;
const SCHEDULE_COALESCE_EPSILON_MS = 2_000;
const DEFAULT_RETRY_BASE_DELAY_MS = 15_000;
const MAX_RETRY_BACKOFF_DELAY_MS = 300_000;

export interface EnqueueSyncJobResult {
  readonly enqueued: boolean;
  readonly idempotent: boolean;
  readonly coalesced: boolean;
  readonly job: MarketplaceSyncJob;
}

export interface TokenRefreshLockResult {
  readonly id: string;
  readonly workspaceId: string;
  readonly tokenRefreshLockOwner: string;
  readonly tokenRefreshGeneration: number;
  readonly tokenRefreshExpiresAt: Date;
}

export interface CompleteTokenRefreshResult {
  readonly marketplaceAccountId: string;
  readonly workspaceId: string;
  readonly deactivatedCredentialCount: number;
  readonly credential: Omit<MarketplaceCredential, "encryptedPayload"> & {
    readonly payloadRedacted: true;
  };
}

export interface ReleaseTokenRefreshLockResult {
  readonly id: string;
  readonly workspaceId: string;
  readonly tokenRefreshGeneration: number;
  readonly released: true;
}

export interface AssertSyncJobExecutableResult {
  readonly executable: true;
  readonly job: MarketplaceSyncJob;
  readonly account: VerifiedSystemAccountSummary;
}

interface NormalizedEnqueueSyncJobRequest {
  readonly workspaceId: string;
  readonly marketplaceAccountId: string;
  readonly jobType: SyncJobType;
  readonly payloadJson: Prisma.JsonValue | null;
  readonly idempotencyKey: string | null;
  readonly maxAttempts: number;
  readonly hasExplicitScheduledAt: boolean;
  readonly scheduledAt: Date;
}

function redactSyncErrorMessage(raw: string | null | undefined, maxLen = 1000): string | null {
  if (raw === undefined || raw === null) {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const masked = trimmed
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer [REDACTED]")
    .replace(/(token|secret|password|authorization|encryptedpayload|hmac)\s*[:=]\s*[^\s,;]+/gi, "$1=[REDACTED]");
  return masked.slice(0, maxLen);
}

function parseOptionalDate(value: string | Date | undefined, fieldName: string): Date {
  if (value === undefined) {
    return new Date();
  }
  const parsed = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (!Number.isFinite(parsed.getTime())) {
    throw new DomainValidationError(`${fieldName} must be a valid Date or ISO string`);
  }
  return parsed;
}

function isImmediateSchedule(job: Pick<MarketplaceSyncJob, "scheduledAt" | "createdAt">): boolean {
  return (
    Math.abs(job.scheduledAt.getTime() - job.createdAt.getTime()) <= SCHEDULE_COALESCE_EPSILON_MS
  );
}

function isSameExplicitSchedule(
  existing: Pick<MarketplaceSyncJob, "scheduledAt">,
  requestedAt: Date
): boolean {
  return Math.abs(existing.scheduledAt.getTime() - requestedAt.getTime()) <= 1_000;
}

function areSyncJobPayloadsAndBoundsEqual(
  existing: Pick<MarketplaceSyncJob, "workspaceId" | "marketplaceAccountId" | "jobType" | "payloadJson" | "maxAttempts">,
  expected: NormalizedEnqueueSyncJobRequest
): boolean {
  return (
    existing.workspaceId === expected.workspaceId &&
    existing.marketplaceAccountId === expected.marketplaceAccountId &&
    existing.jobType === expected.jobType &&
    existing.maxAttempts === expected.maxAttempts &&
    areCanonicalValuesEqual(existing.payloadJson ?? null, expected.payloadJson ?? null)
  );
}

function isIdempotentReplayMatch(
  existing: MarketplaceSyncJob,
  expected: NormalizedEnqueueSyncJobRequest
): boolean {
  if (!areSyncJobPayloadsAndBoundsEqual(existing, expected)) {
    return false;
  }
  if ((existing.idempotencyKey ?? null) !== expected.idempotencyKey) {
    return false;
  }
  if (expected.hasExplicitScheduledAt) {
    return isSameExplicitSchedule(existing, expected.scheduledAt);
  }
  return isImmediateSchedule(existing);
}

function isActiveJobCoalesceMatch(
  existing: MarketplaceSyncJob,
  expected: NormalizedEnqueueSyncJobRequest
): boolean {
  if (!areSyncJobPayloadsAndBoundsEqual(existing, expected)) {
    return false;
  }

  const nowMs = Date.now();
  if (expected.hasExplicitScheduledAt) {
    if (existing.status === "RUNNING") {
      return expected.scheduledAt.getTime() <= nowMs + SCHEDULE_COALESCE_EPSILON_MS;
    }
    return isSameExplicitSchedule(existing, expected.scheduledAt);
  }

  if (existing.status === "RUNNING") {
    return true;
  }

  return (
    isImmediateSchedule(existing) ||
    existing.scheduledAt.getTime() <= nowMs + SCHEDULE_COALESCE_EPSILON_MS
  );
}

async function resolveAccountForTenantInTx(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  marketplaceAccountId: string
) {
  let resolved;
  try {
    resolved = await resolveSystemAccountContextInternal({ marketplaceAccountId, tx });
  } catch (err) {
    if (err instanceof ContextAuthorizationError && err.code === "SYSTEM_ACCOUNT_NOT_FOUND") {
      throw new DomainNotFoundError(
        "Marketplace account not found in workspace",
        "MARKETPLACE_ACCOUNT_NOT_FOUND"
      );
    }
    throw err;
  }

  if (resolved.account.workspaceId !== workspaceId) {
    throw new DomainNotFoundError(
      "Marketplace account not found in workspace",
      "MARKETPLACE_ACCOUNT_NOT_FOUND"
    );
  }

  return resolved;
}

function assertAccountEligibleForTokenRefresh(
  resolved: Awaited<ReturnType<typeof resolveAccountForTenantInTx>>
) {
  if (!resolved.eligibility.isOwnerActive) {
    throw new ContextAuthorizationError(
      "ACCOUNT_SUSPENDED",
      "Workspace business owner is suspended or inactive; token refresh is blocked",
      403
    );
  }
  if (
    !resolved.eligibility.isAccountActive ||
    resolved.account.status === "DISCONNECTED" ||
    resolved.account.status === "SUSPENDED"
  ) {
    throw new ContextAuthorizationError(
      "SYSTEM_ACCOUNT_INELIGIBLE",
      "Marketplace account is inactive, disconnected, or suspended for token refresh",
      403
    );
  }
}

function computeRetryBackoffMs(attemptsAfterIncrement: number, overrideDelayMs?: number): number {
  if (overrideDelayMs !== undefined) {
    return Math.max(0, Math.min(86_400_000, Math.trunc(overrideDelayMs)));
  }
  const exponent = Math.max(0, attemptsAfterIncrement - 1);
  return Math.min(MAX_RETRY_BACKOFF_DELAY_MS, DEFAULT_RETRY_BASE_DELAY_MS * 2 ** exponent);
}

function isSyncJobUniqueViolation(err: unknown): boolean {
  const details = extractPrismaP2002Details(err);
  if (!details) {
    return false;
  }
  if (details.constraintName) {
    return (
      details.constraintName === "MarketplaceSyncJob_idempotencyKey_key" ||
      details.constraintName === "MarketplaceSyncJob_workspaceId_idempotencyKey_key" ||
      details.constraintName === "MarketplaceSyncJob_active_account_job_key"
    );
  }
  return details.modelName === null || details.modelName === "MarketplaceSyncJob";
}

function classifyUniqueTarget(err: unknown): "idempotencyKey" | "activeJob" | "unknown" {
  const details = extractPrismaP2002Details(err);
  if (!details) {
    return "unknown";
  }
  if (details.constraintName === "MarketplaceSyncJob_active_account_job_key") {
    return "activeJob";
  }
  if (
    details.constraintName === "MarketplaceSyncJob_idempotencyKey_key" ||
    details.constraintName === "MarketplaceSyncJob_workspaceId_idempotencyKey_key"
  ) {
    return "idempotencyKey";
  }
  const targets = [...details.targets].sort().join(",");
  if (targets === "jobType,marketplaceAccountId") {
    return "activeJob";
  }
  if (targets === "idempotencyKey" || targets === "idempotencyKey,workspaceId") {
    return "idempotencyKey";
  }
  return "unknown";
}

/**
 * Internal tx-aware sync-job enqueue helper usable by WebhookService inside the same
 * ACID transaction after webhook persistence; never exported publicly via `@oms/database`.
 */
export async function enqueueSyncJobInTx(
  tx: Prisma.TransactionClient,
  tenantCtx: TenantContext,
  normalized: NormalizedEnqueueSyncJobRequest
): Promise<MarketplaceSyncJob> {
  const resolved = await resolveAccountForTenantInTx(
    tx,
    tenantCtx.workspaceId,
    normalized.marketplaceAccountId
  );
  assertSystemAccountEligibleForOutboundSyncInternal(resolved);

  const job = await tx.marketplaceSyncJob.create({
    data: {
      workspaceId: tenantCtx.workspaceId,
      marketplaceAccountId: normalized.marketplaceAccountId,
      jobType: normalized.jobType,
      status: "QUEUED",
      payloadJson:
        normalized.payloadJson === null
          ? Prisma.JsonNull
          : (normalized.payloadJson as Prisma.InputJsonValue),
      idempotencyKey: normalized.idempotencyKey,
      maxAttempts: normalized.maxAttempts,
      scheduledAt: normalized.scheduledAt,
    },
  });

  await recordServiceAuditEvent(tx, {
    context: tenantCtx,
    action: BATCH6_AUDIT_ACTIONS.SYNC_JOB_ENQUEUED,
    resource: "MarketplaceSyncJob",
    resourceId: job.id,
    idempotencyKey: normalized.idempotencyKey
      ? `audit:sync_job_enqueued:${normalized.idempotencyKey}`
      : undefined,
    metadata: {
      marketplaceAccountId: job.marketplaceAccountId,
      jobType: job.jobType,
      maxAttempts: job.maxAttempts,
      scheduledAt: job.scheduledAt.toISOString(),
    },
  });

  return job;
}

async function normalizeEnqueueSyncJobRequest(
  workspaceId: string,
  input: EnqueueSyncJobInput
): Promise<NormalizedEnqueueSyncJobRequest> {
  const dto = await validateServiceDto(enqueueSyncJobSchema, input);
  const hasExplicitScheduledAt = dto.scheduledAt !== undefined;
  return {
    workspaceId,
    marketplaceAccountId: dto.marketplaceAccountId.trim(),
    jobType: dto.jobType as SyncJobType,
    payloadJson:
      dto.payloadJson === undefined || dto.payloadJson === null
        ? null
        : (dto.payloadJson as Prisma.JsonValue),
    idempotencyKey: dto.idempotencyKey?.trim() ?? null,
    maxAttempts: dto.maxAttempts ?? DEFAULT_SYNC_JOB_MAX_ATTEMPTS,
    hasExplicitScheduledAt,
    scheduledAt: parseOptionalDate(dto.scheduledAt, "scheduledAt"),
  };
}

async function lookupEnqueueCollisionOutsideTx(
  tenantCtx: TenantContext,
  normalized: NormalizedEnqueueSyncJobRequest,
  preferredTarget: "idempotencyKey" | "activeJob" | "unknown"
): Promise<EnqueueSyncJobResult | null> {
  if (normalized.idempotencyKey) {
    const byKey = await prisma.marketplaceSyncJob.findUnique({
      where: { idempotencyKey: normalized.idempotencyKey },
    });
    if (byKey) {
      if (byKey.workspaceId !== tenantCtx.workspaceId) {
        throw new IdempotencyConflictError(
          "MARKETPLACE_SYNC_JOB",
          "Idempotency key belongs to another workspace"
        );
      }
      if (!isIdempotentReplayMatch(byKey, normalized)) {
        throw new IdempotencyConflictError(
          "MARKETPLACE_SYNC_JOB",
          "Existing sync job does not match expected account, jobType, payload, bounds, or schedule"
        );
      }
      return {
        enqueued: false,
        idempotent: true,
        coalesced: false,
        job: byKey,
      };
    }
  }

  const activeJob = await prisma.marketplaceSyncJob.findFirst({
    where: {
      marketplaceAccountId: normalized.marketplaceAccountId,
      jobType: normalized.jobType,
      status: { in: ["QUEUED", "RUNNING"] },
    },
  });

  if (activeJob) {
    if (activeJob.workspaceId !== tenantCtx.workspaceId) {
      throw new DomainNotFoundError(
        "Marketplace account not found in workspace",
        "MARKETPLACE_ACCOUNT_NOT_FOUND"
      );
    }
    if (isActiveJobCoalesceMatch(activeJob, normalized)) {
      return {
        enqueued: false,
        idempotent: false,
        coalesced: true,
        job: activeJob,
      };
    }
    throw new DomainConflictError(
      `An incompatible active sync job already exists for account "${normalized.marketplaceAccountId}" and jobType "${normalized.jobType}"`,
      "SYNC_JOB_ALREADY_ACTIVE"
    );
  }

  if (preferredTarget === "idempotencyKey") {
    return null;
  }
  return null;
}

/**
 * Enqueues a `MarketplaceSyncJob` under strict idempotency and active-job uniqueness:
 * - Same `idempotencyKey` + same normalized work -> `{ enqueued: false, idempotent: true, coalesced: false }`
 * - Same `idempotencyKey` + different logical work -> `409 IDEMPOTENCY_KEY_REUSE_CONFLICT`
 * - Different/omitted key + equivalent active work -> `{ enqueued: false, idempotent: false, coalesced: true }`
 * - Different/omitted key + incompatible active work -> `409 SYNC_JOB_ALREADY_ACTIVE`
 */
export async function enqueueSyncJob(
  ctx: unknown,
  input: EnqueueSyncJobInput
): Promise<EnqueueSyncJobResult> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const normalized = await normalizeEnqueueSyncJobRequest(tenantCtx.workspaceId, input);

  // Fast read-only preflight outside TX avoids unnecessary rolled-back writes on sequential calls.
  const preExisting = await lookupEnqueueCollisionOutsideTx(tenantCtx, normalized, "unknown");
  if (preExisting) {
    // Still enforce current outbound sync eligibility before accepting coalesced/replayed sync intent.
    const resolvedOutside = await resolveSystemAccountContextInternal({
      marketplaceAccountId: normalized.marketplaceAccountId,
    });
    if (resolvedOutside.account.workspaceId !== tenantCtx.workspaceId) {
      throw new DomainNotFoundError(
        "Marketplace account not found in workspace",
        "MARKETPLACE_ACCOUNT_NOT_FOUND"
      );
    }
    assertSystemAccountEligibleForOutboundSyncInternal(resolvedOutside);
    return preExisting;
  }

  const maxRaceAttempts = 2;
  for (let attempt = 1; attempt <= maxRaceAttempts; attempt += 1) {
    try {
      const created = await withSerializableRetry(() =>
        prisma.$transaction((tx) => enqueueSyncJobInTx(tx, tenantCtx, normalized))
      );
      return {
        enqueued: true,
        idempotent: false,
        coalesced: false,
        job: created,
      };
    } catch (err) {
      if (!isSyncJobUniqueViolation(err)) {
        translateServiceError(err);
      }

      const collisionTarget = classifyUniqueTarget(err);
      const recovered = await lookupEnqueueCollisionOutsideTx(
        tenantCtx,
        normalized,
        collisionTarget
      );
      if (recovered) {
        return recovered;
      }

      if (attempt < maxRaceAttempts) {
        // Active job finished right after P2002 before outside-TX lookup; retry once cleanly.
        continue;
      }

      translateServiceError(err);
    }
  }

  throw new DomainConflictError(
    "Unable to enqueue sync job after concurrent state transition",
    "SYNC_JOB_ALREADY_ACTIVE"
  );
}

/**
 * Claims eligible `QUEUED` (scheduledAt <= NOW()) or expired-lease `RUNNING`
 * (`leaseExpiresAt <= NOW()` with `attempts < maxAttempts`) jobs within the verified
 * tenant workspace using PostgreSQL `FOR UPDATE OF j SKIP LOCKED`, while verifying
 * owner/account outbound sync eligibility inside the same transaction.
 */
export async function claimPendingSyncJobs(
  ctx: unknown,
  input: ClaimSyncJobsInput
): Promise<MarketplaceSyncJob[]> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(claimSyncJobsSchema, input);

  const workerId = dto.workerId.trim();
  const limit = dto.limit ?? 10;
  const leaseDurationMs = dto.leaseDurationMs ?? DEFAULT_JOB_LEASE_DURATION_MS;
  const explicitAccountId = dto.marketplaceAccountId?.trim();
  const explicitJobTypes = dto.jobTypes?.length ? [...new Set(dto.jobTypes)] : null;

  try {
    return await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        if (explicitAccountId) {
          const resolved = await resolveAccountForTenantInTx(
            tx,
            tenantCtx.workspaceId,
            explicitAccountId
          );
          assertSystemAccountEligibleForOutboundSyncInternal(resolved);
        }

        const accountFilterSql = explicitAccountId
          ? Prisma.sql`AND j."marketplaceAccountId" = ${explicitAccountId}`
          : Prisma.empty;

        const jobTypeFilterSql =
          explicitJobTypes && explicitJobTypes.length > 0
            ? Prisma.sql`AND j."jobType"::text IN (${Prisma.join(explicitJobTypes)})`
            : Prisma.empty;

        const claimedRows = await tx.$queryRaw<MarketplaceSyncJob[]>`
          WITH candidate AS (
            SELECT j."id",
                   (j."status" = 'RUNNING') AS "was_expired_lease"
            FROM "MarketplaceSyncJob" j
            INNER JOIN "MarketplaceAccount" a
              ON a."workspaceId" = j."workspaceId"
             AND a."id" = j."marketplaceAccountId"
            INNER JOIN "Workspace" w
              ON w."id" = a."workspaceId"
            INNER JOIN "User" u
              ON u."id" = w."ownerId"
            WHERE j."workspaceId" = ${tenantCtx.workspaceId}
              ${accountFilterSql}
              ${jobTypeFilterSql}
              AND u."role" = 'BUSINESS_OWNER'
              AND u."status" = 'ACTIVE'
              AND a."isActive" = true
              AND a."status" = 'CONNECTED'
              AND a."syncEnabled" = true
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
            LIMIT ${limit}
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

        for (const job of claimedRows) {
          await recordServiceAuditEvent(tx, {
            context: tenantCtx,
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
        }

        return claimedRows;
      })
    );
  } catch (err) {
    translateServiceError(err);
  }
}

async function classifySyncJobFencingFailureInTx(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  syncJobId: string
): Promise<never> {
  const existing = await tx.marketplaceSyncJob.findFirst({
    where: { id: syncJobId, workspaceId },
    select: {
      id: true,
      status: true,
      lockedBy: true,
      leaseGeneration: true,
      leaseExpiresAt: true,
    },
  });
  if (!existing) {
    throw new DomainNotFoundError("Sync job not found in workspace", "SYNC_JOB_NOT_FOUND");
  }
  throw new DomainConflictError(
    "Sync job lease ownership, generation, or active RUNNING state was lost",
    "SYNC_JOB_LEASE_LOST"
  );
}

interface LockedSyncJobWithValidity extends MarketplaceSyncJob {
  lease_unexpired: boolean;
}

/**
 * Shared transactional post-claim verification helper enforcing deterministic lock ordering
 * (`User FOR SHARE -> MarketplaceAccount FOR SHARE|UPDATE -> MarketplaceSyncJob FOR SHARE|UPDATE`)
 * so concurrent admin owner suspension or account governance changes serialize cleanly and
 * immediately block stale leases or revoked accounts before mutation or outbound execution.
 */
async function lockAndVerifySyncJobExecutionInTx(params: {
  tx: Prisma.TransactionClient;
  tenantCtx: TenantContext;
  syncJobId: string;
  workerId: string;
  leaseGeneration: number;
  lockAccountForUpdate: boolean;
  lockJobForUpdate: boolean;
}): Promise<{
  job: MarketplaceSyncJob;
  resolvedAccount: ResolvedSystemAccountContextResult;
}> {
  const { tx, tenantCtx, syncJobId, workerId, leaseGeneration, lockAccountForUpdate, lockJobForUpdate } =
    params;

  const jobRef = await tx.marketplaceSyncJob.findFirst({
    where: { id: syncJobId, workspaceId: tenantCtx.workspaceId },
    select: { id: true, marketplaceAccountId: true },
  });
  if (!jobRef) {
    throw new DomainNotFoundError("Sync job not found in workspace", "SYNC_JOB_NOT_FOUND");
  }

  // Deterministic lock hierarchy: User -> MarketplaceAccount -> MarketplaceSyncJob
  await tx.$queryRaw<Array<{ id: string }>>`
    SELECT u."id"
    FROM "Workspace" w
    INNER JOIN "User" u ON u."id" = w."ownerId"
    WHERE w."id" = ${tenantCtx.workspaceId}
    FOR SHARE OF u
  `;

  if (lockAccountForUpdate) {
    await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id"
      FROM "MarketplaceAccount"
      WHERE "id" = ${jobRef.marketplaceAccountId}
        AND "workspaceId" = ${tenantCtx.workspaceId}
      FOR UPDATE
    `;
  } else {
    await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id"
      FROM "MarketplaceAccount"
      WHERE "id" = ${jobRef.marketplaceAccountId}
        AND "workspaceId" = ${tenantCtx.workspaceId}
      FOR SHARE
    `;
  }

  const jobRows = lockJobForUpdate
    ? await tx.$queryRaw<LockedSyncJobWithValidity[]>`
        SELECT *,
               ("leaseExpiresAt" IS NOT NULL AND "leaseExpiresAt" > NOW()) AS "lease_unexpired"
        FROM "MarketplaceSyncJob"
        WHERE "id" = ${syncJobId}
          AND "workspaceId" = ${tenantCtx.workspaceId}
        FOR UPDATE
      `
    : await tx.$queryRaw<LockedSyncJobWithValidity[]>`
        SELECT *,
               ("leaseExpiresAt" IS NOT NULL AND "leaseExpiresAt" > NOW()) AS "lease_unexpired"
        FROM "MarketplaceSyncJob"
        WHERE "id" = ${syncJobId}
          AND "workspaceId" = ${tenantCtx.workspaceId}
        FOR SHARE
      `;

  if (jobRows.length !== 1) {
    throw new DomainNotFoundError("Sync job not found in workspace", "SYNC_JOB_NOT_FOUND");
  }

  const lockedJobRow = jobRows[0]!;
  if (
    lockedJobRow.status !== "RUNNING" ||
    lockedJobRow.lockedBy !== workerId ||
    lockedJobRow.leaseGeneration !== leaseGeneration ||
    lockedJobRow.lease_unexpired !== true
  ) {
    throw new DomainConflictError(
      "Sync job lease ownership, generation, or active RUNNING state was lost",
      "SYNC_JOB_LEASE_LOST"
    );
  }

  const resolvedAccount = await resolveAccountForTenantInTx(
    tx,
    tenantCtx.workspaceId,
    lockedJobRow.marketplaceAccountId
  );
  assertSystemAccountEligibleForOutboundSyncInternal(resolvedAccount);

  const { lease_unexpired: _unusedLeaseFlag, ...job } = lockedJobRow;
  void _unusedLeaseFlag;

  return {
    job: job as MarketplaceSyncJob,
    resolvedAccount,
  };
}

/**
 * Dedicated pre-execution guard for outbound synchronization workers.
 * Validates both live lease ownership/generation (`RUNNING`, unexpired `leaseExpiresAt`)
 * and live 4-condition database eligibility (`ACTIVE BUSINESS_OWNER`, `isActive === true`,
 * `status === "CONNECTED"`, `syncEnabled === true`) under `User -> Account -> Job` locks.
 */
export async function assertSyncJobExecutable(
  ctx: unknown,
  input: AssertSyncJobExecutableInput
): Promise<AssertSyncJobExecutableResult> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(assertSyncJobExecutableSchema, input);

  const syncJobId = dto.syncJobId.trim();
  const workerId = dto.workerId.trim();
  const leaseGeneration = dto.leaseGeneration;

  try {
    return await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const { job, resolvedAccount } = await lockAndVerifySyncJobExecutionInTx({
          tx,
          tenantCtx,
          syncJobId,
          workerId,
          leaseGeneration,
          lockAccountForUpdate: false,
          lockJobForUpdate: false,
        });

        return {
          executable: true as const,
          job,
          account: resolvedAccount.account,
        };
      })
    );
  } catch (err) {
    translateServiceError(err);
  }
}

/**
 * Extends a claimed job lease ONLY when `(id, workspaceId, lockedBy, leaseGeneration,
 * status='RUNNING', leaseExpiresAt > NOW())` holds AND current persisted owner/account
 * eligibility (`ACTIVE BUSINESS_OWNER`, `isActive`, `CONNECTED`, `syncEnabled`) remains valid.
 */
export async function heartbeatSyncJob(
  ctx: unknown,
  input: HeartbeatSyncJobInput
): Promise<MarketplaceSyncJob> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(heartbeatSyncJobSchema, input);

  const syncJobId = dto.syncJobId.trim();
  const workerId = dto.workerId.trim();
  const leaseGeneration = dto.leaseGeneration;
  const leaseDurationMs = dto.leaseDurationMs ?? DEFAULT_JOB_LEASE_DURATION_MS;

  try {
    return await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        await lockAndVerifySyncJobExecutionInTx({
          tx,
          tenantCtx,
          syncJobId,
          workerId,
          leaseGeneration,
          lockAccountForUpdate: false,
          lockJobForUpdate: true,
        });

        const updated = await tx.$queryRaw<MarketplaceSyncJob[]>`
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

        if (updated.length !== 1) {
          await classifySyncJobFencingFailureInTx(tx, tenantCtx.workspaceId, syncJobId);
        }

        return updated[0]!;
      })
    );
  } catch (err) {
    translateServiceError(err);
  }
}

/**
 * Fenced completion transition for an active claimed job; revalidates current live owner
 * and marketplace account eligibility under locks before committing `COMPLETED`, bumping
 * `leaseGeneration`, and updating `MarketplaceAccount.lastSyncedAt`.
 */
export async function completeSyncJob(
  ctx: unknown,
  input: CompleteSyncJobInput
): Promise<MarketplaceSyncJob> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(completeSyncJobSchema, input);

  const syncJobId = dto.syncJobId.trim();
  const workerId = dto.workerId.trim();
  const leaseGeneration = dto.leaseGeneration;

  try {
    return await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        await lockAndVerifySyncJobExecutionInTx({
          tx,
          tenantCtx,
          syncJobId,
          workerId,
          leaseGeneration,
          lockAccountForUpdate: true,
          lockJobForUpdate: true,
        });

        const updated = await tx.$queryRaw<MarketplaceSyncJob[]>`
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

        if (updated.length !== 1) {
          await classifySyncJobFencingFailureInTx(tx, tenantCtx.workspaceId, syncJobId);
        }

        const completed = updated[0]!;
        await tx.marketplaceAccount.update({
          where: {
            workspaceId_id: {
              workspaceId: tenantCtx.workspaceId,
              id: completed.marketplaceAccountId,
            },
          },
          data: {
            lastSyncedAt: new Date(),
            lastError: null,
          },
        });

        await recordServiceAuditEvent(tx, {
          context: tenantCtx,
          action: BATCH6_AUDIT_ACTIONS.SYNC_JOB_COMPLETED,
          resource: "MarketplaceSyncJob",
          resourceId: completed.id,
          metadata: {
            marketplaceAccountId: completed.marketplaceAccountId,
            jobType: completed.jobType,
            workerId,
            priorLeaseGeneration: leaseGeneration,
            leaseGeneration: completed.leaseGeneration,
            attempts: completed.attempts,
            ...(dto.resultSummary ? { resultSummary: dto.resultSummary } : {}),
          },
        });

        return completed;
      })
    );
  } catch (err) {
    translateServiceError(err);
  }
}

/**
 * Fenced failure handler: retries back to `QUEUED` with exponential backoff and incremented
 * `leaseGeneration` when `retryable !== false && attempts < maxAttempts`; otherwise marks
 * terminally `FAILED`.
 */
export async function failSyncJob(
  ctx: unknown,
  input: FailSyncJobInput
): Promise<MarketplaceSyncJob> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(failSyncJobSchema, input);

  const syncJobId = dto.syncJobId.trim();
  const workerId = dto.workerId.trim();
  const leaseGeneration = dto.leaseGeneration;
  const sanitizedError =
    redactSyncErrorMessage(dto.errorMessage) ?? "Sync job execution failed";

  try {
    return await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const lockedRows = await tx.$queryRaw<MarketplaceSyncJob[]>`
          SELECT *
          FROM "MarketplaceSyncJob"
          WHERE "id" = ${syncJobId}
            AND "workspaceId" = ${tenantCtx.workspaceId}
            AND "lockedBy" = ${workerId}
            AND "leaseGeneration" = ${leaseGeneration}
            AND "status" = 'RUNNING'
            AND "leaseExpiresAt" IS NOT NULL
            AND "leaseExpiresAt" > NOW()
          FOR UPDATE
        `;

        if (lockedRows.length !== 1) {
          await classifySyncJobFencingFailureInTx(tx, tenantCtx.workspaceId, syncJobId);
        }

        const current = lockedRows[0]!;
        const willRetry = dto.retryable !== false && current.attempts < current.maxAttempts;
        const backoffMs = willRetry
          ? computeRetryBackoffMs(current.attempts, dto.retryDelayMs)
          : 0;

        const updatedRows = willRetry
          ? await tx.$queryRaw<MarketplaceSyncJob[]>`
              UPDATE "MarketplaceSyncJob"
              SET "status" = 'QUEUED',
                  "lockedBy" = NULL,
                  "leaseExpiresAt" = NULL,
                  "leaseGeneration" = "leaseGeneration" + 1,
                  "scheduledAt" = NOW() + (${backoffMs} * interval '1 millisecond'),
                  "completedAt" = NULL,
                  "lastError" = ${sanitizedError},
                  "updatedAt" = NOW()
              WHERE "id" = ${syncJobId}
                AND "workspaceId" = ${tenantCtx.workspaceId}
                AND "lockedBy" = ${workerId}
                AND "leaseGeneration" = ${leaseGeneration}
                AND "status" = 'RUNNING'
                AND "leaseExpiresAt" IS NOT NULL
                AND "leaseExpiresAt" > NOW()
              RETURNING *
            `
          : await tx.$queryRaw<MarketplaceSyncJob[]>`
              UPDATE "MarketplaceSyncJob"
              SET "status" = 'FAILED',
                  "lockedBy" = NULL,
                  "leaseExpiresAt" = NULL,
                  "leaseGeneration" = "leaseGeneration" + 1,
                  "completedAt" = NOW(),
                  "lastError" = ${sanitizedError},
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

        if (updatedRows.length !== 1) {
          await classifySyncJobFencingFailureInTx(tx, tenantCtx.workspaceId, syncJobId);
        }

        const updated = updatedRows[0]!;
        if (!willRetry) {
          if (dto.markAccountError === true) {
            await tx.marketplaceAccount.updateMany({
              where: {
                workspaceId: tenantCtx.workspaceId,
                id: updated.marketplaceAccountId,
                status: { not: "DISCONNECTED" },
              },
              data: {
                status: "ERROR",
                lastError: sanitizedError,
              },
            });
          } else {
            await tx.marketplaceAccount.update({
              where: {
                workspaceId_id: {
                  workspaceId: tenantCtx.workspaceId,
                  id: updated.marketplaceAccountId,
                },
              },
              data: { lastError: sanitizedError },
            });
          }
        }

        await recordServiceAuditEvent(tx, {
          context: tenantCtx,
          action: willRetry
            ? BATCH6_AUDIT_ACTIONS.SYNC_JOB_RETRY_SCHEDULED
            : BATCH6_AUDIT_ACTIONS.SYNC_JOB_FAILED,
          resource: "MarketplaceSyncJob",
          resourceId: updated.id,
          metadata: {
            marketplaceAccountId: updated.marketplaceAccountId,
            jobType: updated.jobType,
            workerId,
            priorLeaseGeneration: leaseGeneration,
            leaseGeneration: updated.leaseGeneration,
            attempts: updated.attempts,
            maxAttempts: updated.maxAttempts,
            willRetry,
            backoffMs,
            lastError: sanitizedError,
          },
        });

        return updated;
      })
    );
  } catch (err) {
    translateServiceError(err);
  }
}

/**
 * Terminal recovery for expired `RUNNING` jobs that already reached `attempts >= maxAttempts`,
 * transitioning them safely to `FAILED` so `MarketplaceSyncJob_active_account_job_key` is freed
 * without violating `MarketplaceSyncJob_attempts_bounds_chk`.
 */
export async function expireExhaustedSyncJobs(
  ctx: unknown,
  input: ExpireExhaustedSyncJobsInput = {}
): Promise<MarketplaceSyncJob[]> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(expireExhaustedSyncJobsSchema, input);

  const explicitAccountId = dto.marketplaceAccountId?.trim();
  const limit = dto.limit ?? 50;
  const fallbackReason =
    redactSyncErrorMessage(dto.reason) ??
    "Sync job lease expired after reaching maximum retry attempts";

  try {
    return await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        if (explicitAccountId) {
          await resolveAccountForTenantInTx(tx, tenantCtx.workspaceId, explicitAccountId);
        }

        const accountSql = explicitAccountId
          ? Prisma.sql`AND "marketplaceAccountId" = ${explicitAccountId}`
          : Prisma.empty;

        const reaped = await tx.$queryRaw<MarketplaceSyncJob[]>`
          WITH candidate AS (
            SELECT "id"
            FROM "MarketplaceSyncJob"
            WHERE "workspaceId" = ${tenantCtx.workspaceId}
              ${accountSql}
              AND "status" = 'RUNNING'
              AND "leaseExpiresAt" IS NOT NULL
              AND "leaseExpiresAt" <= NOW()
              AND "attempts" >= "maxAttempts"
            ORDER BY "leaseExpiresAt" ASC, "id" ASC
            LIMIT ${limit}
            FOR UPDATE SKIP LOCKED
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

        for (const job of reaped) {
          await recordServiceAuditEvent(tx, {
            context: tenantCtx,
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

        return reaped;
      })
    );
  } catch (err) {
    translateServiceError(err);
  }
}

/**
 * Step 1 of 7-step OAuth refresh persistence fencing: acquires a short-lived
 * DB lock on `MarketplaceAccount` (`tokenRefreshLockOwner` + bumped `tokenRefreshGeneration`).
 * External OAuth HTTP calls must execute strictly AFTER this transaction commits.
 */
export async function acquireTokenRefreshLock(
  ctx: unknown,
  input: AcquireTokenRefreshLockInput
): Promise<TokenRefreshLockResult> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(acquireTokenRefreshLockSchema, input);

  const marketplaceAccountId = dto.marketplaceAccountId.trim();
  const lockOwner = dto.lockOwner.trim();
  const lockDurationMs = dto.lockDurationMs ?? DEFAULT_TOKEN_REFRESH_LOCK_DURATION_MS;

  try {
    return await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const resolved = await resolveAccountForTenantInTx(
          tx,
          tenantCtx.workspaceId,
          marketplaceAccountId
        );
        assertAccountEligibleForTokenRefresh(resolved);

        const rows = await tx.$queryRaw<
          Array<{
            id: string;
            workspaceId: string;
            tokenRefreshLockOwner: string | null;
            tokenRefreshGeneration: number;
            tokenRefreshExpiresAt: Date | null;
          }>
        >`
          UPDATE "MarketplaceAccount"
          SET "tokenRefreshLockOwner" = ${lockOwner},
              "tokenRefreshGeneration" = "tokenRefreshGeneration" + 1,
              "tokenRefreshExpiresAt" = NOW() + (${lockDurationMs} * interval '1 millisecond'),
              "updatedAt" = NOW()
          WHERE "id" = ${marketplaceAccountId}
            AND "workspaceId" = ${tenantCtx.workspaceId}
            AND (
              "tokenRefreshLockOwner" IS NULL
              OR "tokenRefreshExpiresAt" IS NULL
              OR "tokenRefreshExpiresAt" <= NOW()
            )
          RETURNING "id",
                    "workspaceId",
                    "tokenRefreshLockOwner",
                    "tokenRefreshGeneration",
                    "tokenRefreshExpiresAt"
        `;

        if (rows.length !== 1 || !rows[0]!.tokenRefreshExpiresAt || !rows[0]!.tokenRefreshLockOwner) {
          throw new DomainConflictError(
            "OAuth token refresh lock is currently held by another active worker",
            "OAUTH_REFRESH_LOCK_HELD"
          );
        }

        const lock = rows[0]!;
        await recordServiceAuditEvent(tx, {
          context: tenantCtx,
          action: BATCH6_AUDIT_ACTIONS.OAUTH_REFRESH_LOCK_ACQUIRED,
          resource: "MarketplaceAccount",
          resourceId: lock.id,
          metadata: {
            lockOwner: lock.tokenRefreshLockOwner,
            tokenRefreshGeneration: lock.tokenRefreshGeneration,
            tokenRefreshExpiresAt: lock.tokenRefreshExpiresAt!.toISOString(),
          },
        });

        return {
          id: lock.id,
          workspaceId: lock.workspaceId,
          tokenRefreshLockOwner: lock.tokenRefreshLockOwner!,
          tokenRefreshGeneration: lock.tokenRefreshGeneration,
          tokenRefreshExpiresAt: lock.tokenRefreshExpiresAt!,
        };
      })
    );
  } catch (err) {
    translateServiceError(err);
  }
}

/**
 * Steps 2–7 of 7-step OAuth refresh persistence fencing (after external HTTP OAuth completes):
 * 1. Conditionally lock/verify `MarketplaceAccount` where `(id, workspaceId, lockOwner, generation, unexpired)`
 * 2. Require 1 row; rollback BEFORE touching `MarketplaceCredential` if fenced out
 * 3. Deactivate active `MarketplaceCredential` (`isActive = false`, `rotatedAt = NOW()`)
 * 4. Insert next versioned active `MarketplaceCredential` (enforcing `MarketplaceCredential_active_account_key`)
 * 5. Clear `tokenRefreshLockOwner = NULL` and `tokenRefreshExpiresAt = NULL`
 */
export async function completeTokenRefreshPersistence(
  ctx: unknown,
  input: CompleteTokenRefreshInput
): Promise<CompleteTokenRefreshResult> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(completeTokenRefreshSchema, input);

  const marketplaceAccountId = dto.marketplaceAccountId.trim();
  const lockOwner = dto.lockOwner.trim();
  const tokenRefreshGeneration = dto.tokenRefreshGeneration;
  const keyVersion = dto.keyVersion.trim();
  const expiresAt =
    dto.expiresAt === undefined || dto.expiresAt === null
      ? null
      : parseOptionalDate(dto.expiresAt, "expiresAt");

  if (dto.encryptedPayload.length === 0) {
    throw new DomainValidationError("encryptedPayload cannot be empty");
  }

  try {
    return await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        // Steps 1–4: Conditional lock verification BEFORE touching MarketplaceCredential
        const lockedRows = await tx.$queryRaw<Array<{ id: string }>>`
          UPDATE "MarketplaceAccount"
          SET "updatedAt" = NOW()
          WHERE "id" = ${marketplaceAccountId}
            AND "workspaceId" = ${tenantCtx.workspaceId}
            AND "tokenRefreshLockOwner" = ${lockOwner}
            AND "tokenRefreshGeneration" = ${tokenRefreshGeneration}
            AND "tokenRefreshExpiresAt" IS NOT NULL
            AND "tokenRefreshExpiresAt" > NOW()
          RETURNING "id"
        `;

        if (lockedRows.length !== 1) {
          const existsInWorkspace = await tx.marketplaceAccount.findFirst({
            where: { id: marketplaceAccountId, workspaceId: tenantCtx.workspaceId },
            select: { id: true },
          });
          if (!existsInWorkspace) {
            throw new DomainNotFoundError(
              "Marketplace account not found in workspace",
              "MARKETPLACE_ACCOUNT_NOT_FOUND"
            );
          }
          throw new DomainConflictError(
            "OAuth token refresh lock ownership or generation was lost; credential update aborted",
            "OAUTH_REFRESH_LOCK_LOST"
          );
        }

        const resolved = await resolveAccountForTenantInTx(
          tx,
          tenantCtx.workspaceId,
          marketplaceAccountId
        );
        assertAccountEligibleForTokenRefresh(resolved);

        // Step 5: Deactivate previous active credential and insert next version under account lock
        const now = new Date();
        const latestVersionAgg = await tx.marketplaceCredential.aggregate({
          where: {
            workspaceId: tenantCtx.workspaceId,
            marketplaceAccountId,
          },
          _max: { version: true },
        });
        const nextVersion = (latestVersionAgg._max.version ?? 0) + 1;

        const deactivated = await tx.marketplaceCredential.updateMany({
          where: {
            workspaceId: tenantCtx.workspaceId,
            marketplaceAccountId,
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
            marketplaceAccountId,
            version: nextVersion,
            isActive: true,
            encryptedPayload: dto.encryptedPayload,
            keyVersion,
            expiresAt,
          },
          select: {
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
          },
        });

        // Step 6: Clear lock owner and expiration cleanly in the same transaction
        await tx.$executeRaw`
          UPDATE "MarketplaceAccount"
          SET "tokenRefreshLockOwner" = NULL,
              "tokenRefreshExpiresAt" = NULL,
              "lastError" = NULL,
              "updatedAt" = NOW()
          WHERE "id" = ${marketplaceAccountId}
            AND "workspaceId" = ${tenantCtx.workspaceId}
            AND "tokenRefreshLockOwner" = ${lockOwner}
            AND "tokenRefreshGeneration" = ${tokenRefreshGeneration}
        `;

        await recordServiceAuditEvent(tx, {
          context: tenantCtx,
          action: BATCH6_AUDIT_ACTIONS.OAUTH_CREDENTIAL_ROTATED,
          resource: "MarketplaceCredential",
          resourceId: inserted.id,
          metadata: {
            marketplaceAccountId,
            version: inserted.version,
            keyVersion: inserted.keyVersion,
            deactivatedCredentialCount: deactivated.count,
            tokenRefreshGeneration,
          },
        });

        return {
          marketplaceAccountId,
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

/**
 * Releases an OAuth refresh lock cleanly on external HTTP failure ONLY if the caller
 * still owns the exact `(lockOwner, tokenRefreshGeneration)` pair so a stalled worker
 * can never release a subsequent worker's newly acquired lock.
 */
export async function releaseTokenRefreshLock(
  ctx: unknown,
  input: ReleaseTokenRefreshLockInput
): Promise<ReleaseTokenRefreshLockResult> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(releaseTokenRefreshLockSchema, input);

  const marketplaceAccountId = dto.marketplaceAccountId.trim();
  const lockOwner = dto.lockOwner.trim();
  const tokenRefreshGeneration = dto.tokenRefreshGeneration;
  const sanitizedError = redactSyncErrorMessage(dto.errorMessage);

  try {
    return await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const released = await tx.$queryRaw<
          Array<{ id: string; workspaceId: string; tokenRefreshGeneration: number }>
        >`
          UPDATE "MarketplaceAccount"
          SET "tokenRefreshLockOwner" = NULL,
              "tokenRefreshExpiresAt" = NULL,
              "lastError" = COALESCE(${sanitizedError}, "lastError"),
              "updatedAt" = NOW()
          WHERE "id" = ${marketplaceAccountId}
            AND "workspaceId" = ${tenantCtx.workspaceId}
            AND "tokenRefreshLockOwner" = ${lockOwner}
            AND "tokenRefreshGeneration" = ${tokenRefreshGeneration}
          RETURNING "id", "workspaceId", "tokenRefreshGeneration"
        `;

        if (released.length !== 1) {
          const existsInWorkspace = await tx.marketplaceAccount.findFirst({
            where: { id: marketplaceAccountId, workspaceId: tenantCtx.workspaceId },
            select: { id: true },
          });
          if (!existsInWorkspace) {
            throw new DomainNotFoundError(
              "Marketplace account not found in workspace",
              "MARKETPLACE_ACCOUNT_NOT_FOUND"
            );
          }
          throw new DomainConflictError(
            "OAuth token refresh lock ownership or generation does not match active lock",
            "OAUTH_REFRESH_LOCK_LOST"
          );
        }

        await recordServiceAuditEvent(tx, {
          context: tenantCtx,
          action: BATCH6_AUDIT_ACTIONS.OAUTH_REFRESH_LOCK_RELEASED,
          resource: "MarketplaceAccount",
          resourceId: marketplaceAccountId,
          metadata: {
            lockOwner,
            tokenRefreshGeneration,
            ...(sanitizedError ? { errorMessage: sanitizedError } : {}),
          },
        });

        return {
          id: released[0]!.id,
          workspaceId: released[0]!.workspaceId,
          tokenRefreshGeneration: released[0]!.tokenRefreshGeneration,
          released: true as const,
        };
      })
    );
  } catch (err) {
    translateServiceError(err);
  }
}

export async function getSyncJobById(
  ctx: unknown,
  syncJobId: string
): Promise<MarketplaceSyncJob> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const normalizedId = requireNonEmptyId(syncJobId, "syncJobId");

  const job = await prisma.marketplaceSyncJob.findFirst({
    where: {
      id: normalizedId,
      workspaceId: tenantCtx.workspaceId,
    },
  });

  if (!job) {
    throw new DomainNotFoundError("Sync job not found in workspace", "SYNC_JOB_NOT_FOUND");
  }
  return job;
}

export async function listSyncJobs(
  ctx: unknown,
  options: {
    marketplaceAccountId?: string;
    jobType?: SyncJobType;
    status?: SyncJobStatus;
    limit?: number;
  } = {}
): Promise<MarketplaceSyncJob[]> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const accountId =
    options.marketplaceAccountId !== undefined
      ? requireNonEmptyId(options.marketplaceAccountId, "marketplaceAccountId")
      : undefined;
  const take =
    options.limit !== undefined
      ? Math.max(1, Math.min(100, Math.trunc(options.limit)))
      : 50;

  return prisma.marketplaceSyncJob.findMany({
    where: {
      workspaceId: tenantCtx.workspaceId,
      ...(accountId ? { marketplaceAccountId: accountId } : {}),
      ...(options.jobType ? { jobType: options.jobType } : {}),
      ...(options.status ? { status: options.status } : {}),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take,
  });
}
