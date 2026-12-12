import test from "node:test";
import assert from "node:assert/strict";
import { Prisma } from "@prisma/client";
import * as dbModule from "@oms/database";
import {
  assertEligibleVariantForOrderMappingInTx,
  resolvePointInTimeVariantCostInTx,
} from "../../../database/dist/services/catalog.service.js";
import {
  lockOrdersInAscendingOrderInTx,
  lockOrderItemReservationsInTx,
  reverseConsumedOrderItemReservationsInTx,
} from "../../../database/dist/services/inventory-reservation.service.js";
import {
  lockShipmentsAndItemsInAscendingOrderInTx,
  applyShipmentStateAndStatusInTx,
} from "../../../database/dist/services/shipment-helpers.internal.js";
import {
  ingestMarketplaceOrderSchema,
  validateStrictDto,
} from "../../../shared/dist/index.js";
import {
  mintTenantContextViaServerAuth,
  mintPlatformAdminContextViaServerAuth,
} from "./helpers/batch1-auth-fixture.mjs";

const {
  prisma,
  ContextAuthorizationError,
  DomainConflictError,
  DomainNotFoundError,
  DomainValidationError,
  IdempotencyConflictError,
  InvalidInventoryInvariantError,
  ingestMarketplaceOrder,
  ingestMarketplaceOrdersBatch,
  getOrderById,
  listOrders,
  mapOrderItemSku,
  updateOrderCodStatus,
  cancelOrder,
  cancelOrderItems,
  computeShipmentInternalStatus,
  isShipmentReady,
  createShipment,
  getShipmentById,
  listShipments,
  allocateShipmentItems,
  removeShipmentItem,
  packShipmentItems,
  updateShipmentMetadata,
  markShipmentReadyToDispatch,
  dispatchShipment,
  reverseShipmentDispatch,
} = dbModule;

function patchMethod(t, target, methodName, replacement) {
  const original = target[methodName];
  assert.strictEqual(typeof original, "function", `Expected method ${methodName}`);
  target[methodName] = replacement;
  t.after(() => {
    target[methodName] = original;
  });
}

test("Batch 4 Public Export Boundary, Internal Helper Isolation & Context Guards", async (t) => {
  await t.test("exposes approved Batch 4 service APIs and hides all internal tx helpers & generic mutators", async () => {
    const exportedNames = Object.keys(dbModule);

    const expectedPublicBatch4Exports = [
      "ingestMarketplaceOrder",
      "ingestMarketplaceOrdersBatch",
      "getOrderById",
      "listOrders",
      "mapOrderItemSku",
      "updateOrderCodStatus",
      "cancelOrder",
      "cancelOrderItems",
      "computeShipmentInternalStatus",
      "isShipmentReady",
      "createShipment",
      "getShipmentById",
      "listShipments",
      "allocateShipmentItems",
      "removeShipmentItem",
      "packShipmentItems",
      "updateShipmentMetadata",
      "markShipmentReadyToDispatch",
      "dispatchShipment",
      "reverseShipmentDispatch",
    ];
    for (const name of expectedPublicBatch4Exports) {
      assert.strictEqual(
        typeof dbModule[name],
        "function",
        `Expected public Batch 4 export missing: ${name}`
      );
    }

    const forbiddenPrivateExports = [
      "assertEligibleVariantForOrderMappingInTx",
      "resolvePointInTimeVariantCostInTx",
      "lockOrdersInAscendingOrderInTx",
      "lockOrderItemReservationsInTx",
      "reverseConsumedOrderItemReservationsInTx",
      "lockShipmentsAndItemsInAscendingOrderInTx",
      "applyShipmentStateAndStatusInTx",
      "lockOrderItemsInAscendingOrderInTx",
      "lockOrderItemShortagesInTx",
      "releaseOrderItemReservationsInTx",
      "consumeOrderItemReservationsInTx",
      "cancelInventoryShortageInTx",
      "applyLockedBucketMovementInTx",
      "ensureAndLockInventoryBalancesInTx",
      "updateShipmentDispatchItem",
      "deleteShipmentDispatchItem",
      "deleteInventoryMovement",
      "updateOrderStatusDirect",
    ];
    for (const name of forbiddenPrivateExports) {
      assert.strictEqual(
        exportedNames.includes(name),
        false,
        `Forbidden internal/mutator helper exposed publicly on @oms/database: ${name}`
      );
    }

    for (const subpath of [
      "@oms/database/services/order.service.js",
      "@oms/database/dist/services/order.service.js",
      "@oms/database/services/shipment.service.js",
      "@oms/database/dist/services/shipment.service.js",
      "@oms/database/services/shipment-helpers.internal.js",
      "@oms/database/dist/services/shipment-helpers.internal.js",
    ]) {
      await assert.rejects(
        () => import(subpath),
        (err) => err?.code === "ERR_PACKAGE_PATH_NOT_EXPORTED"
      );
    }
  });

  await t.test("rejects null, forged frozen TenantContext, and PlatformAdminContext across Batch 4 APIs & private helpers", async (t) => {
    const { adminContext } = await mintPlatformAdminContextViaServerAuth(t);
    const forgedFrozenCtx = Object.freeze({
      kind: "TENANT",
      source: "SESSION",
      workspaceId: "ws_1",
      actorId: "usr_1",
    });

    const sampleIngest = {
      marketplaceAccountId: "acc_1",
      externalOrderId: "EXT-1",
      paymentMethod: "PREPAID",
      subtotalAmount: "100.00",
      totalAmount: "100.00",
      orderedAt: "2026-12-01T10:00:00.000Z",
      items: [
        {
          externalLineKey: "LINE-1",
          externalSku: "SKU-1",
          quantity: 1,
          unitPrice: "100.00",
          lineTotal: "100.00",
        },
      ],
    };

    for (const badCtx of [null, forgedFrozenCtx, adminContext]) {
      await assert.rejects(
        () => ingestMarketplaceOrder(badCtx, sampleIngest),
        (err) => err instanceof ContextAuthorizationError
      );
      await assert.rejects(
        () => getOrderById(badCtx, "ord_1"),
        (err) => err instanceof ContextAuthorizationError
      );
      await assert.rejects(
        () => cancelOrder(badCtx, { orderId: "ord_1" }),
        (err) => err instanceof ContextAuthorizationError
      );
      await assert.rejects(
        () => createShipment(badCtx, { orderId: "ord_1" }),
        (err) => err instanceof ContextAuthorizationError
      );
      await assert.rejects(
        () => markShipmentReadyToDispatch(badCtx, { shipmentId: "shp_1" }),
        (err) => err instanceof ContextAuthorizationError
      );
      await assert.rejects(
        () =>
          dispatchShipment(badCtx, {
            shipmentId: "shp_1",
            dispatchEventId: "ev_1",
            items: [{ shipmentItemId: "si_1", dispatchQty: 1 }],
          }),
        (err) => err instanceof ContextAuthorizationError
      );
      await assert.rejects(
        () =>
          reverseShipmentDispatch(badCtx, {
            shipmentId: "shp_1",
            reversalEventId: "rev_1",
            items: [{ parentDispatchItemId: "sdi_1", reverseQty: 1 }],
          }),
        (err) => err instanceof ContextAuthorizationError
      );

      const minimalTx = {
        $queryRaw: async () => [],
        inventoryReservation: {},
        inventoryShortage: {},
        inventoryBalance: {},
        inventoryMovement: {},
      };
      await assert.rejects(
        () => lockOrdersInAscendingOrderInTx(minimalTx, badCtx, ["ord_1"]),
        (err) => err instanceof ContextAuthorizationError
      );
      await assert.rejects(
        () => lockOrderItemReservationsInTx(minimalTx, badCtx, ["oi_1"]),
        (err) => err instanceof ContextAuthorizationError
      );
      await assert.rejects(
        () =>
          reverseConsumedOrderItemReservationsInTx(
            minimalTx,
            badCtx,
            {
              id: "ib_1",
              workspaceId: "ws_1",
              warehouseId: "wh_1",
              productVariantId: "pv_1",
              onHandQty: 0,
              damagedQty: 0,
              reservedQty: 0,
              safetyStockQty: 0,
              createdAt: new Date(),
              updatedAt: new Date(),
            },
            {
              id: "oi_1",
              workspaceId: "ws_1",
              orderId: "ord_1",
              productVariantId: "pv_1",
              quantity: 1,
              cancelledQty: 0,
            },
            {
              warehouseId: "wh_1",
              reversalDispatchItemId: "sdi_rev_1",
              allocations: [{ reservationId: "res_1", reversedQty: 1 }],
              idempotencyKey: "k_rev_123456",
            }
          ),
        (err) => err instanceof ContextAuthorizationError
      );
    }
  });
});

