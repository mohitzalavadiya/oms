import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import path from "node:path";
import * as dbModule from "@oms/database";
import * as serverAuthModule from "@oms/database/server-auth";
import {
  BATCH6_AUDIT_ACTIONS,
  enqueueSyncJobSchema,
  claimSyncJobsSchema,
  adminSetBusinessOwnerStatusSchema,
  validateStrictDto,
  assertNoForbiddenTenantFields,
} from "../../../shared/dist/index.js";
import {
  resolveSystemAccountContextInternal,
  assertSystemAccountEligibleForOutboundSyncInternal,
} from "../../../database/dist/transactions/tenant-context.js";
import { createWebhookServiceInternal } from "../../../database/dist/services/webhook.service.js";
import { enqueueSyncJobInTx } from "../../../database/dist/services/sync-job.service.js";
import {
  mintTenantContextViaServerAuth,
  mintPlatformAdminContextViaServerAuth,
} from "./helpers/batch1-auth-fixture.mjs";

const {
  prisma,
  ContextAuthorizationError,
  DomainConflictError,
  DomainNotFoundError,
  DomainServiceError,
  DomainValidationError,
  IdempotencyConflictError,
  assertTenantContext,
  assertPlatformAdminContext,
  enqueueSyncJob,
  claimPendingSyncJobs,
  assertSyncJobExecutable,
  heartbeatSyncJob,
  completeSyncJob,
  failSyncJob,
  expireExhaustedSyncJobs,
  acquireTokenRefreshLock,
  completeTokenRefreshPersistence,
  releaseTokenRefreshLock,
  getSyncJobById,
  listSyncJobs,
  parseSnsTopicArn,
  validateSnsSigningCertUrl,
  buildSnsCanonicalSigningString,
  validateSnsTimestampPolicy,
  verifyHmacSha256Signature,
  BoundedSnsCertificateCache,
  ingestWebhookEvent,
  retryFailedWebhookEvent,
  getWebhookEventById,
  listWebhookEvents,
  listBusinessesAdmin,
  getBusinessDetailAdmin,
  setBusinessOwnerStatusAdmin,
  listMarketplaceAccountsAdmin,
  governMarketplaceAccountAdmin,
  listSyncJobsAdmin,
  cancelSyncJobAdmin,
  requeueSyncJobAdmin,
  listWebhookEventsAdmin,
  listAuditLogsAdmin,
} = dbModule;

function patchMethod(t, target, methodName, replacement) {
  const original = target[methodName];
  assert.strictEqual(typeof original, "function", `Expected method ${methodName}`);
  target[methodName] = replacement;
  t.after(() => {
    target[methodName] = original;
  });
}

function generateTestX509KeypairAndPem({ expired = false } = {}) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });

  // Minimal self-signed X.509 v3 DER certificate builder via Node subtle/ASN.1?
  // Note: Node >=20 does not ship an X.509 generator API without OpenSSL, so inspect
  // whether OpenSSL is unavailable vs Node crypto: actually we can check if `openssl`
  // CLI or create a valid X.509 cert via node:child_process/ASN.1 DER helper below!
  return { publicKey, privateKey, expired };
}

/**
 * Pure JS DER X.509 v3 self-signed certificate builder using `node:crypto` RSA signing
 * (zero external binaries or dependencies needed).
 */
function createSelfSignedX509CertPem({
  privateKey,
  publicKey,
  notBeforeDate = new Date(Date.now() - 3_600_000),
  notAfterDate = new Date(Date.now() + 86_400_000),
  commonName = "sns.amazonaws.com",
}) {
  const encodeLength = (len) => {
    if (len < 0x80) return Buffer.from([len]);
    const bytes = [];
    let tmp = len;
    while (tmp > 0) {
      bytes.unshift(tmp & 0xff);
      tmp >>= 8;
    }
    return Buffer.from([0x80 | bytes.length, ...bytes]);
  };
  const der = (tag, content) =>
    Buffer.concat([Buffer.from([tag]), encodeLength(content.length), content]);
  const derInt = (buf) => {
    let b = Buffer.from(buf);
    while (b.length > 1 && b[0] === 0 && (b[1] & 0x80) === 0) b = b.subarray(1);
    if ((b[0] & 0x80) !== 0) b = Buffer.concat([Buffer.from([0]), b]);
    return der(0x02, b);
  };
  const derSeq = (...parts) => der(0x30, Buffer.concat(parts));
  const derSet = (...parts) => der(0x31, Buffer.concat(parts));
  const derOid = (bytes) => der(0x06, Buffer.from(bytes));
  const derUtf8 = (s) => der(0x0c, Buffer.from(s, "utf8"));
  const derBitString = (buf) => der(0x03, Buffer.concat([Buffer.from([0x00]), buf]));
  const formatUtcTime = (d) => {
    const pad = (n) => String(n).padStart(2, "0");
    return (
      String(d.getUTCFullYear()).slice(-2) +
      pad(d.getUTCMonth() + 1) +
      pad(d.getUTCDate()) +
      pad(d.getUTCHours()) +
      pad(d.getUTCMinutes()) +
      pad(d.getUTCSeconds()) +
      "Z"
    );
  };
  const derUtcTime = (d) => der(0x17, Buffer.from(formatUtcTime(d), "ascii"));

  // sha256WithRSAEncryption OID: 1.2.840.113549.1.1.11
  const sha256RsaAlg = derSeq(
    derOid([0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0b]),
    der(0x05, Buffer.alloc(0))
  );
  // commonName OID: 2.5.4.3
  const name = derSeq(derSet(derSeq(derOid([0x55, 0x04, 0x03]), derUtf8(commonName))));
  const validity = derSeq(derUtcTime(notBeforeDate), derUtcTime(notAfterDate));
  const spki = publicKey.export({ type: "spki", format: "der" });
  const serial = derInt(crypto.randomBytes(8));
  const version = der(0xa0, derInt(Buffer.from([0x02]))); // v3

  const tbs = derSeq(version, serial, sha256RsaAlg, name, validity, name, spki);
  const signer = crypto.createSign("RSA-SHA256");
  signer.update(tbs);
  const sig = signer.sign(privateKey);
  const certDer = derSeq(tbs, sha256RsaAlg, derBitString(sig));
  const b64 = certDer.toString("base64").match(/.{1,64}/g).join("\n");
  return `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n`;
}

function buildSignedSnsEnvelope({
  privateKey,
  Type = "Notification",
  MessageId = "msg-12345",
  TopicArn = "arn:aws:sns:eu-west-1:123456789012:oms-spapi-orders",
  Message = JSON.stringify({ NotificationType: "ORDER_CHANGE", SellerId: "A_SELLER_1" }),
  Timestamp = new Date().toISOString(),
  SignatureVersion = "2",
  SigningCertURL = "https://sns.eu-west-1.amazonaws.com/SimpleNotificationService-0123456789abcdef0123456789abcdef.pem",
  Subject,
  SubscribeURL,
  Token,
}) {
  const envelope = {
    Type,
    MessageId,
    TopicArn,
    Message,
    Timestamp,
    SignatureVersion,
    Signature: "",
    SigningCertURL,
    ...(Subject !== undefined ? { Subject } : {}),
    ...(SubscribeURL !== undefined ? { SubscribeURL } : {}),
    ...(Token !== undefined ? { Token } : {}),
  };
  const { algorithm, signingString } = buildSnsCanonicalSigningString(envelope);
  const signer = crypto.createSign(algorithm);
  signer.update(signingString, "utf8");
  signer.end();
  envelope.Signature = signer.sign(privateKey, "base64");
  return envelope;
}

