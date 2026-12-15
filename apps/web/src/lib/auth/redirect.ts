import { sanitizeInternalRedirectPath } from "@oms/shared";

/**
 * Resolves the post-login destination safely across user roles.
 * - Prevents open redirects and backslash/protocol-relative payloads via `sanitizeInternalRedirectPath`.
 * - Ensures PLATFORM_ADMIN defaults to `/admin` even when `?redirectTo=/`, and blocks
 *   tenant-only Business Owner destinations for Platform Admins.
 * - Prevents Business Owners from being redirected into `/admin` routes.
 */
export function resolvePostLoginRedirect(
  roleDefaultRedirect: string | null | undefined,
  requestedRedirectTo: string | null | undefined
): string {
  const safeDefault = sanitizeInternalRedirectPath(roleDefaultRedirect, "/");
  const safeRequested = sanitizeInternalRedirectPath(requestedRedirectTo, safeDefault);
  const requestedPathname = safeRequested.split(/[?#]/)[0] || "/";

  if (safeDefault === "/admin") {
    if (
      requestedPathname === "/admin" ||
      requestedPathname.startsWith("/admin/") ||
      requestedPathname === "/settings/account"
    ) {
      return safeRequested;
    }
    return "/admin";
  }

  if (
    requestedPathname === "/admin" ||
    requestedPathname.startsWith("/admin/") ||
    requestedPathname === "/login" ||
    requestedPathname === "/register" ||
    requestedPathname === "/forgot-password"
  ) {
    return safeDefault;
  }

  return safeRequested;
}

export interface AuthPageUserIdentity {
  role: string;
  status: string;
  workspaceId?: string | null;
}

/**
 * Resolves the safe redirect destination when an already-authenticated user
 * visits `/login`, `/register`, or `/forgot-password`.
 * Returns `null` when the user record is missing, suspended, or structurally
 * incomplete so middleware does not bounce them into `/` -> `/login`.
 */
export function resolveAuthPageDestinationForUser(
  user: AuthPageUserIdentity | null | undefined,
  requestedRedirectTo?: string | null | undefined
): string | null {
  if (!user || user.status !== "ACTIVE") {
    return null;
  }

  if (user.role === "PLATFORM_ADMIN") {
    if (user.workspaceId) {
      return null;
    }
    return resolvePostLoginRedirect("/admin", requestedRedirectTo);
  }

  if (user.role === "BUSINESS_OWNER") {
    if (!user.workspaceId) {
      return null;
    }
    return resolvePostLoginRedirect("/", requestedRedirectTo);
  }

  return null;
}
