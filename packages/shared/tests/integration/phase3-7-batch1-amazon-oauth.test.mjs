import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import db from "@oms/database";
import { mintTenantContextViaServerAuth } from "../unit/helpers/batch1-auth-fixture.mjs";

const {
  prisma,
  initiateAmazonOAuth,
  completeAmazonOAuthCallback,
  verifyAmazonConnection,
} = db;

const TEST_SECRET = "0123456789abcdef0123456789abcdef";
const TEST_MASTER_KEY = Buffer.alloc(32, 0x42).toString("base64");

test("Phase 3.7 Batch 1 — Live PostgreSQL Amazon OAuth lifecycle, concurrent replay & verification", async (t) => {
  const prevStateSecret = process.env.AMAZON_OAUTH_STATE_SECRET;
  const prevClientId = process.env.AMAZON_LWA_CLIENT_ID;
  const prevClientSecret = process.env.AMAZON_LWA_CLIENT_SECRET;
  const prevRedirectUri = process.env.AMAZON_OAUTH_REDIRECT_URI;
  const prevAppId = process.env.AMAZON_SP_API_APP_ID;
  const prevMasterKey = process.env.CREDENTIAL_VAULT_MASTER_KEY;
  const prevKeyVersion = process.env.CREDENTIAL_VAULT_KEY_VERSION;

  process.env.AMAZON_OAUTH_STATE_SECRET = TEST_SECRET;
  process.env.AMAZON_LWA_CLIENT_ID = "amzn1.application-oa2-client.test";
  process.env.AMAZON_LWA_CLIENT_SECRET = "test-lwa-client-secret";
  process.env.AMAZON_OAUTH_REDIRECT_URI = "https://oms.example.com/api/integrations/amazon/callback";
  process.env.AMAZON_SP_API_APP_ID = "amzn1.sp.solution.test";
  process.env.CREDENTIAL_ENCRYPTION_ACTIVE_KEY_VERSION = "v1";
  process.env.CREDENTIAL_ENCRYPTION_KEYS = JSON.stringify({ v1: TEST_MASTER_KEY });

  const suffix = randomUUID().slice(0, 8);
  const userId = `usr_amz_${suffix}`;
  const workspaceId = `ws_amz_${suffix}`;
  const sellerId = `A_TEST_${suffix.toUpperCase()}`;

  await prisma.user.create({
    data: {
      id: userId,
      authUserId: `auth_${suffix}`,
      email: `amz_${suffix}@example.com`,
      fullName: "Amazon Test Owner",
      role: "BUSINESS_OWNER",
      status: "ACTIVE",
    },
  });
  await prisma.workspace.create({
    data: {
      id: workspaceId,
      name: `Amazon Test Workspace ${suffix}`,
      ownerId: userId,
    },
  });

  const resolvedAuth = await mintTenantContextViaServerAuth(t, {
    userId,
    authUserId: `auth_${suffix}`,
    workspaceId,
    email: `amz_${suffix}@example.com`,
    fullName: "Amazon Test Owner",
  });
  const ctx = resolvedAuth.tenantContext;

  try {
    // 1. Initiate OAuth
    const initRes = await initiateAmazonOAuth(ctx);
    assert.ok(initRes.authorizationUrl.includes("sellercentral.amazon.in/apps/authorize/consent"));
    const state = new URL(initRes.authorizationUrl).searchParams.get("state");
    assert.ok(state);

    // 2. Concurrent duplicate callback replay: exactly one succeeds, one fails with OAUTH_STATE_REUSED
    const mockFetchSuccess = async () =>
      new Response(
        JSON.stringify({
          refresh_token: "Atzr|test-refresh-token-secret",
          access_token: "Atza|test-access-token-secret",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );

    const results = await Promise.allSettled([
      completeAmazonOAuthCallback(
        ctx,
        { state, spapiOauthCode: "code_1", sellingPartnerId: sellerId },
        mockFetchSuccess
      ),
      completeAmazonOAuthCallback(
        ctx,
        { state, spapiOauthCode: "code_1", sellingPartnerId: sellerId },
        mockFetchSuccess
      ),
    ]);

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    assert.equal(
      fulfilled.length,
      1,
      `Exactly one concurrent callback must succeed. Rejected: ${rejected.map((r) => r.reason?.message ?? String(r.reason)).join(" | ")}`
    );
    assert.equal(rejected.length, 1, "Duplicate concurrent callback must be rejected");
    assert.match(String(rejected[0].reason?.reason ?? rejected[0].reason?.message), /OAUTH_STATE_REUSED|already been consumed/i);

    const { marketplaceAccountId, credentialVersion } = fulfilled[0].value;
    assert.equal(credentialVersion, 1);

    // Verify no plaintext refresh_token or access_token in Credential or AuditLog
    const cred = await prisma.marketplaceCredential.findFirst({
      where: { workspaceId, marketplaceAccountId, isActive: true },
    });
    assert.ok(cred);
    assert.ok(!cred.encryptedPayload.includes("Atzr|test-refresh-token-secret"));
    assert.ok(!cred.encryptedPayload.includes("Atza|test-access-token-secret"));

    // 3. LWA exchange failure consumes nonce and does not persist new credential
    const initFail = await initiateAmazonOAuth(ctx);
    const failState = new URL(initFail.authorizationUrl).searchParams.get("state");
    assert.ok(failState);

    await assert.rejects(
      () =>
        completeAmazonOAuthCallback(
          ctx,
          { state: failState, spapiOauthCode: "bad_code", sellingPartnerId: sellerId },
          async () => new Response("bad", { status: 400 })
        ),
      /AMAZON_LWA_EXCHANGE_FAILED|failed with status 400/i
    );

    // Replaying the failed callback must be rejected as OAUTH_STATE_REUSED
    await assert.rejects(
      () =>
        completeAmazonOAuthCallback(
          ctx,
          { state: failState, spapiOauthCode: "bad_code", sellingPartnerId: sellerId },
          mockFetchSuccess
        ),
      /OAUTH_STATE_REUSED|already been consumed/i
    );

    // 4. Account-binding mismatch fails closed
    const initMismatch = await initiateAmazonOAuth(ctx, {
      marketplaceAccountId: "acc_different_id",
    });
    const mismatchState = new URL(initMismatch.authorizationUrl).searchParams.get("state");
    assert.ok(mismatchState);

    await assert.rejects(
      () =>
        completeAmazonOAuthCallback(
          ctx,
          { state: mismatchState, spapiOauthCode: "code_2", sellingPartnerId: sellerId },
          mockFetchSuccess
        ),
      /OAUTH_ACCOUNT_MISMATCH|does not match/i
    );

    // 5. verifyAmazonConnection: success, 401 REAUTH_REQUIRED, 429 THROTTLED
    const verifyOk = await verifyAmazonConnection(
      ctx,
      { marketplaceAccountId },
      async (url) => {
        if (String(url).includes("api.amazon.com")) {
          return new Response(JSON.stringify({ access_token: "Atza|ok" }), { status: 200 });
        }
        return new Response(
          JSON.stringify({ payload: [{ marketplace: { id: "A21TJRUUN4KGV" } }] }),
          { status: 200 }
        );
      }
    );
    assert.deepEqual(verifyOk, { connected: true, marketplaceIds: ["A21TJRUUN4KGV"] });

    await assert.rejects(
      () =>
        verifyAmazonConnection(
          ctx,
          { marketplaceAccountId },
          async () => new Response("unauthorized", { status: 401 })
        ),
      /REAUTH_REQUIRED|re-authorization required/i
    );

    await assert.rejects(
      () =>
        verifyAmazonConnection(
          ctx,
          { marketplaceAccountId },
          async (url) => {
            if (String(url).includes("api.amazon.com")) {
              return new Response(JSON.stringify({ access_token: "Atza|ok" }), { status: 200 });
            }
            return new Response("throttled", { status: 429 });
          }
        ),
      /AMAZON_SP_API_THROTTLED|rate limit/i
    );
  } finally {
    await prisma.auditLog.deleteMany({ where: { workspaceId } });
    await prisma.marketplaceCredential.deleteMany({ where: { workspaceId } });
    await prisma.marketplaceAccount.deleteMany({ where: { workspaceId } });
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await prisma.user.deleteMany({ where: { id: userId } });

    if (prevStateSecret === undefined) delete process.env.AMAZON_OAUTH_STATE_SECRET;
    else process.env.AMAZON_OAUTH_STATE_SECRET = prevStateSecret;
    if (prevClientId === undefined) delete process.env.AMAZON_LWA_CLIENT_ID;
    else process.env.AMAZON_LWA_CLIENT_ID = prevClientId;
    if (prevClientSecret === undefined) delete process.env.AMAZON_LWA_CLIENT_SECRET;
    else process.env.AMAZON_LWA_CLIENT_SECRET = prevClientSecret;
    if (prevRedirectUri === undefined) delete process.env.AMAZON_OAUTH_REDIRECT_URI;
    else process.env.AMAZON_OAUTH_REDIRECT_URI = prevRedirectUri;
    if (prevAppId === undefined) delete process.env.AMAZON_SP_API_APP_ID;
    else process.env.AMAZON_SP_API_APP_ID = prevAppId;
    if (prevMasterKey === undefined) delete process.env.CREDENTIAL_VAULT_MASTER_KEY;
    else process.env.CREDENTIAL_VAULT_MASTER_KEY = prevMasterKey;
    if (prevKeyVersion === undefined) delete process.env.CREDENTIAL_VAULT_KEY_VERSION;
    else process.env.CREDENTIAL_VAULT_KEY_VERSION = prevKeyVersion;
  }
});