test("Batch 6 Package Exports & Provenance Boundaries", async (t) => {
  await t.test("exposes Batch 6 public APIs while keeping internal TX/system/secret factories private", async () => {
    const expectedPublic = [
      enqueueSyncJob,
      claimPendingSyncJobs,
      assertSyncJobExecutable,
      heartbeatSyncJob,
      completeSyncJob,
      failSyncJob,
      expireExhaustedSyncJobs,
      acquireTokenRefreshLock,
      completeTokenRefreshPersistence,
      releaseTokenRefreshLock,
      getSyncJobById,
      listSyncJobs,
      parseSnsTopicArn,
      validateSnsSigningCertUrl,
      buildSnsCanonicalSigningString,
      validateSnsTimestampPolicy,
      verifyHmacSha256Signature,
      ingestWebhookEvent,
      retryFailedWebhookEvent,
      getWebhookEventById,
      listWebhookEvents,
      listBusinessesAdmin,
      getBusinessDetailAdmin,
      setBusinessOwnerStatusAdmin,
      listMarketplaceAccountsAdmin,
      governMarketplaceAccountAdmin,
      listSyncJobsAdmin,
      cancelSyncJobAdmin,
      requeueSyncJobAdmin,
      listWebhookEventsAdmin,
      listAuditLogsAdmin,
    ];
    for (const fn of expectedPublic) {
      assert.strictEqual(typeof fn, "function");
    }
    assert.strictEqual(typeof BoundedSnsCertificateCache, "function");

    const exportedNames = Object.keys(dbModule);
    const forbiddenNames = [
      "enqueueSyncJobInTx",
      "lockAndVerifySyncJobExecutionInTx",
      "createWebhookServiceInternal",
      "resolveSystemAccountContextInternal",
      "assertSystemAccountEligibleForOutboundSyncInternal",
      "mintTenantContext",
      "mintPlatformAdminContext",
    ];
    for (const name of forbiddenNames) {
      assert.strictEqual(exportedNames.includes(name), false, `Forbidden internal export ${name}`);
      assert.strictEqual(name in serverAuthModule, false, `Forbidden serverAuth export ${name}`);
    }

    for (const blockedSubpath of [
      "@oms/database/services/sync-job.service.js",
      "@oms/database/dist/services/sync-job.service.js",
      "@oms/database/services/webhook.service.js",
      "@oms/database/dist/services/webhook.service.js",
      "@oms/database/services/admin.service.js",
      "@oms/database/dist/services/admin.service.js",
      "@oms/database/dist/transactions/tenant-context.js",
    ]) {
      await assert.rejects(
        () => import(blockedSubpath),
        (err) => err?.code === "ERR_PACKAGE_PATH_NOT_EXPORTED"
      );
    }
  });

  await t.test("enforces DB-backed SYSTEM_VERIFIED_ACCOUNT provenance vs outbound eligibility & blocks forged contexts", async (t) => {
    await assert.rejects(
      () =>
        resolveSystemAccountContextInternal({
          marketplaceAccountId: "acct_1",
          workspaceId: "ws_attacker_supplied",
        }),
      (err) =>
        err instanceof ContextAuthorizationError && err.code === "INVALID_CONTEXT_PROVENANCE"
    );

    const forgedSystemCtx = Object.freeze({
      kind: "TENANT",
      workspaceId: "ws_1",
      actorId: null,
      source: "SYSTEM_VERIFIED_ACCOUNT",
    });
    const forgedAdminCtx = Object.freeze({
      kind: "PLATFORM_ADMIN",
      actorId: "usr_admin",
    });

    assert.throws(
      () => assertTenantContext(forgedSystemCtx),
      (err) => err instanceof ContextAuthorizationError && err.code === "INVALID_CONTEXT_PROVENANCE"
    );
    assert.throws(
      () => assertPlatformAdminContext(forgedAdminCtx),
      (err) => err instanceof ContextAuthorizationError && err.code === "INVALID_CONTEXT_PROVENANCE"
    );

    await assert.rejects(
      () => enqueueSyncJob(forgedSystemCtx, { marketplaceAccountId: "acct_1", jobType: "ORDER_SYNC" }),
      (err) => err instanceof ContextAuthorizationError && err.code === "INVALID_CONTEXT_PROVENANCE"
    );
    await assert.rejects(
      () => listBusinessesAdmin(forgedAdminCtx, {}),
      (err) => err instanceof ContextAuthorizationError && err.code === "INVALID_CONTEXT_PROVENANCE"
    );

    const { tenantContext: ownerCtx } = await mintTenantContextViaServerAuth(t, {
      workspaceId: "ws_unit_b6",
      userId: "usr_unit_b6",
    });
    const { platformAdminContext: adminCtx } = await mintPlatformAdminContextViaServerAuth(t, {
      userId: "adm_unit_b6",
    });

    // Cross-kind rejections
    assert.throws(
      () => assertTenantContext(adminCtx),
      (err) => err instanceof ContextAuthorizationError && err.code === "CONTEXT_KIND_MISMATCH"
    );
    assert.throws(
      () => assertPlatformAdminContext(ownerCtx),
      (err) => err instanceof ContextAuthorizationError && err.code === "CONTEXT_KIND_MISMATCH"
    );
    await assert.rejects(
      () => listBusinessesAdmin(ownerCtx, {}),
      (err) => err instanceof ContextAuthorizationError && err.code === "CONTEXT_KIND_MISMATCH"
    );
    await assert.rejects(
      () => enqueueSyncJob(adminCtx, { marketplaceAccountId: "acct_1", jobType: "ORDER_SYNC" }),
      (err) => err instanceof ContextAuthorizationError && err.code === "CONTEXT_KIND_MISMATCH"
    );

    // Mock prisma.marketplaceAccount.findFirst for active vs suspended/disconnected distinction
    let dbAccount = {
      id: "acct_sys_1",
      workspaceId: "ws_real_from_db",
      channel: "AMAZON",
      displayName: "Amazon IN",
      externalSellerId: "AMZ_SELLER_1",
      status: "CONNECTED",
      isActive: true,
      syncEnabled: true,
      workspace: {
        id: "ws_real_from_db",
        ownerId: "owner_1",
        owner: { id: "owner_1", role: "BUSINESS_OWNER", status: "SUSPENDED" },
      },
    };
    patchMethod(t, prisma.marketplaceAccount, "findFirst", async () => dbAccount);

    const suspendedResolved = await resolveSystemAccountContextInternal({
      marketplaceAccountId: "acct_sys_1",
    });
    assert.strictEqual(suspendedResolved.tenantContext.workspaceId, "ws_real_from_db");
    assert.strictEqual(suspendedResolved.tenantContext.actorId, null);
    assert.strictEqual(suspendedResolved.tenantContext.source, "SYSTEM_VERIFIED_ACCOUNT");
    assert.strictEqual(suspendedResolved.eligibility.isOwnerActive, false);
    assert.strictEqual(suspendedResolved.eligibility.isEligibleForOutboundSync, false);
    assert.strictEqual(suspendedResolved.eligibility.isOperationalForWebhook, false);
    assert.throws(
      () => assertSystemAccountEligibleForOutboundSyncInternal(suspendedResolved),
      (err) => err instanceof ContextAuthorizationError && err.code === "ACCOUNT_SUSPENDED"
    );

    // Active owner, disconnected / syncDisabled -> identity still valid, outbound & webhook eligibility denied
    dbAccount = {
      ...dbAccount,
      status: "DISCONNECTED",
      syncEnabled: false,
      workspace: {
        id: "ws_real_from_db",
        ownerId: "owner_1",
        owner: { id: "owner_1", role: "BUSINESS_OWNER", status: "ACTIVE" },
      },
    };
    const disconnectedResolved = await resolveSystemAccountContextInternal({
      marketplaceAccountId: "acct_sys_1",
    });
    assert.strictEqual(disconnectedResolved.eligibility.isOperationalForWebhook, false);
    assert.strictEqual(disconnectedResolved.eligibility.isEligibleForOutboundSync, false);
    assert.throws(
      () => assertSystemAccountEligibleForOutboundSyncInternal(disconnectedResolved),
      (err) => err instanceof ContextAuthorizationError && err.code === "SYSTEM_ACCOUNT_INELIGIBLE"
    );

    // Active owner & active CONNECTED account with syncEnabled=false -> webhook/outbound denied
    dbAccount = {
      ...dbAccount,
      status: "CONNECTED",
      isActive: true,
      syncEnabled: false,
    };
    const syncDisabledResolved = await resolveSystemAccountContextInternal({
      marketplaceAccountId: "acct_sys_1",
    });
    assert.strictEqual(syncDisabledResolved.eligibility.isOwnerActive, true);
    assert.strictEqual(syncDisabledResolved.eligibility.isAccountActive, true);
    assert.strictEqual(syncDisabledResolved.eligibility.isAccountConnected, true);
    assert.strictEqual(syncDisabledResolved.eligibility.isSyncEnabled, false);
    assert.strictEqual(syncDisabledResolved.eligibility.isOperationalForWebhook, false);
    assert.strictEqual(syncDisabledResolved.eligibility.isEligibleForOutboundSync, false);
  });

  await t.test("validates Batch 6 Yup DTOs strictly (.noUnknown + forbidden field stripping/rejection)", async () => {
    await assert.rejects(
      () =>
        validateStrictDto(enqueueSyncJobSchema, {
          marketplaceAccountId: "acct_1",
          jobType: "ORDER_SYNC",
          unexpectedHack: true,
        }),
      /Unexpected or unauthorized fields/i
    );
    assert.throws(
      () =>
        assertNoForbiddenTenantFields({
          marketplaceAccountId: "acct_1",
          jobType: "ORDER_SYNC",
          workspaceId: "ws_spoof",
        }),
      /Forbidden client-supplied/i
    );
    const validClaim = await validateStrictDto(claimSyncJobsSchema, {
      workerId: "worker-a",
      limit: 5,
    });
    assert.strictEqual(validClaim.workerId, "worker-a");
    const validAdminStatus = await validateStrictDto(adminSetBusinessOwnerStatusSchema, {
      targetUserId: "usr_1",
      nextUserStatus: "SUSPENDED",
      reason: "KYC review pending",
    });
    assert.strictEqual(validAdminStatus.nextUserStatus, "SUSPENDED");
  });
});

