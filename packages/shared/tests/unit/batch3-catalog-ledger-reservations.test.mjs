import test from "node:test";
import assert from "node:assert/strict";
import { Prisma } from "@prisma/client";
import * as dbModule from "@oms/database";
import { applyLockedBucketMovementInTx } from "../../../database/dist/services/inventory-ledger.service.js";
import {
  lockOrderItemsInAscendingOrderInTx,
  lockOrderItemShortagesInTx,
  releaseOrderItemReservationsInTx,
  consumeOrderItemReservationsInTx,
  cancelInventoryShortageInTx,
} from "../../../database/dist/services/inventory-reservation.service.js";
import {
  createProductSchema,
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
  DomainValidationError,
  InsufficientInventoryError,
  InvalidInventoryInvariantError,
  IdempotencyConflictError,
  computeSellableQty,
  computeInternalReservableQty,
  computeMarketplaceAvailableQty,
  toInventoryBalanceSummary,
  createProduct,
  createProductVariant,
  updateVariantCost,
  importOpeningStock,
  recordManualStockAdjustment,
  recordDamageWriteoff,
  reconcileInventoryBalance,
  reserveInventoryForOrderItem,
  reserveInventoryForOrderItemsBatch,
  releaseOrderItemReservations,
  consumeOrderItemReservations,
  cancelInventoryShortage,
} = dbModule;

function patchMethod(t, target, methodName, replacement) {
  const original = target[methodName];
  assert.strictEqual(typeof original, "function", `Expected method ${methodName}`);
  target[methodName] = replacement;
  t.after(() => {
    target[methodName] = original;
  });
}

test("Batch 3 Pure Inventory & Safety-Stock Formulas (§5.1 & §6)", async (t) => {
  await t.test("computes sellableQty, internalReservableQty (excluding safetyStock), and marketplaceAvailableQty (subtracting safetyStock)", () => {
    // §5.1 Worked Example 1: onHand=10, damaged=0, reserved=0, safety=2 -> sellable=10, internalReservable=10, available=8
    const ex1 = toInventoryBalanceSummary({
      onHandQty: 10,
      damagedQty: 0,
      reservedQty: 0,
      safetyStockQty: 2,
    });
    assert.strictEqual(ex1.sellableQty, 10);
    assert.strictEqual(ex1.internalReservableQty, 10);
    assert.strictEqual(ex1.marketplaceAvailableQty, 8);

    // §5.1 Example 3/4 + §6: safetyStock=9 > sellable=6 -> marketplaceAvailable clamps to 0 while internalReservable stays 6 - reserved
    const protectedStock = {
      onHandQty: 8,
      damagedQty: 2,
      reservedQty: 1,
      safetyStockQty: 9,
    };
    assert.strictEqual(computeSellableQty(protectedStock), 6);
    assert.strictEqual(computeInternalReservableQty(protectedStock), 5);
    assert.strictEqual(computeMarketplaceAvailableQty(protectedStock), 0);

    // §5.1 Example 6 & 7: newly arrived damaged (+1 ON_HAND, +1 DAMAGED) keeps sellable unchanged; shelf damaged (+1 DAMAGED) drops sellable by 1
    assert.strictEqual(computeSellableQty({ onHandQty: 18, damagedQty: 1, reservedQty: 0, safetyStockQty: 0 }), 17);
    assert.strictEqual(computeSellableQty({ onHandQty: 18, damagedQty: 2, reservedQty: 0, safetyStockQty: 0 }), 16);
  });
});

test("Batch 3 Shared DTO Validation, Export Boundaries & Tenant Context Guards (Offline)", async (t) => {
  await t.test("rejects spoofed tenant fields, invalid gstRate, negative MRP/cost, zero movement deltas, and invalid batch payloads before DB writes", async (t) => {
    const { tenantContext } = await mintTenantContextViaServerAuth(t);
    let txCalls = 0;
    patchMethod(t, prisma, "$transaction", async () => {
      txCalls += 1;
      throw new Error("Validation must fail before $transaction");
    });

    await assert.rejects(
      () =>
        createProduct(tenantContext, {
          title: "Cotton Saree",
          workspaceId: "ws_spoof",
        }),
      (err) => err instanceof DomainValidationError
    );

    // Declared `status` on Product DTO is accepted cleanly while unknown fields remain rejected
    const validProduct = await validateStrictDto(createProductSchema, {
      title: "Cotton Saree",
      gstRate: "12.50",
      status: "DRAFT",
    });
    assert.strictEqual(validProduct.status, "DRAFT");

    await assert.rejects(
      () => createProduct(tenantContext, { title: "Bad GST", gstRate: "100.01" }),
      (err) => err instanceof DomainValidationError
    );

    await assert.rejects(
      () =>
        createProduct(tenantContext, {
          title: "Unknown Extra",
          unexpectedHackField: true,
        }),
      (err) => err instanceof DomainValidationError
    );

    await assert.rejects(
      () =>
        createProductVariant(tenantContext, {
          productId: "prod_1",
          internalSku: "SKU-1",
          mrp: "-5.00",
        }),
      (err) => err instanceof DomainValidationError
    );

    await assert.rejects(
      () =>
        updateVariantCost(tenantContext, {
          variantId: "var_1",
          costPrice: "10.123",
        }),
      (err) => err instanceof DomainValidationError
    );

    await assert.rejects(
      () =>
        recordManualStockAdjustment(tenantContext, {
          productVariantId: "var_1",
          qtyDelta: 0,
          idempotencyKey: "mov:adj:ws1:var1:k1",
        }),
      (err) => err instanceof DomainValidationError
    );

    await assert.rejects(
      () =>
        importOpeningStock(tenantContext, {
          productVariantId: "var_1",
          onHandQty: 0,
          idempotencyKey: "mov:open:ws1:var1:k1",
        }),
      (err) => err instanceof DomainValidationError
    );

    await assert.rejects(
      () => cancelInventoryShortage(tenantContext, { reason: "missing ids" }),
      (err) => err instanceof DomainValidationError
    );

    await assert.rejects(
      () =>
        reserveInventoryForOrderItemsBatch(tenantContext, {
          items: [
            {
              orderItemId: "oi_1",
              requestedQty: 2,
              workspaceId: "ws_nested_spoof",
            },
          ],
        }),
      (err) => err instanceof DomainValidationError
    );

    await assert.rejects(
      () =>
        reserveInventoryForOrderItemsBatch(tenantContext, {
          items: [
            {
              orderItemId: "oi_1",
              requestedQty: 2,
              unknownNestedAttr: "x",
            },
          ],
        }),
      (err) => err instanceof DomainValidationError
    );

    assert.strictEqual(txCalls, 0, "Invalid DTOs must fail before opening DB transactions");
  });

  await t.test("rejects null, forged frozen TenantContext, and PlatformAdminContext across Batch 3 services and internal applyLockedBucketMovementInTx", async (t) => {
    const forgedFrozen = Object.freeze({
      kind: "TENANT",
      workspaceId: "ws_1",
      actorId: "usr_1",
      source: "SESSION",
    });
    const { platformAdminContext } = await mintPlatformAdminContextViaServerAuth(t);
    const fakeTx = {};
    const fakeLockedBalance = {
      id: "ib_1",
      workspaceId: "ws_1",
      warehouseId: "wh_1",
      productVariantId: "var_1",
      onHandQty: 10,
      damagedQty: 0,
      reservedQty: 0,
      safetyStockQty: 0,
    };

    for (const badCtx of [null, undefined, forgedFrozen, platformAdminContext]) {
      await assert.rejects(
        () => createProduct(badCtx, { title: "Blocked" }),
        (err) => err instanceof ContextAuthorizationError
      );
      await assert.rejects(
        () =>
          importOpeningStock(badCtx, {
            productVariantId: "var_1",
            onHandQty: 5,
            idempotencyKey: "mov:open:blocked:1",
          }),
        (err) => err instanceof ContextAuthorizationError
      );
      await assert.rejects(
        () =>
          reserveInventoryForOrderItem(badCtx, {
            orderItemId: "oi_1",
            requestedQty: 1,
          }),
        (err) => err instanceof ContextAuthorizationError
      );
      await assert.rejects(
        () =>
          applyLockedBucketMovementInTx(fakeTx, badCtx, fakeLockedBalance, {
            warehouseId: "wh_1",
            productVariantId: "var_1",
            stockBucket: "ON_HAND",
            qtyDelta: 1,
            sourceEventType: "MANUAL_ADJUSTMENT",
            sourceEntityType: "Test",
            sourceEntityId: "var_1",
            sourceEventId: "evt_1",
            idempotencyKey: "mov:blocked:internal:1",
          }),
        (err) => err instanceof ContextAuthorizationError
      );
    }
  });

  await t.test("enforces public export boundary on @oms/database (public methods exposed, internal tx helpers & generic mutators blocked)", async () => {
    const exportedNames = Object.keys(dbModule);

    const expectedPublicMethods = [
      "ensureWorkspaceWarehouse",
      "getWorkspaceWarehouse",
      "createProduct",
      "updateProduct",
      "getProductById",
      "listProducts",
      "createProductVariant",
      "updateProductVariant",
      "getProductVariantById",
      "listProductVariants",
      "updateVariantCost",
      "getActiveVariantCost",
      "listVariantCostHistory",
      "upsertMarketplaceListing",
      "mapMarketplaceListing",
      "listMarketplaceListings",
      "computeSellableQty",
      "computeInternalReservableQty",
      "computeMarketplaceAvailableQty",
      "toInventoryBalanceSummary",
      "ensureInventoryBalance",
      "importOpeningStock",
      "recordStockReceipt",
      "recordManualStockAdjustment",
      "recordDamageCorrection",
      "recordDamageWriteoff",
      "adjustSafetyStock",
      "getInventoryBalance",
      "listInventoryMovements",
      "reconcileInventoryBalance",
      "reserveInventoryForOrderItem",
      "reserveInventoryForOrderItemsBatch",
      "releaseOrderItemReservations",
      "consumeOrderItemReservations",
      "resolveShortagesFifo",
      "cancelInventoryShortage",
      "listOrderItemReservations",
      "listVariantShortages",
    ];
    for (const name of expectedPublicMethods) {
      assert.strictEqual(typeof dbModule[name], "function", `Expected public Batch 3 export missing: ${name}`);
    }

    const forbiddenInternalAndMutatorExports = [
      "applyLockedBucketMovementInTx",
      "ensureAndLockInventoryBalancesInTx",
      "ensureAndLockInventoryBalanceInTx",
      "assertWorkspaceVariantsExistInTx",
      "findEquivalentMovementInActiveTx",
      "buildDualMovementIdempotencyHelper",
      "resolveWorkspaceWarehouseInTx",
      "lockOrderItemsInAscendingOrderInTx",
      "lockOrderItemShortagesInTx",
      "releaseOrderItemReservationsInTx",
      "consumeOrderItemReservationsInTx",
      "cancelInventoryShortageInTx",
      "recordServiceAuditEvent",
      "validateServiceDto",
      "translateServiceError",
      "requireServiceTenantContext",
      "requireNonEmptyId",
      "updateInventoryMovement",
      "deleteInventoryMovement",
      "updateInventoryBalance",
      "setInventoryBalance",
      "deleteInventoryReservation",
      "updateProductCostHistory",
      "deleteProductCostHistory",
    ];
    for (const name of forbiddenInternalAndMutatorExports) {
      assert.strictEqual(exportedNames.includes(name), false, `Forbidden internal/mutator helper exposed on @oms/database: ${name}`);
    }

    await assert.rejects(
      () => import("@oms/database/services/inventory-ledger.service.js"),
      (err) => err?.code === "ERR_PACKAGE_PATH_NOT_EXPORTED"
    );
    await assert.rejects(
      () => import("@oms/database/dist/services/inventory-ledger.service.js"),
      (err) => err?.code === "ERR_PACKAGE_PATH_NOT_EXPORTED"
    );
    await assert.rejects(
      () => import("@oms/database/services/inventory-reservation.service.js"),
      (err) => err?.code === "ERR_PACKAGE_PATH_NOT_EXPORTED"
    );
    await assert.rejects(
      () => import("@oms/database/dist/services/inventory-reservation.service.js"),
      (err) => err?.code === "ERR_PACKAGE_PATH_NOT_EXPORTED"
    );
  });
});

