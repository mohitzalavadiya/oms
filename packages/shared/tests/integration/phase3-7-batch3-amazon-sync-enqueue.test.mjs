import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import db from "@oms/database";
import { mintTenantContextViaServerAuth } from "../unit/helpers/batch1-auth-fixture.mjs";

const {
  prisma,
  initiateAmazonOAuth,
  completeAmazonOAuthCallback,
  enqueueSyncJob,
  listSyncJobs,
  listWorkspaceMarketplaceConnections,
  disconnectMarketplaceAccount,
} = db;

const TEST_MASTER_KEY = Buffer.alloc(32, 0x42).toString("base64");

test("Phase 3.7 Batch 3 — Live PostgreSQL Amazon UI sync enqueue, coalescing, isolation & disconnect", async (t) => {
  const prevStateSecret = process.env.AMAZON_OAUTH_STATE_SECRET;
  const prevRedirectUri = process.env.AMAZON_OAUTH_REDIRECT_URI;
  const prevAppId = process.env.AMAZON_SP_API_APP_ID;
  const prevClientId = process.env.AMAZON_LWA_CLIENT_ID;
  const prevClientSecret = process.env.AMAZON_LWA_CLIENT_SECRET;
  const prevMasterKey = process.env.CREDENTIAL_ENCRYPTION_KEYS;
  const prevKeyVersion = process.env.CREDENTIAL_ENCRYPTION_ACTIVE_KEY_VERSION;

  process.env.AMAZON_OAUTH_STATE_SECRET = "0123456789abcdef0123456789abcdef";
  process.env.AMAZON_LWA_CLIENT_ID = "amzn1.application-oa2-client.test";
  process.env.AMAZON_LWA_CLIENT_SECRET = "test-lwa-client-secret";
  process.env.AMAZON_OAUTH_REDIRECT_URI = "https://oms.example.com/api/integrations/amazon/callback";
  process.env.AMAZON_SP_API_APP_ID = "amzn1.sp.solution.test";
  process.env.CREDENTIAL_ENCRYPTION_ACTIVE_KEY_VERSION = "v1";
  process.env.CREDENTIAL_ENCRYPTION_KEYS = JSON.stringify({ v1: TEST_MASTER_KEY });

  const suffix = randomUUID().slice(0, 8);
  const userId = `usr_amz3_${suffix}`;
  const workspaceId = `ws_amz3_${suffix}`;
  const otherUserId = `usr_amz3o_${suffix}`;
  const otherWorkspaceId = `ws_amz3o_${suffix}`;

  await prisma.user.create({
    data: {
      id: userId,
      authUserId: `auth3_${suffix}`,
      email: `amz3_${suffix}@example.com`,
      fullName: "Amazon Batch 3 Owner",
      role: "BUSINESS_OWNER",
      status: "ACTIVE",
    },
  });
  await prisma.workspace.create({
    data: { id: workspaceId, name: `Amazon Batch 3 Workspace ${suffix}`, ownerId: userId },
  });
  await prisma.user.create({
    data: {
      id: otherUserId,
      authUserId: `auth3o_${suffix}`,
      email: `amz3o_${suffix}@example.com`,
      fullName: "Other Owner",
      role: "BUSINESS_OWNER",
      status: "ACTIVE",
    },
  });
  await prisma.workspace.create({
    data: { id: otherWorkspaceId, name: `Other Workspace ${suffix}`, ownerId: otherUserId },
  });

  const auth1 = await mintTenantContextViaServerAuth(t, {
    userId,
    authUserId: `auth3_${suffix}`,
    workspaceId,
    email: `amz3_${suffix}@example.com`,
    fullName: "Amazon Batch 3 Owner",
  });
  const auth2 = await mintTenantContextViaServerAuth(t, {
    userId: otherUserId,
    authUserId: `auth3o_${suffix}`,
    workspaceId: otherWorkspaceId,
    email: `amz3o_${suffix}@example.com`,
    fullName: "Other Owner",
  });

  const ctx = auth1.tenantContext;
  const otherCtx = auth2.tenantContext;

  try {
    // 1. Connect Amazon account via Batch 1 OAuth
    const initRes = await initiateAmazonOAuth(ctx);
    const state = new URL(initRes.authorizationUrl).searchParams.get("state");
    const { marketplaceAccountId } = await completeAmazonOAuthCallback(
      ctx,
      { state, spapiOauthCode: "code_b3", sellingPartnerId: `A_B3_${suffix.toUpperCase()}` },
      async () =>
        new Response(
          JSON.stringify({ refresh_token: "Atzr|batch3-refresh", access_token: "Atza|init" }),
          { status: 200 }
        )
    );

    // 2. Redacted connection read model never exposes encryptedPayload
    const connections = await listWorkspaceMarketplaceConnections(ctx);
    const amazonAcct = connections.accounts.find((a) => a.id === marketplaceAccountId);
    assert.ok(amazonAcct);
    assert.equal(amazonAcct.status, "CONNECTED");
    assert.equal("encryptedPayload" in (amazonAcct.credentials[0] ?? {}), false);

    // 3. Enqueue ORDER_SYNC and verify duplicate/concurrent coalescing
    const firstEnqueue = await enqueueSyncJob(ctx, {
      marketplaceAccountId,
      jobType: "ORDER_SYNC",
    });
    assert.equal(firstEnqueue.enqueued, true);
    assert.equal(firstEnqueue.job.status, "QUEUED");

    const secondEnqueue = await enqueueSyncJob(ctx, {
      marketplaceAccountId,
      jobType: "ORDER_SYNC",
    });
    assert.equal(secondEnqueue.coalesced, true);
    assert.equal(secondEnqueue.job.id, firstEnqueue.job.id);

    // 4. Cross-workspace isolation on enqueue & sync history
    await assert.rejects(
      () => enqueueSyncJob(otherCtx, { marketplaceAccountId, jobType: "ORDER_SYNC" }),
      /not found/i
    );
    const otherJobs = await listSyncJobs(otherCtx, { limit: 50 });
    assert.equal(otherJobs.some((j) => j.marketplaceAccountId === marketplaceAccountId), false);

    // 5. Disconnect revokes active credentials and cancels queued ORDER_SYNC job
    await disconnectMarketplaceAccount(ctx, { marketplaceAccountId });
    const jobsAfterDisconnect = await listSyncJobs(ctx, { limit: 10 });
    const cancelledJob = jobsAfterDisconnect.find((j) => j.id === firstEnqueue.job.id);
    assert.equal(cancelledJob?.status, "CANCELLED");
  } finally {
    await prisma.auditLog.deleteMany({ where: { workspaceId: { in: [workspaceId, otherWorkspaceId] } } });
    await prisma.marketplaceSyncJob.deleteMany({ where: { workspaceId: { in: [workspaceId, otherWorkspaceId] } } });
    await prisma.marketplaceCredential.deleteMany({ where: { workspaceId: { in: [workspaceId, otherWorkspaceId] } } });
    await prisma.marketplaceAccount.deleteMany({ where: { workspaceId: { in: [workspaceId, otherWorkspaceId] } } });
    await prisma.workspace.deleteMany({ where: { id: { in: [workspaceId, otherWorkspaceId] } } });
    await prisma.user.deleteMany({ where: { id: { in: [userId, otherUserId] } } });

    if (prevStateSecret === undefined) delete process.env.AMAZON_OAUTH_STATE_SECRET;
    else process.env.AMAZON_OAUTH_STATE_SECRET = prevStateSecret;
    if (prevRedirectUri === undefined) delete process.env.AMAZON_OAUTH_REDIRECT_URI;
    else process.env.AMAZON_OAUTH_REDIRECT_URI = prevRedirectUri;
    if (prevAppId === undefined) delete process.env.AMAZON_SP_API_APP_ID;
    else process.env.AMAZON_SP_API_APP_ID = prevAppId;
    if (prevClientId === undefined) delete process.env.AMAZON_LWA_CLIENT_ID;
    else process.env.AMAZON_LWA_CLIENT_ID = prevClientId;
    if (prevClientSecret === undefined) delete process.env.AMAZON_LWA_CLIENT_SECRET;
    else process.env.AMAZON_LWA_CLIENT_SECRET = prevClientSecret;
    if (prevMasterKey === undefined) delete process.env.CREDENTIAL_ENCRYPTION_KEYS;
    else process.env.CREDENTIAL_ENCRYPTION_KEYS = prevMasterKey;
    if (prevKeyVersion === undefined) delete process.env.CREDENTIAL_ENCRYPTION_ACTIVE_KEY_VERSION;
    else process.env.CREDENTIAL_ENCRYPTION_ACTIVE_KEY_VERSION = prevKeyVersion;
  }
});
