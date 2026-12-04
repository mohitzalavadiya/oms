import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as dbModule from "@oms/database";
import * as workerInternalModule from "@oms/database/worker-internal";
import { validateCredentialKeyRing } from "../../../database/dist/security/key-ring.js";
import {
  createCredentialVault,
  createLocalCredentialCipherProvider,
} from "../../../database/dist/security/credential-vault.js";
import { createWorkerSyncServiceInternal } from "../../../database/dist/services/worker-sync.service.js";
import { dispatchClaimedSyncJob } from "../../../../apps/worker/dist/dispatcher.js";
import { createWorkerLogger } from "../../../../apps/worker/dist/logger.js";
import { assertLiveSafetyPreflight, printLiveTestNotice } from "./safety-guard.mjs";

const { prisma, DomainConflictError, acquireTokenRefreshLock } = dbModule;
const {
  mintInternalWorkerContext,
  claimGlobalPendingSyncJobsForWorker,
  releaseUnsupportedJobClaimInternal,
  reapGlobalExhaustedSyncJobsForWorker,
  heartbeatTokenRefreshJobAndLockInternal,
} = workerInternalModule;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "../../../..");

if (typeof process.loadEnvFile === "function") {
  try {
    process.loadEnvFile(path.join(rootDir, ".env"));
  } catch {
    try {
      process.loadEnvFile(".env");
    } catch {}
  }
}

const safetyMeta = assertLiveSafetyPreflight(process.env);
printLiveTestNotice(safetyMeta);

const KEY_V1_HEX = crypto.randomBytes(32).toString("hex");

async function captureBaselineCounts() {
  const [
    users,
    workspaces,
    auditLogs,
    marketplaceAccounts,
    marketplaceCredentials,
    marketplaceSyncJobs,
  ] = await Promise.all([
    prisma.user.count(),
    prisma.workspace.count(),
    prisma.auditLog.count(),
    prisma.marketplaceAccount.count(),
    prisma.marketplaceCredential.count(),
    prisma.marketplaceSyncJob.count(),
  ]);
  return {
    users,
    workspaces,
    auditLogs,
    marketplaceAccounts,
    marketplaceCredentials,
    marketplaceSyncJobs,
  };
}

