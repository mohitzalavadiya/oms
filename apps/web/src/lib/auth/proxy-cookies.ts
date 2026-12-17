import type { NextResponse } from "next/server";

/**
 * Copies all Set-Cookie updates (token refreshes, signOut deletions, etc.)
 * from a Supabase response onto a newly created redirect NextResponse via
 * NextResponse.cookies so subsequent response.cookies mutations preserve them.
 */
export function copyResponseCookies(
  source: Pick<NextResponse, "cookies">,
  target: NextResponse
): NextResponse {
  for (const cookie of source.cookies.getAll()) {
    target.cookies.set(cookie);
  }
  return target;
}
