#!/usr/bin/env node
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "../../..");

// Load root .env
if (typeof process.loadEnvFile === "function") {
  try {
    process.loadEnvFile(path.join(rootDir, ".env"));
  } catch {
    // Missing .env will be captured during safety preflight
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

// 2. Perform safety preflight verification
import { assertLiveSafetyPreflight, printLiveTestNotice } from "../tests/integration/safety-guard.mjs";

try {
  const meta = assertLiveSafetyPreflight();
  printLiveTestNotice(meta);
} catch (preflightErr) {
  console.error("\n" + "=".repeat(80));
  console.error(" [OMS LIVE INTEGRATION TEST PREFLIGHT FAILED]");
  console.error("=".repeat(80));
  console.error(preflightErr.message);
  console.error("=".repeat(80) + "\n");
  process.exit(1);
}

// 3. Spawn Node test runner executing integration tests
const integrationPattern = "packages/shared/tests/integration/*.test.mjs";
const testProc = spawn(
  process.execPath,
  ["--test", integrationPattern],
  {
    cwd: rootDir,
    stdio: "inherit",
    env: process.env,
  }
);

testProc.on("close", (code) => {
  process.exit(code ?? 0);
});
