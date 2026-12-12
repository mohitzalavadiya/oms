import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import * as dbModule from "@oms/database";
import * as serverAuthModule from "@oms/database/server-auth";
import { PHASE_3_3_AUDIT_ACTIONS } from "@oms/shared";
import { buildCredentialAadBytes, CredentialVaultError } from "../../../database/dist/security/aad.js";
import {
  decodeKeyMaterial,
  loadCredentialKeyRingFromEnv,
  validateCredentialKeyRing,
} from "../../../database/dist/security/key-ring.js";
import {
  AES_256_GCM_IV_BYTES,
  AES_256_GCM_TAG_BYTES,
  createCredentialVault,
  createEnvCredentialCipherProvider,
  createLocalCredentialCipherProvider,
  parseCredentialEnvelopeV1,
} from "../../../database/dist/security/credential-vault.js";
import { createCredentialVaultServiceInternal } from "../../../database/dist/services/credential-vault.service.js";
import {
  mintPlatformAdminContextViaServerAuth,
  mintTenantContextViaServerAuth,
} from "./helpers/batch1-auth-fixture.mjs";

const {
  prisma,
  ContextAuthorizationError,
  DomainConflictError,
  DomainNotFoundError,
  appendTransactionalAuditEvent,
  logAuditEvent,
  persistEncryptedCredentialForAccount,
  completeEncryptedTokenRefreshPersistence,
  reencryptCredentialWithActiveKey,
  evaluateKeyVersionRetirementReadiness,
} = dbModule;

const KEY_V1_HEX = crypto.randomBytes(32).toString("hex");
const KEY_V2_B64 = crypto.randomBytes(32).toString("base64");
const KEY_V3_B64URL = crypto.randomBytes(32).toString("base64url");

function createKeyRingV1() {
  return validateCredentialKeyRing({
    activeKeyVersion: "k1",
    rawKeys: { k1: KEY_V1_HEX },
  });
}

function createKeyRingV1AndV2(activeKeyVersion = "k2") {
  return validateCredentialKeyRing({
    activeKeyVersion,
    rawKeys: {
      k1: KEY_V1_HEX,
      k2: KEY_V2_B64,
    },
  });
}

