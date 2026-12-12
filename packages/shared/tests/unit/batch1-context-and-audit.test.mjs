import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { Prisma } from "@prisma/client";
import * as dbModule from "@oms/database";
import * as serverAuthModule from "@oms/database/server-auth";
import { PHASE_3_2_AUDIT_ACTIONS } from "../../../shared/dist/index.js";
import {
  createActiveBusinessOwner,
  createActivePlatformAdmin,
  createSupabaseSessionCookies,
  withMockedAuthRuntime,
  mintTenantContextViaServerAuth,
  mintPlatformAdminContextViaServerAuth,
} from "./helpers/batch1-auth-fixture.mjs";

const {
  prisma,
  isTenantContext,
  isPlatformAdminContext,
  assertTenantContext,
  assertPlatformAdminContext,
  assertTenantWorkspaceScope,
  ContextAuthorizationError,
  appendTransactionalAuditEvent,
  StrictAuditValidationError,
} = dbModule;

const { authenticateSessionTenantContext, authenticateSessionPlatformAdminContext } = serverAuthModule;

const requireFromHere = createRequire(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "../../../../");

test("Batch 1 Context Security & Runtime Provenance", async (t) => {
  await t.test("enforces export boundaries, resolves Node dist entrypoints cleanly, and excludes test fixtures from source/dist builds", async () => {
    const forbiddenPublicExports = [
      "createTenantContext",
      "mintTenantContext",
      "createPlatformAdminContext",
      "mintPlatformAdminContext",
      "resolveSessionTenantContext",
      "resolvePlatformAdminContext",
      "resolveVerifiedSystemTenantContext",
      "authenticateSessionTenantContext",
      "authenticateSessionPlatformAdminContext",
      "__privateTestOnlyResolveContextFixture",
      "VERIFIED_TENANT_CONTEXTS",
      "VERIFIED_PLATFORM_ADMIN_CONTEXTS",
    ];
    for (const exportName of forbiddenPublicExports) {
      assert.strictEqual(exportName in dbModule, false, `Unexpected @oms/database export ${exportName}`);
      if (dbModule.default && typeof dbModule.default === "object") {
        assert.strictEqual(
          exportName in dbModule.default,
          false,
          `Unexpected @oms/database default export ${exportName}`
        );
      }
    }

    assert.deepStrictEqual(
      Object.keys(serverAuthModule)
        .filter((key) => key !== "__esModule" && key !== "default")
        .sort(),
      ["authenticateSessionPlatformAdminContext", "authenticateSessionTenantContext"],
      "@oms/database/server-auth must expose ONLY cookie-authenticated session minting helpers"
    );

    // Node CJS require("@oms/database") & require("@oms/database/server-auth") resolve compiled dist/ via conditional exports
    const resolvedMainPath = requireFromHere.resolve("@oms/database");
    const resolvedServerAuthPath = requireFromHere.resolve("@oms/database/server-auth");
    assert.match(resolvedMainPath.replace(/\\/g, "/"), /\/packages\/database\/dist\/index\.js$/);
    assert.match(
      resolvedServerAuthPath.replace(/\\/g, "/"),
      /\/packages\/database\/dist\/server-auth\.js$/
    );

    const cjsDb = requireFromHere("@oms/database");
    const cjsAuth = requireFromHere("@oms/database/server-auth");
    assert.strictEqual(cjsDb.assertTenantContext, assertTenantContext);
    assert.strictEqual(cjsAuth.authenticateSessionTenantContext, authenticateSessionTenantContext);

    for (const unexportedSubpath of [
      "@oms/database/src/transactions/tenant-context",
      "@oms/database/dist/transactions/tenant-context.js",
      "@oms/database/transactions/tenant-context",
    ]) {
      await assert.rejects(
        () => import(unexportedSubpath),
        (err) => err && err.code === "ERR_PACKAGE_PATH_NOT_EXPORTED",
        `Package subpath ${unexportedSubpath} must be blocked by package.json exports`
      );
    }

    // Zero test-only context fixture or env-var backdoor present in production source or compiled dist/
    const prodTenantCtxSource = fs.readFileSync(
      path.join(REPO_ROOT, "packages/database/src/transactions/tenant-context.ts"),
      "utf8"
    );
    const prodTenantCtxDist = fs.readFileSync(
      path.join(REPO_ROOT, "packages/database/dist/transactions/tenant-context.js"),
      "utf8"
    );
    for (const forbiddenSymbol of [
      "__privateTestOnlyResolveContextFixture",
      "OMS_PRIVATE_CONTEXT_TEST_SEAM",
      "resolveVerifiedSystemTenantContext",
    ]) {
      assert.strictEqual(
        prodTenantCtxSource.includes(forbiddenSymbol),
        false,
        `Production source must not contain ${forbiddenSymbol}`
      );
      assert.strictEqual(
        prodTenantCtxDist.includes(forbiddenSymbol),
        false,
        `Compiled production build must not contain ${forbiddenSymbol}`
      );
    }

    // Verify requireWorkspace/requirePlatformAdmin do not double-call requireAuth()
    const sessionSource = fs.readFileSync(
      path.join(REPO_ROOT, "apps/web/src/lib/auth/session.ts"),
      "utf8"
    );
    const workspaceBlock = sessionSource.slice(
      sessionSource.indexOf("export async function requireWorkspace"),
      sessionSource.indexOf("export async function requirePlatformAdmin")
    );
    const adminBlock = sessionSource.slice(
      sessionSource.indexOf("export async function requirePlatformAdmin")
    );
    assert.strictEqual(workspaceBlock.includes("requireAuth("), false);
    assert.strictEqual(adminBlock.includes("requireAuth("), false);
  });

  await t.test("authenticates Business Owner and Platform Admin via single-pass @oms/database/server-auth path", async (t) => {
    const owner = createActiveBusinessOwner();
    const admin = createActivePlatformAdmin();

    await withMockedAuthRuntime(t, { users: [owner, admin] }, async (harness) => {
      // 1. Fresh BUSINESS_OWNER session (<15 min): single Supabase call + single DB lookup, no refresh needed
      const freshOwnerCookies = createSupabaseSessionCookies(owner.authUserId, owner.email, {
        inactivityTimestampMs: Date.now() - 2 * 60 * 1000,
      });
      const tenantResolved = await authenticateSessionTenantContext({ cookies: freshOwnerCookies });
      assert.strictEqual(harness.getFetchCallCount(), 1);
      assert.strictEqual(harness.getDbLookupCallCount(), 1);
      assert.strictEqual(tenantResolved.tenantContext.kind, "TENANT");
      assert.strictEqual(tenantResolved.tenantContext.workspaceId, "ws_1");
      assert.strictEqual(tenantResolved.tenantContext.actorId, "usr_owner_1");
      assert.strictEqual(tenantResolved.tenantContext.source, "SESSION");
      assert.strictEqual(tenantResolved.supabaseUserId, owner.authUserId);
      assert.strictEqual(tenantResolved.email, owner.email);
      assert.strictEqual(tenantResolved.inactivityNeedsRefresh, false);
      assert.strictEqual(assertTenantContext(tenantResolved.tenantContext, "ws_1").workspaceId, "ws_1");

      // 2. Active PLATFORM_ADMIN session (>15 min old, <7 days): triggers rolling inactivity refresh flag
      harness.setAuthResponse({
        id: admin.authUserId,
        email: admin.email,
        last_sign_in_at: new Date().toISOString(),
      });
      const staleRefreshAdminCookies = createSupabaseSessionCookies(admin.authUserId, admin.email, {
        inactivityTimestampMs: Date.now() - 20 * 60 * 1000,
      });
      const adminResolved = await authenticateSessionPlatformAdminContext({
        cookies: staleRefreshAdminCookies,
      });
      assert.strictEqual(harness.getFetchCallCount(), 2);
      assert.strictEqual(harness.getDbLookupCallCount(), 2);
      assert.strictEqual(adminResolved.platformAdminContext.kind, "PLATFORM_ADMIN");
      assert.strictEqual(adminResolved.platformAdminContext.actorId, "usr_admin_1");
      assert.strictEqual(adminResolved.workspace, null);
      assert.strictEqual(adminResolved.inactivityNeedsRefresh, true);
      assert.strictEqual(
        assertPlatformAdminContext(adminResolved.platformAdminContext).actorId,
        "usr_admin_1"
      );

      // 3. Rejects caller-injected dbClient, authUserId, workspaceId, or marketplaceAccountId
      for (const injectedInput of [
        { cookies: freshOwnerCookies, dbClient: {} },
        { cookies: freshOwnerCookies, authUserId: "auth_owner_1" },
        { cookies: freshOwnerCookies, marketplaceAccountId: "acct_1" },
        { cookies: freshOwnerCookies, workspaceId: "ws_1" },
        null,
      ]) {
        await assert.rejects(
          () => authenticateSessionTenantContext(injectedInput),
          (err) =>
            err instanceof ContextAuthorizationError && err.code === "INVALID_CONTEXT_PROVENANCE"
        );
      }

      // 4. Rejects >7 day expired or tampered oms_last_active cookies
      const expiredAdminCookies = createSupabaseSessionCookies(admin.authUserId, admin.email, {
        inactivityTimestampMs: Date.now() - 8 * 24 * 60 * 60 * 1000,
      });
      await assert.rejects(
        () => authenticateSessionPlatformAdminContext({ cookies: expiredAdminCookies }),
        (err) => err instanceof ContextAuthorizationError && err.code === "UNAUTHENTICATED_USER"
      );

      const tamperedCookies = createSupabaseSessionCookies(admin.authUserId, admin.email, {
        inactivityCookieOverride: `${Date.now()}.${admin.authUserId}.bad_sig`,
      });
      await assert.rejects(
        () => authenticateSessionPlatformAdminContext({ cookies: tamperedCookies }),
        (err) => err instanceof ContextAuthorizationError && err.code === "UNAUTHENTICATED_USER"
      );

      // 5. Rejects unauthenticated Supabase session response
      harness.setAuthResponse({ error: "invalid_jwt" }, 401);
      await assert.rejects(
        () => authenticateSessionPlatformAdminContext({ cookies: staleRefreshAdminCookies }),
        (err) => err instanceof ContextAuthorizationError && err.code === "UNAUTHENTICATED_USER"
      );
    });
  });

  await t.test("keeps system tenant context minting unavailable in Batch 1 and rejects forged SYSTEM_VERIFIED_ACCOUNT objects", async () => {
    assert.strictEqual("resolveVerifiedSystemTenantContext" in dbModule, false);
    assert.strictEqual("resolveVerifiedSystemTenantContext" in serverAuthModule, false);

    const forgedSystemContext = Object.freeze({
      kind: "TENANT",
      workspaceId: "ws_system_1",
      actorId: null,
      source: "SYSTEM_VERIFIED_ACCOUNT",
    });

    assert.strictEqual(isTenantContext(forgedSystemContext), false);
    assert.throws(
      () => assertTenantContext(forgedSystemContext, "ws_system_1"),
      (err) => err instanceof ContextAuthorizationError && err.code === "INVALID_CONTEXT_PROVENANCE"
    );
    assert.throws(
      () => assertTenantWorkspaceScope(forgedSystemContext, "ws_system_1"),
      (err) => err instanceof ContextAuthorizationError && err.code === "INVALID_CONTEXT_PROVENANCE"
    );
  });

  await t.test("rejects plain, frozen, spread-cloned, prototype-chained forged lookalikes and context-kind confusion", async (t) => {
    const { tenantContext } = await mintTenantContextViaServerAuth(t);
    const { platformAdminContext } = await mintPlatformAdminContextViaServerAuth(t);

    const plainTenantLookalike = {
      kind: "TENANT",
      workspaceId: "ws_1",
      actorId: "usr_owner_1",
      source: "SESSION",
    };
    const frozenTenantLookalike = Object.freeze({ ...tenantContext });
    const protoTenantLookalike = Object.freeze(Object.create(tenantContext));

    const plainAdminLookalike = {
      kind: "PLATFORM_ADMIN",
      actorId: "usr_admin_1",
    };
    const frozenAdminLookalike = Object.freeze({ ...platformAdminContext });

    for (const forged of [plainTenantLookalike, frozenTenantLookalike, protoTenantLookalike]) {
      assert.strictEqual(isTenantContext(forged), false);
      assert.throws(
        () => assertTenantContext(forged),
        (err) =>
          err instanceof ContextAuthorizationError && err.code === "INVALID_CONTEXT_PROVENANCE"
      );
      assert.throws(
        () => assertTenantWorkspaceScope(forged, "ws_1"),
        (err) =>
          err instanceof ContextAuthorizationError && err.code === "INVALID_CONTEXT_PROVENANCE"
      );
    }

    for (const forgedAdmin of [plainAdminLookalike, frozenAdminLookalike]) {
      assert.strictEqual(isPlatformAdminContext(forgedAdmin), false);
      assert.throws(
        () => assertPlatformAdminContext(forgedAdmin),
        (err) =>
          err instanceof ContextAuthorizationError && err.code === "INVALID_CONTEXT_PROVENANCE"
      );
    }

    assert.throws(
      () => assertTenantContext(platformAdminContext),
      (err) => err instanceof ContextAuthorizationError && err.code === "CONTEXT_KIND_MISMATCH"
    );
    assert.throws(
      () => assertTenantWorkspaceScope(platformAdminContext, "ws_1"),
      (err) => err instanceof ContextAuthorizationError && err.code === "CONTEXT_KIND_MISMATCH"
    );
    assert.throws(
      () => assertPlatformAdminContext(tenantContext),
      (err) => err instanceof ContextAuthorizationError && err.code === "CONTEXT_KIND_MISMATCH"
    );
  });

  await t.test("rejects owner mismatch, role violations, admin-workspace violation, incomplete provisioning, suspended users, and cross-tenant bypass", async (t) => {
    const mismatchOwner = createActiveBusinessOwner({
      userId: "usr_mismatch",
      authUserId: "auth_mismatch",
      email: "mismatch@example.com",
      workspaceId: "ws_b",
      workspaceOwnerId: "usr_other",
    });
    const noWorkspaceOwner = createActiveBusinessOwner({
      userId: "usr_no_ws",
      authUserId: "auth_no_ws",
      email: "nows@example.com",
      workspace: null,
    });
    const suspendedOwner = createActiveBusinessOwner({
      userId: "usr_susp_owner",
      authUserId: "auth_susp_owner",
      email: "suspowner@example.com",
      status: "SUSPENDED",
    });
    const validOwner = createActiveBusinessOwner({
      userId: "usr_valid_a",
      authUserId: "auth_valid_a",
      email: "valida@example.com",
      workspaceId: "ws_a",
    });
    const validAdmin = createActivePlatformAdmin({
      userId: "usr_valid_admin",
      authUserId: "auth_valid_admin",
      email: "validadmin@example.com",
    });
    const corruptedAdmin = createActivePlatformAdmin({
      userId: "usr_corrupt_admin",
      authUserId: "auth_corrupt_admin",
      email: "corruptadmin@example.com",
      workspace: { id: "ws_illegal", ownerId: "usr_corrupt_admin" },
    });
    const suspendedAdmin = createActivePlatformAdmin({
      userId: "usr_susp_admin",
      authUserId: "auth_susp_admin",
      email: "suspadmin@example.com",
      status: "SUSPENDED",
    });

    await withMockedAuthRuntime(
      t,
      {
        users: [
          mismatchOwner,
          noWorkspaceOwner,
          suspendedOwner,
          validOwner,
          validAdmin,
          corruptedAdmin,
          suspendedAdmin,
        ],
      },
      async (harness) => {
        async function expectRejection(user, fn, expectedCode) {
          harness.setAuthResponse({
            id: user.authUserId,
            email: user.email,
            last_sign_in_at: new Date().toISOString(),
          });
          const cookies = createSupabaseSessionCookies(user.authUserId, user.email);
          await assert.rejects(
            () => fn({ cookies }),
            (err) => err instanceof ContextAuthorizationError && err.code === expectedCode
          );
        }

        await expectRejection(mismatchOwner, authenticateSessionTenantContext, "WORKSPACE_OWNERSHIP_MISMATCH");
        await expectRejection(noWorkspaceOwner, authenticateSessionTenantContext, "WORKSPACE_NOT_PROVISIONED");
        await expectRejection(suspendedOwner, authenticateSessionTenantContext, "ACCOUNT_SUSPENDED");
        await expectRejection(validAdmin, authenticateSessionTenantContext, "FORBIDDEN_ROLE");
        await expectRejection(corruptedAdmin, authenticateSessionPlatformAdminContext, "PLATFORM_ADMIN_WORKSPACE_FORBIDDEN");
        await expectRejection(validOwner, authenticateSessionPlatformAdminContext, "FORBIDDEN_ROLE");
        await expectRejection(suspendedAdmin, authenticateSessionPlatformAdminContext, "ACCOUNT_SUSPENDED");

        harness.setAuthResponse({
          id: validOwner.authUserId,
          email: validOwner.email,
          last_sign_in_at: new Date().toISOString(),
        });
        const { tenantContext: tenantA } = await authenticateSessionTenantContext({
          cookies: createSupabaseSessionCookies(validOwner.authUserId, validOwner.email),
        });

        assert.throws(
          () => assertTenantContext(tenantA, "ws_b"),
          (err) =>
            err instanceof ContextAuthorizationError && err.code === "CROSS_TENANT_ACCESS_DENIED"
        );

        for (const missingWorkspaceId of [null, undefined, "", "   "]) {
          assert.throws(
            () => assertTenantWorkspaceScope(tenantA, missingWorkspaceId),
            (err) => err instanceof ContextAuthorizationError && err.code === "MISSING_TENANT_SCOPE"
          );
          assert.throws(
            () => assertTenantContext(tenantA, missingWorkspaceId ?? ""),
            (err) => err instanceof ContextAuthorizationError && err.code === "MISSING_TENANT_SCOPE"
          );
        }
      }
    );
  });
});

