import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import * as dbModule from "@oms/database";
import { mintTenantContextViaServerAuth } from "./helpers/batch1-auth-fixture.mjs";

const {
  buildWorkspaceDashboardSummary,
  deriveInventoryStockStatus,
  computeSellableQty,
  computeInternalReservableQty,
  computeMarketplaceAvailableQty,
  DomainNotFoundError,
} = dbModule;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../../..");
const WEB_SRC = path.join(REPO_ROOT, "apps/web/src");

function readWebFile(relPath) {
  return fs.readFileSync(path.join(WEB_SRC, relPath), "utf8");
}

async function transpileWebFile(relPath, tempDir, rewriteImports = {}) {
  let source = readWebFile(relPath);
  for (const [fromSpec, toSpec] of Object.entries(rewriteImports)) {
    source = source.replaceAll(`"${fromSpec}"`, `"${toSpec}"`);
  }
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
    },
  });
  const outName = path.basename(relPath, ".ts") + ".mjs";
  const outPath = path.join(tempDir, outName);
  fs.writeFileSync(outPath, transpiled.outputText, "utf8");
  return outPath;
}

test("Phase 3.4 Batch 1 — Read Models, Serializers, Handlers & Formulas Unit Suite", async (t) => {
  const tempDir = fs.mkdtempSync(path.join(__dirname, ".tmp-p34-b1-"));
  t.after(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const dashTempDir = path.join(tempDir, "dash");
  fs.mkdirSync(dashTempDir);
  const dashboardSerPath = await transpileWebFile("lib/dashboard/serializers.ts", dashTempDir);
  const catalogSerPath = await transpileWebFile("lib/catalog/serializers.ts", tempDir);
  const catalogHandlersPath = await transpileWebFile("lib/catalog/handlers.ts", tempDir, {
    "./serializers": "./" + path.basename(catalogSerPath),
  });

  // Note: rename inventory serializers to avoid filename collision with catalog serializers in same tempDir
  const invTempDir = path.join(tempDir, "inv");
  fs.mkdirSync(invTempDir);
  const invSerPath = await transpileWebFile("lib/inventory/serializers.ts", invTempDir);
  const invHandlersPath = await transpileWebFile("lib/inventory/handlers.ts", invTempDir, {
    "./serializers": "./" + path.basename(invSerPath),
  });

  const dashboardSer = await import(pathToFileURL(dashboardSerPath).href);
  const catalogSer = await import(pathToFileURL(catalogSerPath).href);
  const catalogHandlers = await import(pathToFileURL(catalogHandlersPath).href);
  const invSer = await import(pathToFileURL(invSerPath).href);
  const invHandlers = await import(pathToFileURL(invHandlersPath).href);

  const { tenantContext } = await mintTenantContextViaServerAuth(t, {
    userId: "usr_p34_b1",
    workspaceId: "ws_p34_b1",
  });

  await t.test("1. Inventory derived formulas and stock status derivation", () => {
    const inStock = { onHandQty: 50, damagedQty: 5, reservedQty: 10, safetyStockQty: 5 };
    assert.equal(computeSellableQty(inStock), 45);
    assert.equal(computeInternalReservableQty(inStock), 35);
    assert.equal(computeMarketplaceAvailableQty(inStock), 30);
    assert.equal(deriveInventoryStockStatus(inStock), "IN_STOCK");

    const lowStock = { onHandQty: 10, damagedQty: 0, reservedQty: 5, safetyStockQty: 5 };
    assert.equal(computeInternalReservableQty(lowStock), 5);
    assert.equal(computeMarketplaceAvailableQty(lowStock), 0);
    assert.equal(deriveInventoryStockStatus(lowStock), "LOW_STOCK");

    const outOfStock = { onHandQty: 10, damagedQty: 4, reservedQty: 6, safetyStockQty: 2 };
    assert.equal(computeInternalReservableQty(outOfStock), 0);
    assert.equal(deriveInventoryStockStatus(outOfStock), "OUT_OF_STOCK");
  });

  await t.test("2. buildWorkspaceDashboardSummary handles empty and populated workspaces", () => {
    const empty = buildWorkspaceDashboardSummary({
      workspaceId: "ws_empty",
      marketplaceAccounts: [],
      orderGroups: [],
      shipmentGroups: [],
      totalProducts: 0,
      activeProducts: 0,
      totalVariants: 0,
      activeVariants: 0,
      inventoryBalances: [],
      openShortageCount: 0,
      recentOrders: [],
    });

    assert.equal(empty.marketplaces.connectedCount, 0);
    assert.equal(empty.orders.totalCount, 0);
    assert.equal(empty.orders.pendingActionCount, 0);
    assert.equal(empty.catalog.totalProducts, 0);
    assert.equal(empty.inventory.totalSellableQty, 0);
    assert.equal(empty.setupChecklist.hasConnectedMarketplace, false);
    assert.equal(empty.setupChecklist.hasCatalogProduct, false);
    assert.equal(empty.setupChecklist.hasInventoryStock, false);

    const now = new Date("2026-12-04T10:00:00.000Z");
    const populated = buildWorkspaceDashboardSummary({
      workspaceId: "ws_pop",
      marketplaceAccounts: [
        { channel: "AMAZON", status: "CONNECTED", isActive: true, syncEnabled: true, lastSyncedAt: now },
        { channel: "FLIPKART", status: "DISCONNECTED", isActive: false, syncEnabled: false, lastSyncedAt: null },
      ],
      orderGroups: [
        { orderStatus: "PENDING", _count: { _all: 3 } },
        { orderStatus: "SHIPPED", _count: { _all: 2 } },
      ],
      shipmentGroups: [
        { internalStatus: "PACKED", _count: { _all: 1 } },
        { internalStatus: "IN_TRANSIT", _count: { _all: 2 } },
      ],
      totalProducts: 4,
      activeProducts: 3,
      totalVariants: 7,
      activeVariants: 6,
      inventoryBalances: [
        { onHandQty: 20, damagedQty: 2, reservedQty: 3, safetyStockQty: 5 },
        { onHandQty: 5, damagedQty: 0, reservedQty: 5, safetyStockQty: 2 },
      ],
      openShortageCount: 1,
      recentOrders: [
        {
          id: "ord_1",
          externalOrderId: "AMZ-123",
          channel: "AMAZON",
          orderStatus: "PENDING",
          paymentMethod: "PREPAID",
          totalAmount: { toString: () => "1499.00" },
          currency: "INR",
          customerName: "Asha",
          orderedAt: now,
        },
      ],
    });

    assert.equal(populated.marketplaces.connectedCount, 1);
    assert.equal(populated.orders.totalCount, 5);
    assert.equal(populated.orders.pendingActionCount, 3);
    assert.equal(populated.fulfilment.packedCount, 1);
    assert.equal(populated.fulfilment.inTransitCount, 2);
    assert.equal(populated.inventory.totalOnHandQty, 25);
    assert.equal(populated.inventory.totalSellableQty, 23);
    assert.equal(populated.inventory.outOfStockCount, 1);
    assert.equal(populated.setupChecklist.hasConnectedMarketplace, true);
    assert.equal(populated.setupChecklist.hasCatalogProduct, true);
    assert.equal(populated.setupChecklist.hasInventoryStock, true);

    const serialized = dashboardSer.serializeWorkspaceDashboardSummary(populated);
    assert.equal(typeof serialized.orders.recentOrders[0].orderedAt, "string");
    assert.doesNotThrow(() => JSON.stringify(serialized));
  });

  await t.test("3. Catalog handlers enforce auth, strict validation, error mapping, and serialization", async () => {
    let serviceCalls = 0;
    const baseDeps = {
      requireWorkspace: async () => ({ tenantContext }),
      createProduct: async () => {
        serviceCalls++;
        return {
          id: "prod_1",
          workspaceId: "ws_p34_b1",
          title: "Tee",
          brand: null,
          category: "Apparel",
          description: null,
          hsnCode: "61091000",
          gstRate: { toString: () => "5.00" },
          status: "ACTIVE",
          createdAt: new Date(),
          updatedAt: new Date(),
        };
      },
      updateProduct: async () => {
        throw new DomainNotFoundError("Missing", "PRODUCT_NOT_FOUND");
      },
      createProductVariant: async () => {
        serviceCalls++;
        return {
          id: "var_1",
          workspaceId: "ws_p34_b1",
          productId: "prod_1",
          internalSku: "TEE-BLK-M",
          title: "Black M",
          attributesJson: null,
          barcode: null,
          weightGrams: 200,
          mrp: { toString: () => "799.00" },
          isActive: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
      },
      updateProductVariant: async () => ({}) ,
      updateVariantCost: async () => ({
        activeCost: {
          id: "cost_1",
          workspaceId: "ws_p34_b1",
          productVariantId: "var_1",
          costPrice: { toString: () => "300.00" },
          currency: "INR",
          effectiveFrom: new Date(),
          effectiveTo: null,
          reason: "Initial",
          actorId: "usr_p34_b1",
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        closedCostHistoryId: null,
      }),
      revalidateCatalogPaths: () => {},
    };

    // Unauth fails closed
    const unauthRes = await catalogHandlers.executeCreateProduct(
      { title: "Tee" },
      { ...baseDeps, requireWorkspace: async () => { throw new Error("UNAUTH"); } }
    );
    assert.equal(unauthRes.success, false);
    assert.equal(serviceCalls, 0);

    // Unknown field rejected by strict schema
    const invalidRes = await catalogHandlers.executeCreateProduct(
      { title: "Tee", unexpectedKey: true },
      baseDeps
    );
    assert.equal(invalidRes.success, false);
    assert.equal(invalidRes.code, "VALIDATION_ERROR");
    assert.equal(serviceCalls, 0);

    // Happy path
    const okRes = await catalogHandlers.executeCreateProduct(
      { title: "Tee", category: "Apparel", hsnCode: "61091000", gstRate: 5, status: "ACTIVE" },
      baseDeps
    );
    assert.equal(okRes.success, true);
    assert.equal(okRes.data.gstRate, "5.00");
    assert.equal(typeof okRes.data.createdAt, "string");

    // Domain error mapping
    const errRes = await catalogHandlers.executeUpdateProduct(
      { productId: "prod_missing", title: "Updated" },
      baseDeps
    );
    assert.equal(errRes.success, false);
    assert.equal(errRes.code, "PRODUCT_NOT_FOUND");
  });

  await t.test("4. Inventory handlers enforce auth, strict validation, and serialize movements", async () => {
    let revalidated = false;
    const mockMovement = {
      id: "mov_1",
      workspaceId: "ws_p34_b1",
      warehouseId: "wh_1",
      productVariantId: "var_1",
      stockBucket: "ON_HAND",
      qtyDelta: 20,
      beforeQty: 0,
      afterQty: 20,
      sourceEventType: "OPENING_STOCK",
      sourceEntityType: null,
      sourceEntityId: null,
      sourceEventId: null,
      notes: "Opening",
      actorId: "usr_p34_b1",
      createdAt: new Date(),
    };
    const mockBalance = {
      id: "bal_1",
      workspaceId: "ws_p34_b1",
      warehouseId: "wh_1",
      productVariantId: "var_1",
      onHandQty: 20,
      reservedQty: 0,
      damagedQty: 0,
      safetyStockQty: 2,
      updatedAt: new Date(),
    };

    const deps = {
      requireWorkspace: async () => ({ tenantContext }),
      ensureWorkspaceWarehouse: async () => ({
        warehouse: {
          id: "wh_1",
          workspaceId: "ws_p34_b1",
          code: "DEFAULT",
          name: "Primary Warehouse",
          address: null,
          city: null,
          state: null,
          pincode: null,
          isDefault: true,
          isActive: true,
        },
        created: true,
      }),
      importOpeningStock: async () => ({
        idempotent: false,
        openingMovement: mockMovement,
        safetyStockMovement: null,
        balance: mockBalance,
      }),
      recordStockReceipt: async () => ({ movement: mockMovement, balance: mockBalance }),
      recordManualStockAdjustment: async () => ({ movement: mockMovement, balance: mockBalance }),
      recordDamageCorrection: async () => ({ movement: mockMovement, balance: mockBalance }),
      recordDamageWriteoff: async () => ({
        idempotent: false,
        damagedMovement: mockMovement,
        onHandMovement: mockMovement,
        balance: mockBalance,
      }),
      adjustSafetyStock: async () => ({ movement: mockMovement, balance: mockBalance }),
      revalidateInventoryPaths: () => {
        revalidated = true;
      },
    };

    const badOpening = await invHandlers.executeImportOpeningStock(
      { productVariantId: "var_1", onHandQty: 0, idempotencyKey: "open-stock-key-001" },
      deps
    );
    assert.equal(badOpening.success, false);
    assert.equal(badOpening.code, "VALIDATION_ERROR");

    const okOpening = await invHandlers.executeImportOpeningStock(
      { productVariantId: "var_1", onHandQty: 20, safetyStockQty: 2, idempotencyKey: "open-stock-key-001" },
      deps
    );
    assert.equal(okOpening.success, true);
    assert.equal(okOpening.data.onHandQty, 20);
    assert.equal(typeof okOpening.data.movement.createdAt, "string");
    assert.equal(revalidated, true);
  });

  await t.test("5. UI Polish: Inventory idempotency persistence, OPENING_STOCK hidden notes omission & variant toggle pending guard", async () => {
    const formStatePath = await transpileWebFile("lib/inventory/form-state.ts", invTempDir);
    const formState = await import(pathToFileURL(formStatePath).href);

    let seq = 0;
    const genKey = (op) => `ui-${op.toLowerCase()}-key-${++seq}`;

    // Same draft retried after uncertain network response reuses exact idempotencyKey
    const baseDraft = {
      operation: "STOCK_RECEIPT",
      warehouseId: "wh_1",
      productVariantId: "var_1",
      qtyInput: "25",
      safetyInitInput: "0",
      notes: "PO-101",
    };
    const first = formState.resolveInventoryDraftIdempotencyKey(null, baseDraft, genKey);
    const retry = formState.resolveInventoryDraftIdempotencyKey(first, baseDraft, genKey);
    assert.equal(retry.idempotencyKey, first.idempotencyKey);
    assert.equal(seq, 1);

    // Changing payload rotates to a fresh idempotencyKey
    const changed = formState.resolveInventoryDraftIdempotencyKey(
      first,
      { ...baseDraft, qtyInput: "30" },
      genKey
    );
    assert.notEqual(changed.idempotencyKey, first.idempotencyKey);
    assert.equal(seq, 2);

    // Resetting draft after confirmed success rotates even for identical payload later
    const afterSuccess = formState.resolveInventoryDraftIdempotencyKey(null, baseDraft, genKey);
    assert.notEqual(afterSuccess.idempotencyKey, first.idempotencyKey);
    assert.equal(seq, 3);

    // OPENING_STOCK omits stale notes, while other operations preserve trimmed notes
    assert.equal(
      formState.normalizeInventoryOperationNotes("OPENING_STOCK", "stale note"),
      undefined
    );
    assert.equal(
      formState.normalizeInventoryOperationNotes("STOCK_RECEIPT", "  PO-101  "),
      "PO-101"
    );

    // Variant toggle button has per-row pending guard & finally cleanup
    const productDetailSrc = readWebFile("app/products/[productId]/ProductDetailClient.tsx");
    assert.match(productDetailSrc, /const \[togglingVariantId, setTogglingVariantId\] = useState/);
    assert.match(productDetailSrc, /disabled=\{togglingVariantId === variant\.id\}/);
    assert.match(productDetailSrc, /finally\s*\{\s*setTogglingVariantId\(null\);\s*\}/);
  });
});
