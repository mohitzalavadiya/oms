import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { sanitizeInternalRedirectPath } from "@oms/shared";
import {
  verifyInactivityStamp,
  createSignedInactivityStamp,
  INACTIVITY_COOKIE_NAME,
  INACTIVITY_COOKIE_OPTIONS,
} from "@/lib/auth/inactivity";
import { resolveAuthenticatedAuthPageRedirectTarget } from "@/lib/auth/proxy-handler";
import {
  AMAZON_BROWSER_BIND_COOKIE_NAME,
  AMAZON_PENDING_AUTH_COOKIE_NAME,
  AMAZON_PENDING_AUTH_TTL_SECONDS,
  generatePendingBrowserBinding,
  sealPendingAmazonAuthCookie,
  validateAmazonLoginUriParams,
} from "@/lib/integrations/amazon-login-uri";

function isAmazonOAuthReferrerPath(pathname: string): boolean {
  return (
    pathname === "/login" ||
    pathname.startsWith("/mfa") ||
    pathname.startsWith("/integrations") ||
    pathname.startsWith("/settings/account") ||
    pathname.startsWith("/api/integrations/amazon")
  );
}

function applyOAuthReferrerPolicy(pathname: string, response: NextResponse): NextResponse {
  if (isAmazonOAuthReferrerPath(pathname)) {
    response.headers.set("Referrer-Policy", "no-referrer");
  }
  return response;
}

interface ProxyCookieToSet {
  name: string;
  value: string;
  options?: Parameters<NextResponse["cookies"]["set"]>[2];
}