function createVaultPrismaMock(initialState = {}) {
  const state = {
    accounts: [...(initialState.accounts ?? [])],
    credentials: [...(initialState.credentials ?? [])],
    auditLogs: [],
    txCount: 0,
    queryRawCalls: 0,
  };

  function makeTx() {
    return {
      $queryRaw: async (strings, ...values) => {
        state.queryRawCalls += 1;
        const sql = Array.isArray(strings) ? strings.join(" ") : String(strings);
        if (sql.includes('UPDATE "MarketplaceAccount"') && sql.includes('"tokenRefreshLockOwner"')) {
          const [acctId, wsId, lockOwner, gen] = values;
          const acct = state.accounts.find(
            (a) =>
              a.id === acctId &&
              a.workspaceId === wsId &&
              a.tokenRefreshLockOwner === lockOwner &&
              a.tokenRefreshGeneration === gen
          );
          return acct ? [{ id: acct.id }] : [];
        }
        if (sql.includes('"MarketplaceCredential"')) {
          const cred = state.credentials.find((c) => values.includes(c.id));
          return cred ? [{ ...cred }] : [];
        }
        if (sql.includes('"MarketplaceAccount"')) {
          const acct = state.accounts.find((a) => values.includes(a.id));
          return acct ? [{ ...acct }] : [];
        }
        return [{ id: "locked" }];
      },
      $executeRaw: async (strings, ...values) => {
        const sql = Array.isArray(strings) ? strings.join(" ") : String(strings);
        if (sql.includes('UPDATE "MarketplaceAccount"') && sql.includes('"tokenRefreshLockOwner" = NULL')) {
          const acct = state.accounts.find((a) => a.id === values[0]);
          if (acct) {
            acct.tokenRefreshLockOwner = null;
            acct.tokenRefreshExpiresAt = null;
          }
        }
        return 1;
      },
      marketplaceAccount: {
        findUnique: async ({ where }) => {
          const acct = state.accounts.find((a) => a.id === where.id);
          if (!acct) return null;
          return {
            ...acct,
            workspace: {
              id: acct.workspaceId,
              ownerId: "usr_a",
              owner: { status: "ACTIVE" },
            },
          };
        },
        findFirst: async ({ where }) => {
          const acct =
            state.accounts.find(
              (a) =>
                (!where.id || a.id === where.id) &&
                (!where.workspaceId || a.workspaceId === where.workspaceId)
            ) ?? null;
          if (!acct) return null;
          return {
            ...acct,
            workspace: {
              id: acct.workspaceId,
              ownerId: "usr_a",
              owner: { id: "usr_a", role: "BUSINESS_OWNER", status: "ACTIVE" },
            },
          };
        },
        update: async ({ where, data }) => {
          const acct = state.accounts.find((a) => a.id === where.id);
          if (!acct) throw new Error("Account not found in mock");
          Object.assign(acct, data);
          return acct;
        },
      },
      marketplaceCredential: {
        findFirst: async ({ where, orderBy }) => {
          let rows = state.credentials.filter((c) => {
            if (where.id && c.id !== where.id) return false;
            if (where.workspaceId && c.workspaceId !== where.workspaceId) return false;
            if (where.marketplaceAccountId && c.marketplaceAccountId !== where.marketplaceAccountId) {
              return false;
            }
            return true;
          });
          if (orderBy?.version === "desc") {
            rows = [...rows].sort((a, b) => b.version - a.version);
          }
          return rows[0] ?? null;
        },
        aggregate: async ({ where }) => {
          const rows = state.credentials.filter(
            (c) =>
              (!where.workspaceId || c.workspaceId === where.workspaceId) &&
              (!where.marketplaceAccountId || c.marketplaceAccountId === where.marketplaceAccountId)
          );
          const maxVer = rows.reduce((m, r) => (r.version > m ? r.version : m), 0);
          return { _max: { version: rows.length > 0 ? maxVer : null } };
        },
        updateMany: async ({ where, data }) => {
          let count = 0;
          for (const c of state.credentials) {
            if (where.workspaceId && c.workspaceId !== where.workspaceId) continue;
            if (where.marketplaceAccountId && c.marketplaceAccountId !== where.marketplaceAccountId) {
              continue;
            }
            if (where.isActive !== undefined && c.isActive !== where.isActive) continue;
            Object.assign(c, data);
            count += 1;
          }
          return { count };
        },
        create: async ({ data, select }) => {
          const row = {
            id: `cred_${state.credentials.length + 1}`,
            createdAt: new Date("2026-12-03T00:00:00Z"),
            updatedAt: new Date("2026-12-03T00:00:00Z"),
            rotatedAt: null,
            revokedAt: null,
            expiresAt: null,
            ...data,
          };
          state.credentials.push(row);
          if (select) {
            const selected = {};
            for (const key of Object.keys(select)) {
              if (select[key]) selected[key] = row[key];
            }
            return selected;
          }
          return { ...row };
        },
        update: async ({ where, data, select }) => {
          const id = where.workspaceId_id?.id ?? where.id;
          const wsId = where.workspaceId_id?.workspaceId;
          const row = state.credentials.find(
            (c) => c.id === id && (!wsId || c.workspaceId === wsId)
          );
          if (!row) throw new Error("Credential not found in mock");
          Object.assign(row, data, { updatedAt: new Date("2026-12-03T01:00:00Z") });
          if (select) {
            const selected = {};
            for (const key of Object.keys(select)) {
              if (select[key]) selected[key] = row[key];
            }
            return selected;
          }
          return { ...row };
        },
      },
      auditLog: {
        create: async ({ data }) => {
          const log = { id: `aud_${state.auditLogs.length + 1}`, ...data };
          state.auditLogs.push(log);
          return log;
        },
      },
    };
  }

  return {
    state,
    prismaMock: {
      $transaction: async (fn) => {
        state.txCount += 1;
        return fn(makeTx());
      },
      marketplaceAccount: {
        findUnique: async ({ where }) => {
          const acct = state.accounts.find((a) => a.id === where.id);
          if (!acct) return null;
          return {
            ...acct,
            workspace: {
              id: acct.workspaceId,
              ownerId: "usr_a",
              owner: { status: "ACTIVE" },
            },
          };
        },
      },
      marketplaceCredential: {
        findFirst: async ({ where }) => {
          return (
            state.credentials.find(
              (c) =>
                (!where.id || c.id === where.id) &&
                (!where.workspaceId || c.workspaceId === where.workspaceId)
            ) ?? null
          );
        },
        count: async ({ where }) => {
          return state.credentials.filter((c) => {
            if (where.keyVersion && c.keyVersion !== where.keyVersion) return false;
            if (where.isActive !== undefined && c.isActive !== where.isActive) return false;
            if (where.rotatedAt === null && c.rotatedAt !== null) return false;
            if (where.rotatedAt && typeof where.rotatedAt === "object" && where.rotatedAt.not === null) {
              if (c.rotatedAt === null) return false;
            }
            if (where.revokedAt === null && c.revokedAt !== null) return false;
            if (where.revokedAt && typeof where.revokedAt === "object" && where.revokedAt.not === null) {
              if (c.revokedAt === null) return false;
            }
            return true;
          }).length;
        },
      },
    },
  };
}

