import test, { after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";
import { createServerClient } from "@supabase/ssr";
import { Prisma } from "@prisma/client";
import * as dbModule from "@oms/database";
import { authenticateSessionTenantContext } from "@oms/database/server-auth";
import { assertLiveSafetyPreflight, printLiveTestNotice } from "./safety-guard.mjs";

const {
  prisma,
  DomainConflictError,
  DomainNotFoundError,
  IdempotencyConflictError,
  importOpeningStock,
  createProduct,
  createProductVariant,
  updateVariantCost,
  upsertMarketplaceListing,
  ingestMarketplaceOrder,
  mapOrderItemSku,
  reserveInventoryForOrderItem,
  createShipment,
  allocateShipmentItems,
  packShipmentItems,
  markShipmentReadyToDispatch,
  dispatchShipment,
  recordCarrierHandover,
  recordDeliveryConfirmed,
  initiateRto,
  recordRtoReceived,
  correctDeliveryConfirmed,
  createReturnRequest,
  createReturnFromRto,
  upsertReturnShipment,
  recordReturnReceipt,
  closeShortReceipt,
  getReturnRequestById,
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
const runId = `p35b2_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;

const manifest = {
  authUsers: [],
  users: [],
  workspaces: [],
};

function signInactivityCookie(authUserId, timestampMs = Date.now()) {
  const ts = String(timestampMs);
  const sig = crypto
    .createHmac("sha256", sessionInactivitySecret.trim())
    .update(`${ts}:${authUserId}`)
    .digest("hex");
  return `${ts}.${authUserId}.${sig}`;
}

async function mintLiveTenantContext(email, password, authUserId) {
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
  const { error: signInErr } = await ssrClient.auth.signInWithPassword({ email, password });
  assert.ifError(signInErr);
  const requestCookies = [
    ...[...cookieJar.entries()].map(([name, value]) => ({ name, value })),
    { name: "oms_last_active", value: signInactivityCookie(authUserId) },
  ];
  const authRes = await authenticateSessionTenantContext({ cookies: requestCookies });
  assert.ok(authRes?.tenantContext);
  return authRes.tenantContext;
}

async function seedTenantWithDeliveredAndRtoOrder(suffix) {
  const supabaseAdmin = createClient(supabaseUrl, supabaseServiceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const email = `${runId}_${suffix}@oms-test.local`;
  const password = `TestPass!${crypto.randomBytes(8).toString("hex")}`;
  const { data: authData, error: authErr } = await supabaseAdmin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  assert.ifError(authErr);
  manifest.authUsers.push(authData.user.id);

  const user = await prisma.user.create({
    data: {
      authUserId: authData.user.id,
      fullName: `P35B2 User ${suffix}`,
      email,
      role: "BUSINESS_OWNER",
      status: "ACTIVE",
    },
  });
  manifest.users.push(user.id);

  const workspace = await prisma.workspace.create({
    data: {
      name: `P35B2 WS ${suffix}`,
      ownerId: user.id,
    },
  });
  manifest.workspaces.push(workspace.id);

  const warehouse = await prisma.warehouse.create({
    data: {
      workspaceId: workspace.id,
      code: `WH_${suffix}`.toUpperCase(),
      name: `Warehouse ${suffix}`,
    },
  });

  const account = await prisma.marketplaceAccount.create({
    data: {
      workspaceId: workspace.id,
      channel: "AMAZON",
      externalSellerId: `seller_${runId}_${suffix}`,
      displayName: `Amazon ${suffix}`,
    },
  });

  const ctx = await mintLiveTenantContext(email, password, authData.user.id);

  const prod1 = await createProduct(ctx, { title: `P1 ${suffix}` });
  const var1 = await createProductVariant(ctx, {
    productId: prod1.id,
    internalSku: `SKU1_${runId}_${suffix}`,
    title: `V1 ${suffix}`,
    mrp: "250.00",
  });
  const var2 = await createProductVariant(ctx, {
    productId: prod1.id,
    internalSku: `SKU2_${runId}_${suffix}`,
    title: `V2 ${suffix}`,
    mrp: "200.00",
  });

  const pastCostTime = new Date(Date.now() - 60_000).toISOString();
  await updateVariantCost(ctx, {
    variantId: var1.id,
    costPrice: "100.00",
    effectiveFrom: pastCostTime,
    reason: "Initial batch cost",
  });
  await updateVariantCost(ctx, {
    variantId: var2.id,
    costPrice: "80.00",
    effectiveFrom: pastCostTime,
    reason: "Initial batch cost",
  });

  await upsertMarketplaceListing(ctx, {
    marketplaceAccountId: account.id,
    externalSku: var1.internalSku,
    productVariantId: var1.id,
  });
  await upsertMarketplaceListing(ctx, {
    marketplaceAccountId: account.id,
    externalSku: var2.internalSku,
    productVariantId: var2.id,
  });

  await importOpeningStock(ctx, {
    warehouseId: warehouse.id,
    productVariantId: var1.id,
    onHandQty: 20,
    idempotencyKey: `open1_${runId}_${suffix}`,
  });
  await importOpeningStock(ctx, {
    warehouseId: warehouse.id,
    productVariantId: var2.id,
    onHandQty: 20,
    idempotencyKey: `open2_${runId}_${suffix}`,
  });

  const orderRes = await ingestMarketplaceOrder(ctx, {
    marketplaceAccountId: account.id,
    externalOrderId: `ORD_${runId}_${suffix}`,
    paymentMethod: "PREPAID",
    subtotalAmount: "1800.00",
    totalAmount: "1800.00",
    orderedAt: new Date().toISOString(),
    items: [
      {
        externalLineKey: "L1",
        externalSku: var1.internalSku,
        quantity: 6,
        unitPrice: "200.00",
        lineTotal: "1200.00",
      },
      {
        externalLineKey: "L2",
        externalSku: var2.internalSku,
        quantity: 4,
        unitPrice: "150.00",
        lineTotal: "600.00",
      },
    ],
  });

  const oi1 = orderRes.order.items.find((i) => i.externalLineKey === "L1");
  const oi2 = orderRes.order.items.find((i) => i.externalLineKey === "L2");

  await mapOrderItemSku(ctx, { orderItemId: oi1.id, productVariantId: var1.id });
  await mapOrderItemSku(ctx, { orderItemId: oi2.id, productVariantId: var2.id });

  await reserveInventoryForOrderItem(ctx, {
    orderItemId: oi1.id,
    requestedQty: 5,
    idempotencyKey: `res1_${runId}_${suffix}`,
  });
  await reserveInventoryForOrderItem(ctx, {
    orderItemId: oi2.id,
    requestedQty: 4,
    idempotencyKey: `res2_${runId}_${suffix}`,
  });

  // Shipment 1: 4 units of oi1 + 4 units of oi2 -> dispatch -> handover -> deliver 3 of oi1 + 4 of oi2, RTO 1 of oi1
  const shipRes = await createShipment(ctx, {
    orderId: orderRes.order.id,
    warehouseId: warehouse.id,
    carrierName: "Delhivery",
    awbNumber: `AWB_${runId}_${suffix}`,
  });
  const allocated = await allocateShipmentItems(ctx, {
    shipmentId: shipRes.shipment.id,
    items: [
      { orderItemId: oi1.id, allocatedQty: 5 },
      { orderItemId: oi2.id, allocatedQty: 4 },
    ],
    idempotencyKey: `alloc_${runId}_${suffix}`,
  });
  const si1Alloc = allocated.shipment.items.find((i) => i.orderItemId === oi1.id);
  const si2Alloc = allocated.shipment.items.find((i) => i.orderItemId === oi2.id);

  const packed = await packShipmentItems(ctx, {
    shipmentId: shipRes.shipment.id,
    items: [
      { shipmentItemId: si1Alloc.id, packedQty: 5 },
      { shipmentItemId: si2Alloc.id, packedQty: 4 },
    ],
    idempotencyKey: `pack_${runId}_${suffix}`,
  });
  const si1 = packed.shipment.items.find((i) => i.orderItemId === oi1.id);
  const si2 = packed.shipment.items.find((i) => i.orderItemId === oi2.id);

  await markShipmentReadyToDispatch(ctx, {
    shipmentId: shipRes.shipment.id,
    idempotencyKey: `ready_${runId}_${suffix}`,
  });
  const dispatched = await dispatchShipment(ctx, {
    shipmentId: shipRes.shipment.id,
    dispatchEventId: `disp_ev_${runId}_${suffix}`,
    items: [
      { shipmentItemId: si1.id, dispatchQty: 5 },
      { shipmentItemId: si2.id, dispatchQty: 4 },
    ],
  });
  const disp1 = dispatched.dispatchItems.find((d) => d.shipmentItemId === si1.id);
  const disp2 = dispatched.dispatchItems.find((d) => d.shipmentItemId === si2.id);

  await recordCarrierHandover(ctx, {
    shipmentId: shipRes.shipment.id,
    shipmentItemId: si1.id,
    dispatchItemId: disp1.id,
    qty: 5,
    eventId: `ho1_${runId}_${suffix}`,
    idempotencyKey: `ho1_${runId}_${suffix}`,
  });
  await recordCarrierHandover(ctx, {
    shipmentId: shipRes.shipment.id,
    shipmentItemId: si2.id,
    dispatchItemId: disp2.id,
    qty: 4,
    eventId: `ho2_${runId}_${suffix}`,
    idempotencyKey: `ho2_${runId}_${suffix}`,
  });

  // Deliver 3 of oi1 and 4 of oi2
  const deliv1 = await recordDeliveryConfirmed(ctx, {
    shipmentId: shipRes.shipment.id,
    shipmentItemId: si1.id,
    dispatchItemId: disp1.id,
    qty: 3,
    sourceState: "IN_TRANSIT",
    eventId: `del1_${runId}_${suffix}`,
    idempotencyKey: `del1_${runId}_${suffix}`,
  });
  await recordDeliveryConfirmed(ctx, {
    shipmentId: shipRes.shipment.id,
    shipmentItemId: si2.id,
    dispatchItemId: disp2.id,
    qty: 4,
    sourceState: "IN_TRANSIT",
    eventId: `del2_${runId}_${suffix}`,
    idempotencyKey: `del2_${runId}_${suffix}`,
  });

  // Initiate & receive RTO for 2 of oi1
  await initiateRto(ctx, {
    shipmentId: shipRes.shipment.id,
    shipmentItemId: si1.id,
    dispatchItemId: disp1.id,
    qty: 2,
    eventId: `rto_init_${runId}_${suffix}`,
    sourceState: "IN_TRANSIT",
    idempotencyKey: `rto_init_${runId}_${suffix}`,
  });
  const rtoRecv = await recordRtoReceived(ctx, {
    shipmentId: shipRes.shipment.id,
    shipmentItemId: si1.id,
    dispatchItemId: disp1.id,
    qty: 2,
    eventId: `rto_recv_${runId}_${suffix}`,
    idempotencyKey: `rto_recv_${runId}_${suffix}`,
  });

  return {
    ctx,
    user,
    workspace,
    warehouse,
    account,
    var1,
    var2,
    order: orderRes.order,
    oi1,
    oi2,
    shipment: shipRes.shipment,
    si1,
    si2,
    disp1,
    deliv1AuditLog: deliv1.auditEvent,
    rtoRecvAuditLog: rtoRecv.auditEvent,
  };
}

after(async () => {
  if (manifest.workspaces.length > 0) {
    const wsIds = manifest.workspaces;
    await prisma.$transaction(async (tx) => {
      await tx.returnShipmentItem.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.returnShipment.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.returnItem.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.returnRequest.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.shipmentDispatchItem.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.shipmentItem.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.shipment.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.inventoryReservation.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.inventoryShortage.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.inventoryMovement.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.inventoryBalance.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.orderItem.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.order.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.marketplaceListing.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.productCostHistory.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.productVariant.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.product.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.marketplaceAccount.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.warehouse.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.auditLog.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.workspace.deleteMany({ where: { id: { in: wsIds } } });
    });
  }
  if (manifest.users.length > 0) {
    await prisma.user.deleteMany({ where: { id: { in: manifest.users } } });
  }
  const supabaseAdmin = createClient(supabaseUrl, supabaseServiceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  for (const authId of manifest.authUsers) {
    await supabaseAdmin.auth.admin.deleteUser(authId);
  }
});

test("Phase 3.5 Batch 2 Live PostgreSQL — CIR, RTO, Parcels, Receipt & Delivery Guard", async (t) => {
  const wsA = await seedTenantWithDeliveredAndRtoOrder("wsA");
  const wsB = await seedTenantWithDeliveredAndRtoOrder("wsB");

  await t.test("1. RTO: recordRtoReceived does NOT auto-create returns; createReturnFromRto converts explicitly & safely", async () => {
    // recordRtoReceived ran during seed — verify 0 ReturnRequest rows exist yet
    const preReturns = await prisma.returnRequest.count({
      where: { workspaceId: wsA.workspace.id },
    });
    assert.strictEqual(preReturns, 0, "recordRtoReceived must NOT auto-create ReturnRequest");

    // Mismatched audit action (DELIVERY_CONFIRMED instead of RTO_RECEIVED) rejected
    await assert.rejects(
      () =>
        createReturnFromRto(wsA.ctx, {
          shipmentId: wsA.shipment.id,
          shipmentItemId: wsA.si1.id,
          sourceDeliveryAuditLogId: wsA.deliv1AuditLog.id,
          idempotencyKey: `rto_bad_action_${runId}`,
        }),
      (err) => err instanceof DomainConflictError
    );

    // Cross-workspace RTO audit log rejected
    await assert.rejects(
      () =>
        createReturnFromRto(wsB.ctx, {
          shipmentId: wsB.shipment.id,
          shipmentItemId: wsB.si1.id,
          sourceDeliveryAuditLogId: wsA.rtoRecvAuditLog.id,
          idempotencyKey: `rto_cross_ws_${runId}`,
        }),
      (err) => err instanceof DomainNotFoundError
    );

    // Concurrent createReturnFromRto attempts against same sourceDeliveryAuditLogId -> 1 succeeds, 1 rejects 409
    const [rto1, rto2] = await Promise.allSettled([
      createReturnFromRto(wsA.ctx, {
        shipmentId: wsA.shipment.id,
        shipmentItemId: wsA.si1.id,
        sourceDeliveryAuditLogId: wsA.rtoRecvAuditLog.id,
        idempotencyKey: `rto_conc_1_${runId}`,
      }),
      createReturnFromRto(wsA.ctx, {
        shipmentId: wsA.shipment.id,
        shipmentItemId: wsA.si1.id,
        sourceDeliveryAuditLogId: wsA.rtoRecvAuditLog.id,
        idempotencyKey: `rto_conc_2_${runId}`,
      }),
    ]);
    const rtoFulfilled = [rto1, rto2].filter((r) => r.status === "fulfilled");
    const rtoRejected = [rto1, rto2].filter((r) => r.status === "rejected");
    assert.strictEqual(rtoFulfilled.length, 1);
    assert.strictEqual(rtoRejected.length, 1);

    const createdRto = rtoFulfilled[0].value;
    assert.strictEqual(createdRto.returnRequest.returnType, "RTO");
    assert.strictEqual(createdRto.returnRequest.items[0].expectedQty, 2);
    assert.strictEqual(
      createdRto.returnRequest.items[0].sourceDeliveryAuditLogId,
      wsA.rtoRecvAuditLog.id
    );

    // Idempotent replay of the winning key succeeds
    const winnerKey =
      rto1.status === "fulfilled" ? `rto_conc_1_${runId}` : `rto_conc_2_${runId}`;
    const replayRto = await createReturnFromRto(wsA.ctx, {
      shipmentId: wsA.shipment.id,
      shipmentItemId: wsA.si1.id,
      sourceDeliveryAuditLogId: wsA.rtoRecvAuditLog.id,
      idempotencyKey: winnerKey,
    });
    assert.strictEqual(replayRto.idempotent, true);
    assert.strictEqual(replayRto.returnRequest.id, createdRto.returnRequest.id);
  });

  await t.test("2. CIR: multi-item, partial, cancelled/rejected release, concurrent over-return guard & idempotency", async () => {
    // Verify CIR pool is still full deliveredQty=3 for oi1 even though RTO=2 was converted!
    // Multi-item partial CIR: oi1 qty=1, oi2 qty=2
    const cir1 = await createReturnRequest(wsA.ctx, {
      orderId: wsA.order.id,
      autoApprove: true,
      items: [
        { orderItemId: wsA.oi1.id, expectedQty: 1 },
        { orderItemId: wsA.oi2.id, expectedQty: 2 },
      ],
      idempotencyKey: `cir1_${runId}`,
    });
    assert.strictEqual(cir1.idempotent, false);
    assert.strictEqual(cir1.returnRequest.status, "APPROVED");
    assert.strictEqual(cir1.returnRequest.items.length, 2);

    // Idempotent replay
    const cir1Replay = await createReturnRequest(wsA.ctx, {
      orderId: wsA.order.id,
      autoApprove: true,
      items: [
        { orderItemId: wsA.oi1.id, expectedQty: 1 },
        { orderItemId: wsA.oi2.id, expectedQty: 2 },
      ],
      idempotencyKey: `cir1_${runId}`,
    });
    assert.strictEqual(cir1Replay.idempotent, true);

    // Idempotency payload mismatch -> 409 IdempotencyConflictError
    await assert.rejects(
      () =>
        createReturnRequest(wsA.ctx, {
          orderId: wsA.order.id,
          items: [{ orderItemId: wsA.oi1.id, expectedQty: 2 }],
          idempotencyKey: `cir1_${runId}`,
        }),
      (err) => err instanceof IdempotencyConflictError
    );

    // Over-return rejection: remaining CIR for oi1 is 3 - 1 = 2; requesting 3 fails 409
    await assert.rejects(
      () =>
        createReturnRequest(wsA.ctx, {
          orderId: wsA.order.id,
          items: [{ orderItemId: wsA.oi1.id, expectedQty: 3 }],
          idempotencyKey: `cir_over_${runId}`,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "CIR_ELIGIBILITY_EXCEEDED"
    );

    // Concurrent CIR requests against oi1 (remaining eligible=2): both request 2 -> 1 succeeds, 1 rejects 409
    const [c1, c2] = await Promise.allSettled([
      createReturnRequest(wsA.ctx, {
        orderId: wsA.order.id,
        autoApprove: true,
        items: [{ orderItemId: wsA.oi1.id, expectedQty: 2 }],
        idempotencyKey: `cir_race_1_${runId}`,
      }),
      createReturnRequest(wsA.ctx, {
        orderId: wsA.order.id,
        autoApprove: true,
        items: [{ orderItemId: wsA.oi1.id, expectedQty: 2 }],
        idempotencyKey: `cir_race_2_${runId}`,
      }),
    ]);
    assert.strictEqual([c1, c2].filter((r) => r.status === "fulfilled").length, 1);
    assert.strictEqual([c1, c2].filter((r) => r.status === "rejected").length, 1);

    // Cross-workspace read/create rejected
    await assert.rejects(
      () =>
        createReturnRequest(wsB.ctx, {
          orderId: wsA.order.id,
          items: [{ orderItemId: wsA.oi1.id, expectedQty: 1 }],
          idempotencyKey: `cir_crossws_${runId}`,
        }),
      (err) => err instanceof DomainNotFoundError
    );
  });

  await t.test("3. Delivery Correction Guard: rejects 409 below active CIR, allows when safe, and serializes races", async () => {
    // Active CIR on wsA.oi1 is now 3 (= deliveredQty 3). Reducing deliveredQty by 1 MUST reject 409!
    await assert.rejects(
      () =>
        correctDeliveryConfirmed(wsA.ctx, {
          shipmentId: wsA.shipment.id,
          shipmentItemId: wsA.si1.id,
          dispatchItemId: wsA.disp1.id,
          targetAuditLogId: wsA.deliv1AuditLog.id,
          correctionDestination: "RTO_INITIATED",
          qty: 1,
          clientUuid: crypto.randomUUID(),
          idempotencyKey: `corr_block_${runId}`,
        }),
      (err) =>
        err instanceof DomainConflictError &&
        err.reason === "DELIVERY_CORRECTION_BELOW_ACTIVE_CIR"
    );

    // On wsB (no CIR yet, deliveredQty=3): concurrent correctDeliveryConfirmed(qty=2) vs createReturnRequest(qty=2)
    // Serialized on Order -> OrderItem -> ...: at most one succeeds when sum > 3
    const [corrRes, cirRes] = await Promise.allSettled([
      correctDeliveryConfirmed(wsB.ctx, {
        shipmentId: wsB.shipment.id,
        shipmentItemId: wsB.si1.id,
        dispatchItemId: wsB.disp1.id,
        targetAuditLogId: wsB.deliv1AuditLog.id,
        correctionDestination: "RTO_INITIATED",
        qty: 2,
        clientUuid: crypto.randomUUID(),
        idempotencyKey: `corr_race_wsB_${runId}`,
      }),
      createReturnRequest(wsB.ctx, {
        orderId: wsB.order.id,
        autoApprove: true,
        items: [{ orderItemId: wsB.oi1.id, expectedQty: 2 }],
        idempotencyKey: `cir_race_wsB_${runId}`,
      }),
    ]);
    assert.strictEqual(
      [corrRes, cirRes].filter((r) => r.status === "fulfilled").length,
      1,
      "Exactly one of concurrent delivery correction (2) and CIR (2) on delivered=3 may succeed"
    );

    // Verify invariant: deliveredQty >= activeCirQty in wsB
    const wsBSi1 = await prisma.shipmentItem.findUniqueOrThrow({ where: { id: wsB.si1.id } });
    const wsBCir = await prisma.returnItem.aggregate({
      where: {
        workspaceId: wsB.workspace.id,
        orderItemId: wsB.oi1.id,
        returnRequest: { returnType: "CUSTOMER_RETURN", status: { notIn: ["CANCELLED", "REJECTED"] } },
      },
      _sum: { expectedQty: true },
    });
    assert.ok(wsBSi1.deliveredQty >= (wsBCir._sum.expectedQty ?? 0));
  });

  await t.test("4. Parcels, DIRECT_HANDOFF, Physical Receipt, Short Closure & Zero Inventory Side Effects", async () => {
    // Capture inventory snapshot before receipt
    const beforeBalances = await prisma.inventoryBalance.findMany({
      where: { workspaceId: wsA.workspace.id },
      orderBy: { id: "asc" },
    });
    const beforeMovementCount = await prisma.inventoryMovement.count({
      where: { workspaceId: wsA.workspace.id },
    });

    // Find wsA's multi-item CIR (cir1: oi1=1, oi2=2)
    const ret1 = await prisma.returnRequest.findFirstOrThrow({
      where: { workspaceId: wsA.workspace.id, idempotencyKey: `cir1_${runId}` },
      include: { items: { orderBy: { id: "asc" } } },
    });
    const ri1 = ret1.items.find((i) => i.orderItemId === wsA.oi1.id);
    const ri2 = ret1.items.find((i) => i.orderItemId === wsA.oi2.id);

    // Parcel 1: DELIVERED carrier status (must leave receivedQty=0!)
    const parcel1 = await upsertReturnShipment(wsA.ctx, {
      returnRequestId: ret1.id,
      carrierName: "BlueDart",
      awbNumber: `BD_${runId}`,
      status: "IN_TRANSIT",
      items: [
        { returnItemId: ri1.id, expectedQty: 1, shippedQty: 1 },
        { returnItemId: ri2.id, expectedQty: 1, shippedQty: 1 },
      ],
      idempotencyKey: `p1_create_${runId}`,
    });
    const parcel1Delivered = await upsertReturnShipment(wsA.ctx, {
      returnRequestId: ret1.id,
      returnShipmentId: parcel1.returnShipment.id,
      carrierName: "BlueDart",
      awbNumber: `BD_${runId}`,
      status: "DELIVERED",
      idempotencyKey: `p1_deliv_${runId}`,
    });
    assert.strictEqual(parcel1Delivered.returnShipment.status, "DELIVERED");
    assert.strictEqual(parcel1Delivered.returnShipment.items[0].receivedQty, 0);

    // Invalid parcel transition DELIVERED -> IN_TRANSIT rejected 409
    await assert.rejects(
      () =>
        upsertReturnShipment(wsA.ctx, {
          returnRequestId: ret1.id,
          returnShipmentId: parcel1.returnShipment.id,
          carrierName: "BlueDart",
          status: "IN_TRANSIT",
          idempotencyKey: `p1_bad_trans_${runId}`,
        }),
      (err) => err instanceof DomainConflictError
    );

    // Duplicate AWB tracking rejected 409
    await assert.rejects(
      () =>
        upsertReturnShipment(wsA.ctx, {
          returnRequestId: ret1.id,
          carrierName: "BlueDart",
          awbNumber: `BD_${runId}`,
          items: [{ returnItemId: ri2.id, expectedQty: 1, shippedQty: 1 }],
          idempotencyKey: `p2_dup_awb_${runId}`,
        }),
      (err) =>
        err instanceof DomainConflictError &&
        err.reason === "DUPLICATE_RETURN_TRACKING_NUMBER"
    );

    // Allocation overflow rejected 409 (ri2 expectedQty=2, parcel1 already allocated 1)
    await assert.rejects(
      () =>
        upsertReturnShipment(wsA.ctx, {
          returnRequestId: ret1.id,
          carrierName: "DIRECT_HANDOFF",
          items: [{ returnItemId: ri2.id, expectedQty: 2, shippedQty: 2 }],
          idempotencyKey: `p2_overflow_${runId}`,
        }),
      (err) =>
        err instanceof DomainConflictError &&
        err.reason === "RETURN_SHIPMENT_ALLOCATION_EXCEEDED"
    );

    // Parcel 2: DIRECT_HANDOFF for remaining 1 unit of ri2
    const parcel2 = await upsertReturnShipment(wsA.ctx, {
      returnRequestId: ret1.id,
      carrierName: "DIRECT_HANDOFF",
      items: [{ returnItemId: ri2.id, expectedQty: 1, shippedQty: 1 }],
      idempotencyKey: `p2_direct_${runId}`,
    });
    assert.strictEqual(parcel2.returnShipment.status, "DELIVERED");

    const p1Rsi1 = parcel1Delivered.returnShipment.items.find((i) => i.returnItemId === ri1.id);
    const p1Rsi2 = parcel1Delivered.returnShipment.items.find((i) => i.returnItemId === ri2.id);
    const p2Rsi2 = parcel2.returnShipment.items.find((i) => i.returnItemId === ri2.id);

    // Physical receipt: partial on ri2 (1 from parcel2), full on ri1 (1 from parcel1)
    const recv1 = await recordReturnReceipt(wsA.ctx, {
      returnRequestId: ret1.id,
      lines: [
        { returnShipmentItemId: p1Rsi1.id, receivedQtyDelta: 1 },
        { returnShipmentItemId: p2Rsi2.id, receivedQtyDelta: 1 },
      ],
      idempotencyKey: `recv1_${runId}`,
    });
    assert.strictEqual(recv1.returnRequest.status, "RECEIVED");
    assert.strictEqual(recv1.returnRequest.items.find((i) => i.id === ri1.id).receivedQty, 1);
    assert.strictEqual(recv1.returnRequest.items.find((i) => i.id === ri2.id).receivedQty, 1);

    // Duplicate receipt submission -> idempotent: true
    const recv1Replay = await recordReturnReceipt(wsA.ctx, {
      returnRequestId: ret1.id,
      lines: [
        { returnShipmentItemId: p1Rsi1.id, receivedQtyDelta: 1 },
        { returnShipmentItemId: p2Rsi2.id, receivedQtyDelta: 1 },
      ],
      idempotencyKey: `recv1_${runId}`,
    });
    assert.strictEqual(recv1Replay.idempotent, true);

    // Receipt overflow rejected 409
    await assert.rejects(
      () =>
        recordReturnReceipt(wsA.ctx, {
          returnRequestId: ret1.id,
          lines: [{ returnShipmentItemId: p1Rsi1.id, receivedQtyDelta: 1 }],
          idempotencyKey: `recv_overflow_${runId}`,
        }),
      (err) => err instanceof DomainConflictError
    );

    // Explicit short receipt closure on remaining 1 unit of p1Rsi2
    const shortRes = await closeShortReceipt(wsA.ctx, {
      returnRequestId: ret1.id,
      returnShipmentId: parcel1.returnShipment.id,
      reason: "Box arrived missing 1 unit",
      idempotencyKey: `short1_${runId}`,
    });
    const updatedRi2 = shortRes.returnRequest.items.find((i) => i.id === ri2.id);
    assert.strictEqual(updatedRi2.receivedQty, 1);
    assert.strictEqual(updatedRi2.shortReceivedQty, 1);
    assert.strictEqual(
      updatedRi2.receivedQty + updatedRi2.shortReceivedQty,
      updatedRi2.expectedQty
    );

    // CRITICAL INVENTORY BOUNDARY: physical receipt produced ZERO inventory changes
    const afterBalances = await prisma.inventoryBalance.findMany({
      where: { workspaceId: wsA.workspace.id },
      orderBy: { id: "asc" },
    });
    const afterMovementCount = await prisma.inventoryMovement.count({
      where: { workspaceId: wsA.workspace.id },
    });
    assert.strictEqual(afterMovementCount, beforeMovementCount);
    assert.deepStrictEqual(
      afterBalances.map((b) => ({
        id: b.id,
        onHandQty: b.onHandQty,
        damagedQty: b.damagedQty,
        reservedQty: b.reservedQty,
        safetyStockQty: b.safetyStockQty,
      })),
      beforeBalances.map((b) => ({
        id: b.id,
        onHandQty: b.onHandQty,
        damagedQty: b.damagedQty,
        reservedQty: b.reservedQty,
        safetyStockQty: b.safetyStockQty,
      }))
    );

    // Verify AuditLog rows exist for all 5 Batch 2 operations
    const auditActions = await prisma.auditLog.findMany({
      where: {
        workspaceId: wsA.workspace.id,
        action: {
          in: [
            "RETURN_REQUEST_CREATED",
            "RETURN_CREATED_FROM_RTO",
            "RETURN_SHIPMENT_UPSERTED",
            "RETURN_RECEIPT_RECORDED",
            "RETURN_SHORT_RECEIPT_CLOSED",
          ],
        },
      },
      select: { action: true },
    });
    const actionSet = new Set(auditActions.map((a) => a.action));
    assert.strictEqual(actionSet.size, 5);

    // Cross-workspace getReturnRequestById returns null
    const crossRead = await getReturnRequestById(wsB.workspace.id, ret1.id);
    assert.strictEqual(crossRead, null);
  });
});
