#!/usr/bin/env node
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertLiveSafetyPreflight, printLiveTestNotice } from "../tests/integration/safety-guard.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "../../..");
const defaultIntegrationDir = path.resolve(__dirname, "../tests/integration");

/**
 * OMS Live Integration Test Runner
 *
 * Default execution policy (explicitly documented):
 * - Runs integration test files SEQUENTIALLY in sorted deterministic order
 *   (one `node --test <file>` subprocess per file) to avoid simultaneous Supabase
 *   Auth user creation bursts and PgBouncer pool contention.
 * - Pass `--parallel` (or set `OMS_INTEGRATION_EXECUTION=parallel`) to explicitly run
 *   all selected suites concurrently in a single `node --test` invocation.
 * - Pass file basenames or `--file=<name>` to target specific suites (always validated
 *   strictly within `packages/shared/tests/integration/*.test.mjs`).
 * - Pass `--fail-fast` to halt remaining files immediately on the first suite failure.
 * - Never retries failed tests or adds artificial sleeps.
 * - Never falls back to alternate env files (`.env.local`, `.env.production`, etc.).
 */

/**
 * Parses integration runner CLI arguments cleanly without executing side effects.
 *
 * @param {string[]} argv
 * @param {Record<string, string | undefined>} [env={}]
 * @returns {{
 *   mode: "sequential" | "parallel",
 *   failFast: boolean,
 *   fileFilters: string[],
 *   expectedProjectRef: string | undefined
 * }}
 */
export function parseRunnerArgs(argv = [], env = {}) {
  let mode =
    String(env.OMS_INTEGRATION_EXECUTION || "").trim().toLowerCase() === "parallel"
      ? "parallel"
      : "sequential";
  let failFast = false;
  const fileFilters = [];
  let expectedProjectRef = env.OMS_EXPECTED_SUPABASE_PROJECT_REF;

  for (const arg of argv) {
    if (arg === "--sequential") {
      mode = "sequential";
    } else if (arg === "--parallel") {
      mode = "parallel";
    } else if (arg === "--fail-fast" || arg === "--bail") {
      failFast = true;
    } else if (arg.startsWith("--file=")) {
      const value = arg.slice("--file=".length).trim();
      if (!value) {
        throw new Error("[OMS LIVE INTEGRATION TEST PREFLIGHT FAILED] --file= requires a non-empty filename.");
      }
      fileFilters.push(value);
    } else if (arg.startsWith("--expected-ref=")) {
      expectedProjectRef = arg.slice("--expected-ref=".length).trim();
    } else if (arg.startsWith("--env-file") || arg === "--env") {
      throw new Error(
        "[OMS LIVE INTEGRATION TEST PREFLIGHT FAILED] Alternate --env/--env-file overrides are prohibited; only canonical root .env is permitted."
      );
    } else if (arg.startsWith("-")) {
      throw new Error(`[OMS LIVE INTEGRATION TEST PREFLIGHT FAILED] Unknown runner flag: ${arg}`);
    } else {
      fileFilters.push(arg);
    }
  }

  return { mode, failFast, fileFilters, expectedProjectRef };
}

/**
 * Resolves integration `*.test.mjs` files in deterministic lexicographical order.
 *
 * @param {string} integrationDir
 * @param {string[]} [filters=[]]
 * @returns {string[]} Absolute resolved test file paths in sorted order
 */
