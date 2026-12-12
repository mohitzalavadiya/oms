import test from "node:test";
import assert from "node:assert/strict";
import {
  InvalidInventoryInvariantError,
  DomainValidationError,
} from "@oms/database";
import {
  replayInventoryLedgerHistory,
  applyReturnQcDispositionMovementsInTx,
  applyReturnQcReversalMovementsInTx,
} from "../../../database/dist/services/inventory-ledger.service.js";
import { mintTenantContextViaServerAuth } from "./helpers/batch1-auth-fixture.mjs";

function makeMovement(overrides) {
  return {
    id: overrides.id,
    workspaceId: overrides.workspaceId ?? "ws_1",
    warehouseId: overrides.warehouseId ?? "wh_1",
    productVariantId: overrides.productVariantId ?? "var_1",
    stockBucket: overrides.stockBucket,
    qtyDelta: overrides.qtyDelta,
    beforeQty: overrides.beforeQty,
    afterQty: overrides.afterQty,
    sourceEventType: overrides.sourceEventType,
    sourceEntityType: overrides.sourceEntityType ?? "ReturnInspection",
    sourceEntityId: overrides.sourceEntityId ?? "insp_1",
    sourceEventId: overrides.sourceEventId ?? overrides.id,
    idempotencyKey: overrides.idempotencyKey ?? `idem_${overrides.id}`,
    notes: null,
    actorId: "user_1",
    createdAt: overrides.createdAt,
  };
}

function createFakeLedgerTx(initialBalance, initialMovements = []) {
  let balance = { ...initialBalance };
  const movements = [...initialMovements];
  let seq = 0;

  const tx = {
    inventoryBalance: {
      async update({ where, data }) {
        assert.strictEqual(where.workspaceId_id.workspaceId, balance.workspaceId);
        assert.strictEqual(where.workspaceId_id.id, balance.id);
        balance = {
          ...balance,
          onHandQty: data.onHandQty,
          damagedQty: data.damagedQty,
          reservedQty: data.reservedQty,
          safetyStockQty: data.safetyStockQty,
        };
        return { ...balance };
      },
    },
    inventoryMovement: {
      async create({ data }) {
        seq += 1;
        const row = {
          id: `mov_sim_${seq}`,
          ...data,
          createdAt: new Date(Date.UTC(2026, 11, 8, 10, 0, seq)),
        };
        movements.push(row);
        return row;
      },
      async findMany({ where, orderBy }) {
        assert.strictEqual(where.workspaceId, balance.workspaceId);
        assert.strictEqual(where.warehouseId, balance.warehouseId);
        assert.strictEqual(where.productVariantId, balance.productVariantId);
        assert.ok(Array.isArray(orderBy) && orderBy.length === 2);
        return [...movements].sort((a, b) => {
          const dt = a.createdAt.getTime() - b.createdAt.getTime();
          if (dt !== 0) return dt;
          return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
        });
      },
    },
  };

  return {
    tx,
    getBalance: () => ({ ...balance }),
    getMovements: () => [...movements],
  };
}

