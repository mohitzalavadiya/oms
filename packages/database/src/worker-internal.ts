/**
 * Internal worker-only database entrypoint (`@oms/database/worker-internal`).
 *
 * Strictly reserved for `@oms/worker` (`apps/worker`).
 * Forbidden in `apps/web/src/**` and `packages/shared/**` via ESLint `no-restricted-imports`
 * and static CI boundary tests.
 */
export {
  mintInternalWorkerContextInternal as mintInternalWorkerContext,
  assertWorkerExecutionContext,
  isWorkerExecutionContext,
  type WorkerExecutionContext,
} from "./transactions/tenant-context";

export {
  assertCredentialVaultConfigReadyInternal,
  claimGlobalPendingSyncJobsForWorker,
  assertTokenRefreshJobExecutableInternal,
  heartbeatTokenRefreshJobAndLockInternal,
  completeTokenRefreshJobAndCredentialInternal,
  releaseUnsupportedJobClaimInternal,
  reapGlobalExhaustedSyncJobsForWorker,
  type ClaimedGlobalSyncJob,
  type ClaimGlobalPendingSyncJobsInput,
  type AssertTokenRefreshJobExecutableInput,
  type HeartbeatTokenRefreshJobAndLockInput,
  type HeartbeatTokenRefreshJobAndLockResult,
  type CompleteTokenRefreshJobAndCredentialInput,
  type CompleteTokenRefreshJobAndCredentialResult,
  type ReleaseUnsupportedJobClaimInput,
  type ReapGlobalExhaustedSyncJobsInput,
  type WorkerRedactedCredentialRecord,
} from "./services/worker-sync.service";
