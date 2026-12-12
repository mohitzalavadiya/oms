import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as dbModule from "@oms/database";
import {
  mintPlatformAdminContextViaServerAuth,
  mintTenantContextViaServerAuth,
} from "../unit/helpers/batch1-auth-fixture.mjs";
import { assertLiveSafetyPreflight, printLiveTestNotice } from "./safety-guard.mjs";

const {
  prisma,
  ContextAuthorizationError,
  DomainConflictError,
  DomainNotFoundError,
  listBusinessesAdmin,
  getBusinessDetailAdmin,
  setBusinessOwnerStatusAdmin,
  listMarketplaceAccountsAdmin,
  governMarketplaceAccountAdmin,
  listSyncJobsAdmin,
  cancelSyncJobAdmin,
  requeueSyncJobAdmin,
  listWebhookEventsAdmin,
  listAuditLogsAdmin,
} = dbModule;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "../../../..");

if (typeof process.loadEnvFile === "function") {
  try {
    process.loadEnvFile(path.join(rootDir, ".env"));
  } catch {
    // Ignore if already loaded
  }
}

const safetyMeta = assertLiveSafetyPreflight();
printLiveTestNotice(safetyMeta);

test("Phase 3.4 Batch 4 Live PostgreSQL — Platform Admin Governance & Redaction", async (t) => {
  const runId = crypto.randomBytes(6).toString("hex");
  const adminUsrId = `usr_p34_b4_adm_${runId}`;
  const ownerUsrId = `usr_p34_b4_own_${runId}`;
  const wsId = `ws_p34_b4_${runId}`;
  const acctId = `acct_p34_b4_${runId}`;
  const credId = `cred_p34_b4_${runId}`;
  const jobId = `job_p34_b4_${runId}`;
  const webhookId = `wh_p34_b4_${runId}`;

  t.after(async () => {
    await prisma.auditLog.deleteMany({
      where: {
        OR: [{ workspaceId: wsId }, { actorId: adminUsrId }],
      },
    });
    await prisma.webhookEvent.deleteMany({ where: { id: webhookId } });
    await prisma.marketplaceSyncJob.deleteMany({ where: { id: jobId } });
    await prisma.marketplaceCredential.deleteMany({ where: { id: credId } });
    await prisma.marketplaceAccount.deleteMany({ where: { id: acctId } });
    await prisma.workspace.deleteMany({ where: { id: wsId } });
    await prisma.user.deleteMany({ where: { id: { in: [adminUsrId, ownerUsrId] } } });
  });

  await prisma.user.createMany({
    data: [
      {
        id: adminUsrId,
        authUserId: `auth_${adminUsrId}`,
        email: `p34_b4_adm_${runId}@example.test`,
        fullName: "Batch4 Platform Admin",
        role: "PLATFORM_ADMIN",
        status: "ACTIVE",
      },
      {
        id: ownerUsrId,
        authUserId: `auth_${ownerUsrId}`,
        email: `p34_b4_own_${runId}@example.test`,
        fullName: "Batch4 Business Owner",
        role: "BUSINESS_OWNER",
        status: "ACTIVE",
      },
    ],
  });

  await prisma.workspace.create({
    data: {
      id: wsId,
      name: `Batch4 Workspace ${runId}`,
      legalName: `Batch4 Legal ${runId}`,
      ownerId: ownerUsrId,
      gstin: "27AABCU9603R1ZM",
      state: "Maharashtra",
      currency: "INR",
      timezone: "Asia/Kolkata",
    },
  });

  await prisma.marketplaceAccount.create({
    data: {
      id: acctId,
      workspaceId: wsId,
      channel: "FLIPKART",
      displayName: `Flipkart ${runId}`,
      externalSellerId: `seller_${runId}`,
      status: "CONNECTED",
      isActive: true,
      syncEnabled: true,
      lastError: "Bearer secret_token_should_redact failed",
      tokenRefreshLockOwner: "worker-secret-owner",
      tokenRefreshGeneration: 1,
      metadataJson: { access_token: "super-secret-token", region: "IN" },
    },
  });

  await prisma.marketplaceCredential.create({
    data: {
      id: credId,
      workspaceId: wsId,
      marketplaceAccountId: acctId,
      version: 1,
      isActive: true,
      keyVersion: "v1",
      encryptedPayload: "ENCRYPTED_SECRET_PAYLOAD_DO_NOT_LEAK",
    },
  });

  await prisma.marketplaceSyncJob.create({
    data: {
      id: jobId,
      workspaceId: wsId,
      marketplaceAccountId: acctId,
      jobType: "ORDER_SYNC",
      status: "QUEUED",
      payloadJson: { client_secret: "secret_123", window: "15m" },
      attempts: 0,
      maxAttempts: 5,
      scheduledAt: new Date(),
    },
  });

  await prisma.webhookEvent.create({
    data: {
      id: webhookId,
      workspaceId: wsId,
      marketplaceAccountId: acctId,
      channel: "FLIPKART",
      eventType: "ORDER_CREATED",
      dedupKey: `dedup_${runId}`,
      resolutionStatus: "RESOLVED",
      signatureVerified: true,
      headersJson: { authorization: "Bearer secret" },
      payloadJson: { orderId: "ext_1" },
    },
  });

  const { platformAdminContext } = await mintPlatformAdminContextViaServerAuth(t, {
    userId: adminUsrId,
    authUserId: `auth_${adminUsrId}`,
    email: `p34_b4_adm_${runId}@example.test`,
  });
  const { tenantContext } = await mintTenantContextViaServerAuth(t, {
    userId: ownerUsrId,
    authUserId: `auth_${ownerUsrId}`,
    email: `p34_b4_own_${runId}@example.test`,
    workspaceId: wsId,
  });

  await t.test("1. Non-admin TenantContext is rejected by Admin services", async () => {
    await assert.rejects(
      () => listBusinessesAdmin(tenantContext, {}),
      (err) => err instanceof ContextAuthorizationError
    );
    await assert.rejects(
      () => listMarketplaceAccountsAdmin(tenantContext, {}),
      (err) => err instanceof ContextAuthorizationError
    );
  });

  await t.test("2. listBusinessesAdmin and getBusinessDetailAdmin return tenant data and reject unknown workspace", async () => {
    const businesses = await listBusinessesAdmin(platformAdminContext, {
      search: runId,
    });
    assert.strictEqual(businesses.length, 1);
    assert.strictEqual(businesses[0].workspaceId, wsId);

    const detail = await getBusinessDetailAdmin(platformAdminContext, wsId);
    assert.strictEqual(detail.workspaceId, wsId);
    assert.strictEqual(detail.marketplaceAccounts.length, 1);
    assert.strictEqual(detail.recentSyncJobs.length, 1);
    assert.strictEqual(detail.recentWebhookEvents.length, 1);

    await assert.rejects(
      () => getBusinessDetailAdmin(platformAdminContext, `missing_${runId}`),
      (err) => err instanceof DomainNotFoundError
    );
  });

  await t.test("3. setBusinessOwnerStatusAdmin suspends and reinstates owner with audit log and blocks self-modification", async () => {
    await assert.rejects(
      () =>
        setBusinessOwnerStatusAdmin(platformAdminContext, {
          targetUserId: adminUsrId,
          nextUserStatus: "SUSPENDED",
          reason: "Self test",
        }),
      (err) => err instanceof DomainConflictError
    );

    const suspended = await setBusinessOwnerStatusAdmin(platformAdminContext, {
      targetUserId: ownerUsrId,
      nextUserStatus: "SUSPENDED",
      reason: "Live test suspension",
    });
    assert.strictEqual(suspended.nextUserStatus, "SUSPENDED");

    const reinstated = await setBusinessOwnerStatusAdmin(platformAdminContext, {
      targetUserId: ownerUsrId,
      nextUserStatus: "ACTIVE",
      reason: "Live test reinstatement",
    });
    assert.strictEqual(reinstated.nextUserStatus, "ACTIVE");
  });

  await t.test("4. Marketplace account governance redacts secrets and updates status flags", async () => {
    const accounts = await listMarketplaceAccountsAdmin(platformAdminContext, {
      targetWorkspaceId: wsId,
    });
    assert.strictEqual(accounts.length, 1);
    assert.strictEqual("encryptedPayload" in accounts[0].credentials[0], false);
    assert.strictEqual("tokenRefreshLockOwner" in accounts[0], false);
    assert.strictEqual(accounts[0].tokenRefreshLocked, true);
    assert.strictEqual(accounts[0].metadataJson.access_token, "[REDACTED]");

    const governed = await governMarketplaceAccountAdmin(platformAdminContext, {
      marketplaceAccountId: acctId,
      nextAccountStatus: "SUSPENDED",
      isActive: false,
      syncEnabled: false,
      reason: "Live test pause",
    });
    assert.strictEqual(governed.status, "SUSPENDED");
    assert.strictEqual(governed.isActive, false);
    assert.strictEqual(governed.syncEnabled, false);
  });

  await t.test("5. Sync job cancel/requeue, webhook listing, and audit logs work end-to-end", async () => {
    const jobs = await listSyncJobsAdmin(platformAdminContext, {
      targetWorkspaceId: wsId,
    });
    assert.strictEqual(jobs.length, 1);
    assert.strictEqual(jobs[0].payloadJson.client_secret, "[REDACTED]");

    const cancelled = await cancelSyncJobAdmin(platformAdminContext, {
      syncJobId: jobId,
      reason: "Live test cancel",
    });
    assert.strictEqual(cancelled.status, "CANCELLED");

    const requeued = await requeueSyncJobAdmin(platformAdminContext, {
      syncJobId: jobId,
      reason: "Live test requeue",
    });
    assert.strictEqual(requeued.status, "QUEUED");

    const webhooks = await listWebhookEventsAdmin(platformAdminContext, {
      targetWorkspaceId: wsId,
    });
    assert.strictEqual(webhooks.length, 1);
    assert.strictEqual(webhooks[0].headersJson.authorization, "[REDACTED]");

    const logs = await listAuditLogsAdmin(platformAdminContext, {
      limit: 50,
    });
    const actorLogs = logs.filter((l) => l.actorId === adminUsrId);
    assert.ok(actorLogs.length >= 5);
  });
});
