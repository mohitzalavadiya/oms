import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import amazonOAuthSvc from "../../../database/dist/services/amazon-oauth.service.js";

const { mintAmazonOAuthState, verifyAmazonOAuthStateSignature } = amazonOAuthSvc;
const repoRoot = resolve(import.meta.dirname, "../../../..");

test("Amazon OAuth Website Authorization Compliance", async (t) => {
  const callbackHandlerSrc = readFileSync(
    resolve(repoRoot, "apps/web/src/lib/integrations/amazon-callback-handler.ts"),
    "utf8"
  );
  const proxySrc = readFileSync(
    resolve(repoRoot, "apps/web/src/proxy.ts"),
    "utf8"
  );
  const loginUriSrc = readFileSync(
    resolve(repoRoot, "apps/web/src/lib/integrations/amazon-login-uri.ts"),
    "utf8"
  );
  const continueRouteSrc = readFileSync(
    resolve(repoRoot, "apps/web/src/app/api/integrations/amazon/login-uri/continue/route.ts"),
    "utf8"
  );
  const loginPageSrc = readFileSync(
    resolve(repoRoot, "apps/web/src/app/login/page.tsx"),
    "utf8"
  );
  const oauthSvcSrc = readFileSync(
    resolve(repoRoot, "packages/database/src/services/amazon-oauth.service.ts"),
    "utf8"
  );

  await t.test("1. Referrer-Policy: no-referrer enforced on callback, proxy, and continue route", () => {
    assert.match(callbackHandlerSrc, /headers\.set\("Referrer-Policy", "no-referrer"\)/);
    assert.match(proxySrc, /pathname === "\/login"/);
    assert.match(proxySrc, /pathname\.startsWith\("\/integrations"\)/);
    assert.match(proxySrc, /pathname\.startsWith\("\/settings\/account"\)/);
    assert.match(proxySrc, /pathname\.startsWith\("\/api\/integrations\/amazon"\)/);
    assert.match(proxySrc, /response\.headers\.set\("Referrer-Policy", "no-referrer"\)/);
    assert.match(continueRouteSrc, /res\.headers\.set\("Referrer-Policy", "no-referrer"\)/);
  });

  await t.test("2. Login URI validation & pending cookie design enforce strict Amazon HTTPS policy", () => {
    assert.match(loginUriSrc, /parsed\.protocol !== "https:"/);
    assert.match(loginUriSrc, /parsed\.username \|\| parsed\.password/);
    assert.match(loginUriSrc, /parsed\.port !== ""/);
    assert.match(loginUriSrc, /parsed\.hash !== ""/);
    assert.match(loginUriSrc, /ALLOWED_SELLER_CENTRAL_HOST_PATTERN/);
    assert.match(loginUriSrc, /\/apps\/authorize\//);
    assert.match(loginUriSrc, /https:\/\/app\.sellooms\.in\/api\/integrations\/amazon\/callback/);
    assert.match(loginUriSrc, /timingSafeEqual/);
  });

  await t.test("3. Continue route requires BUSINESS_OWNER tenantContext and binds sellingPartnerId", () => {
    assert.match(continueRouteSrc, /authenticateSessionTenantContext/);
    assert.match(continueRouteSrc, /if \(!auth\.tenantContext\)/);
    assert.match(continueRouteSrc, /expectedSellingPartnerId:\s*pending\.sellingPartnerId/);
    assert.match(oauthSvcSrc, /OAUTH_SELLER_MISMATCH/);
  });

  await t.test("4. Login page preserves normal login and routes Amazon flow through MFA/continue", () => {
    assert.match(loginPageSrc, /hasAmazonPendingFlow/);
    assert.match(loginPageSrc, /\/api\/integrations\/amazon\/login-uri\/continue/);
  });

  await t.test("5. mintAmazonOAuthState binds expectedSellingPartnerId and verifies cleanly", () => {
    const prevSecret = process.env.AMAZON_OAUTH_STATE_SECRET;
    process.env.AMAZON_OAUTH_STATE_SECRET = "0123456789abcdef0123456789abcdef";
    try {
      const { state } = mintAmazonOAuthState({
        actorId: "user-1",
        workspaceId: "ws-1",
        expectedSellingPartnerId: "A1SELLER123",
      });
      const verified = verifyAmazonOAuthStateSignature(state, {
        actorId: "user-1",
        workspaceId: "ws-1",
      });
      assert.equal(verified.expectedSellingPartnerId, "A1SELLER123");
      assert.equal(verified.workspaceId, "ws-1");
      assert.throws(() =>
        verifyAmazonOAuthStateSignature(state, {
          actorId: "user-1",
          workspaceId: "ws-other",
        })
      );
    } finally {
      if (prevSecret === undefined) {
        delete process.env.AMAZON_OAUTH_STATE_SECRET;
      } else {
        process.env.AMAZON_OAUTH_STATE_SECRET = prevSecret;
      }
    }
  });
});
