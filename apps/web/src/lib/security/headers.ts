/**
 * HTTP Security Headers & Staged Content-Security-Policy Documentation
 *
 * Enforces safe baseline headers across all OMS Next.js routes without breaking
 * SSR hydration or authenticated flows.
 *
 * Staged Full-CSP Plan (deferred to dedicated browser-verified rollout):
 * - Stage 1 (Current): Enforce structural framing/base/plugin restrictions cleanly:
 *     `frame-ancestors 'none'; base-uri 'self'; object-src 'none'`
 * - Stage 2 (Report-Only with Nonce): Inject per-request cryptographic nonces in
 *     `apps/web/src/proxy.ts` (`script-src 'self' 'nonce-...' 'strict-dynamic'`),
 *     allowlist `NEXT_PUBLIC_SUPABASE_URL` in `connect-src`, audit inline styles for
 *     Base UI / Radix / Sonner / Next fonts, and collect CSP telemetry.
 * - Stage 3 (Enforcing): Promote full `default-src`/`script-src`/`style-src` policy
 *     after interactive browser E2E verification across Seller and Admin surfaces.
 */
export {
  buildSecurityHeaders,
  isNonLocalHttpsOrigin,
  DOCUMENTED_CSP_DIRECTIVES,
  type HttpSecurityHeader,
  type BuildSecurityHeadersOptions,
} from "@oms/shared";

import { buildSecurityHeaders, type HttpSecurityHeader } from "@oms/shared";

export function getAppSecurityHeaders(): HttpSecurityHeader[] {
  return buildSecurityHeaders({
    nodeEnv: process.env.NODE_ENV,
    siteUrl: process.env.NEXT_PUBLIC_SITE_URL,
  });
}
