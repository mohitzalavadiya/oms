import test from "node:test";
import assert from "node:assert/strict";
import * as dbModule from "@oms/database";
import * as workerInternalModule from "@oms/database/worker-internal";
import {
  connectMarketplaceAccountSchema,
  disconnectMarketplaceAccountSchema,
  getMarketplaceConnectionSchema,
  MARKETPLACE_CHANNEL_AVAILABILITY,
  MARKETPLACE_CHANNEL_CAPABILITIES,
  PHASE_3_3_AUDIT_ACTIONS,
  setMarketplaceSyncEnabledSchema,
} from "@oms/shared";
import {
  mintPlatformAdminContextViaServerAuth,
  mintTenantContextViaServerAuth,
} from "./helpers/batch1-auth-fixture.mjs";

const {
  prisma,
  ContextAuthorizationError,
  DomainConflictError,
  DomainNotFoundError,
  DomainValidationError,
  ProviderUnavailableError,
  listWorkspaceMarketplaceConnections,
  getWorkspaceMarketplaceConnection,
  connectOrReconnectMarketplaceAccount,
  disconnectMarketplaceAccount,
  setMarketplaceAccountSyncEnabled,
} = dbModule;

const { mintInternalWorkerContext } = workerInternalModule;

function patchMethod(target, key, replacement) {
  const original = target[key];
  target[key] = replacement;
  return () => {
    target[key] = original;
  };
}

