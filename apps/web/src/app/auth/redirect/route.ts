import { NextResponse, type NextRequest } from "next/server";
import { sanitizeInternalRedirectPath } from "@oms/shared";
import { createClient } from "@/lib/supabase/server";
import {
  verifyInactivityStamp,
  createSignedInactivityStamp,
  INACTIVITY_COOKIE_NAME,
  INACTIVITY_COOKIE_OPTIONS,
} from "@/lib/auth/inactivity";
import { resolveAuthenticatedAuthPageRedirectTarget } from "@/lib/auth/proxy-handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function withNoStoreHeaders(
  response: NextResponse,
  includeNoReferrer = false
): NextResponse {
  response.headers.set("Cache-Control", "no-store");
  if (includeNoReferrer) {
    response.headers.set("Referrer-Policy", "no-referrer");
  }
  return response;
}

export async function GET(request: NextRequest) {
  const origin = request.nextUrl.origin;
  const requestedRedirectTo = request.nextUrl.searchParams.get("redirectTo");
  const isAmazonContinue = request.nextUrl.searchParams.get("amazonContinue") === "1";

  const supabase = await createClient();
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();

  if (error || !user || !user.email || user.email_confirmed_at === null) {
    const loginUrl = new URL("/login", origin);
    loginUrl.searchParams.set("authChecked", "1");
    return withNoStoreHeaders(NextResponse.redirect(loginUrl), isAmazonContinue);
  }

  const inactivityCookie = request.cookies.get(INACTIVITY_COOKIE_NAME)?.value;
  const fallbackTimestamp = user.last_sign_in_at
    ? new Date(user.last_sign_in_at).getTime()
    : undefined;

  const inactivityCheck = await verifyInactivityStamp(
    inactivityCookie,
    user.id,
    fallbackTimestamp
  );

  if (!inactivityCheck.valid || inactivityCheck.expired) {
    await supabase.auth.signOut({ scope: "local" }).catch(() => {});
    const loginUrl = new URL("/login", origin);
    loginUrl.searchParams.set("error", "session_expired");
    if (requestedRedirectTo) {
      loginUrl.searchParams.set(
        "redirectTo",
        sanitizeInternalRedirectPath(requestedRedirectTo, "/")
      );
    }
    const res = NextResponse.redirect(loginUrl);
    res.cookies.delete(INACTIVITY_COOKIE_NAME);
    return withNoStoreHeaders(res, isAmazonContinue);
  }

  const destination = await resolveAuthenticatedAuthPageRedirectTarget(
    user.id,
    requestedRedirectTo
  );

  if (!destination) {
    const loginUrl = new URL("/login", origin);
    loginUrl.searchParams.set("authChecked", "1");
    return withNoStoreHeaders(NextResponse.redirect(loginUrl), isAmazonContinue);
  }

  let targetUrl: URL;
  if (isAmazonContinue) {
    if (destination.startsWith("/settings/account")) {
      targetUrl = new URL(destination, origin);
      targetUrl.searchParams.set("next", "/api/integrations/amazon/login-uri/continue");
    } else {
      targetUrl = new URL("/api/integrations/amazon/login-uri/continue", origin);
    }
  } else {
    targetUrl = new URL(sanitizeInternalRedirectPath(destination, "/"), origin);
  }

  const response = NextResponse.redirect(targetUrl);
  if (inactivityCheck.needsRefresh) {
    try {
      const freshStamp = await createSignedInactivityStamp(user.id);
      response.cookies.set(INACTIVITY_COOKIE_NAME, freshStamp, INACTIVITY_COOKIE_OPTIONS);
    } catch {
      // Ignored if inactivity secret is unavailable
    }
  }

  return withNoStoreHeaders(response, isAmazonContinue);
}
