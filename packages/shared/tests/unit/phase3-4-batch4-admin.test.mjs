import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import * as dbModule from "@oms/database";
import {
  mintPlatformAdminContextViaServerAuth,
  mintTenantContextViaServerAuth,
} from "./helpers/batch1-auth-fixture.mjs";

const {
  ContextAuthorizationError,
  DomainConflictError,
  DomainNotFoundError,
} = dbModule;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../../..");
const WEB_SRC = path.join(REPO_ROOT, "apps/web/src");

async function transpileWebFile(relPath, tempDir) {
  const source = fs
    .readFileSync(path.join(WEB_SRC, relPath), "utf8")
    .replace(/from\s+["']\.\/serializers["']/g, 'from "./serializers.mjs"');
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
    },
  });
  const outPath = path.join(tempDir, path.basename(relPath, ".ts") + ".mjs");
  fs.writeFileSync(outPath, transpiled.outputText, "utf8");
  return import(pathToFileURL(outPath).href);
}

test("Phase 3.4 Batch 4 — Platform Admin Serializers & Handlers Unit Suite", async (t) => {
  const tempDir = fs.mkdtempSync(path.join(__dirname, ".tmp-p34-b4-"));
  t.after(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const adminSer = await transpileWebFile("lib/admin/serializers.ts", tempDir);
  const adminHandlers = await transpileWebFile("lib/admin/handlers.ts", tempDir);

  const { platformAdminContext } = await mintPlatformAdminContextViaServerAuth(t, {
    userId: "usr_p34_b4_admin",
  });
  const { tenantContext } = await mintTenantContextViaServerAuth(t, {
    userId: "usr_p34_b4_owner",
    workspaceId: "ws_p34_b4_owner",
  });

  await t.test("1. Serializers convert Dates to ISO strings and whitelist safe fields", () => {
    const now = new Date("2026-12-04T12:00:00.000Z");
    const serializedBiz = adminSer.serializeAdminBusinessDetail({
      id: "ws_1",
      workspaceId: "ws_1",
      name: "Acme Store",
      legalName: "Acme Retail Pvt Ltd",
      gstin: "27AABCU9603R1ZM",
      state: "Maharashtra",
      email: "owner@acme.test",
      phone: "9999999999",
      city: "Mumbai",
      pincode: "400001",
      currency: "INR",
      timezone: "Asia/Kolkata",
      owner: {
        id: "usr_1",
        email: "owner@acme.test",
        fullName: "Acme Owner",
        status: "ACTIVE",
        role: "BUSINESS_OWNER",
      },
      counts: {
        marketplaceAccounts: 1,
        orders: 4,
        shipments: 2,
        syncJobs: 1,
      },
      marketplaceAccounts: [
        {
          id: "acct_1",
          workspaceId: "ws_1",
          channel: "FLIPKART",
          displayName: "Flipkart Main",
          externalSellerId: "seller_1",
          externalShopId: null,
          status: "CONNECTED",
          isActive: true,
          syncEnabled: true,
          lastSyncedAt: now,
          lastError: null,
          tokenRefreshGeneration: 1,
          tokenRefreshExpiresAt: null,
          tokenRefreshLocked: false,
          metadataJson: { region: "IN" },
          credentials: [
            {
              id: "cred_1",
              version: 1,
              isActive: true,
              keyVersion: "v1",
              expiresAt: now,
              rotatedAt: null,
              revokedAt: null,
              createdAt: now,
            },
          ],
          createdAt: now,
          updatedAt: now,
        },
      ],
      recentSyncJobs: [],
      recentWebhookEvents: [],
      createdAt: now,
      updatedAt: now,
    });

    assert.strictEqual(serializedBiz.createdAt, "2026-12-04T12:00:00.000Z");
    assert.strictEqual(serializedBiz.marketplaceAccounts[0].lastSyncedAt, "2026-12-04T12:00:00.000Z");
    assert.strictEqual(serializedBiz.marketplaceAccounts[0].credentials[0].expiresAt, "2026-12-04T12:00:00.000Z");
    assert.strictEqual("encryptedPayload" in serializedBiz.marketplaceAccounts[0].credentials[0], false);
    assert.strictEqual("tokenRefreshLockOwner" in serializedBiz.marketplaceAccounts[0], false);
  });

  await t.test("2. Handlers reject unauthenticated and non-admin callers without invoking services", async () => {
    let serviceCalled = false;
    const baseDeps = {
      setBusinessOwnerStatusAdmin: async () => {
        serviceCalled = true;
        throw new Error("should not reach service");
      },
      governMarketplaceAccountAdmin: async () => {
        serviceCalled = true;
        throw new Error("should not reach service");
      },
      cancelSyncJobAdmin: async () => {
        serviceCalled = true;
        throw new Error("should not reach service");
      },
      requeueSyncJobAdmin: async () => {
        serviceCalled = true;
        throw new Error("should not reach service");
      },
      revalidateAdminPaths: () => {},
    };

    const unauthRes = await adminHandlers.executeSetBusinessOwnerStatus(
      { targetUserId: "usr_1", nextUserStatus: "SUSPENDED", reason: "Policy check" },
      {
        ...baseDeps,
        requirePlatformAdmin: async () => {
          throw new ContextAuthorizationError(
            "AUTHENTICATION_REQUIRED",
            "Authentication required"
          );
        },
      }
    );
    assert.strictEqual(unauthRes.success, false);
    assert.strictEqual(unauthRes.code, "AUTHENTICATION_REQUIRED");
    assert.strictEqual(serviceCalled, false);

    const forbiddenRes = await adminHandlers.executeCancelSyncJob(
      { syncJobId: "job_1", reason: "Operator cancel" },
      {
        ...baseDeps,
        requirePlatformAdmin: async () => {
          // Simulate non-admin rejection from requirePlatformAdmin
          assert.ok(tenantContext);
          throw new ContextAuthorizationError(
            "FORBIDDEN_ROLE",
            "Platform Admin privileges required"
          );
        },
      }
    );
    assert.strictEqual(forbiddenRes.success, false);
    assert.strictEqual(forbiddenRes.code, "FORBIDDEN_ROLE");
    assert.strictEqual(serviceCalled, false);
  });

  await t.test("3. Handlers enforce strict noUnknown Yup validation and reject spoofed fields", async () => {
    let serviceCalled = false;
    const deps = {
      requirePlatformAdmin: async () => ({ platformAdminContext }),
      setBusinessOwnerStatusAdmin: async () => {
        serviceCalled = true;
        return {
          targetUserId: "usr_1",
          workspaceId: "ws_1",
          previousUserStatus: "ACTIVE",
          nextUserStatus: "SUSPENDED",
        };
      },
      governMarketplaceAccountAdmin: async () => {
        serviceCalled = true;
        throw new Error("unexpected");
      },
      cancelSyncJobAdmin: async () => {
        serviceCalled = true;
        throw new Error("unexpected");
      },
      requeueSyncJobAdmin: async () => {
        serviceCalled = true;
        throw new Error("unexpected");
      },
      revalidateAdminPaths: () => {},
    };

    const spoofedRes = await adminHandlers.executeSetBusinessOwnerStatus(
      {
        targetUserId: "usr_1",
        nextUserStatus: "SUSPENDED",
        reason: "Valid reason",
        actorId: "spoofed_admin",
      },
      deps
    );
    assert.strictEqual(spoofedRes.success, false);
    assert.strictEqual(spoofedRes.code, "VALIDATION_ERROR");
    assert.strictEqual(serviceCalled, false);

    const emptyGovernRes = await adminHandlers.executeGovernMarketplaceAccount(
      {
        marketplaceAccountId: "acct_1",
        reason: "Missing toggle fields",
      },
      deps
    );
    assert.strictEqual(emptyGovernRes.success, false);
    assert.strictEqual(emptyGovernRes.code, "VALIDATION_ERROR");
    assert.strictEqual(serviceCalled, false);
  });

  await t.test("4. Handlers pass server-derived platformAdminContext, map domain errors, and revalidate", async () => {
    const revalidated = [];
    let capturedCtx = null;
    const now = new Date("2026-12-04T12:00:00.000Z");

    const deps = {
      requirePlatformAdmin: async () => ({ platformAdminContext }),
      setBusinessOwnerStatusAdmin: async (ctx) => {
        capturedCtx = ctx;
        throw new DomainConflictError(
          "Platform Admin cannot alter their own user status",
          "ADMIN_SELF_MODIFICATION_FORBIDDEN"
        );
      },
      governMarketplaceAccountAdmin: async (ctx, dto) => {
        capturedCtx = ctx;
        return {
          id: dto.marketplaceAccountId,
          workspaceId: "ws_target_1",
          channel: "AMAZON",
          displayName: "Amazon IN",
          externalSellerId: "seller_amz",
          externalShopId: null,
          status: dto.nextAccountStatus ?? "SUSPENDED",
          isActive: dto.isActive ?? false,
          syncEnabled: dto.syncEnabled ?? false,
          lastSyncedAt: null,
          lastError: null,
          tokenRefreshGeneration: 1,
          tokenRefreshExpiresAt: null,
          tokenRefreshLocked: false,
          metadataJson: null,
          credentials: [],
          createdAt: now,
          updatedAt: now,
        };
      },
      cancelSyncJobAdmin: async () => {
        throw new DomainNotFoundError("MarketplaceSyncJob", "missing_job");
      },
      requeueSyncJobAdmin: async (ctx, dto) => {
        capturedCtx = ctx;
        return {
          id: dto.syncJobId,
          workspaceId: "ws_target_1",
          marketplaceAccountId: "acct_1",
          jobType: "ORDER_SYNC",
          status: "QUEUED",
          payloadJson: {},
          idempotencyKey: null,
          lockedBy: null,
          leaseGeneration: 2,
          leaseExpiresAt: null,
          attempts: 0,
          maxAttempts: 5,
          scheduledAt: now,
          startedAt: null,
          completedAt: null,
          lastError: null,
          createdAt: now,
          updatedAt: now,
        };
      },
      revalidateAdminPaths: (wsId) => {
        revalidated.push(wsId);
      },
    };

    const conflictRes = await adminHandlers.executeSetBusinessOwnerStatus(
      { targetUserId: "usr_p34_b4_admin", nextUserStatus: "SUSPENDED", reason: "Self check" },
      deps
    );
    assert.strictEqual(conflictRes.success, false);
    assert.strictEqual(conflictRes.code, "ADMIN_SELF_MODIFICATION_FORBIDDEN");
    assert.strictEqual(capturedCtx, platformAdminContext);

    const governRes = await adminHandlers.executeGovernMarketplaceAccount(
      {
        marketplaceAccountId: "acct_1",
        nextAccountStatus: "SUSPENDED",
        isActive: false,
        syncEnabled: false,
        reason: "Pause for review",
      },
      deps
    );
    assert.strictEqual(governRes.success, true);
    assert.strictEqual(governRes.data.status, "SUSPENDED");
    assert.deepStrictEqual(revalidated, ["ws_target_1"]);

    const notFoundRes = await adminHandlers.executeCancelSyncJob(
      { syncJobId: "missing_job", reason: "Cancel missing" },
      deps
    );
    assert.strictEqual(notFoundRes.success, false);
    assert.strictEqual(notFoundRes.code, "missing_job");

    const requeueRes = await adminHandlers.executeRequeueSyncJob(
      { syncJobId: "job_1", reason: "Retry after fix" },
      deps
    );
    assert.strictEqual(requeueRes.success, true);
    assert.strictEqual(requeueRes.data.status, "QUEUED");
    assert.deepStrictEqual(revalidated, ["ws_target_1", "ws_target_1"]);
  });

  await t.test("5. Admin plans and settings pages remain strictly read-only informational", () => {
    const plansClient = fs.readFileSync(
      path.join(WEB_SRC, "app/admin/plans/AdminPlansClient.tsx"),
      "utf8"
    );
    const settingsClient = fs.readFileSync(
      path.join(WEB_SRC, "app/admin/settings/AdminSettingsClient.tsx"),
      "utf8"
    );
    assert.strictEqual(plansClient.includes("@/actions/admin"), false);
    assert.strictEqual(settingsClient.includes("@/actions/admin"), false);
  });
});