export function resolveIntegrationTestFiles(integrationDir = defaultIntegrationDir, filters = []) {
  const entries = fs.readdirSync(integrationDir, { withFileTypes: true });
  const allTestFiles = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".test.mjs"))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b, "en"));

  if (allTestFiles.length === 0) {
    throw new Error(`[OMS LIVE INTEGRATION TEST PREFLIGHT FAILED] No *.test.mjs suites found in ${integrationDir}.`);
  }

  if (!filters || filters.length === 0) {
    return allTestFiles.map((name) => path.join(integrationDir, name));
  }

  const selectedNames = new Set();
  for (const rawFilter of filters) {
    const normalizedFilter = path.basename(rawFilter.replace(/\\/g, "/"));
    const matches = allTestFiles.filter(
      (fileName) =>
        fileName === normalizedFilter ||
        fileName === `${normalizedFilter}.test.mjs` ||
        fileName.startsWith(normalizedFilter)
    );
    if (matches.length === 0) {
      throw new Error(
        `[OMS LIVE INTEGRATION TEST PREFLIGHT FAILED] Test filter '${rawFilter}' did not match any *.test.mjs suite in packages/shared/tests/integration.`
      );
    }
    for (const match of matches) {
      selectedNames.add(match);
    }
  }

  return allTestFiles
    .filter((name) => selectedNames.has(name))
    .map((name) => path.join(integrationDir, name));
}

/**
 * Parses KEY=VALUE lines from canonical root `.env` without exposing secrets.
 * Used solely to guarantee no alternate env fallback or shell mismatch occurred.
 *
 * @param {string} content
 * @returns {Record<string, string>}
 */
export function parseCanonicalEnvContent(content) {
  const parsed = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIndex = line.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let val = line.slice(eqIndex + 1).trim();
    if (
      (val.startsWith("\"") && val.endsWith("\"") && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1);
    }
    parsed[key] = val;
  }
  return parsed;
}

/**
 * Verifies canonical root `.env` exists and cannot be bypassed via shell overrides
 * pointing at a different Supabase project or production environment.
 *
 * @param {string} envPath
 * @param {Record<string, string | undefined>} targetEnv
 */
export function verifyCanonicalRootEnvIntegrity(envPath, targetEnv) {
  if (!fs.existsSync(envPath)) {
    throw new Error(
      "[OMS LIVE INTEGRATION TEST PREFLIGHT FAILED] Canonical root .env file not found. Refusing to fall back to another env source."
    );
  }

  const rawContent = fs.readFileSync(envPath, "utf8");
  const fileVars = parseCanonicalEnvContent(rawContent);

  const fileNodeEnv = String(fileVars.NODE_ENV || "").trim().toLowerCase();
  if (fileNodeEnv === "production" || fileNodeEnv === "prod" || fileNodeEnv === "staging" || fileNodeEnv === "stage") {
    throw new Error(
      `[OMS LIVE INTEGRATION TEST PREFLIGHT FAILED] Canonical root .env configures forbidden environment NODE_ENV='${fileNodeEnv}'.`
    );
  }

  if (
    fileVars.DEV_SUPABASE_PROJECT_REF &&
    targetEnv.DEV_SUPABASE_PROJECT_REF &&
    fileVars.DEV_SUPABASE_PROJECT_REF.trim().toLowerCase() !==
      String(targetEnv.DEV_SUPABASE_PROJECT_REF).trim().toLowerCase()
  ) {
    throw new Error(
      "[OMS LIVE INTEGRATION TEST PREFLIGHT FAILED] Shell DEV_SUPABASE_PROJECT_REF overrides canonical root .env; mismatch refused."
    );
  }
}

function runNodeTestCommand(args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, {
      cwd: rootDir,
      stdio: "inherit",
      env: process.env,
    });
    child.on("close", (code, signal) => {
      if (signal) {
        console.error(`\n[OMS LIVE INTEGRATION TEST RUNNER] Child process terminated by signal ${signal}.`);
        resolve(1);
        return;
      }
      resolve(code ?? 1);
    });
  });
}

