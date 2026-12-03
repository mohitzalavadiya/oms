import { NextResponse, type NextRequest } from "next/server";
import { sanitizeInternalRedirectPath } from "@oms/shared";
import { createClient } from "@/lib/supabase/server";

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const origin = request.nextUrl.origin;
  const code = searchParams.get("code");
  const safeNext = sanitizeInternalRedirectPath(searchParams.get("next"), "/");

  if (code) {
    const supabase = await createClient();
    const { data, error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error && data.user) {
      const {
        createSignedInactivityStamp,
        INACTIVITY_COOKIE_NAME,
        INACTIVITY_COOKIE_OPTIONS,
      } = await import("@/lib/auth/inactivity");

      const redirectTarget = new URL(safeNext, origin);
      const response = NextResponse.redirect(redirectTarget);
      const stamp = await createSignedInactivityStamp(data.user.id);
      response.cookies.set(INACTIVITY_COOKIE_NAME, stamp, INACTIVITY_COOKIE_OPTIONS);
      return response;
    }
  }

  // If code exchange failed or no code present, redirect to login with error
  return NextResponse.redirect(new URL("/login?error=auth_callback_failed", origin));
}
