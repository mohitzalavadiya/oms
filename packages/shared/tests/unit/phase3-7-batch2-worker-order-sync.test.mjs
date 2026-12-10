import test from "node:test";
import assert from "node:assert/strict";
import db from "@oms/database";
import { dispatchClaimedSyncJob } from "../../../../apps/worker/dist/dispatcher.js";

const { DomainConflictError, PermanentAmazonSyncError, RetryableAmazonSyncError } = db;

const noopLogger = {
  info() {},
  warn() {},
  error() {},
};

const fakeWorkerCtx = {
  workerId: "worker-test-1",
  kind: "INTERNAL_WORKER",
};

const fakeTenantCtx = {
  kind: "SYSTEM_VERIFIED_ACCOUNT",
  workspaceId: "ws_1",
  actorId: null,
  marketplaceAccountId: "acc_1",
};

const fakeJob = {
  id: "job_1",
  workspaceId: "ws_1",
  marketplaceAccountId: "acc_1",
  jobType: "ORDER_SYNC",
  leaseGeneration: 1,
};

function makeDeps(overrides = {}) {
  return {
    logger: noopLogger,
    enabledChannels: ["AMAZON"],
    enabledJobTypes: ["ORDER_SYNC"],
    leaseDurationMs: 30_000,
    oauthLockDurationMs: 15_000,
    heartbeatIntervalMs: 10_000,
    httpTimeoutMs: 10_000,
    lookupAccountChannel: async () => "AMAZON",
    heartbeatOrderSync: async () => {},
    ...overrides,
  };
}

test("dispatchClaimedSyncJob ORDER_SYNC completes via completeOrderSync", async () => {
  let completedWith = null;
  const outcome = await dispatchClaimedSyncJob(
    fakeWorkerCtx,
    { job: fakeJob, tenantContext: fakeTenantCtx },
    makeDeps({
      orderSyncExecutors: {
        AMAZON: async () => ({ pagesFetched: 2, ordersProcessed: 5 }),
      },
      completeOrderSync: async (_ctx, input) => {
        completedWith = input;
      },
    })
  );
  assert.equal(outcome.status, "COMPLETED");
  assert.deepEqual(completedWith?.resultSummary, { pagesFetched: 2, ordersProcessed: 5 });
});

test("dispatchClaimedSyncJob ORDER_SYNC marks REAUTH_REQUIRED and PermanentAmazonSyncError as permanent", async () => {
  let failCalls = [];
  const deps = (err) =>
    makeDeps({
      orderSyncExecutors: {
        AMAZON: async () => {
          throw err;
        },
      },
      failJob: async (_ctx, input) => {
        failCalls.push(input);
      },
    });

  const reauthOutcome = await dispatchClaimedSyncJob(
    fakeWorkerCtx,
    { job: fakeJob, tenantContext: fakeTenantCtx },
    deps(new DomainConflictError("Token revoked", "REAUTH_REQUIRED"))
  );
  assert.equal(reauthOutcome.status, "FAILED_PERMANENT");
  assert.equal(failCalls[0].retryable, false);

  failCalls = [];
  const permOutcome = await dispatchClaimedSyncJob(
    fakeWorkerCtx,
    { job: fakeJob, tenantContext: fakeTenantCtx },
    deps(new PermanentAmazonSyncError("Access denied", "AMAZON_SP_API_ACCESS_DENIED"))
  );
  assert.equal(permOutcome.status, "FAILED_PERMANENT");
  assert.equal(failCalls[0].retryable, false);
});

test("dispatchClaimedSyncJob ORDER_SYNC marks 429/5xx RetryableAmazonSyncError and unexpected errors as retryable", async () => {
  let failCalls = [];
  const deps = (err) =>
    makeDeps({
      orderSyncExecutors: {
        AMAZON: async () => {
          throw err;
        },
      },
      failJob: async (_ctx, input) => {
        failCalls.push(input);
      },
    });

  const throttled = await dispatchClaimedSyncJob(
    fakeWorkerCtx,
    { job: fakeJob, tenantContext: fakeTenantCtx },
    deps(new RetryableAmazonSyncError("429", "AMAZON_SP_API_THROTTLED", 5000))
  );
  assert.equal(throttled.status, "FAILED_RETRYABLE");
  assert.equal(failCalls[0].retryable, true);

  failCalls = [];
  const unexpected = await dispatchClaimedSyncJob(
    fakeWorkerCtx,
    { job: fakeJob, tenantContext: fakeTenantCtx },
    deps(new Error("socket hang up"))
  );
  assert.equal(unexpected.status, "FAILED_RETRYABLE");
  assert.equal(failCalls[0].retryable, true);
});

test("dispatchClaimedSyncJob ORDER_SYNC aborts cleanly on shutdownSignal without false completion", async () => {
  let completed = false;
  const ac = new AbortController();
  ac.abort();

  const outcome = await dispatchClaimedSyncJob(
    fakeWorkerCtx,
    { job: fakeJob, tenantContext: fakeTenantCtx },
    makeDeps({
      orderSyncExecutors: {
        AMAZON: async ({ signal }) => {
          assert.equal(signal.aborted, true);
          return { pagesFetched: 0 };
        },
      },
      completeOrderSync: async () => {
        completed = true;
      },
    }),
    ac.signal
  );
  assert.equal(outcome.status, "ABORTED_LEASE_OR_LOCK_LOST");
  assert.equal(completed, false);
});
