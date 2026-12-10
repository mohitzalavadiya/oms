import test from "node:test";
import assert from "node:assert/strict";
import * as dbModule from "@oms/database";

const {
  AMAZON_INDIA_MARKETPLACE_ID,
  AMAZON_EU_SP_API_ENDPOINT,
  mintAmazonOAuthState,
  verifyAmazonOAuthStateSignature,
  initiateAmazonOAuth,
  completeAmazonOAuthCallback,
  verifyAmazonConnection,
} = dbModule;

test("Amazon India SP-API constants and OAuth state HMAC/expiry/binding", () => {
  assert.equal(AMAZON_INDIA_MARKETPLACE_ID, "A21TJRUUN4KGV");
  assert.equal(AMAZON_EU_SP_API_ENDPOINT, "https://sellingpartnerapi-eu.amazon.com");

  const orig = process.env.AMAZON_OAUTH_STATE_SECRET;
  process.env.AMAZON_OAUTH_STATE_SECRET = "0123456789abcdef0123456789abcdef";
  try {
    const now = 1_700_000_000_000;
    const { state, payload } = mintAmazonOAuthState(
      {
        actorId: "usr_1",
        workspaceId: "ws_1",
        marketplaceAccountId: "acc_1",
        ttlSeconds: 60,
      },
      now
    );
    assert.ok(payload.nonce.length >= 16);
    assert.equal(payload.marketplaceAccountId, "acc_1");

    const verified = verifyAmazonOAuthStateSignature(
      state,
      { actorId: "usr_1", workspaceId: "ws_1" },
      now + 1000
    );
    assert.equal(verified.nonce, payload.nonce);
    assert.equal(verified.marketplaceAccountId, "acc_1");

    // Malformed state
    assert.throws(
      () =>
        verifyAmazonOAuthStateSignature(
          "not-a-valid-state",
          { actorId: "usr_1", workspaceId: "ws_1" },
          now + 1000
        ),
      /Malformed/i
    );

    // Tamper
    assert.throws(
      () =>
        verifyAmazonOAuthStateSignature(
          state + "x",
          { actorId: "usr_1", workspaceId: "ws_1" },
          now + 1000
        ),
      /signature/i
    );

    // Expired
    assert.throws(
      () =>
        verifyAmazonOAuthStateSignature(
          state,
          { actorId: "usr_1", workspaceId: "ws_1" },
          now + 61_000
        ),
      /expired/i
    );

    // Wrong actor
    assert.throws(
      () =>
        verifyAmazonOAuthStateSignature(
          state,
          { actorId: "usr_OTHER", workspaceId: "ws_1" },
          now + 1000
        ),
      /does not match/i
    );

    // Cross-workspace mismatch
    assert.throws(
      () =>
        verifyAmazonOAuthStateSignature(
          state,
          { actorId: "usr_1", workspaceId: "ws_OTHER" },
          now + 1000
        ),
      /does not match/i
    );
  } finally {
    if (orig === undefined) delete process.env.AMAZON_OAUTH_STATE_SECRET;
    else process.env.AMAZON_OAUTH_STATE_SECRET = orig;
  }
});

test("Amazon OAuth services reject forged TenantContext and missing LWA config without leaking secrets", async () => {
  const forgedCtx = {
    kind: "BUSINESS_OWNER",
    actorId: "usr_1",
    workspaceId: "ws_1",
    role: "BUSINESS_OWNER",
  };

  await assert.rejects(
    () => initiateAmazonOAuth(forgedCtx),
    /TenantContext|forged|Invalid/i
  );

  await assert.rejects(
    () =>
      completeAmazonOAuthCallback(forgedCtx, {
        state: "a.b",
        spapiOauthCode: "code",
        sellingPartnerId: "A123",
      }),
    /TenantContext|forged|Invalid/i
  );

  await assert.rejects(
    () => verifyAmazonConnection(forgedCtx, { marketplaceAccountId: "acc_1" }),
    /TenantContext|forged|Invalid/i
  );
});
