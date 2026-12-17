import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import {
  consumePendingAmazonAuthNonce,
  ContextAuthorizationError,
  DomainConflictError,
  initiateAmazonOAuth,
} from "@oms/database";
import { authenticateSessionTenantContext } from "@oms/database/server-auth";
import {
  AMAZON_BROWSER_BIND_COOKIE_NAME,
  AMAZON_PENDING_AUTH_COOKIE_NAME,
  buildAmazonCallbackRedirectUrl,
  unsealPendingAmazonAuthCookie,
  verifyPendingBrowserBinding,
} from "@/lib/integrations/amazon-login-uri";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function withSecurityHeaders(res: NextResponse): NextResponse {
  res.headers.set("Referrer-Policy", "no-referrer");
  res.headers.set("Cache-Control", "no-store");
  return res;
}

function clearPendingCookies(res: NextResponse): NextResponse {
  res.cookies.delete(AMAZON_PENDING_AUTH_COOKIE_NAME);
  res.cookies.delete(AMAZON_BROWSER_BIND_COOKIE_NAME);
  return res;
}

export async function GET(request: Request) {
  const cookieStore = await cookies();
  const allCookies = cookieStore.getAll();

  let auth: Awaited<ReturnType<typeof authenticateSessionTenantContext>>;
  try {
    auth = await authenticateSessionTenantContext({ cookies: allCookies });
  } catch (err) {
    if (err instanceof ContextAuthorizationError) {
      if (err.code === "MFA_REQUIRED") {
        // Preserve pending Amazon cookies and nonce until AAL2 verification completes.
        const mfaUrl = new URL("/mfa/challenge", request.url);
        mfaUrl.searchParams.set("next", "/api/integrations/amazon/login-uri/continue");
        return withSecurityHeaders(NextResponse.redirect(mfaUrl, 302));
      }
      if (err.code === "FORBIDDEN_ROLE") {
        const adminUrl = new URL("/admin", request.url);
        adminUrl.searchParams.set("error", "forbidden");
        return withSecurityHeaders(clearPendingCookies(NextResponse.redirect(adminUrl, 302)));
      }
      if (err.code === "ACCOUNT_SUSPENDED") {
        const loginUrl = new URL("/login", request.url);
        loginUrl.searchParams.set("error", "account_suspended");
        return withSecurityHeaders(clearPendingCookies(NextResponse.redirect(loginUrl, 302)));
      }
      if (err.code === "WORKSPACE_NOT_PROVISIONED") {
        const loginUrl = new URL("/login", request.url);
        loginUrl.searchParams.set("error", "incomplete_provisioning");
        return withSecurityHeaders(clearPendingCookies(NextResponse.redirect(loginUrl, 302)));
      }
    }
    const loginUrl = new URL("/login", request.url);
    loginUrl.searchParams.set("error", "forbidden");
    return withSecurityHeaders(clearPendingCookies(NextResponse.redirect(loginUrl, 302)));
  }

  if (!auth.tenantContext) {
    const loginUrl = new URL("/login", request.url);
    loginUrl.searchParams.set("error", "forbidden");
    return withSecurityHeaders(clearPendingCookies(NextResponse.redirect(loginUrl, 302)));
  }

  const rawPending = cookieStore.get(AMAZON_PENDING_AUTH_COOKIE_NAME)?.value ?? "";
  const pending = rawPending ? unsealPendingAmazonAuthCookie(rawPending) : null;
  const rawBrowserBind = cookieStore.get(AMAZON_BROWSER_BIND_COOKIE_NAME)?.value ?? "";

  if (!pending || !verifyPendingBrowserBinding(rawBrowserBind, pending.browserBindingHash)) {
    const errUrl = new URL("/integrations/amazon", request.url);
    errUrl.searchParams.set("oauth_error", "AMAZON_PENDING_FLOW_EXPIRED");
    return withSecurityHeaders(clearPendingCookies(NextResponse.redirect(errUrl, 302)));
  }

  if (pending.initiatingActorId && pending.initiatingActorId !== auth.tenantContext.actorId) {
    const errUrl = new URL("/integrations/amazon", request.url);
    errUrl.searchParams.set("oauth_error", "AMAZON_SESSION_MISMATCH");
    return withSecurityHeaders(clearPendingCookies(NextResponse.redirect(errUrl, 302)));
  }

  try {
    await consumePendingAmazonAuthNonce(auth.tenantContext, {
      pendingNonce: pending.jti,
      sellingPartnerId: pending.sellingPartnerId,
    });

    const oauth = await initiateAmazonOAuth(auth.tenantContext, {
      expectedSellingPartnerId: pending.sellingPartnerId,
    });

    const amazonRedirectUrl = buildAmazonCallbackRedirectUrl(pending, oauth.state);
    return withSecurityHeaders(clearPendingCookies(NextResponse.redirect(amazonRedirectUrl, 302)));
  } catch (err) {
    const errUrl = new URL("/integrations/amazon", request.url);
    const code =
      err instanceof DomainConflictError
        ? "OAUTH_PENDING_NONCE_REUSED"
        : "CALLBACK_FAILED";
    errUrl.searchParams.set("oauth_error", code);
    return withSecurityHeaders(clearPendingCookies(NextResponse.redirect(errUrl, 302)));
  }
}