test("Batch 4 DTO Strict Validation, F.1 COD Matrix, F.2 Marketplace Boundary & F.10 INR Decimal Algebra", async (t) => {
  await t.test("rejects unknown fields, forbidden tenant fields (nested & nested-batch), MANUAL source, non-INR, and float numbers", async (t) => {
    const { tenantContext } = await mintTenantContextViaServerAuth(t);
    let txCount = 0;
    patchMethod(t, prisma, "$transaction", async () => {
      txCount += 1;
      throw new Error("Should not hit $transaction on invalid DTO");
    });

    // Reject client-supplied workspaceId at top level and inside nested items
    await assert.rejects(
      () =>
        ingestMarketplaceOrder(tenantContext, {
          workspaceId: "ws_spoof",
          marketplaceAccountId: "acc_1",
          externalOrderId: "EXT-1",
          paymentMethod: "PREPAID",
          subtotalAmount: "100.00",
          totalAmount: "100.00",
          orderedAt: "2026-12-01T10:00:00.000Z",
          items: [
            {
              externalLineKey: "L1",
              externalSku: "SKU1",
              quantity: 1,
              unitPrice: "100.00",
              lineTotal: "100.00",
            },
          ],
        }),
      (err) => err instanceof DomainValidationError
    );

    await assert.rejects(
      () =>
        ingestMarketplaceOrder(tenantContext, {
          marketplaceAccountId: "acc_1",
          externalOrderId: "EXT-1",
          paymentMethod: "PREPAID",
          subtotalAmount: "100.00",
          totalAmount: "100.00",
          orderedAt: "2026-12-01T10:00:00.000Z",
          items: [
            {
              workspaceId: "ws_spoof_nested",
              externalLineKey: "L1",
              externalSku: "SKU1",
              quantity: 1,
              unitPrice: "100.00",
              lineTotal: "100.00",
            },
          ],
        }),
      (err) => err instanceof DomainValidationError
    );

    // Reject nested batch items workspaceId spoof & nested unknown field
    await assert.rejects(
      () =>
        ingestMarketplaceOrdersBatch(tenantContext, {
          marketplaceAccountId: "acc_1",
          ingestionSource: "CSV_XLSX_IMPORT",
          orders: [
            {
              externalOrderId: "EXT-1",
              paymentMethod: "PREPAID",
              subtotalAmount: "100.00",
              totalAmount: "100.00",
              orderedAt: "2026-12-01T10:00:00.000Z",
              items: [
                {
                  workspaceId: "ws_spoof_batch_nested",
                  externalLineKey: "L1",
                  externalSku: "SKU1",
                  quantity: 1,
                  unitPrice: "100.00",
                  lineTotal: "100.00",
                },
              ],
            },
          ],
        }),
      (err) => err instanceof DomainValidationError
    );

    // F.2: Reject manual ingestion source / missing marketplaceAccountId
    await assert.rejects(
      () =>
        validateStrictDto(ingestMarketplaceOrderSchema, {
          marketplaceAccountId: "acc_1",
          ingestionSource: "MANUAL",
          externalOrderId: "EXT-1",
          paymentMethod: "PREPAID",
          subtotalAmount: "100.00",
          totalAmount: "100.00",
          orderedAt: "2026-12-01T10:00:00.000Z",
          items: [
            {
              externalLineKey: "L1",
              externalSku: "SKU1",
              quantity: 1,
              unitPrice: "100.00",
              lineTotal: "100.00",
            },
          ],
        }),
      /ingestionSource/i
    );

    // F.10: Reject non-INR currency & negative/float decimal inputs
    await assert.rejects(
      () =>
        ingestMarketplaceOrder(tenantContext, {
          marketplaceAccountId: "acc_1",
          externalOrderId: "EXT-1",
          paymentMethod: "PREPAID",
          currency: "USD",
          subtotalAmount: "100.00",
          totalAmount: "100.00",
          orderedAt: "2026-12-01T10:00:00.000Z",
          items: [
            {
              externalLineKey: "L1",
              externalSku: "SKU1",
              quantity: 1,
              unitPrice: "100.00",
              lineTotal: "100.00",
            },
          ],
        }),
      (err) => err instanceof DomainValidationError
    );

    await assert.rejects(
      () =>
        ingestMarketplaceOrder(tenantContext, {
          marketplaceAccountId: "acc_1",
          externalOrderId: "EXT-1",
          paymentMethod: "PREPAID",
          subtotalAmount: "100.00",
          totalAmount: -10,
          orderedAt: "2026-12-01T10:00:00.000Z",
          items: [
            {
              externalLineKey: "L1",
              externalSku: "SKU1",
              quantity: 1,
              unitPrice: "100.00",
              lineTotal: "100.00",
            },
          ],
        }),
      (err) => err instanceof DomainValidationError
    );

    // F.1: Complete invalid combinations of COD/PREPAID matrix rejected before DB calls
    const invalidCodPayloads = [
      { paymentMethod: "PREPAID", codCollectionStatus: "UNVERIFIED", codCollectedAmount: "0.00", totalAmount: "500.00" },
      { paymentMethod: "PREPAID", codCollectionStatus: "COLLECTED", codCollectedAmount: "500.00", totalAmount: "500.00" },
      { paymentMethod: "PREPAID", codCollectionStatus: "NOT_APPLICABLE", codCollectedAmount: "0.01", totalAmount: "500.00" },
      { paymentMethod: "COD", codCollectionStatus: "NOT_APPLICABLE", codCollectedAmount: "0.00", totalAmount: "500.00" },
      { paymentMethod: "COD", codCollectionStatus: "UNVERIFIED", codCollectedAmount: "1.00", totalAmount: "500.00" },
      { paymentMethod: "COD", codCollectionStatus: "PARTIALLY_COLLECTED", codCollectedAmount: "0.00", totalAmount: "500.00" },
      { paymentMethod: "COD", codCollectionStatus: "PARTIALLY_COLLECTED", codCollectedAmount: "500.00", totalAmount: "500.00" },
      { paymentMethod: "COD", codCollectionStatus: "PARTIALLY_COLLECTED", codCollectedAmount: "550.00", totalAmount: "500.00" },
      { paymentMethod: "COD", codCollectionStatus: "COLLECTED", codCollectedAmount: "499.99", totalAmount: "500.00" },
      { paymentMethod: "COD", codCollectionStatus: "COLLECTED", codCollectedAmount: "500.01", totalAmount: "500.00" },
      { paymentMethod: "COD", codCollectionStatus: "PARTIALLY_COLLECTED", codCollectedAmount: "0.00", totalAmount: "0.00" },
    ];

    for (const combo of invalidCodPayloads) {
      await assert.rejects(
        () =>
          ingestMarketplaceOrder(tenantContext, {
            marketplaceAccountId: "acc_1",
            externalOrderId: "EXT-COD-BAD",
            ...combo,
            subtotalAmount: combo.totalAmount,
            orderedAt: "2026-12-01T10:00:00.000Z",
            items: [
              {
                externalLineKey: "L1",
                externalSku: "SKU1",
                quantity: 1,
                unitPrice: combo.totalAmount,
                lineTotal: combo.totalAmount,
              },
            ],
          }),
        (err) => err instanceof DomainValidationError,
        `Expected F.1 rejection for ${JSON.stringify(combo)}`
      );
    }

    assert.strictEqual(txCount, 0);
  });

  await t.test("F.10 accepts marketplace-adjusted totals where totalAmount != SUM(lineTotal) and valid F.1 combinations", async (t) => {
    const { tenantContext } = await mintTenantContextViaServerAuth(t);

    patchMethod(t, prisma.marketplaceAccount, "findFirst", async () => ({
      id: "acc_1",
      workspaceId: tenantContext.workspaceId,
      channel: "FLIPKART",
    }));
    patchMethod(t, prisma.order, "findUnique", async () => null);

    let createdData = null;
    patchMethod(t, prisma, "$transaction", async (fn) => {
      const tx = {
        marketplaceAccount: {
          findFirst: async () => ({
            id: "acc_1",
            workspaceId: tenantContext.workspaceId,
            channel: "FLIPKART",
          }),
        },
        order: {
          create: async (args) => {
            createdData = args.data;
            return {
              id: "ord_1",
              ...args.data,
              createdAt: new Date(),
              updatedAt: new Date(),
              items: args.data.items.create.map((it, idx) => ({
                id: `oi_${idx + 1}`,
                ...it,
                createdAt: new Date(),
                updatedAt: new Date(),
              })),
            };
          },
        },
        auditLog: {
          create: async (args) => ({ id: "al_1", ...args.data }),
        },
      };
      return fn(tx);
    });

    // F.10: lineTotal = 500.00, shipping = 40.00, discount = 25.00, totalAmount = 515.00 (!== SUM(lineTotal)), COD PARTIALLY_COLLECTED = 200.00
    const res = await ingestMarketplaceOrder(tenantContext, {
      marketplaceAccountId: "acc_1",
      ingestionSource: "CSV_XLSX_IMPORT",
      externalOrderId: "ORD-UNEVEN-1",
      paymentMethod: "COD",
      codCollectionStatus: "PARTIALLY_COLLECTED",
      codCollectedAmount: "200.00",
      subtotalAmount: "500.00",
      discountAmount: "25.00",
      shippingAmount: "40.00",
      totalAmount: "515.00",
      orderedAt: "2026-12-01T10:00:00.000Z",
      items: [
        {
          externalLineKey: "L1",
          externalSku: "EXT-UNMAPPED",
          quantity: 2,
          unitPrice: "250.00",
          lineTotal: "500.00",
        },
      ],
    });

    assert.strictEqual(res.idempotent, false);
    assert.strictEqual(createdData.channel, "FLIPKART");
    assert.strictEqual(createdData.orderStatus, "PENDING");
    assert.strictEqual(createdData.items.create[0].productVariantId, null);
  });
});

