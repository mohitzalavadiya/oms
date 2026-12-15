import type { Channel, MarketplaceSyncJob, SyncJobType } from "@prisma/client";
import {
  acquireTokenRefreshLock,
  AmazonEasyShipApiError,
  completeSyncJob,
  DomainConflictError,
  DomainNotFoundError,
  DomainValidationError,
  failSyncJob,
  heartbeatSyncJob,
  PermanentAmazonSyncError,
  PermanentAmazonTokenRefreshError,
  prisma,
  releaseTokenRefreshLock,
  type TenantContext,
} from "@oms/database";
import {
  assertTokenRefreshJobExecutableInternal,
  completeTokenRefreshJobAndCredentialInternal,
  heartbeatTokenRefreshJobAndLockInternal,
  releaseUnsupportedJobClaimInternal,
  type WorkerExecutionContext,
} from "@oms/database/worker-internal";
import { redactLogString, type WorkerLogger } from "./logger";

export class PermanentTokenRefreshError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PermanentTokenRefreshError";
  }
}

export interface TokenRefreshExecutionResult {
  readonly payload: Record<string, unknown>;
  readonly expiresAt?: Date | string | null;
}

export type TokenRefreshExecutor = (input: {
  readonly job: MarketplaceSyncJob;
  readonly tenantContext: TenantContext;
  readonly signal: AbortSignal;
}) => Promise<TokenRefreshExecutionResult>;

export type TokenRefreshExecutorRegistry = Partial<
  Record<Channel, TokenRefreshExecutor>
>;

export type OrderSyncExecutor = (input: {
  readonly job: MarketplaceSyncJob;
  readonly tenantContext: TenantContext;
  readonly signal: AbortSignal;
}) => Promise<Record<string, unknown>>;

export type OrderSyncExecutorRegistry = Partial<
  Record<Channel, OrderSyncExecutor>
>;

export interface DispatcherDependencies {
  readonly logger: WorkerLogger;
  readonly enabledChannels: readonly Channel[];
  readonly enabledJobTypes: readonly SyncJobType[];
  readonly leaseDurationMs: number;
  readonly oauthLockDurationMs: number;
  readonly heartbeatIntervalMs: number;
  readonly httpTimeoutMs: number;
  readonly tokenRefreshExecutors?: TokenRefreshExecutorRegistry;
  readonly orderSyncExecutors?: OrderSyncExecutorRegistry;
  readonly shipmentSyncExecutor?: OrderSyncExecutor;
  readonly lookupAccountChannel?: (
    marketplaceAccountId: string,
    workspaceId: string
  ) => Promise<Channel | null>;
  readonly acquireOAuthLock?: typeof acquireTokenRefreshLock;
  readonly releaseOAuthLock?: typeof releaseTokenRefreshLock;
  readonly failJob?: typeof failSyncJob;
  readonly heartbeatOrderSync?: typeof heartbeatSyncJob;
  readonly completeOrderSync?: typeof completeSyncJob;
  readonly heartbeatShipmentSync?: typeof heartbeatSyncJob;
  readonly completeShipmentSync?: typeof completeSyncJob;
  readonly assertTokenRefreshExecutable?: typeof assertTokenRefreshJobExecutableInternal;
  readonly heartbeatTokenRefresh?: typeof heartbeatTokenRefreshJobAndLockInternal;
  readonly completeTokenRefresh?: typeof completeTokenRefreshJobAndCredentialInternal;
  readonly releaseUnsupportedJob?: typeof releaseUnsupportedJobClaimInternal;
}

export type DispatchOutcome =
  | { readonly status: "COMPLETED" }
  | { readonly status: "RELEASED_UNSUPPORTED" }
  | { readonly status: "ABORTED_LEASE_OR_LOCK_LOST" }
  | { readonly status: "FAILED_RETRYABLE" }
  | { readonly status: "FAILED_PERMANENT" };

function isLeaseOrLockLossError(err: unknown): boolean {
  if (err instanceof DomainConflictError) {
    return (
      err.reason === "SYNC_JOB_LEASE_LOST" ||
      err.reason === "OAUTH_REFRESH_LOCK_LOST"
    );
  }
  const code = (err as { code?: unknown })?.code;
  return (
    code === "SYNC_JOB_LEASE_LOST" ||
    code === "OAUTH_REFRESH_LOCK_LOST" ||
    code === "ACCOUNT_SUSPENDED" ||
    code === "SYSTEM_ACCOUNT_INELIGIBLE"
  );
}