test("Phase 3.3 Batch 2 — Live PostgreSQL Internal Worker & Cross-Tenant Job Integration", async (t) => {
  const prevRuntime = process.env.OMS_WORKER_RUNTIME;
  process.env.OMS_WORKER_RUNTIME = "1";

  const runId = `p33b2_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
  const baseline = await captureBaselineCounts();
  const createdWorkspaceIds = [];
  const createdUserIds = [];

  t.after(async () => {
    try {
      if (createdWorkspaceIds.length > 0) {
        await prisma.auditLog.deleteMany({
          where: { workspaceId: { in: createdWorkspaceIds } },
        });
        await prisma.marketplaceSyncJob.deleteMany({
          where: { workspaceId: { in: createdWorkspaceIds } },
        });
        await prisma.marketplaceCredential.deleteMany({
          where: { workspaceId: { in: createdWorkspaceIds } },
        });
        await prisma.marketplaceAccount.deleteMany({
          where: { workspaceId: { in: createdWorkspaceIds } },
        });
        await prisma.workspace.deleteMany({
          where: { id: { in: createdWorkspaceIds } },
        });
      }
      if (createdUserIds.length > 0) {
        await prisma.auditLog.deleteMany({
          where: { actorId: { in: createdUserIds } },
        });
        await prisma.user.deleteMany({
          where: { id: { in: createdUserIds } },
        });
      }
      const afterCounts = await captureBaselineCounts();
      assert.deepStrictEqual(
        afterCounts,
        baseline,
        "Live DB must return to exact baseline row counts after Batch 2 integration test"
      );
    } finally {
      if (prevRuntime === undefined) delete process.env.OMS_WORKER_RUNTIME;
      else process.env.OMS_WORKER_RUNTIME = prevRuntime;
      await prisma.$disconnect();
    }
  });

  const userA = await prisma.user.create({
    data: {
      authUserId: `auth_a_${runId}`,
      fullName: `Worker Owner A ${runId}`,
      email: `worker-a-${runId}@example.test`,
      role: "BUSINESS_OWNER",
      status: "ACTIVE",
    },
  });
  createdUserIds.push(userA.id);

  const wsA = await prisma.workspace.create({
    data: {
      name: `Worker Workspace A ${runId}`,
      ownerId: userA.id,
      currency: "INR",
      timezone: "Asia/Kolkata",
      dateFormat: "DD/MM/YYYY",
    },
  });
  createdWorkspaceIds.push(wsA.id);

  const userB = await prisma.user.create({
    data: {
      authUserId: `auth_b_${runId}`,
      fullName: `Worker Owner B ${runId}`,
      email: `worker-b-${runId}@example.test`,
      role: "BUSINESS_OWNER",
      status: "ACTIVE",
    },
  });
  createdUserIds.push(userB.id);

  const wsB = await prisma.workspace.create({
    data: {
      name: `Worker Workspace B ${runId}`,
      ownerId: userB.id,
      currency: "INR",
      timezone: "Asia/Kolkata",
      dateFormat: "DD/MM/YYYY",
    },
  });
  createdWorkspaceIds.push(wsB.id);

  const sentinelLastSyncedAt = new Date("2026-11-15T10:20:30.000Z");

  // Account A: status=ERROR, syncEnabled=false (eligible for TOKEN_REFRESH, ineligible for outbound sync)
  const acctA = await prisma.marketplaceAccount.create({
    data: {
      workspaceId: wsA.id,
      channel: "AMAZON",
      displayName: `AMZ Error Refresh ${runId}`,
      externalSellerId: `amz_a_${runId}`,
      status: "ERROR",
      isActive: true,
      syncEnabled: false,
      lastSyncedAt: sentinelLastSyncedAt,
    },
  });

  // Account B: status=CONNECTED, syncEnabled=true
  const acctB = await prisma.marketplaceAccount.create({
    data: {
      workspaceId: wsB.id,
      channel: "FLIPKART",
      displayName: `FK Connected ${runId}`,
      externalSellerId: `fk_b_${runId}`,
      status: "CONNECTED",
      isActive: true,
      syncEnabled: true,
    },
  });

  // Account C: status=DISCONNECTED (must NEVER be claimed for TOKEN_REFRESH)
  const acctDisconnected = await prisma.marketplaceAccount.create({
    data: {
      workspaceId: wsB.id,
      channel: "AMAZON",
      displayName: `AMZ Disconnected ${runId}`,
      externalSellerId: `amz_disc_${runId}`,
      status: "DISCONNECTED",
      isActive: true,
      syncEnabled: false,
    },
  });

  const jobRefreshA = await prisma.marketplaceSyncJob.create({
    data: {
      workspaceId: wsA.id,
      marketplaceAccountId: acctA.id,
      jobType: "TOKEN_REFRESH",
      status: "QUEUED",
      scheduledAt: new Date(Date.now() - 5_000),
      maxAttempts: 3,
    },
  });

  const jobRefreshB = await prisma.marketplaceSyncJob.create({
    data: {
      workspaceId: wsB.id,
      marketplaceAccountId: acctB.id,
      jobType: "TOKEN_REFRESH",
      status: "QUEUED",
      scheduledAt: new Date(Date.now() - 4_000),
      maxAttempts: 3,
    },
  });

  const jobDormantOrder = await prisma.marketplaceSyncJob.create({
    data: {
      workspaceId: wsB.id,
      marketplaceAccountId: acctB.id,
      jobType: "ORDER_SYNC",
      status: "QUEUED",
      scheduledAt: new Date(Date.now() - 10_000),
      maxAttempts: 3,
    },
  });

  const jobDisconnectedRefresh = await prisma.marketplaceSyncJob.create({
    data: {
      workspaceId: wsB.id,
      marketplaceAccountId: acctDisconnected.id,
      jobType: "TOKEN_REFRESH",
      status: "QUEUED",
      scheduledAt: new Date(Date.now() - 10_000),
      maxAttempts: 3,
    },
  });

  const workerCtx1 = mintInternalWorkerContext({ workerId: `w1_${runId}` });
  const workerCtx2 = mintInternalWorkerContext({ workerId: `w2_${runId}` });

  await t.test("1. Empty supported sets return [] and leave all jobs QUEUED", async () => {
    const emptyRes = await claimGlobalPendingSyncJobsForWorker(workerCtx1, {
      workerId: workerCtx1.workerId,
      supportedJobTypes: ["TOKEN_REFRESH"],
      supportedChannels: [],
    });
    assert.deepStrictEqual(emptyRes, []);

    const dormantCheck = await prisma.marketplaceSyncJob.findUnique({
      where: { id: jobDormantOrder.id },
    });
    assert.strictEqual(dormantCheck.status, "QUEUED");
  });

  let claimedA = null;
  let claimedB = null;

  await t.test("2. Concurrent cross-tenant SKIP LOCKED claim respects channel/jobType/eligibility and leaves dormant ORDER_SYNC QUEUED", async () => {
    const [batch1, batch2] = await Promise.all([
      claimGlobalPendingSyncJobsForWorker(workerCtx1, {
        workerId: workerCtx1.workerId,
        supportedJobTypes: ["TOKEN_REFRESH"],
        supportedChannels: ["AMAZON", "FLIPKART"],
        limit: 1,
      }),
      claimGlobalPendingSyncJobsForWorker(workerCtx2, {
        workerId: workerCtx2.workerId,
        supportedJobTypes: ["TOKEN_REFRESH"],
        supportedChannels: ["AMAZON", "FLIPKART"],
        limit: 1,
      }),
    ]);

    const allClaimed = [...batch1, ...batch2];
    assert.strictEqual(allClaimed.length, 2);
    const ids = new Set(allClaimed.map((c) => c.job.id));
    assert.ok(ids.has(jobRefreshA.id));
    assert.ok(ids.has(jobRefreshB.id));
    assert.strictEqual(ids.has(jobDormantOrder.id), false);
    assert.strictEqual(ids.has(jobDisconnectedRefresh.id), false);

    claimedA = allClaimed.find((c) => c.job.id === jobRefreshA.id);
    claimedB = allClaimed.find((c) => c.job.id === jobRefreshB.id);
    assert.strictEqual(claimedA.tenantContext.workspaceId, wsA.id);
    assert.strictEqual(claimedA.tenantContext.source, "SYSTEM_VERIFIED_ACCOUNT");
    assert.strictEqual(claimedB.tenantContext.workspaceId, wsB.id);

    const dormantAfter = await prisma.marketplaceSyncJob.findUnique({
      where: { id: jobDormantOrder.id },
    });
    assert.strictEqual(dormantAfter.status, "QUEUED");
    assert.strictEqual(dormantAfter.attempts, 0);
  });

  await t.test("3. Defensive fenced release restores job to QUEUED without consuming retries, and rejects stale lease", async () => {
    const releasedB = await releaseUnsupportedJobClaimInternal(
      claimedB.job.lockedBy === workerCtx1.workerId ? workerCtx1 : workerCtx2,
      {
        syncJobId: claimedB.job.id,
        workspaceId: wsB.id,
        workerId: claimedB.job.lockedBy,
        leaseGeneration: claimedB.job.leaseGeneration,
      }
    );
    assert.strictEqual(releasedB.status, "QUEUED");
    assert.strictEqual(releasedB.lockedBy, null);
    assert.strictEqual(releasedB.attempts, 0);
    assert.strictEqual(releasedB.leaseGeneration, claimedB.job.leaseGeneration + 1);

    await assert.rejects(
      () =>
        releaseUnsupportedJobClaimInternal(
          claimedB.job.lockedBy === workerCtx1.workerId ? workerCtx1 : workerCtx2,
          {
            syncJobId: claimedB.job.id,
            workspaceId: wsB.id,
            workerId: claimedB.job.lockedBy,
            leaseGeneration: claimedB.job.leaseGeneration,
          }
        ),
      (err) => err instanceof DomainConflictError && err.reason === "SYNC_JOB_LEASE_LOST"
    );
  });

  await t.test("4. Dedicated TOKEN_REFRESH lifecycle: coordinated heartbeat, encrypted persistence, ERROR->CONNECTED, and lastSyncedAt untouched", async () => {
    const activeRing = validateCredentialKeyRing({
      activeKeyVersion: "k1",
      rawKeys: { k1: KEY_V1_HEX },
    });
    const workerSyncSvc = createWorkerSyncServiceInternal({
      getCipherProvider: () => createLocalCredentialCipherProvider(activeRing),
    });

    const owningCtx =
      claimedA.job.lockedBy === workerCtx1.workerId ? workerCtx1 : workerCtx2;
    const logger = createWorkerLogger(() => {});

    let sawHeartbeat = false;
    const outcome = await dispatchClaimedSyncJob(
      owningCtx,
      claimedA,
      {
        logger,
        enabledChannels: ["AMAZON"],
        enabledJobTypes: ["TOKEN_REFRESH"],
        leaseDurationMs: 60_000,
        oauthLockDurationMs: 60_000,
        heartbeatIntervalMs: 30,
        httpTimeoutMs: 5_000,
        completeTokenRefresh: workerSyncSvc.completeTokenRefreshJobAndCredentialInternal,
        heartbeatTokenRefresh: async (ctx, input) => {
          sawHeartbeat = true;
          return heartbeatTokenRefreshJobAndLockInternal(ctx, input);
        },
        tokenRefreshExecutors: {
          AMAZON: async ({ signal }) => {
            await new Promise((r) => setTimeout(r, 80));
            assert.strictEqual(signal.aborted, false);
            return {
              payload: {
                refreshToken: `rt_refreshed_${runId}`,
                accessToken: `at_refreshed_${runId}`,
              },
              expiresAt: new Date(Date.now() + 3_600_000),
            };
          },
        },
      }
    );

    assert.strictEqual(outcome.status, "COMPLETED");
    assert.strictEqual(sawHeartbeat, true);

    const updatedAcctA = await prisma.marketplaceAccount.findUnique({
      where: { id: acctA.id },
    });
    assert.strictEqual(updatedAcctA.status, "CONNECTED");
    assert.strictEqual(updatedAcctA.tokenRefreshLockOwner, null);
    assert.strictEqual(
      updatedAcctA.lastSyncedAt.toISOString(),
      sentinelLastSyncedAt.toISOString(),
      "TOKEN_REFRESH must NEVER modify lastSyncedAt"
    );

    const updatedJobA = await prisma.marketplaceSyncJob.findUnique({
      where: { id: jobRefreshA.id },
    });
    assert.strictEqual(updatedJobA.status, "COMPLETED");
    assert.strictEqual(updatedJobA.leaseGeneration, claimedA.job.leaseGeneration + 1);

    const storedCred = await prisma.marketplaceCredential.findFirst({
      where: { marketplaceAccountId: acctA.id, isActive: true },
    });
    assert.ok(storedCred);
    const vault = createCredentialVault(createLocalCredentialCipherProvider(activeRing));
    assert.deepStrictEqual(vault.decryptCredentialRow(storedCred), {
      refreshToken: `rt_refreshed_${runId}`,
      accessToken: `at_refreshed_${runId}`,
    });
  });

  await t.test("5. Reaper transitions only supported exhausted RUNNING jobs and preserves dormant ORDER_SYNC", async () => {
    const expiredTokenJob = await prisma.marketplaceSyncJob.update({
      where: { id: jobRefreshB.id },
      data: {
        status: "RUNNING",
        lockedBy: "crashed-worker",
        leaseExpiresAt: new Date(Date.now() - 5_000),
        attempts: 3,
        maxAttempts: 3,
      },
    });
    const expiredDormantJob = await prisma.marketplaceSyncJob.update({
      where: { id: jobDormantOrder.id },
      data: {
        status: "RUNNING",
        lockedBy: "anomalous-worker",
        leaseExpiresAt: new Date(Date.now() - 5_000),
        attempts: 3,
        maxAttempts: 3,
      },
    });

    const reaped = await reapGlobalExhaustedSyncJobsForWorker(workerCtx1, {
      supportedJobTypes: ["TOKEN_REFRESH"],
      supportedChannels: ["FLIPKART"],
    });

    const reapedIds = new Set(reaped.map((r) => r.id));
    assert.ok(reapedIds.has(expiredTokenJob.id));
    assert.strictEqual(reapedIds.has(expiredDormantJob.id), false);

    const dormantAfterReap = await prisma.marketplaceSyncJob.findUnique({
      where: { id: expiredDormantJob.id },
    });
    assert.strictEqual(dormantAfterReap.status, "RUNNING");
  });

  await t.test("6. Live PostgreSQL dual-fence race: stale Worker A (both/partial fences) cannot mutate Worker B or credentials", async () => {
    const activeRing = validateCredentialKeyRing({
      activeKeyVersion: "k1",
      rawKeys: { k1: KEY_V1_HEX },
    });
    const vault = createCredentialVault(createLocalCredentialCipherProvider(activeRing));
    const workerSyncSvc = createWorkerSyncServiceInternal({
      getCipherProvider: () => createLocalCredentialCipherProvider(activeRing),
    });

    const sentinelRaceLastSyncedAt = new Date("2026-11-20T08:15:00.000Z");
    const acctRace = await prisma.marketplaceAccount.create({
      data: {
        workspaceId: wsA.id,
        channel: "AMAZON",
        displayName: `AMZ Race ${runId}`,
        externalSellerId: `amz_race_${runId}`,
        status: "ERROR",
        isActive: true,
        syncEnabled: false,
        lastSyncedAt: sentinelRaceLastSyncedAt,
      },
    });

    const sealedV1 = vault.encryptForCredential({
      workspaceId: wsA.id,
      marketplaceAccountId: acctRace.id,
      credentialVersion: 1,
      payload: { refreshToken: `rt_initial_v1_${runId}` },
    });
    const credV1 = await prisma.marketplaceCredential.create({
      data: {
        workspaceId: wsA.id,
        marketplaceAccountId: acctRace.id,
        version: 1,
        isActive: true,
        encryptedPayload: sealedV1.encryptedPayload,
        keyVersion: sealedV1.keyVersion,
      },
    });

    const jobRace = await prisma.marketplaceSyncJob.create({
      data: {
        workspaceId: wsA.id,
        marketplaceAccountId: acctRace.id,
        jobType: "TOKEN_REFRESH",
        status: "QUEUED",
        scheduledAt: new Date(Date.now() - 20_000),
        maxAttempts: 5,
      },
    });

    // Worker A claims jobRace and acquires OAuth refresh lock
    const claimedListA = await claimGlobalPendingSyncJobsForWorker(workerCtx1, {
      workerId: workerCtx1.workerId,
      supportedJobTypes: ["TOKEN_REFRESH"],
      supportedChannels: ["AMAZON"],
      limit: 5,
    });
    const claimedRaceA = claimedListA.find((c) => c.job.id === jobRace.id);
    assert.ok(claimedRaceA, "Worker A must claim jobRace");
    const leaseGenA = claimedRaceA.job.leaseGeneration;
    const lockOwnerA = `worker:${workerCtx1.workerId}:job:${jobRace.id}:gen:${leaseGenA}`;
    const lockA = await acquireTokenRefreshLock(claimedRaceA.tenantContext, {
      marketplaceAccountId: acctRace.id,
      lockOwner: lockOwnerA,
      lockDurationMs: 60_000,
    });
    const oauthGenA = lockA.tokenRefreshGeneration;

    // Controlled deterministic expiry of both Worker A's job lease and OAuth lock
    const expiredAt = new Date(Date.now() - 10_000);
    await prisma.marketplaceSyncJob.update({
      where: { id: jobRace.id },
      data: { leaseExpiresAt: expiredAt },
    });
    await prisma.marketplaceAccount.update({
      where: { id: acctRace.id },
      data: { tokenRefreshExpiresAt: expiredAt },
    });

    // Worker B steals/reclaims expired jobRace and acquires new OAuth refresh lock
    const claimedListB = await claimGlobalPendingSyncJobsForWorker(workerCtx2, {
      workerId: workerCtx2.workerId,
      supportedJobTypes: ["TOKEN_REFRESH"],
      supportedChannels: ["AMAZON"],
      limit: 5,
    });
    const claimedRaceB = claimedListB.find((c) => c.job.id === jobRace.id);
    assert.ok(claimedRaceB, "Worker B must reclaim expired jobRace");
    const leaseGenB = claimedRaceB.job.leaseGeneration;
    assert.ok(leaseGenB > leaseGenA);
    const lockOwnerB = `worker:${workerCtx2.workerId}:job:${jobRace.id}:gen:${leaseGenB}`;
    const lockB = await acquireTokenRefreshLock(claimedRaceB.tenantContext, {
      marketplaceAccountId: acctRace.id,
      lockOwner: lockOwnerB,
      lockDurationMs: 60_000,
    });
    const oauthGenB = lockB.tokenRefreshGeneration;
    assert.ok(oauthGenB > oauthGenA);

    // Capture exact DB snapshot before stale completion attempts
    const snapshotBefore = {
      creds: await prisma.marketplaceCredential.findMany({
        where: { marketplaceAccountId: acctRace.id },
        orderBy: { version: "asc" },
      }),
      acct: await prisma.marketplaceAccount.findUnique({ where: { id: acctRace.id } }),
      job: await prisma.marketplaceSyncJob.findUnique({ where: { id: jobRace.id } }),
      auditCount: await prisma.auditLog.count({ where: { workspaceId: wsA.id } }),
    };

    const assertStateUnchanged = async (label) => {
      const credsAfter = await prisma.marketplaceCredential.findMany({
        where: { marketplaceAccountId: acctRace.id },
        orderBy: { version: "asc" },
      });
      assert.strictEqual(credsAfter.length, 1, `${label}: no new credential row`);
      assert.strictEqual(credsAfter[0].id, credV1.id);
      assert.strictEqual(credsAfter[0].encryptedPayload, snapshotBefore.creds[0].encryptedPayload);
      assert.strictEqual(credsAfter[0].version, 1);
      assert.strictEqual(credsAfter[0].keyVersion, "k1");
      assert.strictEqual(credsAfter[0].isActive, true);
      assert.strictEqual(credsAfter[0].revokedAt, null);

      const acctAfter = await prisma.marketplaceAccount.findUnique({ where: { id: acctRace.id } });
      assert.strictEqual(acctAfter.status, "ERROR");
      assert.strictEqual(acctAfter.tokenRefreshLockOwner, lockOwnerB);
      assert.strictEqual(acctAfter.tokenRefreshGeneration, oauthGenB);
      assert.strictEqual(
        acctAfter.lastSyncedAt.toISOString(),
        sentinelRaceLastSyncedAt.toISOString()
      );

      const jobAfter = await prisma.marketplaceSyncJob.findUnique({ where: { id: jobRace.id } });
      assert.strictEqual(jobAfter.status, "RUNNING");
      assert.strictEqual(jobAfter.lockedBy, workerCtx2.workerId);
      assert.strictEqual(jobAfter.leaseGeneration, leaseGenB);

      const auditCountAfter = await prisma.auditLog.count({ where: { workspaceId: wsA.id } });
      assert.strictEqual(auditCountAfter, snapshotBefore.auditCount, `${label}: no audit mutation`);
    };

    // (A) Stale Worker A (both stale job lease and stale OAuth lock) -> SYNC_JOB_LEASE_LOST
    await assert.rejects(
      () =>
        workerSyncSvc.completeTokenRefreshJobAndCredentialInternal(claimedRaceA.tenantContext, {
          syncJobId: jobRace.id,
          workerId: workerCtx1.workerId,
          leaseGeneration: leaseGenA,
          lockOwner: lockOwnerA,
          tokenRefreshGeneration: oauthGenA,
          payload: { refreshToken: `stale_both_${runId}` },
        }),
      (err) => err instanceof DomainConflictError && err.reason === "SYNC_JOB_LEASE_LOST"
    );
    await assertStateUnchanged("Case A (both stale)");

    // (B) Partial fence: valid Worker B job lease + stale Worker A OAuth lock -> OAUTH_REFRESH_LOCK_LOST
    await assert.rejects(
      () =>
        workerSyncSvc.completeTokenRefreshJobAndCredentialInternal(claimedRaceB.tenantContext, {
          syncJobId: jobRace.id,
          workerId: workerCtx2.workerId,
          leaseGeneration: leaseGenB,
          lockOwner: lockOwnerA,
          tokenRefreshGeneration: oauthGenA,
          payload: { refreshToken: `stale_oauth_${runId}` },
        }),
      (err) => err instanceof DomainConflictError && err.reason === "OAUTH_REFRESH_LOCK_LOST"
    );
    await assertStateUnchanged("Case B (stale OAuth lock)");

    // (C) Partial fence: stale Worker A job lease + valid Worker B OAuth lock -> SYNC_JOB_LEASE_LOST
    await assert.rejects(
      () =>
        workerSyncSvc.completeTokenRefreshJobAndCredentialInternal(claimedRaceA.tenantContext, {
          syncJobId: jobRace.id,
          workerId: workerCtx1.workerId,
          leaseGeneration: leaseGenA,
          lockOwner: lockOwnerB,
          tokenRefreshGeneration: oauthGenB,
          payload: { refreshToken: `stale_lease_${runId}` },
        }),
      (err) => err instanceof DomainConflictError && err.reason === "SYNC_JOB_LEASE_LOST"
    );
    await assertStateUnchanged("Case C (stale job lease)");

    // Worker B completes cleanly with valid dual ownership
    const completedB = await workerSyncSvc.completeTokenRefreshJobAndCredentialInternal(
      claimedRaceB.tenantContext,
      {
        syncJobId: jobRace.id,
        workerId: workerCtx2.workerId,
        leaseGeneration: leaseGenB,
        lockOwner: lockOwnerB,
        tokenRefreshGeneration: oauthGenB,
        payload: { refreshToken: `valid_worker_b_${runId}` },
      }
    );
    assert.strictEqual(completedB.job.status, "COMPLETED");
    assert.strictEqual(completedB.job.leaseGeneration, leaseGenB + 1);
    assert.strictEqual(completedB.credential.version, 2);
    assert.strictEqual(completedB.deactivatedCredentialCount, 1);

    const finalCreds = await prisma.marketplaceCredential.findMany({
      where: { marketplaceAccountId: acctRace.id },
      orderBy: { version: "asc" },
    });
    assert.strictEqual(finalCreds.length, 2);
    assert.strictEqual(finalCreds[0].isActive, false);
    assert.ok(finalCreds[0].rotatedAt instanceof Date);
    assert.strictEqual(finalCreds[1].isActive, true);
    assert.deepStrictEqual(vault.decryptCredentialRow(finalCreds[1]), {
      refreshToken: `valid_worker_b_${runId}`,
    });

    const finalAcct = await prisma.marketplaceAccount.findUnique({ where: { id: acctRace.id } });
    assert.strictEqual(finalAcct.status, "CONNECTED");
    assert.strictEqual(finalAcct.tokenRefreshLockOwner, null);
    assert.strictEqual(
      finalAcct.lastSyncedAt.toISOString(),
      sentinelRaceLastSyncedAt.toISOString()
    );
  });
});