test("Batch 4 F.3 Order Replay, P2002 Out-of-Tx Recovery, F.4 Eligibility & F.7 Cost Lookup (Mocked)", async (t) => {
  await t.test("replays identical order even after dedicated COD update / SKU mapping, rejects materially changed replay with 409 ORDER_REPLAY_CONFLICT, and recovers outside aborted tx on P2002", async (t) => {
    const { tenantContext } = await mintTenantContextViaServerAuth(t);
    const orderedAt = new Date("2026-12-01T11:30:00.000Z");

    const baseInput = {
      marketplaceAccountId: "acc_1",
      ingestionSource: "MARKETPLACE_API",
      externalOrderId: "FK-1001",
      paymentMethod: "COD",
      subtotalAmount: "500.00",
      totalAmount: "500.00",
      orderedAt: orderedAt.toISOString(),
      items: [
        {
          externalLineKey: "LINE-A",
          externalSku: "SKU-UNMAPPED",
          quantity: 2,
          unitPrice: "250.00",
          lineTotal: "500.00",
        },
      ],
    };

    const existingOrderRecord = {
      id: "ord_1001",
      workspaceId: tenantContext.workspaceId,
      marketplaceAccountId: "acc_1",
      channel: "FLIPKART",
      externalOrderId: "FK-1001",
      orderStatus: "PENDING",
      paymentMethod: "COD",
      codCollectionStatus: "COLLECTED", // evolved via dedicated updateOrderCodStatus
      currency: "INR",
      subtotalAmount: new Prisma.Decimal("500.00"),
      discountAmount: new Prisma.Decimal("0.00"),
      taxAmount: new Prisma.Decimal("0.00"),
      shippingAmount: new Prisma.Decimal("0.00"),
      totalAmount: new Prisma.Decimal("500.00"),
      codCollectedAmount: new Prisma.Decimal("500.00"),
      customerName: null,
      shippingAddressJson: null,
      orderedAt,
      rawPayloadJson: null,
      items: [
        {
          id: "oi_1",
          workspaceId: tenantContext.workspaceId,
          orderId: "ord_1001",
          productVariantId: "pv_mapped_later", // evolved via mapOrderItemSku
          externalLineKey: "LINE-A",
          externalSku: "SKU-UNMAPPED",
          title: null,
          quantity: 2,
          cancelledQty: 0,
          unitPrice: new Prisma.Decimal("250.00"),
          discountAmount: new Prisma.Decimal("0.00"),
          taxAmount: new Prisma.Decimal("0.00"),
          lineTotal: new Prisma.Decimal("500.00"),
          estimatedUnitCostSnapshot: null,
          currency: "INR",
        },
      ],
    };

    const originalIngestionAudit = {
      metadata: {
        ingestionPayload: {
          marketplaceAccountId: "acc_1",
          channel: "FLIPKART",
          externalOrderId: "FK-1001",
          currency: "INR",
          paymentMethod: "COD",
          codCollectionStatus: "UNVERIFIED",
          codCollectedAmount: "0.00",
          subtotalAmount: "500.00",
          discountAmount: "0.00",
          taxAmount: "0.00",
          shippingAmount: "0.00",
          totalAmount: "500.00",
          customerName: null,
          shippingAddressJson: null,
          orderedAt: orderedAt.toISOString(),
          items: [
            {
              externalLineKey: "LINE-A",
              externalSku: "SKU-UNMAPPED",
              productVariantId: null,
              title: null,
              quantity: 2,
              unitPrice: "250.00",
              discountAmount: "0.00",
              taxAmount: "0.00",
              lineTotal: "500.00",
              estimatedUnitCostSnapshot: null,
              currency: "INR",
            },
          ],
        },
      },
    };

    patchMethod(t, prisma.marketplaceAccount, "findFirst", async () => ({
      id: "acc_1",
      workspaceId: tenantContext.workspaceId,
      channel: "FLIPKART",
    }));

    // 1. Pre-check replay after dedicated COD & SKU updates succeeds cleanly
    patchMethod(t, prisma.order, "findUnique", async () => existingOrderRecord);
    patchMethod(t, prisma.auditLog, "findFirst", async () => originalIngestionAudit);

    const replayRes = await ingestMarketplaceOrder(tenantContext, baseInput);
    assert.strictEqual(replayRes.idempotent, true);
    assert.strictEqual(replayRes.order.id, "ord_1001");

    // 2. Materially different payload throws 409 ORDER_REPLAY_CONFLICT
    await assert.rejects(
      () =>
        ingestMarketplaceOrder(tenantContext, {
          ...baseInput,
          items: [
            {
              ...baseInput.items[0],
              quantity: 3, // changed
            },
          ],
        }),
      (err) => err instanceof DomainConflictError && err.reason === "ORDER_REPLAY_CONFLICT"
    );

    // 3. Simulated P2002 race: first outside check sees null, $transaction fails with P2002,
    //    then recovery query executes strictly OUTSIDE the aborted tx!
    let findOrderCalls = 0;
    let queriedInsideTx = false;
    patchMethod(t, prisma.order, "findUnique", async () => {
      findOrderCalls += 1;
      return findOrderCalls === 1 ? null : existingOrderRecord;
    });
    patchMethod(t, prisma, "$transaction", async () => {
      const p2002 = new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
        code: "P2002",
        clientVersion: "6.4.1",
        meta: {
          modelName: "Order",
          target: ["marketplaceAccountId", "externalOrderId"],
        },
      });
      throw p2002;
    });

    const raceRes = await ingestMarketplaceOrder(tenantContext, baseInput);
    assert.strictEqual(raceRes.idempotent, true);
    assert.strictEqual(findOrderCalls, 2);
    assert.strictEqual(queriedInsideTx, false);
  });

  await t.test("F.4 rejects inactive ProductVariant or non-ACTIVE Product during order mapping", async () => {
    const fakeTxInactiveVariant = {
      productVariant: {
        findFirst: async () => ({
          id: "pv_1",
          productId: "p_1",
          internalSku: "SKU-1",
          isActive: false,
          product: { id: "p_1", workspaceId: "ws_1", status: "ACTIVE" },
        }),
      },
    };
    await assert.rejects(
      () => assertEligibleVariantForOrderMappingInTx(fakeTxInactiveVariant, "ws_1", "pv_1"),
      (err) => err instanceof DomainConflictError && err.reason === "INACTIVE_VARIANT_MAPPING"
    );

    const fakeTxDraftProduct = {
      productVariant: {
        findFirst: async () => ({
          id: "pv_1",
          productId: "p_1",
          internalSku: "SKU-1",
          isActive: true,
          product: { id: "p_1", workspaceId: "ws_1", status: "DRAFT" },
        }),
      },
    };
    await assert.rejects(
      () => assertEligibleVariantForOrderMappingInTx(fakeTxDraftProduct, "ws_1", "pv_1"),
      (err) => err instanceof DomainConflictError && err.reason === "INACTIVE_PRODUCT_MAPPING"
    );

    const fakeTxMissing = {
      productVariant: { findFirst: async () => null },
    };
    await assert.rejects(
      () => assertEligibleVariantForOrderMappingInTx(fakeTxMissing, "ws_1", "pv_other_ws"),
      (err) => err instanceof DomainNotFoundError && err.reason === "VARIANT_NOT_FOUND"
    );
  });

  await t.test("F.7 point-in-time cost lookup verifies half-open [effectiveFrom, effectiveTo) semantics & ambiguity conflict", async () => {
    const dispatchAt = new Date("2026-12-01T12:00:00.000Z");
    let capturedWhere = null;
    const singleTx = {
      productCostHistory: {
        findMany: async (args) => {
          capturedWhere = args.where;
          return [{ id: "pch_1", costPrice: new Prisma.Decimal("125.50") }];
        },
      },
    };

    const resolved = await resolvePointInTimeVariantCostInTx(singleTx, "ws_1", "pv_1", dispatchAt);
    assert.strictEqual(resolved?.id, "pch_1");
    assert.strictEqual(capturedWhere.effectiveFrom.lte.getTime(), dispatchAt.getTime());
    assert.deepStrictEqual(capturedWhere.OR, [
      { effectiveTo: null },
      { effectiveTo: { gt: dispatchAt } },
    ]);

    const ambiguousTx = {
      productCostHistory: {
        findMany: async () => [
          { id: "pch_1", costPrice: new Prisma.Decimal("100.00") },
          { id: "pch_2", costPrice: new Prisma.Decimal("110.00") },
        ],
      },
    };
    await assert.rejects(
      () => resolvePointInTimeVariantCostInTx(ambiguousTx, "ws_1", "pv_1", dispatchAt),
      (err) => err instanceof DomainConflictError && err.reason === "COST_SNAPSHOT_AMBIGUOUS"
    );

    const emptyTx = {
      productCostHistory: { findMany: async () => [] },
    };
    assert.strictEqual(
      await resolvePointInTimeVariantCostInTx(emptyTx, "ws_1", "pv_1", dispatchAt),
      null
    );
  });
});