async function main() {
  const runnerConfig = parseRunnerArgs(process.argv.slice(2), process.env);
  const canonicalEnvPath = path.join(rootDir, ".env");

  if (!fs.existsSync(canonicalEnvPath)) {
    console.error("\n" + "=".repeat(80));
    console.error(" [OMS LIVE INTEGRATION TEST PREFLIGHT FAILED]");
    console.error("=".repeat(80));
    console.error("Canonical root .env file is missing. Refusing to fall back to any other .env file.");
    console.error("=".repeat(80) + "\n");
    process.exit(1);
  }

  // Load canonical root .env strictly (never .env.production, .env.local, or fallback files)
  if (typeof process.loadEnvFile === "function") {
    try {
      process.loadEnvFile(canonicalEnvPath);
    } catch (loadErr) {
      console.error("\n" + "=".repeat(80));
      console.error(" [OMS LIVE INTEGRATION TEST PREFLIGHT FAILED]");
      console.error("=".repeat(80));
      console.error(`Unable to parse canonical root .env: ${loadErr.message}`);
      console.error("=".repeat(80) + "\n");
      process.exit(1);
    }
  }

  // 1. Check explicit integration opt-in
  if (process.env.OMS_RUN_LIVE_INTEGRATION_TESTS !== "true") {
    console.error("\n" + "=".repeat(80));
    console.error(" [OMS LIVE INTEGRATION TEST REFUSED: MISSING OPT-IN]");
    console.error("=".repeat(80));
    console.error(" Live integration tests connect to the remote Supabase project and modify data.");
    console.error(" Execution is blocked by default to prevent accidental live database operations.\n");
    console.error(" To execute live integration tests against the configured development environment:");
    console.error('   Windows (PowerShell) : $env:OMS_RUN_LIVE_INTEGRATION_TESTS="true"; npm run test:integration');
    console.error('   Windows (CMD)        : set OMS_RUN_LIVE_INTEGRATION_TESTS=true && npm run test:integration');
    console.error('   Linux / macOS (Bash) : OMS_RUN_LIVE_INTEGRATION_TESTS=true npm run test:integration\n');
    console.error(" Never set this flag in staging or production environments.");
    console.error("=".repeat(80) + "\n");
    process.exit(1);
  }

  // 2. Perform canonical .env + safety preflight verification & resolve test suite order
  let selectedFiles;
  try {
    verifyCanonicalRootEnvIntegrity(canonicalEnvPath, process.env);
    const meta = assertLiveSafetyPreflight(process.env, {
      expectedProjectRef: runnerConfig.expectedProjectRef,
    });
    selectedFiles = resolveIntegrationTestFiles(defaultIntegrationDir, runnerConfig.fileFilters);
    const relativeNames = selectedFiles.map((filePath) => path.basename(filePath));
    const executionLabel =
      runnerConfig.mode === "sequential"
        ? "SEQUENTIAL (default; sorted file-by-file, pass --parallel to opt into concurrent mode)"
        : "PARALLEL (explicit --parallel / OMS_INTEGRATION_EXECUTION=parallel)";

    printLiveTestNotice(meta, {
      executionMode: executionLabel,
      testFiles: relativeNames,
    });
  } catch (preflightErr) {
    console.error("\n" + "=".repeat(80));
    console.error(" [OMS LIVE INTEGRATION TEST PREFLIGHT FAILED]");
    console.error("=".repeat(80));
    console.error(preflightErr.message);
    console.error("=".repeat(80) + "\n");
    process.exit(1);
  }

  // 3. Execute suites cleanly without retries or hidden delays
  const relativeFiles = selectedFiles.map((filePath) => path.relative(rootDir, filePath));

  if (runnerConfig.mode === "parallel") {
    const exitCode = await runNodeTestCommand(["--test", ...relativeFiles]);
    process.exit(exitCode);
  }

  let overallExitCode = 0;
  for (let i = 0; i < relativeFiles.length; i += 1) {
    const relPath = relativeFiles[i];
    console.log(`\n[OMS LIVE INTEGRATION SUITE ${i + 1}/${relativeFiles.length}] Running ${relPath} ...`);
    const code = await runNodeTestCommand(["--test", relPath]);
    if (code !== 0) {
      overallExitCode = code;
      if (runnerConfig.failFast) {
        console.error(`\n[OMS LIVE INTEGRATION RUNNER] Halting on failure (--fail-fast) at ${relPath} (exit ${code}).`);
        process.exit(overallExitCode);
      }
    }
  }

  process.exit(overallExitCode);
}

const isDirectEntry =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectEntry) {
  main().catch((err) => {
    console.error("\n[OMS LIVE INTEGRATION TEST RUNNER ERROR]", err?.message ?? err);
    process.exit(1);
  });
}
