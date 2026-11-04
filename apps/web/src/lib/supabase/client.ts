import { createBrowserClient } from "@supabase/ssr";

/**
 * Creates a Supabase client for use in browser Client Components.
 * Uses public environment variables safely.
 */
export function createClient() {
  const rawUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || "https://placeholder.supabase.co";
  const supabaseUrl = rawUrl.replace(/^['"]+|['"]+$/g, "").trim() || "https://placeholder.supabase.co";
  const rawAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "placeholder-anon-key";
  const supabaseAnonKey = rawAnonKey.replace(/^['"]+|['"]+$/g, "").trim() || "placeholder-anon-key";

  return createBrowserClient(supabaseUrl, supabaseAnonKey);
}
