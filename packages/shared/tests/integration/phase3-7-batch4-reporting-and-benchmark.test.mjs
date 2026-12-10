import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import db from "@oms/database";
import {
  claimGlobalPendingSyncJobsForWorker,
  mintInternalWorkerContext,
} from "@oms/database/worker-internal";
import { mintTenantContextViaServerAuth } from "../unit/helpers/batch1-auth-fixture.mjs";

const {
  prisma,
  enqueueSyncJob,
  getAmazonOperationalReport,
  listSyncJobDiagnostics,
} = db;

test("Phase 3.7 Batch 4 — Live PostgreSQL Amazon Operational Report, Diagnostics & Queue Scalability Benchmark", async (t) => {
  const suffix = randomUUID().slice(0, 8);
  const user1 = `usr_b4_1_${suffix}`;
  const ws1 = `ws_b4_1_${suffix}`;
  const user2 = `usr_b4_2_${suffix}`;
  const ws2 = `ws_b4_2_${suffix}`;

  await prisma.user.createMany({
    data: [
      {
        id: user1,
        authUserId: `auth_b4_1_${suffix}`,
        email: `b4_1_${suffix}@example.com`,
        fullName: "Batch 4 Owner 1",
        role: "BUSINESS_OWNER",
        status: "ACTIVE",
      },
      {
        id: user2,
        authUserId: `auth_b4_2_${suffix}`,
        email: `b4_2_${suffix}@example.com`,
        fullName: "Batch 4 Owner 2",
        role: "BUSINESS_OWNER",
        status: "ACTIVE",
      },
    ],
  });
  await prisma.workspace.createMany({
    data: [
      { id: ws1, name: `B4 WS1 ${suffix}`, ownerId: user1 },
      { id: ws2, name: `B4 WS2 ${suffix}`, ownerId: user2 },
    ],
  });

  const auth1 = await mintTenantContextViaServerAuth(t, {
    userId: user1,
    authUserId: `auth_b4_1_${suffix}`,
    workspaceId: ws1,
    email: `b4_1_${suffix}@example.com`,
    fullName: "Batch 4 Owner 1",
  });
  const auth2 = await mintTenantContextViaServerAuth(t, {
    userId: user2,
    authUserId: `auth_b4_2_${suffix}`,
    workspaceId: ws2,
    email: `b4_2_${suffix}@example.com`,
    fullName: "Batch 4 Owner 2",
  });

  const ctx1 = auth1.tenantContext;
  const ctx2 = auth2.tenantContext;

  const amzAcctIds = Array.from({ length: 5 }, (_, i) => `acc_b4_amz_${i}_${suffix}`);
  const fkAcctId = `acc_b4_fk_${suffix}`;
  const ws2AcctId = `acc_b4_ws2_${suffix}`;

  const prevWorkerRuntime = process.env.OMS_WORKER_RUNTIME;
  process.env.OMS_WORKER_RUNTIME = "1";
  try {
    // Seed accounts: 5 Amazon accounts in ws1, 1 Flipkart in ws1, 1 Amazon in ws2
    for (let i = 0; i < amzAcctIds.length; i += 1) {
      await prisma.marketplaceAccount.create({
        data: {
          id: amzAcctIds[i],
          workspaceId: ws1,
          channel: "AMAZON",
          externalSellerId: `A_B4_${i}_${suffix}`,
          displayName: `Amazon B4 #${i}`,
          status: "CONNECTED",
        },
      });
    }
    await prisma.marketplaceAccount.create({
      data: {
        id: fkAcctId,
        workspaceId: ws1,
        channel: "FLIPKART",
        externalSellerId: `FK_B4_${suffix}`,
        displayName: "Flipkart B4",
        status: "CONNECTED",
      },
    });
    await prisma.marketplaceAccount.create({
      data: {
        id: ws2AcctId,
        workspaceId: ws2,
        channel: "AMAZON",
        externalSellerId: `A_B4_WS2_${suffix}`,
        displayName: "Amazon WS2",
        status: "CONNECTED",
      },
    });

    // Empty report check
    const emptyReport = await getAmazonOperationalReport(ctx1);
    assert.equal(emptyReport.hasData, false);
    assert.equal(emptyReport.orders.totalOrders, 0);

    // Seed ws1 Amazon orders (1 PREPAID, 1 COD CANCELLED) + ws1 Flipkart order + ws2 Amazon order
    await prisma.order.createMany({
      data: [
        {
          id: `ord_b4_1_${suffix}`,
          workspaceId: ws1,
          marketplaceAccountId: amzAcctIds[0],
          channel: "AMAZON",
          externalOrderId: `408-B4-1-${suffix}`,
          orderStatus: "CONFIRMED",
          paymentMethod: "PREPAID",
          subtotalAmount: "1000.00",
          totalAmount: "1000.00",
          orderedAt: new Date("2026-12-08T10:00:00.000Z"),
        },
        {
          id: `ord_b4_2_${suffix}`,
          workspaceId: ws1,
          marketplaceAccountId: amzAcctIds[0],
          channel: "AMAZON",
          externalOrderId: `408-B4-2-${suffix}`,
          orderStatus: "CANCELLED",
          paymentMethod: "COD",
          subtotalAmount: "500.00",
          totalAmount: "500.00",
          orderedAt: new Date("2026-12-08T11:00:00.000Z"),
        },
        {
          id: `ord_b4_fk_${suffix}`,
          workspaceId: ws1,
          marketplaceAccountId: fkAcctId,
          channel: "FLIPKART",
          externalOrderId: `FK-B4-${suffix}`,
          orderStatus: "CONFIRMED",
          paymentMethod: "PREPAID",
          subtotalAmount: "9999.00",
          totalAmount: "9999.00",
          orderedAt: new Date("2026-12-08T11:00:00.000Z"),
        },
        {
          id: `ord_b4_ws2_${suffix}`,
          workspaceId: ws2,
          marketplaceAccountId: ws2AcctId,
          channel: "AMAZON",
          externalOrderId: `408-WS2-${suffix}`,
          orderStatus: "CONFIRMED",
          paymentMethod: "PREPAID",
          subtotalAmount: "7777.00",
          totalAmount: "7777.00",
          orderedAt: new Date("2026-12-08T11:00:00.000Z"),
        },
      ],
    });

    const report = await getAmazonOperationalReport(ctx1);
    assert.equal(report.hasData, true);
    assert.equal(report.orders.totalOrders, 2);
    assert.equal(report.orders.totalOrderValueInr, "1500.00");
    assert.equal(report.orders.cancelledOrders, 1);
    assert.equal(report.orders.paymentMix.PREPAID.count, 1);
    assert.equal(report.orders.paymentMix.PREPAID.totalInr, "1000.00");
    assert.equal(report.orders.paymentMix.COD.count, 1);
    assert.equal(report.orders.paymentMix.COD.totalInr, "500.00");

    // Diagnostics isolation test
    const diagJobId = `job_b4_diag_${suffix}`;
    await prisma.auditLog.create({
      data: {
        workspaceId: ws1,
        actorId: user1,
        action: "SYNC_JOB_COMPLETED",
        resource: "MarketplaceSyncJob",
        resourceId: diagJobId,
        metadata: {
          resultSummary: {
            pagesFetched: 4,
            chunksCompleted: 2,
            ordersProcessed: 25,
            cancelledCount: 1,
            secretToken: "should-not-appear",
          },
        },
      },
    });
    const diagWs1 = await listSyncJobDiagnostics(ctx1, [diagJobId]);
    assert.deepEqual(diagWs1[diagJobId], {
      pagesFetched: 4,
      chunksCompleted: 2,
      ordersProcessed: 25,
      cancelledCount: 1,
    });
    const diagWs2 = await listSyncJobDiagnostics(ctx2, [diagJobId]);
    assert.equal(diagWs2[diagJobId], undefined);

    // Bounded Queue Scalability Benchmark (5 concurrent Amazon accounts + coalescing + worker claim)
    const tEnqueueStart = performance.now();
    const enqueueResults = await Promise.all(
      amzAcctIds.map((id) =>
        enqueueSyncJob(ctx1, { marketplaceAccountId: id, jobType: "ORDER_SYNC" })
      )
    );
    const enqueueMs = Math.round(performance.now() - tEnqueueStart);
    assert.equal(enqueueResults.filter((r) => r.enqueued).length, 5);

    const tCoalesceStart = performance.now();
    const coalescedResults = await Promise.all(
      amzAcctIds.map((id) =>
        enqueueSyncJob(ctx1, { marketplaceAccountId: id, jobType: "ORDER_SYNC" })
      )
    );
    const coalesceMs = Math.round(performance.now() - tCoalesceStart);
    assert.equal(coalescedResults.filter((r) => r.coalesced).length, 5);

    const workerCtx = mintInternalWorkerContext({ workerId: `bench-worker-${suffix}` });
    const tClaimStart = performance.now();
    const claimed = await claimGlobalPendingSyncJobsForWorker(workerCtx, {
      workerId: `bench-worker-${suffix}`,
      supportedJobTypes: ["ORDER_SYNC"],
      supportedChannels: ["AMAZON"],
      limit: 10,
      leaseDurationMs: 30_000,
    });
    const claimMs = Math.round(performance.now() - tClaimStart);
    assert.ok(claimed.length >= 5);

    t.diagnostic(
      `Batch 4 Benchmark (5 Amazon accounts): enqueue=${enqueueMs}ms, coalesce=${coalesceMs}ms, claim=${claimMs}ms`
    );
  } finally {
    if (prevWorkerRuntime === undefined) delete process.env.OMS_WORKER_RUNTIME;
    else process.env.OMS_WORKER_RUNTIME = prevWorkerRuntime;
    await prisma.auditLog.deleteMany({ where: { workspaceId: { in: [ws1, ws2] } } });
    await prisma.marketplaceSyncJob.deleteMany({ where: { workspaceId: { in: [ws1, ws2] } } });
    await prisma.order.deleteMany({ where: { workspaceId: { in: [ws1, ws2] } } });
    await prisma.marketplaceAccount.deleteMany({ where: { workspaceId: { in: [ws1, ws2] } } });
    await prisma.workspace.deleteMany({ where: { id: { in: [ws1, ws2] } } });
    await prisma.user.deleteMany({ where: { id: { in: [user1, user2] } } });
  }
});