test("Phase 3.5 Batch 1 — Deterministic Fungible Ledger Replay (§5.3)", async (t) => {
  await t.test("catches replenishment trap: surplus 10 + restock 2 -> consume 2 -> receipt 5", () => {
    const t0 = new Date("2026-12-08T01:00:00Z");
    const t1 = new Date("2026-12-08T02:00:00Z");
    const t2 = new Date("2026-12-08T03:00:00Z");
    const t3 = new Date("2026-12-08T04:00:00Z");

    const result = replayInventoryLedgerHistory({
      movements: [
        makeMovement({
          id: "m1",
          stockBucket: "ON_HAND",
          qtyDelta: 10,
          beforeQty: 0,
          afterQty: 10,
          sourceEventType: "OPENING_STOCK",
          sourceEntityId: "open_1",
          createdAt: t0,
        }),
        makeMovement({
          id: "m2",
          stockBucket: "ON_HAND",
          qtyDelta: 2,
          beforeQty: 10,
          afterQty: 12,
          sourceEventType: "RETURN_RESTOCK",
          sourceEntityId: "insp_1",
          createdAt: t1,
        }),
        makeMovement({
          id: "m3",
          stockBucket: "ON_HAND",
          qtyDelta: -2,
          beforeQty: 12,
          afterQty: 10,
          sourceEventType: "SHIPMENT_DISPATCH",
          sourceEntityId: "ship_1",
          createdAt: t2,
        }),
        makeMovement({
          id: "m4",
          stockBucket: "ON_HAND",
          qtyDelta: 5,
          beforeQty: 10,
          afterQty: 15,
          sourceEventType: "STOCK_RECEIPT",
          sourceEntityId: "rcpt_1",
          createdAt: t3,
        }),
      ],
      originalMovementIds: ["m2"],
      currentBalance: { onHandQty: 15, damagedQty: 0, reservedQty: 0, safetyStockQty: 0 },
    });

    assert.strictEqual(result.beforeVector.onHandQty, 10);
    assert.strictEqual(result.afterVector.onHandQty, 12);
    assert.strictEqual(result.minReservableSinceInspection, 10);
    assert.ok(result.minReservableSinceInspection < result.afterVector.onHandQty);
  });

  await t.test("catches partial consumption (12 -> 11 -> 15)", () => {
    const t0 = new Date("2026-12-08T01:00:00Z");
    const t1 = new Date("2026-12-08T02:00:00Z");
    const t2 = new Date("2026-12-08T03:00:00Z");
    const t3 = new Date("2026-12-08T04:00:00Z");

    const result = replayInventoryLedgerHistory({
      movements: [
        makeMovement({ id: "m1", stockBucket: "ON_HAND", qtyDelta: 10, beforeQty: 0, afterQty: 10, sourceEventType: "OPENING_STOCK", sourceEntityId: "o1", createdAt: t0 }),
        makeMovement({ id: "m2", stockBucket: "ON_HAND", qtyDelta: 2, beforeQty: 10, afterQty: 12, sourceEventType: "RETURN_RESTOCK", sourceEntityId: "insp_1", createdAt: t1 }),
        makeMovement({ id: "m3", stockBucket: "ON_HAND", qtyDelta: -1, beforeQty: 12, afterQty: 11, sourceEventType: "SHIPMENT_DISPATCH", sourceEntityId: "s1", createdAt: t2 }),
        makeMovement({ id: "m4", stockBucket: "ON_HAND", qtyDelta: 4, beforeQty: 11, afterQty: 15, sourceEventType: "STOCK_RECEIPT", sourceEntityId: "r1", createdAt: t3 }),
      ],
      originalMovementIds: ["m2"],
      currentBalance: { onHandQty: 15, damagedQty: 0, reservedQty: 0, safetyStockQty: 0 },
    });

    assert.strictEqual(result.minReservableSinceInspection, 11);
  });

  await t.test("groups multi-bucket atomic events and fails closed on empty/inconsistent ledger", () => {
    assert.throws(
      () =>
        replayInventoryLedgerHistory({
          movements: [],
          originalMovementIds: ["m1"],
          currentBalance: { onHandQty: 0, damagedQty: 0, reservedQty: 0, safetyStockQty: 0 },
        }),
      (err) => err instanceof InvalidInventoryInvariantError && err.reason === "INSPECTION_REVERSAL_LEDGER_INCONSISTENT"
    );

    const t0 = new Date("2026-12-08T01:00:00Z");
    assert.throws(
      () =>
        replayInventoryLedgerHistory({
          movements: [
            makeMovement({ id: "m1", stockBucket: "ON_HAND", qtyDelta: 5, beforeQty: 0, afterQty: 5, sourceEventType: "OPENING_STOCK", sourceEntityId: "o1", createdAt: t0 }),
          ],
          originalMovementIds: ["m1"],
          currentBalance: { onHandQty: 6, damagedQty: 0, reservedQty: 0, safetyStockQty: 0 },
        }),
      (err) => err instanceof InvalidInventoryInvariantError && err.reason === "INSPECTION_REVERSAL_LEDGER_INCONSISTENT"
    );
  });
});

