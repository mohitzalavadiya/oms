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
  appendTransactionalAuditEvent,
  withIdempotency,
  createAuditLogIdempotencyResolver,
  IdempotencyConflictError,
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

const runId = `b2_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;

const manifest = {
  authUsers: [],
  users: [],
  workspaces: [],
  auditLogs: [],
  syncJobs: [],
  webhookEvents: [],
  reversalDispatchItems: [],
  dispatchItems: [],
  shipmentItems: [],
  shipments: [],
  reservations: [],
  shortages: [],
  movements: [],
  balances: [],
  orderItems: [],
  orders: [],
  listings: [],
  costHistories: [],
  variants: [],
  products: [],
  credentials: [],
  accounts: [],
  warehouses: [],
};

function getErrorCode(err) {
  return err?.meta?.code || err?.cause?.code || err?.code || null;
}

function isPgCheckViolation(err) {
  return (
    getErrorCode(err) === "23514" ||
    String(err?.message || "").includes("23514") ||
    /violates check constraint/i.test(String(err?.message || ""))
  );
}

function getConstraintName(err) {
  return (
    err?.meta?.driverAdapterError?.cause?.constraint?.name ||
    (Array.isArray(err?.meta?.target) ? err.meta.target.join(",") : err?.meta?.target) ||
    err?.message ||
    ""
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

async function cleanupManifestLeafFirst(supabaseAdmin) {
  if (manifest.auditLogs.length > 0) {
    await prisma.auditLog.deleteMany({ where: { id: { in: manifest.auditLogs } } });
  }
  if (manifest.workspaces.length > 0 || manifest.users.length > 0) {
    await prisma.auditLog.deleteMany({
      where: {
        OR: [
          ...(manifest.workspaces.length > 0 ? [{ workspaceId: { in: manifest.workspaces } }] : []),
          ...(manifest.users.length > 0 ? [{ actorId: { in: manifest.users } }] : []),
        ],
      },
    });
  }
  if (manifest.syncJobs.length > 0) {
    await prisma.marketplaceSyncJob.deleteMany({ where: { id: { in: manifest.syncJobs } } });
  }
  if (manifest.webhookEvents.length > 0) {
    await prisma.webhookEvent.deleteMany({ where: { id: { in: manifest.webhookEvents } } });
  }
  if (manifest.reversalDispatchItems.length > 0) {
    await prisma.shipmentDispatchItem.deleteMany({
      where: { id: { in: manifest.reversalDispatchItems } },
    });
  }
  if (manifest.dispatchItems.length > 0) {
    await prisma.shipmentDispatchItem.deleteMany({
      where: { id: { in: manifest.dispatchItems } },
    });
  }
  if (manifest.shipmentItems.length > 0) {
    await prisma.shipmentItem.deleteMany({ where: { id: { in: manifest.shipmentItems } } });
  }
  if (manifest.shipments.length > 0) {
    await prisma.shipment.deleteMany({ where: { id: { in: manifest.shipments } } });
  }
  if (manifest.reservations.length > 0) {
    await prisma.inventoryReservation.deleteMany({ where: { id: { in: manifest.reservations } } });
  }
  if (manifest.shortages.length > 0) {
    await prisma.inventoryShortage.deleteMany({ where: { id: { in: manifest.shortages } } });
  }
  if (manifest.movements.length > 0) {
    await prisma.inventoryMovement.deleteMany({ where: { id: { in: manifest.movements } } });
  }
  if (manifest.balances.length > 0) {
    await prisma.inventoryBalance.deleteMany({ where: { id: { in: manifest.balances } } });
  }
  if (manifest.orderItems.length > 0) {
    await prisma.orderItem.deleteMany({ where: { id: { in: manifest.orderItems } } });
  }
  if (manifest.orders.length > 0) {
    await prisma.order.deleteMany({ where: { id: { in: manifest.orders } } });
  }
  if (manifest.listings.length > 0) {
    await prisma.marketplaceListing.deleteMany({ where: { id: { in: manifest.listings } } });
  }
  if (manifest.costHistories.length > 0) {
    await prisma.productCostHistory.deleteMany({ where: { id: { in: manifest.costHistories } } });
  }
  if (manifest.variants.length > 0) {
    await prisma.productVariant.deleteMany({ where: { id: { in: manifest.variants } } });
  }
  if (manifest.products.length > 0) {
    await prisma.product.deleteMany({ where: { id: { in: manifest.products } } });
  }
  if (manifest.credentials.length > 0) {
    await prisma.marketplaceCredential.deleteMany({ where: { id: { in: manifest.credentials } } });
  }
  if (manifest.accounts.length > 0) {
    await prisma.marketplaceAccount.deleteMany({ where: { id: { in: manifest.accounts } } });
  }
  if (manifest.warehouses.length > 0) {
    await prisma.warehouse.deleteMany({ where: { id: { in: manifest.warehouses } } });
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
      // Ignore already-deleted auth user during emergency cleanup
    }
  }
}

test("Batch 2 Live PostgreSQL Constraints, Composite FKs, Partial Indexes & Audit Idempotency", async (t) => {
  const supabaseAdmin = createClient(supabaseUrl, supabaseServiceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  after(async () => {
    try {
      await cleanupManifestLeafFirst(supabaseAdmin);

      // Assert zero residual rows across created manifest IDs
      const residualChecks = [
        manifest.auditLogs.length ? await prisma.auditLog.count({ where: { id: { in: manifest.auditLogs } } }) : 0,
        manifest.syncJobs.length ? await prisma.marketplaceSyncJob.count({ where: { id: { in: manifest.syncJobs } } }) : 0,
        manifest.webhookEvents.length ? await prisma.webhookEvent.count({ where: { id: { in: manifest.webhookEvents } } }) : 0,
        [...manifest.dispatchItems, ...manifest.reversalDispatchItems].length
          ? await prisma.shipmentDispatchItem.count({
              where: { id: { in: [...manifest.dispatchItems, ...manifest.reversalDispatchItems] } },
            })
          : 0,
        manifest.shipmentItems.length ? await prisma.shipmentItem.count({ where: { id: { in: manifest.shipmentItems } } }) : 0,
        manifest.shipments.length ? await prisma.shipment.count({ where: { id: { in: manifest.shipments } } }) : 0,
        manifest.reservations.length ? await prisma.inventoryReservation.count({ where: { id: { in: manifest.reservations } } }) : 0,
        manifest.shortages.length ? await prisma.inventoryShortage.count({ where: { id: { in: manifest.shortages } } }) : 0,
        manifest.movements.length ? await prisma.inventoryMovement.count({ where: { id: { in: manifest.movements } } }) : 0,
        manifest.balances.length ? await prisma.inventoryBalance.count({ where: { id: { in: manifest.balances } } }) : 0,
        manifest.orderItems.length ? await prisma.orderItem.count({ where: { id: { in: manifest.orderItems } } }) : 0,
        manifest.orders.length ? await prisma.order.count({ where: { id: { in: manifest.orders } } }) : 0,
        manifest.listings.length ? await prisma.marketplaceListing.count({ where: { id: { in: manifest.listings } } }) : 0,
        manifest.costHistories.length ? await prisma.productCostHistory.count({ where: { id: { in: manifest.costHistories } } }) : 0,
        manifest.variants.length ? await prisma.productVariant.count({ where: { id: { in: manifest.variants } } }) : 0,
        manifest.products.length ? await prisma.product.count({ where: { id: { in: manifest.products } } }) : 0,
        manifest.credentials.length ? await prisma.marketplaceCredential.count({ where: { id: { in: manifest.credentials } } }) : 0,
        manifest.accounts.length ? await prisma.marketplaceAccount.count({ where: { id: { in: manifest.accounts } } }) : 0,
        manifest.warehouses.length ? await prisma.warehouse.count({ where: { id: { in: manifest.warehouses } } }) : 0,
        manifest.workspaces.length ? await prisma.workspace.count({ where: { id: { in: manifest.workspaces } } }) : 0,
        manifest.users.length ? await prisma.user.count({ where: { id: { in: manifest.users } } }) : 0,
      ];
      assert.deepStrictEqual(
        residualChecks,
        residualChecks.map(() => 0),
        "Every manifest-tracked test row across all 22 tables must be cleaned up to 0"
      );
    } finally {
      await prisma.$disconnect();
    }
  });

  // ---------------------------------------------------------------------------
  // Setup two isolated tenant workspaces + base graph in PostgreSQL
  // ---------------------------------------------------------------------------
  const password = `OmsTest!${crypto.randomBytes(8).toString("hex")}`;
  const emailA = `${runId}_owner_a@oms-dev.example.com`;
  const emailB = `${runId}_owner_b@oms-dev.example.com`;

  const { data: authDataA, error: authErrA } = await supabaseAdmin.auth.admin.createUser({
    email: emailA,
    password,
    email_confirm: true,
  });
  assert.ifError(authErrA);
  manifest.authUsers.push(authDataA.user.id);

  const userA = await prisma.user.create({
    data: {
      authUserId: authDataA.user.id,
      fullName: `Batch2 Owner A ${runId}`,
      email: emailA,
      role: "BUSINESS_OWNER",
      status: "ACTIVE",
    },
  });
  manifest.users.push(userA.id);

  const wsA = await prisma.workspace.create({
    data: { name: `WS A ${runId}`, ownerId: userA.id },
  });
  manifest.workspaces.push(wsA.id);

  const userB = await prisma.user.create({
    data: {
      authUserId: `auth_${runId}_b`,
      fullName: `Batch2 Owner B ${runId}`,
      email: emailB,
      role: "BUSINESS_OWNER",
      status: "ACTIVE",
    },
  });
  manifest.users.push(userB.id);

  const wsB = await prisma.workspace.create({
    data: { name: `WS B ${runId}`, ownerId: userB.id },
  });
  manifest.workspaces.push(wsB.id);

  const whA = await prisma.warehouse.create({
    data: { workspaceId: wsA.id, code: "WH-MAIN", name: "Surat Main Warehouse" },
  });
  manifest.warehouses.push(whA.id);

  const whB = await prisma.warehouse.create({
    data: { workspaceId: wsB.id, code: "WH-MAIN", name: "Ahmedabad Main Warehouse" },
  });
  manifest.warehouses.push(whB.id);

  const accA = await prisma.marketplaceAccount.create({
    data: {
      workspaceId: wsA.id,
      channel: "FLIPKART",
      displayName: "Flipkart Store A",
      externalSellerId: `fk_seller_a_${runId}`,
    },
  });
  manifest.accounts.push(accA.id);

  const accB = await prisma.marketplaceAccount.create({
    data: {
      workspaceId: wsB.id,
      channel: "FLIPKART",
      displayName: "Flipkart Store B",
      externalSellerId: `fk_seller_b_${runId}`,
    },
  });
  manifest.accounts.push(accB.id);

  const prodA = await prisma.product.create({
    data: {
      workspaceId: wsA.id,
      title: "Cotton Kurta A",
      gstRate: new Prisma.Decimal("5.00"),
      status: "ACTIVE",
    },
  });
  manifest.products.push(prodA.id);

  const prodB = await prisma.product.create({
    data: {
      workspaceId: wsB.id,
      title: "Silk Saree B",
      gstRate: new Prisma.Decimal("12.00"),
      status: "ACTIVE",
    },
  });
  manifest.products.push(prodB.id);

  const varA = await prisma.productVariant.create({
    data: { workspaceId: wsA.id, productId: prodA.id, internalSku: `SKU-A-${runId}` },
  });
  manifest.variants.push(varA.id);

  const varB = await prisma.productVariant.create({
    data: { workspaceId: wsB.id, productId: prodB.id, internalSku: `SKU-B-${runId}` },
  });
  manifest.variants.push(varB.id);

  const balA = await prisma.inventoryBalance.create({
    data: { workspaceId: wsA.id, warehouseId: whA.id, productVariantId: varA.id },
  });
  manifest.balances.push(balA.id);
  assert.strictEqual(balA.onHandQty, 0);
  assert.strictEqual(balA.damagedQty, 0);
  assert.strictEqual(balA.reservedQty, 0);
  assert.strictEqual(balA.safetyStockQty, 0);

  const orderA = await prisma.order.create({
    data: {
      workspaceId: wsA.id,
      marketplaceAccountId: accA.id,
      channel: "FLIPKART",
      externalOrderId: `FK-ORD-A-${runId}`,
      paymentMethod: "PREPAID",
      subtotalAmount: new Prisma.Decimal("500.00"),
      totalAmount: new Prisma.Decimal("500.00"),
      orderedAt: new Date("2026-12-01T08:00:00Z"),
    },
  });
  manifest.orders.push(orderA.id);

  const oiA = await prisma.orderItem.create({
    data: {
      workspaceId: wsA.id,
      orderId: orderA.id,
      productVariantId: varA.id,
      externalLineKey: "LINE-1",
      externalSku: `EXT-SKU-A-${runId}`,
      quantity: 5,
      unitPrice: new Prisma.Decimal("100.00"),
      lineTotal: new Prisma.Decimal("500.00"),
    },
  });
  manifest.orderItems.push(oiA.id);

  const oiUnmappedA = await prisma.orderItem.create({
    data: {
      workspaceId: wsA.id,
      orderId: orderA.id,
      productVariantId: null,
      externalLineKey: "LINE-UNMAPPED",
      externalSku: `EXT-UNMAPPED-${runId}`,
      quantity: 1,
      unitPrice: new Prisma.Decimal("100.00"),
      lineTotal: new Prisma.Decimal("100.00"),
    },
  });
  manifest.orderItems.push(oiUnmappedA.id);
  assert.strictEqual(oiUnmappedA.productVariantId, null);

  const shipA = await prisma.shipment.create({
    data: {
      workspaceId: wsA.id,
      orderId: orderA.id,
      warehouseId: whA.id,
      weightKg: new Prisma.Decimal("1.255"),
      lengthCm: new Prisma.Decimal("30.00"),
      widthCm: new Prisma.Decimal("20.00"),
      heightCm: new Prisma.Decimal("10.00"),
    },
  });
  manifest.shipments.push(shipA.id);

  const siA = await prisma.shipmentItem.create({
    data: {
      workspaceId: wsA.id,
      shipmentId: shipA.id,
      orderItemId: oiA.id,
      allocatedQty: 5,
      packedQty: 5,
      dispatchedQty: 4,
      handedOverQty: 4,
    },
  });
  manifest.shipmentItems.push(siA.id);

  const dispA = await prisma.shipmentDispatchItem.create({
    data: {
      workspaceId: wsA.id,
      shipmentId: shipA.id,
      shipmentItemId: siA.id,
      orderItemId: oiA.id,
      entryType: "DISPATCH",
      parentDispatchItemId: null,
      dispatchEventId: `disp_evt_${runId}`,
      dispatchSequence: 1,
      dispatchQty: 4,
      dispatchUnitCostSnapshot: new Prisma.Decimal("60.00"),
      reservationAllocationsJson: [{ allocationSeq: 0, attributedDispatchQty: 4 }],
      idempotencyKey: `sdi:${siA.id}:disp_evt_${runId}`,
    },
  });
  manifest.dispatchItems.push(dispA.id);

  const orderB = await prisma.order.create({
    data: {
      workspaceId: wsB.id,
      marketplaceAccountId: accB.id,
      channel: "FLIPKART",
      externalOrderId: `FK-ORD-B-${runId}`,
      paymentMethod: "COD",
      codCollectionStatus: "UNVERIFIED",
      subtotalAmount: new Prisma.Decimal("200.00"),
      totalAmount: new Prisma.Decimal("200.00"),
      orderedAt: new Date("2026-12-01T08:00:00Z"),
    },
  });
  manifest.orders.push(orderB.id);

  const oiB = await prisma.orderItem.create({
    data: {
      workspaceId: wsB.id,
      orderId: orderB.id,
      productVariantId: varB.id,
      externalLineKey: "LINE-B1",
      externalSku: `EXT-SKU-B-${runId}`,
      quantity: 2,
      unitPrice: new Prisma.Decimal("100.00"),
      lineTotal: new Prisma.Decimal("200.00"),
    },
  });
  manifest.orderItems.push(oiB.id);

  const shipB = await prisma.shipment.create({
    data: { workspaceId: wsB.id, orderId: orderB.id, warehouseId: whB.id },
  });
  manifest.shipments.push(shipB.id);

  const siB = await prisma.shipmentItem.create({
    data: { workspaceId: wsB.id, shipmentId: shipB.id, orderItemId: oiB.id, allocatedQty: 2, packedQty: 2, dispatchedQty: 2 },
  });
  manifest.shipmentItems.push(siB.id);

  const dispB = await prisma.shipmentDispatchItem.create({
    data: {
      workspaceId: wsB.id,
      shipmentId: shipB.id,
      shipmentItemId: siB.id,
      orderItemId: oiB.id,
      entryType: "DISPATCH",
      parentDispatchItemId: null,
      dispatchEventId: `disp_evt_b_${runId}`,
      dispatchSequence: 1,
      dispatchQty: 2,
      dispatchUnitCostSnapshot: new Prisma.Decimal("50.00"),
      reservationAllocationsJson: [],
      idempotencyKey: `sdi:${siB.id}:disp_evt_b_${runId}`,
    },
  });
  manifest.dispatchItems.push(dispB.id);

  // ---------------------------------------------------------------------------
  await t.test("rejects cross-tenant composite FK & OPT-CFK inserts with PostgreSQL 23503 / P2003", async () => {
    await assert.rejects(
      () =>
        prisma.productVariant.create({
          data: { workspaceId: wsA.id, productId: prodB.id, internalSku: `CROSS-${runId}` },
        }),
      (err) => getErrorCode(err) === "P2003" || getErrorCode(err) === "23503"
    );

    await assert.rejects(
      () =>
        prisma.marketplaceCredential.create({
          data: {
            workspaceId: wsA.id,
            marketplaceAccountId: accB.id,
            version: 1,
            encryptedPayload: "cipher-cross",
          },
        }),
      (err) => getErrorCode(err) === "P2003" || getErrorCode(err) === "23503"
    );

    await assert.rejects(
      () =>
        prisma.orderItem.create({
          data: {
            workspaceId: wsA.id,
            orderId: orderA.id,
            productVariantId: varB.id,
            externalLineKey: `CROSS-LINE-${runId}`,
            externalSku: "CROSS-SKU",
            quantity: 1,
            unitPrice: new Prisma.Decimal("10.00"),
            lineTotal: new Prisma.Decimal("10.00"),
          },
        }),
      (err) => getErrorCode(err) === "P2003" || getErrorCode(err) === "23503"
    );

    await assert.rejects(
      () =>
        prisma.inventoryBalance.create({
          data: { workspaceId: wsA.id, warehouseId: whA.id, productVariantId: varB.id },
        }),
      (err) => getErrorCode(err) === "P2003" || getErrorCode(err) === "23503"
    );

    await assert.rejects(
      () =>
        prisma.shipmentDispatchItem.create({
          data: {
            workspaceId: wsA.id,
            shipmentId: shipA.id,
            shipmentItemId: siA.id,
            orderItemId: oiA.id,
            entryType: "REVERSAL",
            parentDispatchItemId: dispB.id,
            dispatchEventId: `rev_cross_${runId}`,
            dispatchSequence: 2,
            dispatchQty: 1,
            dispatchUnitCostSnapshot: new Prisma.Decimal("60.00"),
            reservationAllocationsJson: [],
            idempotencyKey: `sdi:rev:cross:${runId}`,
          },
        }),
      (err) => getErrorCode(err) === "P2003" || getErrorCode(err) === "23503"
    );

    // Valid same-workspace REVERSAL works cleanly and gets cleaned up leaf-first
    const revA = await prisma.shipmentDispatchItem.create({
      data: {
        workspaceId: wsA.id,
        shipmentId: shipA.id,
        shipmentItemId: siA.id,
        orderItemId: oiA.id,
        entryType: "REVERSAL",
        parentDispatchItemId: dispA.id,
        dispatchEventId: `rev_ok_${runId}`,
        dispatchSequence: 2,
        dispatchQty: 1,
        dispatchUnitCostSnapshot: new Prisma.Decimal("60.00"),
        reservationAllocationsJson: [{ parentDispatchItemId: dispA.id, reversedQty: 1 }],
        idempotencyKey: `sdi:rev:ok:${runId}`,
      },
    });
    manifest.reversalDispatchItems.push(revA.id);
  });

  // ---------------------------------------------------------------------------
  await t.test("enforces PostgreSQL 23514 CHECK constraints across inventory, shipments, dispatches, products, and webhooks", async () => {
    await assert.rejects(
      () =>
        prisma.$executeRaw`
          UPDATE "InventoryBalance" SET "damagedQty" = 5, "onHandQty" = 3 WHERE "id" = ${balA.id}
        `,
      isPgCheckViolation
    );

    await assert.rejects(
      () =>
        prisma.$executeRaw`
          INSERT INTO "InventoryMovement"
            ("id", "workspaceId", "warehouseId", "productVariantId", "stockBucket", "qtyDelta", "beforeQty", "afterQty", "sourceEventType", "sourceEntityType", "sourceEntityId", "sourceEventId", "idempotencyKey")
          VALUES
            (${`mov_bad_${runId}`}, ${wsA.id}, ${whA.id}, ${varA.id}, 'ON_HAND', 5, 0, 6, 'OPENING_STOCK', 'Batch', 'b1', 'e1', ${`mov_bad_key_${runId}`})
        `,
      isPgCheckViolation
    );

    await assert.rejects(
      () =>
        prisma.$executeRaw`
          UPDATE "ShipmentItem"
          SET "deliveredQty" = 2, "deliveryFailedQty" = 2, "rtoInitiatedQty" = 1, "handedOverQty" = 4
          WHERE "id" = ${siA.id}
        `,
      isPgCheckViolation
    );

    await assert.rejects(
      () =>
        prisma.$executeRaw`
          INSERT INTO "ShipmentDispatchItem"
            ("id", "workspaceId", "shipmentId", "shipmentItemId", "orderItemId", "entryType", "parentDispatchItemId", "dispatchEventId", "dispatchSequence", "dispatchQty", "dispatchUnitCostSnapshot", "reservationAllocationsJson", "idempotencyKey")
          VALUES
            (${`sdi_bad_${runId}`}, ${wsA.id}, ${shipA.id}, ${siA.id}, ${oiA.id}, 'REVERSAL', NULL, 'ev_bad', 99, 1, 10.00, '[]'::jsonb, ${`sdi_bad_k_${runId}`})
        `,
      isPgCheckViolation
    );

    await assert.rejects(
      () =>
        prisma.product.create({
          data: { workspaceId: wsA.id, title: "Bad GST", gstRate: new Prisma.Decimal("105.00") },
        }),
      isPgCheckViolation
    );

    await assert.rejects(
      () =>
        prisma.shipment.create({
          data: {
            workspaceId: wsA.id,
            orderId: orderA.id,
            warehouseId: whA.id,
            weightKg: new Prisma.Decimal("-0.500"),
          },
        }),
      isPgCheckViolation
    );

    await assert.rejects(
      () =>
        prisma.order.create({
          data: {
            workspaceId: wsA.id,
            marketplaceAccountId: accA.id,
            channel: "FLIPKART",
            externalOrderId: `FK-BAD-COD-${runId}`,
            paymentMethod: "PREPAID",
            codCollectionStatus: "COLLECTED",
            subtotalAmount: new Prisma.Decimal("100.00"),
            totalAmount: new Prisma.Decimal("100.00"),
            orderedAt: new Date("2026-12-01T08:00:00Z"),
          },
        }),
      isPgCheckViolation
    );

    const resA = await prisma.inventoryReservation.create({
      data: {
        workspaceId: wsA.id,
        orderItemId: oiA.id,
        inventoryBalanceId: balA.id,
        warehouseId: whA.id,
        productVariantId: varA.id,
        reservedQty: 3,
        releasedQty: 1,
        consumedQty: 1,
        idempotencyKey: `res:b2:${oiA.id}:1`,
      },
    });
    manifest.reservations.push(resA.id);

    await assert.rejects(
      () =>
        prisma.inventoryReservation.update({
          where: { id: resA.id },
          data: { consumedQty: 3 },
        }),
      isPgCheckViolation
    );

    const shortA = await prisma.inventoryShortage.create({
      data: {
        workspaceId: wsA.id,
        orderId: orderA.id,
        orderItemId: oiA.id,
        warehouseId: whA.id,
        productVariantId: varA.id,
        shortageQty: 2,
        resolvedQty: 1,
        status: "PARTIALLY_RESOLVED",
        idempotencyKey: `shortage:${oiA.id}`,
      },
    });
    manifest.shortages.push(shortA.id);

    await assert.rejects(
      () =>
        prisma.inventoryShortage.update({
          where: { id: shortA.id },
          data: { resolvedQty: 3 },
        }),
      isPgCheckViolation
    );

    await assert.rejects(
      () =>
        prisma.webhookEvent.create({
          data: {
            workspaceId: wsA.id,
            marketplaceAccountId: null,
            channel: "FLIPKART",
            eventType: "ORDER_CREATED",
            dedupKey: `unmerged:bad_${runId}`,
            resolutionStatus: "UNRESOLVED_NO_DEDUP",
            payloadJson: {},
          },
        }),
      isPgCheckViolation
    );
  });

  // ---------------------------------------------------------------------------
  await t.test("enforces all 6 partial unique indexes (PG 23505 / P2002) while permitting excluded states", async () => {
    // 1. MarketplaceCredential active_account_key
    const cred1 = await prisma.marketplaceCredential.create({
      data: {
        workspaceId: wsA.id,
        marketplaceAccountId: accA.id,
        version: 1,
        isActive: true,
        encryptedPayload: "cipher-v1",
      },
    });
    manifest.credentials.push(cred1.id);

    await assert.rejects(
      () =>
        prisma.marketplaceCredential.create({
          data: {
            workspaceId: wsA.id,
            marketplaceAccountId: accA.id,
            version: 2,
            isActive: true,
            encryptedPayload: "cipher-v2",
          },
        }),
      (err) => getErrorCode(err) === "P2002"
    );

    const cred2Inactive = await prisma.marketplaceCredential.create({
      data: {
        workspaceId: wsA.id,
        marketplaceAccountId: accA.id,
        version: 2,
        isActive: false,
        encryptedPayload: "cipher-v2-old",
      },
    });
    manifest.credentials.push(cred2Inactive.id);

    // 2. ProductCostHistory active_variant_cost_key
    const cost1 = await prisma.productCostHistory.create({
      data: {
        workspaceId: wsA.id,
        productVariantId: varA.id,
        costPrice: new Prisma.Decimal("60.00"),
        actorId: userA.id,
      },
    });
    manifest.costHistories.push(cost1.id);

    await assert.rejects(
      () =>
        prisma.productCostHistory.create({
          data: {
            workspaceId: wsA.id,
            productVariantId: varA.id,
            costPrice: new Prisma.Decimal("65.00"),
          },
        }),
      (err) => getErrorCode(err) === "P2002"
    );

    const costClosed = await prisma.productCostHistory.create({
      data: {
        workspaceId: wsA.id,
        productVariantId: varA.id,
        costPrice: new Prisma.Decimal("55.00"),
        effectiveFrom: new Date("2026-11-01T00:00:00Z"),
        effectiveTo: new Date("2026-11-30T23:59:59Z"),
      },
    });
    manifest.costHistories.push(costClosed.id);

    // 3. MarketplaceListing account_external_listing_key (allows multiple NULL externalListingId)
    const lstNull1 = await prisma.marketplaceListing.create({
      data: { workspaceId: wsA.id, marketplaceAccountId: accA.id, externalSku: `LSKU-N1-${runId}`, externalListingId: null },
    });
    const lstNull2 = await prisma.marketplaceListing.create({
      data: { workspaceId: wsA.id, marketplaceAccountId: accA.id, externalSku: `LSKU-N2-${runId}`, externalListingId: null },
    });
    const lstExt1 = await prisma.marketplaceListing.create({
      data: { workspaceId: wsA.id, marketplaceAccountId: accA.id, productVariantId: varA.id, externalSku: `LSKU-E1-${runId}`, externalListingId: `EXT-LST-${runId}` },
    });
    manifest.listings.push(lstNull1.id, lstNull2.id, lstExt1.id);

    await assert.rejects(
      () =>
        prisma.marketplaceListing.create({
          data: { workspaceId: wsA.id, marketplaceAccountId: accA.id, externalSku: `LSKU-E2-${runId}`, externalListingId: `EXT-LST-${runId}` },
        }),
      (err) => getErrorCode(err) === "P2002"
    );

    // 4. Shipment order_external_shipment_key (allows multiple NULL externalShipmentId)
    const shipNull = await prisma.shipment.create({
      data: { workspaceId: wsA.id, orderId: orderA.id, warehouseId: whA.id, externalShipmentId: null },
    });
    const shipExt1 = await prisma.shipment.create({
      data: { workspaceId: wsA.id, orderId: orderA.id, warehouseId: whA.id, externalShipmentId: `EXT-SHIP-${runId}` },
    });
    manifest.shipments.push(shipNull.id, shipExt1.id);

    await assert.rejects(
      () =>
        prisma.shipment.create({
          data: { workspaceId: wsA.id, orderId: orderA.id, warehouseId: whA.id, externalShipmentId: `EXT-SHIP-${runId}` },
        }),
      (err) => getErrorCode(err) === "P2002"
    );

    // 5. MarketplaceSyncJob_active_account_job_key (QUEUED/RUNNING excluded after COMPLETED)
    const job1 = await prisma.marketplaceSyncJob.create({
      data: { workspaceId: wsA.id, marketplaceAccountId: accA.id, jobType: "ORDER_SYNC", status: "QUEUED" },
    });
    const jobDone = await prisma.marketplaceSyncJob.create({
      data: { workspaceId: wsA.id, marketplaceAccountId: accA.id, jobType: "ORDER_SYNC", status: "COMPLETED" },
    });
    manifest.syncJobs.push(job1.id, jobDone.id);

    await assert.rejects(
      () =>
        prisma.marketplaceSyncJob.create({
          data: { workspaceId: wsA.id, marketplaceAccountId: accA.id, jobType: "ORDER_SYNC", status: "RUNNING" },
        }),
      (err) => {
        const targetText = getConstraintName(err);
        return (
          getErrorCode(err) === "P2002" &&
          (targetText.includes("MarketplaceSyncJob_active_account_job_key") ||
            (targetText.includes("marketplaceAccountId") && targetText.includes("jobType")))
        );
      }
    );

    // 6. WebhookEvent resolved_account_event_key + UNRESOLVED_NO_DEDUP allowed repeatedly
    const whUnres1 = await prisma.webhookEvent.create({
      data: {
        channel: "FLIPKART",
        eventType: "ORDER_CREATED",
        externalEventId: `evt_${runId}`,
        dedupKey: `unmerged:${runId}_1`,
        resolutionStatus: "UNRESOLVED_NO_DEDUP",
        payloadJson: { raw: 1 },
      },
    });
    const whUnres2 = await prisma.webhookEvent.create({
      data: {
        channel: "FLIPKART",
        eventType: "ORDER_CREATED",
        externalEventId: `evt_${runId}`,
        dedupKey: `unmerged:${runId}_2`,
        resolutionStatus: "UNRESOLVED_NO_DEDUP",
        payloadJson: { raw: 2 },
      },
    });
    const whRes = await prisma.webhookEvent.create({
      data: {
        workspaceId: wsA.id,
        marketplaceAccountId: accA.id,
        channel: "FLIPKART",
        eventType: "ORDER_CREATED",
        externalEventId: `evt_${runId}`,
        dedupKey: `resolved:${accA.id}:evt_${runId}:1`,
        resolutionStatus: "RESOLVED",
        payloadJson: { ok: true },
      },
    });
    manifest.webhookEvents.push(whUnres1.id, whUnres2.id, whRes.id);

    await assert.rejects(
      () =>
        prisma.webhookEvent.create({
          data: {
            workspaceId: wsA.id,
            marketplaceAccountId: accA.id,
            channel: "FLIPKART",
            eventType: "ORDER_CREATED",
            externalEventId: `evt_${runId}`,
            dedupKey: `resolved:${accA.id}:evt_${runId}:2`,
            resolutionStatus: "RESOLVED",
            payloadJson: { ok: true },
          },
        }),
      (err) => getErrorCode(err) === "P2002"
    );
  });

  // ---------------------------------------------------------------------------
  await t.test("proves live AuditLog.idempotencyKey P2002 rollback, outside-tx typed recovery, 409 conflict, and Option B targetAuditLogId index", async () => {
    const supabaseAnon = createClient(supabaseUrl, supabaseAnonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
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
    const { data: signInData, error: signInErr } = await ssrClient.auth.signInWithPassword({
      email: emailA,
      password,
    });
    assert.ifError(signInErr);
    assert.ok(signInData.session);

    const requestCookies = [
      ...[...cookieJar.entries()].map(([name, value]) => ({ name, value })),
      { name: "oms_last_active", value: signInactivityCookie(authDataA.user.id) },
    ];
    const authRes = await authenticateSessionTenantContext({ cookies: requestCookies });
    const tenantContext = authRes.tenantContext;
    await supabaseAnon.auth.signOut({ scope: "local" }).catch(() => {});

    const idempotencyKey = `deliv:success:${wsA.id}:${dispA.id}:IN_TRANSIT:${runId}`;
    const resolver = createAuditLogIdempotencyResolver({
      findExistingOutsideTx: (expected) =>
        prisma.auditLog.findUnique({ where: { idempotencyKey: expected.idempotencyKey } }),
    });

    const firstExec = await withIdempotency({
      expected: {
        workspaceId: wsA.id,
        action: "DELIVERY_CONFIRMED",
        resource: "ShipmentDispatchItem",
        resourceId: dispA.id,
        idempotencyKey,
        metadata: { qtyDelta: 2, shipmentItemId: siA.id },
      },
      resolver,
      executeTransaction: () =>
        prisma.$transaction(async (tx) => {
          await tx.shipmentItem.update({
            where: { id: siA.id },
            data: { deliveredQty: { increment: 2 } },
          });
          return await appendTransactionalAuditEvent(tx, {
            context: tenantContext,
            action: "DELIVERY_CONFIRMED",
            resource: "ShipmentDispatchItem",
            resourceId: dispA.id,
            idempotencyKey,
            requireIdempotencyKey: true,
            metadata: { qtyDelta: 2, shipmentItemId: siA.id },
          });
        }),
    });

    assert.strictEqual(firstExec.idempotent, false);
    manifest.auditLogs.push(firstExec.record.id);

    let afterFirst = await prisma.shipmentItem.findUnique({ where: { id: siA.id } });
    assert.strictEqual(afterFirst.deliveredQty, 2);

    // Replay identical request -> P2002 inside $transaction rolls back increment, recovers outside tx
    const replayExec = await withIdempotency({
      expected: {
        workspaceId: wsA.id,
        action: "DELIVERY_CONFIRMED",
        resource: "ShipmentDispatchItem",
        resourceId: dispA.id,
        idempotencyKey,
        metadata: { qtyDelta: 2, shipmentItemId: siA.id },
      },
      resolver,
      executeTransaction: () =>
        prisma.$transaction(async (tx) => {
          await tx.shipmentItem.update({
            where: { id: siA.id },
            data: { deliveredQty: { increment: 2 } },
          });
          return await appendTransactionalAuditEvent(tx, {
            context: tenantContext,
            action: "DELIVERY_CONFIRMED",
            resource: "ShipmentDispatchItem",
            resourceId: dispA.id,
            idempotencyKey,
            requireIdempotencyKey: true,
            metadata: { qtyDelta: 2, shipmentItemId: siA.id },
          });
        }),
    });

    assert.strictEqual(replayExec.idempotent, true);
    assert.strictEqual(replayExec.record.id, firstExec.record.id);

    const afterReplay = await prisma.shipmentItem.findUnique({ where: { id: siA.id } });
    assert.strictEqual(afterReplay.deliveredQty, 2, "Rolled-back replay must not double-increment deliveredQty");

    // Reuse same key with altered payload -> rolls back increment and throws 409 IdempotencyConflictError
    await assert.rejects(
      () =>
        withIdempotency({
          expected: {
            workspaceId: wsA.id,
            action: "DELIVERY_CONFIRMED",
            resource: "ShipmentDispatchItem",
            resourceId: dispA.id,
            idempotencyKey,
            metadata: { qtyDelta: 1, shipmentItemId: siA.id },
          },
          resolver,
          executeTransaction: () =>
            prisma.$transaction(async (tx) => {
              await tx.shipmentItem.update({
                where: { id: siA.id },
                data: { deliveredQty: { increment: 1 } },
              });
              return await appendTransactionalAuditEvent(tx, {
                context: tenantContext,
                action: "DELIVERY_CONFIRMED",
                resource: "ShipmentDispatchItem",
                resourceId: dispA.id,
                idempotencyKey,
                requireIdempotencyKey: true,
                metadata: { qtyDelta: 1, shipmentItemId: siA.id },
              });
            }),
        }),
      (err) => err instanceof IdempotencyConflictError && err.statusCode === 409
    );

    const afterConflict = await prisma.shipmentItem.findUnique({ where: { id: siA.id } });
    assert.strictEqual(afterConflict.deliveredQty, 2, "409 conflict tx must roll back cleanly");

    // Insert DELIVERY_CORRECTED and CARRIER_HANDOVER_CORRECTED events and query via Option B metadata expression
    const delivCorr = await prisma.$transaction((tx) =>
      appendTransactionalAuditEvent(tx, {
        context: tenantContext,
        action: "DELIVERY_CORRECTED",
        resource: "ShipmentDispatchItem",
        resourceId: dispA.id,
        idempotencyKey: `deliv:corr:${wsA.id}:${dispA.id}:${firstExec.record.id}:${runId}`,
        requireIdempotencyKey: true,
        metadata: {
          targetAuditLogId: firstExec.record.id,
          qtyDelta: 1,
          correctionDestination: "CARRIER_IN_TRANSIT",
        },
      })
    );
    const handoverCorr = await prisma.$transaction((tx) =>
      appendTransactionalAuditEvent(tx, {
        context: tenantContext,
        action: "CARRIER_HANDOVER_CORRECTED",
        resource: "ShipmentDispatchItem",
        resourceId: dispA.id,
        idempotencyKey: `handover:corr:${wsA.id}:${dispA.id}:${firstExec.record.id}:${runId}`,
        requireIdempotencyKey: true,
        metadata: {
          targetAuditLogId: firstExec.record.id,
          qtyDelta: -1,
        },
      })
    );
    manifest.auditLogs.push(delivCorr.id, handoverCorr.id);

    const indexedTargets = await prisma.$queryRaw`
      SELECT "id", "action"
      FROM "AuditLog"
      WHERE "action" IN ('DELIVERY_CORRECTED', 'CARRIER_HANDOVER_CORRECTED')
        AND ("metadata"->>'targetAuditLogId') = ${firstExec.record.id}
      ORDER BY "action" ASC
    `;
    assert.strictEqual(indexedTargets.length, 2);
  });
});
