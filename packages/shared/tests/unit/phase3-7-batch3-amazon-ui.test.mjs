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

function transpileWebTsToMjs(relPath, outPath, rewriteRelative = {}) {
  const source = fs.readFileSync(path.join(WEB_SRC, relPath), "utf8");
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
    },
  });
  let code = transpiled.outputText;
  for (const [from, to] of Object.entries(rewriteRelative)) {
    code = code.replaceAll(from, to);
  }
  fs.writeFileSync(outPath, code, "utf8");
}

const VALID_ENV = {
  AMAZON_LWA_CLIENT_ID: "amzn1.application-oa2-client.test",
  AMAZON_LWA_CLIENT_SECRET: "test-lwa-client-secret",
  AMAZON_OAUTH_REDIRECT_URI: "https://oms.example.com/api/integrations/amazon/callback",
  AMAZON_SP_API_APP_ID: "amzn1.sp.solution.test",
  AMAZON_OAUTH_STATE_SECRET: "0123456789abcdef0123456789abcdef",
};

test("Phase 3.7 Batch 3 — Amazon Server Handlers Runtime Suite", async (t) => {
  const tempDir = fs.mkdtempSync(path.join(__dirname, ".tmp-b3-amz-"));
  t.after(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  transpileWebTsToMjs("lib/integrations/handlers.ts", path.join(tempDir, "handlers.mjs"));
  transpileWebTsToMjs(
    "lib/integrations/amazon-handlers.ts",
    path.join(tempDir, "amazon-handlers.mjs"),
    { 'from "./handlers"': 'from "./handlers.mjs"' }
  );

  const amazonHandlers = await import(
    pathToFileURL(path.join(tempDir, "amazon-handlers.mjs")).href
  );
  const {
    isAmazonOAuthConfigured,
    executeInitiateAmazonOAuth,
    executeEnqueueAmazonOrderSync,
    executeVerifyAmazonConnection,
  } = amazonHandlers;

  const serverTenantCtx = {
    kind: "BUSINESS_OWNER",
    actorId: "usr_server_1",
    workspaceId: "ws_server_1",
    role: "BUSINESS_OWNER",
  };

  await t.test("1. Configuration: validates complete vs missing/short Amazon SP-API config and fails closed", async () => {
    assert.equal(isAmazonOAuthConfigured(VALID_ENV), true);
    assert.equal(isAmazonOAuthConfigured({ ...VALID_ENV, AMAZON_LWA_CLIENT_ID: "" }), false);
    assert.equal(isAmazonOAuthConfigured({ ...VALID_ENV, AMAZON_SP_API_APP_ID: " " }), false);
    assert.equal(isAmazonOAuthConfigured({ ...VALID_ENV, AMAZON_OAUTH_STATE_SECRET: "too-short" }), false);

    let oauthCalls = 0;
    let enqueueCalls = 0;
    const unconfiguredDeps = {
      requireWorkspace: async () => ({ tenantContext: serverTenantCtx }),
      initiateAmazonOAuth: async () => {
        oauthCalls += 1;
        return { authorizationUrl: "https://example.com", nonce: "n", expiresAt: 1 };
      },
      enqueueSyncJob: async () => {
        enqueueCalls += 1;
        throw new Error("should not enqueue");
      },
      verifyAmazonConnection: async () => ({ connected: true, marketplaceIds: [] }),
      revalidateIntegrationsPaths: () => {},
      env: { ...VALID_ENV, AMAZON_LWA_CLIENT_SECRET: "" },
    };

    const oauthRes = await executeInitiateAmazonOAuth(undefined, unconfiguredDeps);
    assert.equal(oauthRes.success, false);
    assert.equal(oauthRes.code, "AMAZON_SP_API_NOT_CONFIGURED");
    assert.equal(oauthCalls, 0);

    const syncRes = await executeEnqueueAmazonOrderSync(
      { marketplaceAccountId: "acc_1" },
      unconfiguredDeps
    );
    assert.equal(syncRes.success, false);
    assert.equal(syncRes.code, "AMAZON_SP_API_NOT_CONFIGURED");
    assert.equal(enqueueCalls, 0);
  });

  await t.test("2. Workspace authorization: requireWorkspace rejection blocks all Amazon operations", async () => {
    let serviceCalls = 0;
    const unauthDeps = {
      requireWorkspace: async () => {
        throw new ContextAuthorizationError("UNAUTHENTICATED_USER", "Authentication required", 401);
      },
      initiateAmazonOAuth: async () => {
        serviceCalls += 1;
        return { authorizationUrl: "https://example.com", nonce: "n", expiresAt: 1 };
      },
      enqueueSyncJob: async () => {
        serviceCalls += 1;
        throw new Error("should not enqueue");
      },
      verifyAmazonConnection: async () => {
        serviceCalls += 1;
        return { connected: true, marketplaceIds: [] };
      },
      revalidateIntegrationsPaths: () => {},
      env: VALID_ENV,
    };

    const r1 = await executeInitiateAmazonOAuth(undefined, unauthDeps);
    const r2 = await executeEnqueueAmazonOrderSync({ marketplaceAccountId: "acc_1" }, unauthDeps);
    const r3 = await executeVerifyAmazonConnection({ marketplaceAccountId: "acc_1" }, unauthDeps);

    assert.equal(r1.success, false);
    assert.equal(r1.code, "INTERNAL_ERROR");
    assert.equal(r2.success, false);
    assert.equal(r2.code, "INTERNAL_ERROR");
    assert.equal(r3.success, false);
    assert.equal(r3.code, "INTERNAL_ERROR");
    assert.equal(serviceCalls, 0);
  });

  await t.test("3. OAuth initiation: invokes initiateAmazonOAuth with server tenantContext and returns authorizationUrl", async () => {
    let capturedCtx = null;
    let capturedInput = null;
    const res = await executeInitiateAmazonOAuth(
      { marketplaceAccountId: "acc_existing_1" },
      {
        requireWorkspace: async () => ({ tenantContext: serverTenantCtx }),
        initiateAmazonOAuth: async (ctx, input) => {
          capturedCtx = ctx;
          capturedInput = input;
          return {
            authorizationUrl: "https://sellercentral.amazon.in/apps/authorize/consent?state=signed",
            nonce: "nonce_123",
            expiresAt: 1_700_000_600,
          };
        },
        enqueueSyncJob: async () => {
          throw new Error("unused");
        },
        verifyAmazonConnection: async () => ({ connected: true, marketplaceIds: [] }),
        revalidateIntegrationsPaths: () => {},
        env: VALID_ENV,
      }
    );

    assert.equal(res.success, true);
    assert.equal(capturedCtx, serverTenantCtx);
    assert.deepEqual(capturedInput, { marketplaceAccountId: "acc_existing_1" });
    assert.equal(
      res.data?.authorizationUrl,
      "https://sellercentral.amazon.in/apps/authorize/consent?state=signed"
    );
    assert.equal(res.data?.expiresAt, 1_700_000_600);
  });

  await t.test("4. Manual Orders sync: handles validation, newly enqueued job, and coalesced duplicate job", async () => {
    let revalidatedSlug = null;
    const baseDeps = {
      requireWorkspace: async () => ({ tenantContext: serverTenantCtx }),
      initiateAmazonOAuth: async () => {
        throw new Error("unused");
      },
      verifyAmazonConnection: async () => ({ connected: true, marketplaceIds: [] }),
      revalidateIntegrationsPaths: (slug) => {
        revalidatedSlug = slug;
      },
      env: VALID_ENV,
    };

    const invalidRes = await executeEnqueueAmazonOrderSync(
      { marketplaceAccountId: "   " },
      {
        ...baseDeps,
        enqueueSyncJob: async () => {
          throw new Error("should not enqueue");
        },
      }
    );
    assert.equal(invalidRes.success, false);
    assert.equal(invalidRes.code, "VALIDATION_ERROR");

    const enqueuedRes = await executeEnqueueAmazonOrderSync(
      { marketplaceAccountId: "acc_amz_1" },
      {
        ...baseDeps,
        enqueueSyncJob: async (ctx, input) => {
          assert.equal(ctx, serverTenantCtx);
          assert.deepEqual(input, { marketplaceAccountId: "acc_amz_1", jobType: "ORDER_SYNC" });
          return {
            enqueued: true,
            idempotent: false,
            coalesced: false,
            job: { id: "job_new_1", status: "QUEUED" },
          };
        },
      }
    );
    assert.equal(enqueuedRes.success, true);
    assert.equal(revalidatedSlug, "amazon");
    assert.deepEqual(enqueuedRes.data, {
      jobId: "job_new_1",
      status: "QUEUED",
      enqueued: true,
      coalesced: false,
    });

    const coalescedRes = await executeEnqueueAmazonOrderSync(
      { marketplaceAccountId: "acc_amz_1" },
      {
        ...baseDeps,
        enqueueSyncJob: async () => ({
          enqueued: false,
          idempotent: false,
          coalesced: true,
          job: { id: "job_running_1", status: "RUNNING" },
        }),
      }
    );
    assert.equal(coalescedRes.success, true);
    assert.equal(coalescedRes.data?.coalesced, true);
    assert.equal(coalescedRes.data?.status, "RUNNING");
  });

  await t.test("5. Connection verification: returns marketplaceIds, maps REAUTH_REQUIRED, and redacts unexpected errors", async () => {
    let revalidated = false;
    const okRes = await executeVerifyAmazonConnection(
      { marketplaceAccountId: "acc_amz_1" },
      {
        requireWorkspace: async () => ({ tenantContext: serverTenantCtx }),
        initiateAmazonOAuth: async () => {
          throw new Error("unused");
        },
        enqueueSyncJob: async () => {
          throw new Error("unused");
        },
        verifyAmazonConnection: async () => ({
          connected: true,
          marketplaceIds: ["A21TJRUUN4KGV"],
        }),
        revalidateIntegrationsPaths: () => {
          revalidated = true;
        },
        env: VALID_ENV,
      }
    );
    assert.equal(okRes.success, true);
    assert.equal(revalidated, true);
    assert.deepEqual(okRes.data, { connected: true, marketplaceIds: ["A21TJRUUN4KGV"] });

    const reauthRes = await executeVerifyAmazonConnection(
      { marketplaceAccountId: "acc_amz_1" },
      {
        requireWorkspace: async () => ({ tenantContext: serverTenantCtx }),
        initiateAmazonOAuth: async () => {
          throw new Error("unused");
        },
        enqueueSyncJob: async () => {
          throw new Error("unused");
        },
        verifyAmazonConnection: async () => {
          throw new DomainConflictError(
            "Amazon LWA refresh token was rejected or revoked; re-authorization required",
            "REAUTH_REQUIRED"
          );
        },
        revalidateIntegrationsPaths: () => {},
        env: VALID_ENV,
      }
    );
    assert.equal(reauthRes.success, false);
    assert.equal(reauthRes.code, "REAUTH_REQUIRED");

    const secretLeakRes = await executeVerifyAmazonConnection(
      { marketplaceAccountId: "acc_amz_1" },
      {
        requireWorkspace: async () => ({ tenantContext: serverTenantCtx }),
        initiateAmazonOAuth: async () => {
          throw new Error("unused");
        },
        enqueueSyncJob: async () => {
          throw new Error("unused");
        },
        verifyAmazonConnection: async () => {
          throw new Error("Unexpected upstream failure Atzr|SUPER_SECRET_REFRESH_TOKEN");
        },
        revalidateIntegrationsPaths: () => {},
        env: VALID_ENV,
      }
    );
    assert.equal(secretLeakRes.success, false);
    assert.equal(secretLeakRes.error, "Failed to verify Amazon SP-API connection.");
    assert.ok(!JSON.stringify(secretLeakRes).includes("SUPER_SECRET_REFRESH_TOKEN"));
  });
});
