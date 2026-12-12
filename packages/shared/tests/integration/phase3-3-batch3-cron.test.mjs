import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import * as dbModule from "@oms/database";
import { assertLiveSafetyPreflight, printLiveTestNotice } from "./safety-guard.mjs";

const {
  prisma,
  triggerSyncWorkerWakeup,
  CRON_SYNC_TRIGGER_BUCKET_KEY,
  CRON_SYNC_TRIGGER_BUCKET_TYPE,
  SYNC_WAKEUP_NOTIFY_CHANNEL,
} = dbModule;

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

test("Phase 3.3 Batch 3 — Live PostgreSQL Secured Cron Wakeup & Cooldown Integration", async (t) => {
  const runId = `p33b3_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
  const baseline = await captureBaselineCounts();
  const createdWorkspaceIds = [];
  const createdUserIds = [];

  t.after(async () => {
    try {
      await prisma.authRateLimit.deleteMany({
        where: { bucketKey: CRON_SYNC_TRIGGER_BUCKET_KEY },
      });
      if (createdWorkspaceIds.length > 0) {
        await prisma.marketplaceSyncJob.deleteMany({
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
        await prisma.user.deleteMany({
          where: { id: { in: createdUserIds } },
        });
      }
      const afterCounts = await captureBaselineCounts();
      assert.deepStrictEqual(
        afterCounts,
        baseline,
        "Live DB must return to exact baseline row counts after Batch 3 integration test"
      );
    } finally {
      await prisma.$disconnect();
    }
  });

  // Ensure clean bucket before starting race test
  await prisma.authRateLimit.deleteMany({
    where: { bucketKey: CRON_SYNC_TRIGGER_BUCKET_KEY },
  });

  // Seed a dormant ORDER_SYNC job to prove cron trigger never claims/mutates jobs
  const userA = await prisma.user.create({
    data: {
      authUserId: `auth_b3_${runId}`,
      fullName: `Cron Test Owner ${runId}`,
      email: `cron-test-${runId}@example.test`,
      role: "BUSINESS_OWNER",
      status: "ACTIVE",
    },
  });
  createdUserIds.push(userA.id);

  const wsA = await prisma.workspace.create({
    data: {
      name: `Cron Test WS ${runId}`,
      ownerId: userA.id,
      currency: "INR",
      timezone: "Asia/Kolkata",
      dateFormat: "DD/MM/YYYY",
    },
  });
  createdWorkspaceIds.push(wsA.id);

  const acctA = await prisma.marketplaceAccount.create({
    data: {
      workspaceId: wsA.id,
      channel: "AMAZON",
      displayName: `Cron AMZ ${runId}`,
      externalSellerId: `cron_amz_${runId}`,
      status: "CONNECTED",
      isActive: true,
      syncEnabled: true,
    },
  });

  const dormantJob = await prisma.marketplaceSyncJob.create({
    data: {
      workspaceId: wsA.id,
      marketplaceAccountId: acctA.id,
      jobType: "ORDER_SYNC",
      status: "QUEUED",
      scheduledAt: new Date(Date.now() - 5_000),
      maxAttempts: 3,
    },
  });

  await t.test("1. Concurrent cron triggers serialize on AuthRateLimit (1 triggered, N-1 COOLDOWN_ACTIVE)", async () => {
    const results = await Promise.all([
      triggerSyncWorkerWakeup({ cooldownMs: 15_000 }),
      triggerSyncWorkerWakeup({ cooldownMs: 15_000 }),
      triggerSyncWorkerWakeup({ cooldownMs: 15_000 }),
      triggerSyncWorkerWakeup({ cooldownMs: 15_000 }),
      triggerSyncWorkerWakeup({ cooldownMs: 15_000 }),
    ]);

    const triggered = results.filter((r) => r.triggered === true);
    const skipped = results.filter((r) => r.triggered === false);
    assert.strictEqual(triggered.length, 1);
    assert.strictEqual(skipped.length, 4);
    for (const s of skipped) {
      assert.strictEqual(s.skippedReason, "COOLDOWN_ACTIVE");
    }

    const bucket = await prisma.authRateLimit.findUnique({
      where: { bucketKey: CRON_SYNC_TRIGGER_BUCKET_KEY },
    });
    assert.ok(bucket);
    assert.strictEqual(bucket.bucketType, CRON_SYNC_TRIGGER_BUCKET_TYPE);
    assert.ok(bucket.blockedUntil && bucket.blockedUntil.getTime() > Date.now());
  });

  await t.test("2. Cooldown expiry permits next trigger, emits pg_notify('oms_sync_wakeup', ''), and leaves jobs untouched", async () => {
    // Expire cooldown deterministically in DB
    await prisma.authRateLimit.update({
      where: { bucketKey: CRON_SYNC_TRIGGER_BUCKET_KEY },
      data: { blockedUntil: new Date(Date.now() - 5_000) },
    });

    const listenClient = new Client({ connectionString: process.env.DIRECT_URL });
    const notifications = [];
    try {
      await listenClient.connect();
      listenClient.on("notification", (msg) => {
        notifications.push(msg);
      });
      await listenClient.query(`LISTEN ${SYNC_WAKEUP_NOTIFY_CHANNEL}`);

      const res = await triggerSyncWorkerWakeup({ cooldownMs: 15_000 });
      assert.deepStrictEqual(res, {
        ok: true,
        triggered: true,
        channel: "oms_sync_wakeup",
      });

      await new Promise((r) => setTimeout(r, 500));
      assert.ok(
        notifications.some((n) => n.channel === SYNC_WAKEUP_NOTIFY_CHANNEL && n.payload === ""),
        "Expected pg_notify('oms_sync_wakeup', '') delivery"
      );
    } finally {
      await listenClient.end().catch(() => {});
    }

    const jobAfter = await prisma.marketplaceSyncJob.findUnique({
      where: { id: dormantJob.id },
    });
    assert.strictEqual(jobAfter.status, "QUEUED");
    assert.strictEqual(jobAfter.attempts, 0);
    assert.strictEqual(jobAfter.lockedBy, null);
    assert.strictEqual(jobAfter.leaseGeneration, 0);
  });
});
