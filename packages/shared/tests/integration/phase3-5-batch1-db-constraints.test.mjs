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
import {
  applyReturnQcDispositionMovementsInTx,
  applyReturnQcReversalMovementsInTx,
  ensureAndLockInventoryBalanceInTx,
  applyLockedBucketMovementInTx,
} from "../../../database/dist/services/inventory-ledger.service.js";
import { assertLiveSafetyPreflight, printLiveTestNotice } from "./safety-guard.mjs";

const { prisma, InvalidInventoryInvariantError } = dbModule;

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
const runId = `p35b1_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;

const manifest = {
  authUsers: [],
  users: [],
  workspaces: [],
};

function getPgCode(err) {
  return (
    err?.meta?.code ||
    err?.meta?.driverAdapterError?.cause?.code ||
    err?.cause?.code ||
    err?.code ||
    null
  );
}

function isPgViolation(err, expectedCode) {
  const code = getPgCode(err);
  if (code === expectedCode) return true;
  const msg = String(err?.message || "");
  if (msg.includes(expectedCode)) return true;
  if (expectedCode === "23503" && (code === "P2003" || /foreign key constraint/i.test(msg))) {
    return true;
  }
  if (
    expectedCode === "23514" &&
    (code === "P2004" || /does not reconcile|immutable|append-only|violates check constraint/i.test(msg))
  ) {
    return true;
  }
  return false;
}

function signInactivityCookie(authUserId, timestampMs = Date.now()) {
  const ts = String(timestampMs);
  const sig = crypto
    .createHmac("sha256", sessionInactivitySecret.trim())
    .update(`${ts}:${authUserId}`)
    .digest("hex");
  return `${ts}.${authUserId}.${sig}`;
}

async function mintLiveTenantContext(email, password, authUserId) {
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
  const { error: signInErr } = await ssrClient.auth.signInWithPassword({ email, password });
  assert.ifError(signInErr);
  const requestCookies = [
    ...[...cookieJar.entries()].map(([name, value]) => ({ name, value })),
    { name: "oms_last_active", value: signInactivityCookie(authUserId) },
  ];
  const authRes = await authenticateSessionTenantContext({ cookies: requestCookies });
  assert.ok(authRes?.tenantContext);
  return authRes.tenantContext;
}

async function seedWorkspaceFixture(suffix) {
  const supabaseAdmin = createClient(supabaseUrl, supabaseServiceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const email = `${runId}_${suffix}@oms-test.local`;
  const password = `TestPass!${crypto.randomBytes(8).toString("hex")}`;
  const { data: authData, error: authErr } = await supabaseAdmin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  assert.ifError(authErr);
  manifest.authUsers.push(authData.user.id);

  const user = await prisma.user.create({
    data: {
      authUserId: authData.user.id,
      fullName: `Phase 3.5 Test User ${suffix}`,
      email,
      role: "BUSINESS_OWNER",
      status: "ACTIVE",
    },
  });
  manifest.users.push(user.id);

  const workspace = await prisma.workspace.create({
    data: {
      name: `P35B1 WS ${suffix}`,
      ownerId: user.id,
    },
  });
  manifest.workspaces.push(workspace.id);

  const warehouse = await prisma.warehouse.create({
    data: {
      workspaceId: workspace.id,
      code: `WH_${suffix}`.toUpperCase(),
      name: `Warehouse ${suffix}`,
    },
  });

  const account = await prisma.marketplaceAccount.create({
    data: {
      workspaceId: workspace.id,
      channel: "AMAZON",
      externalSellerId: `seller_${runId}_${suffix}`,
      displayName: `Amazon ${suffix}`,
    },
  });

  const product = await prisma.product.create({
    data: {
      workspaceId: workspace.id,
      title: `Product ${suffix}`,
      status: "ACTIVE",
    },
  });

  const variant = await prisma.productVariant.create({
    data: {
      workspaceId: workspace.id,
      productId: product.id,
      internalSku: `SKU_${runId}_${suffix}`,
      title: `Variant ${suffix}`,
      mrp: new Prisma.Decimal("200.00"),
    },
  });

  const order1 = await prisma.order.create({
    data: {
      workspaceId: workspace.id,
      marketplaceAccountId: account.id,
      channel: "AMAZON",
      externalOrderId: `ORD1_${runId}_${suffix}`,
      paymentMethod: "PREPAID",
      subtotalAmount: new Prisma.Decimal("500.00"),
      totalAmount: new Prisma.Decimal("500.00"),
      orderedAt: new Date(),
    },
  });

  const order2 = await prisma.order.create({
    data: {
      workspaceId: workspace.id,
      marketplaceAccountId: account.id,
      channel: "AMAZON",
      externalOrderId: `ORD2_${runId}_${suffix}`,
      paymentMethod: "PREPAID",
      subtotalAmount: new Prisma.Decimal("300.00"),
      totalAmount: new Prisma.Decimal("300.00"),
      orderedAt: new Date(),
    },
  });

  const orderItem1 = await prisma.orderItem.create({
    data: {
      workspaceId: workspace.id,
      orderId: order1.id,
      productVariantId: variant.id,
      externalLineKey: "L1",
      externalSku: variant.internalSku,
      quantity: 3,
      unitPrice: new Prisma.Decimal("200.00"),
      lineTotal: new Prisma.Decimal("500.00"),
    },
  });

  const orderItem1b = await prisma.orderItem.create({
    data: {
      workspaceId: workspace.id,
      orderId: order1.id,
      productVariantId: variant.id,
      externalLineKey: "L1B",
      externalSku: variant.internalSku,
      quantity: 2,
      unitPrice: new Prisma.Decimal("100.00"),
      lineTotal: new Prisma.Decimal("200.00"),
    },
  });

  const orderItem2 = await prisma.orderItem.create({
    data: {
      workspaceId: workspace.id,
      orderId: order2.id,
      productVariantId: variant.id,
      externalLineKey: "L2",
      externalSku: variant.internalSku,
      quantity: 2,
      unitPrice: new Prisma.Decimal("150.00"),
      lineTotal: new Prisma.Decimal("300.00"),
    },
  });

  const returnReq1 = await prisma.returnRequest.create({
    data: {
      workspaceId: workspace.id,
      orderId: order1.id,
      returnNumber: `RET_${runId}_${suffix}_1`,
      returnType: "CUSTOMER_RETURN",
      status: "RECEIVED",
      idempotencyKey: `idem_ret_${runId}_${suffix}_1`,
      createdById: user.id,
    },
  });

  const returnItem1 = await prisma.returnItem.create({
    data: {
      workspaceId: workspace.id,
      returnRequestId: returnReq1.id,
      orderItemId: orderItem1.id,
      expectedQty: 2,
      receivedQty: 2,
    },
  });

  const tenantContext = await mintLiveTenantContext(email, password, authData.user.id);

  return {
    tenantContext,
    user,
    workspace,
    warehouse,
    account,
    product,
    variant,
    order1,
    order2,
    orderItem1,
    orderItem1b,
    orderItem2,
    returnReq1,
    returnItem1,
  };
}

after(async () => {
  if (manifest.workspaces.length > 0) {
    await prisma.$transaction(async (tx) => {
      // Scoped cleanup of immutable test rows ONLY inside ephemeral test workspaces
      await tx.$executeRawUnsafe(`ALTER TABLE "RefundItem" DISABLE TRIGGER "RefundItem_identity_immutable_trg"`);
      await tx.$executeRawUnsafe(`ALTER TABLE "RefundItem" DISABLE TRIGGER "RefundTransaction_recovery_reconcile_trg"`);
      await tx.$executeRawUnsafe(`ALTER TABLE "RefundTransaction" DISABLE TRIGGER "RefundTransaction_parent_recovery_reconcile_trg"`);
      await tx.$executeRawUnsafe(`ALTER TABLE "ReturnInspectionMovement" DISABLE TRIGGER "ReturnInspectionMovement_integrity_trg"`);
      await tx.$executeRawUnsafe(`ALTER TABLE "InventoryMovement" DISABLE TRIGGER "InventoryMovement_return_inspection_immutable_trg"`);

      const wsIds = manifest.workspaces;
      await tx.qCEvidence.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.returnInspectionDispatchAllocation.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.returnInspectionMovement.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.returnInspection.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.returnShipmentItem.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.returnShipment.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.refundItem.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.refundTransaction.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.returnItem.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.returnRequest.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.inventoryMovement.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.inventoryBalance.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.orderItem.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.order.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.productVariant.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.product.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.marketplaceAccount.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.warehouse.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.auditLog.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.workspace.deleteMany({ where: { id: { in: wsIds } } });

      await tx.$executeRawUnsafe(`ALTER TABLE "RefundItem" ENABLE TRIGGER "RefundItem_identity_immutable_trg"`);
      await tx.$executeRawUnsafe(`ALTER TABLE "RefundItem" ENABLE TRIGGER "RefundTransaction_recovery_reconcile_trg"`);
      await tx.$executeRawUnsafe(`ALTER TABLE "RefundTransaction" ENABLE TRIGGER "RefundTransaction_parent_recovery_reconcile_trg"`);
      await tx.$executeRawUnsafe(`ALTER TABLE "ReturnInspectionMovement" ENABLE TRIGGER "ReturnInspectionMovement_integrity_trg"`);
      await tx.$executeRawUnsafe(`ALTER TABLE "InventoryMovement" ENABLE TRIGGER "InventoryMovement_return_inspection_immutable_trg"`);
    });
  }
  if (manifest.users.length > 0) {
    await prisma.user.deleteMany({ where: { id: { in: manifest.users } } });
  }
  const supabaseAdmin = createClient(supabaseUrl, supabaseServiceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  for (const authId of manifest.authUsers) {
    await supabaseAdmin.auth.admin.deleteUser(authId);
  }
});

test("Phase 3.5 Batch 1 Live PostgreSQL — Composite Order/Workspace FKs, Triggers & Ledger", async (t) => {
  const wsA = await seedWorkspaceFixture("wsA");
  const wsB = await seedWorkspaceFixture("wsB");

  await t.test("B1/B3: RefundItem & RefundTransaction composite order/workspace FKs and ON DELETE RESTRICT", async () => {
    // 1. Valid same-order/same-workspace RefundTransaction + RefundItem (linked ReturnItem)
    const rtValid = await prisma.$transaction(async (tx) => {
      const rt = await tx.refundTransaction.create({
        data: {
          workspaceId: wsA.workspace.id,
          orderId: wsA.order1.id,
          returnRequestId: wsA.returnReq1.id,
          totalRefundAmount: new Prisma.Decimal("150.00"),
          idempotencyKey: `idem_rt_valid_${runId}`,
          createdById: wsA.user.id,
        },
      });
      await tx.refundItem.create({
        data: {
          workspaceId: wsA.workspace.id,
          orderId: wsA.order1.id,
          refundTransactionId: rt.id,
          orderItemId: wsA.orderItem1.id,
          returnItemId: wsA.returnItem1.id,
          quantity: 1,
          amount: new Prisma.Decimal("150.00"),
        },
      });
      return rt;
    });
    assert.ok(rtValid.id);

    // 2. Valid null returnItemId when RefundTransaction & OrderItem share (workspaceId, orderId)
    const rtNullRet = await prisma.$transaction(async (tx) => {
      const rt = await tx.refundTransaction.create({
        data: {
          workspaceId: wsA.workspace.id,
          orderId: wsA.order1.id,
          totalRefundAmount: new Prisma.Decimal("50.00"),
          idempotencyKey: `idem_rt_nullret_${runId}`,
        },
      });
      await tx.refundItem.create({
        data: {
          workspaceId: wsA.workspace.id,
          orderId: wsA.order1.id,
          refundTransactionId: rt.id,
          orderItemId: wsA.orderItem1.id,
          returnItemId: null,
          quantity: 1,
          amount: new Prisma.Decimal("50.00"),
        },
      });
      return rt;
    });
    assert.ok(rtNullRet.id);

    // 3. Same-workspace CROSS-ORDER OrderItem rejected by PostgreSQL composite FK
    await assert.rejects(
      () =>
        prisma.$transaction(async (tx) => {
          const rt = await tx.refundTransaction.create({
            data: {
              workspaceId: wsA.workspace.id,
              orderId: wsA.order1.id,
              totalRefundAmount: new Prisma.Decimal("100.00"),
              idempotencyKey: `idem_rt_crossorder_${runId}`,
            },
          });
          await tx.refundItem.create({
            data: {
              workspaceId: wsA.workspace.id,
              orderId: wsA.order1.id,
              refundTransactionId: rt.id,
              orderItemId: wsA.orderItem2.id, // belongs to order2!
              quantity: 1,
              amount: new Prisma.Decimal("100.00"),
            },
          });
        }),
      (err) => isPgViolation(err, "23503")
    );

    // 4. Mismatched ReturnItem/OrderItem (ReturnItem belongs to orderItem1, RefundItem has orderItem1b) rejected
    await assert.rejects(
      () =>
        prisma.$transaction(async (tx) => {
          const rt = await tx.refundTransaction.create({
            data: {
              workspaceId: wsA.workspace.id,
              orderId: wsA.order1.id,
              totalRefundAmount: new Prisma.Decimal("100.00"),
              idempotencyKey: `idem_rt_mismatch_ri_${runId}`,
            },
          });
          await tx.refundItem.create({
            data: {
              workspaceId: wsA.workspace.id,
              orderId: wsA.order1.id,
              refundTransactionId: rt.id,
              orderItemId: wsA.orderItem1b.id,
              returnItemId: wsA.returnItem1.id, // belongs to orderItem1!
              quantity: 1,
              amount: new Prisma.Decimal("100.00"),
            },
          });
        }),
      (err) => isPgViolation(err, "23503")
    );

    // 5. Cross-workspace OrderItem / ReturnItem / RefundTransaction rejected
    await assert.rejects(
      () =>
        prisma.$transaction(async (tx) => {
          const rt = await tx.refundTransaction.create({
            data: {
              workspaceId: wsA.workspace.id,
              orderId: wsA.order1.id,
              totalRefundAmount: new Prisma.Decimal("100.00"),
              idempotencyKey: `idem_rt_crossws_${runId}`,
            },
          });
          await tx.refundItem.create({
            data: {
              workspaceId: wsA.workspace.id,
              orderId: wsA.order1.id,
              refundTransactionId: rt.id,
              orderItemId: wsB.orderItem1.id, // wsB!
              quantity: 1,
              amount: new Prisma.Decimal("100.00"),
            },
          });
        }),
      (err) => isPgViolation(err, "23503")
    );

    // 6. Nonexistent parent rejected
    await assert.rejects(
      () =>
        prisma.refundTransaction.create({
          data: {
            workspaceId: wsA.workspace.id,
            orderId: "nonexistent_order",
            totalRefundAmount: new Prisma.Decimal("100.00"),
            idempotencyKey: `idem_rt_no_order_${runId}`,
          },
        }),
      (err) => isPgViolation(err, "23503")
    );

    // 7. ON DELETE RESTRICT on parent OrderItem
    await assert.rejects(
      () => prisma.orderItem.delete({ where: { id: wsA.orderItem1.id } }),
      (err) => isPgViolation(err, "23503")
    );
  });

  await t.test("B4: RefundItem immutability/no-delete + Deferred reconciliation + Concurrency", async () => {
    const rtRec = await prisma.$transaction(async (tx) => {
      const rt = await tx.refundTransaction.create({
        data: {
          workspaceId: wsA.workspace.id,
          orderId: wsA.order1.id,
          status: "COMPLETED",
          disputeStatus: "NONE",
          totalRefundAmount: new Prisma.Decimal("200.00"),
          idempotencyKey: `idem_rt_conc_${runId}`,
        },
      });
      await tx.refundItem.create({
        data: {
          workspaceId: wsA.workspace.id,
          orderId: wsA.order1.id,
          refundTransactionId: rt.id,
          orderItemId: wsA.orderItem1.id,
          quantity: 1,
          amount: new Prisma.Decimal("120.00"),
        },
      });
      await tx.refundItem.create({
        data: {
          workspaceId: wsA.workspace.id,
          orderId: wsA.order1.id,
          refundTransactionId: rt.id,
          orderItemId: wsA.orderItem1b.id,
          quantity: 1,
          amount: new Prisma.Decimal("80.00"),
        },
      });
      return rt;
    });

    const items = await prisma.refundItem.findMany({
      where: { refundTransactionId: rtRec.id },
      orderBy: { id: "asc" },
    });
    assert.strictEqual(items.length, 2);

    // 1. Reject DELETE on RefundItem even with recoveredAmount = 0
    await assert.rejects(
      () => prisma.refundItem.delete({ where: { id: items[0].id } }),
      (err) => isPgViolation(err, "23514")
    );

    // 2. Reject UPDATE to immutable quantity/amount/orderId on RefundItem
    await assert.rejects(
      () =>
        prisma.refundItem.update({
          where: { id: items[0].id },
          data: { quantity: 2 },
        }),
      (err) => isPgViolation(err, "23514")
    );

    // 3. Direct DB write bypassing service with mismatched totalRefundAmount rolls back at COMMIT
    await assert.rejects(
      () =>
        prisma.refundTransaction.create({
          data: {
            workspaceId: wsA.workspace.id,
            orderId: wsA.order1.id,
            totalRefundAmount: new Prisma.Decimal("99.00"), // no RefundItem!
            idempotencyKey: `idem_rt_mismatch_${runId}`,
          },
        }),
      (err) => isPgViolation(err, "23514")
    );

    // 4. Concurrent recovery updates against one parent serialize via deferred trigger without deadlock
    await prisma.$transaction(async (tx) => {
      await tx.refundItem.update({
        where: { id: items[0].id },
        data: { recoveredAmount: new Prisma.Decimal("50.00") },
      });
      await tx.refundTransaction.update({
        where: { id: rtRec.id },
        data: {
          disputeStatus: "PARTIALLY_RECOVERED",
          recoveredAmount: new Prisma.Decimal("50.00"),
        },
      });
    });

    // Racing parent update vs child recovery mismatch rolls back cleanly
    const [r1, r2] = await Promise.allSettled([
      prisma.$transaction(async (tx) => {
        await tx.refundItem.update({
          where: { id: items[1].id },
          data: { recoveredAmount: new Prisma.Decimal("30.00") },
        });
        await tx.refundTransaction.update({
          where: { id: rtRec.id },
          data: { recoveredAmount: new Prisma.Decimal("80.00") },
        });
      }),
      prisma.$transaction(async (tx) => {
        // Intentionally mismatched parent recoveredAmount without updating child
        await tx.refundTransaction.update({
          where: { id: rtRec.id },
          data: { recoveredAmount: new Prisma.Decimal("90.00") },
        });
      }),
    ]);
    assert.strictEqual(r1.status, "fulfilled");
    assert.strictEqual(r2.status, "rejected");

    // 5. Status x DisputeStatus matrix CHECK violation rejected
    await assert.rejects(
      () =>
        prisma.refundTransaction.update({
          where: { id: rtRec.id },
          data: { status: "FAILED", disputeStatus: "DISPUTED", disputedAmount: new Prisma.Decimal("10.00") },
        }),
      (err) => isPgViolation(err, "23514")
    );
  });

  await t.test("ReturnInspectionMovement provenance, triggers & §5.3 replenishment trap against live PG", async () => {
    const ctx = wsA.tenantContext;

    // 1. Seed opening stock 10 -> RESTOCK 2 -> consume 2 -> receipt 5 -> verify reversal fails 409
    const { inspId, origMovId } = await prisma.$transaction(async (tx) => {
      let bal = await ensureAndLockInventoryBalanceInTx(
        tx,
        wsA.workspace.id,
        wsA.warehouse.id,
        wsA.variant.id
      );
      const open = await applyLockedBucketMovementInTx(tx, ctx, bal, {
        warehouseId: wsA.warehouse.id,
        productVariantId: wsA.variant.id,
        stockBucket: "ON_HAND",
        qtyDelta: 10,
        sourceEventType: "OPENING_STOCK",
        sourceEntityType: "OpeningStock",
        sourceEntityId: `open_${runId}`,
        sourceEventId: `open_ev_${runId}`,
        idempotencyKey: `idem_open_${runId}`,
      });
      bal = open.balance;

      const insp = await tx.returnInspection.create({
        data: {
          workspaceId: wsA.workspace.id,
          returnItemId: wsA.returnItem1.id,
          warehouseId: wsA.warehouse.id,
          productVariantId: wsA.variant.id,
          disposition: "RESTOCK",
          inspectedQty: 2,
          costAttributionSource: "FALLBACK_ESTIMATED_COST",
          idempotencyKey: `idem_insp_${runId}`,
          inspectedById: wsA.user.id,
        },
      });

      const restock = await applyReturnQcDispositionMovementsInTx(tx, ctx, bal, {
        warehouseId: wsA.warehouse.id,
        productVariantId: wsA.variant.id,
        returnInspectionId: insp.id,
        disposition: "RESTOCK",
        qty: 2,
        idempotencyKey: `idem_insp_mov_${runId}`,
      });
      bal = restock.balance;

      await tx.returnInspectionMovement.create({
        data: {
          workspaceId: wsA.workspace.id,
          returnInspectionId: insp.id,
          inventoryMovementId: restock.movements[0].id,
          movementRole: "ORIGINAL",
        },
      });

      const disp = await applyLockedBucketMovementInTx(tx, ctx, bal, {
        warehouseId: wsA.warehouse.id,
        productVariantId: wsA.variant.id,
        stockBucket: "ON_HAND",
        qtyDelta: -2,
        sourceEventType: "SHIPMENT_DISPATCH",
        sourceEntityType: "Shipment",
        sourceEntityId: `ship_${runId}`,
        sourceEventId: `ship_ev_${runId}`,
        idempotencyKey: `idem_disp_${runId}`,
      });
      bal = disp.balance;

      await applyLockedBucketMovementInTx(tx, ctx, bal, {
        warehouseId: wsA.warehouse.id,
        productVariantId: wsA.variant.id,
        stockBucket: "ON_HAND",
        qtyDelta: 5,
        sourceEventType: "STOCK_RECEIPT",
        sourceEntityType: "Receipt",
        sourceEntityId: `rcpt_${runId}`,
        sourceEventId: `rcpt_ev_${runId}`,
        idempotencyKey: `idem_rcpt_${runId}`,
      });

      return { inspId: insp.id, origMovId: restock.movements[0].id };
    });

    // Reversal must fail with INSPECTION_REVERSAL_STOCK_CONSUMED (Replenishment Trap!)
    await assert.rejects(
      () =>
        prisma.$transaction(async (tx) => {
          const bal = await ensureAndLockInventoryBalanceInTx(
            tx,
            wsA.workspace.id,
            wsA.warehouse.id,
            wsA.variant.id
          );
          const origMov = await tx.inventoryMovement.findUniqueOrThrow({ where: { id: origMovId } });
          await applyReturnQcReversalMovementsInTx(tx, ctx, bal, {
            returnInspectionId: inspId,
            disposition: "RESTOCK",
            inspectedQty: 2,
            originalMovements: [origMov],
            idempotencyKey: `idem_rev_trap_${runId}`,
          });
        }),
      (err) => err instanceof InvalidInventoryInvariantError && err.reason === "INSPECTION_REVERSAL_STOCK_CONSUMED"
    );

    // 2. ReturnInspectionMovement triggers reject UPDATE/DELETE on link and referenced InventoryMovement
    await assert.rejects(
      () =>
        prisma.returnInspectionMovement.deleteMany({
          where: { returnInspectionId: inspId },
        }),
      (err) => isPgViolation(err, "23514")
    );
    await assert.rejects(
      () =>
        prisma.inventoryMovement.update({
          where: { id: origMovId },
          data: { notes: "tamper" },
        }),
      (err) => isPgViolation(err, "23514")
    );

    // 3. QCEvidence > 5 MB rejected by CHECK constraint
    await assert.rejects(
      () =>
        prisma.qCEvidence.create({
          data: {
            workspaceId: wsA.workspace.id,
            returnInspectionId: inspId,
            storageBucket: "oms-qc-evidence",
            storagePath: `${wsA.workspace.id}/${inspId}/too_big.jpg`,
            mimeType: "image/jpeg",
            fileSizeBytes: 5242881,
            sha256Hex: "0".repeat(64),
          },
        }),
      (err) => isPgViolation(err, "23514")
    );
  });
});
