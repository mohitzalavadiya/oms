import type { NextConfig } from "next";
import { loadMonorepoEnvFiles } from "./src/lib/env/root-env";
import { getAppSecurityHeaders } from "./src/lib/security/headers";

// Ensure monorepo env precedence (process.env > apps/web/.env.local > root/.env.local > apps/web/.env > root/.env)
loadMonorepoEnvFiles(import.meta.dirname || process.cwd());

const nextConfig: NextConfig = {
  /* config options here */
  agentRules: false,
  poweredByHeader: false,
  outputFileTracingIncludes: {
    "**": ["../../certs/prod-ca-2021.crt"],
  },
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
