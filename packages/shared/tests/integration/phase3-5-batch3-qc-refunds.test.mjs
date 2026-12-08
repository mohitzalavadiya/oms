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
  InvalidInventoryInvariantError,
  importOpeningStock,
  createProduct,
  createProductVariant,
  updateVariantCost,
  upsertMarketplaceListing,
  ingestMarketplaceOrder,
  mapOrderItemSku,
  updateOrderCodStatus,
  reserveInventoryForOrderItem,
  createShipment,
  allocateShipmentItems,
  packShipmentItems,
  markShipmentReadyToDispatch,
  dispatchShipment,
  reverseShipmentDispatch,
  recordCarrierHandover,
  recordDeliveryConfirmed,
  createReturnRequest,
  upsertReturnShipment,
  recordReturnReceipt,
  recordReturnInspection,
  reverseReturnInspection,
  recordRejectedClaimCustodyOutcome,
  uploadQcEvidence,
  getQcEvidenceSignedUrl,
  recordRefundTransaction,
  updateRefundStatus,
  updateRefundDisputeStatus,
  recordRefundRecovery,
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
const runId = `p35b3_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;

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

async function seedTenantForQcAndRefunds(suffix, paymentMethod = "PREPAID") {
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
      fullName: `P35B3 User ${suffix}`,
      email,
      role: "BUSINESS_OWNER",
      status: "ACTIVE",
    },
  });
  manifest.users.push(user.id);

  const workspace = await prisma.workspace.create({
    data: { name: `P35B3 WS ${suffix}`, ownerId: user.id },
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

  await upsertMarketplaceListing(ctx, {
    marketplaceAccountId: account.id,
    externalSku: v1.internalSku,
    productVariantId: v1.id,
  });
  await upsertMarketplaceListing(ctx, {
    marketplaceAccountId: account.id,
    externalSku: v2.internalSku,
    productVariantId: v2.id,
  });

  await importOpeningStock(ctx, {
    warehouseId: warehouse.id,
    productVariantId: v1.id,
    onHandQty: 20,
    idempotencyKey: `open1_${runId}_${suffix}`,
  });
  await importOpeningStock(ctx, {
    warehouseId: warehouse.id,
    productVariantId: v2.id,
    onHandQty: 20,
    idempotencyKey: `open2_${runId}_${suffix}`,
  });

  const ordRes = await ingestMarketplaceOrder(ctx, {
    marketplaceAccountId: account.id,
    externalOrderId: `ORD_${runId}_${suffix}`,
    paymentMethod,
    subtotalAmount: "1000.00",
    totalAmount: "1000.00",
    orderedAt: new Date().toISOString(),
    items: [
      {
        externalLineKey: "L1",
        externalSku: v1.internalSku,
        quantity: 6,
        unitPrice: "100.00",
        lineTotal: "600.00",
      },
      {
        externalLineKey: "L2",
        externalSku: v2.internalSku,
        quantity: 4,
        unitPrice: "100.00",
        lineTotal: "400.00",
      },
    ],
  });

  const oi1 = ordRes.order.items.find((i) => i.externalLineKey === "L1");
  const oi2 = ordRes.order.items.find((i) => i.externalLineKey === "L2");
  await mapOrderItemSku(ctx, { orderItemId: oi1.id, productVariantId: v1.id });
  await mapOrderItemSku(ctx, { orderItemId: oi2.id, productVariantId: v2.id });

  await reserveInventoryForOrderItem(ctx, {
    orderItemId: oi1.id,
    requestedQty: 6,
    idempotencyKey: `res1_${runId}_${suffix}`,
  });
  await reserveInventoryForOrderItem(ctx, {
    orderItemId: oi2.id,
    requestedQty: 4,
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
      { orderItemId: oi2.id, allocatedQty: 4 },
    ],
    idempotencyKey: `alloc_${runId}_${suffix}`,
  });
  const si1Alloc = alloc.shipment.items.find((i) => i.orderItemId === oi1.id);
  const si2Alloc = alloc.shipment.items.find((i) => i.orderItemId === oi2.id);

  const packed = await packShipmentItems(ctx, {
    shipmentId: shipRes.shipment.id,
    items: [
      { shipmentItemId: si1Alloc.id, packedQty: 6 },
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
  const disp = await dispatchShipment(ctx, {
    shipmentId: shipRes.shipment.id,
    dispatchEventId: `disp_ev_${runId}_${suffix}`,
    items: [
      { shipmentItemId: si1.id, dispatchQty: 6 },
      { shipmentItemId: si2.id, dispatchQty: 4 },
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
    qty: 4,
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
    qty: 4,
    sourceState: "IN_TRANSIT",
    eventId: `del2_${runId}_${suffix}`,
    idempotencyKey: `del2_${runId}_${suffix}`,
  });

  // Create CIR for 6 of oi1 + 2 of oi2, allocate DIRECT_HANDOFF, and record physical receipt
  const cir = await createReturnRequest(ctx, {
    orderId: ordRes.order.id,
    autoApprove: true,
    items: [
      { orderItemId: oi1.id, expectedQty: 6 },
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
      { returnItemId: ri1.id, expectedQty: 6, shippedQty: 6 },
      { returnItemId: ri2.id, expectedQty: 2, shippedQty: 2 },
    ],
    idempotencyKey: `parcel_${runId}_${suffix}`,
  });
  const rsi1 = parcel.returnShipment.items.find((i) => i.returnItemId === ri1.id);
  const rsi2 = parcel.returnShipment.items.find((i) => i.returnItemId === ri2.id);

  await recordReturnReceipt(ctx, {
    returnRequestId: cir.returnRequest.id,
    lines: [
      { returnShipmentItemId: rsi1.id, receivedQtyDelta: 6 },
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
    shipment: shipRes.shipment,
    disp1,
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
    await supabaseAdmin.auth.admin.deleteUser(authId);
  }
});

test("Phase 3.5 Batch 3 Live PostgreSQL — QC Dispositions, Reversal, Evidence & Refunds", async (t) => {
  const wsA = await seedTenantForQcAndRefunds("wsA", "PREPAID");
  const wsB = await seedTenantForQcAndRefunds("wsB", "COD");

  await t.test("1. All 6 QC dispositions, partial batches, concurrent over-inspection guard & dispatch attribution", async () => {
    // 6 units received on ri1: inspect 1 each across RESTOCK, DAMAGED, REPAIR, QUARANTINE, SCRAP, CLAIM_REJECTED
    const r1 = await recordReturnInspection(wsA.ctx, {
      returnItemId: wsA.ri1.id,
      disposition: "RESTOCK",
      inspectedQty: 1,
      idempotencyKey: `qc_restock_${runId}`,
    });
    assert.strictEqual(r1.inspection.costAttributionSource, "DISPATCH_ALLOCATION");
    assert.strictEqual(r1.returnRequest.status, "QC_IN_PROGRESS");

    const r2 = await recordReturnInspection(wsA.ctx, {
      returnItemId: wsA.ri1.id,
      disposition: "DAMAGED",
      inspectedQty: 1,
      idempotencyKey: `qc_damaged_${runId}`,
    });
    const r3 = await recordReturnInspection(wsA.ctx, {
      returnItemId: wsA.ri1.id,
      disposition: "REPAIR",
      inspectedQty: 1,
      idempotencyKey: `qc_repair_${runId}`,
    });
    const r4 = await recordReturnInspection(wsA.ctx, {
      returnItemId: wsA.ri1.id,
      disposition: "QUARANTINE",
      inspectedQty: 1,
      idempotencyKey: `qc_quar_${runId}`,
    });
    const r5 = await recordReturnInspection(wsA.ctx, {
      returnItemId: wsA.ri1.id,
      disposition: "SCRAP",
      inspectedQty: 1,
      idempotencyKey: `qc_scrap_${runId}`,
    });
    assert.strictEqual(r5.inspection.movements.length, 4);

    const r6 = await recordReturnInspection(wsA.ctx, {
      returnItemId: wsA.ri1.id,
      disposition: "CLAIM_REJECTED",
      inspectedQty: 1,
      idempotencyKey: `qc_rej_${runId}`,
    });
    assert.strictEqual(r6.inspection.rejectedCustodyStatus, "HELD_REJECTED_CUSTODY");
    assert.strictEqual(r6.inspection.movements.length, 0);

    // Concurrent over-inspection guard on ri2 (receivedQty=2): two parallel qty=2 requests -> 1 wins, 1 rejects 409
    const [c1, c2] = await Promise.allSettled([
      recordReturnInspection(wsA.ctx, {
        returnItemId: wsA.ri2.id,
        disposition: "RESTOCK",
        inspectedQty: 2,
        idempotencyKey: `qc_race_1_${runId}`,
      }),
      recordReturnInspection(wsA.ctx, {
        returnItemId: wsA.ri2.id,
        disposition: "RESTOCK",
        inspectedQty: 2,
        idempotencyKey: `qc_race_2_${runId}`,
      }),
    ]);
    assert.strictEqual([c1, c2].filter((r) => r.status === "fulfilled").length, 1);
    assert.strictEqual([c1, c2].filter((r) => r.status === "rejected").length, 1);

    // Verify InventoryBalance for v1: opening(20) - dispatch(6) + restock(1) + damaged/repair/quarantine(3) + scrap(0) = 18 onHand, 3 damaged
    const bal1 = await prisma.inventoryBalance.findUniqueOrThrow({
      where: {
        warehouseId_productVariantId: {
          warehouseId: wsA.warehouse.id,
          productVariantId: wsA.v1.id,
        },
      },
    });
    assert.strictEqual(bal1.onHandQty, 18);
    assert.strictEqual(bal1.damagedQty, 3);

    // SCRAP reversal must reject 409 INSPECTION_REVERSAL_SCRAP_IRREVERSIBLE
    await assert.rejects(
      () =>
        reverseReturnInspection(wsA.ctx, {
          returnInspectionId: r5.inspection.id,
          idempotencyKey: `rev_scrap_${runId}`,
        }),
      (err) =>
        err instanceof InvalidInventoryInvariantError &&
        err.reason === "INSPECTION_REVERSAL_SCRAP_IRREVERSIBLE"
    );

    // Safe reversal of r1 (RESTOCK 1) and concurrent reversal race -> 1 succeeds, 1 rejects 409
    const [rev1, rev2] = await Promise.allSettled([
      reverseReturnInspection(wsA.ctx, {
        returnInspectionId: r1.inspection.id,
        idempotencyKey: `rev_r1_a_${runId}`,
      }),
      reverseReturnInspection(wsA.ctx, {
        returnInspectionId: r1.inspection.id,
        idempotencyKey: `rev_r1_b_${runId}`,
      }),
    ]);
    assert.strictEqual([rev1, rev2].filter((r) => r.status === "fulfilled").length, 1);
    assert.strictEqual([rev1, rev2].filter((r) => r.status === "rejected").length, 1);

    // Safe reversal of r2 (DAMAGED 1)
    const revDamaged = await reverseReturnInspection(wsA.ctx, {
      returnInspectionId: r2.inspection.id,
      idempotencyKey: `rev_r2_${runId}`,
    });
    assert.strictEqual(revDamaged.inspection.status, "REVERSED");

    // CLAIM_REJECTED custody outcome update
    const cust = await recordRejectedClaimCustodyOutcome(wsA.ctx, {
      returnInspectionId: r6.inspection.id,
      rejectedCustodyStatus: "RETURNED_TO_BUYER",
      idempotencyKey: `cust_r6_${runId}`,
    });
    assert.strictEqual(cust.inspection.rejectedCustodyStatus, "RETURNED_TO_BUYER");

    // §5.4 reverseShipmentDispatch blocked when dispatch units are attributed to ACTIVE inspection
    await assert.rejects(
      () =>
        reverseShipmentDispatch(wsA.ctx, {
          shipmentId: wsA.shipment.id,
          reversalEventId: `rev_disp_${runId}`,
          reason: "Test guard",
          items: [{ parentDispatchItemId: wsA.disp1.id, reverseQty: 1 }],
        }),
      (err) => err instanceof DomainConflictError
    );
  });

  await t.test("2. QC Evidence private upload, signed URL & cross-workspace access rejection", async () => {
    const anyInsp = await prisma.returnInspection.findFirstOrThrow({
      where: { workspaceId: wsA.workspace.id },
    });
    const uploadedPaths = new Set();
    const mockStorage = {
      async uploadObject({ bucket, path }) {
        assert.strictEqual(bucket, "oms-qc-evidence");
        uploadedPaths.add(path);
      },
      async createSignedUrl({ bucket, path, expiresInSeconds }) {
        assert.strictEqual(bucket, "oms-qc-evidence");
        assert.ok(uploadedPaths.has(path));
        return `https://signed.example/${bucket}/${path}?ttl=${expiresInSeconds}`;
      },
      async deleteObject({ path }) {
        uploadedPaths.delete(path);
      },
    };

    const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const evRes = await uploadQcEvidence(
      wsA.ctx,
      {
        returnInspectionId: anyInsp.id,
        mimeType: "image/jpeg",
        fileSizeBytes: jpegBytes.byteLength,
        caption: "Damaged seal",
        idempotencyKey: `ev_up_${runId}`,
      },
      jpegBytes,
      mockStorage
    );
    assert.strictEqual(evRes.evidence.storageBucket, "oms-qc-evidence");

    const signed = await getQcEvidenceSignedUrl(
      wsA.ctx,
      { qcEvidenceId: evRes.evidence.id, expiresInSeconds: 180 },
      mockStorage
    );
    assert.ok(signed.signedUrl.includes("ttl=180"));

    // Cross-workspace signed URL request rejected 404
    await assert.rejects(
      () => getQcEvidenceSignedUrl(wsB.ctx, { qcEvidenceId: evRes.evidence.id }, mockStorage),
      (err) => err instanceof DomainNotFoundError
    );
  });

  await t.test("3. Refunds: COD UNVERIFIED/MIN ceiling, Prepaid fail-closed, FAILED->PENDING revalidation, Recovery & Concurrency", async () => {
    // 1. COD UNVERIFIED fails closed (wsB is COD with UNVERIFIED status)
    await assert.rejects(
      () =>
        recordRefundTransaction(wsB.ctx, {
          orderId: wsB.order.id,
          items: [{ orderItemId: wsB.oi1.id, quantity: 1, amount: "100.00" }],
          idempotencyKey: `cod_unv_${runId}`,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "COD_COLLECTION_UNVERIFIED"
    );

    // Update wsB COD collected to 250.00 -> ceiling is MIN(1000, 250) = 250.00
    await updateOrderCodStatus(wsB.ctx, {
      orderId: wsB.order.id,
      codCollectionStatus: "PARTIALLY_COLLECTED",
      codCollectedAmount: "250.00",
      idempotencyKey: `cod_col_${runId}`,
    });

    // Exceeding 250.00 COD ceiling rejected
    await assert.rejects(
      () =>
        recordRefundTransaction(wsB.ctx, {
          orderId: wsB.order.id,
          items: [{ orderItemId: wsB.oi1.id, quantity: 3, amount: "260.00" }],
          idempotencyKey: `cod_over_${runId}`,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "REFUND_CAPACITY_EXCEEDED"
    );

    // 2. Prepaid fail-closed without verified capture/contractual evidence (wsA is PREPAID)
    await assert.rejects(
      () =>
        recordRefundTransaction(wsA.ctx, {
          orderId: wsA.order.id,
          items: [{ orderItemId: wsA.oi1.id, quantity: 1, amount: "100.00" }],
          idempotencyKey: `prep_unv_${runId}`,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "PREPAID_CAPTURE_UNVERIFIED"
    );

    // 3. Create RefundTransaction #1 (200.00 on oi1, ceiling 600.00), fail it, create #2 (500.00 on oi1) -> retry #1 MUST fail 409!
    const rt1 = await recordRefundTransaction(wsA.ctx, {
      orderId: wsA.order.id,
      marketplaceContractualEvidence: "AMZ_REFUND_CONTRACT_1",
      items: [{ orderItemId: wsA.oi1.id, returnItemId: wsA.ri1.id, quantity: 2, amount: "200.00" }],
      idempotencyKey: `rt1_${runId}`,
    });
    await updateRefundStatus(wsA.ctx, {
      refundTransactionId: rt1.refundTransaction.id,
      nextStatus: "APPROVED",
      idempotencyKey: `rt1_app_${runId}`,
    });
    await updateRefundStatus(wsA.ctx, {
      refundTransactionId: rt1.refundTransaction.id,
      nextStatus: "INITIATED",
      idempotencyKey: `rt1_init_${runId}`,
    });
    await updateRefundStatus(wsA.ctx, {
      refundTransactionId: rt1.refundTransaction.id,
      nextStatus: "FAILED",
      failureReason: "Gateway timeout",
      idempotencyKey: `rt1_fail_${runId}`,
    });

    // FAILED released oi1 capacity (600.00 available again). Create rt2 for 500.00 on oi1!
    const rt2 = await recordRefundTransaction(wsA.ctx, {
      orderId: wsA.order.id,
      marketplaceContractualEvidence: "AMZ_REFUND_CONTRACT_1",
      items: [{ orderItemId: wsA.oi1.id, quantity: 2, amount: "500.00" }],
      idempotencyKey: `rt2_${runId}`,
    });

    // Retry rt1 (200.00 on oi1): 500 + 200 = 700 > 600 oi1 ceiling (even though order aggregate 500+200=700 <= 1000!) -> MUST reject 409!
    await assert.rejects(
      () =>
        updateRefundStatus(wsA.ctx, {
          refundTransactionId: rt1.refundTransaction.id,
          nextStatus: "PENDING",
          idempotencyKey: `rt1_retry_${runId}`,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "REFUND_CAPACITY_EXCEEDED"
    );

    // 4. Complete rt2 (500.00), dispute 300.00, recover 200.00 (partial) then 300.00 (full -> REVERSED!)
    await updateRefundStatus(wsA.ctx, {
      refundTransactionId: rt2.refundTransaction.id,
      nextStatus: "APPROVED",
      idempotencyKey: `rt2_app_${runId}`,
    });
    await updateRefundStatus(wsA.ctx, {
      refundTransactionId: rt2.refundTransaction.id,
      nextStatus: "INITIATED",
      idempotencyKey: `rt2_init_${runId}`,
    });
    await updateRefundStatus(wsA.ctx, {
      refundTransactionId: rt2.refundTransaction.id,
      nextStatus: "COMPLETED",
      idempotencyKey: `rt2_comp_${runId}`,
    });

    const disputed = await updateRefundDisputeStatus(wsA.ctx, {
      refundTransactionId: rt2.refundTransaction.id,
      disputeStatus: "DISPUTED",
      disputedAmount: "300.00",
      reason: "Claimed transit damage",
      idempotencyKey: `rt2_disp_${runId}`,
    });
    assert.strictEqual(disputed.refundTransaction.disputeStatus, "DISPUTED");

    const rt2Item = rt2.refundTransaction.items[0];
    const recPart = await recordRefundRecovery(wsA.ctx, {
      refundTransactionId: rt2.refundTransaction.id,
      recoveryReference: `REC_PART_${runId}`,
      recoveryAmount: "200.00",
      itemAllocations: [{ refundItemId: rt2Item.id, amount: "200.00" }],
      idempotencyKey: `rt2_rec1_${runId}`,
    });
    assert.strictEqual(recPart.refundTransaction.disputeStatus, "PARTIALLY_RECOVERED");
    assert.strictEqual(recPart.refundTransaction.status, "COMPLETED");

    // Partial recovery of 200.00 restored 200.00 of oi1 capacity (500 - 200 = 300 committed, 300 remaining -> rt1 200.00 retry NOW succeeds!)
    const retryOk = await updateRefundStatus(wsA.ctx, {
      refundTransactionId: rt1.refundTransaction.id,
      nextStatus: "PENDING",
      idempotencyKey: `rt1_retry_ok_${runId}`,
    });
    assert.strictEqual(retryOk.refundTransaction.status, "PENDING");
    assert.strictEqual(retryOk.refundTransaction.retryCount, 1);

    // Full recovery of remaining 300.00 on rt2 -> FULLY_RECOVERED + REVERSED!
    const recFull = await recordRefundRecovery(wsA.ctx, {
      refundTransactionId: rt2.refundTransaction.id,
      recoveryReference: `REC_FULL_${runId}`,
      recoveryAmount: "300.00",
      itemAllocations: [{ refundItemId: rt2Item.id, amount: "300.00" }],
      idempotencyKey: `rt2_rec2_${runId}`,
    });
    assert.strictEqual(recFull.refundTransaction.disputeStatus, "FULLY_RECOVERED");
    assert.strictEqual(recFull.refundTransaction.status, "REVERSED");
    assert.strictEqual(recFull.refundTransaction.disputedAmount.toString(), "0");

    // 5. Concurrent refund requests against oi2 (ceiling 400.00): two parallel 300.00 requests -> 1 wins, 1 rejects 409!
    const [p1, p2] = await Promise.allSettled([
      recordRefundTransaction(wsA.ctx, {
        orderId: wsA.order.id,
        marketplaceContractualEvidence: "AMZ_REFUND_CONTRACT_1",
        items: [{ orderItemId: wsA.oi2.id, quantity: 1, amount: "300.00" }],
        idempotencyKey: `ref_race_1_${runId}`,
      }),
      recordRefundTransaction(wsA.ctx, {
        orderId: wsA.order.id,
        marketplaceContractualEvidence: "AMZ_REFUND_CONTRACT_1",
        items: [{ orderItemId: wsA.oi2.id, quantity: 1, amount: "300.00" }],
        idempotencyKey: `ref_race_2_${runId}`,
      }),
    ]);
    assert.strictEqual([p1, p2].filter((r) => r.status === "fulfilled").length, 1);
    assert.strictEqual([p1, p2].filter((r) => r.status === "rejected").length, 1);
  });
});
