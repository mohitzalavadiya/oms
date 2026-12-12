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
  DomainNotFoundError,
  getWorkspaceDashboardSummary,
  ensureWorkspaceWarehouse,
  createProduct,
  updateProduct,
  getProductById,
  listProducts,
  createProductVariant,
  updateProductVariant,
  updateVariantCost,
  listVariantCostHistory,
  importOpeningStock,
  recordStockReceipt,
  recordManualStockAdjustment,
  recordDamageCorrection,
  recordDamageWriteoff,
  adjustSafetyStock,
  listWorkspaceInventoryBalances,
  listInventoryMovements,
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

test("Phase 3.4 Batch 1 Live PostgreSQL — Dashboard, Catalog & Inventory Workflows + Tenant Isolation", async (t) => {
  const runId = crypto.randomBytes(6).toString("hex");
  const wsAId = `ws_p34_b1_a_${runId}`;
  const wsBId = `ws_p34_b1_b_${runId}`;
  const usrAId = `usr_p34_b1_a_${runId}`;
  const usrBId = `usr_p34_b1_b_${runId}`;

  await prisma.user.createMany({
    data: [
      {
        id: usrAId,
        authUserId: `auth_${usrAId}`,
        email: `p34_b1_a_${runId}@example.test`,
        fullName: "Batch1 Owner A",
        role: "BUSINESS_OWNER",
        status: "ACTIVE",
      },
      {
        id: usrBId,
        authUserId: `auth_${usrBId}`,
        email: `p34_b1_b_${runId}@example.test`,
        fullName: "Batch1 Owner B",
        role: "BUSINESS_OWNER",
        status: "ACTIVE",
      },
    ],
  });

  await prisma.workspace.createMany({
    data: [
      { id: wsAId, ownerId: usrAId, name: `Batch1 Biz A ${runId}` },
      { id: wsBId, ownerId: usrBId, name: `Batch1 Biz B ${runId}` },
    ],
  });

  t.after(async () => {
    const workspaceIds = [wsAId, wsBId];
    await prisma.auditLog.deleteMany({ where: { workspaceId: { in: workspaceIds } } });
    await prisma.inventoryMovement.deleteMany({ where: { workspaceId: { in: workspaceIds } } });
    await prisma.inventoryBalance.deleteMany({ where: { workspaceId: { in: workspaceIds } } });
    await prisma.productCostHistory.deleteMany({ where: { workspaceId: { in: workspaceIds } } });
    await prisma.productVariant.deleteMany({ where: { workspaceId: { in: workspaceIds } } });
    await prisma.product.deleteMany({ where: { workspaceId: { in: workspaceIds } } });
    await prisma.warehouse.deleteMany({ where: { workspaceId: { in: workspaceIds } } });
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

  // 1. Empty workspace dashboard summary
  const emptyDash = await getWorkspaceDashboardSummary(ctxA);
  assert.equal(emptyDash.workspaceId, wsAId);
  assert.equal(emptyDash.marketplaces.connectedCount, 0);
  assert.equal(emptyDash.orders.totalCount, 0);
  assert.equal(emptyDash.catalog.totalProducts, 0);
  assert.equal(emptyDash.inventory.totalOnHandQty, 0);
  assert.equal(emptyDash.setupChecklist.hasConnectedMarketplace, false);
  assert.equal(emptyDash.setupChecklist.hasCatalogProduct, false);
  assert.equal(emptyDash.setupChecklist.hasInventoryStock, false);

  // 2. Catalog lifecycle in Workspace A
  const productA = await createProduct(ctxA, {
    title: "Linen Shirt",
    brand: "LoomCraft",
    category: "Apparel",
    hsnCode: "62052000",
    gstRate: "12",
    status: "ACTIVE",
  });
  const updatedProductA = await updateProduct(ctxA, {
    productId: productA.id,
    description: "Breathable summer shirt",
  });
  assert.equal(updatedProductA.description, "Breathable summer shirt");

  const variantA = await createProductVariant(ctxA, {
    productId: productA.id,
    internalSku: `LINEN-WHT-M-${runId}`,
    title: "White / M",
    mrp: "1499",
    weightGrams: 280,
    isActive: true,
  });
  await updateProductVariant(ctxA, {
    variantId: variantA.id,
    mrp: "1599",
  });
  await updateVariantCost(ctxA, {
    variantId: variantA.id,
    costPrice: "550",
    reason: "Opening vendor rate",
  });

  const fetchedProductA = await getProductById(ctxA, productA.id);
  assert.equal(fetchedProductA.variants.length, 1);
  assert.equal(fetchedProductA.variants[0].mrp?.toString(), "1599");

  const costHistoryA = await listVariantCostHistory(ctxA, variantA.id);
  assert.equal(costHistoryA.length, 1);
  assert.equal(costHistoryA[0].costPrice.toString(), "550");

  // 3. Warehouse + Inventory ledger operations in Workspace A
  const { warehouse: warehouseA } = await ensureWorkspaceWarehouse(ctxA, {});
  assert.equal(warehouseA.workspaceId, wsAId);

  await importOpeningStock(ctxA, {
    warehouseId: warehouseA.id,
    productVariantId: variantA.id,
    onHandQty: 40,
    safetyStockQty: 5,
    idempotencyKey: `open-${runId}`,
    notes: "Initial count",
  });

  await recordStockReceipt(ctxA, {
    warehouseId: warehouseA.id,
    productVariantId: variantA.id,
    qty: 10,
    idempotencyKey: `rcpt-${runId}`,
  });

  await recordManualStockAdjustment(ctxA, {
    warehouseId: warehouseA.id,
    productVariantId: variantA.id,
    qtyDelta: -2,
    idempotencyKey: `adj-${runId}`,
  });

  await recordDamageCorrection(ctxA, {
    warehouseId: warehouseA.id,
    productVariantId: variantA.id,
    qtyDelta: 4,
    idempotencyKey: `dmg-${runId}`,
  });

  await recordDamageWriteoff(ctxA, {
    warehouseId: warehouseA.id,
    productVariantId: variantA.id,
    qty: 1,
    idempotencyKey: `wo-${runId}`,
  });

  await adjustSafetyStock(ctxA, {
    warehouseId: warehouseA.id,
    productVariantId: variantA.id,
    qtyDelta: 2,
    idempotencyKey: `ss-${runId}`,
  });

  // Expected balance: onHand = 40 + 10 - 2 - 1 = 47; damaged = 4 - 1 = 3; safety = 5 + 2 = 7
  // sellable = 47 - 3 = 44; internalReservable = 44; marketplaceAvailable = 44 - 7 = 37
  const balancesA = await listWorkspaceInventoryBalances(ctxA, {
    search: `LINEN-WHT-M-${runId}`,
  });
  assert.equal(balancesA.length, 1);
  assert.equal(balancesA[0].onHandQty, 47);
  assert.equal(balancesA[0].damagedQty, 3);
  assert.equal(balancesA[0].safetyStockQty, 7);
  assert.equal(balancesA[0].sellableQty, 44);
  assert.equal(balancesA[0].internalReservableQty, 44);
  assert.equal(balancesA[0].marketplaceAvailableQty, 37);
  assert.equal(balancesA[0].stockStatus, "IN_STOCK");

  const movementsA = await listInventoryMovements(ctxA, {
    productVariantId: variantA.id,
  });
  assert.ok(movementsA.length >= 6);

  // 4. Populated dashboard summary in Workspace A
  const popDashA = await getWorkspaceDashboardSummary(ctxA);
  assert.equal(popDashA.catalog.totalProducts, 1);
  assert.equal(popDashA.catalog.totalVariants, 1);
  assert.equal(popDashA.inventory.totalOnHandQty, 47);
  assert.equal(popDashA.inventory.totalSellableQty, 44);
  assert.equal(popDashA.inventory.totalMarketplaceAvailableQty, 37);
  assert.equal(popDashA.setupChecklist.hasCatalogProduct, true);
  assert.equal(popDashA.setupChecklist.hasInventoryStock, true);

  // 5. Cross-tenant isolation: Workspace B sees none of Workspace A's data
  await assert.rejects(
    () => getProductById(ctxB, productA.id),
    (err) => err instanceof DomainNotFoundError
  );
  assert.deepStrictEqual(await listProducts(ctxB), []);
  assert.deepStrictEqual(await listWorkspaceInventoryBalances(ctxB), []);
  assert.deepStrictEqual(await listInventoryMovements(ctxB), []);
  const dashB = await getWorkspaceDashboardSummary(ctxB);
  assert.equal(dashB.catalog.totalProducts, 0);
  assert.equal(dashB.inventory.totalOnHandQty, 0);
});
