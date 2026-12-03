/**
 * Trusted server-side authentication session context entrypoints.
 * Exposed solely on `@oms/database/server-auth` (excluded from public `@oms/database`).
 *
 * Accepts ONLY request cookies and verifies live Supabase auth + HMAC inactivity + real `prisma` singleton.
 */
export {
  authenticateSessionTenantContext,
  authenticateSessionPlatformAdminContext,
  type RequestCookieEntry,
  type AuthenticatedSessionCookiesInput,
} from "./transactions/tenant-context";