test("Batch 1 Strict Transactional Audit Foundation", async (t) => {
  await t.test("appends strict audit using caller tx client, sanitizes shared Decimals, and redacts secrets", async (t) => {
    const { tenantContext } = await mintTenantContextViaServerAuth(t);
    const sharedDecimal = new Prisma.Decimal("149.50");

    const captured = [];
    const mockTx = {
      auditLog: {
        async create(args) {
          captured.push(args.data);
          return { id: "al_1", ...args.data };
        },
      },
    };

    const result = await appendTransactionalAuditEvent(mockTx, {
      context: tenantContext,
      action: PHASE_3_2_AUDIT_ACTIONS.DELIVERY_CONFIRMED,
      resource: "ShipmentDispatchItem",
      resourceId: "sdi_1",
      idempotencyKey: "deliv:success:ws_1:sdi_1:IN_TRANSIT:evt_1",
      requireIdempotencyKey: true,
      metadata: {
        qtyDelta: 2,
        subtotal: sharedDecimal,
        netTotal: sharedDecimal,
        clientSecret: "super-secret",
        nested: {
          access_token: "abc",
          refresh_token: "def",
          encryptedPayload: "ciphertext",
          credentials: { apiKey: "key123" },
        },
      },
    });

    assert.strictEqual(result.id, "al_1");
    assert.strictEqual(captured.length, 1);
    assert.strictEqual(captured[0].workspaceId, "ws_1");
    assert.strictEqual(captured[0].actorId, "usr_owner_1");
    assert.strictEqual(captured[0].action, "DELIVERY_CONFIRMED");
    assert.strictEqual(
      captured[0].idempotencyKey,
      "deliv:success:ws_1:sdi_1:IN_TRANSIT:evt_1"
    );
    assert.strictEqual(captured[0].metadata.qtyDelta, 2);
    assert.strictEqual(captured[0].metadata.subtotal, "149.5");
    assert.strictEqual(captured[0].metadata.netTotal, "149.5");
    assert.strictEqual(captured[0].metadata.clientSecret, "[REDACTED]");
    assert.strictEqual(captured[0].metadata.nested.access_token, "[REDACTED]");
    assert.strictEqual(captured[0].metadata.nested.refresh_token, "[REDACTED]");
    assert.strictEqual(captured[0].metadata.nested.encryptedPayload, "[REDACTED]");
    assert.strictEqual(captured[0].metadata.nested.credentials, "[REDACTED]");
  });

  await t.test("rejects root PrismaClient, missing tx client, missing required idempotencyKey, and forged context", async (t) => {
    const forged = Object.freeze({
      kind: "TENANT",
      workspaceId: "ws_1",
      actorId: "usr_1",
      source: "SESSION",
    });

    await assert.rejects(
      () =>
        appendTransactionalAuditEvent(
          { auditLog: { create: async () => ({}) } },
          {
            context: forged,
            action: "DELIVERY_CONFIRMED",
            resource: "ShipmentDispatchItem",
            resourceId: "sdi_1",
          }
        ),
      (err) => err instanceof ContextAuthorizationError && err.code === "INVALID_CONTEXT_PROVENANCE"
    );

    const { tenantContext } = await mintTenantContextViaServerAuth(t);

    await assert.rejects(
      () =>
        appendTransactionalAuditEvent(null, {
          context: tenantContext,
          action: "DELIVERY_CONFIRMED",
          resource: "ShipmentDispatchItem",
          resourceId: "sdi_1",
        }),
      (err) => err instanceof StrictAuditValidationError
    );

    for (const rootClient of [
      prisma,
      {
        $transaction: async () => ({}),
        auditLog: { create: async () => ({}) },
      },
      {
        $connect: async () => {},
        auditLog: { create: async () => ({}) },
      },
    ]) {
      await assert.rejects(
        () =>
          appendTransactionalAuditEvent(rootClient, {
            context: tenantContext,
            action: "DELIVERY_CONFIRMED",
            resource: "ShipmentDispatchItem",
            resourceId: "sdi_1",
          }),
        (err) => err instanceof StrictAuditValidationError
      );
    }

    await assert.rejects(
      () =>
        appendTransactionalAuditEvent(
          { auditLog: { create: async () => ({}) } },
          {
            context: tenantContext,
            action: "DELIVERY_CONFIRMED",
            resource: "ShipmentDispatchItem",
            resourceId: "sdi_1",
            requireIdempotencyKey: true,
          }
        ),
      (err) => err instanceof StrictAuditValidationError
    );
  });

  await t.test("propagates audit failure without swallowing so enclosing transaction rolls back", async (t) => {
    const { tenantContext } = await mintTenantContextViaServerAuth(t);

    let committedDeliveredQty = 0;

    async function runSimulatedTransaction(work) {
      let stagedDeliveredQty = committedDeliveredQty;
      const tx = {
        incrementDelivered(q) {
          stagedDeliveredQty += q;
        },
        auditLog: {
          async create() {
            const err = new Error("Unique constraint or DB write error");
            err.code = "P2002";
            throw err;
          },
        },
      };

      const res = await work(tx);
      committedDeliveredQty = stagedDeliveredQty;
      return res;
    }

    await assert.rejects(
      () =>
        runSimulatedTransaction(async (tx) => {
          tx.incrementDelivered(3);
          await appendTransactionalAuditEvent(tx, {
            context: tenantContext,
            action: "DELIVERY_CONFIRMED",
            resource: "ShipmentDispatchItem",
            resourceId: "sdi_1",
          });
        }),
      (err) => err.code === "P2002"
    );

    assert.strictEqual(
      committedDeliveredQty,
      0,
      "Business mutation must roll back cleanly when strict audit insert throws"
    );
  });

  await t.test("handles PlatformAdminContext strict audit (workspaceId=null), blocks actorId spoofing, and preserves best-effort logAuditEvent", async (t) => {
    const { platformAdminContext } = await mintPlatformAdminContextViaServerAuth(t);

    const captured = [];
    const mockTx = {
      auditLog: {
        async create(args) {
          captured.push(args.data);
          return { id: "al_admin_1", ...args.data };
        },
      },
    };

    const res = await appendTransactionalAuditEvent(mockTx, {
      context: platformAdminContext,
      action: "ADMIN_DIAGNOSTIC_RUN",
      resource: "PlatformAdmin",
      resourceId: "usr_admin_1",
    });

    assert.strictEqual(res.id, "al_admin_1");
    assert.strictEqual(captured[0].workspaceId, null);
    assert.strictEqual(captured[0].actorId, "usr_admin_1");
    assert.strictEqual("idempotencyKey" in captured[0], false);

    await assert.rejects(
      () =>
        appendTransactionalAuditEvent(mockTx, {
          context: platformAdminContext,
          actorId: "spoofed_actor",
          action: "ADMIN_DIAGNOSTIC_RUN",
          resource: "PlatformAdmin",
          resourceId: "usr_admin_1",
        }),
      (err) => err instanceof ContextAuthorizationError && err.code === "INVALID_CONTEXT_PROVENANCE"
    );

    const failingBestEffortClient = {
      auditLog: {
        async create() {
          throw new Error("Simulated audit outage");
        },
      },
    };
    const origConsoleError = console.error;
    console.error = () => {};
    try {
      const bestEffortResult = await dbModule.logAuditEvent({
        action: "USER_LOGGED_IN",
        resource: "Session",
        prismaClient: failingBestEffortClient,
      });
      assert.strictEqual(bestEffortResult, null);
    } finally {
      console.error = origConsoleError;
    }
  });
});
