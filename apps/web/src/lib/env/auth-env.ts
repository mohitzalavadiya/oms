function normalizeEnvUrl(raw: string | undefined): string {
  return (raw || "")
    .replace(/^['"]+|['"]+$/g, "")
    .trim()
    .replace(/\/+$/, "");
}

function isUsableSupabaseUrl(url: string): boolean {
  if (!url || url === "https://placeholder.supabase.co") {
    return false;
  }
  return url.startsWith("https://") || url.startsWith("http://");
}

/**
 * Checks that mandatory server-side authentication and database env variables are set
 * and non-placeholder. Validates `NEXT_PUBLIC_SUPABASE_URL` directly (the exact variable
 * consumed by server, browser, and proxy Supabase clients) and flags conflicting
 * `SUPABASE_URL` vs `NEXT_PUBLIC_SUPABASE_URL` configurations.
 * Returns variable/issue NAMES only (never values).
 *
 * Kept filesystem-free so Next.js/Turbopack server actions do not pull `fs`/`path` tracing.
 */
export function getMissingServerAuthEnvVars(
  env: Record<string, string | undefined> = process.env
): string[] {
  const missing: string[] = [];
  const publicSupabaseUrl = normalizeEnvUrl(env.NEXT_PUBLIC_SUPABASE_URL);
  const serverSupabaseUrl = normalizeEnvUrl(env.SUPABASE_URL);
  const anonKey = (env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "")
    .replace(/^['"]+|['"]+$/g, "")
    .trim();
  const dbUrl = (env.DATABASE_URL || "").trim();
  const inactivitySecret = (env.SESSION_INACTIVITY_SECRET || "").trim();

  if (!isUsableSupabaseUrl(publicSupabaseUrl)) {
    missing.push("NEXT_PUBLIC_SUPABASE_URL");
  } else if (serverSupabaseUrl && isUsableSupabaseUrl(serverSupabaseUrl) && serverSupabaseUrl !== publicSupabaseUrl) {
    missing.push("SUPABASE_URL_CONFLICT");
  }
  if (!anonKey || anonKey === "placeholder-anon-key") {
    missing.push("NEXT_PUBLIC_SUPABASE_ANON_KEY");
  }
  if (!dbUrl) {
    missing.push("DATABASE_URL");
  }
  if (inactivitySecret.length < 32) {
    missing.push("SESSION_INACTIVITY_SECRET");
  }

  return missing;
}
