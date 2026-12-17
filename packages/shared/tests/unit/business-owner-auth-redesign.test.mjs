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
    assert.match(proxySrc, /if \(user && isAuthPage && isNavigationGet\)/);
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
});
