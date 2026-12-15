import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import db from "@oms/database";
import { dispatchClaimedSyncJob, PermanentTokenRefreshError } from "../../../../apps/worker/dist/dispatcher.js";
import { mintTenantContextViaServerAuth } from "./helpers/batch1-auth-fixture.mjs";

const {
  AmazonEasyShipApiError,
  ContextAuthorizationError,
  DomainConflictError,
  DomainNotFoundError,
  DomainValidationError,
  PermanentAmazonSyncError,
  PermanentAmazonTokenRefreshError,
  RetryableAmazonSyncError,
  RetryableAmazonTokenRefreshError,
  failSyncJob,
  fetchAmazonLwaAccessToken,
  refreshAmazonAccountTokenForWorker,
} = db;

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../..");

const noopLogger = {
  info() {},
  warn() {},
  error() {},
};

const fakeWorkerCtx = {
  workerId: "worker-batch1-1",
  kind: "INTERNAL_WORKER",
};

const fakeTenantCtx = {
  kind: "SYSTEM_VERIFIED_ACCOUNT",
  workspaceId: "ws_1",
  actorId: null,
  marketplaceAccountId: "acc_1",
};

function makeJob(overrides = {}) {
  return {
    id: "job_1",
    workspaceId: "ws_1",
    marketplaceAccountId: "acc_1",
    jobType: "ORDER_SYNC",
    leaseGeneration: 1,
    attempts: 1,
    maxAttempts: 5,
    ...overrides,
  };
}

function makeDeps(overrides = {}) {
  return {
    logger: noopLogger,
    enabledChannels: ["AMAZON"],
    enabledJobTypes: ["ORDER_SYNC", "SHIPMENT_SYNC", "TOKEN_REFRESH"],
    leaseDurationMs: 30_000,
    oauthLockDurationMs: 15_000,
    heartbeatIntervalMs: 10_000,
    httpTimeoutMs: 10_000,
    lookupAccountChannel: async () => "AMAZON",
    acquireOAuthLock: async () => ({ tokenRefreshGeneration: 1 }),
    releaseOAuthLock: async () => {},
    assertTokenRefreshExecutable: async () => makeJob({ jobType: "TOKEN_REFRESH" }),
    heartbeatTokenRefresh: async () => {},
    completeTokenRefresh: async () => {},
    heartbeatOrderSync: async () => {},
    completeOrderSync: async () => {},
    heartbeatShipmentSync: async () => {},
    completeShipmentSync: async () => {},
    failJob: async () => {},
    releaseUnsupportedJob: async () => {},
    ...overrides,
  };
}

