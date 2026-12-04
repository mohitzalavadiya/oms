import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import * as dbModule from "@oms/database";
import { mintTenantContextViaServerAuth } from "./helpers/batch1-auth-fixture.mjs";

const {
  connectOrReconnectMarketplaceAccount,
  DomainConflictError,
  DomainNotFoundError,
} = dbModule;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../../..");
const WEB_SRC = path.join(REPO_ROOT, "apps/web/src");

function readWebFile(relPath) {
  return fs.readFileSync(path.join(WEB_SRC, relPath), "utf8");
}

async function loadTranspiledWebModule(relPath, tempDir) {
  const source = readWebFile(relPath);
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
    },
  });
  const outPath = path.join(tempDir, `${path.basename(relPath, ".ts")}.mjs`);
  fs.writeFileSync(outPath, transpiled.outputText, "utf8");
  return import(pathToFileURL(outPath).href);
}

test("Phase 3.3 Batch 5 — Integrations Server Actions, Serializers & UI Behavioral Suite", async (t) => {
  const tempDir = fs.mkdtempSync(path.join(__dirname, ".tmp-b5-test-"));
  t.after(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const handlers = await loadTranspiledWebModule("lib/integrations/handlers.ts", tempDir);
  const serializers = await loadTranspiledWebModule("lib/integrations/serializers.ts", tempDir);

  const { tenantContext: serverTenantCtx } = await mintTenantContextViaServerAuth(t, {
    userId: "usr_b5_owner",
    workspaceId: "ws_b5_server",
  });

  await t.test("1. Authorization: invokes requireWorkspace() and rejects unauthenticated requests", async () => {
    let requireCalls = 0;
    let serviceCalls = 0;
    const unauthDeps = {
      requireWorkspace: async () => {
        requireCalls += 1;
        throw new Error("NEXT_REDIRECT:/login");
      },
      connectOrReconnectMarketplaceAccount: async () => {
        serviceCalls += 1;
        throw new Error("should not reach");
      },
      disconnectMarketplaceAccount: async () => {
        serviceCalls += 1;
        throw new Error("should not reach");
      },
      setMarketplaceAccountSyncEnabled: async () => {
        serviceCalls += 1;
        throw new Error("should not reach");
      },
      revalidateIntegrationsPaths: () => {},
    };

    const r1 = await handlers.executeConnectMarketplace({ channel: "AMAZON" }, unauthDeps);
    const r2 = await handlers.executeReconnectMarketplace({ channel: "FLIPKART" }, unauthDeps);
    const r3 = await handlers.executeDisconnectMarketplace({ marketplaceAccountId: "acct_1" }, unauthDeps);
    const r4 = await handlers.executeToggleMarketplaceSync(
      { marketplaceAccountId: "acct_1", syncEnabled: true },
      unauthDeps
    );

    assert.strictEqual(requireCalls, 4);
    assert.strictEqual(serviceCalls, 0);
    for (const res of [r1, r2, r3, r4]) {
      assert.strictEqual(res.success, false);
      assert.strictEqual(res.code, "INTERNAL_ERROR");
      assert.strictEqual(res.error?.includes("NEXT_REDIRECT"), false);
    }
  });

  await t.test("2. Strict DTO validation: rejects workspaceId, authPayload, invalid channel, and malformed IDs before service delegation", async () => {
    let serviceCalls = 0;
    const deps = {
      requireWorkspace: async () => ({ tenantContext: serverTenantCtx }),
      connectOrReconnectMarketplaceAccount: async () => {
        serviceCalls += 1;
        throw new Error("should not reach");
      },
      disconnectMarketplaceAccount: async () => {
        serviceCalls += 1;
        throw new Error("should not reach");
      },
      setMarketplaceAccountSyncEnabled: async () => {
        serviceCalls += 1;
        throw new Error("should not reach");
      },
      revalidateIntegrationsPaths: () => {},
    };

    const badPayloads = [
      () => handlers.executeConnectMarketplace({ channel: "AMAZON", workspaceId: "ws_other" }, deps),
      () => handlers.executeConnectMarketplace({ channel: "AMAZON", authPayload: { token: "secret" } }, deps),
      () => handlers.executeReconnectMarketplace({ channel: "EBAY" }, deps),
      () => handlers.executeDisconnectMarketplace({ marketplaceAccountId: "   " }, deps),
      () => handlers.executeDisconnectMarketplace({ marketplaceAccountId: "acct_1", workspaceId: "ws_other" }, deps),
      () =>
        handlers.executeToggleMarketplaceSync(
          { marketplaceAccountId: "acct_1", syncEnabled: "true" },
          deps
        ),
    ];

    for (const invoke of badPayloads) {
      const res = await invoke();
      assert.strictEqual(res.success, false);
      assert.strictEqual(res.code, "VALIDATION_ERROR");
    }
    assert.strictEqual(serviceCalls, 0);
  });

  await t.test("3. Connect/reconnect fail closed via real Batch 4 service for AMAZON, FLIPKART, and MEESHO", async () => {
    const deps = {
      requireWorkspace: async () => ({ tenantContext: serverTenantCtx }),
      connectOrReconnectMarketplaceAccount,
      disconnectMarketplaceAccount: async () => {
        throw new Error("unused");
      },
      setMarketplaceAccountSyncEnabled: async () => {
        throw new Error("unused");
      },
      revalidateIntegrationsPaths: () => {},
    };

    const amz = await handlers.executeConnectMarketplace({ channel: "AMAZON" }, deps);
    assert.strictEqual(amz.success, false);
    assert.strictEqual(amz.code, "MARKETPLACE_CONNECTION_UNVERIFIED");

    const fk = await handlers.executeReconnectMarketplace({ channel: "FLIPKART" }, deps);
    assert.strictEqual(fk.success, false);
    assert.strictEqual(fk.code, "MARKETPLACE_CONNECTION_UNVERIFIED");

    const meesho = await handlers.executeConnectMarketplace({ channel: "MEESHO" }, deps);
    assert.strictEqual(meesho.success, false);
    assert.strictEqual(meesho.code, "UNSUPPORTED_MARKETPLACE_CHANNEL");
  });

  await t.test("4. Disconnect and sync-toggle delegate with server-derived tenantContext, revalidate paths, and translate domain errors", async () => {
    const revalidated = [];
    let observedCtx = null;
    const deps = {
      requireWorkspace: async () => ({ tenantContext: serverTenantCtx }),
      connectOrReconnectMarketplaceAccount,
      disconnectMarketplaceAccount: async (ctx, dto) => {
        observedCtx = ctx;
        return {
          alreadyDisconnected: false,
          revokedCredentialCount: 1,
          cancelledJobCount: 2,
          account: {
            id: dto.marketplaceAccountId,
            workspaceId: "ws_b5_server",
            channel: "AMAZON",
            displayName: "AMZ",
            externalSellerId: "s1",
            externalShopId: null,
            status: "DISCONNECTED",
            isActive: true,
            syncEnabled: false,
            lastSyncedAt: null,
            lastError: null,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        };
      },
      setMarketplaceAccountSyncEnabled: async (ctx, dto) => {
        observedCtx = ctx;
        if (dto.marketplaceAccountId === "acct_missing") {
          throw new DomainNotFoundError("Marketplace account not found in workspace", "MARKETPLACE_ACCOUNT_NOT_FOUND");
        }
        return {
          changed: true,
          account: {
            id: dto.marketplaceAccountId,
            workspaceId: "ws_b5_server",
            channel: "FLIPKART",
            displayName: "FK",
            externalSellerId: "s2",
            externalShopId: null,
            status: "CONNECTED",
            isActive: true,
            syncEnabled: dto.syncEnabled,
            lastSyncedAt: null,
            lastError: null,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        };
      },
      revalidateIntegrationsPaths: (slug) => revalidated.push(slug),
    };

    const discRes = await handlers.executeDisconnectMarketplace(
      { marketplaceAccountId: "acct_1", reason: "Owner requested" },
      deps
    );
    assert.strictEqual(discRes.success, true);
    assert.strictEqual(observedCtx, serverTenantCtx);
    assert.deepStrictEqual(revalidated, ["amazon"]);

    const toggleRes = await handlers.executeToggleMarketplaceSync(
      { marketplaceAccountId: "acct_2", syncEnabled: false },
      deps
    );
    assert.strictEqual(toggleRes.success, true);
    assert.strictEqual(observedCtx, serverTenantCtx);
    assert.deepStrictEqual(revalidated, ["amazon", "flipkart"]);

    const notFoundRes = await handlers.executeToggleMarketplaceSync(
      { marketplaceAccountId: "acct_missing", syncEnabled: true },
      deps
    );
    assert.strictEqual(notFoundRes.success, false);
    assert.strictEqual(notFoundRes.code, "MARKETPLACE_ACCOUNT_NOT_FOUND");
  });

  await t.test("5. Error sanitization: database errors, stack traces, and secrets never leak to client", async () => {
    const deps = {
      requireWorkspace: async () => ({ tenantContext: serverTenantCtx }),
      connectOrReconnectMarketplaceAccount,
      disconnectMarketplaceAccount: async () => {
        throw new Error("postgresql://user:supersecret@db:5432/oms stack trace");
      },
      setMarketplaceAccountSyncEnabled: async () => {
        throw new DomainConflictError(
          "Sync can only be toggled on an active CONNECTED marketplace account",
          "MARKETPLACE_ACCOUNT_NOT_CONNECTED"
        );
      },
      revalidateIntegrationsPaths: () => {},
    };

    const dbErr = await handlers.executeDisconnectMarketplace({ marketplaceAccountId: "acct_1" }, deps);
    assert.strictEqual(dbErr.success, false);
    assert.strictEqual(dbErr.code, "INTERNAL_ERROR");
    assert.strictEqual(dbErr.error, "Failed to disconnect marketplace account.");
    assert.strictEqual(JSON.stringify(dbErr).includes("supersecret"), false);
    assert.strictEqual(JSON.stringify(dbErr).includes("postgresql://"), false);

    const domainErr = await handlers.executeToggleMarketplaceSync(
      { marketplaceAccountId: "acct_1", syncEnabled: true },
      deps
    );
    assert.strictEqual(domainErr.success, false);
    assert.strictEqual(domainErr.code, "MARKETPLACE_ACCOUNT_NOT_CONNECTED");
  });

  await t.test("6. Browser-facing prop serializers strip encryptedPayload, lock/lease fields, and payloadJson", () => {
    const now = new Date("2026-12-04T10:00:00.000Z");
    const dirtyAccount = {
      id: "acct_1",
      workspaceId: "ws_1",
      channel: "AMAZON",
      displayName: "AMZ",
      externalSellerId: "s1",
      externalShopId: null,
      status: "CONNECTED",
      isActive: true,
      syncEnabled: true,
      lastSyncedAt: now,
      lastError: null,
      tokenRefreshLockOwner: "worker_secret_owner",
      tokenRefreshGeneration: 9,
      tokenRefreshExpiresAt: now,
      metadataJson: { internalSecret: "nope" },
      createdAt: now,
      updatedAt: now,
      credentials: [
        {
          id: "cred_1",
          version: 1,
          keyVersion: "k1",
          isActive: true,
          encryptedPayload: "iv:tag:ciphertext_secret",
          expiresAt: now,
          rotatedAt: null,
          revokedAt: null,
          createdAt: now,
        },
      ],
      syncJobs: [
        {
          id: "job_1",
          jobType: "TOKEN_REFRESH",
          status: "COMPLETED",
          attempts: 1,
          maxAttempts: 3,
          lockedBy: "worker_1",
          leaseGeneration: 4,
          payloadJson: { rawToken: "nope" },
          scheduledAt: now,
          completedAt: now,
          lastError: null,
          createdAt: now,
        },
      ],
    };

    const safeAcct = serializers.serializeMarketplaceConnectionAccount(dirtyAccount);
    const serializedAcctJson = JSON.stringify(safeAcct);
    for (const forbidden of [
      "encryptedPayload",
      "ciphertext_secret",
      "tokenRefreshLockOwner",
      "tokenRefreshGeneration",
      "tokenRefreshExpiresAt",
      "metadataJson",
      "internalSecret",
      "lockedBy",
      "leaseGeneration",
      "payloadJson",
      "rawToken",
    ]) {
      assert.strictEqual(serializedAcctJson.includes(forbidden), false, `Forbidden field leaked: ${forbidden}`);
    }

    const dirtyJob = {
      id: "job_2",
      workspaceId: "ws_1",
      marketplaceAccountId: "acct_1",
      jobType: "TOKEN_REFRESH",
      status: "FAILED",
      attempts: 3,
      maxAttempts: 3,
      lockedBy: "worker_2",
      leaseGeneration: 7,
      idempotencyKey: "idem_secret",
      payloadJson: { accessToken: "secret_tok" },
      scheduledAt: now,
      startedAt: now,
      completedAt: now,
      lastError: "Rate limited",
      createdAt: now,
    };

    const safeJob = serializers.serializeSyncHistoryJob(dirtyJob, {
      channel: "AMAZON",
      displayName: "AMZ",
    });
    const serializedJobJson = JSON.stringify(safeJob);
    for (const forbidden of [
      "lockedBy",
      "leaseGeneration",
      "idempotencyKey",
      "payloadJson",
      "secret_tok",
      "workspaceId",
    ]) {
      assert.strictEqual(serializedJobJson.includes(forbidden), false, `Forbidden job field leaked: ${forbidden}`);
    }
    assert.strictEqual(safeJob.channel, "AMAZON");
    assert.strictEqual(safeJob.lastError, "Rate limited");
  });

  await t.test("7. Next.js server actions & pages bind requireWorkspace(), D11 gates, and worker-internal isolation", () => {
    const actionsSrc = readWebFile("actions/integrations.ts");
    assert.ok(actionsSrc.includes('"use server"'));
    assert.ok(actionsSrc.includes("requireWorkspace"));
    assert.strictEqual(actionsSrc.includes("@oms/database/worker-internal"), false);

    const detailClient = readWebFile("app/integrations/[channel]/ChannelDetailClient.tsx");
    assert.ok(detailClient.includes("disabled={!capability.connectionEnabled"));
    assert.ok(detailClient.includes('if (channelKey === "meesho")'));
    assert.ok(detailClient.includes("AlertDialog"));
  });
});
