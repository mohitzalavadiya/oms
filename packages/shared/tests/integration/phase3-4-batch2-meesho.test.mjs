import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as dbModule from "@oms/database";
import * as workerInternalModule from "@oms/database/worker-internal";
import {
  MEESHO_IMPORT_AUDIT_ACTIONS,
  parseMeeshoCsv,
  previewMeeshoCsvImport,
} from "@oms/shared";
import { mintTenantContextViaServerAuth } from "../unit/helpers/batch1-auth-fixture.mjs";
import { assertLiveSafetyPreflight, printLiveTestNotice } from "./safety-guard.mjs";

const {
  prisma,
  ContextAuthorizationError,
  DomainConflictError,
  DomainValidationError,
  connectOrReconnectMarketplaceAccount,
  acquireTokenRefreshLock,
  getMeeshoManualImportProfile,
  ensureMeeshoManualImportProfile,
  commitMeeshoOrderImport,
} = dbModule;

const { mintInternalWorkerContext, claimGlobalPendingSyncJobsForWorker } =
  workerInternalModule;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "../../../..");

if (typeof process.loadEnvFile === "function") {
  try {
    process.loadEnvFile(path.join(rootDir, ".env"));
  } catch {
    // Ignore if already loaded
  }
}

const safetyMeta = assertLiveSafetyPreflight();
printLiveTestNotice(safetyMeta);