function classifyDispatchError(
  err: unknown,
  timedOut: boolean
): {
  readonly isReauthRequired: boolean;
  readonly isPermanent: boolean;
  readonly retryDelayMs: number | undefined;
} {
  const isReauthRequired =
    (err instanceof DomainConflictError && err.reason === "REAUTH_REQUIRED") ||
    (err instanceof AmazonEasyShipApiError && err.status === 401);

  const isPermanent =
    !timedOut &&
    (isReauthRequired ||
      err instanceof PermanentTokenRefreshError ||
      err instanceof PermanentAmazonTokenRefreshError ||
      err instanceof PermanentAmazonSyncError ||
      err instanceof DomainValidationError ||
      err instanceof DomainNotFoundError ||
      (err instanceof DomainConflictError &&
        err.reason === "AMAZON_ACCOUNT_NOT_CONNECTED") ||
      (err instanceof AmazonEasyShipApiError && !err.retryable));

  const rawRetryAfter = (err as { retryAfterMs?: unknown })?.retryAfterMs;
  const retryDelayMs =
    !isPermanent &&
    !timedOut &&
    typeof rawRetryAfter === "number" &&
    Number.isFinite(rawRetryAfter) &&
    rawRetryAfter >= 0
      ? rawRetryAfter
      : undefined;

  return { isReauthRequired, isPermanent, retryDelayMs };
}

async function executeLeasedSyncJob(input: {
  readonly workerId: string;
  readonly job: MarketplaceSyncJob;
  readonly tenantContext: TenantContext;
  readonly executor: OrderSyncExecutor;
  readonly label: "ORDER_SYNC" | "SHIPMENT_SYNC";
  readonly heartbeatFn: typeof heartbeatSyncJob;
  readonly completeFn: typeof completeSyncJob;
  readonly failJobFn: typeof failSyncJob;
  readonly deps: DispatcherDependencies;
  readonly shutdownSignal?: AbortSignal;
}): Promise<DispatchOutcome> {
  const {
    workerId,
    job,
    tenantContext,
    executor,
    label,
    heartbeatFn,
    completeFn,
    failJobFn,
    deps,
    shutdownSignal,
  } = input;

  const abortController = new AbortController();
  let leaseLost = false;
  let timedOut = false;
  let shuttingDown = false;

  const onParentAbort = () => {
    shuttingDown = true;
    abortController.abort(new Error("Worker shutdown requested"));
  };
  if (shutdownSignal) {
    if (shutdownSignal.aborted) {
      onParentAbort();
    } else {
      shutdownSignal.addEventListener("abort", onParentAbort, { once: true });
    }
  }

  const timeoutTimer = setTimeout(() => {
    timedOut = true;
    abortController.abort(new Error(`${label} HTTP request timed out`));
  }, deps.httpTimeoutMs);
  timeoutTimer.unref?.();

  let heartbeatInFlight = false;
  const heartbeatTimer = setInterval(() => {
    if (abortController.signal.aborted || heartbeatInFlight) {
      return;
    }
    heartbeatInFlight = true;
    void heartbeatFn(tenantContext, {
      syncJobId: job.id,
      workerId,
      leaseGeneration: job.leaseGeneration,
      leaseDurationMs: deps.leaseDurationMs,
    })
      .catch((err) => {
        if (isLeaseOrLockLossError(err)) {
          leaseLost = true;
          abortController.abort(new Error(`Lease lost during ${label} heartbeat`));
        } else {
          deps.logger.warn(`WORKER_${label}_HEARTBEAT_ERROR`, {
            jobId: job.id,
            error: err,
          });
        }
      })
      .finally(() => {
        heartbeatInFlight = false;
      });
  }, deps.heartbeatIntervalMs);
  heartbeatTimer.unref?.();

  let resultPayload: Record<string, unknown>;
  try {
    resultPayload = await executor({
      job,
      tenantContext,
      signal: abortController.signal,
    });
  } catch (err) {
    clearInterval(heartbeatTimer);
    clearTimeout(timeoutTimer);
    shutdownSignal?.removeEventListener("abort", onParentAbort);

    if (leaseLost || shuttingDown) {
      return { status: "ABORTED_LEASE_OR_LOCK_LOST" };
    }

    const { isReauthRequired, isPermanent, retryDelayMs } = classifyDispatchError(err, timedOut);
    const message = timedOut
      ? `${label} exceeded ${deps.httpTimeoutMs}ms timeout`
      : redactLogString(err instanceof Error ? err.message : String(err)) ||
        `${label} execution failed`;

    try {
      await failJobFn(tenantContext, {
        syncJobId: job.id,
        workerId,
        leaseGeneration: job.leaseGeneration,
        retryable: !isPermanent,
        retryDelayMs,
        markAccountError: isReauthRequired,
        errorMessage: message,
      });
    } catch {
      // Ignore if lease was lost
    }
    return { status: isPermanent ? "FAILED_PERMANENT" : "FAILED_RETRYABLE" };
  }

  clearInterval(heartbeatTimer);
  clearTimeout(timeoutTimer);
  shutdownSignal?.removeEventListener("abort", onParentAbort);

  if (leaseLost || abortController.signal.aborted) {
    return { status: "ABORTED_LEASE_OR_LOCK_LOST" };
  }

  try {
    await completeFn(tenantContext, {
      syncJobId: job.id,
      workerId,
      leaseGeneration: job.leaseGeneration,
      resultSummary: resultPayload,
    });
    return { status: "COMPLETED" };
  } catch (err) {
    if (isLeaseOrLockLossError(err)) {
      return { status: "ABORTED_LEASE_OR_LOCK_LOST" };
    }
    try {
      await failJobFn(tenantContext, {
        syncJobId: job.id,
        workerId,
        leaseGeneration: job.leaseGeneration,
        retryable: true,
        errorMessage:
          redactLogString(err instanceof Error ? err.message : String(err)) ||
          `${label} completion failed`,
      });
    } catch {
      // Ignore
    }
    return { status: "FAILED_RETRYABLE" };
  }
}