export async function proxy(request: NextRequest) {
  const pathname = request.nextUrl.pathname;

  // Cron API routes enforce their own Bearer / x-cron-secret verification;
  // /auth/callback performs Supabase PKCE exchange before a session cookie exists.
  if (pathname.startsWith("/api/") || pathname === "/auth/callback") {
    return NextResponse.next({ request });
  }

  let supabaseResponse = NextResponse.next({
    request,
  });

  const rawUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || "https://placeholder.supabase.co";
  const supabaseUrl = rawUrl.replace(/^['"]+|['"]+$/g, "").trim() || "https://placeholder.supabase.co";
  const rawAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "placeholder-anon-key";
  const supabaseAnonKey = rawAnonKey.replace(/^['"]+|['"]+$/g, "").trim() || "placeholder-anon-key";

  const supabase = createServerClient(supabaseUrl, supabaseAnonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet: ProxyCookieToSet[]) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        supabaseResponse = NextResponse.next({
          request,
        });
        cookiesToSet.forEach(({ name, value, options }) =>
          supabaseResponse.cookies.set(name, value, options)
        );
      },
    },
  });

  // Validate authenticated identity with auth server
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const isAuthPage =
    pathname === "/login" ||
    pathname === "/register" ||
    pathname === "/forgot-password";

  const isProtectedPage =
    pathname === "/" ||
    pathname === "/reset-password" ||
    pathname.startsWith("/settings") ||
    pathname.startsWith("/orders") ||
    pathname.startsWith("/products") ||
    pathname.startsWith("/inventory") ||
    pathname.startsWith("/fulfilment") ||
    pathname.startsWith("/shipping") ||
    pathname.startsWith("/returns") ||
    pathname.startsWith("/finance") ||
    pathname.startsWith("/settlements") ||
    pathname.startsWith("/reports") ||
    pathname.startsWith("/integrations") ||
    pathname.startsWith("/notifications") ||
    pathname.startsWith("/admin");

  // Check server-verified rolling 7-day inactivity timeout
  if (user) {
    const inactivityCookie = request.cookies.get(INACTIVITY_COOKIE_NAME)?.value;
    const fallbackTimestamp = user.last_sign_in_at
      ? new Date(user.last_sign_in_at).getTime()
      : undefined;

    const inactivityCheck = await verifyInactivityStamp(
      inactivityCookie,
      user.id,
      fallbackTimestamp
    );

    // If session is invalid or has exceeded the rolling 7-day inactivity window, terminate it
    if (!inactivityCheck.valid || inactivityCheck.expired) {
      await supabase.auth.signOut({ scope: "local" });
      const redirectUrl = request.nextUrl.clone();
      redirectUrl.pathname = "/login";
      redirectUrl.searchParams.set("error", "session_expired");
      if (isProtectedPage) {
        redirectUrl.searchParams.set(
          "redirectTo",
          sanitizeInternalRedirectPath(`${pathname}${request.nextUrl.search}`, "/")
        );
      }
      const response = NextResponse.redirect(redirectUrl);
      response.cookies.delete(INACTIVITY_COOKIE_NAME);
      return response;
    }

    // Refresh rolling inactivity window ONLY when session is valid and needs refresh (throttled to 15 min)
    if (inactivityCheck.valid && inactivityCheck.needsRefresh) {
      try {
        const freshStamp = await createSignedInactivityStamp(user.id);
        supabaseResponse.cookies.set(
          INACTIVITY_COOKIE_NAME,
          freshStamp,
          INACTIVITY_COOKIE_OPTIONS
        );
      } catch (stampErr) {
        console.error("[Inactivity Stamp Error]", stampErr);
      }
    }
  }

  // If user is unauthenticated and attempting to visit a protected page
  if (!user && isProtectedPage) {
    const redirectUrl = request.nextUrl.clone();
    redirectUrl.pathname = "/login";
    redirectUrl.search = "";
    redirectUrl.searchParams.set(
      "redirectTo",
      sanitizeInternalRedirectPath(`${pathname}${request.nextUrl.search}`, "/")
    );
    return NextResponse.redirect(redirectUrl);
  }

  let pendingAmazonCookieToken: string | null = null;
  let pendingBrowserBindSecret: string | null = null;
  if (pathname === "/login") {
    const amazonValidation = validateAmazonLoginUriParams(request.nextUrl.searchParams);
    if (amazonValidation.isAmazonFlow) {
      if (!amazonValidation.valid) {
        const errUrl = request.nextUrl.clone();
        errUrl.pathname = "/login";
        errUrl.search = "";
        errUrl.searchParams.set("error", amazonValidation.errorCode);
        const errRes = NextResponse.redirect(errUrl);
        errRes.cookies.delete(AMAZON_PENDING_AUTH_COOKIE_NAME);
        errRes.cookies.delete(AMAZON_BROWSER_BIND_COOKIE_NAME);
        return applyOAuthReferrerPolicy(pathname, errRes);
      }
      try {
        const binding = generatePendingBrowserBinding();
        pendingBrowserBindSecret = binding.browserBindingSecret;
        pendingAmazonCookieToken = sealPendingAmazonAuthCookie({
          ...amazonValidation.params,
          browserBindingHash: binding.browserBindingHash,
          ...(user?.id ? { initiatingActorId: user.id } : {}),
        });
      } catch {
        const errUrl = request.nextUrl.clone();
        errUrl.pathname = "/login";
        errUrl.search = "";
        errUrl.searchParams.set("error", "amazon_oauth_unavailable");
        const errRes = NextResponse.redirect(errUrl);
        errRes.cookies.delete(AMAZON_PENDING_AUTH_COOKIE_NAME);
        errRes.cookies.delete(AMAZON_BROWSER_BIND_COOKIE_NAME);
        return applyOAuthReferrerPolicy(pathname, errRes);
      }
    }
  }

  const attachPendingCookie = (res: NextResponse): NextResponse => {
    if (pendingAmazonCookieToken && pendingBrowserBindSecret) {
      const cookieOpts = {
        httpOnly: true,
        sameSite: "lax" as const,
        secure: process.env.NODE_ENV === "production",
        path: "/",
        maxAge: AMAZON_PENDING_AUTH_TTL_SECONDS,
      };
      res.cookies.set(AMAZON_PENDING_AUTH_COOKIE_NAME, pendingAmazonCookieToken, cookieOpts);
      res.cookies.set(AMAZON_BROWSER_BIND_COOKIE_NAME, pendingBrowserBindSecret, cookieOpts);
    }
    return res;
  };

  const isNavigationGet =
    (request.method === "GET" || request.method === "HEAD") &&
    !request.headers.has("next-action");

  // If user is already authenticated and visits login/registration pages (never redirect Server Action POSTs)
  if (user && isAuthPage && isNavigationGet) {
    const destination = await resolveAuthenticatedAuthPageRedirectTarget(
      user.id,
      request.nextUrl.searchParams.get("redirectTo")
    );
    if (pendingAmazonCookieToken) {
      const continueUrl = request.nextUrl.clone();
      if (destination && destination.startsWith("/settings/account")) {
        const parsedTarget = new URL(destination, request.nextUrl.origin);
        continueUrl.pathname = parsedTarget.pathname;
        continueUrl.search = parsedTarget.search;
        continueUrl.searchParams.set("next", "/api/integrations/amazon/login-uri/continue");
      } else {
        continueUrl.pathname = "/api/integrations/amazon/login-uri/continue";
        continueUrl.search = "";
      }
      return applyOAuthReferrerPolicy(
        pathname,
        attachPendingCookie(NextResponse.redirect(continueUrl))
      );
    }
    if (destination) {
      const parsedTarget = new URL(destination, request.nextUrl.origin);
      const redirectUrl = request.nextUrl.clone();
      redirectUrl.pathname = parsedTarget.pathname;
      redirectUrl.search = parsedTarget.search;
      return applyOAuthReferrerPolicy(pathname, NextResponse.redirect(redirectUrl));
    }
    return applyOAuthReferrerPolicy(
      request.nextUrl.pathname,
      attachPendingCookie(supabaseResponse)
    );
  }

  return applyOAuthReferrerPolicy(
    request.nextUrl.pathname,
    attachPendingCookie(supabaseResponse)
  );
}

export const config = {
  matcher: [
    /*
     * Match all request paths except for:
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - favicon.ico (favicon file)
     * - public assets (.svg, .png, etc.)
     */
    "/((?!_next/static|_next/image|favicon.ico|api/|auth/callback|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