test("Batch 3 Mocked Transaction Reconciliation, Writeoff, and P2002 Out-of-Tx Recovery", async (t) => {
  await t.test("reconcileInventoryBalance reports bucket discrepancies and negative sums without mutating records", async (t) => {
    const { tenantContext } = await mintTenantContextViaServerAuth(t);
    let mutationCalled = false;

    patchMethod(t, prisma.warehouse, "findUnique", async () => ({ id: "wh_1", workspaceId: "ws_1" }));
    patchMethod(t, prisma.productVariant, "findFirst", async () => ({ id: "var_1" }));
    patchMethod(t, prisma.inventoryBalance, "findUnique", async () => ({
      id: "ib_1",
      workspaceId: "ws_1",
      warehouseId: "wh_1",
      productVariantId: "var_1",
      onHandQty: 12,
      damagedQty: 3,
      reservedQty: 4,
      safetyStockQty: 2,
    }));
    patchMethod(t, prisma.inventoryMovement, "groupBy", async () => [
      { stockBucket: "ON_HAND", _sum: { qtyDelta: 10 } },
      { stockBucket: "DAMAGED", _sum: { qtyDelta: -1 } },
      { stockBucket: "RESERVED", _sum: { qtyDelta: 4 } },
      { stockBucket: "SAFETY_STOCK", _sum: { qtyDelta: 2 } },
    ]);
    patchMethod(t, prisma.inventoryMovement, "updateMany", async () => {
      mutationCalled = true;
      return { count: 0 };
    });
    patchMethod(t, prisma.inventoryBalance, "updateMany", async () => {
      mutationCalled = true;
      return { count: 0 };
    });

    const report = await reconcileInventoryBalance(tenantContext, { productVariantId: "var_1" });
    assert.strictEqual(mutationCalled, false, "Reconciliation must be strictly read-only");
    assert.strictEqual(report.isReconciled, false);
    assert.ok(report.discrepancies.some((d) => d.includes("ON_HAND")));
    assert.ok(report.discrepancies.some((d) => d.includes("Negative ledger sum detected for DAMAGED")));
  });

  await t.test("recordDamageWriteoff enforces DAMAGED <= ON_HAND and rolls back when audit insert aborts", async (t) => {
    const { tenantContext } = await mintTenantContextViaServerAuth(t);
    let committedOnHand = 5;
    let committedDamaged = 2;
    let abortsSeen = 0;

    patchMethod(t, prisma, "$transaction", async (fn) => {
      let stagedOnHand = committedOnHand;
      let stagedDamaged = committedDamaged;
      let aborted = false;

      const fakeTx = {
        warehouse: {
          findUnique: async () => ({
            id: "wh_1",
            workspaceId: "ws_1",
            code: "MAIN",
            name: "Main",
            isDefault: true,
            isActive: true,
          }),
        },
        productVariant: {
          findMany: async () => [{ id: "var_1", workspaceId: "ws_1", isActive: true }],
        },
        $executeRaw: async () => 1,
        $queryRaw: async () => [
          {
            id: "ib_1",
            workspaceId: "ws_1",
            warehouseId: "wh_1",
            productVariantId: "var_1",
            onHandQty: stagedOnHand,
            damagedQty: stagedDamaged,
            reservedQty: 0,
            safetyStockQty: 0,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ],
        inventoryBalance: {
          update: async ({ data }) => {
            if (aborted) throw Object.assign(new Error("25P02 aborted"), { code: "25P02" });
            stagedOnHand = data.onHandQty;
            stagedDamaged = data.damagedQty;
            return {
              id: "ib_1",
              workspaceId: "ws_1",
              warehouseId: "wh_1",
              productVariantId: "var_1",
              onHandQty: stagedOnHand,
              damagedQty: stagedDamaged,
              reservedQty: data.reservedQty,
              safetyStockQty: data.safetyStockQty,
              createdAt: new Date(),
              updatedAt: new Date(),
            };
          },
        },
        inventoryMovement: {
          findUnique: async () => null,
          create: async ({ data }) => ({
            id: `mov_${data.stockBucket}`,
            ...data,
            createdAt: new Date(),
          }),
        },
        auditLog: {
          create: async () => {
            aborted = true;
            abortsSeen += 1;
            throw new Error("Simulated strict audit failure");
          },
        },
      };

      return await fn(fakeTx);
    });

    // Writeoff > damagedQty rejected before audit without mutating state
    await assert.rejects(
      () =>
        recordDamageWriteoff(tenantContext, {
          productVariantId: "var_1",
          qty: 3,
          idempotencyKey: "mov:wo:ws1:var1:1",
        }),
      (err) => err instanceof InvalidInventoryInvariantError
    );
    assert.strictEqual(committedOnHand, 5);
    assert.strictEqual(committedDamaged, 2);

    // Valid writeoff quantity fails cleanly when audit throws -> rollback leaves committed state unchanged
    await assert.rejects(() =>
      recordDamageWriteoff(tenantContext, {
        productVariantId: "var_1",
        qty: 2,
        idempotencyKey: "mov:wo:ws1:var1:2",
      })
    );
    assert.strictEqual(abortsSeen, 1);
    assert.strictEqual(committedOnHand, 5);
    assert.strictEqual(committedDamaged, 2);
  });

  await t.test("importOpeningStock recovers idempotently outside aborted P2002 tx and throws 409 on mismatched safetyStockQty", async (t) => {
    const { tenantContext } = await mintTenantContextViaServerAuth(t);
    let queriesDuringAbortedTx = 0;
    let p2002ThrownCount = 0;

    patchMethod(t, prisma, "$transaction", async (fn) => {
      let txAborted = false;
      const fakeTx = {
        warehouse: {
          findUnique: async () => ({
            id: "wh_1",
            workspaceId: "ws_1",
            code: "MAIN",
            name: "Main",
            isDefault: true,
            isActive: true,
          }),
        },
        productVariant: {
          findMany: async () => [{ id: "var_1", workspaceId: "ws_1", isActive: true }],
        },
        $executeRaw: async () => 1,
        $queryRaw: async () => [
          {
            id: "ib_1",
            workspaceId: "ws_1",
            warehouseId: "wh_1",
            productVariantId: "var_1",
            onHandQty: 0,
            damagedQty: 0,
            reservedQty: 0,
            safetyStockQty: 0,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ],
        inventoryBalance: {
          update: async ({ data }) => ({
            id: "ib_1",
            workspaceId: "ws_1",
            warehouseId: "wh_1",
            productVariantId: "var_1",
            onHandQty: data.onHandQty,
            damagedQty: data.damagedQty,
            reservedQty: data.reservedQty,
            safetyStockQty: data.safetyStockQty,
            createdAt: new Date(),
            updatedAt: new Date(),
          }),
        },
        inventoryMovement: {
          findUnique: async () => {
            if (txAborted) queriesDuringAbortedTx += 1;
            return null;
          },
          create: async () => {
            if (txAborted) queriesDuringAbortedTx += 1;
            txAborted = true;
            p2002ThrownCount += 1;
            const p2002 = new Error("Unique constraint failed");
            p2002.code = "P2002";
            p2002.meta = { modelName: "InventoryMovement", target: ["idempotencyKey"] };
            throw p2002;
          },
        },
        auditLog: {
          create: async () => {
            if (txAborted) queriesDuringAbortedTx += 1;
            return {};
          },
        },
      };
      return await fn(fakeTx);
    });

    patchMethod(t, prisma.inventoryMovement, "findUnique", async ({ where }) => {
      if (where.idempotencyKey === "mov:open:ws1:var1:b1") {
        return {
          id: "mov_existing_1",
          workspaceId: "ws_1",
          warehouseId: "wh_1",
          productVariantId: "var_1",
          stockBucket: "ON_HAND",
          qtyDelta: 10,
          beforeQty: 0,
          afterQty: 10,
          sourceEventType: "OPENING_STOCK",
          sourceEntityType: "OpeningStockImport",
          sourceEntityId: "var_1",
          sourceEventId: "mov:open:ws1:var1:b1",
          idempotencyKey: "mov:open:ws1:var1:b1",
          actorId: "usr_owner_1",
          createdAt: new Date(),
        };
      }
      if (where.idempotencyKey === "mov:open:ws1:var1:b1:safety_stock") {
        return {
          id: "mov_existing_safety",
          workspaceId: "ws_1",
          warehouseId: "wh_1",
          productVariantId: "var_1",
          stockBucket: "SAFETY_STOCK",
          qtyDelta: 2,
          beforeQty: 0,
          afterQty: 2,
          sourceEventType: "SAFETY_STOCK_ADJUSTMENT",
          sourceEntityType: "OpeningStockImport",
          sourceEntityId: "var_1",
          sourceEventId: "mov:open:ws1:var1:b1",
          idempotencyKey: "mov:open:ws1:var1:b1:safety_stock",
          actorId: "usr_owner_1",
          createdAt: new Date(),
        };
      }
      return null;
    });

    patchMethod(t, prisma.inventoryBalance, "findUnique", async () => ({
      id: "ib_1",
      workspaceId: "ws_1",
      warehouseId: "wh_1",
      productVariantId: "var_1",
      onHandQty: 10,
      damagedQty: 0,
      reservedQty: 0,
      safetyStockQty: 2,
    }));

    const replay = await importOpeningStock(tenantContext, {
      productVariantId: "var_1",
      onHandQty: 10,
      safetyStockQty: 2,
      idempotencyKey: "mov:open:ws1:var1:b1",
    });
    assert.strictEqual(p2002ThrownCount, 1);
    assert.strictEqual(replay.idempotent, true);
    assert.strictEqual(replay.openingMovement.id, "mov_existing_1");
    assert.strictEqual(queriesDuringAbortedTx, 0);

    // Same idempotencyKey with altered safetyStockQty must throw 409 IdempotencyConflictError
    await assert.rejects(
      () =>
        importOpeningStock(tenantContext, {
          productVariantId: "var_1",
          onHandQty: 10,
          safetyStockQty: 4,
          idempotencyKey: "mov:open:ws1:var1:b1",
        }),
      (err) => err instanceof IdempotencyConflictError && err.statusCode === 409
    );
  });

  await t.test("importOpeningStock enforces full canonical companion movement equivalence across all 10 failure/zero/match cases", async (t) => {
    const { tenantContext } = await mintTenantContextViaServerAuth(t);
    const key = "mov:open:ws1:var1:fullcheck";
    const basePrimary = {
      id: "mov_open_base",
      workspaceId: "ws_1",
      warehouseId: "wh_1",
      productVariantId: "var_1",
      stockBucket: "ON_HAND",
      qtyDelta: 10,
      beforeQty: 0,
      afterQty: 10,
      sourceEventType: "OPENING_STOCK",
      sourceEntityType: "OpeningStockImport",
      sourceEntityId: "var_1",
      sourceEventId: key,
      idempotencyKey: key,
      actorId: "usr_owner_1",
      createdAt: new Date(),
    };
    const baseCompanion = {
      id: "mov_safe_base",
      workspaceId: "ws_1",
      warehouseId: "wh_1",
      productVariantId: "var_1",
      stockBucket: "SAFETY_STOCK",
      qtyDelta: 2,
      beforeQty: 0,
      afterQty: 2,
      sourceEventType: "SAFETY_STOCK_ADJUSTMENT",
      sourceEntityType: "OpeningStockImport",
      sourceEntityId: "var_1",
      sourceEventId: key,
      idempotencyKey: `${key}:safety_stock`,
      actorId: "usr_owner_1",
      createdAt: new Date(),
    };

    let activePrimary = basePrimary;
    let activeCompanion = baseCompanion;
    let queriesDuringAbortedTx = 0;

    patchMethod(t, prisma, "$transaction", async (fn) => {
      let txAborted = false;
      const fakeTx = {
        warehouse: {
          findUnique: async () => ({
            id: "wh_1",
            workspaceId: "ws_1",
            code: "MAIN",
            name: "Main",
            isDefault: true,
            isActive: true,
          }),
        },
        productVariant: {
          findMany: async () => [{ id: "var_1", workspaceId: "ws_1", isActive: true }],
        },
        $executeRaw: async () => 1,
        $queryRaw: async () => [
          {
            id: "ib_1",
            workspaceId: "ws_1",
            warehouseId: "wh_1",
            productVariantId: "var_1",
            onHandQty: 0,
            damagedQty: 0,
            reservedQty: 0,
            safetyStockQty: 0,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ],
        inventoryBalance: {
          update: async ({ data }) => ({
            id: "ib_1",
            workspaceId: "ws_1",
            warehouseId: "wh_1",
            productVariantId: "var_1",
            onHandQty: data.onHandQty,
            damagedQty: data.damagedQty,
            reservedQty: data.reservedQty,
            safetyStockQty: data.safetyStockQty,
            createdAt: new Date(),
            updatedAt: new Date(),
          }),
        },
        inventoryMovement: {
          findUnique: async () => {
            if (txAborted) queriesDuringAbortedTx += 1;
            return null;
          },
          create: async () => {
            if (txAborted) queriesDuringAbortedTx += 1;
            txAborted = true;
            const p2002 = new Error("Unique constraint failed");
            p2002.code = "P2002";
            p2002.meta = { modelName: "InventoryMovement", target: ["idempotencyKey"] };
            throw p2002;
          },
        },
        auditLog: {
          create: async () => {
            if (txAborted) queriesDuringAbortedTx += 1;
            return {};
          },
        },
      };
      return await fn(fakeTx);
    });

    patchMethod(t, prisma.inventoryMovement, "findUnique", async ({ where }) => {
      if (where.idempotencyKey === key) return activePrimary;
      if (where.idempotencyKey === `${key}:safety_stock`) return activeCompanion;
      return null;
    });

    patchMethod(t, prisma.inventoryBalance, "findUnique", async () => ({
      id: "ib_1",
      workspaceId: "ws_1",
      warehouseId: "wh_1",
      productVariantId: "var_1",
      onHandQty: 10,
      damagedQty: 0,
      reservedQty: 0,
      safetyStockQty: activeCompanion ? activeCompanion.qtyDelta : 0,
    }));

    // 1. Exact matching primary + companion
    const exactMatch = await importOpeningStock(tenantContext, {
      productVariantId: "var_1",
      onHandQty: 10,
      safetyStockQty: 2,
      idempotencyKey: key,
    });
    assert.strictEqual(exactMatch.idempotent, true);
    assert.strictEqual(exactMatch.safetyStockMovement?.id, "mov_safe_base");

    // 2. Positive expected safetyStockQty with missing companion
    activeCompanion = null;
    await assert.rejects(
      () =>
        importOpeningStock(tenantContext, {
          productVariantId: "var_1",
          onHandQty: 10,
          safetyStockQty: 2,
          idempotencyKey: key,
        }),
      (err) => err instanceof IdempotencyConflictError && err.statusCode === 409
    );

    // 3-7. Companion field mismatches (workspace, warehouse, variant, bucket, sourceEventType, sourceEntityType, sourceEntityId, sourceEventId, qtyDelta)
    const corruptedCompanions = [
      { ...baseCompanion, workspaceId: "ws_other" },
      { ...baseCompanion, warehouseId: "wh_other" },
      { ...baseCompanion, productVariantId: "var_other" },
      { ...baseCompanion, stockBucket: "ON_HAND" },
      { ...baseCompanion, sourceEventType: "STOCK_RECEIPT" },
      { ...baseCompanion, sourceEntityType: "ManualAdjustment" },
      { ...baseCompanion, sourceEntityId: "var_other" },
      { ...baseCompanion, sourceEventId: "evt_other" },
      { ...baseCompanion, qtyDelta: 9 },
    ];
    for (const badComp of corruptedCompanions) {
      activeCompanion = badComp;
      await assert.rejects(
        () =>
          importOpeningStock(tenantContext, {
            productVariantId: "var_1",
            onHandQty: 10,
            safetyStockQty: 2,
            idempotencyKey: key,
          }),
        (err) => err instanceof IdempotencyConflictError && err.statusCode === 409
      );
    }

    // 8. Zero expected safetyStockQty with no companion succeeds idempotently
    activePrimary = basePrimary;
    activeCompanion = null;
    const zeroReplay = await importOpeningStock(tenantContext, {
      productVariantId: "var_1",
      onHandQty: 10,
      safetyStockQty: 0,
      idempotencyKey: key,
    });
    assert.strictEqual(zeroReplay.idempotent, true);
    assert.strictEqual(zeroReplay.safetyStockMovement, null);

    // 9. Zero expected safetyStockQty with unexpected unrelated companion (even with qtyDelta: 0) throws 409
    activeCompanion = {
      ...baseCompanion,
      stockBucket: "ON_HAND",
      sourceEventType: "STOCK_RECEIPT",
      qtyDelta: 0,
    };
    await assert.rejects(
      () =>
        importOpeningStock(tenantContext, {
          productVariantId: "var_1",
          onHandQty: 10,
          safetyStockQty: 0,
          idempotencyKey: key,
        }),
      (err) => err instanceof IdempotencyConflictError && err.statusCode === 409
    );

    // 10. Same idempotencyKey with changed onHandQty throws 409
    activeCompanion = baseCompanion;
    await assert.rejects(
      () =>
        importOpeningStock(tenantContext, {
          productVariantId: "var_1",
          onHandQty: 12,
          safetyStockQty: 2,
          idempotencyKey: key,
        }),
      (err) => err instanceof IdempotencyConflictError && err.statusCode === 409
    );

    assert.strictEqual(queriesDuringAbortedTx, 0);
  });
});

test("Batch 3 Stage 1 Hardening: B1 Internal Tx Composition, B2 Allocation Protection, B3 Zero-Stock & B4 Batch Idempotency (Offline)", async (t) => {
  await t.test("B1 rejects null, forged frozen, PlatformAdmin contexts and invalid tx clients on internal reservation helpers", async (t) => {
    const { tenantContext } = await mintTenantContextViaServerAuth(t);
    const { platformAdminContext } = await mintPlatformAdminContextViaServerAuth(t);
    const forgedFrozen = Object.freeze({
      kind: "TENANT",
      workspaceId: "ws_1",
      actorId: "usr_1",
      source: "SESSION",
    });

    const lockedBalance = {
      id: "ib_1",
      workspaceId: "ws_1",
      warehouseId: "wh_1",
      productVariantId: "var_1",
      onHandQty: 10,
      damagedQty: 0,
      reservedQty: 5,
      safetyStockQty: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const lockedOrderItem = {
      id: "oi_1",
      workspaceId: "ws_1",
      orderId: "ord_1",
      productVariantId: "var_1",
      quantity: 5,
      cancelledQty: 0,
    };
    const lockedShortage = {
      id: "sh_1",
      workspaceId: "ws_1",
      orderId: "ord_1",
      orderItemId: "oi_1",
      warehouseId: "wh_1",
      productVariantId: "var_1",
      shortageQty: 3,
      resolvedQty: 0,
      status: "OPEN",
      idempotencyKey: "shortage:oi_1",
      detectedAt: new Date(),
      resolvedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const minimalTx = {
      $queryRaw: async () => [],
      inventoryReservation: {},
      inventoryShortage: {},
      inventoryBalance: {},
      inventoryMovement: {},
    };

    for (const badCtx of [null, undefined, forgedFrozen, platformAdminContext]) {
      await assert.rejects(
        () => lockOrderItemsInAscendingOrderInTx(minimalTx, badCtx, ["oi_1"]),
        (err) => err instanceof ContextAuthorizationError
      );
      await assert.rejects(
        () => lockOrderItemShortagesInTx(minimalTx, badCtx, ["oi_1"]),
        (err) => err instanceof ContextAuthorizationError
      );
      await assert.rejects(
        () =>
          releaseOrderItemReservationsInTx(minimalTx, badCtx, lockedBalance, lockedOrderItem, {
            warehouseId: "wh_1",
            qty: 1,
            idempotencyKey: "mov:rel:badctx:1",
          }),
        (err) => err instanceof ContextAuthorizationError
      );
      await assert.rejects(
        () =>
          consumeOrderItemReservationsInTx(minimalTx, badCtx, lockedBalance, lockedOrderItem, {
            warehouseId: "wh_1",
            qty: 1,
            idempotencyKey: "mov:cons:badctx:1",
          }),
        (err) => err instanceof ContextAuthorizationError
      );
      await assert.rejects(
        () => cancelInventoryShortageInTx(minimalTx, badCtx, lockedShortage),
        (err) => err instanceof ContextAuthorizationError
      );
    }

    for (const badTx of [null, undefined, {}]) {
      await assert.rejects(
        () => lockOrderItemsInAscendingOrderInTx(badTx, tenantContext, ["oi_1"]),
        (err) => err instanceof DomainValidationError
      );
      await assert.rejects(
        () => lockOrderItemShortagesInTx(badTx, tenantContext, ["oi_1"]),
        (err) => err instanceof DomainValidationError
      );
      await assert.rejects(
        () =>
          releaseOrderItemReservationsInTx(badTx, tenantContext, lockedBalance, lockedOrderItem, {
            warehouseId: "wh_1",
            qty: 1,
            idempotencyKey: "mov:rel:badtx:1",
          }),
        (err) => err instanceof DomainValidationError
      );
      await assert.rejects(
        () =>
          consumeOrderItemReservationsInTx(badTx, tenantContext, lockedBalance, lockedOrderItem, {
            warehouseId: "wh_1",
            qty: 1,
            idempotencyKey: "mov:cons:badtx:1",
          }),
        (err) => err instanceof DomainValidationError
      );
      await assert.rejects(
        () => cancelInventoryShortageInTx(badTx, tenantContext, lockedShortage),
        (err) => err instanceof DomainValidationError
      );
    }

    // Cross-workspace entities fail closed even inside valid tx
    await assert.rejects(
      () =>
        cancelInventoryShortageInTx(minimalTx, tenantContext, {
          ...lockedShortage,
          workspaceId: "ws_other",
        }),
      (err) => err instanceof InvalidInventoryInvariantError
    );
    await assert.rejects(
      () =>
        cancelInventoryShortageInTx(minimalTx, tenantContext, {
          ...lockedShortage,
          status: "CANCELLED",
        }),
      (err) => err instanceof DomainConflictError && err.reason === "INVALID_SHORTAGE_TRANSITION"
    );
  });

  await t.test("B1 composes shortage cancellation and reservation release atomically in caller tx without nested commits", async (t) => {
    const { tenantContext } = await mintTenantContextViaServerAuth(t);

    let committedReservedQty = 6;
    let committedResReleased = 0;
    let committedShortageStatus = "OPEN";
    let auditWrites = 0;
    let nestedTxCount = 0;

    patchMethod(t, prisma, "$transaction", async (fn) => {
      nestedTxCount += 1;
      let stagedReservedQty = committedReservedQty;
      let stagedResReleased = committedResReleased;
      let stagedShortageStatus = committedShortageStatus;

      const fakeTx = {
        inventoryShortage: {
          update: async ({ data }) => {
            stagedShortageStatus = data.status;
            return {
              id: "sh_1",
              workspaceId: "ws_1",
              orderId: "ord_1",
              orderItemId: "oi_1",
              warehouseId: "wh_1",
              productVariantId: "var_1",
              shortageQty: 3,
              resolvedQty: 0,
              status: stagedShortageStatus,
              idempotencyKey: "sh:oi_1",
              detectedAt: new Date(),
              resolvedAt: null,
              createdAt: new Date(),
              updatedAt: new Date(),
            };
          },
        },
        inventoryReservation: {
          update: async ({ data }) => {
            stagedResReleased = data.releasedQty;
            return {
              id: "res_1",
              workspaceId: "ws_1",
              orderItemId: "oi_1",
              inventoryBalanceId: "ib_1",
              warehouseId: "wh_1",
              productVariantId: "var_1",
              reservedQty: 6,
              releasedQty: stagedResReleased,
              consumedQty: 0,
              idempotencyKey: "res:oi_1",
              createdAt: new Date(),
              updatedAt: new Date(),
            };
          },
        },
        inventoryBalance: {
          update: async ({ data }) => {
            stagedReservedQty = data.reservedQty;
            return {
              id: "ib_1",
              workspaceId: "ws_1",
              warehouseId: "wh_1",
              productVariantId: "var_1",
              onHandQty: 10,
              damagedQty: 0,
              reservedQty: stagedReservedQty,
              safetyStockQty: 0,
              createdAt: new Date(),
              updatedAt: new Date(),
            };
          },
        },
        inventoryMovement: {
          findUnique: async () => null,
          create: async ({ data }) => ({ id: "mov_rel_1", ...data, createdAt: new Date() }),
        },
        auditLog: {
          create: async () => {
            auditWrites += 1;
            return { id: `al_${auditWrites}` };
          },
        },
        $queryRaw: async (strings) => {
          const sqlText = Array.isArray(strings) ? strings.join(" ") : String(strings);
          if (sqlText.includes('FROM "InventoryReservation"')) {
            return [
              {
                id: "res_1",
                workspaceId: "ws_1",
                orderItemId: "oi_1",
                inventoryBalanceId: "ib_1",
                warehouseId: "wh_1",
                productVariantId: "var_1",
                reservedQty: 6,
                releasedQty: stagedResReleased,
                consumedQty: 0,
                idempotencyKey: "res:oi_1",
                createdAt: new Date(),
                updatedAt: new Date(),
              },
            ];
          }
          return [];
        },
      };

      const res = await fn(fakeTx);
      committedReservedQty = stagedReservedQty;
      committedResReleased = stagedResReleased;
      committedShortageStatus = stagedShortageStatus;
      return res;
    });

    const lockedBalance = {
      id: "ib_1",
      workspaceId: "ws_1",
      warehouseId: "wh_1",
      productVariantId: "var_1",
      onHandQty: 10,
      damagedQty: 0,
      reservedQty: 6,
      safetyStockQty: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const lockedOrderItem = {
      id: "oi_1",
      workspaceId: "ws_1",
      orderId: "ord_1",
      productVariantId: "var_1",
      quantity: 9,
      cancelledQty: 0,
    };
    const lockedShortage = {
      id: "sh_1",
      workspaceId: "ws_1",
      orderId: "ord_1",
      orderItemId: "oi_1",
      warehouseId: "wh_1",
      productVariantId: "var_1",
      shortageQty: 3,
      resolvedQty: 0,
      status: "OPEN",
      idempotencyKey: "sh:oi_1",
      detectedAt: new Date(),
      resolvedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    // Caller rollback after both internal mutations leaves zero committed state change
    await assert.rejects(() =>
      prisma.$transaction(async (tx) => {
        await cancelInventoryShortageInTx(tx, tenantContext, lockedShortage, {
          reason: "Order cancelled",
        });
        await releaseOrderItemReservationsInTx(tx, tenantContext, lockedBalance, lockedOrderItem, {
          warehouseId: "wh_1",
          qty: 6,
          idempotencyKey: "mov:rel:composed:rollback",
        });
        throw new Error("Simulated downstream failure forcing rollback");
      })
    );

    assert.strictEqual(nestedTxCount, 1, "Helpers must participate in caller tx without nested prisma.$transaction calls");
    assert.strictEqual(committedReservedQty, 6);
    assert.strictEqual(committedResReleased, 0);
    assert.strictEqual(committedShortageStatus, "OPEN");

    // Successful commit updates both cleanly in the same single transaction
    await prisma.$transaction(async (tx) => {
      await cancelInventoryShortageInTx(tx, tenantContext, lockedShortage, {
        reason: "Order cancelled",
      });
      await releaseOrderItemReservationsInTx(tx, tenantContext, lockedBalance, lockedOrderItem, {
        warehouseId: "wh_1",
        qty: 6,
        idempotencyKey: "mov:rel:composed:commit",
      });
    });

    assert.strictEqual(nestedTxCount, 2);
    assert.strictEqual(committedReservedQty, 0);
    assert.strictEqual(committedResReleased, 6);
    assert.strictEqual(committedShortageStatus, "CANCELLED");
  });

  await t.test("B2 protects ShipmentItem allocated quantities on release & consume, sorts Shipment locks ASC, and rolls back cleanly", async (t) => {
    const { tenantContext } = await mintTenantContextViaServerAuth(t);

    let reservedBucket = 10;
    let onHandBucket = 20;
    let resReleased = 0;
    let resConsumed = 0;
    const rawSqlLog = [];

    // 10 remaining reserved; Shipment 1 has allocated=4, cancelled=1, dispatched=1 (2 undispatched);
    // Shipment 2 has allocated=4, cancelled=0, dispatched=0 (4 undispatched) -> 6 protected, 4 free.
    let shipmentItemsState = [
      {
        id: "si_2",
        workspaceId: "ws_1",
        shipmentId: "ship_b",
        orderItemId: "oi_1",
        allocatedQty: 4,
        packedQty: 0,
        dispatchedQty: 0,
        cancelledQty: 0,
      },
      {
        id: "si_1",
        workspaceId: "ws_1",
        shipmentId: "ship_a",
        orderItemId: "oi_1",
        allocatedQty: 4,
        packedQty: 2,
        dispatchedQty: 1,
        cancelledQty: 1,
      },
    ];

    patchMethod(t, prisma.inventoryBalance, "findUnique", async () => ({
      id: "ib_1",
      workspaceId: "ws_1",
      warehouseId: "wh_1",
      productVariantId: "var_1",
      onHandQty: onHandBucket,
      damagedQty: 0,
      reservedQty: reservedBucket,
      safetyStockQty: 0,
    }));
    patchMethod(t, prisma.inventoryMovement, "findUnique", async () => null);

    patchMethod(t, prisma, "$transaction", async (fn) => {
      let stagedReserved = reservedBucket;
      let stagedOnHand = onHandBucket;
      let stagedReleased = resReleased;
      let stagedConsumed = resConsumed;

      const fakeTx = {
        warehouse: {
          findUnique: async () => ({
            id: "wh_1",
            workspaceId: "ws_1",
            code: "MAIN",
            name: "Main",
            isDefault: true,
            isActive: true,
          }),
        },
        orderItem: {
          findFirst: async () => ({ id: "oi_1", productVariantId: "var_1" }),
        },
        productVariant: {
          findMany: async () => [{ id: "var_1", workspaceId: "ws_1", isActive: true }],
        },
        $executeRaw: async () => 1,
        $queryRaw: async (strings, ...params) => {
          const sqlText = Array.isArray(strings) ? strings.join(" ") : String(strings);
          rawSqlLog.push({ sqlText: sqlText.replace(/\s+/g, " ").trim(), params });

          if (sqlText.includes('FROM "InventoryBalance"')) {
            return [
              {
                id: "ib_1",
                workspaceId: "ws_1",
                warehouseId: "wh_1",
                productVariantId: "var_1",
                onHandQty: stagedOnHand,
                damagedQty: 0,
                reservedQty: stagedReserved,
                safetyStockQty: 0,
                createdAt: new Date(),
                updatedAt: new Date(),
              },
            ];
          }
          if (sqlText.includes('FROM "OrderItem"')) {
            return [
              {
                id: "oi_1",
                workspaceId: "ws_1",
                orderId: "ord_1",
                productVariantId: "var_1",
                quantity: 11,
                cancelledQty: 0,
              },
            ];
          }
          if (sqlText.includes('FROM "InventoryReservation"')) {
            return [
              {
                id: "res_1",
                workspaceId: "ws_1",
                orderItemId: "oi_1",
                inventoryBalanceId: "ib_1",
                warehouseId: "wh_1",
                productVariantId: "var_1",
                reservedQty: 10,
                releasedQty: stagedReleased,
                consumedQty: stagedConsumed,
                idempotencyKey: "res:oi_1",
                createdAt: new Date(),
                updatedAt: new Date(),
              },
            ];
          }
          if (sqlText.includes('SELECT DISTINCT "shipmentId"')) {
            return shipmentItemsState.map((si) => ({ shipmentId: si.shipmentId }));
          }
          if (sqlText.includes('FROM "Shipment"')) {
            const ids = params[1];
            return [...ids]
              .sort()
              .map((id) => ({ id, workspaceId: "ws_1" }));
          }
          if (sqlText.includes('FROM "ShipmentItem"')) {
            return [...shipmentItemsState].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
          }
          return [];
        },
        inventoryShortage: {},
        inventoryReservation: {
          update: async ({ data }) => {
            if (typeof data.releasedQty === "number") stagedReleased = data.releasedQty;
            if (typeof data.consumedQty === "number") stagedConsumed = data.consumedQty;
            return {};
          },
        },
        inventoryBalance: {
          update: async ({ data }) => {
            stagedReserved = data.reservedQty;
            stagedOnHand = data.onHandQty;
            return {
              id: "ib_1",
              workspaceId: "ws_1",
              warehouseId: "wh_1",
              productVariantId: "var_1",
              onHandQty: stagedOnHand,
              damagedQty: 0,
              reservedQty: stagedReserved,
              safetyStockQty: 0,
              createdAt: new Date(),
              updatedAt: new Date(),
            };
          },
        },
        inventoryMovement: {
          findUnique: async () => null,
          create: async ({ data }) => ({
            id: `mov_${data.idempotencyKey}`,
            ...data,
            createdAt: new Date(),
          }),
        },
        auditLog: {
          create: async () => ({ id: "al_b2" }),
        },
      };

      const res = await fn(fakeTx);
      reservedBucket = stagedReserved;
      onHandBucket = stagedOnHand;
      resReleased = stagedReleased;
      resConsumed = stagedConsumed;
      return res;
    });

    // Attempting to release 5 when 6 are allocated on ShipmentItems fails closed with 409 SHIPMENT_ALLOCATION_CONFLICT
    await assert.rejects(
      () =>
        releaseOrderItemReservations(tenantContext, {
          orderItemId: "oi_1",
          qty: 5,
          idempotencyKey: "mov:rel:b2:blocked",
        }),
      (err) => err instanceof DomainConflictError && err.reason === "SHIPMENT_ALLOCATION_CONFLICT"
    );
    assert.strictEqual(reservedBucket, 10);
    assert.strictEqual(resReleased, 0);

    // Attempting to consume 5 when 6 are allocated also fails closed cleanly
    await assert.rejects(
      () =>
        consumeOrderItemReservations(tenantContext, {
          orderItemId: "oi_1",
          qty: 5,
          idempotencyKey: "mov:cons:b2:blocked",
        }),
      (err) => err instanceof DomainConflictError && err.reason === "SHIPMENT_ALLOCATION_CONFLICT"
    );
    assert.strictEqual(reservedBucket, 10);
    assert.strictEqual(onHandBucket, 20);
    assert.strictEqual(resConsumed, 0);

    // Verify Shipment (ORDER BY "id" ASC) precedes ShipmentItem (ORDER BY "id" ASC) with sorted shipmentIds
    const shipmentLockCall = rawSqlLog.find((c) => c.sqlText.includes('FROM "Shipment"'));
    const shipmentItemLockCall = rawSqlLog.find((c) =>
      c.sqlText.includes('FROM "ShipmentItem"') && c.sqlText.includes("FOR UPDATE")
    );
    assert.ok(shipmentLockCall && shipmentItemLockCall);
    assert.ok(shipmentLockCall.sqlText.includes('ORDER BY "id" ASC FOR UPDATE'));
    assert.ok(shipmentItemLockCall.sqlText.includes('ORDER BY "id" ASC FOR UPDATE'));
    assert.deepStrictEqual(shipmentLockCall.params[1], ["ship_a", "ship_b"]);
    assert.ok(
      rawSqlLog.indexOf(shipmentLockCall) < rawSqlLog.indexOf(shipmentItemLockCall),
      "Parent Shipment lock must always precede ShipmentItem lock"
    );

    // Over-release > total remaining (11 > 10) retains InsufficientInventoryError
    await assert.rejects(
      () =>
        releaseOrderItemReservations(tenantContext, {
          orderItemId: "oi_1",
          qty: 11,
          idempotencyKey: "mov:rel:b2:over",
        }),
      (err) => err instanceof InsufficientInventoryError && err.reason === "INSUFFICIENT_RESERVATION_TO_RELEASE"
    );

    // Releasing the exact 2 unallocated units then consuming the remaining 2 unallocated units succeeds
    const relOk = await releaseOrderItemReservations(tenantContext, {
      orderItemId: "oi_1",
      qty: 2,
      idempotencyKey: "mov:rel:b2:ok2",
    });
    assert.strictEqual(relOk.releasedQty, 2);
    assert.strictEqual(reservedBucket, 8);

    const consOk = await consumeOrderItemReservations(tenantContext, {
      orderItemId: "oi_1",
      qty: 2,
      idempotencyKey: "mov:cons:b2:ok2",
    });
    assert.strictEqual(consOk.consumedQty, 2);
    assert.strictEqual(reservedBucket, 6);
    assert.strictEqual(onHandBucket, 18);

    // Now remainingReserved == 6 == undispatchedAllocated; releasing 1 fails closed
    await assert.rejects(
      () =>
        releaseOrderItemReservations(tenantContext, {
          orderItemId: "oi_1",
          qty: 1,
          idempotencyKey: "mov:rel:b2:exactboundary",
        }),
      (err) => err instanceof DomainConflictError && err.reason === "SHIPMENT_ALLOCATION_CONFLICT"
    );

    // Corrupt excess allocation > remainingReserved fails closed with InvalidInventoryInvariantError
    shipmentItemsState = [
      {
        ...shipmentItemsState[0],
        allocatedQty: 8,
      },
    ];
    await assert.rejects(
      () =>
        consumeOrderItemReservations(tenantContext, {
          orderItemId: "oi_1",
          qty: 1,
          idempotencyKey: "mov:cons:b2:corrupt",
        }),
      (err) => err instanceof InvalidInventoryInvariantError && err.reason === "ALLOCATION_EXCEEDS_RESERVATION"
    );
  });

  await t.test("B3 recovers zero-stock P2002 shortage collisions outside aborted tx and rejects mismatched/Option A/unrelated collisions", async (t) => {
    const { tenantContext } = await mintTenantContextViaServerAuth(t);
    let queriesDuringAbortedTx = 0;
    let txPhase = "SHORTAGE_CONCURRENT"; // | "UNRELATED_P2002"

    const baseShortage = {
      id: "sh_zero_1",
      workspaceId: "ws_1",
      orderId: "ord_1",
      orderItemId: "oi_zero",
      warehouseId: "wh_1",
      productVariantId: "var_zero",
      shortageQty: 3,
      resolvedQty: 0,
      status: "OPEN",
      idempotencyKey: "sh:zero:k1",
      detectedAt: new Date(),
      resolvedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    let committedShortage = baseShortage;
    let committedShortageByKey = baseShortage;
    let committedAuditMeta = {
      reservationIdempotencyKey: "res:zero:k1",
      shortageIdempotencyKey: "sh:zero:k1",
      sourceEventId: "evt:zero:1",
      requestedQty: 3,
      reservedQty: 0,
      shortageQty: 3,
    };

    patchMethod(t, prisma, "$transaction", async (fn) => {
      let txAborted = false;
      const fakeTx = {
        warehouse: {
          findUnique: async () => ({
            id: "wh_1",
            workspaceId: "ws_1",
            code: "MAIN",
            name: "Main",
            isDefault: true,
            isActive: true,
          }),
        },
        orderItem: {
          findFirst: async () => ({
            id: "oi_zero",
            workspaceId: "ws_1",
            orderId: "ord_1",
            productVariantId: "var_zero",
            quantity: 5,
            cancelledQty: 0,
          }),
          findMany: async () => [
            {
              id: "oi_zero",
              workspaceId: "ws_1",
              orderId: "ord_1",
              productVariantId: "var_zero",
            },
          ],
        },
        productVariant: {
          findMany: async () => [{ id: "var_zero", workspaceId: "ws_1", isActive: true }],
        },
        $executeRaw: async () => 1,
        $queryRaw: async (strings) => {
          const sqlText = Array.isArray(strings) ? strings.join(" ") : String(strings);
          if (sqlText.includes('FROM "InventoryBalance"')) {
            return [
              {
                id: "ib_zero",
                workspaceId: "ws_1",
                warehouseId: "wh_1",
                productVariantId: "var_zero",
                onHandQty: 0,
                damagedQty: 0,
                reservedQty: 0,
                safetyStockQty: 0,
                createdAt: new Date(),
                updatedAt: new Date(),
              },
            ];
          }
          if (sqlText.includes('FROM "OrderItem"')) {
            return [
              {
                id: "oi_zero",
                workspaceId: "ws_1",
                orderId: "ord_1",
                productVariantId: "var_zero",
                quantity: 5,
                cancelledQty: 0,
              },
            ];
          }
          return [];
        },
        inventoryReservation: {
          findUnique: async () => {
            if (txAborted) queriesDuringAbortedTx += 1;
            return null;
          },
          findMany: async () => {
            if (txAborted) queriesDuringAbortedTx += 1;
            return [];
          },
        },
        inventoryShortage: {
          findUnique: async () => {
            if (txAborted) queriesDuringAbortedTx += 1;
            return null; // Simulates pre-commit race before concurrent winner inserted shortage
          },
          create: async () => {
            txAborted = true;
            const err = new Error("Unique constraint failed");
            err.code = "P2002";
            if (txPhase === "UNRELATED_P2002") {
              err.meta = { modelName: "Warehouse", target: ["workspaceId", "code"] };
            } else {
              err.meta = { modelName: "InventoryShortage", target: ["idempotencyKey"] };
            }
            throw err;
          },
        },
        auditLog: {
          findFirst: async () => {
            if (txAborted) queriesDuringAbortedTx += 1;
            return null;
          },
          findMany: async () => {
            if (txAborted) queriesDuringAbortedTx += 1;
            return [];
          },
        },
      };
      return await fn(fakeTx);
    });

    patchMethod(t, prisma.inventoryReservation, "findUnique", async () => null);
    patchMethod(t, prisma.inventoryMovement, "findUnique", async () => null);
    patchMethod(t, prisma.inventoryShortage, "findUnique", async ({ where }) => {
      if (where.orderItemId === "oi_zero") return committedShortage;
      if (where.idempotencyKey === "sh:zero:k1") return committedShortageByKey;
      return null;
    });
    patchMethod(t, prisma.auditLog, "findFirst", async ({ where }) => {
      if (where?.idempotencyKey) return null;
      return committedAuditMeta ? { metadata: committedAuditMeta } : null;
    });
    patchMethod(t, prisma.auditLog, "findMany", async () =>
      committedAuditMeta ? [{ metadata: committedAuditMeta }] : []
    );
    patchMethod(t, prisma.inventoryBalance, "findUnique", async () => ({
      id: "ib_zero",
      workspaceId: "ws_1",
      warehouseId: "wh_1",
      productVariantId: "var_zero",
      onHandQty: 0,
      damagedQty: 0,
      reservedQty: 0,
      safetyStockQty: 0,
    }));

    // 1. Exact duplicate concurrent request recovers idempotently outside tx
    const zeroReplay = await reserveInventoryForOrderItem(tenantContext, {
      orderItemId: "oi_zero",
      requestedQty: 3,
      idempotencyKey: "res:zero:k1",
      shortageIdempotencyKey: "sh:zero:k1",
      sourceEventId: "evt:zero:1",
    });
    assert.strictEqual(zeroReplay.idempotent, true);
    assert.strictEqual(zeroReplay.reservedQty, 0);
    assert.strictEqual(zeroReplay.shortageQty, 3);
    assert.strictEqual(zeroReplay.reservation, null);
    assert.strictEqual(zeroReplay.movement, null);
    assert.strictEqual(zeroReplay.shortage?.id, "sh_zero_1");
    assert.strictEqual(queriesDuringAbortedTx, 0);

    // 2. Mismatched requestedQty or sourceEventId on same keys rejects 409 IdempotencyConflictError
    await assert.rejects(
      () =>
        reserveInventoryForOrderItem(tenantContext, {
          orderItemId: "oi_zero",
          requestedQty: 4,
          idempotencyKey: "res:zero:k1",
          shortageIdempotencyKey: "sh:zero:k1",
          sourceEventId: "evt:zero:1",
        }),
      (err) => err instanceof IdempotencyConflictError && err.statusCode === 409
    );
    await assert.rejects(
      () =>
        reserveInventoryForOrderItem(tenantContext, {
          orderItemId: "oi_zero",
          requestedQty: 3,
          idempotencyKey: "res:zero:k1",
          shortageIdempotencyKey: "sh:zero:k1",
          sourceEventId: "evt:zero:OTHER",
        }),
      (err) => err instanceof IdempotencyConflictError && err.statusCode === 409
    );

    // 3. Different caller key hitting existing shortage on same OrderItem enforces Option A 409 ORDER_ITEM_SHORTAGE_ALREADY_EXISTS
    await assert.rejects(
      () =>
        reserveInventoryForOrderItem(tenantContext, {
          orderItemId: "oi_zero",
          requestedQty: 3,
          idempotencyKey: "res:zero:k_new",
          shortageIdempotencyKey: "sh:zero:k_new",
          sourceEventId: "evt:zero:new",
        }),
      (err) => err instanceof DomainConflictError && err.reason === "ORDER_ITEM_SHORTAGE_ALREADY_EXISTS"
    );

    // 4. Unrelated shortage belonging to another workspace/OrderItem is never treated as replay
    committedShortage = null;
    committedShortageByKey = { ...baseShortage, workspaceId: "ws_other" };
    await assert.rejects(
      () =>
        reserveInventoryForOrderItem(tenantContext, {
          orderItemId: "oi_zero",
          requestedQty: 3,
          idempotencyKey: "res:zero:k1",
          shortageIdempotencyKey: "sh:zero:k1",
          sourceEventId: "evt:zero:1",
        }),
      (err) => err instanceof IdempotencyConflictError && err.statusCode === 409
    );

    // 5. Unrelated P2002 (non-reservation/non-shortage table) is never swallowed
    txPhase = "UNRELATED_P2002";
    await assert.rejects(
      () =>
        reserveInventoryForOrderItem(tenantContext, {
          orderItemId: "oi_zero",
          requestedQty: 3,
          idempotencyKey: "res:zero:k1",
          shortageIdempotencyKey: "sh:zero:k1",
          sourceEventId: "evt:zero:1",
        }),
      (err) => err instanceof DomainConflictError && err.reason === "UNIQUE_CONSTRAINT_CONFLICT"
    );
    assert.strictEqual(queriesDuringAbortedTx, 0);
  });

  await t.test("B4 recovers batch reservation P2002 outside aborted tx, enforces full request parity, and preserves atomic batch rollback", async (t) => {
    const { tenantContext } = await mintTenantContextViaServerAuth(t);
    let queriesDuringAbortedTx = 0;
    let scenario = "CONCURRENT_REPLAY"; // | "PARTIAL_EXISTING" | "UNRELATED_P2002" | "MID_BATCH_FAIL"

    const resA = {
      id: "res_b_a",
      workspaceId: "ws_1",
      orderItemId: "oi_b1",
      inventoryBalanceId: "ib_v1",
      warehouseId: "wh_1",
      productVariantId: "var_1",
      reservedQty: 4,
      releasedQty: 0,
      consumedQty: 0,
      idempotencyKey: "res:batch:a",
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const movA = {
      id: "mov_b_a",
      workspaceId: "ws_1",
      warehouseId: "wh_1",
      productVariantId: "var_1",
      stockBucket: "RESERVED",
      qtyDelta: 4,
      beforeQty: 0,
      afterQty: 4,
      sourceEventType: "ORDER_RESERVE",
      sourceEntityType: "InventoryReservation",
      sourceEntityId: "res_b_a",
      sourceEventId: "evt:batch:a",
      idempotencyKey: "mov:res:batch:a",
      actorId: "usr_owner_1",
      createdAt: new Date(),
    };
    const shB = {
      id: "sh_b_b",
      workspaceId: "ws_1",
      orderId: "ord_b",
      orderItemId: "oi_b2",
      warehouseId: "wh_1",
      productVariantId: "var_2",
      shortageQty: 3,
      resolvedQty: 0,
      status: "OPEN",
      idempotencyKey: "sh:batch:b",
      detectedAt: new Date(),
      resolvedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    patchMethod(t, prisma, "$transaction", async (fn) => {
      let txAborted = false;
      const fakeTx = {
        warehouse: {
          findUnique: async () => ({
            id: "wh_1",
            workspaceId: "ws_1",
            code: "MAIN",
            name: "Main",
            isDefault: true,
            isActive: true,
          }),
        },
        orderItem: {
          findMany: async () => [
            { id: "oi_b1", workspaceId: "ws_1", orderId: "ord_b", productVariantId: "var_1" },
            { id: "oi_b2", workspaceId: "ws_1", orderId: "ord_b", productVariantId: "var_2" },
          ],
        },
        productVariant: {
          findMany: async () => [
            { id: "var_1", workspaceId: "ws_1", isActive: true },
            { id: "var_2", workspaceId: "ws_1", isActive: true },
          ],
        },
        $executeRaw: async () => 1,
        $queryRaw: async (strings) => {
          const sqlText = Array.isArray(strings) ? strings.join(" ") : String(strings);
          if (sqlText.includes('FROM "InventoryBalance"')) {
            return [
              {
                id: "ib_v1",
                workspaceId: "ws_1",
                warehouseId: "wh_1",
                productVariantId: "var_1",
                onHandQty: 10,
                damagedQty: 0,
                reservedQty: 0,
                safetyStockQty: 0,
                createdAt: new Date(),
                updatedAt: new Date(),
              },
              {
                id: "ib_v2",
                workspaceId: "ws_1",
                warehouseId: "wh_1",
                productVariantId: "var_2",
                onHandQty: 0,
                damagedQty: 0,
                reservedQty: 0,
                safetyStockQty: 0,
                createdAt: new Date(),
                updatedAt: new Date(),
              },
            ];
          }
          if (sqlText.includes('FROM "OrderItem"')) {
            return [
              { id: "oi_b1", workspaceId: "ws_1", orderId: "ord_b", productVariantId: "var_1", quantity: 5, cancelledQty: 0 },
              {
                id: "oi_b2",
                workspaceId: "ws_1",
                orderId: "ord_b",
                productVariantId: "var_2",
                quantity: scenario === "MID_BATCH_FAIL" ? 2 : 5,
                cancelledQty: 0,
              },
            ];
          }
          return [];
        },
        inventoryReservation: {
          findUnique: async () => {
            if (txAborted) queriesDuringAbortedTx += 1;
            return null;
          },
          findMany: async () => {
            if (txAborted) queriesDuringAbortedTx += 1;
            return [];
          },
          create: async () => {
            if (scenario === "MID_BATCH_FAIL") {
              return resA;
            }
            txAborted = true;
            const err = new Error("Unique constraint failed");
            err.code = "P2002";
            err.meta =
              scenario === "UNRELATED_P2002"
                ? { modelName: "ProductVariant", target: ["workspaceId", "internalSku"] }
                : { modelName: "InventoryReservation", target: ["idempotencyKey"] };
            throw err;
          },
        },
        inventoryShortage: {
          findUnique: async () => {
            if (txAborted) queriesDuringAbortedTx += 1;
            return null;
          },
        },
        inventoryBalance: {
          update: async ({ data }) => ({
            id: "ib_v1",
            workspaceId: "ws_1",
            warehouseId: "wh_1",
            productVariantId: "var_1",
            onHandQty: data.onHandQty,
            damagedQty: data.damagedQty,
            reservedQty: data.reservedQty,
            safetyStockQty: data.safetyStockQty,
            createdAt: new Date(),
            updatedAt: new Date(),
          }),
        },
        inventoryMovement: {
          create: async () => movA,
        },
        auditLog: {
          findFirst: async () => {
            if (txAborted) queriesDuringAbortedTx += 1;
            return null;
          },
          findMany: async () => {
            if (txAborted) queriesDuringAbortedTx += 1;
            return [];
          },
          create: async () => ({ id: "al_ok" }),
        },
      };
      return await fn(fakeTx);
    });

    patchMethod(t, prisma.inventoryReservation, "findUnique", async ({ where }) =>
      where.idempotencyKey === "res:batch:a" ? resA : null
    );
    patchMethod(t, prisma.inventoryMovement, "findUnique", async ({ where }) =>
      where.idempotencyKey === "mov:res:batch:a" ? movA : null
    );
    patchMethod(t, prisma.inventoryShortage, "findUnique", async ({ where }) => {
      if (scenario === "PARTIAL_EXISTING") {
        return null;
      }
      if (where.orderItemId === "oi_b2") return shB;
      if (where.idempotencyKey === "sh:batch:b") return shB;
      return null;
    });
    const lookupB4Audit = async ({ where }) => {
      if (where?.idempotencyKey) return null;
      if (where.resource === "InventoryReservation" && where.resourceId === "res_b_a") {
        return {
          metadata: {
            reservationIdempotencyKey: "res:batch:a",
            shortageIdempotencyKey: "shortage:oi_b1",
            sourceEventId: "evt:batch:a",
            requestedQty: 4,
            shortageQty: 0,
          },
        };
      }
      if (where.resource === "InventoryShortage" && where.resourceId === "sh_b_b") {
        return {
          metadata: {
            reservationIdempotencyKey: "res:batch:b",
            shortageIdempotencyKey: "sh:batch:b",
            sourceEventId: "evt:batch:b",
            requestedQty: 3,
            reservedQty: 0,
            shortageQty: 3,
          },
        };
      }
      return null;
    };
    patchMethod(t, prisma.auditLog, "findFirst", lookupB4Audit);
    patchMethod(t, prisma.auditLog, "findMany", async (args) => {
      const row = await lookupB4Audit(args);
      return row ? [row] : [];
    });
    patchMethod(t, prisma.inventoryBalance, "findMany", async () => [
      { id: "ib_v1", workspaceId: "ws_1", warehouseId: "wh_1", productVariantId: "var_1", onHandQty: 10, damagedQty: 0, reservedQty: 4, safetyStockQty: 0 },
      { id: "ib_v2", workspaceId: "ws_1", warehouseId: "wh_1", productVariantId: "var_2", onHandQty: 0, damagedQty: 0, reservedQty: 0, safetyStockQty: 0 },
    ]);

    const batchPayload = {
      items: [
        {
          orderItemId: "oi_b2",
          requestedQty: 3,
          idempotencyKey: "res:batch:b",
          shortageIdempotencyKey: "sh:batch:b",
          sourceEventId: "evt:batch:b",
        },
        {
          orderItemId: "oi_b1",
          requestedQty: 4,
          idempotencyKey: "res:batch:a",
          sourceEventId: "evt:batch:a",
        },
      ],
    };

    // 1. Exact duplicate batch request recovers outside aborted tx preserving caller input item order
    const batchReplay = await reserveInventoryForOrderItemsBatch(tenantContext, batchPayload);
    assert.strictEqual(batchReplay.warehouseId, "wh_1");
    assert.strictEqual(batchReplay.results.length, 2);
    assert.strictEqual(batchReplay.results[0].orderItemId, "oi_b2");
    assert.strictEqual(batchReplay.results[0].idempotent, true);
    assert.strictEqual(batchReplay.results[0].shortageQty, 3);
    assert.strictEqual(batchReplay.results[1].orderItemId, "oi_b1");
    assert.strictEqual(batchReplay.results[1].idempotent, true);
    assert.strictEqual(batchReplay.results[1].reservedQty, 4);
    assert.strictEqual(queriesDuringAbortedTx, 0);

    // 2. Altered second item requestedQty rejects 409 IdempotencyConflictError
    await assert.rejects(
      () =>
        reserveInventoryForOrderItemsBatch(tenantContext, {
          items: [
            batchPayload.items[0],
            { ...batchPayload.items[1], requestedQty: 5 },
          ],
        }),
      (err) => err instanceof IdempotencyConflictError && err.statusCode === 409
    );

    // 3. Partial existing state on batch recovery rejects cleanly without faking partial replay
    scenario = "PARTIAL_EXISTING";
    await assert.rejects(
      () => reserveInventoryForOrderItemsBatch(tenantContext, batchPayload),
      (err) => err instanceof IdempotencyConflictError && err.statusCode === 409
    );

    // 4. Unrelated P2002 is never swallowed
    scenario = "UNRELATED_P2002";
    await assert.rejects(
      () => reserveInventoryForOrderItemsBatch(tenantContext, batchPayload),
      (err) => err instanceof DomainConflictError && err.reason === "UNIQUE_CONSTRAINT_CONFLICT"
    );

    // 5. Mid-batch domain failure on 2nd item fails cleanly without partial success
    scenario = "MID_BATCH_FAIL";
    await assert.rejects(
      () => reserveInventoryForOrderItemsBatch(tenantContext, batchPayload),
      (err) => err instanceof DomainValidationError && err.reason === "EXCEEDS_ORDER_ITEM_QUANTITY"
    );
    assert.strictEqual(queriesDuringAbortedTx, 0);
  });

  await t.test(
    "Zero-stock idempotency regression: identical replay, changed shortage key / payload / orderItem 409, Option A, shortageDelta=0 & ambiguous audit fail-closed (Offline)",
    async (t) => {
      const { tenantContext } = await mintTenantContextViaServerAuth(t);
      let balanceOnHand = 0;
      let balanceReserved = 0;

      const orderItems = new Map([
        ["oi_full", { id: "oi_full", workspaceId: "ws_1", orderId: "ord_1", productVariantId: "var_1", quantity: 4, cancelledQty: 0 }],
        ["oi_other", { id: "oi_other", workspaceId: "ws_1", orderId: "ord_1", productVariantId: "var_1", quantity: 4, cancelledQty: 0 }],
        ["oi_cap", { id: "oi_cap", workspaceId: "ws_1", orderId: "ord_1", productVariantId: "var_1", quantity: 6, cancelledQty: 0 }],
      ]);
      const shortages = new Map(); // id -> row
      const reservations = new Map(); // id -> row
      const movements = new Map(); // id -> row
      const auditLogs = [];

      const snapshotBalance = () => ({
        id: "ib_1",
        workspaceId: "ws_1",
        warehouseId: "wh_1",
        productVariantId: "var_1",
        onHandQty: balanceOnHand,
        damagedQty: 0,
        reservedQty: balanceReserved,
        safetyStockQty: 0,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      patchMethod(t, prisma, "$transaction", async (fn) => {
        const fakeTx = {
          warehouse: {
            findUnique: async () => ({
              id: "wh_1",
              workspaceId: "ws_1",
              code: "MAIN",
              name: "Main",
              isDefault: true,
              isActive: true,
            }),
          },
          orderItem: {
            findMany: async ({ where }) =>
              (where.id?.in ?? [])
                .map((id) => orderItems.get(id))
                .filter(Boolean),
          },
          productVariant: {
            findMany: async () => [{ id: "var_1", workspaceId: "ws_1", isActive: true }],
          },
          $executeRaw: async () => 1,
          $queryRaw: async (strings, ...values) => {
            const sqlText = Array.isArray(strings) ? strings.join(" ") : String(strings);
            if (sqlText.includes('FROM "InventoryBalance"')) {
              return [snapshotBalance()];
            }
            if (sqlText.includes('FROM "OrderItem"')) {
              const targetIds = values.find((v) => Array.isArray(v)) ?? [];
              return targetIds.map((id) => orderItems.get(id)).filter(Boolean);
            }
            return [];
          },
          inventoryReservation: {
            findUnique: async ({ where }) =>
              [...reservations.values()].find((r) => r.idempotencyKey === where.idempotencyKey) ?? null,
            findMany: async ({ where }) =>
              [...reservations.values()].filter((r) => r.orderItemId === where.orderItemId),
            create: async ({ data }) => {
              const row = {
                id: `res_${reservations.size + 1}`,
                releasedQty: 0,
                consumedQty: 0,
                createdAt: new Date(),
                updatedAt: new Date(),
                ...data,
              };
              reservations.set(row.id, row);
              return row;
            },
          },
          inventoryShortage: {
            findUnique: async ({ where }) => {
              if (where.id) return shortages.get(where.id) ?? null;
              if (where.orderItemId) {
                return [...shortages.values()].find((s) => s.orderItemId === where.orderItemId) ?? null;
              }
              if (where.idempotencyKey) {
                return [...shortages.values()].find((s) => s.idempotencyKey === where.idempotencyKey) ?? null;
              }
              return null;
            },
            create: async ({ data }) => {
              const row = {
                id: `sh_${shortages.size + 1}`,
                resolvedQty: 0,
                detectedAt: new Date(),
                resolvedAt: null,
                createdAt: new Date(),
                updatedAt: new Date(),
                ...data,
              };
              shortages.set(row.id, row);
              return row;
            },
          },
          inventoryBalance: {
            update: async ({ data }) => {
              balanceReserved = data.reservedQty;
              return snapshotBalance();
            },
          },
          inventoryMovement: {
            create: async ({ data }) => {
              const row = { id: `mov_${movements.size + 1}`, createdAt: new Date(), ...data };
              movements.set(row.id, row);
              return row;
            },
          },
          auditLog: {
            findFirst: async ({ where }) => {
              if (where.idempotencyKey) {
                return auditLogs.find((a) => a.idempotencyKey === where.idempotencyKey) ?? null;
              }
              return (
                auditLogs.find(
                  (a) =>
                    a.workspaceId === where.workspaceId &&
                    a.resource === where.resource &&
                    a.resourceId === where.resourceId &&
                    a.action === where.action
                ) ?? null
              );
            },
            findMany: async ({ where, take }) => {
              const matched = auditLogs.filter(
                (a) =>
                  a.workspaceId === where.workspaceId &&
                  a.resource === where.resource &&
                  a.resourceId === where.resourceId &&
                  a.action === where.action
              );
              return typeof take === "number" ? matched.slice(0, take) : matched;
            },
            create: async ({ data }) => {
              const row = { id: `al_${auditLogs.length + 1}`, createdAt: new Date(), ...data };
              auditLogs.push(row);
              return row;
            },
          },
        };
        return await fn(fakeTx);
      });

      patchMethod(t, prisma.inventoryReservation, "findUnique", async () => null);
      patchMethod(t, prisma.inventoryBalance, "findUnique", async () => snapshotBalance());

      // 1. Original zero-stock request on oi_full (quantity=4, requested=4 -> capacity becomes 0)
      const first = await reserveInventoryForOrderItem(tenantContext, {
        orderItemId: "oi_full",
        requestedQty: 4,
        idempotencyKey: "res:zreg:1",
        shortageIdempotencyKey: "sh:zreg:1",
        sourceEventId: "evt:zreg:1",
      });
      assert.strictEqual(first.idempotent, false);
      assert.strictEqual(first.reservedQty, 0);
      assert.strictEqual(first.shortageQty, 4);
      assert.strictEqual(shortages.size, 1);
      assert.strictEqual(reservations.size, 0);
      assert.strictEqual(auditLogs.length, 1);

      // 2. Identical logical replay returns original shortage without creating duplicates
      const replay = await reserveInventoryForOrderItem(tenantContext, {
        orderItemId: "oi_full",
        requestedQty: 4,
        idempotencyKey: "res:zreg:1",
        shortageIdempotencyKey: "sh:zreg:1",
        sourceEventId: "evt:zreg:1",
      });
      assert.strictEqual(replay.idempotent, true);
      assert.strictEqual(replay.shortage.id, first.shortage.id);
      assert.strictEqual(shortages.size, 1);
      assert.strictEqual(auditLogs.length, 1);

      // 3. Reusing same reservation idempotencyKey with changed shortageIdempotencyKey (even when capacity=0) MUST throw 409 IdempotencyConflictError
      await assert.rejects(
        () =>
          reserveInventoryForOrderItem(tenantContext, {
            orderItemId: "oi_full",
            requestedQty: 4,
            idempotencyKey: "res:zreg:1",
            shortageIdempotencyKey: "sh:zreg:CHANGED",
            sourceEventId: "evt:zreg:1",
          }),
        (err) => err instanceof IdempotencyConflictError && err.statusCode === 409
      );

      // 4. Materially different requestedQty, sourceEventId, or different OrderItem with same idempotencyKey all throw 409 IdempotencyConflictError
      await assert.rejects(
        () =>
          reserveInventoryForOrderItem(tenantContext, {
            orderItemId: "oi_full",
            requestedQty: 3,
            idempotencyKey: "res:zreg:1",
            shortageIdempotencyKey: "sh:zreg:1",
            sourceEventId: "evt:zreg:1",
          }),
        (err) => err instanceof IdempotencyConflictError && err.statusCode === 409
      );
      await assert.rejects(
        () =>
          reserveInventoryForOrderItem(tenantContext, {
            orderItemId: "oi_full",
            requestedQty: 4,
            idempotencyKey: "res:zreg:1",
            shortageIdempotencyKey: "sh:zreg:1",
            sourceEventId: "evt:zreg:OTHER",
          }),
        (err) => err instanceof IdempotencyConflictError && err.statusCode === 409
      );
      await assert.rejects(
        () =>
          reserveInventoryForOrderItem(tenantContext, {
            orderItemId: "oi_other",
            requestedQty: 4,
            idempotencyKey: "res:zreg:1",
            shortageIdempotencyKey: "sh:zreg:other",
            sourceEventId: "evt:zreg:1",
          }),
        (err) => err instanceof IdempotencyConflictError && err.statusCode === 409
      );
      assert.strictEqual(shortages.size, 1);
      assert.strictEqual(auditLogs.length, 1);

      // 5. Legacy row (AuditLog.idempotencyKey = null, only metadata.reservationIdempotencyKey stored) on oi_cap (qty=6, req=3)
      shortages.set("sh_legacy", {
        id: "sh_legacy",
        workspaceId: "ws_1",
        orderId: "ord_1",
        orderItemId: "oi_cap",
        warehouseId: "wh_1",
        productVariantId: "var_1",
        shortageQty: 3,
        resolvedQty: 0,
        status: "OPEN",
        idempotencyKey: "sh:legacy:1",
        detectedAt: new Date(),
        resolvedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      auditLogs.push({
        id: "al_legacy",
        workspaceId: "ws_1",
        action: "INVENTORY_SHORTAGE_RECORDED",
        resource: "InventoryShortage",
        resourceId: "sh_legacy",
        idempotencyKey: null,
        metadata: {
          orderItemId: "oi_cap",
          warehouseId: "wh_1",
          productVariantId: "var_1",
          requestedQty: 3,
          reservedQty: 0,
          shortageQty: 3,
          reservationIdempotencyKey: "res:legacy:1",
          shortageIdempotencyKey: "sh:legacy:1",
          sourceEventId: "evt:legacy:1",
        },
        createdAt: new Date(),
      });

      // Same reservation key + changed shortage key throws 409 IdempotencyConflictError
      await assert.rejects(
        () =>
          reserveInventoryForOrderItem(tenantContext, {
            orderItemId: "oi_cap",
            requestedQty: 3,
            idempotencyKey: "res:legacy:1",
            shortageIdempotencyKey: "sh:legacy:CHANGED",
            sourceEventId: "evt:legacy:1",
          }),
        (err) => err instanceof IdempotencyConflictError && err.statusCode === 409
      );

      // Different reservation key on existing shortage still triggers Option A ORDER_ITEM_SHORTAGE_ALREADY_EXISTS when shortageDelta > 0
      await assert.rejects(
        () =>
          reserveInventoryForOrderItem(tenantContext, {
            orderItemId: "oi_cap",
            requestedQty: 2,
            idempotencyKey: "res:legacy:NEW_KEY",
            shortageIdempotencyKey: "sh:legacy:NEW_KEY",
            sourceEventId: "evt:legacy:new",
          }),
        (err) => err instanceof DomainConflictError && err.reason === "ORDER_ITEM_SHORTAGE_ALREADY_EXISTS"
      );

      // shortageDelta = 0 remains permitted within valid bounds once stock is available
      balanceOnHand = 3;
      const deltaZeroRes = await reserveInventoryForOrderItem(tenantContext, {
        orderItemId: "oi_cap",
        requestedQty: 2,
        idempotencyKey: "res:legacy:DELTA0",
        shortageIdempotencyKey: "sh:legacy:DELTA0",
      });
      assert.strictEqual(deltaZeroRes.idempotent, false);
      assert.strictEqual(deltaZeroRes.reservedQty, 2);
      assert.strictEqual(deltaZeroRes.shortageQty, 0);

      // 6. Ambiguous multiple INVENTORY_SHORTAGE_RECORDED audit records fail closed with 409 IdempotencyConflictError
      auditLogs.push({
        ...auditLogs[0],
        id: "al_ambig_dup",
        idempotencyKey: null,
      });
      await assert.rejects(
        () =>
          reserveInventoryForOrderItem(tenantContext, {
            orderItemId: "oi_full",
            requestedQty: 4,
            idempotencyKey: "res:zreg:1",
            shortageIdempotencyKey: "sh:zreg:1",
            sourceEventId: "evt:zreg:1",
          }),
        (err) => err instanceof IdempotencyConflictError && err.statusCode === 409
      );
    }
  );
});
