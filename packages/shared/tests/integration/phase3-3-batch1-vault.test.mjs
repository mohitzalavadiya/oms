import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as dbModule from "@oms/database";
import { validateCredentialKeyRing } from "../../../database/dist/security/key-ring.js";
import {
  createCredentialVault,
  createLocalCredentialCipherProvider,
} from "../../../database/dist/security/credential-vault.js";
import { createCredentialVaultServiceInternal } from "../../../database/dist/services/credential-vault.service.js";
import {
  mintPlatformAdminContextViaServerAuth,
  mintTenantContextViaServerAuth,
} from "../unit/helpers/batch1-auth-fixture.mjs";
import { assertLiveSafetyPreflight, printLiveTestNotice } from "./safety-guard.mjs";

const {
  prisma,
  DomainConflictError,
  DomainNotFoundError,
  acquireTokenRefreshLock,
  releaseTokenRefreshLock,
} = dbModule;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "../../../..");

if (typeof process.loadEnvFile === "function") {
  try {
    process.loadEnvFile(path.join(rootDir, ".env"));
  } catch {
    try {
      process.loadEnvFile(".env");
    } catch {}
  }
}

const safetyMeta = assertLiveSafetyPreflight(process.env);
printLiveTestNotice(safetyMeta);

const KEY_V1_HEX = crypto.randomBytes(32).toString("hex");
const KEY_V2_B64 = crypto.randomBytes(32).toString("base64");

async function captureBaselineCounts() {
  const [users, workspaces, auditLogs, marketplaceAccounts, marketplaceCredentials] =
    await Promise.all([
      prisma.user.count(),
      prisma.workspace.count(),
      prisma.auditLog.count(),
      prisma.marketplaceAccount.count(),
      prisma.marketplaceCredential.count(),
    ]);
  return { users, workspaces, auditLogs, marketplaceAccounts, marketplaceCredentials };
}