test("Phase 3.4 Batch 2 Live PostgreSQL — Meesho Manual Profile, Partial Commit, Replay & Worker Exclusion", async (t) => {
  const prevWorkerRuntime = process.env.OMS_WORKER_RUNTIME;
  process.env.OMS_WORKER_RUNTIME = "1";

  const runId = crypto.randomBytes(6).toString("hex");
  const wsAId = `ws_p34_b2_a_${runId}`;
  const wsBId = `ws_p34_b2_b_${runId}`;
  const usrAId = `usr_p34_b2_a_${runId}`;
  const usrBId = `usr_p34_b2_b_${runId}`;

  await prisma.user.createMany({
    data: [
      {
        id: usrAId,
        authUserId: `auth_${usrAId}`,
        email: `p34_b2_a_${runId}@example.test`,
        fullName: "Batch2 Owner A",
        role: "BUSINESS_OWNER",
        status: "ACTIVE",
      },
      {
        id: usrBId,
        authUserId: `auth_${usrBId}`,
        email: `p34_b2_b_${runId}@example.test`,
        fullName: "Batch2 Owner B",
        role: "BUSINESS_OWNER",
        status: "ACTIVE",
      },
    ],
  });

  await prisma.workspace.createMany({
    data: [
      { id: wsAId, ownerId: usrAId, name: `Batch2 Biz A ${runId}` },
      { id: wsBId, ownerId: usrBId, name: `Batch2 Biz B ${runId}` },
    ],
  });

  t.after(async () => {
    if (prevWorkerRuntime === undefined) delete process.env.OMS_WORKER_RUNTIME;
    else process.env.OMS_WORKER_RUNTIME = prevWorkerRuntime;

    const workspaceIds = [wsAId, wsBId];
    await prisma.auditLog.deleteMany({ where: { workspaceId: { in: workspaceIds } } });
    await prisma.orderItem.deleteMany({ where: { workspaceId: { in: workspaceIds } } });
    await prisma.order.deleteMany({ where: { workspaceId: { in: workspaceIds } } });
    await prisma.marketplaceAccount.deleteMany({ where: { workspaceId: { in: workspaceIds } } });
    await prisma.workspace.deleteMany({ where: { id: { in: workspaceIds } } });
    await prisma.user.deleteMany({ where: { id: { in: [usrAId, usrBId] } } });
  });

  const { tenantContext: ctxA } = await mintTenantContextViaServerAuth(t, {
    userId: usrAId,
    workspaceId: wsAId,
  });
  const { tenantContext: ctxB } = await mintTenantContextViaServerAuth(t, {
    userId: usrBId,
    workspaceId: wsBId,
  });

  // 1. connectOrReconnectMarketplaceAccount(MEESHO) remains fail-closed (400)
  await assert.rejects(
    () =>
      connectOrReconnectMarketplaceAccount(ctxA, {
        channel: "MEESHO",
        displayName: "Should fail",
        externalSellerId: "M1",
      }),
    (err) => err instanceof DomainValidationError
  );

  // 2. Idempotent profile creation & optimistic concurrency
  const ensured1 = await ensureMeeshoManualImportProfile(ctxA, {});
  assert.equal(ensured1.created, true);
  assert.equal(ensured1.profile.channel, "MEESHO");
  assert.equal(ensured1.profile.status, "DISCONNECTED");
  assert.equal(ensured1.profile.syncEnabled, false);
  assert.equal(ensured1.profile.importMode, "MANUAL_FILE");
  assert.equal(ensured1.profile.profileVersion, 1);

  const ensured2 = await ensureMeeshoManualImportProfile(ctxA, {});
  assert.equal(ensured2.created, false);
  assert.equal(ensured2.updated, false);
  assert.equal(ensured2.profile.accountId, ensured1.profile.accountId);

  const mapping = {
    externalOrderId: "OrderNo",
    externalLineKey: "LineKey",
    externalSku: "SKU",
    title: "Title",
    quantity: "Qty",
    unitPrice: "Price",
    lineTotal: null,
    paymentMethod: "PayMode",
    orderedAt: "OrderDate",
    orderStatus: null,
    customerName: "Buyer",
  };
  const importOptions = {
    lineKeyStrategy: "EXPLICIT_COLUMN",
    dateFormat: "AUTO_IST",
  };

  // Concurrent profile updates with expectedProfileVersion = 1: exactly one wins, one gets 409
  const [upd1, upd2] = await Promise.allSettled([
    ensureMeeshoManualImportProfile(ctxA, {
      expectedProfileVersion: 1,
      mappingProfile: mapping,
      importOptions,
    }),
    ensureMeeshoManualImportProfile(ctxA, {
      expectedProfileVersion: 1,
      mappingProfile: mapping,
      importOptions,
    }),
  ]);
  const fulfilledUpdates = [upd1, upd2].filter((r) => r.status === "fulfilled");
  const rejectedUpdates = [upd1, upd2].filter((r) => r.status === "rejected");
  assert.equal(fulfilledUpdates.length, 1);
  assert.equal(rejectedUpdates.length, 1);
  assert.ok(rejectedUpdates[0].reason instanceof DomainConflictError);

  const profileA = await getMeeshoManualImportProfile(ctxA);
  assert.equal(profileA?.profileVersion, 2);

  // 3. Worker and token-refresh exclusion for Meesho manual profile
  await assert.rejects(
    () =>
      acquireTokenRefreshLock(ctxA, {
        marketplaceAccountId: profileA.accountId,
        lockOwner: "test-worker",
        lockDurationMs: 60_000,
      }),
    (err) => err instanceof ContextAuthorizationError || err instanceof DomainConflictError
  );
  const workerCtx = mintInternalWorkerContext({ workerId: `w_${runId}` });
  const claimed = await claimGlobalPendingSyncJobsForWorker(workerCtx, {
    workerId: `w_${runId}`,
    limit: 10,
  });
  assert.equal(
    claimed.some((j) => j.marketplaceAccountId === profileA.accountId),
    false
  );

  // 4. Multi-item order commit, partial isolation, replay & concurrent duplicate commits
  const csv = [
    "OrderNo,LineKey,SKU,Title,Qty,Price,PayMode,OrderDate,Buyer",
    `MSH-1-${runId},L1,SKU-1,Kurta,2,450.00,PREPAID,04/12/2026 09:00,Ananya`,
    `MSH-1-${runId},L2,SKU-2,Dupatta,1,200.00,PREPAID,04/12/2026 09:00,Ananya`,
    `MSH-2-${runId},L1,SKU-3,Saree,1,999.00,COD,04/12/2026 09:30,Priya`,
  ].join("\n");
  const fileSha256 = crypto.createHash("sha256").update(csv, "utf8").digest("hex");
  const parsed = parseMeeshoCsv(Buffer.from(csv, "utf8"));
  const preview = previewMeeshoCsvImport(parsed, mapping, importOptions);
  assert.equal(preview.validOrderCount, 2);

  // Concurrent duplicate commits: both succeed cleanly with 0 duplicate orders
  const [c1, c2] = await Promise.all([
    commitMeeshoOrderImport(ctxA, {
      marketplaceAccountId: profileA.accountId,
      expectedProfileVersion: 2,
      fileSha256,
      totalRows: preview.totalRows,
      preValidationErrorCount: 0,
      orders: preview.validOrders,
    }),
    commitMeeshoOrderImport(ctxA, {
      marketplaceAccountId: profileA.accountId,
      expectedProfileVersion: 2,
      fileSha256,
      totalRows: preview.totalRows,
      preValidationErrorCount: 0,
      orders: preview.validOrders,
    }),
  ]);
  assert.equal(c1.createdCount + c2.createdCount, 2);
  assert.equal(c1.idempotentCount + c2.idempotentCount, 2);

  // Full replay commit
  const replay = await commitMeeshoOrderImport(ctxA, {
    marketplaceAccountId: profileA.accountId,
    expectedProfileVersion: 2,
    fileSha256,
    totalRows: preview.totalRows,
    preValidationErrorCount: 0,
    orders: preview.validOrders,
  });
  assert.equal(replay.createdCount, 0);
  assert.equal(replay.idempotentCount, 2);
  assert.equal(replay.allEligibleOrdersReplayed, true);
  assert.equal(replay.hasNewOrders, false);
  assert.equal(replay.hasNonReplayOutcomes, false);

  // Verify zero inventory reservations / shortages created
  assert.equal(
    await prisma.inventoryReservation.count({ where: { workspaceId: wsAId } }),
    0
  );
  assert.equal(
    await prisma.inventoryShortage.count({ where: { workspaceId: wsAId } }),
    0
  );

  // Verify audit log flags & zero raw CSV / PII
  const importAudits = await prisma.auditLog.findMany({
    where: {
      workspaceId: wsAId,
      action: MEESHO_IMPORT_AUDIT_ACTIONS.MEESHO_IMPORT_COMMITTED,
    },
  });
  assert.equal(importAudits.length, 3);
  assert.equal(JSON.stringify(importAudits).includes("Ananya"), false);

  // 5. Cross-workspace rejection
  await assert.rejects(() =>
    commitMeeshoOrderImport(ctxB, {
      marketplaceAccountId: profileA.accountId,
      expectedProfileVersion: 2,
      fileSha256,
      totalRows: preview.totalRows,
      preValidationErrorCount: 0,
      orders: preview.validOrders,
    })
  );
});
