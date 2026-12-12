import test, { after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";
import { createServerClient } from "@supabase/ssr";
import * as dbModule from "@oms/database";
import {
  authenticateSessionPlatformAdminContext,
  authenticateSessionTenantContext,
} from "@oms/database/server-auth";
import {
  assertSystemAccountEligibleForOutboundSyncInternal,
  resolveSystemAccountContextInternal,
} from "../../../database/dist/transactions/tenant-context.js";
import { createWebhookServiceInternal } from "../../../database/dist/services/webhook.service.js";
import { assertLiveSafetyPreflight, printLiveTestNotice } from "./safety-guard.mjs";

const {
  prisma,
  ContextAuthorizationError,
  DomainConflictError,
  DomainNotFoundError,
  IdempotencyConflictError,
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
  buildSnsCanonicalSigningString,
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

const safetyMeta = assertLiveSafetyPreflight();
printLiveTestNotice(safetyMeta);

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const supabaseServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const sessionInactivitySecret = process.env.SESSION_INACTIVITY_SECRET;

const runId = `b6_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;

const manifest = {
  authUsers: [],
  users: [],
  workspaces: [],
  webhookEventIds: [],
  extraResourceIds: [],
};

function signInactivityCookie(authUserId) {
  const ts = String(Date.now());
  const sig = crypto
    .createHmac("sha256", sessionInactivitySecret.trim())
    .update(`${ts}:${authUserId}`)
    .digest("hex");
  return `${ts}.${authUserId}.${sig}`;
}

async function createSsrCookiesForUser(email, password) {
  const cookieJar = new Map();
  const ssrClient = createServerClient(supabaseUrl, supabaseAnonKey, {
    cookies: {
      getAll() {
        return [...cookieJar.entries()].map(([name, value]) => ({ name, value }));
      },
      setAll(cookiesToSet) {
        for (const { name, value } of cookiesToSet) {
          if (!value) cookieJar.delete(name);
          else cookieJar.set(name, value);
        }
      },
    },
  });
  const signInRes = await ssrClient.auth.signInWithPassword({ email, password });
  assert.ifError(signInRes.error);
  return [...cookieJar.entries()].map(([name, value]) => ({ name, value }));
}

async function mintLiveTenantSession(supabaseAdmin, label) {
  const password = `OmsB6!${crypto.randomBytes(8).toString("hex")}`;
  const email = `${runId}_${label}@oms-dev.example.com`;
  const { data, error } = await supabaseAdmin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  assert.ifError(error);
  manifest.authUsers.push(data.user.id);

  const user = await prisma.user.create({
    data: {
      authUserId: data.user.id,
      fullName: `Batch6 ${label} ${runId}`,
      email,
      role: "BUSINESS_OWNER",
      status: "ACTIVE",
    },
  });
  manifest.users.push(user.id);

  const workspace = await prisma.workspace.create({
    data: { name: `WS6 ${label} ${runId}`, ownerId: user.id },
  });
  manifest.workspaces.push(workspace.id);

  const rawCookies = await createSsrCookiesForUser(email, password);
  const sessionCookies = [
    ...rawCookies,
    { name: "oms_last_active", value: signInactivityCookie(data.user.id) },
  ];
  const authResult = await authenticateSessionTenantContext({
    cookies: sessionCookies,
  });

  return { user, workspace, tenantContext: authResult.tenantContext, sessionCookies };
}

async function mintLivePlatformAdminSession(supabaseAdmin) {
  const password = `OmsB6Adm!${crypto.randomBytes(8).toString("hex")}`;
  const email = `${runId}_admin@oms-dev.example.com`;
  const { data, error } = await supabaseAdmin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  assert.ifError(error);
  manifest.authUsers.push(data.user.id);

  const user = await prisma.user.create({
    data: {
      authUserId: data.user.id,
      fullName: `Batch6 Admin ${runId}`,
      email,
      role: "PLATFORM_ADMIN",
      status: "ACTIVE",
    },
  });
  manifest.users.push(user.id);

  const rawCookies = await createSsrCookiesForUser(email, password);
  const authResult = await authenticateSessionPlatformAdminContext({
    cookies: [
      ...rawCookies,
      { name: "oms_last_active", value: signInactivityCookie(data.user.id) },
    ],
  });

  return { adminUser: user, platformAdminContext: authResult.platformAdminContext };
}

function createSelfSignedX509KeypairAndCertPem() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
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
  const sha256RsaAlg = derSeq(
    derOid([0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0b]),
    der(0x05, Buffer.alloc(0))
  );
  const name = derSeq(derSet(derSeq(derOid([0x55, 0x04, 0x03]), derUtf8("sns.amazonaws.com"))));
  const validity = derSeq(
    derUtcTime(new Date(Date.now() - 3_600_000)),
    derUtcTime(new Date(Date.now() + 86_400_000))
  );
  const spki = publicKey.export({ type: "spki", format: "der" });
  const serial = derInt(crypto.randomBytes(8));
  const version = der(0xa0, derInt(Buffer.from([0x02])));
  const tbs = derSeq(version, serial, sha256RsaAlg, name, validity, name, spki);
  const signer = crypto.createSign("RSA-SHA256");
  signer.update(tbs);
  const certDer = derSeq(tbs, sha256RsaAlg, derBitString(signer.sign(privateKey)));
  const b64 = certDer.toString("base64").match(/.{1,64}/g).join("\n");
  const pem = `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n`;
  return { privateKey, pem };
}

function buildSignedSnsEnvelope({
  privateKey,
  messageId,
  sellerId,
  notificationType = "ORDER_CHANGE",
  topicArn = "arn:aws:sns:eu-west-1:123456789012:oms-spapi-orders",
  timestamp = new Date().toISOString(),
}) {
  const envelope = {
    Type: "Notification",
    MessageId: messageId,
    TopicArn: topicArn,
    Message: JSON.stringify({
      NotificationType: notificationType,
      SellerId: sellerId,
      OrderId: `AMZ-${messageId}`,
    }),
    Timestamp: timestamp,
    SignatureVersion: "2",
    Signature: "",
    SigningCertURL:
      "https://sns.eu-west-1.amazonaws.com/SimpleNotificationService-0123456789abcdef0123456789abcdef.pem",
  };
  const { algorithm, signingString } = buildSnsCanonicalSigningString(envelope);
  const signer = crypto.createSign(algorithm);
  signer.update(signingString, "utf8");
  signer.end();
  envelope.Signature = signer.sign(privateKey, "base64");
  return envelope;
}

/**
 * Deterministic FIFO lock-queue race helper on `WebhookEvent` using PostgreSQL `pg_blocking_pids`.
 */
async function runOrderedWebhookRetryRace({ webhookEventId, runFirst, runSecond }) {
  let firstPromise;
  let secondPromise;

  await prisma.$transaction(
    async (blockerTx) => {
      const pidRows = await blockerTx.$queryRaw`SELECT pg_backend_pid()::int AS pid`;
      const blockerPid = pidRows[0].pid;
      await blockerTx.$queryRaw`
        SELECT "id" FROM "WebhookEvent" WHERE "id" = ${webhookEventId} FOR UPDATE
      `;

      let firstSettled = false;
      firstPromise = Promise.resolve()
        .then(() => runFirst())
        .finally(() => {
          firstSettled = true;
        });

      const deadline1 = Date.now() + 8000;
      let firstPid = null;
      while (Date.now() < deadline1 && !firstSettled) {
        const waiting = await prisma.$queryRaw`
          SELECT "pid"::int AS pid
          FROM pg_stat_activity
          WHERE ${blockerPid} = ANY(pg_blocking_pids("pid"))
          LIMIT 1
        `;
        if (waiting.length > 0) {
          firstPid = waiting[0].pid;
          break;
        }
        await new Promise((r) => setTimeout(r, 10));
      }
      assert.ok(firstPid, "Expected first retry worker to enqueue behind WebhookEvent FOR UPDATE");

      let secondSettled = false;
      secondPromise = Promise.resolve()
        .then(() => runSecond())
        .finally(() => {
          secondSettled = true;
        });

      const deadline2 = Date.now() + 8000;
      let secondQueued = false;
      while (Date.now() < deadline2 && !secondSettled) {
        const waiters = await prisma.$queryRaw`
          SELECT "pid"::int AS pid
          FROM pg_stat_activity
          WHERE "pid" <> ${firstPid}
            AND (
              ${firstPid} = ANY(pg_blocking_pids("pid"))
              OR ${blockerPid} = ANY(pg_blocking_pids("pid"))
            )
        `;
        if (waiters.length > 0) {
          secondQueued = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 10));
      }
      assert.ok(secondQueued, "Expected second retry worker to serialize behind WebhookEvent lock");
    },
    { maxWait: 10_000, timeout: 20_000 }
  );

  return Promise.allSettled([firstPromise, secondPromise]);
}

async function captureBaselineCounts() {
  const [
    users,
    workspaces,
    auditLogs,
    authRateLimits,
    marketplaceAccounts,
    marketplaceCredentials,
    marketplaceSyncJobs,
    webhookEvents,
  ] = await Promise.all([
    prisma.user.count(),
    prisma.workspace.count(),
    prisma.auditLog.count(),
    prisma.authRateLimit.count(),
    prisma.marketplaceAccount.count(),
    prisma.marketplaceCredential.count(),
    prisma.marketplaceSyncJob.count(),
    prisma.webhookEvent.count(),
  ]);
  return {
    users,
    workspaces,
    auditLogs,
    authRateLimits,
    marketplaceAccounts,
    marketplaceCredentials,
    marketplaceSyncJobs,
    webhookEvents,
  };
}

async function cleanupAllTestData(supabaseAdmin) {
  if (manifest.workspaces.length > 0) {
    const wsFilter = { workspaceId: { in: manifest.workspaces } };
    await prisma.auditLog.deleteMany({ where: wsFilter });
    await prisma.webhookEvent.deleteMany({ where: wsFilter });
    await prisma.marketplaceSyncJob.deleteMany({ where: wsFilter });
    await prisma.marketplaceCredential.deleteMany({ where: wsFilter });
    await prisma.marketplaceAccount.deleteMany({ where: wsFilter });
  }
  if (manifest.webhookEventIds.length > 0) {
    await prisma.webhookEvent.deleteMany({
      where: { id: { in: manifest.webhookEventIds } },
    });
  }
  if (manifest.users.length > 0) {
    await prisma.auditLog.deleteMany({
      where: { actorId: { in: manifest.users } },
    });
  }
  if (manifest.extraResourceIds.length > 0) {
    await prisma.auditLog.deleteMany({
      where: { resourceId: { in: manifest.extraResourceIds } },
    });
  }
  if (manifest.workspaces.length > 0) {
    await prisma.workspace.deleteMany({
      where: { id: { in: manifest.workspaces } },
    });
  }
  if (manifest.users.length > 0) {
    await prisma.user.deleteMany({
      where: { id: { in: manifest.users } },
    });
  }
  for (const authId of manifest.authUsers) {
    try {
      await supabaseAdmin.auth.admin.deleteUser(authId);
    } catch {}
  }
}

test("Batch 6 Live PostgreSQL Verification: System Context, SyncJobs, OAuth Fencing, Webhooks & Platform Admin", async (t) => {
  const supabaseAdmin = createClient(supabaseUrl, supabaseServiceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const baselineCounts = await captureBaselineCounts();

  after(async () => {
    try {
      await cleanupAllTestData(supabaseAdmin);
      const afterCounts = await captureBaselineCounts();
      assert.deepStrictEqual(
        afterCounts,
        baselineCounts,
        "Zero residual Batch 6 test rows allowed after cleanup"
      );
    } finally {
      await prisma.$disconnect();
    }
  });

  const sessionA = await mintLiveTenantSession(supabaseAdmin, "wsA");
  const sessionB = await mintLiveTenantSession(supabaseAdmin, "wsB");
  const { platformAdminContext: adminCtx } = await mintLivePlatformAdminSession(supabaseAdmin);

  const wsA = sessionA.workspace;
  const wsB = sessionB.workspace;
  const ctxA = sessionA.tenantContext;
  const ctxB = sessionB.tenantContext;

  const amzA1 = await prisma.marketplaceAccount.create({
    data: {
      workspaceId: wsA.id,
      channel: "AMAZON",
      displayName: "AMZ A1",
      externalSellerId: `amz_a1_${runId}`,
      status: "CONNECTED",
      isActive: true,
      syncEnabled: true,
      metadataJson: {
        region: "eu-west-1",
        webhookSecret: "never_leak_this_in_admin_reads",
      },
    },
  });
  manifest.extraResourceIds.push(amzA1.id);

  const amzA2 = await prisma.marketplaceAccount.create({
    data: {
      workspaceId: wsA.id,
      channel: "AMAZON",
      displayName: "AMZ A2",
      externalSellerId: `amz_a2_${runId}`,
      status: "CONNECTED",
      isActive: true,
      syncEnabled: true,
    },
  });
  manifest.extraResourceIds.push(amzA2.id);

  const amzDisconnectedA = await prisma.marketplaceAccount.create({
    data: {
      workspaceId: wsA.id,
      channel: "AMAZON",
      displayName: "AMZ Disconnected",
      externalSellerId: `amz_disc_${runId}`,
      status: "DISCONNECTED",
      isActive: true,
      syncEnabled: true,
    },
  });
  manifest.extraResourceIds.push(amzDisconnectedA.id);

  const sharedSellerId = `shared_seller_${runId}`;
  const amzSharedA = await prisma.marketplaceAccount.create({
    data: {
      workspaceId: wsA.id,
      channel: "AMAZON",
      displayName: "Shared A",
      externalSellerId: sharedSellerId,
      status: "CONNECTED",
      isActive: true,
      syncEnabled: true,
    },
  });
  const amzSharedB = await prisma.marketplaceAccount.create({
    data: {
      workspaceId: wsB.id,
      channel: "AMAZON",
      displayName: "Shared B",
      externalSellerId: sharedSellerId,
      status: "CONNECTED",
      isActive: true,
      syncEnabled: true,
    },
  });
  const amzB = await prisma.marketplaceAccount.create({
    data: {
      workspaceId: wsB.id,
      channel: "AMAZON",
      displayName: "AMZ B",
      externalSellerId: `amz_b_${runId}`,
      status: "CONNECTED",
      isActive: true,
      syncEnabled: true,
    },
  });
  manifest.extraResourceIds.push(amzSharedA.id, amzSharedB.id, amzB.id);

  // Seed v1 encrypted credential on amzA1
  const credV1 = await prisma.marketplaceCredential.create({
    data: {
      workspaceId: wsA.id,
      marketplaceAccountId: amzA1.id,
      version: 1,
      isActive: true,
      encryptedPayload: `v1:cipher_seed_${runId}`,
      keyVersion: "v1",
    },
  });
  manifest.extraResourceIds.push(credV1.id);

  await t.test("1. Trusted SYSTEM_VERIFIED_ACCOUNT context & operation eligibility vs identity", async () => {
    const resolvedA1 = await resolveSystemAccountContextInternal({
      marketplaceAccountId: amzA1.id,
    });
    assert.strictEqual(resolvedA1.tenantContext.workspaceId, wsA.id);
    assert.strictEqual(resolvedA1.tenantContext.actorId, null);
    assert.strictEqual(resolvedA1.tenantContext.source, "SYSTEM_VERIFIED_ACCOUNT");
    assert.strictEqual(resolvedA1.eligibility.isEligibleForOutboundSync, true);
    assertSystemAccountEligibleForOutboundSyncInternal(resolvedA1);

    // Cross-workspace account blocked in SyncJobService
    await assert.rejects(
      () =>
        enqueueSyncJob(ctxB, {
          marketplaceAccountId: amzA1.id,
          jobType: "ORDER_SYNC",
        }),
      (err) => err instanceof DomainNotFoundError && err.reason === "MARKETPLACE_ACCOUNT_NOT_FOUND"
    );

    // Disconnected account still resolves identity for webhook recording, yet fails webhook & outbound sync eligibility
    const resolvedDisc = await resolveSystemAccountContextInternal({
      marketplaceAccountId: amzDisconnectedA.id,
    });
    assert.strictEqual(resolvedDisc.tenantContext.workspaceId, wsA.id);
    assert.strictEqual(resolvedDisc.eligibility.isOperationalForWebhook, false);
    assert.strictEqual(resolvedDisc.eligibility.isEligibleForOutboundSync, false);

    await assert.rejects(
      () =>
        enqueueSyncJob(resolvedDisc.tenantContext, {
          marketplaceAccountId: amzDisconnectedA.id,
          jobType: "ORDER_SYNC",
        }),
      (err) => err instanceof ContextAuthorizationError && err.code === "SYSTEM_ACCOUNT_INELIGIBLE"
    );
  });

  await t.test("2. Concurrent enqueueSyncJob races handle both MarketplaceSyncJob_idempotencyKey_key and MarketplaceSyncJob_active_account_job_key cleanly", async () => {
    // Race A: identical idempotencyKey racing in parallel
    const sameKey = `enq_race_same_${runId}`;
    const raceSameKey = await Promise.all([
      enqueueSyncJob(ctxA, {
        marketplaceAccountId: amzA1.id,
        jobType: "ORDER_SYNC",
        idempotencyKey: sameKey,
        payloadJson: { since: "2026-12-01T00:00:00Z", flags: [1, 2] },
      }),
      enqueueSyncJob(ctxA, {
        marketplaceAccountId: amzA1.id,
        jobType: "ORDER_SYNC",
        idempotencyKey: sameKey,
        payloadJson: { flags: [1, 2], since: "2026-12-01T00:00:00Z" },
      }),
    ]);

    const createdCount = raceSameKey.filter((r) => r.enqueued === true).length;
    const idempotentCount = raceSameKey.filter((r) => r.idempotent === true).length;
    assert.strictEqual(createdCount, 1);
    assert.strictEqual(idempotentCount, 1);
    assert.strictEqual(raceSameKey[0].job.id, raceSameKey[1].job.id);

    // Same idempotencyKey + different payload -> 409 IDEMPOTENCY_KEY_REUSE_CONFLICT
    await assert.rejects(
      () =>
        enqueueSyncJob(ctxA, {
          marketplaceAccountId: amzA1.id,
          jobType: "ORDER_SYNC",
          idempotencyKey: sameKey,
          payloadJson: { since: "2026-12-02T00:00:00Z" },
        }),
      (err) => err instanceof IdempotencyConflictError && err.code === "IDEMPOTENCY_KEY_REUSE_CONFLICT"
    );

    // Race B: DIFFERENT idempotencyKeys racing on amzA2 LISTING_SYNC -> coalesces equivalent work cleanly
    const raceActiveKey = await Promise.all([
      enqueueSyncJob(ctxA, {
        marketplaceAccountId: amzA2.id,
        jobType: "LISTING_SYNC",
        idempotencyKey: `enq_diff_k1_${runId}`,
        payloadJson: { fullScan: true },
      }),
      enqueueSyncJob(ctxA, {
        marketplaceAccountId: amzA2.id,
        jobType: "LISTING_SYNC",
        idempotencyKey: `enq_diff_k2_${runId}`,
        payloadJson: { fullScan: true },
      }),
    ]);

    const createdB = raceActiveKey.filter((r) => r.enqueued === true).length;
    const coalescedB = raceActiveKey.filter((r) => r.coalesced === true).length;
    assert.strictEqual(createdB, 1);
    assert.strictEqual(coalescedB, 1);
    assert.strictEqual(raceActiveKey[0].job.id, raceActiveKey[1].job.id);

    // Incompatible work on active slot -> 409 SYNC_JOB_ALREADY_ACTIVE
    await assert.rejects(
      () =>
        enqueueSyncJob(ctxA, {
          marketplaceAccountId: amzA2.id,
          jobType: "LISTING_SYNC",
          idempotencyKey: `enq_diff_k3_${runId}`,
          payloadJson: { fullScan: false },
        }),
      (err) => err instanceof DomainConflictError && err.reason === "SYNC_JOB_ALREADY_ACTIVE"
    );
  });

  await t.test("3. Concurrent SKIP LOCKED claims, generation fencing, bounded retry & exhausted job reaper", async () => {
    // Seed remaining jobs in wsA + 1 job in wsB
    await enqueueSyncJob(ctxA, {
      marketplaceAccountId: amzA1.id,
      jobType: "INVENTORY_PUSH",
      idempotencyKey: `inv_push_a1_${runId}`,
    });
    await enqueueSyncJob(ctxA, {
      marketplaceAccountId: amzA2.id,
      jobType: "SHIPMENT_SYNC",
      idempotencyKey: `shp_sync_a2_${runId}`,
    });
    const jobB = await enqueueSyncJob(ctxB, {
      marketplaceAccountId: amzB.id,
      jobType: "ORDER_SYNC",
      idempotencyKey: `ord_sync_b_${runId}`,
    });

    // Two concurrent claimers in wsA claim strictly disjoint jobs via FOR UPDATE OF j SKIP LOCKED
    const [claim1, claim2] = await Promise.all([
      claimPendingSyncJobs(ctxA, { workerId: "w_pg_1", limit: 2, leaseDurationMs: 60_000 }),
      claimPendingSyncJobs(ctxA, { workerId: "w_pg_2", limit: 2, leaseDurationMs: 60_000 }),
    ]);

    const ids1 = claim1.map((j) => j.id);
    const ids2 = claim2.map((j) => j.id);
    assert.strictEqual(ids1.length + ids2.length, 4);
    assert.strictEqual(new Set([...ids1, ...ids2]).size, 4, "Concurrent SKIP LOCKED claim must never double-claim");

    // Verify wsB job remained untouched in QUEUED state
    const untouchedB = await getSyncJobById(ctxB, jobB.job.id);
    assert.strictEqual(untouchedB.status, "QUEUED");

    // Take one claimed job -> expire its lease -> reclaim by w_pg_evictor -> verify w1 stale lease blocked
    const targetJob = claim1[0];
    assert.strictEqual(targetJob.leaseGeneration, 1);
    assert.strictEqual(targetJob.attempts, 1);

    await prisma.marketplaceSyncJob.update({
      where: { id: targetJob.id },
      data: { leaseExpiresAt: new Date(Date.now() - 10_000) },
    });

    const reclaimed = await claimPendingSyncJobs(ctxA, {
      workerId: "w_pg_evictor",
      marketplaceAccountId: targetJob.marketplaceAccountId,
      jobTypes: [targetJob.jobType],
      limit: 1,
      leaseDurationMs: 60_000,
    });
    assert.strictEqual(reclaimed.length, 1);
    assert.strictEqual(reclaimed[0].id, targetJob.id);
    assert.strictEqual(reclaimed[0].lockedBy, "w_pg_evictor");
    assert.strictEqual(reclaimed[0].leaseGeneration, 2);
    assert.strictEqual(reclaimed[0].attempts, 2);

    // Stale worker cannot heartbeat, complete, or fail
    await assert.rejects(
      () =>
        heartbeatSyncJob(ctxA, {
          syncJobId: targetJob.id,
          workerId: targetJob.lockedBy,
          leaseGeneration: 1,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "SYNC_JOB_LEASE_LOST"
    );
    await assert.rejects(
      () =>
        completeSyncJob(ctxA, {
          syncJobId: targetJob.id,
          workerId: targetJob.lockedBy,
          leaseGeneration: 1,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "SYNC_JOB_LEASE_LOST"
    );
    await assert.rejects(
      () =>
        failSyncJob(ctxA, {
          syncJobId: targetJob.id,
          workerId: targetJob.lockedBy,
          leaseGeneration: 1,
          errorMessage: "stale fail",
        }),
      (err) => err instanceof DomainConflictError && err.reason === "SYNC_JOB_LEASE_LOST"
    );

    // Active holder fails job retryably (moves back to QUEUED, bumps leaseGeneration 2 -> 3)
    const retriedBack = await failSyncJob(ctxA, {
      syncJobId: targetJob.id,
      workerId: "w_pg_evictor",
      leaseGeneration: 2,
      errorMessage: "Transient rate limit Authorization: Bearer abc_secret_value",
      retryable: true,
      retryDelayMs: 0,
    });
    assert.strictEqual(retriedBack.status, "QUEUED");
    assert.strictEqual(retriedBack.leaseGeneration, 3);
    assert.strictEqual(retriedBack.lastError.includes("abc_secret_value"), false);

    // Complete job cleanly after re-claim
    const reclaimedAgain = await claimPendingSyncJobs(ctxA, {
      workerId: "w_pg_finisher",
      marketplaceAccountId: targetJob.marketplaceAccountId,
      jobTypes: [targetJob.jobType],
      limit: 1,
    });
    assert.strictEqual(reclaimedAgain.length, 1);
    const finished = await completeSyncJob(ctxA, {
      syncJobId: targetJob.id,
      workerId: "w_pg_finisher",
      leaseGeneration: reclaimedAgain[0].leaseGeneration,
      resultSummary: { synced: 3 },
    });
    assert.strictEqual(finished.status, "COMPLETED");

    // Exhausted-job recovery: maxAttempts=1, claim (attempts=1), expire lease -> expireExhaustedSyncJobs moves to FAILED & frees active index
    const exhaustedEnq = await enqueueSyncJob(ctxA, {
      marketplaceAccountId: amzA1.id,
      jobType: "TOKEN_REFRESH",
      maxAttempts: 1,
      idempotencyKey: `exhausted_1_${runId}`,
    });
    const claimedExhausted = await claimPendingSyncJobs(ctxA, {
      workerId: "w_exhaust",
      marketplaceAccountId: amzA1.id,
      jobTypes: ["TOKEN_REFRESH"],
      limit: 1,
    });
    assert.strictEqual(claimedExhausted.length, 1);
    assert.strictEqual(claimedExhausted[0].attempts, 1);

    await prisma.marketplaceSyncJob.update({
      where: { id: exhaustedEnq.job.id },
      data: { leaseExpiresAt: new Date(Date.now() - 10_000) },
    });

    // Claiming ignores attempts === maxAttempts
    const cannotReclaim = await claimPendingSyncJobs(ctxA, {
      workerId: "w_other",
      marketplaceAccountId: amzA1.id,
      jobTypes: ["TOKEN_REFRESH"],
      limit: 1,
    });
    assert.strictEqual(cannotReclaim.length, 0);

    // Reap exhausted job -> status = FAILED, freeing unique active-job index
    const reaped = await expireExhaustedSyncJobs(ctxA, {
      marketplaceAccountId: amzA1.id,
      reason: "Worker crashed at maxAttempts",
    });
    assert.strictEqual(reaped.length, 1);
    assert.strictEqual(reaped[0].id, exhaustedEnq.job.id);
    assert.strictEqual(reaped[0].status, "FAILED");

    const postReapNewEnq = await enqueueSyncJob(ctxA, {
      marketplaceAccountId: amzA1.id,
      jobType: "TOKEN_REFRESH",
      idempotencyKey: `after_reap_${runId}`,
    });
    assert.strictEqual(postReapNewEnq.enqueued, true);
  });

  await t.test("4. Real PG 7-step OAuth refresh fencing & cross-tenant 23503 FK enforcement", async () => {
    // Concurrent acquire lock: 1 succeeds, 1 fails with 409 OAUTH_REFRESH_LOCK_HELD
    const lockRace = await Promise.allSettled([
      acquireTokenRefreshLock(ctxA, {
        marketplaceAccountId: amzA1.id,
        lockOwner: "oauth_worker_1",
        lockDurationMs: 30_000,
      }),
      acquireTokenRefreshLock(ctxA, {
        marketplaceAccountId: amzA1.id,
        lockOwner: "oauth_worker_2",
        lockDurationMs: 30_000,
      }),
    ]);

    const wonLock = lockRace.find((r) => r.status === "fulfilled").value;
    const lostLock = lockRace.find((r) => r.status === "rejected").reason;
    assert.strictEqual(wonLock.tokenRefreshGeneration, 1);
    assert.ok(lostLock instanceof DomainConflictError && lostLock.reason === "OAUTH_REFRESH_LOCK_HELD");

    // Expire winner's lock -> contender steals generation 2
    await prisma.marketplaceAccount.update({
      where: { id: amzA1.id },
      data: { tokenRefreshExpiresAt: new Date(Date.now() - 5_000) },
    });
    const newLock = await acquireTokenRefreshLock(ctxA, {
      marketplaceAccountId: amzA1.id,
      lockOwner: "oauth_stealer",
      lockDurationMs: 30_000,
    });
    assert.strictEqual(newLock.tokenRefreshGeneration, 2);

    // Stale worker cannot persist credentials OR release stealer's lock
    await assert.rejects(
      () =>
        completeTokenRefreshPersistence(ctxA, {
          marketplaceAccountId: amzA1.id,
          lockOwner: wonLock.tokenRefreshLockOwner,
          tokenRefreshGeneration: 1,
          encryptedPayload: "stale_payload_must_rollback",
          keyVersion: "v1",
        }),
      (err) => err instanceof DomainConflictError && err.reason === "OAUTH_REFRESH_LOCK_LOST"
    );
    await assert.rejects(
      () =>
        releaseTokenRefreshLock(ctxA, {
          marketplaceAccountId: amzA1.id,
          lockOwner: wonLock.tokenRefreshLockOwner,
          tokenRefreshGeneration: 1,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "OAUTH_REFRESH_LOCK_LOST"
    );

    // Verify v1 credential untouched before valid rotation
    const credsPre = await prisma.marketplaceCredential.findMany({
      where: { marketplaceAccountId: amzA1.id },
    });
    assert.strictEqual(credsPre.length, 1);
    assert.strictEqual(credsPre[0].isActive, true);

    // Active lock owner completes 7-step rotation
    const rotated = await completeTokenRefreshPersistence(ctxA, {
      marketplaceAccountId: amzA1.id,
      lockOwner: "oauth_stealer",
      tokenRefreshGeneration: 2,
      encryptedPayload: `v2:cipher_${runId}`,
      keyVersion: "v2",
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    assert.strictEqual(rotated.credential.version, 2);
    assert.strictEqual(rotated.credential.isActive, true);
    assert.strictEqual(rotated.deactivatedCredentialCount, 1);
    assert.strictEqual("encryptedPayload" in rotated.credential, false);

    const credsPost = await prisma.marketplaceCredential.findMany({
      where: { marketplaceAccountId: amzA1.id },
      orderBy: { version: "asc" },
    });
    assert.strictEqual(credsPost.length, 2);
    assert.strictEqual(credsPost[0].isActive, false);
    assert.ok(credsPost[0].rotatedAt instanceof Date);
    assert.strictEqual(credsPost[1].isActive, true);

    // Cross-workspace composite FK check (23503) directly in PG
    await assert.rejects(
      () =>
        prisma.marketplaceCredential.create({
          data: {
            workspaceId: wsB.id,
            marketplaceAccountId: amzA1.id,
            version: 99,
            isActive: false,
            encryptedPayload: "cross_ws_forbidden",
            keyVersion: "v1",
          },
        }),
      (err) => err?.code === "P2003"
    );
  });

  await t.test("5. Real PG Webhooks: SNS verification, unresolved/multi-seller isolation, concurrent dedup & FOR UPDATE failed retry race", async () => {
    const { privateKey, pem } = createSelfSignedX509KeypairAndCertPem();
    let failHookTrigger = false;

    const webhookSvc = createWebhookServiceInternal({
      snsAllowedRegions: ["eu-west-1"],
      snsAllowedTopicArns: ["arn:aws:sns:eu-west-1:123456789012:oms-spapi-orders"],
      fetchSigningCertificatePem: async () => pem,
      onProcessResolvedEventInTx: async ({ isRetry }) => {
        if (failHookTrigger && !isRetry) {
          throw new DomainConflictError("Simulated downstream handler failure", "DOWNSTREAM_WEBHOOK_FAIL");
        }
      },
    });

    // 1. Unknown seller -> UNRESOLVED_NO_DEDUP with 0 tenant writes
    const unknownUuid = crypto.randomUUID();
    const unknownRes = await webhookSvc.ingestWebhookEvent({
      channel: "AMAZON",
      transport: "SNS_HTTP",
      receivedUuid: unknownUuid,
      snsEnvelope: buildSignedSnsEnvelope({
        privateKey,
        messageId: `msg_unknown_${runId}`,
        sellerId: `nobody_${runId}`,
      }),
    });
    manifest.webhookEventIds.push(unknownRes.webhookEvent.id);
    assert.strictEqual(unknownRes.webhookEvent.resolutionStatus, "UNRESOLVED_NO_DEDUP");
    assert.strictEqual(unknownRes.webhookEvent.workspaceId, null);
    assert.strictEqual(unknownRes.webhookEvent.marketplaceAccountId, null);
    assert.strictEqual(unknownRes.webhookEvent.dedupKey, `unmerged:${unknownUuid}`);

    // 2. Ambiguous multi-workspace shared (channel, externalSellerId) -> fails closed to UNRESOLVED_NO_DEDUP
    const ambigUuid = crypto.randomUUID();
    const ambigRes = await webhookSvc.ingestWebhookEvent({
      channel: "AMAZON",
      transport: "SNS_SQS",
      receivedUuid: ambigUuid,
      snsEnvelope: buildSignedSnsEnvelope({
        privateKey,
        messageId: `msg_ambig_${runId}`,
        sellerId: sharedSellerId,
      }),
    });
    manifest.webhookEventIds.push(ambigRes.webhookEvent.id);
    assert.strictEqual(ambigRes.webhookEvent.resolutionStatus, "UNRESOLVED_NO_DEDUP");
    assert.strictEqual(ambigRes.webhookEvent.workspaceId, null);
    assert.strictEqual(ambigRes.webhookEvent.errorMessage.includes(wsA.id), false);
    assert.strictEqual(ambigRes.webhookEvent.errorMessage.includes(wsB.id), false);

    // 3. Disconnected account + delayed 4-hour authentic SNS message -> recorded as IGNORED with system context & 0 downstream jobs
    const ignoredRes = await webhookSvc.ingestWebhookEvent({
      channel: "AMAZON",
      transport: "SNS_HTTP",
      receivedUuid: crypto.randomUUID(),
      enqueueOrderSync: true,
      snsEnvelope: buildSignedSnsEnvelope({
        privateKey,
        messageId: `msg_disc_${runId}`,
        sellerId: amzDisconnectedA.externalSellerId,
        timestamp: new Date(Date.now() - 4 * 3_600_000).toISOString(),
      }),
    });
    assert.strictEqual(ignoredRes.webhookEvent.resolutionStatus, "IGNORED");
    assert.strictEqual(ignoredRes.webhookEvent.workspaceId, wsA.id);
    assert.strictEqual(ignoredRes.syncJob, null);

    // 4. Concurrent duplicate SNS delivery -> 1 RESOLVED + 1 duplicate no-op, 1 ORDER_SYNC enqueued
    const dupMessageId = `msg_dup_${runId}`;
    const dupEnv = buildSignedSnsEnvelope({
      privateKey,
      messageId: dupMessageId,
      sellerId: amzA1.externalSellerId,
    });
    // Ensure no currently QUEUED/RUNNING ORDER_SYNC on amzA1 first
    await prisma.marketplaceSyncJob.updateMany({
      where: {
        marketplaceAccountId: amzA1.id,
        jobType: "ORDER_SYNC",
        status: { in: ["QUEUED", "RUNNING"] },
      },
      data: { status: "COMPLETED", lockedBy: null, leaseExpiresAt: null, completedAt: new Date() },
    });

    const dupRace = await Promise.all([
      webhookSvc.ingestWebhookEvent({
        channel: "AMAZON",
        transport: "SNS_HTTP",
        receivedUuid: crypto.randomUUID(),
        enqueueOrderSync: true,
        snsEnvelope: dupEnv,
      }),
      webhookSvc.ingestWebhookEvent({
        channel: "AMAZON",
        transport: "SNS_HTTP",
        receivedUuid: crypto.randomUUID(),
        enqueueOrderSync: true,
        snsEnvelope: dupEnv,
      }),
    ]);
    assert.strictEqual(dupRace.filter((r) => r.recorded === true).length, 1);
    assert.strictEqual(dupRace.filter((r) => r.duplicate === true).length, 1);
    assert.strictEqual(dupRace[0].webhookEvent.id, dupRace[1].webhookEvent.id);

    // 5. Failed event + duplicate non-duplication + deterministic concurrent FOR UPDATE retry race
    failHookTrigger = true;
    const failedMsgId = `msg_fail_${runId}`;
    const failedEnv = buildSignedSnsEnvelope({
      privateKey,
      messageId: failedMsgId,
      sellerId: amzA2.externalSellerId,
    });
    const failedRes = await webhookSvc.ingestWebhookEvent({
      channel: "AMAZON",
      transport: "SNS_HTTP",
      receivedUuid: crypto.randomUUID(),
      snsEnvelope: failedEnv,
    });
    assert.strictEqual(failedRes.webhookEvent.resolutionStatus, "FAILED");
    assert.strictEqual(failedRes.retryRequired, true);

    // Redelivery of FAILED event does NOT insert a second row
    const redeliveryRes = await webhookSvc.ingestWebhookEvent({
      channel: "AMAZON",
      transport: "SNS_HTTP",
      receivedUuid: crypto.randomUUID(),
      snsEnvelope: failedEnv,
    });
    assert.strictEqual(redeliveryRes.duplicate, true);
    assert.strictEqual(redeliveryRes.retryRequired, true);
    assert.strictEqual(redeliveryRes.webhookEvent.id, failedRes.webhookEvent.id);

    const sameEventRows = await prisma.webhookEvent.count({
      where: { marketplaceAccountId: amzA2.id, externalEventId: failedMsgId },
    });
    assert.strictEqual(sameEventRows, 1);

    // Complete existing amzA2 ORDER_SYNC if any before retry enqueue test
    await prisma.marketplaceSyncJob.updateMany({
      where: {
        marketplaceAccountId: amzA2.id,
        jobType: "ORDER_SYNC",
        status: { in: ["QUEUED", "RUNNING"] },
      },
      data: { status: "COMPLETED", lockedBy: null, leaseExpiresAt: null, completedAt: new Date() },
    });

    failHookTrigger = false;
    // Verify cross-workspace tenant cannot retry wsA's failed webhook
    await assert.rejects(
      () =>
        webhookSvc.retryFailedWebhookEvent(ctxB, {
          webhookEventId: failedRes.webhookEvent.id,
        }),
      (err) => err instanceof DomainNotFoundError && err.reason === "WEBHOOK_EVENT_NOT_FOUND"
    );

    // Inject retry failure once -> TX rolls back (stays FAILED), external failure audit persists
    let retryFailOnce = true;
    const retryFailingSvc = createWebhookServiceInternal({
      snsAllowedRegions: ["eu-west-1"],
      snsAllowedTopicArns: ["arn:aws:sns:eu-west-1:123456789012:oms-spapi-orders"],
      fetchSigningCertificatePem: async () => pem,
      onProcessResolvedEventInTx: async () => {
        if (retryFailOnce) {
          throw new DomainConflictError("Transient retry error", "RETRY_DOWNSTREAM_ERR");
        }
      },
    });
    await assert.rejects(
      () =>
        retryFailingSvc.retryFailedWebhookEvent(ctxA, {
          webhookEventId: failedRes.webhookEvent.id,
          enqueueOrderSync: true,
          reason: "Injected retry failure",
        }),
      (err) => err instanceof DomainConflictError && err.reason === "RETRY_DOWNSTREAM_ERR"
    );
    const stillFailed = await prisma.webhookEvent.findUnique({
      where: { id: failedRes.webhookEvent.id },
    });
    assert.strictEqual(stillFailed.resolutionStatus, "FAILED");
    const retryFailedAudits = await prisma.auditLog.findMany({
      where: {
        resourceId: failedRes.webhookEvent.id,
        action: "WEBHOOK_EVENT_RETRY_FAILED",
      },
    });
    assert.strictEqual(retryFailedAudits.length, 1);

    const retryRace = await runOrderedWebhookRetryRace({
      webhookEventId: failedRes.webhookEvent.id,
      runFirst: () =>
        webhookSvc.retryFailedWebhookEvent(ctxA, {
          webhookEventId: failedRes.webhookEvent.id,
          enqueueOrderSync: true,
          reason: "Concurrent retry 1",
        }),
      runSecond: () =>
        webhookSvc.retryFailedWebhookEvent(ctxA, {
          webhookEventId: failedRes.webhookEvent.id,
          enqueueOrderSync: true,
          reason: "Concurrent retry 2",
        }),
    });

    assert.strictEqual(retryRace.every((r) => r.status === "fulfilled"), true);
    const results = retryRace.map((r) => r.value);
    assert.strictEqual(results.filter((r) => r.retried === true).length, 1);
    assert.strictEqual(results.filter((r) => r.alreadyProcessed === true).length, 1);
    assert.strictEqual(results[0].webhookEvent.id, failedRes.webhookEvent.id);
    assert.strictEqual(results[1].webhookEvent.id, failedRes.webhookEvent.id);
    assert.strictEqual(results[0].webhookEvent.resolutionStatus, "RESOLVED");
    assert.strictEqual(results[1].webhookEvent.resolutionStatus, "RESOLVED");
    assert.strictEqual(results[0].webhookEvent.dedupKey, failedRes.webhookEvent.dedupKey);
  });

  await t.test("6. Real PG Platform Admin governance, Business Owner suspension blocking session + sync, and redaction", async () => {
    const businesses = await listBusinessesAdmin(adminCtx, { search: runId });
    assert.strictEqual(businesses.length, 2);

    const detailA = await getBusinessDetailAdmin(adminCtx, wsA.id);
    assert.strictEqual(detailA.workspaceId, wsA.id);
    assert.strictEqual(JSON.stringify(detailA).includes(`cipher_${runId}`), false);
    assert.strictEqual(JSON.stringify(detailA).includes("never_leak_this_in_admin_reads"), false);

    // Suspend Business Owner A -> blocks authenticateSessionTenantContext AND SyncJobService
    const suspended = await setBusinessOwnerStatusAdmin(adminCtx, {
      targetUserId: sessionA.user.id,
      nextUserStatus: "SUSPENDED",
      reason: "Compliance verification hold",
    });
    assert.strictEqual(suspended.previousUserStatus, "ACTIVE");
    assert.strictEqual(suspended.nextUserStatus, "SUSPENDED");

    await assert.rejects(
      () => authenticateSessionTenantContext({ cookies: sessionA.sessionCookies }),
      (err) => err instanceof ContextAuthorizationError && err.code === "ACCOUNT_SUSPENDED"
    );

    const sysWhileSuspended = await resolveSystemAccountContextInternal({
      marketplaceAccountId: amzA1.id,
    });
    assert.strictEqual(sysWhileSuspended.eligibility.isOwnerActive, false);
    await assert.rejects(
      () =>
        enqueueSyncJob(sysWhileSuspended.tenantContext, {
          marketplaceAccountId: amzA1.id,
          jobType: "SHIPMENT_SYNC",
        }),
      (err) => err instanceof ContextAuthorizationError && err.code === "ACCOUNT_SUSPENDED"
    );

    // Reinstate Business Owner A
    const reinstated = await setBusinessOwnerStatusAdmin(adminCtx, {
      targetUserId: sessionA.user.id,
      nextUserStatus: "ACTIVE",
      reason: "Verification cleared",
    });
    assert.strictEqual(reinstated.nextUserStatus, "ACTIVE");

    // Admin governs marketplace account + cancels & requeues sync job (bumping leaseGeneration)
    const governed = await governMarketplaceAccountAdmin(adminCtx, {
      marketplaceAccountId: amzB.id,
      syncEnabled: false,
      reason: "Rate limit protection",
    });
    assert.strictEqual(governed.syncEnabled, false);

    const activeB = await claimPendingSyncJobs(ctxB, {
      workerId: "w_admin_cancel_test",
      marketplaceAccountId: amzB.id,
      limit: 1,
    }).catch((err) => {
      assert.ok(err instanceof ContextAuthorizationError && err.code === "SYSTEM_ACCOUNT_INELIGIBLE");
      return [];
    });
    assert.strictEqual(activeB.length, 0);

    // Re-enable syncEnabled on amzB, claim its queued job, cancel via Admin, confirm worker fenced out, then requeue!
    await governMarketplaceAccountAdmin(adminCtx, {
      marketplaceAccountId: amzB.id,
      syncEnabled: true,
      reason: "Re-enable for test",
    });
    const claimedB = await claimPendingSyncJobs(ctxB, {
      workerId: "w_b_running",
      marketplaceAccountId: amzB.id,
      limit: 1,
    });
    assert.strictEqual(claimedB.length, 1);

    const cancelled = await cancelSyncJobAdmin(adminCtx, {
      syncJobId: claimedB[0].id,
      reason: "Operator abort",
    });
    assert.strictEqual(cancelled.status, "CANCELLED");
    assert.ok(cancelled.leaseGeneration > claimedB[0].leaseGeneration);

    await assert.rejects(
      () =>
        completeSyncJob(ctxB, {
          syncJobId: claimedB[0].id,
          workerId: "w_b_running",
          leaseGeneration: claimedB[0].leaseGeneration,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "SYNC_JOB_LEASE_LOST"
    );

    const requeued = await requeueSyncJobAdmin(adminCtx, {
      syncJobId: claimedB[0].id,
      reason: "Manual recovery requeue",
    });
    assert.strictEqual(requeued.status, "QUEUED");
    assert.strictEqual(requeued.attempts, 0);

    // Verify admin cross-tenant read/audit lists are populated and strictly redacted
    const [adminAccounts, adminJobs, adminWebhooks, adminAudits] = await Promise.all([
      listMarketplaceAccountsAdmin(adminCtx, { targetWorkspaceId: wsA.id }),
      listSyncJobsAdmin(adminCtx, { targetWorkspaceId: wsA.id }),
      listWebhookEventsAdmin(adminCtx, { targetWorkspaceId: wsA.id }),
      listAuditLogsAdmin(adminCtx, { resource: "User" }),
    ]);
    assert.ok(adminAccounts.length >= 3);
    assert.ok(adminJobs.length >= 1);
    assert.ok(adminWebhooks.length >= 1);
    assert.ok(adminAudits.some((l) => l.action === "ADMIN_BUSINESS_OWNER_SUSPENDED"));
  });

  await t.test("7. Real PG Post-Claim Eligibility Revocation, Concurrent Lock Serialization & Pre-Execution Guard (Scenarios 1–14)", async () => {
    // Dedicated isolated account on wsA so prior subtest jobs do not interfere
    const secAcc = await prisma.marketplaceAccount.create({
      data: {
        workspaceId: wsA.id,
        channel: "AMAZON",
        displayName: "Security Guard Account",
        externalSellerId: `amz_sec_${runId}`,
        status: "CONNECTED",
        isActive: true,
        syncEnabled: true,
        lastSyncedAt: new Date("2026-12-01T10:00:00.000Z"),
      },
    });
    const secCred = await prisma.marketplaceCredential.create({
      data: {
        workspaceId: wsA.id,
        marketplaceAccountId: secAcc.id,
        version: 1,
        isActive: true,
        encryptedPayload: `v1:sec_cipher_${runId}`,
        keyVersion: "v1",
      },
    });
    manifest.extraResourceIds.push(secAcc.id, secCred.id);

    const baselineLastSynced = secAcc.lastSyncedAt.getTime();
    const enq1 = await enqueueSyncJob(ctxA, {
      marketplaceAccountId: secAcc.id,
      jobType: "ORDER_SYNC",
      idempotencyKey: `sec_job1_${runId}`,
    });
    const claimedList = await claimPendingSyncJobs(ctxA, {
      workerId: "w_sec_active",
      marketplaceAccountId: secAcc.id,
      jobTypes: ["ORDER_SYNC"],
      limit: 1,
      leaseDurationMs: 60_000,
    });
    assert.strictEqual(claimedList.length, 1);
    const activeJob = claimedList[0];

    // Pre-execution guard passes on active eligible claim
    const execOk = await assertSyncJobExecutable(ctxA, {
      syncJobId: activeJob.id,
      workerId: "w_sec_active",
      leaseGeneration: activeJob.leaseGeneration,
    });
    assert.strictEqual(execOk.executable, true);

    // Scenarios 6, 7, 8, 9: Pre-execution guard lease checks (wrong worker, stale generation, expired lease, non-RUNNING)
    await assert.rejects(
      () =>
        assertSyncJobExecutable(ctxA, {
          syncJobId: activeJob.id,
          workerId: "w_wrong_worker",
          leaseGeneration: activeJob.leaseGeneration,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "SYNC_JOB_LEASE_LOST"
    );
    await assert.rejects(
      () =>
        assertSyncJobExecutable(ctxA, {
          syncJobId: activeJob.id,
          workerId: "w_sec_active",
          leaseGeneration: activeJob.leaseGeneration + 99,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "SYNC_JOB_LEASE_LOST"
    );

    // Non-RUNNING job check (use a separate QUEUED INVENTORY_PUSH job on secAcc)
    const queuedEnq = await enqueueSyncJob(ctxA, {
      marketplaceAccountId: secAcc.id,
      jobType: "INVENTORY_PUSH",
      idempotencyKey: `sec_queued_${runId}`,
    });
    await assert.rejects(
      () =>
        assertSyncJobExecutable(ctxA, {
          syncJobId: queuedEnq.job.id,
          workerId: "w_sec_active",
          leaseGeneration: 0,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "SYNC_JOB_LEASE_LOST"
    );

    // Scenarios 1, 2, 3, 4, 5, 10: Post-claim eligibility revocation rejects heartbeat, complete, and assertSyncJobExecutable without updating lastSyncedAt
    const postClaimRevocations = [
      {
        label: "owner suspended",
        apply: async () => {
          await setBusinessOwnerStatusAdmin(adminCtx, {
            targetUserId: sessionA.user.id,
            nextUserStatus: "SUSPENDED",
            reason: "Post-claim suspend test",
          });
        },
        restore: async () => {
          await setBusinessOwnerStatusAdmin(adminCtx, {
            targetUserId: sessionA.user.id,
            nextUserStatus: "ACTIVE",
            reason: "Restore owner after post-claim suspend test",
          });
        },
        expectedCode: "ACCOUNT_SUSPENDED",
      },
      {
        label: "account inactive (isActive=false)",
        apply: async () => {
          await governMarketplaceAccountAdmin(adminCtx, {
            marketplaceAccountId: secAcc.id,
            isActive: false,
            reason: "Post-claim deactivate test",
          });
        },
        restore: async () => {
          await governMarketplaceAccountAdmin(adminCtx, {
            marketplaceAccountId: secAcc.id,
            isActive: true,
            reason: "Restore isActive",
          });
        },
        expectedCode: "SYSTEM_ACCOUNT_INELIGIBLE",
      },
      {
        label: "account status DISCONNECTED",
        apply: async () => {
          await governMarketplaceAccountAdmin(adminCtx, {
            marketplaceAccountId: secAcc.id,
            nextAccountStatus: "DISCONNECTED",
            reason: "Post-claim disconnect test",
          });
        },
        restore: async () => {
          await governMarketplaceAccountAdmin(adminCtx, {
            marketplaceAccountId: secAcc.id,
            nextAccountStatus: "CONNECTED",
            reason: "Restore CONNECTED",
          });
        },
        expectedCode: "SYSTEM_ACCOUNT_INELIGIBLE",
      },
      {
        label: "account syncEnabled false",
        apply: async () => {
          await governMarketplaceAccountAdmin(adminCtx, {
            marketplaceAccountId: secAcc.id,
            syncEnabled: false,
            reason: "Post-claim disable sync test",
          });
        },
        restore: async () => {
          await governMarketplaceAccountAdmin(adminCtx, {
            marketplaceAccountId: secAcc.id,
            syncEnabled: true,
            reason: "Restore syncEnabled",
          });
        },
        expectedCode: "SYSTEM_ACCOUNT_INELIGIBLE",
      },
    ];

    for (const rev of postClaimRevocations) {
      await rev.apply();
      try {
        const beforeLease = (await getSyncJobById(ctxA, activeJob.id)).leaseExpiresAt.getTime();
        await assert.rejects(
          () =>
            assertSyncJobExecutable(ctxA, {
              syncJobId: activeJob.id,
              workerId: "w_sec_active",
              leaseGeneration: activeJob.leaseGeneration,
            }),
          (err) => err instanceof ContextAuthorizationError && err.code === rev.expectedCode,
          `assertSyncJobExecutable failed check for ${rev.label}`
        );
        await assert.rejects(
          () =>
            heartbeatSyncJob(ctxA, {
              syncJobId: activeJob.id,
              workerId: "w_sec_active",
              leaseGeneration: activeJob.leaseGeneration,
            }),
          (err) => err instanceof ContextAuthorizationError && err.code === rev.expectedCode,
          `heartbeatSyncJob failed check for ${rev.label}`
        );
        await assert.rejects(
          () =>
            completeSyncJob(ctxA, {
              syncJobId: activeJob.id,
              workerId: "w_sec_active",
              leaseGeneration: activeJob.leaseGeneration,
            }),
          (err) => err instanceof ContextAuthorizationError && err.code === rev.expectedCode,
          `completeSyncJob failed check for ${rev.label}`
        );

        const jobAfter = await getSyncJobById(ctxA, activeJob.id);
        assert.strictEqual(jobAfter.status, "RUNNING", `${rev.label} must not complete job`);
        assert.strictEqual(jobAfter.leaseExpiresAt.getTime(), beforeLease, `${rev.label} must not extend lease`);

        const accAfter = await prisma.marketplaceAccount.findUnique({ where: { id: secAcc.id } });
        assert.strictEqual(
          accAfter.lastSyncedAt.getTime(),
          baselineLastSynced,
          `${rev.label}: rejected completeSyncJob must NOT update lastSyncedAt`
        );
      } finally {
        await rev.restore();
      }
    }

    // Deterministic PG concurrency race: admin disables syncEnabled while completeSyncJob is queued on MarketplaceAccount lock -> completeSyncJob MUST see committed syncEnabled=false and reject
    await prisma.$transaction(
      async (blockerTx) => {
        const pidRows = await blockerTx.$queryRaw`SELECT pg_backend_pid()::int AS pid`;
        const blockerPid = pidRows[0].pid;
        await blockerTx.$queryRaw`
          SELECT "id" FROM "MarketplaceAccount" WHERE "id" = ${secAcc.id} FOR UPDATE
        `;

        let adminDone = false;
        const adminPromise = governMarketplaceAccountAdmin(adminCtx, {
          marketplaceAccountId: secAcc.id,
          syncEnabled: false,
          reason: "Concurrent governance disable race",
        }).finally(() => {
          adminDone = true;
        });

        let adminPid = null;
        const deadline1 = Date.now() + 8000;
        while (Date.now() < deadline1 && !adminDone) {
          const waiting = await prisma.$queryRaw`
            SELECT "pid"::int AS pid
            FROM pg_stat_activity
            WHERE ${blockerPid} = ANY(pg_blocking_pids("pid"))
            LIMIT 1
          `;
          if (waiting.length > 0) {
            adminPid = waiting[0].pid;
            break;
          }
          await new Promise((r) => setTimeout(r, 10));
        }
        assert.ok(adminPid, "Expected governMarketplaceAccountAdmin to queue behind account lock");

        let completeDone = false;
        const completePromise = completeSyncJob(ctxA, {
          syncJobId: activeJob.id,
          workerId: "w_sec_active",
          leaseGeneration: activeJob.leaseGeneration,
        }).finally(() => {
          completeDone = true;
        });

        let workerQueued = false;
        const deadline2 = Date.now() + 8000;
        while (Date.now() < deadline2 && !completeDone) {
          const waiters = await prisma.$queryRaw`
            SELECT "pid"::int AS pid
            FROM pg_stat_activity
            WHERE "pid" <> ${adminPid}
              AND (
                ${adminPid} = ANY(pg_blocking_pids("pid"))
                OR ${blockerPid} = ANY(pg_blocking_pids("pid"))
              )
          `;
          if (waiters.length > 0) {
            workerQueued = true;
            break;
          }
          await new Promise((r) => setTimeout(r, 10));
        }
        assert.ok(workerQueued, "Expected completeSyncJob to queue on MarketplaceAccount behind admin TX");

        // Save promises on outer scope via tx-external handles below
        manifest.__pendingRace = [adminPromise, completePromise];
      },
      { maxWait: 10_000, timeout: 20_000 }
    );

    const [adminRaceRes, completeRaceRes] = await Promise.allSettled(manifest.__pendingRace);
    delete manifest.__pendingRace;
    assert.strictEqual(adminRaceRes.status, "fulfilled");
    assert.strictEqual(completeRaceRes.status, "rejected");
    assert.ok(
      completeRaceRes.reason instanceof ContextAuthorizationError &&
        completeRaceRes.reason.code === "SYSTEM_ACCOUNT_INELIGIBLE"
    );
    const postRaceAcc = await prisma.marketplaceAccount.findUnique({ where: { id: secAcc.id } });
    assert.strictEqual(postRaceAcc.lastSyncedAt.getTime(), baselineLastSynced);

    // Re-enable secAcc and verify Scenario 9: expired lease fails assertSyncJobExecutable
    await governMarketplaceAccountAdmin(adminCtx, {
      marketplaceAccountId: secAcc.id,
      syncEnabled: true,
      reason: "Restore after concurrent race",
    });
    await prisma.marketplaceSyncJob.update({
      where: { id: activeJob.id },
      data: { leaseExpiresAt: new Date(Date.now() - 5_000) },
    });
    await assert.rejects(
      () =>
        assertSyncJobExecutable(ctxA, {
          syncJobId: activeJob.id,
          workerId: "w_sec_active",
          leaseGeneration: activeJob.leaseGeneration,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "SYNC_JOB_LEASE_LOST"
    );

    // Cancel activeJob to keep slot clean for remaining subtests
    await cancelSyncJobAdmin(adminCtx, {
      syncJobId: activeJob.id,
      reason: "Cleanup sec activeJob",
    });

    // Scenarios 11 & 12: Workspace-wide claim skips ineligible account rows while claiming eligible rows;
    // explicit-account claim continues to reject each ineligible condition
    const ineligibleAcc = await prisma.marketplaceAccount.create({
      data: {
        workspaceId: wsA.id,
        channel: "AMAZON",
        displayName: "Ineligible Claim Test",
        externalSellerId: `amz_inelig_${runId}`,
        status: "CONNECTED",
        isActive: true,
        syncEnabled: true,
      },
    });
    manifest.extraResourceIds.push(ineligibleAcc.id);
    const jobOnInelig = await enqueueSyncJob(ctxA, {
      marketplaceAccountId: ineligibleAcc.id,
      jobType: "SHIPMENT_SYNC",
      idempotencyKey: `job_inelig_${runId}`,
    });

    // Mark ineligibleAcc syncEnabled=false AFTER enqueue; queuedEnq on secAcc remains eligible!
    await governMarketplaceAccountAdmin(adminCtx, {
      marketplaceAccountId: ineligibleAcc.id,
      syncEnabled: false,
      reason: "Workspace-wide claim skip check",
    });

    // Also explicitly reject explicit-account claim across each ineligible condition
    for (const checkCase of [
      {
        label: "syncEnabled=false",
        apply: async () => {},
        restore: async () => {},
        code: "SYSTEM_ACCOUNT_INELIGIBLE",
      },
      {
        label: "DISCONNECTED",
        apply: async () => {
          await governMarketplaceAccountAdmin(adminCtx, {
            marketplaceAccountId: ineligibleAcc.id,
            nextAccountStatus: "DISCONNECTED",
            syncEnabled: true,
            reason: "Explicit claim check",
          });
        },
        restore: async () => {},
        code: "SYSTEM_ACCOUNT_INELIGIBLE",
      },
      {
        label: "isActive=false",
        apply: async () => {
          await governMarketplaceAccountAdmin(adminCtx, {
            marketplaceAccountId: ineligibleAcc.id,
            nextAccountStatus: "CONNECTED",
            isActive: false,
            reason: "Explicit claim check",
          });
        },
        restore: async () => {
          await governMarketplaceAccountAdmin(adminCtx, {
            marketplaceAccountId: ineligibleAcc.id,
            isActive: true,
            syncEnabled: false,
            reason: "Keep ineligible for workspace poll check",
          });
        },
        code: "SYSTEM_ACCOUNT_INELIGIBLE",
      },
    ]) {
      await checkCase.apply();
      await assert.rejects(
        () =>
          claimPendingSyncJobs(ctxA, {
            workerId: "w_explicit_inelig",
            marketplaceAccountId: ineligibleAcc.id,
            limit: 5,
          }),
        (err) => err instanceof ContextAuthorizationError && err.code === checkCase.code,
        `Explicit claim must fail for ${checkCase.label}`
      );
      await checkCase.restore();
    }

    // Cancel any other lingering QUEUED jobs in wsA except queuedEnq (secAcc) and jobOnInelig (ineligibleAcc)
    await prisma.marketplaceSyncJob.updateMany({
      where: {
        workspaceId: wsA.id,
        status: "QUEUED",
        id: { notIn: [queuedEnq.job.id, jobOnInelig.job.id] },
      },
      data: { status: "CANCELLED", completedAt: new Date() },
    });

    // Workspace-wide claim (NO marketplaceAccountId filter): claims ONLY secAcc's queuedEnq and skips ineligibleAcc
    const wsWideClaimed = await claimPendingSyncJobs(ctxA, {
      workerId: "w_ws_wide",
      limit: 10,
    });
    assert.strictEqual(wsWideClaimed.length, 1);
    assert.strictEqual(wsWideClaimed[0].id, queuedEnq.job.id);
    assert.strictEqual((await getSyncJobById(ctxA, jobOnInelig.job.id)).status, "QUEUED");
    await completeSyncJob(ctxA, {
      syncJobId: wsWideClaimed[0].id,
      workerId: "w_ws_wide",
      leaseGeneration: wsWideClaimed[0].leaseGeneration,
    });

    // Scenario 14 (Approved Admin Requeue Option A):
    // 1. Unauthorized tenant / forged admin requeue must reject
    await assert.rejects(
      () =>
        requeueSyncJobAdmin(ctxA, {
          syncJobId: jobOnInelig.job.id,
          reason: "Unauthorized tenant requeue attempt",
        }),
      (err) => err instanceof ContextAuthorizationError && err.code === "CONTEXT_KIND_MISMATCH"
    );
    await assert.rejects(
      () =>
        requeueSyncJobAdmin(
          { kind: "PLATFORM_ADMIN", actorId: adminCtx.actorId },
          { syncJobId: jobOnInelig.job.id, reason: "Forged admin provenance" }
        ),
      (err) => err instanceof ContextAuthorizationError && err.code === "INVALID_CONTEXT_PROVENANCE"
    );

    // 2. Authorized admin can requeue CANCELLED job while syncEnabled=false -> stays QUEUED & unclaimable
    await cancelSyncJobAdmin(adminCtx, {
      syncJobId: jobOnInelig.job.id,
      reason: "Cancel before requeue eligibility test",
    });
    const requeuedInelig = await requeueSyncJobAdmin(adminCtx, {
      syncJobId: jobOnInelig.job.id,
      reason: "Requeue on syncEnabled=false account",
    });
    assert.strictEqual(requeuedInelig.status, "QUEUED");
    assert.strictEqual(requeuedInelig.attempts, 0);

    const requeueAudits = await prisma.auditLog.findMany({
      where: {
        resourceId: jobOnInelig.job.id,
        action: "ADMIN_SYNC_JOB_REQUEUED",
      },
      orderBy: { createdAt: "desc" },
    });
    assert.ok(requeueAudits.length >= 1);
    assert.strictEqual(requeueAudits[0].metadata.previousStatus, "CANCELLED");
    assert.strictEqual(requeueAudits[0].metadata.targetWorkspaceId, wsA.id);

    const wsWideWhileInelig = await claimPendingSyncJobs(ctxA, {
      workerId: "w_should_skip_requeued",
      limit: 10,
    });
    assert.strictEqual(
      wsWideWhileInelig.some((j) => j.id === jobOnInelig.job.id),
      false,
      "Requeued job on ineligible account must remain unclaimable via workspace-wide poll"
    );
    await assert.rejects(
      () =>
        claimPendingSyncJobs(ctxA, {
          workerId: "w_explicit_requeued_sync_off",
          marketplaceAccountId: ineligibleAcc.id,
        }),
      (err) => err instanceof ContextAuthorizationError && err.code === "SYSTEM_ACCOUNT_INELIGIBLE"
    );

    // 3. Owner suspension also prevents explicit and workspace-wide claim of requeued job
    await governMarketplaceAccountAdmin(adminCtx, {
      marketplaceAccountId: ineligibleAcc.id,
      syncEnabled: true,
      reason: "Restore syncEnabled before owner suspension test",
    });
    await setBusinessOwnerStatusAdmin(adminCtx, {
      targetUserId: sessionA.user.id,
      nextUserStatus: "SUSPENDED",
      reason: "Verify owner suspension blocks claim of requeued job",
    });
    await assert.rejects(
      () =>
        claimPendingSyncJobs(ctxA, {
          workerId: "w_owner_susp",
          marketplaceAccountId: ineligibleAcc.id,
        }),
      (err) => err instanceof ContextAuthorizationError && err.code === "ACCOUNT_SUSPENDED"
    );
    assert.deepStrictEqual(
      await claimPendingSyncJobs(ctxA, { workerId: "w_ws_owner_susp", limit: 10 }),
      []
    );
    await setBusinessOwnerStatusAdmin(adminCtx, {
      targetUserId: sessionA.user.id,
      nextUserStatus: "ACTIVE",
      reason: "Reinstate owner after claim test",
    });

    // 4. Restoring all four conditions makes the requeued job claimable & executable again
    const reclaimedRestored = await claimPendingSyncJobs(ctxA, {
      workerId: "w_restored_requeued",
      marketplaceAccountId: ineligibleAcc.id,
      limit: 1,
    });
    assert.strictEqual(reclaimedRestored.length, 1);
    assert.strictEqual(reclaimedRestored[0].id, jobOnInelig.job.id);
    const guardRestored = await assertSyncJobExecutable(ctxA, {
      syncJobId: jobOnInelig.job.id,
      workerId: "w_restored_requeued",
      leaseGeneration: reclaimedRestored[0].leaseGeneration,
    });
    assert.strictEqual(guardRestored.executable, true);

    // 5. Also verify requeuing a terminally FAILED job while account DISCONNECTED behaves identically
    const failedTerminally = await failSyncJob(ctxA, {
      syncJobId: jobOnInelig.job.id,
      workerId: "w_restored_requeued",
      leaseGeneration: reclaimedRestored[0].leaseGeneration,
      errorMessage: "Force FAILED to test admin requeue on FAILED state",
      retryable: false,
    });
    assert.strictEqual(failedTerminally.status, "FAILED");
    await governMarketplaceAccountAdmin(adminCtx, {
      marketplaceAccountId: ineligibleAcc.id,
      nextAccountStatus: "DISCONNECTED",
      reason: "Disconnect before FAILED admin requeue",
    });
    const requeuedFailed = await requeueSyncJobAdmin(adminCtx, {
      syncJobId: jobOnInelig.job.id,
      reason: "Admin requeue FAILED job while DISCONNECTED",
    });
    assert.strictEqual(requeuedFailed.status, "QUEUED");
    assert.deepStrictEqual(
      await claimPendingSyncJobs(ctxA, { workerId: "w_skip_disc_requeued", limit: 10 }),
      []
    );
    await governMarketplaceAccountAdmin(adminCtx, {
      marketplaceAccountId: ineligibleAcc.id,
      nextAccountStatus: "CONNECTED",
      reason: "Restore CONNECTED so requeued FAILED job claims and completes",
    });
    const claimedFailedAfterRestore = await claimPendingSyncJobs(ctxA, {
      workerId: "w_complete_requeued_failed",
      marketplaceAccountId: ineligibleAcc.id,
      limit: 1,
    });
    assert.strictEqual(claimedFailedAfterRestore.length, 1);
    assert.strictEqual(claimedFailedAfterRestore[0].id, jobOnInelig.job.id);
    const completedAfterRestore = await completeSyncJob(ctxA, {
      syncJobId: jobOnInelig.job.id,
      workerId: "w_complete_requeued_failed",
      leaseGeneration: claimedFailedAfterRestore[0].leaseGeneration,
    });
    assert.strictEqual(completedAfterRestore.status, "COMPLETED");

    // Scenario 13 (Approved OAuth Refresh Option A):
    // Rejected at acquireTokenRefreshLock & completeTokenRefreshPersistence for:
    // DISCONNECTED, SUSPENDED, isActive=false, and owner SUSPENDED.
    await governMarketplaceAccountAdmin(adminCtx, {
      marketplaceAccountId: secAcc.id,
      nextAccountStatus: "DISCONNECTED",
      reason: "OAuth lock disconnect test",
    });
    await assert.rejects(
      () =>
        acquireTokenRefreshLock(ctxA, {
          marketplaceAccountId: secAcc.id,
          lockOwner: "oauth_disc",
        }),
      (err) => err instanceof ContextAuthorizationError && err.code === "SYSTEM_ACCOUNT_INELIGIBLE"
    );
    await governMarketplaceAccountAdmin(adminCtx, {
      marketplaceAccountId: secAcc.id,
      nextAccountStatus: "SUSPENDED",
      reason: "OAuth lock suspend test",
    });
    await assert.rejects(
      () =>
        acquireTokenRefreshLock(ctxA, {
          marketplaceAccountId: secAcc.id,
          lockOwner: "oauth_susp",
        }),
      (err) => err instanceof ContextAuthorizationError && err.code === "SYSTEM_ACCOUNT_INELIGIBLE"
    );
    await governMarketplaceAccountAdmin(adminCtx, {
      marketplaceAccountId: secAcc.id,
      nextAccountStatus: "CONNECTED",
      isActive: false,
      reason: "OAuth lock isActive=false test",
    });
    await assert.rejects(
      () =>
        acquireTokenRefreshLock(ctxA, {
          marketplaceAccountId: secAcc.id,
          lockOwner: "oauth_inactive",
        }),
      (err) => err instanceof ContextAuthorizationError && err.code === "SYSTEM_ACCOUNT_INELIGIBLE"
    );
    await governMarketplaceAccountAdmin(adminCtx, {
      marketplaceAccountId: secAcc.id,
      isActive: true,
      reason: "Restore isActive before owner suspend OAuth test",
    });
    await setBusinessOwnerStatusAdmin(adminCtx, {
      targetUserId: sessionA.user.id,
      nextUserStatus: "SUSPENDED",
      reason: "OAuth owner suspended check",
    });
    await assert.rejects(
      () =>
        acquireTokenRefreshLock(ctxA, {
          marketplaceAccountId: secAcc.id,
          lockOwner: "oauth_owner_susp",
        }),
      (err) => err instanceof ContextAuthorizationError && err.code === "ACCOUNT_SUSPENDED"
    );
    await setBusinessOwnerStatusAdmin(adminCtx, {
      targetUserId: sessionA.user.id,
      nextUserStatus: "ACTIVE",
      reason: "Restore owner",
    });

    // Mid-flight revocation between acquireTokenRefreshLock and completeTokenRefreshPersistence blocks persistence across all 4 blocked cases
    const midflightCases = [
      {
        label: "DISCONNECTED",
        apply: async () => {
          await governMarketplaceAccountAdmin(adminCtx, {
            marketplaceAccountId: secAcc.id,
            nextAccountStatus: "DISCONNECTED",
            reason: "Disconnect after OAuth lock acquired",
          });
        },
        restore: async () => {
          await governMarketplaceAccountAdmin(adminCtx, {
            marketplaceAccountId: secAcc.id,
            nextAccountStatus: "CONNECTED",
            reason: "Restore CONNECTED",
          });
        },
        expectedCode: "SYSTEM_ACCOUNT_INELIGIBLE",
      },
      {
        label: "SUSPENDED",
        apply: async () => {
          await governMarketplaceAccountAdmin(adminCtx, {
            marketplaceAccountId: secAcc.id,
            nextAccountStatus: "SUSPENDED",
            reason: "Suspend account after OAuth lock acquired",
          });
        },
        restore: async () => {
          await governMarketplaceAccountAdmin(adminCtx, {
            marketplaceAccountId: secAcc.id,
            nextAccountStatus: "CONNECTED",
            reason: "Restore CONNECTED",
          });
        },
        expectedCode: "SYSTEM_ACCOUNT_INELIGIBLE",
      },
      {
        label: "isActive=false",
        apply: async () => {
          await governMarketplaceAccountAdmin(adminCtx, {
            marketplaceAccountId: secAcc.id,
            isActive: false,
            reason: "Deactivate account after OAuth lock acquired",
          });
        },
        restore: async () => {
          await governMarketplaceAccountAdmin(adminCtx, {
            marketplaceAccountId: secAcc.id,
            isActive: true,
            reason: "Restore isActive",
          });
        },
        expectedCode: "SYSTEM_ACCOUNT_INELIGIBLE",
      },
      {
        label: "owner SUSPENDED",
        apply: async () => {
          await setBusinessOwnerStatusAdmin(adminCtx, {
            targetUserId: sessionA.user.id,
            nextUserStatus: "SUSPENDED",
            reason: "Suspend owner after OAuth lock acquired",
          });
        },
        restore: async () => {
          await setBusinessOwnerStatusAdmin(adminCtx, {
            targetUserId: sessionA.user.id,
            nextUserStatus: "ACTIVE",
            reason: "Restore owner",
          });
        },
        expectedCode: "ACCOUNT_SUSPENDED",
      },
    ];

    for (const mf of midflightCases) {
      const ownerTag = `oauth_revoke_${mf.label.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
      const lockForRevoke = await acquireTokenRefreshLock(ctxA, {
        marketplaceAccountId: secAcc.id,
        lockOwner: ownerTag,
        lockDurationMs: 30_000,
      });
      await mf.apply();
      await assert.rejects(
        () =>
          completeTokenRefreshPersistence(ctxA, {
            marketplaceAccountId: secAcc.id,
            lockOwner: ownerTag,
            tokenRefreshGeneration: lockForRevoke.tokenRefreshGeneration,
            encryptedPayload: "should_not_persist",
            keyVersion: "v2",
          }),
        (err) => err instanceof ContextAuthorizationError && err.code === mf.expectedCode,
        `completeTokenRefreshPersistence must reject mid-flight ${mf.label}`
      );
      assert.strictEqual(
        await prisma.marketplaceCredential.count({ where: { marketplaceAccountId: secAcc.id } }),
        1
      );
      await releaseTokenRefreshLock(ctxA, {
        marketplaceAccountId: secAcc.id,
        lockOwner: ownerTag,
        tokenRefreshGeneration: lockForRevoke.tokenRefreshGeneration,
      });
      await mf.restore();
    }

    // Approved Option A positive cases verified independently:
    // Case A: status === "ERROR" with syncEnabled === true permits acquisition & persistence
    await governMarketplaceAccountAdmin(adminCtx, {
      marketplaceAccountId: secAcc.id,
      nextAccountStatus: "ERROR",
      isActive: true,
      syncEnabled: true,
      reason: "Verify approved OAuth Option A under ERROR status",
    });
    const lockInErrorOnly = await acquireTokenRefreshLock(ctxA, {
      marketplaceAccountId: secAcc.id,
      lockOwner: "oauth_err_recovery",
    });
    const rotatedInErrorOnly = await completeTokenRefreshPersistence(ctxA, {
      marketplaceAccountId: secAcc.id,
      lockOwner: "oauth_err_recovery",
      tokenRefreshGeneration: lockInErrorOnly.tokenRefreshGeneration,
      encryptedPayload: `v2:err_recovery_${runId}`,
      keyVersion: "v2",
    });
    assert.strictEqual(rotatedInErrorOnly.credential.version, 2);

    // Case B: status === "CONNECTED" with syncEnabled === false permits acquisition & persistence
    await governMarketplaceAccountAdmin(adminCtx, {
      marketplaceAccountId: secAcc.id,
      nextAccountStatus: "CONNECTED",
      isActive: true,
      syncEnabled: false,
      reason: "Verify approved OAuth Option A under syncEnabled=false",
    });
    const lockInSyncOffOnly = await acquireTokenRefreshLock(ctxA, {
      marketplaceAccountId: secAcc.id,
      lockOwner: "oauth_sync_off",
    });
    const rotatedInSyncOffOnly = await completeTokenRefreshPersistence(ctxA, {
      marketplaceAccountId: secAcc.id,
      lockOwner: "oauth_sync_off",
      tokenRefreshGeneration: lockInSyncOffOnly.tokenRefreshGeneration,
      encryptedPayload: `v3:sync_off_recovery_${runId}`,
      keyVersion: "v3",
    });
    assert.strictEqual(rotatedInSyncOffOnly.credential.version, 3);
  });

  await t.test("8. Real PG Webhook Ingestion & Failed Retry Eligibility Verification (Scenarios 15–16)", async () => {
    const { privateKey, pem } = createSelfSignedX509KeypairAndCertPem();
    let forceWebhookFail = false;
    let resolvedHookCallCount = 0;

    const webhookSvc = createWebhookServiceInternal({
      snsAllowedRegions: ["eu-west-1"],
      snsAllowedTopicArns: ["arn:aws:sns:eu-west-1:123456789012:oms-spapi-orders"],
      fetchSigningCertificatePem: async () => pem,
      onProcessResolvedEventInTx: async ({ isRetry }) => {
        if (forceWebhookFail && !isRetry) {
          throw new DomainConflictError("Simulated webhook failure before revocation", "WH_PRE_REVOKE_FAIL");
        }
        resolvedHookCallCount += 1;
      },
    });

    const whAcc = await prisma.marketplaceAccount.create({
      data: {
        workspaceId: wsA.id,
        channel: "AMAZON",
        displayName: "Webhook Eligibility Test",
        externalSellerId: `amz_wh_elig_${runId}`,
        status: "CONNECTED",
        isActive: true,
        syncEnabled: true,
      },
    });
    manifest.extraResourceIds.push(whAcc.id);

    // 1. Suspended Business Owner -> ingestWebhookEvent persists IGNORED & creates ZERO sync jobs
    await setBusinessOwnerStatusAdmin(adminCtx, {
      targetUserId: sessionA.user.id,
      nextUserStatus: "SUSPENDED",
      reason: "Webhook owner suspended test",
    });
    const preJobCountOwnerSusp = await prisma.marketplaceSyncJob.count({
      where: { marketplaceAccountId: whAcc.id },
    });
    const whOwnerSusp = await webhookSvc.ingestWebhookEvent({
      channel: "AMAZON",
      transport: "SNS_HTTP",
      receivedUuid: crypto.randomUUID(),
      enqueueOrderSync: true,
      snsEnvelope: buildSignedSnsEnvelope({
        privateKey,
        messageId: `wh_owner_susp_${runId}`,
        sellerId: whAcc.externalSellerId,
      }),
    });
    assert.strictEqual(whOwnerSusp.webhookEvent.resolutionStatus, "IGNORED");
    assert.strictEqual(whOwnerSusp.webhookEvent.workspaceId, wsA.id);
    assert.strictEqual(whOwnerSusp.syncJob, null);
    assert.strictEqual(
      await prisma.marketplaceSyncJob.count({ where: { marketplaceAccountId: whAcc.id } }),
      preJobCountOwnerSusp
    );
    await setBusinessOwnerStatusAdmin(adminCtx, {
      targetUserId: sessionA.user.id,
      nextUserStatus: "ACTIVE",
      reason: "Restore owner after webhook test",
    });

    // 2. Inactive MarketplaceAccount (isActive=false) -> IGNORED & ZERO sync jobs
    await governMarketplaceAccountAdmin(adminCtx, {
      marketplaceAccountId: whAcc.id,
      isActive: false,
      reason: "Webhook isActive=false test",
    });
    const whInactive = await webhookSvc.ingestWebhookEvent({
      channel: "AMAZON",
      transport: "SNS_HTTP",
      receivedUuid: crypto.randomUUID(),
      enqueueOrderSync: true,
      snsEnvelope: buildSignedSnsEnvelope({
        privateKey,
        messageId: `wh_inactive_${runId}`,
        sellerId: whAcc.externalSellerId,
      }),
    });
    assert.strictEqual(whInactive.webhookEvent.resolutionStatus, "IGNORED");
    assert.strictEqual(whInactive.syncJob, null);
    assert.strictEqual(
      await prisma.marketplaceSyncJob.count({ where: { marketplaceAccountId: whAcc.id } }),
      preJobCountOwnerSusp
    );

    // 3. Non-CONNECTED account status (SUSPENDED and ERROR) -> IGNORED & ZERO sync jobs
    for (const nonConnStatus of ["SUSPENDED", "ERROR"]) {
      await governMarketplaceAccountAdmin(adminCtx, {
        marketplaceAccountId: whAcc.id,
        isActive: true,
        nextAccountStatus: nonConnStatus,
        reason: `Webhook status=${nonConnStatus} test`,
      });
      const whNonConn = await webhookSvc.ingestWebhookEvent({
        channel: "AMAZON",
        transport: "SNS_HTTP",
        receivedUuid: crypto.randomUUID(),
        enqueueOrderSync: true,
        snsEnvelope: buildSignedSnsEnvelope({
          privateKey,
          messageId: `wh_${nonConnStatus}_${runId}`,
          sellerId: whAcc.externalSellerId,
        }),
      });
      assert.strictEqual(whNonConn.webhookEvent.resolutionStatus, "IGNORED");
      assert.strictEqual(whNonConn.syncJob, null);
      assert.strictEqual(
        await prisma.marketplaceSyncJob.count({ where: { marketplaceAccountId: whAcc.id } }),
        preJobCountOwnerSusp
      );
    }

    // 4. syncEnabled === false (on active CONNECTED account) -> IGNORED & zero sync jobs & no resolved handler
    await governMarketplaceAccountAdmin(adminCtx, {
      marketplaceAccountId: whAcc.id,
      nextAccountStatus: "CONNECTED",
      isActive: true,
      syncEnabled: false,
      reason: "Webhook syncEnabled=false test",
    });
    const hookCountBeforeSyncDisabled = resolvedHookCallCount;
    const syncDisabledEnvelope = buildSignedSnsEnvelope({
      privateKey,
      messageId: `wh_sync_disabled_${runId}`,
      sellerId: whAcc.externalSellerId,
    });
    const whSyncDisabled = await webhookSvc.ingestWebhookEvent({
      channel: "AMAZON",
      transport: "SNS_HTTP",
      receivedUuid: crypto.randomUUID(),
      enqueueOrderSync: true,
      snsEnvelope: syncDisabledEnvelope,
    });
    assert.strictEqual(whSyncDisabled.recorded, true);
    assert.strictEqual(whSyncDisabled.webhookEvent.resolutionStatus, "IGNORED");
    assert.strictEqual(whSyncDisabled.syncJob, null);
    assert.strictEqual(resolvedHookCallCount, hookCountBeforeSyncDisabled);
    assert.strictEqual(
      await prisma.marketplaceSyncJob.count({ where: { marketplaceAccountId: whAcc.id } }),
      preJobCountOwnerSusp
    );
    const syncDisabledAudit = await prisma.auditLog.findFirst({
      where: {
        resourceId: whSyncDisabled.webhookEvent.id,
        action: "WEBHOOK_EVENT_IGNORED",
      },
    });
    assert.ok(syncDisabledAudit);
    assert.strictEqual(syncDisabledAudit.metadata.syncEnabled, false);

    // Duplicate redelivery of syncEnabled=false IGNORED event stays idempotent with 1 row & 0 jobs
    const dupIgnored = await webhookSvc.ingestWebhookEvent({
      channel: "AMAZON",
      transport: "SNS_HTTP",
      receivedUuid: crypto.randomUUID(),
      enqueueOrderSync: true,
      snsEnvelope: syncDisabledEnvelope,
    });
    assert.strictEqual(dupIgnored.recorded, false);
    assert.strictEqual(dupIgnored.duplicate, true);
    assert.strictEqual(dupIgnored.retryRequired, false);
    assert.strictEqual(dupIgnored.webhookEvent.id, whSyncDisabled.webhookEvent.id);
    assert.strictEqual(dupIgnored.webhookEvent.resolutionStatus, "IGNORED");
    assert.strictEqual(dupIgnored.syncJob, null);
    assert.strictEqual(
      await prisma.webhookEvent.count({
        where: { marketplaceAccountId: whAcc.id, externalEventId: `wh_sync_disabled_${runId}` },
      }),
      1
    );
    assert.strictEqual(
      await prisma.marketplaceSyncJob.count({ where: { marketplaceAccountId: whAcc.id } }),
      0
    );

    // 5. Failed webhook retry AFTER eligibility has been revoked (suspended owner, inactive account, DISCONNECTED, syncEnabled=false)
    await governMarketplaceAccountAdmin(adminCtx, {
      marketplaceAccountId: whAcc.id,
      nextAccountStatus: "CONNECTED",
      isActive: true,
      syncEnabled: true,
      reason: "Enable for creating FAILED webhooks",
    });
    forceWebhookFail = true;
    const failForOwnerSusp = await webhookSvc.ingestWebhookEvent({
      channel: "AMAZON",
      transport: "SNS_HTTP",
      receivedUuid: crypto.randomUUID(),
      snsEnvelope: buildSignedSnsEnvelope({
        privateKey,
        messageId: `wh_retry_owner_susp_${runId}`,
        sellerId: whAcc.externalSellerId,
      }),
    });
    const failForInactive = await webhookSvc.ingestWebhookEvent({
      channel: "AMAZON",
      transport: "SNS_HTTP",
      receivedUuid: crypto.randomUUID(),
      snsEnvelope: buildSignedSnsEnvelope({
        privateKey,
        messageId: `wh_retry_inactive_${runId}`,
        sellerId: whAcc.externalSellerId,
      }),
    });
    const failForSyncDisabled = await webhookSvc.ingestWebhookEvent({
      channel: "AMAZON",
      transport: "SNS_HTTP",
      receivedUuid: crypto.randomUUID(),
      snsEnvelope: buildSignedSnsEnvelope({
        privateKey,
        messageId: `wh_retry_sync_dis_${runId}`,
        sellerId: whAcc.externalSellerId,
      }),
    });
    const failForEligibleRepeatedRetry = await webhookSvc.ingestWebhookEvent({
      channel: "AMAZON",
      transport: "SNS_HTTP",
      receivedUuid: crypto.randomUUID(),
      snsEnvelope: buildSignedSnsEnvelope({
        privateKey,
        messageId: `wh_retry_repeat_ok_${runId}`,
        sellerId: whAcc.externalSellerId,
      }),
    });
    forceWebhookFail = false;

    // Revoke owner -> retry transitions FAILED -> IGNORED with 0 sync jobs
    await setBusinessOwnerStatusAdmin(adminCtx, {
      targetUserId: sessionA.user.id,
      nextUserStatus: "SUSPENDED",
      reason: "Revoke owner before webhook retry",
    });
    const retriedOwnerSusp = await webhookSvc.retryFailedWebhookEvent(adminCtx, {
      webhookEventId: failForOwnerSusp.webhookEvent.id,
      enqueueOrderSync: true,
      reason: "Retry while owner suspended",
    });
    assert.strictEqual(retriedOwnerSusp.retried, true);
    assert.strictEqual(retriedOwnerSusp.webhookEvent.resolutionStatus, "IGNORED");
    assert.strictEqual(retriedOwnerSusp.syncJob, null);
    assert.strictEqual(
      await prisma.marketplaceSyncJob.count({ where: { marketplaceAccountId: whAcc.id } }),
      0
    );
    await setBusinessOwnerStatusAdmin(adminCtx, {
      targetUserId: sessionA.user.id,
      nextUserStatus: "ACTIVE",
      reason: "Restore owner",
    });

    // Revoke account isActive=false -> retry transitions FAILED -> IGNORED with 0 sync jobs
    await governMarketplaceAccountAdmin(adminCtx, {
      marketplaceAccountId: whAcc.id,
      isActive: false,
      reason: "Deactivate account before webhook retry",
    });
    const retriedInactive = await webhookSvc.retryFailedWebhookEvent(ctxA, {
      webhookEventId: failForInactive.webhookEvent.id,
      enqueueOrderSync: true,
      reason: "Retry while account inactive",
    });
    assert.strictEqual(retriedInactive.retried, true);
    assert.strictEqual(retriedInactive.webhookEvent.resolutionStatus, "IGNORED");
    assert.strictEqual(retriedInactive.syncJob, null);
    assert.strictEqual(
      await prisma.marketplaceSyncJob.count({ where: { marketplaceAccountId: whAcc.id } }),
      0
    );

    // Disable syncEnabled=false on active CONNECTED account -> retry transitions FAILED -> IGNORED with 0 sync jobs
    await governMarketplaceAccountAdmin(adminCtx, {
      marketplaceAccountId: whAcc.id,
      isActive: true,
      nextAccountStatus: "CONNECTED",
      syncEnabled: false,
      reason: "Disable outbound sync before webhook retry",
    });
    const hookCountBeforeSyncDisabledRetry = resolvedHookCallCount;
    const retriedSyncDisabled = await webhookSvc.retryFailedWebhookEvent(ctxA, {
      webhookEventId: failForSyncDisabled.webhookEvent.id,
      enqueueOrderSync: true,
      reason: "Retry while syncEnabled=false",
    });
    assert.strictEqual(retriedSyncDisabled.retried, true);
    assert.strictEqual(retriedSyncDisabled.alreadyProcessed, false);
    assert.strictEqual(retriedSyncDisabled.webhookEvent.resolutionStatus, "IGNORED");
    assert.strictEqual(retriedSyncDisabled.syncJob, null);
    assert.strictEqual(resolvedHookCallCount, hookCountBeforeSyncDisabledRetry);
    assert.strictEqual(
      await prisma.marketplaceSyncJob.count({ where: { marketplaceAccountId: whAcc.id } }),
      0
    );
    const retrySyncDisabledAudit = await prisma.auditLog.findFirst({
      where: {
        resourceId: failForSyncDisabled.webhookEvent.id,
        action: "WEBHOOK_EVENT_IGNORED",
      },
      orderBy: { createdAt: "desc" },
    });
    assert.ok(retrySyncDisabledAudit);
    assert.strictEqual(retrySyncDisabledAudit.metadata.originalStatus, "FAILED");
    assert.strictEqual(retrySyncDisabledAudit.metadata.resultingStatus, "IGNORED");
    assert.strictEqual(retrySyncDisabledAudit.metadata.syncEnabled, false);

    // Repeated retry on already-IGNORED event is a safe no-op with 0 sync jobs
    const repeatedIgnoredRetry = await webhookSvc.retryFailedWebhookEvent(ctxA, {
      webhookEventId: failForSyncDisabled.webhookEvent.id,
      enqueueOrderSync: true,
      reason: "Second retry after IGNORED",
    });
    assert.strictEqual(repeatedIgnoredRetry.retried, false);
    assert.strictEqual(repeatedIgnoredRetry.alreadyProcessed, true);
    assert.strictEqual(repeatedIgnoredRetry.webhookEvent.resolutionStatus, "IGNORED");
    assert.strictEqual(repeatedIgnoredRetry.syncJob, null);
    assert.strictEqual(
      await prisma.marketplaceSyncJob.count({ where: { marketplaceAccountId: whAcc.id } }),
      0
    );

    // Restore syncEnabled=true -> eligible failed retry enqueues 1 ORDER_SYNC; repeated retry creates 0 additional sync jobs
    await governMarketplaceAccountAdmin(adminCtx, {
      marketplaceAccountId: whAcc.id,
      syncEnabled: true,
      reason: "Restore syncEnabled for eligible retry check",
    });
    const retriedEligibleOnce = await webhookSvc.retryFailedWebhookEvent(ctxA, {
      webhookEventId: failForEligibleRepeatedRetry.webhookEvent.id,
      enqueueOrderSync: true,
      reason: "Eligible retry 1",
    });
    assert.strictEqual(retriedEligibleOnce.retried, true);
    assert.strictEqual(retriedEligibleOnce.webhookEvent.resolutionStatus, "RESOLVED");
    assert.ok(retriedEligibleOnce.syncJob);
    const retriedEligibleTwice = await webhookSvc.retryFailedWebhookEvent(ctxA, {
      webhookEventId: failForEligibleRepeatedRetry.webhookEvent.id,
      enqueueOrderSync: true,
      reason: "Repeated retry 2 must not duplicate sync job",
    });
    assert.strictEqual(retriedEligibleTwice.retried, false);
    assert.strictEqual(retriedEligibleTwice.alreadyProcessed, true);
    assert.strictEqual(retriedEligibleTwice.webhookEvent.resolutionStatus, "RESOLVED");
    assert.strictEqual(retriedEligibleTwice.syncJob, null);
    assert.strictEqual(
      await prisma.marketplaceSyncJob.count({ where: { marketplaceAccountId: whAcc.id } }),
      1
    );
  });
});
