import test from "node:test";
import assert from "node:assert/strict";
import db from "@oms/database";
import amazonOAuthSvc from "../../../database/dist/services/amazon-oauth.service.js";
import prismaMod from "../../../database/dist/client.js";
import { mintTenantContextViaServerAuth } from "./helpers/batch1-auth-fixture.mjs";
import * as loginUri from "../../../../apps/web/src/lib/integrations/amazon-login-uri.ts";

const {
  consumePendingAmazonAuthNonce,
  mintAmazonOAuthState,
  completeAmazonOAuthCallback,
} = amazonOAuthSvc;
const { DomainConflictError, DomainValidationError } = db;
const { prisma } = prismaMod;

const TEST_SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef";

test("Amazon Login URI Security Remediation — Runtime Tests", async (t) => {
  const prevSecret = process.env.AMAZON_OAUTH_STATE_SECRET;
  process.env.AMAZON_OAUTH_STATE_SECRET = TEST_SECRET;
  t.after(() => {
    if (prevSecret === undefined) delete process.env.AMAZON_OAUTH_STATE_SECRET;
    else process.env.AMAZON_OAUTH_STATE_SECRET = prevSecret;
  });

  await t.test("1. Browser binding generation & constant-time verification", () => {
    const { browserBindingSecret, browserBindingHash } = loginUri.generatePendingBrowserBinding();
    assert.ok(browserBindingSecret.length >= 32);
    assert.equal(loginUri.verifyPendingBrowserBinding(browserBindingSecret, browserBindingHash), true);
    assert.equal(loginUri.verifyPendingBrowserBinding("wrong-secret-012345678901234567890123456", browserBindingHash), false);
    assert.equal(loginUri.verifyPendingBrowserBinding(null, browserBindingHash), false);
    assert.equal(loginUri.verifyPendingBrowserBinding("", browserBindingHash), false);
  });

  await t.test("2. Pending cookie sealing, tampering, and expiry enforcement", () => {
    const { browserBindingHash } = loginUri.generatePendingBrowserBinding();
    const now = 1_700_000_000_000;
    const token = loginUri.sealPendingAmazonAuthCookie(
      {
        amazonCallbackUri: "https://sellercentral.amazon.in/apps/authorize/confirm",
        amazonState: "amz-state-xyz",
        sellingPartnerId: "A1SELLER123",
        browserBindingHash,
        initiatingActorId: "user-1",
        version: "beta",
      },
      now
    );

    const unsealed = loginUri.unsealPendingAmazonAuthCookie(token, now + 60_000);
    assert.ok(unsealed);
    assert.equal(unsealed.sellingPartnerId, "A1SELLER123");
    assert.equal(unsealed.initiatingActorId, "user-1");
    assert.equal(unsealed.version, "beta");
    assert.match(unsealed.jti, /^[a-f0-9]{32}$/);

    // Expired
    assert.equal(
      loginUri.unsealPendingAmazonAuthCookie(token, now + loginUri.AMAZON_PENDING_AUTH_TTL_SECONDS * 1000 + 1000),
      null
    );

    // Tampered signature
    const [payloadPart, sigPart] = token.split(".");
    const tamperedSig = `${payloadPart}.${sigPart.slice(0, -1)}${sigPart.endsWith("A") ? "B" : "A"}`;
    assert.equal(loginUri.unsealPendingAmazonAuthCookie(tamperedSig, now + 1000), null);

    // Tampered payload
    const badPayload = Buffer.from(JSON.stringify({ ...unsealed, sellingPartnerId: "EVIL999" })).toString("base64url");
    assert.equal(loginUri.unsealPendingAmazonAuthCookie(`${badPayload}.${sigPart}`, now + 1000), null);
  });

  await t.test("3. Amazon Login URI parameter validation rejects open redirects & malformed inputs", () => {
    const valid = loginUri.validateAmazonLoginUriParams(
      new URLSearchParams({
        amazon_callback_uri: "https://sellercentral.amazon.in/apps/authorize/confirm",
        amazon_state: "state-1",
        selling_partner_id: "A21TJRUUN4KGV",
        version: "beta",
      })
    );
    assert.equal(valid.isAmazonFlow, true);
    assert.equal(valid.valid, true);

    const badCases = [
      { amazon_callback_uri: "http://sellercentral.amazon.in/apps/authorize/confirm", amazon_state: "s", selling_partner_id: "A12345" },
      { amazon_callback_uri: "https://evil.example.com/apps/authorize/confirm", amazon_state: "s", selling_partner_id: "A12345" },
      { amazon_callback_uri: "https://sellercentral.amazon.in:8443/apps/authorize/confirm", amazon_state: "s", selling_partner_id: "A12345" },
      { amazon_callback_uri: "https://user:pass@sellercentral.amazon.in/apps/authorize/confirm", amazon_state: "s", selling_partner_id: "A12345" },
      { amazon_callback_uri: "https://sellercentral.amazon.in/apps/authorize/confirm#frag", amazon_state: "s", selling_partner_id: "A12345" },
      { amazon_callback_uri: "https://sellercentral.amazon.in/other/path", amazon_state: "s", selling_partner_id: "A12345" },
      { amazon_callback_uri: "https://sellercentral.amazon.in/apps/authorize/confirm", amazon_state: "s", selling_partner_id: "A12345", version: "alpha" },
    ];
    for (const c of badCases) {
      const res = loginUri.validateAmazonLoginUriParams(new URLSearchParams(c));
      assert.equal(res.isAmazonFlow, true);
      assert.equal(res.valid, false);
    }
  });

  await t.test("4. buildAmazonCallbackRedirectUrl enforces registered redirect_uri & preserves amazon_state", () => {
    const redirect = loginUri.buildAmazonCallbackRedirectUrl(
      {
        amazonCallbackUri: "https://sellercentral.amazon.in/apps/authorize/confirm",
        amazonState: "amz-xyz",
        version: "beta",
      },
      "app-state-123"
    );
    const url = new URL(redirect);
    assert.equal(url.origin, "https://sellercentral.amazon.in");
    assert.equal(url.searchParams.get("amazon_state"), "amz-xyz");
    assert.equal(url.searchParams.get("state"), "app-state-123");
    assert.equal(url.searchParams.get("redirect_uri"), "https://app.sellooms.in/api/integrations/amazon/callback");
    assert.equal(url.searchParams.get("version"), "beta");
  });

  await t.test("5. consumePendingAmazonAuthNonce rejects invalid nonce and maps P2002 replay to OAUTH_PENDING_NONCE_REUSED", async (sub) => {
    const auth = await mintTenantContextViaServerAuth(sub, {
      workspaceId: "ws-1",
      id: "user-1",
    });
    const ctx = auth.tenantContext;
    assert.ok(ctx);

    await assert.rejects(
      () => consumePendingAmazonAuthNonce(ctx, { pendingNonce: "not-hex", sellingPartnerId: "A12345" }),
      (err) => err instanceof DomainValidationError && /Invalid pending Amazon authorization nonce/i.test(err.message)
    );

    const origTx = prisma.$transaction;
    let calls = 0;
    prisma.$transaction = async (fn) => {
      calls += 1;
      if (calls === 1) {
        return fn({
          auditLog: {
            create: async () => ({ id: "audit-1" }),
          },
        });
      }
      throw new Error("Unique constraint failed on the fields: (`idempotencyKey`)");
    };
    try {
      await consumePendingAmazonAuthNonce(ctx, {
        pendingNonce: "0123456789abcdef0123456789abcdef",
        sellingPartnerId: "A12345",
      });
      await assert.rejects(
        () =>
          consumePendingAmazonAuthNonce(ctx, {
            pendingNonce: "0123456789abcdef0123456789abcdef",
            sellingPartnerId: "A12345",
          }),
        (err) => err instanceof DomainConflictError && /already been consumed/i.test(err.message)
      );
    } finally {
      prisma.$transaction = origTx;
    }
  });

  await t.test("6. Final callback rejects seller mismatch before LWA token exchange", async (sub) => {
    const auth = await mintTenantContextViaServerAuth(sub, {
      workspaceId: "ws-1",
      id: "user-1",
    });
    const ctx = auth.tenantContext;
    assert.ok(ctx);
    const { state } = mintAmazonOAuthState({
      actorId: ctx.actorId,
      workspaceId: ctx.workspaceId,
      expectedSellingPartnerId: "A1EXPECTED",
    });
    const prevClientId = process.env.AMAZON_LWA_CLIENT_ID;
    const prevSecret2 = process.env.AMAZON_LWA_CLIENT_SECRET;
    const prevRedirect = process.env.AMAZON_LWA_REDIRECT_URI;
    const prevEnc = process.env.CREDENTIAL_ENCRYPTION_KEY;
    process.env.AMAZON_LWA_CLIENT_ID = "client-id";
    process.env.AMAZON_LWA_CLIENT_SECRET = "client-secret";
    process.env.AMAZON_LWA_REDIRECT_URI = "https://app.sellooms.in/api/integrations/amazon/callback";
    process.env.CREDENTIAL_ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    let fetchCalled = false;
    try {
      await assert.rejects(
        () =>
          completeAmazonOAuthCallback(
            ctx,
            {
              spapiOauthCode: "code-123",
              state,
              sellingPartnerId: "A2DIFFERENT",
              fetchFn: async () => {
                fetchCalled = true;
                return new Response("{}", { status: 200 });
              },
            }
          ),
        (err) => err instanceof DomainConflictError && /does not match pending authorization/i.test(err.message)
      );
      assert.equal(fetchCalled, false);
    } finally {
      if (prevClientId === undefined) delete process.env.AMAZON_LWA_CLIENT_ID;
      else process.env.AMAZON_LWA_CLIENT_ID = prevClientId;
      if (prevSecret2 === undefined) delete process.env.AMAZON_LWA_CLIENT_SECRET;
      else process.env.AMAZON_LWA_CLIENT_SECRET = prevSecret2;
      if (prevRedirect === undefined) delete process.env.AMAZON_LWA_REDIRECT_URI;
      else process.env.AMAZON_LWA_REDIRECT_URI = prevRedirect;
      if (prevEnc === undefined) delete process.env.CREDENTIAL_ENCRYPTION_KEY;
      else process.env.CREDENTIAL_ENCRYPTION_KEY = prevEnc;
    }
  });
});
