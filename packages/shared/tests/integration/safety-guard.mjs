import { URL } from "node:url";

/**
 * Valid syntax format for Supabase project references.
 * Typically 20 lowercase alphanumeric characters, allowing hyphens and underscores.
 */
export const PROJECT_REF_REGEX = /^[a-z0-9_-]{10,40}$/i;

/**
 * Extracts Supabase project reference from various URL formats.
 * - HTTP URL: https://<ref>.supabase.co
 * - DB URL (pooler): postgres.<ref>:<password>@... or postgresql://postgres.<ref>:<password>@...
 * - DB URL (direct): postgresql://postgres:<password>@db.<ref>.supabase.co:5432/...
 *
 * @param {string} url - URL or connection string to parse
 * @returns {string|null} - Project reference in lowercase or null if not found
 */
export function extractProjectRef(url) {
  if (!url || typeof url !== "string") return null;
  const trimmed = url.trim();

  // 1. Match https://<ref>.supabase.co (strict hostname boundary to prevent suffix spoofing)
  const httpMatch = trimmed.match(/^https:\/\/([a-z0-9_-]+)\.supabase\.co(?:[:\/]|$)/i);
  if (httpMatch) return httpMatch[1].toLowerCase();

  // 2. Match postgres.<ref>: in pooler user (Transaction Pooler or Session Pooler)
  const poolerMatch = trimmed.match(/^postgres(?:ql)?:\/\/postgres\.([a-z0-9_-]+):/i);
  if (poolerMatch) return poolerMatch[1].toLowerCase();

  // 3. Match db.<ref>.supabase.co in direct connections
  const directMatch = trimmed.match(/^postgres(?:ql)?:\/\/[^@]+@db\.([a-z0-9_-]+)\.supabase\.co(?:[:\/]|$)/i);
  if (directMatch) return directMatch[1].toLowerCase();

  return null;
}

const DISALLOWED_DEPLOY_ENVS = new Set(["production", "prod", "staging", "stage"]);
const DEPLOY_ENV_KEYS = [
  "APP_ENV",
  "OMS_ENV",
  "ENVIRONMENT",
  "VERCEL_ENV",
  "NEXT_PUBLIC_APP_ENV",
  "NEXT_PUBLIC_VERCEL_ENV",
  "SUPABASE_ENV",
];
const ENV_OVERRIDE_KEYS = [
  "DOTENV_CONFIG_PATH",
  "OMS_ENV_FILE",
  "ENV_FILE",
  "PRISMA_ENV_FILE",
];
const PROTECTED_REF_KEYS = [
  "PRODUCTION_SUPABASE_PROJECT_REF",
  "PROD_SUPABASE_PROJECT_REF",
  "STAGING_SUPABASE_PROJECT_REF",
];
const PLACEHOLDER_SNIPPETS = [
  "placeholder-anon-key",
  "placeholder-service-role-key",
  "placeholder-project-ref",
  "placeholder.supabase.co",
  "postgres:postgres@localhost",
];

/**
 * Helper to safely mask a project reference in error messages and logs.
 * Never prints full project references.
 *
 * @param {string} ref
 * @returns {string}
 */
export function maskProjectRef(ref) {
  if (!ref || typeof ref !== "string") return "[unknown]";
  if (ref.length <= 6) return "[masked]";
  return `${ref.slice(0, 4)}...${ref.slice(-3)}`;
}

/**
 * Asserts all live integration test safety pre-flights.
 * Throws a descriptive Error (without exposing secrets or full project references) if any safety check fails.
 *
 * NOTE: The allowlist (DEV_SUPABASE_PROJECT_REF) is an explicit configuration safeguard
 * against accidental target switching. Changing DEV_SUPABASE_PROJECT_REF to point to a production
 * project would defeat this protection; it is an operational guardrail, not a substitute for
 * careful secret and environment separation.
 *
 * @param {object} [env=process.env] - Environment variables object (allows injection for testing)
 * @param {object} [options={}] - Optional additional preflight constraints (e.g., expectedProjectRef)
 * @returns {{ projectRef: string, environment: string }}
 */
