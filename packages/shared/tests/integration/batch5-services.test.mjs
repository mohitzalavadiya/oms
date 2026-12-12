import test, { after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";
import { createServerClient } from "@supabase/ssr";
import * as dbModule from "@oms/database";
import { authenticateSessionTenantContext } from "@oms/database/server-auth";
import { assertLiveSafetyPreflight, printLiveTestNotice } from "./safety-guard.mjs";

const {
  prisma,
  DomainConflictError,
  DomainNotFoundError,
  IdempotencyConflictError,
  ensureWorkspaceWarehouse,
  createProduct,
  createProductVariant,
  updateVariantCost,
  upsertMarketplaceListing,
  importOpeningStock,
  getInventoryBalance,
  reconcileInventoryBalance,
  reserveInventoryForOrderItemsBatch,
  ingestMarketplaceOrder,
  createShipment,
  getShipmentById,
  allocateShipmentItems,
  packShipmentItems,
  markShipmentReadyToDispatch,
  dispatchShipment,
  reverseShipmentDispatch,
  recordCarrierHandover,
  correctCarrierHandover,
  recordCarrierReturnToSeller,
  recordDeliveryConfirmed,
  recordDeliveryFailed,
  recordDeliveryRetryAttempted,
  initiateRto,
  recordRtoReceived,
  correctDeliveryConfirmed,
  getShipmentDeliveryCustodySummary,
  listDeliveryEventsForShipment,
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

const runId = `b5_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;

const manifest = {
  authUsers: [],
  users: [],
  workspaces: [],
};

function signInactivityCookie(authUserId) {
  const ts = String(Date.now());
  const sig = crypto
    .createHmac("sha256", sessionInactivitySecret.trim())
    .update(`${ts}:${authUserId}`)
    .digest("hex");
  return `${ts}.${authUserId}.${sig}`;
}

async function mintLiveTenantSession(supabaseAdmin, label) {
  const password = `OmsB5!${crypto.randomBytes(8).toString("hex")}`;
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
      fullName: `Batch5 ${label} ${runId}`,
      email,
      role: "BUSINESS_OWNER",
      status: "ACTIVE",
    },
  });
  manifest.users.push(user.id);

  const workspace = await prisma.workspace.create({
    data: { name: `WS5 ${label} ${runId}`, ownerId: user.id },
  });
  manifest.workspaces.push(workspace.id);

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

  const authResult = await authenticateSessionTenantContext({
    cookies: [
      ...[...cookieJar.entries()].map(([name, value]) => ({ name, value })),
      { name: "oms_last_active", value: signInactivityCookie(data.user.id) },
    ],
  });
  await ssrClient.auth.signOut({ scope: "local" }).catch(() => {});

  return { user, workspace, tenantContext: authResult.tenantContext };
}

/**
 * Establishes deterministic FIFO lock-queue overlap between two real PostgreSQL
 * service transactions using an explicit row lock on `Shipment` and `pg_blocking_pids`.
 * Neither mocks nor replaces transactions; both run full SQL concurrently against PG.
 */
async function runOrderedPostgresRace({ shipmentId, runFirst, runSecond }) {
  let firstPromise;
  let secondPromise;

  await prisma.$transaction(
    async (blockerTx) => {
      const pidRows = await blockerTx.$queryRaw`SELECT pg_backend_pid()::int AS pid`;
      const blockerPid = pidRows[0].pid;
      await blockerTx.$queryRaw`
        SELECT "id" FROM "Shipment" WHERE "id" = ${shipmentId} FOR UPDATE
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
        const waiters = await blockerTx.$queryRaw`
          SELECT "pid"::int AS pid
          FROM pg_stat_activity
          WHERE ${blockerPid} = ANY(pg_blocking_pids("pid"))
        `;
        if (waiters.length > 0) {
          firstPid = waiters[0].pid;
          break;
        }
        await new Promise((r) => setTimeout(r, 10));
      }
      assert.ok(
        firstPid !== null,
        "Expected first transaction to genuinely block on Shipment FOR UPDATE lock"
      );

      let secondSettled = false;
      secondPromise = Promise.resolve()
        .then(() => runSecond())
        .finally(() => {
          secondSettled = true;
        });

      const deadline2 = Date.now() + 8000;
      let secondQueued = false;
      while (Date.now() < deadline2 && !secondSettled) {
        const waiters = await blockerTx.$queryRaw`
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
      assert.ok(secondQueued, "Expected second transaction to overlap in PostgreSQL lock queue");
    },
    { maxWait: 10000, timeout: 20000 }
  );

  return Promise.allSettled([firstPromise, secondPromise]);
}

async function cleanupWorkspacesLeafFirst(supabaseAdmin) {
  if (manifest.workspaces.length > 0) {
    const wsFilter = { workspaceId: { in: manifest.workspaces } };
    await prisma.auditLog.deleteMany({ where: wsFilter });
    await prisma.shipmentDispatchItem.deleteMany({ where: wsFilter });
    await prisma.inventoryReservation.deleteMany({ where: wsFilter });
    await prisma.inventoryShortage.deleteMany({ where: wsFilter });
    await prisma.inventoryMovement.deleteMany({ where: wsFilter });
    await prisma.inventoryBalance.deleteMany({ where: wsFilter });
    await prisma.shipmentItem.deleteMany({ where: wsFilter });
    await prisma.shipment.deleteMany({ where: wsFilter });
    await prisma.orderItem.deleteMany({ where: wsFilter });
    await prisma.order.deleteMany({ where: wsFilter });
    await prisma.marketplaceListing.deleteMany({ where: wsFilter });
    await prisma.productCostHistory.deleteMany({ where: wsFilter });
    await prisma.productVariant.deleteMany({ where: wsFilter });
    await prisma.product.deleteMany({ where: wsFilter });
    await prisma.marketplaceAccount.deleteMany({ where: wsFilter });
    await prisma.warehouse.deleteMany({ where: wsFilter });
    await prisma.workspace.deleteMany({ where: { id: { in: manifest.workspaces } } });
  }
  if (manifest.users.length > 0) {
    await prisma.user.deleteMany({ where: { id: { in: manifest.users } } });
  }
  for (const authId of manifest.authUsers) {
    try {
      await supabaseAdmin.auth.admin.deleteUser(authId);
    } catch {}
  }
}

async function createVariantAndStock(ctx, warehouseId, accountId, label, openingQty, mutatedSet) {
  const product = await createProduct(ctx, {
    title: `B5 Prod ${label} ${runId}`,
    status: "ACTIVE",
  });
  const variant = await createProductVariant(ctx, {
    productId: product.id,
    internalSku: `SKU-${runId}-${label}`.toUpperCase(),
    isActive: true,
  });
  await updateVariantCost(ctx, {
    variantId: variant.id,
    costPrice: "100.00",
    effectiveFrom: new Date("2026-12-01T00:00:00.000Z"),
  });
  await upsertMarketplaceListing(ctx, {
    marketplaceAccountId: accountId,
    externalSku: `EXT-${runId}-${label}`,
    productVariantId: variant.id,
  });
  await importOpeningStock(ctx, {
    warehouseId,
    productVariantId: variant.id,
    onHandQty: openingQty,
    safetyStockQty: 0,
    idempotencyKey: `open:${runId}:${label}`,
  });
  mutatedSet.add(variant.id);
  return variant;
}

async function setupDispatchedShipment(ctx, params) {
  const {
    warehouseId,
    marketplaceAccountId,
    variant,
    orderQty,
    dispatchBatches,
    tag,
  } = params;

  const totalDispatch = dispatchBatches.reduce((s, q) => s + q, 0);
  assert.ok(totalDispatch <= orderQty);

  const ingested = await ingestMarketplaceOrder(ctx, {
    marketplaceAccountId,
    externalOrderId: `ORD-${runId}-${tag}`,
    paymentMethod: "PREPAID",
    subtotalAmount: `${orderQty * 200}.00`,
    totalAmount: `${orderQty * 200}.00`,
    orderedAt: new Date("2026-12-01T08:00:00.000Z").toISOString(),
    items: [
      {
        externalLineKey: `LINE-${tag}`,
        externalSku: variant.internalSku,
        productVariantId: variant.id,
        quantity: orderQty,
        unitPrice: "200.00",
        lineTotal: `${orderQty * 200}.00`,
      },
    ],
  });
  const orderItem = ingested.order.items[0];

  await reserveInventoryForOrderItemsBatch(ctx, {
    warehouseId,
    items: [
      {
        orderItemId: orderItem.id,
        requestedQty: orderQty,
        idempotencyKey: `res:${runId}:${tag}`,
      },
    ],
  });

  const created = await createShipment(ctx, {
    orderId: ingested.order.id,
    warehouseId,
    externalShipmentId: `SHP-${runId}-${tag}`,
    items: [{ orderItemId: orderItem.id, allocatedQty: orderQty }],
  });
  const si = created.shipment.items[0];

  await packShipmentItems(ctx, {
    shipmentId: created.shipment.id,
    idempotencyKey: `pack:${runId}:${tag}`,
    items: [{ shipmentItemId: si.id, packedQty: orderQty }],
  });
  await markShipmentReadyToDispatch(ctx, {
    shipmentId: created.shipment.id,
    idempotencyKey: `ready:${runId}:${tag}`,
  });

  const dispatches = [];
  for (let i = 0; i < dispatchBatches.length; i += 1) {
    const res = await dispatchShipment(ctx, {
      shipmentId: created.shipment.id,
      dispatchEventId: `disp:${runId}:${tag}:${i + 1}`,
      items: [{ shipmentItemId: si.id, dispatchQty: dispatchBatches[i] }],
    });
    dispatches.push(...res.dispatchItems);
  }

  return {
    order: ingested.order,
    orderItem,
    shipment: await getShipmentById(ctx, created.shipment.id),
    shipmentItem: (await getShipmentById(ctx, created.shipment.id)).items[0],
    dispatches,
  };
}

test("Batch 5 Live PostgreSQL DeliveryEventService & Phase 3.1J Scenarios #18-#20", async (t) => {
  const supabaseAdmin = createClient(supabaseUrl, supabaseServiceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const mutatedVariantsA = new Set();
  const mutatedVariantsB = new Set();

  after(async () => {
    try {
      await cleanupWorkspacesLeafFirst(supabaseAdmin);

      const wsFilter = { workspaceId: { in: manifest.workspaces } };
      const residual = manifest.workspaces.length
        ? [
            await prisma.auditLog.count({ where: wsFilter }),
            await prisma.shipmentDispatchItem.count({ where: wsFilter }),
            await prisma.inventoryReservation.count({ where: wsFilter }),
            await prisma.inventoryShortage.count({ where: wsFilter }),
            await prisma.inventoryMovement.count({ where: wsFilter }),
            await prisma.inventoryBalance.count({ where: wsFilter }),
            await prisma.shipmentItem.count({ where: wsFilter }),
            await prisma.shipment.count({ where: wsFilter }),
            await prisma.orderItem.count({ where: wsFilter }),
            await prisma.order.count({ where: wsFilter }),
            await prisma.marketplaceListing.count({ where: wsFilter }),
            await prisma.productCostHistory.count({ where: wsFilter }),
            await prisma.productVariant.count({ where: wsFilter }),
            await prisma.product.count({ where: wsFilter }),
            await prisma.marketplaceAccount.count({ where: wsFilter }),
            await prisma.warehouse.count({ where: wsFilter }),
            await prisma.workspace.count({ where: { id: { in: manifest.workspaces } } }),
            await prisma.user.count({ where: { id: { in: manifest.users } } }),
          ]
        : [0];
      assert.deepStrictEqual(residual, residual.map(() => 0));
    } finally {
      await prisma.$disconnect();
    }
  });

  const { workspace: wsA, tenantContext: ctxA } = await mintLiveTenantSession(supabaseAdmin, "wsA");
  const { workspace: wsB, tenantContext: ctxB } = await mintLiveTenantSession(supabaseAdmin, "wsB");

  const whA = await ensureWorkspaceWarehouse(ctxA, { code: "MAIN", name: "Main A" });
  const whB = await ensureWorkspaceWarehouse(ctxB, { code: "MAIN", name: "Main B" });

  const accA = await prisma.marketplaceAccount.create({
    data: {
      workspaceId: wsA.id,
      channel: "FLIPKART",
      displayName: "Seller A B5",
      externalSellerId: `selA_${runId}`,
    },
  });
  const accB = await prisma.marketplaceAccount.create({
    data: {
      workspaceId: wsB.id,
      channel: "FLIPKART",
      displayName: "Seller B B5",
      externalSellerId: `selB_${runId}`,
    },
  });

  const varA1 = await createVariantAndStock(ctxA, whA.id, accA.id, "A1", 400, mutatedVariantsA);
  const varA2 = await createVariantAndStock(ctxA, whA.id, accA.id, "A2", 200, mutatedVariantsA);
  const varB1 = await createVariantAndStock(ctxB, whB.id, accB.id, "B1", 50, mutatedVariantsB);

  await t.test("1. Full transitions #2-#8 lifecycle, §7.6 priorities, monotonic timestamps & zero stock mutation", async () => {
    const setup = await setupDispatchedShipment(ctxA, {
      warehouseId: whA.id,
      marketplaceAccountId: accA.id,
      variant: varA1,
      orderQty: 10,
      dispatchBatches: [10],
      tag: "t1_main",
    });
    const d1 = setup.dispatches[0];
    const si = setup.shipmentItem;
    const balanceBefore = await getInventoryBalance(ctxA, {
      warehouseId: whA.id,
      productVariantId: varA1.id,
    });
    const movCountBefore = await prisma.inventoryMovement.count({
      where: { workspaceId: wsA.id, productVariantId: varA1.id },
    });

    const t1 = new Date("2026-12-02T01:00:00.000Z");
    const t2 = new Date("2026-12-02T02:00:00.000Z");
    const t3 = new Date("2026-12-02T03:00:00.000Z");
    const t4 = new Date("2026-12-02T04:00:00.000Z");
    const t5 = new Date("2026-12-02T05:00:00.000Z");
    const t6 = new Date("2026-12-02T06:00:00.000Z");

    // Partial handover -> Priority 13 PARTIALLY_HANDED_OVER
    const h1 = await recordCarrierHandover(ctxA, {
      shipmentId: setup.shipment.id,
      shipmentItemId: si.id,
      dispatchItemId: d1.id,
      eventId: "ev_h1",
      qty: 4,
      eventAt: t1,
    });
    assert.strictEqual(h1.shipment.internalStatus, "PARTIALLY_HANDED_OVER");
    assert.strictEqual(h1.shipment.handoverStatus, "PARTIALLY_HANDED_OVER");
    assert.strictEqual(h1.shipment.handedOverAt.toISOString(), t1.toISOString());
    assert.strictEqual(h1.auditEvent.idempotencyKey, `handover:${wsA.id}:${d1.id}:ev_h1`);

    // Second handover -> Priority 14 IN_TRANSIT, handedOverAt preserved at t1
    const h2 = await recordCarrierHandover(ctxA, {
      shipmentId: setup.shipment.id,
      shipmentItemId: si.id,
      dispatchItemId: d1.id,
      eventId: "ev_h2",
      qty: 6,
      eventAt: t2,
    });
    assert.strictEqual(h2.shipment.internalStatus, "IN_TRANSIT");
    assert.strictEqual(h2.shipment.handoverStatus, "HANDED_OVER");
    assert.strictEqual(h2.shipment.handedOverAt.toISOString(), t1.toISOString());

    // Delivery failed(4) -> still IN_TRANSIT because 6 remain in transit
    const f1 = await recordDeliveryFailed(ctxA, {
      shipmentId: setup.shipment.id,
      shipmentItemId: si.id,
      dispatchItemId: d1.id,
      eventId: "ev_f1",
      qty: 4,
    });
    assert.strictEqual(f1.shipment.internalStatus, "IN_TRANSIT");
    assert.strictEqual(f1.dispatchCustody.deliveryFailedQty, 4);
    assert.strictEqual(f1.dispatchCustody.carrierInTransitQty, 6);

    // Retry(4) -> 0 qty change
    const retry1 = await recordDeliveryRetryAttempted(ctxA, {
      shipmentId: setup.shipment.id,
      shipmentItemId: si.id,
      dispatchItemId: d1.id,
      eventId: "ev_r1",
      qty: 4,
    });
    assert.strictEqual(retry1.auditEvent.idempotencyKey, `deliv:retry:${wsA.id}:${d1.id}:ev_r1`);
    assert.strictEqual(retry1.auditEvent.metadata.qtyDelta, 0);
    assert.strictEqual(retry1.dispatchCustody.deliveryFailedQty, 4);

    // Confirm 3 from FAILED -> Priority 10 PARTIALLY_DELIVERED, deliveredAt = t3
    const dc1 = await recordDeliveryConfirmed(ctxA, {
      shipmentId: setup.shipment.id,
      shipmentItemId: si.id,
      dispatchItemId: d1.id,
      eventId: "ev_dc1",
      qty: 3,
      sourceState: "FAILED",
      eventAt: t3,
    });
    assert.strictEqual(dc1.shipment.internalStatus, "PARTIALLY_DELIVERED");
    assert.strictEqual(dc1.shipment.deliveredAt.toISOString(), t3.toISOString());
    assert.strictEqual(dc1.dispatchCustody.deliveryFailedQty, 1);
    assert.strictEqual(dc1.dispatchCustody.deliveredQty, 3);

    // Confirm 6 from IN_TRANSIT -> still PARTIALLY_DELIVERED (1 failed left), deliveredAt still t3
    const dc2 = await recordDeliveryConfirmed(ctxA, {
      shipmentId: setup.shipment.id,
      shipmentItemId: si.id,
      dispatchItemId: d1.id,
      eventId: "ev_dc2",
      qty: 6,
      sourceState: "IN_TRANSIT",
      eventAt: t4,
    });
    assert.strictEqual(dc2.shipment.internalStatus, "PARTIALLY_DELIVERED");
    assert.strictEqual(dc2.shipment.deliveredAt.toISOString(), t3.toISOString());

    // Initiate RTO(1) from FAILED -> Priority 9 RTO_IN_PROGRESS
    const rto1 = await initiateRto(ctxA, {
      shipmentId: setup.shipment.id,
      shipmentItemId: si.id,
      dispatchItemId: d1.id,
      eventId: "ev_rto1",
      qty: 1,
      sourceState: "FAILED",
      eventAt: t5,
    });
    assert.strictEqual(rto1.shipment.internalStatus, "RTO_IN_PROGRESS");
    assert.strictEqual(rto1.shipment.rtoInitiatedAt.toISOString(), t5.toISOString());
    assert.strictEqual(rto1.dispatchCustody.deliveryFailedQty, 0);

    // Receive RTO(1) -> Priority 8 MIXED_DELIVERED_AND_RTO
    const rr1 = await recordRtoReceived(ctxA, {
      shipmentId: setup.shipment.id,
      shipmentItemId: si.id,
      dispatchItemId: d1.id,
      eventId: "ev_rr1",
      qty: 1,
      eventAt: t6,
    });
    assert.strictEqual(rr1.shipment.internalStatus, "MIXED_DELIVERED_AND_RTO");
    assert.strictEqual(rr1.shipment.handoverStatus, "HANDED_OVER");
    assert.strictEqual(rr1.shipment.rtoReceivedAt.toISOString(), t6.toISOString());

    // Zero inventory/movement/orderStatus side-effects
    const balanceAfter = await getInventoryBalance(ctxA, {
      warehouseId: whA.id,
      productVariantId: varA1.id,
    });
    const movCountAfter = await prisma.inventoryMovement.count({
      where: { workspaceId: wsA.id, productVariantId: varA1.id },
    });
    assert.strictEqual(balanceAfter.onHandQty, balanceBefore.onHandQty);
    assert.strictEqual(balanceAfter.reservedQty, balanceBefore.reservedQty);
    assert.strictEqual(movCountAfter, movCountBefore);
    const freshOrder = await prisma.order.findUnique({ where: { id: setup.order.id } });
    assert.strictEqual(freshOrder.orderStatus, setup.order.orderStatus);

    // Partial handover + all handed failed vs full handover + all failed
    const failPartial = await setupDispatchedShipment(ctxA, {
      warehouseId: whA.id,
      marketplaceAccountId: accA.id,
      variant: varA1,
      orderQty: 5,
      dispatchBatches: [5],
      tag: "t1_fail_partial",
    });
    await recordCarrierHandover(ctxA, {
      shipmentId: failPartial.shipment.id,
      shipmentItemId: failPartial.shipmentItem.id,
      eventId: "fp_h1",
      qty: 3,
    });
    const fpFail = await recordDeliveryFailed(ctxA, {
      shipmentId: failPartial.shipment.id,
      shipmentItemId: failPartial.shipmentItem.id,
      eventId: "fp_f1",
      qty: 3,
    });
    assert.strictEqual(
      fpFail.shipment.internalStatus,
      "IN_TRANSIT",
      "2 seller-custody units remain so §7.6 Priority 11 must yield to Priority 14 IN_TRANSIT"
    );

    const failFull = await recordCarrierHandover(ctxA, {
      shipmentId: failPartial.shipment.id,
      shipmentItemId: failPartial.shipmentItem.id,
      eventId: "fp_h2",
      qty: 2,
    });
    assert.strictEqual(failFull.shipment.internalStatus, "IN_TRANSIT");
    const fpFailAll = await recordDeliveryFailed(ctxA, {
      shipmentId: failPartial.shipment.id,
      shipmentItemId: failPartial.shipmentItem.id,
      eventId: "fp_f2",
      qty: 2,
    });
    assert.strictEqual(fpFailAll.shipment.internalStatus, "DELIVERY_FAILED_AWAITING_RETRY");

    // Full RTO_DELIVERED -> Priority 7 + handoverStatus RETURNED_TO_SELLER
    const rtoFull = await setupDispatchedShipment(ctxA, {
      warehouseId: whA.id,
      marketplaceAccountId: accA.id,
      variant: varA1,
      orderQty: 4,
      dispatchBatches: [4],
      tag: "t1_rto_full",
    });
    await recordCarrierHandover(ctxA, {
      shipmentId: rtoFull.shipment.id,
      shipmentItemId: rtoFull.shipmentItem.id,
      eventId: "rtof_h",
      qty: 4,
    });
    await initiateRto(ctxA, {
      shipmentId: rtoFull.shipment.id,
      shipmentItemId: rtoFull.shipmentItem.id,
      eventId: "rtof_i",
      qty: 4,
      sourceState: "IN_TRANSIT",
    });
    const rtofDone = await recordRtoReceived(ctxA, {
      shipmentId: rtoFull.shipment.id,
      shipmentItemId: rtoFull.shipmentItem.id,
      eventId: "rtof_r",
      qty: 4,
    });
    assert.strictEqual(rtofDone.shipment.internalStatus, "RTO_DELIVERED");
    assert.strictEqual(rtofDone.shipment.handoverStatus, "RETURNED_TO_SELLER");

    const summary = await getShipmentDeliveryCustodySummary(ctxA, setup.shipment.id);
    assert.strictEqual(summary.totals.deliveredQty, 9);
    assert.strictEqual(summary.totals.rtoReceivedQty, 1);
    const events = await listDeliveryEventsForShipment(ctxA, setup.shipment.id);
    assert.ok(events.length >= 8);
  });

  await t.test("2. Decision 1 positive handover correction cap & Decision 2 carrier return + Batch 4 reversal", async () => {
    const setup = await setupDispatchedShipment(ctxA, {
      warehouseId: whA.id,
      marketplaceAccountId: accA.id,
      variant: varA1,
      orderQty: 10,
      dispatchBatches: [10],
      tag: "t2_handover_corr",
    });
    const d1 = setup.dispatches[0];
    const si = setup.shipmentItem;
    const tH = new Date("2026-12-02T07:00:00.000Z");

    const h1 = await recordCarrierHandover(ctxA, {
      shipmentId: setup.shipment.id,
      shipmentItemId: si.id,
      dispatchItemId: d1.id,
      eventId: "t2_h1",
      qty: 6,
      eventAt: tH,
    });

    // Decision 1: +2 on virgin 6 must fail 409 & persist HANDOVER_CONFLICT_REVIEW_REQUIRED without consuming client key
    await assert.rejects(
      () =>
        correctCarrierHandover(ctxA, {
          shipmentId: setup.shipment.id,
          targetAuditLogId: h1.auditEvent.id,
          clientUuid: "c_over_pos",
          qtyDelta: 2,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "HANDOVER_CORRECTION_EXCEEDS_ORIGINAL"
    );

    const reviewLogs1 = await prisma.auditLog.findMany({
      where: {
        workspaceId: wsA.id,
        action: "HANDOVER_CONFLICT_REVIEW_REQUIRED",
        resource: "ShipmentDispatchItem",
        resourceId: d1.id,
      },
    });
    assert.strictEqual(reviewLogs1.length, 1);
    assert.strictEqual(reviewLogs1[0].idempotencyKey, null);

    // Negative -4 -> effective = 2
    const cNeg = await correctCarrierHandover(ctxA, {
      shipmentId: setup.shipment.id,
      targetAuditLogId: h1.auditEvent.id,
      clientUuid: "c_neg_4",
      qtyDelta: -4,
    });
    assert.strictEqual(cNeg.dispatchCustody.effectiveHandedOverQty, 2);
    assert.strictEqual(cNeg.shipment.handedOverAt.toISOString(), tH.toISOString());

    // Negative -3 -> breaches 0
    await assert.rejects(
      () =>
        correctCarrierHandover(ctxA, {
          shipmentId: setup.shipment.id,
          targetAuditLogId: h1.auditEvent.id,
          clientUuid: "c_below_zero",
          qtyDelta: -3,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "HANDOVER_CORRECTION_BELOW_ZERO"
    );

    // Deliver all 2 currently in transit, then try negative -1 handover correction -> blocked!
    await recordDeliveryConfirmed(ctxA, {
      shipmentId: setup.shipment.id,
      shipmentItemId: si.id,
      dispatchItemId: d1.id,
      eventId: "t2_del_2",
      qty: 2,
      sourceState: "IN_TRANSIT",
    });
    await assert.rejects(
      () =>
        correctCarrierHandover(ctxA, {
          shipmentId: setup.shipment.id,
          targetAuditLogId: h1.auditEvent.id,
          clientUuid: "c_in_transit_block",
          qtyDelta: -1,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "HANDOVER_CORRECTION_EXCEEDS_IN_TRANSIT"
    );

    // Positive +3 restores target effective from 2 -> 5 (<= 6), +2 fails (5+2 > 6)
    const cPos = await correctCarrierHandover(ctxA, {
      shipmentId: setup.shipment.id,
      targetAuditLogId: h1.auditEvent.id,
      clientUuid: "c_pos_3",
      qtyDelta: 3,
    });
    assert.strictEqual(cPos.dispatchCustody.effectiveHandedOverQty, 5);
    await assert.rejects(
      () =>
        correctCarrierHandover(ctxA, {
          shipmentId: setup.shipment.id,
          targetAuditLogId: h1.auditEvent.id,
          clientUuid: "c_pos_2_over",
          qtyDelta: 2,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "HANDOVER_CORRECTION_EXCEEDS_ORIGINAL"
    );

    // Carrier Return to Seller + Decision 2 handoverStatus + Full Pre-Handover Reversal
    const retSetup = await setupDispatchedShipment(ctxA, {
      warehouseId: whA.id,
      marketplaceAccountId: accA.id,
      variant: varA1,
      orderQty: 8,
      dispatchBatches: [8],
      tag: "t2_return_rev",
    });
    const dRet = retSetup.dispatches[0];
    const tRetH = new Date("2026-12-02T08:00:00.000Z");

    await recordCarrierHandover(ctxA, {
      shipmentId: retSetup.shipment.id,
      shipmentItemId: retSetup.shipmentItem.id,
      eventId: "ret_h",
      qty: 8,
      eventAt: tRetH,
    });
    const retPart = await recordCarrierReturnToSeller(ctxA, {
      shipmentId: retSetup.shipment.id,
      shipmentItemId: retSetup.shipmentItem.id,
      eventId: "ret_p1",
      qty: 3,
    });
    assert.strictEqual(retPart.shipment.handoverStatus, "PARTIALLY_HANDED_OVER");

    // Return > carrierInTransit rejected + review persisted
    await assert.rejects(
      () =>
        recordCarrierReturnToSeller(ctxA, {
          shipmentId: retSetup.shipment.id,
          shipmentItemId: retSetup.shipmentItem.id,
          eventId: "ret_over",
          qty: 6,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "CARRIER_RETURN_EXCEEDS_IN_TRANSIT"
    );

    const retAll = await recordCarrierReturnToSeller(ctxA, {
      shipmentId: retSetup.shipment.id,
      shipmentItemId: retSetup.shipmentItem.id,
      eventId: "ret_p2",
      qty: 5,
    });
    assert.strictEqual(retAll.shipment.handoverStatus, "RETURNED_TO_SELLER");
    assert.strictEqual(retAll.shipment.internalStatus, "DISPATCHED");
    assert.strictEqual(retAll.shipment.handedOverAt.toISOString(), tRetH.toISOString());

    // Partial re-handover returns status to PARTIALLY_HANDED_OVER
    const reHand = await recordCarrierHandover(ctxA, {
      shipmentId: retSetup.shipment.id,
      shipmentItemId: retSetup.shipmentItem.id,
      eventId: "ret_rehand",
      qty: 4,
    });
    assert.strictEqual(reHand.shipment.handoverStatus, "PARTIALLY_HANDED_OVER");
    const retAgain = await recordCarrierReturnToSeller(ctxA, {
      shipmentId: retSetup.shipment.id,
      shipmentItemId: retSetup.shipmentItem.id,
      eventId: "ret_p3",
      qty: 4,
    });
    assert.strictEqual(retAgain.shipment.handoverStatus, "RETURNED_TO_SELLER");

    // Full Batch 4 pre-handover reversal resets handoverStatus -> PENDING_HANDOVER while preserving handedOverAt!
    const reversed = await reverseShipmentDispatch(ctxA, {
      shipmentId: retSetup.shipment.id,
      reversalEventId: `rev_full_${runId}`,
      items: [{ parentDispatchItemId: dRet.id, reverseQty: 8 }],
    });
    assert.strictEqual(reversed.shipment.handoverStatus, "PENDING_HANDOVER");
    assert.strictEqual(reversed.shipment.internalStatus, "PACKED");
    assert.strictEqual(reversed.shipment.handedOverAt.toISOString(), tRetH.toISOString());
    assert.ok(reversed.shipment.dispatchedAt !== null);
  });

  await t.test("3. All 4 DELIVERY_CORRECTED (#8) scenarios, target cap isolation & timestamp monotonicity", async () => {
    const setup = await setupDispatchedShipment(ctxA, {
      warehouseId: whA.id,
      marketplaceAccountId: accA.id,
      variant: varA1,
      orderQty: 10,
      dispatchBatches: [10],
      tag: "t3_deliv_corr",
    });
    const d1 = setup.dispatches[0];
    const si = setup.shipmentItem;
    const tDel = new Date("2026-12-02T09:00:00.000Z");
    const tRto = new Date("2026-12-02T09:30:00.000Z");

    await recordCarrierHandover(ctxA, {
      shipmentId: setup.shipment.id,
      shipmentItemId: si.id,
      eventId: "t3_h",
      qty: 10,
    });

    const c1 = await recordDeliveryConfirmed(ctxA, {
      shipmentId: setup.shipment.id,
      shipmentItemId: si.id,
      eventId: "t3_c1",
      qty: 5,
      sourceState: "IN_TRANSIT",
      eventAt: tDel,
    });

    // Scenario 1: Correct 2 of 5 -> CARRIER_IN_TRANSIT
    const dc1 = await correctDeliveryConfirmed(ctxA, {
      shipmentId: setup.shipment.id,
      targetAuditLogId: c1.auditEvent.id,
      clientUuid: "dc_1",
      qty: 2,
      correctionDestination: "CARRIER_IN_TRANSIT",
    });
    assert.strictEqual(dc1.shipment.internalStatus, "PARTIALLY_DELIVERED");
    assert.strictEqual(dc1.dispatchCustody.deliveredQty, 3);
    assert.strictEqual(dc1.dispatchCustody.carrierInTransitQty, 7);
    assert.strictEqual(dc1.shipment.deliveredAt.toISOString(), tDel.toISOString());

    // Scenario 2: Correct remaining 3 of C1 -> CARRIER_IN_TRANSIT -> back to IN_TRANSIT, deliveredAt preserved!
    const dc2 = await correctDeliveryConfirmed(ctxA, {
      shipmentId: setup.shipment.id,
      targetAuditLogId: c1.auditEvent.id,
      clientUuid: "dc_2",
      qty: 3,
      correctionDestination: "CARRIER_IN_TRANSIT",
    });
    assert.strictEqual(dc2.shipment.internalStatus, "IN_TRANSIT");
    assert.strictEqual(dc2.dispatchCustody.deliveredQty, 0);
    assert.strictEqual(dc2.dispatchCustody.carrierInTransitQty, 10);
    assert.strictEqual(dc2.shipment.deliveredAt.toISOString(), tDel.toISOString());

    // Chaining onto DELIVERY_CORRECTED itself fails
    await assert.rejects(
      () =>
        correctDeliveryConfirmed(ctxA, {
          shipmentId: setup.shipment.id,
          targetAuditLogId: dc2.auditEvent.id,
          clientUuid: "dc_chain",
          qty: 1,
          correctionDestination: "RTO_INITIATED",
        }),
      (err) => err instanceof DomainConflictError && err.reason === "INVALID_CORRECTION_TARGET"
    );

    // Scenario 3 & 4: Two separate confirms (4 and 6); correct C3(3->RTO), block 2 on C3, finish RTO receipt -> MIXED_DELIVERED_AND_RTO
    const c3 = await recordDeliveryConfirmed(ctxA, {
      shipmentId: setup.shipment.id,
      shipmentItemId: si.id,
      eventId: "t3_c3",
      qty: 4,
      sourceState: "IN_TRANSIT",
    });
    await recordDeliveryConfirmed(ctxA, {
      shipmentId: setup.shipment.id,
      shipmentItemId: si.id,
      eventId: "t3_c4",
      qty: 6,
      sourceState: "IN_TRANSIT",
    });

    const dc3 = await correctDeliveryConfirmed(ctxA, {
      shipmentId: setup.shipment.id,
      targetAuditLogId: c3.auditEvent.id,
      clientUuid: "dc_3",
      qty: 3,
      correctionDestination: "RTO_INITIATED",
      eventAt: tRto,
    });
    assert.strictEqual(dc3.shipment.internalStatus, "RTO_IN_PROGRESS");
    assert.strictEqual(dc3.shipment.rtoInitiatedAt.toISOString(), tRto.toISOString());

    // Even though total delivered = 7, C3 only has 1 correctable left!
    await assert.rejects(
      () =>
        correctDeliveryConfirmed(ctxA, {
          shipmentId: setup.shipment.id,
          targetAuditLogId: c3.auditEvent.id,
          clientUuid: "dc_4_over",
          qty: 2,
          correctionDestination: "RTO_INITIATED",
        }),
      (err) => err instanceof DomainConflictError && err.reason === "DELIVERY_CORRECTION_EXCEEDS_CORRECTABLE"
    );

    const rrDone = await recordRtoReceived(ctxA, {
      shipmentId: setup.shipment.id,
      shipmentItemId: si.id,
      dispatchItemId: d1.id,
      eventId: "t3_rto_recv",
      qty: 3,
    });
    assert.strictEqual(rrDone.shipment.internalStatus, "MIXED_DELIVERED_AND_RTO");
  });

  await t.test("4. Decision 3 dispatch attribution ambiguity, semantic errors & cross-tenant isolation", async () => {
    const setup = await setupDispatchedShipment(ctxA, {
      warehouseId: whA.id,
      marketplaceAccountId: accA.id,
      variant: varA1,
      orderQty: 8,
      dispatchBatches: [4, 4],
      tag: "t4_attr",
    });
    const [d1, d2] = setup.dispatches;
    const si = setup.shipmentItem;

    // Fully reverse d1 so ONLY d2 remains unreversed — Decision 3 MUST still consider total DISPATCH rows (> 1)!
    const revD1 = await reverseShipmentDispatch(ctxA, {
      shipmentId: setup.shipment.id,
      reversalEventId: `t4_rev_${runId}`,
      items: [{ parentDispatchItemId: d1.id, reverseQty: 4 }],
    });
    const reversalRow = revD1.reversalItems[0];

    await assert.rejects(
      () =>
        recordCarrierHandover(ctxA, {
          shipmentId: setup.shipment.id,
          shipmentItemId: si.id,
          eventId: "t4_ambig_1",
          qty: 2,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "AMBIGUOUS_DISPATCH_ATTRIBUTION"
    );

    const attrReviews = await prisma.auditLog.findMany({
      where: {
        workspaceId: wsA.id,
        action: "DELIVERY_ATTRIBUTION_REVIEW_REQUIRED",
        resource: "ShipmentItem",
        resourceId: si.id,
      },
    });
    assert.strictEqual(attrReviews.length, 1);
    assert.strictEqual(attrReviews[0].idempotencyKey, null);

    // Explicit dispatchItemId with the same eventId succeeds!
    const hOk = await recordCarrierHandover(ctxA, {
      shipmentId: setup.shipment.id,
      shipmentItemId: si.id,
      dispatchItemId: d2.id,
      eventId: "t4_ambig_1",
      qty: 2,
    });
    assert.strictEqual(hOk.dispatchCustody.effectiveHandedOverQty, 2);

    // Passing REVERSAL entry id rejects
    await assert.rejects(
      () =>
        recordCarrierHandover(ctxA, {
          shipmentId: setup.shipment.id,
          shipmentItemId: si.id,
          dispatchItemId: reversalRow.id,
          eventId: "t4_rev_target",
          qty: 1,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "INVALID_DISPATCH_ENTRY_TYPE"
    );

    // Cross-tenant isolation: ctxB cannot read or mutate ctxA's shipment or targetAuditLogId
    await assert.rejects(
      () => getShipmentDeliveryCustodySummary(ctxB, setup.shipment.id),
      (err) => err instanceof DomainNotFoundError
    );
    await assert.rejects(
      () => listDeliveryEventsForShipment(ctxB, setup.shipment.id),
      (err) => err instanceof DomainNotFoundError
    );
    await assert.rejects(
      () =>
        correctCarrierHandover(ctxB, {
          shipmentId: setup.shipment.id,
          targetAuditLogId: hOk.auditEvent.id,
          clientUuid: "cross_t",
          qtyDelta: -1,
        }),
      (err) => err instanceof DomainNotFoundError
    );
  });

  await t.test("5. Live idempotent replay, concurrent duplicate serialization & cross-workspace key conflict", async () => {
    const setupA = await setupDispatchedShipment(ctxA, {
      warehouseId: whA.id,
      marketplaceAccountId: accA.id,
      variant: varA1,
      orderQty: 5,
      dispatchBatches: [5],
      tag: "t5_idempA",
    });
    const setupB = await setupDispatchedShipment(ctxB, {
      warehouseId: whB.id,
      marketplaceAccountId: accB.id,
      variant: varB1,
      orderQty: 2,
      dispatchBatches: [2],
      tag: "t5_idempB",
    });
    const dA = setupA.dispatches[0];
    const siA = setupA.shipmentItem;
    await recordCarrierHandover(ctxA, {
      shipmentId: setupA.shipment.id,
      shipmentItemId: siA.id,
      dispatchItemId: dA.id,
      eventId: "t5_h",
      qty: 5,
    });

    // Sequential full-qty replay must return idempotent=true even when remaining=0
    const first = await recordDeliveryConfirmed(ctxA, {
      shipmentId: setupA.shipment.id,
      shipmentItemId: siA.id,
      dispatchItemId: dA.id,
      eventId: "t5_all_5",
      qty: 5,
      sourceState: "IN_TRANSIT",
    });
    assert.strictEqual(first.idempotent, false);

    const replay = await recordDeliveryConfirmed(ctxA, {
      shipmentId: setupA.shipment.id,
      shipmentItemId: siA.id,
      dispatchItemId: dA.id,
      eventId: "t5_all_5",
      qty: 5,
      sourceState: "IN_TRANSIT",
    });
    assert.strictEqual(replay.idempotent, true);
    assert.strictEqual(replay.auditEvent.id, first.auditEvent.id);

    // Same key + altered qty -> 409 IdempotencyConflictError
    await assert.rejects(
      () =>
        recordDeliveryConfirmed(ctxA, {
          shipmentId: setupA.shipment.id,
          shipmentItemId: siA.id,
          dispatchItemId: dA.id,
          eventId: "t5_all_5",
          qty: 4,
          sourceState: "IN_TRANSIT",
        }),
      (err) => err instanceof IdempotencyConflictError
    );

    // Concurrent duplicate handover with custom key on another setup + cross-workspace collision check
    const sharedCustomKey = `custom:b5:${runId}:shared`;
    await recordCarrierHandover(ctxB, {
      shipmentId: setupB.shipment.id,
      shipmentItemId: setupB.shipmentItem.id,
      eventId: "t5_b_h",
      qty: 2,
      idempotencyKey: sharedCustomKey,
    });
    await assert.rejects(
      () =>
        correctDeliveryConfirmed(ctxA, {
          shipmentId: setupA.shipment.id,
          targetAuditLogId: first.auditEvent.id,
          clientUuid: "cross_k",
          qty: 1,
          correctionDestination: "CARRIER_IN_TRANSIT",
          idempotencyKey: sharedCustomKey,
        }),
      (err) => err instanceof IdempotencyConflictError
    );

    const setupConc = await setupDispatchedShipment(ctxA, {
      warehouseId: whA.id,
      marketplaceAccountId: accA.id,
      variant: varA1,
      orderQty: 4,
      dispatchBatches: [4],
      tag: "t5_conc_dup",
    });
    await recordCarrierHandover(ctxA, {
      shipmentId: setupConc.shipment.id,
      shipmentItemId: setupConc.shipmentItem.id,
      eventId: "t5c_h",
      qty: 4,
    });
    const dupRace = await Promise.all([
      recordDeliveryConfirmed(ctxA, {
        shipmentId: setupConc.shipment.id,
        shipmentItemId: setupConc.shipmentItem.id,
        eventId: "t5c_dup",
        qty: 4,
        sourceState: "IN_TRANSIT",
      }),
      recordDeliveryConfirmed(ctxA, {
        shipmentId: setupConc.shipment.id,
        shipmentItemId: setupConc.shipmentItem.id,
        eventId: "t5c_dup",
        qty: 4,
        sourceState: "IN_TRANSIT",
      }),
    ]);
    assert.strictEqual(dupRace.filter((r) => !r.idempotent).length, 1);
    assert.strictEqual(dupRace.filter((r) => r.idempotent).length, 1);
    assert.strictEqual(dupRace[0].auditEvent.id, dupRace[1].auditEvent.id);
    assert.strictEqual(dupRace[0].shipment.items[0].deliveredQty, 4);
  });

  await t.test("6. Scenario #18: Partial dispatch vs Batch 5 events, corrections, returns & omitted dispatch attribution concurrency", async (st) => {
    // 6A. Partial dispatch (d2) concurrently racing explicit carrier handover on d1
    const s18Hand = await setupDispatchedShipment(ctxA, {
      warehouseId: whA.id,
      marketplaceAccountId: accA.id,
      variant: varA1,
      orderQty: 10,
      dispatchBatches: [5],
      tag: "s18_hand",
    });
    const d18H = s18Hand.dispatches[0];
    const t18H = new Date("2026-12-02T11:00:00.000Z");

    const race18Hand = await Promise.allSettled([
      dispatchShipment(ctxA, {
        shipmentId: s18Hand.shipment.id,
        dispatchEventId: `s18h_d2_${runId}`,
        items: [{ shipmentItemId: s18Hand.shipmentItem.id, dispatchQty: 5 }],
      }),
      recordCarrierHandover(ctxA, {
        shipmentId: s18Hand.shipment.id,
        shipmentItemId: s18Hand.shipmentItem.id,
        dispatchItemId: d18H.id,
        eventId: "s18h_conf",
        qty: 5,
        eventAt: t18H,
      }),
    ]);
    assert.strictEqual(
      race18Hand.every((r) => r.status === "fulfilled"),
      true,
      `Scenario #18 partial dispatch vs explicit handover must both commit: ${JSON.stringify(race18Hand)}`
    );
    const sum18Hand = await getShipmentDeliveryCustodySummary(ctxA, s18Hand.shipment.id);
    assert.strictEqual(sum18Hand.shipment.items[0].dispatchedQty, 10);
    assert.strictEqual(sum18Hand.shipment.items[0].handedOverQty, 5);
    assert.strictEqual(sum18Hand.shipment.handoverStatus, "PARTIALLY_HANDED_OVER");
    assert.strictEqual(sum18Hand.shipment.internalStatus, "PARTIALLY_HANDED_OVER");
    assert.strictEqual(sum18Hand.shipment.handedOverAt.toISOString(), t18H.toISOString());
    assert.strictEqual(sum18Hand.dispatches.length, 2);
    const s18HandD1 = sum18Hand.dispatches.find((d) => d.dispatchItemId === d18H.id);
    const s18HandD2 = sum18Hand.dispatches.find((d) => d.dispatchItemId !== d18H.id);
    assert.strictEqual(s18HandD1.effectiveHandedOverQty, 5);
    assert.strictEqual(s18HandD1.carrierInTransitQty, 5);
    assert.strictEqual(s18HandD2.unreversedQty, 5);
    assert.strictEqual(s18HandD2.awaitingHandoverQty, 5);

    // 6B. Partial dispatch (d2) concurrently racing DELIVERY_CONFIRMED and DELIVERY_FAILED on d1
    const s18 = await setupDispatchedShipment(ctxA, {
      warehouseId: whA.id,
      marketplaceAccountId: accA.id,
      variant: varA1,
      orderQty: 10,
      dispatchBatches: [5],
      tag: "s18_partial",
    });
    const d18_1 = s18.dispatches[0];
    const t18BaseH = new Date("2026-12-02T11:10:00.000Z");
    const t18Del = new Date("2026-12-02T11:15:00.000Z");
    await recordCarrierHandover(ctxA, {
      shipmentId: s18.shipment.id,
      shipmentItemId: s18.shipmentItem.id,
      dispatchItemId: d18_1.id,
      eventId: "s18_h1",
      qty: 5,
      eventAt: t18BaseH,
    });

    const race18 = await Promise.allSettled([
      dispatchShipment(ctxA, {
        shipmentId: s18.shipment.id,
        dispatchEventId: `s18_disp2_${runId}`,
        items: [{ shipmentItemId: s18.shipmentItem.id, dispatchQty: 5 }],
      }),
      recordDeliveryConfirmed(ctxA, {
        shipmentId: s18.shipment.id,
        shipmentItemId: s18.shipmentItem.id,
        dispatchItemId: d18_1.id,
        eventId: "s18_del3",
        qty: 3,
        sourceState: "IN_TRANSIT",
        eventAt: t18Del,
      }),
      recordDeliveryFailed(ctxA, {
        shipmentId: s18.shipment.id,
        shipmentItemId: s18.shipmentItem.id,
        dispatchItemId: d18_1.id,
        eventId: "s18_fail2",
        qty: 2,
      }),
    ]);
    assert.strictEqual(
      race18.every((r) => r.status === "fulfilled"),
      true,
      `Scenario #18 must serialize cleanly without deadlocks: ${JSON.stringify(race18)}`
    );
    const sum18 = await getShipmentDeliveryCustodySummary(ctxA, s18.shipment.id);
    assert.strictEqual(sum18.shipment.items[0].dispatchedQty, 10);
    assert.strictEqual(sum18.shipment.items[0].handedOverQty, 5);
    assert.strictEqual(sum18.shipment.items[0].deliveredQty, 3);
    assert.strictEqual(sum18.shipment.items[0].deliveryFailedQty, 2);
    assert.strictEqual(sum18.shipment.handoverStatus, "PARTIALLY_HANDED_OVER");
    assert.strictEqual(sum18.shipment.internalStatus, "PARTIALLY_DELIVERED");
    assert.strictEqual(sum18.shipment.handedOverAt.toISOString(), t18BaseH.toISOString());
    assert.strictEqual(sum18.shipment.deliveredAt.toISOString(), t18Del.toISOString());
    const sum18D1 = sum18.dispatches.find((d) => d.dispatchItemId === d18_1.id);
    const sum18D2 = sum18.dispatches.find((d) => d.dispatchItemId !== d18_1.id);
    assert.strictEqual(sum18D1.deliveredQty, 3);
    assert.strictEqual(sum18D1.deliveryFailedQty, 2);
    assert.strictEqual(sum18D1.carrierInTransitQty, 0);
    assert.strictEqual(sum18D2.awaitingHandoverQty, 5);
    const s18Logs = await listDeliveryEventsForShipment(ctxA, s18.shipment.id);
    assert.strictEqual(
      s18Logs.filter((l) => l.resource === "ShipmentDispatchItem" && l.resourceId === d18_1.id)
        .length,
      3
    );

    // 6C. Partial dispatch (d2) concurrently racing DELIVERY_CORRECTED (#8), CARRIER_HANDOVER_CORRECTED, and CARRIER_RETURN_TO_SELLER
    const s18Corr = await setupDispatchedShipment(ctxA, {
      warehouseId: whA.id,
      marketplaceAccountId: accA.id,
      variant: varA1,
      orderQty: 10,
      dispatchBatches: [5],
      tag: "s18_corr",
    });
    const d18C1 = s18Corr.dispatches[0];
    const t18CH = new Date("2026-12-02T11:20:00.000Z");
    const t18CD = new Date("2026-12-02T11:25:00.000Z");
    const t18CRto = new Date("2026-12-02T11:30:00.000Z");
    const h18C = await recordCarrierHandover(ctxA, {
      shipmentId: s18Corr.shipment.id,
      shipmentItemId: s18Corr.shipmentItem.id,
      dispatchItemId: d18C1.id,
      eventId: "s18c_h",
      qty: 5,
      eventAt: t18CH,
    });
    const del18C = await recordDeliveryConfirmed(ctxA, {
      shipmentId: s18Corr.shipment.id,
      shipmentItemId: s18Corr.shipmentItem.id,
      dispatchItemId: d18C1.id,
      eventId: "s18c_del",
      qty: 3,
      sourceState: "IN_TRANSIT",
      eventAt: t18CD,
    });

    // Race: dispatch(d2=5) + correctDeliveryConfirmed(del18C, 2->RTO_INITIATED) + recordCarrierReturnToSeller(d18C1, 1) + correctCarrierHandover(h18C, -1)
    // Initially carrierInTransit = 5 - 3 = 2, so return(1) + handoverCorr(-1) <= 2 all fit concurrently!
    const race18Corr = await Promise.allSettled([
      dispatchShipment(ctxA, {
        shipmentId: s18Corr.shipment.id,
        dispatchEventId: `s18c_d2_${runId}`,
        items: [{ shipmentItemId: s18Corr.shipmentItem.id, dispatchQty: 5 }],
      }),
      correctDeliveryConfirmed(ctxA, {
        shipmentId: s18Corr.shipment.id,
        targetAuditLogId: del18C.auditEvent.id,
        clientUuid: "s18c_dc",
        qty: 2,
        correctionDestination: "RTO_INITIATED",
        eventAt: t18CRto,
      }),
      recordCarrierReturnToSeller(ctxA, {
        shipmentId: s18Corr.shipment.id,
        shipmentItemId: s18Corr.shipmentItem.id,
        dispatchItemId: d18C1.id,
        eventId: "s18c_ret",
        qty: 1,
      }),
      correctCarrierHandover(ctxA, {
        shipmentId: s18Corr.shipment.id,
        targetAuditLogId: h18C.auditEvent.id,
        clientUuid: "s18c_hc",
        qtyDelta: -1,
      }),
    ]);
    assert.strictEqual(
      race18Corr.every((r) => r.status === "fulfilled"),
      true,
      `Scenario #18 dispatch vs delivery-corr + return + handover-corr must serialize cleanly: ${JSON.stringify(race18Corr)}`
    );
    const sum18Corr = await getShipmentDeliveryCustodySummary(ctxA, s18Corr.shipment.id);
    assert.strictEqual(sum18Corr.shipment.items[0].dispatchedQty, 10);
    assert.strictEqual(sum18Corr.shipment.items[0].handedOverQty, 3); // 5 - 1 return - 1 corr
    assert.strictEqual(sum18Corr.shipment.items[0].deliveredQty, 1); // 3 - 2
    assert.strictEqual(sum18Corr.shipment.items[0].rtoInitiatedQty, 2);
    assert.strictEqual(sum18Corr.shipment.handoverStatus, "PARTIALLY_HANDED_OVER");
    assert.strictEqual(sum18Corr.shipment.internalStatus, "RTO_IN_PROGRESS");
    assert.strictEqual(sum18Corr.shipment.handedOverAt.toISOString(), t18CH.toISOString());
    assert.strictEqual(sum18Corr.shipment.deliveredAt.toISOString(), t18CD.toISOString());
    assert.strictEqual(sum18Corr.shipment.rtoInitiatedAt.toISOString(), t18CRto.toISOString());
    const sum18C1 = sum18Corr.dispatches.find((d) => d.dispatchItemId === d18C1.id);
    assert.strictEqual(sum18C1.carrierInTransitQty, 0);
    assert.strictEqual(sum18C1.awaitingHandoverQty, 2);

    // 6D. Concurrent new dispatch vs omitted-dispatchItemId event (verifies both deterministic commit & AMBIGUOUS_DISPATCH_ATTRIBUTION review paths)
    const s18Ambig = await setupDispatchedShipment(ctxA, {
      warehouseId: whA.id,
      marketplaceAccountId: accA.id,
      variant: varA1,
      orderQty: 8,
      dispatchBatches: [4],
      tag: "s18_ambig",
    });
    const d18A1 = s18Ambig.dispatches[0];
    const race18Ambig = await Promise.allSettled([
      dispatchShipment(ctxA, {
        shipmentId: s18Ambig.shipment.id,
        dispatchEventId: `s18_ambig_d2_${runId}`,
        items: [{ shipmentItemId: s18Ambig.shipmentItem.id, dispatchQty: 4 }],
      }),
      recordCarrierHandover(ctxA, {
        shipmentId: s18Ambig.shipment.id,
        shipmentItemId: s18Ambig.shipmentItem.id,
        eventId: "s18_ambig_h",
        qty: 4,
      }),
    ]);
    assert.strictEqual(race18Ambig[0].status, "fulfilled");
    const s18AmbigSum = await getShipmentDeliveryCustodySummary(ctxA, s18Ambig.shipment.id);
    assert.strictEqual(s18AmbigSum.shipment.items[0].dispatchedQty, 8);
    assert.strictEqual(s18AmbigSum.dispatches.length, 2);
    if (race18Ambig[1].status === "rejected") {
      st.diagnostic(`[B5-EVIDENCE] 6D race18Ambig observed: dispatchWonFirst=true handoverRejected=${race18Ambig[1].reason.reason}`);
      assert.strictEqual(race18Ambig[1].reason.reason, "AMBIGUOUS_DISPATCH_ATTRIBUTION");
      assert.strictEqual(s18AmbigSum.shipment.items[0].handedOverQty, 0);
      assert.strictEqual(s18AmbigSum.shipment.handoverStatus, "PENDING_HANDOVER");
      const attrLog = await prisma.auditLog.findFirst({
        where: {
          workspaceId: wsA.id,
          action: "DELIVERY_ATTRIBUTION_REVIEW_REQUIRED",
          resource: "ShipmentItem",
          resourceId: s18Ambig.shipmentItem.id,
        },
      });
      assert.ok(attrLog);
      assert.strictEqual(attrLog.idempotencyKey, null);
    } else {
      st.diagnostic(`[B5-EVIDENCE] 6D race18Ambig observed: handoverWonFirst=true resourceId=${race18Ambig[1].value.auditEvent.resourceId}`);
      // Handover committed strictly before d2 while only d1 existed -> unambiguously attributed to d1
      assert.strictEqual(race18Ambig[1].value.auditEvent.resourceId, d18A1.id);
      assert.strictEqual(s18AmbigSum.shipment.items[0].handedOverQty, 4);
      assert.strictEqual(s18AmbigSum.shipment.handoverStatus, "PARTIALLY_HANDED_OVER");
    }

    // Also verify post-d2 omitted dispatchItemId under concurrent multi-event contention always rejects & logs review audit
    const postD2AmbigRace = await Promise.allSettled([
      recordCarrierHandover(ctxA, {
        shipmentId: s18Ambig.shipment.id,
        shipmentItemId: s18Ambig.shipmentItem.id,
        eventId: "s18_ambig_after_1",
        qty: 1,
      }),
      recordDeliveryFailed(ctxA, {
        shipmentId: s18Ambig.shipment.id,
        shipmentItemId: s18Ambig.shipmentItem.id,
        eventId: "s18_ambig_after_2",
        qty: 1,
      }),
    ]);
    st.diagnostic(`[B5-EVIDENCE] 6D postD2AmbigRace observed: [${postD2AmbigRace.map((r) => `${r.status}:${r.reason?.reason}`).join(", ")}]`);
    assert.strictEqual(postD2AmbigRace[0].status, "rejected");
    assert.strictEqual(postD2AmbigRace[1].status, "rejected");
    assert.strictEqual(postD2AmbigRace[0].reason.reason, "AMBIGUOUS_DISPATCH_ATTRIBUTION");
    assert.strictEqual(postD2AmbigRace[1].reason.reason, "AMBIGUOUS_DISPATCH_ATTRIBUTION");
    const attrLogsAfter = await prisma.auditLog.findMany({
      where: {
        workspaceId: wsA.id,
        action: "DELIVERY_ATTRIBUTION_REVIEW_REQUIRED",
        resource: "ShipmentItem",
        resourceId: s18Ambig.shipmentItem.id,
      },
    });
    assert.ok(attrLogsAfter.length >= 2);

    // 6D-reverse. Ordered PostgreSQL lock-queue overlap: dispatchShipment commits #2 while omitted-dispatchItemId handover is already past preflight -> FOR UPDATE catches ambiguity & logs review!
    const s18AmbigRev = await setupDispatchedShipment(ctxA, {
      warehouseId: whA.id,
      marketplaceAccountId: accA.id,
      variant: varA1,
      orderQty: 8,
      dispatchBatches: [4],
      tag: "s18_ambig_rev",
    });
    const ordRace18AmbigRev = await runOrderedPostgresRace({
      shipmentId: s18AmbigRev.shipment.id,
      runFirst: () =>
        dispatchShipment(ctxA, {
          shipmentId: s18AmbigRev.shipment.id,
          dispatchEventId: `s18_ambig_rev_d2_${runId}`,
          items: [{ shipmentItemId: s18AmbigRev.shipmentItem.id, dispatchQty: 4 }],
        }),
      runSecond: () =>
        recordCarrierHandover(ctxA, {
          shipmentId: s18AmbigRev.shipment.id,
          shipmentItemId: s18AmbigRev.shipmentItem.id,
          eventId: "s18_ambig_rev_h",
          qty: 4,
        }),
    });
    st.diagnostic(
      `[B5-EVIDENCE] 6D-reverse ordered PG queue observed: [${ordRace18AmbigRev.map((r) => `${r.status}:${r.reason?.reason ?? "ok"}`).join(", ")}]`
    );
    assert.strictEqual(ordRace18AmbigRev[0].status, "fulfilled");
    assert.strictEqual(ordRace18AmbigRev[1].status, "rejected");
    assert.strictEqual(ordRace18AmbigRev[1].reason.reason, "AMBIGUOUS_DISPATCH_ATTRIBUTION");
    const sum18AmbigRev = await getShipmentDeliveryCustodySummary(ctxA, s18AmbigRev.shipment.id);
    assert.strictEqual(sum18AmbigRev.shipment.items[0].dispatchedQty, 8);
    assert.strictEqual(sum18AmbigRev.shipment.items[0].handedOverQty, 0);
    assert.strictEqual(sum18AmbigRev.shipment.handoverStatus, "PENDING_HANDOVER");
    const revAttrLog = await prisma.auditLog.findFirst({
      where: {
        workspaceId: wsA.id,
        action: "DELIVERY_ATTRIBUTION_REVIEW_REQUIRED",
        resource: "ShipmentItem",
        resourceId: s18AmbigRev.shipmentItem.id,
      },
    });
    assert.ok(revAttrLog);
    assert.strictEqual(revAttrLog.idempotencyKey, null);
  });

  await t.test("7. Scenario #19: Batch 4 reverseShipmentDispatch vs every Batch 5 transition (all 9 transitions)", async (st) => {
    // 7.1 CARRIER_HANDOVER_CONFIRMED vs reverseShipmentDispatch (partial contention 4+4>6 & full contention 6+6>6)
    const s19Hand = await setupDispatchedShipment(ctxA, {
      warehouseId: whA.id,
      marketplaceAccountId: accA.id,
      variant: varA1,
      orderQty: 6,
      dispatchBatches: [6],
      tag: "s19_hand_part",
    });
    const d19Hand = s19Hand.dispatches[0];
    const bal19HandBefore = await getInventoryBalance(ctxA, {
      warehouseId: whA.id,
      productVariantId: varA1.id,
    });
    const race19Hand = await Promise.allSettled([
      reverseShipmentDispatch(ctxA, {
        shipmentId: s19Hand.shipment.id,
        reversalEventId: `s19_hand_rev_${runId}`,
        items: [{ parentDispatchItemId: d19Hand.id, reverseQty: 4 }],
      }),
      recordCarrierHandover(ctxA, {
        shipmentId: s19Hand.shipment.id,
        shipmentItemId: s19Hand.shipmentItem.id,
        dispatchItemId: d19Hand.id,
        eventId: "s19_hand_4",
        qty: 4,
      }),
    ]);
    assert.strictEqual(race19Hand.filter((r) => r.status === "fulfilled").length, 1);
    assert.strictEqual(race19Hand.filter((r) => r.status === "rejected").length, 1);
    st.diagnostic(`[B5-EVIDENCE] 7.1 race19Hand observed: [${race19Hand.map((r) => `${r.status}:${r.reason?.reason ?? "ok"}`).join(", ")}]`);
    const sum19Hand = await getShipmentDeliveryCustodySummary(ctxA, s19Hand.shipment.id);
    const bal19HandAfter = await getInventoryBalance(ctxA, {
      warehouseId: whA.id,
      productVariantId: varA1.id,
    });
    if (race19Hand[0].status === "fulfilled") {
      // Reversal won first -> handover rejected + HANDOVER_CONFLICT_REVIEW_REQUIRED persisted
      assert.strictEqual(race19Hand[1].reason.reason, "HANDOVER_EXCEEDS_UNREVERSED_DISPATCH");
      assert.strictEqual(sum19Hand.shipment.items[0].dispatchedQty, 2);
      assert.strictEqual(sum19Hand.shipment.items[0].handedOverQty, 0);
      assert.strictEqual(sum19Hand.shipment.handoverStatus, "PENDING_HANDOVER");
      assert.strictEqual(sum19Hand.shipment.handedOverAt, null);
      assert.strictEqual(bal19HandAfter.onHandQty, bal19HandBefore.onHandQty + 4);
      const hcLog = await prisma.auditLog.findFirst({
        where: {
          workspaceId: wsA.id,
          action: "HANDOVER_CONFLICT_REVIEW_REQUIRED",
          resourceId: d19Hand.id,
        },
      });
      assert.ok(hcLog);
      assert.strictEqual(hcLog.idempotencyKey, null);
    } else {
      // Handover won first -> reversal rejected cleanly with zero REVERSAL rows or stock restore
      assert.strictEqual(sum19Hand.shipment.items[0].dispatchedQty, 6);
      assert.strictEqual(sum19Hand.shipment.items[0].handedOverQty, 4);
      assert.strictEqual(sum19Hand.shipment.handoverStatus, "PARTIALLY_HANDED_OVER");
      assert.ok(sum19Hand.shipment.handedOverAt !== null);
      assert.strictEqual(bal19HandAfter.onHandQty, bal19HandBefore.onHandQty);
      const revRows = await prisma.shipmentDispatchItem.count({
        where: { workspaceId: wsA.id, parentDispatchItemId: d19Hand.id, entryType: "REVERSAL" },
      });
      assert.strictEqual(revRows, 0);
    }

    // 7.1B Full reversal (6) vs full handover (6) -> either full PENDING_HANDOVER+PACKED (readiness invalidated) OR full HANDED_OVER+IN_TRANSIT
    const s19Full = await setupDispatchedShipment(ctxA, {
      warehouseId: whA.id,
      marketplaceAccountId: accA.id,
      variant: varA1,
      orderQty: 6,
      dispatchBatches: [6],
      tag: "s19_hand_full",
    });
    const d19Full = s19Full.dispatches[0];
    const race19Full = await Promise.allSettled([
      reverseShipmentDispatch(ctxA, {
        shipmentId: s19Full.shipment.id,
        reversalEventId: `s19_full_rev_${runId}`,
        items: [{ parentDispatchItemId: d19Full.id, reverseQty: 6 }],
      }),
      recordCarrierHandover(ctxA, {
        shipmentId: s19Full.shipment.id,
        shipmentItemId: s19Full.shipmentItem.id,
        dispatchItemId: d19Full.id,
        eventId: "s19_full_h6",
        qty: 6,
      }),
    ]);
    assert.strictEqual(race19Full.filter((r) => r.status === "fulfilled").length, 1);
    st.diagnostic(`[B5-EVIDENCE] 7.1B race19Full observed: [${race19Full.map((r) => `${r.status}:${r.reason?.reason ?? "ok"}`).join(", ")}]`);
    const sum19Full = await getShipmentDeliveryCustodySummary(ctxA, s19Full.shipment.id);
    if (race19Full[0].status === "fulfilled") {
      assert.strictEqual(race19Full[1].reason.reason, "HANDOVER_EXCEEDS_UNREVERSED_DISPATCH");
      assert.strictEqual(sum19Full.shipment.internalStatus, "PACKED");
      assert.strictEqual(sum19Full.shipment.handoverStatus, "PENDING_HANDOVER");
      assert.strictEqual(sum19Full.shipment.readyAt, null);
      assert.strictEqual(sum19Full.shipment.handedOverAt, null);
    } else {
      assert.strictEqual(sum19Full.shipment.internalStatus, "IN_TRANSIT");
      assert.strictEqual(sum19Full.shipment.handoverStatus, "HANDED_OVER");
      assert.ok(sum19Full.shipment.handedOverAt !== null);
    }

    // 7.1C Ordered PG lock-queue overlap: reverse(4) enters Shipment lock queue first -> handover(4) loses with HANDOVER_EXCEEDS_UNREVERSED_DISPATCH + HANDOVER_CONFLICT_REVIEW_REQUIRED
    const s19HandRevFirst = await setupDispatchedShipment(ctxA, {
      warehouseId: whA.id,
      marketplaceAccountId: accA.id,
      variant: varA1,
      orderQty: 6,
      dispatchBatches: [6],
      tag: "s19_hand_revfirst",
    });
    const d19HandRf = s19HandRevFirst.dispatches[0];
    const bal19RfBefore = await getInventoryBalance(ctxA, {
      warehouseId: whA.id,
      productVariantId: varA1.id,
    });
    const ordRace19Hand = await runOrderedPostgresRace({
      shipmentId: s19HandRevFirst.shipment.id,
      runFirst: () =>
        reverseShipmentDispatch(ctxA, {
          shipmentId: s19HandRevFirst.shipment.id,
          reversalEventId: `s19_rf_rev_${runId}`,
          items: [{ parentDispatchItemId: d19HandRf.id, reverseQty: 4 }],
        }),
      runSecond: () =>
        recordCarrierHandover(ctxA, {
          shipmentId: s19HandRevFirst.shipment.id,
          shipmentItemId: s19HandRevFirst.shipmentItem.id,
          dispatchItemId: d19HandRf.id,
          eventId: "s19_rf_h4",
          qty: 4,
        }),
    });
    st.diagnostic(
      `[B5-EVIDENCE] 7.1C ordered PG queue observed: [${ordRace19Hand.map((r) => `${r.status}:${r.reason?.reason ?? "ok"}`).join(", ")}]`
    );
    assert.strictEqual(ordRace19Hand[0].status, "fulfilled");
    assert.strictEqual(ordRace19Hand[1].status, "rejected");
    assert.strictEqual(ordRace19Hand[1].reason.reason, "HANDOVER_EXCEEDS_UNREVERSED_DISPATCH");
    const sum19Rf = await getShipmentDeliveryCustodySummary(ctxA, s19HandRevFirst.shipment.id);
    assert.strictEqual(sum19Rf.shipment.items[0].dispatchedQty, 2);
    assert.strictEqual(sum19Rf.shipment.items[0].handedOverQty, 0);
    assert.strictEqual(sum19Rf.shipment.handoverStatus, "PENDING_HANDOVER");
    assert.strictEqual(sum19Rf.shipment.handedOverAt, null);
    const bal19RfAfter = await getInventoryBalance(ctxA, {
      warehouseId: whA.id,
      productVariantId: varA1.id,
    });
    assert.strictEqual(bal19RfAfter.onHandQty, bal19RfBefore.onHandQty + 4);
    const rfHcLog = await prisma.auditLog.findFirst({
      where: {
        workspaceId: wsA.id,
        action: "HANDOVER_CONFLICT_REVIEW_REQUIRED",
        resourceId: d19HandRf.id,
      },
    });
    assert.ok(rfHcLog);
    assert.strictEqual(rfHcLog.idempotencyKey, null);
    const confirmedRfLogs = await prisma.auditLog.count({
      where: {
        workspaceId: wsA.id,
        action: "CARRIER_HANDOVER_CONFIRMED",
        resourceId: d19HandRf.id,
      },
    });
    assert.strictEqual(confirmedRfLogs, 0);

    // 7.2 CARRIER_HANDOVER_CORRECTED (+2 restoration vs reverse 2 when awaitingHandover = 2)
    const s19Hc = await setupDispatchedShipment(ctxA, {
      warehouseId: whA.id,
      marketplaceAccountId: accA.id,
      variant: varA1,
      orderQty: 6,
      dispatchBatches: [6],
      tag: "s19_hcorr",
    });
    const d19Hc = s19Hc.dispatches[0];
    const t19Hc = new Date("2026-12-02T12:00:00.000Z");
    const h19Orig = await recordCarrierHandover(ctxA, {
      shipmentId: s19Hc.shipment.id,
      shipmentItemId: s19Hc.shipmentItem.id,
      dispatchItemId: d19Hc.id,
      eventId: "s19_hc_h1",
      qty: 6,
      eventAt: t19Hc,
    });
    await correctCarrierHandover(ctxA, {
      shipmentId: s19Hc.shipment.id,
      targetAuditLogId: h19Orig.auditEvent.id,
      clientUuid: "s19_hc_neg2",
      qtyDelta: -2,
    });
    const bal19HcBefore = await getInventoryBalance(ctxA, {
      warehouseId: whA.id,
      productVariantId: varA1.id,
    });
    const race19Hc = await Promise.allSettled([
      reverseShipmentDispatch(ctxA, {
        shipmentId: s19Hc.shipment.id,
        reversalEventId: `s19_hc_rev_${runId}`,
        items: [{ parentDispatchItemId: d19Hc.id, reverseQty: 2 }],
      }),
      correctCarrierHandover(ctxA, {
        shipmentId: s19Hc.shipment.id,
        targetAuditLogId: h19Orig.auditEvent.id,
        clientUuid: "s19_hc_pos2",
        qtyDelta: 2,
      }),
    ]);
    assert.strictEqual(race19Hc.filter((r) => r.status === "fulfilled").length, 1);
    assert.strictEqual(race19Hc.filter((r) => r.status === "rejected").length, 1);
    st.diagnostic(`[B5-EVIDENCE] 7.2 race19Hc observed: [${race19Hc.map((r) => `${r.status}:${r.reason?.reason ?? "ok"}`).join(", ")}]`);
    const sum19Hc = await getShipmentDeliveryCustodySummary(ctxA, s19Hc.shipment.id);
    const bal19HcAfter = await getInventoryBalance(ctxA, {
      warehouseId: whA.id,
      productVariantId: varA1.id,
    });
    assert.strictEqual(sum19Hc.shipment.handedOverAt.toISOString(), t19Hc.toISOString());
    if (race19Hc[0].status === "fulfilled") {
      assert.strictEqual(race19Hc[1].reason.reason, "HANDOVER_EXCEEDS_UNREVERSED_DISPATCH");
      assert.strictEqual(sum19Hc.shipment.items[0].dispatchedQty, 4);
      assert.strictEqual(sum19Hc.shipment.items[0].handedOverQty, 4);
      assert.strictEqual(sum19Hc.shipment.handoverStatus, "HANDED_OVER");
      assert.strictEqual(bal19HcAfter.onHandQty, bal19HcBefore.onHandQty + 2);
      const hcReview = await prisma.auditLog.findFirst({
        where: {
          workspaceId: wsA.id,
          action: "HANDOVER_CONFLICT_REVIEW_REQUIRED",
          resourceId: d19Hc.id,
        },
      });
      assert.ok(hcReview);
    } else {
      assert.strictEqual(sum19Hc.shipment.items[0].dispatchedQty, 6);
      assert.strictEqual(sum19Hc.shipment.items[0].handedOverQty, 6);
      assert.strictEqual(sum19Hc.shipment.handoverStatus, "HANDED_OVER");
      assert.strictEqual(bal19HcAfter.onHandQty, bal19HcBefore.onHandQty);
    }

    // 7.2B Ordered PG lock-queue overlap: reverse(2) acquires Shipment first -> positive correctCarrierHandover(+2) rejects with HANDOVER_EXCEEDS_UNREVERSED_DISPATCH + HANDOVER_CONFLICT_REVIEW_REQUIRED
    const s19HcRevFirst = await setupDispatchedShipment(ctxA, {
      warehouseId: whA.id,
      marketplaceAccountId: accA.id,
      variant: varA1,
      orderQty: 6,
      dispatchBatches: [6],
      tag: "s19_hc_revfirst",
    });
    const d19HcRf = s19HcRevFirst.dispatches[0];
    const t19HcRf = new Date("2026-12-02T12:05:00.000Z");
    const h19OrigRf = await recordCarrierHandover(ctxA, {
      shipmentId: s19HcRevFirst.shipment.id,
      shipmentItemId: s19HcRevFirst.shipmentItem.id,
      dispatchItemId: d19HcRf.id,
      eventId: "s19_hcrf_h1",
      qty: 6,
      eventAt: t19HcRf,
    });
    await correctCarrierHandover(ctxA, {
      shipmentId: s19HcRevFirst.shipment.id,
      targetAuditLogId: h19OrigRf.auditEvent.id,
      clientUuid: "s19_hcrf_neg2",
      qtyDelta: -2,
    });
    const bal19HcRfBefore = await getInventoryBalance(ctxA, {
      warehouseId: whA.id,
      productVariantId: varA1.id,
    });
    const ordRace19Hc = await runOrderedPostgresRace({
      shipmentId: s19HcRevFirst.shipment.id,
      runFirst: () =>
        reverseShipmentDispatch(ctxA, {
          shipmentId: s19HcRevFirst.shipment.id,
          reversalEventId: `s19_hcrf_rev_${runId}`,
          items: [{ parentDispatchItemId: d19HcRf.id, reverseQty: 2 }],
        }),
      runSecond: () =>
        correctCarrierHandover(ctxA, {
          shipmentId: s19HcRevFirst.shipment.id,
          targetAuditLogId: h19OrigRf.auditEvent.id,
          clientUuid: "s19_hcrf_pos2",
          qtyDelta: 2,
        }),
    });
    st.diagnostic(
      `[B5-EVIDENCE] 7.2B ordered PG queue observed: [${ordRace19Hc.map((r) => `${r.status}:${r.reason?.reason ?? "ok"}`).join(", ")}]`
    );
    assert.strictEqual(ordRace19Hc[0].status, "fulfilled");
    assert.strictEqual(ordRace19Hc[1].status, "rejected");
    assert.strictEqual(ordRace19Hc[1].reason.reason, "HANDOVER_EXCEEDS_UNREVERSED_DISPATCH");
    const sum19HcRf = await getShipmentDeliveryCustodySummary(ctxA, s19HcRevFirst.shipment.id);
    assert.strictEqual(sum19HcRf.shipment.items[0].dispatchedQty, 4);
    assert.strictEqual(sum19HcRf.shipment.items[0].handedOverQty, 4);
    assert.strictEqual(sum19HcRf.shipment.handoverStatus, "HANDED_OVER");
    assert.strictEqual(sum19HcRf.shipment.handedOverAt.toISOString(), t19HcRf.toISOString());
    const bal19HcRfAfter = await getInventoryBalance(ctxA, {
      warehouseId: whA.id,
      productVariantId: varA1.id,
    });
    assert.strictEqual(bal19HcRfAfter.onHandQty, bal19HcRfBefore.onHandQty + 2);
    const hcRfReview = await prisma.auditLog.findFirst({
      where: {
        workspaceId: wsA.id,
        action: "HANDOVER_CONFLICT_REVIEW_REQUIRED",
        resourceId: d19HcRf.id,
      },
    });
    assert.ok(hcRfReview);
    assert.strictEqual(hcRfReview.idempotencyKey, null);

    // 7.3 CARRIER_RETURN_TO_SELLER vs reverseShipmentDispatch (partial reversal + return preserving RETURNED_TO_SELLER)
    const s19Ret = await setupDispatchedShipment(ctxA, {
      warehouseId: whA.id,
      marketplaceAccountId: accA.id,
      variant: varA1,
      orderQty: 6,
      dispatchBatches: [6],
      tag: "s19_ret",
    });
    const d19Ret = s19Ret.dispatches[0];
    const t19RetH = new Date("2026-12-02T12:10:00.000Z");
    await recordCarrierHandover(ctxA, {
      shipmentId: s19Ret.shipment.id,
      shipmentItemId: s19Ret.shipmentItem.id,
      dispatchItemId: d19Ret.id,
      eventId: "s19_ret_h",
      qty: 4,
      eventAt: t19RetH,
    });
    const bal19RetBefore = await getInventoryBalance(ctxA, {
      warehouseId: whA.id,
      productVariantId: varA1.id,
    });
    const race19Ret = await Promise.allSettled([
      reverseShipmentDispatch(ctxA, {
        shipmentId: s19Ret.shipment.id,
        reversalEventId: `s19_ret_rev_${runId}`,
        items: [{ parentDispatchItemId: d19Ret.id, reverseQty: 2 }],
      }),
      recordCarrierReturnToSeller(ctxA, {
        shipmentId: s19Ret.shipment.id,
        shipmentItemId: s19Ret.shipmentItem.id,
        dispatchItemId: d19Ret.id,
        eventId: "s19_ret_all4",
        qty: 4,
      }),
    ]);
    assert.strictEqual(race19Ret.every((r) => r.status === "fulfilled"), true);
    const sum19Ret = await getShipmentDeliveryCustodySummary(ctxA, s19Ret.shipment.id);
    assert.strictEqual(sum19Ret.shipment.items[0].dispatchedQty, 4);
    assert.strictEqual(sum19Ret.shipment.items[0].handedOverQty, 0);
    assert.strictEqual(sum19Ret.shipment.handoverStatus, "RETURNED_TO_SELLER");
    assert.strictEqual(sum19Ret.shipment.internalStatus, "PARTIALLY_DISPATCHED");
    assert.strictEqual(sum19Ret.shipment.handedOverAt.toISOString(), t19RetH.toISOString());
    assert.strictEqual(sum19Ret.dispatches[0].returnedToSellerQty, 4);
    assert.strictEqual(sum19Ret.dispatches[0].maxReversibleQty, 4);
    const bal19RetAfter = await getInventoryBalance(ctxA, {
      warehouseId: whA.id,
      productVariantId: varA1.id,
    });
    assert.strictEqual(bal19RetAfter.onHandQty, bal19RetBefore.onHandQty + 2);

    // 7.3B Dependent CARRIER_RETURN_TO_SELLER(4) vs reverseShipmentDispatch(3) when initial maxReversible=2
    const s19RetDep = await setupDispatchedShipment(ctxA, {
      warehouseId: whA.id,
      marketplaceAccountId: accA.id,
      variant: varA1,
      orderQty: 6,
      dispatchBatches: [6],
      tag: "s19_ret_dep",
    });
    const d19RetDep = s19RetDep.dispatches[0];
    await recordCarrierHandover(ctxA, {
      shipmentId: s19RetDep.shipment.id,
      shipmentItemId: s19RetDep.shipmentItem.id,
      dispatchItemId: d19RetDep.id,
      eventId: "s19_ret_dep_h",
      qty: 4,
    });
    const race19RetDep = await Promise.allSettled([
      reverseShipmentDispatch(ctxA, {
        shipmentId: s19RetDep.shipment.id,
        reversalEventId: `s19_ret_dep_rev_${runId}`,
        items: [{ parentDispatchItemId: d19RetDep.id, reverseQty: 3 }],
      }),
      recordCarrierReturnToSeller(ctxA, {
        shipmentId: s19RetDep.shipment.id,
        shipmentItemId: s19RetDep.shipmentItem.id,
        dispatchItemId: d19RetDep.id,
        eventId: "s19_ret_dep_r4",
        qty: 4,
      }),
    ]);
    assert.strictEqual(race19RetDep[1].status, "fulfilled");
    st.diagnostic(`[B5-EVIDENCE] 7.3B race19RetDep observed: [${race19RetDep.map((r) => `${r.status}:${r.reason?.reason ?? "ok"}`).join(", ")}]`);
    const sum19RetDep = await getShipmentDeliveryCustodySummary(ctxA, s19RetDep.shipment.id);
    assert.strictEqual(sum19RetDep.shipment.handoverStatus, "RETURNED_TO_SELLER");
    if (race19RetDep[0].status === "fulfilled") {
      assert.strictEqual(sum19RetDep.shipment.items[0].dispatchedQty, 3);
      assert.strictEqual(sum19RetDep.dispatches[0].maxReversibleQty, 3);
    } else {
      assert.strictEqual(sum19RetDep.shipment.items[0].dispatchedQty, 6);
      assert.strictEqual(sum19RetDep.dispatches[0].maxReversibleQty, 6);
    }

    // 7.4 DELIVERY_CONFIRMED vs reverseShipmentDispatch (on partial handover d=6, handed=4, reverse=2, confirm=4)
    const s19Del = await setupDispatchedShipment(ctxA, {
      warehouseId: whA.id,
      marketplaceAccountId: accA.id,
      variant: varA1,
      orderQty: 6,
      dispatchBatches: [6],
      tag: "s19_del",
    });
    const d19Del = s19Del.dispatches[0];
    const t19Del = new Date("2026-12-02T12:20:00.000Z");
    await recordCarrierHandover(ctxA, {
      shipmentId: s19Del.shipment.id,
      shipmentItemId: s19Del.shipmentItem.id,
      dispatchItemId: d19Del.id,
      eventId: "s19_del_h",
      qty: 4,
    });
    const race19Del = await Promise.allSettled([
      reverseShipmentDispatch(ctxA, {
        shipmentId: s19Del.shipment.id,
        reversalEventId: `s19_del_rev_${runId}`,
        items: [{ parentDispatchItemId: d19Del.id, reverseQty: 2 }],
      }),
      recordDeliveryConfirmed(ctxA, {
        shipmentId: s19Del.shipment.id,
        shipmentItemId: s19Del.shipmentItem.id,
        dispatchItemId: d19Del.id,
        eventId: "s19_del_c",
        qty: 4,
        sourceState: "IN_TRANSIT",
        eventAt: t19Del,
      }),
    ]);
    assert.strictEqual(race19Del.every((r) => r.status === "fulfilled"), true);
    const sum19Del = await getShipmentDeliveryCustodySummary(ctxA, s19Del.shipment.id);
    assert.strictEqual(sum19Del.shipment.items[0].dispatchedQty, 4);
    assert.strictEqual(sum19Del.shipment.items[0].handedOverQty, 4);
    assert.strictEqual(sum19Del.shipment.items[0].deliveredQty, 4);
    assert.strictEqual(sum19Del.shipment.handoverStatus, "HANDED_OVER");
    assert.strictEqual(sum19Del.shipment.internalStatus, "PARTIALLY_DISPATCHED");
    assert.strictEqual(sum19Del.shipment.deliveredAt.toISOString(), t19Del.toISOString());
    assert.strictEqual(sum19Del.dispatches[0].maxReversibleQty, 0);

    // 7.5 DELIVERY_FAILED & 7.6 DELIVERY_RETRY_ATTEMPTED vs reverseShipmentDispatch
    const s19Fail = await setupDispatchedShipment(ctxA, {
      warehouseId: whA.id,
      marketplaceAccountId: accA.id,
      variant: varA1,
      orderQty: 6,
      dispatchBatches: [6],
      tag: "s19_fail",
    });
    const d19Fail = s19Fail.dispatches[0];
    await recordCarrierHandover(ctxA, {
      shipmentId: s19Fail.shipment.id,
      shipmentItemId: s19Fail.shipmentItem.id,
      dispatchItemId: d19Fail.id,
      eventId: "s19_fail_h",
      qty: 4,
    });
    const race19Fail = await Promise.allSettled([
      reverseShipmentDispatch(ctxA, {
        shipmentId: s19Fail.shipment.id,
        reversalEventId: `s19_fail_rev1_${runId}`,
        items: [{ parentDispatchItemId: d19Fail.id, reverseQty: 1 }],
      }),
      recordDeliveryFailed(ctxA, {
        shipmentId: s19Fail.shipment.id,
        shipmentItemId: s19Fail.shipmentItem.id,
        dispatchItemId: d19Fail.id,
        eventId: "s19_fail_ev",
        qty: 4,
      }),
    ]);
    assert.strictEqual(race19Fail.every((r) => r.status === "fulfilled"), true);

    const race19Retry = await Promise.allSettled([
      reverseShipmentDispatch(ctxA, {
        shipmentId: s19Fail.shipment.id,
        reversalEventId: `s19_fail_rev2_${runId}`,
        items: [{ parentDispatchItemId: d19Fail.id, reverseQty: 1 }],
      }),
      recordDeliveryRetryAttempted(ctxA, {
        shipmentId: s19Fail.shipment.id,
        shipmentItemId: s19Fail.shipmentItem.id,
        dispatchItemId: d19Fail.id,
        eventId: "s19_retry_ev",
        qty: 4,
      }),
    ]);
    assert.strictEqual(race19Retry.every((r) => r.status === "fulfilled"), true);
    const sum19Fail = await getShipmentDeliveryCustodySummary(ctxA, s19Fail.shipment.id);
    assert.strictEqual(sum19Fail.shipment.items[0].dispatchedQty, 4);
    assert.strictEqual(sum19Fail.shipment.items[0].deliveryFailedQty, 4);
    assert.strictEqual(sum19Fail.dispatches[0].maxReversibleQty, 0);
    const retryLog = await prisma.auditLog.findFirst({
      where: {
        workspaceId: wsA.id,
        action: "DELIVERY_RETRY_ATTEMPTED",
        resourceId: d19Fail.id,
      },
    });
    assert.ok(retryLog);
    assert.strictEqual(retryLog.metadata.qtyDelta, 0);

    // 7.7 RTO_INITIATED vs reverseShipmentDispatch
    const s19Rto = await setupDispatchedShipment(ctxA, {
      warehouseId: whA.id,
      marketplaceAccountId: accA.id,
      variant: varA1,
      orderQty: 6,
      dispatchBatches: [6],
      tag: "s19_rto",
    });
    const d19Rto = s19Rto.dispatches[0];
    const t19RtoInit = new Date("2026-12-02T12:30:00.000Z");
    await recordCarrierHandover(ctxA, {
      shipmentId: s19Rto.shipment.id,
      shipmentItemId: s19Rto.shipmentItem.id,
      dispatchItemId: d19Rto.id,
      eventId: "s19_rto_h",
      qty: 4,
    });
    const race19RtoInit = await Promise.allSettled([
      reverseShipmentDispatch(ctxA, {
        shipmentId: s19Rto.shipment.id,
        reversalEventId: `s19_rto_rev_${runId}`,
        items: [{ parentDispatchItemId: d19Rto.id, reverseQty: 2 }],
      }),
      initiateRto(ctxA, {
        shipmentId: s19Rto.shipment.id,
        shipmentItemId: s19Rto.shipmentItem.id,
        dispatchItemId: d19Rto.id,
        eventId: "s19_rto_i",
        qty: 4,
        sourceState: "IN_TRANSIT",
        eventAt: t19RtoInit,
      }),
    ]);
    assert.strictEqual(race19RtoInit.every((r) => r.status === "fulfilled"), true);
    const sum19RtoInit = await getShipmentDeliveryCustodySummary(ctxA, s19Rto.shipment.id);
    assert.strictEqual(sum19RtoInit.shipment.items[0].dispatchedQty, 4);
    assert.strictEqual(sum19RtoInit.shipment.items[0].rtoInitiatedQty, 4);
    assert.strictEqual(sum19RtoInit.shipment.rtoInitiatedAt.toISOString(), t19RtoInit.toISOString());

    // 7.8 RTO_RECEIVED vs reverseShipmentDispatch (Decision 2: rtoReceived === dispatched > 0 -> RETURNED_TO_SELLER regardless of race order!)
    const s19Rr = await setupDispatchedShipment(ctxA, {
      warehouseId: whA.id,
      marketplaceAccountId: accA.id,
      variant: varA1,
      orderQty: 6,
      dispatchBatches: [6],
      tag: "s19_rtorecv",
    });
    const d19Rr = s19Rr.dispatches[0];
    const t19Rr = new Date("2026-12-02T12:40:00.000Z");
    await recordCarrierHandover(ctxA, {
      shipmentId: s19Rr.shipment.id,
      shipmentItemId: s19Rr.shipmentItem.id,
      dispatchItemId: d19Rr.id,
      eventId: "s19_rr_h",
      qty: 4,
    });
    await initiateRto(ctxA, {
      shipmentId: s19Rr.shipment.id,
      shipmentItemId: s19Rr.shipmentItem.id,
      dispatchItemId: d19Rr.id,
      eventId: "s19_rr_i",
      qty: 4,
      sourceState: "IN_TRANSIT",
    });
    const bal19RrBefore = await getInventoryBalance(ctxA, {
      warehouseId: whA.id,
      productVariantId: varA1.id,
    });
    const race19Rr = await Promise.allSettled([
      reverseShipmentDispatch(ctxA, {
        shipmentId: s19Rr.shipment.id,
        reversalEventId: `s19_rr_rev_${runId}`,
        items: [{ parentDispatchItemId: d19Rr.id, reverseQty: 2 }],
      }),
      recordRtoReceived(ctxA, {
        shipmentId: s19Rr.shipment.id,
        shipmentItemId: s19Rr.shipmentItem.id,
        dispatchItemId: d19Rr.id,
        eventId: "s19_rr_r",
        qty: 4,
        eventAt: t19Rr,
      }),
    ]);
    assert.strictEqual(race19Rr.every((r) => r.status === "fulfilled"), true);
    const sum19Rr = await getShipmentDeliveryCustodySummary(ctxA, s19Rr.shipment.id);
    assert.strictEqual(sum19Rr.shipment.items[0].dispatchedQty, 4);
    assert.strictEqual(sum19Rr.shipment.items[0].rtoReceivedQty, 4);
    assert.strictEqual(sum19Rr.shipment.handoverStatus, "RETURNED_TO_SELLER");
    assert.strictEqual(sum19Rr.shipment.rtoReceivedAt.toISOString(), t19Rr.toISOString());
    const bal19RrAfter = await getInventoryBalance(ctxA, {
      warehouseId: whA.id,
      productVariantId: varA1.id,
    });
    assert.strictEqual(bal19RrAfter.onHandQty, bal19RrBefore.onHandQty + 2);

    // 7.9 DELIVERY_CORRECTED (#8) vs reverseShipmentDispatch
    const s19Dc = await setupDispatchedShipment(ctxA, {
      warehouseId: whA.id,
      marketplaceAccountId: accA.id,
      variant: varA1,
      orderQty: 6,
      dispatchBatches: [6],
      tag: "s19_dcorr",
    });
    const d19Dc = s19Dc.dispatches[0];
    const t19DcDel = new Date("2026-12-02T12:50:00.000Z");
    await recordCarrierHandover(ctxA, {
      shipmentId: s19Dc.shipment.id,
      shipmentItemId: s19Dc.shipmentItem.id,
      dispatchItemId: d19Dc.id,
      eventId: "s19_dc_h",
      qty: 4,
    });
    const conf19Dc = await recordDeliveryConfirmed(ctxA, {
      shipmentId: s19Dc.shipment.id,
      shipmentItemId: s19Dc.shipmentItem.id,
      dispatchItemId: d19Dc.id,
      eventId: "s19_dc_c",
      qty: 4,
      sourceState: "IN_TRANSIT",
      eventAt: t19DcDel,
    });
    const race19Dc = await Promise.allSettled([
      reverseShipmentDispatch(ctxA, {
        shipmentId: s19Dc.shipment.id,
        reversalEventId: `s19_dc_rev_${runId}`,
        items: [{ parentDispatchItemId: d19Dc.id, reverseQty: 2 }],
      }),
      correctDeliveryConfirmed(ctxA, {
        shipmentId: s19Dc.shipment.id,
        targetAuditLogId: conf19Dc.auditEvent.id,
        clientUuid: "s19_dc_corr",
        qty: 4,
        correctionDestination: "CARRIER_IN_TRANSIT",
      }),
    ]);
    assert.strictEqual(race19Dc.every((r) => r.status === "fulfilled"), true);
    const sum19Dc = await getShipmentDeliveryCustodySummary(ctxA, s19Dc.shipment.id);
    assert.strictEqual(sum19Dc.shipment.items[0].dispatchedQty, 4);
    assert.strictEqual(sum19Dc.shipment.items[0].deliveredQty, 0);
    assert.strictEqual(sum19Dc.dispatches[0].carrierInTransitQty, 4);
    assert.strictEqual(sum19Dc.shipment.deliveredAt.toISOString(), t19DcDel.toISOString());
    assert.strictEqual(sum19Dc.dispatches[0].maxReversibleQty, 0);
  });

  await t.test("8. Scenario #20: Concurrent caps (Decision 1 & #8), same-key conflict, opposing-order & multi-item/multi-dispatch contention + reconciliation", async (st) => {
    // 8A. Concurrent CARRIER_HANDOVER_CORRECTED targeting the SAME handover event (+4 vs +4 > +6 restoration cap; then -4 vs -4 > -6 floor)
    const s20Hc = await setupDispatchedShipment(ctxA, {
      warehouseId: whA.id,
      marketplaceAccountId: accA.id,
      variant: varA1,
      orderQty: 10,
      dispatchBatches: [10],
      tag: "s20_hcorr_cap",
    });
    const d20Hc = s20Hc.dispatches[0];
    const h20Orig = await recordCarrierHandover(ctxA, {
      shipmentId: s20Hc.shipment.id,
      shipmentItemId: s20Hc.shipmentItem.id,
      dispatchItemId: d20Hc.id,
      eventId: "s20_hc_orig",
      qty: 10,
    });
    await correctCarrierHandover(ctxA, {
      shipmentId: s20Hc.shipment.id,
      targetAuditLogId: h20Orig.auditEvent.id,
      clientUuid: "s20_hc_neg6",
      qtyDelta: -6,
    });

    // Remaining positive restoration cap on h20Orig = +6 (current effective = 4, orig = 10)
    const race20PosCap = await Promise.allSettled([
      correctCarrierHandover(ctxA, {
        shipmentId: s20Hc.shipment.id,
        targetAuditLogId: h20Orig.auditEvent.id,
        clientUuid: "s20_hc_posA",
        qtyDelta: 4,
      }),
      correctCarrierHandover(ctxA, {
        shipmentId: s20Hc.shipment.id,
        targetAuditLogId: h20Orig.auditEvent.id,
        clientUuid: "s20_hc_posB",
        qtyDelta: 4,
      }),
    ]);
    assert.strictEqual(race20PosCap.filter((r) => r.status === "fulfilled").length, 1);
    const posLoser = race20PosCap.find((r) => r.status === "rejected");
    assert.ok(posLoser);
    assert.strictEqual(posLoser.reason.reason, "HANDOVER_CORRECTION_EXCEEDS_ORIGINAL");
    st.diagnostic(`[B5-EVIDENCE] 8A race20PosCap observed: [${race20PosCap.map((r) => `${r.status}:${r.reason?.reason ?? "ok"}`).join(", ")}]`);

    const sum20HcMid = await getShipmentDeliveryCustodySummary(ctxA, s20Hc.shipment.id);
    assert.strictEqual(sum20HcMid.dispatches[0].effectiveHandedOverQty, 8);
    assert.strictEqual(sum20HcMid.shipment.handoverStatus, "PARTIALLY_HANDED_OVER");

    // Negative floor contention: effective=8 on h20Orig; race -5 vs -5 -> total -10 breaches 0!
    const race20NegCap = await Promise.allSettled([
      correctCarrierHandover(ctxA, {
        shipmentId: s20Hc.shipment.id,
        targetAuditLogId: h20Orig.auditEvent.id,
        clientUuid: "s20_hc_negA",
        qtyDelta: -5,
      }),
      correctCarrierHandover(ctxA, {
        shipmentId: s20Hc.shipment.id,
        targetAuditLogId: h20Orig.auditEvent.id,
        clientUuid: "s20_hc_negB",
        qtyDelta: -5,
      }),
    ]);
    assert.strictEqual(race20NegCap.filter((r) => r.status === "fulfilled").length, 1);
    const negLoser = race20NegCap.find((r) => r.status === "rejected");
    assert.ok(negLoser);
    assert.strictEqual(negLoser.reason.reason, "HANDOVER_CORRECTION_BELOW_ZERO");
    st.diagnostic(`[B5-EVIDENCE] 8A race20NegCap observed: [${race20NegCap.map((r) => `${r.status}:${r.reason?.reason ?? "ok"}`).join(", ")}]`);

    const hcReviews20 = await prisma.auditLog.findMany({
      where: {
        workspaceId: wsA.id,
        action: "HANDOVER_CONFLICT_REVIEW_REQUIRED",
        resourceId: d20Hc.id,
      },
    });
    assert.strictEqual(hcReviews20.length, 2);

    // 8B. Concurrent DELIVERY_CORRECTED (#8) targeting the SAME delivery event (3 + 3 serialized vs cap 4)
    //     + concurrent conflicting payloads reusing identical idempotencyKey!
    const s20Dc = await setupDispatchedShipment(ctxA, {
      warehouseId: whA.id,
      marketplaceAccountId: accA.id,
      variant: varA1,
      orderQty: 8,
      dispatchBatches: [8],
      tag: "s20_dc_cap",
    });
    const d20Dc = s20Dc.dispatches[0];
    await recordCarrierHandover(ctxA, {
      shipmentId: s20Dc.shipment.id,
      shipmentItemId: s20Dc.shipmentItem.id,
      dispatchItemId: d20Dc.id,
      eventId: "s20_dc_h",
      qty: 8,
    });
    const conf20Target = await recordDeliveryConfirmed(ctxA, {
      shipmentId: s20Dc.shipment.id,
      shipmentItemId: s20Dc.shipmentItem.id,
      dispatchItemId: d20Dc.id,
      eventId: "s20_dc_c1",
      qty: 4,
      sourceState: "IN_TRANSIT",
    });

    const race20DcCap = await Promise.allSettled([
      correctDeliveryConfirmed(ctxA, {
        shipmentId: s20Dc.shipment.id,
        targetAuditLogId: conf20Target.auditEvent.id,
        clientUuid: "s20_dc_A",
        qty: 3,
        correctionDestination: "CARRIER_IN_TRANSIT",
      }),
      correctDeliveryConfirmed(ctxA, {
        shipmentId: s20Dc.shipment.id,
        targetAuditLogId: conf20Target.auditEvent.id,
        clientUuid: "s20_dc_B",
        qty: 3,
        correctionDestination: "RTO_INITIATED",
      }),
    ]);
    assert.strictEqual(race20DcCap.filter((r) => r.status === "fulfilled").length, 1);
    const dcLoser = race20DcCap.find((r) => r.status === "rejected");
    assert.ok(dcLoser);
    assert.strictEqual(dcLoser.reason.reason, "DELIVERY_CORRECTION_EXCEEDS_CORRECTABLE");
    st.diagnostic(`[B5-EVIDENCE] 8B race20DcCap observed: [${race20DcCap.map((r) => `${r.status}:${r.reason?.reason ?? "ok"}`).join(", ")}]`);

    // Concurrent identical idempotent replay on remaining 1 unit of conf20Target
    const race20DcIdentical = await Promise.all([
      correctDeliveryConfirmed(ctxA, {
        shipmentId: s20Dc.shipment.id,
        targetAuditLogId: conf20Target.auditEvent.id,
        clientUuid: "s20_dc_same",
        qty: 1,
        correctionDestination: "CARRIER_IN_TRANSIT",
      }),
      correctDeliveryConfirmed(ctxA, {
        shipmentId: s20Dc.shipment.id,
        targetAuditLogId: conf20Target.auditEvent.id,
        clientUuid: "s20_dc_same",
        qty: 1,
        correctionDestination: "CARRIER_IN_TRANSIT",
      }),
    ]);
    assert.strictEqual(race20DcIdentical.filter((r) => !r.idempotent).length, 1);
    assert.strictEqual(race20DcIdentical.filter((r) => r.idempotent).length, 1);
    assert.strictEqual(race20DcIdentical[0].auditEvent.id, race20DcIdentical[1].auditEvent.id);

    const sum20DcAfter = await getShipmentDeliveryCustodySummary(ctxA, s20Dc.shipment.id);
    assert.strictEqual(sum20DcAfter.dispatches[0].deliveredQty, 0);
    const dcLogs = await prisma.auditLog.findMany({
      where: {
        workspaceId: wsA.id,
        action: "DELIVERY_CORRECTED",
        resourceId: d20Dc.id,
      },
    });
    assert.strictEqual(dcLogs.length, 2);

    // Concurrent same-key conflict (identical eventId with different qty = 2 vs 1 -> 1 commits, 1 fails 409 IdempotencyConflictError)
    const race20ConflictKey = await Promise.allSettled([
      recordDeliveryConfirmed(ctxA, {
        shipmentId: s20Dc.shipment.id,
        shipmentItemId: s20Dc.shipmentItem.id,
        dispatchItemId: d20Dc.id,
        eventId: "s20_conflict_ev",
        qty: 2,
        sourceState: "IN_TRANSIT",
      }),
      recordDeliveryConfirmed(ctxA, {
        shipmentId: s20Dc.shipment.id,
        shipmentItemId: s20Dc.shipmentItem.id,
        dispatchItemId: d20Dc.id,
        eventId: "s20_conflict_ev",
        qty: 1,
        sourceState: "IN_TRANSIT",
      }),
    ]);
    assert.strictEqual(race20ConflictKey.filter((r) => r.status === "fulfilled").length, 1);
    const keyLoser = race20ConflictKey.find((r) => r.status === "rejected");
    assert.ok(keyLoser);
    assert.strictEqual(keyLoser.reason instanceof IdempotencyConflictError, true);
    st.diagnostic(`[B5-EVIDENCE] 8B race20ConflictKey observed: [${race20ConflictKey.map((r) => `${r.status}:${r.reason?.name ?? "ok"}`).join(", ")}]`);
    const conflictKeyLogs = await prisma.auditLog.findMany({
      where: {
        workspaceId: wsA.id,
        idempotencyKey: `deliv:success:${wsA.id}:${d20Dc.id}:IN_TRANSIT:s20_conflict_ev`,
      },
    });
    assert.strictEqual(conflictKeyLogs.length, 1);

    // 8C. Cross-batch multi-item / multi-variant / multi-dispatch opposing-order contention
    const ing20 = await ingestMarketplaceOrder(ctxA, {
      marketplaceAccountId: accA.id,
      externalOrderId: `ORD-S20-${runId}`,
      paymentMethod: "PREPAID",
      subtotalAmount: "2400.00",
      totalAmount: "2400.00",
      orderedAt: new Date().toISOString(),
      items: [
        {
          externalLineKey: "A",
          externalSku: varA1.internalSku,
          productVariantId: varA1.id,
          quantity: 6,
          unitPrice: "200.00",
          lineTotal: "1200.00",
        },
        {
          externalLineKey: "B",
          externalSku: varA2.internalSku,
          productVariantId: varA2.id,
          quantity: 6,
          unitPrice: "200.00",
          lineTotal: "1200.00",
        },
      ],
    });
    const oi20A = ing20.order.items.find((i) => i.externalLineKey === "A");
    const oi20B = ing20.order.items.find((i) => i.externalLineKey === "B");
    await reserveInventoryForOrderItemsBatch(ctxA, {
      warehouseId: whA.id,
      items: [
        { orderItemId: oi20A.id, requestedQty: 6, idempotencyKey: `s20_resA_${runId}` },
        { orderItemId: oi20B.id, requestedQty: 6, idempotencyKey: `s20_resB_${runId}` },
      ],
    });
    const shp20 = await createShipment(ctxA, {
      orderId: ing20.order.id,
      warehouseId: whA.id,
      externalShipmentId: `SHP-S20-${runId}`,
      items: [
        { orderItemId: oi20A.id, allocatedQty: 6 },
        { orderItemId: oi20B.id, allocatedQty: 6 },
      ],
    });
    const si20A = shp20.shipment.items.find((i) => i.orderItemId === oi20A.id);
    const si20B = shp20.shipment.items.find((i) => i.orderItemId === oi20B.id);
    await packShipmentItems(ctxA, {
      shipmentId: shp20.shipment.id,
      items: [
        { shipmentItemId: si20A.id, packedQty: 6 },
        { shipmentItemId: si20B.id, packedQty: 6 },
      ],
    });
    await markShipmentReadyToDispatch(ctxA, { shipmentId: shp20.shipment.id });
    const d20Batch1 = await dispatchShipment(ctxA, {
      shipmentId: shp20.shipment.id,
      dispatchEventId: `s20_d1_${runId}`,
      items: [
        { shipmentItemId: si20A.id, dispatchQty: 2 },
        { shipmentItemId: si20B.id, dispatchQty: 2 },
      ],
    });
    const d20Batch2 = await dispatchShipment(ctxA, {
      shipmentId: shp20.shipment.id,
      dispatchEventId: `s20_d1b_${runId}`,
      items: [
        { shipmentItemId: si20B.id, dispatchQty: 2 },
        { shipmentItemId: si20A.id, dispatchQty: 2 },
      ],
    });
    const d20A1 = d20Batch1.dispatchItems.find((d) => d.shipmentItemId === si20A.id);
    const d20B1 = d20Batch1.dispatchItems.find((d) => d.shipmentItemId === si20B.id);
    const d20A2 = d20Batch2.dispatchItems.find((d) => d.shipmentItemId === si20A.id);
    const d20B2 = d20Batch2.dispatchItems.find((d) => d.shipmentItemId === si20B.id);

    await Promise.all([
      recordCarrierHandover(ctxA, {
        shipmentId: shp20.shipment.id,
        shipmentItemId: si20B.id,
        dispatchItemId: d20B2.id,
        eventId: "s20_hB2",
        qty: 2,
      }),
      recordCarrierHandover(ctxA, {
        shipmentId: shp20.shipment.id,
        shipmentItemId: si20A.id,
        dispatchItemId: d20A1.id,
        eventId: "s20_hA1",
        qty: 2,
      }),
      recordCarrierHandover(ctxA, {
        shipmentId: shp20.shipment.id,
        shipmentItemId: si20B.id,
        dispatchItemId: d20B1.id,
        eventId: "s20_hB1",
        qty: 2,
      }),
      recordCarrierHandover(ctxA, {
        shipmentId: shp20.shipment.id,
        shipmentItemId: si20A.id,
        dispatchItemId: d20A2.id,
        eventId: "s20_hA2",
        qty: 2,
      }),
    ]);

    const d20ConfA1 = await recordDeliveryConfirmed(ctxA, {
      shipmentId: shp20.shipment.id,
      shipmentItemId: si20A.id,
      dispatchItemId: d20A1.id,
      eventId: "s20_confA1",
      qty: 2,
      sourceState: "IN_TRANSIT",
    });

    const ing20B3 = await ingestMarketplaceOrder(ctxA, {
      marketplaceAccountId: accA.id,
      externalOrderId: `ORD-S20-B3-${runId}`,
      paymentMethod: "PREPAID",
      subtotalAmount: "400.00",
      totalAmount: "400.00",
      orderedAt: new Date().toISOString(),
      items: [
        {
          externalLineKey: "B3_B",
          externalSku: varA2.internalSku,
          productVariantId: varA2.id,
          quantity: 1,
          unitPrice: "200.00",
          lineTotal: "200.00",
        },
        {
          externalLineKey: "B3_A",
          externalSku: varA1.internalSku,
          productVariantId: varA1.id,
          quantity: 1,
          unitPrice: "200.00",
          lineTotal: "200.00",
        },
      ],
    });

    // Opposing-order cross-batch race across Batch 3 reserve [B, A], Batch 4 dispatch [B, A], and multi-item/multi-dispatch Batch 5 events!
    const race20 = await Promise.allSettled([
      correctDeliveryConfirmed(ctxA, {
        shipmentId: shp20.shipment.id,
        targetAuditLogId: d20ConfA1.auditEvent.id,
        clientUuid: "s20_corrA1",
        qty: 1,
        correctionDestination: "RTO_INITIATED",
      }),
      recordDeliveryConfirmed(ctxA, {
        shipmentId: shp20.shipment.id,
        shipmentItemId: si20B.id,
        dispatchItemId: d20B2.id,
        eventId: "s20_confB2",
        qty: 2,
        sourceState: "IN_TRANSIT",
      }),
      recordDeliveryConfirmed(ctxA, {
        shipmentId: shp20.shipment.id,
        shipmentItemId: si20A.id,
        dispatchItemId: d20A2.id,
        eventId: "s20_confA2",
        qty: 2,
        sourceState: "IN_TRANSIT",
      }),
      recordDeliveryFailed(ctxA, {
        shipmentId: shp20.shipment.id,
        shipmentItemId: si20B.id,
        dispatchItemId: d20B1.id,
        eventId: "s20_failB1",
        qty: 2,
      }),
      dispatchShipment(ctxA, {
        shipmentId: shp20.shipment.id,
        dispatchEventId: `s20_d2_${runId}`,
        items: [
          { shipmentItemId: si20B.id, dispatchQty: 2 },
          { shipmentItemId: si20A.id, dispatchQty: 2 },
        ],
      }),
      reserveInventoryForOrderItemsBatch(ctxA, {
        warehouseId: whA.id,
        items: [
          {
            orderItemId: ing20B3.order.items.find((i) => i.externalLineKey === "B3_B").id,
            requestedQty: 1,
            idempotencyKey: `s20_b3_resB_${runId}`,
          },
          {
            orderItemId: ing20B3.order.items.find((i) => i.externalLineKey === "B3_A").id,
            requestedQty: 1,
            idempotencyKey: `s20_b3_resA_${runId}`,
          },
        ],
      }),
    ]);

    assert.strictEqual(
      race20.every((r) => r.status === "fulfilled"),
      true,
      `Scenario #20 cross-batch contention must complete cleanly without deadlocks: ${JSON.stringify(race20)}`
    );

    const shp20Summary = await getShipmentDeliveryCustodySummary(ctxA, shp20.shipment.id);
    assert.strictEqual(shp20Summary.shipment.internalStatus, "RTO_IN_PROGRESS");
    assert.strictEqual(shp20Summary.shipment.handoverStatus, "PARTIALLY_HANDED_OVER");
    const postSi20A = shp20Summary.shipment.items.find((i) => i.id === si20A.id);
    const postSi20B = shp20Summary.shipment.items.find((i) => i.id === si20B.id);
    assert.strictEqual(postSi20A.dispatchedQty, 6);
    assert.strictEqual(postSi20A.handedOverQty, 4);
    assert.strictEqual(postSi20A.deliveredQty, 3); // 2 - 1 + 2
    assert.strictEqual(postSi20A.rtoInitiatedQty, 1);
    assert.strictEqual(postSi20B.dispatchedQty, 6);
    assert.strictEqual(postSi20B.handedOverQty, 4);
    assert.strictEqual(postSi20B.deliveredQty, 2);
    assert.strictEqual(postSi20B.deliveryFailedQty, 2);
    assert.strictEqual(shp20Summary.dispatches.find((d) => d.dispatchItemId === d20A1.id).rtoInitiatedQty, 1);
    assert.strictEqual(shp20Summary.dispatches.find((d) => d.dispatchItemId === d20B1.id).deliveryFailedQty, 2);
    assert.strictEqual(shp20Summary.dispatches.find((d) => d.dispatchItemId === d20B2.id).deliveredQty, 2);

    // Verify F.9 metadata invariants across every persisted Batch 5 transition AuditLog in wsA
    const allTransitionLogsA = await prisma.auditLog.findMany({
      where: {
        workspaceId: wsA.id,
        action: {
          in: [
            "CARRIER_HANDOVER_CONFIRMED",
            "CARRIER_HANDOVER_CORRECTED",
            "CARRIER_RETURN_TO_SELLER",
            "DELIVERY_CONFIRMED",
            "DELIVERY_FAILED",
            "DELIVERY_RETRY_ATTEMPTED",
            "RTO_INITIATED",
            "RTO_RECEIVED",
            "DELIVERY_CORRECTED",
          ],
        },
      },
    });
    assert.ok(allTransitionLogsA.length > 0);
    for (const log of allTransitionLogsA) {
      const m = log.metadata;
      assert.strictEqual(typeof m.qty, "number");
      assert.ok(Number.isSafeInteger(m.qty) && m.qty > 0, `AuditLog ${log.action} qty must be > 0`);
      assert.strictEqual(typeof m.qtyDelta, "number");
      assert.ok(Number.isSafeInteger(m.qtyDelta));
      assert.ok(typeof log.idempotencyKey === "string" && log.idempotencyKey.length > 0);
    }

    // Reconcile every mutated variant in Workspace A and B
    for (const vId of mutatedVariantsA) {
      const rec = await reconcileInventoryBalance(ctxA, { productVariantId: vId });
      assert.strictEqual(rec.isReconciled, true);
    }
    for (const vId of mutatedVariantsB) {
      const rec = await reconcileInventoryBalance(ctxB, { productVariantId: vId });
      assert.strictEqual(rec.isReconciled, true);
    }
  });
});
