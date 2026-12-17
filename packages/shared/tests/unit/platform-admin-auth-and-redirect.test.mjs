import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

import {
  ContextAuthorizationError,
  assertPlatformAdminContext,
  assertTenantContext,
} from "@oms/database";
import { authenticateSessionPlatformAdminContext } from "@oms/database/server-auth";
import {
  createActiveBusinessOwner,
  createActivePlatformAdmin,
  createSupabaseSessionCookies,
  mintPlatformAdminContextViaServerAuth,
  mintTenantContextViaServerAuth,
  withMockedAuthRuntime,
} from "./helpers/batch1-auth-fixture.mjs";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../..");
const SHARED_DIST_URL = pathToFileURL(
  path.join(REPO_ROOT, "packages/shared/dist/index.js")
).href;
const DB_DIST_URL = pathToFileURL(
  path.join(REPO_ROOT, "packages/database/dist/index.js")
).href;

class NextRedirectSignal extends Error {
  constructor(location) {
    super(`NEXT_REDIRECT:${location}`);
    this.name = "NextRedirectSignal";
    this.location = location;
    this.digest = `NEXT_REDIRECT;replace;${location};307`;
  }
}

function createRedirectHarness() {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "oms-auth-redirect-"));

  function transpile(srcRelPath, outName, replacements = {}) {
    let src = fs.readFileSync(path.join(REPO_ROOT, srcRelPath), "utf8");
    for (const [from, to] of Object.entries(replacements)) {
      src = src.replaceAll(from, to);
    }
    const outPath = path.join(tempDir, outName);
    fs.writeFileSync(
      outPath,
      ts.transpileModule(src, {
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
          moduleResolution: ts.ModuleResolutionKind.Bundler,
        },
      }).outputText,
      "utf8"
    );
    return outPath;
  }

  // Mutable test state controlled per test
  const state = {
    cookiesList: [{ name: "sb-test-auth-token", value: "token" }],
    deletedCookies: [],
    setCookies: [],
    authUser: {
      id: "auth_1",
      email: "user@sellooms.in",
      last_sign_in_at: new Date().toISOString(),
    },
    signOutCalls: [],
    dbUser: null,
    tenantResult: null,
    tenantError: null,
    adminResult: null,
    adminError: null,
    auditEvents: [],
    revalidatedPaths: [],
  };
  globalThis.__OMS_TEST_AUTH_STATE = state;

  const stubsPath = path.join(tempDir, "stubs.mjs");
  fs.writeFileSync(
    stubsPath,
    `
import { ContextAuthorizationError } from "${DB_DIST_URL}";
export { ContextAuthorizationError, DomainServiceError } from "${DB_DIST_URL}";

const s = () => globalThis.__OMS_TEST_AUTH_STATE;

export function redirect(url) {
  const err = new Error("NEXT_REDIRECT:" + url);
  err.location = url;
  err.digest = "NEXT_REDIRECT;replace;" + url + ";307";
  throw err;
}

export function revalidatePath(p) {
  s().revalidatedPaths.push(p);
}

export async function cookies() {
  return {
    getAll: () => s().cookiesList,
    set: (name, value, options) => s().setCookies.push({ name, value, options }),
    delete: (name) => s().deletedCookies.push(name),
  };
}

export async function headers() {
  return new Map();
}

export async function createClient() {
  return {
    auth: {
      getUser: async () => ({ data: { user: s().authUser }, error: null }),
      signOut: async (opts) => {
        s().signOutCalls.push(opts?.scope ?? "default");
        return { error: null };
      },
      mfa: {
        getAuthenticatorAssuranceLevel: async () => ({ data: { currentLevel: "aal2" } }),
      },
    },
  };
}

export const INACTIVITY_COOKIE_NAME = "oms_last_active";
export const INACTIVITY_COOKIE_OPTIONS = { httpOnly: true, path: "/" };
export async function verifyInactivityStamp() {
  return { valid: true, expired: false, needsRefresh: false };
}
export async function createSignedInactivityStamp(uid) {
  return "stamp." + uid;
}
export const MFA_ONBOARDING_COOKIE_NAME = "oms_mfa_onboarding";
export const MFA_ONBOARDING_COOKIE_OPTIONS = { httpOnly: true, path: "/" };
export async function createSignedMfaOnboardingCookie(uid) {
  return "mfa_onboarding." + uid;
}
export async function verifyMfaOnboardingCookie() {
  return false;
}

export async function authenticateSessionTenantContext(_input, opts) {
  const err = typeof s().tenantError === "function" ? s().tenantError(opts) : s().tenantError;
  if (err) {
    throw err;
  }
  return s().tenantResult;
}

export async function authenticateSessionPlatformAdminContext(_input, opts) {
  const err = typeof s().adminError === "function" ? s().adminError(opts) : s().adminError;
  if (err) {
    throw err;
  }
  return s().adminResult;
}

export const prisma = {
  user: {
    findUnique: async () => s().dbUser,
  },
};

export async function logAuditEvent(entry) {
  s().auditEvents.push(entry);
  return { id: "aud_1", ...entry };
}

export async function checkRateLimit() { return { allowed: true }; }
export async function recordFailedAttempt() {}
export async function resetRateLimit() {}
export function extractClientIp() { return "198.51.100.1"; }
export async function provisionBusinessOwner() { return {}; }
export async function executeLogin() { return { success: true }; }
export function serializeAdminMarketplaceAccount(v) { return v; }
export function serializeAdminSyncJob(v) { return v; }
`,
    "utf8"
  );

  const stubsUrl = pathToFileURL(stubsPath).href;
  const redirectPath = transpile("apps/web/src/lib/auth/redirect.ts", "redirect.mjs", {
    '"@oms/shared"': `"${SHARED_DIST_URL}"`,
  });
  const redirectUrl = pathToFileURL(redirectPath).href;

  const proxyHandlerPath = transpile("apps/web/src/lib/auth/proxy-handler.ts", "proxy-handler.mjs", {
    '"@oms/database"': `"${stubsUrl}"`,
    '"./redirect"': `"${redirectUrl}"`,
  });

  const sessionPath = transpile("apps/web/src/lib/auth/session.ts", "session.mjs", {
    '"@oms/shared"': `"${SHARED_DIST_URL}"`,
    '"next/navigation"': `"${stubsUrl}"`,
    '"next/headers"': `"${stubsUrl}"`,
    '"@/lib/supabase/server"': `"${stubsUrl}"`,
    '"@oms/database"': `"${stubsUrl}"`,
    '"@oms/database/server-auth"': `"${stubsUrl}"`,
    '"./inactivity"': `"${stubsUrl}"`,
  });

  const adminHandlersPath = transpile("apps/web/src/lib/admin/handlers.ts", "admin-handlers.mjs", {
    '"@oms/database"': `"${stubsUrl}"`,
    '"@oms/shared"': `"${SHARED_DIST_URL}"`,
    '"./serializers"': `"${stubsUrl}"`,
  });

  const authActionsPath = transpile("apps/web/src/actions/auth.ts", "actions-auth.mjs", {
    '"next/headers"': `"${stubsUrl}"`,
    '"@/lib/supabase/server"': `"${stubsUrl}"`,
    '"@oms/database"': `"${stubsUrl}"`,
    '"@oms/shared"': `"${SHARED_DIST_URL}"`,
    '"@/lib/auth/provisioning"': `"${stubsUrl}"`,
    '"@/lib/auth/login-handler"': `"${stubsUrl}"`,
    '"@/lib/auth/inactivity"': `"${stubsUrl}"`,
  });

  return {
    state,
    cleanup: () => {
      delete globalThis.__OMS_TEST_AUTH_STATE;
      fs.rmSync(tempDir, { recursive: true, force: true });
    },
    async load() {
      const [redirectMod, proxyHandlerMod, sessionMod, adminHandlersMod, authActionsMod] =
        await Promise.all([
          import(pathToFileURL(redirectPath).href),
          import(pathToFileURL(proxyHandlerPath).href),
          import(pathToFileURL(sessionPath).href),
          import(pathToFileURL(adminHandlersPath).href),
          import(pathToFileURL(authActionsPath).href),
        ]);
      return {
        redirectMod,
        proxyHandlerMod,
        sessionMod,
        adminHandlersMod,
        authActionsMod,
      };
    },
  };
}