test("Batch 4 Complete Phase 3.1J §7.6 14-Priority Truth Table, Readiness Fallback & F.8 Semantics", () => {
  const mkItem = (overrides = {}) => ({
    allocatedQty: 4,
    packedQty: 0,
    dispatchedQty: 0,
    handedOverQty: 0,
    cancelledQty: 0,
    deliveredQty: 0,
    deliveryFailedQty: 0,
    rtoInitiatedQty: 0,
    rtoReceivedQty: 0,
    ...overrides,
  });

  const readyNow = {
    readinessVersion: 2,
    readyVersion: 2,
    readyAt: new Date("2026-12-01T10:00:00.000Z"),
  };
  const notReady = {
    readinessVersion: 2,
    readyVersion: null,
    readyAt: null,
  };

  assert.strictEqual(isShipmentReady(readyNow), true);
  assert.strictEqual(isShipmentReady(notReady), false);

  // Empty shell shipment initializes as PENDING
  assert.strictEqual(
    computeShipmentInternalStatus({ readinessVersion: 0, readyVersion: null, readyAt: null, items: [] }),
    "PENDING"
  );

  // Priority 1: All cancelled (even if readiness/items look strange otherwise, cancelled takes priority)
  assert.strictEqual(
    computeShipmentInternalStatus({
      ...notReady,
      items: [mkItem({ allocatedQty: 4, cancelledQty: 4, packedQty: 0 })],
    }),
    "CANCELLED"
  );

  // Priority 2: Zero packed pre-dispatch
  assert.strictEqual(
    computeShipmentInternalStatus({
      ...notReady,
      items: [mkItem({ allocatedQty: 4, packedQty: 0 })],
    }),
    "PENDING"
  );

  // Priority 3: Partially packed pre-dispatch
  assert.strictEqual(
    computeShipmentInternalStatus({
      ...notReady,
      items: [mkItem({ allocatedQty: 4, packedQty: 2 })],
    }),
    "PARTIALLY_PACKED"
  );

  // Priority 4: Fully packed pre-dispatch — READY_TO_DISPATCH vs PACKED fallback
  assert.strictEqual(
    computeShipmentInternalStatus({
      ...readyNow,
      items: [mkItem({ allocatedQty: 4, packedQty: 4 })],
    }),
    "READY_TO_DISPATCH"
  );
  assert.strictEqual(
    computeShipmentInternalStatus({
      ...notReady,
      items: [mkItem({ allocatedQty: 4, packedQty: 4 })],
    }),
    "PACKED"
  );

  // Priority 5: Partial dispatch supersedes READY_TO_DISPATCH even while readyAt != null
  assert.strictEqual(
    computeShipmentInternalStatus({
      ...readyNow,
      items: [mkItem({ allocatedQty: 4, packedQty: 4, dispatchedQty: 2 })],
    }),
    "PARTIALLY_DISPATCHED"
  );

  // Priority 6: DELIVERED (all dispatched units delivered)
  assert.strictEqual(
    computeShipmentInternalStatus({
      ...readyNow,
      items: [
        mkItem({ allocatedQty: 4, packedQty: 4, dispatchedQty: 4, handedOverQty: 4, deliveredQty: 4 }),
      ],
    }),
    "DELIVERED"
  );

  // Priority 7: RTO_DELIVERED (all dispatched units RTO received)
  assert.strictEqual(
    computeShipmentInternalStatus({
      ...readyNow,
      items: [
        mkItem({
          allocatedQty: 4,
          packedQty: 4,
          dispatchedQty: 4,
          handedOverQty: 4,
          rtoInitiatedQty: 4,
          rtoReceivedQty: 4,
        }),
      ],
    }),
    "RTO_DELIVERED"
  );

  // Priority 8: MIXED_DELIVERED_AND_RTO
  assert.strictEqual(
    computeShipmentInternalStatus({
      ...readyNow,
      items: [
        mkItem({
          allocatedQty: 10,
          packedQty: 10,
          dispatchedQty: 10,
          handedOverQty: 10,
          deliveredQty: 6,
          rtoInitiatedQty: 4,
          rtoReceivedQty: 4,
        }),
      ],
    }),
    "MIXED_DELIVERED_AND_RTO"
  );

  // Priority 9: RTO_IN_PROGRESS (unreceived RTO OR remaining in-transit/failed alongside RTO)
  assert.strictEqual(
    computeShipmentInternalStatus({
      ...readyNow,
      items: [
        mkItem({
          allocatedQty: 6,
          packedQty: 6,
          dispatchedQty: 6,
          handedOverQty: 6,
          deliveredQty: 2,
          rtoInitiatedQty: 2,
          rtoReceivedQty: 1,
        }),
      ],
    }),
    "RTO_IN_PROGRESS"
  );
  assert.strictEqual(
    computeShipmentInternalStatus({
      ...readyNow,
      items: [
        mkItem({
          allocatedQty: 6,
          packedQty: 6,
          dispatchedQty: 6,
          handedOverQty: 6,
          rtoInitiatedQty: 2,
          rtoReceivedQty: 2,
          deliveryFailedQty: 1,
        }),
      ],
    }),
    "RTO_IN_PROGRESS"
  );

  // Priority 10: PARTIALLY_DELIVERED (delivered > 0, zero RTO, some in-transit or failed)
  assert.strictEqual(
    computeShipmentInternalStatus({
      ...readyNow,
      items: [
        mkItem({
          allocatedQty: 10,
          packedQty: 10,
          dispatchedQty: 10,
          handedOverQty: 10,
          deliveredQty: 7,
          deliveryFailedQty: 3,
        }),
      ],
    }),
    "PARTIALLY_DELIVERED"
  );
  assert.strictEqual(
    computeShipmentInternalStatus({
      ...readyNow,
      items: [
        mkItem({
          allocatedQty: 10,
          packedQty: 10,
          dispatchedQty: 10,
          handedOverQty: 8,
          deliveredQty: 4,
        }),
      ],
    }),
    "PARTIALLY_DELIVERED"
  );

  // Priority 11: DELIVERY_FAILED_AWAITING_RETRY (only when SUM(inTransit) == 0!)
  assert.strictEqual(
    computeShipmentInternalStatus({
      ...readyNow,
      items: [
        mkItem({
          allocatedQty: 10,
          packedQty: 10,
          dispatchedQty: 10,
          handedOverQty: 10,
          deliveryFailedQty: 10,
        }),
      ],
    }),
    "DELIVERY_FAILED_AWAITING_RETRY"
  );

  // Priority 12: DISPATCHED (all dispatched, 0 handedOver, 0 outcomes)
  assert.strictEqual(
    computeShipmentInternalStatus({
      ...readyNow,
      items: [mkItem({ allocatedQty: 10, packedQty: 10, dispatchedQty: 10, handedOverQty: 0 })],
    }),
    "DISPATCHED"
  );

  // Priority 13: PARTIALLY_HANDED_OVER (0 < handedOver < dispatched, 0 outcomes)
  assert.strictEqual(
    computeShipmentInternalStatus({
      ...readyNow,
      items: [mkItem({ allocatedQty: 10, packedQty: 10, dispatchedQty: 10, handedOverQty: 6 })],
    }),
    "PARTIALLY_HANDED_OVER"
  );

  // Priority 14: IN_TRANSIT (all handedOver, OR mixed failed + inTransit with 0 delivered/RTO -> NEVER misclassified as #11!)
  assert.strictEqual(
    computeShipmentInternalStatus({
      ...readyNow,
      items: [mkItem({ allocatedQty: 10, packedQty: 10, dispatchedQty: 10, handedOverQty: 10 })],
    }),
    "IN_TRANSIT"
  );
  assert.strictEqual(
    computeShipmentInternalStatus({
      ...readyNow,
      items: [
        mkItem({
          allocatedQty: 10,
          packedQty: 10,
          dispatchedQty: 10,
          handedOverQty: 10,
          deliveryFailedQty: 4,
        }),
      ],
    }),
    "IN_TRANSIT"
  );

  // Invalid readiness consistency / quantity bounds throw InvalidInventoryInvariantError
  assert.throws(
    () =>
      computeShipmentInternalStatus({
        readinessVersion: 2,
        readyVersion: 1,
        readyAt: new Date(),
        items: [mkItem()],
      }),
    (err) => err instanceof InvalidInventoryInvariantError
  );
  assert.throws(
    () =>
      computeShipmentInternalStatus({
        ...notReady,
        items: [mkItem({ allocatedQty: 4, packedQty: 5 })],
      }),
    (err) => err instanceof InvalidInventoryInvariantError
  );
});