test("Phase 3.3 Batch 1 — Live PostgreSQL Credential Vault Integration", async (t) => {
  const runId = `p33b1_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
  const baseline = await captureBaselineCounts();
  const createdWorkspaceIds = [];
  const createdUserIds = [];

  t.after(async () => {
    try {
      if (createdWorkspaceIds.length > 0) {
        await prisma.auditLog.deleteMany({
          where: { workspaceId: { in: createdWorkspaceIds } },
        });
        await prisma.marketplaceCredential.deleteMany({
          where: { workspaceId: { in: createdWorkspaceIds } },
        });
        await prisma.marketplaceAccount.deleteMany({
          where: { workspaceId: { in: createdWorkspaceIds } },
        });
        await prisma.workspace.deleteMany({
          where: { id: { in: createdWorkspaceIds } },
        });
      }
      if (createdUserIds.length > 0) {
        await prisma.auditLog.deleteMany({
          where: { actorId: { in: createdUserIds } },
        });
        await prisma.user.deleteMany({
          where: { id: { in: createdUserIds } },
        });
      }
      const afterCounts = await captureBaselineCounts();
      assert.deepStrictEqual(
        afterCounts,
        baseline,
        "Live DB must return to exact baseline row counts after Batch 1 integration test"
      );
    } finally {
      await prisma.$disconnect();
    }
  });

  const userA = await prisma.user.create({
    data: {
      authUserId: `auth_a_${runId}`,
      fullName: `Vault Owner A ${runId}`,
      email: `vault-a-${runId}@example.test`,
      role: "BUSINESS_OWNER",
      status: "ACTIVE",
    },
  });
  createdUserIds.push(userA.id);

  const wsA = await prisma.workspace.create({
    data: {
      name: `Vault Workspace A ${runId}`,
      ownerId: userA.id,
      currency: "INR",
      timezone: "Asia/Kolkata",
      dateFormat: "DD/MM/YYYY",
    },
  });
  createdWorkspaceIds.push(wsA.id);

  const userB = await prisma.user.create({
    data: {
      authUserId: `auth_b_${runId}`,
      fullName: `Vault Owner B ${runId}`,
      email: `vault-b-${runId}@example.test`,
      role: "BUSINESS_OWNER",
      status: "ACTIVE",
    },
  });
  createdUserIds.push(userB.id);

  const wsB = await prisma.workspace.create({
    data: {
      name: `Vault Workspace B ${runId}`,
      ownerId: userB.id,
      currency: "INR",
      timezone: "Asia/Kolkata",
      dateFormat: "DD/MM/YYYY",
    },
  });
  createdWorkspaceIds.push(wsB.id);

  const acctA = await prisma.marketplaceAccount.create({
    data: {
      workspaceId: wsA.id,
      channel: "AMAZON",
      displayName: `AMZ Vault A ${runId}`,
      externalSellerId: `amz_${runId}`,
      status: "CONNECTED",
      isActive: true,
      syncEnabled: true,
    },
  });

  const { tenantContext: ctxA } = await mintTenantContextViaServerAuth(t, {
    userId: userA.id,
    workspaceId: wsA.id,
    authUserId: userA.authUserId,
    email: userA.email,
  });
  const { tenantContext: ctxB } = await mintTenantContextViaServerAuth(t, {
    userId: userB.id,
    workspaceId: wsB.id,
    authUserId: userB.authUserId,
    email: userB.email,
  });
  const { platformAdminContext: adminCtx } = await mintPlatformAdminContextViaServerAuth(t, {
    userId: `ephemeral_admin_${runId}`,
    authUserId: `ephemeral_auth_admin_${runId}`,
  });

  let activeRing = validateCredentialKeyRing({
    activeKeyVersion: "k1",
    rawKeys: { k1: KEY_V1_HEX },
  });
  const svc = createCredentialVaultServiceInternal({
    getCipherProvider: () => createLocalCredentialCipherProvider(activeRing),
  });

  await t.test("1. Transaction-aware persistence, fenced token refresh, and live PG decryption", async () => {
    const res1 = await svc.persistEncryptedCredentialForAccount(ctxA, {
      marketplaceAccountId: acctA.id,
      payload: { refreshToken: `rt_1_${runId}`, clientId: "amzn1.application-oa2-client.test" },
    });
    assert.strictEqual(res1.credential.version, 1);
    assert.strictEqual(res1.credential.keyVersion, "k1");
    assert.strictEqual(res1.credential.payloadRedacted, true);

    const row1 = await prisma.marketplaceCredential.findUnique({
      where: { id: res1.credential.id },
    });
    assert.ok(row1);
    const vault = createCredentialVault(createLocalCredentialCipherProvider(activeRing));
    assert.deepStrictEqual(vault.decryptCredentialRow(row1), {
      refreshToken: `rt_1_${runId}`,
      clientId: "amzn1.application-oa2-client.test",
    });

    // Acquire token refresh lock, persist encrypted refresh, verify fencing
    const lock = await acquireTokenRefreshLock(ctxA, {
      marketplaceAccountId: acctA.id,
      lockOwner: `worker_${runId}`,
      lockDurationMs: 60_000,
    });
    assert.strictEqual(lock.tokenRefreshLockOwner, `worker_${runId}`);
    assert.ok(lock.tokenRefreshGeneration >= 1);

    // Wrong generation must fail with OAUTH_REFRESH_LOCK_LOST and create no row
    await assert.rejects(
      () =>
        svc.completeEncryptedTokenRefreshPersistence(ctxA, {
          marketplaceAccountId: acctA.id,
          lockOwner: `worker_${runId}`,
          tokenRefreshGeneration: lock.tokenRefreshGeneration + 99,
          payload: { refreshToken: "stale_token" },
        }),
      (err) => err instanceof DomainConflictError && err.reason === "OAUTH_REFRESH_LOCK_LOST"
    );

    const res2 = await svc.completeEncryptedTokenRefreshPersistence(ctxA, {
      marketplaceAccountId: acctA.id,
      lockOwner: `worker_${runId}`,
      tokenRefreshGeneration: lock.tokenRefreshGeneration,
      payload: { refreshToken: `rt_2_${runId}` },
    });
    assert.strictEqual(res2.deactivatedCredentialCount, 1);
    assert.strictEqual(res2.credential.version, 2);
    assert.strictEqual(res2.credential.isActive, true);

    const acctAfterRefresh = await prisma.marketplaceAccount.findUnique({
      where: { id: acctA.id },
    });
    assert.strictEqual(acctAfterRefresh.tokenRefreshLockOwner, null);

    const row1After = await prisma.marketplaceCredential.findUnique({
      where: { id: res1.credential.id },
    });
    const row2After = await prisma.marketplaceCredential.findUnique({
      where: { id: res2.credential.id },
    });
    assert.strictEqual(row1After.isActive, false);
    assert.ok(row1After.rotatedAt instanceof Date);
    assert.deepStrictEqual(vault.decryptCredentialRow(row2After), {
      refreshToken: `rt_2_${runId}`,
    });
  });

  await t.test("2. Key-version rotation (k1 -> k2) and two-gate retirement evaluation on live PG", async () => {
    activeRing = validateCredentialKeyRing({
      activeKeyVersion: "k2",
      rawKeys: { k1: KEY_V1_HEX, k2: KEY_V2_B64 },
    });

    const creds = await prisma.marketplaceCredential.findMany({
      where: { marketplaceAccountId: acctA.id },
      orderBy: { version: "asc" },
    });
    assert.strictEqual(creds.length, 2);

    // Cross-tenant rotation blocked
    await assert.rejects(
      () => svc.reencryptCredentialWithActiveKey(ctxB, { credentialId: creds[1].id }),
      (err) => err instanceof DomainNotFoundError
    );

    // Rotate active v2 credential from k1 -> k2
    const rotActive = await svc.reencryptCredentialWithActiveKey(ctxA, {
      credentialId: creds[1].id,
    });
    assert.strictEqual(rotActive.reencrypted, true);
    assert.strictEqual(rotActive.previousKeyVersion, "k1");
    assert.strictEqual(rotActive.nextKeyVersion, "k2");
    assert.strictEqual(rotActive.version, 2);

    // Gate A still blocks retiring k1 while historical v1 row references k1
    const gateBlocked = await svc.evaluateKeyVersionRetirementReadiness(adminCtx, {
      retiringKeyVersion: "k1",
      backupRetentionCleared: true,
      operatorSignOff: "ops-integration-check",
    });
    assert.strictEqual(gateBlocked.databaseGatePassed, false);
    assert.strictEqual(gateBlocked.eligibleToRetire, false);
    assert.ok(gateBlocked.counts.rotatedCount >= 1);

    // Rotate historical v1 row from k1 -> k2
    await svc.reencryptCredentialWithActiveKey(ctxA, {
      credentialId: creds[0].id,
    });

    // Gate B blocks without backupRetentionCleared + operatorSignOff
    const backupBlocked = await svc.evaluateKeyVersionRetirementReadiness(adminCtx, {
      retiringKeyVersion: "k1",
      backupRetentionCleared: false,
      operatorSignOff: "",
    });
    assert.strictEqual(backupBlocked.databaseGatePassed, true);
    assert.strictEqual(backupBlocked.backupGatePassed, false);
    assert.strictEqual(backupBlocked.eligibleToRetire, false);

    // Verify k2 decryption works for both rows with their original versions (1 and 2)
    const vault2 = createCredentialVault(createLocalCredentialCipherProvider(activeRing));
    const rotatedRows = await prisma.marketplaceCredential.findMany({
      where: { marketplaceAccountId: acctA.id },
      orderBy: { version: "asc" },
    });
    assert.strictEqual(rotatedRows[0].keyVersion, "k2");
    assert.strictEqual(rotatedRows[1].keyVersion, "k2");
    assert.deepStrictEqual(vault2.decryptCredentialRow(rotatedRows[0]), {
      refreshToken: `rt_1_${runId}`,
      clientId: "amzn1.application-oa2-client.test",
    });
    assert.deepStrictEqual(vault2.decryptCredentialRow(rotatedRows[1]), {
      refreshToken: `rt_2_${runId}`,
    });
  });
});
