import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import {
  verifyInactivityStamp,
  createSignedInactivityStamp,
  INACTIVITY_COOKIE_NAME,
  INACTIVITY_COOKIE_OPTIONS,
} from "@/lib/auth/inactivity";

interface ProxyCookieToSet {
  name: string;
  value: string;
  options?: Parameters<NextResponse["cookies"]["set"]>[2];
}

export async function proxy(request: NextRequest) {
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

  const pathname = request.nextUrl.pathname;

  const isAuthPage =
    pathname === "/login" ||
    pathname === "/register" ||
    pathname === "/forgot-password";

  const isProtectedPage =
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

  const isDevPreview =
    process.env.NODE_ENV === "development" &&
    request.nextUrl.searchParams.get("preview") === "true";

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
        redirectUrl.searchParams.set("redirectTo", pathname);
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
  if (!user && isProtectedPage && !isDevPreview) {
    const redirectUrl = request.nextUrl.clone();
    redirectUrl.pathname = "/login";
    redirectUrl.searchParams.set("redirectTo", pathname);
    return NextResponse.redirect(redirectUrl);
  }

  // If user is already authenticated and visits login/registration pages
  if (user && isAuthPage) {
    const redirectUrl = request.nextUrl.clone();
    redirectUrl.pathname = "/";
    return NextResponse.redirect(redirectUrl);
  }

  return supabaseResponse;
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
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