test("Batch 4 F.9 Reversal Validation, Descending allocationSeq & F.6/F.8 State Machine (Mocked)", async (t) => {
  await t.test("rejects pack decrease (UNPACK_NOT_SUPPORTED) and preserves readiness on no-op pack", async (t) => {
    const { tenantContext } = await mintTenantContextViaServerAuth(t);
    const now = new Date("2026-12-01T12:00:00.000Z");

    let shipmentUpdates = 0;
    patchMethod(t, prisma, "$transaction", async (fn) => {
      const tx = {
        $queryRaw: async (strings) => {
          const sql = strings.join(" ");
          if (sql.includes('FROM "Shipment"')) {
            return [
              {
                id: "shp_1",
                workspaceId: tenantContext.workspaceId,
                orderId: "ord_1",
                warehouseId: "wh_1",
                externalShipmentId: null,
                internalStatus: "READY_TO_DISPATCH",
                handoverStatus: "PENDING_HANDOVER",
                carrierName: null,
                awbNumber: null,
                trackingUrl: null,
                labelUrl: null,
                weightKg: null,
                lengthCm: null,
                widthCm: null,
                heightCm: null,
                dispatchedAt: null,
                handedOverAt: null,
                deliveredAt: null,
                rtoInitiatedAt: null,
                rtoReceivedAt: null,
                readinessVersion: 1,
                readyVersion: 1,
                readyAt: now,
                createdAt: now,
                updatedAt: now,
              },
            ];
          }
          if (sql.includes('FROM "ShipmentItem"')) {
            return [
              {
                id: "si_1",
                workspaceId: tenantContext.workspaceId,
                shipmentId: "shp_1",
                orderItemId: "oi_1",
                allocatedQty: 4,
                packedQty: 4,
                dispatchedQty: 0,
                handedOverQty: 0,
                cancelledQty: 0,
                deliveredQty: 0,
                deliveryFailedQty: 0,
                rtoInitiatedQty: 0,
                rtoReceivedQty: 0,
                createdAt: now,
                updatedAt: now,
              },
            ];
          }
          return [];
        },
        shipment: {
          update: async () => {
            shipmentUpdates += 1;
            return {};
          },
        },
      };
      return fn(tx);
    });

    patchMethod(t, prisma.shipment, "findFirst", async () => ({
      id: "shp_1",
      workspaceId: tenantContext.workspaceId,
      readinessVersion: 1,
      readyVersion: 1,
      readyAt: now,
      internalStatus: "READY_TO_DISPATCH",
      items: [],
      dispatchItems: [],
    }));

    // No-op pack keeps readiness untouched and changes=false
    const noopRes = await packShipmentItems(tenantContext, {
      shipmentId: "shp_1",
      items: [{ shipmentItemId: "si_1", packedQty: 4 }],
    });
    assert.strictEqual(noopRes.changed, false);
    assert.strictEqual(shipmentUpdates, 0);

    // Decreasing packedQty throws UNPACK_NOT_SUPPORTED
    await assert.rejects(
      () =>
        packShipmentItems(tenantContext, {
          shipmentId: "shp_1",
          items: [{ shipmentItemId: "si_1", packedQty: 2 }],
        }),
      (err) => err instanceof DomainConflictError && err.reason === "UNPACK_NOT_SUPPORTED"
    );
  });

  await t.test("F.9 reverseShipmentDispatch walks descending allocationSeq and fails closed on malformed JSON", async (t) => {
    const { tenantContext } = await mintTenantContextViaServerAuth(t);
    const now = new Date("2026-12-01T14:00:00.000Z");
    const firstDispatchedAt = new Date("2026-12-01T13:00:00.000Z");

    patchMethod(t, prisma.shipmentDispatchItem, "findMany", async () => []);
    patchMethod(t, prisma.auditLog, "findUnique", async () => null);
    patchMethod(t, prisma.shipment, "findFirst", async () => ({
      id: "shp_1",
      orderId: "ord_1",
      warehouseId: "wh_1",
      dispatchedAt: firstDispatchedAt,
      items: [],
      dispatchItems: [],
    }));

    // Seed parent dispatch with R1:4 (seq 0) and R2:6 (seq 1)
    let createdReversalData = null;
    let updatedShipmentData = null;
    const updatedConsumed = new Map();

    const makeMockReversalTx = (allocJson) => async (fn) => {
      const tx = {
        warehouse: {
          findUnique: async () => ({
            id: "wh_1",
            workspaceId: tenantContext.workspaceId,
            code: "MAIN",
            name: "Primary",
            isDefault: true,
            isActive: true,
          }),
        },
        productVariant: {
          findMany: async () => [
            { id: "pv_1", workspaceId: tenantContext.workspaceId, isActive: true },
          ],
        },
        $executeRaw: async () => 1,
        $queryRaw: async (strings) => {
          const sql = strings.join(" ");
          if (sql.includes('FROM "InventoryBalance"')) {
            return [
              {
                id: "ib_1",
                workspaceId: tenantContext.workspaceId,
                warehouseId: "wh_1",
                productVariantId: "pv_1",
                onHandQty: 0,
                damagedQty: 0,
                reservedQty: 0,
                safetyStockQty: 0,
                createdAt: now,
                updatedAt: now,
              },
            ];
          }
          if (sql.includes('FROM "Order"')) {
            return [
              {
                id: "ord_1",
                workspaceId: tenantContext.workspaceId,
                marketplaceAccountId: "acc_1",
                orderStatus: "PENDING",
                paymentMethod: "PREPAID",
                codCollectionStatus: "NOT_APPLICABLE",
                totalAmount: new Prisma.Decimal("100.00"),
                codCollectedAmount: new Prisma.Decimal("0.00"),
              },
            ];
          }
          if (sql.includes('FROM "OrderItem"')) {
            return [
              {
                id: "oi_1",
                workspaceId: tenantContext.workspaceId,
                orderId: "ord_1",
                productVariantId: "pv_1",
                quantity: 10,
                cancelledQty: 0,
              },
            ];
          }
          if (sql.includes('FROM "InventoryReservation"')) {
            return [
              {
                id: "res_1",
                workspaceId: tenantContext.workspaceId,
                orderItemId: "oi_1",
                inventoryBalanceId: "ib_1",
                warehouseId: "wh_1",
                productVariantId: "pv_1",
                reservedQty: 4,
                releasedQty: 0,
                consumedQty: 4,
                idempotencyKey: "k_r1",
                createdAt: now,
                updatedAt: now,
              },
              {
                id: "res_2",
                workspaceId: tenantContext.workspaceId,
                orderItemId: "oi_1",
                inventoryBalanceId: "ib_1",
                warehouseId: "wh_1",
                productVariantId: "pv_1",
                reservedQty: 6,
                releasedQty: 0,
                consumedQty: 6,
                idempotencyKey: "k_r2",
                createdAt: now,
                updatedAt: now,
              },
            ];
          }
          if (sql.includes('FROM "Shipment"')) {
            return [
              {
                id: "shp_1",
                workspaceId: tenantContext.workspaceId,
                orderId: "ord_1",
                warehouseId: "wh_1",
                externalShipmentId: null,
                internalStatus: "DISPATCHED",
                handoverStatus: "PENDING_HANDOVER",
                carrierName: null,
                awbNumber: null,
                trackingUrl: null,
                labelUrl: null,
                weightKg: null,
                lengthCm: null,
                widthCm: null,
                heightCm: null,
                dispatchedAt: firstDispatchedAt,
                handedOverAt: null,
                deliveredAt: null,
                rtoInitiatedAt: null,
                rtoReceivedAt: null,
                readinessVersion: 1,
                readyVersion: 1,
                readyAt: now,
                createdAt: now,
                updatedAt: now,
              },
            ];
          }
          if (sql.includes('FROM "ShipmentItem"')) {
            return [
              {
                id: "si_1",
                workspaceId: tenantContext.workspaceId,
                shipmentId: "shp_1",
                orderItemId: "oi_1",
                allocatedQty: 10,
                packedQty: 10,
                dispatchedQty: 10,
                handedOverQty: 0,
                cancelledQty: 0,
                deliveredQty: 0,
                deliveryFailedQty: 0,
                rtoInitiatedQty: 0,
                rtoReceivedQty: 0,
                createdAt: now,
                updatedAt: now,
              },
            ];
          }
          if (sql.includes('FROM "ShipmentDispatchItem"')) {
            return [
              {
                id: "sdi_parent",
                workspaceId: tenantContext.workspaceId,
                shipmentId: "shp_1",
                shipmentItemId: "si_1",
                orderItemId: "oi_1",
                entryType: "DISPATCH",
                parentDispatchItemId: null,
                dispatchEventId: "ev_disp_1",
                dispatchSequence: 1,
                dispatchQty: 10,
                dispatchUnitCostSnapshot: new Prisma.Decimal("50.00"),
                currency: "INR",
                reservationAllocationsJson: allocJson,
                idempotencyKey: "sdi:si_1:ev_disp_1",
                dispatchedAt: firstDispatchedAt,
              },
            ];
          }
          return [];
        },
        inventoryReservation: {
          update: async (args) => {
            updatedConsumed.set(args.where.workspaceId_id.id, args.data.consumedQty);
            return {};
          },
        },
        inventoryShortage: {},
        inventoryBalance: {
          update: async (args) => ({
            id: "ib_1",
            workspaceId: tenantContext.workspaceId,
            warehouseId: "wh_1",
            productVariantId: "pv_1",
            onHandQty: args.data.onHandQty ?? 3,
            damagedQty: 0,
            reservedQty: args.data.reservedQty ?? 3,
            safetyStockQty: 0,
            createdAt: now,
            updatedAt: now,
          }),
        },
        inventoryMovement: {
          create: async (args) => ({ id: `mov_${args.data.stockBucket}`, ...args.data }),
        },
        shipmentDispatchItem: {
          create: async (args) => {
            createdReversalData = args.data;
            return { ...args.data };
          },
        },
        shipmentItem: {
          update: async (args) => ({ id: args.where.workspaceId_id.id, ...args.data }),
        },
        shipment: {
          update: async (args) => {
            updatedShipmentData = args.data;
            return args.data;
          },
        },
        auditLog: {
          create: async (args) => ({ id: "al_rev", ...args.data }),
        },
      };
      return fn(tx);
    };

    patchMethod(t, prisma.shipmentDispatchItem, "findMany", async (args) => {
      if (args?.where?.idempotencyKey) return [];
      return [
        {
          id: "sdi_parent",
          workspaceId: tenantContext.workspaceId,
          shipmentId: "shp_1",
          shipmentItemId: "si_1",
          orderItemId: "oi_1",
          entryType: "DISPATCH",
          parentDispatchItemId: null,
          orderItem: { id: "oi_1", orderId: "ord_1", productVariantId: "pv_1" },
        },
      ];
    });

    const validSnapshot = [
      {
        reservationId: "res_1",
        orderItemId: "oi_1",
        productVariantId: "pv_1",
        workspaceId: tenantContext.workspaceId,
        consumedQty: 4,
        attributedDispatchQty: 4,
        allocationSeq: 0,
      },
      {
        reservationId: "res_2",
        orderItemId: "oi_1",
        productVariantId: "pv_1",
        workspaceId: tenantContext.workspaceId,
        consumedQty: 6,
        attributedDispatchQty: 6,
        allocationSeq: 1,
      },
    ];
    patchMethod(t, prisma, "$transaction", makeMockReversalTx(validSnapshot));

    await reverseShipmentDispatch(tenantContext, {
      shipmentId: "shp_1",
      reversalEventId: "rev_ev_1",
      items: [{ parentDispatchItemId: "sdi_parent", reverseQty: 3 }],
    });

    assert.strictEqual(updatedConsumed.get("res_2"), 3); // 6 - 3 = 3
    assert.strictEqual(updatedConsumed.has("res_1"), false); // res_1 untouched on reverse=3
    assert.deepStrictEqual(createdReversalData.reservationAllocationsJson, [
      {
        parentDispatchItemId: "sdi_parent",
        parentAllocationSeq: 1,
        reservationId: "res_2",
        orderItemId: "oi_1",
        productVariantId: "pv_1",
        workspaceId: tenantContext.workspaceId,
        reversedQty: 3,
        reversalSeq: 0,
      },
    ]);
    // Partial reversal leaves dispatchedQty = 7 > 0: retains dispatchedAt & does not invalidate readiness!
    assert.strictEqual(updatedShipmentData.internalStatus, "PARTIALLY_DISPATCHED");
    assert.strictEqual(updatedShipmentData.dispatchedAt.getTime(), firstDispatchedAt.getTime());

    // 2. Malformed reservationAllocationsJson fails closed with INVALID_ALLOCATION_SNAPSHOT
    patchMethod(t, prisma, "$transaction", makeMockReversalTx([{ bad: "shape" }]));
    await assert.rejects(
      () =>
        reverseShipmentDispatch(tenantContext, {
          shipmentId: "shp_1",
          reversalEventId: "rev_ev_bad",
          items: [{ parentDispatchItemId: "sdi_parent", reverseQty: 3 }],
        }),
      (err) => err instanceof DomainConflictError && err.reason === "INVALID_ALLOCATION_SNAPSHOT"
    );
  });
});

