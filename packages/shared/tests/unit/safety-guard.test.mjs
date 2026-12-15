import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  PROJECT_REF_REGEX,
  extractProjectRef,
  maskProjectRef,
  assertLiveSafetyPreflight,
} from "../integration/safety-guard.mjs";
import {
  parseRunnerArgs,
  resolveIntegrationTestFiles,
  verifyCanonicalRootEnvIntegrity,
} from "../../scripts/run-integration-tests.mjs";

/**
 * ==============================================================================
 * OMS Live Integration Test Safety Guard Unit Tests (100% Offline)
 *
 * Verifies that the live test safety pre-flight assertions correctly:
 * 1. Extract and mask Supabase project references without leaking full strings.
 * 2. Refuse execution without explicit opt-in (OMS_RUN_LIVE_INTEGRATION_TESTS=true).
 * 3. Refuse execution when NODE_ENV is set to "production" or "prod".
 * 4. Refuse execution when required environment variables are missing.
 * 5. Refuse execution when DEV_SUPABASE_PROJECT_REF is missing, empty, or malformed.
 * 6. Refuse execution when Supabase URL, DATABASE_URL, or DIRECT_URL project references mismatch each other.
 * 7. Refuse execution when any endpoint reference mismatches DEV_SUPABASE_PROJECT_REF allowlist.
 * 8. Refuse execution for non-allowlist (e.g. production) projects even if NEXT_PUBLIC_SITE_URL is localhost.
 * 9. Refuse execution when NEXT_PUBLIC_SITE_URL is a production domain.
 * 10. Pass and extract consistent project reference when valid development config is provided.
 * 11. Never expose secret values or full project references in refusal error messages.
 *
 * NOTE: All tests strictly use synthetic project references ("abcdefghijklmnopqrst", "differentprojectref1", etc.)
 * Never use the actual development or production Supabase project reference in test fixtures.
 * ==============================================================================
 */

const SYNTHETIC_DEV_REF = "abcdefghijklmnopqrst";
const SYNTHETIC_OTHER_REF = "differentprojectref1";
const SYNTHETIC_PROD_REF = "prodprojectref123456";

const VALID_DEV_CONFIG = {
  OMS_RUN_LIVE_INTEGRATION_TESTS: "true",
  NODE_ENV: "development",
  NEXT_PUBLIC_SUPABASE_URL: `https://${SYNTHETIC_DEV_REF}.supabase.co`,
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.dummy_anon_key_for_testing",
  SUPABASE_SERVICE_ROLE_KEY: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.SUPER_SECRET_SERVICE_KEY_12345",
  DATABASE_URL: `postgresql://postgres.${SYNTHETIC_DEV_REF}:SECRET_DB_PASSWORD@aws-0-ap-south-1.pooler.supabase.com:6543/postgres?pgbouncer=true`,
  DIRECT_URL: `postgresql://postgres.${SYNTHETIC_DEV_REF}:SECRET_DB_PASSWORD@aws-0-ap-south-1.pooler.supabase.com:5432/postgres`,
  DEV_SUPABASE_PROJECT_REF: SYNTHETIC_DEV_REF,
  NEXT_PUBLIC_SITE_URL: "http://localhost:3002",
};

