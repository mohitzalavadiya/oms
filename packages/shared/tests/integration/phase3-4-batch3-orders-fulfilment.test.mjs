import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as dbModule from "@oms/database";
import { mintTenantContextViaServerAuth } from "../unit/helpers/batch1-auth-fixture.mjs";
import { assertLiveSafetyPreflight, printLiveTestNotice } from "./safety-guard.mjs";

const {
  prisma,
  DomainConflictError,
  DomainNotFoundError,
  ensureWorkspaceWarehouse,
  createProduct,
  createProductVariant,
  updateVariantCost,
  importOpeningStock,
  ensureMeeshoManualImportProfile,
  commitMeeshoOrderImport,
  listOrders,
  getOrderById,
  mapOrderItemSku,
  reserveInventoryForOrderItemsBatch,
  createShipment,
  allocateShipmentItems,
  packShipmentItems,
  markShipmentReadyToDispatch,
  dispatchShipment,
  listWorkspacePicklistBatches,
  getWorkspacePicklistBatchById,
  recordCarrierHandover,
  recordDeliveryFailed,
  initiateRto,
  recordRtoReceived,
  getShipmentDeliveryCustodySummary,
  listDeliveryEventsForShipment,
} = dbModule;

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

test("Phase 3.4 Batch 3 Live PostgreSQL — Orders, Shipments, Picklists & RTO + Tenant Isolation", async (t) => {
  const runId = crypto.randomBytes(6).toString("hex");
  const wsAId = `ws_p34_b3_a_${runId}`;
  const wsBId = `ws_p34_b3_b_${runId}`;
  const usrAId = `usr_p34_b3_a_${runId}`;
  const usrBId = `usr_p34_b3_b_${runId}`;

  await prisma.user.createMany({
    data: [
      {
        id: usrAId,
        authUserId: `auth_${usrAId}`,
        email: `p34_b3_a_${runId}@example.test`,
        fullName: "Batch3 Owner A",
        role: "BUSINESS_OWNER",
        status: "ACTIVE",
      },
      {
        id: usrBId,
        authUserId: `auth_${usrBId}`,
        email: `p34_b3_b_${runId}@example.test`,
        fullName: "Batch3 Owner B",
        role: "BUSINESS_OWNER",
        status: "ACTIVE",
      },
    ],
  });

  await prisma.workspace.createMany({
    data: [
      { id: wsAId, ownerId: usrAId, name: `Batch3 Biz A ${runId}` },
      { id: wsBId, ownerId: usrBId, name: `Batch3 Biz B ${runId}` },
    ],
  });

  t.after(async () => {
    const workspaceIds = [wsAId, wsBId];
    await prisma.auditLog.deleteMany({ where: { workspaceId: { in: workspaceIds } } });
    await prisma.shipmentDispatchItem.deleteMany({ where: { workspaceId: { in: workspaceIds } } });
    await prisma.shipmentItem.deleteMany({ where: { workspaceId: { in: workspaceIds } } });
    await prisma.shipment.deleteMany({ where: { workspaceId: { in: workspaceIds } } });
    await prisma.inventoryReservation.deleteMany({ where: { workspaceId: { in: workspaceIds } } });
    await prisma.inventoryShortage.deleteMany({ where: { workspaceId: { in: workspaceIds } } });
    await prisma.inventoryMovement.deleteMany({ where: { workspaceId: { in: workspaceIds } } });
    await prisma.inventoryBalance.deleteMany({ where: { workspaceId: { in: workspaceIds } } });
    await prisma.orderItem.deleteMany({ where: { workspaceId: { in: workspaceIds } } });
    await prisma.order.deleteMany({ where: { workspaceId: { in: workspaceIds } } });
    await prisma.productCostHistory.deleteMany({ where: { workspaceId: { in: workspaceIds } } });
    await prisma.productVariant.deleteMany({ where: { workspaceId: { in: workspaceIds } } });
    await prisma.product.deleteMany({ where: { workspaceId: { in: workspaceIds } } });
    await prisma.warehouse.deleteMany({ where: { workspaceId: { in: workspaceIds } } });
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

  // 1. Setup catalog, opening stock, and Meesho manual order
  const { warehouse: whA } = await ensureWorkspaceWarehouse(ctxA, {});
  const productA = await createProduct(ctxA, {
    title: "Batch3 Kurta",
    status: "ACTIVE",
  });
  const variantA = await createProductVariant(ctxA, {
    productId: productA.id,
    internalSku: `B3-KURTA-${runId}`,
    isActive: true,
  });
  await updateVariantCost(ctxA, {
    variantId: variantA.id,
    costPrice: "120.00",
    effectiveFrom: "2026-12-01T00:00:00.000Z",
    reason: "Initial test cost",
  });
  await importOpeningStock(ctxA, {
    warehouseId: whA.id,
    productVariantId: variantA.id,
    onHandQty: 10,
    idempotencyKey: `b3-open-${runId}`,
  });

  const { profile } = await ensureMeeshoManualImportProfile(ctxA, {});
  const commitRes = await commitMeeshoOrderImport(ctxA, {
    marketplaceAccountId: profile.accountId,
    expectedProfileVersion: profile.profileVersion,
    fileSha256: "a".repeat(64),
    totalRows: 1,
    preValidationErrorCount: 0,
    orders: [
      {
        externalOrderId: `B3-ORD-${runId}`,
        paymentMethod: "PREPAID",
        codCollectionStatus: "NOT_APPLICABLE",
        currency: "INR",
        subtotalAmount: "500.00",
        discountAmount: "0.00",
        taxAmount: "0.00",
        shippingAmount: "0.00",
        totalAmount: "500.00",
        codCollectedAmount: "0.00",
        customerName: "Kiran",
        shippingAddressJson: null,
        orderedAt: "2026-12-04T08:00:00.000Z",
        mappedMarketplaceStatus: "PENDING",
        sourceRowNumbers: [2],
        deduplicatedRowCount: 0,
        items: [
          {
            externalLineKey: "L1",
            externalSku: `EXT-KURTA-${runId}`,
            title: "Kurta",
            quantity: 2,
            unitPrice: "250.00",
            discountAmount: "0.00",
            taxAmount: "0.00",
            lineTotal: "500.00",
            currency: "INR",
            mappedMarketplaceStatus: "PENDING",
          },
        ],
      },
    ],
  });
  assert.equal(commitRes.createdCount, 1);

  const ordersA = await listOrders(ctxA);
  assert.equal(ordersA.length, 1);
  const orderA = await getOrderById(ctxA, ordersA[0].id);
  const orderItemA = orderA.items[0];

  // 2. Map SKU + Reserve Inventory
  await mapOrderItemSku(ctxA, {
    orderItemId: orderItemA.id,
    productVariantId: variantA.id,
  });
  await reserveInventoryForOrderItemsBatch(ctxA, {
    warehouseId: whA.id,
    items: [
      {
        orderItemId: orderItemA.id,
        requestedQty: 2,
        idempotencyKey: `b3-res-${runId}`,
      },
    ],
  });

  // 3. Create shipment, allocate, pack & verify Picklist batch
  const { shipment: shipmentA } = await createShipment(ctxA, {
    orderId: orderA.id,
    warehouseId: whA.id,
    carrierName: "Delhivery",
    awbNumber: `AWB-${runId}`,
  });
  const allocRes = await allocateShipmentItems(ctxA, {
    shipmentId: shipmentA.id,
    idempotencyKey: `b3-alloc-${runId}`,
    items: [{ orderItemId: orderItemA.id, allocatedQty: 2 }],
  });
  const shipmentItemA = allocRes.shipment.items[0];

  await packShipmentItems(ctxA, {
    shipmentId: shipmentA.id,
    idempotencyKey: `b3-pack-${runId}`,
    items: [{ shipmentItemId: shipmentItemA.id, packedQty: 2 }],
  });

  const pickBatches = await listWorkspacePicklistBatches(ctxA);
  assert.equal(pickBatches.length, 1);
  assert.equal(pickBatches[0].pickBatchId, `${whA.id}__PACKED`);
  assert.equal(pickBatches[0].totalAllocatedQty, 2);
  assert.equal(pickBatches[0].totalPackedQty, 2);
  const fetchedBatch = await getWorkspacePicklistBatchById(
    ctxA,
    pickBatches[0].pickBatchId
  );
  assert.equal(fetchedBatch.shipmentCount, 1);

  // 4. Explicit F.8 Readiness + Dispatch (even with AWB set, dispatch fails before markReady)
  await assert.rejects(
    () =>
      dispatchShipment(ctxA, {
        shipmentId: shipmentA.id,
        dispatchEventId: `disp_unready_${runId}`,
        items: [{ shipmentItemId: shipmentItemA.id, dispatchQty: 2 }],
      }),
    (err) => err instanceof DomainConflictError
  );

  await markShipmentReadyToDispatch(ctxA, {
    shipmentId: shipmentA.id,
    idempotencyKey: `b3-ready-${runId}`,
  });
  await dispatchShipment(ctxA, {
    shipmentId: shipmentA.id,
    dispatchEventId: `disp_${runId}`,
    items: [{ shipmentItemId: shipmentItemA.id, dispatchQty: 2 }],
  });

  // Dispatched shipment leaves active Picklist batches
  assert.deepStrictEqual(await listWorkspacePicklistBatches(ctxA), []);

  // 5. Delivery -> Failed -> Initiate RTO -> RTO Received
  await recordCarrierHandover(ctxA, {
    shipmentId: shipmentA.id,
    shipmentItemId: shipmentItemA.id,
    eventId: `ho_${runId}`,
    qty: 2,
  });
  await recordDeliveryFailed(ctxA, {
    shipmentId: shipmentA.id,
    shipmentItemId: shipmentItemA.id,
    eventId: `fail_${runId}`,
    qty: 2,
  });
  await initiateRto(ctxA, {
    shipmentId: shipmentA.id,
    shipmentItemId: shipmentItemA.id,
    eventId: `rto_init_${runId}`,
    qty: 2,
    sourceState: "FAILED",
  });
  await recordRtoReceived(ctxA, {
    shipmentId: shipmentA.id,
    shipmentItemId: shipmentItemA.id,
    eventId: `rto_recv_${runId}`,
    qty: 2,
  });

  // Invalid repeated RTO receipt with new eventId fails closed
  await assert.rejects(
    () =>
      recordRtoReceived(ctxA, {
        shipmentId: shipmentA.id,
        shipmentItemId: shipmentItemA.id,
        eventId: `rto_recv_extra_${runId}`,
        qty: 1,
      }),
    (err) => err instanceof DomainConflictError
  );

  const custody = await getShipmentDeliveryCustodySummary(ctxA, shipmentA.id);
  assert.equal(custody.totals.rtoReceivedQty, 2);
  const events = await listDeliveryEventsForShipment(ctxA, shipmentA.id);
  assert.equal(events.length, 4);

  // 6. Cross-tenant isolation
  await assert.rejects(
    () => getOrderById(ctxB, orderA.id),
    (err) => err instanceof DomainNotFoundError
  );
  assert.deepStrictEqual(await listOrders(ctxB), []);
  assert.deepStrictEqual(await listWorkspacePicklistBatches(ctxB), []);
  await assert.rejects(
    () => getWorkspacePicklistBatchById(ctxB, `${whA.id}__PACKED`),
    (err) => err instanceof DomainNotFoundError
  );
});
