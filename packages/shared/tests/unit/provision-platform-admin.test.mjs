import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";

import {
  PROVISIONER_PROVENANCE_TAG,
  PROVISIONER_ROLE,
  ProvisionPlatformAdminError,
  runProvisionPlatformAdmin,
  sanitizeProvisioningError,
} from "../../../database/dist/scripts/provision-platform-admin.js";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../..");
const VALID_PASSWORD = "Adm1n!StrongPassword#2026";
const VALID_SERVICE_KEY = "service-role-key-secret-value-1234567890";

function makeValidEnv(overrides = {}) {
  return {
    SUPABASE_URL: "https://bohmjazeyjtjklmvzqko.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: VALID_SERVICE_KEY,
    DATABASE_URL: "postgresql://postgres:supersecretdbpass@db.example.com:5432/postgres",
    ADMIN_EMAIL: "admin@sellooms.in",
    ADMIN_PASSWORD: VALID_PASSWORD,
    ADMIN_NAME: "Mohit Zalavadiya",
    ...overrides,
  };
}

function makeFakeRuntime(options = {}) {
  const loggerMessages = { log: [], warn: [], error: [] };
  const calls = {
    findFirst: [],
    txFindFirst: [],
    userCreate: [],
    auditCreate: [],
    listUsers: [],
    createUser: [],
    deleteUser: [],
    disconnect: 0,
  };

  let dbUserByEmail = options.dbUserByEmail ?? null;
  const dbUsersByAuthId = new Map(options.dbUsersByAuthId ?? []);
  const authUsers = [...(options.authUsers ?? [])];

  const txClient = {
    user: {
      findFirst: async (args) => {
        calls.txFindFirst.push(args);
        if (options.txFindFirstResult !== undefined) {
          return options.txFindFirstResult;
        }
        const orClauses = args.where.OR ?? [];
        for (const clause of orClauses) {
          if (clause.authUserId && dbUsersByAuthId.has(clause.authUserId)) {
            return dbUsersByAuthId.get(clause.authUserId);
          }
          if (clause.email && dbUserByEmail && dbUserByEmail.email === clause.email) {
            return dbUserByEmail;
          }
        }
        return null;
      },
      create: async (args) => {
        calls.userCreate.push(args);
        if (options.userCreateError) {
          throw options.userCreateError;
        }
        if (options.userCreateOverride) {
          return options.userCreateOverride(args);
        }
        const created = {
          id: "usr_admin_created_1",
          authUserId: args.data.authUserId,
          email: args.data.email,
          fullName: args.data.fullName,
          role: args.data.role,
          status: args.data.status,
          passwordChangedAt: args.data.passwordChangedAt,
          workspace: null,
        };
        dbUserByEmail = created;
        dbUsersByAuthId.set(created.authUserId, created);
        return created;
      },
    },
    auditLog: {
      create: async (args) => {
        calls.auditCreate.push(args);
        return { id: "aud_prov_1", ...args.data };
      },
    },
  };

  const prismaMock = {
    user: {
      findFirst: async (args) => {
        calls.findFirst.push(args);
        if (options.precheckError) {
          throw options.precheckError;
        }
        if (args.where.email) {
          return dbUserByEmail?.email === args.where.email ? dbUserByEmail : null;
        }
        if (args.where.OR) {
          for (const clause of args.where.OR) {
            if (clause.authUserId && dbUsersByAuthId.has(clause.authUserId)) {
              return dbUsersByAuthId.get(clause.authUserId);
            }
            if (clause.email && dbUserByEmail && dbUserByEmail.email === clause.email) {
              return dbUserByEmail;
            }
          }
        }
        return null;
      },
      create: txClient.user.create,
    },
    auditLog: txClient.auditLog,
    $transaction: async (fn) => {
      if (options.transactionError) {
        throw options.transactionError;
      }
      return fn(txClient);
    },
    $disconnect: async () => {
      calls.disconnect += 1;
    },
  };

  const supabaseAdminMock = {
    auth: {
      admin: {
        listUsers: async ({ page = 1, perPage = 1000 } = {}) => {
          calls.listUsers.push({ page, perPage });
          if (typeof options.listUsersImpl === "function") {
            return options.listUsersImpl({ page, perPage });
          }
          const start = (page - 1) * perPage;
          return {
            data: { users: authUsers.slice(start, start + perPage) },
            error: null,
          };
        },
        createUser: async (attrs) => {
          calls.createUser.push(attrs);
          if (options.createUserError) {
            return { data: null, error: options.createUserError };
          }
          if (options.createUserThrow) {
            throw options.createUserThrow;
          }
          return {
            data: {
              user: {
                id: options.createdAuthUserId ?? "auth_admin_new_1",
                email: attrs.email,
                created_at: new Date().toISOString(),
                app_metadata: attrs.app_metadata,
                user_metadata: attrs.user_metadata,
              },
            },
            error: null,
          };
        },
        deleteUser: async (id) => {
          calls.deleteUser.push(id);
          if (options.deleteUserThrow) {
            throw options.deleteUserThrow;
          }
          if (options.deleteUserError) {
            return { data: null, error: options.deleteUserError };
          }
          return { data: {}, error: null };
        },
      },
    },
  };

  const deps = {
    env: makeValidEnv(options.envOverrides),
    argv: options.argv ?? [],
    prisma: prismaMock,
    createSupabaseAdmin: () => supabaseAdminMock,
    ...(options.logAuditEvent ? { logAuditEvent: options.logAuditEvent } : {}),
    logger: {
      log: (msg) => loggerMessages.log.push(String(msg)),
      warn: (msg) => loggerMessages.warn.push(String(msg)),
      error: (msg) => loggerMessages.error.push(String(msg)),
    },
    now: () => new Date("2026-12-15T06:00:00.000Z"),
  };

  return { deps, calls, loggerMessages };
}

