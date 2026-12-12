# SelloOMS — Password and MFA Policy

## 1. Enforced Application Controls
- **Minimum Length:** 12 characters (`PASSWORD_REGEX.MIN_LENGTH = 12` in `packages/shared/src/constants.ts`, enforced in `packages/shared/src/validation/index.ts`).
- **Complexity:** Uppercase, lowercase, numeric digit, and special character (`PASSWORD_REGEX.HAS_SPECIAL`).
- **Expiration / Rotation:** 365-day maximum age (`PASSWORD_REGEX.MAX_AGE_DAYS = 365`, `isPasswordExpired()`, `User.passwordChangedAt`). Accounts with missing/`null` `passwordChangedAt` fail closed (`isPasswordExpired(null) === true`) and are forced to rotate on `/settings/account?passwordExpired=1`.
- **Session Revocation:** Password changes/resets update `User.passwordChangedAt` and revoke other sessions (`supabase.auth.signOut({ scope: "others" })`).
- **MFA (TOTP `AAL2`):** `enrollMfaTotpAction`, `verifyMfaTotpAction`, and `getMfaAssuranceStatusAction` (`apps/web/src/actions/account.ts`). Server-side `aal2` is enforced across `requireAuth()`, `requireWorkspace()`, `requirePlatformAdmin()`, and direct `/api/*` context minting (`authenticateSessionTenantContext`, `authenticateSessionPlatformAdminContext`), while `/settings/account` opts out (`allowExpiredPassword: true, allowUnverifiedMfa: true`) so enrollment and rotation remain reachable.
- **Brute-Force Protection:** `AuthRateLimit` via `checkRateLimit` in `apps/web/src/actions/auth.ts`.
- **Password History & Minimum Age (Honest Limitation):** Not implemented in-app (`User` stores `passwordChangedAt` only; no `PasswordHistory` table exists).

## 2. Required External Supabase Auth Settings (Not Yet Verified)
- Enable TOTP MFA and configure password minimum length (12+) in the Supabase Dashboard Auth settings for production.
