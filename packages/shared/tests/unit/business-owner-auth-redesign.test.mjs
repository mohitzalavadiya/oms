import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const repoRoot = resolve(import.meta.dirname, "../../../..");

test("Business Owner Authentication Redesign — Flow, Security & UI Contract", async (t) => {
  const authActionsSrc = readFileSync(resolve(repoRoot, "apps/web/src/actions/auth.ts"), "utf8");
  const sessionSrc = readFileSync(resolve(repoRoot, "apps/web/src/lib/auth/session.ts"), "utf8");
  const authLayoutSrc = readFileSync(resolve(repoRoot, "apps/web/src/components/layout/AuthLayout.tsx"), "utf8");
  const otpInputSrc = readFileSync(resolve(repoRoot, "apps/web/src/components/auth/OtpCodeInput.tsx"), "utf8");
  const registerSrc = readFileSync(resolve(repoRoot, "apps/web/src/app/register/page.tsx"), "utf8");
  const verifyEmailSrc = readFileSync(resolve(repoRoot, "apps/web/src/app/verify-email/page.tsx"), "utf8");
  const mfaEnrollSrc = readFileSync(resolve(repoRoot, "apps/web/src/app/mfa/enroll/MfaEnrollClient.tsx"), "utf8");
  const mfaChallengeSrc = readFileSync(resolve(repoRoot, "apps/web/src/app/mfa/challenge/MfaChallengeClient.tsx"), "utf8");
  const loginSrc = readFileSync(resolve(repoRoot, "apps/web/src/app/login/page.tsx"), "utf8");
  const forgotSrc = readFileSync(resolve(repoRoot, "apps/web/src/app/forgot-password/page.tsx"), "utf8");
  const accountClientSrc = readFileSync(
    resolve(repoRoot, "apps/web/src/app/settings/account/AccountSettingsClient.tsx"),
    "utf8"
  );

  await t.test("1. Signup -> Email OTP Verification -> Mandatory TOTP Enrollment", () => {
    assert.match(authActionsSrc, /redirectUrl:\s*`\/verify-email\?email=\$\{encodeURIComponent\(validated\.email\)\}`/);
    assert.match(authActionsSrc, /redirectUrl:\s*"\/mfa\/enroll"/);
    assert.match(authActionsSrc, /export async function verifyEmailOtpAction/);
    assert.match(authActionsSrc, /export async function resendSignupOtpAction/);
    assert.match(registerSrc, /Step 1 of 3 — Business Owner Signup/);
    assert.doesNotMatch(registerSrc, /PLATFORM_ADMIN/);
    assert.match(verifyEmailSrc, /maskEmail/);
    assert.match(verifyEmailSrc, /OtpCodeInput/);
    assert.match(verifyEmailSrc, /Resend in/);
  });

  await t.test("2. Mandatory first-time TOTP enrollment & dedicated 2FA challenge", () => {
    assert.match(mfaEnrollSrc, /enrollMfaTotpAction/);
    assert.match(mfaEnrollSrc, /verifyMfaTotpAction/);
    assert.match(mfaEnrollSrc, /Manual Setup Key/);
    assert.match(mfaChallengeSrc, /getMfaOverviewAction/);
    assert.match(mfaChallengeSrc, /verifyMfaTotpAction/);
    assert.match(mfaChallengeSrc, /\/mfa\/enroll/);
    assert.match(loginSrc, /\/mfa\/challenge/);
  });

  await t.test("3. Password recovery enforces OTP + MFA protection & redirects to /login", () => {
    assert.match(authActionsSrc, /export async function verifyRecoveryOtpAction/);
    assert.match(authActionsSrc, /verifiedTotpFactors\.length > 0 && aalData\?\.currentLevel !== "aal2"/);
    assert.match(authActionsSrc, /redirectUrl:\s*"\/login\?reset=success"/);
    assert.match(forgotSrc, /verifyRecoveryOtpAction/);
    assert.match(forgotSrc, /verifyMfaTotpAction/);
    assert.match(forgotSrc, /resetPasswordAction/);
  });

  await t.test("4. Account Settings hides interactive 2FA for Business Owners & preserves Platform Admin isolation", () => {
    assert.match(accountClientSrc, /\{\/\* Section 3: Two-Factor Authentication \(TOTP MFA\) — Platform Admin only \*\/\}/);
    assert.match(sessionSrc, /case "MFA_REQUIRED":\s*redirect\("\/mfa\/challenge"\)/);
    assert.match(sessionSrc, /case "MFA_REQUIRED":\s*redirect\("\/settings\/account\?mfaRequired=1"\)/);
  });

  await t.test("5. Design system & accessible OTP input contract", () => {
    assert.match(authLayoutSrc, /#4F46E5/);
    assert.match(authLayoutSrc, /#0F172A/);
    assert.match(authLayoutSrc, /variant = "split"/);
    assert.match(otpInputSrc, /onPaste=\{handlePaste\}/);
    assert.match(otpInputSrc, /inputMode="numeric"/);
    assert.match(otpInputSrc, /autoComplete=\{index === 0 \? "one-time-code" : "off"\}/);
  });

  await t.test("6. Security hardening: unconfirmed email rejection, duplicate-email identities=[], and stale TOTP cleanup", () => {
    const tenantCtxSrc = readFileSync(
      resolve(repoRoot, "packages/database/src/transactions/tenant-context.ts"),
      "utf8"
    );
    const mfaHandlerSrc = readFileSync(
      resolve(repoRoot, "apps/web/src/lib/auth/mfa-handler.ts"),
      "utf8"
    );
    const resetPwdSrc = readFileSync(
      resolve(repoRoot, "apps/web/src/app/reset-password/page.tsx"),
      "utf8"
    );

    assert.match(tenantCtxSrc, /authUser\.email_confirmed_at === null/);
    assert.match(sessionSrc, /authUser\.email_confirmed_at === null/);
    assert.match(authActionsSrc, /!authUser\.email_confirmed_at \|\| !authData\.session/);
    assert.match(authActionsSrc, /Array\.isArray\(authUser\.identities\) && authUser\.identities\.length === 0/);
    assert.match(mfaHandlerSrc, /for \(const stale of unverified\)/);
    assert.match(resetPwdSrc, /sanitizeInternalRedirectPath\(result\.redirectUrl, "\/login\?reset=success"\)/);
  });

  await t.test("7. Password recovery establishes inactivity stamp & verifyMfaTotpAction never throws NEXT_REDIRECT", () => {
    const accountActionsSrc = readFileSync(
      resolve(repoRoot, "apps/web/src/actions/account.ts"),
      "utf8"
    );
    const recoverySection = authActionsSrc.slice(authActionsSrc.indexOf("verifyRecoveryOtpAction"));
    assert.match(recoverySection, /createSignedInactivityStamp\(data\.user\.id\)/);
    assert.match(accountActionsSrc, /sessionOverride \?\? \(await getCurrentSession\(\)\)/);
    assert.match(accountActionsSrc, /export async function verifyMfaTotpAction[\s\S]*try \{/);
    const proxySrc = readFileSync(resolve(repoRoot, "apps/web/src/proxy.ts"), "utf8");
    assert.match(proxySrc, /!request\.headers\.has\("next-action"\)/);
    assert.match(proxySrc, /if \(user && isAuthPage && isNavigationGet/);
  });

  await t.test("8. resetPasswordAction logs safe updateError metadata and maps known Supabase codes without exposing secrets", () => {
    const resetSection = authActionsSrc.slice(
      authActionsSrc.indexOf("export async function resetPasswordAction"),
      authActionsSrc.indexOf("export async function verifyEmailOtpAction")
    );
    assert.match(resetSection, /console\.error\("\[Reset Password Update Error\]", safeError\)/);
    assert.match(resetSection, /code:\s*typeof record\.code === "string"/);
    assert.match(resetSection, /status:\s*typeof record\.status === "number"/);
    assert.match(resetSection, /message:\s*typeof record\.message === "string"/);
    assert.match(resetSection, /case "same_password":/);
    assert.match(resetSection, /case "weak_password":/);
    assert.match(resetSection, /case "reauthentication_needed":/);
    assert.match(resetSection, /case "session_not_found":/);
    assert.match(resetSection, /case "session_expired":/);
    assert.match(resetSection, /Failed to update password\. Please verify your recovery session and try again\./);
    assert.doesNotMatch(resetSection, /console\.(log|error|warn)\([^)]*(validated\.password|input\.password|cookies|token)/);
  });

  await t.test("9. Business Owners cannot manage or remove TOTP in Account Settings; Platform Admin retains MFA management", async () => {
    const mfaHandlerSrc = readFileSync(
      resolve(repoRoot, "apps/web/src/lib/auth/mfa-handler.ts"),
      "utf8"
    );
    assert.match(accountClientSrc, /\{isAdmin && \(\s*<Card>/);
    assert.doesNotMatch(accountClientSrc, /Add Backup Authenticator/);

    const { executeGetMfaOverview, executeEnrollTotp, executeVerifyTotp, executeUnenrollTotp } = await import(
      "../../../../apps/web/src/lib/auth/mfa-handler.ts"
    );

    const makeDeps = (overrides = {}) => {
      const enrolledCalls = [];
      const unenrolledCalls = [];
      return {
        enrolledCalls,
        unenrolledCalls,
        deps: {
          getActor: async () => ({
            userId: "usr_1",
            supabaseUserId: "auth_1",
            workspaceId: "ws_1",
            role: overrides.role ?? "BUSINESS_OWNER",
          }),
          getAssuranceLevel: async () => ({
            currentLevel: overrides.currentLevel ?? "aal1",
            nextLevel: overrides.nextLevel ?? "aal1",
            error: null,
          }),
          listFactors: async () => ({
            all: overrides.factors ?? [],
            error: overrides.listError ?? null,
          }),
          enrollTotp: async (friendlyName) => {
            enrolledCalls.push(friendlyName);
            return {
              id: "fac_new",
              qrCode: "<svg></svg>",
              secret: "SECRET",
              uri: "otpauth://totp/SelloOMS",
              error: null,
            };
          },
          challengeAndVerifyTotp: async () => ({ error: null }),
          unenrollFactor: async (factorId) => {
            unenrolledCalls.push(factorId);
            return { error: null };
          },
          refreshInactivityStamp: async () => {},
          canEnrollInitialBusinessOwnerMfa: async () =>
            overrides.onboardingEligible ?? false,
          revalidateSecurityPaths: () => {},
          logAuditEvent: async () => {},
        },
      };
    };

    // A. First-time Business Owner signup onboarding succeeds and cleans stale unverified factor
    const firstTime = makeDeps({
      role: "BUSINESS_OWNER",
      currentLevel: "aal1",
      factors: [{ id: "fac_stale", factor_type: "totp", status: "unverified" }],
      onboardingEligible: true,
    });
    const firstTimeRes = await executeEnrollTotp("SelloOMS Authenticator", firstTime.deps);
    assert.equal(firstTimeRes.ok, true);
    assert.deepEqual(firstTime.unenrolledCalls, ["fac_stale"]);
    assert.equal(firstTime.enrolledCalls.length, 1);

    // B. Existing Business Owner at AAL2 cannot invoke enrollment directly
    const atAal2 = makeDeps({ role: "BUSINESS_OWNER", currentLevel: "aal2", factors: [], onboardingEligible: true });
    const atAal2Res = await executeEnrollTotp("Extra", atAal2.deps);
    assert.equal(atAal2Res.ok, false);
    assert.equal(atAal2.enrolledCalls.length, 0);

    // C. Existing Business Owner with verified factor cannot enroll additional factor
    const hasVerified = makeDeps({
      role: "BUSINESS_OWNER",
      currentLevel: "aal1",
      factors: [{ id: "fac_1", factor_type: "totp", status: "verified" }],
      onboardingEligible: true,
    });
    const hasVerifiedRes = await executeEnrollTotp("Extra", hasVerified.deps);
    assert.equal(hasVerifiedRes.ok, false);
    assert.equal(hasVerified.enrolledCalls.length, 0);

    // D. Established Business Owner with established workspace, no verified factor, no MFA_TOTP_VERIFIED audit, and AAL1 session is rejected
    const establishedOwner = makeDeps({
      role: "BUSINESS_OWNER",
      currentLevel: "aal1",
      factors: [],
      onboardingEligible: false,
    });
    const establishedRes = await executeEnrollTotp("Extra", establishedOwner.deps);
    assert.equal(establishedRes.ok, false);
    assert.match(establishedRes.error ?? "", /first-time account onboarding/i);
    assert.equal(establishedOwner.enrolledCalls.length, 0);

    // D2. Signed onboarding cookie verification rejects wrong userId, tampered values, and expired cookies
    const prevSecret = process.env.SESSION_INACTIVITY_SECRET;
    process.env.SESSION_INACTIVITY_SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef";
    try {
      const {
        createSignedMfaOnboardingCookie,
        verifyMfaOnboardingCookie,
        computeHmacSha256,
        MFA_ONBOARDING_TTL_MS,
      } = await import("../../../../apps/web/src/lib/auth/inactivity.ts");
      const token = await createSignedMfaOnboardingCookie("auth_first_time");
      assert.equal(await verifyMfaOnboardingCookie(token, "auth_first_time"), true);
      assert.equal(await verifyMfaOnboardingCookie(token, "auth_other_user"), false);
      assert.equal(await verifyMfaOnboardingCookie(`${token}tamper`, "auth_first_time"), false);

      const expiredTs = (Date.now() - MFA_ONBOARDING_TTL_MS - 5000).toString();
      const expiredSig = await computeHmacSha256(
        `mfa_onboarding:${expiredTs}:auth_first_time`,
        process.env.SESSION_INACTIVITY_SECRET
      );
      assert.equal(
        await verifyMfaOnboardingCookie(`${expiredTs}.auth_first_time.${expiredSig}`, "auth_first_time"),
        false
      );
    } finally {
      if (prevSecret === undefined) delete process.env.SESSION_INACTIVITY_SECRET;
      else process.env.SESSION_INACTIVITY_SECRET = prevSecret;
    }

    // D3. Workspace eligibility checks non-onboarding AuditLog + subscription in addition to core commerce tables
    const accountActionsSrc = readFileSync(
      resolve(repoRoot, "apps/web/src/actions/account.ts"),
      "utf8"
    );
    assert.match(accountActionsSrc, /notIn:\s*\["USER_REGISTERED",\s*"WORKSPACE_CREATED",\s*"MFA_ENROLLMENT_INITIATED"\]/);
    assert.match(accountActionsSrc, /warehouse\.count/);
    assert.match(accountActionsSrc, /settlementImportBatch\.count/);
    assert.match(authActionsSrc, /cookieStore\.delete\(MFA_ONBOARDING_COOKIE_NAME\)/);

    // E. Business Owner cannot unenroll mandatory TOTP factor via direct server action
    const ownerUnenroll = makeDeps({
      role: "BUSINESS_OWNER",
      currentLevel: "aal2",
      factors: [{ id: "fac_1", factor_type: "totp", status: "verified" }],
    });
    const ownerUnenrollRes = await executeUnenrollTotp({ factorId: "fac_1" }, ownerUnenroll.deps);
    assert.equal(ownerUnenrollRes.ok, false);
    assert.equal(ownerUnenroll.unenrolledCalls.length, 0);

    // F. Platform Admin retains MFA enrollment and removal
    const adminEnroll = makeDeps({ role: "PLATFORM_ADMIN", currentLevel: "aal2", factors: [] });
    const adminEnrollRes = await executeEnrollTotp("Admin Auth", adminEnroll.deps);
    assert.equal(adminEnrollRes.ok, true);

    const adminUnenroll = makeDeps({
      role: "PLATFORM_ADMIN",
      currentLevel: "aal2",
      factors: [{ id: "fac_adm", factor_type: "totp", status: "verified" }],
    });
    const adminUnenrollRes = await executeUnenrollTotp({ factorId: "fac_adm" }, adminUnenroll.deps);
    assert.equal(adminUnenrollRes.ok, true);
    assert.deepEqual(adminUnenroll.unenrolledCalls, ["fac_adm"]);

    assert.match(mfaHandlerSrc, /canEnrollInitialBusinessOwnerMfa/);

    // G. AAL1 Business Owner can load MFA overview for /mfa/challenge and verify TOTP without loop
    const challengeOverview = makeDeps({
      role: "BUSINESS_OWNER",
      currentLevel: "aal1",
      nextLevel: "aal2",
      factors: [{ id: "fac_bo_1", factor_type: "totp", status: "verified", friendly_name: "Auth" }],
    });
    const overviewRes = await executeGetMfaOverview(challengeOverview.deps);
    assert.equal(overviewRes.ok, true);
    assert.equal(overviewRes.overview?.currentLevel, "aal1");
    assert.equal(overviewRes.overview?.verifiedTotpFactors.length, 1);

    // Invalid TOTP code is rejected; valid TOTP upgrades to aal2
    const invalidVerify = await executeVerifyTotp(
      { factorId: "fac_bo_1", code: "abc" },
      challengeOverview.deps
    );
    assert.equal(invalidVerify.ok, false);

    const aal2VerifyDeps = {
      ...challengeOverview.deps,
      getAssuranceLevel: async () => ({ currentLevel: "aal2", nextLevel: "aal2", error: null }),
    };
    const validVerify = await executeVerifyTotp(
      { factorId: "fac_bo_1", code: "123456" },
      aal2VerifyDeps
    );
    assert.equal(validVerify.ok, true);
    assert.equal(validVerify.currentLevel, "aal2");
    assert.equal(validVerify.redirectUrl, "/");

    const challengeClientSrc = readFileSync(
      resolve(repoRoot, "apps/web/src/app/mfa/challenge/MfaChallengeClient.tsx"),
      "utf8"
    );
    assert.match(challengeClientSrc, /res\.error === "Authentication required\."/);
    assert.match(challengeClientSrc, /router\.replace\("\/login\?authChecked=1"\)/);
  });
});