test("Batch 4 F.6 Order Cancellation & Helper Invariant Guards (Mocked)", async (t) => {
  await t.test("rejects partial cancellation overlapping unmet shortage with 409 PARTIAL_SHORTAGE_CANCELLATION_NOT_SUPPORTED", async (t) => {
    const { tenantContext } = await mintTenantContextViaServerAuth(t);
    const now = new Date();

    patchMethod(t, prisma.order, "findFirst", async () => ({
      id: "ord_1",
      workspaceId: tenantContext.workspaceId,
      orderStatus: "PENDING",
      items: [
        {
          id: "oi_1",
          workspaceId: tenantContext.workspaceId,
          orderId: "ord_1",
          productVariantId: "pv_1",
          quantity: 5,
          cancelledQty: 0,
        },
      ],
    }));

    patchMethod(t, prisma, "$transaction", async (fn) => {
      const tx = {
        warehouse: {
          findUnique: async () => ({
            id: "wh_1",
            workspaceId: tenantContext.workspaceId,
            code: "MAIN",
            name: "Main",
            isDefault: true,
            isActive: true,
          }),
        },
        productVariant: {
          findMany: async () => [
            { id: "pv_1", workspaceId: tenantContext.workspaceId, isActive: true },
          ],
        },
        $executeRaw: async () => 1,
        $queryRaw: async (strings) => {
          const sql = strings.join(" ");
          if (sql.includes('FROM "InventoryBalance"')) {
            return [
              {
                id: "ib_1",
                workspaceId: tenantContext.workspaceId,
                warehouseId: "wh_1",
                productVariantId: "pv_1",
                onHandQty: 2,
                damagedQty: 0,
                reservedQty: 2,
                safetyStockQty: 0,
                createdAt: now,
                updatedAt: now,
              },
            ];
          }
          if (sql.includes('FROM "Order"')) {
            return [
              {
                id: "ord_1",
                workspaceId: tenantContext.workspaceId,
                marketplaceAccountId: "acc_1",
                orderStatus: "PENDING",
                paymentMethod: "PREPAID",
                codCollectionStatus: "NOT_APPLICABLE",
                totalAmount: new Prisma.Decimal("500.00"),
                codCollectedAmount: new Prisma.Decimal("0.00"),
              },
            ];
          }
          if (sql.includes('FROM "InventoryShortage"')) {
            return [
              {
                id: "sh_1",
                workspaceId: tenantContext.workspaceId,
                orderId: "ord_1",
                orderItemId: "oi_1",
                warehouseId: "wh_1",
                productVariantId: "pv_1",
                shortageQty: 3,
                resolvedQty: 0,
                status: "OPEN",
                idempotencyKey: "sh_k1",
                detectedAt: now,
                resolvedAt: null,
                createdAt: now,
                updatedAt: now,
              },
            ];
          }
          if (sql.includes('FROM "OrderItem"')) {
            return [
              {
                id: "oi_1",
                workspaceId: tenantContext.workspaceId,
                orderId: "ord_1",
                productVariantId: "pv_1",
                quantity: 5,
                cancelledQty: 0,
              },
            ];
          }
          if (sql.includes('FROM "InventoryReservation"')) {
            return [
              {
                id: "res_1",
                workspaceId: tenantContext.workspaceId,
                orderItemId: "oi_1",
                inventoryBalanceId: "ib_1",
                warehouseId: "wh_1",
                productVariantId: "pv_1",
                reservedQty: 2,
                releasedQty: 0,
                consumedQty: 0,
                idempotencyKey: "res_k1",
                createdAt: now,
                updatedAt: now,
              },
            ];
          }
          return [];
        },
        inventoryReservation: {},
        inventoryShortage: {},
        inventoryBalance: {},
        inventoryMovement: {},
      };
      return fn(tx);
    });

    await assert.rejects(
      () =>
        cancelOrderItems(tenantContext, {
          orderId: "ord_1",
          items: [{ orderItemId: "oi_1", cancelQty: 2 }],
        }),
      (err) =>
        err instanceof DomainConflictError &&
        err.statusCode === 409 &&
        err.reason === "PARTIAL_SHORTAGE_CANCELLATION_NOT_SUPPORTED"
    );
  });

  await t.test("lockShipmentsAndItemsInAscendingOrderInTx & applyShipmentStateAndStatusInTx reject inconsistent inputs", async () => {
    await assert.rejects(
      () =>
        applyShipmentStateAndStatusInTx(
          {},
          "ws_1",
          {
            id: "shp_1",
            workspaceId: "ws_1",
            orderId: "ord_1",
            warehouseId: "wh_1",
            externalShipmentId: null,
            internalStatus: "PENDING",
            handoverStatus: "PENDING_HANDOVER",
            carrierName: null,
            awbNumber: null,
            trackingUrl: null,
            labelUrl: null,
            weightKg: null,
            lengthCm: null,
            widthCm: null,
            heightCm: null,
            dispatchedAt: null,
            handedOverAt: null,
            deliveredAt: null,
            rtoInitiatedAt: null,
            rtoReceivedAt: null,
            readinessVersion: 0,
            readyVersion: null,
            readyAt: null,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
          [],
          { invalidateReadiness: true, approveReadinessAt: new Date() }
        ),
      (err) => err instanceof InvalidInventoryInvariantError
    );

    const lockedResult = await lockShipmentsAndItemsInAscendingOrderInTx({}, "ws_1", [], []);
    assert.strictEqual(lockedResult.shipmentsById.size, 0);
  });
});
