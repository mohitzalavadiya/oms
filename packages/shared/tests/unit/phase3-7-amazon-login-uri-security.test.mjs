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

  await t.test("7. Amazon login-uri/continue handles AAL1 MFA_REQUIRED, role/account failures, browser binding, and AAL2 completion", async () => {
    const fs = await import("node:fs");
    const os = await import("node:os");
    const path = await import("node:path");
    const ts = (await import("typescript")).default;
    const { pathToFileURL } = await import("node:url");

    const prevSecret = process.env.SESSION_INACTIVITY_SECRET;
    process.env.SESSION_INACTIVITY_SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oms-amz-continue-"));
    try {
      const state = {
        cookies: [],
        authResult: null,
        authError: null,
        consumedNonces: [],
        oauthCalls: [],
      };
      globalThis.__AMZ_CONTINUE_TEST__ = state;

      const {
        generatePendingBrowserBinding,
        sealPendingAmazonAuthCookie,
        AMAZON_PENDING_AUTH_COOKIE_NAME,
        AMAZON_BROWSER_BIND_COOKIE_NAME,
      } = await import("../../../../apps/web/src/lib/integrations/amazon-login-uri.ts");

      const stubsPath = path.join(tmpDir, "stubs.mjs");
      fs.writeFileSync(
        stubsPath,
        `
        import { ContextAuthorizationError, DomainConflictError } from ${JSON.stringify(pathToFileURL(path.resolve(process.cwd(), "packages/database/dist/index.js")).href)};
        export { ContextAuthorizationError, DomainConflictError };
        export async function cookies() {
          return {
            getAll: () => globalThis.__AMZ_CONTINUE_TEST__.cookies,
            get: (name) => globalThis.__AMZ_CONTINUE_TEST__.cookies.find((c) => c.name === name),
          };
        }
        export async function authenticateSessionTenantContext() {
          if (globalThis.__AMZ_CONTINUE_TEST__.authError) {
            throw globalThis.__AMZ_CONTINUE_TEST__.authError;
          }
          return globalThis.__AMZ_CONTINUE_TEST__.authResult;
        }
        export async function consumePendingAmazonAuthNonce(_ctx, input) {
          globalThis.__AMZ_CONTINUE_TEST__.consumedNonces.push(input);
        }
        export async function initiateAmazonOAuth(_ctx, input) {
          globalThis.__AMZ_CONTINUE_TEST__.oauthCalls.push(input);
          return { state: "oauth_state_123" };
        }
        `,
        "utf8"
      );
      const stubsUrl = pathToFileURL(stubsPath).href;
      const amzUriUrl = pathToFileURL(path.resolve(process.cwd(), "apps/web/src/lib/integrations/amazon-login-uri.ts")).href;

      let src = fs.readFileSync(
        path.resolve(process.cwd(), "apps/web/src/app/api/integrations/amazon/login-uri/continue/route.ts"),
        "utf8"
      );
      const nextServerUrl = pathToFileURL(path.resolve(process.cwd(), "node_modules/next/server.js")).href;
      src = src
        .replace('"next/headers"', JSON.stringify(stubsUrl))
        .replace('"next/server"', JSON.stringify(nextServerUrl))
        .replace('"@oms/database"', JSON.stringify(stubsUrl))
        .replace('"@oms/database/server-auth"', JSON.stringify(stubsUrl))
        .replace('"@/lib/integrations/amazon-login-uri"', JSON.stringify(amzUriUrl));

      const js = ts.transpileModule(src, {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      }).outputText;
      const routePath = path.join(tmpDir, "route.mjs");
      fs.writeFileSync(routePath, js, "utf8");
      const { GET } = await import(pathToFileURL(routePath).href);
      const { ContextAuthorizationError } = await import("../../../../packages/database/dist/index.js");

      const binding = generatePendingBrowserBinding();
      const sealed = sealPendingAmazonAuthCookie({
        amazonCallbackUri: "https://sellercentral.amazon.in/apps/authorize/confirm",
        amazonState: "amz_state_1",
        sellingPartnerId: "A1SELLER",
        version: "beta",
        browserBindingHash: binding.browserBindingHash,
      });

      // 1. AAL1 Business Owner -> redirected to /mfa/challenge without consuming nonce or clearing cookies
      state.cookies = [
        { name: AMAZON_PENDING_AUTH_COOKIE_NAME, value: sealed },
        { name: AMAZON_BROWSER_BIND_COOKIE_NAME, value: binding.browserBindingSecret },
      ];
      state.authError = new ContextAuthorizationError("MFA_REQUIRED", "AAL2 required", 403);
      const mfaRes = await GET(new Request("https://app.sellooms.in/api/integrations/amazon/login-uri/continue"));
      assert.equal(mfaRes.status, 302);
      assert.equal(
        mfaRes.headers.get("location"),
        "https://app.sellooms.in/mfa/challenge?next=%2Fapi%2Fintegrations%2Famazon%2Flogin-uri%2Fcontinue"
      );
      assert.equal(mfaRes.headers.get("referrer-policy"), "no-referrer");
      assert.equal(mfaRes.headers.get("cache-control"), "no-store");
      assert.equal(mfaRes.headers.getSetCookie().length, 0);
      assert.equal(state.consumedNonces.length, 0);

      // 2. Platform Admin -> /admin?error=forbidden + clears pending cookies
      state.authError = new ContextAuthorizationError("FORBIDDEN_ROLE", "Admin forbidden", 403);
      const adminRes = await GET(new Request("https://app.sellooms.in/api/integrations/amazon/login-uri/continue"));
      assert.equal(adminRes.status, 302);
      assert.equal(adminRes.headers.get("location"), "https://app.sellooms.in/admin?error=forbidden");
      assert.ok(adminRes.headers.getSetCookie().some((h) => h.includes(`${AMAZON_PENDING_AUTH_COOKIE_NAME}=;`)));

      // 3. Suspended account -> /login?error=account_suspended
      state.authError = new ContextAuthorizationError("ACCOUNT_SUSPENDED", "Suspended", 403);
      const suspRes = await GET(new Request("https://app.sellooms.in/api/integrations/amazon/login-uri/continue"));
      assert.equal(suspRes.headers.get("location"), "https://app.sellooms.in/login?error=account_suspended");

      // 4. Mismatched browser binding at AAL2 -> rejected without consuming nonce
      state.authError = null;
      state.authResult = { tenantContext: { workspaceId: "ws_1", actorId: "usr_1" } };
      state.cookies = [
        { name: AMAZON_PENDING_AUTH_COOKIE_NAME, value: sealed },
        { name: AMAZON_BROWSER_BIND_COOKIE_NAME, value: "wrong-browser-secret" },
      ];
      const badBindRes = await GET(new Request("https://app.sellooms.in/api/integrations/amazon/login-uri/continue"));
      assert.equal(
        badBindRes.headers.get("location"),
        "https://app.sellooms.in/integrations/amazon?oauth_error=AMAZON_PENDING_FLOW_EXPIRED"
      );
      assert.equal(state.consumedNonces.length, 0);

      // 5. AAL2 Business Owner with valid binding -> consumes nonce & redirects to Amazon callback
      state.cookies = [
        { name: AMAZON_PENDING_AUTH_COOKIE_NAME, value: sealed },
        { name: AMAZON_BROWSER_BIND_COOKIE_NAME, value: binding.browserBindingSecret },
      ];
      const okRes = await GET(new Request("https://app.sellooms.in/api/integrations/amazon/login-uri/continue"));
      assert.equal(okRes.status, 302);
      assert.ok(okRes.headers.get("location")?.startsWith("https://sellercentral.amazon.in/apps/authorize/confirm"));
      assert.equal(state.consumedNonces.length, 1);
      assert.equal(state.oauthCalls.length, 1);
    } finally {
      delete globalThis.__AMZ_CONTINUE_TEST__;
      fs.rmSync(tmpDir, { recursive: true, force: true });
      if (prevSecret === undefined) delete process.env.SESSION_INACTIVITY_SECRET;
      else process.env.SESSION_INACTIVITY_SECRET = prevSecret;
    }
  });
});
