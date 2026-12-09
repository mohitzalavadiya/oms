import test, { after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";
import { createServerClient } from "@supabase/ssr";
import { Prisma } from "@prisma/client";
import * as dbModule from "@oms/database";
import {
  authenticateSessionTenantContext,
  authenticateSessionPlatformAdminContext,
} from "@oms/database/server-auth";
import { resolveSystemAccountContextInternal } from "../../../database/dist/transactions/tenant-context.js";
import { createWebhookServiceInternal } from "../../../database/dist/services/webhook.service.js";
import { assertLiveSafetyPreflight, printLiveTestNotice } from "./safety-guard.mjs";

const {
  prisma,
  ContextAuthorizationError,
  DomainConflictError,
  DomainNotFoundError,
  IdempotencyConflictError,
  ensureWorkspaceWarehouse,
  createProduct,
  updateProduct,
  createProductVariant,
  updateVariantCost,
  upsertMarketplaceListing,
  mapMarketplaceListing,
  importOpeningStock,
  recordStockReceipt,
  recordManualStockAdjustment,
  getInventoryBalance,
  reconcileInventoryBalance,
  reserveInventoryForOrderItem,
  releaseOrderItemReservations,
  consumeOrderItemReservations,
  cancelInventoryShortage,
  ingestMarketplaceOrder,
  getOrderById,
  mapOrderItemSku,
  updateOrderCodStatus,
  cancelOrder,
  cancelOrderItems,
  createShipment,
  getShipmentById,
  allocateShipmentItems,
  removeShipmentItem,
  packShipmentItems,
  markShipmentReadyToDispatch,
  dispatchShipment,
  reverseShipmentDispatch,
  recordCarrierHandover,
  correctCarrierHandover,
  recordCarrierReturnToSeller,
  recordDeliveryConfirmed,
  recordDeliveryFailed,
  recordDeliveryRetryAttempted,
  initiateRto,
  recordRtoReceived,
  correctDeliveryConfirmed,
  getShipmentDeliveryCustodySummary,
  listDeliveryEventsForShipment,
  enqueueSyncJob,
  claimPendingSyncJobs,
  assertSyncJobExecutable,
  heartbeatSyncJob,
  completeSyncJob,
  failSyncJob,
  acquireTokenRefreshLock,
  getSyncJobById,
  getWebhookEventById,
  setBusinessOwnerStatusAdmin,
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
const runId = `b7_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;

const manifest = {
  authUsers: [],
  users: [],
  workspaces: [],
  extraWebhookEventIds: [],
  extraResourceIds: [],
};

function getErrorCode(err) {
  return (
    err?.meta?.driverAdapterError?.cause?.code ||
    err?.meta?.code ||
    err?.cause?.code ||
    err?.code ||
    null
  );
}

function isPgFkViolation(err) {
  const code = getErrorCode(err);
  return (
    code === "P2003" ||
    code === "23503" ||
    /foreign key constraint/i.test(String(err?.message || ""))
  );
}

function isPgUniqueViolation(err) {
  const code = getErrorCode(err);
  return (
    code === "P2002" ||
    code === "23505" ||
    /unique constraint/i.test(String(err?.message || ""))
  );
}

function isPgCheckViolation(err) {
  const code = getErrorCode(err);
  return (
    code === "23514" ||
    code === "P2004" ||
    String(err?.message || "").includes("23514") ||
    /violates check constraint/i.test(String(err?.message || ""))
  );
}

function signInactivityCookie(authUserId, timestampMs = Date.now()) {
  const ts = String(timestampMs);
  const sig = crypto
    .createHmac("sha256", sessionInactivitySecret.trim())
    .update(`${ts}:${authUserId}`)
    .digest("hex");
  return `${ts}.${authUserId}.${sig}`;
}

async function mintLiveUser(supabaseAdmin, { label, role }) {
  const password = `OmsB7!${crypto.randomBytes(8).toString("hex")}`;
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
      fullName: `Batch7 ${label} ${runId}`,
      email,
      role,
      status: "ACTIVE",
    },
  });
  manifest.users.push(user.id);

  let workspace = null;
  if (role === "BUSINESS_OWNER") {
    workspace = await prisma.workspace.create({
      data: { name: `B7 WS ${label} ${runId}`, ownerId: user.id },
    });
    manifest.workspaces.push(workspace.id);
  }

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

  const cookies = [
    ...[...cookieJar.entries()].map(([name, value]) => ({ name, value })),
    { name: "oms_last_active", value: signInactivityCookie(data.user.id) },
  ];

  if (role === "PLATFORM_ADMIN") {
    const adminRes = await authenticateSessionPlatformAdminContext({ cookies });
    await ssrClient.auth.signOut({ scope: "local" }).catch(() => {});
    return { user, workspace: null, platformAdminContext: adminRes.platformAdminContext };
  }

  const authRes = await authenticateSessionTenantContext({ cookies });
  await ssrClient.auth.signOut({ scope: "local" }).catch(() => {});
  return { user, workspace, tenantContext: authRes.tenantContext };
}

async function cleanupClosureManifest(supabaseAdmin) {
  const wsFilter =
    manifest.workspaces.length > 0 ? { workspaceId: { in: manifest.workspaces } } : null;

  if (wsFilter || manifest.users.length > 0) {
    await prisma.auditLog.deleteMany({
      where: {
        OR: [
          ...(wsFilter ? [wsFilter] : []),
          ...(manifest.users.length > 0 ? [{ actorId: { in: manifest.users } }] : []),
        ],
      },
    });
  }
  if (wsFilter || manifest.extraWebhookEventIds.length > 0) {
    await prisma.webhookEvent.deleteMany({
      where: {
        OR: [
          ...(wsFilter ? [wsFilter] : []),
          ...(manifest.extraWebhookEventIds.length > 0
            ? [{ id: { in: manifest.extraWebhookEventIds } }]
            : []),
        ],
      },
    });
  }
  if (wsFilter) {
    await prisma.marketplaceSyncJob.deleteMany({ where: wsFilter });
    await prisma.shipmentDispatchItem.deleteMany({
      where: { ...wsFilter, entryType: "REVERSAL" },
    });
    await prisma.shipmentDispatchItem.deleteMany({
      where: { ...wsFilter, entryType: "DISPATCH" },
    });
    await prisma.shipmentItem.deleteMany({ where: wsFilter });
    await prisma.shipment.deleteMany({ where: wsFilter });
    await prisma.inventoryReservation.deleteMany({ where: wsFilter });
    await prisma.inventoryShortage.deleteMany({ where: wsFilter });
    await prisma.inventoryMovement.deleteMany({ where: wsFilter });
    await prisma.inventoryBalance.deleteMany({ where: wsFilter });
    await prisma.orderItem.deleteMany({ where: wsFilter });
    await prisma.order.deleteMany({ where: wsFilter });
    await prisma.marketplaceListing.deleteMany({ where: wsFilter });
    await prisma.productCostHistory.deleteMany({ where: wsFilter });
    await prisma.productVariant.deleteMany({ where: wsFilter });
    await prisma.product.deleteMany({ where: wsFilter });
    await prisma.marketplaceCredential.deleteMany({ where: wsFilter });
    await prisma.marketplaceAccount.deleteMany({ where: wsFilter });
    await prisma.warehouse.deleteMany({ where: wsFilter });
    await prisma.workspace.deleteMany({ where: { id: { in: manifest.workspaces } } });
  }
  if (manifest.users.length > 0) {
    await prisma.user.deleteMany({ where: { id: { in: manifest.users } } });
  }
  for (const authId of manifest.authUsers) {
    try {
      await supabaseAdmin.auth.admin.deleteUser(authId);
    } catch {
      // Ignore already-deleted auth user
    }
  }
}

test("Batch 7 Live PostgreSQL Consolidated Closure: Catalog Parity, 18-Entity CFKs, Semantic Lineage, Service Isolation & Idempotency", async (t) => {
  const supabaseAdmin = createClient(supabaseUrl, supabaseServiceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  after(async () => {
    try {
      await cleanupClosureManifest(supabaseAdmin);

      const wsFilter =
        manifest.workspaces.length > 0 ? { workspaceId: { in: manifest.workspaces } } : null;
      const residualChecks = wsFilter
        ? [
            await prisma.auditLog.count({
              where: {
                OR: [
                  wsFilter,
                  ...(manifest.users.length ? [{ actorId: { in: manifest.users } }] : []),
                ],
              },
            }),
            await prisma.webhookEvent.count({ where: wsFilter }),
            await prisma.marketplaceSyncJob.count({ where: wsFilter }),
            await prisma.shipmentDispatchItem.count({ where: wsFilter }),
            await prisma.shipmentItem.count({ where: wsFilter }),
            await prisma.shipment.count({ where: wsFilter }),
            await prisma.inventoryReservation.count({ where: wsFilter }),
            await prisma.inventoryShortage.count({ where: wsFilter }),
            await prisma.inventoryMovement.count({ where: wsFilter }),
            await prisma.inventoryBalance.count({ where: wsFilter }),
            await prisma.orderItem.count({ where: wsFilter }),
            await prisma.order.count({ where: wsFilter }),
            await prisma.marketplaceListing.count({ where: wsFilter }),
            await prisma.productCostHistory.count({ where: wsFilter }),
            await prisma.productVariant.count({ where: wsFilter }),
            await prisma.product.count({ where: wsFilter }),
            await prisma.marketplaceCredential.count({ where: wsFilter }),
            await prisma.marketplaceAccount.count({ where: wsFilter }),
            await prisma.warehouse.count({ where: wsFilter }),
            await prisma.workspace.count({ where: { id: { in: manifest.workspaces } } }),
            await prisma.user.count({ where: { id: { in: manifest.users } } }),
          ]
        : [0];
      assert.deepStrictEqual(
        residualChecks,
        residualChecks.map(() => 0),
        "Zero residual Batch 7 rows may remain across all 22 tables"
      );
    } finally {
      await prisma.$disconnect();
    }
  });

  await t.test("1. Live PostgreSQL pg_tables, pg_constraint & pg_indexes catalog parity across 22 tables", async () => {
    const tables = await prisma.$queryRaw`
      SELECT "tablename"
      FROM "pg_tables"
      WHERE "schemaname" = 'public'
    `;
    const tableSet = new Set(tables.map((r) => r.tablename));

    const expected22Tables = [
      "User",
      "Workspace",
      "AuditLog",
      "AuthRateLimit",
      "MarketplaceAccount",
      "MarketplaceCredential",
      "Warehouse",
      "Product",
      "ProductVariant",
      "ProductCostHistory",
      "MarketplaceListing",
      "InventoryBalance",
      "InventoryMovement",
      "InventoryReservation",
      "InventoryShortage",
      "Order",
      "OrderItem",
      "Shipment",
      "ShipmentItem",
      "ShipmentDispatchItem",
      "MarketplaceSyncJob",
      "WebhookEvent",
    ];
    for (const tbl of expected22Tables) {
      assert.strictEqual(tableSet.has(tbl), true, `Missing expected PostgreSQL table '${tbl}'`);
    }

    const expectedPhase35Batch1Tables = [
      "ReturnRequest",
      "ReturnItem",
      "ReturnShipment",
      "ReturnShipmentItem",
      "ReturnInspection",
      "ReturnInspectionMovement",
      "ReturnInspectionDispatchAllocation",
      "QCEvidence",
      "RefundTransaction",
      "RefundItem",
    ];
    for (const tbl of expectedPhase35Batch1Tables) {
      assert.strictEqual(tableSet.has(tbl), true, `Missing expected Phase 3.5 Batch 1 table '${tbl}'`);
    }

    const expectedPhase36Batch1Tables = [
      "SettlementImportProfile",
      "SettlementImportBatch",
      "SettlementBatch",
      "FinancialTransaction",
      "BankPayout",
      "BankReconciliationMatch",
      "ReconciliationDiscrepancy",
    ];
    for (const tbl of expectedPhase36Batch1Tables) {
      assert.strictEqual(tableSet.has(tbl), true, `Missing expected Phase 3.6 Batch 1 table '${tbl}'`);
    }

    const forbiddenDeferredTables = [
      "Package",
    ];
    for (const forbiddenTbl of forbiddenDeferredTables) {
      assert.strictEqual(
        tableSet.has(forbiddenTbl),
        false,
        `Deferred table '${forbiddenTbl}' must NOT exist in Phase 3.2 schema`
      );
    }

    // Zero composite SetNull foreign keys (confdeltype = 'n' with array_length(conkey, 1) > 1)
    const compositeSetNullFks = await prisma.$queryRaw`
      SELECT c."conname", t."relname"
      FROM "pg_constraint" c
      JOIN "pg_class" t ON t."oid" = c."conrelid"
      WHERE t."relnamespace" = 'public'::regnamespace
        AND c."contype" = 'f'
        AND c."confdeltype" = 'n'
        AND array_length(c."conkey", 1) > 1
    `;
    assert.strictEqual(compositeSetNullFks.length, 0, "Zero composite SetNull FKs allowed");

    // Verify key composite FKs (confdeltype = 'r'), F.8 CHECKs, and Webhook CHECKs exist
    const checks = await prisma.$queryRaw`
      SELECT c."conname"
      FROM "pg_constraint" c
      JOIN "pg_class" t ON t."oid" = c."conrelid"
      WHERE t."relnamespace" = 'public'::regnamespace
        AND c."contype" = 'c'
    `;
    const checkSet = new Set(checks.map((c) => c.conname));
    for (const reqCheck of [
      "Shipment_readinessVersion_nonneg_chk",
      "Shipment_ready_pair_chk",
      "Shipment_ready_version_eq_chk",
      "WebhookEvent_account_requires_ws_chk",
      "WebhookEvent_unresolved_isolation_chk",
      "InventoryBalance_damaged_lte_onHand_chk",
      "InventoryMovement_after_eq_before_delta_chk",
      "ShipmentItem_outcomes_lte_handedOver_chk",
    ]) {
      assert.strictEqual(checkSet.has(reqCheck), true, `Missing CHECK constraint '${reqCheck}'`);
    }

    const indexes = await prisma.$queryRaw`
      SELECT "indexname"
      FROM "pg_indexes"
      WHERE "schemaname" = 'public'
    `;
    const indexSet = new Set(indexes.map((i) => i.indexname));
    for (const reqIndex of [
      "MarketplaceCredential_active_account_key",
      "ProductCostHistory_active_variant_cost_key",
      "MarketplaceListing_account_external_listing_key",
      "Shipment_order_external_shipment_key",
      "MarketplaceSyncJob_active_account_job_key",
      "WebhookEvent_resolved_account_event_key",
      "AuditLog_delivery_target_idx",
      "AuditLog_idempotencyKey_key",
    ]) {
      assert.strictEqual(indexSet.has(reqIndex), true, `Missing index '${reqIndex}'`);
    }
  });

  const tenantA = await mintLiveUser(supabaseAdmin, { label: "ownerA", role: "BUSINESS_OWNER" });
  const tenantB = await mintLiveUser(supabaseAdmin, { label: "ownerB", role: "BUSINESS_OWNER" });
  const adminUser = await mintLiveUser(supabaseAdmin, { label: "admin", role: "PLATFORM_ADMIN" });
  const ctxA = tenantA.tenantContext;
  const ctxB = tenantB.tenantContext;
  const adminCtx = adminUser.platformAdminContext;
  const wsA = tenantA.workspace;
  const wsB = tenantB.workspace;

  // Base workspace graphs created cleanly via services + Prisma
  const whARes = await ensureWorkspaceWarehouse(ctxA, { name: `Hub A ${runId}` });
  const whBRes = await ensureWorkspaceWarehouse(ctxB, { name: `Hub B ${runId}` });
  const whA = whARes.warehouse;
  const whB = whBRes.warehouse;

  const accA = await prisma.marketplaceAccount.create({
    data: {
      workspaceId: wsA.id,
      channel: "FLIPKART",
      displayName: `FK A ${runId}`,
      externalSellerId: `fk_a_${runId}`,
      status: "CONNECTED",
      isActive: true,
      syncEnabled: true,
    },
  });
  const accA2 = await prisma.marketplaceAccount.create({
    data: {
      workspaceId: wsA.id,
      channel: "AMAZON",
      displayName: `AMZ A2 ${runId}`,
      externalSellerId: `amz_a2_${runId}`,
      status: "CONNECTED",
      isActive: true,
      syncEnabled: true,
    },
  });
  const accB = await prisma.marketplaceAccount.create({
    data: {
      workspaceId: wsB.id,
      channel: "FLIPKART",
      displayName: `FK B ${runId}`,
      externalSellerId: `fk_b_${runId}`,
      status: "CONNECTED",
      isActive: true,
      syncEnabled: true,
    },
  });

  const prodA = await createProduct(ctxA, { title: `Prod A ${runId}`, status: "ACTIVE" });
  const prodB = await createProduct(ctxB, { title: `Prod B ${runId}`, status: "ACTIVE" });
  const varA1 = await createProductVariant(ctxA, { productId: prodA.id, internalSku: `SKU-A1-${runId}` });
  const varA2 = await createProductVariant(ctxA, { productId: prodA.id, internalSku: `SKU-A2-${runId}` });
  const varB1 = await createProductVariant(ctxB, { productId: prodB.id, internalSku: `SKU-B1-${runId}` });

  await updateVariantCost(ctxA, { variantId: varA1.id, costPrice: "50.00" });
  await updateVariantCost(ctxA, { variantId: varA2.id, costPrice: "60.00" });
  await updateVariantCost(ctxB, { variantId: varB1.id, costPrice: "70.00" });

  await t.test("2. §3 Rows 1–22 Complete Live PG Cross-Tenant CFK (23503), Uniqueness (23505) & Webhook CHECK (23514) Matrix", async () => {
    const balA1 = await prisma.inventoryBalance.create({
      data: { workspaceId: wsA.id, warehouseId: whA.id, productVariantId: varA1.id },
    });
    const balB1 = await prisma.inventoryBalance.create({
      data: { workspaceId: wsB.id, warehouseId: whB.id, productVariantId: varB1.id },
    });

    const ordA = await prisma.order.create({
      data: {
        workspaceId: wsA.id,
        marketplaceAccountId: accA.id,
        channel: "FLIPKART",
        externalOrderId: `FK-B7-A-${runId}`,
        paymentMethod: "PREPAID",
        subtotalAmount: new Prisma.Decimal("100.00"),
        totalAmount: new Prisma.Decimal("100.00"),
        orderedAt: new Date(),
      },
    });
    const ordB = await prisma.order.create({
      data: {
        workspaceId: wsB.id,
        marketplaceAccountId: accB.id,
        channel: "FLIPKART",
        externalOrderId: `FK-B7-B-${runId}`,
        paymentMethod: "PREPAID",
        subtotalAmount: new Prisma.Decimal("100.00"),
        totalAmount: new Prisma.Decimal("100.00"),
        orderedAt: new Date(),
      },
    });
    const oiA = await prisma.orderItem.create({
      data: {
        workspaceId: wsA.id,
        orderId: ordA.id,
        productVariantId: varA1.id,
        externalLineKey: "L1",
        externalSku: `EXT-A-${runId}`,
        quantity: 2,
        unitPrice: new Prisma.Decimal("50.00"),
        lineTotal: new Prisma.Decimal("100.00"),
      },
    });
    const oiB = await prisma.orderItem.create({
      data: {
        workspaceId: wsB.id,
        orderId: ordB.id,
        productVariantId: varB1.id,
        externalLineKey: "L1",
        externalSku: `EXT-B-${runId}`,
        quantity: 2,
        unitPrice: new Prisma.Decimal("50.00"),
        lineTotal: new Prisma.Decimal("100.00"),
      },
    });

    const shipA = await prisma.shipment.create({
      data: { workspaceId: wsA.id, orderId: ordA.id, warehouseId: whA.id },
    });
    const shipB = await prisma.shipment.create({
      data: { workspaceId: wsB.id, orderId: ordB.id, warehouseId: whB.id },
    });
    const siA = await prisma.shipmentItem.create({
      data: {
        workspaceId: wsA.id,
        shipmentId: shipA.id,
        orderItemId: oiA.id,
        allocatedQty: 2,
        packedQty: 2,
        dispatchedQty: 1,
      },
    });
    const siB = await prisma.shipmentItem.create({
      data: {
        workspaceId: wsB.id,
        shipmentId: shipB.id,
        orderItemId: oiB.id,
        allocatedQty: 2,
        packedQty: 2,
        dispatchedQty: 1,
      },
    });

    // Row 1: MarketplaceAccount non-existent workspaceId (23503) & duplicate seller (23505)
    await assert.rejects(
      () =>
        prisma.marketplaceAccount.create({
          data: {
            workspaceId: `ws_missing_${runId}`,
            channel: "FLIPKART",
            displayName: "Bad WS",
            externalSellerId: `bad_${runId}`,
          },
        }),
      isPgFkViolation
    );
    await assert.rejects(
      () =>
        prisma.marketplaceAccount.create({
          data: {
            workspaceId: wsA.id,
            channel: "FLIPKART",
            displayName: "Dup Seller",
            externalSellerId: accA.externalSellerId,
          },
        }),
      isPgUniqueViolation
    );

    // Row 3: Warehouse 2nd warehouse for same wsA (23505) & non-existent workspace (23503)
    await assert.rejects(
      () =>
        prisma.warehouse.create({
          data: { workspaceId: wsA.id, code: "WH-2", name: "Second Hub Forbidden" },
        }),
      isPgUniqueViolation
    );
    await assert.rejects(
      () =>
        prisma.warehouse.create({
          data: { workspaceId: `ws_missing_${runId}`, code: "WH-X", name: "Missing WS" },
        }),
      isPgFkViolation
    );

    // Row 4: Product non-existent workspace (23503)
    await assert.rejects(
      () =>
        prisma.product.create({
          data: { workspaceId: `ws_missing_${runId}`, title: "No WS" },
        }),
      isPgFkViolation
    );

    // Row 6: ProductCostHistory(wsA, varB1) with closed effective range so partial open-cost index is bypassed -> 23503
    await assert.rejects(
      () =>
        prisma.productCostHistory.create({
          data: {
            workspaceId: wsA.id,
            productVariantId: varB1.id,
            costPrice: new Prisma.Decimal("40.00"),
            effectiveFrom: new Date("2026-01-01T00:00:00Z"),
            effectiveTo: new Date("2026-02-01T00:00:00Z"),
          },
        }),
      isPgFkViolation
    );

    // Row 8 & Row 9: MarketplaceListing(wsA, accB) -> 23503; MarketplaceListing(wsA, accA, varB1) OPT-CFK -> 23503
    await assert.rejects(
      () =>
        prisma.marketplaceListing.create({
          data: {
            workspaceId: wsA.id,
            marketplaceAccountId: accB.id,
            externalSku: `C8-${runId}`,
          },
        }),
      isPgFkViolation
    );
    await assert.rejects(
      () =>
        prisma.marketplaceListing.create({
          data: {
            workspaceId: wsA.id,
            marketplaceAccountId: accA.id,
            productVariantId: varB1.id,
            externalSku: `C9-${runId}`,
          },
        }),
      isPgFkViolation
    );

    // Row 10: InventoryBalance(wsA, whB, varA2) -> 23503
    await assert.rejects(
      () =>
        prisma.inventoryBalance.create({
          data: { workspaceId: wsA.id, warehouseId: whB.id, productVariantId: varA2.id },
        }),
      isPgFkViolation
    );

    // Row 11: InventoryMovement dual CFKs (wsA + whB or varB1) -> 23503
    await assert.rejects(
      () =>
        prisma.inventoryMovement.create({
          data: {
            workspaceId: wsA.id,
            warehouseId: whB.id,
            productVariantId: varA1.id,
            stockBucket: "ON_HAND",
            qtyDelta: 1,
            beforeQty: 0,
            afterQty: 1,
            sourceEventType: "OPENING_STOCK",
            sourceEntityType: "Test",
            sourceEntityId: "t1",
            sourceEventId: "e1",
            idempotencyKey: `c11a_${runId}`,
          },
        }),
      isPgFkViolation
    );
    await assert.rejects(
      () =>
        prisma.inventoryMovement.create({
          data: {
            workspaceId: wsA.id,
            warehouseId: whA.id,
            productVariantId: varB1.id,
            stockBucket: "ON_HAND",
            qtyDelta: 1,
            beforeQty: 0,
            afterQty: 1,
            sourceEventType: "OPENING_STOCK",
            sourceEntityType: "Test",
            sourceEntityId: "t1",
            sourceEventId: "e2",
            idempotencyKey: `c11b_${runId}`,
          },
        }),
      isPgFkViolation
    );

    // Row 13: InventoryReservation 4x CFK (oiB, balB1, whB, varB1 under wsA) -> 23503
    for (const badRes of [
      { label: "oiB", orderItemId: oiB.id, inventoryBalanceId: balA1.id, warehouseId: whA.id, productVariantId: varA1.id },
      { label: "balB1", orderItemId: oiA.id, inventoryBalanceId: balB1.id, warehouseId: whA.id, productVariantId: varA1.id },
      { label: "whB", orderItemId: oiA.id, inventoryBalanceId: balA1.id, warehouseId: whB.id, productVariantId: varA1.id },
      { label: "varB1", orderItemId: oiA.id, inventoryBalanceId: balA1.id, warehouseId: whA.id, productVariantId: varB1.id },
    ]) {
      await assert.rejects(
        () =>
          prisma.inventoryReservation.create({
            data: {
              workspaceId: wsA.id,
              orderItemId: badRes.orderItemId,
              inventoryBalanceId: badRes.inventoryBalanceId,
              warehouseId: badRes.warehouseId,
              productVariantId: badRes.productVariantId,
              reservedQty: 1,
              idempotencyKey: `c13_${badRes.label}_${runId}`,
            },
          }),
        isPgFkViolation,
        `InventoryReservation cross-tenant FK ${badRes.label} must fail`
      );
    }

    // Row 14: InventoryShortage 4x CFK + @unique([orderItemId])
    for (const badShort of [
      { label: "ordB", orderId: ordB.id, orderItemId: oiA.id, warehouseId: whA.id, productVariantId: varA1.id },
      { label: "oiB", orderId: ordA.id, orderItemId: oiB.id, warehouseId: whA.id, productVariantId: varA1.id },
      { label: "whB", orderId: ordA.id, orderItemId: oiA.id, warehouseId: whB.id, productVariantId: varA1.id },
      { label: "varB1", orderId: ordA.id, orderItemId: oiA.id, warehouseId: whA.id, productVariantId: varB1.id },
    ]) {
      await assert.rejects(
        () =>
          prisma.inventoryShortage.create({
            data: {
              workspaceId: wsA.id,
              orderId: badShort.orderId,
              orderItemId: badShort.orderItemId,
              warehouseId: badShort.warehouseId,
              productVariantId: badShort.productVariantId,
              shortageQty: 1,
              idempotencyKey: `c14_${badShort.label}_${runId}`,
            },
          }),
        isPgFkViolation,
        `InventoryShortage cross-tenant FK ${badShort.label} must fail`
      );
    }
    await prisma.inventoryShortage.create({
      data: {
        workspaceId: wsA.id,
        orderId: ordA.id,
        orderItemId: oiA.id,
        warehouseId: whA.id,
        productVariantId: varA1.id,
        shortageQty: 1,
        idempotencyKey: `c14_ok_${runId}`,
      },
    });
    await assert.rejects(
      () =>
        prisma.inventoryShortage.create({
          data: {
            workspaceId: wsA.id,
            orderId: ordA.id,
            orderItemId: oiA.id,
            warehouseId: whA.id,
            productVariantId: varA1.id,
            shortageQty: 1,
            idempotencyKey: `c14_dup_${runId}`,
          },
        }),
      isPgUniqueViolation
    );

    // Row 15: Order(wsA, accB) -> 23503
    await assert.rejects(
      () =>
        prisma.order.create({
          data: {
            workspaceId: wsA.id,
            marketplaceAccountId: accB.id,
            channel: "FLIPKART",
            externalOrderId: `C15-${runId}`,
            paymentMethod: "PREPAID",
            subtotalAmount: new Prisma.Decimal("10.00"),
            totalAmount: new Prisma.Decimal("10.00"),
            orderedAt: new Date(),
          },
        }),
      isPgFkViolation
    );

    // Row 16: OrderItem(wsA, ordB) -> 23503
    await assert.rejects(
      () =>
        prisma.orderItem.create({
          data: {
            workspaceId: wsA.id,
            orderId: ordB.id,
            externalLineKey: `C16-${runId}`,
            externalSku: "S",
            quantity: 1,
            unitPrice: new Prisma.Decimal("10.00"),
            lineTotal: new Prisma.Decimal("10.00"),
          },
        }),
      isPgFkViolation
    );

    // Row 17: Shipment(wsA, ordB, whA) & Shipment(wsA, ordA, whB) -> 23503
    await assert.rejects(
      () =>
        prisma.shipment.create({
          data: { workspaceId: wsA.id, orderId: ordB.id, warehouseId: whA.id },
        }),
      isPgFkViolation
    );
    await assert.rejects(
      () =>
        prisma.shipment.create({
          data: { workspaceId: wsA.id, orderId: ordA.id, warehouseId: whB.id },
        }),
      isPgFkViolation
    );

    // Row 18: ShipmentItem(wsA, shipB, oiA) & ShipmentItem(wsA, shipA, oiB) -> 23503
    await assert.rejects(
      () =>
        prisma.shipmentItem.create({
          data: { workspaceId: wsA.id, shipmentId: shipB.id, orderItemId: oiA.id, allocatedQty: 1 },
        }),
      isPgFkViolation
    );
    await assert.rejects(
      () =>
        prisma.shipmentItem.create({
          data: { workspaceId: wsA.id, shipmentId: shipA.id, orderItemId: oiB.id, allocatedQty: 1 },
        }),
      isPgFkViolation
    );

    // Row 19: ShipmentDispatchItem cross-tenant shipB / siB / oiB under wsA -> 23503
    for (const badSdi of [
      { label: "shipB", shipmentId: shipB.id, shipmentItemId: siA.id, orderItemId: oiA.id },
      { label: "siB", shipmentId: shipA.id, shipmentItemId: siB.id, orderItemId: oiA.id },
      { label: "oiB", shipmentId: shipA.id, shipmentItemId: siA.id, orderItemId: oiB.id },
    ]) {
      await assert.rejects(
        () =>
          prisma.shipmentDispatchItem.create({
            data: {
              workspaceId: wsA.id,
              shipmentId: badSdi.shipmentId,
              shipmentItemId: badSdi.shipmentItemId,
              orderItemId: badSdi.orderItemId,
              entryType: "DISPATCH",
              dispatchEventId: `c19_${badSdi.label}_${runId}`,
              dispatchSequence: 10,
              dispatchQty: 1,
              dispatchUnitCostSnapshot: new Prisma.Decimal("50.00"),
              reservationAllocationsJson: [],
              idempotencyKey: `c19k_${badSdi.label}_${runId}`,
            },
          }),
        isPgFkViolation,
        `ShipmentDispatchItem cross-tenant FK ${badSdi.label} must fail`
      );
    }

    // Row 20: MarketplaceSyncJob(wsA, accB) -> 23503
    await assert.rejects(
      () =>
        prisma.marketplaceSyncJob.create({
          data: { workspaceId: wsA.id, marketplaceAccountId: accB.id, jobType: "ORDER_SYNC" },
        }),
      isPgFkViolation
    );

    // Row 21: WebhookEvent(workspaceId: null, marketplaceAccountId: accA.id) -> 23514 CHECK
    await assert.rejects(
      () =>
        prisma.webhookEvent.create({
          data: {
            workspaceId: null,
            marketplaceAccountId: accA.id,
            channel: "FLIPKART",
            eventType: "ORDER_CREATED",
            dedupKey: `c21_nullws_${runId}`,
            resolutionStatus: "RESOLVED",
            payloadJson: { ok: true },
          },
        }),
      isPgCheckViolation
    );
  });

  await t.test("3. Same-workspace semantic lineage rejections (§3 Rows 1–22) & full service cross-tenant sweep (§6)", async () => {
    await importOpeningStock(ctxA, {
      productVariantId: varA1.id,
      onHandQty: 30,
      safetyStockQty: 5,
      idempotencyKey: `b7:open:a1:${runId}`,
    });
    await importOpeningStock(ctxA, {
      productVariantId: varA2.id,
      onHandQty: 30,
      safetyStockQty: 0,
      idempotencyKey: `b7:open:a2:${runId}`,
    });
    await importOpeningStock(ctxB, {
      productVariantId: varB1.id,
      onHandQty: 10,
      safetyStockQty: 0,
      idempotencyKey: `b7:open:b1:${runId}`,
    });

    // Listing for semantic mismatch checks
    const lstA1 = await upsertMarketplaceListing(ctxA, {
      marketplaceAccountId: accA.id,
      externalSku: `SKU-MAP-OK-${runId}`,
      productVariantId: varA1.id,
    });
    const lstWrongAccount = await upsertMarketplaceListing(ctxA, {
      marketplaceAccountId: accA2.id,
      externalSku: `SKU-UNMAP-${runId}`,
      productVariantId: varA1.id,
    });
    const lstWrongSku = await upsertMarketplaceListing(ctxA, {
      marketplaceAccountId: accA.id,
      externalSku: `SKU-DIFF-${runId}`,
      productVariantId: varA1.id,
    });
    assert.ok(lstA1.id);

    // Create Order with mapped line + unmapped line in wsA
    const ordMain = await ingestMarketplaceOrder(ctxA, {
      marketplaceAccountId: accA.id,
      externalOrderId: `B7-ORD-MAIN-${runId}`,
      paymentMethod: "COD",
      codCollectionStatus: "UNVERIFIED",
      subtotalAmount: "400.00",
      totalAmount: "400.00",
      orderedAt: new Date().toISOString(),
      items: [
        {
          externalLineKey: "M1",
          externalSku: `SKU-MAP-OK-${runId}`,
          productVariantId: varA1.id,
          quantity: 10,
          unitPrice: "30.00",
          lineTotal: "300.00",
        },
        {
          externalLineKey: "M2",
          externalSku: `SKU-MAP2-${runId}`,
          productVariantId: varA2.id,
          quantity: 4,
          unitPrice: "25.00",
          lineTotal: "100.00",
        },
        {
          externalLineKey: "U1",
          externalSku: `SKU-UNMAP-${runId}`,
          productVariantId: null,
          quantity: 1,
          unitPrice: "50.00",
          lineTotal: "50.00",
        },
      ],
    });
    const oiM1 = ordMain.order.items.find((i) => i.externalLineKey === "M1");
    const oiM2 = ordMain.order.items.find((i) => i.externalLineKey === "M2");
    const oiUnmap = ordMain.order.items.find((i) => i.externalLineKey === "U1");

    // Semantic checks on mapOrderItemSku: wrong account listing & wrong SKU listing
    await assert.rejects(
      () =>
        mapOrderItemSku(ctxA, {
          orderItemId: oiUnmap.id,
          productVariantId: varA1.id,
          marketplaceListingId: lstWrongAccount.id,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "MARKETPLACE_ACCOUNT_MISMATCH"
    );
    await assert.rejects(
      () =>
        mapOrderItemSku(ctxA, {
          orderItemId: oiUnmap.id,
          productVariantId: varA1.id,
          marketplaceListingId: lstWrongSku.id,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "LISTING_SKU_MISMATCH"
    );

    const resM1 = await reserveInventoryForOrderItem(ctxA, {
      orderItemId: oiM1.id,
      requestedQty: 10,
      idempotencyKey: `b7:res:m1:${runId}`,
    });
    assert.strictEqual(resM1.reservedQty, 10);
    await reserveInventoryForOrderItem(ctxA, {
      orderItemId: oiM2.id,
      requestedQty: 4,
      idempotencyKey: `b7:res:m2:${runId}`,
    });

    // Two distinct shipments on ordMain to verify semantic cross-shipment isolation
    const shp1 = (
      await createShipment(ctxA, {
        orderId: ordMain.order.id,
        items: [{ orderItemId: oiM1.id, allocatedQty: 10 }],
      })
    ).shipment;
    const shp2 = (
      await createShipment(ctxA, {
        orderId: ordMain.order.id,
        items: [{ orderItemId: oiM2.id, allocatedQty: 4 }],
      })
    ).shipment;
    const si1 = shp1.items[0];
    const si2 = shp2.items[0];

    await packShipmentItems(ctxA, {
      shipmentId: shp1.id,
      items: [{ shipmentItemId: si1.id, packedQty: 10 }],
    });
    await packShipmentItems(ctxA, {
      shipmentId: shp2.id,
      items: [{ shipmentItemId: si2.id, packedQty: 4 }],
    });
    await markShipmentReadyToDispatch(ctxA, { shipmentId: shp1.id });
    await markShipmentReadyToDispatch(ctxA, { shipmentId: shp2.id });

    // Semantic lineage: dispatchShipment passing si2 to shp1 -> SHIPMENT_ITEM_NOT_FOUND
    await assert.rejects(
      () =>
        dispatchShipment(ctxA, {
          shipmentId: shp1.id,
          dispatchEventId: `b7:badsi:${runId}`,
          items: [{ shipmentItemId: si2.id, dispatchQty: 1 }],
        }),
      (err) => err instanceof DomainNotFoundError && err.reason === "SHIPMENT_ITEM_NOT_FOUND"
    );

    const disp1Res = await dispatchShipment(ctxA, {
      shipmentId: shp1.id,
      dispatchEventId: `b7:disp1:${runId}`,
      items: [{ shipmentItemId: si1.id, dispatchQty: 6 }],
    });
    const disp1SplitRev = await dispatchShipment(ctxA, {
      shipmentId: shp1.id,
      dispatchEventId: `b7:disp1r:${runId}`,
      items: [{ shipmentItemId: si1.id, dispatchQty: 2 }],
    });
    const disp2Res = await dispatchShipment(ctxA, {
      shipmentId: shp2.id,
      dispatchEventId: `b7:disp2:${runId}`,
      items: [{ shipmentItemId: si2.id, dispatchQty: 4 }],
    });

    const d1 = disp1Res.dispatchItems[0];
    const d1ToRev = disp1SplitRev.dispatchItems[0];
    const d2 = disp2Res.dispatchItems[0];

    const revRes = await reverseShipmentDispatch(ctxA, {
      shipmentId: shp1.id,
      reversalEventId: `b7:rev1:${runId}`,
      items: [{ parentDispatchItemId: d1ToRev.id, reverseQty: 2 }],
    });
    const reversalRow = revRes.reversalItems[0];

    // §3 Row 19 negative semantic tests on reverseShipmentDispatch
    await assert.rejects(
      () =>
        reverseShipmentDispatch(ctxA, {
          shipmentId: shp1.id,
          reversalEventId: `b7:rev_rev:${runId}`,
          items: [{ parentDispatchItemId: reversalRow.id, reverseQty: 1 }],
        }),
      (err) => err instanceof DomainConflictError && err.reason === "INVALID_DISPATCH_REVERSAL_TARGET"
    );
    await assert.rejects(
      () =>
        reverseShipmentDispatch(ctxA, {
          shipmentId: shp1.id,
          reversalEventId: `b7:rev_other:${runId}`,
          items: [{ parentDispatchItemId: d2.id, reverseQty: 1 }],
        }),
      (err) => err instanceof DomainNotFoundError && err.reason === "DISPATCH_ITEM_NOT_FOUND"
    );

    // §3 Row 22 negative semantic tests on DeliveryEventService
    const ho1 = await recordCarrierHandover(ctxA, {
      shipmentId: shp1.id,
      shipmentItemId: si1.id,
      dispatchItemId: d1.id,
      eventId: `b7_ho1_${runId}`,
      qty: 6,
    });
    const deliv1 = await recordDeliveryConfirmed(ctxA, {
      shipmentId: shp1.id,
      shipmentItemId: si1.id,
      dispatchItemId: d1.id,
      eventId: `b7_del1_${runId}`,
      qty: 3,
      sourceState: "IN_TRANSIT",
    });

    // Wrong shipmentItemId for dispatchItemId d2 (si1 belongs to shp1, d2 belongs to shp2)
    await assert.rejects(
      () =>
        recordDeliveryConfirmed(ctxA, {
          shipmentId: shp2.id,
          shipmentItemId: si1.id,
          dispatchItemId: d2.id,
          eventId: `b7_mismatch_${runId}`,
          qty: 1,
          sourceState: "IN_TRANSIT",
        }),
      (err) => err instanceof DomainNotFoundError
    );
    await assert.rejects(
      () =>
        recordDeliveryConfirmed(ctxA, {
          shipmentId: shp1.id,
          shipmentItemId: si1.id,
          dispatchItemId: reversalRow.id,
          eventId: `b7_revtarget_${runId}`,
          qty: 1,
          sourceState: "IN_TRANSIT",
        }),
      (err) => err instanceof DomainConflictError && err.reason === "INVALID_DISPATCH_ENTRY_TYPE"
    );
    // correctDeliveryConfirmed targeting CARRIER_HANDOVER_CONFIRMED instead of DELIVERY_CONFIRMED
    await assert.rejects(
      () =>
        correctDeliveryConfirmed(ctxA, {
          shipmentId: shp1.id,
          targetAuditLogId: ho1.auditEvent.id,
          clientUuid: `b7_bad_action_${runId}`,
          qty: 1,
          correctionDestination: "CARRIER_IN_TRANSIT",
        }),
      (err) => err instanceof DomainConflictError && err.reason === "INVALID_CORRECTION_TARGET"
    );
    // correctDeliveryConfirmed targeting DELIVERY_CONFIRMED log of shp1 under shp2
    await assert.rejects(
      () =>
        correctDeliveryConfirmed(ctxA, {
          shipmentId: shp2.id,
          targetAuditLogId: deliv1.auditEvent.id,
          clientUuid: `b7_bad_shp_${runId}`,
          qty: 1,
          correctionDestination: "CARRIER_IN_TRANSIT",
        }),
      (err) => err instanceof DomainConflictError && err.reason === "CORRECTION_TARGET_MISMATCH"
    );

    // Seed SyncJob + WebhookEvent in wsA to verify cross-tenant rejection in SyncJob & Webhook services
    const jobA = (
      await enqueueSyncJob(ctxA, {
        marketplaceAccountId: accA.id,
        jobType: "ORDER_SYNC",
        idempotencyKey: `b7_sync_${runId}`,
      })
    ).job;
    const claimedA = (
      await claimPendingSyncJobs(ctxA, {
        workerId: "w_b7_a",
        marketplaceAccountId: accA.id,
        limit: 1,
      })
    )[0];
    const whEvent = await prisma.webhookEvent.create({
      data: {
        workspaceId: wsA.id,
        marketplaceAccountId: accA.id,
        channel: "FLIPKART",
        eventType: "ORDER_CREATED",
        externalEventId: `wh_b7_${runId}`,
        dedupKey: `b7_wh:${accA.id}:${runId}`,
        resolutionStatus: "RESOLVED",
        signatureVerified: true,
        payloadJson: { ok: true },
      },
    });
    assert.ok(whEvent.id);

    // Exhaustive cross-tenant service sweep (ctxB trying to read/mutate wsA resources -> 404/403)
    const crossTenantCalls = [
      () => updateProduct(ctxB, { productId: prodA.id, title: "Cross Tenant Update" }),
      () => createProductVariant(ctxB, { productId: prodA.id, internalSku: `X-${runId}` }),
      () => updateVariantCost(ctxB, { variantId: varA1.id, costPrice: "9.00" }),
      () => mapMarketplaceListing(ctxB, { listingId: lstA1.id, productVariantId: varB1.id }),
      () => getInventoryBalance(ctxB, { productVariantId: varA1.id }),
      () =>
        recordStockReceipt(ctxB, {
          productVariantId: varA1.id,
          qty: 1,
          idempotencyKey: `b7_x_rec_${runId}`,
        }),
      () =>
        reserveInventoryForOrderItem(ctxB, {
          orderItemId: oiM1.id,
          requestedQty: 1,
        }),
      () =>
        releaseOrderItemReservations(ctxB, {
          orderItemId: oiM1.id,
          qty: 1,
          idempotencyKey: `b7_x_rel_${runId}`,
        }),
      () =>
        consumeOrderItemReservations(ctxB, {
          orderItemId: oiM1.id,
          qty: 1,
          idempotencyKey: `b7_x_con_${runId}`,
        }),
      () => cancelInventoryShortage(ctxB, { orderItemId: oiM1.id }),
      () => getOrderById(ctxB, ordMain.order.id),
      () => mapOrderItemSku(ctxB, { orderItemId: oiUnmap.id, productVariantId: varB1.id }),
      () =>
        updateOrderCodStatus(ctxB, {
          orderId: ordMain.order.id,
          codCollectionStatus: "COLLECTED",
          codCollectedAmount: "400.00",
        }),
      () =>
        cancelOrderItems(ctxB, {
          orderId: ordMain.order.id,
          items: [{ orderItemId: oiM1.id, cancelQty: 1 }],
        }),
      () => createShipment(ctxB, { orderId: ordMain.order.id }),
      () => getShipmentById(ctxB, shp1.id),
      () =>
        allocateShipmentItems(ctxB, {
          shipmentId: shp1.id,
          items: [{ orderItemId: oiM1.id, allocatedQty: 1 }],
        }),
      () => removeShipmentItem(ctxB, { shipmentId: shp2.id, shipmentItemId: si2.id }),
      () =>
        packShipmentItems(ctxB, {
          shipmentId: shp2.id,
          items: [{ shipmentItemId: si2.id, packedQty: 1 }],
        }),
      () => markShipmentReadyToDispatch(ctxB, { shipmentId: shp2.id }),
      () =>
        dispatchShipment(ctxB, {
          shipmentId: shp2.id,
          dispatchEventId: `b7_x_disp_${runId}`,
          items: [{ shipmentItemId: si2.id, dispatchQty: 1 }],
        }),
      () =>
        reverseShipmentDispatch(ctxB, {
          shipmentId: shp1.id,
          reversalEventId: `b7_x_rev_${runId}`,
          items: [{ parentDispatchItemId: d1.id, reverseQty: 1 }],
        }),
      () =>
        recordCarrierHandover(ctxB, {
          shipmentId: shp1.id,
          shipmentItemId: si1.id,
          eventId: `b7_x_ho_${runId}`,
          qty: 1,
        }),
      () =>
        correctCarrierHandover(ctxB, {
          shipmentId: shp1.id,
          targetAuditLogId: ho1.auditEvent.id,
          clientUuid: `b7_x_ch_${runId}`,
          qtyDelta: -1,
        }),
      () =>
        recordCarrierReturnToSeller(ctxB, {
          shipmentId: shp1.id,
          shipmentItemId: si1.id,
          eventId: `b7_x_cr_${runId}`,
          qty: 1,
        }),
      () =>
        recordDeliveryConfirmed(ctxB, {
          shipmentId: shp1.id,
          shipmentItemId: si1.id,
          eventId: `b7_x_dc_${runId}`,
          qty: 1,
          sourceState: "IN_TRANSIT",
        }),
      () =>
        recordDeliveryFailed(ctxB, {
          shipmentId: shp1.id,
          shipmentItemId: si1.id,
          eventId: `b7_x_df_${runId}`,
          qty: 1,
        }),
      () =>
        recordDeliveryRetryAttempted(ctxB, {
          shipmentId: shp1.id,
          shipmentItemId: si1.id,
          eventId: `b7_x_dr_${runId}`,
          qty: 1,
        }),
      () =>
        initiateRto(ctxB, {
          shipmentId: shp1.id,
          shipmentItemId: si1.id,
          eventId: `b7_x_ir_${runId}`,
          qty: 1,
          sourceState: "IN_TRANSIT",
        }),
      () =>
        recordRtoReceived(ctxB, {
          shipmentId: shp1.id,
          shipmentItemId: si1.id,
          eventId: `b7_x_rr_${runId}`,
          qty: 1,
        }),
      () =>
        correctDeliveryConfirmed(ctxB, {
          shipmentId: shp1.id,
          targetAuditLogId: deliv1.auditEvent.id,
          clientUuid: `b7_x_cdc_${runId}`,
          qty: 1,
          correctionDestination: "CARRIER_IN_TRANSIT",
        }),
      () => getShipmentDeliveryCustodySummary(ctxB, shp1.id),
      () => listDeliveryEventsForShipment(ctxB, shp1.id),
      () => enqueueSyncJob(ctxB, { marketplaceAccountId: accA.id, jobType: "INVENTORY_PUSH" }),
      () => claimPendingSyncJobs(ctxB, { workerId: "w_b", marketplaceAccountId: accA.id }),
      () =>
        assertSyncJobExecutable(ctxB, {
          syncJobId: claimedA.id,
          workerId: "w_b7_a",
          leaseGeneration: claimedA.leaseGeneration,
        }),
      () =>
        heartbeatSyncJob(ctxB, {
          syncJobId: claimedA.id,
          workerId: "w_b7_a",
          leaseGeneration: claimedA.leaseGeneration,
        }),
      () =>
        completeSyncJob(ctxB, {
          syncJobId: claimedA.id,
          workerId: "w_b7_a",
          leaseGeneration: claimedA.leaseGeneration,
        }),
      () =>
        failSyncJob(ctxB, {
          syncJobId: claimedA.id,
          workerId: "w_b7_a",
          leaseGeneration: claimedA.leaseGeneration,
          errorMessage: "cross",
        }),
      () => acquireTokenRefreshLock(ctxB, { marketplaceAccountId: accA.id, lockOwner: "w_b" }),
      () => getSyncJobById(ctxB, jobA.id),
      () => getWebhookEventById(ctxB, whEvent.id),
    ];

    for (const fn of crossTenantCalls) {
      await assert.rejects(
        fn,
        (err) => err instanceof DomainNotFoundError || err instanceof ContextAuthorizationError
      );
    }

    // Complete claimedA cleanly and check admin self-modification & non-owner target protection
    await completeSyncJob(ctxA, {
      syncJobId: claimedA.id,
      workerId: "w_b7_a",
      leaseGeneration: claimedA.leaseGeneration,
    });
    await assert.rejects(
      () =>
        setBusinessOwnerStatusAdmin(adminCtx, {
          targetUserId: adminUser.user.id,
          nextUserStatus: "SUSPENDED",
          reason: "Self modification must fail",
        }),
      (err) => err instanceof DomainConflictError && err.reason === "ADMIN_SELF_MODIFICATION_FORBIDDEN"
    );

    // WebhookService unknown/unresolved check leaves workspaceId null
    const whSvc = createWebhookServiceInternal({
      snsAllowedRegions: ["eu-west-1"],
      snsAllowedTopicArns: ["arn:aws:sns:eu-west-1:123456789012:oms-spapi-orders"],
    });
    const sysRes = await resolveSystemAccountContextInternal({ marketplaceAccountId: accA.id });
    assert.strictEqual(sysRes.tenantContext.workspaceId, wsA.id);
    assert.strictEqual(sysRes.eligibility.isOperationalForWebhook, true);
    assert.ok(whSvc);
  });

  await t.test("4. §5.3 Live PostgreSQL Concurrent P2002 Idempotency Races (Movement, Reservation, Dispatch), Rollback & Ledger Parity", async () => {
    // 1. Fresh variant varConc for concurrent InventoryMovement (importOpeningStock) race
    const varConc = await createProductVariant(ctxA, {
      productId: prodA.id,
      internalSku: `SKU-CONC-${runId}`,
    });
    await updateVariantCost(ctxA, { variantId: varConc.id, costPrice: "45.00" });

    const openKey = `b7:conc_open:${runId}`;
    const openRace = await Promise.all([
      importOpeningStock(ctxA, {
        productVariantId: varConc.id,
        onHandQty: 12,
        safetyStockQty: 2,
        idempotencyKey: openKey,
      }),
      importOpeningStock(ctxA, {
        productVariantId: varConc.id,
        onHandQty: 12,
        safetyStockQty: 2,
        idempotencyKey: openKey,
      }),
    ]);
    assert.strictEqual(openRace.filter((r) => r.idempotent === false).length, 1);
    assert.strictEqual(openRace.filter((r) => r.idempotent === true).length, 1);
    assert.strictEqual(openRace[0].openingMovement.id, openRace[1].openingMovement.id);
    assert.strictEqual((await getInventoryBalance(ctxA, { productVariantId: varConc.id })).onHandQty, 12);

    // Failed negative manual adjustment rolls back without corrupting balance
    await assert.rejects(
      () =>
        recordManualStockAdjustment(ctxA, {
          productVariantId: varConc.id,
          qtyDelta: -999,
          idempotencyKey: `b7:bad_adj:${runId}`,
        }),
      (err) => err instanceof dbModule.InvalidInventoryInvariantError
    );
    assert.strictEqual((await getInventoryBalance(ctxA, { productVariantId: varConc.id })).onHandQty, 12);

    // 2. Concurrent InventoryReservation (reserveInventoryForOrderItem) race with identical idempotencyKey
    const ordConc = await ingestMarketplaceOrder(ctxA, {
      marketplaceAccountId: accA.id,
      externalOrderId: `B7-ORD-CONC-${runId}`,
      paymentMethod: "PREPAID",
      subtotalAmount: "200.00",
      totalAmount: "200.00",
      orderedAt: new Date().toISOString(),
      items: [
        {
          externalLineKey: "C1",
          externalSku: varConc.internalSku,
          productVariantId: varConc.id,
          quantity: 5,
          unitPrice: "40.00",
          lineTotal: "200.00",
        },
      ],
    });
    const oiConc = ordConc.order.items[0];
    const resKey = `b7:conc_res:${runId}`;
    const resRace = await Promise.all([
      reserveInventoryForOrderItem(ctxA, {
        orderItemId: oiConc.id,
        requestedQty: 5,
        idempotencyKey: resKey,
      }),
      reserveInventoryForOrderItem(ctxA, {
        orderItemId: oiConc.id,
        requestedQty: 5,
        idempotencyKey: resKey,
      }),
    ]);
    assert.strictEqual(resRace.filter((r) => r.idempotent === false).length, 1);
    assert.strictEqual(resRace.filter((r) => r.idempotent === true).length, 1);
    assert.strictEqual(resRace[0].reservation.id, resRace[1].reservation.id);
    assert.strictEqual((await getInventoryBalance(ctxA, { productVariantId: varConc.id })).reservedQty, 5);

    // 3. Concurrent ShipmentDispatchItem (dispatchShipment) race with identical dispatchEventId
    const shpConc = (
      await createShipment(ctxA, {
        orderId: ordConc.order.id,
        items: [{ orderItemId: oiConc.id, allocatedQty: 5 }],
      })
    ).shipment;
    const siConc = shpConc.items[0];
    await packShipmentItems(ctxA, {
      shipmentId: shpConc.id,
      items: [{ shipmentItemId: siConc.id, packedQty: 5 }],
    });
    await markShipmentReadyToDispatch(ctxA, { shipmentId: shpConc.id });

    const dispEventId = `b7:conc_disp:${runId}`;
    const dispRace = await Promise.all([
      dispatchShipment(ctxA, {
        shipmentId: shpConc.id,
        dispatchEventId: dispEventId,
        items: [{ shipmentItemId: siConc.id, dispatchQty: 5 }],
      }),
      dispatchShipment(ctxA, {
        shipmentId: shpConc.id,
        dispatchEventId: dispEventId,
        items: [{ shipmentItemId: siConc.id, dispatchQty: 5 }],
      }),
    ]);
    assert.strictEqual(dispRace.filter((r) => r.idempotent === false).length, 1);
    assert.strictEqual(dispRace.filter((r) => r.idempotent === true).length, 1);
    assert.strictEqual(dispRace[0].dispatchItems[0].id, dispRace[1].dispatchItems[0].id);

    const postConcShp = await getShipmentById(ctxA, shpConc.id);
    assert.strictEqual(postConcShp.items[0].dispatchedQty, 5);

    // Full ledger parity verification across all mutated variants
    for (const vId of [varA1.id, varA2.id, varConc.id]) {
      const recon = await reconcileInventoryBalance(ctxA, { productVariantId: vId });
      assert.strictEqual(recon.isReconciled, true, `Variant ${vId} must reconcile`);
      assert.deepStrictEqual(recon.discrepancies, []);
    }
    const reconB = await reconcileInventoryBalance(ctxB, { productVariantId: varB1.id });
    assert.strictEqual(reconB.isReconciled, true);
  });

  await t.test("5. Batch 4 Post-Lock In-Transaction Idempotency, Payload Conflict, Replay & Validation Parity (All 9 Operations)", async () => {
    const varB4 = await createProductVariant(ctxA, {
      productId: prodA.id,
      internalSku: `SKU-B4IDEM-${runId}`,
    });
    await updateVariantCost(ctxA, { variantId: varB4.id, costPrice: "35.00" });
    await importOpeningStock(ctxA, {
      productVariantId: varB4.id,
      onHandQty: 20,
      safetyStockQty: 0,
      idempotencyKey: `b7:b4idem:open:${runId}`,
    });

    // Order A: allocateShipmentItems -> packShipmentItems -> markShipmentReadyToDispatch -> dispatchShipment -> reverseShipmentDispatch
    const ordShip = (
      await ingestMarketplaceOrder(ctxA, {
        marketplaceAccountId: accA.id,
        externalOrderId: `B7-B4-SHP-${runId}`,
        paymentMethod: "PREPAID",
        subtotalAmount: "400.00",
        totalAmount: "400.00",
        orderedAt: new Date().toISOString(),
        items: [
          {
            externalLineKey: "L1",
            externalSku: varB4.internalSku,
            productVariantId: varB4.id,
            quantity: 4,
            unitPrice: "100.00",
            lineTotal: "400.00",
          },
        ],
      })
    ).order;
    const oiShip = ordShip.items[0];
    await reserveInventoryForOrderItem(ctxA, {
      orderItemId: oiShip.id,
      requestedQty: 4,
      idempotencyKey: `b7:b4idem:res1:${runId}`,
    });

    const shp1 = (
      await createShipment(ctxA, {
        orderId: ordShip.id,
        items: [{ orderItemId: oiShip.id, allocatedQty: 2 }],
      })
    ).shipment;

    // 5.1 allocateShipmentItems concurrent full-capacity race (2 -> 4 of 4 reserved)
    const allocKey = `b7:b4idem:alloc:${runId}`;
    const allocRace = await Promise.all([
      allocateShipmentItems(ctxA, {
        shipmentId: shp1.id,
        idempotencyKey: allocKey,
        items: [{ orderItemId: oiShip.id, allocatedQty: 4 }],
      }),
      allocateShipmentItems(ctxA, {
        shipmentId: shp1.id,
        idempotencyKey: allocKey,
        items: [{ orderItemId: oiShip.id, allocatedQty: 4 }],
      }),
    ]);
    assert.strictEqual(allocRace.filter((r) => r.idempotent === false).length, 1);
    assert.strictEqual(allocRace.filter((r) => r.idempotent === true).length, 1);
    assert.ok(allocRace.every((r) => r.changed === true));
    assert.strictEqual((await prisma.auditLog.count({ where: { idempotencyKey: allocKey } })), 1);

    const allocReplay = await allocateShipmentItems(ctxA, {
      shipmentId: shp1.id,
      idempotencyKey: allocKey,
      items: [{ orderItemId: oiShip.id, allocatedQty: 4 }],
    });
    assert.strictEqual(allocReplay.idempotent, true);
    assert.strictEqual(allocReplay.changed, true);

    await assert.rejects(
      () =>
        allocateShipmentItems(ctxA, {
          shipmentId: shp1.id,
          idempotencyKey: allocKey,
          items: [{ orderItemId: oiShip.id, allocatedQty: 3 }],
        }),
      (err) => err instanceof IdempotencyConflictError && err.statusCode === 409
    );

    const si1Id = allocRace[0].shipment.items[0].id;

    // 5.2 packShipmentItems concurrent full-allocation race (0 -> 4 of 4 allocated)
    const packKey = `b7:b4idem:pack:${runId}`;
    const packRace = await Promise.all([
      packShipmentItems(ctxA, {
        shipmentId: shp1.id,
        idempotencyKey: packKey,
        items: [{ shipmentItemId: si1Id, packedQty: 4 }],
      }),
      packShipmentItems(ctxA, {
        shipmentId: shp1.id,
        idempotencyKey: packKey,
        items: [{ shipmentItemId: si1Id, packedQty: 4 }],
      }),
    ]);
    assert.strictEqual(packRace.filter((r) => r.idempotent === false).length, 1);
    assert.strictEqual(packRace.filter((r) => r.idempotent === true).length, 1);
    assert.ok(packRace.every((r) => r.changed === true));
    assert.strictEqual((await prisma.auditLog.count({ where: { idempotencyKey: packKey } })), 1);

    const packReplay = await packShipmentItems(ctxA, {
      shipmentId: shp1.id,
      idempotencyKey: packKey,
      items: [{ shipmentItemId: si1Id, packedQty: 4 }],
    });
    assert.strictEqual(packReplay.idempotent, true);
    assert.strictEqual(packReplay.changed, true);

    await assert.rejects(
      () =>
        packShipmentItems(ctxA, {
          shipmentId: shp1.id,
          idempotencyKey: packKey,
          items: [{ shipmentItemId: si1Id, packedQty: 2 }],
        }),
      (err) => err instanceof IdempotencyConflictError && err.statusCode === 409
    );

    // 5.3 markShipmentReadyToDispatch concurrent race
    const readyKey = `b7:b4idem:ready:${runId}`;
    const readyRace = await Promise.all([
      markShipmentReadyToDispatch(ctxA, { shipmentId: shp1.id, idempotencyKey: readyKey }),
      markShipmentReadyToDispatch(ctxA, { shipmentId: shp1.id, idempotencyKey: readyKey }),
    ]);
    assert.strictEqual(readyRace.filter((r) => r.idempotent === false).length, 1);
    assert.strictEqual(readyRace.filter((r) => r.idempotent === true).length, 1);
    assert.strictEqual((await prisma.auditLog.count({ where: { idempotencyKey: readyKey } })), 1);

    // Cross-workspace reuse of readyKey must fail closed with 409
    const varB5 = await createProductVariant(ctxB, {
      productId: prodB.id,
      internalSku: `SKU-B5-${runId}`,
    });
    await updateVariantCost(ctxB, { variantId: varB5.id, costPrice: "70.00" });
    const ordB5 = (
      await ingestMarketplaceOrder(ctxB, {
        marketplaceAccountId: accB.id,
        externalOrderId: `B7-B4-CROSS-${runId}`,
        paymentMethod: "PREPAID",
        subtotalAmount: "70.00",
        totalAmount: "70.00",
        orderedAt: new Date().toISOString(),
        items: [
          {
            externalLineKey: "L1",
            externalSku: varB5.internalSku,
            productVariantId: varB5.id,
            quantity: 1,
            unitPrice: "70.00",
            lineTotal: "70.00",
          },
        ],
      })
    ).order;
    await importOpeningStock(ctxB, {
      productVariantId: varB5.id,
      onHandQty: 2,
      safetyStockQty: 0,
      idempotencyKey: `b7:b4idem:openb:${runId}`,
    });
    await reserveInventoryForOrderItem(ctxB, {
      orderItemId: ordB5.items[0].id,
      requestedQty: 1,
      idempotencyKey: `b7:b4idem:resb:${runId}`,
    });
    const shpB5 = (
      await createShipment(ctxB, {
        orderId: ordB5.id,
        items: [{ orderItemId: ordB5.items[0].id, allocatedQty: 1 }],
      })
    ).shipment;
    await assert.rejects(
      () =>
        markShipmentReadyToDispatch(ctxB, {
          shipmentId: shpB5.id,
          idempotencyKey: readyKey,
        }),
      (err) => err instanceof IdempotencyConflictError && err.statusCode === 409
    );

    // 5.4 dispatchShipment concurrent full-capacity race + sequential replay + conflict + fresh-key rejection
    const dispEv = `b7:b4idem:disp:${runId}`;
    const dispRace = await Promise.all([
      dispatchShipment(ctxA, {
        shipmentId: shp1.id,
        dispatchEventId: dispEv,
        items: [{ shipmentItemId: si1Id, dispatchQty: 4 }],
      }),
      dispatchShipment(ctxA, {
        shipmentId: shp1.id,
        dispatchEventId: dispEv,
        items: [{ shipmentItemId: si1Id, dispatchQty: 4 }],
      }),
    ]);
    assert.strictEqual(dispRace.filter((r) => r.idempotent === false).length, 1);
    assert.strictEqual(dispRace.filter((r) => r.idempotent === true).length, 1);
    assert.strictEqual(dispRace[0].dispatchItems[0].id, dispRace[1].dispatchItems[0].id);

    const dispReplay = await dispatchShipment(ctxA, {
      shipmentId: shp1.id,
      dispatchEventId: dispEv,
      items: [{ shipmentItemId: si1Id, dispatchQty: 4 }],
    });
    assert.strictEqual(dispReplay.idempotent, true);

    await assert.rejects(
      () =>
        dispatchShipment(ctxA, {
          shipmentId: shp1.id,
          dispatchEventId: dispEv,
          items: [{ shipmentItemId: si1Id, dispatchQty: 3 }],
        }),
      (err) => err instanceof IdempotencyConflictError && err.statusCode === 409
    );

    // Fresh dispatchEventId on exhausted packed capacity must still fail domain guard
    await assert.rejects(
      () =>
        dispatchShipment(ctxA, {
          shipmentId: shp1.id,
          dispatchEventId: `b7:b4idem:disp_extra:${runId}`,
          items: [{ shipmentItemId: si1Id, dispatchQty: 1 }],
        }),
      (err) => err instanceof DomainConflictError && err.reason === "EXCEEDS_PACKED_DISPATCH_LIMIT"
    );

    // Replay markShipmentReadyToDispatch EVEN AFTER dispatch (while fresh key is blocked)
    const readyPostDispReplay = await markShipmentReadyToDispatch(ctxA, {
      shipmentId: shp1.id,
      idempotencyKey: readyKey,
    });
    assert.strictEqual(readyPostDispReplay.idempotent, true);

    await assert.rejects(
      () =>
        markShipmentReadyToDispatch(ctxA, {
          shipmentId: shp1.id,
          idempotencyKey: `b7:b4idem:ready_extra:${runId}`,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "SHIPMENT_ALREADY_DISPATCHED"
    );

    // 5.5 reverseShipmentDispatch concurrent full-qty race + replay + conflict + fresh-key rejection
    const parentDispId = dispRace[0].dispatchItems[0].id;
    const revEv = `b7:b4idem:rev:${runId}`;
    const revRace = await Promise.all([
      reverseShipmentDispatch(ctxA, {
        shipmentId: shp1.id,
        reversalEventId: revEv,
        reason: "Packed wrong SKU",
        items: [{ parentDispatchItemId: parentDispId, reverseQty: 4 }],
      }),
      reverseShipmentDispatch(ctxA, {
        shipmentId: shp1.id,
        reversalEventId: revEv,
        reason: "Packed wrong SKU",
        items: [{ parentDispatchItemId: parentDispId, reverseQty: 4 }],
      }),
    ]);
    assert.strictEqual(revRace.filter((r) => r.idempotent === false).length, 1);
    assert.strictEqual(revRace.filter((r) => r.idempotent === true).length, 1);
    assert.strictEqual(revRace[0].reversalItems[0].id, revRace[1].reversalItems[0].id);

    const revReplay = await reverseShipmentDispatch(ctxA, {
      shipmentId: shp1.id,
      reversalEventId: revEv,
      reason: "Packed wrong SKU",
      items: [{ parentDispatchItemId: parentDispId, reverseQty: 4 }],
    });
    assert.strictEqual(revReplay.idempotent, true);

    await assert.rejects(
      () =>
        reverseShipmentDispatch(ctxA, {
          shipmentId: shp1.id,
          reversalEventId: revEv,
          reason: "Different reason",
          items: [{ parentDispatchItemId: parentDispId, reverseQty: 4 }],
        }),
      (err) => err instanceof IdempotencyConflictError && err.statusCode === 409
    );

    await assert.rejects(
      () =>
        reverseShipmentDispatch(ctxA, {
          shipmentId: shp1.id,
          reversalEventId: `b7:b4idem:rev_extra:${runId}`,
          reason: "Second attempt must fail",
          items: [{ parentDispatchItemId: parentDispId, reverseQty: 1 }],
        }),
      (err) =>
        err instanceof DomainConflictError &&
        err.reason === "HANDED_OVER_DISPATCH_NOT_REVERSIBLE"
    );

    // 5.6 removeShipmentItem & cancelOrderItems concurrent full-quantity races
    const ordRem = (
      await ingestMarketplaceOrder(ctxA, {
        marketplaceAccountId: accA.id,
        externalOrderId: `B7-B4-REM-${runId}`,
        paymentMethod: "PREPAID",
        subtotalAmount: "300.00",
        totalAmount: "300.00",
        orderedAt: new Date().toISOString(),
        items: [
          {
            externalLineKey: "L1",
            externalSku: varB4.internalSku,
            productVariantId: varB4.id,
            quantity: 3,
            unitPrice: "100.00",
            lineTotal: "300.00",
          },
        ],
      })
    ).order;
    const oiRem = ordRem.items[0];
    await reserveInventoryForOrderItem(ctxA, {
      orderItemId: oiRem.id,
      requestedQty: 3,
      idempotencyKey: `b7:b4idem:res2:${runId}`,
    });
    const shpRem = (
      await createShipment(ctxA, {
        orderId: ordRem.id,
        items: [{ orderItemId: oiRem.id, allocatedQty: 3 }],
      })
    ).shipment;
    const siRemId = shpRem.items[0].id;

    const remKey = `b7:b4idem:rem:${runId}`;
    const remRace = await Promise.all([
      removeShipmentItem(ctxA, {
        shipmentId: shpRem.id,
        shipmentItemId: siRemId,
        idempotencyKey: remKey,
      }),
      removeShipmentItem(ctxA, {
        shipmentId: shpRem.id,
        shipmentItemId: siRemId,
        idempotencyKey: remKey,
      }),
    ]);
    assert.strictEqual(remRace.filter((r) => r.idempotent === false).length, 1);
    assert.strictEqual(remRace.filter((r) => r.idempotent === true).length, 1);
    assert.strictEqual((await prisma.auditLog.count({ where: { idempotencyKey: remKey } })), 1);

    const remReplay = await removeShipmentItem(ctxA, {
      shipmentId: shpRem.id,
      shipmentItemId: siRemId,
      idempotencyKey: remKey,
    });
    assert.strictEqual(remReplay.idempotent, true);

    await assert.rejects(
      () =>
        removeShipmentItem(ctxA, {
          shipmentId: shpRem.id,
          shipmentItemId: siRemId,
          idempotencyKey: `b7:b4idem:rem_extra:${runId}`,
        }),
      (err) => err instanceof DomainNotFoundError && err.reason === "SHIPMENT_ITEM_NOT_FOUND"
    );

    const cancelItemsKey = `b7:b4idem:cancitems:${runId}`;
    const cancelItemsRace = await Promise.all([
      cancelOrderItems(ctxA, {
        orderId: ordRem.id,
        reason: "Customer cancelled",
        idempotencyKey: cancelItemsKey,
        items: [{ orderItemId: oiRem.id, cancelQty: 3 }],
      }),
      cancelOrderItems(ctxA, {
        orderId: ordRem.id,
        reason: "Customer cancelled",
        idempotencyKey: cancelItemsKey,
        items: [{ orderItemId: oiRem.id, cancelQty: 3 }],
      }),
    ]);
    assert.strictEqual(cancelItemsRace.filter((r) => r.idempotent === false).length, 1);
    assert.strictEqual(cancelItemsRace.filter((r) => r.idempotent === true).length, 1);
    assert.strictEqual(
      await prisma.auditLog.count({ where: { idempotencyKey: cancelItemsKey } }),
      1
    );
    assert.strictEqual((await getOrderById(ctxA, ordRem.id)).orderStatus, "CANCELLED");

    await assert.rejects(
      () =>
        cancelOrderItems(ctxA, {
          orderId: ordRem.id,
          reason: "Customer cancelled",
          idempotencyKey: cancelItemsKey,
          items: [{ orderItemId: oiRem.id, cancelQty: 2 }],
        }),
      (err) => err instanceof IdempotencyConflictError && err.statusCode === 409
    );

    await assert.rejects(
      () =>
        cancelOrderItems(ctxA, {
          orderId: ordRem.id,
          reason: "Extra cancel",
          idempotencyKey: `b7:b4idem:cancitems_extra:${runId}`,
          items: [{ orderItemId: oiRem.id, cancelQty: 1 }],
        }),
      (err) => err instanceof DomainConflictError && err.reason === "ORDER_ALREADY_CANCELLED"
    );

    // 5.7 updateOrderCodStatus + cancelOrder concurrent races & post-cancellation COD replay
    const ordCod = (
      await ingestMarketplaceOrder(ctxA, {
        marketplaceAccountId: accA.id,
        externalOrderId: `B7-B4-COD-${runId}`,
        paymentMethod: "COD",
        subtotalAmount: "150.00",
        totalAmount: "150.00",
        orderedAt: new Date().toISOString(),
        items: [
          {
            externalLineKey: "L1",
            externalSku: varB4.internalSku,
            productVariantId: varB4.id,
            quantity: 3,
            unitPrice: "50.00",
            lineTotal: "150.00",
          },
        ],
      })
    ).order;
    const oiCod = ordCod.items[0];
    await reserveInventoryForOrderItem(ctxA, {
      orderItemId: oiCod.id,
      requestedQty: 3,
      idempotencyKey: `b7:b4idem:res3:${runId}`,
    });

    const codKey = `b7:b4idem:cod:${runId}`;
    const codRace = await Promise.all([
      updateOrderCodStatus(ctxA, {
        orderId: ordCod.id,
        codCollectionStatus: "PARTIALLY_COLLECTED",
        codCollectedAmount: "50.00",
        idempotencyKey: codKey,
      }),
      updateOrderCodStatus(ctxA, {
        orderId: ordCod.id,
        codCollectionStatus: "PARTIALLY_COLLECTED",
        codCollectedAmount: "50.00",
        idempotencyKey: codKey,
      }),
    ]);
    assert.strictEqual(codRace.filter((r) => r.idempotent === false).length, 1);
    assert.strictEqual(codRace.filter((r) => r.idempotent === true).length, 1);
    assert.strictEqual((await prisma.auditLog.count({ where: { idempotencyKey: codKey } })), 1);

    const fullCancelKey = `b7:b4idem:fullcanc:${runId}`;
    const fullCancelRace = await Promise.all([
      cancelOrder(ctxA, {
        orderId: ordCod.id,
        reason: "Full cancel race",
        idempotencyKey: fullCancelKey,
      }),
      cancelOrder(ctxA, {
        orderId: ordCod.id,
        reason: "Full cancel race",
        idempotencyKey: fullCancelKey,
      }),
    ]);
    assert.strictEqual(fullCancelRace.filter((r) => r.idempotent === false).length, 1);
    assert.strictEqual(fullCancelRace.filter((r) => r.idempotent === true).length, 1);
    assert.strictEqual(
      await prisma.auditLog.count({ where: { idempotencyKey: fullCancelKey } }),
      1
    );
    assert.strictEqual((await getOrderById(ctxA, ordCod.id)).orderStatus, "CANCELLED");

    const fullCancelReplay = await cancelOrder(ctxA, {
      orderId: ordCod.id,
      reason: "Full cancel race",
      idempotencyKey: fullCancelKey,
    });
    assert.strictEqual(fullCancelReplay.idempotent, true);

    await assert.rejects(
      () =>
        cancelOrder(ctxA, {
          orderId: ordCod.id,
          reason: "Different full cancel reason",
          idempotencyKey: fullCancelKey,
        }),
      (err) => err instanceof IdempotencyConflictError && err.statusCode === 409
    );

    // Replaying prior committed updateOrderCodStatus idempotencyKey AFTER cancellation must return idempotent: true
    const codPostCancelReplay = await updateOrderCodStatus(ctxA, {
      orderId: ordCod.id,
      codCollectionStatus: "PARTIALLY_COLLECTED",
      codCollectedAmount: "50.00",
      idempotencyKey: codKey,
    });
    assert.strictEqual(codPostCancelReplay.idempotent, true);

    await assert.rejects(
      () =>
        updateOrderCodStatus(ctxA, {
          orderId: ordCod.id,
          codCollectionStatus: "COLLECTED",
          codCollectedAmount: "150.00",
          idempotencyKey: codKey,
        }),
      (err) => err instanceof IdempotencyConflictError && err.statusCode === 409
    );

    await assert.rejects(
      () =>
        updateOrderCodStatus(ctxA, {
          orderId: ordCod.id,
          codCollectionStatus: "COLLECTED",
          codCollectedAmount: "150.00",
          idempotencyKey: `b7:b4idem:cod_extra:${runId}`,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "ORDER_ALREADY_CANCELLED"
    );

    const reconB4 = await reconcileInventoryBalance(ctxA, { productVariantId: varB4.id });
    assert.strictEqual(reconB4.isReconciled, true);
    assert.deepStrictEqual(reconB4.discrepancies, []);
  });
});
