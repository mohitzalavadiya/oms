import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import db from "@oms/database";

const { ContextAuthorizationError, DomainConflictError } = db;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../../..");
const WEB_SRC = path.join(REPO_ROOT, "apps/web/src");

function transpileWebTsToMjs(relPath, outPath) {
  const source = fs.readFileSync(path.join(WEB_SRC, relPath), "utf8");
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
    },
  });
  fs.writeFileSync(outPath, transpiled.outputText, "utf8");
}

test("Phase 3.7 Batch 4 — Callback Browser Redirect vs JSON & Sync Diagnostics Serialization", async (t) => {
  const tempDir = fs.mkdtempSync(path.join(__dirname, ".tmp-b4-unit-"));
  t.after(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  transpileWebTsToMjs(
    "lib/integrations/amazon-callback-handler.ts",
    path.join(tempDir, "amazon-callback-handler.mjs")
  );
  transpileWebTsToMjs(
    "lib/integrations/serializers.ts",
    path.join(tempDir, "serializers.mjs")
  );

  const callbackMod = await import(
    pathToFileURL(path.join(tempDir, "amazon-callback-handler.mjs")).href
  );
  const serializersMod = await import(
    pathToFileURL(path.join(tempDir, "serializers.mjs")).href
  );

  const {
    isBrowserNavigationRequest,
    toAllowlistedOAuthErrorCode,
    handleAmazonOAuthCallbackRequest,
  } = callbackMod;
  const { serializeSyncHistoryJob } = serializersMod;

  const validDeps = {
    getCookies: async () => [{ name: "sb-access-token", value: "tok" }],
    authenticateSessionTenantContext: async () => ({
      tenantContext: { kind: "BUSINESS_OWNER", actorId: "usr_1", workspaceId: "ws_1" },
    }),
    completeAmazonOAuthCallback: async () => ({
      marketplaceAccountId: "acc_amz_1",
      credentialVersion: 1,
    }),
  };

  await t.test("1. Browser vs non-browser request detection and allowlisted error codes", () => {
    assert.equal(isBrowserNavigationRequest(new Headers({ "sec-fetch-mode": "navigate" })), true);
    assert.equal(isBrowserNavigationRequest(new Headers({ accept: "text/html,application/xhtml+xml" })), true);
    assert.equal(isBrowserNavigationRequest(new Headers({ accept: "application/json" })), false);

    assert.equal(toAllowlistedOAuthErrorCode("OAUTH_STATE_EXPIRED"), "OAUTH_STATE_EXPIRED");
    assert.equal(toAllowlistedOAuthErrorCode("SECRET_LEAK_Atzr|123"), "CALLBACK_FAILED");
  });

  await t.test("2. Browser navigation callback redirects to fixed local /integrations/amazon?connected=1", async () => {
    const req = new Request(
      "https://oms.example.com/api/integrations/amazon/callback?state=s1&spapi_oauth_code=c1&selling_partner_id=A123",
      { headers: { "sec-fetch-mode": "navigate", accept: "text/html" } }
    );
    const res = await handleAmazonOAuthCallbackRequest(req, validDeps);
    assert.equal(res.status, 302);
    const loc = res.headers.get("location");
    assert.equal(loc, "https://oms.example.com/integrations/amazon?connected=1");
    assert.ok(!loc.includes("spapi_oauth_code"));
    assert.ok(!loc.includes("state="));
  });

  await t.test("3. Browser navigation failure redirects with allowlisted error code only", async () => {
    const req = new Request(
      "https://oms.example.com/api/integrations/amazon/callback?state=s1&spapi_oauth_code=c1&selling_partner_id=A123",
      { headers: { "sec-fetch-mode": "navigate" } }
    );
    const expiredRes = await handleAmazonOAuthCallbackRequest(req, {
      ...validDeps,
      completeAmazonOAuthCallback: async () => {
        throw new DomainConflictError("Expired state", "OAUTH_STATE_EXPIRED");
      },
    });
    assert.equal(expiredRes.status, 302);
    assert.equal(
      expiredRes.headers.get("location"),
      "https://oms.example.com/integrations/amazon?oauth_error=OAUTH_STATE_EXPIRED"
    );

    const unauthRes = await handleAmazonOAuthCallbackRequest(req, {
      ...validDeps,
      authenticateSessionTenantContext: async () => {
        throw new ContextAuthorizationError("UNAUTHENTICATED_USER", "Auth required", 401);
      },
    });
    assert.equal(unauthRes.status, 302);
    assert.equal(
      unauthRes.headers.get("location"),
      "https://oms.example.com/integrations/amazon?oauth_error=UNAUTHENTICATED_USER"
    );
  });

  await t.test("4. Non-browser API caller preserves Batch 1 JSON contract", async () => {
    const req = new Request(
      "https://oms.example.com/api/integrations/amazon/callback?state=s1&spapi_oauth_code=c1&selling_partner_id=A123",
      { headers: { accept: "application/json" } }
    );
    const res = await handleAmazonOAuthCallbackRequest(req, validDeps);
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.deepEqual(json, {
      connected: true,
      marketplaceAccountId: "acc_amz_1",
      credentialVersion: 1,
    });
  });

  await t.test("5. serializeSyncHistoryJob preserves resultSummary safely", () => {
    const now = new Date("2026-12-09T10:00:00.000Z");
    const serialized = serializeSyncHistoryJob(
      {
        id: "job_1",
        marketplaceAccountId: "acc_1",
        jobType: "ORDER_SYNC",
        status: "COMPLETED",
        attempts: 1,
        maxAttempts: 5,
        scheduledAt: now,
        startedAt: now,
        completedAt: now,
        lastError: null,
        createdAt: now,
      },
      { channel: "AMAZON", displayName: "Amazon India" },
      { pagesFetched: 3, chunksCompleted: 1, ordersProcessed: 12, cancelledCount: 1 }
    );
    assert.deepEqual(serialized.resultSummary, {
      pagesFetched: 3,
      chunksCompleted: 1,
      ordersProcessed: 12,
      cancelledCount: 1,
    });
    assert.equal("encryptedPayload" in serialized, false);
  });
});