function patchObjectMethods(target, replacements) {
  const originals = new Map();
  for (const [key, value] of Object.entries(replacements)) {
    originals.set(key, target[key]);
    target[key] = value;
  }
  return () => {
    for (const [key, original] of originals.entries()) {
      target[key] = original;
    }
  };
}

test("Phase 3.3 Batch 1 — Credential Vault Unit Suite", async (t) => {
  await t.test("1. Canonical AAD construction is deterministic and rejects invalid inputs", () => {
    const aad1 = buildCredentialAadBytes({
      workspaceId: "ws_123",
      marketplaceAccountId: "acct_456",
      credentialVersion: 1,
    });
    const aad2 = buildCredentialAadBytes({
      workspaceId: "  ws_123  ",
      marketplaceAccountId: "acct_456",
      credentialVersion: 1,
    });
    assert.strictEqual(
      aad1.toString("utf8"),
      '{"s":"oms.marketplace_credential.v1","ws":"ws_123","acct":"acct_456","ver":1}'
    );
    assert.deepStrictEqual(aad1, aad2);

    for (const bad of [
      null,
      [],
      { workspaceId: "", marketplaceAccountId: "a", credentialVersion: 1 },
      { workspaceId: "ws", marketplaceAccountId: "a\nb", credentialVersion: 1 },
      { workspaceId: "ws", marketplaceAccountId: "a", credentialVersion: 0 },
      { workspaceId: "ws", marketplaceAccountId: "a", credentialVersion: 1.5 },
    ]) {
      assert.throws(
        () => buildCredentialAadBytes(bad),
        (err) => err instanceof CredentialVaultError && err.code === "VAULT_INVALID_AAD"
      );
    }
  });

  await t.test("2. Key-ring validation fails closed across all NODE_ENV values with zero fallback keys", () => {
    for (const nodeEnv of ["production", "development", "test", ""]) {
      assert.throws(
        () => loadCredentialKeyRingFromEnv({ NODE_ENV: nodeEnv }),
        (err) => err instanceof CredentialVaultError && err.code === "VAULT_MISCONFIGURED"
      );
      assert.throws(
        () =>
          loadCredentialKeyRingFromEnv({
            NODE_ENV: nodeEnv,
            CREDENTIAL_ENCRYPTION_KEYS: JSON.stringify({ k1: KEY_V1_HEX }),
          }),
        (err) => err instanceof CredentialVaultError && err.code === "VAULT_MISCONFIGURED"
      );
    }

    assert.throws(
      () =>
        loadCredentialKeyRingFromEnv({
          CREDENTIAL_ENCRYPTION_ACTIVE_KEY_VERSION: "k2",
          CREDENTIAL_ENCRYPTION_KEYS: JSON.stringify({ k1: KEY_V1_HEX }),
        }),
      (err) => err instanceof CredentialVaultError && err.code === "VAULT_MISCONFIGURED"
    );

    for (const badJson of ["", "not-json", "[]", JSON.stringify({ k1: "too-short" })]) {
      assert.throws(
        () =>
          loadCredentialKeyRingFromEnv({
            CREDENTIAL_ENCRYPTION_ACTIVE_KEY_VERSION: "k1",
            CREDENTIAL_ENCRYPTION_KEYS: badJson,
          }),
        (err) => err instanceof CredentialVaultError && err.code === "VAULT_MISCONFIGURED"
      );
    }

    // Wrong byte lengths and non-canonical base64 must reject
    assert.throws(() => decodeKeyMaterial(crypto.randomBytes(16).toString("hex"), "k1"));
    assert.throws(() => decodeKeyMaterial(crypto.randomBytes(31).toString("base64"), "k1"));
    assert.throws(() => decodeKeyMaterial(crypto.randomBytes(33).toString("base64"), "k1"));

    // Valid 64-hex, base64, and base64url all decode to 32 bytes
    assert.strictEqual(decodeKeyMaterial(KEY_V1_HEX, "k1").length, 32);
    assert.strictEqual(decodeKeyMaterial(KEY_V2_B64, "k2").length, 32);
    assert.strictEqual(decodeKeyMaterial(KEY_V3_B64URL, "k3").length, 32);

    const ring = loadCredentialKeyRingFromEnv({
      NODE_ENV: "production",
      CREDENTIAL_ENCRYPTION_ACTIVE_KEY_VERSION: "k2",
      CREDENTIAL_ENCRYPTION_KEYS: JSON.stringify({
        k1: KEY_V1_HEX,
        k2: KEY_V2_B64,
      }),
    });
    assert.strictEqual(ring.activeKeyVersion, "k2");
    assert.strictEqual(ring.keys.size, 2);
  });

  await t.test("3. AES-256-GCM round-trip, unique 12-byte IVs, and tamper/AAD/key-mismatch rejection", () => {
    const provider = createLocalCredentialCipherProvider(createKeyRingV1());
    const vault = createCredentialVault(provider);

    const payload = {
      refreshToken: "Atzr|secret-refresh-token-123",
      accessToken: "Atza|secret-access-token-456",
      sellingPartnerId: "A1SELLER",
    };

    const enc1 = vault.encryptForCredential({
      workspaceId: "ws_1",
      marketplaceAccountId: "acct_1",
      credentialVersion: 1,
      payload,
    });
    const enc2 = vault.encryptForCredential({
      workspaceId: "ws_1",
      marketplaceAccountId: "acct_1",
      credentialVersion: 1,
      payload,
    });

    assert.strictEqual(enc1.keyVersion, "k1");
    assert.notStrictEqual(enc1.encryptedPayload, enc2.encryptedPayload);

    const env1 = parseCredentialEnvelopeV1(enc1.encryptedPayload);
    const env2 = parseCredentialEnvelopeV1(enc2.encryptedPayload);
    assert.strictEqual(env1.v, 1);
    assert.strictEqual(env1.provider, "env-aes-256-gcm");
    assert.strictEqual(env1.alg, "AES-256-GCM");
    assert.strictEqual(env1.kid, "k1");
    assert.strictEqual(Buffer.from(env1.iv, "base64url").length, AES_256_GCM_IV_BYTES);
    assert.strictEqual(Buffer.from(env1.tag, "base64url").length, AES_256_GCM_TAG_BYTES);
    assert.notStrictEqual(env1.iv, env2.iv);

    const decrypted = vault.decryptCredentialRow({
      workspaceId: "ws_1",
      marketplaceAccountId: "acct_1",
      version: 1,
      keyVersion: "k1",
      encryptedPayload: enc1.encryptedPayload,
    });
    assert.deepStrictEqual(decrypted, payload);

    // Tampered ciphertext
    const ctBuf = Buffer.from(env1.ct, "base64url");
    ctBuf[0] ^= 0xff;
    assert.throws(
      () =>
        vault.decryptCredentialRow({
          workspaceId: "ws_1",
          marketplaceAccountId: "acct_1",
          version: 1,
          keyVersion: "k1",
          encryptedPayload: JSON.stringify({ ...env1, ct: ctBuf.toString("base64url") }),
        }),
      (err) => err instanceof CredentialVaultError && err.code === "VAULT_DECRYPT_FAILED"
    );

    // Tampered auth tag
    const tagBuf = Buffer.from(env1.tag, "base64url");
    tagBuf[0] ^= 0x01;
    assert.throws(
      () =>
        vault.decryptCredentialRow({
          workspaceId: "ws_1",
          marketplaceAccountId: "acct_1",
          version: 1,
          keyVersion: "k1",
          encryptedPayload: JSON.stringify({ ...env1, tag: tagBuf.toString("base64url") }),
        }),
      (err) => err instanceof CredentialVaultError && err.code === "VAULT_DECRYPT_FAILED"
    );

    // Tampered IV
    const ivBuf = Buffer.from(env1.iv, "base64url");
    ivBuf[0] ^= 0x01;
    assert.throws(
      () =>
        vault.decryptCredentialRow({
          workspaceId: "ws_1",
          marketplaceAccountId: "acct_1",
          version: 1,
          keyVersion: "k1",
          encryptedPayload: JSON.stringify({ ...env1, iv: ivBuf.toString("base64url") }),
        }),
      (err) => err instanceof CredentialVaultError && err.code === "VAULT_DECRYPT_FAILED"
    );

    // AAD mismatch across workspaceId, marketplaceAccountId, credentialVersion
    for (const wrongRow of [
      { workspaceId: "ws_2", marketplaceAccountId: "acct_1", version: 1 },
      { workspaceId: "ws_1", marketplaceAccountId: "acct_2", version: 1 },
      { workspaceId: "ws_1", marketplaceAccountId: "acct_1", version: 2 },
    ]) {
      assert.throws(
        () =>
          vault.decryptCredentialRow({
            ...wrongRow,
            keyVersion: "k1",
            encryptedPayload: enc1.encryptedPayload,
          }),
        (err) => err instanceof CredentialVaultError && err.code === "VAULT_DECRYPT_FAILED"
      );
    }

    // Row keyVersion vs envelope kid mismatch
    assert.throws(
      () =>
        vault.decryptCredentialRow({
          workspaceId: "ws_1",
          marketplaceAccountId: "acct_1",
          version: 1,
          keyVersion: "k2",
          encryptedPayload: enc1.encryptedPayload,
        }),
      (err) => err instanceof CredentialVaultError && err.code === "VAULT_KEY_VERSION_MISMATCH"
    );

    // Unknown key version in vault
    const wrongVault = createCredentialVault(
      createLocalCredentialCipherProvider(
        validateCredentialKeyRing({
          activeKeyVersion: "k9",
          rawKeys: { k9: KEY_V2_B64 },
        })
      )
    );
    assert.throws(
      () =>
        wrongVault.decryptCredentialRow({
          workspaceId: "ws_1",
          marketplaceAccountId: "acct_1",
          version: 1,
          keyVersion: "k1",
          encryptedPayload: enc1.encryptedPayload,
        }),
      (err) => err instanceof CredentialVaultError && err.code === "VAULT_UNKNOWN_KEY_VERSION"
    );

    // Malformed envelope
    for (const badEnv of ["", "{", JSON.stringify({ ...env1, v: 2 }), JSON.stringify({ ...env1, alg: "AES-128-GCM" })]) {
      assert.throws(
        () => parseCredentialEnvelopeV1(badEnv),
        (err) => err instanceof CredentialVaultError && err.code === "VAULT_INVALID_ENVELOPE"
      );
    }
  });

  await t.test("4. Service persists encrypted credentials with lock-derived nextVersion, fencing, rotation, and two-gate retirement", async (st) => {
    const { tenantContext: tenantA } = await mintTenantContextViaServerAuth(st, {
      userId: "usr_a",
      workspaceId: "ws_a",
      authUserId: "auth_a",
      email: "a@example.com",
    });
    const { tenantContext: tenantB } = await mintTenantContextViaServerAuth(st, {
      userId: "usr_b",
      workspaceId: "ws_b",
      authUserId: "auth_b",
      email: "b@example.com",
    });
    const { platformAdminContext: adminCtx } = await mintPlatformAdminContextViaServerAuth(st, {
      userId: "usr_admin",
      authUserId: "auth_admin",
    });

    let activeRing = createKeyRingV1();
    const { state, prismaMock } = createVaultPrismaMock({
      accounts: [
        {
          id: "acct_a",
          workspaceId: "ws_a",
          status: "CONNECTED",
          isActive: true,
          tokenRefreshLockOwner: "worker-1",
          tokenRefreshGeneration: 4,
          tokenRefreshLockedAt: new Date(),
        },
      ],
    });

    const restorePrisma = patchObjectMethods(prisma, prismaMock);
    try {
      const svc = createCredentialVaultServiceInternal({
        getCipherProvider: () => createLocalCredentialCipherProvider(activeRing),
      });

      const first = await svc.persistEncryptedCredentialForAccount(tenantA, {
        marketplaceAccountId: "acct_a",
        payload: { refreshToken: "rt_v1" },
      });
      assert.strictEqual(first.credential.version, 1);
      assert.strictEqual(first.credential.keyVersion, "k1");
      assert.strictEqual(first.credential.payloadRedacted, true);
      assert.strictEqual("encryptedPayload" in first.credential, false);

      // Decrypt raw stored row using AAD with version=1
      const vault1 = createCredentialVault(createLocalCredentialCipherProvider(activeRing));
      assert.deepStrictEqual(vault1.decryptCredentialRow(state.credentials[0]), {
        refreshToken: "rt_v1",
      });

      // Token refresh persistence fencing failure leaves credentials untouched
      await assert.rejects(
        () =>
          svc.completeEncryptedTokenRefreshPersistence(tenantA, {
            marketplaceAccountId: "acct_a",
            lockOwner: "worker-wrong",
            tokenRefreshGeneration: 4,
            payload: { refreshToken: "rt_should_not_persist" },
          }),
        (err) => err instanceof DomainConflictError && err.reason === "OAUTH_REFRESH_LOCK_LOST"
      );
      assert.strictEqual(state.credentials.length, 1);

      // Valid fenced token refresh creates version 2 & deactivates version 1
      const refreshed = await svc.completeEncryptedTokenRefreshPersistence(tenantA, {
        marketplaceAccountId: "acct_a",
        lockOwner: "worker-1",
        tokenRefreshGeneration: 4,
        payload: { refreshToken: "rt_v2" },
      });
      assert.strictEqual(refreshed.deactivatedCredentialCount, 1);
      assert.strictEqual(refreshed.credential.version, 2);
      assert.strictEqual(state.credentials[0].isActive, false);
      assert.ok(state.credentials[0].rotatedAt instanceof Date);
      assert.strictEqual(state.credentials[1].isActive, true);
      assert.deepStrictEqual(vault1.decryptCredentialRow(state.credentials[1]), {
        refreshToken: "rt_v2",
      });

      // Switch active key to k2 while keeping k1 in key ring
      activeRing = createKeyRingV1AndV2("k2");

      // Cross-tenant rotation rejected
      await assert.rejects(
        () => svc.reencryptCredentialWithActiveKey(tenantB, { credentialId: state.credentials[1].id }),
        (err) => err instanceof DomainNotFoundError
      );

      // Rotate active credential (version 2) from k1 -> k2
      const rot2 = await svc.reencryptCredentialWithActiveKey(tenantA, {
        credentialId: state.credentials[1].id,
      });
      assert.strictEqual(rot2.reencrypted, true);
      assert.strictEqual(rot2.alreadyActiveKeyVersion, false);
      assert.strictEqual(rot2.previousKeyVersion, "k1");
      assert.strictEqual(rot2.nextKeyVersion, "k2");
      assert.strictEqual(rot2.version, 2);
      assert.strictEqual(state.auditLogs.at(-1).action, PHASE_3_3_AUDIT_ACTIONS.CREDENTIAL_ENCRYPTION_KEY_ROTATED);

      // Idempotent repeat on already-k2 row
      const rot2Repeat = await svc.reencryptCredentialWithActiveKey(tenantA, {
        credentialId: state.credentials[1].id,
      });
      assert.strictEqual(rot2Repeat.reencrypted, false);
      assert.strictEqual(rot2Repeat.alreadyActiveKeyVersion, true);

      // Gate A blocks retirement because rotated row v1 still references k1
      const evalBlockedByDb = await svc.evaluateKeyVersionRetirementReadiness(adminCtx, {
        retiringKeyVersion: "k1",
        backupRetentionCleared: true,
        operatorSignOff: "ops@oms.local",
      });
      assert.strictEqual(evalBlockedByDb.eligibleToRetire, false);
      assert.strictEqual(evalBlockedByDb.databaseGatePassed, false);
      assert.strictEqual(evalBlockedByDb.counts.rotatedCount, 1);
      assert.strictEqual(evalBlockedByDb.counts.totalRemainingCount, 1);
      assert.strictEqual(evalBlockedByDb.automatedBackupInspectionSupported, false);

      // Rotate historical row v1 to k2 as well
      await svc.reencryptCredentialWithActiveKey(adminCtx, {
        credentialId: state.credentials[0].id,
      });

      // Gate B blocks when backupRetentionCleared=false or operatorSignOff missing
      const evalBlockedByBackup = await svc.evaluateKeyVersionRetirementReadiness(adminCtx, {
        retiringKeyVersion: "k1",
        backupRetentionCleared: false,
        operatorSignOff: "ops@oms.local",
      });
      assert.strictEqual(evalBlockedByBackup.databaseGatePassed, true);
      assert.strictEqual(evalBlockedByBackup.backupGatePassed, false);
      assert.strictEqual(evalBlockedByBackup.eligibleToRetire, false);

      // Both gates cleared -> eligibleToRetire=true
      const evalReady = await svc.evaluateKeyVersionRetirementReadiness(adminCtx, {
        retiringKeyVersion: "k1",
        backupRetentionCleared: true,
        operatorSignOff: "secops@oms.local",
      });
      assert.strictEqual(evalReady.databaseGatePassed, true);
      assert.strictEqual(evalReady.backupGatePassed, true);
      assert.strictEqual(evalReady.eligibleToRetire, true);
      assert.strictEqual(evalReady.automatedBackupInspectionSupported, false);

      // Cannot retire currently active key version k2
      const evalActive = await svc.evaluateKeyVersionRetirementReadiness(adminCtx, {
        retiringKeyVersion: "k2",
        backupRetentionCleared: true,
        operatorSignOff: "secops@oms.local",
      });
      assert.strictEqual(evalActive.eligibleToRetire, false);
    } finally {
      restorePrisma();
    }
  });

  await t.test("5. Audit/log redaction and error messages never leak secret material", async (st) => {
    const { tenantContext: auditCtx } = await mintTenantContextViaServerAuth(st, {
      userId: "usr_1",
      workspaceId: "ws_1",
    });
    const capturedAudit = [];
    const restoreAudit = patchObjectMethods(prisma.auditLog, {
      create: async ({ data }) => {
        capturedAudit.push(data);
        return { id: "aud_1", ...data };
      },
    });
    try {
      await logAuditEvent({
        workspaceId: "ws_1",
        actorId: "usr_1",
        action: "CREDENTIAL_TEST",
        resource: "MarketplaceCredential",
        metadata: {
          encryptedPayload: "secret-cipher",
          encryptionKey: KEY_V1_HEX,
          masterKey: "mk_secret",
          credentialEncryptionKeys: "{\"k1\":\"secret\"}",
          ciphertext: "abc",
          ct: "def",
          iv: "ghi",
          authTag: "jkl",
          tag: "mno",
          edek: "pqr",
          lwaRefreshToken: "Atzr|secret",
          appSecret: "app_sec",
          setCookie: "session=abc",
          safeField: "ok",
        },
      });
      const md = capturedAudit[0].metadata;
      for (const k of [
        "encryptedPayload",
        "encryptionKey",
        "masterKey",
        "credentialEncryptionKeys",
        "ciphertext",
        "ct",
        "iv",
        "authTag",
        "tag",
        "edek",
        "lwaRefreshToken",
        "appSecret",
        "setCookie",
      ]) {
        assert.strictEqual(md[k], "[REDACTED]", `${k} must be redacted`);
      }
      assert.strictEqual(md.safeField, "ok");

      const txAudit = [];
      await appendTransactionalAuditEvent(
        {
          auditLog: {
            create: async ({ data }) => {
              txAudit.push(data);
              return data;
            },
          },
        },
        {
          context: auditCtx,
          action: "CREDENTIAL_TEST_TX",
          resource: "MarketplaceCredential",
          resourceId: "cred_1",
          idempotencyKey: "cred_test_tx_1",
          metadata: {
            lwa_refresh_token: "Atzr|raw",
            app_secret: "raw_secret",
            cookie: "raw_cookie",
            keyVersion: "k1",
          },
        }
      );
      assert.strictEqual(txAudit[0].metadata.lwa_refresh_token, "[REDACTED]");
      assert.strictEqual(txAudit[0].metadata.app_secret, "[REDACTED]");
      assert.strictEqual(txAudit[0].metadata.cookie, "[REDACTED]");
      assert.strictEqual(txAudit[0].metadata.keyVersion, "k1");

      // Error message does not echo raw key material
      const fakeSecret = "super_secret_raw_key_material_0123456789";
      let thrownMsg = "";
      try {
        decodeKeyMaterial(fakeSecret, "k1");
      } catch (err) {
        thrownMsg = err instanceof Error ? err.message : String(err);
      }
      assert.strictEqual(thrownMsg.includes(fakeSecret), false);
    } finally {
      restoreAudit();
    }
  });

  await t.test("6. Authorization provenance & server-only export boundaries", async (st) => {
    const { tenantContext: tenantCtx } = await mintTenantContextViaServerAuth(st, {
      userId: "usr_1",
      workspaceId: "ws_1",
    });
    const { platformAdminContext: adminCtx } = await mintPlatformAdminContextViaServerAuth(st, {
      userId: "usr_admin",
    });

    let dbTouched = false;
    const restoreTx = patchObjectMethods(prisma, {
      $transaction: async () => {
        dbTouched = true;
        throw new Error("DB must not be touched for unauthorized context");
      },
    });
    const restoreCount = patchObjectMethods(prisma.marketplaceCredential, {
      count: async () => {
        dbTouched = true;
        throw new Error("DB must not be touched for unauthorized context");
      },
    });
    try {
      const forgedTenant = {
        kind: "TENANT",
        workspaceId: "ws_1",
        actorId: "usr_1",
        role: "BUSINESS_OWNER",
        source: "SESSION",
      };
      for (const badCtx of [null, undefined, forgedTenant, adminCtx]) {
        await assert.rejects(
          () =>
            persistEncryptedCredentialForAccount(badCtx, {
              marketplaceAccountId: "acct_1",
              payload: { refreshToken: "rt" },
            }),
          (err) => err instanceof ContextAuthorizationError
        );
        await assert.rejects(
          () =>
            completeEncryptedTokenRefreshPersistence(badCtx, {
              marketplaceAccountId: "acct_1",
              lockOwner: "w1",
              tokenRefreshGeneration: 1,
              payload: { refreshToken: "rt" },
            }),
          (err) => err instanceof ContextAuthorizationError
        );
      }

      await assert.rejects(
        () => reencryptCredentialWithActiveKey(forgedTenant, { credentialId: "cred_1" }),
        (err) => err instanceof ContextAuthorizationError
      );
      await assert.rejects(
        () =>
          evaluateKeyVersionRetirementReadiness(tenantCtx, {
            retiringKeyVersion: "k1",
            backupRetentionCleared: true,
            operatorSignOff: "ops",
          }),
        (err) => err instanceof ContextAuthorizationError
      );
      assert.strictEqual(dbTouched, false);
    } finally {
      restoreTx();
      restoreCount();
    }

    // Verify public package exports never expose raw crypto, decrypt, or internal factories
    const forbiddenExports = [
      "createCredentialVaultServiceInternal",
      "createEnvCredentialCipherProvider",
      "createLocalCredentialCipherProvider",
      "createCredentialVault",
      "decryptCredentialRow",
      "loadCredentialKeyRingFromEnv",
      "buildCredentialAadBytes",
    ];
    for (const name of forbiddenExports) {
      assert.strictEqual(name in dbModule, false, `@oms/database must not export ${name}`);
      assert.strictEqual(name in serverAuthModule, false, `@oms/database/server-auth must not export ${name}`);
    }

    // Verify subpath imports are blocked by package exports map
    for (const blockedSubpath of [
      "@oms/database/security/credential-vault.js",
      "@oms/database/dist/security/credential-vault.js",
      "@oms/database/services/credential-vault.service.js",
      "@oms/database/dist/services/credential-vault.service.js",
    ]) {
      await assert.rejects(
        () => import(blockedSubpath),
        (err) => err?.code === "ERR_PACKAGE_PATH_NOT_EXPORTED"
      );
    }
    assert.strictEqual(typeof createEnvCredentialCipherProvider, "function");
  });
});