test("Batch 3: Provision Platform Admin hardened input validation, fail-closed safety & recovery", async (t) => {
  await t.test("1. Rejects any CLI arguments before touching DB or Auth", async () => {
    const runtime = makeFakeRuntime({ argv: ["--password=leak"] });
    await assert.rejects(
      () => runProvisionPlatformAdmin(runtime.deps),
      (err) => err instanceof ProvisionPlatformAdminError && err.code === "CLI_ARGS_FORBIDDEN"
    );
    assert.strictEqual(runtime.calls.findFirst.length, 0);
    assert.strictEqual(runtime.calls.listUsers.length, 0);
  });

  await t.test("2. Rejects missing Supabase config or missing DATABASE_URL when unmocked", async () => {
    const missingUrl = makeFakeRuntime({
      envOverrides: { SUPABASE_URL: "", NEXT_PUBLIC_SUPABASE_URL: "" },
    });
    await assert.rejects(
      () => runProvisionPlatformAdmin(missingUrl.deps),
      (err) => err instanceof ProvisionPlatformAdminError && err.code === "MISSING_CONFIG"
    );

    await assert.rejects(
      () =>
        runProvisionPlatformAdmin({
          env: makeValidEnv({ DATABASE_URL: "" }),
          argv: [],
          logger: { log: () => {}, warn: () => {}, error: () => {} },
        }),
      (err) => err instanceof ProvisionPlatformAdminError && err.code === "MISSING_CONFIG"
    );
  });

  await t.test("3. Rejects placeholder or invalid Supabase URL and service role key", async () => {
    for (const badEnv of [
      { SUPABASE_URL: "https://your-project.supabase.co" },
      { SUPABASE_URL: "not-a-valid-url" },
      { SUPABASE_URL: "http://remote.supabase.co" },
      { SUPABASE_SERVICE_ROLE_KEY: "your-service-role-key" },
      { SUPABASE_SERVICE_ROLE_KEY: "short-key" },
    ]) {
      const runtime = makeFakeRuntime({ envOverrides: badEnv });
      await assert.rejects(
        () => runProvisionPlatformAdmin(runtime.deps),
        (err) => err instanceof ProvisionPlatformAdminError && err.code === "INVALID_CONFIG"
      );
      assert.strictEqual(runtime.calls.findFirst.length, 0);
    }
  });

  await t.test("4. Rejects non-PLATFORM_ADMIN role overrides via env", async () => {
    const runtime = makeFakeRuntime({
      envOverrides: { ADMIN_ROLE: "BUSINESS_OWNER" },
    });
    await assert.rejects(
      () => runProvisionPlatformAdmin(runtime.deps),
      (err) => err instanceof ProvisionPlatformAdminError && err.code === "FORBIDDEN_ROLE_OVERRIDE"
    );
  });

  await t.test("5. Rejects workspace assignment overrides via env", async () => {
    const runtime = makeFakeRuntime({
      envOverrides: { WORKSPACE_ID: "ws_forbidden" },
    });
    await assert.rejects(
      () => runProvisionPlatformAdmin(runtime.deps),
      (err) =>
        err instanceof ProvisionPlatformAdminError && err.code === "FORBIDDEN_WORKSPACE_OVERRIDE"
    );
  });

  await t.test("6. Rejects missing email or password", async () => {
    for (const badEnv of [{ ADMIN_EMAIL: "" }, { ADMIN_PASSWORD: "" }]) {
      const runtime = makeFakeRuntime({ envOverrides: badEnv });
      await assert.rejects(
        () => runProvisionPlatformAdmin(runtime.deps),
        (err) => err instanceof ProvisionPlatformAdminError && err.code === "MISSING_CREDENTIALS"
      );
    }
  });

  await t.test("7. Rejects malformed email addresses cleanly", async () => {
    for (const badEmail of ["not-an-email", "admin@localhost", "bad..dot@sellooms.in"]) {
      const runtime = makeFakeRuntime({ envOverrides: { ADMIN_EMAIL: badEmail } });
      await assert.rejects(
        () => runProvisionPlatformAdmin(runtime.deps),
        (err) => err instanceof ProvisionPlatformAdminError && err.code === "INVALID_EMAIL"
      );
    }
  });

  await t.test("8. Validates ADMIN_NAME length and falls back cleanly when omitted", async () => {
    const badName = makeFakeRuntime({ envOverrides: { ADMIN_NAME: "X" } });
    await assert.rejects(
      () => runProvisionPlatformAdmin(badName.deps),
      (err) => err instanceof ProvisionPlatformAdminError && err.code === "INVALID_ADMIN_NAME"
    );

    const blankName = makeFakeRuntime({ envOverrides: { ADMIN_NAME: "   " } });
    const res = await runProvisionPlatformAdmin(blankName.deps);
    assert.strictEqual(res.fullName, "System Administrator");
  });

  await t.test("9. Rejects weak passwords without leaking plaintext password in errors or logs", async () => {
    const weakPw = "weakpass123";
    const runtime = makeFakeRuntime({ envOverrides: { ADMIN_PASSWORD: weakPw } });
    await assert.rejects(
      () => runProvisionPlatformAdmin(runtime.deps),
      (err) =>
        err instanceof ProvisionPlatformAdminError &&
        err.code === "WEAK_PASSWORD" &&
        !err.message.includes(weakPw)
    );
    assert.strictEqual(
      runtime.loggerMessages.error.some((line) => line.includes(weakPw)),
      false
    );
  });

  await t.test("10. Normalizes ADMIN_EMAIL whitespace & case across DB, Auth & result", async () => {
    const runtime = makeFakeRuntime({
      envOverrides: { ADMIN_EMAIL: "  Mohit.Admin@SelloOMS.IN  " },
    });
    const res = await runProvisionPlatformAdmin(runtime.deps);
    assert.strictEqual(res.email, "mohit.admin@sellooms.in");
    assert.strictEqual(runtime.calls.findFirst[0].where.email, "mohit.admin@sellooms.in");
    assert.strictEqual(runtime.calls.createUser[0].email, "mohit.admin@sellooms.in");
  });

  await t.test("11. Refuses existing BUSINESS_OWNER by email during DB pre-check before touching Auth", async () => {
    const runtime = makeFakeRuntime({
      dbUserByEmail: {
        id: "usr_bo_1",
        authUserId: "auth_bo_1",
        email: "admin@sellooms.in",
        role: "BUSINESS_OWNER",
        status: "ACTIVE",
        workspace: { id: "ws_bo_1" },
      },
    });
    await assert.rejects(
      () => runProvisionPlatformAdmin(runtime.deps),
      (err) => err instanceof ProvisionPlatformAdminError && err.code === "BUSINESS_OWNER_CONFLICT"
    );
    assert.strictEqual(runtime.calls.listUsers.length, 0);
    assert.strictEqual(runtime.calls.createUser.length, 0);
  });

  await t.test("12. Refuses any existing DB user holding a workspace assignment", async () => {
    const runtime = makeFakeRuntime({
      dbUserByEmail: {
        id: "usr_anom_1",
        authUserId: "auth_anom_1",
        email: "admin@sellooms.in",
        role: "PLATFORM_ADMIN",
        status: "ACTIVE",
        workspace: { id: "ws_illegal" },
      },
    });
    await assert.rejects(
      () => runProvisionPlatformAdmin(runtime.deps),
      (err) => err instanceof ProvisionPlatformAdminError && err.code === "BUSINESS_OWNER_CONFLICT"
    );
    assert.strictEqual(runtime.calls.listUsers.length, 0);
  });

  await t.test("13. Refuses incompatible non-PLATFORM_ADMIN user role", async () => {
    const runtime = makeFakeRuntime({
      dbUserByEmail: {
        id: "usr_staff_1",
        authUserId: "auth_staff_1",
        email: "admin@sellooms.in",
        role: "OPERATIONS_STAFF",
        status: "ACTIVE",
        workspace: null,
      },
    });
    await assert.rejects(
      () => runProvisionPlatformAdmin(runtime.deps),
      (err) => err instanceof ProvisionPlatformAdminError && err.code === "INCOMPATIBLE_USER_ROLE"
    );
    assert.strictEqual(runtime.calls.listUsers.length, 0);
  });

  await t.test("14. Refuses silent overwrite or password reset when active PLATFORM_ADMIN already exists", async () => {
    const runtime = makeFakeRuntime({
      dbUserByEmail: {
        id: "usr_admin_existing",
        authUserId: "auth_admin_existing",
        email: "admin@sellooms.in",
        role: "PLATFORM_ADMIN",
        status: "ACTIVE",
        workspace: null,
      },
    });
    await assert.rejects(
      () => runProvisionPlatformAdmin(runtime.deps),
      (err) =>
        err instanceof ProvisionPlatformAdminError &&
        err.code === "EXISTING_PLATFORM_ADMIN_CONFLICT"
    );
    assert.strictEqual(runtime.calls.listUsers.length, 0);
    assert.strictEqual(runtime.calls.createUser.length, 0);
    assert.strictEqual(runtime.calls.userCreate.length, 0);
  });

  await t.test("15. Fails closed when Supabase Auth listUsers fails (never falls back to createUser)", async () => {
    const runtime = makeFakeRuntime({
      listUsersImpl: async ({ page }) => {
        if (page === 1) {
          return { data: null, error: { message: "Auth API rate limited" } };
        }
        return { data: { users: [] }, error: null };
      },
    });
    await assert.rejects(
      () => runProvisionPlatformAdmin(runtime.deps),
      (err) => err instanceof ProvisionPlatformAdminError && err.code === "AUTH_LOOKUP_FAILED"
    );
    assert.strictEqual(runtime.calls.createUser.length, 0);
  });

  await t.test("16. Scans paginated listUsers across multiple pages before deciding", async () => {
    const page1Users = Array.from({ length: 1000 }, (_, i) => ({
      id: `auth_other_${i}`,
      email: `user${i}@example.com`,
      app_metadata: {},
    }));
    const targetOnPage2 = {
      id: "auth_page2_target",
      email: "admin@sellooms.in",
      app_metadata: {},
    };
    const runtime = makeFakeRuntime({
      authUsers: [...page1Users, targetOnPage2],
    });
    await assert.rejects(
      () => runProvisionPlatformAdmin(runtime.deps),
      (err) =>
        err instanceof ProvisionPlatformAdminError &&
        err.code === "EXISTING_UNRELATED_AUTH_CONFLICT"
    );
    assert.deepStrictEqual(runtime.calls.listUsers, [
      { page: 1, perPage: 1000 },
      { page: 2, perPage: 1000 },
    ]);
  });

  await t.test("17. Refuses existing unrelated Supabase Auth identity lacking provisioner provenance tag", async () => {
    const runtime = makeFakeRuntime({
      authUsers: [
        {
          id: "auth_signup_user_1",
          email: "admin@sellooms.in",
          app_metadata: { provider: "email" },
        },
      ],
    });
    await assert.rejects(
      () => runProvisionPlatformAdmin(runtime.deps),
      (err) =>
        err instanceof ProvisionPlatformAdminError &&
        err.code === "EXISTING_UNRELATED_AUTH_CONFLICT"
    );
    assert.strictEqual(runtime.calls.createUser.length, 0);
    assert.strictEqual(runtime.calls.userCreate.length, 0);
  });

  await t.test("18. Detects DB conflict by authUserId even when Auth user matches email under stale DB row", async () => {
    const boByAuthId = {
      id: "usr_bo_diff_email",
      authUserId: "auth_shared_uuid",
      email: "old-owner@sellooms.in",
      role: "BUSINESS_OWNER",
      status: "ACTIVE",
      workspace: { id: "ws_linked_1" },
    };
    const runtime = makeFakeRuntime({
      authUsers: [
        {
          id: "auth_shared_uuid",
          email: "admin@sellooms.in",
          app_metadata: {
            omsProvisionedBy: PROVISIONER_PROVENANCE_TAG,
            omsProvisionedRole: PROVISIONER_ROLE,
          },
        },
      ],
      dbUsersByAuthId: [["auth_shared_uuid", boByAuthId]],
    });
    await assert.rejects(
      () => runProvisionPlatformAdmin(runtime.deps),
      (err) => err instanceof ProvisionPlatformAdminError && err.code === "BUSINESS_OWNER_CONFLICT"
    );
    assert.strictEqual(runtime.calls.userCreate.length, 0);
  });

  await t.test("19. Reconciles orphaned provisioned Auth identity safely without resetting credentials", async () => {
    const runtime = makeFakeRuntime({
      authUsers: [
        {
          id: "auth_orphan_1",
          email: "admin@sellooms.in",
          created_at: "2026-12-10T10:00:00.000Z",
          app_metadata: {
            omsProvisionedBy: PROVISIONER_PROVENANCE_TAG,
            omsProvisionedRole: PROVISIONER_ROLE,
          },
        },
      ],
    });

    const result = await runProvisionPlatformAdmin(runtime.deps);
    assert.strictEqual(result.outcome, "RECONCILED_ORPHAN_AUTH");
    assert.strictEqual(result.authUserId, "auth_orphan_1");
    assert.strictEqual(result.role, "PLATFORM_ADMIN");
    assert.strictEqual(result.status, "ACTIVE");
    assert.strictEqual(result.workspaceId, null);
    assert.strictEqual(result.passwordChangedAt.toISOString(), "2026-12-10T10:00:00.000Z");
    assert.strictEqual(runtime.calls.createUser.length, 0);
    assert.strictEqual(runtime.calls.userCreate.length, 1);
    assert.strictEqual(runtime.calls.auditCreate[0].data.action, "PLATFORM_ADMIN_RECONCILED");
  });

  await t.test("20. Clean fresh creation provisions Auth user + PLATFORM_ADMIN + AuditLog with passwordChangedAt", async () => {
    const runtime = makeFakeRuntime({ createdAuthUserId: "auth_fresh_1" });
    const result = await runProvisionPlatformAdmin(runtime.deps);

    assert.strictEqual(result.outcome, "CREATED");
    assert.strictEqual(result.authUserId, "auth_fresh_1");
    assert.strictEqual(result.role, "PLATFORM_ADMIN");
    assert.strictEqual(result.status, "ACTIVE");
    assert.strictEqual(result.workspaceId, null);
    assert.strictEqual(result.passwordChangedAt.toISOString(), "2026-12-15T06:00:00.000Z");

    assert.strictEqual(runtime.calls.createUser.length, 1);
    assert.strictEqual(runtime.calls.createUser[0].email_confirm, true);
    assert.deepStrictEqual(runtime.calls.createUser[0].app_metadata, {
      omsProvisionedBy: PROVISIONER_PROVENANCE_TAG,
      omsProvisionedRole: PROVISIONER_ROLE,
    });
    assert.strictEqual(runtime.calls.userCreate.length, 1);
    assert.strictEqual(runtime.calls.userCreate[0].data.role, "PLATFORM_ADMIN");
    assert.strictEqual(runtime.calls.userCreate[0].data.status, "ACTIVE");
    assert.strictEqual(runtime.calls.auditCreate.length, 1);
    assert.strictEqual(runtime.calls.auditCreate[0].data.action, "PLATFORM_ADMIN_PROVISIONED");
    assert.strictEqual(runtime.calls.auditCreate[0].data.workspaceId, null);
    assert.strictEqual(runtime.calls.disconnect, 1);
  });

  await t.test("21. Rolls back newly created Auth user when DB creation fails", async () => {
    const runtime = makeFakeRuntime({
      createdAuthUserId: "auth_rollback_1",
      userCreateError: Object.assign(new Error("Unique constraint failed"), { code: "P2002" }),
    });
    await assert.rejects(
      () => runProvisionPlatformAdmin(runtime.deps),
      (err) =>
        err instanceof ProvisionPlatformAdminError &&
        err.code === "DB_CREATE_FAILED_AUTH_ROLLED_BACK" &&
        err.details?.authRollbackSucceeded === true &&
        err.details?.recoverableOnRetry === false
    );
    assert.deepStrictEqual(runtime.calls.deleteUser, ["auth_rollback_1"]);
  });

  await t.test("22. Reports recoverable partial Auth orphan when both DB create and Auth rollback fail, allowing safe retry", async () => {
    const firstTry = makeFakeRuntime({
      createdAuthUserId: "auth_partial_orphan_1",
      userCreateError: new Error("Transient database connection drop"),
      deleteUserError: { message: "Auth rollback timeout" },
    });
    await assert.rejects(
      () => runProvisionPlatformAdmin(firstTry.deps),
      (err) =>
        err instanceof ProvisionPlatformAdminError &&
        err.code === "DB_CREATE_PARTIAL_AUTH_ORPHAN" &&
        err.details?.authRollbackSucceeded === false &&
        err.details?.recoverableOnRetry === true &&
        err.details?.authUserId === "auth_partial_orphan_1"
    );

    const retry = makeFakeRuntime({
      authUsers: [
        {
          id: "auth_partial_orphan_1",
          email: "admin@sellooms.in",
          created_at: "2026-12-15T06:00:00.000Z",
          app_metadata: firstTry.calls.createUser[0].app_metadata,
        },
      ],
    });
    const recovered = await runProvisionPlatformAdmin(retry.deps);
    assert.strictEqual(recovered.outcome, "RECONCILED_ORPHAN_AUTH");
    assert.strictEqual(recovered.authUserId, "auth_partial_orphan_1");
  });

  await t.test("23. Sanitizes DSN credentials, passwords, JWTs & service keys from errors and compiled CLI rejects args", async () => {
    const jwtSample = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhZG1pbiJ9.sigpart123456";
    const cleaned = sanitizeProvisioningError(
      new Error(
        `DB error postgresql://postgres:TopSecret99!@db.supabase.co:5432/postgres Bearer ${jwtSample} pwd=${VALID_PASSWORD} key=${VALID_SERVICE_KEY}`
      ),
      [VALID_PASSWORD, VALID_SERVICE_KEY]
    );
    assert.strictEqual(cleaned.includes("TopSecret99!"), false);
    assert.strictEqual(cleaned.includes(VALID_PASSWORD), false);
    assert.strictEqual(cleaned.includes(VALID_SERVICE_KEY), false);
    assert.strictEqual(cleaned.includes("sigpart123456"), false);

    const failingPrecheck = makeFakeRuntime({
      precheckError: new Error(
        `postgresql://postgres:secret@host/db password=${VALID_PASSWORD} ${VALID_SERVICE_KEY}`
      ),
    });
    await assert.rejects(
      () => runProvisionPlatformAdmin(failingPrecheck.deps),
      (err) =>
        err instanceof ProvisionPlatformAdminError &&
        err.code === "DB_PRECHECK_FAILED" &&
        !err.message.includes(VALID_PASSWORD) &&
        !err.message.includes(VALID_SERVICE_KEY) &&
        !err.message.includes(":secret@")
    );
    assert.strictEqual(failingPrecheck.calls.disconnect, 1);

    const cliRun = spawnSync(
      process.execPath,
      [
        "--env-file-if-exists=.env.local",
        "packages/database/dist/scripts/provision-platform-admin.js",
        "--forbidden-flag",
      ],
      {
        cwd: REPO_ROOT,
        encoding: "utf8",
      }
    );
    assert.strictEqual(cliRun.status, 1);
    assert.match(cliRun.stderr, /CLI_ARGS_FORBIDDEN/);
  });
});