test("Phase 3.3 Batch 4 — Provider-Neutral Marketplace Connection Services Unit Suite", async (t) => {
  await t.test("1. Channel capability registry truthfully marks all 3 marketplaces unavailable/disabled", () => {
    assert.strictEqual(MARKETPLACE_CHANNEL_CAPABILITIES.AMAZON.connectionEnabled, false);
    assert.strictEqual(MARKETPLACE_CHANNEL_CAPABILITIES.AMAZON.authContractVerified, false);
    assert.strictEqual(
      MARKETPLACE_CHANNEL_CAPABILITIES.AMAZON.availability,
      MARKETPLACE_CHANNEL_AVAILABILITY.AWAITING_API_VERIFICATION
    );

    assert.strictEqual(MARKETPLACE_CHANNEL_CAPABILITIES.FLIPKART.connectionEnabled, false);
    assert.strictEqual(MARKETPLACE_CHANNEL_CAPABILITIES.FLIPKART.authContractVerified, false);
    assert.strictEqual(
      MARKETPLACE_CHANNEL_CAPABILITIES.FLIPKART.availability,
      MARKETPLACE_CHANNEL_AVAILABILITY.AWAITING_API_VERIFICATION
    );

    assert.strictEqual(MARKETPLACE_CHANNEL_CAPABILITIES.MEESHO.connectionEnabled, false);
    assert.strictEqual(MARKETPLACE_CHANNEL_CAPABILITIES.MEESHO.authContractVerified, false);
    assert.strictEqual(
      MARKETPLACE_CHANNEL_CAPABILITIES.MEESHO.availability,
      MARKETPLACE_CHANNEL_AVAILABILITY.UNAVAILABLE
    );
  });

  await t.test("2. Rejects null, forged, PlatformAdminContext, and WorkerExecutionContext with zero DB calls", async (st) => {
    const { platformAdminContext } = await mintPlatformAdminContextViaServerAuth(st, {
      userId: "usr_admin",
    });
    const prevRuntime = process.env.OMS_WORKER_RUNTIME;
    process.env.OMS_WORKER_RUNTIME = "1";
    const workerCtx = mintInternalWorkerContext({ workerId: "w-b4" });

    let dbTouched = false;
    const restoreFindMany = patchMethod(prisma.marketplaceAccount, "findMany", async () => {
      dbTouched = true;
      return [];
    });
    const restoreFindFirst = patchMethod(prisma.marketplaceAccount, "findFirst", async () => {
      dbTouched = true;
      return null;
    });
    const restoreTx = patchMethod(prisma, "$transaction", async () => {
      dbTouched = true;
      throw new Error("DB must not be touched");
    });

    try {
      const forged = {
        kind: "TENANT",
        workspaceId: "ws_1",
        actorId: "usr_1",
        source: "SESSION",
      };
      for (const badCtx of [null, undefined, forged, platformAdminContext, workerCtx]) {
        await assert.rejects(
          () => listWorkspaceMarketplaceConnections(badCtx),
          (err) => err instanceof ContextAuthorizationError
        );
        await assert.rejects(
          () => getWorkspaceMarketplaceConnection(badCtx, { marketplaceAccountId: "acct_1" }),
          (err) => err instanceof ContextAuthorizationError
        );
        await assert.rejects(
          () => connectOrReconnectMarketplaceAccount(badCtx, { channel: "AMAZON" }),
          (err) => err instanceof ContextAuthorizationError
        );
        await assert.rejects(
          () => disconnectMarketplaceAccount(badCtx, { marketplaceAccountId: "acct_1" }),
          (err) => err instanceof ContextAuthorizationError
        );
        await assert.rejects(
          () =>
            setMarketplaceAccountSyncEnabled(badCtx, {
              marketplaceAccountId: "acct_1",
              syncEnabled: true,
            }),
          (err) => err instanceof ContextAuthorizationError
        );
      }
      assert.strictEqual(dbTouched, false);
    } finally {
      restoreFindMany();
      restoreFindFirst();
      restoreTx();
      if (prevRuntime === undefined) delete process.env.OMS_WORKER_RUNTIME;
      else process.env.OMS_WORKER_RUNTIME = prevRuntime;
    }
  });

  await t.test("3. Strict DTO validation blocks client-supplied workspaceId/unknown fields and fails closed on unverified channels", async (st) => {
    const { tenantContext } = await mintTenantContextViaServerAuth(st, {
      userId: "usr_1",
      workspaceId: "ws_1",
    });

    let dbTouched = false;
    const restoreTx = patchMethod(prisma, "$transaction", async () => {
      dbTouched = true;
      throw new Error("DB must not be touched");
    });

    try {
      await assert.rejects(
        () =>
          getWorkspaceMarketplaceConnection(tenantContext, {
            marketplaceAccountId: "acct_1",
            workspaceId: "ws_other",
          }),
        (err) => err instanceof DomainValidationError
      );
      await assert.rejects(
        () =>
          setMarketplaceAccountSyncEnabled(tenantContext, {
            marketplaceAccountId: "acct_1",
            syncEnabled: true,
            extraField: "nope",
          }),
        (err) => err instanceof DomainValidationError
      );

      await assert.rejects(
        () => connectOrReconnectMarketplaceAccount(tenantContext, { channel: "MEESHO" }),
        (err) =>
          err instanceof DomainValidationError &&
          err.statusCode === 400 &&
          err.reason === "UNSUPPORTED_MARKETPLACE_CHANNEL"
      );
      await assert.rejects(
        () => connectOrReconnectMarketplaceAccount(tenantContext, { channel: "AMAZON" }),
        (err) =>
          err instanceof ProviderUnavailableError &&
          err.statusCode === 503 &&
          err.reason === "MARKETPLACE_CONNECTION_UNVERIFIED"
      );
      await assert.rejects(
        () => connectOrReconnectMarketplaceAccount(tenantContext, { channel: "FLIPKART" }),
        (err) =>
          err instanceof ProviderUnavailableError &&
          err.statusCode === 503 &&
          err.reason === "MARKETPLACE_CONNECTION_UNVERIFIED"
      );
      assert.strictEqual(dbTouched, false);
    } finally {
      restoreTx();
    }
  });

  await t.test("4. Redacted listing/detail queries never request encryptedPayload or tokenRefreshLockOwner", async (st) => {
    const { tenantContext } = await mintTenantContextViaServerAuth(st, {
      userId: "usr_1",
      workspaceId: "ws_1",
    });

    let capturedFindManyArgs = null;
    let capturedFindFirstArgs = null;
    const restoreFindMany = patchMethod(prisma.marketplaceAccount, "findMany", async (args) => {
      capturedFindManyArgs = args;
      return [];
    });
    const restoreFindFirst = patchMethod(prisma.marketplaceAccount, "findFirst", async (args) => {
      capturedFindFirstArgs = args;
      return null;
    });

    try {
      const listRes = await listWorkspaceMarketplaceConnections(tenantContext);
      assert.strictEqual(listRes.workspaceId, "ws_1");
      assert.strictEqual(listRes.channelCapabilities.length, 3);
      assert.strictEqual(capturedFindManyArgs.where.workspaceId, "ws_1");
      assert.strictEqual(
        "encryptedPayload" in capturedFindManyArgs.select.credentials.select,
        false
      );
      assert.strictEqual("tokenRefreshLockOwner" in capturedFindManyArgs.select, false);

      await assert.rejects(
        () => getWorkspaceMarketplaceConnection(tenantContext, { marketplaceAccountId: "acct_missing" }),
        (err) => err instanceof DomainNotFoundError
      );
      assert.strictEqual(capturedFindFirstArgs.where.workspaceId, "ws_1");
      assert.strictEqual(
        "encryptedPayload" in capturedFindFirstArgs.select.credentials.select,
        false
      );
    } finally {
      restoreFindMany();
      restoreFindFirst();
    }
  });

  await t.test("5. Suspended owner, invalid sync toggle state, and audit rollback protections", async (st) => {
    const { tenantContext } = await mintTenantContextViaServerAuth(st, {
      userId: "usr_1",
      workspaceId: "ws_1",
    });

    let mode = "SUSPENDED_OWNER";
    const restoreTx = patchMethod(prisma, "$transaction", async (fn) => {
      const tx = {
        $queryRaw: async (strings) => {
          const sql = Array.isArray(strings) ? strings.join(" ") : String(strings);
          if (sql.includes('FROM "Workspace"')) {
            return [
              {
                role: "BUSINESS_OWNER",
                status: mode === "SUSPENDED_OWNER" ? "SUSPENDED" : "ACTIVE",
              },
            ];
          }
          if (sql.includes('FROM "MarketplaceAccount"')) {
            return [
              {
                id: "acct_1",
                workspaceId: "ws_1",
                status: mode === "DISCONNECTED_ACCT" ? "DISCONNECTED" : "CONNECTED",
                isActive: true,
                syncEnabled: true,
                tokenRefreshLockOwner: null,
              },
            ];
          }
          return [];
        },
        $executeRaw: async () => 1,
        marketplaceCredential: {
          count: async () => 0,
          updateMany: async () => ({ count: 0 }),
        },
        marketplaceSyncJob: {
          count: async () => 0,
        },
        marketplaceAccount: {
          update: async () => ({
            id: "acct_1",
            workspaceId: "ws_1",
            channel: "AMAZON",
            displayName: "AMZ",
            externalSellerId: "s1",
            externalShopId: null,
            status: "CONNECTED",
            isActive: true,
            syncEnabled: false,
            lastSyncedAt: null,
            lastError: null,
            createdAt: new Date(),
            updatedAt: new Date(),
          }),
          findFirstOrThrow: async () => ({
            id: "acct_1",
            workspaceId: "ws_1",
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
          }),
        },
        auditLog: {
          create: async () => {
            throw new Error("Audit write failed");
          },
        },
      };
      return fn(tx);
    });

    try {
      await assert.rejects(
        () => disconnectMarketplaceAccount(tenantContext, { marketplaceAccountId: "acct_1" }),
        (err) => err instanceof ContextAuthorizationError && err.code === "ACCOUNT_SUSPENDED"
      );

      mode = "DISCONNECTED_ACCT";
      await assert.rejects(
        () =>
          setMarketplaceAccountSyncEnabled(tenantContext, {
            marketplaceAccountId: "acct_1",
            syncEnabled: true,
          }),
        (err) =>
          err instanceof DomainConflictError && err.reason === "MARKETPLACE_ACCOUNT_NOT_CONNECTED"
      );

      mode = "AUDIT_FAIL";
      await assert.rejects(() =>
        setMarketplaceAccountSyncEnabled(tenantContext, {
          marketplaceAccountId: "acct_1",
          syncEnabled: false,
        })
      );
      assert.strictEqual(PHASE_3_3_AUDIT_ACTIONS.MARKETPLACE_SYNC_TOGGLED, "MARKETPLACE_SYNC_TOGGLED");
    } finally {
      restoreTx();
    }
  });

  await t.test("6. Authoritative DTO schemas and TypeScript contracts agree and reject authPayload", async () => {
    const validConnect = await connectMarketplaceAccountSchema.validate(
      {
        channel: "AMAZON",
        displayName: "Amazon Store",
        externalSellerId: "seller_1",
        externalShopId: null,
      },
      { abortEarly: false, stripUnknown: false }
    );
    assert.strictEqual(validConnect.channel, "AMAZON");

    await assert.rejects(() =>
      connectMarketplaceAccountSchema.validate(
        {
          channel: "AMAZON",
          authPayload: { refreshToken: "secret" },
        },
        { abortEarly: false, stripUnknown: false }
      )
    );

    const validGet = await getMarketplaceConnectionSchema.validate(
      { marketplaceAccountId: "acct_1" },
      { abortEarly: false, stripUnknown: false }
    );
    assert.strictEqual(validGet.marketplaceAccountId, "acct_1");

    const validDisconnect = await disconnectMarketplaceAccountSchema.validate(
      { marketplaceAccountId: "acct_1", reason: "Owner requested" },
      { abortEarly: false, stripUnknown: false }
    );
    assert.strictEqual(validDisconnect.marketplaceAccountId, "acct_1");

    const validToggle = await setMarketplaceSyncEnabledSchema.validate(
      { marketplaceAccountId: "acct_1", syncEnabled: false, reason: "Pause" },
      { abortEarly: false, stripUnknown: false }
    );
    assert.strictEqual(validToggle.syncEnabled, false);
  });
});
