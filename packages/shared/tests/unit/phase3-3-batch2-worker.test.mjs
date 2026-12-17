import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as dbModule from "@oms/database";
import * as serverAuthModule from "@oms/database/server-auth";
import * as workerInternalModule from "@oms/database/worker-internal";
import { loadWorkerConfig } from "../../../../apps/worker/dist/config.js";
import { createWorkerExecutionContext } from "../../../../apps/worker/dist/context.js";
import {
  dispatchClaimedSyncJob,
  PermanentTokenRefreshError,
} from "../../../../apps/worker/dist/dispatcher.js";
import { startWorkerHealthServer } from "../../../../apps/worker/dist/health.js";
import { createWorkerLogger } from "../../../../apps/worker/dist/logger.js";
import { createWorkerRunner } from "../../../../apps/worker/dist/runner.js";
import { createWakeupSubscriber } from "../../../../apps/worker/dist/wakeup.js";
import { createWorkerSyncServiceInternal } from "../../../database/dist/services/worker-sync.service.js";
import {
  mintPlatformAdminContextViaServerAuth,
  mintTenantContextViaServerAuth,
} from "./helpers/batch1-auth-fixture.mjs";

const {
  prisma,
  enforceDatabaseTls,
  loadDatabaseCaCertificate,
  resolveDatabaseCaCertPath,
  resolvePrismaRuntimeConfig,
  ContextAuthorizationError,
  DomainConflictError,
  assertTenantContext,
  assertPlatformAdminContext,
} = dbModule;

const {
  mintInternalWorkerContext,
  assertWorkerExecutionContext,
  isWorkerExecutionContext,
  claimGlobalPendingSyncJobsForWorker,
  reapGlobalExhaustedSyncJobsForWorker,
} = workerInternalModule;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "../../../..");
const KEY_V1_HEX = crypto.randomBytes(32).toString("hex");

function collectSourceFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectSourceFiles(full));
    } else if (/\.(ts|tsx|js|mjs|cjs)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function makeSilentLogger() {
  const lines = [];
  return {
    lines,
    logger: createWorkerLogger((line) => lines.push(JSON.parse(line))),
  };
}

test("Phase 3.3 Batch 2 — Internal Worker & Cross-Tenant Job Execution Unit Suite", async (t) => {
  await t.test("1. WorkerExecutionContext provenance, OMS_WORKER_RUNTIME=1, and mutual context rejection", async (st) => {
    const prevRuntime = process.env.OMS_WORKER_RUNTIME;
    try {
      delete process.env.OMS_WORKER_RUNTIME;
      assert.throws(
        () => mintInternalWorkerContext({ workerId: "w-1" }),
        (err) => err instanceof ContextAuthorizationError && err.code === "WORKER_RUNTIME_REQUIRED"
      );

      process.env.OMS_WORKER_RUNTIME = "1";
      const workerCtx = createWorkerExecutionContext("w-1");
      assert.strictEqual(isWorkerExecutionContext(workerCtx), true);
      assert.strictEqual(assertWorkerExecutionContext(workerCtx).workerId, "w-1");

      const { tenantContext } = await mintTenantContextViaServerAuth(st, {
        userId: "usr_1",
        workspaceId: "ws_1",
      });
      const { platformAdminContext } = await mintPlatformAdminContextViaServerAuth(st, {
        userId: "usr_admin",
      });

      // Mutual context rejection
      assert.throws(
        () => assertWorkerExecutionContext(tenantContext),
        (err) => err instanceof ContextAuthorizationError && err.code === "CONTEXT_KIND_MISMATCH"
      );
      assert.throws(
        () => assertWorkerExecutionContext(platformAdminContext),
        (err) => err instanceof ContextAuthorizationError && err.code === "CONTEXT_KIND_MISMATCH"
      );
      assert.throws(
        () => assertWorkerExecutionContext(Object.freeze({ kind: "INTERNAL_WORKER", workerId: "w-1" })),
        (err) => err instanceof ContextAuthorizationError && err.code === "INVALID_CONTEXT_PROVENANCE"
      );
      assert.throws(
        () => assertTenantContext(workerCtx),
        (err) => err instanceof ContextAuthorizationError
      );
      assert.throws(
        () => assertPlatformAdminContext(workerCtx),
        (err) => err instanceof ContextAuthorizationError
      );
    } finally {
      if (prevRuntime === undefined) delete process.env.OMS_WORKER_RUNTIME;
      else process.env.OMS_WORKER_RUNTIME = prevRuntime;
    }
  });

  await t.test("2. Package export segregation & CI static import prohibition in apps/web and packages/shared", () => {
    const forbiddenPublicExports = [
      "mintInternalWorkerContext",
      "mintInternalWorkerContextInternal",
      "assertWorkerExecutionContext",
      "claimGlobalPendingSyncJobsForWorker",
      "assertTokenRefreshJobExecutableInternal",
      "heartbeatTokenRefreshJobAndLockInternal",
      "completeTokenRefreshJobAndCredentialInternal",
      "releaseUnsupportedJobClaimInternal",
      "reapGlobalExhaustedSyncJobsForWorker",
      "assertCredentialVaultConfigReadyInternal",
    ];
    for (const name of forbiddenPublicExports) {
      assert.strictEqual(name in dbModule, false, `@oms/database must not export ${name}`);
      assert.strictEqual(name in serverAuthModule, false, `@oms/database/server-auth must not export ${name}`);
    }

    const webSrcFiles = collectSourceFiles(path.join(rootDir, "apps/web/src"));
    const sharedSrcFiles = collectSourceFiles(path.join(rootDir, "packages/shared/src"));
    for (const file of [...webSrcFiles, ...sharedSrcFiles]) {
      const content = fs.readFileSync(file, "utf8");
      assert.strictEqual(
        /@oms\/database\/worker-internal|@oms\/worker|worker-internal/.test(content),
        false,
        `Forbidden worker-internal or @oms/worker import detected in ${file}`
      );
    }
  });

  await t.test("3. Worker config fails closed on missing runtime/keys and rejects pooled LISTEN URLs", () => {
    const validEnv = {
      OMS_WORKER_RUNTIME: "1",
      WORKER_DATABASE_URL: "postgresql://oms_worker_runtime:pass@localhost:6543/postgres?pgbouncer=true",
      CREDENTIAL_ENCRYPTION_ACTIVE_KEY_VERSION: "k1",
      CREDENTIAL_ENCRYPTION_KEYS: JSON.stringify({ k1: KEY_V1_HEX }),
    };

    const cfg = loadWorkerConfig(validEnv);
    assert.deepStrictEqual(cfg.enabledChannels, []);
    assert.deepStrictEqual(cfg.enabledJobTypes, ["TOKEN_REFRESH"]);
    assert.strictEqual(cfg.listenEnabled, false);
    assert.strictEqual(new URL(cfg.databaseUrl).searchParams.get("sslmode"), "verify-full");
    assert.ok(new URL(cfg.databaseUrl).searchParams.get("sslrootcert")?.endsWith("certs/prod-ca-2021.crt"));

    assert.throws(() => loadWorkerConfig({ ...validEnv, OMS_WORKER_RUNTIME: "0" }));
    assert.throws(() => loadWorkerConfig({ ...validEnv, WORKER_DATABASE_URL: "" }));
    assert.throws(() =>
      loadWorkerConfig({
        ...validEnv,
        WORKER_DATABASE_URL: undefined,
        DATABASE_URL: "postgresql://oms_web_runtime:pass@localhost:6543/postgres?pgbouncer=true",
        DIRECT_URL: "postgresql://postgres:pass@localhost:5432/postgres",
      })
    );
    assert.throws(() => loadWorkerConfig({ ...validEnv, CREDENTIAL_ENCRYPTION_KEYS: "{}" }));
    assert.throws(() =>
      loadWorkerConfig({
        ...validEnv,
        WORKER_LISTEN_ENABLED: "true",
        WORKER_WAKEUP_DATABASE_URL: "postgresql://user:pass@pooler:6543/postgres?pgbouncer=true",
      })
    );
  });

  await t.test("4. Empty supportedChannels / supportedJobTypes safely short-circuit with zero SQL", async () => {
    const prevRuntime = process.env.OMS_WORKER_RUNTIME;
    const origTx = prisma.$transaction;
    let txCalls = 0;
    prisma.$transaction = async () => {
      txCalls += 1;
      throw new Error("SQL must not run for empty supported sets");
    };
    try {
      process.env.OMS_WORKER_RUNTIME = "1";
      const workerCtx = mintInternalWorkerContext({ workerId: "w-empty" });

      assert.deepStrictEqual(
        await claimGlobalPendingSyncJobsForWorker(workerCtx, {
          workerId: "w-empty",
          supportedJobTypes: ["TOKEN_REFRESH"],
          supportedChannels: [],
        }),
        []
      );
      assert.deepStrictEqual(
        await claimGlobalPendingSyncJobsForWorker(workerCtx, {
          workerId: "w-empty",
          supportedJobTypes: [],
          supportedChannels: ["AMAZON"],
        }),
        []
      );
      assert.deepStrictEqual(
        await reapGlobalExhaustedSyncJobsForWorker(workerCtx, {
          supportedJobTypes: ["TOKEN_REFRESH"],
          supportedChannels: [],
        }),
        []
      );
      assert.strictEqual(txCalls, 0);
    } finally {
      prisma.$transaction = origTx;
      if (prevRuntime === undefined) delete process.env.OMS_WORKER_RUNTIME;
      else process.env.OMS_WORKER_RUNTIME = prevRuntime;
    }
  });

  await t.test("5. Dispatcher defensive D12 guard safely releases unsupported jobs without consuming retries", async (st) => {
    const prevRuntime = process.env.OMS_WORKER_RUNTIME;
    process.env.OMS_WORKER_RUNTIME = "1";
    try {
      const workerCtx = mintInternalWorkerContext({ workerId: "w-guard" });
      const { tenantContext } = await mintTenantContextViaServerAuth(st, {
        userId: "usr_g",
        workspaceId: "ws_g",
      });
      const { lines, logger } = makeSilentLogger();
      let releasedArgs = null;
      let failCalls = 0;

      const outcome = await dispatchClaimedSyncJob(
        workerCtx,
        {
          job: {
            id: "job_dormant_1",
            workspaceId: "ws_g",
            marketplaceAccountId: "acct_1",
            jobType: "ORDER_SYNC",
            status: "RUNNING",
            leaseGeneration: 2,
          },
          tenantContext,
        },
        {
          logger,
          enabledChannels: ["AMAZON"],
          enabledJobTypes: ["TOKEN_REFRESH"],
          leaseDurationMs: 60_000,
          oauthLockDurationMs: 60_000,
          heartbeatIntervalMs: 15_000,
          httpTimeoutMs: 15_000,
          lookupAccountChannel: async () => "AMAZON",
          releaseUnsupportedJob: async (_ctx, input) => {
            releasedArgs = input;
            return { id: input.syncJobId, status: "QUEUED" };
          },
          failJob: async () => {
            failCalls += 1;
            throw new Error("failSyncJob must not be called for unsupported jobs");
          },
        }
      );

      assert.strictEqual(outcome.status, "RELEASED_UNSUPPORTED");
      assert.deepStrictEqual(releasedArgs, {
        syncJobId: "job_dormant_1",
        workspaceId: "ws_g",
        workerId: "w-guard",
        leaseGeneration: 2,
      });
      assert.strictEqual(failCalls, 0);
      assert.ok(lines.some((l) => l.event === "WORKER_UNSUPPORTED_JOB_GUARD_ABORT"));
    } finally {
      if (prevRuntime === undefined) delete process.env.OMS_WORKER_RUNTIME;
      else process.env.OMS_WORKER_RUNTIME = prevRuntime;
    }
  });

  await t.test("6. TOKEN_REFRESH lifecycle: coordinated heartbeat, lease-loss abort, timeout, and permanent failure", async (st) => {
    const prevRuntime = process.env.OMS_WORKER_RUNTIME;
    process.env.OMS_WORKER_RUNTIME = "1";
    try {
      const workerCtx = mintInternalWorkerContext({ workerId: "w-tr" });
      const { tenantContext } = await mintTenantContextViaServerAuth(st, {
        userId: "usr_tr",
        workspaceId: "ws_tr",
      });
      const { logger } = makeSilentLogger();
      const baseJob = {
        id: "job_tr_1",
        workspaceId: "ws_tr",
        marketplaceAccountId: "acct_tr_1",
        jobType: "TOKEN_REFRESH",
        status: "RUNNING",
        leaseGeneration: 3,
      };

      // (a) Lease loss during heartbeat aborts HTTP and skips credential persistence
      let persistedAfterLoss = false;
      let abortedDuringLoss = false;
      const lossOutcome = await dispatchClaimedSyncJob(
        workerCtx,
        { job: baseJob, tenantContext },
        {
          logger,
          enabledChannels: ["AMAZON"],
          enabledJobTypes: ["TOKEN_REFRESH"],
          leaseDurationMs: 60_000,
          oauthLockDurationMs: 60_000,
          heartbeatIntervalMs: 20,
          httpTimeoutMs: 5_000,
          lookupAccountChannel: async () => "AMAZON",
          acquireOAuthLock: async () => ({ tokenRefreshGeneration: 7 }),
          assertTokenRefreshExecutable: async () => baseJob,
          heartbeatTokenRefresh: async () => {
            throw new DomainConflictError("Lease lost", "SYNC_JOB_LEASE_LOST");
          },
          releaseOAuthLock: async () => ({}),
          completeTokenRefresh: async () => {
            persistedAfterLoss = true;
            return {};
          },
          tokenRefreshExecutors: {
            AMAZON: ({ signal }) =>
              new Promise((_resolve, reject) => {
                const hold = setTimeout(() => reject(new Error("expected abort")), 2_000);
                signal.addEventListener("abort", () => {
                  clearTimeout(hold);
                  abortedDuringLoss = true;
                  reject(new Error("aborted"));
                });
              }),
          },
        }
      );
      assert.strictEqual(lossOutcome.status, "ABORTED_LEASE_OR_LOCK_LOST");
      assert.strictEqual(abortedDuringLoss, true);
      assert.strictEqual(persistedAfterLoss, false);

      // (b) Permanent failure calls failSyncJob with retryable: false
      let failRetryableFlag = null;
      const permOutcome = await dispatchClaimedSyncJob(
        workerCtx,
        { job: baseJob, tenantContext },
        {
          logger,
          enabledChannels: ["AMAZON"],
          enabledJobTypes: ["TOKEN_REFRESH"],
          leaseDurationMs: 60_000,
          oauthLockDurationMs: 60_000,
          heartbeatIntervalMs: 5_000,
          httpTimeoutMs: 5_000,
          lookupAccountChannel: async () => "AMAZON",
          acquireOAuthLock: async () => ({ tokenRefreshGeneration: 8 }),
          assertTokenRefreshExecutable: async () => baseJob,
          releaseOAuthLock: async () => ({}),
          failJob: async (_ctx, input) => {
            failRetryableFlag = input.retryable;
            return baseJob;
          },
          tokenRefreshExecutors: {
            AMAZON: async () => {
              throw new PermanentTokenRefreshError("invalid_grant: token revoked");
            },
          },
        }
      );
      assert.strictEqual(permOutcome.status, "FAILED_PERMANENT");
      assert.strictEqual(failRetryableFlag, false);

      // (c) Successful refresh completes via completeTokenRefreshJobAndCredentialInternal
      let completedPayload = null;
      const okOutcome = await dispatchClaimedSyncJob(
        workerCtx,
        { job: baseJob, tenantContext },
        {
          logger,
          enabledChannels: ["AMAZON"],
          enabledJobTypes: ["TOKEN_REFRESH"],
          leaseDurationMs: 60_000,
          oauthLockDurationMs: 60_000,
          heartbeatIntervalMs: 5_000,
          httpTimeoutMs: 5_000,
          lookupAccountChannel: async () => "AMAZON",
          acquireOAuthLock: async () => ({ tokenRefreshGeneration: 9 }),
          assertTokenRefreshExecutable: async () => baseJob,
          completeTokenRefresh: async (_ctx, input) => {
            completedPayload = input.payload;
            return {};
          },
          tokenRefreshExecutors: {
            AMAZON: async () => ({ payload: { refreshToken: "rt_new" } }),
          },
        }
      );
      assert.strictEqual(okOutcome.status, "COMPLETED");
      assert.deepStrictEqual(completedPayload, { refreshToken: "rt_new" });
    } finally {
      if (prevRuntime === undefined) delete process.env.OMS_WORKER_RUNTIME;
      else process.env.OMS_WORKER_RUNTIME = prevRuntime;
    }
  });

  await t.test("7. Wakeup subscriber reconnect/catch-up, redacted logs, health server 200->503, and runner shutdown", async () => {
    const prevRuntime = process.env.OMS_WORKER_RUNTIME;
    process.env.OMS_WORKER_RUNTIME = "1";
    try {
      const { lines, logger } = makeSilentLogger();
      logger.warn("TEST_REDACTION", {
        database_url: "postgresql://postgres:supersecret@db.host:5432/postgres",
        accessToken: "Atza|secret-access",
        error: new Error("Failed connecting to postgresql://user:pass123@host:5432/db"),
      });
      assert.strictEqual(lines[0].database_url, "[REDACTED]");
      assert.strictEqual(lines[0].accessToken, "[REDACTED]");
      assert.strictEqual(lines[0].error.message.includes("pass123"), false);

      // Mock WakeupListenClient reconnect + catch-up poll
      const handlers = new Map();
      let connectCount = 0;
      let wakeupCount = 0;
      const sub = createWakeupSubscriber({
        listenEnabled: true,
        connectionString: "postgresql://u:p@localhost:5432/db",
        logger,
        baseBackoffMs: 10,
        maxBackoffMs: 30,
        onWakeup: () => {
          wakeupCount += 1;
        },
        createClient: () => {
          connectCount += 1;
          const localHandlers = new Map();
          handlers.set(connectCount, localHandlers);
          return {
            async connect() {},
            async query() {},
            async end() {},
            on(ev, fn) {
              localHandlers.set(ev, fn);
              return this;
            },
          };
        },
      });
      await sub.start();
      assert.strictEqual(sub.isConnected(), true);
      assert.strictEqual(wakeupCount, 1); // catch-up on connect
      handlers.get(1).get("notification")({ channel: "oms_sync_wakeup", payload: "" });
      assert.strictEqual(wakeupCount, 2);
      handlers.get(1).get("end")();
      await new Promise((r) => setTimeout(r, 50));
      assert.ok(connectCount >= 2);
      assert.ok(wakeupCount >= 3);
      await sub.stop();

      // Health server 200 -> 503 on shutdown
      const workerCtx = mintInternalWorkerContext({ workerId: "w-health" });
      const cfg = loadWorkerConfig({
        OMS_WORKER_RUNTIME: "1",
        WORKER_DATABASE_URL: "postgresql://u:p@localhost:6543/db?pgbouncer=true",
        CREDENTIAL_ENCRYPTION_ACTIVE_KEY_VERSION: "k1",
        CREDENTIAL_ENCRYPTION_KEYS: JSON.stringify({ k1: KEY_V1_HEX }),
        WORKER_ID: "w-health",
      });
      const runner = createWorkerRunner({
        config: cfg,
        workerCtx,
        logger,
        wakeupSubscriber: createWakeupSubscriber({
          listenEnabled: false,
          connectionString: null,
          logger,
          onWakeup: () => {},
        }),
        claimJobs: async () => [],
      });
      const srv = await startWorkerHealthServer({
        port: 0,
        logger,
        checkDbPing: async () => true,
        getSnapshot: () => runner.getHealthState(),
      });
      try {
        const httpGet = (url) =>
          new Promise((resolve, reject) => {
            http
              .get(url, (res) => {
                let data = "";
                res.on("data", (c) => {
                  data += c;
                });
                res.on("end", () => resolve({ status: res.statusCode, body: data }));
              })
              .on("error", reject);
          });

        const resOk = await httpGet(`http://127.0.0.1:${srv.port}/healthz`);
        assert.strictEqual(resOk.status, 200, resOk.body);
        await runner.shutdown();
        assert.strictEqual(runner.getHealthState().shuttingDown, true);
        const resDown = await httpGet(`http://127.0.0.1:${srv.port}/healthz`);
        assert.strictEqual(resDown.status, 503, resDown.body);
      } finally {
        await srv.close();
      }

      // Ensure createWorkerSyncServiceInternal is constructible
      assert.strictEqual(typeof createWorkerSyncServiceInternal, "function");
    } finally {
      if (prevRuntime === undefined) delete process.env.OMS_WORKER_RUNTIME;
      else process.env.OMS_WORKER_RUNTIME = prevRuntime;
    }
  });

  await t.test("10. Least-privilege runtime role separation, User lock removal, and TLS enforcement", () => {
    // (a) Web runtime selects DATABASE_URL with sslmode=require and ignores WORKER_DATABASE_URL / DIRECT_URL
    const webCfg = resolvePrismaRuntimeConfig({
      DATABASE_URL: "postgresql://oms_web_runtime:pw@pooler.supabase.com:6543/postgres?pgbouncer=true",
      WORKER_DATABASE_URL: "postgresql://oms_worker_runtime:pw@pooler.supabase.com:6543/postgres?pgbouncer=true",
      DIRECT_URL: "postgresql://postgres:pw@pooler.supabase.com:5432/postgres",
    });
    assert.strictEqual(webCfg.mode, "web");
    const webUrl = new URL(webCfg.datasourceUrl);
    assert.strictEqual(webUrl.username, "oms_web_runtime");
    assert.strictEqual(webUrl.searchParams.get("pgbouncer"), "true");
    assert.strictEqual(webUrl.searchParams.get("sslmode"), "verify-full");
    assert.ok(webUrl.searchParams.get("sslrootcert")?.endsWith("certs/prod-ca-2021.crt"));

    // (b) Worker runtime selects WORKER_DATABASE_URL with sslmode=verify-full and fails closed if missing
    const workerCfg = resolvePrismaRuntimeConfig({
      OMS_WORKER_RUNTIME: "1",
      DATABASE_URL: "postgresql://oms_web_runtime:pw@pooler.supabase.com:6543/postgres?pgbouncer=true",
      WORKER_DATABASE_URL: "postgresql://oms_worker_runtime:pw@pooler.supabase.com:6543/postgres?pgbouncer=true",
      DIRECT_URL: "postgresql://postgres:pw@pooler.supabase.com:5432/postgres",
    });
    assert.strictEqual(workerCfg.mode, "worker");
    const workerUrl = new URL(workerCfg.datasourceUrl);
    assert.strictEqual(workerUrl.username, "oms_worker_runtime");
    assert.strictEqual(workerUrl.searchParams.get("pgbouncer"), "true");
    assert.strictEqual(workerUrl.searchParams.get("sslmode"), "verify-full");
    assert.ok(workerUrl.searchParams.get("sslrootcert")?.endsWith("certs/prod-ca-2021.crt"));

    assert.throws(
      () =>
        resolvePrismaRuntimeConfig({
          OMS_WORKER_RUNTIME: "1",
          DATABASE_URL: "postgresql://oms_web_runtime:pw@pooler.supabase.com:6543/postgres?pgbouncer=true",
          DIRECT_URL: "postgresql://postgres:pw@pooler.supabase.com:5432/postgres",
        }),
      /WORKER_DATABASE_URL is required/
    );

    // (c) Worker listener rejects DIRECT_URL fallback and enforces TLS
    assert.throws(() =>
      loadWorkerConfig({
        OMS_WORKER_RUNTIME: "1",
        WORKER_DATABASE_URL: "postgresql://oms_worker_runtime:pw@pooler:6543/postgres?pgbouncer=true",
        DIRECT_URL: "postgresql://postgres:pw@pooler:5432/postgres",
        WORKER_LISTEN_ENABLED: "true",
        CREDENTIAL_ENCRYPTION_ACTIVE_KEY_VERSION: "k1",
        CREDENTIAL_ENCRYPTION_KEYS: JSON.stringify({ k1: KEY_V1_HEX }),
      })
    );
    const listenCfg = loadWorkerConfig({
      OMS_WORKER_RUNTIME: "1",
      WORKER_DATABASE_URL: "postgresql://oms_worker_runtime:pw@pooler:6543/postgres?pgbouncer=true",
      WORKER_WAKEUP_DATABASE_URL: "postgresql://oms_worker_runtime:pw@pooler:5432/postgres",
      WORKER_LISTEN_ENABLED: "true",
      CREDENTIAL_ENCRYPTION_ACTIVE_KEY_VERSION: "k1",
      CREDENTIAL_ENCRYPTION_KEYS: JSON.stringify({ k1: KEY_V1_HEX }),
    });
    const listenUrl = new URL(listenCfg.wakeupDatabaseUrl);
    assert.strictEqual(listenUrl.username, "oms_worker_runtime");
    assert.strictEqual(listenUrl.searchParams.get("sslmode"), "verify-full");
    assert.ok(listenUrl.searchParams.get("sslrootcert")?.endsWith("certs/prod-ca-2021.crt"));

    // (d) Stronger TLS modes (verify-full) and sslrootcert are enforced even when disable/prefer is passed
    assert.strictEqual(
      new URL(enforceDatabaseTls("postgresql://u:p@h:6543/db?sslmode=verify-full")).searchParams.get("sslmode"),
      "verify-full"
    );
    assert.strictEqual(
      new URL(enforceDatabaseTls("postgresql://u:p@h:6543/db?sslmode=disable")).searchParams.get("sslmode"),
      "verify-full"
    );

    // (e) Worker locking: User FOR SHARE removed while MarketplaceAccount & MarketplaceSyncJob locks remain
    const workerSyncSrc = fs.readFileSync(
      path.join(rootDir, "packages/database/src/services/worker-sync.service.ts"),
      "utf8"
    );
    const syncJobSrc = fs.readFileSync(
      path.join(rootDir, "packages/database/src/services/sync-job.service.ts"),
      "utf8"
    );
    const wakeupSrc = fs.readFileSync(path.join(rootDir, "apps/worker/src/wakeup.ts"), "utf8");
    const workerConfigSrc = fs.readFileSync(path.join(rootDir, "apps/worker/src/config.ts"), "utf8");

    assert.doesNotMatch(workerSyncSrc, /FOR SHARE OF u/);
    assert.doesNotMatch(syncJobSrc, /FOR SHARE OF u/);
    assert.match(workerSyncSrc, /FROM "MarketplaceAccount"[\s\S]*?FOR UPDATE/);
    assert.match(workerSyncSrc, /FROM "MarketplaceSyncJob"[\s\S]*?FOR UPDATE/);
    assert.match(syncJobSrc, /FROM "MarketplaceAccount"[\s\S]*?FOR UPDATE/);
    assert.match(syncJobSrc, /FROM "MarketplaceSyncJob"[\s\S]*?FOR UPDATE/);
    assert.match(wakeupSrc, /rejectUnauthorized:\s*true/);
    assert.doesNotMatch(workerConfigSrc, /env\.DIRECT_URL/);
  });

  await t.test("11. User suspension concurrency & lock ordering (mocked tx ordering + source lock-order contract)", async (st) => {
    const prevRuntime = process.env.OMS_WORKER_RUNTIME;
    const prevKeyVer = process.env.CREDENTIAL_ENCRYPTION_ACTIVE_KEY_VERSION;
    const prevKeys = process.env.CREDENTIAL_ENCRYPTION_KEYS;
    const origTx = prisma.$transaction;
    process.env.OMS_WORKER_RUNTIME = "1";
    process.env.CREDENTIAL_ENCRYPTION_ACTIVE_KEY_VERSION = "k1";
    process.env.CREDENTIAL_ENCRYPTION_KEYS = JSON.stringify({ k1: KEY_V1_HEX });

    try {
      const adminSrc = fs.readFileSync(
        path.join(rootDir, "packages/database/src/services/admin.service.ts"),
        "utf8"
      );
      const workerSyncSrc = fs.readFileSync(
        path.join(rootDir, "packages/database/src/services/worker-sync.service.ts"),
        "utf8"
      );
      const syncJobSrc = fs.readFileSync(
        path.join(rootDir, "packages/database/src/services/sync-job.service.ts"),
        "utf8"
      );

      // Case D: No FOR SHARE / FOR UPDATE on "User" in worker paths; admin locks User -> MarketplaceAccount
      const lockFnStart = workerSyncSrc.indexOf("async function lockTokenRefreshHierarchyInTx");
      const lockFnEnd = workerSyncSrc.indexOf("function assertJobLeaseActive");
      const lockFnSrc = workerSyncSrc.slice(lockFnStart, lockFnEnd);
      assert.doesNotMatch(lockFnSrc, /FOR\s+(SHARE|UPDATE)(\s+OF\s+u)?[\s\S]*FROM\s+"Workspace"[\s\S]*FROM\s+"User"/i);
      assert.doesNotMatch(lockFnSrc, /FROM\s+"Workspace"[\s\S]*JOIN\s+"User"[\s\S]*FOR\s+(SHARE|UPDATE)/i);
      const syncExecFnStart = syncJobSrc.indexOf("async function lockAndVerifySyncJobExecutionInTx");
      const syncExecFnEnd = syncJobSrc.indexOf("export async function assertSyncJobExecutable");
      const syncExecFnSrc = syncJobSrc.slice(syncExecFnStart, syncExecFnEnd);
      assert.doesNotMatch(syncExecFnSrc, /FROM\s+"Workspace"[\s\S]*JOIN\s+"User"[\s\S]*FOR\s+(SHARE|UPDATE)/i);
      assert.doesNotMatch(syncExecFnSrc, /FOR\s+SHARE\s+OF\s+u/i);

      // Case C: lockTokenRefreshHierarchyInTx acquires MarketplaceAccount & MarketplaceSyncJob FOR UPDATE BEFORE reading User
      const acctLockIdx = lockFnSrc.indexOf('FROM "MarketplaceAccount"');
      const jobLockIdx = lockFnSrc.indexOf('FROM "MarketplaceSyncJob"');
      const userReadIdx = lockFnSrc.indexOf('INNER JOIN "User" u');
      assert.ok(acctLockIdx > 0 && jobLockIdx > acctLockIdx && userReadIdx > jobLockIdx);

      // Admin setBusinessOwnerStatusAdmin locks User FOR UPDATE, updates User, then locks workspace MarketplaceAccount FOR UPDATE
      const suspendFnStart = adminSrc.indexOf("export async function setBusinessOwnerStatusAdmin");
      const suspendFnEnd = adminSrc.indexOf("export async function listMarketplaceAccountsAdmin");
      const suspendFnSrc = adminSrc.slice(suspendFnStart, suspendFnEnd);
      const adminUserLockIdx = suspendFnSrc.indexOf('FROM "User"');
      const adminUserUpdateIdx = suspendFnSrc.indexOf("tx.user.update");
      const adminAcctLockIdx = suspendFnSrc.indexOf('FROM "MarketplaceAccount"');
      assert.ok(adminUserLockIdx > 0 && adminUserUpdateIdx > adminUserLockIdx && adminAcctLockIdx > adminUserUpdateIdx);
      assert.match(suspendFnSrc, /WHERE "workspaceId" = \$\{workspace\.id\}[\s\S]*ORDER BY "id" ASC[\s\S]*FOR UPDATE/);

      // Cases A & B (mocked simulation): verify completeTokenRefreshJobAndCredentialInternal
      // reads User status AFTER MarketplaceAccount/MarketplaceSyncJob locks and rejects SUSPENDED owner
      const queryOrder = [];
      let credentialCreated = false;
      const now = new Date();
      prisma.$transaction = async (fn) => {
        const tx = {
          marketplaceSyncJob: {
            findFirst: async () => {
              queryOrder.push("job.preflight");
              return { id: "job_susp_1", marketplaceAccountId: "acct_susp_1" };
            },
          },
          marketplaceCredential: {
            aggregate: async () => ({ _max: { version: 1 } }),
            updateMany: async () => ({ count: 0 }),
            create: async () => {
              credentialCreated = true;
              return { id: "cred_new" };
            },
          },
          auditLog: {
            create: async () => ({ id: "aud_1" }),
          },
          $queryRaw: async (strings) => {
            const sql = strings.join(" ");
            if (sql.includes('FROM "MarketplaceAccount"') && sql.includes("FOR UPDATE")) {
              queryOrder.push("account.forUpdate");
              return [
                {
                  id: "acct_susp_1",
                  workspaceId: "ws_susp_1",
                  isActive: true,
                  status: "CONNECTED",
                  tokenRefreshLockOwner: "w-1:tok",
                  tokenRefreshGeneration: 2,
                  tokenRefreshExpiresAt: new Date(now.getTime() + 60_000),
                },
              ];
            }
            if (sql.includes('FROM "MarketplaceSyncJob"') && sql.includes("FOR UPDATE")) {
              queryOrder.push("job.forUpdate");
              return [
                {
                  id: "job_susp_1",
                  workspaceId: "ws_susp_1",
                  marketplaceAccountId: "acct_susp_1",
                  jobType: "TOKEN_REFRESH",
                  status: "RUNNING",
                  lockedBy: "w-1",
                  leaseGeneration: 1,
                  leaseExpiresAt: new Date(now.getTime() + 60_000),
                },
              ];
            }
            if (sql.includes('INNER JOIN "User" u')) {
              queryOrder.push("user.selectAfterLocks");
              // Simulates Case B: suspension committed before worker obtained account lock
              return [{ role: "BUSINESS_OWNER", status: "SUSPENDED" }];
            }
            return [];
          },
          $executeRaw: async () => 1,
        };
        return fn(tx);
      };

      const { tenantContext } = await mintTenantContextViaServerAuth(st, {
        userId: "usr_susp_1",
        workspaceId: "ws_susp_1",
      });
      const svc = createWorkerSyncServiceInternal();
      await assert.rejects(
        () =>
          svc.completeTokenRefreshJobAndCredentialInternal(tenantContext, {
            syncJobId: "job_susp_1",
            workerId: "w-1",
            leaseGeneration: 1,
            lockOwner: "w-1:tok",
            tokenRefreshGeneration: 2,
            payload: {
              accessToken: "test-access-token",
              refreshToken: "test-refresh-token",
              tokenType: "bearer",
            },
            expiresAt: new Date(now.getTime() + 3_600_000),
          }),
        (err) => err instanceof ContextAuthorizationError
      );

      assert.deepStrictEqual(queryOrder, [
        "job.preflight",
        "account.forUpdate",
        "job.forUpdate",
        "user.selectAfterLocks",
      ]);
      assert.strictEqual(credentialCreated, false);
    } finally {
      prisma.$transaction = origTx;
      if (prevRuntime === undefined) delete process.env.OMS_WORKER_RUNTIME;
      else process.env.OMS_WORKER_RUNTIME = prevRuntime;
      if (prevKeyVer === undefined) delete process.env.CREDENTIAL_ENCRYPTION_ACTIVE_KEY_VERSION;
      else process.env.CREDENTIAL_ENCRYPTION_ACTIVE_KEY_VERSION = prevKeyVer;
      if (prevKeys === undefined) delete process.env.CREDENTIAL_ENCRYPTION_KEYS;
      else process.env.CREDENTIAL_ENCRYPTION_KEYS = prevKeys;
    }
  });

  await t.test("12. Supabase CA certificate trust, fail-closed missing/invalid CA, and Prisma CLI TLS preload", () => {
    // 1. CA certificate loads and validates cleanly from repository root
    const resolvedPath = resolveDatabaseCaCertPath();
    assert.ok(resolvedPath.endsWith("certs/prod-ca-2021.crt"));
    assert.ok(!resolvedPath.includes("\\"), "sslrootcert path must use forward slashes for Windows URL safety");
    const cert = loadDatabaseCaCertificate();
    assert.ok(cert.pem.includes("-----BEGIN CERTIFICATE-----"));

    // 2. Missing CA path fails closed
    assert.throws(
      () => loadDatabaseCaCertificate("certs/does-not-exist-ca.crt"),
      /missing or unreadable/
    );
    assert.throws(
      () =>
        enforceDatabaseTls(
          "postgresql://oms_worker_runtime:pw@pooler:6543/postgres?pgbouncer=true",
          "certs/does-not-exist-ca.crt"
        ),
      /missing or unreadable/
    );

    // 3. Invalid PEM fails closed
    const badCertPath = path.join(rootDir, "packages/shared/tests/unit/phase3-3-batch2-worker.test.mjs");
    assert.throws(() => loadDatabaseCaCertificate(badCertPath), /not a valid PEM certificate/);

    // 4. Worker wakeup uses CA + rejectUnauthorized: true; Prisma CLI uses tls preload
    const wakeupSrc = fs.readFileSync(path.join(rootDir, "apps/worker/src/wakeup.ts"), "utf8");
    assert.match(wakeupSrc, /loadDatabaseCaCertificate\(\)/);
    assert.match(wakeupSrc, /ssl:\s*\{\s*ca:\s*cert\.pem,\s*rejectUnauthorized:\s*true\s*\}/);

    const prismaCliSrc = fs.readFileSync(
      path.join(rootDir, "packages/database/scripts/prisma-cli.mjs"),
      "utf8"
    );
    const tlsPreloadSrc = fs.readFileSync(
      path.join(rootDir, "packages/database/scripts/prisma-tls-preload.mjs"),
      "utf8"
    );
    assert.match(prismaCliSrc, /prisma-tls-preload\.mjs/);
    assert.match(tlsPreloadSrc, /"sslmode",\s*"verify-full"/);
    assert.match(tlsPreloadSrc, /"sslrootcert",\s*certPath/);

    // 5. Resolving from apps/web cwd still finds monorepo root certs/prod-ca-2021.crt
    const originalCwd = process.cwd();
    try {
      process.chdir(path.join(rootDir, "apps/web"));
      const webCwdCertPath = resolveDatabaseCaCertPath();
      assert.equal(webCwdCertPath, resolvedPath);
      assert.ok(!webCwdCertPath.includes("/apps/web/certs/"));
    } finally {
      process.chdir(originalCwd);
    }

    // 6. Next.js config includes certs/prod-ca-2021.crt in outputFileTracingIncludes
    const nextConfigSrc = fs.readFileSync(path.join(rootDir, "apps/web/next.config.ts"), "utf8");
    assert.match(nextConfigSrc, /outputFileTracingIncludes\s*:/);
    const certIncludeMatch = nextConfigSrc.match(/["']([^"']*certs\/prod-ca-2021\.crt)["']/);
    assert.ok(certIncludeMatch, "next.config.ts must include certs/prod-ca-2021.crt in outputFileTracingIncludes");
    const resolvedIncludedCert = path.resolve(rootDir, "apps/web", certIncludeMatch[1]).replace(/\\/g, "/");
    assert.equal(resolvedIncludedCert, resolvedPath);
    assert.ok(fs.existsSync(resolvedIncludedCert), "Resolved included CA certificate must exist at monorepo root");
  });
});
