import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../..");

function transpileWebModuleToTemp(tempDir, srcRelPath, outFileName, replacements = {}) {
  let src = fs.readFileSync(path.join(REPO_ROOT, srcRelPath), "utf8");
  for (const [from, to] of Object.entries(replacements)) {
    src = src.replaceAll(from, to);
  }
  const outPath = path.join(tempDir, outFileName);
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

const VALID_TEST_ENV = {
  NEXT_PUBLIC_SUPABASE_URL: "https://exampleproject.supabase.co",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "valid-anon-key",
  DATABASE_URL: "postgresql://user:pass@localhost:6543/postgres",
  SESSION_INACTIVITY_SECRET: "0123456789abcdef0123456789abcdef",
};

function makeBaseDeps(overrides = {}) {
  const logs = { errors: [], warns: [] };
  const counters = {
    recordFailed: 0,
    resetRateLimit: 0,
    signOutLocal: 0,
    deleteCookie: 0,
    setCookie: 0,
    audit: 0,
    provision: 0,
  };

  const deps = {
    getClientIp: async () => "198.51.100.10",
    checkRateLimit: async () => ({ allowed: true }),
    recordFailedAttempt: async () => {
      counters.recordFailed += 1;
    },
    resetRateLimit: async () => {
      counters.resetRateLimit += 1;
    },
    signInWithPassword: async () => ({
      user: {
        id: "auth_user_1",
        email: "admin@sellooms.in",
        user_metadata: {},
        app_metadata: {},
      },
      error: null,
    }),
    signOutLocal: async () => {
      counters.signOutLocal += 1;
    },
    findUserByAuthId: async () => null,
    findUserByEmail: async () => null,
    provisionBusinessOwner: async () => {
      counters.provision += 1;
      return { userId: "usr_new" };
    },
    setInactivityCookie: async () => {
      counters.setCookie += 1;
    },
    deleteInactivityCookie: async () => {
      counters.deleteCookie += 1;
    },
    logAuditEvent: async () => {
      counters.audit += 1;
    },
    env: VALID_TEST_ENV,
    logger: {
      error: (m) => logs.errors.push(String(m)),
      warn: (m) => logs.warns.push(String(m)),
    },
    ...overrides,
  };

  return { deps, logs, counters };
}

test("Environment loading resolves root and app .env/.env.local with consistent Node precedence", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "oms-env-unit-"));
  try {
    const authEnvModPath = transpileWebModuleToTemp(
      tempDir,
      "apps/web/src/lib/env/auth-env.ts",
      "auth-env.mjs"
    );
    const rootEnvModPath = transpileWebModuleToTemp(
      tempDir,
      "apps/web/src/lib/env/root-env.ts",
      "root-env.mjs",
      {
        '"./auth-env"': `"${pathToFileURL(authEnvModPath).href}"`,
      }
    );
    const {
      findMonorepoRoot,
      resolveMonorepoEnvFiles,
      loadMonorepoEnvFiles,
      getMissingServerAuthEnvVars,
    } = await import(pathToFileURL(rootEnvModPath).href);

    // Build fake monorepo structure with all 4 env layers
    const fakeRoot = path.join(tempDir, "repo");
    const fakeWeb = path.join(fakeRoot, "apps", "web");
    fs.mkdirSync(fakeWeb, { recursive: true });
    fs.writeFileSync(
      path.join(fakeRoot, "package.json"),
      JSON.stringify({ name: "oms", workspaces: ["apps/*"] })
    );
    fs.writeFileSync(path.join(fakeRoot, ".env"), "PRE=1\nR_ENV=r_env\nW_ENV=r_env\nR_LOC=r_env\nW_LOC=r_env\n");
    fs.writeFileSync(path.join(fakeWeb, ".env"), "PRE=2\nW_ENV=w_env\nR_LOC=w_env\nW_LOC=w_env\n");
    fs.writeFileSync(path.join(fakeRoot, ".env.local"), "PRE=3\nR_LOC=r_loc\nW_LOC=r_loc\n");
    fs.writeFileSync(path.join(fakeWeb, ".env.local"), "PRE=4\nW_LOC=w_loc\n");

    assert.equal(findMonorepoRoot(fakeWeb), fakeRoot);
    assert.equal(findMonorepoRoot(fakeRoot), fakeRoot);

    const expectedOrder = [
      path.join(fakeWeb, ".env.local"),
      path.join(fakeRoot, ".env.local"),
      path.join(fakeWeb, ".env"),
      path.join(fakeRoot, ".env"),
    ];
    assert.deepEqual(resolveMonorepoEnvFiles(fakeWeb), expectedOrder);
    assert.deepEqual(resolveMonorepoEnvFiles(fakeRoot), expectedOrder);

    // Verify real Node process.loadEnvFile behavior in an isolated Node process
    const probeScript = path.join(tempDir, "probe-load.mjs");
    fs.writeFileSync(
      probeScript,
      `
      import { loadMonorepoEnvFiles } from ${JSON.stringify(pathToFileURL(rootEnvModPath).href)};
      loadMonorepoEnvFiles(${JSON.stringify(fakeRoot)});
      console.log(JSON.stringify({
        PRE: process.env.PRE,
        W_LOC: process.env.W_LOC,
        R_LOC: process.env.R_LOC,
        W_ENV: process.env.W_ENV,
        R_ENV: process.env.R_ENV,
      }));
      `,
      "utf8"
    );
    const nextProbe = spawnSync(process.execPath, [probeScript], {
      env: { ...process.env, PRE: "process_env" },
      encoding: "utf8",
    });
    assert.equal(nextProbe.status, 0);
    assert.deepEqual(JSON.parse(nextProbe.stdout.trim()), {
      PRE: "process_env",
      W_LOC: "w_loc",
      R_LOC: "r_loc",
      W_ENV: "w_env",
      R_ENV: "r_env",
    });

    // Verify Prisma CLI --env-file-if-exists flag order reproduces identical precedence
    const prismaCliSrc = fs.readFileSync(
      path.join(REPO_ROOT, "packages/database/scripts/prisma-cli.mjs"),
      "utf8"
    );
    const idxRootEnv = prismaCliSrc.indexOf("${rootEnv}");
    const idxWebEnv = prismaCliSrc.indexOf("${webEnv}");
    const idxRootLoc = prismaCliSrc.indexOf("${rootEnvLocal}");
    const idxWebLoc = prismaCliSrc.indexOf("${webEnvLocal}");
    assert.ok(idxRootEnv > -1 && idxWebEnv > idxRootEnv && idxRootLoc > idxWebEnv && idxWebLoc > idxRootLoc);

    const cliProbeScript = path.join(tempDir, "cli-probe.mjs");
    fs.writeFileSync(
      cliProbeScript,
      `console.log(JSON.stringify({
        PRE: process.env.PRE,
        W_LOC: process.env.W_LOC,
        R_LOC: process.env.R_LOC,
        W_ENV: process.env.W_ENV,
        R_ENV: process.env.R_ENV,
      }));`,
      "utf8"
    );
    const cliProbe = spawnSync(
      process.execPath,
      [
        `--env-file-if-exists=${path.join(fakeRoot, ".env")}`,
        `--env-file-if-exists=${path.join(fakeWeb, ".env")}`,
        `--env-file-if-exists=${path.join(fakeRoot, ".env.local")}`,
        `--env-file-if-exists=${path.join(fakeWeb, ".env.local")}`,
        cliProbeScript,
      ],
      { env: { ...process.env, PRE: "process_env" }, encoding: "utf8" }
    );
    assert.equal(cliProbe.status, 0);
    assert.deepEqual(JSON.parse(cliProbe.stdout.trim()), JSON.parse(nextProbe.stdout.trim()));

    // Env validation: valid, missing, placeholder, SUPABASE_URL-only, and conflicting URL
    assert.deepEqual(getMissingServerAuthEnvVars(VALID_TEST_ENV), []);
    assert.deepEqual(
      getMissingServerAuthEnvVars({
        ...VALID_TEST_ENV,
        SUPABASE_URL: VALID_TEST_ENV.NEXT_PUBLIC_SUPABASE_URL,
      }),
      []
    );
    assert.deepEqual(
      getMissingServerAuthEnvVars({
        ...VALID_TEST_ENV,
        NEXT_PUBLIC_SUPABASE_URL: "",
        SUPABASE_URL: "https://other.supabase.co",
      }),
      ["NEXT_PUBLIC_SUPABASE_URL"]
    );
    assert.deepEqual(
      getMissingServerAuthEnvVars({
        ...VALID_TEST_ENV,
        SUPABASE_URL: "https://otherproject.supabase.co",
      }),
      ["SUPABASE_URL_CONFLICT"]
    );
    const missing = getMissingServerAuthEnvVars({
      NEXT_PUBLIC_SUPABASE_URL: "https://placeholder.supabase.co",
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "placeholder-anon-key",
    });
    assert.deepEqual(missing, [
      "NEXT_PUBLIC_SUPABASE_URL",
      "NEXT_PUBLIC_SUPABASE_ANON_KEY",
      "DATABASE_URL",
      "SESSION_INACTIVITY_SECRET",
    ]);

    // Sanity check loadMonorepoEnvFiles no-op if loadFn is null
    assert.deepEqual(loadMonorepoEnvFiles(fakeWeb, null), []);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("executeLogin handles auth, transient provider errors, P2022, redaction, roles, and redirects", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "oms-login-unit-"));
  try {
    const authEnvModPath = transpileWebModuleToTemp(
      tempDir,
      "apps/web/src/lib/env/auth-env.ts",
      "auth-env.mjs"
    );
    const loginModPath = transpileWebModuleToTemp(
      tempDir,
      "apps/web/src/lib/auth/login-handler.ts",
      "login-handler.mjs",
      {
        '"../env/auth-env"': `"${pathToFileURL(authEnvModPath).href}"`,
        '"@oms/shared"': `"${pathToFileURL(path.join(REPO_ROOT, "packages/shared/dist/index.js")).href}"`,
      }
    );
    const redirectModPath = transpileWebModuleToTemp(
      tempDir,
      "apps/web/src/lib/auth/redirect.ts",
      "redirect.mjs",
      {
        '"@oms/shared"': `"${pathToFileURL(path.join(REPO_ROOT, "packages/shared/dist/index.js")).href}"`,
      }
    );

    const { executeLogin, extractSafeErrorDiagnostic, sanitizeLoginDiagnosticMessage } =
      await import(pathToFileURL(loginModPath).href);
    const { resolvePostLoginRedirect } = await import(pathToFileURL(redirectModPath).href);

    // 1. Missing/placeholder Supabase env fails closed cleanly without calling Supabase or DB
    {
      let authCalled = false;
      const { deps, logs } = makeBaseDeps({
        env: {
          NEXT_PUBLIC_SUPABASE_URL: "https://placeholder.supabase.co",
          NEXT_PUBLIC_SUPABASE_ANON_KEY: "placeholder-anon-key",
        },
        signInWithPassword: async () => {
          authCalled = true;
          return { user: null, error: null };
        },
      });
      const res = await executeLogin({ email: "admin@sellooms.in", password: "ValidPassword123!" }, deps);
      assert.equal(res.success, false);
      assert.match(res.error, /configuration is incomplete.*Ref:/i);
      assert.equal(authCalled, false);
      assert.match(logs.errors[0], /LOGIN_CONFIG_MISSING/);
    }

    // 2. Supabase rejects invalid credentials -> safe message & failed attempt recorded
    {
      const { deps, counters } = makeBaseDeps({
        signInWithPassword: async () => ({
          user: null,
          error: { message: "Invalid login credentials", status: 400, code: "invalid_credentials" },
        }),
      });
      const res = await executeLogin({ email: "admin@sellooms.in", password: "WrongPassword1!" }, deps);
      assert.equal(res.success, false);
      assert.equal(res.error, "Invalid email address or password.");
      assert.equal(counters.recordFailed, 1);
    }

    // 3. Supabase transient errors (AuthRetryableFetchError, 5xx, network message) do NOT record failed attempt
    for (const transientErr of [
      { name: "AuthRetryableFetchError", status: 0, message: "fetch failed" },
      { name: "AuthApiError", status: 503, message: "Service Unavailable" },
      { name: "FetchError", code: "ECONNREFUSED", message: "connect ECONNREFUSED" },
    ]) {
      const { deps, logs, counters } = makeBaseDeps({
        signInWithPassword: async () => ({ user: null, error: transientErr }),
      });
      const res = await executeLogin({ email: "admin@sellooms.in", password: "CorrectPassword123!" }, deps);
      assert.equal(res.success, false);
      assert.notEqual(res.error, "Invalid email address or password.");
      assert.match(res.error, /temporarily unavailable.*Ref:/i);
      assert.equal(counters.recordFailed, 0);
      assert.match(logs.errors[0], /LOGIN_AUTH_PROVIDER_ERROR/);
    }

    // 4. Supabase succeeds, Prisma throws P2022 -> safe system error, NOT invalid credentials, structured logs only
    {
      const secretMarker = "db-secret-token-value-99";
      const { deps, logs, counters } = makeBaseDeps({
        findUserByAuthId: async () => {
          const err = new Error(
            `The column User.passwordChangedAt does not exist in postgresql://postgres:${secretMarker}@db.host:5432/postgres`
          );
          err.code = "P2022";
          throw err;
        },
      });
      const res = await executeLogin({ email: "admin@sellooms.in", password: "CorrectPassword123!" }, deps);
      assert.equal(res.success, false);
      assert.notEqual(res.error, "Invalid email address or password.");
      assert.match(res.error, /temporary system configuration issue.*Ref:/i);
      assert.equal(res.error.includes("P2022"), false);
      assert.equal(res.error.includes("passwordChangedAt"), false);
      assert.equal(res.error.includes(secretMarker), false);
      assert.equal(counters.signOutLocal, 1);
      assert.equal(counters.provision, 0);
      assert.equal(logs.errors[0].includes(secretMarker), false);
      assert.equal(logs.errors[0].includes("CorrectPassword123!"), false);
      assert.match(logs.errors[0], /"errorCode":"P2022"/);
    }

    // 5. Error diagnostic redaction strips Bearer, password, tokens, API keys, JSON/KV, URL userinfo, DSNs
    {
      const sampleSecrets = [
        "bearer-tok-xyz987",
        "pass-tok-123!@#",
        "ref-tok-abc456",
        "acc-tok-def789",
        "api-key-val-001",
        "svc-sec-val-002",
        "url-pass-003",
        "dsn-pass-004",
      ];
      const raw = [
        `Authorization: Bearer ${sampleSecrets[0]}`,
        `password=${sampleSecrets[1]}`,
        `{"refresh_token":"${sampleSecrets[2]}","access_token":"${sampleSecrets[3]}"}`,
        `api_key="${sampleSecrets[4]}"`,
        `secret: '${sampleSecrets[5]}'`,
        `https://admin:${sampleSecrets[6]}@auth.internal.local/token`,
        `postgresql://postgres:${sampleSecrets[7]}@db.internal:5432/postgres`,
      ].join(" ");
      const sanitized = sanitizeLoginDiagnosticMessage(raw);
      const diag = extractSafeErrorDiagnostic(new Error(raw));
      for (const secret of sampleSecrets) {
        assert.equal(sanitized.includes(secret), false);
        assert.equal(diag.message.includes(secret), false);
      }
    }

    // 6. Existing PLATFORM_ADMIN resolves by authUserId -> /admin, never calls provisionBusinessOwner
    {
      const { deps, counters } = makeBaseDeps({
        findUserByAuthId: async (authUserId) => ({
          id: "usr_admin_1",
          authUserId,
          email: "admin@sellooms.in",
          fullName: "Platform Admin",
          role: "PLATFORM_ADMIN",
          status: "ACTIVE",
          workspace: null,
        }),
      });
      const res = await executeLogin({ email: "admin@sellooms.in", password: "CorrectPassword123!" }, deps);
      assert.equal(res.success, true);
      assert.equal(res.redirectUrl, "/admin");
      assert.equal(counters.provision, 0);
      assert.equal(counters.resetRateLimit, 1);
      assert.equal(counters.setCookie, 1);
      assert.equal(counters.audit, 1);
    }

    // 7. PLATFORM_ADMIN with non-null workspace violates invariants -> signs out, deletes cookie, rejects
    {
      const { deps, counters, logs } = makeBaseDeps({
        findUserByAuthId: async (authUserId) => ({
          id: "usr_admin_bad",
          authUserId,
          email: "admin@sellooms.in",
          fullName: "Platform Admin",
          role: "PLATFORM_ADMIN",
          status: "ACTIVE",
          workspace: { id: "ws_illegal" },
        }),
      });
      const res = await executeLogin({ email: "admin@sellooms.in", password: "CorrectPassword123!" }, deps);
      assert.equal(res.success, false);
      assert.match(res.error, /configuration error.*Ref:/i);
      assert.equal(counters.signOutLocal, 1);
      assert.equal(counters.deleteCookie, 1);
      assert.match(logs.errors[0], /LOGIN_PLATFORM_ADMIN_WORKSPACE_VIOLATION/);
    }

    // 8. Mismatched authUserId / missing DB user without businessName fail closed
    {
      const { deps, counters } = makeBaseDeps({
        findUserByAuthId: async () => null,
        findUserByEmail: async () => ({
          id: "usr_admin_1",
          authUserId: "other_auth_id",
          email: "admin@sellooms.in",
          fullName: "Platform Admin",
          role: "PLATFORM_ADMIN",
          status: "ACTIVE",
          workspace: null,
        }),
      });
      const res = await executeLogin({ email: "admin@sellooms.in", password: "CorrectPassword123!" }, deps);
      assert.equal(res.success, false);
      assert.match(res.error, /account mapping could not be verified/i);
      assert.equal(counters.provision, 0);
      assert.equal(counters.signOutLocal, 1);
    }

    // 9. BUSINESS_OWNER with missing workspace recovers cleanly -> /
    {
      let calls = 0;
      const { deps, counters } = makeBaseDeps({
        signInWithPassword: async () => ({
          user: {
            id: "auth_bo_2",
            email: "owner@sellooms.in",
            user_metadata: { fullName: "Owner Two", businessName: "Owner Two Retail" },
            app_metadata: {},
          },
          error: null,
        }),
        findUserByAuthId: async (authUserId) => {
          calls += 1;
          return {
            id: "usr_bo_2",
            authUserId,
            email: "owner@sellooms.in",
            fullName: "Owner Two",
            role: "BUSINESS_OWNER",
            status: "ACTIVE",
            workspace: calls === 1 ? null : { id: "ws_recovered" },
          };
        },
      });
      const res = await executeLogin({ email: "owner@sellooms.in", password: "CorrectPassword123!" }, deps);
      assert.equal(res.success, true);
      assert.equal(res.redirectUrl, "/");
      assert.equal(counters.provision, 1);
    }

    // 10. Suspended account signs out, deletes cookie, preserves rate limit counter
    {
      const { deps, counters } = makeBaseDeps({
        findUserByAuthId: async (authUserId) => ({
          id: "usr_susp",
          authUserId,
          email: "susp@sellooms.in",
          fullName: "Suspended",
          role: "PLATFORM_ADMIN",
          status: "SUSPENDED",
          workspace: null,
        }),
      });
      const res = await executeLogin({ email: "susp@sellooms.in", password: "CorrectPassword123!" }, deps);
      assert.equal(res.success, false);
      assert.match(res.error, /suspended/i);
      assert.equal(counters.signOutLocal, 1);
      assert.equal(counters.deleteCookie, 1);
      assert.equal(counters.resetRateLimit, 0);
    }

    // 11. Platform Admin & Business Owner post-login redirect safety
    assert.equal(resolvePostLoginRedirect("/admin", "/"), "/admin");
    assert.equal(resolvePostLoginRedirect("/admin", "/orders"), "/admin");
    assert.equal(resolvePostLoginRedirect("/admin", "/admin/businesses"), "/admin/businesses");
    assert.equal(resolvePostLoginRedirect("/admin", "/settings/account?mfaRequired=1"), "/settings/account?mfaRequired=1");
    assert.equal(resolvePostLoginRedirect("/admin", "https://evil.example/admin"), "/admin");
    assert.equal(resolvePostLoginRedirect("/admin", "//evil.example"), "/admin");
    assert.equal(resolvePostLoginRedirect("/", "/orders?status=PENDING"), "/orders?status=PENDING");
    assert.equal(resolvePostLoginRedirect("/", "/admin"), "/");
    assert.equal(resolvePostLoginRedirect("/", "/admin/users"), "/");
    assert.equal(resolvePostLoginRedirect("/", "/login"), "/");
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("MFA onboarding, challenge verification, cancellation, and AAL2 removal flow", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "oms-mfa-unit-"));
  try {
    const mfaModPath = transpileWebModuleToTemp(
      tempDir,
      "apps/web/src/lib/auth/mfa-handler.ts",
      "mfa-handler.mjs"
    );
    const {
      executeGetMfaOverview,
      executeEnrollTotp,
      executeVerifyTotp,
      executeUnenrollTotp,
      toSafeQrImageDataUri,
    } = await import(pathToFileURL(mfaModPath).href);

    let currentLevel = "aal1";
    let factors = [];
    const auditLogs = [];
    let revalidated = 0;
    let stampRefreshed = 0;
    const dummySecret = "JBSWY3DPEHPK3PXP";
    const dummyQr = "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>";

    const makeDeps = (overrides = {}) => ({
      getActor: async () => ({
        userId: "usr_admin_1",
        supabaseUserId: "auth_admin_1",
        role: "PLATFORM_ADMIN",
      }),
      getAssuranceLevel: async () => ({
        currentLevel,
        nextLevel: factors.some((f) => f.status === "verified") ? "aal2" : "aal1",
        error: null,
      }),
      listFactors: async () => ({ all: factors, error: null }),
      enrollTotp: async (friendlyName) => {
        const factor = {
          id: "fac_unverified_1",
          factor_type: "totp",
          status: "unverified",
          friendly_name: friendlyName,
          created_at: "2026-12-15T00:00:00Z",
        };
        factors.push(factor);
        return {
          id: factor.id,
          qrCode: dummyQr,
          secret: dummySecret,
          uri: `otpauth://totp/SelloOMS?secret=${dummySecret}`,
          error: null,
        };
      },
      challengeAndVerifyTotp: async (factorId, code) => {
        if (code !== "123456") {
          return { error: { message: "Invalid TOTP code" } };
        }
        factors = factors.map((f) => (f.id === factorId ? { ...f, status: "verified" } : f));
        currentLevel = "aal2";
        return { error: null };
      },
      refreshSession: async () => ({ error: null }),
      unenrollFactor: async (factorId) => {
        factors = factors.filter((f) => f.id !== factorId);
        return { error: null };
      },
      refreshInactivityStamp: async () => {
        stampRefreshed += 1;
      },
      revalidateSecurityPaths: () => {
        revalidated += 1;
      },
      logAuditEvent: async (entry) => {
        auditLogs.push(entry);
      },
      ...overrides,
    });

    // 1. Safe QR URI normalization rejects non-SVG payloads
    assert.match(toSafeQrImageDataUri(dummyQr), /^data:image\/svg\+xml;utf-8,/);
    assert.equal(toSafeQrImageDataUri("<script>alert(1)</script>"), null);

    // 2. Enroll starts as unverified and never logs QR/secret/URI
    const enrollRes = await executeEnrollTotp("Admin Phone", makeDeps());
    assert.equal(enrollRes.ok, true);
    assert.equal(enrollRes.verified, false);
    assert.equal(enrollRes.factorId, "fac_unverified_1");
    assert.equal(JSON.stringify(auditLogs[0]).includes(dummySecret), false);
    assert.equal(JSON.stringify(auditLogs[0]).includes("<svg"), false);

    // 3. Cancel removes unverified factor cleanly
    const cancelRes = await executeUnenrollTotp({ factorId: "fac_unverified_1" }, makeDeps());
    assert.equal(cancelRes.ok, true);
    assert.equal(factors.length, 0);

    // 4. Re-enroll, reject bad TOTP code, verify with valid code -> AAL2 + /admin redirect
    const enroll2 = await executeEnrollTotp("Primary Key", makeDeps());
    assert.equal(enroll2.ok, true);

    const badVerify = await executeVerifyTotp({ factorId: enroll2.factorId, code: "000000" }, makeDeps());
    assert.equal(badVerify.ok, false);
    assert.equal(currentLevel, "aal1");

    // Pre-existing verified factor cannot be unenrolled while at AAL1
    factors = factors.map((f) => ({ ...f, status: "verified" }));
    const blockedUnenroll = await executeUnenrollTotp({ factorId: enroll2.factorId }, makeDeps());
    assert.equal(blockedUnenroll.ok, false);
    assert.match(blockedUnenroll.error, /AAL2/i);

    const okVerify = await executeVerifyTotp({ factorId: enroll2.factorId, code: "123456" }, makeDeps());
    assert.equal(okVerify.ok, true);
    assert.equal(okVerify.currentLevel, "aal2");
    assert.equal(okVerify.redirectUrl, "/admin");
    assert.equal(stampRefreshed, 1);
    assert.equal(revalidated, 2);
    assert.equal(JSON.stringify(auditLogs).includes("123456"), false);

    const overview = await executeGetMfaOverview(makeDeps());
    assert.equal(overview.ok, true);
    assert.equal(overview.overview.currentLevel, "aal2");
    assert.equal(overview.overview.verifiedTotpFactors.length, 1);

    // 5. Verified factor CAN be removed while at AAL2
    const allowedUnenroll = await executeUnenrollTotp({ factorId: enroll2.factorId }, makeDeps());
    assert.equal(allowedUnenroll.ok, true);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("provision-platform-admin enforces shared 12-char password policy, provenance tracking & non-destructive creation", () => {
  const src = fs.readFileSync(
    path.join(REPO_ROOT, "packages/database/src/scripts/provision-platform-admin.ts"),
    "utf8"
  );
  assert.match(src, /passwordValidation/);
  assert.match(src, /PASSWORD_REQUIREMENTS/);
  assert.match(src, /PROVISIONER_PROVENANCE_TAG/);
  assert.equal(src.includes(".{8,}"), false);
  assert.equal(/\bupdateUserById\s*\(/.test(src), false, "Must never invoke updateUserById to reset passwords");
  assert.equal(/\bprisma\.user\.upsert\b/.test(src), false, "Must use fail-closed transaction create instead of blind upsert");
  assert.match(src, /passwordChangedAt:\s*passwordEstablishedAt/);
});
