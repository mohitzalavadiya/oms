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
  recordStockReceipt,
  getInventoryBalance,
  reconcileInventoryBalance,
  reserveInventoryForOrderItem,
  reserveInventoryForOrderItemsBatch,
  releaseOrderItemReservations,
  resolveShortagesFifo,
  listOrderItemReservations,
  ingestMarketplaceOrder,
  ingestMarketplaceOrdersBatch,
  getOrderById,
  listOrders,
  mapOrderItemSku,
  updateOrderCodStatus,
  cancelOrder,
  cancelOrderItems,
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
  isShipmentReady,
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

const runId = `b4_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;

const manifest = {
  authUsers: [],
  users: [],
  workspaces: [],
  auditLogs: [],
  shipmentDispatchItems: [],
  reservations: [],
  shortages: [],
  movements: [],
  balances: [],
  shipmentItems: [],
  shipments: [],
  orderItems: [],
  orders: [],
  listings: [],
  costHistories: [],
  variants: [],
  products: [],
  accounts: [],
  warehouses: [],
};

function signInactivityCookie(authUserId, timestampMs = Date.now()) {
  const ts = String(timestampMs);
  const sig = crypto
    .createHmac("sha256", sessionInactivitySecret.trim())
    .update(`${ts}:${authUserId}`)
    .digest("hex");
  return `${ts}.${authUserId}.${sig}`;
}

async function mintLiveTenantSession(supabaseAdmin, label) {
  const password = `OmsB4!${crypto.randomBytes(8).toString("hex")}`;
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
      fullName: `Batch4 ${label} ${runId}`,
      email,
      role: "BUSINESS_OWNER",
      status: "ACTIVE",
    },
  });
  manifest.users.push(user.id);

  const workspace = await prisma.workspace.create({
    data: { name: `WS4 ${label} ${runId}`, ownerId: user.id },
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

async function assertF8SchemaPrerequisites() {
  const migrationRows = await prisma.$queryRaw`
    SELECT "migration_name", "finished_at", "rolled_back_at"
    FROM "_prisma_migrations"
    WHERE "migration_name" = '20261202104500_phase3_2_f8_shipment_readiness'
  `;
  assert.ok(
    Array.isArray(migrationRows) &&
      migrationRows.length === 1 &&
      migrationRows[0].finished_at !== null &&
      migrationRows[0].rolled_back_at === null,
    "F.8 migration 20261202104500_phase3_2_f8_shipment_readiness must be cleanly applied"
  );
}

async function cleanupManifestLeafFirst(supabaseAdmin) {
  if (manifest.workspaces.length > 0 || manifest.users.length > 0 || manifest.auditLogs.length > 0) {
    await prisma.auditLog.deleteMany({
      where: {
        OR: [
          ...(manifest.auditLogs.length ? [{ id: { in: manifest.auditLogs } }] : []),
          ...(manifest.workspaces.length ? [{ workspaceId: { in: manifest.workspaces } }] : []),
          ...(manifest.users.length ? [{ actorId: { in: manifest.users } }] : []),
        ],
      },
    });
  }
  if (manifest.shipmentDispatchItems.length > 0 || manifest.workspaces.length > 0) {
    await prisma.shipmentDispatchItem.deleteMany({
      where: {
        OR: [
          ...(manifest.shipmentDispatchItems.length
            ? [{ id: { in: manifest.shipmentDispatchItems } }]
            : []),
          ...(manifest.workspaces.length ? [{ workspaceId: { in: manifest.workspaces } }] : []),
        ],
      },
    });
  }
  if (manifest.reservations.length > 0 || manifest.workspaces.length > 0) {
    await prisma.inventoryReservation.deleteMany({
      where: {
        OR: [
          ...(manifest.reservations.length ? [{ id: { in: manifest.reservations } }] : []),
          ...(manifest.workspaces.length ? [{ workspaceId: { in: manifest.workspaces } }] : []),
        ],
      },
    });
  }
  if (manifest.shortages.length > 0 || manifest.workspaces.length > 0) {
    await prisma.inventoryShortage.deleteMany({
      where: {
        OR: [
          ...(manifest.shortages.length ? [{ id: { in: manifest.shortages } }] : []),
          ...(manifest.workspaces.length ? [{ workspaceId: { in: manifest.workspaces } }] : []),
        ],
      },
    });
  }
  if (manifest.movements.length > 0 || manifest.workspaces.length > 0) {
    await prisma.inventoryMovement.deleteMany({
      where: {
        OR: [
          ...(manifest.movements.length ? [{ id: { in: manifest.movements } }] : []),
          ...(manifest.workspaces.length ? [{ workspaceId: { in: manifest.workspaces } }] : []),
        ],
      },
    });
  }
  if (manifest.balances.length > 0 || manifest.workspaces.length > 0) {
    await prisma.inventoryBalance.deleteMany({
      where: {
        OR: [
          ...(manifest.balances.length ? [{ id: { in: manifest.balances } }] : []),
          ...(manifest.workspaces.length ? [{ workspaceId: { in: manifest.workspaces } }] : []),
        ],
      },
    });
  }
  if (manifest.shipmentItems.length > 0 || manifest.workspaces.length > 0) {
    await prisma.shipmentItem.deleteMany({
      where: {
        OR: [
          ...(manifest.shipmentItems.length ? [{ id: { in: manifest.shipmentItems } }] : []),
          ...(manifest.workspaces.length ? [{ workspaceId: { in: manifest.workspaces } }] : []),
        ],
      },
    });
  }
  if (manifest.shipments.length > 0 || manifest.workspaces.length > 0) {
    await prisma.shipment.deleteMany({
      where: {
        OR: [
          ...(manifest.shipments.length ? [{ id: { in: manifest.shipments } }] : []),
          ...(manifest.workspaces.length ? [{ workspaceId: { in: manifest.workspaces } }] : []),
        ],
      },
    });
  }
  if (manifest.orderItems.length > 0 || manifest.workspaces.length > 0) {
    await prisma.orderItem.deleteMany({
      where: {
        OR: [
          ...(manifest.orderItems.length ? [{ id: { in: manifest.orderItems } }] : []),
          ...(manifest.workspaces.length ? [{ workspaceId: { in: manifest.workspaces } }] : []),
        ],
      },
    });
  }
  if (manifest.orders.length > 0 || manifest.workspaces.length > 0) {
    await prisma.order.deleteMany({
      where: {
        OR: [
          ...(manifest.orders.length ? [{ id: { in: manifest.orders } }] : []),
          ...(manifest.workspaces.length ? [{ workspaceId: { in: manifest.workspaces } }] : []),
        ],
      },
    });
  }
  if (manifest.listings.length > 0 || manifest.workspaces.length > 0) {
    await prisma.marketplaceListing.deleteMany({
      where: {
        OR: [
          ...(manifest.listings.length ? [{ id: { in: manifest.listings } }] : []),
          ...(manifest.workspaces.length ? [{ workspaceId: { in: manifest.workspaces } }] : []),
        ],
      },
    });
  }
  if (manifest.costHistories.length > 0 || manifest.workspaces.length > 0) {
    await prisma.productCostHistory.deleteMany({
      where: {
        OR: [
          ...(manifest.costHistories.length ? [{ id: { in: manifest.costHistories } }] : []),
          ...(manifest.workspaces.length ? [{ workspaceId: { in: manifest.workspaces } }] : []),
        ],
      },
    });
  }
  if (manifest.variants.length > 0 || manifest.workspaces.length > 0) {
    await prisma.productVariant.deleteMany({
      where: {
        OR: [
          ...(manifest.variants.length ? [{ id: { in: manifest.variants } }] : []),
          ...(manifest.workspaces.length ? [{ workspaceId: { in: manifest.workspaces } }] : []),
        ],
      },
    });
  }
  if (manifest.products.length > 0 || manifest.workspaces.length > 0) {
    await prisma.product.deleteMany({
      where: {
        OR: [
          ...(manifest.products.length ? [{ id: { in: manifest.products } }] : []),
          ...(manifest.workspaces.length ? [{ workspaceId: { in: manifest.workspaces } }] : []),
        ],
      },
    });
  }
  if (manifest.accounts.length > 0 || manifest.workspaces.length > 0) {
    await prisma.marketplaceAccount.deleteMany({
      where: {
        OR: [
          ...(manifest.accounts.length ? [{ id: { in: manifest.accounts } }] : []),
          ...(manifest.workspaces.length ? [{ workspaceId: { in: manifest.workspaces } }] : []),
        ],
      },
    });
  }
  if (manifest.warehouses.length > 0 || manifest.workspaces.length > 0) {
    await prisma.warehouse.deleteMany({
      where: {
        OR: [
          ...(manifest.warehouses.length ? [{ id: { in: manifest.warehouses } }] : []),
          ...(manifest.workspaces.length ? [{ workspaceId: { in: manifest.workspaces } }] : []),
        ],
      },
    });
  }
  if (manifest.workspaces.length > 0) {
    await prisma.workspace.deleteMany({ where: { id: { in: manifest.workspaces } } });
  }
  if (manifest.users.length > 0) {
    await prisma.user.deleteMany({ where: { id: { in: manifest.users } } });
  }
  for (const authId of manifest.authUsers) {
    try {
      await supabaseAdmin.auth.admin.deleteUser(authId);
    } catch {
      // Ignore already-deleted Auth users
    }
  }
}

test("Batch 4 Live PostgreSQL OrderService, ShipmentService & Phase 3.1J Concurrency Suite", async (t) => {
  const supabaseAdmin = createClient(supabaseUrl, supabaseServiceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const mutatedVariantIdsA = new Set();

  after(async () => {
    try {
      await cleanupManifestLeafFirst(supabaseAdmin);

      const wsFilter = { workspaceId: { in: manifest.workspaces } };
      const residualCounts = manifest.workspaces.length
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
      assert.deepStrictEqual(
        residualCounts,
        residualCounts.map(() => 0),
        "Zero residual Batch 4 test rows may remain after cleanup"
      );
    } finally {
      await prisma.$disconnect();
    }
  });

  await assertF8SchemaPrerequisites();

  const tenantA = await mintLiveTenantSession(supabaseAdmin, "ownerA");
  const tenantB = await mintLiveTenantSession(supabaseAdmin, "ownerB");
  const ctxA = tenantA.tenantContext;
  const ctxB = tenantB.tenantContext;

  await ensureWorkspaceWarehouse(ctxA, { code: "MAIN", name: "Primary A" });
  await ensureWorkspaceWarehouse(ctxB, { code: "MAIN", name: "Primary B" });

  const accFkA = await prisma.marketplaceAccount.create({
    data: {
      workspaceId: tenantA.workspace.id,
      channel: "FLIPKART",
      displayName: "Flipkart Store A",
      externalSellerId: `sel_fk_a_${runId}`,
    },
  });
  manifest.accounts.push(accFkA.id);

  const accMeeshoA = await prisma.marketplaceAccount.create({
    data: {
      workspaceId: tenantA.workspace.id,
      channel: "MEESHO",
      displayName: "Meesho Store A",
      externalSellerId: `sel_me_a_${runId}`,
    },
  });
  manifest.accounts.push(accMeeshoA.id);

  const accFkB = await prisma.marketplaceAccount.create({
    data: {
      workspaceId: tenantB.workspace.id,
      channel: "FLIPKART",
      displayName: "Flipkart Store B",
      externalSellerId: `sel_fk_b_${runId}`,
    },
  });
  manifest.accounts.push(accFkB.id);

  const prodActive = await createProduct(ctxA, { title: `Kurta Set ${runId}`, status: "ACTIVE" });
  const prodDraft = await createProduct(ctxA, { title: `Draft Dress ${runId}`, status: "DRAFT" });
  const varA = await createProductVariant(ctxA, {
    productId: prodActive.id,
    internalSku: `SKU-A-${runId}`,
    isActive: true,
  });
  const varB = await createProductVariant(ctxA, {
    productId: prodActive.id,
    internalSku: `SKU-B-${runId}`,
    isActive: true,
  });
  const varInactive = await createProductVariant(ctxA, {
    productId: prodActive.id,
    internalSku: `SKU-INACT-${runId}`,
    isActive: false,
  });
  const varDraftProd = await createProductVariant(ctxA, {
    productId: prodDraft.id,
    internalSku: `SKU-DRAFT-${runId}`,
    isActive: true,
  });
  const varNoCost = await createProductVariant(ctxA, {
    productId: prodActive.id,
    internalSku: `SKU-NOCOST-${runId}`,
    isActive: true,
  });

  mutatedVariantIdsA.add(varA.id);
  mutatedVariantIdsA.add(varB.id);
  mutatedVariantIdsA.add(varNoCost.id);

  const pastTime = new Date(Date.now() - 60_000).toISOString();
  await updateVariantCost(ctxA, {
    variantId: varA.id,
    costPrice: "145.50",
    effectiveFrom: pastTime,
    reason: "Initial batch cost",
  });
  await updateVariantCost(ctxA, {
    variantId: varB.id,
    costPrice: "220.00",
    effectiveFrom: pastTime,
    reason: "Initial B cost",
  });

  await importOpeningStock(ctxA, {
    productVariantId: varA.id,
    onHandQty: 30,
    safetyStockQty: 2,
    idempotencyKey: `open:${runId}:varA`,
  });
  await importOpeningStock(ctxA, {
    productVariantId: varB.id,
    onHandQty: 25,
    safetyStockQty: 0,
    idempotencyKey: `open:${runId}:varB`,
  });
  await importOpeningStock(ctxA, {
    productVariantId: varNoCost.id,
    onHandQty: 10,
    safetyStockQty: 0,
    idempotencyKey: `open:${runId}:varNoCost`,
  });

  const prodWsB = await createProduct(ctxB, { title: `Tenant B Item ${runId}`, status: "ACTIVE" });
  const varWsB = await createProductVariant(ctxB, {
    productId: prodWsB.id,
    internalSku: `SKU-WSB-${runId}`,
    isActive: true,
  });

  await t.test("1. OrderService Ingestion, Idempotent Replay/P2002 Race, Cross-Workspace Isolation, F.4 Mapping & F.1 COD Matrix", async () => {
    // Cross-workspace account rejected with 404
    await assert.rejects(
      () =>
        ingestMarketplaceOrder(ctxA, {
          marketplaceAccountId: accFkB.id,
          externalOrderId: `CROSS-ACC-${runId}`,
          paymentMethod: "PREPAID",
          subtotalAmount: "100.00",
          totalAmount: "100.00",
          orderedAt: new Date().toISOString(),
          items: [
            {
              externalLineKey: "L1",
              externalSku: "X1",
              quantity: 1,
              unitPrice: "100.00",
              lineTotal: "100.00",
            },
          ],
        }),
      (err) => err instanceof DomainNotFoundError
    );

    // Concurrent F.3 P2002 idempotency race: 2 parallel ingest calls with identical payload
    const codPayload = {
      marketplaceAccountId: accMeeshoA.id,
      ingestionSource: "CSV_XLSX_IMPORT",
      externalOrderId: `ME-CONC-${runId}`,
      paymentMethod: "COD",
      subtotalAmount: "600.00",
      discountAmount: "50.00",
      totalAmount: "550.00",
      orderedAt: "2026-12-01T08:00:00.000Z",
      items: [
        {
          externalLineKey: "LINE-1",
          externalSku: `ME-SKU-${runId}`,
          productVariantId: null, // Unmapped line allowed per F.4
          quantity: 2,
          unitPrice: "300.00",
          lineTotal: "600.00",
        },
      ],
    };

    const [r1, r2] = await Promise.all([
      ingestMarketplaceOrder(ctxA, codPayload),
      ingestMarketplaceOrder(ctxA, codPayload),
    ]);
    assert.strictEqual(r1.order.id, r2.order.id);
    assert.notStrictEqual(r1.idempotent, r2.idempotent, "Exactly one winner creates & one replays cleanly");
    assert.strictEqual(r1.order.channel, "MEESHO");
    assert.strictEqual(r1.order.orderStatus, "PENDING");
    assert.strictEqual(r1.order.codCollectionStatus, "UNVERIFIED");

    // Verify F.4 unmapped line created ZERO reservations & ZERO shortages
    const oiUnmapped = r1.order.items[0];
    assert.strictEqual(oiUnmapped.productVariantId, null);
    assert.strictEqual(
      await prisma.inventoryReservation.count({ where: { orderItemId: oiUnmapped.id } }),
      0
    );
    assert.strictEqual(
      await prisma.inventoryShortage.count({ where: { orderItemId: oiUnmapped.id } }),
      0
    );

    // Conflicting replay returns 409 ORDER_REPLAY_CONFLICT
    await assert.rejects(
      () =>
        ingestMarketplaceOrder(ctxA, {
          ...codPayload,
          totalAmount: "560.00",
        }),
      (err) => err instanceof DomainConflictError && err.reason === "ORDER_REPLAY_CONFLICT"
    );

    // Tenant B cannot read Tenant A order
    await assert.rejects(
      () => getOrderById(ctxB, r1.order.id),
      (err) => err instanceof DomainNotFoundError
    );
    assert.strictEqual((await listOrders(ctxB, { marketplaceAccountId: accFkB.id })).length, 0);

    // F.4 listing account mismatch & inactive/draft variant/product rejection on mapOrderItemSku
    const wrongAccountListing = await upsertMarketplaceListing(ctxA, {
      marketplaceAccountId: accFkA.id,
      externalSku: `ME-SKU-${runId}`,
      productVariantId: varA.id,
    });
    const rightAccountListing = await upsertMarketplaceListing(ctxA, {
      marketplaceAccountId: accMeeshoA.id,
      externalSku: `ME-SKU-${runId}`,
      productVariantId: varA.id,
    });

    await assert.rejects(
      () =>
        mapOrderItemSku(ctxA, {
          orderItemId: oiUnmapped.id,
          productVariantId: varA.id,
          marketplaceListingId: wrongAccountListing.id,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "MARKETPLACE_ACCOUNT_MISMATCH"
    );
    await assert.rejects(
      () =>
        mapOrderItemSku(ctxA, {
          orderItemId: oiUnmapped.id,
          productVariantId: varInactive.id,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "INACTIVE_VARIANT_MAPPING"
    );
    await assert.rejects(
      () =>
        mapOrderItemSku(ctxA, {
          orderItemId: oiUnmapped.id,
          productVariantId: varDraftProd.id,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "INACTIVE_PRODUCT_MAPPING"
    );
    await assert.rejects(
      () =>
        mapOrderItemSku(ctxA, {
          orderItemId: oiUnmapped.id,
          productVariantId: varWsB.id,
        }),
      (err) => err instanceof DomainNotFoundError
    );

    const mapped = await mapOrderItemSku(ctxA, {
      orderItemId: oiUnmapped.id,
      productVariantId: varA.id,
      marketplaceListingId: rightAccountListing.id,
    });
    assert.strictEqual(mapped.orderItem.productVariantId, varA.id);

    // F.1 dedicated COD transitions & idempotency
    const codKey1 = `cod:${runId}:part1`;
    const partCod = await updateOrderCodStatus(ctxA, {
      orderId: r1.order.id,
      codCollectionStatus: "PARTIALLY_COLLECTED",
      codCollectedAmount: "200.00",
      idempotencyKey: codKey1,
    });
    assert.strictEqual(partCod.idempotent, false);
    assert.strictEqual(partCod.order.codCollectionStatus, "PARTIALLY_COLLECTED");

    const partCodReplay = await updateOrderCodStatus(ctxA, {
      orderId: r1.order.id,
      codCollectionStatus: "PARTIALLY_COLLECTED",
      codCollectedAmount: "200.00",
      idempotencyKey: codKey1,
    });
    assert.strictEqual(partCodReplay.idempotent, true);

    await assert.rejects(
      () =>
        updateOrderCodStatus(ctxA, {
          orderId: r1.order.id,
          codCollectionStatus: "COLLECTED",
          codCollectedAmount: "550.00",
          idempotencyKey: codKey1,
        }),
      (err) => err instanceof IdempotencyConflictError && err.statusCode === 409
    );

    const fullCod = await updateOrderCodStatus(ctxA, {
      orderId: r1.order.id,
      codCollectionStatus: "COLLECTED",
      codCollectedAmount: "550.00",
    });
    assert.strictEqual(fullCod.order.codCollectionStatus, "COLLECTED");

    // F.3: Replay of original unmapped+UNVERIFIED ingestion payload AFTER COD update & mapping still succeeds cleanly!
    const postEvolutionReplay = await ingestMarketplaceOrder(ctxA, codPayload);
    assert.strictEqual(postEvolutionReplay.idempotent, true);
    assert.strictEqual(postEvolutionReplay.order.codCollectionStatus, "COLLECTED");
    assert.strictEqual(postEvolutionReplay.order.items[0].productVariantId, varA.id);

    // Batch ingest test (CSV_XLSX_IMPORT)
    const batchRes = await ingestMarketplaceOrdersBatch(ctxA, {
      marketplaceAccountId: accFkA.id,
      ingestionSource: "CSV_XLSX_IMPORT",
      orders: [
        {
          externalOrderId: `BATCH-1-${runId}`,
          paymentMethod: "PREPAID",
          subtotalAmount: "300.00",
          totalAmount: "300.00",
          orderedAt: "2026-12-01T09:00:00.000Z",
          items: [
            {
              externalLineKey: "L1",
              externalSku: `SKU-B-${runId}`,
              productVariantId: varB.id,
              quantity: 1,
              unitPrice: "300.00",
              lineTotal: "300.00",
            },
          ],
        },
      ],
    });
    assert.strictEqual(batchRes.length, 1);
    assert.strictEqual(batchRes[0].order.channel, "FLIPKART");
  });

  await t.test("2. F.5 & F.6 Order Cancellation (shortage_first, Option A, unpack_first, Readiness Invalidation & Atomicity)", async () => {
    const varCanc = await createProductVariant(ctxA, {
      productId: prodActive.id,
      internalSku: `SKU-CANC-${runId}`,
      isActive: true,
    });
    mutatedVariantIdsA.add(varCanc.id);
    await importOpeningStock(ctxA, {
      productVariantId: varCanc.id,
      onHandQty: 3,
      safetyStockQty: 0,
      idempotencyKey: `open:${runId}:varCanc`,
    });

    // Order with 6 units on OI1 (we will reserve 5 -> creates 3 reserved + 2 shortage, leaving 1 uncommitted!)
    // plus OI2 mapped with 2 uncommitted units so partial vs full orderStatus can be verified.
    const ordRes = await ingestMarketplaceOrder(ctxA, {
      marketplaceAccountId: accFkA.id,
      externalOrderId: `ORD-CANC-${runId}`,
      paymentMethod: "PREPAID",
      subtotalAmount: "800.00",
      totalAmount: "800.00",
      orderedAt: new Date().toISOString(),
      items: [
        {
          externalLineKey: "LINE-1",
          externalSku: `SKU-CANC-${runId}`,
          productVariantId: varCanc.id,
          quantity: 6,
          unitPrice: "100.00",
          lineTotal: "600.00",
        },
        {
          externalLineKey: "LINE-2",
          externalSku: `SKU-CANC-${runId}`,
          productVariantId: varCanc.id,
          quantity: 2,
          unitPrice: "100.00",
          lineTotal: "200.00",
        },
      ],
    });
    const oi1 = ordRes.order.items.find((i) => i.externalLineKey === "LINE-1");
    const oi2 = ordRes.order.items.find((i) => i.externalLineKey === "LINE-2");

    // Reserve 5 of 6 on OI1 -> reserved=3, shortage=2, uncommitted=1
    await reserveInventoryForOrderItem(ctxA, {
      orderItemId: oi1.id,
      requestedQty: 5,
      idempotencyKey: `res:${runId}:cancOi1`,
    });

    // Allocate 2 units onto Shipment S1 and pack 1 of those 2 units -> packed=1, unpackedUndispatched=1, unallocatedReserved=1
    const s1Created = await createShipment(ctxA, {
      orderId: ordRes.order.id,
      items: [{ orderItemId: oi1.id, allocatedQty: 2 }],
    });
    const s1Id = s1Created.shipment.id;
    const s1ItemId = s1Created.shipment.items[0].id;
    await packShipmentItems(ctxA, {
      shipmentId: s1Id,
      items: [{ shipmentItemId: s1ItemId, packedQty: 1 }],
    });

    // F.6: Partial cancellation (1 < shortage=2) fails with 409 PARTIAL_SHORTAGE_CANCELLATION_NOT_SUPPORTED
    await assert.rejects(
      () =>
        cancelOrderItems(ctxA, {
          orderId: ordRes.order.id,
          items: [{ orderItemId: oi1.id, cancelQty: 1 }],
        }),
      (err) =>
        err instanceof DomainConflictError &&
        err.statusCode === 409 &&
        err.reason === "PARTIAL_SHORTAGE_CANCELLATION_NOT_SUPPORTED"
    );

    // F.6 unpack_first: Cancelling all 6 units on OI1 touches packed=1 -> fails closed 409 without mutating DB!
    await assert.rejects(
      () =>
        cancelOrderItems(ctxA, {
          orderId: ordRes.order.id,
          items: [{ orderItemId: oi1.id, cancelQty: 6 }],
        }),
      (err) =>
        err instanceof DomainConflictError &&
        err.statusCode === 409 &&
        err.reason === "PACKED_QUANTITY_UNPACK_REQUIRED"
    );

    // Cancelling 5 units (2 shortage + 1 uncommitted + 1 unallocatedReserved + 1 unpackedUndispatched):
    // succeeds cleanly, cancels shortage (CANCELLED), releases 2 reserved, invalidates S1 readiness, leaves Order PENDING (OI2 still open)!
    const canc5 = await cancelOrderItems(ctxA, {
      orderId: ordRes.order.id,
      idempotencyKey: `canc:${runId}:oi1:5`,
      reason: "Partial cancel before dispatch",
      items: [{ orderItemId: oi1.id, cancelQty: 5 }],
    });
    assert.strictEqual(canc5.orderStatus, "PENDING");
    assert.strictEqual(canc5.cancelledOrderToCancelled, false);
    assert.strictEqual(canc5.partitions[0].takenShortage, 2);
    assert.strictEqual(canc5.partitions[0].takenUncommitted, 1);
    assert.strictEqual(canc5.partitions[0].takenUnallocatedReserved, 1);
    assert.strictEqual(canc5.partitions[0].takenUndispatchedAllocated, 1);

    const s1AfterCanc = await getShipmentById(ctxA, s1Id);
    assert.strictEqual(s1AfterCanc.items[0].cancelledQty, 1);
    assert.strictEqual(s1AfterCanc.items[0].packedQty, 1);
    assert.strictEqual(s1AfterCanc.internalStatus, "PACKED"); // active=1 == packed=1, readinessVersion bumped (> 0), readyAt=null
    assert.ok(s1AfterCanc.readinessVersion >= 2);
    assert.strictEqual(s1AfterCanc.readyAt, null);

    // Batch 3 Option A preserved alongside F.6 cancellation on an item with 0 stock:
    // create OPEN shortage(1), cancel(1) -> CANCELLED (leaving 1 uncommitted capacity),
    // then confirm a subsequent reservation with shortageDelta > 0 still fails closed with 409 ORDER_ITEM_SHORTAGE_ALREADY_EXISTS
    const varZeroOptA = await createProductVariant(ctxA, {
      productId: prodActive.id,
      internalSku: `SKU-OPTA-CANC-${runId}`,
      isActive: true,
    });
    mutatedVariantIdsA.add(varZeroOptA.id);
    const ordOptA = await ingestMarketplaceOrder(ctxA, {
      marketplaceAccountId: accFkA.id,
      externalOrderId: `ORD-OPTA-CANC-${runId}`,
      paymentMethod: "PREPAID",
      subtotalAmount: "200.00",
      totalAmount: "200.00",
      orderedAt: new Date().toISOString(),
      items: [
        {
          externalLineKey: "OA-1",
          externalSku: varZeroOptA.internalSku,
          productVariantId: varZeroOptA.id,
          quantity: 2,
          unitPrice: "100.00",
          lineTotal: "200.00",
        },
      ],
    });
    const oiZeroOptA = ordOptA.order.items[0];
    await reserveInventoryForOrderItem(ctxA, {
      orderItemId: oiZeroOptA.id,
      requestedQty: 1,
      idempotencyKey: `res:${runId}:optA:seed`,
      shortageIdempotencyKey: `sh:${runId}:optA:seed`,
    });
    await cancelOrderItems(ctxA, {
      orderId: ordOptA.order.id,
      items: [{ orderItemId: oiZeroOptA.id, cancelQty: 1 }],
    });
    await assert.rejects(
      () =>
        reserveInventoryForOrderItem(ctxA, {
          orderItemId: oiZeroOptA.id,
          requestedQty: 1,
          idempotencyKey: `res:${runId}:optA:afterCancel`,
          shortageIdempotencyKey: `sh:${runId}:optA:afterCancel`,
        }),
      (err) =>
        err instanceof DomainConflictError &&
        err.statusCode === 409 &&
        err.reason === "ORDER_ITEM_SHORTAGE_ALREADY_EXISTS"
    );

    // Idempotent replay of cancelOrderItems returns cleanly
    const canc5Replay = await cancelOrderItems(ctxA, {
      orderId: ordRes.order.id,
      idempotencyKey: `canc:${runId}:oi1:5`,
      reason: "Partial cancel before dispatch",
      items: [{ orderItemId: oi1.id, cancelQty: 5 }],
    });
    assert.strictEqual(canc5Replay.idempotent, true);

    // Full pre-dispatch order cancel sets OrderStatus = CANCELLED when all items can cancel cleanly
    const ordFull = await ingestMarketplaceOrder(ctxA, {
      marketplaceAccountId: accFkA.id,
      externalOrderId: `ORD-FULLCANC-${runId}`,
      paymentMethod: "PREPAID",
      subtotalAmount: "200.00",
      totalAmount: "200.00",
      orderedAt: new Date().toISOString(),
      items: [
        {
          externalLineKey: "LINE-1",
          externalSku: `SKU-A-${runId}`,
          productVariantId: varA.id,
          quantity: 2,
          unitPrice: "100.00",
          lineTotal: "200.00",
        },
      ],
    });
    const fullItem = ordFull.order.items[0];
    await reserveInventoryForOrderItem(ctxA, {
      orderItemId: fullItem.id,
      requestedQty: 2,
      idempotencyKey: `res:${runId}:fullCanc`,
    });
    const fullShp = await createShipment(ctxA, {
      orderId: ordFull.order.id,
      items: [{ orderItemId: fullItem.id, allocatedQty: 2 }],
    });
    const fullRes = await cancelOrder(ctxA, {
      orderId: ordFull.order.id,
      idempotencyKey: `fullcanc:${runId}`,
      reason: "Customer cancelled",
    });
    assert.strictEqual(fullRes.orderStatus, "CANCELLED");
    assert.strictEqual(fullRes.cancelledOrderToCancelled, true);
    const fullShpAfter = await getShipmentById(ctxA, fullShp.shipment.id);
    assert.strictEqual(fullShpAfter.internalStatus, "CANCELLED");

    // Atomic mid-tx cancellation rollback test: OI1 (reserved unallocated) + OI2 (packed in shipment -> fails)
    const ordRb = await ingestMarketplaceOrder(ctxA, {
      marketplaceAccountId: accFkA.id,
      externalOrderId: `ORD-CANC-RB-${runId}`,
      paymentMethod: "PREPAID",
      subtotalAmount: "400.00",
      totalAmount: "400.00",
      orderedAt: new Date().toISOString(),
      items: [
        {
          externalLineKey: "RB-1",
          externalSku: `SKU-A-${runId}`,
          productVariantId: varA.id,
          quantity: 2,
          unitPrice: "100.00",
          lineTotal: "200.00",
        },
        {
          externalLineKey: "RB-2",
          externalSku: `SKU-B-${runId}`,
          productVariantId: varB.id,
          quantity: 2,
          unitPrice: "100.00",
          lineTotal: "200.00",
        },
      ],
    });
    const oiRb1 = ordRb.order.items.find((i) => i.externalLineKey === "RB-1");
    const oiRb2 = ordRb.order.items.find((i) => i.externalLineKey === "RB-2");
    await reserveInventoryForOrderItemsBatch(ctxA, {
      items: [
        { orderItemId: oiRb1.id, requestedQty: 2, idempotencyKey: `res:${runId}:rb1` },
        { orderItemId: oiRb2.id, requestedQty: 2, idempotencyKey: `res:${runId}:rb2` },
      ],
    });
    const shpRb = await createShipment(ctxA, {
      orderId: ordRb.order.id,
      items: [{ orderItemId: oiRb2.id, allocatedQty: 2 }],
    });
    await packShipmentItems(ctxA, {
      shipmentId: shpRb.shipment.id,
      items: [{ shipmentItemId: shpRb.shipment.items[0].id, packedQty: 2 }],
    });

    const balVarABeforeRb = await getInventoryBalance(ctxA, { productVariantId: varA.id });
    const auditBeforeRb = await prisma.auditLog.count({ where: { workspaceId: tenantA.workspace.id } });
    await assert.rejects(
      () => cancelOrder(ctxA, { orderId: ordRb.order.id, reason: "Atomic rollback check" }),
      (err) => err instanceof DomainConflictError && err.reason === "PACKED_QUANTITY_UNPACK_REQUIRED"
    );
    const oiRb1ResAfter = await listOrderItemReservations(ctxA, oiRb1.id);
    assert.strictEqual(oiRb1ResAfter[0].releasedQty, 0, "Mid-tx cancellation failure must roll back OI1 release");
    assert.strictEqual(
      (await getInventoryBalance(ctxA, { productVariantId: varA.id })).reservedQty,
      balVarABeforeRb.reservedQty
    );
    assert.strictEqual(
      await prisma.auditLog.count({ where: { workspaceId: tenantA.workspace.id } }),
      auditBeforeRb
    );
    assert.strictEqual((await getOrderById(ctxA, ordRb.order.id)).orderStatus, "PENDING");

    assert.strictEqual(Boolean(oi2), true);
  });

  await t.test("3. ShipmentService Lifecycle (Phase 3.1J §7.0 Scenarios 1–14, F.7 Cost, F.8 Readiness, F.9 Reversal)", async () => {
    const ordMain = await ingestMarketplaceOrder(ctxA, {
      marketplaceAccountId: accFkA.id,
      externalOrderId: `ORD-SHP-${runId}`,
      paymentMethod: "PREPAID",
      subtotalAmount: "1000.00",
      totalAmount: "1000.00",
      orderedAt: new Date().toISOString(),
      items: [
        {
          externalLineKey: "L-A",
          externalSku: `SKU-A-${runId}`,
          productVariantId: varA.id,
          quantity: 10,
          unitPrice: "100.00",
          lineTotal: "1000.00",
        },
        {
          externalLineKey: "L-NOCOST",
          externalSku: `SKU-NOCOST-${runId}`,
          productVariantId: varNoCost.id,
          estimatedUnitCostSnapshot: null,
          quantity: 2,
          unitPrice: "100.00",
          lineTotal: "200.00",
        },
      ],
    });
    const oiA = ordMain.order.items.find((i) => i.externalLineKey === "L-A");
    const oiNoCost = ordMain.order.items.find((i) => i.externalLineKey === "L-NOCOST");

    // Two distinct reservation rows R1 (4) and R2 (6) for OI_A to test multi-reservation FIFO + descending reversal
    await reserveInventoryForOrderItem(ctxA, {
      orderItemId: oiA.id,
      requestedQty: 4,
      idempotencyKey: `res:${runId}:oiA:R1`,
    });
    await reserveInventoryForOrderItem(ctxA, {
      orderItemId: oiA.id,
      requestedQty: 6,
      idempotencyKey: `res:${runId}:oiA:R2`,
    });
    await reserveInventoryForOrderItem(ctxA, {
      orderItemId: oiNoCost.id,
      requestedQty: 2,
      idempotencyKey: `res:${runId}:oiNoCost`,
    });

    // Cross-order semantic rejection: Shipment(ordMain) cannot allocate OI from another order
    const ordOther = await ingestMarketplaceOrder(ctxA, {
      marketplaceAccountId: accFkA.id,
      externalOrderId: `ORD-OTHER-${runId}`,
      paymentMethod: "PREPAID",
      subtotalAmount: "100.00",
      totalAmount: "100.00",
      orderedAt: new Date().toISOString(),
      items: [
        {
          externalLineKey: "L1",
          externalSku: `SKU-B-${runId}`,
          productVariantId: varB.id,
          quantity: 1,
          unitPrice: "100.00",
          lineTotal: "100.00",
        },
      ],
    });
    await reserveInventoryForOrderItem(ctxA, {
      orderItemId: ordOther.order.items[0].id,
      requestedQty: 1,
      idempotencyKey: `res:${runId}:ordOther`,
    });
    await assert.rejects(
      () =>
        createShipment(ctxA, {
          orderId: ordMain.order.id,
          items: [{ orderItemId: ordOther.order.items[0].id, allocatedQty: 1 }],
        }),
      (err) => err instanceof DomainConflictError && err.reason === "SHIPMENT_ORDER_MISMATCH"
    );

    // Scenario #1: Newly created shipment is not ready (0, null, null) -> PENDING
    const createdShp = await createShipment(ctxA, {
      orderId: ordMain.order.id,
      externalShipmentId: `EXT-SHP-${runId}`,
      items: [{ orderItemId: oiA.id, allocatedQty: 10 }],
    });
    const shpId = createdShp.shipment.id;
    const siAId = createdShp.shipment.items[0].id;
    assert.strictEqual(createdShp.shipment.readinessVersion, 0);
    assert.strictEqual(createdShp.shipment.readyVersion, null);
    assert.strictEqual(createdShp.shipment.readyAt, null);
    assert.strictEqual(createdShp.shipment.internalStatus, "PENDING");
    assert.strictEqual(isShipmentReady(createdShp.shipment), false);

    // Duplicate externalShipmentId replays if identical & conflicts if different
    const replayShp = await createShipment(ctxA, {
      orderId: ordMain.order.id,
      externalShipmentId: `EXT-SHP-${runId}`,
      items: [{ orderItemId: oiA.id, allocatedQty: 10 }],
    });
    assert.strictEqual(replayShp.idempotent, true);
    await assert.rejects(
      () =>
        createShipment(ctxA, {
          orderId: ordMain.order.id,
          externalShipmentId: `EXT-SHP-${runId}`,
          carrierName: "Different",
          items: [{ orderItemId: oiA.id, allocatedQty: 10 }],
        }),
      (err) => err instanceof DomainConflictError && err.reason === "SHIPMENT_REPLAY_CONFLICT"
    );

    // Cross-workspace getShipmentById rejected
    await assert.rejects(
      () => getShipmentById(ctxB, shpId),
      (err) => err instanceof DomainNotFoundError
    );
    assert.strictEqual((await listShipments(ctxB)).length, 0);

    // Pack partially (4/10) -> PARTIALLY_PACKED, bump readinessVersion 0->1
    const packPartial = await packShipmentItems(ctxA, {
      shipmentId: shpId,
      items: [{ shipmentItemId: siAId, packedQty: 4 }],
    });
    assert.strictEqual(packPartial.shipment.internalStatus, "PARTIALLY_PACKED");
    assert.strictEqual(packPartial.shipment.readinessVersion, 1);

    // Unpack attempt rejected (UNPACK_NOT_SUPPORTED)
    await assert.rejects(
      () =>
        packShipmentItems(ctxA, {
          shipmentId: shpId,
          items: [{ shipmentItemId: siAId, packedQty: 2 }],
        }),
      (err) => err instanceof DomainConflictError && err.reason === "UNPACK_NOT_SUPPORTED"
    );

    // Scenario #9: Unready first dispatch rejected with 409 SHIPMENT_NOT_READY
    await assert.rejects(
      () =>
        dispatchShipment(ctxA, {
          shipmentId: shpId,
          dispatchEventId: `disp:${runId}:early`,
          items: [{ shipmentItemId: siAId, dispatchQty: 4 }],
        }),
      (err) => err instanceof DomainConflictError && err.reason === "SHIPMENT_NOT_READY"
    );

    // Pack fully (10/10) -> PACKED (readinessVersion=2, readyVersion=null)
    const packFull = await packShipmentItems(ctxA, {
      shipmentId: shpId,
      items: [{ shipmentItemId: siAId, packedQty: 10 }],
    });
    assert.strictEqual(packFull.shipment.internalStatus, "PACKED");
    assert.strictEqual(packFull.shipment.readinessVersion, 2);

    // Scenario #3: AWB / label metadata updates neither establish nor invalidate readiness
    const metaPre = await updateShipmentMetadata(ctxA, {
      shipmentId: shpId,
      carrierName: "Delhivery",
      awbNumber: `AWB1-${runId}`,
      labelUrl: "https://labels.example.com/1.pdf",
    });
    assert.strictEqual(metaPre.readinessVersion, 2);
    assert.strictEqual(metaPre.readyVersion, null);
    assert.strictEqual(metaPre.internalStatus, "PACKED");

    // Scenario #2: markShipmentReadyToDispatch sets readyVersion=2, readyAt != null -> READY_TO_DISPATCH
    const marked1 = await markShipmentReadyToDispatch(ctxA, {
      shipmentId: shpId,
      idempotencyKey: `ready:${runId}:v2`,
    });
    assert.strictEqual(marked1.shipment.readinessVersion, 2);
    assert.strictEqual(marked1.shipment.readyVersion, 2);
    assert.ok(marked1.shipment.readyAt instanceof Date);
    assert.strictEqual(marked1.shipment.internalStatus, "READY_TO_DISPATCH");

    // Metadata update AFTER readiness approval does NOT invalidate readiness (Scenario #3)
    const metaPost = await updateShipmentMetadata(ctxA, {
      shipmentId: shpId,
      trackingUrl: "https://track.example.com/1",
    });
    assert.strictEqual(metaPost.readinessVersion, 2);
    assert.strictEqual(metaPost.readyVersion, 2);

    // Scenario #8: No-op pack & no-op allocate do NOT increment readinessVersion or clear readiness!
    const noopPack = await packShipmentItems(ctxA, {
      shipmentId: shpId,
      items: [{ shipmentItemId: siAId, packedQty: 10 }],
    });
    assert.strictEqual(noopPack.changed, false);
    assert.strictEqual(noopPack.shipment.readinessVersion, 2);
    assert.strictEqual(noopPack.shipment.readyVersion, 2);

    const noopAlloc = await allocateShipmentItems(ctxA, {
      shipmentId: shpId,
      items: [{ orderItemId: oiA.id, allocatedQty: 10 }],
    });
    assert.strictEqual(noopAlloc.changed, false);
    assert.strictEqual(noopAlloc.shipment.readinessVersion, 2);
    assert.strictEqual(noopAlloc.shipment.readyVersion, 2);

    // Scenario #6: Adding & removing another ShipmentItem invalidates readiness (2 -> 3 -> 4)
    const addSiRes = await allocateShipmentItems(ctxA, {
      shipmentId: shpId,
      items: [{ orderItemId: oiNoCost.id, allocatedQty: 1 }],
    });
    assert.strictEqual(addSiRes.changed, true);
    assert.strictEqual(addSiRes.shipment.readinessVersion, 3);
    assert.strictEqual(addSiRes.shipment.readyVersion, null);
    assert.strictEqual(addSiRes.shipment.readyAt, null);
    assert.strictEqual(addSiRes.shipment.internalStatus, "PARTIALLY_PACKED");

    const siNoCost = addSiRes.shipment.items.find((i) => i.orderItemId === oiNoCost.id);
    const remSiRes = await removeShipmentItem(ctxA, {
      shipmentId: shpId,
      shipmentItemId: siNoCost.id,
    });
    assert.strictEqual(remSiRes.shipment.readinessVersion, 4);
    assert.strictEqual(remSiRes.shipment.readyVersion, null);
    assert.strictEqual(remSiRes.shipment.internalStatus, "PACKED");

    // Raw DB check of Scenario #10 (stale readiness where readyVersion < readinessVersion blocked)
    // Wait: Shipment_ready_version_eq_chk prevents stale persistence at DB level, so invalidation sets readyVersion=null;
    // verify Scenario #9/#10 rejection on invalidated shipment before re-marking ready:
    await assert.rejects(
      () =>
        dispatchShipment(ctxA, {
          shipmentId: shpId,
          dispatchEventId: `disp:${runId}:postInv`,
          items: [{ shipmentItemId: siAId, dispatchQty: 6 }],
        }),
      (err) => err instanceof DomainConflictError && err.reason === "SHIPMENT_NOT_READY"
    );

    // Re-approve readiness at version 4 (Scenario #2 / #11 prerequisite)
    const markedReadyV4 = await markShipmentReadyToDispatch(ctxA, {
      shipmentId: shpId,
      idempotencyKey: `ready:${runId}:v4`,
    });
    assert.strictEqual(markedReadyV4.shipment.readinessVersion, 4);
    assert.strictEqual(markedReadyV4.shipment.readyVersion, 4);
    assert.strictEqual(markedReadyV4.shipment.internalStatus, "READY_TO_DISPATCH");

    // Batch 3 allocation protection check: cannot directly release OI_A's allocated reservations while undispatched!
    await assert.rejects(
      () =>
        releaseOrderItemReservations(ctxA, {
          orderItemId: oiA.id,
          qty: 1,
          idempotencyKey: `rel:${runId}:blockedBySi`,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "SHIPMENT_ALLOCATION_CONFLICT"
    );

    // Scenario #11: Valid first partial dispatch (D1 = 7 units across R1=4 + R2=3)
    const balBeforeD1 = await getInventoryBalance(ctxA, { productVariantId: varA.id });
    const d1Key = `disp:${runId}:D1`;
    const disp1 = await dispatchShipment(ctxA, {
      shipmentId: shpId,
      dispatchEventId: d1Key,
      items: [{ shipmentItemId: siAId, dispatchQty: 7 }],
    });
    assert.strictEqual(disp1.idempotent, false);
    assert.strictEqual(disp1.shipment.internalStatus, "PARTIALLY_DISPATCHED");
    assert.ok(disp1.shipment.dispatchedAt instanceof Date);
    const firstDispatchedAt = disp1.shipment.dispatchedAt;
    assert.strictEqual(disp1.dispatchItems.length, 1);
    assert.strictEqual(disp1.dispatchItems[0].entryType, "DISPATCH");
    assert.strictEqual(String(disp1.dispatchItems[0].dispatchUnitCostSnapshot), "145.5");
    assert.strictEqual(disp1.dispatchItems[0].reservationAllocationsJson.length, 2); // R1(4) + R2(3)
    const balAfterD1 = await getInventoryBalance(ctxA, { productVariantId: varA.id });
    assert.strictEqual(balAfterD1.onHandQty, balBeforeD1.onHandQty - 7);
    assert.strictEqual(balAfterD1.reservedQty, balBeforeD1.reservedQty - 7);

    // P2002 / Idempotent dispatch replay + conflict check
    const disp1Replay = await dispatchShipment(ctxA, {
      shipmentId: shpId,
      dispatchEventId: d1Key,
      items: [{ shipmentItemId: siAId, dispatchQty: 7 }],
    });
    assert.strictEqual(disp1Replay.idempotent, true);
    await assert.rejects(
      () =>
        dispatchShipment(ctxA, {
          shipmentId: shpId,
          dispatchEventId: d1Key,
          items: [{ shipmentItemId: siAId, dispatchQty: 8 }],
        }),
      (err) => err instanceof IdempotencyConflictError && err.statusCode === 409
    );

    // Scenario #12: Subsequent partial dispatch (D2 = 3 units remaining) without needing re-approval!
    const disp2 = await dispatchShipment(ctxA, {
      shipmentId: shpId,
      dispatchEventId: `disp:${runId}:D2`,
      items: [{ shipmentItemId: siAId, dispatchQty: 3 }],
    });
    assert.strictEqual(disp2.shipment.internalStatus, "DISPATCHED");
    assert.strictEqual(disp2.shipment.items[0].dispatchedQty, 10);
    const d1Id = disp1.dispatchItems[0].id;
    const d2Id = disp2.dispatchItems[0].id;

    // Scenario #13: Reverse D2 (3 units) -> PARTIALLY_DISPATCHED (dispatchedAt retained, readiness preserved!), then reverse D1 (7 units) -> PACKED & readiness invalidated!
    const revD2 = await reverseShipmentDispatch(ctxA, {
      shipmentId: shpId,
      reversalEventId: `rev:${runId}:D2`,
      reason: "Pre-handover partial reversal",
      items: [{ parentDispatchItemId: d2Id, reverseQty: 3 }],
    });
    assert.strictEqual(revD2.shipment.internalStatus, "PARTIALLY_DISPATCHED");
    assert.strictEqual(revD2.shipment.readinessVersion, 4); // dispatchedQty=7 > 0 still
    assert.strictEqual(revD2.shipment.dispatchedAt.getTime(), firstDispatchedAt.getTime());

    // Handed-over protection check (simulated Batch 5 handedOverQty > 0 rejects reversal cleanly)
    const revD1 = await reverseShipmentDispatch(ctxA, {
      shipmentId: shpId,
      reversalEventId: `rev:${runId}:D1`,
      reason: "Full pre-handover reversal",
      items: [{ parentDispatchItemId: d1Id, reverseQty: 7 }],
    });
    assert.strictEqual(revD1.shipment.internalStatus, "PACKED");
    assert.strictEqual(revD1.shipment.items[0].dispatchedQty, 0);
    assert.strictEqual(revD1.shipment.items[0].packedQty, 10); // packedQty preserved!
    assert.strictEqual(revD1.shipment.readinessVersion, 5); // readiness invalidated!
    assert.strictEqual(revD1.shipment.readyVersion, null);
    assert.strictEqual(revD1.shipment.readyAt, null);
    assert.strictEqual(
      revD1.shipment.dispatchedAt.getTime(),
      firstDispatchedAt.getTime(),
      "F.9: Original dispatchedAt must be retained even after full pre-handover reversal"
    );

    // Immutable history preserved: 2 DISPATCH + 2 REVERSAL = 4 ShipmentDispatchItem rows
    assert.strictEqual(revD1.shipment.dispatchItems.length, 4);

    // Reversal idempotent replay + conflict
    const revD1Replay = await reverseShipmentDispatch(ctxA, {
      shipmentId: shpId,
      reversalEventId: `rev:${runId}:D1`,
      reason: "Full pre-handover reversal",
      items: [{ parentDispatchItemId: d1Id, reverseQty: 7 }],
    });
    assert.strictEqual(revD1Replay.idempotent, true);

    // Scenario #14: Re-marking ready after full pre-handover reversal binds readyVersion = 5 and allows clean dispatch
    const remarkAfterRev = await markShipmentReadyToDispatch(ctxA, {
      shipmentId: shpId,
      idempotencyKey: `ready:${runId}:v5`,
    });
    assert.strictEqual(remarkAfterRev.shipment.readinessVersion, 5);
    assert.strictEqual(remarkAfterRev.shipment.readyVersion, 5);
    assert.strictEqual(remarkAfterRev.shipment.internalStatus, "READY_TO_DISPATCH");

    const redispatchAfterRev = await dispatchShipment(ctxA, {
      shipmentId: shpId,
      dispatchEventId: `disp:${runId}:afterRev`,
      items: [{ shipmentItemId: siAId, dispatchQty: 5 }],
    });
    assert.strictEqual(redispatchAfterRev.shipment.internalStatus, "PARTIALLY_DISPATCHED");

    // F.7 missing cost fails closed with 409 DISPATCH_COST_UNAVAILABLE (never ₹0 fallback)
    const noCostShp = await createShipment(ctxA, {
      orderId: ordMain.order.id,
      items: [{ orderItemId: oiNoCost.id, allocatedQty: 1 }],
    });
    await packShipmentItems(ctxA, {
      shipmentId: noCostShp.shipment.id,
      items: [{ shipmentItemId: noCostShp.shipment.items[0].id, packedQty: 1 }],
    });
    await markShipmentReadyToDispatch(ctxA, { shipmentId: noCostShp.shipment.id });
    await assert.rejects(
      () =>
        dispatchShipment(ctxA, {
          shipmentId: noCostShp.shipment.id,
          dispatchEventId: `disp:${runId}:noCost`,
          items: [{ shipmentItemId: noCostShp.shipment.items[0].id, dispatchQty: 1 }],
        }),
      (err) => err instanceof DomainConflictError && err.reason === "DISPATCH_COST_UNAVAILABLE"
    );

    // F.7 estimatedUnitCostSnapshot fallback + F.7 overlapping ProductCostHistory conflict + F.9 handedOver & INVALID_ALLOCATION_SNAPSHOT checks
    const ordFallback = await ingestMarketplaceOrder(ctxA, {
      marketplaceAccountId: accFkA.id,
      externalOrderId: `ORD-F7-F9-${runId}`,
      paymentMethod: "PREPAID",
      subtotalAmount: "300.00",
      totalAmount: "300.00",
      orderedAt: new Date().toISOString(),
      items: [
        {
          externalLineKey: "FB-1",
          externalSku: varNoCost.internalSku,
          productVariantId: varNoCost.id,
          estimatedUnitCostSnapshot: "88.25",
          quantity: 1,
          unitPrice: "150.00",
          lineTotal: "150.00",
        },
        {
          externalLineKey: "OV-1",
          externalSku: varB.internalSku,
          productVariantId: varB.id,
          quantity: 1,
          unitPrice: "150.00",
          lineTotal: "150.00",
        },
      ],
    });
    const oiFb = ordFallback.order.items.find((i) => i.externalLineKey === "FB-1");
    const oiOv = ordFallback.order.items.find((i) => i.externalLineKey === "OV-1");
    await reserveInventoryForOrderItemsBatch(ctxA, {
      items: [
        { orderItemId: oiFb.id, requestedQty: 1, idempotencyKey: `res:${runId}:fb1` },
        { orderItemId: oiOv.id, requestedQty: 1, idempotencyKey: `res:${runId}:ov1` },
      ],
    });

    const shpFb = await createShipment(ctxA, {
      orderId: ordFallback.order.id,
      items: [{ orderItemId: oiFb.id, allocatedQty: 1 }],
    });
    await packShipmentItems(ctxA, {
      shipmentId: shpFb.shipment.id,
      items: [{ shipmentItemId: shpFb.shipment.items[0].id, packedQty: 1 }],
    });
    await markShipmentReadyToDispatch(ctxA, { shipmentId: shpFb.shipment.id });
    const fbDisp = await dispatchShipment(ctxA, {
      shipmentId: shpFb.shipment.id,
      dispatchEventId: `disp:${runId}:fb1`,
      items: [{ shipmentItemId: shpFb.shipment.items[0].id, dispatchQty: 1 }],
    });
    assert.strictEqual(String(fbDisp.dispatchItems[0].dispatchUnitCostSnapshot), "88.25");

    // F.9 handed-over rejection when Batch 5 handedOverQty = 1
    await prisma.shipmentItem.update({
      where: {
        workspaceId_id: { workspaceId: tenantA.workspace.id, id: shpFb.shipment.items[0].id },
      },
      data: { handedOverQty: 1 },
    });
    await assert.rejects(
      () =>
        reverseShipmentDispatch(ctxA, {
          shipmentId: shpFb.shipment.id,
          reversalEventId: `rev:${runId}:fbHandedOver`,
          items: [{ parentDispatchItemId: fbDisp.dispatchItems[0].id, reverseQty: 1 }],
        }),
      (err) =>
        err instanceof DomainConflictError && err.reason === "HANDED_OVER_DISPATCH_NOT_REVERSIBLE"
    );

    // Reset handedOverQty=0 and corrupt reservationAllocationsJson to prove fail-closed INVALID_ALLOCATION_SNAPSHOT in live PostgreSQL
    await prisma.shipmentItem.update({
      where: {
        workspaceId_id: { workspaceId: tenantA.workspace.id, id: shpFb.shipment.items[0].id },
      },
      data: { handedOverQty: 0 },
    });
    await prisma.shipmentDispatchItem.update({
      where: {
        workspaceId_id: { workspaceId: tenantA.workspace.id, id: fbDisp.dispatchItems[0].id },
      },
      data: { reservationAllocationsJson: [{ malformed: true }] },
    });
    await assert.rejects(
      () =>
        reverseShipmentDispatch(ctxA, {
          shipmentId: shpFb.shipment.id,
          reversalEventId: `rev:${runId}:fbMalformed`,
          items: [{ parentDispatchItemId: fbDisp.dispatchItems[0].id, reverseQty: 1 }],
        }),
      (err) => err instanceof DomainConflictError && err.reason === "INVALID_ALLOCATION_SNAPSHOT"
    );

    // F.7 overlapping ProductCostHistory conflict check on varOverlap
    const varOverlap = await createProductVariant(ctxA, {
      productId: prodActive.id,
      internalSku: `SKU-OVLP-${runId}`,
      isActive: true,
    });
    mutatedVariantIdsA.add(varOverlap.id);
    await importOpeningStock(ctxA, {
      productVariantId: varOverlap.id,
      onHandQty: 5,
      safetyStockQty: 0,
      idempotencyKey: `open:${runId}:ovlp`,
    });
    await prisma.productCostHistory.createMany({
      data: [
        {
          workspaceId: tenantA.workspace.id,
          productVariantId: varOverlap.id,
          costPrice: "100.00",
          effectiveFrom: new Date(Date.now() - 120_000),
          effectiveTo: new Date(Date.now() + 120_000),
        },
        {
          workspaceId: tenantA.workspace.id,
          productVariantId: varOverlap.id,
          costPrice: "110.00",
          effectiveFrom: new Date(Date.now() - 60_000),
          effectiveTo: new Date(Date.now() + 60_000),
        },
      ],
    });
    const ordOvlp = await ingestMarketplaceOrder(ctxA, {
      marketplaceAccountId: accFkA.id,
      externalOrderId: `ORD-OVLP-${runId}`,
      paymentMethod: "PREPAID",
      subtotalAmount: "100.00",
      totalAmount: "100.00",
      orderedAt: new Date().toISOString(),
      items: [
        {
          externalLineKey: "L1",
          externalSku: varOverlap.internalSku,
          productVariantId: varOverlap.id,
          quantity: 1,
          unitPrice: "100.00",
          lineTotal: "100.00",
        },
      ],
    });
    const oiOvlp = ordOvlp.order.items[0];
    await reserveInventoryForOrderItem(ctxA, {
      orderItemId: oiOvlp.id,
      requestedQty: 1,
      idempotencyKey: `res:${runId}:ovlpItem`,
    });
    const shpOvlp = await createShipment(ctxA, {
      orderId: ordOvlp.order.id,
      items: [{ orderItemId: oiOvlp.id, allocatedQty: 1 }],
    });
    await packShipmentItems(ctxA, {
      shipmentId: shpOvlp.shipment.id,
      items: [{ shipmentItemId: shpOvlp.shipment.items[0].id, packedQty: 1 }],
    });
    await markShipmentReadyToDispatch(ctxA, { shipmentId: shpOvlp.shipment.id });
    await assert.rejects(
      () =>
        dispatchShipment(ctxA, {
          shipmentId: shpOvlp.shipment.id,
          dispatchEventId: `disp:${runId}:ovlpErr`,
          items: [{ shipmentItemId: shpOvlp.shipment.items[0].id, dispatchQty: 1 }],
        }),
      (err) => err instanceof DomainConflictError && err.reason === "COST_SNAPSHOT_AMBIGUOUS"
    );

    // Confirm OrderStatus remained PENDING throughout all shipment lifecycle events (F.5)
    const finalMainOrder = await getOrderById(ctxA, ordMain.order.id);
    assert.strictEqual(finalMainOrder.orderStatus, "PENDING");
  });

  await t.test("4. Phase 3.1J §7.0 Live PostgreSQL Concurrency Scenarios #15, #16, #17, and #20", async () => {
    // Helper to quickly provision a reserved, packed shipment ready for racing
    const setupShipmentFixture = async (suffix, var1, var2, qty1, qty2) => {
      const ord = await ingestMarketplaceOrder(ctxA, {
        marketplaceAccountId: accFkA.id,
        externalOrderId: `CONC-ORD-${suffix}-${runId}`,
        paymentMethod: "PREPAID",
        subtotalAmount: "400.00",
        totalAmount: "400.00",
        orderedAt: new Date().toISOString(),
        items: [
          {
            externalLineKey: "L1",
            externalSku: var1.internalSku,
            productVariantId: var1.id,
            quantity: qty1,
            unitPrice: "100.00",
            lineTotal: "200.00",
          },
          {
            externalLineKey: "L2",
            externalSku: var2.internalSku,
            productVariantId: var2.id,
            quantity: qty2,
            unitPrice: "100.00",
            lineTotal: "200.00",
          },
        ],
      });
      const o1 = ord.order.items.find((i) => i.externalLineKey === "L1");
      const o2 = ord.order.items.find((i) => i.externalLineKey === "L2");
      await reserveInventoryForOrderItemsBatch(ctxA, {
        items: [
          { orderItemId: o1.id, requestedQty: qty1, idempotencyKey: `res:${runId}:${suffix}:1` },
          { orderItemId: o2.id, requestedQty: qty2, idempotencyKey: `res:${runId}:${suffix}:2` },
        ],
      });
      return { order: ord.order, o1, o2 };
    };

    // Isolated variants specifically for Scenarios #15 and #16 so each race has clean stock & exact balance deltas
    const varConc15 = await createProductVariant(ctxA, {
      productId: prodActive.id,
      internalSku: `SKU-C15-${runId}`,
      isActive: true,
    });
    const varConc16 = await createProductVariant(ctxA, {
      productId: prodActive.id,
      internalSku: `SKU-C16-${runId}`,
      isActive: true,
    });
    mutatedVariantIdsA.add(varConc15.id);
    mutatedVariantIdsA.add(varConc16.id);
    await updateVariantCost(ctxA, {
      variantId: varConc15.id,
      costPrice: "150.00",
      effectiveFrom: pastTime,
      reason: "Scenario 15 concurrency cost",
    });
    await updateVariantCost(ctxA, {
      variantId: varConc16.id,
      costPrice: "175.00",
      effectiveFrom: pastTime,
      reason: "Scenario 16 concurrency cost",
    });
    await importOpeningStock(ctxA, {
      productVariantId: varConc15.id,
      onHandQty: 100,
      safetyStockQty: 0,
      idempotencyKey: `open:${runId}:c15`,
    });
    await importOpeningStock(ctxA, {
      productVariantId: varConc16.id,
      onHandQty: 100,
      safetyStockQty: 0,
      idempotencyKey: `open:${runId}:c16`,
    });

    const getOrderItemReservedTotals = async (orderItemId) => {
      const rows = await listOrderItemReservations(ctxA, orderItemId);
      return {
        reservedQty: rows.reduce((s, r) => s + r.reservedQty, 0),
        releasedQty: rows.reduce((s, r) => s + r.releasedQty, 0),
        consumedQty: rows.reduce((s, r) => s + r.consumedQty, 0),
      };
    };

    const getShipmentAuditCounts = async (shipmentId) => {
      const logs = await prisma.auditLog.findMany({
        where: {
          workspaceId: tenantA.workspace.id,
          resource: "Shipment",
          resourceId: shipmentId,
        },
        select: { action: true, idempotencyKey: true, metadata: true },
      });
      return logs;
    };

    // =========================================================================
    // Scenario #15 — Readiness Marking Races
    // =========================================================================

    // #15.0: markShipmentReadyToDispatch vs allocation quantity change (2 -> 4)
    const f15Alloc = await setupShipmentFixture("S15-ALLOC", varConc15, varConc15, 4, 2);
    const s15AllocCreate = await createShipment(ctxA, {
      orderId: f15Alloc.order.id,
      items: [{ orderItemId: f15Alloc.o1.id, allocatedQty: 2 }],
    });
    const s15AllocId = s15AllocCreate.shipment.id;
    const s15AllocSiId = s15AllocCreate.shipment.items[0].id;
    await packShipmentItems(ctxA, {
      shipmentId: s15AllocId,
      items: [{ shipmentItemId: s15AllocSiId, packedQty: 2 }],
    });

    const s15AllocRace = await Promise.allSettled([
      markShipmentReadyToDispatch(ctxA, { shipmentId: s15AllocId }),
      allocateShipmentItems(ctxA, {
        shipmentId: s15AllocId,
        items: [{ orderItemId: f15Alloc.o1.id, allocatedQty: 4 }],
      }),
    ]);
    assert.strictEqual(
      s15AllocRace.every((r) => r.status === "fulfilled" || r.reason instanceof DomainConflictError),
      true,
      "Scenario #15.0 readiness vs allocation change must serialize cleanly without deadlocks"
    );
    assert.strictEqual(s15AllocRace[1].status, "fulfilled");
    if (s15AllocRace[0].status === "rejected") {
      assert.strictEqual(s15AllocRace[0].reason.reason, "SHIPMENT_NOT_FULLY_PACKED");
    }
    const s15AllocFinal = await getShipmentById(ctxA, s15AllocId);
    assert.strictEqual(s15AllocFinal.items[0].allocatedQty, 4);
    assert.strictEqual(s15AllocFinal.items[0].packedQty, 2);
    assert.strictEqual(s15AllocFinal.items[0].cancelledQty, 0);
    assert.strictEqual(s15AllocFinal.items[0].dispatchedQty, 0);
    assert.strictEqual(s15AllocFinal.readinessVersion, 2);
    assert.strictEqual(s15AllocFinal.readyVersion, null);
    assert.strictEqual(s15AllocFinal.readyAt, null);
    assert.strictEqual(isShipmentReady(s15AllocFinal), false);
    assert.strictEqual(s15AllocFinal.internalStatus, "PARTIALLY_PACKED");
    await assert.rejects(
      () =>
        dispatchShipment(ctxA, {
          shipmentId: s15AllocId,
          dispatchEventId: `ev:${runId}:s15alloc:post`,
          items: [{ shipmentItemId: s15AllocSiId, dispatchQty: 2 }],
        }),
      (err) => err instanceof DomainConflictError && err.reason === "SHIPMENT_NOT_READY"
    );

    // #15.1: markShipmentReadyToDispatch vs packShipmentItems on the same ShipmentItem (allocated=4, packed=2 -> 4)
    const f15Pack = await setupShipmentFixture("S15-PACK", varConc15, varConc15, 4, 1);
    const s15PackCreate = await createShipment(ctxA, {
      orderId: f15Pack.order.id,
      items: [{ orderItemId: f15Pack.o1.id, allocatedQty: 4 }],
    });
    const s15PackId = s15PackCreate.shipment.id;
    const s15PackSiId = s15PackCreate.shipment.items[0].id;
    await packShipmentItems(ctxA, {
      shipmentId: s15PackId,
      items: [{ shipmentItemId: s15PackSiId, packedQty: 2 }],
    });
    const bal15PackBefore = await getInventoryBalance(ctxA, { productVariantId: varConc15.id });

    const [r15PackReady, r15PackOp] = await Promise.allSettled([
      markShipmentReadyToDispatch(ctxA, {
        shipmentId: s15PackId,
        idempotencyKey: `ready:${runId}:15pack`,
      }),
      packShipmentItems(ctxA, {
        shipmentId: s15PackId,
        idempotencyKey: `pack:${runId}:15pack`,
        items: [{ shipmentItemId: s15PackSiId, packedQty: 4 }],
      }),
    ]);
    assert.strictEqual(r15PackOp.status, "fulfilled");
    assert.ok(
      r15PackReady.status === "fulfilled" ||
        (r15PackReady.reason instanceof DomainConflictError &&
          r15PackReady.reason.reason === "SHIPMENT_NOT_FULLY_PACKED")
    );
    const s15PackFinal = await getShipmentById(ctxA, s15PackId);
    assert.strictEqual(s15PackFinal.items[0].allocatedQty, 4);
    assert.strictEqual(s15PackFinal.items[0].packedQty, 4);
    assert.strictEqual(s15PackFinal.items[0].cancelledQty, 0);
    assert.strictEqual(s15PackFinal.items[0].dispatchedQty, 0);
    assert.strictEqual(s15PackFinal.readinessVersion, 2);
    const s15PackAudits = await getShipmentAuditCounts(s15PackId);
    assert.strictEqual(
      s15PackAudits.filter((a) => a.action === "SHIPMENT_ITEMS_PACKED").length,
      2
    );
    if (r15PackReady.status === "fulfilled") {
      // pack committed first -> markReady bound readyVersion=2 cleanly
      assert.strictEqual(s15PackFinal.readyVersion, 2);
      assert.ok(s15PackFinal.readyAt instanceof Date);
      assert.strictEqual(isShipmentReady(s15PackFinal), true);
      assert.strictEqual(s15PackFinal.internalStatus, "READY_TO_DISPATCH");
      assert.strictEqual(
        s15PackAudits.filter((a) => a.action === "SHIPMENT_MARKED_READY_TO_DISPATCH").length,
        1
      );
    } else {
      // markReady ran first on 2/4 and rejected; pack completed cleanly leaving non-ready PACKED
      assert.strictEqual(s15PackFinal.readyVersion, null);
      assert.strictEqual(s15PackFinal.readyAt, null);
      assert.strictEqual(isShipmentReady(s15PackFinal), false);
      assert.strictEqual(s15PackFinal.internalStatus, "PACKED");
      assert.strictEqual(
        s15PackAudits.filter((a) => a.action === "SHIPMENT_MARKED_READY_TO_DISPATCH").length,
        0
      );
      await assert.rejects(
        () =>
          dispatchShipment(ctxA, {
            shipmentId: s15PackId,
            dispatchEventId: `ev:${runId}:15pack:post`,
            items: [{ shipmentItemId: s15PackSiId, dispatchQty: 2 }],
          }),
        (err) => err instanceof DomainConflictError && err.reason === "SHIPMENT_NOT_READY"
      );
    }
    const bal15PackAfter = await getInventoryBalance(ctxA, { productVariantId: varConc15.id });
    assert.strictEqual(bal15PackAfter.onHandQty, bal15PackBefore.onHandQty);
    assert.strictEqual(bal15PackAfter.reservedQty, bal15PackBefore.reservedQty);

    // #15.2: markShipmentReadyToDispatch vs cancelOrderItems affecting the same allocated ShipmentItem
    const f15Canc = await setupShipmentFixture("S15-CANC", varConc15, varConc15, 4, 1);
    const s15CancCreate = await createShipment(ctxA, {
      orderId: f15Canc.order.id,
      items: [{ orderItemId: f15Canc.o1.id, allocatedQty: 4 }],
    });
    const s15CancId = s15CancCreate.shipment.id;
    const s15CancSiId = s15CancCreate.shipment.items[0].id;
    await packShipmentItems(ctxA, {
      shipmentId: s15CancId,
      items: [{ shipmentItemId: s15CancSiId, packedQty: 2 }],
    });
    const bal15CancBefore = await getInventoryBalance(ctxA, { productVariantId: varConc15.id });

    const [r15CancReady, r15CancOp] = await Promise.allSettled([
      markShipmentReadyToDispatch(ctxA, {
        shipmentId: s15CancId,
        idempotencyKey: `ready:${runId}:15canc`,
      }),
      cancelOrderItems(ctxA, {
        orderId: f15Canc.order.id,
        idempotencyKey: `canc:${runId}:15canc`,
        reason: "Concurrent cancellation affecting same ShipmentItem",
        items: [{ orderItemId: f15Canc.o1.id, cancelQty: 2 }],
      }),
    ]);
    assert.strictEqual(r15CancOp.status, "fulfilled");
    assert.ok(
      r15CancReady.status === "fulfilled" ||
        (r15CancReady.reason instanceof DomainConflictError &&
          r15CancReady.reason.reason === "SHIPMENT_NOT_FULLY_PACKED")
    );
    const s15CancFinal = await getShipmentById(ctxA, s15CancId);
    assert.strictEqual(s15CancFinal.items[0].allocatedQty, 4);
    assert.strictEqual(s15CancFinal.items[0].packedQty, 2);
    assert.strictEqual(s15CancFinal.items[0].cancelledQty, 2);
    assert.strictEqual(s15CancFinal.items[0].dispatchedQty, 0);
    assert.strictEqual(s15CancFinal.readinessVersion, 2);
    const s15CancAudits = await getShipmentAuditCounts(s15CancId);
    const ord15CancAuditCount = await prisma.auditLog.count({
      where: {
        workspaceId: tenantA.workspace.id,
        resource: "Order",
        resourceId: f15Canc.order.id,
        action: "ORDER_ITEM_CANCELLED",
      },
    });
    assert.strictEqual(ord15CancAuditCount, 1);
    if (r15CancReady.status === "fulfilled") {
      // cancellation committed first (2/2 active packed), then markReady approved v2 cleanly
      assert.strictEqual(s15CancFinal.readyVersion, 2);
      assert.ok(s15CancFinal.readyAt instanceof Date);
      assert.strictEqual(isShipmentReady(s15CancFinal), true);
      assert.strictEqual(s15CancFinal.internalStatus, "READY_TO_DISPATCH");
      assert.strictEqual(
        s15CancAudits.filter((a) => a.action === "SHIPMENT_MARKED_READY_TO_DISPATCH").length,
        1
      );
    } else {
      // markReady saw 2/4 packed and failed; cancellation invalidated readiness (v1 -> v2) without readiness approval
      assert.strictEqual(s15CancFinal.readyVersion, null);
      assert.strictEqual(s15CancFinal.readyAt, null);
      assert.strictEqual(isShipmentReady(s15CancFinal), false);
      assert.strictEqual(s15CancFinal.internalStatus, "PACKED");
      assert.strictEqual(
        s15CancAudits.filter((a) => a.action === "SHIPMENT_MARKED_READY_TO_DISPATCH").length,
        0
      );
      await assert.rejects(
        () =>
          dispatchShipment(ctxA, {
            shipmentId: s15CancId,
            dispatchEventId: `ev:${runId}:15canc:post`,
            items: [{ shipmentItemId: s15CancSiId, dispatchQty: 2 }],
          }),
        (err) => err instanceof DomainConflictError && err.reason === "SHIPMENT_NOT_READY"
      );
    }
    const ord15CancAfter = await getOrderById(ctxA, f15Canc.order.id);
    assert.strictEqual(ord15CancAfter.orderStatus, "PENDING");
    assert.strictEqual(
      ord15CancAfter.items.find((i) => i.id === f15Canc.o1.id).cancelledQty,
      2
    );
    const res15Canc = await getOrderItemReservedTotals(f15Canc.o1.id);
    assert.strictEqual(res15Canc.releasedQty, 2);
    assert.strictEqual(res15Canc.consumedQty, 0);
    const bal15CancAfter = await getInventoryBalance(ctxA, { productVariantId: varConc15.id });
    assert.strictEqual(bal15CancAfter.onHandQty, bal15CancBefore.onHandQty);
    assert.strictEqual(bal15CancAfter.reservedQty, bal15CancBefore.reservedQty - 2);

    // #15.3: markShipmentReadyToDispatch vs adding a ShipmentItem through allocateShipmentItems
    const f15Add = await setupShipmentFixture("S15-ADD", varConc15, varConc15, 2, 2);
    const s15AddCreate = await createShipment(ctxA, {
      orderId: f15Add.order.id,
      items: [{ orderItemId: f15Add.o1.id, allocatedQty: 2 }],
    });
    const s15AddId = s15AddCreate.shipment.id;
    const s15AddSi1Id = s15AddCreate.shipment.items[0].id;
    await packShipmentItems(ctxA, {
      shipmentId: s15AddId,
      items: [{ shipmentItemId: s15AddSi1Id, packedQty: 2 }],
    });
    const bal15AddBefore = await getInventoryBalance(ctxA, { productVariantId: varConc15.id });

    const [r15AddReady, r15AddOp] = await Promise.allSettled([
      markShipmentReadyToDispatch(ctxA, {
        shipmentId: s15AddId,
        idempotencyKey: `ready:${runId}:15add`,
      }),
      allocateShipmentItems(ctxA, {
        shipmentId: s15AddId,
        idempotencyKey: `alloc:${runId}:15add`,
        items: [{ orderItemId: f15Add.o2.id, allocatedQty: 2 }],
      }),
    ]);
    assert.strictEqual(r15AddOp.status, "fulfilled");
    assert.ok(
      r15AddReady.status === "fulfilled" ||
        (r15AddReady.reason instanceof DomainConflictError &&
          r15AddReady.reason.reason === "SHIPMENT_NOT_FULLY_PACKED")
    );
    const s15AddFinal = await getShipmentById(ctxA, s15AddId);
    assert.strictEqual(s15AddFinal.items.length, 2);
    const s15AddSi1 = s15AddFinal.items.find((i) => i.orderItemId === f15Add.o1.id);
    const s15AddSi2 = s15AddFinal.items.find((i) => i.orderItemId === f15Add.o2.id);
    assert.strictEqual(s15AddSi1.allocatedQty, 2);
    assert.strictEqual(s15AddSi1.packedQty, 2);
    assert.strictEqual(s15AddSi2.allocatedQty, 2);
    assert.strictEqual(s15AddSi2.packedQty, 0);
    // In BOTH orders (whether markReady ran before or after add), adding o2 must leave readiness invalid!
    assert.strictEqual(s15AddFinal.readinessVersion, 2);
    assert.strictEqual(s15AddFinal.readyVersion, null);
    assert.strictEqual(s15AddFinal.readyAt, null);
    assert.strictEqual(isShipmentReady(s15AddFinal), false);
    assert.strictEqual(s15AddFinal.internalStatus, "PARTIALLY_PACKED");
    const s15AddAudits = await getShipmentAuditCounts(s15AddId);
    assert.strictEqual(
      s15AddAudits.filter((a) => a.action === "SHIPMENT_ITEMS_ALLOCATED").length,
      1
    );
    assert.strictEqual(
      s15AddAudits.filter((a) => a.action === "SHIPMENT_MARKED_READY_TO_DISPATCH").length,
      r15AddReady.status === "fulfilled" ? 1 : 0
    );
    await assert.rejects(
      () =>
        dispatchShipment(ctxA, {
          shipmentId: s15AddId,
          dispatchEventId: `ev:${runId}:15add:post`,
          items: [{ shipmentItemId: s15AddSi1Id, dispatchQty: 2 }],
        }),
      (err) => err instanceof DomainConflictError && err.reason === "SHIPMENT_NOT_READY"
    );
    const bal15AddAfter = await getInventoryBalance(ctxA, { productVariantId: varConc15.id });
    assert.strictEqual(bal15AddAfter.onHandQty, bal15AddBefore.onHandQty);
    assert.strictEqual(bal15AddAfter.reservedQty, bal15AddBefore.reservedQty);

    // #15.4: markShipmentReadyToDispatch vs removing a ShipmentItem through removeShipmentItem
    const f15Rem = await setupShipmentFixture("S15-REM", varConc15, varConc15, 2, 2);
    const s15RemCreate = await createShipment(ctxA, {
      orderId: f15Rem.order.id,
      items: [
        { orderItemId: f15Rem.o1.id, allocatedQty: 2 },
        { orderItemId: f15Rem.o2.id, allocatedQty: 2 },
      ],
    });
    const s15RemId = s15RemCreate.shipment.id;
    const s15RemSi1 = s15RemCreate.shipment.items.find((i) => i.orderItemId === f15Rem.o1.id);
    const s15RemSi2 = s15RemCreate.shipment.items.find((i) => i.orderItemId === f15Rem.o2.id);
    await packShipmentItems(ctxA, {
      shipmentId: s15RemId,
      items: [{ shipmentItemId: s15RemSi1.id, packedQty: 2 }],
    });
    const bal15RemBefore = await getInventoryBalance(ctxA, { productVariantId: varConc15.id });

    const [r15RemReady, r15RemOp] = await Promise.allSettled([
      markShipmentReadyToDispatch(ctxA, {
        shipmentId: s15RemId,
        idempotencyKey: `ready:${runId}:15rem`,
      }),
      removeShipmentItem(ctxA, {
        shipmentId: s15RemId,
        shipmentItemId: s15RemSi2.id,
        idempotencyKey: `rem:${runId}:15rem`,
      }),
    ]);
    assert.strictEqual(r15RemOp.status, "fulfilled");
    assert.ok(
      r15RemReady.status === "fulfilled" ||
        (r15RemReady.reason instanceof DomainConflictError &&
          r15RemReady.reason.reason === "SHIPMENT_NOT_FULLY_PACKED")
    );
    const s15RemFinal = await getShipmentById(ctxA, s15RemId);
    assert.strictEqual(s15RemFinal.items.length, 1);
    assert.strictEqual(s15RemFinal.items[0].id, s15RemSi1.id);
    assert.strictEqual(s15RemFinal.items[0].allocatedQty, 2);
    assert.strictEqual(s15RemFinal.items[0].packedQty, 2);
    assert.strictEqual(s15RemFinal.items[0].cancelledQty, 0);
    assert.strictEqual(s15RemFinal.items[0].dispatchedQty, 0);
    assert.strictEqual(s15RemFinal.readinessVersion, 2);
    const s15RemAudits = await getShipmentAuditCounts(s15RemId);
    assert.strictEqual(
      s15RemAudits.filter((a) => a.action === "SHIPMENT_ITEM_REMOVED").length,
      1
    );
    if (r15RemReady.status === "fulfilled") {
      assert.strictEqual(s15RemFinal.readyVersion, 2);
      assert.ok(s15RemFinal.readyAt instanceof Date);
      assert.strictEqual(isShipmentReady(s15RemFinal), true);
      assert.strictEqual(s15RemFinal.internalStatus, "READY_TO_DISPATCH");
      assert.strictEqual(
        s15RemAudits.filter((a) => a.action === "SHIPMENT_MARKED_READY_TO_DISPATCH").length,
        1
      );
    } else {
      assert.strictEqual(s15RemFinal.readyVersion, null);
      assert.strictEqual(s15RemFinal.readyAt, null);
      assert.strictEqual(isShipmentReady(s15RemFinal), false);
      assert.strictEqual(s15RemFinal.internalStatus, "PACKED");
      assert.strictEqual(
        s15RemAudits.filter((a) => a.action === "SHIPMENT_MARKED_READY_TO_DISPATCH").length,
        0
      );
      await assert.rejects(
        () =>
          dispatchShipment(ctxA, {
            shipmentId: s15RemId,
            dispatchEventId: `ev:${runId}:15rem:post`,
            items: [{ shipmentItemId: s15RemSi1.id, dispatchQty: 2 }],
          }),
        (err) => err instanceof DomainConflictError && err.reason === "SHIPMENT_NOT_READY"
      );
    }
    const res15RemO2 = await getOrderItemReservedTotals(f15Rem.o2.id);
    assert.strictEqual(res15RemO2.reservedQty, 2);
    assert.strictEqual(res15RemO2.releasedQty, 0);
    const bal15RemAfter = await getInventoryBalance(ctxA, { productVariantId: varConc15.id });
    assert.strictEqual(bal15RemAfter.onHandQty, bal15RemBefore.onHandQty);
    assert.strictEqual(bal15RemAfter.reservedQty, bal15RemBefore.reservedQty);

    const rec15 = await reconcileInventoryBalance(ctxA, { productVariantId: varConc15.id });
    assert.strictEqual(rec15.isReconciled, true);

    // =========================================================================
    // Scenario #16 — First Dispatch Races
    // =========================================================================

    // #16.0: First dispatch vs readiness invalidation & same-key duplicate dispatch contention
    const f16 = await setupShipmentFixture("S16", varConc16, varConc16, 4, 2);
    const s16Create = await createShipment(ctxA, {
      orderId: f16.order.id,
      items: [{ orderItemId: f16.o1.id, allocatedQty: 2 }],
    });
    const s16Id = s16Create.shipment.id;
    const s16Item1Id = s16Create.shipment.items[0].id;
    await packShipmentItems(ctxA, {
      shipmentId: s16Id,
      items: [{ shipmentItemId: s16Item1Id, packedQty: 2 }],
    });
    await markShipmentReadyToDispatch(ctxA, { shipmentId: s16Id });
    const bal16Before = await getInventoryBalance(ctxA, { productVariantId: varConc16.id });

    const s16Race = await Promise.allSettled([
      dispatchShipment(ctxA, {
        shipmentId: s16Id,
        dispatchEventId: `ev:${runId}:s16:d1`,
        items: [{ shipmentItemId: s16Item1Id, dispatchQty: 2 }],
      }),
      allocateShipmentItems(ctxA, {
        shipmentId: s16Id,
        items: [{ orderItemId: f16.o1.id, allocatedQty: 4 }],
      }),
      dispatchShipment(ctxA, {
        shipmentId: s16Id,
        dispatchEventId: `ev:${runId}:s16:d1`,
        items: [{ shipmentItemId: s16Item1Id, dispatchQty: 2 }],
      }),
    ]);
    assert.strictEqual(
      s16Race.every(
        (r) =>
          r.status === "fulfilled" ||
          r.reason instanceof DomainConflictError ||
          r.reason instanceof IdempotencyConflictError
      ),
      true,
      "Scenario #16.0 contention must serialize without deadlock or 500 error"
    );
    const s16Final = await getShipmentById(ctxA, s16Id);
    const s16DispatchedSum = s16Final.items.reduce((s, i) => s + i.dispatchedQty, 0);
    assert.ok(s16DispatchedSum === 0 || s16DispatchedSum === 2);
    assert.strictEqual(
      s16Final.dispatchItems
        .filter((d) => d.entryType === "DISPATCH")
        .reduce((s, d) => s + d.dispatchQty, 0),
      s16DispatchedSum
    );
    const s16Res = await getOrderItemReservedTotals(f16.o1.id);
    const bal16After = await getInventoryBalance(ctxA, { productVariantId: varConc16.id });
    const s16Audits = await getShipmentAuditCounts(s16Id);
    if (s16DispatchedSum === 2) {
      assert.strictEqual(s16Final.internalStatus, "DISPATCHED");
      assert.strictEqual(isShipmentReady(s16Final), true);
      assert.strictEqual(s16Final.items[0].allocatedQty, 2);
      assert.strictEqual(s16Res.consumedQty, 2);
      assert.strictEqual(bal16After.onHandQty, bal16Before.onHandQty - 2);
      assert.strictEqual(bal16After.reservedQty, bal16Before.reservedQty - 2);
      assert.strictEqual(
        s16Audits.filter((a) => a.action === "DISPATCH_RECORDED").length,
        1
      );
    } else {
      assert.strictEqual(s16Final.internalStatus, "PARTIALLY_PACKED");
      assert.strictEqual(isShipmentReady(s16Final), false);
      assert.strictEqual(s16Final.readyVersion, null);
      assert.strictEqual(s16Final.readyAt, null);
      assert.strictEqual(s16Final.items[0].allocatedQty, 4);
      assert.strictEqual(s16Res.consumedQty, 0);
      assert.strictEqual(bal16After.onHandQty, bal16Before.onHandQty);
      assert.strictEqual(bal16After.reservedQty, bal16Before.reservedQty);
      assert.strictEqual(
        s16Audits.filter((a) => a.action === "DISPATCH_RECORDED").length,
        0
      );
    }

    // #16.1a: First dispatchShipment vs mutating packShipmentItems (allocated=4, packed=2 -> 4, unready)
    const f16PackMut = await setupShipmentFixture("S16-PACKMUT", varConc16, varConc16, 4, 1);
    const s16PackMutCreate = await createShipment(ctxA, {
      orderId: f16PackMut.order.id,
      items: [{ orderItemId: f16PackMut.o1.id, allocatedQty: 4 }],
    });
    const s16PackMutId = s16PackMutCreate.shipment.id;
    const s16PackMutSiId = s16PackMutCreate.shipment.items[0].id;
    await packShipmentItems(ctxA, {
      shipmentId: s16PackMutId,
      items: [{ shipmentItemId: s16PackMutSiId, packedQty: 2 }],
    });
    const bal16PackMutBefore = await getInventoryBalance(ctxA, { productVariantId: varConc16.id });

    const [r16PmDisp, r16PmPack] = await Promise.allSettled([
      dispatchShipment(ctxA, {
        shipmentId: s16PackMutId,
        dispatchEventId: `ev:${runId}:16pm:d1`,
        items: [{ shipmentItemId: s16PackMutSiId, dispatchQty: 2 }],
      }),
      packShipmentItems(ctxA, {
        shipmentId: s16PackMutId,
        idempotencyKey: `pack:${runId}:16pm`,
        items: [{ shipmentItemId: s16PackMutSiId, packedQty: 4 }],
      }),
    ]);
    assert.strictEqual(r16PmPack.status, "fulfilled");
    assert.strictEqual(r16PmDisp.status, "rejected");
    assert.ok(r16PmDisp.reason instanceof DomainConflictError);
    assert.strictEqual(r16PmDisp.reason.reason, "SHIPMENT_NOT_READY");
    const s16PmFinal = await getShipmentById(ctxA, s16PackMutId);
    assert.strictEqual(s16PmFinal.items[0].dispatchedQty, 0);
    assert.strictEqual(s16PmFinal.items[0].packedQty, 4);
    assert.strictEqual(s16PmFinal.dispatchItems.length, 0);
    assert.strictEqual(s16PmFinal.readinessVersion, 2);
    assert.strictEqual(s16PmFinal.readyVersion, null);
    assert.strictEqual(s16PmFinal.readyAt, null);
    assert.strictEqual(isShipmentReady(s16PmFinal), false);
    assert.strictEqual(s16PmFinal.internalStatus, "PACKED");
    assert.strictEqual((await getOrderItemReservedTotals(f16PackMut.o1.id)).consumedQty, 0);
    const bal16PmAfter = await getInventoryBalance(ctxA, { productVariantId: varConc16.id });
    assert.strictEqual(bal16PmAfter.onHandQty, bal16PackMutBefore.onHandQty);
    assert.strictEqual(bal16PmAfter.reservedQty, bal16PackMutBefore.reservedQty);
    const s16PmAudits = await getShipmentAuditCounts(s16PackMutId);
    assert.strictEqual(s16PmAudits.filter((a) => a.action === "DISPATCH_RECORDED").length, 0);
    assert.strictEqual(
      s16PmAudits.filter((a) => a.action === "SHIPMENT_ITEMS_PACKED").length,
      2
    );

    // #16.1b: First dispatchShipment vs no-op packShipmentItems on ready Shipment
    const f16PackNoop = await setupShipmentFixture("S16-PACKNOOP", varConc16, varConc16, 2, 1);
    const s16PackNoopCreate = await createShipment(ctxA, {
      orderId: f16PackNoop.order.id,
      items: [{ orderItemId: f16PackNoop.o1.id, allocatedQty: 2 }],
    });
    const s16PackNoopId = s16PackNoopCreate.shipment.id;
    const s16PackNoopSiId = s16PackNoopCreate.shipment.items[0].id;
    await packShipmentItems(ctxA, {
      shipmentId: s16PackNoopId,
      items: [{ shipmentItemId: s16PackNoopSiId, packedQty: 2 }],
    });
    await markShipmentReadyToDispatch(ctxA, { shipmentId: s16PackNoopId });
    const bal16PnBefore = await getInventoryBalance(ctxA, { productVariantId: varConc16.id });

    const [r16PnDisp, r16PnPack] = await Promise.allSettled([
      dispatchShipment(ctxA, {
        shipmentId: s16PackNoopId,
        dispatchEventId: `ev:${runId}:16pn:d1`,
        items: [{ shipmentItemId: s16PackNoopSiId, dispatchQty: 2 }],
      }),
      packShipmentItems(ctxA, {
        shipmentId: s16PackNoopId,
        idempotencyKey: `pack:${runId}:16pn:noop`,
        items: [{ shipmentItemId: s16PackNoopSiId, packedQty: 2 }],
      }),
    ]);
    assert.strictEqual(r16PnDisp.status, "fulfilled");
    assert.strictEqual(r16PnPack.status, "fulfilled");
    assert.strictEqual(r16PnPack.value.changed, false);
    const s16PnFinal = await getShipmentById(ctxA, s16PackNoopId);
    assert.strictEqual(s16PnFinal.items[0].dispatchedQty, 2);
    assert.strictEqual(
      s16PnFinal.dispatchItems
        .filter((d) => d.entryType === "DISPATCH")
        .reduce((s, d) => s + d.dispatchQty, 0),
      2
    );
    assert.strictEqual(s16PnFinal.readinessVersion, 1);
    assert.strictEqual(isShipmentReady(s16PnFinal), true);
    assert.strictEqual(s16PnFinal.internalStatus, "DISPATCHED");
    assert.strictEqual((await getOrderItemReservedTotals(f16PackNoop.o1.id)).consumedQty, 2);
    const bal16PnAfter = await getInventoryBalance(ctxA, { productVariantId: varConc16.id });
    assert.strictEqual(bal16PnAfter.onHandQty, bal16PnBefore.onHandQty - 2);
    assert.strictEqual(bal16PnAfter.reservedQty, bal16PnBefore.reservedQty - 2);

    // #16.2a: First dispatchShipment vs cancellation on fully packed ready item (cancellation fails closed)
    const f16CancA = await setupShipmentFixture("S16-CANCA", varConc16, varConc16, 2, 1);
    const s16CancACreate = await createShipment(ctxA, {
      orderId: f16CancA.order.id,
      items: [{ orderItemId: f16CancA.o1.id, allocatedQty: 2 }],
    });
    const s16CancAId = s16CancACreate.shipment.id;
    const s16CancASiId = s16CancACreate.shipment.items[0].id;
    await packShipmentItems(ctxA, {
      shipmentId: s16CancAId,
      items: [{ shipmentItemId: s16CancASiId, packedQty: 2 }],
    });
    await markShipmentReadyToDispatch(ctxA, { shipmentId: s16CancAId });
    const bal16CaBefore = await getInventoryBalance(ctxA, { productVariantId: varConc16.id });

    const [r16CaDisp, r16CaCanc] = await Promise.allSettled([
      dispatchShipment(ctxA, {
        shipmentId: s16CancAId,
        dispatchEventId: `ev:${runId}:16ca:d1`,
        items: [{ shipmentItemId: s16CancASiId, dispatchQty: 2 }],
      }),
      cancelOrderItems(ctxA, {
        orderId: f16CancA.order.id,
        idempotencyKey: `canc:${runId}:16ca`,
        items: [{ orderItemId: f16CancA.o1.id, cancelQty: 2 }],
      }),
    ]);
    assert.strictEqual(r16CaDisp.status, "fulfilled");
    assert.strictEqual(r16CaCanc.status, "rejected");
    assert.ok(r16CaCanc.reason instanceof DomainConflictError);
    assert.ok(
      r16CaCanc.reason.reason === "PACKED_QUANTITY_UNPACK_REQUIRED" ||
        r16CaCanc.reason.reason === "EXCEEDS_UNDISPATCHED_QUANTITY"
    );
    const s16CaFinal = await getShipmentById(ctxA, s16CancAId);
    assert.strictEqual(s16CaFinal.items[0].dispatchedQty, 2);
    assert.strictEqual(s16CaFinal.items[0].cancelledQty, 0);
    assert.strictEqual(s16CaFinal.dispatchItems.length, 1);
    assert.strictEqual(isShipmentReady(s16CaFinal), true);
    assert.strictEqual(s16CaFinal.internalStatus, "DISPATCHED");
    const res16Ca = await getOrderItemReservedTotals(f16CancA.o1.id);
    assert.strictEqual(res16Ca.consumedQty, 2);
    assert.strictEqual(res16Ca.releasedQty, 0);
    const bal16CaAfter = await getInventoryBalance(ctxA, { productVariantId: varConc16.id });
    assert.strictEqual(bal16CaAfter.onHandQty, bal16CaBefore.onHandQty - 2);
    assert.strictEqual(bal16CaAfter.reservedQty, bal16CaBefore.reservedQty - 2);
    assert.strictEqual(
      await prisma.auditLog.count({
        where: {
          workspaceId: tenantA.workspace.id,
          resource: "Order",
          resourceId: f16CancA.order.id,
          action: "ORDER_ITEM_CANCELLED",
        },
      }),
      0
    );

    // #16.2b: First dispatchShipment vs cancellation on the same OrderItem (2 packed ready + 2 unallocated reserved)
    const f16CancB = await setupShipmentFixture("S16-CANCB", varConc16, varConc16, 4, 1);
    const s16CancBCreate = await createShipment(ctxA, {
      orderId: f16CancB.order.id,
      items: [{ orderItemId: f16CancB.o1.id, allocatedQty: 2 }],
    });
    const s16CancBId = s16CancBCreate.shipment.id;
    const s16CancBSiId = s16CancBCreate.shipment.items[0].id;
    await packShipmentItems(ctxA, {
      shipmentId: s16CancBId,
      items: [{ shipmentItemId: s16CancBSiId, packedQty: 2 }],
    });
    await markShipmentReadyToDispatch(ctxA, { shipmentId: s16CancBId });
    const bal16CbBefore = await getInventoryBalance(ctxA, { productVariantId: varConc16.id });

    const [r16CbDisp, r16CbCanc] = await Promise.allSettled([
      dispatchShipment(ctxA, {
        shipmentId: s16CancBId,
        dispatchEventId: `ev:${runId}:16cb:d1`,
        items: [{ shipmentItemId: s16CancBSiId, dispatchQty: 2 }],
      }),
      cancelOrderItems(ctxA, {
        orderId: f16CancB.order.id,
        idempotencyKey: `canc:${runId}:16cb`,
        items: [{ orderItemId: f16CancB.o1.id, cancelQty: 2 }],
      }),
    ]);
    assert.strictEqual(r16CbDisp.status, "fulfilled");
    assert.strictEqual(r16CbCanc.status, "fulfilled");
    const s16CbFinal = await getShipmentById(ctxA, s16CancBId);
    assert.strictEqual(s16CbFinal.items[0].dispatchedQty, 2);
    assert.strictEqual(s16CbFinal.items[0].cancelledQty, 0);
    assert.strictEqual(s16CbFinal.dispatchItems.length, 1);
    assert.strictEqual(s16CbFinal.internalStatus, "DISPATCHED");
    assert.strictEqual(isShipmentReady(s16CbFinal), true);
    const res16Cb = await getOrderItemReservedTotals(f16CancB.o1.id);
    assert.strictEqual(res16Cb.consumedQty, 2);
    assert.strictEqual(res16Cb.releasedQty, 2);
    const bal16CbAfter = await getInventoryBalance(ctxA, { productVariantId: varConc16.id });
    assert.strictEqual(bal16CbAfter.onHandQty, bal16CbBefore.onHandQty - 2);
    assert.strictEqual(bal16CbAfter.reservedQty, bal16CbBefore.reservedQty - 4);

    // #16.2c: First dispatchShipment vs full cancellation on unpacked PENDING ShipmentItem
    const f16CancC = await setupShipmentFixture("S16-CANCC", varConc16, varConc16, 2, 1);
    const s16CancCCreate = await createShipment(ctxA, {
      orderId: f16CancC.order.id,
      items: [{ orderItemId: f16CancC.o1.id, allocatedQty: 2 }],
    });
    const s16CancCId = s16CancCCreate.shipment.id;
    const s16CancCSiId = s16CancCCreate.shipment.items[0].id;
    const bal16CcBefore = await getInventoryBalance(ctxA, { productVariantId: varConc16.id });

    const [r16CcDisp, r16CcCanc] = await Promise.allSettled([
      dispatchShipment(ctxA, {
        shipmentId: s16CancCId,
        dispatchEventId: `ev:${runId}:16cc:d1`,
        items: [{ shipmentItemId: s16CancCSiId, dispatchQty: 2 }],
      }),
      cancelOrderItems(ctxA, {
        orderId: f16CancC.order.id,
        idempotencyKey: `canc:${runId}:16cc`,
        items: [{ orderItemId: f16CancC.o1.id, cancelQty: 2 }],
      }),
    ]);
    assert.strictEqual(r16CcCanc.status, "fulfilled");
    assert.strictEqual(r16CcDisp.status, "rejected");
    assert.ok(r16CcDisp.reason instanceof DomainConflictError);
    assert.ok(
      r16CcDisp.reason.reason === "ORDER_ALREADY_CANCELLED" ||
        r16CcDisp.reason.reason === "SHIPMENT_ALL_ITEMS_CANCELLED" ||
        r16CcDisp.reason.reason === "SHIPMENT_NOT_READY"
    );
    const s16CcFinal = await getShipmentById(ctxA, s16CancCId);
    assert.strictEqual(s16CcFinal.items[0].dispatchedQty, 0);
    assert.strictEqual(s16CcFinal.items[0].cancelledQty, 2);
    assert.strictEqual(s16CcFinal.dispatchItems.length, 0);
    assert.strictEqual(s16CcFinal.internalStatus, "CANCELLED");
    assert.strictEqual(isShipmentReady(s16CcFinal), false);
    const res16Cc = await getOrderItemReservedTotals(f16CancC.o1.id);
    assert.strictEqual(res16Cc.consumedQty, 0);
    assert.strictEqual(res16Cc.releasedQty, 2);
    const bal16CcAfter = await getInventoryBalance(ctxA, { productVariantId: varConc16.id });
    assert.strictEqual(bal16CcAfter.onHandQty, bal16CcBefore.onHandQty);
    assert.strictEqual(bal16CcAfter.reservedQty, bal16CcBefore.reservedQty - 2);
    assert.strictEqual(
      (await getShipmentAuditCounts(s16CancCId)).filter((a) => a.action === "DISPATCH_RECORDED")
        .length,
      0
    );

    // #16.3a: First dispatchShipment vs markShipmentReadyToDispatch on ALREADY ready Shipment
    const f16RdyA = await setupShipmentFixture("S16-RDYA", varConc16, varConc16, 2, 1);
    const s16RdyACreate = await createShipment(ctxA, {
      orderId: f16RdyA.order.id,
      items: [{ orderItemId: f16RdyA.o1.id, allocatedQty: 2 }],
    });
    const s16RdyAId = s16RdyACreate.shipment.id;
    const s16RdyASiId = s16RdyACreate.shipment.items[0].id;
    await packShipmentItems(ctxA, {
      shipmentId: s16RdyAId,
      items: [{ shipmentItemId: s16RdyASiId, packedQty: 2 }],
    });
    await markShipmentReadyToDispatch(ctxA, {
      shipmentId: s16RdyAId,
      idempotencyKey: `ready:${runId}:16ra:seed`,
    });
    const bal16RaBefore = await getInventoryBalance(ctxA, { productVariantId: varConc16.id });

    const [r16RaDisp, r16RaMark] = await Promise.allSettled([
      dispatchShipment(ctxA, {
        shipmentId: s16RdyAId,
        dispatchEventId: `ev:${runId}:16ra:d1`,
        items: [{ shipmentItemId: s16RdyASiId, dispatchQty: 2 }],
      }),
      markShipmentReadyToDispatch(ctxA, {
        shipmentId: s16RdyAId,
        idempotencyKey: `ready:${runId}:16ra:race`,
      }),
    ]);
    assert.strictEqual(r16RaDisp.status, "fulfilled");
    assert.ok(
      r16RaMark.status === "fulfilled" ||
        (r16RaMark.reason instanceof DomainConflictError &&
          r16RaMark.reason.reason === "SHIPMENT_ALREADY_DISPATCHED")
    );
    const s16RaFinal = await getShipmentById(ctxA, s16RdyAId);
    assert.strictEqual(s16RaFinal.items[0].dispatchedQty, 2);
    assert.strictEqual(s16RaFinal.dispatchItems.length, 1);
    assert.strictEqual(s16RaFinal.internalStatus, "DISPATCHED");
    assert.strictEqual(isShipmentReady(s16RaFinal), true);
    assert.strictEqual((await getOrderItemReservedTotals(f16RdyA.o1.id)).consumedQty, 2);
    const bal16RaAfter = await getInventoryBalance(ctxA, { productVariantId: varConc16.id });
    assert.strictEqual(bal16RaAfter.onHandQty, bal16RaBefore.onHandQty - 2);
    assert.strictEqual(bal16RaAfter.reservedQty, bal16RaBefore.reservedQty - 2);
    const s16RaAudits = await getShipmentAuditCounts(s16RdyAId);
    assert.strictEqual(s16RaAudits.filter((a) => a.action === "DISPATCH_RECORDED").length, 1);
    assert.strictEqual(
      s16RaAudits.filter((a) => a.action === "SHIPMENT_MARKED_READY_TO_DISPATCH").length,
      r16RaMark.status === "fulfilled" ? 2 : 1
    );

    // #16.3b: First dispatchShipment vs initial markShipmentReadyToDispatch on PACKED unready Shipment
    const f16RdyB = await setupShipmentFixture("S16-RDYB", varConc16, varConc16, 2, 1);
    const s16RdyBCreate = await createShipment(ctxA, {
      orderId: f16RdyB.order.id,
      items: [{ orderItemId: f16RdyB.o1.id, allocatedQty: 2 }],
    });
    const s16RdyBId = s16RdyBCreate.shipment.id;
    const s16RdyBSiId = s16RdyBCreate.shipment.items[0].id;
    await packShipmentItems(ctxA, {
      shipmentId: s16RdyBId,
      items: [{ shipmentItemId: s16RdyBSiId, packedQty: 2 }],
    });
    const bal16RbBefore = await getInventoryBalance(ctxA, { productVariantId: varConc16.id });

    const [r16RbDisp, r16RbMark] = await Promise.allSettled([
      dispatchShipment(ctxA, {
        shipmentId: s16RdyBId,
        dispatchEventId: `ev:${runId}:16rb:d1`,
        items: [{ shipmentItemId: s16RdyBSiId, dispatchQty: 2 }],
      }),
      markShipmentReadyToDispatch(ctxA, {
        shipmentId: s16RdyBId,
        idempotencyKey: `ready:${runId}:16rb`,
      }),
    ]);
    assert.strictEqual(r16RbMark.status, "fulfilled");
    assert.ok(
      r16RbDisp.status === "fulfilled" ||
        (r16RbDisp.reason instanceof DomainConflictError &&
          r16RbDisp.reason.reason === "SHIPMENT_NOT_READY")
    );
    const s16RbFinal = await getShipmentById(ctxA, s16RdyBId);
    assert.strictEqual(s16RbFinal.readinessVersion, 1);
    assert.strictEqual(s16RbFinal.readyVersion, 1);
    assert.ok(s16RbFinal.readyAt instanceof Date);
    assert.strictEqual(isShipmentReady(s16RbFinal), true);
    const s16RbAudits = await getShipmentAuditCounts(s16RdyBId);
    assert.strictEqual(
      s16RbAudits.filter((a) => a.action === "SHIPMENT_MARKED_READY_TO_DISPATCH").length,
      1
    );
    const bal16RbAfter = await getInventoryBalance(ctxA, { productVariantId: varConc16.id });
    if (r16RbDisp.status === "fulfilled") {
      assert.strictEqual(s16RbFinal.items[0].dispatchedQty, 2);
      assert.strictEqual(s16RbFinal.dispatchItems.length, 1);
      assert.strictEqual(s16RbFinal.internalStatus, "DISPATCHED");
      assert.strictEqual((await getOrderItemReservedTotals(f16RdyB.o1.id)).consumedQty, 2);
      assert.strictEqual(bal16RbAfter.onHandQty, bal16RbBefore.onHandQty - 2);
      assert.strictEqual(bal16RbAfter.reservedQty, bal16RbBefore.reservedQty - 2);
      assert.strictEqual(s16RbAudits.filter((a) => a.action === "DISPATCH_RECORDED").length, 1);
    } else {
      assert.strictEqual(s16RbFinal.items[0].dispatchedQty, 0);
      assert.strictEqual(s16RbFinal.dispatchItems.length, 0);
      assert.strictEqual(s16RbFinal.internalStatus, "READY_TO_DISPATCH");
      assert.strictEqual((await getOrderItemReservedTotals(f16RdyB.o1.id)).consumedQty, 0);
      assert.strictEqual(bal16RbAfter.onHandQty, bal16RbBefore.onHandQty);
      assert.strictEqual(bal16RbAfter.reservedQty, bal16RbBefore.reservedQty);
      assert.strictEqual(s16RbAudits.filter((a) => a.action === "DISPATCH_RECORDED").length, 0);
    }

    // #16.4a: Two competing first-dispatch requests with DISTINCT dispatchEventIds (2 + 2 > 2 available)
    const f16CompFull = await setupShipmentFixture("S16-COMPFULL", varConc16, varConc16, 2, 1);
    const s16CfCreate = await createShipment(ctxA, {
      orderId: f16CompFull.order.id,
      items: [{ orderItemId: f16CompFull.o1.id, allocatedQty: 2 }],
    });
    const s16CfId = s16CfCreate.shipment.id;
    const s16CfSiId = s16CfCreate.shipment.items[0].id;
    await packShipmentItems(ctxA, {
      shipmentId: s16CfId,
      items: [{ shipmentItemId: s16CfSiId, packedQty: 2 }],
    });
    await markShipmentReadyToDispatch(ctxA, { shipmentId: s16CfId });
    const bal16CfBefore = await getInventoryBalance(ctxA, { productVariantId: varConc16.id });
    const ev16CfA = `ev:${runId}:16cf:A`;
    const ev16CfB = `ev:${runId}:16cf:B`;

    const s16CfRace = await Promise.allSettled([
      dispatchShipment(ctxA, {
        shipmentId: s16CfId,
        dispatchEventId: ev16CfA,
        items: [{ shipmentItemId: s16CfSiId, dispatchQty: 2 }],
      }),
      dispatchShipment(ctxA, {
        shipmentId: s16CfId,
        dispatchEventId: ev16CfB,
        items: [{ shipmentItemId: s16CfSiId, dispatchQty: 2 }],
      }),
    ]);
    const cfFulfilled = s16CfRace.filter((r) => r.status === "fulfilled");
    const cfRejected = s16CfRace.filter((r) => r.status === "rejected");
    assert.strictEqual(cfFulfilled.length, 1);
    assert.strictEqual(cfRejected.length, 1);
    assert.ok(cfRejected[0].reason instanceof DomainConflictError);
    assert.strictEqual(cfRejected[0].reason.reason, "EXCEEDS_PACKED_DISPATCH_LIMIT");
    const cfWinnerEv = cfFulfilled[0].value.dispatchItems[0].dispatchEventId;
    const cfLoserEv = cfWinnerEv === ev16CfA ? ev16CfB : ev16CfA;
    const s16CfFinal = await getShipmentById(ctxA, s16CfId);
    assert.strictEqual(s16CfFinal.items[0].dispatchedQty, 2);
    assert.strictEqual(s16CfFinal.dispatchItems.length, 1);
    assert.strictEqual(s16CfFinal.dispatchItems[0].dispatchEventId, cfWinnerEv);
    assert.strictEqual(
      s16CfFinal.dispatchItems.filter((d) => d.dispatchEventId === cfLoserEv).length,
      0
    );
    assert.strictEqual(s16CfFinal.internalStatus, "DISPATCHED");
    assert.strictEqual(isShipmentReady(s16CfFinal), true);
    assert.strictEqual((await getOrderItemReservedTotals(f16CompFull.o1.id)).consumedQty, 2);
    const bal16CfAfter = await getInventoryBalance(ctxA, { productVariantId: varConc16.id });
    assert.strictEqual(bal16CfAfter.onHandQty, bal16CfBefore.onHandQty - 2);
    assert.strictEqual(bal16CfAfter.reservedQty, bal16CfBefore.reservedQty - 2);
    const s16CfAudits = (await getShipmentAuditCounts(s16CfId)).filter(
      (a) => a.action === "DISPATCH_RECORDED"
    );
    assert.strictEqual(s16CfAudits.length, 1);
    assert.strictEqual(
      s16CfAudits.filter((a) => a.metadata && a.metadata.dispatchEventId === cfLoserEv).length,
      0
    );

    // #16.4b: Two competing first-dispatch requests with DISTINCT dispatchEventIds exceeding partial capacity (2 + 2 > 3)
    const f16CompPart = await setupShipmentFixture("S16-COMPPART", varConc16, varConc16, 3, 1);
    const s16CpCreate = await createShipment(ctxA, {
      orderId: f16CompPart.order.id,
      items: [{ orderItemId: f16CompPart.o1.id, allocatedQty: 3 }],
    });
    const s16CpId = s16CpCreate.shipment.id;
    const s16CpSiId = s16CpCreate.shipment.items[0].id;
    await packShipmentItems(ctxA, {
      shipmentId: s16CpId,
      items: [{ shipmentItemId: s16CpSiId, packedQty: 3 }],
    });
    await markShipmentReadyToDispatch(ctxA, { shipmentId: s16CpId });
    const bal16CpBefore = await getInventoryBalance(ctxA, { productVariantId: varConc16.id });
    const ev16CpA = `ev:${runId}:16cp:A`;
    const ev16CpB = `ev:${runId}:16cp:B`;

    const s16CpRace = await Promise.allSettled([
      dispatchShipment(ctxA, {
        shipmentId: s16CpId,
        dispatchEventId: ev16CpA,
        items: [{ shipmentItemId: s16CpSiId, dispatchQty: 2 }],
      }),
      dispatchShipment(ctxA, {
        shipmentId: s16CpId,
        dispatchEventId: ev16CpB,
        items: [{ shipmentItemId: s16CpSiId, dispatchQty: 2 }],
      }),
    ]);
    const cpFulfilled = s16CpRace.filter((r) => r.status === "fulfilled");
    const cpRejected = s16CpRace.filter((r) => r.status === "rejected");
    assert.strictEqual(cpFulfilled.length, 1);
    assert.strictEqual(cpRejected.length, 1);
    assert.ok(cpRejected[0].reason instanceof DomainConflictError);
    assert.strictEqual(cpRejected[0].reason.reason, "EXCEEDS_PACKED_DISPATCH_LIMIT");
    const cpWinnerEv = cpFulfilled[0].value.dispatchItems[0].dispatchEventId;
    const cpLoserEv = cpWinnerEv === ev16CpA ? ev16CpB : ev16CpA;
    const s16CpFinal = await getShipmentById(ctxA, s16CpId);
    assert.strictEqual(s16CpFinal.items[0].dispatchedQty, 2);
    assert.strictEqual(s16CpFinal.dispatchItems.length, 1);
    assert.strictEqual(s16CpFinal.dispatchItems[0].dispatchQty, 2);
    assert.strictEqual(s16CpFinal.dispatchItems[0].dispatchEventId, cpWinnerEv);
    assert.strictEqual(
      s16CpFinal.dispatchItems.filter((d) => d.dispatchEventId === cpLoserEv).length,
      0
    );
    assert.strictEqual(s16CpFinal.internalStatus, "PARTIALLY_DISPATCHED");
    assert.strictEqual(isShipmentReady(s16CpFinal), true);
    assert.strictEqual((await getOrderItemReservedTotals(f16CompPart.o1.id)).consumedQty, 2);
    const bal16CpAfter = await getInventoryBalance(ctxA, { productVariantId: varConc16.id });
    assert.strictEqual(bal16CpAfter.onHandQty, bal16CpBefore.onHandQty - 2);
    assert.strictEqual(bal16CpAfter.reservedQty, bal16CpBefore.reservedQty - 2);
    const s16CpAudits = (await getShipmentAuditCounts(s16CpId)).filter(
      (a) => a.action === "DISPATCH_RECORDED"
    );
    assert.strictEqual(s16CpAudits.length, 1);
    assert.strictEqual(
      s16CpAudits.filter((a) => a.metadata && a.metadata.dispatchEventId === cpLoserEv).length,
      0
    );

    const rec16 = await reconcileInventoryBalance(ctxA, { productVariantId: varConc16.id });
    assert.strictEqual(rec16.isReconciled, true);

    // Scenario #17: Batch 3 reserve/release/shortage concurrent with Batch 4 dispatch & cancel
    const varHot = await createProductVariant(ctxA, {
      productId: prodActive.id,
      internalSku: `SKU-HOT-${runId}`,
      isActive: true,
    });
    mutatedVariantIdsA.add(varHot.id);
    await updateVariantCost(ctxA, {
      variantId: varHot.id,
      costPrice: "100.00",
      effectiveFrom: pastTime,
    });
    await importOpeningStock(ctxA, {
      productVariantId: varHot.id,
      onHandQty: 6,
      safetyStockQty: 0,
      idempotencyKey: `open:${runId}:hot`,
    });

    const ordHotB4 = await ingestMarketplaceOrder(ctxA, {
      marketplaceAccountId: accFkA.id,
      externalOrderId: `ORD-HOT-B4-${runId}`,
      paymentMethod: "PREPAID",
      subtotalAmount: "400.00",
      totalAmount: "400.00",
      orderedAt: new Date().toISOString(),
      items: [
        {
          externalLineKey: "H1",
          externalSku: varHot.internalSku,
          productVariantId: varHot.id,
          quantity: 2,
          unitPrice: "100.00",
          lineTotal: "200.00",
        },
        {
          externalLineKey: "H2",
          externalSku: varHot.internalSku,
          productVariantId: varHot.id,
          quantity: 2,
          unitPrice: "100.00",
          lineTotal: "200.00",
        },
      ],
    });
    const ordHotB3 = await ingestMarketplaceOrder(ctxA, {
      marketplaceAccountId: accFkA.id,
      externalOrderId: `ORD-HOT-B3-${runId}`,
      paymentMethod: "PREPAID",
      subtotalAmount: "300.00",
      totalAmount: "300.00",
      orderedAt: new Date().toISOString(),
      items: [
        {
          externalLineKey: "B3-1",
          externalSku: varHot.internalSku,
          productVariantId: varHot.id,
          quantity: 3,
          unitPrice: "100.00",
          lineTotal: "300.00",
        },
      ],
    });
    const hotOi1 = ordHotB4.order.items.find((i) => i.externalLineKey === "H1");
    const hotOi2 = ordHotB4.order.items.find((i) => i.externalLineKey === "H2");
    const hotOiB3 = ordHotB3.order.items[0];
    await reserveInventoryForOrderItemsBatch(ctxA, {
      items: [
        { orderItemId: hotOi1.id, requestedQty: 2, idempotencyKey: `res:${runId}:hot:1` },
        { orderItemId: hotOi2.id, requestedQty: 2, idempotencyKey: `res:${runId}:hot:2` },
      ],
    });
    const hotShp = await createShipment(ctxA, {
      orderId: ordHotB4.order.id,
      items: [{ orderItemId: hotOi1.id, allocatedQty: 2 }],
    });
    await packShipmentItems(ctxA, {
      shipmentId: hotShp.shipment.id,
      items: [{ shipmentItemId: hotShp.shipment.items[0].id, packedQty: 2 }],
    });
    await markShipmentReadyToDispatch(ctxA, { shipmentId: hotShp.shipment.id });

    // Race Batch 4 dispatch (hotOi1) + Batch 4 cancel (hotOi2) + Batch 3 reserve (hotOiB3) + Batch 3 receipt/FIFO shortage resolution
    const s17Race = await Promise.allSettled([
      dispatchShipment(ctxA, {
        shipmentId: hotShp.shipment.id,
        dispatchEventId: `ev:${runId}:s17`,
        items: [{ shipmentItemId: hotShp.shipment.items[0].id, dispatchQty: 2 }],
      }),
      cancelOrderItems(ctxA, {
        orderId: ordHotB4.order.id,
        items: [{ orderItemId: hotOi2.id, cancelQty: 2 }],
      }),
      reserveInventoryForOrderItem(ctxA, {
        orderItemId: hotOiB3.id,
        requestedQty: 3,
        idempotencyKey: `res:${runId}:hot:b3`,
      }),
      recordStockReceipt(ctxA, {
        productVariantId: varHot.id,
        qty: 2,
        idempotencyKey: `rcpt:${runId}:hot`,
      }).then(() => resolveShortagesFifo(ctxA, { productVariantId: varHot.id })),
    ]);
    assert.strictEqual(
      s17Race.every((r) => r.status === "fulfilled" || r.reason instanceof DomainConflictError),
      true,
      "Scenario #17 Batch 3 + Batch 4 race must complete cleanly without deadlocks"
    );
    const hotReconcile = await reconcileInventoryBalance(ctxA, { productVariantId: varHot.id });
    assert.strictEqual(hotReconcile.isReconciled, true);
    const hotResRows = await listOrderItemReservations(ctxA, hotOi1.id);
    assert.strictEqual(
      hotResRows.reduce((s, r) => s + r.consumedQty, 0),
      2
    );

    // Scenario #20: Multi-ShipmentItem & Multi-ProductVariant opposing-order contention (AB-BA test)
    const f20 = await setupShipmentFixture("S20", varA, varB, 4, 4);
    const s20Create = await createShipment(ctxA, {
      orderId: f20.order.id,
      items: [
        { orderItemId: f20.o1.id, allocatedQty: 4 },
        { orderItemId: f20.o2.id, allocatedQty: 4 },
      ],
    });
    const si20A = s20Create.shipment.items.find((i) => i.orderItemId === f20.o1.id);
    const si20B = s20Create.shipment.items.find((i) => i.orderItemId === f20.o2.id);
    await packShipmentItems(ctxA, {
      shipmentId: s20Create.shipment.id,
      items: [
        { shipmentItemId: si20A.id, packedQty: 4 },
        { shipmentItemId: si20B.id, packedQty: 4 },
      ],
    });
    await markShipmentReadyToDispatch(ctxA, { shipmentId: s20Create.shipment.id });

    // Dispatch [si20A, si20B] concurrently against opposing partial dispatch order [si20B, si20A] AND concurrent reverse/cancel check
    const s20Race = await Promise.allSettled([
      dispatchShipment(ctxA, {
        shipmentId: s20Create.shipment.id,
        dispatchEventId: `ev:${runId}:s20:asc`,
        items: [
          { shipmentItemId: si20A.id, dispatchQty: 2 },
          { shipmentItemId: si20B.id, dispatchQty: 2 },
        ],
      }),
      dispatchShipment(ctxA, {
        shipmentId: s20Create.shipment.id,
        dispatchEventId: `ev:${runId}:s20:desc`,
        items: [
          { shipmentItemId: si20B.id, dispatchQty: 2 },
          { shipmentItemId: si20A.id, dispatchQty: 2 },
        ],
      }),
    ]);
    assert.strictEqual(
      s20Race.every((r) => r.status === "fulfilled"),
      true,
      "Scenario #20 opposing multi-item/multi-variant dispatches must both commit without deadlock"
    );
    const s20After = await getShipmentById(ctxA, s20Create.shipment.id);
    assert.strictEqual(s20After.internalStatus, "DISPATCHED");
    assert.strictEqual(
      s20After.items.reduce((s, i) => s + i.dispatchedQty, 0),
      8
    );

    // Opposing reversal [D_desc, D_asc] vs full cleanup check + opposing multi-variant Batch 3 batch reserve
    const dAsc = s20After.dispatchItems.find((d) => d.dispatchEventId === `ev:${runId}:s20:asc` && d.shipmentItemId === si20A.id);
    const dDesc = s20After.dispatchItems.find((d) => d.dispatchEventId === `ev:${runId}:s20:desc` && d.shipmentItemId === si20B.id);
    const ordB3Opp1 = await ingestMarketplaceOrder(ctxA, {
      marketplaceAccountId: accFkA.id,
      externalOrderId: `ORD-S20-B3-1-${runId}`,
      paymentMethod: "PREPAID",
      subtotalAmount: "200.00",
      totalAmount: "200.00",
      orderedAt: new Date().toISOString(),
      items: [
        {
          externalLineKey: "A",
          externalSku: varA.internalSku,
          productVariantId: varA.id,
          quantity: 1,
          unitPrice: "100.00",
          lineTotal: "100.00",
        },
        {
          externalLineKey: "B",
          externalSku: varB.internalSku,
          productVariantId: varB.id,
          quantity: 1,
          unitPrice: "100.00",
          lineTotal: "100.00",
        },
      ],
    });
    const revOppRace = await Promise.allSettled([
      reverseShipmentDispatch(ctxA, {
        shipmentId: s20Create.shipment.id,
        reversalEventId: `rev:${runId}:s20:opp`,
        items: [
          { parentDispatchItemId: dDesc.id, reverseQty: 2 },
          { parentDispatchItemId: dAsc.id, reverseQty: 2 },
        ],
      }),
      reserveInventoryForOrderItemsBatch(ctxA, {
        items: [
          {
            orderItemId: ordB3Opp1.order.items.find((i) => i.externalLineKey === "B").id,
            requestedQty: 1,
            idempotencyKey: `res:${runId}:s20:oppB`,
          },
          {
            orderItemId: ordB3Opp1.order.items.find((i) => i.externalLineKey === "A").id,
            requestedQty: 1,
            idempotencyKey: `res:${runId}:s20:oppA`,
          },
        ],
      }),
    ]);
    assert.strictEqual(
      revOppRace.every((r) => r.status === "fulfilled"),
      true,
      "Scenario #20 opposing reversal vs Batch 3 multi-variant reservation must commit cleanly without deadlock"
    );

    // Verify full inventory ledger reconciliation across EVERY mutated variant
    for (const variantId of mutatedVariantIdsA) {
      const rec = await reconcileInventoryBalance(ctxA, { productVariantId: variantId });
      assert.strictEqual(
        rec.isReconciled,
        true,
        `Inventory reconciliation failed for variant ${variantId}: ${JSON.stringify(rec)}`
      );
    }
  });
});
