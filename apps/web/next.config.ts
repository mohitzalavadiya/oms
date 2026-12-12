import type { NextConfig } from "next";
import path from "node:path";
import fs from "node:fs";
import { getAppSecurityHeaders } from "./src/lib/security/headers";

// Ensure root .env is loaded as the single source of truth across monorepo packages
if (!process.env.NEXT_PUBLIC_SUPABASE_URL && typeof process.loadEnvFile === "function") {
  const rootEnvCandidates = [
    path.resolve(process.cwd(), ".env"),
    path.resolve(process.cwd(), "../../.env"),
  ];
  for (const envPath of rootEnvCandidates) {
    if (fs.existsSync(envPath)) {
      try {
        process.loadEnvFile(envPath);
        break;
      } catch {}
    }
  }
}

const nextConfig: NextConfig = {
  /* config options here */
  agentRules: false,
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: getAppSecurityHeaders(),
      },
    ];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