export async function dispatchClaimedSyncJob(
  workerCtx: WorkerExecutionContext,
  claimed: {
    readonly job: MarketplaceSyncJob;
    readonly tenantContext: TenantContext;
  },
  deps: DispatcherDependencies,
  shutdownSignal?: AbortSignal
): Promise<DispatchOutcome> {
  const { job, tenantContext } = claimed;
  const workerId = workerCtx.workerId;

  const lookupChannel =
    deps.lookupAccountChannel ??
    (async (marketplaceAccountId: string, workspaceId: string) => {
      const acct = await prisma.marketplaceAccount.findFirst({
        where: { id: marketplaceAccountId, workspaceId },
        select: { channel: true },
      });
      return acct?.channel ?? null;
    });

  const channel = await lookupChannel(job.marketplaceAccountId, job.workspaceId);
  const executors = deps.tokenRefreshExecutors ?? {};
  const tokenRefreshExecutor = channel ? executors[channel] : undefined;
  const orderExecutors = deps.orderSyncExecutors ?? {};
  const orderSyncExecutor = channel ? orderExecutors[channel] : undefined;

  const isSupportedTokenRefresh =
    job.jobType === "TOKEN_REFRESH" &&
    channel !== null &&
    deps.enabledJobTypes.includes(job.jobType) &&
    deps.enabledChannels.includes(channel) &&
    typeof tokenRefreshExecutor === "function";

  const isSupportedOrderSync =
    job.jobType === "ORDER_SYNC" &&
    channel !== null &&
    deps.enabledJobTypes.includes(job.jobType) &&
    deps.enabledChannels.includes(channel) &&
    typeof orderSyncExecutor === "function";

  const isSupportedShipmentSync =
    job.jobType === "SHIPMENT_SYNC" &&
    channel !== null &&
    deps.enabledJobTypes.includes(job.jobType) &&
    deps.enabledChannels.includes(channel) &&
    typeof deps.shipmentSyncExecutor === "function";

  const isSupported =
    isSupportedTokenRefresh || isSupportedOrderSync || isSupportedShipmentSync;

  // Defensive D12 guard: never failSyncJob or consume retries for unsupported/dormant jobs
  if (!isSupported) {
    deps.logger.warn("WORKER_UNSUPPORTED_JOB_GUARD_ABORT", {
      jobId: job.id,
      jobType: job.jobType,
      channel: channel ?? "UNKNOWN",
      leaseGeneration: job.leaseGeneration,
    });
    const releaseFn = deps.releaseUnsupportedJob ?? releaseUnsupportedJobClaimInternal;
    try {
      await releaseFn(workerCtx, {
        syncJobId: job.id,
        workspaceId: job.workspaceId,
        workerId,
        leaseGeneration: job.leaseGeneration,
      });
    } catch (err) {
      deps.logger.warn("WORKER_UNSUPPORTED_JOB_RELEASE_FAILED", {
        jobId: job.id,
        leaseGeneration: job.leaseGeneration,
        error: err,
      });
    }
    return { status: "RELEASED_UNSUPPORTED" };
  }

  const acquireLockFn = deps.acquireOAuthLock ?? acquireTokenRefreshLock;
  const releaseLockFn = deps.releaseOAuthLock ?? releaseTokenRefreshLock;
  const failJobFn = deps.failJob ?? failSyncJob;
  const assertExecutableFn =
    deps.assertTokenRefreshExecutable ?? assertTokenRefreshJobExecutableInternal;
  const heartbeatFn =
    deps.heartbeatTokenRefresh ?? heartbeatTokenRefreshJobAndLockInternal;
  const completeFn =
    deps.completeTokenRefresh ?? completeTokenRefreshJobAndCredentialInternal;

  if (isSupportedOrderSync && orderSyncExecutor) {
    return executeLeasedSyncJob({
      workerId,
      job,
      tenantContext,
      executor: orderSyncExecutor,
      label: "ORDER_SYNC",
      heartbeatFn: deps.heartbeatOrderSync ?? heartbeatSyncJob,
      completeFn: deps.completeOrderSync ?? completeSyncJob,
      failJobFn,
      deps,
      shutdownSignal,
    });
  }

  if (isSupportedShipmentSync && deps.shipmentSyncExecutor) {
    return executeLeasedSyncJob({
      workerId,
      job,
      tenantContext,
      executor: deps.shipmentSyncExecutor,
      label: "SHIPMENT_SYNC",
      heartbeatFn: deps.heartbeatShipmentSync ?? deps.heartbeatOrderSync ?? heartbeatSyncJob,
      completeFn: deps.completeShipmentSync ?? deps.completeOrderSync ?? completeSyncJob,
      failJobFn,
      deps,
      shutdownSignal,
    });
  }

  const lockOwner = `worker:${workerId}:job:${job.id}:gen:${job.leaseGeneration}`;
  let tokenRefreshGeneration: number;

  try {
    const lockResult = await acquireLockFn(tenantContext, {
      marketplaceAccountId: job.marketplaceAccountId,
      lockOwner,
      lockDurationMs: deps.oauthLockDurationMs,
    });
    tokenRefreshGeneration = lockResult.tokenRefreshGeneration;
  } catch (err) {
    deps.logger.warn("WORKER_OAUTH_LOCK_ACQUIRE_FAILED", {
      jobId: job.id,
      marketplaceAccountId: job.marketplaceAccountId,
      error: err,
    });
    try {
      await failJobFn(tenantContext, {
        syncJobId: job.id,
        workerId,
        leaseGeneration: job.leaseGeneration,
        retryable: true,
        errorMessage:
          redactLogString(err instanceof Error ? err.message : String(err)) ??
          "Failed to acquire OAuth refresh lock",
      });
    } catch {
      // Ignore if job lease was already lost
    }
    return { status: "FAILED_RETRYABLE" };
  }

  try {
    await assertExecutableFn(tenantContext, {
      syncJobId: job.id,
      workerId,
      leaseGeneration: job.leaseGeneration,
    });
  } catch (err) {
    try {
      await releaseLockFn(tenantContext, {
        marketplaceAccountId: job.marketplaceAccountId,
        lockOwner,
        tokenRefreshGeneration,
      });
    } catch {
      // Ignore lock release failure if already lost
    }
    if (isLeaseOrLockLossError(err)) {
      deps.logger.warn("WORKER_PRE_HTTP_LEASE_LOST", {
        jobId: job.id,
        leaseGeneration: job.leaseGeneration,
        error: err,
      });
      return { status: "ABORTED_LEASE_OR_LOCK_LOST" };
    }
    try {
      await failJobFn(tenantContext, {
        syncJobId: job.id,
        workerId,
        leaseGeneration: job.leaseGeneration,
        retryable: false,
        errorMessage:
          redactLogString(err instanceof Error ? err.message : String(err)) ??
          "Token refresh pre-flight eligibility check failed",
      });
    } catch {
      // Ignore
    }
    return { status: "FAILED_PERMANENT" };
  }

  const abortController = new AbortController();
  let leaseOrLockLost = false;
  let timedOut = false;
  let shuttingDown = false;

  const onParentAbort = () => {
    shuttingDown = true;
    abortController.abort(new Error("Worker shutdown requested"));
  };
  if (shutdownSignal) {
    if (shutdownSignal.aborted) {
      onParentAbort();
    } else {
      shutdownSignal.addEventListener("abort", onParentAbort, { once: true });
    }
  }

  const timeoutTimer = setTimeout(() => {
    timedOut = true;
    abortController.abort(new Error("Token refresh HTTP request timed out"));
  }, deps.httpTimeoutMs);
  timeoutTimer.unref?.();

  let heartbeatInFlight = false;
  const heartbeatTimer = setInterval(() => {
    if (abortController.signal.aborted || heartbeatInFlight) {
      return;
    }
    heartbeatInFlight = true;
    void heartbeatFn(tenantContext, {
      syncJobId: job.id,
      workerId,
      leaseGeneration: job.leaseGeneration,
      lockOwner,
      tokenRefreshGeneration,
      leaseDurationMs: deps.leaseDurationMs,
      oauthLockDurationMs: deps.oauthLockDurationMs,
    })
      .catch((err) => {
        if (isLeaseOrLockLossError(err)) {
          leaseOrLockLost = true;
          deps.logger.warn("WORKER_HEARTBEAT_LEASE_OR_LOCK_LOST", {
            jobId: job.id,
            leaseGeneration: job.leaseGeneration,
            tokenRefreshGeneration,
            error: err,
          });
          abortController.abort(new Error("Lease or OAuth lock lost during heartbeat"));
        } else {
          deps.logger.warn("WORKER_HEARTBEAT_TRANSIENT_ERROR", {
            jobId: job.id,
            error: err,
          });
        }
      })
      .finally(() => {
        heartbeatInFlight = false;
      });
  }, deps.heartbeatIntervalMs);
  heartbeatTimer.unref?.();

  let executionResult: TokenRefreshExecutionResult;
  try {
    executionResult = await tokenRefreshExecutor!({
      job,
      tenantContext,
      signal: abortController.signal,
    });
  } catch (err) {
    clearInterval(heartbeatTimer);
    clearTimeout(timeoutTimer);
    shutdownSignal?.removeEventListener("abort", onParentAbort);

    try {
      await releaseLockFn(tenantContext, {
        marketplaceAccountId: job.marketplaceAccountId,
        lockOwner,
        tokenRefreshGeneration,
      });
    } catch {
      // Ignore if lock was lost or expired
    }

    if (leaseOrLockLost) {
      return { status: "ABORTED_LEASE_OR_LOCK_LOST" };
    }
    if (shuttingDown) {
      return { status: "ABORTED_LEASE_OR_LOCK_LOST" };
    }

    const { isReauthRequired, isPermanent, retryDelayMs } = classifyDispatchError(err, timedOut);
    const message = timedOut
      ? `Token refresh HTTP request exceeded ${deps.httpTimeoutMs}ms timeout`
      : redactLogString(err instanceof Error ? err.message : String(err)) ||
        "Token refresh execution failed";

    try {
      await failJobFn(tenantContext, {
        syncJobId: job.id,
        workerId,
        leaseGeneration: job.leaseGeneration,
        retryable: !isPermanent,
        retryDelayMs,
        markAccountError: isReauthRequired,
        errorMessage: message,
      });
    } catch {
      // Ignore if lease was lost
    }
    return { status: isPermanent ? "FAILED_PERMANENT" : "FAILED_RETRYABLE" };
  }

  clearInterval(heartbeatTimer);
  clearTimeout(timeoutTimer);
  shutdownSignal?.removeEventListener("abort", onParentAbort);

  if (leaseOrLockLost || abortController.signal.aborted) {
    try {
      await releaseLockFn(tenantContext, {
        marketplaceAccountId: job.marketplaceAccountId,
        lockOwner,
        tokenRefreshGeneration,
      });
    } catch {
      // Ignore
    }
    return { status: "ABORTED_LEASE_OR_LOCK_LOST" };
  }

  try {
    await completeFn(tenantContext, {
      syncJobId: job.id,
      workerId,
      leaseGeneration: job.leaseGeneration,
      lockOwner,
      tokenRefreshGeneration,
      payload: executionResult.payload,
      expiresAt: executionResult.expiresAt,
    });
    return { status: "COMPLETED" };
  } catch (err) {
    try {
      await releaseLockFn(tenantContext, {
        marketplaceAccountId: job.marketplaceAccountId,
        lockOwner,
        tokenRefreshGeneration,
      });
    } catch {
      // Ignore
    }
    if (isLeaseOrLockLossError(err)) {
      deps.logger.warn("WORKER_COMPLETE_FENCING_LOST", {
        jobId: job.id,
        leaseGeneration: job.leaseGeneration,
        error: err,
      });
      return { status: "ABORTED_LEASE_OR_LOCK_LOST" };
    }
    try {
      await failJobFn(tenantContext, {
        syncJobId: job.id,
        workerId,
        leaseGeneration: job.leaseGeneration,
        retryable: true,
        errorMessage:
          redactLogString(err instanceof Error ? err.message : String(err)) ||
          "Failed to persist refreshed credential",
      });
    } catch {
      // Ignore
    }
    return { status: "FAILED_RETRYABLE" };
  }
}