test("Live Test Safety Preflight Guard (Offline Unit Tests)", async (t) => {
  await t.test("1. extractProjectRef parses various Supabase connection formats", () => {
    assert.strictEqual(
      extractProjectRef(`https://${SYNTHETIC_DEV_REF}.supabase.co`),
      SYNTHETIC_DEV_REF
    );
    assert.strictEqual(
      extractProjectRef("https://my-proj-12345.supabase.co/"),
      "my-proj-12345"
    );
    assert.strictEqual(
      extractProjectRef(`postgresql://postgres.${SYNTHETIC_DEV_REF}:secret@aws-0-pooler:6543/postgres`),
      SYNTHETIC_DEV_REF
    );
    assert.strictEqual(
      extractProjectRef(`postgresql://postgres:secret@db.${SYNTHETIC_DEV_REF}.supabase.co:5432/postgres`),
      SYNTHETIC_DEV_REF
    );
    assert.strictEqual(extractProjectRef("invalid-url"), null);
    assert.strictEqual(extractProjectRef(null), null);
    assert.strictEqual(extractProjectRef(""), null);
  });

  await t.test("2. maskProjectRef masks project references safely without leaking full string", () => {
    assert.strictEqual(maskProjectRef(SYNTHETIC_DEV_REF), "abcd...rst");
    assert.strictEqual(maskProjectRef(SYNTHETIC_OTHER_REF), "diff...ef1");
    assert.strictEqual(maskProjectRef(null), "[unknown]");
    assert.strictEqual(maskProjectRef(""), "[unknown]");
    assert.strictEqual(maskProjectRef("short"), "[masked]");
  });

  await t.test("3. Refuses execution when OMS_RUN_LIVE_INTEGRATION_TESTS is unset", () => {
    const env = { ...VALID_DEV_CONFIG };
    delete env.OMS_RUN_LIVE_INTEGRATION_TESTS;

    assert.throws(
      () => assertLiveSafetyPreflight(env),
      /\[OMS LIVE TEST SAFETY REFUSAL\] Live integration tests are disabled by default/
    );
  });

  await t.test("4. Refuses execution when OMS_RUN_LIVE_INTEGRATION_TESTS is not exact 'true'", () => {
    for (const invalidValue of ["false", "1", "TRUE", "yes", ""]) {
      const env = { ...VALID_DEV_CONFIG, OMS_RUN_LIVE_INTEGRATION_TESTS: invalidValue };
      assert.throws(
        () => assertLiveSafetyPreflight(env),
        /\[OMS LIVE TEST SAFETY REFUSAL\] Live integration tests are disabled by default/
      );
    }
  });

  await t.test("5. Refuses execution when NODE_ENV is production", () => {
    const envProd = { ...VALID_DEV_CONFIG, NODE_ENV: "production" };
    assert.throws(
      () => assertLiveSafetyPreflight(envProd),
      /\[OMS LIVE TEST SAFETY REFUSAL\] Live integration tests CANNOT run when NODE_ENV is 'production'/
    );

    const envShortProd = { ...VALID_DEV_CONFIG, NODE_ENV: "prod" };
    assert.throws(
      () => assertLiveSafetyPreflight(envShortProd),
      /\[OMS LIVE TEST SAFETY REFUSAL\] Live integration tests CANNOT run when NODE_ENV is 'production'/
    );
  });

  await t.test("6. Refuses execution when required environment variables are missing", () => {
    const required = [
      "NEXT_PUBLIC_SUPABASE_URL",
      "NEXT_PUBLIC_SUPABASE_ANON_KEY",
      "SUPABASE_SERVICE_ROLE_KEY",
      "DATABASE_URL",
      "DIRECT_URL",
      "DEV_SUPABASE_PROJECT_REF",
    ];

    for (const key of required) {
      const env = { ...VALID_DEV_CONFIG };
      delete env[key];
      assert.throws(
        () => assertLiveSafetyPreflight(env),
        /Missing required live configuration variables/
      );
    }
  });

  await t.test("7. Refuses execution when DEV_SUPABASE_PROJECT_REF is missing or empty", () => {
    const envEmpty = { ...VALID_DEV_CONFIG, DEV_SUPABASE_PROJECT_REF: "" };
    assert.throws(
      () => assertLiveSafetyPreflight(envEmpty),
      /Missing required live configuration variables: DEV_SUPABASE_PROJECT_REF/
    );

    const envWhitespace = { ...VALID_DEV_CONFIG, DEV_SUPABASE_PROJECT_REF: "   " };
    assert.throws(
      () => assertLiveSafetyPreflight(envWhitespace),
      /Missing required live configuration variables: DEV_SUPABASE_PROJECT_REF/
    );
  });

  await t.test("8. Refuses execution when DEV_SUPABASE_PROJECT_REF is malformed", () => {
    const malformedRefs = [
      "short", // too short (< 10 chars)
      "invalid project ref with spaces",
      "proj@ref#bad$",
      "toolongprojectreferencethatexceedsfortycharacterslimit1234567890",
    ];

    for (const badRef of malformedRefs) {
      const env = { ...VALID_DEV_CONFIG, DEV_SUPABASE_PROJECT_REF: badRef };
      assert.throws(
        () => assertLiveSafetyPreflight(env),
        /Malformed DEV_SUPABASE_PROJECT_REF allowlist/
      );
    }
  });

  await t.test("9. Refuses execution when Supabase URL project reference cannot be extracted", () => {
    const env = { ...VALID_DEV_CONFIG, NEXT_PUBLIC_SUPABASE_URL: "https://invalid-supabase-url.com" };
    assert.throws(
      () => assertLiveSafetyPreflight(env),
      /Unable to extract Supabase project reference from NEXT_PUBLIC_SUPABASE_URL/
    );
  });

  await t.test("10. Refuses execution when DATABASE_URL project reference mismatches Supabase URL", () => {
    const env = {
      ...VALID_DEV_CONFIG,
      DATABASE_URL: `postgresql://postgres.${SYNTHETIC_OTHER_REF}:password@aws-0-pooler:6543/postgres`,
    };
    assert.throws(
      () => assertLiveSafetyPreflight(env),
      /Target project mismatch! NEXT_PUBLIC_SUPABASE_URL \([a-z0-9_.]+\) and DATABASE_URL \([a-z0-9_.]+\) point to different Supabase project references/
    );
  });

  await t.test("11. Refuses execution when DIRECT_URL project reference mismatches Supabase URL", () => {
    const env = {
      ...VALID_DEV_CONFIG,
      DIRECT_URL: `postgresql://postgres.${SYNTHETIC_OTHER_REF}:password@aws-0-pooler:5432/postgres`,
    };
    assert.throws(
      () => assertLiveSafetyPreflight(env),
      /Target project mismatch! DIRECT_URL \([a-z0-9_.]+\) and NEXT_PUBLIC_SUPABASE_URL \([a-z0-9_.]+\) point to different Supabase project references/
    );
  });

  await t.test("12. Refuses execution when NEXT_PUBLIC_SUPABASE_URL points to another project not in allowlist", () => {
    const env = {
      ...VALID_DEV_CONFIG,
      NEXT_PUBLIC_SUPABASE_URL: `https://${SYNTHETIC_OTHER_REF}.supabase.co`,
      DATABASE_URL: `postgresql://postgres.${SYNTHETIC_OTHER_REF}:password@aws-0-pooler:6543/postgres`,
      DIRECT_URL: `postgresql://postgres.${SYNTHETIC_OTHER_REF}:password@aws-0-pooler:5432/postgres`,
      DEV_SUPABASE_PROJECT_REF: SYNTHETIC_DEV_REF,
    };
    assert.throws(
      () => assertLiveSafetyPreflight(env),
      /Target Supabase project reference \([a-z0-9_.]+\) does not match DEV_SUPABASE_PROJECT_REF allowlist \([a-z0-9_.]+\)/
    );
  });

  await t.test("13. Refuses execution when DATABASE_URL points to another project even if allowlist matches Supabase URL", () => {
    const env = {
      ...VALID_DEV_CONFIG,
      DATABASE_URL: `postgresql://postgres.${SYNTHETIC_OTHER_REF}:password@aws-0-pooler:6543/postgres`,
    };
    assert.throws(
      () => assertLiveSafetyPreflight(env),
      /Target project mismatch! NEXT_PUBLIC_SUPABASE_URL \([a-z0-9_.]+\) and DATABASE_URL \([a-z0-9_.]+\) point to different Supabase project references/
    );
  });

  await t.test("14. Refuses execution when DIRECT_URL points to another project even if allowlist matches Supabase URL", () => {
    const env = {
      ...VALID_DEV_CONFIG,
      DIRECT_URL: `postgresql://postgres.${SYNTHETIC_OTHER_REF}:password@aws-0-pooler:5432/postgres`,
    };
    assert.throws(
      () => assertLiveSafetyPreflight(env),
      /Target project mismatch! DIRECT_URL \([a-z0-9_.]+\) and NEXT_PUBLIC_SUPABASE_URL \([a-z0-9_.]+\) point to different Supabase project references/
    );
  });

  await t.test("15. A production project reference cannot pass merely because NEXT_PUBLIC_SITE_URL is localhost", () => {
    // Endpoints target a production project, but NEXT_PUBLIC_SITE_URL is localhost and allowlist is development
    const env = {
      ...VALID_DEV_CONFIG,
      NEXT_PUBLIC_SUPABASE_URL: `https://${SYNTHETIC_PROD_REF}.supabase.co`,
      DATABASE_URL: `postgresql://postgres.${SYNTHETIC_PROD_REF}:password@aws-0-pooler:6543/postgres`,
      DIRECT_URL: `postgresql://postgres.${SYNTHETIC_PROD_REF}:password@aws-0-pooler:5432/postgres`,
      DEV_SUPABASE_PROJECT_REF: SYNTHETIC_DEV_REF, // Allowlist remains development
      NEXT_PUBLIC_SITE_URL: "http://localhost:3002",
    };

    assert.throws(
      () => assertLiveSafetyPreflight(env),
      /Target Supabase project reference \([a-z0-9_.]+\) does not match DEV_SUPABASE_PROJECT_REF allowlist/
    );
  });

  await t.test("16. Refuses execution when NEXT_PUBLIC_SITE_URL is a production domain", () => {
    const env = {
      ...VALID_DEV_CONFIG,
      NEXT_PUBLIC_SITE_URL: "https://oms.production.com",
    };
    assert.throws(
      () => assertLiveSafetyPreflight(env),
      /NEXT_PUBLIC_SITE_URL \(oms\.production\.com\) is not recognized as a development\/test host/
    );
  });

  await t.test("17. Passes and extracts project reference for valid development config matching allowlist", () => {
    const meta = assertLiveSafetyPreflight(VALID_DEV_CONFIG);
    assert.strictEqual(meta.projectRef, SYNTHETIC_DEV_REF);
    assert.strictEqual(meta.environment, "development");
  });

  await t.test("18. Never leaks sensitive credential values or full project references in refusal messages", () => {
    const sensitivePassword = "SUPER_SECRET_LEAK_TEST_PASSWORD_XYZ";
    const sensitiveServiceKey = "SUPER_SECRET_LEAK_TEST_SERVICE_KEY_ABC";
    const envMismatch = {
      ...VALID_DEV_CONFIG,
      DATABASE_URL: `postgresql://postgres.${SYNTHETIC_OTHER_REF}:${sensitivePassword}@aws-0-pooler:6543/postgres`,
      SUPABASE_SERVICE_ROLE_KEY: sensitiveServiceKey,
    };

    let caughtError = null;
    try {
      assertLiveSafetyPreflight(envMismatch);
    } catch (e) {
      caughtError = e;
    }

    assert.ok(caughtError, "Should throw error on mismatch");
    assert.strictEqual(
      caughtError.message.includes(sensitivePassword),
      false,
      "Database password must never appear in error message"
    );
    assert.strictEqual(
      caughtError.message.includes(sensitiveServiceKey),
      false,
      "Service key must never appear in error message"
    );
    assert.strictEqual(
      caughtError.message.includes(SYNTHETIC_DEV_REF),
      false,
      "Full DEV project reference must never appear unmasked in error message"
    );
    assert.strictEqual(
      caughtError.message.includes(SYNTHETIC_OTHER_REF),
      false,
      "Full target project reference must never appear unmasked in error message"
    );
    // Confirm masked versions appear
    assert.ok(
      caughtError.message.includes(maskProjectRef(SYNTHETIC_DEV_REF)),
      "Masked DEV project reference should be present for diagnostics"
    );
    assert.ok(
      caughtError.message.includes(maskProjectRef(SYNTHETIC_OTHER_REF)),
      "Masked target project reference should be present for diagnostics"
    );
  });

  await t.test("19. Refuses staging/production via non-NODE_ENV environment flags and alternate env overrides", () => {
    for (const key of ["APP_ENV", "OMS_ENV", "VERCEL_ENV", "NEXT_PUBLIC_APP_ENV", "SUPABASE_ENV"]) {
      for (const value of ["production", "prod", "staging"]) {
        const env = { ...VALID_DEV_CONFIG, [key]: value };
        assert.throws(
          () => assertLiveSafetyPreflight(env),
          /\[OMS LIVE TEST SAFETY REFUSAL\] Live integration tests CANNOT run/
        );
      }
    }

    for (const overrideKey of ["DOTENV_CONFIG_PATH", "OMS_ENV_FILE", "ENV_FILE", "PRISMA_ENV_FILE"]) {
      const env = { ...VALID_DEV_CONFIG, [overrideKey]: ".env.production" };
      assert.throws(
        () => assertLiveSafetyPreflight(env),
        /Alternate environment file override .* is prohibited/
      );
    }
  });

  await t.test("20. Refuses .env.example placeholder strings and domain-suffix spoofed Supabase URLs", () => {
    const envPlaceholder = {
      ...VALID_DEV_CONFIG,
      SUPABASE_SERVICE_ROLE_KEY: "placeholder-service-role-key",
    };
    assert.throws(
      () => assertLiveSafetyPreflight(envPlaceholder),
      /uninitialized example placeholder/
    );

    const envSpoofedHost = {
      ...VALID_DEV_CONFIG,
      NEXT_PUBLIC_SUPABASE_URL: `https://${SYNTHETIC_DEV_REF}.supabase.co.evil.com`,
    };
    assert.throws(
      () => assertLiveSafetyPreflight(envSpoofedHost),
      /Unable to extract Supabase project reference from NEXT_PUBLIC_SUPABASE_URL/
    );

    const envBadSiteUrl = {
      ...VALID_DEV_CONFIG,
      NEXT_PUBLIC_SITE_URL: "not-a-valid-url",
    };
    assert.throws(
      () => assertLiveSafetyPreflight(envBadSiteUrl),
      /NEXT_PUBLIC_SITE_URL is not a valid URL/
    );

    const envMaskedProdSiteUrl = {
      ...VALID_DEV_CONFIG,
      NEXT_PUBLIC_SITE_URL: "https://dev.production.example.com",
    };
    assert.throws(
      () => assertLiveSafetyPreflight(envMaskedProdSiteUrl),
      /not recognized as a development\/test host/
    );
  });

  await t.test("21. Enforces OMS_EXPECTED_SUPABASE_PROJECT_REF and blocks protected production ref allowlist", () => {
    const matchingMeta = assertLiveSafetyPreflight(VALID_DEV_CONFIG, {
      expectedProjectRef: SYNTHETIC_DEV_REF,
    });
    assert.strictEqual(matchingMeta.projectRef, SYNTHETIC_DEV_REF);

    assert.throws(
      () =>
        assertLiveSafetyPreflight(VALID_DEV_CONFIG, {
          expectedProjectRef: SYNTHETIC_OTHER_REF,
        }),
      /does not match expected development project reference/
    );

    const envProdMatch = {
      ...VALID_DEV_CONFIG,
      PRODUCTION_SUPABASE_PROJECT_REF: SYNTHETIC_DEV_REF,
    };
    assert.throws(
      () => assertLiveSafetyPreflight(envProdMatch),
      /matches a protected non-development reference in PRODUCTION_SUPABASE_PROJECT_REF/
    );
  });

  await t.test("22. Runner defaults to deterministic sequential mode, supports --parallel/--file, and rejects --env-file", () => {
    const defaultCfg = parseRunnerArgs([], {});
    assert.strictEqual(defaultCfg.mode, "sequential");
    assert.strictEqual(defaultCfg.failFast, false);
    assert.deepStrictEqual(defaultCfg.fileFilters, []);

    const parallelCfg = parseRunnerArgs(["--parallel", "--fail-fast", "--file=batch3-services.test.mjs"], {});
    assert.strictEqual(parallelCfg.mode, "parallel");
    assert.strictEqual(parallelCfg.failFast, true);
    assert.deepStrictEqual(parallelCfg.fileFilters, ["batch3-services.test.mjs"]);

    assert.throws(
      () => parseRunnerArgs(["--env-file=.env.production"], {}),
      /Alternate --env\/--env-file overrides are prohibited/
    );

    const integrationDir = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "../integration"
    );
    const resolvedAll = resolveIntegrationTestFiles(integrationDir, []);
    const basenames = resolvedAll.map((p) => path.basename(p));
    assert.deepStrictEqual(basenames, [
      "app-flow-verification.test.mjs",
      "batch2-db-constraints.test.mjs",
      "batch3-services.test.mjs",
      "batch4-services.test.mjs",
      "batch5-services.test.mjs",
      "batch6-services.test.mjs",
      "batch7-closure.test.mjs",
      "live-integration.test.mjs",
      "phase3-3-batch1-vault.test.mjs",
      "phase3-3-batch2-worker.test.mjs",
      "phase3-3-batch3-cron.test.mjs",
      "phase3-3-batch4-connections.test.mjs",
      "phase3-3-closure.test.mjs",
      "phase3-4-batch1-core.test.mjs",
      "phase3-4-batch2-meesho.test.mjs",
      "phase3-4-batch3-orders-fulfilment.test.mjs",
      "phase3-4-batch4-admin.test.mjs",
      "phase3-5-batch1-db-constraints.test.mjs",
      "phase3-5-batch2-returns.test.mjs",
      "phase3-5-batch3-qc-refunds.test.mjs",
      "phase3-5-batch5-closure.test.mjs",
      "phase3-6-batch1-db-constraints.test.mjs",
      "phase3-6-batch2-settlement-import.test.mjs",
      "phase3-6-batch3-reconciliation.test.mjs",
      "phase3-7-batch1-amazon-oauth.test.mjs",
      "phase3-7-batch2-amazon-orders.test.mjs",
      "phase3-7-batch3-amazon-sync-enqueue.test.mjs",
      "phase3-7-batch4-reporting-and-benchmark.test.mjs",
    ]);

    const resolvedFiltered = resolveIntegrationTestFiles(integrationDir, ["batch3-services"]);
    assert.deepStrictEqual(
      resolvedFiltered.map((p) => path.basename(p)),
      ["batch3-services.test.mjs"]
    );
    const resolvedBatch4Filtered = resolveIntegrationTestFiles(integrationDir, ["batch4-services"]);
    assert.deepStrictEqual(
      resolvedBatch4Filtered.map((p) => path.basename(p)),
      ["batch4-services.test.mjs"]
    );
    const resolvedBatch5Filtered = resolveIntegrationTestFiles(integrationDir, ["batch5-services"]);
    assert.deepStrictEqual(
      resolvedBatch5Filtered.map((p) => path.basename(p)),
      ["batch5-services.test.mjs"]
    );
    const resolvedBatch6Filtered = resolveIntegrationTestFiles(integrationDir, ["batch6-services"]);
    assert.deepStrictEqual(
      resolvedBatch6Filtered.map((p) => path.basename(p)),
      ["batch6-services.test.mjs"]
    );
    const resolvedBatch7Filtered = resolveIntegrationTestFiles(integrationDir, ["batch7-closure"]);
    assert.deepStrictEqual(
      resolvedBatch7Filtered.map((p) => path.basename(p)),
      ["batch7-closure.test.mjs"]
    );
  });

  await t.test("23. verifyCanonicalRootEnvIntegrity refuses missing .env, prod .env, and shell allowlist override", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oms-env-guard-"));
    try {
      const missingPath = path.join(tmpDir, "missing.env");
      assert.throws(
        () => verifyCanonicalRootEnvIntegrity(missingPath, VALID_DEV_CONFIG),
        /Canonical root \.env file not found/
      );

      const prodEnvPath = path.join(tmpDir, "prod.env");
      fs.writeFileSync(
        prodEnvPath,
        `NODE_ENV=production\nDEV_SUPABASE_PROJECT_REF=${SYNTHETIC_DEV_REF}\n`,
        "utf8"
      );
      assert.throws(
        () => verifyCanonicalRootEnvIntegrity(prodEnvPath, VALID_DEV_CONFIG),
        /Canonical root \.env configures forbidden environment NODE_ENV='production'/
      );

      const devEnvPath = path.join(tmpDir, "dev.env");
      fs.writeFileSync(
        devEnvPath,
        `DEV_SUPABASE_PROJECT_REF="${SYNTHETIC_DEV_REF}"\n`,
        "utf8"
      );
      assert.doesNotThrow(() => verifyCanonicalRootEnvIntegrity(devEnvPath, VALID_DEV_CONFIG));
      assert.throws(
        () =>
          verifyCanonicalRootEnvIntegrity(devEnvPath, {
            ...VALID_DEV_CONFIG,
            DEV_SUPABASE_PROJECT_REF: SYNTHETIC_OTHER_REF,
          }),
        /Shell DEV_SUPABASE_PROJECT_REF overrides canonical root \.env/
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
