import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import * as dbModule from "@oms/database";
import { mintTenantContextViaServerAuth } from "./helpers/batch1-auth-fixture.mjs";

const { buildPicklistBatchesFromShipments, DomainNotFoundError } = dbModule;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../../..");
const WEB_SRC = path.join(REPO_ROOT, "apps/web/src");

async function transpileWebFile(relPath, tempDir) {
  const source = fs.readFileSync(path.join(WEB_SRC, relPath), "utf8");
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
    },
  });
  const outPath = path.join(tempDir, path.basename(relPath, ".ts") + ".mjs");
  fs.writeFileSync(outPath, transpiled.outputText, "utf8");
  return import(pathToFileURL(outPath).href);
}

test("Phase 3.4 Batch 3 — Orders, Shipments, Picklists & RTO Unit Suite", async (t) => {
  const tempDir = fs.mkdtempSync(path.join(__dirname, ".tmp-p34-b3-"));
  const ordDir = path.join(tempDir, "ord");
  const fulDir = path.join(tempDir, "ful");
  fs.mkdirSync(ordDir);
  fs.mkdirSync(fulDir);

  t.after(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const orderSer = await transpileWebFile("lib/orders/serializers.ts", ordDir);
  const orderHandlers = await transpileWebFile("lib/orders/handlers.ts", ordDir);
  const fulSer = await transpileWebFile("lib/fulfilment/serializers.ts", fulDir);
  const fulHandlers = await transpileWebFile("lib/fulfilment/handlers.ts", fulDir);

  const { tenantContext } = await mintTenantContextViaServerAuth(t, {
    userId: "usr_b3_unit",
    workspaceId: "ws_b3_unit",
  });

  await t.test("1. buildPicklistBatchesFromShipments filters eligible stages and groups by warehouse & status", () => {
    const now = new Date("2026-12-04T10:00:00.000Z");
    const batches = buildPicklistBatchesFromShipments("ws_b3_unit", [
      {
        id: "shp_1",
        orderId: "ord_1",
        warehouseId: "wh_1",
        internalStatus: "PENDING",
        readinessVersion: 0,
        readyVersion: null,
        readyAt: null,
        createdAt: now,
        warehouse: { id: "wh_1", code: "SURAT-1", name: "Surat Main" },
        order: { id: "ord_1", externalOrderId: "EXT-1", channel: "MEESHO" },
        items: [
          {
            allocatedQty: 3,
            packedQty: 1,
            orderItem: {
              externalSku: "EXT-SKU-1",
              title: "Kurta",
              productVariant: { internalSku: "INT-SKU-1", title: "Blue M" },
            },
          },
        ],
      },
      {
        id: "shp_2",
        orderId: "ord_2",
        warehouseId: "wh_1",
        internalStatus: "PENDING",
        readinessVersion: 0,
        readyVersion: null,
        readyAt: null,
        createdAt: now,
        warehouse: { id: "wh_1", code: "SURAT-1", name: "Surat Main" },
        order: { id: "ord_2", externalOrderId: "EXT-2", channel: "MEESHO" },
        items: [
          {
            allocatedQty: 2,
            packedQty: 0,
            orderItem: {
              externalSku: "EXT-SKU-1",
              title: "Kurta",
              productVariant: { internalSku: "INT-SKU-1", title: "Blue M" },
            },
          },
        ],
      },
      {
        id: "shp_dispatched",
        orderId: "ord_3",
        warehouseId: "wh_1",
        internalStatus: "DISPATCHED",
        readinessVersion: 1,
        readyVersion: 1,
        readyAt: now,
        createdAt: now,
        warehouse: { id: "wh_1", code: "SURAT-1", name: "Surat Main" },
        order: { id: "ord_3", externalOrderId: "EXT-3", channel: "MEESHO" },
        items: [],
      },
    ]);

    assert.equal(batches.length, 1);
    assert.equal(batches[0].pickBatchId, "wh_1__PENDING");
    assert.equal(batches[0].shipmentCount, 2);
    assert.equal(batches[0].totalAllocatedQty, 5);
    assert.equal(batches[0].totalPackedQty, 1);
    assert.equal(batches[0].totalRemainingToPackQty, 4);
    assert.equal(batches[0].skuLines.length, 1);
    assert.equal(batches[0].skuLines[0].shipmentCount, 2);
  });

  await t.test("2. Order and Fulfilment handlers enforce auth, strict validation, and error mapping", async () => {
    let serviceCalls = 0;
    const ordDeps = {
      requireWorkspace: async () => ({ tenantContext }),
      mapOrderItemSku: async () => {
        serviceCalls++;
        return {
          idempotent: false,
          orderItem: { id: "oi_1", orderId: "ord_1", productVariantId: "var_1" },
        };
      },
      reserveInventoryForOrderItemsBatch: async () => ({ results: [] }),
      updateOrderCodStatus: async () => ({
        order: { id: "ord_1", codCollectionStatus: "COLLECTED" },
      }),
      cancelOrder: async () => {
        throw new DomainNotFoundError("Missing", "ORDER_NOT_FOUND");
      },
      cancelOrderItems: async () => ({
        order: { id: "ord_1", orderStatus: "PENDING" },
      }),
      revalidateOrderPaths: () => {},
    };

    const unauth = await orderHandlers.executeMapOrderItemSku(
      { orderItemId: "oi_1", productVariantId: "var_1" },
      { ...ordDeps, requireWorkspace: async () => { throw new Error("UNAUTH"); } }
    );
    assert.equal(unauth.success, false);
    assert.equal(serviceCalls, 0);

    const unknownField = await orderHandlers.executeMapOrderItemSku(
      { orderItemId: "oi_1", productVariantId: "var_1", workspaceId: "spoof" },
      ordDeps
    );
    assert.equal(unknownField.success, false);
    assert.equal(unknownField.code, "VALIDATION_ERROR");

    const notFound = await orderHandlers.executeCancelOrder(
      { orderId: "ord_missing" },
      ordDeps
    );
    assert.equal(notFound.success, false);
    assert.equal(notFound.code, "ORDER_NOT_FOUND");

    let rtoCalls = 0;
    const fulDeps = {
      requireWorkspace: async () => ({ tenantContext }),
      createShipment: async () => ({
        idempotent: false,
        shipment: { id: "shp_1", orderId: "ord_1", internalStatus: "PENDING" },
      }),
      allocateShipmentItems: async () => ({ shipment: { id: "shp_1", orderId: "ord_1", internalStatus: "PENDING" } }),
      removeShipmentItem: async () => ({ shipment: { id: "shp_1", orderId: "ord_1", internalStatus: "PENDING" } }),
      packShipmentItems: async () => ({ shipment: { id: "shp_1", orderId: "ord_1", internalStatus: "PACKED" } }),
      updateShipmentMetadata: async () => ({ id: "shp_1", orderId: "ord_1" }),
      markShipmentReadyToDispatch: async () => ({ shipment: { id: "shp_1", orderId: "ord_1", internalStatus: "READY_TO_DISPATCH" } }),
      dispatchShipment: async () => ({ idempotent: false, shipment: { id: "shp_1", orderId: "ord_1", internalStatus: "DISPATCHED" } }),
      reverseShipmentDispatch: async () => ({ shipment: { id: "shp_1", orderId: "ord_1", internalStatus: "PACKED" } }),
      recordCarrierHandover: async () => ({ shipment: { id: "shp_1", handoverStatus: "HANDED_OVER" } }),
      recordDeliveryConfirmed: async () => ({ shipment: { id: "shp_1", internalStatus: "DELIVERED" } }),
      recordDeliveryFailed: async () => ({ shipment: { id: "shp_1", internalStatus: "DELIVERY_FAILED_AWAITING_RETRY" } }),
      recordDeliveryRetryAttempted: async () => ({ shipment: { id: "shp_1", internalStatus: "IN_TRANSIT" } }),
      initiateRto: async () => {
        rtoCalls++;
        return { shipment: { id: "shp_1", internalStatus: "RTO_IN_PROGRESS" } };
      },
      recordRtoReceived: async () => ({ shipment: { id: "shp_1", internalStatus: "RTO_DELIVERED" } }),
      revalidateFulfilmentPaths: () => {},
    };

    const rtoOk = await fulHandlers.executeInitiateRto(
      {
        shipmentId: "shp_1",
        shipmentItemId: "si_1",
        eventId: "rto_1",
        qty: 1,
        sourceState: "FAILED",
      },
      fulDeps
    );
    assert.equal(rtoOk.success, true);
    assert.equal(rtoCalls, 1);
  });

  await t.test("3. Serializers convert Dates and Decimals to JSON-safe primitives", () => {
    const now = new Date("2026-12-04T10:00:00.000Z");
    const ord = orderSer.serializeOrderSummary({
      id: "ord_1",
      workspaceId: "ws_1",
      marketplaceAccountId: "acct_1",
      channel: "MEESHO",
      externalOrderId: "EXT-1",
      orderStatus: "PENDING",
      paymentMethod: "PREPAID",
      codCollectionStatus: "NOT_APPLICABLE",
      currency: "INR",
      subtotalAmount: { toString: () => "500.00" },
      discountAmount: { toString: () => "0.00" },
      taxAmount: { toString: () => "0.00" },
      shippingAmount: { toString: () => "0.00" },
      totalAmount: { toString: () => "500.00" },
      codCollectedAmount: { toString: () => "0.00" },
      customerName: "Asha",
      orderedAt: now,
      items: [{ id: "oi_1", productVariantId: null, quantity: 2 }],
    });
    assert.equal(ord.orderedAt, now.toISOString());
    assert.equal(ord.unmappedSkuCount, 1);

    const shp = fulSer.serializeShipmentSummary({
      id: "shp_1",
      workspaceId: "ws_1",
      orderId: "ord_1",
      warehouseId: "wh_1",
      externalShipmentId: null,
      internalStatus: "READY_TO_DISPATCH",
      handoverStatus: "PENDING_HANDOVER",
      carrierName: "Delhivery",
      awbNumber: "AWB1",
      trackingUrl: null,
      labelUrl: null,
      weightKg: { toString: () => "0.500" },
      lengthCm: null,
      widthCm: null,
      heightCm: null,
      readinessVersion: 2,
      readyVersion: 2,
      readyAt: now,
      dispatchedAt: null,
      handedOverAt: null,
      deliveredAt: null,
      rtoInitiatedAt: null,
      rtoReceivedAt: null,
      createdAt: now,
      items: [],
    });
    assert.equal(shp.isReady, true);
    assert.equal(shp.weightKg, "0.500");
  });
});
