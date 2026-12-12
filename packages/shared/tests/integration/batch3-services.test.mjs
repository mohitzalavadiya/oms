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
import { ensureAndLockInventoryBalancesInTx } from "../../../database/dist/services/inventory-ledger.service.js";
import {
  lockOrderItemsInAscendingOrderInTx,
  lockOrderItemShortagesInTx,
  releaseOrderItemReservationsInTx,
  consumeOrderItemReservationsInTx,
  cancelInventoryShortageInTx,
} from "../../../database/dist/services/inventory-reservation.service.js";
import { assertLiveSafetyPreflight, printLiveTestNotice } from "./safety-guard.mjs";

const {
  prisma,
  DomainConflictError,
  DomainNotFoundError,
  DomainValidationError,
  IdempotencyConflictError,
  InsufficientInventoryError,
  InvalidInventoryInvariantError,
  ensureWorkspaceWarehouse,
  getWorkspaceWarehouse,
  createProduct,
  updateProduct,
  getProductById,
  createProductVariant,
  updateProductVariant,
  updateVariantCost,
  getActiveVariantCost,
  listVariantCostHistory,
  upsertMarketplaceListing,
  mapMarketplaceListing,
  ensureInventoryBalance,
  importOpeningStock,
  recordStockReceipt,
  recordManualStockAdjustment,
  recordDamageCorrection,
  recordDamageWriteoff,
  adjustSafetyStock,
  getInventoryBalance,
  listInventoryMovements,
  reconcileInventoryBalance,
  reserveInventoryForOrderItem,
  reserveInventoryForOrderItemsBatch,
  releaseOrderItemReservations,
  consumeOrderItemReservations,
  resolveShortagesFifo,
  cancelInventoryShortage,
  listOrderItemReservations,
  listVariantShortages,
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

const runId = `b3_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;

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

function extractDbErrorInfo(err) {
  const code =
    err?.meta?.code ??
    err?.meta?.driverAdapterError?.cause?.code ??
    err?.driverAdapterError?.cause?.code ??
    err?.cause?.code ??
    err?.code ??
    null;
  const prismaCode = typeof err?.code === "string" ? err.code : null;
  const constraint =
    err?.meta?.driverAdapterError?.cause?.constraint?.name ??
    err?.cause?.constraint ??
    (Array.isArray(err?.meta?.target) ? err.meta.target.join(",") : err?.meta?.target) ??
    null;
  const message = String(err?.message || "");
  return { code, prismaCode, constraint, message };
}

function assertPgCheckViolation(err, expectedConstraintName) {
  const info = extractDbErrorInfo(err);
  const hasSqlState23514 =
    info.code === "23514" ||
    info.message.includes("23514") ||
    /violates check constraint/i.test(info.message);
  assert.ok(
    hasSqlState23514,
    `Expected PostgreSQL 23514 CHECK constraint violation for ${expectedConstraintName}, received code=${info.code} prismaCode=${info.prismaCode} message=${info.message}`
  );
  if (expectedConstraintName) {
    assert.ok(
      String(info.constraint || "").includes(expectedConstraintName) ||
        info.message.includes(expectedConstraintName),
      `Expected constraint ${expectedConstraintName}, received constraint=${info.constraint} message=${info.message}`
    );
  }
  return info;
}

async function assertF8SchemaPrerequisites() {
  const migrationRows = await prisma.$queryRaw`
    SELECT "migration_name", "finished_at", "rolled_back_at"
    FROM "_prisma_migrations"
    WHERE "migration_name" = '20261202104500_phase3_2_f8_shipment_readiness'
  `;
  if (
    !Array.isArray(migrationRows) ||
    migrationRows.length === 0 ||
    migrationRows[0].rolled_back_at !== null ||
    migrationRows[0].finished_at === null
  ) {
    assert.fail(
      "[STAGE 1B PREREQUISITE MISSING] Migration '20261202104500_phase3_2_f8_shipment_readiness' is not applied cleanly in _prisma_migrations. Apply migration before running live F.8/Shipment tests (distinct from a test assertion failure)."
    );
  }

  const columns = await prisma.$queryRaw`
    SELECT "column_name", "is_nullable", "data_type"
    FROM "information_schema"."columns"
    WHERE "table_schema" = 'public'
      AND "table_name" = 'Shipment'
      AND "column_name" IN ('readinessVersion', 'readyVersion', 'readyAt')
  `;
  const foundCols = new Set(columns.map((c) => c.column_name));
  const missingCols = ["readinessVersion", "readyVersion", "readyAt"].filter((c) => !foundCols.has(c));
  if (missingCols.length > 0) {
    assert.fail(
      `[STAGE 1B PREREQUISITE MISSING] public."Shipment" is missing F.8 column(s): ${missingCols.join(", ")}. Ensure migration 20261202104500 is applied.`
    );
  }

  const constraints = await prisma.$queryRaw`
    SELECT c."conname"
    FROM "pg_constraint" c
    JOIN "pg_class" t ON t."oid" = c."conrelid"
    WHERE t."relname" = 'Shipment'
      AND t."relnamespace" = 'public'::regnamespace
      AND c."contype" = 'c'
      AND c."conname" IN (
        'Shipment_readinessVersion_nonneg_chk',
        'Shipment_ready_pair_chk',
        'Shipment_ready_version_eq_chk'
      )
  `;
  const foundConstraints = new Set(constraints.map((c) => c.conname));
  const missingConstraints = [
    "Shipment_readinessVersion_nonneg_chk",
    "Shipment_ready_pair_chk",
    "Shipment_ready_version_eq_chk",
  ].filter((c) => !foundConstraints.has(c));
  if (missingConstraints.length > 0) {
    assert.fail(
      `[STAGE 1B PREREQUISITE MISSING] public."Shipment" is missing F.8 CHECK constraint(s): ${missingConstraints.join(", ")}.`
    );
  }

  return { columns, constraints };
}

function signInactivityCookie(authUserId, timestampMs = Date.now()) {
  const ts = String(timestampMs);
  const sig = crypto
    .createHmac("sha256", sessionInactivitySecret.trim())
    .update(`${ts}:${authUserId}`)
    .digest("hex");
  return `${ts}.${authUserId}.${sig}`;
}

async function mintLiveTenantSession(supabaseAdmin, label) {
  const password = `OmsB3!${crypto.randomBytes(8).toString("hex")}`;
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
      fullName: `Batch3 ${label} ${runId}`,
      email,
      role: "BUSINESS_OWNER",
      status: "ACTIVE",
    },
  });
  manifest.users.push(user.id);

  const workspace = await prisma.workspace.create({
    data: { name: `WS ${label} ${runId}`, ownerId: user.id },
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
      // Ignore already-removed auth user
    }
  }
}

test("Batch 3 Live PostgreSQL Catalog, Inventory Ledger, and Reservation Workflows", async (t) => {
  const supabaseAdmin = createClient(supabaseUrl, supabaseServiceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  /**
   * Manifest-scoped leaf-first cleanup under normal test runner teardown.
   * NOTE (Crash / Abnormal Termination Limitation): This cleanup is NOT crash-proof.
   * Abrupt process termination (e.g., SIGKILL, OOM, or network drop mid-cleanup) can
   * leave run-scoped `b3_*` test rows or ephemeral Supabase Auth users in the dev
   * project requiring manual cleanup scoped by `runId`. Existing non-manifest dev
   * Users, Workspaces, AuditLogs, and AuthRateLimits are never touched.
   */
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
        "Zero residual Batch 3 / Stage 1B test records may remain after cleanup"
      );
    } finally {
      await prisma.$disconnect();
    }
  });

  const tenantA = await mintLiveTenantSession(supabaseAdmin, "ownerA");
  const tenantB = await mintLiveTenantSession(supabaseAdmin, "ownerB");
  const ctxA = tenantA.tenantContext;
  const ctxB = tenantB.tenantContext;

  // Seed one MarketplaceAccount per tenant for listing/order fixture verification
  const accA = await prisma.marketplaceAccount.create({
    data: {
      workspaceId: tenantA.workspace.id,
      channel: "FLIPKART",
      displayName: `Flipkart A ${runId}`,
      externalSellerId: `fk_a_${runId}`,
    },
  });
  manifest.accounts.push(accA.id);

  const accB = await prisma.marketplaceAccount.create({
    data: {
      workspaceId: tenantB.workspace.id,
      channel: "FLIPKART",
      displayName: `Flipkart B ${runId}`,
      externalSellerId: `fk_b_${runId}`,
    },
  });
  manifest.accounts.push(accB.id);

  let whAId;
  let whBId;
  let varA1Id;
  let varA2Id;
  let varInactiveAId;
  let varB1Id;

  await t.test("1. Catalog, variants, atomic cost history closing, listing mapping, and tenant isolation", async () => {
    const whResA = await ensureWorkspaceWarehouse(ctxA, { name: "Surat Main Hub" });
    assert.strictEqual(whResA.created, true);
    whAId = whResA.warehouse.id;
    manifest.warehouses.push(whAId);

    const whResA2 = await ensureWorkspaceWarehouse(ctxA);
    assert.strictEqual(whResA2.created, false);
    assert.strictEqual(whResA2.warehouse.id, whAId);

    const whResB = await ensureWorkspaceWarehouse(ctxB, { name: "Ahmedabad Hub" });
    whBId = whResB.warehouse.id;
    manifest.warehouses.push(whBId);

    const fetchedWh = await getWorkspaceWarehouse(ctxA);
    assert.strictEqual(fetchedWh.id, whAId);

    const prodA = await createProduct(ctxA, {
      title: `Cotton Kurti ${runId}`,
      hsnCode: "6204",
      gstRate: "5.00",
      status: "DRAFT",
    });
    manifest.products.push(prodA.id);

    const updatedProdA = await updateProduct(ctxA, {
      productId: prodA.id,
      status: "ACTIVE",
      gstRate: "12.00",
    });
    assert.strictEqual(updatedProdA.status, "ACTIVE");
    assert.strictEqual(new Prisma.Decimal(updatedProdA.gstRate).toFixed(2), "12.00");

    const fetchedProdA = await getProductById(ctxA, prodA.id);
    assert.strictEqual(fetchedProdA.id, prodA.id);

    const varA1 = await createProductVariant(ctxA, {
      productId: prodA.id,
      internalSku: `KURTI-M-${runId}`,
      mrp: "799.50",
    });
    varA1Id = varA1.id;
    manifest.variants.push(varA1Id);

    const varA2 = await createProductVariant(ctxA, {
      productId: prodA.id,
      internalSku: `KURTI-L-${runId}`,
      mrp: "799.50",
    });
    varA2Id = varA2.id;
    manifest.variants.push(varA2Id);

    const varInact = await createProductVariant(ctxA, {
      productId: prodA.id,
      internalSku: `KURTI-OLD-${runId}`,
      isActive: false,
    });
    varInactiveAId = varInact.id;
    manifest.variants.push(varInactiveAId);

    // Duplicate SKU within workspace rejected cleanly
    await assert.rejects(
      () =>
        createProductVariant(ctxA, {
          productId: prodA.id,
          internalSku: `KURTI-M-${runId}`,
        }),
      (err) => err instanceof DomainConflictError
    );

    const prodB = await createProduct(ctxB, { title: `Saree B ${runId}`, status: "ACTIVE" });
    manifest.products.push(prodB.id);
    const varB1 = await createProductVariant(ctxB, {
      productId: prodB.id,
      internalSku: `SAREE-B-${runId}`,
    });
    varB1Id = varB1.id;
    manifest.variants.push(varB1Id);

    // Cross-workspace product/variant creation and reads rejected with 404
    await assert.rejects(
      () =>
        createProductVariant(ctxA, {
          productId: prodB.id,
          internalSku: `CROSS-${runId}`,
        }),
      (err) => err instanceof DomainNotFoundError
    );
    await assert.rejects(
      () => getProductById(ctxA, prodB.id),
      (err) => err instanceof DomainNotFoundError
    );
    await assert.rejects(
      () => updateProductVariant(ctxA, { variantId: varB1Id, title: "Hacked" }),
      (err) => err instanceof DomainNotFoundError
    );

    // Atomic cost history closing & actor attribution
    const t1 = new Date("2026-11-01T00:00:00Z");
    const t2 = new Date("2026-11-15T00:00:00Z");
    const c1 = await updateVariantCost(ctxA, {
      variantId: varA1Id,
      costPrice: "320.40",
      effectiveFrom: t1,
      reason: "Initial landed cost",
    });
    assert.strictEqual(c1.closedCostHistoryId, null);
    assert.strictEqual(c1.activeCost.actorId, tenantA.user.id);

    // EffectiveFrom earlier than active cost rejected
    await assert.rejects(
      () =>
        updateVariantCost(ctxA, {
          variantId: varA1Id,
          costPrice: "310.00",
          effectiveFrom: new Date("2026-10-15T00:00:00Z"),
        }),
      (err) => err instanceof DomainValidationError
    );

    const c2 = await updateVariantCost(ctxA, {
      variantId: varA1Id,
      costPrice: "345.00",
      effectiveFrom: t2,
      reason: "Supplier revision",
    });
    assert.strictEqual(c2.closedCostHistoryId, c1.activeCost.id);

    const activeCost = await getActiveVariantCost(ctxA, varA1Id);
    assert.strictEqual(activeCost.id, c2.activeCost.id);
    const history = await listVariantCostHistory(ctxA, varA1Id);
    assert.strictEqual(history.length, 2);
    assert.strictEqual(history[1].effectiveTo.toISOString(), t2.toISOString());

    // Marketplace listing quarantine, active-variant check, and cross-workspace block
    const unmappedListing = await upsertMarketplaceListing(ctxA, {
      marketplaceAccountId: accA.id,
      externalSku: `FK-SKU-${runId}`,
      productVariantId: null,
    });
    manifest.listings.push(unmappedListing.id);
    assert.strictEqual(unmappedListing.productVariantId, null);

    await assert.rejects(
      () =>
        mapMarketplaceListing(ctxA, {
          listingId: unmappedListing.id,
          productVariantId: varInactiveAId,
        }),
      (err) => err instanceof DomainConflictError
    );

    const mappedListing = await mapMarketplaceListing(ctxA, {
      listingId: unmappedListing.id,
      productVariantId: varA1Id,
    });
    assert.strictEqual(mappedListing.productVariantId, varA1Id);

    await assert.rejects(
      () =>
        upsertMarketplaceListing(ctxA, {
          marketplaceAccountId: accB.id,
          externalSku: `CROSS-LST-${runId}`,
          productVariantId: varA1Id,
        }),
      (err) => err instanceof DomainNotFoundError
    );
  });

  await t.test("2. Inventory ledger zero-init, worked examples, damaged sub-bucket, idempotency & non-destructive reconciliation", async () => {
    const emptyBal = await ensureInventoryBalance(ctxA, { productVariantId: varA1Id });
    manifest.balances.push(emptyBal.id);
    assert.strictEqual(emptyBal.onHandQty, 0);
    assert.strictEqual(emptyBal.damagedQty, 0);
    assert.strictEqual(emptyBal.reservedQty, 0);
    assert.strictEqual(emptyBal.safetyStockQty, 0);

    // Opening stock +10 ON_HAND, +2 SAFETY_STOCK (§5.1 Example 1)
    const openKey = `mov:open:${runId}:${varA1Id}:b1`;
    const open1 = await importOpeningStock(ctxA, {
      productVariantId: varA1Id,
      onHandQty: 10,
      safetyStockQty: 2,
      idempotencyKey: openKey,
    });
    assert.strictEqual(open1.idempotent, false);
    assert.strictEqual(open1.balance.onHandQty, 10);
    assert.strictEqual(open1.balance.safetyStockQty, 2);
    assert.strictEqual(open1.balance.sellableQty, 10);
    assert.strictEqual(open1.balance.internalReservableQty, 10);
    assert.strictEqual(open1.balance.marketplaceAvailableQty, 8);

    // Identical replay recovers idempotently without adding stock
    const openReplay = await importOpeningStock(ctxA, {
      productVariantId: varA1Id,
      onHandQty: 10,
      safetyStockQty: 2,
      idempotencyKey: openKey,
    });
    assert.strictEqual(openReplay.idempotent, true);
    assert.strictEqual(openReplay.balance.onHandQty, 10);

    // Same key with different safetyStockQty -> 409 IdempotencyConflictError
    await assert.rejects(
      () =>
        importOpeningStock(ctxA, {
          productVariantId: varA1Id,
          onHandQty: 10,
          safetyStockQty: 5,
          idempotencyKey: openKey,
        }),
      (err) => err instanceof IdempotencyConflictError && err.statusCode === 409
    );

    // Stock receipt +5 (§5.1 Example 2)
    const recRes = await recordStockReceipt(ctxA, {
      productVariantId: varA1Id,
      qty: 5,
      idempotencyKey: `mov:rec:${runId}:1`,
    });
    assert.strictEqual(recRes.balance.onHandQty, 15);
    assert.strictEqual(recRes.balance.marketplaceAvailableQty, 13);

    // Damage correction +2 (shelf damaged, onHand unchanged -> sellable=13, damaged=2)
    const dmgCorr = await recordDamageCorrection(ctxA, {
      productVariantId: varA1Id,
      qtyDelta: 2,
      idempotencyKey: `mov:dmg:${runId}:1`,
    });
    assert.strictEqual(dmgCorr.balance.onHandQty, 15);
    assert.strictEqual(dmgCorr.balance.damagedQty, 2);
    assert.strictEqual(dmgCorr.balance.sellableQty, 13);

    // Exceeding onHandQty rejected cleanly
    await assert.rejects(
      () =>
        recordDamageCorrection(ctxA, {
          productVariantId: varA1Id,
          qtyDelta: 20,
          idempotencyKey: `mov:dmg:${runId}:too_high`,
        }),
      (err) => err instanceof InvalidInventoryInvariantError
    );

    // Writeoff 2 damaged units (-2 DAMAGED, -2 ON_HAND -> onHand=13, damaged=0)
    const writeoff = await recordDamageWriteoff(ctxA, {
      productVariantId: varA1Id,
      qty: 2,
      idempotencyKey: `mov:wo:${runId}:1`,
    });
    assert.strictEqual(writeoff.balance.onHandQty, 13);
    assert.strictEqual(writeoff.balance.damagedQty, 0);

    // Zero-headroom replay on dual-movement writeoff must succeed idempotently
    const writeoffReplay = await recordDamageWriteoff(ctxA, {
      productVariantId: varA1Id,
      qty: 2,
      idempotencyKey: `mov:wo:${runId}:1`,
    });
    assert.strictEqual(writeoffReplay.idempotent, true);
    assert.strictEqual(writeoffReplay.damagedMovement.id, writeoff.damagedMovement.id);
    assert.strictEqual(writeoffReplay.onHandMovement.id, writeoff.onHandMovement.id);

    // Adjust safety stock +3 (-> total 5), physical onHandQty and internalReservableQty unchanged
    const safetyAdj = await adjustSafetyStock(ctxA, {
      productVariantId: varA1Id,
      qtyDelta: 3,
      idempotencyKey: `mov:safe:${runId}:1`,
    });
    assert.strictEqual(safetyAdj.balance.safetyStockQty, 5);
    assert.strictEqual(safetyAdj.balance.onHandQty, 13);
    assert.strictEqual(safetyAdj.balance.internalReservableQty, 13);
    assert.strictEqual(safetyAdj.balance.marketplaceAvailableQty, 8);

    // Manual negative adjustment exceeding balance rejected with 0 partial writes
    await assert.rejects(
      () =>
        recordManualStockAdjustment(ctxA, {
          productVariantId: varA1Id,
          qtyDelta: -100,
          idempotencyKey: `mov:man:${runId}:bad`,
        }),
      (err) => err instanceof InvalidInventoryInvariantError
    );

    // Cross-workspace ledger isolation check
    await assert.rejects(
      () =>
        recordStockReceipt(ctxB, {
          productVariantId: varA1Id,
          qty: 5,
          idempotencyKey: `mov:cross:${runId}`,
        }),
      (err) => err instanceof DomainNotFoundError
    );
    await assert.rejects(
      () =>
        getInventoryBalance(ctxA, {
          warehouseId: whBId,
          productVariantId: varA1Id,
        }),
      (err) => err instanceof DomainNotFoundError
    );

    const movements = await listInventoryMovements(ctxA, { productVariantId: varA1Id });
    assert.ok(movements.length >= 6);

    const recon = await reconcileInventoryBalance(ctxA, { productVariantId: varA1Id });
    assert.strictEqual(recon.isReconciled, true);
    assert.deepStrictEqual(recon.discrepancies, []);
    assert.strictEqual(recon.ledgerSums.onHandQty, 13);
    assert.strictEqual(recon.ledgerSums.damagedQty, 0);
    assert.strictEqual(recon.ledgerSums.reservedQty, 0);
    assert.strictEqual(recon.ledgerSums.safetyStockQty, 5);
  });

  await t.test("3. Reservations, safety-stock exclusion, FIFO release/consumption, shortage FIFO resolution, concurrency & deadlock freedom", async () => {
    // Current varA1 balance: onHand=13, damaged=0, reserved=0, safetyStock=5 (marketplaceAvailable=8, internalReservable=13).
    // Seed Order & OrderItems for tenant A
    const orderA = await prisma.order.create({
      data: {
        workspaceId: tenantA.workspace.id,
        marketplaceAccountId: accA.id,
        channel: "FLIPKART",
        externalOrderId: `ORD-B3-A-${runId}`,
        paymentMethod: "PREPAID",
        subtotalAmount: new Prisma.Decimal("1000.00"),
        totalAmount: new Prisma.Decimal("1000.00"),
        orderedAt: new Date("2026-12-01T09:00:00Z"),
      },
    });
    manifest.orders.push(orderA.id);

    const oiSafety = await prisma.orderItem.create({
      data: {
        workspaceId: tenantA.workspace.id,
        orderId: orderA.id,
        productVariantId: varA1Id,
        externalLineKey: "L-SAFETY",
        externalSku: "EXT-SAFETY",
        quantity: 12,
        unitPrice: new Prisma.Decimal("100.00"),
        lineTotal: new Prisma.Decimal("1200.00"),
      },
    });
    const oiShort1 = await prisma.orderItem.create({
      data: {
        workspaceId: tenantA.workspace.id,
        orderId: orderA.id,
        productVariantId: varA1Id,
        externalLineKey: "L-SHORT-1",
        externalSku: "EXT-SHORT-1",
        quantity: 6,
        unitPrice: new Prisma.Decimal("100.00"),
        lineTotal: new Prisma.Decimal("600.00"),
      },
    });
    const oiShort2 = await prisma.orderItem.create({
      data: {
        workspaceId: tenantA.workspace.id,
        orderId: orderA.id,
        productVariantId: varA1Id,
        externalLineKey: "L-SHORT-2",
        externalSku: "EXT-SHORT-2",
        quantity: 4,
        unitPrice: new Prisma.Decimal("100.00"),
        lineTotal: new Prisma.Decimal("400.00"),
      },
    });
    const oiCancel = await prisma.orderItem.create({
      data: {
        workspaceId: tenantA.workspace.id,
        orderId: orderA.id,
        productVariantId: varA1Id,
        externalLineKey: "L-CANCEL",
        externalSku: "EXT-CANCEL",
        quantity: 2,
        unitPrice: new Prisma.Decimal("100.00"),
        lineTotal: new Prisma.Decimal("200.00"),
      },
    });
    manifest.orderItems.push(oiSafety.id, oiShort1.id, oiShort2.id, oiCancel.id);

    // Request 11 units while marketplaceAvailable=8 and internalReservable=13 -> MUST reserve all 11 (safetyStock not subtracted!)
    const safetyProofRes = await reserveInventoryForOrderItem(ctxA, {
      orderItemId: oiSafety.id,
      requestedQty: 11,
      idempotencyKey: `res:safety:${oiSafety.id}`,
    });
    assert.strictEqual(safetyProofRes.reservedQty, 11);
    assert.strictEqual(safetyProofRes.shortageQty, 0);
    assert.strictEqual(safetyProofRes.balance.reservedQty, 11);
    assert.strictEqual(safetyProofRes.balance.internalReservableQty, 2);
    assert.strictEqual(safetyProofRes.balance.marketplaceAvailableQty, 0);

    // Retry identical reservation -> idempotent; reuse same key for oiShort1 -> 409 conflict
    const safetyReplay = await reserveInventoryForOrderItem(ctxA, {
      orderItemId: oiSafety.id,
      requestedQty: 11,
      idempotencyKey: `res:safety:${oiSafety.id}`,
    });
    assert.strictEqual(safetyReplay.idempotent, true);

    await assert.rejects(
      () =>
        reserveInventoryForOrderItem(ctxA, {
          orderItemId: oiShort1.id,
          requestedQty: 2,
          idempotencyKey: `res:safety:${oiSafety.id}`,
        }),
      (err) => err instanceof IdempotencyConflictError && err.statusCode === 409
    );

    // Partial reserve on oiShort1 (internalReservable=2, requests 5 -> reserves 2 + shortage 3)
    const partRes = await reserveInventoryForOrderItem(ctxA, {
      orderItemId: oiShort1.id,
      requestedQty: 5,
    });
    assert.strictEqual(partRes.reservedQty, 2);
    assert.strictEqual(partRes.shortageQty, 3);
    assert.strictEqual(partRes.balance.internalReservableQty, 0);

    // Full shortage on oiShort2 (requests 3 -> reserves 0 + shortage 3) and oiCancel (requests 2 -> shortage 2)
    const zeroRes = await reserveInventoryForOrderItem(ctxA, {
      orderItemId: oiShort2.id,
      requestedQty: 3,
    });
    assert.strictEqual(zeroRes.reservedQty, 0);
    assert.strictEqual(zeroRes.shortageQty, 3);

    const cancelRes = await reserveInventoryForOrderItem(ctxA, {
      orderItemId: oiCancel.id,
      requestedQty: 2,
    });
    assert.strictEqual(cancelRes.shortageQty, 2);

    // Cancel oiCancel shortage cleanly; rejecting second cancel
    const cancelledShortage = await cancelInventoryShortage(ctxA, {
      orderItemId: oiCancel.id,
      reason: "Customer cancelled",
    });
    assert.strictEqual(cancelledShortage.status, "CANCELLED");
    await assert.rejects(
      () => cancelInventoryShortage(ctxA, { shortageId: cancelledShortage.id }),
      (err) => err instanceof DomainConflictError
    );

    // Restock 4 units and resolve shortages FIFO -> oiShort1 resolves 3 (RESOLVED), oiShort2 resolves 1 (PARTIALLY_RESOLVED)
    await recordStockReceipt(ctxA, {
      productVariantId: varA1Id,
      qty: 4,
      idempotencyKey: `mov:rec:${runId}:shortage_fill`,
    });
    const fifoShortageRes = await resolveShortagesFifo(ctxA, {
      productVariantId: varA1Id,
    });
    assert.strictEqual(fifoShortageRes.allocatedTotalQty, 4);
    assert.strictEqual(fifoShortageRes.resolutions.length, 2);
    assert.strictEqual(fifoShortageRes.resolutions[0].shortage.orderItemId, oiShort1.id);
    assert.strictEqual(fifoShortageRes.resolutions[0].shortage.status, "RESOLVED");
    assert.strictEqual(fifoShortageRes.resolutions[0].allocatedQty, 3);
    assert.strictEqual(fifoShortageRes.resolutions[0].reservation.idempotencyKey, `res:shortage:${partRes.shortage.id}:1`);
    assert.strictEqual(fifoShortageRes.resolutions[1].shortage.orderItemId, oiShort2.id);
    assert.strictEqual(fifoShortageRes.resolutions[1].shortage.status, "PARTIALLY_RESOLVED");
    assert.strictEqual(fifoShortageRes.resolutions[1].allocatedQty, 1);

    // Reject cancelling RESOLVED shortage
    await assert.rejects(
      () => cancelInventoryShortage(ctxA, { shortageId: partRes.shortage.id }),
      (err) => err instanceof DomainConflictError
    );

    // FIFO Release & Consume on oiShort1 (holds res1=2 earliest, res2=3 later)
    const relRes = await releaseOrderItemReservations(ctxA, {
      orderItemId: oiShort1.id,
      qty: 3,
      idempotencyKey: `mov:rel:${runId}:oiShort1:1`,
    });
    assert.strictEqual(relRes.allocations.length, 2);
    assert.strictEqual(relRes.allocations[0].allocatedQty, 2);
    assert.strictEqual(relRes.allocations[1].allocatedQty, 1);

    // Replay release idempotently, reject conflict key
    const relReplay = await releaseOrderItemReservations(ctxA, {
      orderItemId: oiShort1.id,
      qty: 3,
      idempotencyKey: `mov:rel:${runId}:oiShort1:1`,
    });
    assert.strictEqual(relReplay.idempotent, true);

    await assert.rejects(
      () =>
        releaseOrderItemReservations(ctxA, {
          orderItemId: oiShort1.id,
          qty: 1,
          idempotencyKey: `mov:rel:${runId}:oiShort1:1`,
        }),
      (err) => err instanceof IdempotencyConflictError && err.statusCode === 409
    );

    // Consume remaining 2 units FIFO from oiShort1 (from res2)
    const onHandBeforeConsume = relRes.balance.onHandQty;
    const reservedBeforeConsume = relRes.balance.reservedQty;
    const consRes = await consumeOrderItemReservations(ctxA, {
      orderItemId: oiShort1.id,
      qty: 2,
      idempotencyKey: `mov:cons:${runId}:oiShort1:1`,
    });
    assert.strictEqual(consRes.balance.reservedQty, reservedBeforeConsume - 2);
    assert.strictEqual(consRes.balance.onHandQty, onHandBeforeConsume - 2);

    // Zero-headroom replay on dual-movement consume must succeed idempotently; mismatch must 409
    const consReplay = await consumeOrderItemReservations(ctxA, {
      orderItemId: oiShort1.id,
      qty: 2,
      idempotencyKey: `mov:cons:${runId}:oiShort1:1`,
    });
    assert.strictEqual(consReplay.idempotent, true);
    assert.strictEqual(consReplay.reservedMovement.id, consRes.reservedMovement.id);
    assert.strictEqual(consReplay.onHandMovement.id, consRes.onHandMovement.id);

    await assert.rejects(
      () =>
        consumeOrderItemReservations(ctxA, {
          orderItemId: oiShort1.id,
          qty: 1,
          idempotencyKey: `mov:cons:${runId}:oiShort1:1`,
        }),
      (err) => err instanceof IdempotencyConflictError && err.statusCode === 409
    );

    // Cannot over-consume remaining 0 units
    await assert.rejects(
      () =>
        consumeOrderItemReservations(ctxA, {
          orderItemId: oiShort1.id,
          qty: 1,
          idempotencyKey: `mov:cons:${runId}:oiShort1:over`,
        }),
      (err) => err instanceof InsufficientInventoryError
    );

    const oiShort1Rows = await listOrderItemReservations(ctxA, oiShort1.id);
    assert.strictEqual(oiShort1Rows[0].releasedQty, 2);
    assert.strictEqual(oiShort1Rows[1].releasedQty, 1);
    assert.strictEqual(oiShort1Rows[1].consumedQty, 2);

    // -------------------------------------------------------------------------
    // Parallel oversell prevention test on fresh varA2 (stock = 5, 8 parallel tx each asking 2)
    // -------------------------------------------------------------------------
    await importOpeningStock(ctxA, {
      productVariantId: varA2Id,
      onHandQty: 5,
      safetyStockQty: 2,
      idempotencyKey: `mov:open:${runId}:${varA2Id}:conc`,
    });

    const raceOrderItems = [];
    for (let i = 0; i < 8; i += 1) {
      const oi = await prisma.orderItem.create({
        data: {
          workspaceId: tenantA.workspace.id,
          orderId: orderA.id,
          productVariantId: varA2Id,
          externalLineKey: `L-RACE-${i}`,
          externalSku: `EXT-RACE-${i}`,
          quantity: 2,
          unitPrice: new Prisma.Decimal("50.00"),
          lineTotal: new Prisma.Decimal("100.00"),
        },
      });
      raceOrderItems.push(oi);
      manifest.orderItems.push(oi.id);
    }

    const raceResults = await Promise.all(
      raceOrderItems.map((oi) =>
        reserveInventoryForOrderItem(ctxA, {
          orderItemId: oi.id,
          requestedQty: 2,
        })
      )
    );

    const totalReservedInRace = raceResults.reduce((sum, r) => sum + r.reservedQty, 0);
    const totalShortageInRace = raceResults.reduce((sum, r) => sum + r.shortageQty, 0);
    assert.strictEqual(totalReservedInRace, 5, "Parallel reservations must never oversell available 5 units");
    assert.strictEqual(totalShortageInRace, 11);

    const finalBalA2 = await getInventoryBalance(ctxA, { productVariantId: varA2Id });
    assert.strictEqual(finalBalA2.reservedQty, 5);

    // -------------------------------------------------------------------------
    // AB-BA Deadlock freedom test across reversed [varA1, varA2] vs [varA2, varA1] batches
    // -------------------------------------------------------------------------
    const batchPairs = [];
    for (let i = 0; i < 4; i += 1) {
      const oiP1 = await prisma.orderItem.create({
        data: {
          workspaceId: tenantA.workspace.id,
          orderId: orderA.id,
          productVariantId: i % 2 === 0 ? varA1Id : varA2Id,
          externalLineKey: `L-DL-1-${i}`,
          externalSku: `EXT-DL-1-${i}`,
          quantity: 1,
          unitPrice: new Prisma.Decimal("10.00"),
          lineTotal: new Prisma.Decimal("10.00"),
        },
      });
      const oiP2 = await prisma.orderItem.create({
        data: {
          workspaceId: tenantA.workspace.id,
          orderId: orderA.id,
          productVariantId: i % 2 === 0 ? varA2Id : varA1Id,
          externalLineKey: `L-DL-2-${i}`,
          externalSku: `EXT-DL-2-${i}`,
          quantity: 1,
          unitPrice: new Prisma.Decimal("10.00"),
          lineTotal: new Prisma.Decimal("10.00"),
        },
      });
      manifest.orderItems.push(oiP1.id, oiP2.id);
      batchPairs.push([oiP1, oiP2]);
    }

    const batchOutcomes = await Promise.all(
      batchPairs.map(([first, second]) =>
        reserveInventoryForOrderItemsBatch(ctxA, {
          items: [
            { orderItemId: first.id, requestedQty: 1 },
            { orderItemId: second.id, requestedQty: 1 },
          ],
        })
      )
    );
    assert.strictEqual(batchOutcomes.length, 4);

    // Cross-tenant attempt against Owner A's orderItemId must fail closed with 404
    await assert.rejects(
      () =>
        reserveInventoryForOrderItem(ctxB, {
          orderItemId: oiShort1.id,
          requestedQty: 1,
        }),
      (err) => err instanceof DomainNotFoundError
    );

    // Verify reconciliation for both variants after concurrent workload
    const reconA1 = await reconcileInventoryBalance(ctxA, { productVariantId: varA1Id });
    const reconA2 = await reconcileInventoryBalance(ctxA, { productVariantId: varA2Id });
    assert.strictEqual(reconA1.isReconciled, true);
    assert.strictEqual(reconA2.isReconciled, true);
  });

  await t.test("4. Cumulative OrderItem reservation commitment bounds, lifecycle rules, zero-stock key consistency & zero-safety opening stock", async () => {
    const prodCum = await createProduct(ctxA, { title: `Cumul Prod ${runId}`, status: "ACTIVE" });
    manifest.products.push(prodCum.id);

    const varCum = await createProductVariant(ctxA, { productId: prodCum.id, internalSku: `CUM-MAIN-${runId}` });
    const varPartial = await createProductVariant(ctxA, { productId: prodCum.id, internalSku: `CUM-PART-${runId}` });
    const varResolved = await createProductVariant(ctxA, { productId: prodCum.id, internalSku: `CUM-RESV-${runId}` });
    const varCancelled = await createProductVariant(ctxA, { productId: prodCum.id, internalSku: `CUM-CANC-${runId}` });
    const varZero = await createProductVariant(ctxA, { productId: prodCum.id, internalSku: `CUM-ZERO-${runId}` });
    manifest.variants.push(varCum.id, varPartial.id, varResolved.id, varCancelled.id, varZero.id);

    // Correction 3 (live): zero safety-stock opening import replay vs conflicting safetyStockQty & occupied :safety_stock key
    const zeroOpenKey = `mov:open:${runId}:cum_zero_safe`;
    const zOpen1 = await importOpeningStock(ctxA, {
      productVariantId: varCum.id,
      onHandQty: 50,
      safetyStockQty: 0,
      idempotencyKey: zeroOpenKey,
    });
    assert.strictEqual(zOpen1.idempotent, false);
    assert.strictEqual(zOpen1.safetyStockMovement, null);

    const zOpenReplay = await importOpeningStock(ctxA, {
      productVariantId: varCum.id,
      onHandQty: 50,
      idempotencyKey: zeroOpenKey,
    });
    assert.strictEqual(zOpenReplay.idempotent, true);
    assert.strictEqual(zOpenReplay.safetyStockMovement, null);

    await assert.rejects(
      () =>
        importOpeningStock(ctxA, {
          productVariantId: varCum.id,
          onHandQty: 50,
          safetyStockQty: 2,
          idempotencyKey: zeroOpenKey,
        }),
      (err) => err instanceof IdempotencyConflictError && err.statusCode === 409
    );

    const conflictKeyBase = `mov:open:${runId}:occupied_comp`;
    await recordStockReceipt(ctxA, {
      productVariantId: varCum.id,
      qty: 1,
      idempotencyKey: `${conflictKeyBase}:safety_stock`,
    });
    await assert.rejects(
      () =>
        importOpeningStock(ctxA, {
          productVariantId: varCum.id,
          onHandQty: 5,
          safetyStockQty: 0,
          idempotencyKey: conflictKeyBase,
        }),
      (err) => err instanceof IdempotencyConflictError && err.statusCode === 409
    );

    await importOpeningStock(ctxA, {
      productVariantId: varPartial.id,
      onHandQty: 3,
      idempotencyKey: `mov:open:${runId}:varPartial`,
    });
    await importOpeningStock(ctxA, {
      productVariantId: varResolved.id,
      onHandQty: 2,
      idempotencyKey: `mov:open:${runId}:varResolved`,
    });
    await importOpeningStock(ctxA, {
      productVariantId: varCancelled.id,
      onHandQty: 3,
      idempotencyKey: `mov:open:${runId}:varCancelled`,
    });
    await ensureInventoryBalance(ctxA, { productVariantId: varZero.id });

    const ordCum = await prisma.order.create({
      data: {
        workspaceId: tenantA.workspace.id,
        marketplaceAccountId: accA.id,
        channel: "FLIPKART",
        externalOrderId: `ORD-CUM-${runId}`,
        paymentMethod: "PREPAID",
        subtotalAmount: new Prisma.Decimal("1000.00"),
        totalAmount: new Prisma.Decimal("1000.00"),
        orderedAt: new Date("2026-12-01T10:00:00Z"),
      },
    });
    manifest.orders.push(ordCum.id);

    const makeOrderItem = async (keySuffix, variantId, quantity = 5) => {
      const oi = await prisma.orderItem.create({
        data: {
          workspaceId: tenantA.workspace.id,
          orderId: ordCum.id,
          productVariantId: variantId,
          externalLineKey: `L-${keySuffix}`,
          externalSku: `EXT-${keySuffix}`,
          quantity,
          unitPrice: new Prisma.Decimal("100.00"),
          lineTotal: new Prisma.Decimal(String(quantity * 100)),
        },
      });
      manifest.orderItems.push(oi.id);
      return oi;
    };

    // (a) qty=5, first reserve 3 (K1), second request 3 (K2) rejected, 2 (K2) succeeds
    const oiA = await makeOrderItem("A", varCum.id, 5);
    const oiARes1 = await reserveInventoryForOrderItem(ctxA, {
      orderItemId: oiA.id,
      requestedQty: 3,
      idempotencyKey: `res:${runId}:oiA:1`,
    });
    assert.strictEqual(oiARes1.reservedQty, 3);

    await assert.rejects(
      () =>
        reserveInventoryForOrderItem(ctxA, {
          orderItemId: oiA.id,
          requestedQty: 3,
          idempotencyKey: `res:${runId}:oiA:2`,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "EXCEEDS_ORDER_ITEM_QUANTITY"
    );

    const oiARes2 = await reserveInventoryForOrderItem(ctxA, {
      orderItemId: oiA.id,
      requestedQty: 2,
      idempotencyKey: `res:${runId}:oiA:2`,
    });
    assert.strictEqual(oiARes2.reservedQty, 2);
    assert.strictEqual((await reserveInventoryForOrderItem(ctxA, {
      orderItemId: oiA.id,
      requestedQty: 3,
      idempotencyKey: `res:${runId}:oiA:1`,
    })).idempotent, true);

    // (b) qty=5, reserve 3 + OPEN shortage 2 -> new request rejected
    const oiB = await makeOrderItem("B", varPartial.id, 5);
    const oiBRes = await reserveInventoryForOrderItem(ctxA, {
      orderItemId: oiB.id,
      requestedQty: 5,
      idempotencyKey: `res:${runId}:oiB:1`,
      shortageIdempotencyKey: `sh:${runId}:oiB:1`,
    });
    assert.strictEqual(oiBRes.reservedQty, 3);
    assert.strictEqual(oiBRes.shortageQty, 2);

    await assert.rejects(
      () =>
        reserveInventoryForOrderItem(ctxA, {
          orderItemId: oiB.id,
          requestedQty: 1,
          idempotencyKey: `res:${runId}:oiB:2`,
          shortageIdempotencyKey: `sh:${runId}:oiB:2`,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "EXCEEDS_ORDER_ITEM_QUANTITY"
    );

    // Identical partial replay succeeds; altered quantity or shortage key returns 409
    assert.strictEqual((await reserveInventoryForOrderItem(ctxA, {
      orderItemId: oiB.id,
      requestedQty: 5,
      idempotencyKey: `res:${runId}:oiB:1`,
      shortageIdempotencyKey: `sh:${runId}:oiB:1`,
    })).idempotent, true);

    await assert.rejects(
      () =>
        reserveInventoryForOrderItem(ctxA, {
          orderItemId: oiB.id,
          requestedQty: 4,
          idempotencyKey: `res:${runId}:oiB:1`,
          shortageIdempotencyKey: `sh:${runId}:oiB:1`,
        }),
      (err) => err instanceof IdempotencyConflictError && err.statusCode === 409
    );

    // (c) Fully consumed reservation stays counted (3 consumed + 2 allowed, 3 rejected)
    const oiC = await makeOrderItem("C", varCum.id, 5);
    await reserveInventoryForOrderItem(ctxA, {
      orderItemId: oiC.id,
      requestedQty: 3,
      idempotencyKey: `res:${runId}:oiC:1`,
    });
    await consumeOrderItemReservations(ctxA, {
      orderItemId: oiC.id,
      qty: 3,
      idempotencyKey: `mov:cons:${runId}:oiC:1`,
    });
    await assert.rejects(
      () =>
        reserveInventoryForOrderItem(ctxA, {
          orderItemId: oiC.id,
          requestedQty: 3,
          idempotencyKey: `res:${runId}:oiC:2`,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "EXCEEDS_ORDER_ITEM_QUANTITY"
    );
    const oiC2 = await reserveInventoryForOrderItem(ctxA, {
      orderItemId: oiC.id,
      requestedQty: 2,
      idempotencyKey: `res:${runId}:oiC:2`,
    });
    assert.strictEqual(oiC2.reservedQty, 2);

    // (d) Released reservation obeys quantity - cancelledQty
    const oiD = await makeOrderItem("D", varCum.id, 5);
    await reserveInventoryForOrderItem(ctxA, {
      orderItemId: oiD.id,
      requestedQty: 3,
      idempotencyKey: `res:${runId}:oiD:1`,
    });
    await releaseOrderItemReservations(ctxA, {
      orderItemId: oiD.id,
      qty: 2,
      idempotencyKey: `mov:rel:${runId}:oiD:1`,
    });
    await prisma.orderItem.update({ where: { id: oiD.id }, data: { cancelledQty: 2 } });
    await assert.rejects(
      () =>
        reserveInventoryForOrderItem(ctxA, {
          orderItemId: oiD.id,
          requestedQty: 3,
          idempotencyKey: `res:${runId}:oiD:2`,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "EXCEEDS_ORDER_ITEM_QUANTITY"
    );
    assert.strictEqual((await reserveInventoryForOrderItem(ctxA, {
      orderItemId: oiD.id,
      requestedQty: 2,
      idempotencyKey: `res:${runId}:oiD:2`,
    })).reservedQty, 2);

    const oiDUncancel = await makeOrderItem("D2", varCum.id, 5);
    await reserveInventoryForOrderItem(ctxA, {
      orderItemId: oiDUncancel.id,
      requestedQty: 3,
      idempotencyKey: `res:${runId}:oiD2:1`,
    });
    await releaseOrderItemReservations(ctxA, {
      orderItemId: oiDUncancel.id,
      qty: 2,
      idempotencyKey: `mov:rel:${runId}:oiD2:1`,
    });
    assert.strictEqual((await reserveInventoryForOrderItem(ctxA, {
      orderItemId: oiDUncancel.id,
      requestedQty: 4,
      idempotencyKey: `res:${runId}:oiD2:2`,
    })).reservedQty, 4);

    // (e) Resolved shortage not double-counted
    const oiE = await makeOrderItem("E", varResolved.id, 5);
    const oiERes = await reserveInventoryForOrderItem(ctxA, {
      orderItemId: oiE.id,
      requestedQty: 5,
      idempotencyKey: `res:${runId}:oiE:1`,
      shortageIdempotencyKey: `sh:${runId}:oiE:1`,
    });
    assert.strictEqual(oiERes.reservedQty, 2);
    assert.strictEqual(oiERes.shortageQty, 3);

    await recordStockReceipt(ctxA, {
      productVariantId: varResolved.id,
      qty: 3,
      idempotencyKey: `mov:rec:${runId}:varResolved:1`,
    });
    const resolvedOut = await resolveShortagesFifo(ctxA, { productVariantId: varResolved.id });
    assert.strictEqual(resolvedOut.allocatedTotalQty, 3);
    assert.strictEqual(resolvedOut.resolutions[0].shortage.status, "RESOLVED");

    await assert.rejects(
      () =>
        reserveInventoryForOrderItem(ctxA, {
          orderItemId: oiE.id,
          requestedQty: 1,
          idempotencyKey: `res:${runId}:oiE:2`,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "EXCEEDS_ORDER_ITEM_QUANTITY"
    );

    await releaseOrderItemReservations(ctxA, {
      orderItemId: oiE.id,
      qty: 2,
      idempotencyKey: `mov:rel:${runId}:oiE:1`,
    });
    assert.strictEqual((await reserveInventoryForOrderItem(ctxA, {
      orderItemId: oiE.id,
      requestedQty: 2,
      idempotencyKey: `res:${runId}:oiE:2`,
    })).reservedQty, 2);

    // (f) Cancelled shortage preserves row and contributes 0 outstanding shortage commitment
    const oiF = await makeOrderItem("F", varCancelled.id, 5);
    const oiF2 = await makeOrderItem("F2", varCancelled.id, 5);
    const oiFRes = await reserveInventoryForOrderItem(ctxA, {
      orderItemId: oiF.id,
      requestedQty: 5,
      idempotencyKey: `res:${runId}:oiF:1`,
      shortageIdempotencyKey: `sh:${runId}:oiF:1`,
    });
    assert.strictEqual(oiFRes.reservedQty, 3);
    assert.strictEqual(oiFRes.shortageQty, 2);
    await cancelInventoryShortage(ctxA, { orderItemId: oiF.id, reason: "Partial cancel" });
    await prisma.orderItem.update({ where: { id: oiF.id }, data: { cancelledQty: 2 } });
    await assert.rejects(
      () =>
        reserveInventoryForOrderItem(ctxA, {
          orderItemId: oiF.id,
          requestedQty: 1,
          idempotencyKey: `res:${runId}:oiF:2`,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "EXCEEDS_ORDER_ITEM_QUANTITY"
    );

    await recordStockReceipt(ctxA, {
      productVariantId: varCancelled.id,
      qty: 3,
      idempotencyKey: `mov:rec:${runId}:varCancelled:initF2`,
    });
    const oiF2Res = await reserveInventoryForOrderItem(ctxA, {
      orderItemId: oiF2.id,
      requestedQty: 5,
      idempotencyKey: `res:${runId}:oiF2:1`,
      shortageIdempotencyKey: `sh:${runId}:oiF2:1`,
    });
    assert.strictEqual(oiF2Res.reservedQty, 3);
    assert.strictEqual(oiF2Res.shortageQty, 2);
    await cancelInventoryShortage(ctxA, { orderItemId: oiF2.id, reason: "Retry without cancelQty" });
    await recordStockReceipt(ctxA, {
      productVariantId: varCancelled.id,
      qty: 2,
      idempotencyKey: `mov:rec:${runId}:varCancelled:1`,
    });
    await assert.rejects(
      () =>
        reserveInventoryForOrderItem(ctxA, {
          orderItemId: oiF2.id,
          requestedQty: 3,
          idempotencyKey: `res:${runId}:oiF2:2`,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "EXCEEDS_ORDER_ITEM_QUANTITY"
    );
    assert.strictEqual((await reserveInventoryForOrderItem(ctxA, {
      orderItemId: oiF2.id,
      requestedQty: 2,
      idempotencyKey: `res:${runId}:oiF2:2`,
    })).reservedQty, 2);
    const cancelledShortages = await listVariantShortages(ctxA, {
      productVariantId: varCancelled.id,
      statuses: ["CANCELLED"],
    });
    assert.strictEqual(cancelledShortages.length, 2);

    // (g)+(h)+(i) Zero-stock initial shortage replay vs different custom key rejection (no `!existingRes` blind spot)
    const oiZero = await makeOrderItem("ZERO", varZero.id, 5);
    const zInit = await reserveInventoryForOrderItem(ctxA, {
      orderItemId: oiZero.id,
      requestedQty: 3,
      idempotencyKey: `res:${runId}:zero:k1`,
      sourceEventId: `evt:${runId}:zero:1`,
    });
    assert.strictEqual(zInit.reservedQty, 0);
    assert.strictEqual(zInit.shortageQty, 3);

    const zReplay = await reserveInventoryForOrderItem(ctxA, {
      orderItemId: oiZero.id,
      requestedQty: 3,
      idempotencyKey: `res:${runId}:zero:k1`,
      sourceEventId: `evt:${runId}:zero:1`,
    });
    assert.strictEqual(zReplay.idempotent, true);

    await assert.rejects(
      () =>
        reserveInventoryForOrderItem(ctxA, {
          orderItemId: oiZero.id,
          requestedQty: 3,
          idempotencyKey: `res:${runId}:zero:DIFFERENT_KEY`,
          sourceEventId: `evt:${runId}:zero:1`,
        }),
      (err) => err instanceof IdempotencyConflictError && err.statusCode === 409
    );

    await assert.rejects(
      () =>
        reserveInventoryForOrderItem(ctxA, {
          orderItemId: oiZero.id,
          requestedQty: 4,
          idempotencyKey: `res:${runId}:zero:k1`,
          sourceEventId: `evt:${runId}:zero:1`,
        }),
      (err) => err instanceof IdempotencyConflictError && err.statusCode === 409
    );

    await assert.rejects(
      () =>
        reserveInventoryForOrderItem(ctxA, {
          orderItemId: oiZero.id,
          requestedQty: 3,
          idempotencyKey: `res:${runId}:zero:k1`,
          sourceEventId: `evt:${runId}:zero:OTHER_EVENT`,
        }),
      (err) => err instanceof IdempotencyConflictError && err.statusCode === 409
    );

    // (j) Batch reservation obeys cumulative OrderItem commitment bound & rolls back all items atomically
    const oiBatchExisting = await makeOrderItem("BATCH-EX", varCum.id, 5);
    const oiBatchClean = await makeOrderItem("BATCH-CL", varCum.id, 5);
    await reserveInventoryForOrderItem(ctxA, {
      orderItemId: oiBatchExisting.id,
      requestedQty: 3,
      idempotencyKey: `res:${runId}:oiBE:1`,
    });
    await assert.rejects(
      () =>
        reserveInventoryForOrderItemsBatch(ctxA, {
          items: [
            { orderItemId: oiBatchClean.id, requestedQty: 2, idempotencyKey: `res:${runId}:oiBC:1` },
            { orderItemId: oiBatchExisting.id, requestedQty: 3, idempotencyKey: `res:${runId}:oiBE:2` },
          ],
        }),
      (err) => err instanceof DomainConflictError && err.reason === "EXCEEDS_ORDER_ITEM_QUANTITY"
    );
    assert.strictEqual((await listOrderItemReservations(ctxA, oiBatchClean.id)).length, 0);

    // (k) Concurrent different-key requests for same OrderItem (qty=5, 4 parallel requests of qty=2) never exceed maxOrderableQty
    const oiConc = await makeOrderItem("CONC", varCum.id, 5);
    const settled = await Promise.allSettled(
      [0, 1, 2, 3].map((idx) =>
        reserveInventoryForOrderItem(ctxA, {
          orderItemId: oiConc.id,
          requestedQty: 2,
          idempotencyKey: `res:${runId}:oiConc:${idx}`,
        })
      )
    );
    const fulfilled = settled.filter((r) => r.status === "fulfilled");
    const rejected = settled.filter((r) => r.status === "rejected");
    assert.strictEqual(fulfilled.length, 2, "Only 2 parallel requests of qty=2 fit inside OrderItem qty=5");
    assert.strictEqual(rejected.length, 2);
    for (const r of rejected) {
      assert.ok(r.reason instanceof DomainConflictError);
    }
    const oiConcRows = await listOrderItemReservations(ctxA, oiConc.id);
    const oiConcSum = oiConcRows.reduce((s, r) => s + (r.reservedQty - r.releasedQty), 0);
    assert.strictEqual(oiConcSum, 4);

    assert.strictEqual((await reconcileInventoryBalance(ctxA, { productVariantId: varCum.id })).isReconciled, true);
    assert.strictEqual((await reconcileInventoryBalance(ctxA, { productVariantId: varPartial.id })).isReconciled, true);
    assert.strictEqual((await reconcileInventoryBalance(ctxA, { productVariantId: varResolved.id })).isReconciled, true);
    assert.strictEqual((await reconcileInventoryBalance(ctxA, { productVariantId: varCancelled.id })).isReconciled, true);

    // -------------------------------------------------------------------------
    // Stage 1 / Stage 1B Hardening (F.8 Schema, B1 Tx Composition, B2, B3, B4)
    // -------------------------------------------------------------------------
    const whMain = await getWorkspaceWarehouse(ctxA);

    // Explicitly verify Stage 1 F.8 migration & schema prerequisites before any Shipment ORM write.
    // Fails with [STAGE 1B PREREQUISITE MISSING] if migration 20261202104500 has not been applied yet,
    // distinguishing missing migration prerequisites from test logic/constraint failures.
    const f8Meta = await assertF8SchemaPrerequisites();
    const readinessCol = f8Meta.columns.find((c) => c.column_name === "readinessVersion");
    const readyVerCol = f8Meta.columns.find((c) => c.column_name === "readyVersion");
    const readyAtCol = f8Meta.columns.find((c) => c.column_name === "readyAt");
    assert.strictEqual(readinessCol?.is_nullable, "NO");
    assert.strictEqual(readyVerCol?.is_nullable, "YES");
    assert.strictEqual(readyAtCol?.is_nullable, "YES");
    assert.strictEqual(f8Meta.constraints.length, 3);

    // Stage 1B F.8: Backfill Limitation Note:
    // Development Supabase DB had 0 pre-existing Shipment rows before migration 20261202104500.
    // Non-empty pre-existing row backfill semantics (`UPDATE "Shipment" SET "readinessVersion"=0, ...`)
    // are established by inspecting migration.sql and are NOT claimed as live-tested on seeded pre-existing rows.
    const shipF8 = await prisma.shipment.create({
      data: {
        workspaceId: tenantA.workspace.id,
        orderId: ordCum.id,
        warehouseId: whMain.id,
      },
    });
    manifest.shipments.push(shipF8.id);
    assert.strictEqual(shipF8.readinessVersion, 0);
    assert.strictEqual(shipF8.readyVersion, null);
    assert.strictEqual(shipF8.readyAt, null);

    // Verify invalid F.8 combinations are rejected with PostgreSQL 23514 inside rolled-back txs
    const invalidInsertCases = [
      {
        label: "negative readinessVersion (-1)",
        constraint: "Shipment_readinessVersion_nonneg_chk",
        readinessVersion: -1,
        readyVersion: null,
        readyAt: null,
      },
      {
        label: "readyVersion set while readyAt is null",
        constraint: "Shipment_ready_pair_chk",
        readinessVersion: 0,
        readyVersion: 0,
        readyAt: null,
      },
      {
        label: "readyAt set while readyVersion is null",
        constraint: "Shipment_ready_pair_chk",
        readinessVersion: 0,
        readyVersion: null,
        readyAt: new Date("2026-12-02T10:00:00Z"),
      },
      {
        label: "readyVersion !== readinessVersion",
        constraint: "Shipment_ready_version_eq_chk",
        readinessVersion: 2,
        readyVersion: 1,
        readyAt: new Date("2026-12-02T10:00:00Z"),
      },
    ];

    const observedPgCodes = [];
    for (let i = 0; i < invalidInsertCases.length; i += 1) {
      const c = invalidInsertCases[i];
      const badShipId = `ship_f8_bad_${runId}_${i}`;
      let caught = null;
      try {
        await prisma.$transaction(async (tx) => {
          await tx.$executeRaw`
            INSERT INTO "Shipment" (
              "id", "workspaceId", "orderId", "warehouseId",
              "readinessVersion", "readyVersion", "readyAt", "updatedAt"
            )
            VALUES (
              ${badShipId}, ${tenantA.workspace.id}, ${ordCum.id}, ${whMain.id},
              ${c.readinessVersion}, ${c.readyVersion}, ${c.readyAt}, NOW()
            )
          `;
        });
      } catch (err) {
        caught = err;
      }
      assert.ok(caught, `Expected F.8 CHECK failure for INSERT case: ${c.label}`);
      const info = assertPgCheckViolation(caught, c.constraint);
      observedPgCodes.push({ case: `F8_INSERT_${i}`, ...info });
      const leftover = await prisma.shipment.count({ where: { id: badShipId } });
      assert.strictEqual(leftover, 0, `Rolled-back invalid F.8 row (${c.label}) must not persist`);

      // Also assert invalid UPDATE on existing Shipment rejects cleanly with 23514 and rolls back
      let caughtUpd = null;
      try {
        await prisma.$transaction(async (tx) => {
          await tx.$executeRaw`
            UPDATE "Shipment"
            SET
              "readinessVersion" = ${c.readinessVersion},
              "readyVersion" = ${c.readyVersion},
              "readyAt" = ${c.readyAt}
            WHERE "id" = ${shipF8.id}
              AND "workspaceId" = ${tenantA.workspace.id}
          `;
        });
      } catch (err) {
        caughtUpd = err;
      }
      assert.ok(caughtUpd, `Expected F.8 CHECK failure for UPDATE case: ${c.label}`);
      assertPgCheckViolation(caughtUpd, c.constraint);
      const unchangedF8 = await prisma.shipment.findUnique({ where: { id: shipF8.id } });
      assert.strictEqual(unchangedF8.readinessVersion, 0);
      assert.strictEqual(unchangedF8.readyVersion, null);
      assert.strictEqual(unchangedF8.readyAt, null);
    }

    // Valid matching F.8 persistence + partial-invalidation guard
    const validReadyAt = new Date("2026-12-02T10:15:00Z");
    const shipF8Ready = await prisma.shipment.update({
      where: { id: shipF8.id },
      data: {
        readinessVersion: 1,
        readyVersion: 1,
        readyAt: validReadyAt,
      },
    });
    assert.strictEqual(shipF8Ready.readinessVersion, 1);
    assert.strictEqual(shipF8Ready.readyVersion, 1);
    assert.strictEqual(shipF8Ready.readyAt.toISOString(), validReadyAt.toISOString());

    let caughtHalfClear = null;
    try {
      await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`
          UPDATE "Shipment"
          SET "readyAt" = NULL
          WHERE "id" = ${shipF8.id} AND "workspaceId" = ${tenantA.workspace.id}
        `;
      });
    } catch (err) {
      caughtHalfClear = err;
    }
    assert.ok(caughtHalfClear, "Clearing readyAt while readyVersion remains non-null must fail");
    assertPgCheckViolation(caughtHalfClear, "Shipment_ready_pair_chk");
    const afterHalfClear = await prisma.shipment.findUnique({ where: { id: shipF8.id } });
    assert.strictEqual(afterHalfClear.readyVersion, 1);
    assert.strictEqual(afterHalfClear.readyAt.toISOString(), validReadyAt.toISOString());

    // B1: Caller-owned transaction composition & atomic rollback using internal *InTx helpers
    for (const internalHelperName of [
      "cancelInventoryShortageInTx",
      "releaseOrderItemReservationsInTx",
      "consumeOrderItemReservationsInTx",
      "lockOrderItemsInAscendingOrderInTx",
      "lockOrderItemShortagesInTx",
      "ensureAndLockInventoryBalancesInTx",
      "applyLockedBucketMovementInTx",
    ]) {
      assert.strictEqual(
        Object.prototype.hasOwnProperty.call(dbModule, internalHelperName),
        false,
        `Internal helper ${internalHelperName} must remain unexported from @oms/database`
      );
    }

    const prodB1 = await createProduct(ctxA, { title: `B1 Comp Prod ${runId}`, status: "ACTIVE" });
    manifest.products.push(prodB1.id);
    const varB1Rel = await createProductVariant(ctxA, { productId: prodB1.id, internalSku: `B1-REL-${runId}` });
    const varB1Cons = await createProductVariant(ctxA, { productId: prodB1.id, internalSku: `B1-CONS-${runId}` });
    manifest.variants.push(varB1Rel.id, varB1Cons.id);

    await importOpeningStock(ctxA, {
      productVariantId: varB1Rel.id,
      onHandQty: 6,
      idempotencyKey: `mov:open:${runId}:b1Rel`,
    });
    await importOpeningStock(ctxA, {
      productVariantId: varB1Cons.id,
      onHandQty: 5,
      idempotencyKey: `mov:open:${runId}:b1Cons`,
    });

    const oiB1Rel = await makeOrderItem("B1-REL", varB1Rel.id, 8);
    const oiB1Cons = await makeOrderItem("B1-CONS", varB1Cons.id, 3);
    const b1RelInit = await reserveInventoryForOrderItem(ctxA, {
      orderItemId: oiB1Rel.id,
      requestedQty: 8,
      idempotencyKey: `res:${runId}:b1Rel:1`,
      shortageIdempotencyKey: `sh:${runId}:b1Rel:1`,
      sourceEventId: `evt:${runId}:b1Rel:1`,
    });
    const b1ConsInit = await reserveInventoryForOrderItem(ctxA, {
      orderItemId: oiB1Cons.id,
      requestedQty: 3,
      idempotencyKey: `res:${runId}:b1Cons:1`,
      sourceEventId: `evt:${runId}:b1Cons:1`,
    });
    assert.strictEqual(b1RelInit.reservedQty, 6);
    assert.strictEqual(b1RelInit.shortageQty, 2);
    assert.strictEqual(b1ConsInit.reservedQty, 3);

    const b1AuditScopeFilter = {
      workspaceId: tenantA.workspace.id,
      resourceId: { in: [oiB1Rel.id, oiB1Cons.id, b1RelInit.shortage.id] },
    };
    const b1AuditsBeforeRollback = await prisma.auditLog.count({ where: b1AuditScopeFilter });

    const b1RollbackRelKey = `mov:rel:${runId}:b1:rb`;
    const b1RollbackConsKey = `mov:cons:${runId}:b1:rb`;
    await assert.rejects(
      () =>
        prisma.$transaction(async (tx) => {
          const balMap = await ensureAndLockInventoryBalancesInTx(tx, ctxA.workspaceId, whMain.id, [
            varB1Rel.id,
            varB1Cons.id,
          ]);
          const itemMap = await lockOrderItemsInAscendingOrderInTx(tx, ctxA, [oiB1Rel.id, oiB1Cons.id]);
          const shortages = await lockOrderItemShortagesInTx(tx, ctxA, [oiB1Rel.id]);
          assert.strictEqual(shortages.length, 1);

          await cancelInventoryShortageInTx(tx, ctxA, shortages[0], { reason: "B1 deliberate rollback" });
          await releaseOrderItemReservationsInTx(tx, ctxA, balMap.get(varB1Rel.id), itemMap.get(oiB1Rel.id), {
            warehouseId: whMain.id,
            qty: 6,
            idempotencyKey: b1RollbackRelKey,
          });
          await consumeOrderItemReservationsInTx(tx, ctxA, balMap.get(varB1Cons.id), itemMap.get(oiB1Cons.id), {
            warehouseId: whMain.id,
            qty: 3,
            idempotencyKey: b1RollbackConsKey,
          });

          throw new Error("B1_DELIBERATE_COMPOSED_ROLLBACK");
        }),
      /B1_DELIBERATE_COMPOSED_ROLLBACK/
    );

    const b1ShortageAfterRb = await prisma.inventoryShortage.findUnique({ where: { id: b1RelInit.shortage.id } });
    const b1RelResAfterRb = await prisma.inventoryReservation.findUnique({ where: { id: b1RelInit.reservation.id } });
    const b1ConsResAfterRb = await prisma.inventoryReservation.findUnique({ where: { id: b1ConsInit.reservation.id } });
    const b1BalRelAfterRb = await getInventoryBalance(ctxA, { productVariantId: varB1Rel.id });
    const b1BalConsAfterRb = await getInventoryBalance(ctxA, { productVariantId: varB1Cons.id });
    const b1AuditsAfterRb = await prisma.auditLog.count({ where: b1AuditScopeFilter });
    const b1MovementsAfterRb = await prisma.inventoryMovement.count({
      where: {
        workspaceId: tenantA.workspace.id,
        idempotencyKey: { in: [b1RollbackRelKey, b1RollbackConsKey, `${b1RollbackConsKey}:on_hand`] },
      },
    });
    assert.strictEqual(b1ShortageAfterRb.status, "OPEN");
    assert.strictEqual(b1RelResAfterRb.releasedQty, 0);
    assert.strictEqual(b1ConsResAfterRb.consumedQty, 0);
    assert.strictEqual(b1BalRelAfterRb.onHandQty, 6);
    assert.strictEqual(b1BalRelAfterRb.reservedQty, 6);
    assert.strictEqual(b1BalConsAfterRb.onHandQty, 5);
    assert.strictEqual(b1BalConsAfterRb.reservedQty, 3);
    assert.strictEqual(b1AuditsAfterRb, b1AuditsBeforeRollback, "Composed rollback must revert all AuditLog writes");
    assert.strictEqual(b1MovementsAfterRb, 0, "Composed rollback must revert all InventoryMovement writes");

    const b1CommitRelKey = `mov:rel:${runId}:b1:ok`;
    const b1CommitConsKey = `mov:cons:${runId}:b1:ok`;
    await prisma.$transaction(async (tx) => {
      const balMap = await ensureAndLockInventoryBalancesInTx(tx, ctxA.workspaceId, whMain.id, [
        varB1Rel.id,
        varB1Cons.id,
      ]);
      const itemMap = await lockOrderItemsInAscendingOrderInTx(tx, ctxA, [oiB1Rel.id, oiB1Cons.id]);
      const shortages = await lockOrderItemShortagesInTx(tx, ctxA, [oiB1Rel.id]);

      await cancelInventoryShortageInTx(tx, ctxA, shortages[0], { reason: "B1 atomic commit" });
      await releaseOrderItemReservationsInTx(tx, ctxA, balMap.get(varB1Rel.id), itemMap.get(oiB1Rel.id), {
        warehouseId: whMain.id,
        qty: 6,
        idempotencyKey: b1CommitRelKey,
      });
      await consumeOrderItemReservationsInTx(tx, ctxA, balMap.get(varB1Cons.id), itemMap.get(oiB1Cons.id), {
        warehouseId: whMain.id,
        qty: 3,
        idempotencyKey: b1CommitConsKey,
      });
    });

    const b1ShortageAfterOk = await prisma.inventoryShortage.findUnique({ where: { id: b1RelInit.shortage.id } });
    const b1RelResAfterOk = await prisma.inventoryReservation.findUnique({ where: { id: b1RelInit.reservation.id } });
    const b1ConsResAfterOk = await prisma.inventoryReservation.findUnique({ where: { id: b1ConsInit.reservation.id } });
    const b1BalRelAfterOk = await getInventoryBalance(ctxA, { productVariantId: varB1Rel.id });
    const b1BalConsAfterOk = await getInventoryBalance(ctxA, { productVariantId: varB1Cons.id });
    const b1AuditsAfterOk = await prisma.auditLog.findMany({
      where: b1AuditScopeFilter,
      orderBy: { createdAt: "asc" },
    });
    assert.strictEqual(b1ShortageAfterOk.status, "CANCELLED");
    assert.strictEqual(b1RelResAfterOk.releasedQty, 6);
    assert.strictEqual(b1ConsResAfterOk.consumedQty, 3);
    assert.strictEqual(b1BalRelAfterOk.onHandQty, 6);
    assert.strictEqual(b1BalRelAfterOk.reservedQty, 0);
    assert.strictEqual(b1BalConsAfterOk.onHandQty, 2);
    assert.strictEqual(b1BalConsAfterOk.reservedQty, 0);
    assert.strictEqual(b1AuditsAfterOk.length, b1AuditsBeforeRollback + 3);
    assert.strictEqual((await reconcileInventoryBalance(ctxA, { productVariantId: varB1Rel.id })).isReconciled, true);
    assert.strictEqual((await reconcileInventoryBalance(ctxA, { productVariantId: varB1Cons.id })).isReconciled, true);

    // B2: Protect ShipmentItem allocated quantities on release & consume (+ failed-op rollback check)
    const oiAlloc = await makeOrderItem("ALLOC-PROT", varCum.id, 10);
    const allocInit = await reserveInventoryForOrderItem(ctxA, {
      orderItemId: oiAlloc.id,
      requestedQty: 10,
      idempotencyKey: `res:${runId}:allocProt:1`,
    });
    const shipProt = await prisma.shipment.create({
      data: {
        workspaceId: tenantA.workspace.id,
        orderId: ordCum.id,
        warehouseId: whMain.id,
      },
    });
    manifest.shipments.push(shipProt.id);
    const siProt = await prisma.shipmentItem.create({
      data: {
        workspaceId: tenantA.workspace.id,
        shipmentId: shipProt.id,
        orderItemId: oiAlloc.id,
        allocatedQty: 6,
      },
    });
    manifest.shipmentItems.push(siProt.id);

    const cumBalBeforeAllocFail = await getInventoryBalance(ctxA, { productVariantId: varCum.id });
    await assert.rejects(
      () =>
        releaseOrderItemReservations(ctxA, {
          orderItemId: oiAlloc.id,
          qty: 5,
          idempotencyKey: `mov:rel:${runId}:allocProt:blocked`,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "SHIPMENT_ALLOCATION_CONFLICT"
    );
    await assert.rejects(
      () =>
        consumeOrderItemReservations(ctxA, {
          orderItemId: oiAlloc.id,
          qty: 5,
          idempotencyKey: `mov:cons:${runId}:allocProt:blocked`,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "SHIPMENT_ALLOCATION_CONFLICT"
    );
    const allocResUnchanged = await prisma.inventoryReservation.findUnique({ where: { id: allocInit.reservation.id } });
    const cumBalAfterAllocFail = await getInventoryBalance(ctxA, { productVariantId: varCum.id });
    assert.strictEqual(allocResUnchanged.releasedQty, 0);
    assert.strictEqual(allocResUnchanged.consumedQty, 0);
    assert.strictEqual(cumBalAfterAllocFail.reservedQty, cumBalBeforeAllocFail.reservedQty);

    const freeRel = await releaseOrderItemReservations(ctxA, {
      orderItemId: oiAlloc.id,
      qty: 2,
      idempotencyKey: `mov:rel:${runId}:allocProt:free2`,
    });
    assert.strictEqual(freeRel.releasedQty, 2);
    const freeCons = await consumeOrderItemReservations(ctxA, {
      orderItemId: oiAlloc.id,
      qty: 2,
      idempotencyKey: `mov:cons:${runId}:allocProt:free2`,
    });
    assert.strictEqual(freeCons.consumedQty, 2);

    // B3: Repeated concurrent duplicate zero-stock/partial requests, mismatched replay, Option A & shortageDelta = 0
    for (let round = 0; round < 3; round += 1) {
      const oiZeroConc = await makeOrderItem(`ZERO-CONC-R${round}`, varZero.id, 4);
      const zeroConcReq = {
        orderItemId: oiZeroConc.id,
        requestedQty: 4,
        idempotencyKey: `res:${runId}:zeroConc:r${round}:k1`,
        shortageIdempotencyKey: `sh:${runId}:zeroConc:r${round}:k1`,
        sourceEventId: `evt:${runId}:zeroConc:r${round}`,
      };
      const results = await Promise.all([
        reserveInventoryForOrderItem(ctxA, zeroConcReq),
        reserveInventoryForOrderItem(ctxA, zeroConcReq),
        reserveInventoryForOrderItem(ctxA, zeroConcReq),
      ]);
      const freshWinners = results.filter((r) => !r.idempotent);
      const idempotentWinners = results.filter((r) => r.idempotent);
      assert.strictEqual(freshWinners.length, 1, `Zero-stock concurrent round ${round}: exactly 1 non-idempotent winner`);
      assert.strictEqual(idempotentWinners.length, 2, `Zero-stock concurrent round ${round}: 2 idempotent recoveries`);
      for (const r of results) {
        assert.strictEqual(r.shortage.id, results[0].shortage.id);
      }
      const shortageRows = await prisma.inventoryShortage.count({
        where: { workspaceId: tenantA.workspace.id, orderItemId: oiZeroConc.id },
      });
      const resRows = await prisma.inventoryReservation.count({
        where: { workspaceId: tenantA.workspace.id, orderItemId: oiZeroConc.id },
      });
      assert.strictEqual(shortageRows, 1);
      assert.strictEqual(resRows, 0);

      // Mismatched payload replay must fail with typed 409 IdempotencyConflictError
      await assert.rejects(
        () =>
          reserveInventoryForOrderItem(ctxA, {
            ...zeroConcReq,
            requestedQty: 3,
          }),
        (err) => err instanceof IdempotencyConflictError && err.statusCode === 409
      );
      await assert.rejects(
        () =>
          reserveInventoryForOrderItem(ctxA, {
            ...zeroConcReq,
            shortageIdempotencyKey: `sh:${runId}:zeroConc:r${round}:MISMATCH`,
          }),
        (err) => err instanceof IdempotencyConflictError && err.statusCode === 409
      );
      await assert.rejects(
        () =>
          reserveInventoryForOrderItem(ctxA, {
            ...zeroConcReq,
            sourceEventId: `evt:${runId}:zeroConc:r${round}:MISMATCH`,
          }),
        (err) => err instanceof IdempotencyConflictError && err.statusCode === 409
      );

      // Reusing the same zero-stock reservation idempotencyKey on a different OrderItem must also fail 409 without creating a shortage
      const oiZeroOther = await makeOrderItem(`ZERO-OTHER-R${round}`, varZero.id, 4);
      await assert.rejects(
        () =>
          reserveInventoryForOrderItem(ctxA, {
            orderItemId: oiZeroOther.id,
            requestedQty: 4,
            idempotencyKey: zeroConcReq.idempotencyKey,
            shortageIdempotencyKey: `sh:${runId}:zeroOther:r${round}:k1`,
            sourceEventId: zeroConcReq.sourceEventId,
          }),
        (err) => err instanceof IdempotencyConflictError && err.statusCode === 409
      );
      assert.strictEqual(
        await prisma.inventoryShortage.count({
          where: { workspaceId: tenantA.workspace.id, orderItemId: oiZeroOther.id },
        }),
        0
      );
    }

    // Batch 3 Option A: any existing InventoryShortage (OPEN / RESOLVED / CANCELLED) blocks creating another shortage,
    // while shortageDelta = 0 remains permitted within approved commitment bounds when stock suffices.
    const prodOptA = await createProduct(ctxA, { title: `OptionA Prod ${runId}`, status: "ACTIVE" });
    manifest.products.push(prodOptA.id);
    const varOptOpen = await createProductVariant(ctxA, { productId: prodOptA.id, internalSku: `OPTA-OPEN-${runId}` });
    const varOptRes = await createProductVariant(ctxA, { productId: prodOptA.id, internalSku: `OPTA-RES-${runId}` });
    const varOptCanc = await createProductVariant(ctxA, { productId: prodOptA.id, internalSku: `OPTA-CANC-${runId}` });
    manifest.variants.push(varOptOpen.id, varOptRes.id, varOptCanc.id);
    await ensureInventoryBalance(ctxA, { productVariantId: varOptOpen.id });
    await importOpeningStock(ctxA, {
      productVariantId: varOptRes.id,
      onHandQty: 1,
      idempotencyKey: `mov:open:${runId}:varOptRes`,
    });
    await ensureInventoryBalance(ctxA, { productVariantId: varOptCanc.id });

    // (a) OPEN shortage exists (qty=5, requested=2, shortage=2): another shortageDelta>0 blocked; after restock shortageDelta=0 succeeds
    const oiOptOpen = await makeOrderItem("OPTA-OPEN", varOptOpen.id, 5);
    await reserveInventoryForOrderItem(ctxA, {
      orderItemId: oiOptOpen.id,
      requestedQty: 2,
      idempotencyKey: `res:${runId}:optAOpen:1`,
      shortageIdempotencyKey: `sh:${runId}:optAOpen:1`,
    });
    await assert.rejects(
      () =>
        reserveInventoryForOrderItem(ctxA, {
          orderItemId: oiOptOpen.id,
          requestedQty: 2,
          idempotencyKey: `res:${runId}:optAOpen:2`,
          shortageIdempotencyKey: `sh:${runId}:optAOpen:2`,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "ORDER_ITEM_SHORTAGE_ALREADY_EXISTS"
    );
    await recordStockReceipt(ctxA, {
      productVariantId: varOptOpen.id,
      qty: 2,
      idempotencyKey: `mov:rec:${runId}:optAOpen:1`,
    });
    const optOpenZeroDelta = await reserveInventoryForOrderItem(ctxA, {
      orderItemId: oiOptOpen.id,
      requestedQty: 2,
      idempotencyKey: `res:${runId}:optAOpen:zeroDelta`,
    });
    assert.strictEqual(optOpenZeroDelta.reservedQty, 2);
    assert.strictEqual(optOpenZeroDelta.shortageQty, 0);

    // (b) RESOLVED shortage exists (qty=5, reserve 1 + shortage 1 -> resolve 1): further shortageDelta>0 still blocked
    const oiOptRes = await makeOrderItem("OPTA-RES", varOptRes.id, 5);
    await reserveInventoryForOrderItem(ctxA, {
      orderItemId: oiOptRes.id,
      requestedQty: 2,
      idempotencyKey: `res:${runId}:optARes:1`,
      shortageIdempotencyKey: `sh:${runId}:optARes:1`,
    });
    await recordStockReceipt(ctxA, {
      productVariantId: varOptRes.id,
      qty: 1,
      idempotencyKey: `mov:rec:${runId}:optARes:1`,
    });
    const resOptOut = await resolveShortagesFifo(ctxA, { productVariantId: varOptRes.id });
    assert.strictEqual(resOptOut.resolutions[0].shortage.status, "RESOLVED");
    await assert.rejects(
      () =>
        reserveInventoryForOrderItem(ctxA, {
          orderItemId: oiOptRes.id,
          requestedQty: 2,
          idempotencyKey: `res:${runId}:optARes:2`,
          shortageIdempotencyKey: `sh:${runId}:optARes:2`,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "ORDER_ITEM_SHORTAGE_ALREADY_EXISTS"
    );
    await recordStockReceipt(ctxA, {
      productVariantId: varOptRes.id,
      qty: 2,
      idempotencyKey: `mov:rec:${runId}:optARes:2`,
    });
    const optResZeroDelta = await reserveInventoryForOrderItem(ctxA, {
      orderItemId: oiOptRes.id,
      requestedQty: 2,
      idempotencyKey: `res:${runId}:optARes:zeroDelta`,
    });
    assert.strictEqual(optResZeroDelta.reservedQty, 2);
    assert.strictEqual(optResZeroDelta.shortageQty, 0);

    // (c) CANCELLED shortage exists (qty=5, requested=2 -> cancel shortage): further shortageDelta>0 still blocked; shortageDelta=0 permitted
    const oiOptCanc = await makeOrderItem("OPTA-CANC", varOptCanc.id, 5);
    await reserveInventoryForOrderItem(ctxA, {
      orderItemId: oiOptCanc.id,
      requestedQty: 2,
      idempotencyKey: `res:${runId}:optACanc:1`,
      shortageIdempotencyKey: `sh:${runId}:optACanc:1`,
    });
    const optCancUpdated = await cancelInventoryShortage(ctxA, {
      orderItemId: oiOptCanc.id,
      reason: "Test Option A cancelled block",
    });
    assert.strictEqual(optCancUpdated.status, "CANCELLED");
    await assert.rejects(
      () =>
        reserveInventoryForOrderItem(ctxA, {
          orderItemId: oiOptCanc.id,
          requestedQty: 2,
          idempotencyKey: `res:${runId}:optACanc:2`,
          shortageIdempotencyKey: `sh:${runId}:optACanc:2`,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "ORDER_ITEM_SHORTAGE_ALREADY_EXISTS"
    );
    await recordStockReceipt(ctxA, {
      productVariantId: varOptCanc.id,
      qty: 3,
      idempotencyKey: `mov:rec:${runId}:optACanc:1`,
    });
    const optCancZeroDelta = await reserveInventoryForOrderItem(ctxA, {
      orderItemId: oiOptCanc.id,
      requestedQty: 3,
      idempotencyKey: `res:${runId}:optACanc:zeroDelta`,
    });
    assert.strictEqual(optCancZeroDelta.reservedQty, 3);
    assert.strictEqual(optCancZeroDelta.shortageQty, 0);

    // B3 Partial-stock concurrent duplicate request recovery (reservation + shortage together)
    const varPartConc = await createProductVariant(ctxA, {
      productId: prodOptA.id,
      internalSku: `B3-PART-CONC-${runId}`,
    });
    manifest.variants.push(varPartConc.id);
    await importOpeningStock(ctxA, {
      productVariantId: varPartConc.id,
      onHandQty: 2,
      idempotencyKey: `mov:open:${runId}:b3PartConc`,
    });
    const oiPartConc = await makeOrderItem("PART-CONC", varPartConc.id, 5);
    const partConcReq = {
      orderItemId: oiPartConc.id,
      requestedQty: 5,
      idempotencyKey: `res:${runId}:partConc:k1`,
      shortageIdempotencyKey: `sh:${runId}:partConc:k1`,
      sourceEventId: `evt:${runId}:partConc:1`,
    };
    const partConcResults = await Promise.all([
      reserveInventoryForOrderItem(ctxA, partConcReq),
      reserveInventoryForOrderItem(ctxA, partConcReq),
      reserveInventoryForOrderItem(ctxA, partConcReq),
    ]);
    assert.strictEqual(partConcResults.filter((r) => !r.idempotent).length, 1);
    assert.strictEqual(partConcResults.filter((r) => r.idempotent).length, 2);
    for (const r of partConcResults) {
      assert.strictEqual(r.reservation.id, partConcResults[0].reservation.id);
      assert.strictEqual(r.shortage.id, partConcResults[0].shortage.id);
    }
    assert.strictEqual(
      await prisma.inventoryReservation.count({
        where: { workspaceId: tenantA.workspace.id, orderItemId: oiPartConc.id },
      }),
      1
    );
    assert.strictEqual(
      await prisma.inventoryShortage.count({
        where: { workspaceId: tenantA.workspace.id, orderItemId: oiPartConc.id },
      }),
      1
    );

    // B4: Repeated concurrent batch reservation requests, recovery, mismatch 409, and deterministic mid-batch rollback
    const varB4Stock = await createProductVariant(ctxA, {
      productId: prodOptA.id,
      internalSku: `B4-STOCK-${runId}`,
    });
    manifest.variants.push(varB4Stock.id);
    await importOpeningStock(ctxA, {
      productVariantId: varB4Stock.id,
      onHandQty: 30,
      idempotencyKey: `mov:open:${runId}:varB4Stock`,
    });

    for (let round = 0; round < 3; round += 1) {
      const oiBatchConc1 = await makeOrderItem(`BATCH-CONC-R${round}-1`, varB4Stock.id, 3);
      const oiBatchConc2 = await makeOrderItem(`BATCH-CONC-R${round}-2`, varZero.id, 2);
      const batchConcInput = {
        items: [
          {
            orderItemId: oiBatchConc1.id,
            requestedQty: 3,
            idempotencyKey: `res:${runId}:batchConc:r${round}:1`,
            shortageIdempotencyKey: `sh:${runId}:batchConc:r${round}:1`,
            sourceEventId: `evt:${runId}:batchConc:r${round}:1`,
          },
          {
            orderItemId: oiBatchConc2.id,
            requestedQty: 2,
            idempotencyKey: `res:${runId}:batchConc:r${round}:2`,
            shortageIdempotencyKey: `sh:${runId}:batchConc:r${round}:2`,
            sourceEventId: `evt:${runId}:batchConc:r${round}:2`,
          },
        ],
      };

      const batchResults = await Promise.all([
        reserveInventoryForOrderItemsBatch(ctxA, batchConcInput),
        reserveInventoryForOrderItemsBatch(ctxA, batchConcInput),
        reserveInventoryForOrderItemsBatch(ctxA, batchConcInput),
      ]);
      const freshBatchWinners = batchResults.filter((b) => b.results[0].idempotent === false);
      const idempBatchWinners = batchResults.filter((b) => b.results[0].idempotent === true);
      assert.strictEqual(freshBatchWinners.length, 1);
      assert.strictEqual(idempBatchWinners.length, 2);
      for (const b of batchResults) {
        assert.strictEqual(b.results.length, 2);
      }
      assert.strictEqual(
        await prisma.inventoryReservation.count({
          where: { workspaceId: tenantA.workspace.id, orderItemId: oiBatchConc1.id },
        }),
        1
      );
      assert.strictEqual(
        await prisma.inventoryShortage.count({
          where: { workspaceId: tenantA.workspace.id, orderItemId: oiBatchConc2.id },
        }),
        1
      );

      await assert.rejects(
        () =>
          reserveInventoryForOrderItemsBatch(ctxA, {
            items: [
              batchConcInput.items[0],
              { ...batchConcInput.items[1], requestedQty: 3 },
            ],
          }),
        (err) => err instanceof IdempotencyConflictError && err.statusCode === 409
      );
    }

    // B4 Deterministic mid-batch failure rollback (DomainValidationError & 409 IdempotencyConflictError):
    // Since reserveInventoryForOrderItemsBatch processes orderItemIds in ascending lexicographical order,
    // sort two newly created OrderItems so the lexicographically smaller ID writes first (reservation, movement,
    // balance, AuditLog) and the larger ID triggers mid-batch failure, proving complete atomic rollback.
    const oiMidA = await makeOrderItem("BATCH-MID-A", varB4Stock.id, 5);
    const oiMidB = await makeOrderItem("BATCH-MID-B", varB4Stock.id, 5);
    const [oiWriteFirst, oiFailSecond] =
      oiMidA.id < oiMidB.id ? [oiMidA, oiMidB] : [oiMidB, oiMidA];

    const b4BalBeforeMidFail1 = await getInventoryBalance(ctxA, { productVariantId: varB4Stock.id });
    const midAuditsBefore1 = await prisma.auditLog.count({
      where: {
        workspaceId: tenantA.workspace.id,
        resource: "InventoryReservation",
      },
    });
    const midFirstKey1 = `res:${runId}:b4MidFail1:first`;
    const midSecondKey1 = `res:${runId}:b4MidFail1:second`;
    await assert.rejects(
      () =>
        reserveInventoryForOrderItemsBatch(ctxA, {
          items: [
            { orderItemId: oiWriteFirst.id, requestedQty: 3, idempotencyKey: midFirstKey1 },
            { orderItemId: oiFailSecond.id, requestedQty: 6, idempotencyKey: midSecondKey1 },
          ],
        }),
      (err) => err instanceof DomainValidationError && err.reason === "EXCEEDS_ORDER_ITEM_QUANTITY"
    );
    assert.strictEqual(
      await prisma.inventoryReservation.count({
        where: { workspaceId: tenantA.workspace.id, orderItemId: { in: [oiWriteFirst.id, oiFailSecond.id] } },
      }),
      0,
      "Mid-batch DomainValidationError must roll back earlier item reservation cleanly"
    );
    assert.strictEqual(
      await prisma.inventoryMovement.count({
        where: { workspaceId: tenantA.workspace.id, idempotencyKey: { in: [midFirstKey1, midSecondKey1] } },
      }),
      0
    );
    assert.strictEqual(
      await prisma.auditLog.count({
        where: { workspaceId: tenantA.workspace.id, resource: "InventoryReservation" },
      }),
      midAuditsBefore1,
      "Mid-batch DomainValidationError must roll back earlier AuditLog write"
    );
    assert.strictEqual(
      (await getInventoryBalance(ctxA, { productVariantId: varB4Stock.id })).reservedQty,
      b4BalBeforeMidFail1.reservedQty
    );

    // Mid-batch Case 2: Item 1 reserves validly, Item 2 collides on idempotencyKey with mismatched payload (409)
    const oiSeedA = await makeOrderItem("BATCH-MID-SEED-A", varB4Stock.id, 5);
    const oiSeedB = await makeOrderItem("BATCH-MID-SEED-B", varB4Stock.id, 5);
    const [oiFreshFirst, oiConflictSecond] =
      oiSeedA.id < oiSeedB.id ? [oiSeedA, oiSeedB] : [oiSeedB, oiSeedA];
    await reserveInventoryForOrderItem(ctxA, {
      orderItemId: oiConflictSecond.id,
      requestedQty: 2,
      idempotencyKey: `res:${runId}:b4MidFail2:seedKey`,
    });

    const b4BalBeforeMidFail2 = await getInventoryBalance(ctxA, { productVariantId: varB4Stock.id });
    const midAuditsBefore2 = await prisma.auditLog.count({
      where: {
        workspaceId: tenantA.workspace.id,
        resource: "InventoryReservation",
      },
    });
    const midFreshKey2 = `res:${runId}:b4MidFail2:freshFirst`;
    await assert.rejects(
      () =>
        reserveInventoryForOrderItemsBatch(ctxA, {
          items: [
            { orderItemId: oiFreshFirst.id, requestedQty: 3, idempotencyKey: midFreshKey2 },
            {
              orderItemId: oiConflictSecond.id,
              requestedQty: 3,
              idempotencyKey: `res:${runId}:b4MidFail2:seedKey`,
            },
          ],
        }),
      (err) => err instanceof IdempotencyConflictError && err.statusCode === 409
    );
    assert.strictEqual(
      await prisma.inventoryReservation.count({
        where: { workspaceId: tenantA.workspace.id, orderItemId: oiFreshFirst.id },
      }),
      0,
      "Mid-batch 409 IdempotencyConflictError must roll back earlier item reservation cleanly"
    );
    assert.strictEqual(
      await prisma.inventoryMovement.count({
        where: { workspaceId: tenantA.workspace.id, idempotencyKey: midFreshKey2 },
      }),
      0
    );
    assert.strictEqual(
      await prisma.auditLog.count({
        where: { workspaceId: tenantA.workspace.id, resource: "InventoryReservation" },
      }),
      midAuditsBefore2,
      "Mid-batch 409 IdempotencyConflictError must roll back earlier AuditLog write"
    );
    assert.strictEqual(
      (await getInventoryBalance(ctxA, { productVariantId: varB4Stock.id })).reservedQty,
      b4BalBeforeMidFail2.reservedQty
    );

    assert.ok(observedPgCodes.length >= 4, "Captured F.8 PostgreSQL 23514 error diagnostics");
    assert.strictEqual((await reconcileInventoryBalance(ctxA, { productVariantId: varCum.id })).isReconciled, true);
    assert.strictEqual((await reconcileInventoryBalance(ctxA, { productVariantId: varOptOpen.id })).isReconciled, true);
    assert.strictEqual((await reconcileInventoryBalance(ctxA, { productVariantId: varOptRes.id })).isReconciled, true);
    assert.strictEqual((await reconcileInventoryBalance(ctxA, { productVariantId: varOptCanc.id })).isReconciled, true);
    assert.strictEqual((await reconcileInventoryBalance(ctxA, { productVariantId: varPartConc.id })).isReconciled, true);
    assert.strictEqual((await reconcileInventoryBalance(ctxA, { productVariantId: varB4Stock.id })).isReconciled, true);
  });
});
