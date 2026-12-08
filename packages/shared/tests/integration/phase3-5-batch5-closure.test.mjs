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
  DomainValidationError,
  IdempotencyConflictError,
  InvalidInventoryInvariantError,
  importOpeningStock,
  recordManualStockAdjustment,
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
  createReturnRequest,
  upsertReturnShipment,
  recordReturnReceipt,
  recordReturnInspection,
  reverseReturnInspection,
  uploadQcEvidence,
  getQcEvidenceSignedUrl,
  recordRefundTransaction,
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
const runId = `p35b5_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;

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

async function seedTenantForBatch5(suffix) {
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
      fullName: `P35B5 User ${suffix}`,
      email,
      role: "BUSINESS_OWNER",
      status: "ACTIVE",
    },
  });
  manifest.users.push(user.id);

  const workspace = await prisma.workspace.create({
    data: { name: `P35B5 WS ${suffix}`, ownerId: user.id },
  });
  manifest.workspaces.push(workspace.id);

  const warehouse = await prisma.warehouse.create({
    data: { workspaceId: workspace.id, code: `WH_${suffix}`.toUpperCase(), name: `WH ${suffix}` },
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
  const prod = await createProduct(ctx, { title: `Prod ${suffix}` });
  const v1 = await createProductVariant(ctx, {
    productId: prod.id,
    internalSku: `SKU1_${runId}_${suffix}`,
    title: `V1 ${suffix}`,
    mrp: "300.00",
  });
  const v2 = await createProductVariant(ctx, {
    productId: prod.id,
    internalSku: `SKU2_${runId}_${suffix}`,
    title: `V2 ${suffix}`,
    mrp: "200.00",
  });

  const pastCostTime = new Date(Date.now() - 60_000).toISOString();
  await updateVariantCost(ctx, {
    variantId: v1.id,
    costPrice: "100.00",
    effectiveFrom: pastCostTime,
    reason: "Initial",
  });
  await updateVariantCost(ctx, {
    variantId: v2.id,
    costPrice: "80.00",
    effectiveFrom: pastCostTime,
    reason: "Initial",
  });

  await importOpeningStock(ctx, {
    warehouseId: warehouse.id,
    productVariantId: v1.id,
    onHandQty: 10,
    idempotencyKey: `open1_${runId}_${suffix}`,
  });
  await importOpeningStock(ctx, {
    warehouseId: warehouse.id,
    productVariantId: v2.id,
    onHandQty: 10,
    idempotencyKey: `open2_${runId}_${suffix}`,
  });

  await upsertMarketplaceListing(ctx, {
    marketplaceAccountId: account.id,
    externalSku: `EXT1_${suffix}`,
    productVariantId: v1.id,
  });
  await upsertMarketplaceListing(ctx, {
    marketplaceAccountId: account.id,
    externalSku: `EXT2_${suffix}`,
    productVariantId: v2.id,
  });

  const ordRes = await ingestMarketplaceOrder(ctx, {
    marketplaceAccountId: account.id,
    externalOrderId: `ORD_${runId}_${suffix}`,
    paymentMethod: "PREPAID",
    orderedAt: new Date(Date.now() - 30_000).toISOString(),
    subtotalAmount: "900.00",
    totalAmount: "900.00",
    items: [
      { externalLineKey: "L1", externalSku: `EXT1_${suffix}`, title: "Item 1", quantity: 6, unitPrice: "100.00", lineTotal: "600.00" },
      { externalLineKey: "L2", externalSku: `EXT2_${suffix}`, title: "Item 2", quantity: 3, unitPrice: "100.00", lineTotal: "300.00" },
    ],
  });
  const oi1 = ordRes.order.items.find((i) => i.externalSku === `EXT1_${suffix}`);
  const oi2 = ordRes.order.items.find((i) => i.externalSku === `EXT2_${suffix}`);

  await mapOrderItemSku(ctx, { orderItemId: oi1.id, productVariantId: v1.id });
  await mapOrderItemSku(ctx, { orderItemId: oi2.id, productVariantId: v2.id });

  await reserveInventoryForOrderItem(ctx, {
    orderItemId: oi1.id,
    warehouseId: warehouse.id,
    requestedQty: 6,
    idempotencyKey: `res1_${runId}_${suffix}`,
  });
  await reserveInventoryForOrderItem(ctx, {
    orderItemId: oi2.id,
    warehouseId: warehouse.id,
    requestedQty: 3,
    idempotencyKey: `res2_${runId}_${suffix}`,
  });

  const shipRes = await createShipment(ctx, {
    orderId: ordRes.order.id,
    warehouseId: warehouse.id,
    carrierName: "Delhivery",
    awbNumber: `AWB_${runId}_${suffix}`,
  });
  const alloc = await allocateShipmentItems(ctx, {
    shipmentId: shipRes.shipment.id,
    items: [
      { orderItemId: oi1.id, allocatedQty: 6 },
      { orderItemId: oi2.id, allocatedQty: 3 },
    ],
    idempotencyKey: `alloc_${runId}_${suffix}`,
  });
  const si1Alloc = alloc.shipment.items.find((i) => i.orderItemId === oi1.id);
  const si2Alloc = alloc.shipment.items.find((i) => i.orderItemId === oi2.id);

  const packed = await packShipmentItems(ctx, {
    shipmentId: shipRes.shipment.id,
    items: [
      { shipmentItemId: si1Alloc.id, packedQty: 6 },
      { shipmentItemId: si2Alloc.id, packedQty: 3 },
    ],
    idempotencyKey: `pack_${runId}_${suffix}`,
  });
  const si1 = packed.shipment.items.find((i) => i.orderItemId === oi1.id);
  const si2 = packed.shipment.items.find((i) => i.orderItemId === oi2.id);

  await markShipmentReadyToDispatch(ctx, {
    shipmentId: shipRes.shipment.id,
    idempotencyKey: `ready_${runId}_${suffix}`,
  });
  const disp = await dispatchShipment(ctx, {
    shipmentId: shipRes.shipment.id,
    dispatchEventId: `disp_ev_${runId}_${suffix}`,
    items: [
      { shipmentItemId: si1.id, dispatchQty: 6 },
      { shipmentItemId: si2.id, dispatchQty: 3 },
    ],
  });
  const disp1 = disp.dispatchItems.find((d) => d.shipmentItemId === si1.id);
  const disp2 = disp.dispatchItems.find((d) => d.shipmentItemId === si2.id);

  await recordCarrierHandover(ctx, {
    shipmentId: shipRes.shipment.id,
    shipmentItemId: si1.id,
    dispatchItemId: disp1.id,
    qty: 6,
    eventId: `ho1_${runId}_${suffix}`,
    idempotencyKey: `ho1_${runId}_${suffix}`,
  });
  await recordCarrierHandover(ctx, {
    shipmentId: shipRes.shipment.id,
    shipmentItemId: si2.id,
    dispatchItemId: disp2.id,
    qty: 3,
    eventId: `ho2_${runId}_${suffix}`,
    idempotencyKey: `ho2_${runId}_${suffix}`,
  });
  await recordDeliveryConfirmed(ctx, {
    shipmentId: shipRes.shipment.id,
    shipmentItemId: si1.id,
    dispatchItemId: disp1.id,
    qty: 6,
    sourceState: "IN_TRANSIT",
    eventId: `del1_${runId}_${suffix}`,
    idempotencyKey: `del1_${runId}_${suffix}`,
  });
  await recordDeliveryConfirmed(ctx, {
    shipmentId: shipRes.shipment.id,
    shipmentItemId: si2.id,
    dispatchItemId: disp2.id,
    qty: 3,
    sourceState: "IN_TRANSIT",
    eventId: `del2_${runId}_${suffix}`,
    idempotencyKey: `del2_${runId}_${suffix}`,
  });

  const cir = await createReturnRequest(ctx, {
    orderId: ordRes.order.id,
    autoApprove: true,
    items: [
      { orderItemId: oi1.id, expectedQty: 4 },
      { orderItemId: oi2.id, expectedQty: 2 },
    ],
    idempotencyKey: `cir_${runId}_${suffix}`,
  });
  const ri1 = cir.returnRequest.items.find((i) => i.orderItemId === oi1.id);
  const ri2 = cir.returnRequest.items.find((i) => i.orderItemId === oi2.id);

  const parcel = await upsertReturnShipment(ctx, {
    returnRequestId: cir.returnRequest.id,
    carrierName: "DIRECT_HANDOFF",
    items: [
      { returnItemId: ri1.id, expectedQty: 4, shippedQty: 4 },
      { returnItemId: ri2.id, expectedQty: 2, shippedQty: 2 },
    ],
    idempotencyKey: `parcel_${runId}_${suffix}`,
  });
  const rsi1 = parcel.returnShipment.items.find((i) => i.returnItemId === ri1.id);
  const rsi2 = parcel.returnShipment.items.find((i) => i.returnItemId === ri2.id);

  await recordReturnReceipt(ctx, {
    returnRequestId: cir.returnRequest.id,
    lines: [
      { returnShipmentItemId: rsi1.id, receivedQtyDelta: 4 },
      { returnShipmentItemId: rsi2.id, receivedQtyDelta: 2 },
    ],
    idempotencyKey: `recv_${runId}_${suffix}`,
  });

  return {
    ctx,
    user,
    workspace,
    warehouse,
    account,
    v1,
    v2,
    order: ordRes.order,
    oi1,
    oi2,
    returnRequest: cir.returnRequest,
    ri1,
    ri2,
  };
}

after(async () => {
  if (manifest.workspaces.length > 0) {
    const wsIds = manifest.workspaces;
    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`ALTER TABLE "RefundItem" DISABLE TRIGGER "RefundItem_identity_immutable_trg"`);
      await tx.$executeRawUnsafe(`ALTER TABLE "RefundItem" DISABLE TRIGGER "RefundTransaction_recovery_reconcile_trg"`);
      await tx.$executeRawUnsafe(`ALTER TABLE "RefundTransaction" DISABLE TRIGGER "RefundTransaction_parent_recovery_reconcile_trg"`);
      await tx.$executeRawUnsafe(`ALTER TABLE "ReturnInspectionMovement" DISABLE TRIGGER "ReturnInspectionMovement_integrity_trg"`);
      await tx.$executeRawUnsafe(`ALTER TABLE "InventoryMovement" DISABLE TRIGGER "InventoryMovement_return_inspection_immutable_trg"`);

      await tx.qCEvidence.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.returnInspectionDispatchAllocation.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.returnInspectionMovement.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.returnInspection.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.returnShipmentItem.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.returnShipment.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.refundItem.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.refundTransaction.deleteMany({ where: { workspaceId: { in: wsIds } } });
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

      await tx.$executeRawUnsafe(`ALTER TABLE "RefundItem" ENABLE TRIGGER "RefundItem_identity_immutable_trg"`);
      await tx.$executeRawUnsafe(`ALTER TABLE "RefundItem" ENABLE TRIGGER "RefundTransaction_recovery_reconcile_trg"`);
      await tx.$executeRawUnsafe(`ALTER TABLE "RefundTransaction" ENABLE TRIGGER "RefundTransaction_parent_recovery_reconcile_trg"`);
      await tx.$executeRawUnsafe(`ALTER TABLE "ReturnInspectionMovement" ENABLE TRIGGER "ReturnInspectionMovement_integrity_trg"`);
      await tx.$executeRawUnsafe(`ALTER TABLE "InventoryMovement" ENABLE TRIGGER "InventoryMovement_return_inspection_immutable_trg"`);
    });
  }
  if (manifest.users.length > 0) {
    await prisma.user.deleteMany({ where: { id: { in: manifest.users } } });
  }
  const supabaseAdmin = createClient(supabaseUrl, supabaseServiceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  for (const authId of manifest.authUsers) {
    await supabaseAdmin.auth.admin.deleteUser(authId).catch(() => {});
  }
  await prisma.$disconnect();
});

test("Phase 3.5 Batch 5 Live PostgreSQL — Lock Order, Idempotency Equivalence, QC Reversal Concurrency & Storage Cleanup", async (t) => {
  const wsA = await seedTenantForBatch5("wsA");
  const wsB = await seedTenantForBatch5("wsB");

  await t.test("A. Refund lock order: competing return-linked refunds & CIR mutations serialize without deadlock", async () => {
    const results = await Promise.allSettled([
      recordRefundTransaction(wsA.ctx, {
        orderId: wsA.order.id,
        returnRequestId: wsA.returnRequest.id,
        prepaidCaptureVerified: true,
        prepaidCaptureReference: "CAP_LOCK_1",
        items: [
          { orderItemId: wsA.oi1.id, returnItemId: wsA.ri1.id, quantity: 2, amount: "200.00" },
        ],
        idempotencyKey: `lock_ref_1_${runId}`,
      }),
      recordRefundTransaction(wsA.ctx, {
        orderId: wsA.order.id,
        returnRequestId: wsA.returnRequest.id,
        prepaidCaptureVerified: true,
        prepaidCaptureReference: "CAP_LOCK_2",
        items: [
          { orderItemId: wsA.oi1.id, returnItemId: wsA.ri1.id, quantity: 2, amount: "450.00" },
        ],
        idempotencyKey: `lock_ref_2_${runId}`,
      }),
      createReturnRequest(wsA.ctx, {
        orderId: wsA.order.id,
        items: [{ orderItemId: wsA.oi1.id, expectedQty: 2 }],
        idempotencyKey: `lock_cir_3_${runId}`,
      }),
    ]);

    // Neither refund nor CIR may fail with deadlock; at least one refund succeeds and the over-ceiling refund rejects with 409
    assert.strictEqual(results[2].status, "fulfilled");
    const refundSettled = results.slice(0, 2);
    assert.strictEqual(refundSettled.filter((r) => r.status === "fulfilled").length, 1);
    const rejected = refundSettled.find((r) => r.status === "rejected");
    assert.ok(rejected);
    assert.ok(rejected.reason instanceof DomainConflictError);
  });

  await t.test("B. Refund idempotency payload equivalence: canonical ordering, normalization, mismatch 409 & concurrency", async () => {
    const idemKey = `idem_equiv_${runId}`;
    const baseInput = {
      orderId: wsA.order.id,
      returnRequestId: wsA.returnRequest.id,
      prepaidCaptureVerified: true,
      prepaidCaptureReference: "CAP_IDEM_1",
      permittedHeaderAdjustmentAmount: "10.00",
      headerAdjustmentReason: "Shipping goodwill",
      items: [
        { orderItemId: wsA.oi1.id, returnItemId: wsA.ri1.id, quantity: 1, amount: "50.00" },
        { orderItemId: wsA.oi2.id, returnItemId: wsA.ri2.id, quantity: 1, amount: "40.00" },
      ],
      idempotencyKey: idemKey,
    };

    const first = await recordRefundTransaction(wsA.ctx, baseInput);
    assert.strictEqual(first.idempotent, false);

    // Equivalent payload with reordered items and "50.0" / "10.0" normalization -> idempotent replay!
    const replay = await recordRefundTransaction(wsA.ctx, {
      ...baseInput,
      permittedHeaderAdjustmentAmount: "10.0",
      items: [
        { orderItemId: wsA.oi2.id, returnItemId: wsA.ri2.id, quantity: 1, amount: "40.0" },
        { orderItemId: wsA.oi1.id, returnItemId: wsA.ri1.id, quantity: 1, amount: "50.0" },
      ],
    });
    assert.strictEqual(replay.idempotent, true);
    assert.strictEqual(replay.refundTransaction.id, first.refundTransaction.id);

    // Changed allocation amount -> 409 IdempotencyConflictError
    await assert.rejects(
      () =>
        recordRefundTransaction(wsA.ctx, {
          ...baseInput,
          items: [
            { orderItemId: wsA.oi1.id, returnItemId: wsA.ri1.id, quantity: 1, amount: "55.00" },
            { orderItemId: wsA.oi2.id, returnItemId: wsA.ri2.id, quantity: 1, amount: "40.00" },
          ],
        }),
      (err) => err instanceof IdempotencyConflictError
    );

    // Changed header adjustment -> 409 IdempotencyConflictError
    await assert.rejects(
      () =>
        recordRefundTransaction(wsA.ctx, {
          ...baseInput,
          permittedHeaderAdjustmentAmount: "15.00",
        }),
      (err) => err instanceof IdempotencyConflictError
    );

    // Changed quantity -> 409 IdempotencyConflictError
    await assert.rejects(
      () =>
        recordRefundTransaction(wsA.ctx, {
          ...baseInput,
          items: [
            { orderItemId: wsA.oi1.id, returnItemId: wsA.ri1.id, quantity: 2, amount: "50.00" },
            { orderItemId: wsA.oi2.id, returnItemId: wsA.ri2.id, quantity: 1, amount: "40.00" },
          ],
        }),
      (err) => err instanceof IdempotencyConflictError
    );

    // Changed prepaidCaptureVerified -> 409 IdempotencyConflictError
    await assert.rejects(
      () =>
        recordRefundTransaction(wsA.ctx, {
          ...baseInput,
          prepaidCaptureVerified: false,
          prepaidCaptureReference: null,
          marketplaceContractualEvidence: "CONTRACT_DIFF",
        }),
      (err) => err instanceof IdempotencyConflictError
    );

    // Concurrent identical submissions with fresh key -> exactly 1 transaction created
    const raceKey = `idem_race_${runId}`;
    const racePayload = {
      orderId: wsA.order.id,
      prepaidCaptureVerified: true,
      prepaidCaptureReference: "CAP_RACE",
      items: [{ orderItemId: wsA.oi2.id, quantity: 1, amount: "25.00" }],
      idempotencyKey: raceKey,
    };
    const [r1, r2] = await Promise.all([
      recordRefundTransaction(wsA.ctx, racePayload),
      recordRefundTransaction(wsA.ctx, racePayload),
    ]);
    assert.strictEqual(r1.refundTransaction.id, r2.refundTransaction.id);
    const countWithKey = await prisma.refundTransaction.count({
      where: { workspaceId: wsA.workspace.id, idempotencyKey: raceKey },
    });
    assert.strictEqual(countWithKey, 1);
  });

  await t.test("C1. QC reversal: replenishment trap & concurrent reversal serialization", async () => {
    // 1. Inspect 2 units of ri1 as RESTOCK
    const restockInsp = await recordReturnInspection(wsA.ctx, {
      returnItemId: wsA.ri1.id,
      disposition: "RESTOCK",
      inspectedQty: 2,
      idempotencyKey: `qc_restock_trap_${runId}`,
    });

    // Consume stock via negative adjustment + replenish via positive adjustment (replenishment trap!)
    // Starting onHand before restock was 4 (10 opening - 6 dispatched), +2 restock = 6.
    // Consume 5 -> 1 (< baseline 6), then replenish +5 -> 6.
    await recordManualStockAdjustment(wsA.ctx, {
      warehouseId: wsA.warehouse.id,
      productVariantId: wsA.v1.id,
      qtyDelta: -5,
      notes: "Consume stock below restock baseline",
      idempotencyKey: `adj_down_${runId}`,
    });
    await recordManualStockAdjustment(wsA.ctx, {
      warehouseId: wsA.warehouse.id,
      productVariantId: wsA.v1.id,
      qtyDelta: 5,
      notes: "Replenish nominal balance",
      idempotencyKey: `adj_up_${runId}`,
    });

    // Reversal MUST still be blocked because historical dip < baseline
    await assert.rejects(
      () =>
        reverseReturnInspection(wsA.ctx, {
          returnInspectionId: restockInsp.inspection.id,
          reason: "Attempt unsafe reversal after replenishment",
          idempotencyKey: `rev_trap_${runId}`,
        }),
      (err) => err instanceof InvalidInventoryInvariantError || err instanceof DomainConflictError
    );

    // 2. Safe inspection on ri2 (2 units RESTOCK) with two concurrent reversals -> exactly 1 succeeds!
    const safeInsp = await recordReturnInspection(wsA.ctx, {
      returnItemId: wsA.ri2.id,
      disposition: "RESTOCK",
      inspectedQty: 2,
      idempotencyKey: `qc_safe_race_${runId}`,
    });

    const [rev1, rev2] = await Promise.allSettled([
      reverseReturnInspection(wsA.ctx, {
        returnInspectionId: safeInsp.inspection.id,
        reason: "Concurrent reversal 1",
        idempotencyKey: `rev_race_1_${runId}`,
      }),
      reverseReturnInspection(wsA.ctx, {
        returnInspectionId: safeInsp.inspection.id,
        reason: "Concurrent reversal 2",
        idempotencyKey: `rev_race_2_${runId}`,
      }),
    ]);

    assert.strictEqual([rev1, rev2].filter((r) => r.status === "fulfilled").length, 1);
    assert.strictEqual([rev1, rev2].filter((r) => r.status === "rejected").length, 1);

    const reversalLinks = await prisma.returnInspectionMovement.findMany({
      where: {
        workspaceId: wsA.workspace.id,
        returnInspectionId: safeInsp.inspection.id,
        movementRole: "REVERSAL",
      },
    });
    assert.strictEqual(reversalLinks.length, 1);
  });

  await t.test("C2. QC evidence compensating storage cleanup, failure surfacing & workspace isolation", async () => {
    const qcInsp = await recordReturnInspection(wsA.ctx, {
      returnItemId: wsA.ri2.id,
      disposition: "DAMAGED",
      inspectedQty: 1,
      idempotencyKey: `qc_ev_insp_${runId}`,
    });

    const validPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
    const validJpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const deletedPaths = [];
    const retainedObjects = new Map();

    // 1. Successful upload & DB persistence retains object and allows workspace-scoped signed URL
    const okAdapter = {
      async uploadObject({ bucket, path: p, bytes }) {
        retainedObjects.set(`${bucket}/${p}`, bytes.byteLength);
      },
      async deleteObject({ bucket, path: p }) {
        deletedPaths.push(`${bucket}/${p}`);
        retainedObjects.delete(`${bucket}/${p}`);
      },
      async createSignedUrl({ bucket, path: p, expiresInSeconds }) {
        return `https://signed.local/${bucket}/${p}?ttl=${expiresInSeconds}`;
      },
    };

    const uploaded = await uploadQcEvidence(
      wsA.ctx,
      {
        returnInspectionId: qcInsp.inspection.id,
        mimeType: "image/png",
        fileSizeBytes: validPng.byteLength,
        caption: "Damaged seal",
        idempotencyKey: `ev_ok_${runId}`,
      },
      validPng,
      okAdapter
    );
    assert.strictEqual(deletedPaths.length, 0);
    assert.strictEqual(retainedObjects.size, 1);

    // Signed URL works for wsA and rejects wsB
    const signed = await getQcEvidenceSignedUrl(
      wsA.ctx,
      { qcEvidenceId: uploaded.evidence.id, expiresInSeconds: 120 },
      okAdapter
    );
    assert.match(signed.signedUrl, /ttl=120/);
    await assert.rejects(
      () => getQcEvidenceSignedUrl(wsB.ctx, { qcEvidenceId: uploaded.evidence.id }, okAdapter),
      (err) => err instanceof DomainNotFoundError
    );

    // 2. Spoofed MIME / magic bytes fail closed before upload
    await assert.rejects(
      () =>
        uploadQcEvidence(
          wsA.ctx,
          {
            returnInspectionId: qcInsp.inspection.id,
            mimeType: "image/jpeg",
            fileSizeBytes: validPng.byteLength,
            idempotencyKey: `ev_spoof_${runId}`,
          },
          validPng,
          okAdapter
        ),
      (err) => err instanceof DomainValidationError
    );

    // 3. DB failure after storage upload triggers compensating deleteObject!
    // Trigger unique constraint failure on (workspaceId, storageBucket, storagePath) by uploading identical bytes with a new idempotencyKey
    await assert.rejects(
      () =>
        uploadQcEvidence(
          wsA.ctx,
          {
            returnInspectionId: qcInsp.inspection.id,
            mimeType: "image/png",
            fileSizeBytes: validPng.byteLength,
            idempotencyKey: `ev_dup_db_fail_${runId}`,
          },
          validPng,
          okAdapter
        )
    );
    assert.strictEqual(deletedPaths.length, 1);

    // 4. Cleanup failure is surfaced safely and never falsely reports success
    const failingCleanupAdapter = {
      async uploadObject() {},
      async deleteObject() {
        throw new Error("Simulated storage delete timeout");
      },
      async createSignedUrl() {
        return "";
      },
    };
    await assert.rejects(
      () =>
        uploadQcEvidence(
          wsA.ctx,
          {
            returnInspectionId: qcInsp.inspection.id,
            mimeType: "image/png",
            fileSizeBytes: validPng.byteLength,
            idempotencyKey: `ev_cleanup_fail_${runId}`,
          },
          validPng,
          failingCleanupAdapter
        ),
      (err) => err instanceof Error && err.storageCleanupError === "Simulated storage delete timeout"
    );

    // Ensure validJpg is unused warning-free: test cross-workspace upload rejection
    await assert.rejects(
      () =>
        uploadQcEvidence(
          wsB.ctx,
          {
            returnInspectionId: qcInsp.inspection.id,
            mimeType: "image/jpeg",
            fileSizeBytes: validJpg.byteLength,
            idempotencyKey: `ev_cross_ws_${runId}`,
          },
          validJpg,
          okAdapter
        ),
      (err) => err instanceof DomainNotFoundError
    );
  });
});
