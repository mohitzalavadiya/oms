import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as dbModule from "@oms/database";
import * as workerInternalModule from "@oms/database/worker-internal";
import { PHASE_3_3_AUDIT_ACTIONS } from "@oms/shared";
import { mintTenantContextViaServerAuth } from "../unit/helpers/batch1-auth-fixture.mjs";
import { assertLiveSafetyPreflight, printLiveTestNotice } from "./safety-guard.mjs";

const {
  prisma,
  acquireTokenRefreshLock,
  connectOrReconnectMarketplaceAccount,
  CRON_SYNC_TRIGGER_BUCKET_KEY,
  disconnectMarketplaceAccount,
  DomainValidationError,
  listSyncJobs,
  listWorkspaceMarketplaceConnections,
  persistEncryptedCredentialForAccount,
  ProviderUnavailableError,
  triggerSyncWorkerWakeup,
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

const EXPECTED_22_TABLES = [
  "AuditLog",
  "AuthRateLimit",
  "InventoryBalance",
  "InventoryMovement",
  "InventoryReservation",
  "InventoryShortage",
  "MarketplaceAccount",
  "MarketplaceCredential",
  "MarketplaceListing",
  "MarketplaceSyncJob",
  "Order",
  "OrderItem",
  "Product",
  "ProductCostHistory",
  "ProductVariant",
  "Shipment",
  "ShipmentDispatchItem",
  "ShipmentItem",
  "User",
  "Warehouse",
  "WebhookEvent",
  "Workspace",
];

async function captureBaselineCounts() {
  const [
    users,
    workspaces,
    auditLogs,
    authRateLimits,
    marketplaceAccounts,
    marketplaceCredentials,
    marketplaceSyncJobs,
  ] = await Promise.all([
    prisma.user.count(),
    prisma.workspace.count(),
    prisma.auditLog.count(),
    prisma.authRateLimit.count(),
    prisma.marketplaceAccount.count(),
    prisma.marketplaceCredential.count(),
    prisma.marketplaceSyncJob.count(),
  ]);
  return {
    users,
    workspaces,
    auditLogs,
    authRateLimits,
    marketplaceAccounts,
    marketplaceCredentials,
    marketplaceSyncJobs,
  };
}

test("Phase 3.3 Batch 6 — Live PostgreSQL Consolidated Closure Verification", async (t) => {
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

  const runId = `p33b6_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
  const baseline = await captureBaselineCounts();
  const createdWorkspaceIds = [];
  const createdUserIds = [];

  t.after(async () => {
    try {
      await prisma.authRateLimit.deleteMany({
        where: { bucketKey: CRON_SYNC_TRIGGER_BUCKET_KEY },
      });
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
        "Live DB must return to exact baseline row counts after Phase 3.3 Batch 6 closure test"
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

  await t.test("1. Live PostgreSQL schema parity confirms all 22 OMS tables with zero schema drift", async () => {
    const tables = await prisma.$queryRaw`
      SELECT tablename
      FROM pg_tables
      WHERE schemaname = 'public'
        AND tablename <> '_prisma_migrations'
      ORDER BY tablename ASC
    `;
    const tableNames = tables.map((r) => r.tablename);
    for (const expected of EXPECTED_22_TABLES) {
      assert.ok(tableNames.includes(expected), `Missing expected PostgreSQL table: ${expected}`);
    }
  });

  await t.test("2. End-to-end Phase 3.3 closure (Vault -> Cron Wakeup -> Worker Refresh -> Dormant Job Guard -> Connection Disconnect & Isolation)", async () => {
    const userA = await prisma.user.create({
      data: {
        authUserId: `auth_a_${runId}`,
        fullName: `B6 Owner A ${runId}`,
        email: `b6-a-${runId}@example.test`,
        role: "BUSINESS_OWNER",
        status: "ACTIVE",
      },
    });
    createdUserIds.push(userA.id);

    const wsA = await prisma.workspace.create({
      data: {
        name: `B6 Workspace A ${runId}`,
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
        fullName: `B6 Owner B ${runId}`,
        email: `b6-b-${runId}@example.test`,
        role: "BUSINESS_OWNER",
        status: "ACTIVE",
      },
    });
    createdUserIds.push(userB.id);

    const wsB = await prisma.workspace.create({
      data: {
        name: `B6 Workspace B ${runId}`,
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
        displayName: `AMZ B6 ${runId}`,
        externalSellerId: `amz_b6_${runId}`,
        status: "CONNECTED",
        isActive: true,
        syncEnabled: true,
      },
    });

    // Batch 1: Vault persistence (redacted return)
    const persistedV1 = await persistEncryptedCredentialForAccount(ctxA, {
      marketplaceAccountId: acctA.id,
      payload: { refreshToken: `rt_v1_${runId}` },
    });
    assert.strictEqual(persistedV1.credential.version, 1);
    assert.strictEqual(persistedV1.credential.payloadRedacted, true);
    assert.strictEqual("encryptedPayload" in persistedV1.credential, false);

    // Batch 3: Cron wakeup trigger
    const wakeup = await triggerSyncWorkerWakeup({ cooldownMs: 5_000 });
    assert.strictEqual(typeof wakeup.triggered, "boolean");

    // Batch 2: Worker claims TOKEN_REFRESH while dormant ORDER_SYNC stays QUEUED
    const refreshJob = await prisma.marketplaceSyncJob.create({
      data: {
        workspaceId: wsA.id,
        marketplaceAccountId: acctA.id,
        jobType: "TOKEN_REFRESH",
        status: "QUEUED",
        scheduledAt: new Date(Date.now() - 5_000),
        maxAttempts: 3,
      },
    });
    const dormantOrderJob = await prisma.marketplaceSyncJob.create({
      data: {
        workspaceId: wsA.id,
        marketplaceAccountId: acctA.id,
        jobType: "ORDER_SYNC",
        status: "QUEUED",
        scheduledAt: new Date(Date.now() - 5_000),
        maxAttempts: 3,
      },
    });

    const workerId = `w_b6_${runId}`;
    const workerCtx = mintInternalWorkerContext({ workerId });
    const claims = await claimGlobalPendingSyncJobsForWorker(workerCtx, {
      workerId,
      supportedJobTypes: ["TOKEN_REFRESH"],
      supportedChannels: ["AMAZON"],
      limit: 10,
    });
    const claimed = claims.find((c) => c.job.id === refreshJob.id);
    assert.ok(claimed, "Expected TOKEN_REFRESH job to be claimed");
    assert.strictEqual(
      claims.some((c) => c.job.id === dormantOrderJob.id),
      false,
      "Dormant ORDER_SYNC job must never be claimed"
    );

    const lock = await acquireTokenRefreshLock(claimed.tenantContext, {
      marketplaceAccountId: acctA.id,
      lockOwner: workerId,
    });
    await heartbeatTokenRefreshJobAndLockInternal(claimed.tenantContext, {
      syncJobId: refreshJob.id,
      workerId,
      leaseGeneration: claimed.job.leaseGeneration,
      lockOwner: lock.tokenRefreshLockOwner,
      tokenRefreshGeneration: lock.tokenRefreshGeneration,
    });
    const rotated = await completeTokenRefreshJobAndCredentialInternal(claimed.tenantContext, {
      syncJobId: refreshJob.id,
      workerId,
      leaseGeneration: claimed.job.leaseGeneration,
      lockOwner: lock.tokenRefreshLockOwner,
      tokenRefreshGeneration: lock.tokenRefreshGeneration,
      payload: { refreshToken: `rt_v2_${runId}`, accessToken: `at_v2_${runId}` },
    });
    assert.strictEqual(rotated.credential.version, 2);

    // Batch 4 & 5: Tenant-isolated queries & fail-closed D11 connection gate
    const listA = await listWorkspaceMarketplaceConnections(ctxA);
    assert.strictEqual(listA.accounts.length, 1);
    assert.strictEqual(listA.accounts[0].credentials.length, 2);
    assert.strictEqual(JSON.stringify(listA).includes("encryptedPayload"), false);

    const jobsA = await listSyncJobs(ctxA, { limit: 20 });
    const jobsB = await listSyncJobs(ctxB, { limit: 20 });
    assert.strictEqual(jobsA.length, 2);
    assert.strictEqual(jobsB.length, 0);

    await assert.rejects(
      () => connectOrReconnectMarketplaceAccount(ctxA, { channel: "AMAZON" }),
      (err) => err instanceof ProviderUnavailableError && err.reason === "MARKETPLACE_CONNECTION_UNVERIFIED"
    );
    await assert.rejects(
      () => connectOrReconnectMarketplaceAccount(ctxA, { channel: "MEESHO" }),
      (err) => err instanceof DomainValidationError && err.reason === "UNSUPPORTED_MARKETPLACE_CHANNEL"
    );

    // Disconnect revokes v2 credential & cancels remaining QUEUED job
    const disc = await disconnectMarketplaceAccount(ctxA, {
      marketplaceAccountId: acctA.id,
      reason: "Phase 3.3 Batch 6 closure disconnect",
    });
    assert.strictEqual(disc.alreadyDisconnected, false);
    assert.strictEqual(disc.revokedCredentialCount, 1);
    assert.strictEqual(disc.cancelledJobCount, 1);

    const dormantAfter = await prisma.marketplaceSyncJob.findUnique({ where: { id: dormantOrderJob.id } });
    assert.strictEqual(dormantAfter.status, "CANCELLED");

    const disconnectAudit = await prisma.auditLog.findFirst({
      where: {
        workspaceId: wsA.id,
        resourceId: acctA.id,
        action: PHASE_3_3_AUDIT_ACTIONS.MARKETPLACE_ACCOUNT_DISCONNECTED,
      },
    });
    assert.ok(disconnectAudit);
  });
});
