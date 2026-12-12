export interface HttpSecurityHeader {
  key: string;
  value: string;
}

export interface BuildSecurityHeadersOptions {
  nodeEnv?: string;
  siteUrl?: string;
}

export const DOCUMENTED_CSP_DIRECTIVES = [
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "object-src 'none'",
] as const;

export function isNonLocalHttpsOrigin(rawUrl: string | undefined | null): boolean {
  if (!rawUrl || typeof rawUrl !== "string") {
    return false;
  }
  const trimmed = rawUrl.replace(/^['"]+|['"]+$/g, "").trim();
  if (!trimmed) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") {
      return false;
    }
    const hostname = parsed.hostname.toLowerCase();
    return (
      hostname !== "localhost" &&
      hostname !== "127.0.0.1" &&
      hostname !== "0.0.0.0" &&
      hostname !== "::1"
    );
  } catch {
    return false;
  }
}

/**
 * Builds the Pre-3.3 baseline HTTP security headers for Next.js responses.
 *
 * Full script-src / style-src CSP rollout requires:
 * 1. Per-request nonce injection in apps/web/src/proxy.ts ('strict-dynamic' + nonce)
 * 2. Runtime style-attribute audit (Tailwind CSS v4, Radix/BaseUI portals, Sonner toasts)
 * 3. Explicit connect-src origin binding to NEXT_PUBLIC_SUPABASE_URL
 * 4. Interactive browser E2E verification before enforcing blocking mode.
 */
export function buildSecurityHeaders(
  options: BuildSecurityHeadersOptions = {}
): HttpSecurityHeader[] {
  const nodeEnv = options.nodeEnv;
  const siteUrl = options.siteUrl;

  const headers: HttpSecurityHeader[] = [
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    { key: "X-Frame-Options", value: "DENY" },
    {
      key: "Permissions-Policy",
      value: "camera=(), microphone=(), geolocation=(), browsing-topics=(), payment=()",
    },
    { key: "X-DNS-Prefetch-Control", value: "off" },
    { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
    {
      key: "Content-Security-Policy",
      value: DOCUMENTED_CSP_DIRECTIVES.join("; "),
    },
  ];

  if (nodeEnv === "production" && isNonLocalHttpsOrigin(siteUrl)) {
    headers.push({
      key: "Strict-Transport-Security",
      value: "max-age=31536000; includeSubDomains",
    });
  }

  return headers;
}