export function assertLiveSafetyPreflight(env = process.env, options = {}) {
  // 1. Explicit opt-in verification
  if (env.OMS_RUN_LIVE_INTEGRATION_TESTS !== "true") {
    throw new Error(
      "[OMS LIVE TEST SAFETY REFUSAL] Live integration tests are disabled by default.\n" +
      "To execute live integration tests against the configured development Supabase project,\n" +
      "you must explicitly opt in with: OMS_RUN_LIVE_INTEGRATION_TESTS=true\n" +
      "Never run live integration tests against staging or production environments."
    );
  }

  // 2. Reject production / staging environment indicators
  const nodeEnv = String(env.NODE_ENV || "").trim().toLowerCase();
  if (nodeEnv === "production" || nodeEnv === "prod") {
    throw new Error(
      "[OMS LIVE TEST SAFETY REFUSAL] Live integration tests CANNOT run when NODE_ENV is 'production'."
    );
  }
  if (DISALLOWED_DEPLOY_ENVS.has(nodeEnv)) {
    throw new Error(
      `[OMS LIVE TEST SAFETY REFUSAL] Live integration tests CANNOT run when NODE_ENV is '${nodeEnv}'.`
    );
  }

  for (const key of DEPLOY_ENV_KEYS) {
    const val = String(env[key] || "").trim().toLowerCase();
    if (val && DISALLOWED_DEPLOY_ENVS.has(val)) {
      throw new Error(
        `[OMS LIVE TEST SAFETY REFUSAL] Live integration tests CANNOT run when ${key} is '${val}'.`
      );
    }
  }

  // 2b. Never allow fallback or redirection to an alternate .env file
  for (const overrideKey of ENV_OVERRIDE_KEYS) {
    if (env[overrideKey] && String(env[overrideKey]).trim() !== "") {
      throw new Error(
        `[OMS LIVE TEST SAFETY REFUSAL] Alternate environment file override (${overrideKey}) is prohibited for live integration tests.`
      );
    }
  }

  // 3. Required environment variables presence check (including DEV_SUPABASE_PROJECT_REF and DIRECT_URL)
  const requiredVars = [
    "NEXT_PUBLIC_SUPABASE_URL",
    "NEXT_PUBLIC_SUPABASE_ANON_KEY",
    "SUPABASE_SERVICE_ROLE_KEY",
    "DATABASE_URL",
    "DIRECT_URL",
    "DEV_SUPABASE_PROJECT_REF",
  ];
  const missing = requiredVars.filter((v) => !env[v] || String(env[v]).trim() === "");
  if (missing.length > 0) {
    throw new Error(
      `[OMS LIVE TEST SAFETY REFUSAL] Missing required live configuration variables: ${missing.join(", ")}.\n` +
      "Verify that the root .env file exists and contains all required development credentials and allowlist."
    );
  }

  // Reject unedited .env.example placeholder values
  for (const key of requiredVars) {
    const lowerVal = String(env[key]).trim().toLowerCase();
    if (PLACEHOLDER_SNIPPETS.some((snippet) => lowerVal.includes(snippet))) {
      throw new Error(
        `[OMS LIVE TEST SAFETY REFUSAL] Configuration variable ${key} contains an uninitialized example placeholder.`
      );
    }
  }

  // 4. Validate DEV_SUPABASE_PROJECT_REF format
  const devAllowlistRef = String(env.DEV_SUPABASE_PROJECT_REF).trim().toLowerCase();
  if (!PROJECT_REF_REGEX.test(devAllowlistRef)) {
    throw new Error(
      "[OMS LIVE TEST SAFETY REFUSAL] Malformed DEV_SUPABASE_PROJECT_REF allowlist. " +
      "Must be a valid alphanumeric Supabase project reference."
    );
  }

  // 4b. Verify optional expected dev ref override if provided via options or OMS_EXPECTED_SUPABASE_PROJECT_REF
  const rawExpectedRef = options?.expectedProjectRef ?? env.OMS_EXPECTED_SUPABASE_PROJECT_REF;
  if (rawExpectedRef !== undefined && String(rawExpectedRef).trim() !== "") {
    const expectedRef = String(rawExpectedRef).trim().toLowerCase();
    if (!PROJECT_REF_REGEX.test(expectedRef)) {
      throw new Error(
        "[OMS LIVE TEST SAFETY REFUSAL] Malformed OMS_EXPECTED_SUPABASE_PROJECT_REF. " +
        "Must be a valid alphanumeric Supabase project reference."
      );
    }
    if (devAllowlistRef !== expectedRef) {
      throw new Error(
        `[OMS LIVE TEST SAFETY REFUSAL] DEV_SUPABASE_PROJECT_REF allowlist (${maskProjectRef(devAllowlistRef)}) ` +
        `does not match expected development project reference (${maskProjectRef(expectedRef)}).`
      );
    }
  }

  // 5. Project reference extraction from connection endpoints
  const supabaseUrlRef = extractProjectRef(env.NEXT_PUBLIC_SUPABASE_URL);
  const databaseUrlRef = extractProjectRef(env.DATABASE_URL);
  const directUrlRef = extractProjectRef(env.DIRECT_URL);

  if (!supabaseUrlRef) {
    throw new Error(
      "[OMS LIVE TEST SAFETY REFUSAL] Unable to extract Supabase project reference from NEXT_PUBLIC_SUPABASE_URL."
    );
  }

  if (!databaseUrlRef) {
    throw new Error(
      "[OMS LIVE TEST SAFETY REFUSAL] Unable to extract Supabase project reference from DATABASE_URL."
    );
  }

  if (!directUrlRef) {
    throw new Error(
      "[OMS LIVE TEST SAFETY REFUSAL] Unable to extract Supabase project reference from DIRECT_URL."
    );
  }

  // 6. Cross-reference parity check across all three endpoints
  if (supabaseUrlRef !== databaseUrlRef) {
    throw new Error(
      `[OMS LIVE TEST SAFETY REFUSAL] Target project mismatch! NEXT_PUBLIC_SUPABASE_URL (${maskProjectRef(supabaseUrlRef)}) ` +
      `and DATABASE_URL (${maskProjectRef(databaseUrlRef)}) point to different Supabase project references.`
    );
  }

  if (directUrlRef !== supabaseUrlRef) {
    throw new Error(
      `[OMS LIVE TEST SAFETY REFUSAL] Target project mismatch! DIRECT_URL (${maskProjectRef(directUrlRef)}) ` +
      `and NEXT_PUBLIC_SUPABASE_URL (${maskProjectRef(supabaseUrlRef)}) point to different Supabase project references.`
    );
  }

  // 7. Strict allowlist match: Target project must match DEV_SUPABASE_PROJECT_REF
  if (supabaseUrlRef !== devAllowlistRef) {
    throw new Error(
      `[OMS LIVE TEST SAFETY REFUSAL] Target Supabase project reference (${maskProjectRef(supabaseUrlRef)}) ` +
      `does not match DEV_SUPABASE_PROJECT_REF allowlist (${maskProjectRef(devAllowlistRef)}). ` +
      "Execution refused to prevent unauthorized or production database modifications."
    );
  }

  // 7b. Explicitly reject if target matches any configured production/staging project reference
  for (const protectedKey of PROTECTED_REF_KEYS) {
    const rawProtected = env[protectedKey];
    if (!rawProtected || String(rawProtected).trim() === "") continue;
    const refs = String(rawProtected)
      .split(/[\s,]+/)
      .map((r) => r.trim().toLowerCase())
      .filter(Boolean);
    if (refs.includes(supabaseUrlRef) || refs.includes(devAllowlistRef)) {
      throw new Error(
        `[OMS LIVE TEST SAFETY REFUSAL] Target Supabase project reference (${maskProjectRef(supabaseUrlRef)}) ` +
        `matches a protected non-development reference in ${protectedKey}.`
      );
    }
  }

  // 8. Verification of development environment indicators
  if (env.NEXT_PUBLIC_SITE_URL) {
    let siteUrl;
    try {
      siteUrl = new URL(env.NEXT_PUBLIC_SITE_URL);
    } catch {
      throw new Error(
        "[OMS LIVE TEST SAFETY REFUSAL] NEXT_PUBLIC_SITE_URL is not a valid URL."
      );
    }
    const host = siteUrl.hostname.toLowerCase();
    const hasProdOrStagingSegment = host.includes("prod") || host.includes("staging");
    const isLocal = host === "localhost" || host === "127.0.0.1" || host === "0.0.0.0";
    const isDevSubdomain = host.includes("dev") || host.includes("test") || host.includes("preview");
    if (hasProdOrStagingSegment || (!isLocal && !isDevSubdomain)) {
      throw new Error(
        `[OMS LIVE TEST SAFETY REFUSAL] NEXT_PUBLIC_SITE_URL (${host}) is not recognized as a development/test host.`
      );
    }
  }

  return {
    projectRef: supabaseUrlRef,
    environment: "development",
  };
}

/**
 * Prints a sanitized live-test notice banner. Never prints secrets or full project references.
 *
 * @param {{ projectRef: string, environment: string }} meta
 * @param {{ executionMode?: string, testFiles?: string[] }} [options]
 */
export function printLiveTestNotice(meta, options = {}) {
  const maskedRef = maskProjectRef(meta.projectRef);

  console.log("\n================================================================================");
  console.log(" [OMS LIVE INTEGRATION TEST RUNNER]");
  console.log(` Target Environment : ${meta.environment.toUpperCase()} (verified)`);
  console.log(` Project Reference  : ${maskedRef} (matched DEV_SUPABASE_PROJECT_REF allowlist)`);
  console.log(" Opt-In Verified    : OMS_RUN_LIVE_INTEGRATION_TESTS=true");
  if (options.executionMode) {
    console.log(` Execution Mode     : ${options.executionMode}`);
  }
  if (Array.isArray(options.testFiles) && options.testFiles.length > 0) {
    console.log(` Selected Suites    : ${options.testFiles.join(", ")}`);
  }
  console.log(" Notice             : Connecting to development Supabase project.");
  console.log(" Safety Policy      : Isolated test IDs, strict manifests, zero-residual cleanup.");
  console.log("================================================================================\n");
}
