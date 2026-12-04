import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as dbModule from "@oms/database";
import * as workerInternalModule from "@oms/database/worker-internal";
import {
  MARKETPLACE_CHANNEL_AVAILABILITY,
  MARKETPLACE_CHANNEL_CAPABILITIES,
  PHASE_3_3_AUDIT_ACTIONS,
} from "@oms/shared";
import {
  mintPlatformAdminContextViaServerAuth,
  mintTenantContextViaServerAuth,
} from "./helpers/batch1-auth-fixture.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../../..");

function collectTsFiles(dir, results = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectTsFiles(fullPath, results);
    } else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) {
      results.push(fullPath);
    }
  }
  return results;
}

test("Phase 3.3 Batch 6 — Consolidated Closure & Cross-Batch Security Audit (Offline)", async (t) => {
  await t.test("1. Public @oms/database and @oms/database/worker-internal export boundaries are intact", () => {
    const requiredPublicExports = [
      "persistEncryptedCredentialForAccount",
      "completeEncryptedTokenRefreshPersistence",
      "reencryptCredentialWithActiveKey",
      "evaluateKeyVersionRetirementReadiness",
      "triggerSyncWorkerWakeup",
      "handleCronSyncTriggerHttpRequest",
      "listWorkspaceMarketplaceConnections",
      "getWorkspaceMarketplaceConnection",
      "connectOrReconnectMarketplaceAccount",
      "disconnectMarketplaceAccount",
      "setMarketplaceAccountSyncEnabled",
      "ProviderUnavailableError",
    ];
    for (const name of requiredPublicExports) {
      assert.strictEqual(typeof dbModule[name], "function", `Missing public @oms/database export: ${name}`);
    }

    const forbiddenPublicLeaks = [
      "mintInternalWorkerContext",
      "mintInternalWorkerContextInternal",
      "claimGlobalPendingSyncJobsForWorker",
      "assertTokenRefreshJobExecutableInternal",
      "heartbeatTokenRefreshJobAndLockInternal",
      "completeTokenRefreshJobAndCredentialInternal",
      "releaseUnsupportedJobClaimInternal",
      "reapGlobalExhaustedSyncJobsForWorker",
      "resolveSystemAccountContextInternal",
    ];
    for (const leak of forbiddenPublicLeaks) {
      assert.strictEqual(leak in dbModule, false, `Forbidden internal export leaked on @oms/database: ${leak}`);
    }

    const requiredWorkerExports = [
      "mintInternalWorkerContext",
      "assertWorkerExecutionContext",
      "isWorkerExecutionContext",
      "assertCredentialVaultConfigReadyInternal",
      "claimGlobalPendingSyncJobsForWorker",
      "assertTokenRefreshJobExecutableInternal",
      "heartbeatTokenRefreshJobAndLockInternal",
      "completeTokenRefreshJobAndCredentialInternal",
      "releaseUnsupportedJobClaimInternal",
      "reapGlobalExhaustedSyncJobsForWorker",
    ];
    for (const name of requiredWorkerExports) {
      assert.strictEqual(
        typeof workerInternalModule[name],
        "function",
        `Missing @oms/database/worker-internal export: ${name}`
      );
    }
  });

  await t.test("2. Static CI import boundary: apps/web and packages/shared never import worker-internal or @oms/worker", () => {
    const files = [
      ...collectTsFiles(path.join(REPO_ROOT, "apps/web/src")),
      ...collectTsFiles(path.join(REPO_ROOT, "packages/shared/src")),
    ];
    for (const filePath of files) {
      const content = fs.readFileSync(filePath, "utf8");
      assert.strictEqual(
        content.includes("@oms/database/worker-internal"),
        false,
        `Forbidden worker-internal import in ${filePath}`
      );
      assert.strictEqual(
        content.includes("@oms/worker"),
        false,
        `Forbidden @oms/worker import in ${filePath}`
      );
    }
  });

  await t.test("3. D11 capability registry keeps AMAZON, FLIPKART, and MEESHO connection establishment disabled", () => {
    for (const ch of ["AMAZON", "FLIPKART", "MEESHO"]) {
      const cap = MARKETPLACE_CHANNEL_CAPABILITIES[ch];
      assert.ok(cap, `Missing capability entry for ${ch}`);
      assert.strictEqual(cap.connectionEnabled, false);
      assert.strictEqual(cap.authContractVerified, false);
      assert.strictEqual(cap.syncSupported, false);
    }
    assert.strictEqual(
      MARKETPLACE_CHANNEL_CAPABILITIES.AMAZON.availability,
      MARKETPLACE_CHANNEL_AVAILABILITY.AWAITING_API_VERIFICATION
    );
    assert.strictEqual(
      MARKETPLACE_CHANNEL_CAPABILITIES.FLIPKART.availability,
      MARKETPLACE_CHANNEL_AVAILABILITY.AWAITING_API_VERIFICATION
    );
    assert.strictEqual(
      MARKETPLACE_CHANNEL_CAPABILITIES.MEESHO.availability,
      MARKETPLACE_CHANNEL_AVAILABILITY.UNAVAILABLE
    );
  });

  await t.test("4. Canonical PHASE_3_3_AUDIT_ACTIONS and secret redaction keys are aligned across audit.ts and audit-strict.ts", () => {
    const expectedActions = [
      "MARKETPLACE_ACCOUNT_CONNECTED",
      "MARKETPLACE_CREDENTIAL_ROTATED",
      "MARKETPLACE_ACCOUNT_DISCONNECTED",
      "MARKETPLACE_SYNC_TOGGLED",
      "CREDENTIAL_ENCRYPTION_KEY_ROTATED",
      "WORKER_UNSUPPORTED_JOB_RELEASED",
      "WORKER_JOB_LEASE_LOST",
      "CRON_SYNC_TRIGGERED",
    ];
    for (const action of expectedActions) {
      assert.strictEqual(PHASE_3_3_AUDIT_ACTIONS[action], action);
    }

    const auditSrc = fs.readFileSync(path.join(REPO_ROOT, "packages/database/src/audit.ts"), "utf8");
    const strictAuditSrc = fs.readFileSync(
      path.join(REPO_ROOT, "packages/database/src/transactions/audit-strict.ts"),
      "utf8"
    );
    const requiredRedactedKeys = [
      "encryptionkey",
      "masterkey",
      "credentialencryptionkeys",
      "ciphertext",
      "ct",
      "iv",
      "authtag",
      "tag",
      "edek",
      "lwarefreshtoken",
      "appsecret",
      "clientsecret",
      "cookie",
      "setcookie",
      "encryptedpayload",
    ];
    for (const key of requiredRedactedKeys) {
      assert.ok(auditSrc.includes(`"${key}"`), `Missing redaction key in audit.ts: ${key}`);
      assert.ok(strictAuditSrc.includes(`"${key}"`), `Missing redaction key in audit-strict.ts: ${key}`);
    }
  });

  await t.test("5. Cross-kind context forgery rejection across Batch 1–4 services", async (st) => {
    const prevRuntime = process.env.OMS_WORKER_RUNTIME;
    process.env.OMS_WORKER_RUNTIME = "1";
    try {
      const { tenantContext } = await mintTenantContextViaServerAuth(st, {
        userId: "usr_closure",
        workspaceId: "ws_closure",
      });
      const { platformAdminContext } = await mintPlatformAdminContextViaServerAuth(st, {
        userId: "usr_closure_admin",
      });
      const workerCtx = workerInternalModule.mintInternalWorkerContext({
        workerId: "w_closure",
      });

      for (const badTenantCtx of [null, undefined, platformAdminContext, workerCtx, { kind: "TENANT", workspaceId: "ws_closure" }]) {
        await assert.rejects(
          () => dbModule.listWorkspaceMarketplaceConnections(badTenantCtx),
          (err) => err instanceof dbModule.ContextAuthorizationError
        );
        await assert.rejects(
          () => dbModule.connectOrReconnectMarketplaceAccount(badTenantCtx, { channel: "AMAZON" }),
          (err) => err instanceof dbModule.ContextAuthorizationError
        );
      }

      for (const badWorkerCtx of [null, undefined, tenantContext, platformAdminContext, { kind: "WORKER", workerId: "fake" }]) {
        await assert.rejects(
          () =>
            workerInternalModule.claimGlobalPendingSyncJobsForWorker(badWorkerCtx, {
              workerId: "w_closure",
              supportedJobTypes: ["TOKEN_REFRESH"],
              supportedChannels: ["AMAZON"],
            }),
          (err) => err instanceof dbModule.ContextAuthorizationError
        );
      }
    } finally {
      if (prevRuntime === undefined) delete process.env.OMS_WORKER_RUNTIME;
      else process.env.OMS_WORKER_RUNTIME = prevRuntime;
    }
  });
});