test("Batch 1 Worker Dispatch: ORDER_SYNC, SHIPMENT_SYNC, TOKEN_REFRESH & unsupported guard", async (t) => {
  await t.test("1. SHIPMENT_SYNC dispatches to shipmentSyncExecutor without hitting TOKEN_REFRESH fencing", async () => {
    let oauthLockCalled = 0;
    let assertTokenRefreshCalled = 0;
    let shipmentExecCalls = 0;
    let completedSummary = null;

    const outcome = await dispatchClaimedSyncJob(
      fakeWorkerCtx,
      { job: makeJob({ jobType: "SHIPMENT_SYNC" }), tenantContext: fakeTenantCtx },
      makeDeps({
        acquireOAuthLock: async () => {
          oauthLockCalled += 1;
          return { tokenRefreshGeneration: 1 };
        },
        assertTokenRefreshExecutable: async () => {
          assertTokenRefreshCalled += 1;
          throw new DomainConflictError("SYNC_JOB_TYPE_MISMATCH", "SYNC_JOB_TYPE_MISMATCH");
        },
        shipmentSyncExecutor: async () => {
          shipmentExecCalls += 1;
          return { scheduledPackageId: "pkg_123" };
        },
        completeShipmentSync: async (_ctx, input) => {
          completedSummary = input.resultSummary;
        },
      })
    );

    assert.equal(outcome.status, "COMPLETED");
    assert.equal(shipmentExecCalls, 1);
    assert.equal(oauthLockCalled, 0);
    assert.equal(assertTokenRefreshCalled, 0);
    assert.deepEqual(completedSummary, { scheduledPackageId: "pkg_123" });
  });

  await t.test("2. ORDER_SYNC continues dispatching independently without hitting TOKEN_REFRESH fencing", async () => {
    let orderExecCalls = 0;
    let oauthLockCalled = 0;

    const outcome = await dispatchClaimedSyncJob(
      fakeWorkerCtx,
      { job: makeJob({ jobType: "ORDER_SYNC" }), tenantContext: fakeTenantCtx },
      makeDeps({
        acquireOAuthLock: async () => {
          oauthLockCalled += 1;
          return { tokenRefreshGeneration: 1 };
        },
        orderSyncExecutors: {
          AMAZON: async () => {
            orderExecCalls += 1;
            return { ordersProcessed: 3 };
          },
        },
      })
    );

    assert.equal(outcome.status, "COMPLETED");
    assert.equal(orderExecCalls, 1);
    assert.equal(oauthLockCalled, 0);
  });

  await t.test("3. TOKEN_REFRESH dispatches to tokenRefreshExecutors.AMAZON with OAuth lock & completion", async () => {
    let lockAcquired = 0;
    let preflightAsserted = 0;
    let persistedPayload = null;

    const outcome = await dispatchClaimedSyncJob(
      fakeWorkerCtx,
      { job: makeJob({ jobType: "TOKEN_REFRESH" }), tenantContext: fakeTenantCtx },
      makeDeps({
        acquireOAuthLock: async () => {
          lockAcquired += 1;
          return { tokenRefreshGeneration: 7 };
        },
        assertTokenRefreshExecutable: async () => {
          preflightAsserted += 1;
          return makeJob({ jobType: "TOKEN_REFRESH" });
        },
        tokenRefreshExecutors: {
          AMAZON: async () => ({
            payload: { refreshToken: "Atzr|rotated", marketplaceId: "A21TJRUUN4KGV" },
            expiresAt: "2026-12-15T08:00:00.000Z",
          }),
        },
        completeTokenRefresh: async (_ctx, input) => {
          persistedPayload = input;
        },
      })
    );

    assert.equal(outcome.status, "COMPLETED");
    assert.equal(lockAcquired, 1);
    assert.equal(preflightAsserted, 1);
    assert.equal(persistedPayload.tokenRefreshGeneration, 7);
    assert.equal(persistedPayload.payload.marketplaceId, "A21TJRUUN4KGV");
  });

  await t.test("4. Unsupported job types or missing executors release safely without consuming retries", async () => {
    let releaseCalls = 0;
    let failCalls = 0;

    const outcome = await dispatchClaimedSyncJob(
      fakeWorkerCtx,
      { job: makeJob({ jobType: "CATALOG_SYNC" }), tenantContext: fakeTenantCtx },
      makeDeps({
        releaseUnsupportedJob: async () => {
          releaseCalls += 1;
        },
        failJob: async () => {
          failCalls += 1;
        },
      })
    );

    assert.equal(outcome.status, "RELEASED_UNSUPPORTED");
    assert.equal(releaseCalls, 1);
    assert.equal(failCalls, 0);
  });

  await t.test("5. Worker entrypoint wires tokenRefreshExecutors.AMAZON, orderSyncExecutors.AMAZON & shipmentSyncExecutor", () => {
    const indexSrc = fs.readFileSync(path.join(REPO_ROOT, "apps/worker/src/index.ts"), "utf8");
    assert.match(indexSrc, /tokenRefreshExecutors:\s*\{[\s\S]*AMAZON:/);
    assert.match(indexSrc, /refreshAmazonAccountTokenForWorker/);
    assert.match(indexSrc, /orderSyncExecutors:\s*\{[\s\S]*AMAZON:/);
    assert.match(indexSrc, /shipmentSyncExecutor:/);
  });
});

test("Batch 1 Token Refresh Lifecycle: Credential Vault, Reauth, Rate Limits & Secret Protection", async (t) => {
  await t.test("1. Successful refresh decrypts credential, exchanges LWA token & never returns secrets/access_token", async (t) => {
    const { tenantContext } = await mintTenantContextViaServerAuth(t);
    let decryptedRowArgs = null;

    const result = await refreshAmazonAccountTokenForWorker(
      tenantContext,
      { marketplaceAccountId: "acc_amz_1" },
      {
        prismaClient: {
          marketplaceAccount: {
            findFirst: async () => ({
              id: "acc_amz_1",
              status: "CONNECTED",
              externalSellerId: "A1SELLER",
            }),
          },
          marketplaceCredential: {
            findFirst: async () => ({
              id: "cred_1",
              version: 2,
              keyVersion: "v1",
              encryptedPayload: "{\"v\":1}",
            }),
          },
        },
        decryptCredentialRow: (row) => {
          decryptedRowArgs = row;
          return {
            refreshToken: "Atzr|original-secret-refresh-token",
            sellingPartnerId: "A1SELLER",
            marketplaceId: "A21TJRUUN4KGV",
          };
        },
        getClientCredentials: () => ({
          clientId: "lwa-client-id",
          clientSecret: "super-secret-lwa-client-secret",
        }),
        fetchFn: async () =>
          new Response(
            JSON.stringify({
              access_token: "Atza|ephemeral-access-token",
              refresh_token: "Atzr|rotated-refresh-token",
              expires_in: 3600,
              token_type: "bearer",
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          ),
      }
    );

    assert.equal(decryptedRowArgs.workspaceId, "ws_1");
    assert.equal(decryptedRowArgs.version, 2);
    assert.equal(result.payload.refreshToken, "Atzr|rotated-refresh-token");
    assert.equal(result.payload.marketplaceId, "A21TJRUUN4KGV");
    assert.equal("access_token" in result.payload, false);
    assert.equal("accessToken" in result.payload, false);
    assert.ok(result.expiresAt instanceof Date);
  });

  await t.test("2. Rejects forged TenantContext cleanly", async () => {
    await assert.rejects(
      () =>
        refreshAmazonAccountTokenForWorker(
          { kind: "TENANT", workspaceId: "ws_1", actorId: "usr_1", source: "SESSION" },
          { marketplaceAccountId: "acc_1" }
        ),
      (err) => err instanceof ContextAuthorizationError
    );
  });

  await t.test("3. Refuses refresh for ERROR (REAUTH_REQUIRED) and DISCONNECTED accounts without calling LWA", async (t) => {
    const { tenantContext } = await mintTenantContextViaServerAuth(t);
    let fetchCalls = 0;

    for (const [status, expectedReason] of [
      ["ERROR", "REAUTH_REQUIRED"],
      ["DISCONNECTED", "AMAZON_ACCOUNT_NOT_CONNECTED"],
    ]) {
      await assert.rejects(
        () =>
          refreshAmazonAccountTokenForWorker(
            tenantContext,
            { marketplaceAccountId: "acc_1" },
            {
              prismaClient: {
                marketplaceAccount: {
                  findFirst: async () => ({ id: "acc_1", status, externalSellerId: "A1" }),
                },
                marketplaceCredential: {
                  findFirst: async () => null,
                },
              },
              fetchFn: async () => {
                fetchCalls += 1;
                return new Response("{}", { status: 200 });
              },
            }
          ),
        (err) => err instanceof DomainConflictError && err.reason === expectedReason
      );
    }
    assert.equal(fetchCalls, 0);
  });

  await t.test("4. LWA OAuth error classification: invalid_grant -> REAUTH_REQUIRED; invalid_client/unauthorized_client/malformed -> PermanentAmazonTokenRefreshError; 429/5xx/network -> Retryable; zero raw body leakage", async (t) => {
    const { tenantContext } = await mintTenantContextViaServerAuth(t);
    const secretBodyMarker = "Atzr|raw-body-token-leak client_secret=raw-secret-leak";
    const makeDeps = (fetchFn) => ({
      prismaClient: {
        marketplaceAccount: {
          findFirst: async () => ({ id: "acc_1", status: "CONNECTED", externalSellerId: "A1" }),
        },
        marketplaceCredential: {
          findFirst: async () => ({ id: "c1", version: 1, keyVersion: "v1", encryptedPayload: "{}" }),
        },
      },
      decryptCredentialRow: () => ({ refreshToken: "Atzr|secret" }),
      getClientCredentials: () => ({ clientId: "cid", clientSecret: "raw-secret-leak" }),
      fetchFn,
    });

    await assert.rejects(
      () =>
        refreshAmazonAccountTokenForWorker(
          tenantContext,
          { marketplaceAccountId: "acc_1" },
          makeDeps(async () => new Response('{"error":"invalid_grant"}', { status: 400 }))
        ),
      (err) => err instanceof DomainConflictError && err.reason === "REAUTH_REQUIRED"
    );

    await assert.rejects(
      () =>
        refreshAmazonAccountTokenForWorker(
          tenantContext,
          { marketplaceAccountId: "acc_1" },
          makeDeps(
            async () =>
              new Response(
                JSON.stringify({
                  error: "invalid_client",
                  error_description: secretBodyMarker,
                }),
                { status: 401 }
              )
          )
        ),
      (err) =>
        err instanceof PermanentAmazonTokenRefreshError &&
        err.code === "AMAZON_LWA_INVALID_CLIENT" &&
        !err.message.includes("raw-secret-leak") &&
        !err.message.includes("raw-body-token-leak")
    );

    await assert.rejects(
      () =>
        refreshAmazonAccountTokenForWorker(
          tenantContext,
          { marketplaceAccountId: "acc_1" },
          makeDeps(async () => new Response('{"error":"unauthorized_client"}', { status: 400 }))
        ),
      (err) =>
        err instanceof PermanentAmazonTokenRefreshError &&
        err.code === "AMAZON_LWA_UNAUTHORIZED_CLIENT"
    );

    await assert.rejects(
      () =>
        refreshAmazonAccountTokenForWorker(
          tenantContext,
          { marketplaceAccountId: "acc_1" },
          makeDeps(async () => new Response('{"error":"invalid_request"}', { status: 400 }))
        ),
      (err) =>
        err instanceof PermanentAmazonTokenRefreshError &&
        err.code === "AMAZON_LWA_INVALID_REQUEST"
    );

    await assert.rejects(
      () =>
        refreshAmazonAccountTokenForWorker(
          tenantContext,
          { marketplaceAccountId: "acc_1" },
          makeDeps(async () => new Response('{"message":"missing error code"}', { status: 400 }))
        ),
      (err) =>
        err instanceof PermanentAmazonTokenRefreshError &&
        err.code === "AMAZON_LWA_MALFORMED_ERROR_RESPONSE"
    );

    await assert.rejects(
      () =>
        refreshAmazonAccountTokenForWorker(
          tenantContext,
          { marketplaceAccountId: "acc_1" },
          makeDeps(async () => new Response(`<html>${secretBodyMarker}</html>`, { status: 401 }))
        ),
      (err) =>
        err instanceof PermanentAmazonTokenRefreshError &&
        err.code === "AMAZON_LWA_MALFORMED_ERROR_RESPONSE" &&
        !err.message.includes("raw-body-token-leak") &&
        !err.message.includes("raw-secret-leak")
    );

    await assert.rejects(
      () =>
        refreshAmazonAccountTokenForWorker(
          tenantContext,
          { marketplaceAccountId: "acc_1" },
          makeDeps(
            async () =>
              new Response(
                JSON.stringify({
                  error: "server_policy_block",
                  error_description: secretBodyMarker,
                }),
                { status: 400 }
              )
          )
        ),
      (err) =>
        err instanceof PermanentAmazonTokenRefreshError &&
        err.code === "AMAZON_LWA_OAUTH_ERROR" &&
        !err.message.includes("raw-body-token-leak")
    );

    await assert.rejects(
      () =>
        refreshAmazonAccountTokenForWorker(
          tenantContext,
          { marketplaceAccountId: "acc_1" },
          makeDeps(
            async () =>
              new Response("rate limited", {
                status: 429,
                headers: { "retry-after": "15" },
              })
          )
        ),
      (err) => err instanceof RetryableAmazonTokenRefreshError && err.retryAfterMs === 15000
    );

    await assert.rejects(
      () =>
        refreshAmazonAccountTokenForWorker(
          tenantContext,
          { marketplaceAccountId: "acc_1" },
          makeDeps(async () => new Response("upstream down", { status: 503 }))
        ),
      (err) => err instanceof RetryableAmazonTokenRefreshError
    );

    await assert.rejects(
      () =>
        refreshAmazonAccountTokenForWorker(
          tenantContext,
          { marketplaceAccountId: "acc_1" },
          makeDeps(async () => {
            throw new Error("ECONNRESET");
          })
        ),
      (err) => err instanceof RetryableAmazonTokenRefreshError
    );

    await assert.rejects(
      () =>
        refreshAmazonAccountTokenForWorker(
          tenantContext,
          { marketplaceAccountId: "acc_1" },
          makeDeps(async () => new Response("not-json", { status: 200 }))
        ),
      (err) => err instanceof RetryableAmazonTokenRefreshError
    );
  });

  await t.test("5. fetchAmazonLwaAccessToken shares consistent invalid_grant vs invalid_client/429/network classification", async () => {
    const prevId = process.env.AMAZON_LWA_CLIENT_ID;
    const prevSecret = process.env.AMAZON_LWA_CLIENT_SECRET;
    process.env.AMAZON_LWA_CLIENT_ID = "lwa-test-id";
    process.env.AMAZON_LWA_CLIENT_SECRET = "lwa-test-secret-do-not-leak";

    try {
      await assert.rejects(
        () =>
          fetchAmazonLwaAccessToken(
            "Atzr|test-refresh",
            async () => new Response('{"error":"invalid_grant"}', { status: 400 })
          ),
        (err) => err instanceof DomainConflictError && err.reason === "REAUTH_REQUIRED"
      );

      await assert.rejects(
        () =>
          fetchAmazonLwaAccessToken(
            "Atzr|test-refresh",
            async () =>
              new Response(
                JSON.stringify({
                  error: "invalid_client",
                  error_description: "lwa-test-secret-do-not-leak",
                }),
                { status: 401 }
              )
          ),
        (err) =>
          err instanceof PermanentAmazonSyncError &&
          err.code === "AMAZON_LWA_INVALID_CLIENT" &&
          !err.message.includes("lwa-test-secret-do-not-leak")
      );

      await assert.rejects(
        () =>
          fetchAmazonLwaAccessToken(
            "Atzr|test-refresh",
            async () => new Response('{"error":"unauthorized_client"}', { status: 400 })
          ),
        (err) =>
          err instanceof PermanentAmazonSyncError &&
          err.code === "AMAZON_LWA_UNAUTHORIZED_CLIENT"
      );

      await assert.rejects(
        () =>
          fetchAmazonLwaAccessToken("Atzr|test-refresh", async () => {
            throw new Error("socket hang up");
          }),
        (err) => err instanceof RetryableAmazonSyncError
      );
    } finally {
      if (prevId === undefined) delete process.env.AMAZON_LWA_CLIENT_ID;
      else process.env.AMAZON_LWA_CLIENT_ID = prevId;
      if (prevSecret === undefined) delete process.env.AMAZON_LWA_CLIENT_SECRET;
      else process.env.AMAZON_LWA_CLIENT_SECRET = prevSecret;
    }
  });
});

test("Batch 1 Reliability: Concurrency, Stale Fencing, Retries, Redaction & Reauth State Transitions", async (t) => {
  await t.test("1. Concurrent TOKEN_REFRESH blocked by OAuth lock retries safely without calling executor", async () => {
    let execCalls = 0;
    let failInputs = [];

    const outcome = await dispatchClaimedSyncJob(
      fakeWorkerCtx,
      { job: makeJob({ jobType: "TOKEN_REFRESH" }), tenantContext: fakeTenantCtx },
      makeDeps({
        acquireOAuthLock: async () => {
          throw new DomainConflictError("Lock held by another worker", "OAUTH_REFRESH_LOCK_HELD");
        },
        tokenRefreshExecutors: {
          AMAZON: async () => {
            execCalls += 1;
            return { payload: { refreshToken: "x" } };
          },
        },
        failJob: async (_ctx, input) => {
          failInputs.push(input);
        },
      })
    );

    assert.equal(outcome.status, "FAILED_RETRYABLE");
    assert.equal(execCalls, 0);
    assert.equal(failInputs[0].retryable, true);
  });

  await t.test("2. Stale TOKEN_REFRESH fenced at persistence returns ABORTED_LEASE_OR_LOCK_LOST without overwriting", async () => {
    let released = 0;
    const outcome = await dispatchClaimedSyncJob(
      fakeWorkerCtx,
      { job: makeJob({ jobType: "TOKEN_REFRESH" }), tenantContext: fakeTenantCtx },
      makeDeps({
        tokenRefreshExecutors: {
          AMAZON: async () => ({ payload: { refreshToken: "Atzr|stale" } }),
        },
        completeTokenRefresh: async () => {
          throw new DomainConflictError("Generation stale", "OAUTH_REFRESH_LOCK_LOST");
        },
        releaseOAuthLock: async () => {
          released += 1;
        },
      })
    );

    assert.equal(outcome.status, "ABORTED_LEASE_OR_LOCK_LOST");
    assert.equal(released, 1);
  });

  await t.test("3. TOKEN_REFRESH propagates REAUTH_REQUIRED permanently (markAccountError=true) and 429 retryDelayMs transiently", async () => {
    let failInputs = [];
    const reauthOutcome = await dispatchClaimedSyncJob(
      fakeWorkerCtx,
      { job: makeJob({ jobType: "TOKEN_REFRESH" }), tenantContext: fakeTenantCtx },
      makeDeps({
        tokenRefreshExecutors: {
          AMAZON: async () => {
            throw new DomainConflictError("Token revoked token=Atzr|secret_leak", "REAUTH_REQUIRED");
          },
        },
        failJob: async (_ctx, input) => {
          failInputs.push(input);
        },
      })
    );

    assert.equal(reauthOutcome.status, "FAILED_PERMANENT");
    assert.equal(failInputs[0].retryable, false);
    assert.equal(failInputs[0].markAccountError, true);
    assert.equal(failInputs[0].errorMessage.includes("Atzr|secret_leak"), false);

    failInputs = [];
    const rateLimited = await dispatchClaimedSyncJob(
      fakeWorkerCtx,
      { job: makeJob({ jobType: "TOKEN_REFRESH" }), tenantContext: fakeTenantCtx },
      makeDeps({
        tokenRefreshExecutors: {
          AMAZON: async () => {
            throw new RetryableAmazonTokenRefreshError("429", "AMAZON_LWA_RATE_LIMITED", 9000);
          },
        },
        failJob: async (_ctx, input) => {
          failInputs.push(input);
        },
      })
    );

    assert.equal(rateLimited.status, "FAILED_RETRYABLE");
    assert.equal(failInputs[0].retryable, true);
    assert.equal(failInputs[0].retryDelayMs, 9000);
    assert.equal(failInputs[0].markAccountError, false);
  });

  await t.test("4. SHIPMENT_SYNC classifies EasyShip 401 as REAUTH_REQUIRED permanent and 429/5xx as retryable", async () => {
    let failInputs = [];
    const unauth = await dispatchClaimedSyncJob(
      fakeWorkerCtx,
      { job: makeJob({ jobType: "SHIPMENT_SYNC" }), tenantContext: fakeTenantCtx },
      makeDeps({
        shipmentSyncExecutor: async () => {
          throw new AmazonEasyShipApiError("Unauthorized", { status: 401, retryable: false });
        },
        failJob: async (_ctx, input) => {
          failInputs.push(input);
        },
      })
    );
    assert.equal(unauth.status, "FAILED_PERMANENT");
    assert.equal(failInputs[0].retryable, false);
    assert.equal(failInputs[0].markAccountError, true);

    failInputs = [];
    const throttled = await dispatchClaimedSyncJob(
      fakeWorkerCtx,
      { job: makeJob({ jobType: "SHIPMENT_SYNC" }), tenantContext: fakeTenantCtx },
      makeDeps({
        shipmentSyncExecutor: async () => {
          throw new AmazonEasyShipApiError("Too Many Requests", {
            status: 429,
            retryAfterMs: 7000,
            retryable: true,
          });
        },
        failJob: async (_ctx, input) => {
          failInputs.push(input);
        },
      })
    );
    assert.equal(throttled.status, "FAILED_RETRYABLE");
    assert.equal(failInputs[0].retryable, true);
    assert.equal(failInputs[0].retryDelayMs, 7000);
  });

  await t.test("5. Shutdown signal & provider timeout handle in-flight SHIPMENT_SYNC / TOKEN_REFRESH safely", async () => {
    const controller = new AbortController();
    const shutdownOutcome = await dispatchClaimedSyncJob(
      fakeWorkerCtx,
      { job: makeJob({ jobType: "SHIPMENT_SYNC" }), tenantContext: fakeTenantCtx },
      makeDeps({
        shipmentSyncExecutor: async ({ signal }) => {
          controller.abort();
          assert.equal(signal.aborted, true);
          throw new Error("aborted");
        },
      }),
      controller.signal
    );
    assert.equal(shutdownOutcome.status, "ABORTED_LEASE_OR_LOCK_LOST");

    let failInputs = [];
    const timeoutOutcome = await dispatchClaimedSyncJob(
      fakeWorkerCtx,
      { job: makeJob({ jobType: "TOKEN_REFRESH" }), tenantContext: fakeTenantCtx },
      makeDeps({
        httpTimeoutMs: 15,
        tokenRefreshExecutors: {
          AMAZON: async ({ signal }) =>
            new Promise((_resolve, reject) => {
              const keepAlive = setTimeout(() => {
                reject(new Error("fallback"));
              }, 500);
              signal.addEventListener("abort", () => {
                clearTimeout(keepAlive);
                reject(new PermanentTokenRefreshError("should still retry on timeout"));
              });
            }),
        },
        failJob: async (_ctx, input) => {
          failInputs.push(input);
        },
      })
    );
    assert.equal(timeoutOutcome.status, "FAILED_RETRYABLE");
    assert.equal(failInputs[0].retryable, true);
  });

  await t.test("6. failSyncJob updates MarketplaceAccount status to ERROR when markAccountError=true and preserves CONNECTED on retries", async (t) => {
    const { tenantContext } = await mintTenantContextViaServerAuth(t);
    const { prisma } = db;
    const origTx = prisma.$transaction;

    const accountUpdateCalls = [];
    const accountUpdateManyCalls = [];
    let currentAttempts = 1;
    let currentMaxAttempts = 5;

    prisma.$transaction = async (fn) => {
      const tx = {
        $queryRaw: async (strings) => {
          const sql = strings.join(" ");
          if (sql.includes("SELECT *") && sql.includes('FROM "MarketplaceSyncJob"')) {
            return [
              {
                id: "job_1",
                workspaceId: tenantContext.workspaceId,
                marketplaceAccountId: "acc_1",
                jobType: "TOKEN_REFRESH",
                status: "RUNNING",
                attempts: currentAttempts,
                maxAttempts: currentMaxAttempts,
                leaseGeneration: 1,
                lockedBy: "worker-1",
                leaseExpiresAt: new Date(Date.now() + 60_000),
              },
            ];
          }
          if (sql.includes("UPDATE \"MarketplaceSyncJob\"")) {
            const isFailed = sql.includes("\"status\" = 'FAILED'");
            return [
              {
                id: "job_1",
                workspaceId: tenantContext.workspaceId,
                marketplaceAccountId: "acc_1",
                jobType: "TOKEN_REFRESH",
                status: isFailed ? "FAILED" : "QUEUED",
                attempts: currentAttempts,
                maxAttempts: currentMaxAttempts,
                leaseGeneration: 2,
                lastError: "err",
              },
            ];
          }
          return [];
        },
        marketplaceAccount: {
          update: async (args) => {
            accountUpdateCalls.push(args);
            return {};
          },
          updateMany: async (args) => {
            accountUpdateManyCalls.push(args);
            return { count: 1 };
          },
        },
        auditLog: {
          create: async () => ({ id: "aud_1" }),
        },
      };
      return fn(tx);
    };

    try {
      // Transient retry keeps account CONNECTED
      const retryRes = await failSyncJob(tenantContext, {
        syncJobId: "job_1",
        workerId: "worker-1",
        leaseGeneration: 1,
        retryable: true,
        errorMessage: "Temporary 503",
      });
      assert.equal(retryRes.status, "QUEUED");
      assert.equal(accountUpdateCalls.length, 0);
      assert.equal(accountUpdateManyCalls.length, 0);

      // Permanent REAUTH_REQUIRED marks account ERROR (never revives DISCONNECTED)
      const reauthRes = await failSyncJob(tenantContext, {
        syncJobId: "job_1",
        workerId: "worker-1",
        leaseGeneration: 1,
        retryable: false,
        markAccountError: true,
        errorMessage: "REAUTH_REQUIRED",
      });
      assert.equal(reauthRes.status, "FAILED");
      assert.equal(accountUpdateManyCalls.length, 1);
      assert.equal(accountUpdateManyCalls[0].data.status, "ERROR");
      assert.deepEqual(accountUpdateManyCalls[0].where.status, { not: "DISCONNECTED" });

      // Retry exhaustion without markAccountError preserves CONNECTED (never sets ERROR)
      currentAttempts = 5;
      currentMaxAttempts = 5;
      const exhaustedRes = await failSyncJob(tenantContext, {
        syncJobId: "job_1",
        workerId: "worker-1",
        leaseGeneration: 1,
        retryable: true,
        errorMessage: "Exhausted 503 retries",
      });
      assert.equal(exhaustedRes.status, "FAILED");
      assert.equal(accountUpdateCalls.length, 1);
      assert.equal("status" in accountUpdateCalls[0].data, false);
    } finally {
      prisma.$transaction = origTx;
    }
  });

  await t.test("7. Dispatcher marks invalid_client/unauthorized_client/invalid_request permanent with markAccountError=false", async () => {
    for (const err of [
      new PermanentAmazonTokenRefreshError("App invalid_client", "AMAZON_LWA_INVALID_CLIENT"),
      new PermanentAmazonTokenRefreshError("App unauthorized_client", "AMAZON_LWA_UNAUTHORIZED_CLIENT"),
      new PermanentAmazonTokenRefreshError("Bad request", "AMAZON_LWA_INVALID_REQUEST"),
      new PermanentAmazonSyncError("Orders invalid_client", "AMAZON_LWA_INVALID_CLIENT"),
    ]) {
      const failInputs = [];
      const outcome = await dispatchClaimedSyncJob(
        fakeWorkerCtx,
        {
          job: makeJob({
            jobType: err instanceof PermanentAmazonSyncError ? "ORDER_SYNC" : "TOKEN_REFRESH",
          }),
          tenantContext: fakeTenantCtx,
        },
        makeDeps({
          orderSyncExecutors: {
            AMAZON: async () => {
              throw err;
            },
          },
          tokenRefreshExecutors: {
            AMAZON: async () => {
              throw err;
            },
          },
          failJob: async (_ctx, input) => {
            failInputs.push(input);
          },
        })
      );
      assert.equal(outcome.status, "FAILED_PERMANENT");
      assert.equal(failInputs[0].retryable, false);
      assert.equal(failInputs[0].markAccountError, false);
    }
  });
});
