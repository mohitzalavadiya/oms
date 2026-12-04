import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as dbModule from "@oms/database";
import * as workerInternalModule from "@oms/database/worker-internal";
import { PHASE_3_3_AUDIT_ACTIONS } from "@oms/shared";
import { validateCredentialKeyRing } from "../../../database/dist/security/key-ring.js";
import {
  createCredentialVault,
  createLocalCredentialCipherProvider,
} from "../../../database/dist/security/credential-vault.js";
import { mintTenantContextViaServerAuth } from "../unit/helpers/batch1-auth-fixture.mjs";
import { assertLiveSafetyPreflight, printLiveTestNotice } from "./safety-guard.mjs";

const {
  prisma,
  acquireTokenRefreshLock,
  ContextAuthorizationError,
  DomainConflictError,
  DomainNotFoundError,
  DomainValidationError,
  ProviderUnavailableError,
  listWorkspaceMarketplaceConnections,
  getWorkspaceMarketplaceConnection,
  connectOrReconnectMarketplaceAccount,
  disconnectMarketplaceAccount,
  setMarketplaceAccountSyncEnabled,
} = dbModule;

const {
  mintInternalWorkerContext,
  claimGlobalPendingSyncJobsForWorker,
  heartbeatTokenRefreshJobAndLockInternal,
  completeTokenRefreshJobAndCredentialInternal,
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

test("Phase 3.3 Batch 4 — Live PostgreSQL Provider-Neutral Marketplace Connection Integration", async (t) => {
  const prevRuntime = process.env.OMS_WORKER_RUNTIME;
  const prevEncKeys = process.env.CREDENTIAL_ENCRYPTION_KEYS;
  const prevActiveKeyVer = process.env.CREDENTIAL_ENCRYPTION_ACTIVE_KEY_VERSION;
  process.env.OMS_WORKER_RUNTIME = "1";
  if (!process.env.CREDENTIAL_ENCRYPTION_KEYS) {
    process.env.CREDENTIAL_ENCRYPTION_KEYS = JSON.stringify({ k1: KEY_V1_HEX });
    process.env.CREDENTIAL_ENCRYPTION_ACTIVE_KEY_VERSION = "k1";
  } else if (!process.env.CREDENTIAL_ENCRYPTION_ACTIVE_KEY_VERSION) {
    process.env.CREDENTIAL_ENCRYPTION_ACTIVE_KEY_VERSION = "k1";
  }

  const runId = `p33b4_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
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
        "Live DB must return to exact baseline row counts after Batch 4 integration test"
      );
    } finally {
      if (prevRuntime === undefined) delete process.env.OMS_WORKER_RUNTIME;
      else process.env.OMS_WORKER_RUNTIME = prevRuntime;
      if (prevEncKeys === undefined) delete process.env.CREDENTIAL_ENCRYPTION_KEYS;
      else process.env.CREDENTIAL_ENCRYPTION_KEYS = prevEncKeys;
      if (prevActiveKeyVer === undefined) delete process.env.CREDENTIAL_ENCRYPTION_ACTIVE_KEY_VERSION;
      else process.env.CREDENTIAL_ENCRYPTION_ACTIVE_KEY_VERSION = prevActiveKeyVer;
      await prisma.$disconnect();
    }
  });

  const userA = await prisma.user.create({
    data: {
      authUserId: `auth_a_${runId}`,
      fullName: `B4 Owner A ${runId}`,
      email: `b4-a-${runId}@example.test`,
      role: "BUSINESS_OWNER",
      status: "ACTIVE",
    },
  });
  createdUserIds.push(userA.id);

  const wsA = await prisma.workspace.create({
    data: {
      name: `B4 Workspace A ${runId}`,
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
      fullName: `B4 Owner B ${runId}`,
      email: `b4-b-${runId}@example.test`,
      role: "BUSINESS_OWNER",
      status: "ACTIVE",
    },
  });
  createdUserIds.push(userB.id);

  const wsB = await prisma.workspace.create({
    data: {
      name: `B4 Workspace B ${runId}`,
      ownerId: userB.id,
      currency: "INR",
      timezone: "Asia/Kolkata",
      dateFormat: "DD/MM/YYYY",
    },
  });
  createdWorkspaceIds.push(wsB.id);

  const { tenantContext: ctxA } = await mintTenantContextViaServerAuth(t, {
    userId: userA.id,
    workspaceId: wsA.id,
    authUserId: userA.authUserId,
    email: userA.email,
  });
  const { tenantContext: ctxB } = await mintTenantContextViaServerAuth(t, {
    userId: userB.id,
    workspaceId: wsB.id,
    authUserId: userB.authUserId,
    email: userB.email,
  });

  const acctA = await prisma.marketplaceAccount.create({
    data: {
      workspaceId: wsA.id,
      channel: "AMAZON",
      displayName: `AMZ A ${runId}`,
      externalSellerId: `amz_a_${runId}`,
      status: "CONNECTED",
      isActive: true,
      syncEnabled: true,
      tokenRefreshLockOwner: "stale-owner",
      tokenRefreshGeneration: 2,
      tokenRefreshExpiresAt: new Date(Date.now() + 60_000),
    },
  });

  const acctErrorA = await prisma.marketplaceAccount.create({
    data: {
      workspaceId: wsA.id,
      channel: "FLIPKART",
      displayName: `FK Error A ${runId}`,
      externalSellerId: `fk_a_${runId}`,
      status: "ERROR",
      isActive: true,
      syncEnabled: false,
    },
  });

  const acctB = await prisma.marketplaceAccount.create({
    data: {
      workspaceId: wsB.id,
      channel: "AMAZON",
      displayName: `AMZ B ${runId}`,
      externalSellerId: `amz_b_${runId}`,
      status: "CONNECTED",
      isActive: true,
      syncEnabled: true,
    },
  });

  const vault = createCredentialVault(
    createLocalCredentialCipherProvider(
      validateCredentialKeyRing({
        activeKeyVersion: "k1",
        rawKeys: { k1: KEY_V1_HEX },
      })
    )
  );
  const sealed = vault.encryptForCredential({
    workspaceId: wsA.id,
    marketplaceAccountId: acctA.id,
    credentialVersion: 1,
    payload: { refreshToken: `rt_${runId}` },
  });
  await prisma.marketplaceCredential.create({
    data: {
      workspaceId: wsA.id,
      marketplaceAccountId: acctA.id,
      version: 1,
      isActive: true,
      encryptedPayload: sealed.encryptedPayload,
      keyVersion: sealed.keyVersion,
    },
  });

  const queuedJobA = await prisma.marketplaceSyncJob.create({
    data: {
      workspaceId: wsA.id,
      marketplaceAccountId: acctA.id,
      jobType: "TOKEN_REFRESH",
      status: "QUEUED",
      scheduledAt: new Date(Date.now() - 5_000),
      maxAttempts: 3,
    },
  });

  await t.test("1. Workspace-scoped listing/detail queries redact secrets and enforce tenant isolation", async () => {
    const listA = await listWorkspaceMarketplaceConnections(ctxA);
    assert.strictEqual(listA.workspaceId, wsA.id);
    assert.strictEqual(listA.accounts.length, 2);
    assert.strictEqual(listA.channelCapabilities.every((c) => c.connectionEnabled === false), true);
    const serialized = JSON.stringify(listA);
    assert.strictEqual(serialized.includes("encryptedPayload"), false);
    assert.strictEqual(serialized.includes("tokenRefreshLockOwner"), false);
    assert.strictEqual(serialized.includes(`rt_${runId}`), false);

    const detailA = await getWorkspaceMarketplaceConnection(ctxA, {
      marketplaceAccountId: acctA.id,
    });
    assert.strictEqual(detailA.account.credentials.length, 1);
    assert.strictEqual(detailA.account.credentials[0].keyVersion, "k1");

    // Cross-tenant detail read rejected
    await assert.rejects(
      () => getWorkspaceMarketplaceConnection(ctxB, { marketplaceAccountId: acctA.id }),
      (err) => err instanceof DomainNotFoundError
    );
  });

  await t.test("2. Unverified marketplace connection flows fail closed without creating DB rows", async () => {
    const beforeAcctCount = await prisma.marketplaceAccount.count({ where: { workspaceId: wsA.id } });
    await assert.rejects(
      () => connectOrReconnectMarketplaceAccount(ctxA, { channel: "MEESHO" }),
      (err) => err instanceof DomainValidationError && err.reason === "UNSUPPORTED_MARKETPLACE_CHANNEL"
    );
    await assert.rejects(
      () => connectOrReconnectMarketplaceAccount(ctxA, { channel: "AMAZON" }),
      (err) => err instanceof ProviderUnavailableError && err.reason === "MARKETPLACE_CONNECTION_UNVERIFIED"
    );
    await assert.rejects(
      () => connectOrReconnectMarketplaceAccount(ctxA, { channel: "FLIPKART" }),
      (err) => err instanceof ProviderUnavailableError && err.reason === "MARKETPLACE_CONNECTION_UNVERIFIED"
    );
    const afterAcctCount = await prisma.marketplaceAccount.count({ where: { workspaceId: wsA.id } });
    assert.strictEqual(afterAcctCount, beforeAcctCount);
  });

  await t.test("3. setMarketplaceAccountSyncEnabled toggles CONNECTED accounts, rejects ERROR/cross-tenant, and audits", async () => {
    const toggledOff = await setMarketplaceAccountSyncEnabled(ctxA, {
      marketplaceAccountId: acctA.id,
      syncEnabled: false,
      reason: "Pause sync for test",
    });
    assert.strictEqual(toggledOff.changed, true);
    assert.strictEqual(toggledOff.account.syncEnabled, false);

    // Idempotent repeat
    const repeatOff = await setMarketplaceAccountSyncEnabled(ctxA, {
      marketplaceAccountId: acctA.id,
      syncEnabled: false,
    });
    assert.strictEqual(repeatOff.changed, false);

    // ERROR account cannot toggle sync
    await assert.rejects(
      () =>
        setMarketplaceAccountSyncEnabled(ctxA, {
          marketplaceAccountId: acctErrorA.id,
          syncEnabled: true,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "MARKETPLACE_ACCOUNT_NOT_CONNECTED"
    );

    // Cross-tenant toggle rejected
    await assert.rejects(
      () =>
        setMarketplaceAccountSyncEnabled(ctxB, {
          marketplaceAccountId: acctA.id,
          syncEnabled: true,
        }),
      (err) => err instanceof DomainNotFoundError
    );

    const toggleAudit = await prisma.auditLog.findFirst({
      where: {
        workspaceId: wsA.id,
        resourceId: acctA.id,
        action: PHASE_3_3_AUDIT_ACTIONS.MARKETPLACE_SYNC_TOGGLED,
      },
    });
    assert.ok(toggleAudit);
  });

  await t.test("4. Concurrent disconnect vs sync toggle serializes cleanly, revokes credentials, cancels QUEUED jobs, and blocks worker claims", async () => {
    const [discSettled, toggleSettled] = await Promise.allSettled([
      disconnectMarketplaceAccount(ctxA, {
        marketplaceAccountId: acctA.id,
        reason: "Disconnect under concurrency",
      }),
      setMarketplaceAccountSyncEnabled(ctxA, {
        marketplaceAccountId: acctA.id,
        syncEnabled: true,
      }),
    ]);

    assert.strictEqual(discSettled.status, "fulfilled");
    if (toggleSettled.status === "rejected") {
      assert.ok(
        toggleSettled.reason instanceof DomainConflictError &&
          toggleSettled.reason.reason === "MARKETPLACE_ACCOUNT_NOT_CONNECTED"
      );
    }

    const acctAfter = await prisma.marketplaceAccount.findUnique({ where: { id: acctA.id } });
    assert.strictEqual(acctAfter.status, "DISCONNECTED");
    assert.strictEqual(acctAfter.syncEnabled, false);
    assert.strictEqual(acctAfter.tokenRefreshLockOwner, null);
    assert.strictEqual(acctAfter.tokenRefreshGeneration, 3);

    const credAfter = await prisma.marketplaceCredential.findFirst({
      where: { marketplaceAccountId: acctA.id, version: 1 },
    });
    assert.strictEqual(credAfter.isActive, false);
    assert.ok(credAfter.revokedAt instanceof Date);

    const jobAfter = await prisma.marketplaceSyncJob.findUnique({ where: { id: queuedJobA.id } });
    assert.strictEqual(jobAfter.status, "CANCELLED");
    assert.strictEqual(jobAfter.leaseGeneration, 1);

    // Idempotent second disconnect
    const repeatDisc = await disconnectMarketplaceAccount(ctxA, {
      marketplaceAccountId: acctA.id,
    });
    assert.strictEqual(repeatDisc.alreadyDisconnected, true);

    // Batch 2 worker cannot claim disconnected account even if a new TOKEN_REFRESH job existed
    const workerCtx = mintInternalWorkerContext({ workerId: `w_b4_${runId}` });
    const claims = await claimGlobalPendingSyncJobsForWorker(workerCtx, {
      workerId: workerCtx.workerId,
      supportedJobTypes: ["TOKEN_REFRESH"],
      supportedChannels: ["AMAZON"],
    });
    assert.strictEqual(claims.some((c) => c.job.marketplaceAccountId === acctA.id), false);

    // Ensure wsB account was completely untouched
    const acctBAfter = await prisma.marketplaceAccount.findUnique({ where: { id: acctB.id } });
    assert.strictEqual(acctBAfter.status, "CONNECTED");
    assert.strictEqual(acctBAfter.syncEnabled, true);
  });

  async function seedRefreshFixture(suffix) {
    const acct = await prisma.marketplaceAccount.create({
      data: {
        workspaceId: wsA.id,
        channel: "AMAZON",
        displayName: `AMZ ${suffix} ${runId}`,
        externalSellerId: `amz_${suffix}_${runId}`,
        status: "CONNECTED",
        isActive: true,
        syncEnabled: true,
      },
    });
    const sealedCred = vault.encryptForCredential({
      workspaceId: wsA.id,
      marketplaceAccountId: acct.id,
      credentialVersion: 1,
      payload: { refreshToken: `rt_${suffix}_${runId}` },
    });
    await prisma.marketplaceCredential.create({
      data: {
        workspaceId: wsA.id,
        marketplaceAccountId: acct.id,
        version: 1,
        isActive: true,
        encryptedPayload: sealedCred.encryptedPayload,
        keyVersion: sealedCred.keyVersion,
      },
    });
    const job = await prisma.marketplaceSyncJob.create({
      data: {
        workspaceId: wsA.id,
        marketplaceAccountId: acct.id,
        jobType: "TOKEN_REFRESH",
        status: "QUEUED",
        scheduledAt: new Date(Date.now() - 5_000),
        maxAttempts: 3,
      },
    });
    return { acct, job };
  }

  await t.test("5. Scenario A — Disconnect wins before token-refresh heartbeat", async () => {
    const { acct, job } = await seedRefreshFixture("scA");
    const workerId = `w_scA_${runId}`;
    const workerCtx = mintInternalWorkerContext({ workerId });
    const claims = await claimGlobalPendingSyncJobsForWorker(workerCtx, {
      workerId,
      supportedJobTypes: ["TOKEN_REFRESH"],
      supportedChannels: ["AMAZON"],
      limit: 10,
    });
    const claimed = claims.find((c) => c.job.id === job.id);
    assert.ok(claimed, "Expected seeded TOKEN_REFRESH job to be claimed");

    const lock = await acquireTokenRefreshLock(claimed.tenantContext, {
      marketplaceAccountId: acct.id,
      lockOwner: workerId,
    });

    const disc = await disconnectMarketplaceAccount(ctxA, {
      marketplaceAccountId: acct.id,
      reason: "Scenario A disconnect before heartbeat",
    });
    assert.strictEqual(disc.alreadyDisconnected, false);

    const auditsBeforeHeartbeat = await prisma.auditLog.count({
      where: { workspaceId: wsA.id },
    });

    await assert.rejects(
      () =>
        heartbeatTokenRefreshJobAndLockInternal(claimed.tenantContext, {
          syncJobId: job.id,
          workerId,
          leaseGeneration: claimed.job.leaseGeneration,
          lockOwner: lock.tokenRefreshLockOwner,
          tokenRefreshGeneration: lock.tokenRefreshGeneration,
        }),
      (err) => err instanceof ContextAuthorizationError || err instanceof DomainConflictError
    );

    const acctAfter = await prisma.marketplaceAccount.findUnique({ where: { id: acct.id } });
    assert.strictEqual(acctAfter.status, "DISCONNECTED");
    assert.strictEqual(acctAfter.tokenRefreshLockOwner, null);
    assert.strictEqual(acctAfter.tokenRefreshExpiresAt, null);

    const credAfter = await prisma.marketplaceCredential.findFirst({
      where: { marketplaceAccountId: acct.id, version: 1 },
    });
    assert.strictEqual(credAfter.isActive, false);
    assert.ok(credAfter.revokedAt instanceof Date);

    const auditsAfterHeartbeat = await prisma.auditLog.count({
      where: { workspaceId: wsA.id },
    });
    assert.strictEqual(auditsAfterHeartbeat, auditsBeforeHeartbeat);
  });

  await t.test("6. Scenario B — Disconnect wins before token-refresh completion", async () => {
    const { acct, job } = await seedRefreshFixture("scB");
    const workerId = `w_scB_${runId}`;
    const workerCtx = mintInternalWorkerContext({ workerId });
    const claims = await claimGlobalPendingSyncJobsForWorker(workerCtx, {
      workerId,
      supportedJobTypes: ["TOKEN_REFRESH"],
      supportedChannels: ["AMAZON"],
      limit: 10,
    });
    const claimed = claims.find((c) => c.job.id === job.id);
    assert.ok(claimed);

    const lock = await acquireTokenRefreshLock(claimed.tenantContext, {
      marketplaceAccountId: acct.id,
      lockOwner: workerId,
    });

    await disconnectMarketplaceAccount(ctxA, {
      marketplaceAccountId: acct.id,
      reason: "Scenario B disconnect before completion",
    });
    const acctAtDisconnect = await prisma.marketplaceAccount.findUnique({ where: { id: acct.id } });

    await assert.rejects(
      () =>
        completeTokenRefreshJobAndCredentialInternal(claimed.tenantContext, {
          syncJobId: job.id,
          workerId,
          leaseGeneration: claimed.job.leaseGeneration,
          lockOwner: lock.tokenRefreshLockOwner,
          tokenRefreshGeneration: lock.tokenRefreshGeneration,
          payload: { refreshToken: `new_rt_scB_${runId}`, accessToken: `new_at_scB_${runId}` },
        }),
      (err) => err instanceof ContextAuthorizationError || err instanceof DomainConflictError
    );

    const creds = await prisma.marketplaceCredential.findMany({
      where: { marketplaceAccountId: acct.id },
    });
    assert.strictEqual(creds.length, 1);
    assert.strictEqual(creds[0].isActive, false);
    assert.ok(creds[0].revokedAt instanceof Date);

    const acctAfter = await prisma.marketplaceAccount.findUnique({ where: { id: acct.id } });
    assert.strictEqual(acctAfter.status, "DISCONNECTED");
    assert.strictEqual(acctAfter.tokenRefreshLockOwner, null);
    assert.strictEqual(acctAfter.tokenRefreshExpiresAt, null);
    assert.strictEqual(acctAfter.tokenRefreshGeneration, acctAtDisconnect.tokenRefreshGeneration);
    assert.strictEqual(acctAfter.lastSyncedAt, null);

    const jobAfter = await prisma.marketplaceSyncJob.findUnique({ where: { id: job.id } });
    assert.notStrictEqual(jobAfter.status, "COMPLETED");

    const rotatedOrCompletedAudits = await prisma.auditLog.findMany({
      where: {
        workspaceId: wsA.id,
        action: {
          in: [
            "OAUTH_CREDENTIAL_ROTATED",
            "SYNC_JOB_COMPLETED",
          ],
        },
        OR: [{ resourceId: job.id }, { resourceId: creds[0].id }],
      },
    });
    assert.strictEqual(rotatedOrCompletedAudits.length, 0);
  });

  await t.test("7. Scenario C — Worker completion wins before disconnect", async () => {
    const { acct, job } = await seedRefreshFixture("scC");
    const workerId = `w_scC_${runId}`;
    const workerCtx = mintInternalWorkerContext({ workerId });
    const claims = await claimGlobalPendingSyncJobsForWorker(workerCtx, {
      workerId,
      supportedJobTypes: ["TOKEN_REFRESH"],
      supportedChannels: ["AMAZON"],
      limit: 10,
    });
    const claimed = claims.find((c) => c.job.id === job.id);
    assert.ok(claimed);

    const lock = await acquireTokenRefreshLock(claimed.tenantContext, {
      marketplaceAccountId: acct.id,
      lockOwner: workerId,
    });

    const completed = await completeTokenRefreshJobAndCredentialInternal(claimed.tenantContext, {
      syncJobId: job.id,
      workerId,
      leaseGeneration: claimed.job.leaseGeneration,
      lockOwner: lock.tokenRefreshLockOwner,
      tokenRefreshGeneration: lock.tokenRefreshGeneration,
      payload: { refreshToken: `new_rt_scC_${runId}`, accessToken: `new_at_scC_${runId}` },
    });
    assert.strictEqual(completed.credential.version, 2);
    assert.strictEqual(completed.credential.isActive, true);

    const disc = await disconnectMarketplaceAccount(ctxA, {
      marketplaceAccountId: acct.id,
      reason: "Scenario C disconnect after completion",
    });
    assert.strictEqual(disc.alreadyDisconnected, false);
    assert.strictEqual(disc.revokedCredentialCount, 1);

    const acctAfter = await prisma.marketplaceAccount.findUnique({ where: { id: acct.id } });
    assert.strictEqual(acctAfter.status, "DISCONNECTED");
    assert.strictEqual(acctAfter.syncEnabled, false);

    const credV2 = await prisma.marketplaceCredential.findFirst({
      where: { marketplaceAccountId: acct.id, version: 2 },
    });
    assert.strictEqual(credV2.isActive, false);
    assert.ok(credV2.revokedAt instanceof Date);

    const audits = await prisma.auditLog.findMany({
      where: {
        workspaceId: wsA.id,
        resourceId: { in: [acct.id, job.id, credV2.id] },
      },
    });
    const actions = new Set(audits.map((a) => a.action));
    assert.ok(actions.has("OAUTH_CREDENTIAL_ROTATED"));
    assert.ok(actions.has("SYNC_JOB_COMPLETED"));
    assert.ok(actions.has(PHASE_3_3_AUDIT_ACTIONS.MARKETPLACE_ACCOUNT_DISCONNECTED));
  });

  await t.test("8. Scenario D — Concurrent disconnect idempotency", async () => {
    const { acct, job } = await seedRefreshFixture("scD");

    let markLockHeld;
    const lockHeldPromise = new Promise((resolve) => {
      markLockHeld = resolve;
    });
    let releaseLockHolder;
    const releaseLockPromise = new Promise((resolve) => {
      releaseLockHolder = resolve;
    });
    let holderPid = null;

    const lockHolderPromise = prisma.$transaction(
      async (tx) => {
        const pidRows = await tx.$queryRaw`SELECT pg_backend_pid()::int AS "pid"`;
        holderPid = pidRows[0].pid;
        await tx.$queryRaw`
          SELECT "id"
          FROM "MarketplaceAccount"
          WHERE "id" = ${acct.id}
          FOR UPDATE
        `;
        markLockHeld();
        await releaseLockPromise;
      },
      { maxWait: 10_000, timeout: 15_000 }
    );

    let d1;
    let d2;
    let p1;
    let p2;
    let observedWaiters = [];
    try {
      await lockHeldPromise;
      assert.ok(typeof holderPid === "number" && holderPid > 0, "Expected lock-holder backend PID");

      p1 = disconnectMarketplaceAccount(ctxA, {
        marketplaceAccountId: acct.id,
        reason: "Concurrent disconnect 1",
      });
      p2 = disconnectMarketplaceAccount(ctxA, {
        marketplaceAccountId: acct.id,
        reason: "Concurrent disconnect 2",
      });

      const deadline = Date.now() + 3_500;
      while (Date.now() < deadline) {
        const rows = await prisma.$queryRaw`
          SELECT a.pid::int AS "pid",
                 a.wait_event_type AS "waitEventType",
                 a.wait_event AS "waitEvent",
                 pg_blocking_pids(a.pid)::int[] AS "blockingPids"
          FROM pg_stat_activity a
          WHERE a.pid <> ${holderPid}
            AND a.state = 'active'
            AND a.wait_event_type = 'Lock'
            AND a.query LIKE '%MarketplaceAccount%'
        `;
        const pidSet = new Set([holderPid, ...rows.map((r) => r.pid)]);
        observedWaiters = rows.filter((r) =>
          Array.isArray(r.blockingPids) && r.blockingPids.some((bp) => pidSet.has(bp))
        );
        if (observedWaiters.length >= 2) {
          break;
        }
        await new Promise((r) => setTimeout(r, 25));
      }

      assert.strictEqual(
        observedWaiters.length,
        2,
        `Expected both disconnect transactions to be blocked on MarketplaceAccount FOR UPDATE lock chain rooted at PID ${holderPid}, observed ${JSON.stringify(observedWaiters)}`
      );

      releaseLockHolder();
      await lockHolderPromise;
      [d1, d2] = await Promise.all([p1, p2]);
    } finally {
      releaseLockHolder?.();
      await lockHolderPromise.catch(() => {});
      await Promise.allSettled([p1, p2].filter(Boolean));
    }

    const flags = [d1.alreadyDisconnected, d2.alreadyDisconnected].sort();
    assert.deepStrictEqual(flags, [false, true]);

    const disconnectAudits = await prisma.auditLog.findMany({
      where: {
        workspaceId: wsA.id,
        resourceId: acct.id,
        action: PHASE_3_3_AUDIT_ACTIONS.MARKETPLACE_ACCOUNT_DISCONNECTED,
      },
    });
    assert.strictEqual(disconnectAudits.length, 1);

    const acctAfter = await prisma.marketplaceAccount.findUnique({ where: { id: acct.id } });
    assert.strictEqual(acctAfter.status, "DISCONNECTED");
    assert.strictEqual(acctAfter.syncEnabled, false);
    assert.strictEqual(acctAfter.tokenRefreshLockOwner, null);

    const credAfter = await prisma.marketplaceCredential.findFirst({
      where: { marketplaceAccountId: acct.id, version: 1 },
    });
    assert.strictEqual(credAfter.isActive, false);
    assert.ok(credAfter.revokedAt instanceof Date);

    const jobAfter = await prisma.marketplaceSyncJob.findUnique({ where: { id: job.id } });
    assert.strictEqual(jobAfter.status, "CANCELLED");
    assert.strictEqual(jobAfter.leaseGeneration, 1);
  });
});