function resetHarnessState(state) {
  state.cookiesList = [{ name: "sb-test-auth-token", value: "token" }];
  state.deletedCookies = [];
  state.setCookies = [];
  state.authUser = {
    id: "auth_1",
    email: "user@sellooms.in",
    last_sign_in_at: new Date().toISOString(),
  };
  state.signOutCalls = [];
  state.dbUser = null;
  state.tenantResult = null;
  state.tenantError = null;
  state.adminResult = null;
  state.adminError = null;
  state.auditEvents = [];
  state.revalidatedPaths = [];
}

test("Batch 1: Admin/BO Redirect Loops, Proxy Auth-Page Routing & Role Isolation (7 executable tests)", async (t) => {
  const harness = createRedirectHarness();
  try {
    const { redirectMod, proxyHandlerMod, sessionMod, adminHandlersMod } = await harness.load();
    const { requirePlatformAdmin, requireWorkspace } = sessionMod;
    const { resolveAuthenticatedAuthPageRedirectTarget } = proxyHandlerMod;
    const { resolveAuthPageDestinationForUser } = redirectMod;

    await t.test("1. BUSINESS_OWNER hitting /admin redirects to /?error=forbidden without looping, and / renders workspace", async (t) => {
      resetHarnessState(harness.state);
      const mintedTenant = await mintTenantContextViaServerAuth(t);
      const owner = createActiveBusinessOwner();

      harness.state.adminError = new ContextAuthorizationError(
        "FORBIDDEN_ROLE",
        "Business owners cannot access Platform Admin routes",
        403
      );
      harness.state.tenantResult = {
        user: owner,
        workspace: owner.workspace,
        supabaseUserId: owner.authUserId,
        email: owner.email,
        tenantContext: mintedTenant.tenantContext,
        inactivityNeedsRefresh: false,
      };

      await assert.rejects(
        () => requirePlatformAdmin(),
        (err) => err.location === "/?error=forbidden"
      );

      // Following the redirect destination `/` via requireWorkspace succeeds without bouncing back to /admin
      const workspaceSession = await requireWorkspace();
      assert.strictEqual(workspaceSession.workspace.id, "ws_1");
      assert.strictEqual(workspaceSession.tenantContext.kind, "TENANT");
    });

    await t.test("2. BUSINESS_OWNER hitting nested /admin/businesses or /admin/jobs guard redirects to /?error=forbidden", async () => {
      resetHarnessState(harness.state);
      harness.state.adminError = new ContextAuthorizationError(
        "FORBIDDEN_ROLE",
        "Access denied",
        403
      );

      // Both /admin/layout.tsx and nested /admin/**/page.tsx invoke requirePlatformAdmin()
      for (const route of ["/admin/businesses", "/admin/jobs", "/admin/audit-logs"]) {
        await assert.rejects(
          () => requirePlatformAdmin(),
          (err) => {
            assert.strictEqual(err.location, "/?error=forbidden", `Loop detected on ${route}`);
            assert.notStrictEqual(err.location, "/admin?error=forbidden");
            return true;
          }
        );
      }
    });

    await t.test("3. PLATFORM_ADMIN visiting / redirects cleanly to /admin?error=forbidden and accesses /admin with null workspace", async (t) => {
      resetHarnessState(harness.state);
      const mintedAdmin = await mintPlatformAdminContextViaServerAuth(t);
      const admin = createActivePlatformAdmin();

      harness.state.tenantError = new ContextAuthorizationError(
        "FORBIDDEN_ROLE",
        "Platform Admin cannot access tenant workspace routes",
        403
      );
      harness.state.adminResult = {
        user: admin,
        workspace: null,
        supabaseUserId: admin.authUserId,
        email: admin.email,
        platformAdminContext: mintedAdmin.platformAdminContext,
        inactivityNeedsRefresh: false,
      };

      await assert.rejects(
        () => requireWorkspace(),
        (err) => err.location === "/admin?error=forbidden"
      );

      const adminSession = await requirePlatformAdmin();
      assert.strictEqual(adminSession.workspace, null);
      assert.strictEqual(adminSession.platformAdminContext.kind, "PLATFORM_ADMIN");
    });

    await t.test("4. Proxy auth-page routing delegates DB role redirect to /auth/redirect without importing @oms/database", async () => {
      const proxySrc = fs.readFileSync(path.join(REPO_ROOT, "apps/web/src/proxy.ts"), "utf8");
      assert.doesNotMatch(proxySrc, /@oms\/database/);
      assert.doesNotMatch(proxySrc, /proxy-handler/);
      assert.ok(proxySrc.includes('redirectUrl.pathname = "/auth/redirect"'));
      assert.ok(proxySrc.includes("skipAuthRedirect"));
      assert.strictEqual(
        proxySrc.slice(proxySrc.indexOf("if (user && isAuthPage")).includes('redirectUrl.pathname = "/"'),
        false,
        "proxy.ts must not hardcode '/' redirect for authenticated auth-page visitors"
      );

      const authRedirectSrc = fs.readFileSync(
        path.join(REPO_ROOT, "apps/web/src/app/auth/redirect/route.ts"),
        "utf8"
      );
      assert.ok(authRedirectSrc.includes("resolveAuthenticatedAuthPageRedirectTarget"));
      assert.ok(authRedirectSrc.includes("verifyInactivityStamp"));
      assert.ok(authRedirectSrc.includes("authChecked"));
      assert.ok(authRedirectSrc.includes('Cache-Control", "no-store"'));
      assert.ok(authRedirectSrc.includes('Referrer-Policy", "no-referrer"'));

      // Verify copyResponseCookies propagates token refreshes, signOut deletions, and multiple cookies on NextResponse.redirect
      const { NextResponse } = await import("next/server.js");
      const { copyResponseCookies } = await import(
        pathToFileURL(path.join(REPO_ROOT, "apps/web/src/lib/auth/proxy-cookies.ts")).href
      );
      const source = NextResponse.next();
      source.cookies.set("sb-proj-auth-token.0", "refreshed-part-0", {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        maxAge: 3600,
      });
      source.cookies.set("sb-proj-auth-token.1", "refreshed-part-1", {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        maxAge: 3600,
      });
      source.cookies.set("sb-proj-deleted", "", {
        httpOnly: true,
        path: "/",
        maxAge: 0,
        expires: new Date(0),
      });
      const redirectTarget = NextResponse.redirect("https://app.sellooms.in/login?error=session_expired");
      redirectTarget.headers.set("Referrer-Policy", "no-referrer");
      copyResponseCookies(source, redirectTarget);
      redirectTarget.cookies.delete("oms_last_active");

      const setCookies = redirectTarget.headers.getSetCookie();
      assert.ok(setCookies.some((h) => h.includes("sb-proj-auth-token.0=refreshed-part-0")));
      assert.ok(setCookies.some((h) => h.includes("sb-proj-auth-token.1=refreshed-part-1")));
      assert.ok(setCookies.some((h) => h.includes("sb-proj-deleted=;") && (h.includes("Max-Age=0") || h.includes("Expires=Thu, 01 Jan 1970"))));
      assert.ok(setCookies.some((h) => h.includes("oms_last_active=;") && (h.includes("Max-Age=0") || h.includes("Expires=Thu, 01 Jan 1970"))));
      assert.strictEqual(redirectTarget.headers.get("location"), "https://app.sellooms.in/login?error=session_expired");
      assert.strictEqual(redirectTarget.headers.get("Referrer-Policy"), "no-referrer");

      const proxyRedirectCalls = proxySrc.match(/NextResponse\.redirect\(/g) ?? [];
      const proxyCopyCalls = proxySrc.match(/copyResponseCookies\(\s*supabaseResponse\s*,/g) ?? [];
      assert.strictEqual(proxyCopyCalls.length, proxyRedirectCalls.length, "Every NextResponse.redirect in proxy.ts must propagate supabaseResponse cookies");

      const adminDest = await resolveAuthenticatedAuthPageRedirectTarget("auth_admin_1", null, {
        findUserByAuthId: async () => ({
          role: "PLATFORM_ADMIN",
          status: "ACTIVE",
          workspace: null,
        }),
      });
      assert.strictEqual(adminDest, "/admin");

      const adminOrdersRedirect = await resolveAuthenticatedAuthPageRedirectTarget(
        "auth_admin_1",
        "/orders",
        {
          findUserByAuthId: async () => ({
            role: "PLATFORM_ADMIN",
            status: "ACTIVE",
            workspace: null,
          }),
        }
      );
      assert.strictEqual(adminOrdersRedirect, "/admin");

      const adminNestedRedirect = await resolveAuthenticatedAuthPageRedirectTarget(
        "auth_admin_1",
        "/admin/businesses",
        {
          findUserByAuthId: async () => ({
            role: "PLATFORM_ADMIN",
            status: "ACTIVE",
            workspace: null,
          }),
        }
      );
      assert.strictEqual(adminNestedRedirect, "/admin/businesses");

      const ownerDest = await resolveAuthenticatedAuthPageRedirectTarget("auth_bo_1", null, {
        findUserByAuthId: async () => ({
          role: "BUSINESS_OWNER",
          status: "ACTIVE",
          workspace: { id: "ws_1" },
        }),
      });
      assert.strictEqual(ownerDest, "/");

      // Suspended, unprovisioned, corrupted admin+workspace, or DB outage fail safe (stay on /login without bouncing to /)
      assert.strictEqual(
        resolveAuthPageDestinationForUser({
          role: "PLATFORM_ADMIN",
          status: "SUSPENDED",
          workspaceId: null,
        }),
        null
      );
      assert.strictEqual(
        resolveAuthPageDestinationForUser({
          role: "PLATFORM_ADMIN",
          status: "ACTIVE",
          workspaceId: "ws_corrupt",
        }),
        null
      );
      assert.strictEqual(
        resolveAuthPageDestinationForUser({
          role: "BUSINESS_OWNER",
          status: "ACTIVE",
          workspaceId: null,
        }),
        null
      );
      const dbErrorDest = await resolveAuthenticatedAuthPageRedirectTarget("auth_1", null, {
        findUserByAuthId: async () => {
          throw new Error("Transient DB error");
        },
        logger: { error: () => {} },
      });
      assert.strictEqual(dbErrorDest, null);
    });

    await t.test("5. Unauthenticated request hitting /admin signs out stale session, clears inactivity cookie & redirects to /login", async () => {
      resetHarnessState(harness.state);
      harness.state.adminError = new ContextAuthorizationError(
        "UNAUTHENTICATED_USER",
        "Session invalid",
        401
      );

      await assert.rejects(
        () => requirePlatformAdmin(),
        (err) => err.location === "/login"
      );
      assert.deepStrictEqual(harness.state.signOutCalls, ["local"]);
      assert.deepStrictEqual(harness.state.deletedCookies, ["oms_last_active"]);
    });

    await t.test("6. BUSINESS_OWNER is denied Admin server actions cleanly with FORBIDDEN_ROLE", async () => {
      const forbidDeps = {
        requirePlatformAdmin: async () => {
          throw new ContextAuthorizationError(
            "FORBIDDEN_ROLE",
            "Business owners cannot execute platform admin actions",
            403
          );
        },
        setBusinessOwnerStatusAdmin: async () => {
          throw new Error("Should not execute");
        },
        governMarketplaceAccountAdmin: async () => {
          throw new Error("Should not execute");
        },
        cancelSyncJobAdmin: async () => {
          throw new Error("Should not execute");
        },
        requeueSyncJobAdmin: async () => {
          throw new Error("Should not execute");
        },
        revalidateAdminPaths: () => {},
      };

      const res1 = await adminHandlersMod.executeSetBusinessOwnerStatus(
        { workspaceId: "ws_1", status: "SUSPENDED", reason: "test" },
        forbidDeps
      );
      const res2 = await adminHandlersMod.executeGovernMarketplaceAccount(
        { accountId: "acc_1", isActive: false, syncEnabled: false },
        forbidDeps
      );
      const res3 = await adminHandlersMod.executeCancelSyncJob({ jobId: "job_1" }, forbidDeps);
      const res4 = await adminHandlersMod.executeRequeueSyncJob({ jobId: "job_1" }, forbidDeps);

      for (const res of [res1, res2, res3, res4]) {
        assert.strictEqual(res.success, false);
        assert.strictEqual(res.code, "FORBIDDEN_ROLE");
      }
    });

    await t.test("7. PLATFORM_ADMIN is denied Business Owner workspace operations and TenantContext escalation", async (t) => {
      resetHarnessState(harness.state);
      const mintedAdmin = await mintPlatformAdminContextViaServerAuth(t);
      assert.strictEqual(
        assertPlatformAdminContext(mintedAdmin.platformAdminContext).kind,
        "PLATFORM_ADMIN"
      );
      assert.throws(
        () => assertTenantContext(mintedAdmin.platformAdminContext),
        (err) => err instanceof ContextAuthorizationError && err.code === "CONTEXT_KIND_MISMATCH"
      );

      harness.state.tenantError = new ContextAuthorizationError("FORBIDDEN_ROLE", "Forbidden", 403);
      await assert.rejects(
        () => requireWorkspace(),
        (err) => err.location === "/admin?error=forbidden"
      );
    });
  } finally {
    harness.cleanup();
  }
});

test("Batch 4: Server Auth, MFA AAL2, Password Expiry, Redirects & Session Revocation Hardening", async (t) => {
  await t.test("1. authenticateSessionPlatformAdminContext enforces ACTIVE, null workspace, AAL2, and passwordChangedAt", async (t) => {
    const activeAdmin = createActivePlatformAdmin();
    const suspendedAdmin = createActivePlatformAdmin({
      userId: "usr_admin_susp",
      authUserId: "auth_admin_susp",
      email: "susp@example.com",
      status: "SUSPENDED",
    });
    const adminWithWorkspace = createActivePlatformAdmin({
      userId: "usr_admin_ws",
      authUserId: "auth_admin_ws",
      email: "admin-ws@example.com",
      workspace: { id: "ws_illegal", name: "Illegal", ownerId: "usr_admin_ws" },
    });
    const owner = createActiveBusinessOwner();
    const adminNullPwdChanged = createActivePlatformAdmin({
      userId: "usr_admin_null_pw",
      authUserId: "auth_admin_null_pw",
      email: "nullpw@example.com",
      passwordChangedAt: null,
    });
    const adminExpiredPwd = createActivePlatformAdmin({
      userId: "usr_admin_exp_pw",
      authUserId: "auth_admin_exp_pw",
      email: "exppw@example.com",
      passwordChangedAt: new Date(Date.now() - 366 * 24 * 60 * 60 * 1000),
    });

    await withMockedAuthRuntime(
      t,
      {
        users: [
          activeAdmin,
          suspendedAdmin,
          adminWithWorkspace,
          owner,
          adminNullPwdChanged,
          adminExpiredPwd,
        ],
        authResponse: {
          id: activeAdmin.authUserId,
          email: activeAdmin.email,
          last_sign_in_at: new Date().toISOString(),
        },
        envOverrides: { OMS_ENFORCE_MFA: "true" },
      },
      async (harness) => {
        // Active admin with AAL2 and fresh passwordChangedAt succeeds
        const ok = await authenticateSessionPlatformAdminContext({
          cookies: createSupabaseSessionCookies(activeAdmin.authUserId, activeAdmin.email, {
            aal: "aal2",
          }),
        });
        assert.strictEqual(ok.platformAdminContext.kind, "PLATFORM_ADMIN");
        assert.strictEqual(ok.workspace, null);

        // Suspended admin rejected
        harness.setAuthResponse({
          id: suspendedAdmin.authUserId,
          email: suspendedAdmin.email,
          last_sign_in_at: new Date().toISOString(),
        });
        await assert.rejects(
          () =>
            authenticateSessionPlatformAdminContext({
              cookies: createSupabaseSessionCookies(suspendedAdmin.authUserId, suspendedAdmin.email),
            }),
          (err) => err instanceof ContextAuthorizationError && err.code === "ACCOUNT_SUSPENDED"
        );

        // Admin owning workspace rejected
        harness.setAuthResponse({
          id: adminWithWorkspace.authUserId,
          email: adminWithWorkspace.email,
          last_sign_in_at: new Date().toISOString(),
        });
        await assert.rejects(
          () =>
            authenticateSessionPlatformAdminContext({
              cookies: createSupabaseSessionCookies(
                adminWithWorkspace.authUserId,
                adminWithWorkspace.email
              ),
            }),
          (err) =>
            err instanceof ContextAuthorizationError &&
            err.code === "PLATFORM_ADMIN_WORKSPACE_FORBIDDEN"
        );

        // Business owner rejected from admin context
        harness.setAuthResponse({
          id: owner.authUserId,
          email: owner.email,
          last_sign_in_at: new Date().toISOString(),
        });
        await assert.rejects(
          () =>
            authenticateSessionPlatformAdminContext({
              cookies: createSupabaseSessionCookies(owner.authUserId, owner.email),
            }),
          (err) => err instanceof ContextAuthorizationError && err.code === "FORBIDDEN_ROLE"
        );

        // Active admin at AAL1 (zero verified factors) rejected with MFA_REQUIRED unless allowUnverifiedMfa=true
        harness.setAuthResponse({
          id: activeAdmin.authUserId,
          email: activeAdmin.email,
          last_sign_in_at: new Date().toISOString(),
        });
        await assert.rejects(
          () =>
            authenticateSessionPlatformAdminContext({
              cookies: createSupabaseSessionCookies(activeAdmin.authUserId, activeAdmin.email, {
                aal: "aal1",
              }),
            }),
          (err) => err instanceof ContextAuthorizationError && err.code === "MFA_REQUIRED"
        );
        const allowedDuringOnboarding = await authenticateSessionPlatformAdminContext(
          {
            cookies: createSupabaseSessionCookies(activeAdmin.authUserId, activeAdmin.email, {
              aal: "aal1",
            }),
          },
          { allowUnverifiedMfa: true }
        );
        assert.strictEqual(allowedDuringOnboarding.user.id, activeAdmin.id);

        // Active admin at AAL1 with enrolled UNVERIFIED or VERIFIED factor (not yet challenged -> aal1) still rejects MFA_REQUIRED
        const prevFetch = globalThis.fetch;
        globalThis.fetch = async (url, init) => {
          if (String(url).includes("/factors")) {
            return new Response(
              JSON.stringify([
                { id: "fac_unv_1", factor_type: "totp", status: "unverified" },
                { id: "fac_ver_1", factor_type: "totp", status: "verified" },
              ]),
              { status: 200, headers: { "content-type": "application/json" } }
            );
          }
          return prevFetch(url, init);
        };
        try {
          await assert.rejects(
            () =>
              authenticateSessionPlatformAdminContext({
                cookies: createSupabaseSessionCookies(activeAdmin.authUserId, activeAdmin.email, {
                  aal: "aal1",
                }),
              }),
            (err) => err instanceof ContextAuthorizationError && err.code === "MFA_REQUIRED"
          );
        } finally {
          globalThis.fetch = prevFetch;
        }

        // Null passwordChangedAt rejected with PASSWORD_EXPIRED unless allowExpiredPassword=true
        harness.setAuthResponse({
          id: adminNullPwdChanged.authUserId,
          email: adminNullPwdChanged.email,
          last_sign_in_at: new Date().toISOString(),
        });
        await assert.rejects(
          () =>
            authenticateSessionPlatformAdminContext({
              cookies: createSupabaseSessionCookies(
                adminNullPwdChanged.authUserId,
                adminNullPwdChanged.email
              ),
            }),
          (err) => err instanceof ContextAuthorizationError && err.code === "PASSWORD_EXPIRED"
        );
        const allowedNullPwRotation = await authenticateSessionPlatformAdminContext(
          {
            cookies: createSupabaseSessionCookies(
              adminNullPwdChanged.authUserId,
              adminNullPwdChanged.email
            ),
          },
          { allowExpiredPassword: true }
        );
        assert.strictEqual(allowedNullPwRotation.user.id, adminNullPwdChanged.id);

        // Expired (>365d) passwordChangedAt rejected unless allowExpiredPassword=true
        harness.setAuthResponse({
          id: adminExpiredPwd.authUserId,
          email: adminExpiredPwd.email,
          last_sign_in_at: new Date().toISOString(),
        });
        await assert.rejects(
          () =>
            authenticateSessionPlatformAdminContext({
              cookies: createSupabaseSessionCookies(adminExpiredPwd.authUserId, adminExpiredPwd.email),
            }),
          (err) => err instanceof ContextAuthorizationError && err.code === "PASSWORD_EXPIRED"
        );
      }
    );
  });

  await t.test("2. Protected guard wrapper redirects MFA_REQUIRED & PASSWORD_EXPIRED to /settings/account unless opted out", async () => {
    const harness = createRedirectHarness();
    try {
      const { sessionMod } = await harness.load();
      const { requirePlatformAdmin, requireWorkspace } = sessionMod;
      const admin = createActivePlatformAdmin();

      resetHarnessState(harness.state);
      harness.state.adminError = (opts) => {
        if (!opts?.allowUnverifiedMfa) {
          return new ContextAuthorizationError("MFA_REQUIRED", "AAL2 required", 403);
        }
        return null;
      };
      harness.state.adminResult = {
        user: admin,
        workspace: null,
        supabaseUserId: admin.authUserId,
        email: admin.email,
        platformAdminContext: { kind: "PLATFORM_ADMIN", actorId: admin.id },
        inactivityNeedsRefresh: false,
      };

      await assert.rejects(
        () => requirePlatformAdmin(),
        (err) => err.location === "/settings/account?mfaRequired=1"
      );
      const mfaOptOut = await requirePlatformAdmin({ allowUnverifiedMfa: true });
      assert.strictEqual(mfaOptOut.user.id, admin.id);

      harness.state.adminError = (opts) => {
        if (!opts?.allowExpiredPassword) {
          return new ContextAuthorizationError("PASSWORD_EXPIRED", "Rotate password", 403);
        }
        return null;
      };
      await assert.rejects(
        () => requirePlatformAdmin(),
        (err) => err.location === "/settings/account?passwordExpired=1"
      );
      const pwOptOut = await requirePlatformAdmin({ allowExpiredPassword: true });
      assert.strictEqual(pwOptOut.user.id, admin.id);

      // Workspace wrapper likewise enforces MFA_REQUIRED & PASSWORD_EXPIRED redirects unless opted out
      const owner = createActiveBusinessOwner();
      harness.state.tenantResult = {
        user: owner,
        workspace: owner.workspace,
        supabaseUserId: owner.authUserId,
        email: owner.email,
        tenantContext: { kind: "TENANT", workspaceId: "ws_1", actorId: owner.id },
        inactivityNeedsRefresh: false,
      };
      harness.state.tenantError = (opts) =>
        opts?.allowUnverifiedMfa ? null : new ContextAuthorizationError("MFA_REQUIRED", "AAL2 required", 403);
      await assert.rejects(
        () => requireWorkspace(),
        (err) => err.location === "/mfa/challenge"
      );
      const wsMfaOptOut = await requireWorkspace({ allowUnverifiedMfa: true });
      assert.strictEqual(wsMfaOptOut.workspace.id, "ws_1");
    } finally {
      harness.cleanup();
    }
  });

  await t.test("3. Unsafe redirects rejected across both resolvePostLoginRedirect and resolveAuthPageDestinationForUser", async () => {
    const harness = createRedirectHarness();
    try {
      const { redirectMod } = await harness.load();
      const { resolvePostLoginRedirect, resolveAuthPageDestinationForUser } = redirectMod;

      for (const unsafe of [
        "https://evil.example/admin",
        "//evil.example/admin",
        "/\\evil.example",
        "/admin\r\nSet-Cookie: x=1",
        "javascript:alert(1)",
      ]) {
        assert.strictEqual(resolvePostLoginRedirect("/admin", unsafe), "/admin");
        assert.strictEqual(resolvePostLoginRedirect("/", unsafe), "/");
        assert.strictEqual(
          resolveAuthPageDestinationForUser(
            { role: "PLATFORM_ADMIN", status: "ACTIVE", workspaceId: null },
            unsafe
          ),
          "/admin"
        );
        assert.strictEqual(
          resolveAuthPageDestinationForUser(
            { role: "BUSINESS_OWNER", status: "ACTIVE", workspaceId: "ws_1" },
            unsafe
          ),
          "/"
        );
      }
    } finally {
      harness.cleanup();
    }
  });

  await t.test("4. logoutAction & logoutAllDevicesAction sign out local/global scopes, audit log & clear inactivity cookie", async () => {
    const harness = createRedirectHarness();
    try {
      const { authActionsMod } = await harness.load();
      const { logoutAction, logoutAllDevicesAction } = authActionsMod;

      resetHarnessState(harness.state);
      harness.state.authUser = { id: "auth_admin_1", email: "admin@sellooms.in" };
      harness.state.dbUser = createActivePlatformAdmin({ authUserId: "auth_admin_1" });

      const logoutRes = await logoutAction();
      assert.strictEqual(logoutRes.success, true);
      assert.strictEqual(logoutRes.redirectUrl, "/login");
      assert.deepStrictEqual(harness.state.signOutCalls, ["local"]);
      assert.deepStrictEqual(harness.state.deletedCookies, ["oms_last_active", "oms_mfa_onboarding"]);
      assert.strictEqual(harness.state.auditEvents[0].action, "USER_LOGGED_OUT");

      resetHarnessState(harness.state);
      harness.state.authUser = { id: "auth_admin_1", email: "admin@sellooms.in" };
      harness.state.dbUser = createActivePlatformAdmin({ authUserId: "auth_admin_1" });

      const revokeAllRes = await logoutAllDevicesAction();
      assert.strictEqual(revokeAllRes.success, true);
      assert.strictEqual(revokeAllRes.redirectUrl, "/login");
      assert.deepStrictEqual(harness.state.signOutCalls, ["global"]);
      assert.deepStrictEqual(harness.state.deletedCookies, ["oms_last_active", "oms_mfa_onboarding"]);
      assert.strictEqual(harness.state.auditEvents[0].action, "SESSION_REVOKED_ALL");
    } finally {
      harness.cleanup();
    }
  });
});