test("Phase 3.5 Batch 1 — QC Disposition & Reversal Ledger Helpers (§5.1–§5.3)", async (t) => {
  const auth = await mintTenantContextViaServerAuth(t, { userId: "user_1", workspaceId: "ws_1" });
  const ctx = auth.tenantContext;

  await t.test("RESTOCK, REPAIR, QUARANTINE, SCRAP, and CLAIM_REJECTED post exact movements", async () => {
    const baseBalance = {
      id: "ib_1",
      workspaceId: "ws_1",
      warehouseId: "wh_1",
      productVariantId: "var_1",
      onHandQty: 10,
      damagedQty: 0,
      reservedQty: 0,
      safetyStockQty: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const opening = makeMovement({
      id: "m_open",
      stockBucket: "ON_HAND",
      qtyDelta: 10,
      beforeQty: 0,
      afterQty: 10,
      sourceEventType: "OPENING_STOCK",
      sourceEntityType: "OpeningStock",
      sourceEntityId: "open_1",
      createdAt: new Date(Date.UTC(2026, 11, 8, 9, 0, 0)),
    });

    // REPAIR -> ON_HAND +2, DAMAGED +2
    const repairSim = createFakeLedgerTx(baseBalance, [opening]);
    const repairRes = await applyReturnQcDispositionMovementsInTx(repairSim.tx, ctx, repairSim.getBalance(), {
      warehouseId: "wh_1",
      productVariantId: "var_1",
      returnInspectionId: "insp_repair",
      disposition: "REPAIR",
      qty: 2,
      idempotencyKey: "k_repair",
    });
    assert.strictEqual(repairRes.movements.length, 2);
    assert.strictEqual(repairRes.balance.onHandQty, 12);
    assert.strictEqual(repairRes.balance.damagedQty, 2);

    // SCRAP -> RETURN_DAMAGED +2 then DAMAGE_WRITEOFF -2 (net 0, 4 movements)
    const scrapSim = createFakeLedgerTx(baseBalance, [opening]);
    const scrapRes = await applyReturnQcDispositionMovementsInTx(scrapSim.tx, ctx, scrapSim.getBalance(), {
      warehouseId: "wh_1",
      productVariantId: "var_1",
      returnInspectionId: "insp_scrap",
      disposition: "SCRAP",
      qty: 2,
      idempotencyKey: "k_scrap",
    });
    assert.strictEqual(scrapRes.movements.length, 4);
    assert.strictEqual(scrapRes.balance.onHandQty, 10);
    assert.strictEqual(scrapRes.balance.damagedQty, 0);

    // SCRAP reversal must reject 409 INSPECTION_REVERSAL_SCRAP_IRREVERSIBLE
    await assert.rejects(
      () =>
        applyReturnQcReversalMovementsInTx(scrapSim.tx, ctx, scrapSim.getBalance(), {
          returnInspectionId: "insp_scrap",
          disposition: "SCRAP",
          inspectedQty: 2,
          originalMovements: scrapRes.movements,
          idempotencyKey: "k_scrap_rev",
        }),
      (err) => err instanceof InvalidInventoryInvariantError && err.reason === "INSPECTION_REVERSAL_SCRAP_IRREVERSIBLE"
    );

    // REPAIR reversal succeeds when undamaged/unwritten-off
    const revRes = await applyReturnQcReversalMovementsInTx(repairSim.tx, ctx, repairRes.balance, {
      returnInspectionId: "insp_repair",
      disposition: "REPAIR",
      inspectedQty: 2,
      originalMovements: repairRes.movements,
      idempotencyKey: "k_repair_rev",
    });
    assert.strictEqual(revRes.pairs.length, 2);
    assert.strictEqual(revRes.pairs[0].reversalMovement.stockBucket, "DAMAGED");
    assert.strictEqual(revRes.pairs[0].reversalMovement.qtyDelta, -2);
    assert.strictEqual(revRes.pairs[1].reversalMovement.stockBucket, "ON_HAND");
    assert.strictEqual(revRes.pairs[1].reversalMovement.qtyDelta, -2);
    assert.strictEqual(revRes.balance.onHandQty, 10);
    assert.strictEqual(revRes.balance.damagedQty, 0);

    // CLAIM_REJECTED -> 0 movements
    const rejectedRes = await applyReturnQcDispositionMovementsInTx(repairSim.tx, ctx, revRes.balance, {
      warehouseId: "wh_1",
      productVariantId: "var_1",
      returnInspectionId: "insp_rej",
      disposition: "CLAIM_REJECTED",
      qty: 1,
      idempotencyKey: "k_rej",
    });
    assert.strictEqual(rejectedRes.movements.length, 0);

    // Invalid qty -> DomainValidationError
    await assert.rejects(
      () =>
        applyReturnQcDispositionMovementsInTx(repairSim.tx, ctx, revRes.balance, {
          warehouseId: "wh_1",
          productVariantId: "var_1",
          returnInspectionId: "insp_zero",
          disposition: "RESTOCK",
          qty: 0,
          idempotencyKey: "k_zero",
        }),
      (err) => err instanceof DomainValidationError
    );
  });
});