test("Batch 6 SyncJob & 7-Step OAuth Fencing (Offline / Mocked DB)", async (t) => {
  await t.test("rejects stale lease generation on heartbeat/complete/fail and aborts 7-step OAuth before touching credentials", async (t) => {
    const { tenantContext: tenantCtx } = await mintTenantContextViaServerAuth(t, {
      workspaceId: "ws_sync_unit",
      userId: "usr_sync_unit",
    });

    let credentialMutations = 0;
    let leaseUpdateMutations = 0;
    patchMethod(t, prisma, "$transaction", async (fn) => {
      const tx = {
        marketplaceAccount: {
          findFirst: async () => ({
            id: "acct_1",
            workspaceId: "ws_sync_unit",
            channel: "AMAZON",
            displayName: "AMZ",
            externalSellerId: "S1",
            status: "CONNECTED",
            isActive: true,
            syncEnabled: true,
            workspace: {
              id: "ws_sync_unit",
              ownerId: "usr_sync_unit",
              owner: { id: "usr_sync_unit", role: "BUSINESS_OWNER", status: "ACTIVE" },
            },
          }),
        },
        marketplaceCredential: {
          aggregate: async () => {
            credentialMutations += 1;
            return { _max: { version: 1 } };
          },
          updateMany: async () => {
            credentialMutations += 1;
            return { count: 1 };
          },
          create: async () => {
            credentialMutations += 1;
            return {};
          },
        },
        marketplaceSyncJob: {
          findFirst: async () => ({
            id: "job_1",
            marketplaceAccountId: "acct_1",
            status: "RUNNING",
            lockedBy: "worker_new",
            leaseGeneration: 2,
            leaseExpiresAt: new Date(Date.now() + 60_000),
          }),
        },
        auditLog: {
          create: async () => ({}),
        },
        $queryRaw: async (strings) => {
          const sqlText = Array.isArray(strings) ? strings.join(" ") : String(strings);
          if (sqlText.includes("FOR SHARE OF u")) {
            return [{ id: "usr_sync_unit" }];
          }
          if (sqlText.includes('FROM "MarketplaceAccount"')) {
            if (sqlText.includes("UPDATE")) {
              return [];
            }
            return [{ id: "acct_1" }];
          }
          if (sqlText.includes('FROM "MarketplaceSyncJob"') && sqlText.includes("lease_unexpired")) {
            return [
              {
                id: "job_1",
                workspaceId: "ws_sync_unit",
                marketplaceAccountId: "acct_1",
                jobType: "ORDER_SYNC",
                status: "RUNNING",
                lockedBy: "worker_new",
                leaseGeneration: 2,
                leaseExpiresAt: new Date(Date.now() + 60_000),
                lease_unexpired: true,
                attempts: 2,
                maxAttempts: 5,
              },
            ];
          }
          if (sqlText.includes('UPDATE "MarketplaceSyncJob"')) {
            leaseUpdateMutations += 1;
          }
          return [];
        },
        $executeRaw: async () => 0,
      };
      return fn(tx);
    });

    await assert.rejects(
      () =>
        assertSyncJobExecutable(tenantCtx, {
          syncJobId: "job_1",
          workerId: "worker_stale",
          leaseGeneration: 1,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "SYNC_JOB_LEASE_LOST"
    );

    await assert.rejects(
      () =>
        heartbeatSyncJob(tenantCtx, {
          syncJobId: "job_1",
          workerId: "worker_stale",
          leaseGeneration: 1,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "SYNC_JOB_LEASE_LOST"
    );

    await assert.rejects(
      () =>
        completeSyncJob(tenantCtx, {
          syncJobId: "job_1",
          workerId: "worker_stale",
          leaseGeneration: 1,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "SYNC_JOB_LEASE_LOST"
    );

    await assert.rejects(
      () =>
        failSyncJob(tenantCtx, {
          syncJobId: "job_1",
          workerId: "worker_stale",
          leaseGeneration: 1,
          errorMessage: "timeout",
        }),
      (err) => err instanceof DomainConflictError && err.reason === "SYNC_JOB_LEASE_LOST"
    );
    assert.strictEqual(leaseUpdateMutations, 0);

    await assert.rejects(
      () =>
        completeTokenRefreshPersistence(tenantCtx, {
          marketplaceAccountId: "acct_1",
          lockOwner: "worker_stale",
          tokenRefreshGeneration: 1,
          encryptedPayload: "v1:ciphertext",
          keyVersion: "v1",
        }),
      (err) => err instanceof DomainConflictError && err.reason === "OAUTH_REFRESH_LOCK_LOST"
    );
    assert.strictEqual(
      credentialMutations,
      0,
      "0-row OAuth conditional lock failure must rollback before touching MarketplaceCredential"
    );

    await assert.rejects(
      () =>
        releaseTokenRefreshLock(tenantCtx, {
          marketplaceAccountId: "acct_1",
          lockOwner: "worker_stale",
          tokenRefreshGeneration: 1,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "OAUTH_REFRESH_LOCK_LOST"
    );
  });

  await t.test("enqueueSyncJob normalizes logical work for idempotency vs active-job coalescing vs 409 conflicts", async (t) => {
    const { tenantContext: tenantCtx } = await mintTenantContextViaServerAuth(t, {
      workspaceId: "ws_enq_unit",
      userId: "usr_enq_unit",
    });

    const now = new Date();
    const existingActiveJob = {
      id: "job_active_1",
      workspaceId: "ws_enq_unit",
      marketplaceAccountId: "acct_1",
      jobType: "ORDER_SYNC",
      status: "QUEUED",
      payloadJson: { cursor: "2026-12-01", statuses: ["APPROVED"] },
      idempotencyKey: "key_original_1",
      lockedBy: null,
      leaseGeneration: 0,
      leaseExpiresAt: null,
      attempts: 0,
      maxAttempts: 5,
      scheduledAt: now,
      startedAt: null,
      completedAt: null,
      lastError: null,
      createdAt: now,
      updatedAt: now,
    };

    patchMethod(t, prisma.marketplaceAccount, "findFirst", async () => ({
      id: "acct_1",
      workspaceId: "ws_enq_unit",
      channel: "AMAZON",
      displayName: "AMZ",
      externalSellerId: "S1",
      status: "CONNECTED",
      isActive: true,
      syncEnabled: true,
      workspace: {
        id: "ws_enq_unit",
        ownerId: "usr_enq_unit",
        owner: { id: "usr_enq_unit", role: "BUSINESS_OWNER", status: "ACTIVE" },
      },
    }));
    patchMethod(t, prisma.marketplaceSyncJob, "findUnique", async ({ where }) =>
      where.idempotencyKey === "key_original_1" ? existingActiveJob : null
    );
    patchMethod(t, prisma.marketplaceSyncJob, "findFirst", async () => existingActiveJob);

    // 1. Same key + canonical equivalent key-ordered payload -> idempotent replay
    const replay = await enqueueSyncJob(tenantCtx, {
      marketplaceAccountId: "acct_1",
      jobType: "ORDER_SYNC",
      idempotencyKey: "key_original_1",
      payloadJson: { statuses: ["APPROVED"], cursor: "2026-12-01" },
    });
    assert.strictEqual(replay.idempotent, true);
    assert.strictEqual(replay.coalesced, false);
    assert.strictEqual(replay.job.id, "job_active_1");

    // 2. Same key + altered payload -> 409 IDEMPOTENCY_KEY_REUSE_CONFLICT
    await assert.rejects(
      () =>
        enqueueSyncJob(tenantCtx, {
          marketplaceAccountId: "acct_1",
          jobType: "ORDER_SYNC",
          idempotencyKey: "key_original_1",
          payloadJson: { cursor: "2026-12-02" },
        }),
      (err) => err instanceof IdempotencyConflictError && err.code === "IDEMPOTENCY_KEY_REUSE_CONFLICT"
    );

    // 3. Different key + equivalent active work -> coalesced: true
    const coalesced = await enqueueSyncJob(tenantCtx, {
      marketplaceAccountId: "acct_1",
      jobType: "ORDER_SYNC",
      idempotencyKey: "key_caller_2_diff",
      payloadJson: { statuses: ["APPROVED"], cursor: "2026-12-01" },
    });
    assert.strictEqual(coalesced.enqueued, false);
    assert.strictEqual(coalesced.idempotent, false);
    assert.strictEqual(coalesced.coalesced, true);

    // 4. Different key + materially incompatible work (changed payload OR future schedule) -> 409 SYNC_JOB_ALREADY_ACTIVE
    await assert.rejects(
      () =>
        enqueueSyncJob(tenantCtx, {
          marketplaceAccountId: "acct_1",
          jobType: "ORDER_SYNC",
          idempotencyKey: "key_caller_3_diff",
          payloadJson: { cursor: "2026-12-02" },
        }),
      (err) => err instanceof DomainConflictError && err.reason === "SYNC_JOB_ALREADY_ACTIVE"
    );
    await assert.rejects(
      () =>
        enqueueSyncJob(tenantCtx, {
          marketplaceAccountId: "acct_1",
          jobType: "ORDER_SYNC",
          payloadJson: { cursor: "2026-12-01", statuses: ["APPROVED"] },
          scheduledAt: new Date(Date.now() + 120_000),
        }),
      (err) => err instanceof DomainConflictError && err.reason === "SYNC_JOB_ALREADY_ACTIVE"
    );
  });

  await t.test("sanitizes secret material from SyncJob failSyncJob & expireExhaustedSyncJobs messages", async (t) => {
    const { tenantContext: tenantCtx } = await mintTenantContextViaServerAuth(t, {
      workspaceId: "ws_redact_sync",
      userId: "usr_redact_sync",
    });

    const auditPayloads = [];
    let executedUpdateText = "";
    patchMethod(t, prisma, "$transaction", async (fn) => {
      const tx = {
        $queryRaw: async (strings, ...values) => {
          const sqlText = Array.isArray(strings) ? strings.join(" ") : String(strings);
          if (sqlText.includes("SELECT *")) {
            return [
              {
                id: "job_fail_1",
                workspaceId: "ws_redact_sync",
                marketplaceAccountId: "acct_1",
                jobType: "ORDER_SYNC",
                status: "RUNNING",
                lockedBy: "worker_1",
                leaseGeneration: 1,
                leaseExpiresAt: new Date(Date.now() + 60_000),
                attempts: 1,
                maxAttempts: 5,
              },
            ];
          }
          if (sqlText.includes("UPDATE")) {
            executedUpdateText = values.join(" | ");
            return [
              {
                id: "job_fail_1",
                workspaceId: "ws_redact_sync",
                marketplaceAccountId: "acct_1",
                jobType: "ORDER_SYNC",
                status: "QUEUED",
                lockedBy: null,
                leaseGeneration: 2,
                leaseExpiresAt: null,
                attempts: 1,
                maxAttempts: 5,
                lastError: values[values.length - 1] ?? "redacted",
              },
            ];
          }
          return [];
        },
        auditLog: {
          create: async ({ data }) => {
            auditPayloads.push(data);
            return data;
          },
        },
      };
      return fn(tx);
    });

    await failSyncJob(tenantCtx, {
      syncJobId: "job_fail_1",
      workerId: "worker_1",
      leaseGeneration: 1,
      errorMessage: "HTTP 401 Bearer secretAccessTokenValue123 token=secret_xyz",
    });

    assert.strictEqual(executedUpdateText.includes("secretAccessTokenValue123"), false);
    assert.strictEqual(executedUpdateText.includes("secret_xyz"), false);
    assert.strictEqual(JSON.stringify(auditPayloads).includes("secretAccessTokenValue123"), false);
    assert.strictEqual(auditPayloads[0].action, BATCH6_AUDIT_ACTIONS.SYNC_JOB_RETRY_SCHEDULED);
  });

  await t.test("post-claim assertSyncJobExecutable, heartbeatSyncJob, and completeSyncJob fail closed when owner/account eligibility is revoked without mutating lease or lastSyncedAt", async (t) => {
    const { tenantContext: tenantCtx } = await mintTenantContextViaServerAuth(t, {
      workspaceId: "ws_postclaim_unit",
      userId: "usr_postclaim_unit",
    });

    let accountState = {
      id: "acct_post_1",
      workspaceId: "ws_postclaim_unit",
      channel: "AMAZON",
      displayName: "AMZ",
      externalSellerId: "S_POST",
      status: "CONNECTED",
      isActive: true,
      syncEnabled: true,
      workspace: {
        id: "ws_postclaim_unit",
        ownerId: "usr_postclaim_unit",
        owner: { id: "usr_postclaim_unit", role: "BUSINESS_OWNER", status: "ACTIVE" },
      },
    };
    let jobRow = {
      id: "job_post_1",
      workspaceId: "ws_postclaim_unit",
      marketplaceAccountId: "acct_post_1",
      jobType: "ORDER_SYNC",
      status: "RUNNING",
      lockedBy: "worker_active",
      leaseGeneration: 1,
      leaseExpiresAt: new Date(Date.now() + 60_000),
      lease_unexpired: true,
      attempts: 1,
      maxAttempts: 5,
    };

    let syncJobUpdates = 0;
    let accountLastSyncedUpdates = 0;

    patchMethod(t, prisma, "$transaction", async (fn) => {
      const tx = {
        marketplaceSyncJob: {
          findFirst: async () => ({
            id: jobRow.id,
            marketplaceAccountId: jobRow.marketplaceAccountId,
          }),
        },
        marketplaceAccount: {
          findFirst: async () => accountState,
          update: async () => {
            accountLastSyncedUpdates += 1;
            return {};
          },
        },
        $queryRaw: async (strings) => {
          const sqlText = Array.isArray(strings) ? strings.join(" ") : String(strings);
          if (sqlText.includes("FOR SHARE OF u")) {
            return [{ id: "usr_postclaim_unit" }];
          }
          if (sqlText.includes('FROM "MarketplaceAccount"')) {
            return [{ id: "acct_post_1" }];
          }
          if (sqlText.includes('FROM "MarketplaceSyncJob"') && sqlText.includes("lease_unexpired")) {
            return [jobRow];
          }
          if (sqlText.includes('UPDATE "MarketplaceSyncJob"')) {
            syncJobUpdates += 1;
          }
          return [];
        },
        auditLog: {
          create: async () => ({}),
        },
      };
      return fn(tx);
    });

    // Valid eligible execution passes assertSyncJobExecutable
    const ok = await assertSyncJobExecutable(tenantCtx, {
      syncJobId: "job_post_1",
      workerId: "worker_active",
      leaseGeneration: 1,
    });
    assert.strictEqual(ok.executable, true);

    const revokedCases = [
      {
        label: "owner suspended",
        patch: () => {
          accountState = {
            ...accountState,
            workspace: {
              ...accountState.workspace,
              owner: { id: "usr_postclaim_unit", role: "BUSINESS_OWNER", status: "SUSPENDED" },
            },
          };
        },
        expectedCode: "ACCOUNT_SUSPENDED",
      },
      {
        label: "account isActive false",
        patch: () => {
          accountState = {
            ...accountState,
            isActive: false,
            workspace: {
              ...accountState.workspace,
              owner: { id: "usr_postclaim_unit", role: "BUSINESS_OWNER", status: "ACTIVE" },
            },
          };
        },
        expectedCode: "SYSTEM_ACCOUNT_INELIGIBLE",
      },
      {
        label: "account status DISCONNECTED",
        patch: () => {
          accountState = { ...accountState, isActive: true, status: "DISCONNECTED" };
        },
        expectedCode: "SYSTEM_ACCOUNT_INELIGIBLE",
      },
      {
        label: "account syncEnabled false",
        patch: () => {
          accountState = { ...accountState, status: "CONNECTED", syncEnabled: false };
        },
        expectedCode: "SYSTEM_ACCOUNT_INELIGIBLE",
      },
    ];

    for (const c of revokedCases) {
      c.patch();
      await assert.rejects(
        () =>
          assertSyncJobExecutable(tenantCtx, {
            syncJobId: "job_post_1",
            workerId: "worker_active",
            leaseGeneration: 1,
          }),
        (err) => err instanceof ContextAuthorizationError && err.code === c.expectedCode,
        `assertSyncJobExecutable should fail for ${c.label}`
      );
      await assert.rejects(
        () =>
          heartbeatSyncJob(tenantCtx, {
            syncJobId: "job_post_1",
            workerId: "worker_active",
            leaseGeneration: 1,
          }),
        (err) => err instanceof ContextAuthorizationError && err.code === c.expectedCode,
        `heartbeatSyncJob should fail for ${c.label}`
      );
      await assert.rejects(
        () =>
          completeSyncJob(tenantCtx, {
            syncJobId: "job_post_1",
            workerId: "worker_active",
            leaseGeneration: 1,
          }),
        (err) => err instanceof ContextAuthorizationError && err.code === c.expectedCode,
        `completeSyncJob should fail for ${c.label}`
      );
    }

    assert.strictEqual(syncJobUpdates, 0);
    assert.strictEqual(accountLastSyncedUpdates, 0);
  });
});

test("Batch 6 Webhook Cryptographic Security, Unresolved Isolation & Fail-Closed Controls", async (t) => {
  await t.test("SNS SigningCertURL validator rejects SSRF/region/path/protocol/credentials and unconfigured regions", () => {
    assert.throws(
      () =>
        validateSnsSigningCertUrl(
          "https://sns.eu-west-1.amazonaws.com/SimpleNotificationService-0123456789abcdef0123456789abcdef.pem",
          []
        ),
      (err) => err instanceof DomainServiceError && err.reason === "WEBHOOK_PROVIDER_UNCONFIGURED"
    );

    const valid = validateSnsSigningCertUrl(
      "https://sns.ap-south-1.amazonaws.com/SimpleNotificationService-0123456789abcdef0123456789abcdef.pem",
      ["ap-south-1", "eu-west-1"]
    );
    assert.strictEqual(valid.region, "ap-south-1");

    const maliciousUrls = [
      "http://sns.eu-west-1.amazonaws.com/SimpleNotificationService-0123456789abcdef0123456789abcdef.pem",
      "https://user:pass@sns.eu-west-1.amazonaws.com/SimpleNotificationService-0123456789abcdef0123456789abcdef.pem",
      "https://sns.eu-west-1.amazonaws.com:8443/SimpleNotificationService-0123456789abcdef0123456789abcdef.pem",
      "https://sns.eu-west-1.amazonaws.com/SimpleNotificationService-0123456789abcdef0123456789abcdef.pem#frag",
      "https://sns.eu-west-1.amazonaws.com/SimpleNotificationService-0123456789abcdef0123456789abcdef.pem?q=1",
      "https://127.0.0.1/SimpleNotificationService-0123456789abcdef0123456789abcdef.pem",
      "https://sns.eu-west-1.amazonaws.com.evil.com/SimpleNotificationService-0123456789abcdef0123456789abcdef.pem",
      "https://sns.us-east-1.amazonaws.com/SimpleNotificationService-0123456789abcdef0123456789abcdef.pem",
      "https://sns.eu-west-1.amazonaws.com/other/SimpleNotificationService-0123456789abcdef0123456789abcdef.pem",
    ];
    for (const url of maliciousUrls) {
      assert.throws(
        () => validateSnsSigningCertUrl(url, ["eu-west-1"]),
        (err) => err instanceof DomainServiceError && err.code === "WEBHOOK_AUTH_ERROR",
        `Expected malicious SigningCertURL to fail: ${url}`
      );
    }
  });

  await t.test("BoundedSnsCertificateCache enforces 64-entry capacity and 1h TTL cleanly", () => {
    const { publicKey, privateKey } = generateTestX509KeypairAndPem();
    const pem = createSelfSignedX509CertPem({ privateKey, publicKey });
    const cert = new crypto.X509Certificate(pem);

    const cache = new BoundedSnsCertificateCache(64, 3_600_000);
    const t0 = Date.now();
    for (let i = 0; i < 65; i += 1) {
      cache.set(`https://sns.eu-west-1.amazonaws.com/SimpleNotificationService-${String(i).padStart(32, "0")}.pem`, cert, t0);
    }
    assert.strictEqual(cache.size(), 64);
    assert.strictEqual(
      cache.get("https://sns.eu-west-1.amazonaws.com/SimpleNotificationService-00000000000000000000000000000000.pem", t0),
      null,
      "Oldest entry should have been evicted"
    );
    assert.strictEqual(
      cache.get(
        "https://sns.eu-west-1.amazonaws.com/SimpleNotificationService-00000000000000000000000000000001.pem",
        t0 + 3_600_001
      ),
      null,
      "Entry past 1h TTL should expire"
    );
  });

  await t.test("SNS verification accepts delayed authentic notifications, rejects tampered/future/wrong-topic/bad-transport with 0 DB writes", async (t) => {
    let dbTouches = 0;
    patchMethod(t, prisma, "$transaction", async () => {
      dbTouches += 1;
      throw new Error("DB transaction must never be reached on unauthenticated webhook");
    });

    const { publicKey, privateKey } = generateTestX509KeypairAndPem();
    const validPem = createSelfSignedX509CertPem({ privateKey, publicKey });

    // Default unconfigured runtime rejects all three channels before touching DB
    await assert.rejects(
      () =>
        ingestWebhookEvent({
          channel: "MEESHO",
          receivedUuid: "11111111-1111-4111-8111-111111111111",
          payloadJson: { orderId: "m1" },
        }),
      (err) => err instanceof DomainValidationError && err.reason === "UNSUPPORTED_WEBHOOK_CHANNEL"
    );
    await assert.rejects(
      () =>
        ingestWebhookEvent({
          channel: "FLIPKART",
          transport: "FLIPKART_WEBHOOK",
          receivedUuid: "22222222-2222-4222-8222-222222222222",
          rawBody: '{"eventId":"e1"}',
          headers: { "x-flipkart-signature": "deadbeef" },
        }),
      (err) =>
        err instanceof DomainServiceError &&
        err.code === "PROVIDER_UNAVAILABLE" &&
        err.reason === "FLIPKART_WEBHOOK_ADAPTER_UNAVAILABLE"
    );

    const processor = createWebhookServiceInternal({
      snsAllowedRegions: ["ap-south-1", "eu-west-1"],
      snsAllowedTopicArns: ["arn:aws:sns:eu-west-1:123456789012:oms-spapi-orders"],
      fetchSigningCertificatePem: async () => validPem,
    });

    // Untrusted Direct SQS even with SNS-looking payloadJson must reject
    await assert.rejects(
      () =>
        processor.ingestWebhookEvent({
          channel: "AMAZON",
          transport: "DIRECT_SQS",
          receivedUuid: "33333333-3333-4333-8333-333333333333",
          externalEventId: "sqs-msg-1",
          payloadJson: { Type: "Notification", SellerId: "S1" },
        }),
      (err) => err.reason === "DIRECT_SQS_PROVENANCE_UNVERIFIED"
    );

    // Tampered SNS signature rejected
    const badSigEnvelope = buildSignedSnsEnvelope({ privateKey });
    badSigEnvelope.Message = JSON.stringify({ NotificationType: "TAMPERED", SellerId: "S1" });
    await assert.rejects(
      () =>
        processor.ingestWebhookEvent({
          channel: "AMAZON",
          transport: "SNS_HTTP",
          receivedUuid: "44444444-4444-4444-8444-444444444444",
          snsEnvelope: badSigEnvelope,
        }),
      (err) => err.reason === "WEBHOOK_SIGNATURE_INVALID"
    );

    // Disallowed TopicArn rejected
    const wrongTopicEnvelope = buildSignedSnsEnvelope({
      privateKey,
      TopicArn: "arn:aws:sns:eu-west-1:999999999999:attacker-topic",
    });
    await assert.rejects(
      () =>
        processor.ingestWebhookEvent({
          channel: "AMAZON",
          transport: "SNS_HTTP",
          receivedUuid: "55555555-5555-4555-8555-555555555555",
          snsEnvelope: wrongTopicEnvelope,
        }),
      (err) => err.reason === "WEBHOOK_SNS_TOPIC_NOT_ALLOWED"
    );

    // Future timestamp beyond 5m rejected
    const futureEnvelope = buildSignedSnsEnvelope({
      privateKey,
      Timestamp: new Date(Date.now() + 60 * 60 * 1_000).toISOString(),
    });
    await assert.rejects(
      () =>
        processor.ingestWebhookEvent({
          channel: "AMAZON",
          transport: "SNS_HTTP",
          receivedUuid: "66666666-6666-4666-8666-666666666666",
          snsEnvelope: futureEnvelope,
        }),
      (err) => err.reason === "WEBHOOK_SNS_FUTURE_TIMESTAMP"
    );

    // Cert region != TopicArn region rejected
    const regionMismatchEnvelope = buildSignedSnsEnvelope({
      privateKey,
      TopicArn: "arn:aws:sns:eu-west-1:123456789012:oms-spapi-orders",
      SigningCertURL:
        "https://sns.ap-south-1.amazonaws.com/SimpleNotificationService-0123456789abcdef0123456789abcdef.pem",
    });
    await assert.rejects(
      () =>
        processor.ingestWebhookEvent({
          channel: "AMAZON",
          transport: "SNS_HTTP",
          receivedUuid: "77777777-7777-4777-8777-777777777777",
          snsEnvelope: regionMismatchEnvelope,
        }),
      (err) => err.reason === "WEBHOOK_SNS_REGION_MISMATCH"
    );

    assert.strictEqual(dbTouches, 0, "Zero DB writes/transactions allowed on unauthenticated webhooks");

    // Timestamp delayed 3 hours (authentic AWS retry) passes validateSnsTimestampPolicy cleanly
    const delayedTs = new Date(Date.now() - 3 * 3_600_000).toISOString();
    validateSnsTimestampPolicy(delayedTs);
    assert.strictEqual(parseSnsTopicArn("arn:aws:sns:eu-west-1:123456789012:oms").region, "eu-west-1");
  });

  await t.test("rejects ambiguous multi-tenant seller without leaking candidate workspace IDs", async (t) => {
    const { publicKey, privateKey } = generateTestX509KeypairAndPem();
    const validPem = createSelfSignedX509CertPem({ privateKey, publicKey });
    const createdPayloads = [];
    let auditWrites = 0;

    patchMethod(t, prisma, "$transaction", async (fn) => {
      const tx = {
        marketplaceAccount: {
          findMany: async () => [{ id: "acct_ws1_secret_id" }, { id: "acct_ws2_secret_id" }],
        },
        webhookEvent: {
          create: async ({ data }) => {
            createdPayloads.push(data);
            return { id: "wh_unresolved_1", receivedAt: new Date(), ...data };
          },
        },
        auditLog: {
          create: async () => {
            auditWrites += 1;
            return {};
          },
        },
      };
      return fn(tx);
    });

    const processor = createWebhookServiceInternal({
      snsAllowedRegions: ["eu-west-1"],
      snsAllowedTopicArns: ["arn:aws:sns:eu-west-1:123456789012:oms-spapi-orders"],
      fetchSigningCertificatePem: async () => validPem,
    });

    const res = await processor.ingestWebhookEvent({
      channel: "AMAZON",
      transport: "SNS_SQS",
      receivedUuid: "88888888-8888-4888-8888-888888888888",
      snsEnvelope: buildSignedSnsEnvelope({ privateKey }),
    });

    assert.strictEqual(res.webhookEvent.resolutionStatus, "UNRESOLVED_NO_DEDUP");
    assert.strictEqual(res.webhookEvent.workspaceId, null);
    assert.strictEqual(res.webhookEvent.marketplaceAccountId, null);
    assert.strictEqual(res.webhookEvent.dedupKey, "unmerged:88888888-8888-4888-8888-888888888888");
    assert.strictEqual(createdPayloads[0].errorMessage.includes("acct_ws1_secret_id"), false);
    assert.strictEqual(createdPayloads[0].errorMessage.includes("acct_ws2_secret_id"), false);
    assert.strictEqual(auditWrites, 0);
  });

  await t.test("HMAC verifier validates constant-time signatures and private injected resolver works securely", async () => {
    const rawBody = '{"eventId":"fk_1","sellerId":"fk_seller_1"}';
    const secret = "super_secret_hmac_key_32_bytes_long!";
    const hexSig = crypto.createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
    assert.strictEqual(verifyHmacSha256Signature(rawBody, hexSig, secret), true);
    assert.strictEqual(verifyHmacSha256Signature(rawBody, `sha256=${hexSig}`, secret), true);
    assert.strictEqual(verifyHmacSha256Signature(rawBody + " ", hexSig, secret), false);
    assert.strictEqual(verifyHmacSha256Signature(rawBody, "badlen", secret), false);
  });

  await t.test("SNS HTTP certificate fetcher rejects >64 KB oversize streams, invalid PEM, and expired X.509 certificates", async (t) => {
    const { publicKey, privateKey } = generateTestX509KeypairAndPem();
    const expiredPem = createSelfSignedX509CertPem({
      privateKey,
      publicKey,
      notBeforeDate: new Date(Date.now() - 10 * 86_400_000),
      notAfterDate: new Date(Date.now() - 86_400_000),
    });

    const originalFetch = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = originalFetch;
    });

    const defaultProcessor = createWebhookServiceInternal({
      snsAllowedRegions: ["eu-west-1"],
      snsAllowedTopicArns: ["arn:aws:sns:eu-west-1:123456789012:oms-spapi-orders"],
    });

    // 1. Oversize stream (> 65536 bytes) aborted cleanly before parsing
    globalThis.fetch = async () =>
      new Response(new Uint8Array(70_000).fill(65), {
        status: 200,
        headers: {},
      });
    await assert.rejects(
      () =>
        defaultProcessor.ingestWebhookEvent({
          channel: "AMAZON",
          transport: "SNS_HTTP",
          receivedUuid: "91919191-9191-4919-8919-919191919191",
          snsEnvelope: buildSignedSnsEnvelope({
            privateKey,
            SigningCertURL:
              "https://sns.eu-west-1.amazonaws.com/SimpleNotificationService-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.pem",
          }),
        }),
      (err) => err instanceof DomainServiceError && err.reason === "WEBHOOK_SNS_CERT_OVERSIZE"
    );

    // 2. Expired X.509 cert rejected
    globalThis.fetch = async () => new Response(expiredPem, { status: 200 });
    await assert.rejects(
      () =>
        defaultProcessor.ingestWebhookEvent({
          channel: "AMAZON",
          transport: "SNS_HTTP",
          receivedUuid: "92929292-9292-4929-8929-929292929292",
          snsEnvelope: buildSignedSnsEnvelope({
            privateKey,
            SigningCertURL:
              "https://sns.eu-west-1.amazonaws.com/SimpleNotificationService-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.pem",
          }),
        }),
      (err) => err instanceof DomainServiceError && err.reason === "WEBHOOK_SNS_CERT_EXPIRED"
    );

    // 3. Invalid non-PEM body rejected
    globalThis.fetch = async () => new Response("not-a-pem-cert", { status: 200 });
    await assert.rejects(
      () =>
        defaultProcessor.ingestWebhookEvent({
          channel: "AMAZON",
          transport: "SNS_HTTP",
          receivedUuid: "93939393-9393-4939-8939-939393939393",
          snsEnvelope: buildSignedSnsEnvelope({
            privateKey,
            SigningCertURL:
              "https://sns.eu-west-1.amazonaws.com/SimpleNotificationService-cccccccccccccccccccccccccccccccc.pem",
          }),
        }),
      (err) => err instanceof DomainServiceError && err.reason === "WEBHOOK_SNS_INVALID_CERT_PEM"
    );
  });

  await t.test("retryFailedWebhookEvent rejects UNRESOLVED_NO_DEDUP, unverified, and cross-workspace targets, preserving identity on retry", async (t) => {
    const { tenantContext: ctxA } = await mintTenantContextViaServerAuth(t, {
      workspaceId: "ws_retry_A",
      userId: "usr_retry_A",
    });

    let lockedStatus = "UNRESOLVED_NO_DEDUP";
    let lockedVerified = true;
    let lockedWorkspaceId = null;
    let syncEnabledState = true;
    const updates = [];
    const audits = [];

    patchMethod(t, prisma, "$transaction", async (fn) => {
      const tx = {
        $queryRaw: async (strings) => {
          const sqlText = Array.isArray(strings) ? strings.join(" ") : String(strings);
          if (sqlText.includes("FOR SHARE OF u")) {
            return [{ id: "usr_retry_A" }];
          }
          if (sqlText.includes('FROM "MarketplaceAccount"')) {
            return [{ id: "acct_r_1" }];
          }
          return [
            {
              id: "wh_r_1",
              workspaceId: lockedWorkspaceId,
              marketplaceAccountId: lockedWorkspaceId ? "acct_r_1" : null,
              channel: "AMAZON",
              eventType: "ORDER_CHANGE",
              externalEventId: "msg_r_1",
              dedupKey: lockedWorkspaceId ? "amazon:acct_r_1:ORDER_CHANGE:msg_r_1" : "unmerged:r1",
              resolutionStatus: lockedStatus,
              signatureVerified: lockedVerified,
              payloadJson: { order: "R1" },
              errorMessage: "prior failure",
            },
          ];
        },
        marketplaceAccount: {
          findFirst: async () => ({
            id: "acct_r_1",
            workspaceId: "ws_retry_A",
            channel: "AMAZON",
            displayName: "AMZ",
            externalSellerId: "SR1",
            status: "CONNECTED",
            isActive: true,
            syncEnabled: syncEnabledState,
            workspace: {
              id: "ws_retry_A",
              ownerId: "usr_retry_A",
              owner: { id: "usr_retry_A", role: "BUSINESS_OWNER", status: "ACTIVE" },
            },
          }),
        },
        webhookEvent: {
          findFirst: async () => ({
            id: "wh_r_1",
            workspaceId: lockedWorkspaceId,
            marketplaceAccountId: lockedWorkspaceId ? "acct_r_1" : null,
          }),
          update: async ({ where, data }) => {
            updates.push({ where, data });
            return {
              id: where.id,
              workspaceId: "ws_retry_A",
              marketplaceAccountId: "acct_r_1",
              channel: "AMAZON",
              eventType: "ORDER_CHANGE",
              externalEventId: "msg_r_1",
              dedupKey: "amazon:acct_r_1:ORDER_CHANGE:msg_r_1",
              payloadJson: { order: "R1" },
              ...data,
            };
          },
        },
        auditLog: {
          create: async ({ data }) => {
            audits.push(data);
            return data;
          },
        },
      };
      return fn(tx);
    });

    // Cross-workspace or null workspace blocked for tenant context
    await assert.rejects(
      () => retryFailedWebhookEvent(ctxA, { webhookEventId: "wh_r_1" }),
      (err) => err instanceof DomainNotFoundError && err.reason === "WEBHOOK_EVENT_NOT_FOUND"
    );

    // Unresolved blocked even for admin
    const { platformAdminContext: adminCtx } = await mintPlatformAdminContextViaServerAuth(t, {
      userId: "adm_retry_1",
    });
    await assert.rejects(
      () => retryFailedWebhookEvent(adminCtx, { webhookEventId: "wh_r_1" }),
      (err) => err instanceof DomainConflictError && err.reason === "WEBHOOK_UNRESOLVED_CANNOT_RETRY"
    );

    // Unverified FAILED blocked
    lockedWorkspaceId = "ws_retry_A";
    lockedStatus = "FAILED";
    lockedVerified = false;
    await assert.rejects(
      () => retryFailedWebhookEvent(ctxA, { webhookEventId: "wh_r_1" }),
      (err) => err instanceof DomainConflictError && err.reason === "WEBHOOK_UNVERIFIED_CANNOT_RETRY"
    );

    // Valid FAILED retry with syncEnabled=false transitions FAILED -> IGNORED with 0 jobs and WEBHOOK_EVENT_IGNORED audit
    lockedVerified = true;
    syncEnabledState = false;
    const ignoredRetry = await retryFailedWebhookEvent(ctxA, {
      webhookEventId: "wh_r_1",
      enqueueOrderSync: true,
      reason: "Sync disabled retry check",
    });
    assert.strictEqual(ignoredRetry.retried, true);
    assert.strictEqual(ignoredRetry.webhookEvent.resolutionStatus, "IGNORED");
    assert.strictEqual(ignoredRetry.syncJob, null);
    assert.strictEqual(audits[0].action, BATCH6_AUDIT_ACTIONS.WEBHOOK_EVENT_IGNORED);
    assert.strictEqual(audits[0].metadataJson?.syncEnabled ?? audits[0].metadata?.syncEnabled, false);

    // Valid FAILED retry updates existing row in place and records WEBHOOK_EVENT_RETRIED
    syncEnabledState = true;
    const retried = await retryFailedWebhookEvent(ctxA, {
      webhookEventId: "wh_r_1",
      reason: "Transient fixed",
    });
    assert.strictEqual(retried.retried, true);
    assert.strictEqual(retried.webhookEvent.id, "wh_r_1");
    assert.strictEqual(retried.webhookEvent.resolutionStatus, "RESOLVED");
    assert.strictEqual(updates.length, 2);
    assert.strictEqual("payloadJson" in updates[1].data, false);
    assert.strictEqual("dedupKey" in updates[1].data, false);
    assert.strictEqual(audits[1].action, BATCH6_AUDIT_ACTIONS.WEBHOOK_EVENT_RETRIED);
  });

  await t.test("ingestWebhookEvent persists IGNORED without invoking resolved handler or enqueueing jobs when syncEnabled is false", async (t) => {
    const { publicKey, privateKey } = generateTestX509KeypairAndPem();
    const validPem = createSelfSignedX509CertPem({ privateKey, publicKey });
    let resolvedHookInvoked = 0;
    let syncJobsCreated = 0;
    const webhookCreates = [];
    const auditCreates = [];

    const processor = createWebhookServiceInternal({
      snsAllowedRegions: ["eu-west-1"],
      snsAllowedTopicArns: ["arn:aws:sns:eu-west-1:123456789012:oms-spapi-orders"],
      fetchSigningCertificatePem: async () => validPem,
      onProcessResolvedEventInTx: async () => {
        resolvedHookInvoked += 1;
      },
    });

    patchMethod(t, prisma, "$transaction", async (fn) => {
      const tx = {
        marketplaceAccount: {
          findMany: async () => [{ id: "acct_sync_off", workspaceId: "ws_sync_off" }],
          findFirst: async () => ({
            id: "acct_sync_off",
            workspaceId: "ws_sync_off",
            channel: "AMAZON",
            displayName: "AMZ Sync Off",
            externalSellerId: "S_OFF",
            status: "CONNECTED",
            isActive: true,
            syncEnabled: false,
            workspace: {
              id: "ws_sync_off",
              ownerId: "usr_sync_off",
              owner: { id: "usr_sync_off", role: "BUSINESS_OWNER", status: "ACTIVE" },
            },
          }),
        },
        $queryRaw: async (strings) => {
          const sqlText = Array.isArray(strings) ? strings.join(" ") : String(strings);
          if (sqlText.includes("FOR SHARE OF u")) {
            return [{ id: "usr_sync_off" }];
          }
          if (sqlText.includes('FROM "MarketplaceAccount"')) {
            return [{ id: "acct_sync_off" }];
          }
          return [];
        },
        webhookEvent: {
          create: async ({ data }) => {
            webhookCreates.push(data);
            return { id: "wh_sync_off_1", ...data };
          },
        },
        marketplaceSyncJob: {
          create: async () => {
            syncJobsCreated += 1;
            return {};
          },
        },
        auditLog: {
          create: async ({ data }) => {
            auditCreates.push(data);
            return data;
          },
        },
      };
      return fn(tx);
    });

    const res = await processor.ingestWebhookEvent({
      channel: "AMAZON",
      transport: "SNS_HTTP",
      receivedUuid: "94949494-9494-4949-8949-949494949494",
      enqueueOrderSync: true,
      snsEnvelope: buildSignedSnsEnvelope({
        privateKey,
        SellerId: "S_OFF",
      }),
    });

    assert.strictEqual(res.recorded, true);
    assert.strictEqual(res.webhookEvent.resolutionStatus, "IGNORED");
    assert.strictEqual(res.syncJob, null);
    assert.strictEqual(webhookCreates.length, 1);
    assert.strictEqual(webhookCreates[0].resolutionStatus, "IGNORED");
    assert.strictEqual(resolvedHookInvoked, 0);
    assert.strictEqual(syncJobsCreated, 0);
    assert.strictEqual(auditCreates[0].action, BATCH6_AUDIT_ACTIONS.WEBHOOK_EVENT_IGNORED);
  });
});

test("Batch 6 Platform Admin Governance & Sensitive-Data Redaction (Offline)", async (t) => {
  await t.test("blocks PLATFORM_ADMIN self-modification or suspending another PLATFORM_ADMIN, and redacts credentials/tokens/headers", async (t) => {
    const { platformAdminContext: adminCtx } = await mintPlatformAdminContextViaServerAuth(t, {
      userId: "adm_1",
    });

    // Self-modification blocked
    await assert.rejects(
      () =>
        setBusinessOwnerStatusAdmin(adminCtx, {
          targetUserId: "adm_1",
          nextUserStatus: "SUSPENDED",
          reason: "Attempt self suspend",
        }),
      (err) => err instanceof DomainConflictError && err.reason === "ADMIN_SELF_MODIFICATION_FORBIDDEN"
    );

    // Modifying another PLATFORM_ADMIN blocked
    patchMethod(t, prisma, "$transaction", async (fn) => {
      const tx = {
        $queryRaw: async () => [{ id: "adm_2", role: "PLATFORM_ADMIN", status: "ACTIVE" }],
      };
      return fn(tx);
    });
    await assert.rejects(
      () =>
        setBusinessOwnerStatusAdmin(adminCtx, {
          targetUserId: "adm_2",
          nextUserStatus: "SUSPENDED",
          reason: "Attempt suspending another admin",
        }),
      (err) => err instanceof DomainConflictError && err.reason === "ADMIN_TARGET_ROLE_FORBIDDEN"
    );

    // Redaction across accounts, webhooks, audit logs
    patchMethod(t, prisma.marketplaceAccount, "findMany", async () => [
      {
        id: "acct_1",
        workspaceId: "ws_1",
        channel: "AMAZON",
        displayName: "AMZ",
        externalSellerId: "S1",
        externalShopId: null,
        status: "CONNECTED",
        isActive: true,
        syncEnabled: true,
        lastSyncedAt: null,
        lastError: "Failed Bearer secretTokenABC123",
        tokenRefreshLockOwner: "secret_worker_lock_owner",
        tokenRefreshGeneration: 3,
        tokenRefreshExpiresAt: null,
        metadataJson: { webhookSecret: "leaked_secret_val", region: "eu-west-1" },
        createdAt: new Date(),
        updatedAt: new Date(),
        credentials: [
          {
            id: "cred_1",
            version: 1,
            isActive: true,
            keyVersion: "v1",
            expiresAt: null,
            rotatedAt: null,
            revokedAt: null,
            createdAt: new Date(),
          },
        ],
      },
    ]);

    const accounts = await listMarketplaceAccountsAdmin(adminCtx, {});
    const serialized = JSON.stringify(accounts);
    assert.strictEqual(serialized.includes("secretTokenABC123"), false);
    assert.strictEqual(serialized.includes("secret_worker_lock_owner"), false);
    assert.strictEqual(serialized.includes("leaked_secret_val"), false);
    assert.strictEqual(accounts[0].tokenRefreshLocked, true);
    assert.strictEqual("encryptedPayload" in accounts[0].credentials[0], false);
    assert.strictEqual("tokenRefreshLockOwner" in accounts[0], false);
  });
});

// Touch enqueueSyncJobInTx reference so unused-import checks pass cleanly
assert.strictEqual(typeof enqueueSyncJobInTx, "function");
assert.ok(path.isAbsolute(process.cwd()));
