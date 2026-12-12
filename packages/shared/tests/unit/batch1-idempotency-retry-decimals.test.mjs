import test from "node:test";
import assert from "node:assert/strict";
import { Prisma } from "@prisma/client";
import {
  withIdempotency,
  createAuditLogIdempotencyResolver,
  createShipmentDispatchItemIdempotencyResolver,
  createInventoryMovementIdempotencyResolver,
  createInventoryReservationIdempotencyResolver,
  createMarketplaceSyncJobIdempotencyResolver,
  matchesDeclaredUniqueTarget,
  areCanonicalValuesEqual,
  IdempotencyConflictError,
  withSerializableRetry,
  computeBoundedRetryDelayMs,
  isRetryableTransactionError,
  toDecimal,
  roundMoneyInr,
  roundNonNegativeMoneyInr,
  roundSignedMoneyInr,
  addMoneyInr,
  subtractMoneyInr,
  sumMoneyInr,
  multiplyMoneyByQty,
  multiplySignedMoneyDelta,
  compareMoneyInr,
  formatMoneyInr,
  roundWeightKg,
  formatWeightKg,
  roundDimensionCm,
  formatDimensionCm,
  InvalidDecimalInputError,
} from "@oms/database";
import {
  strictUpdateBusinessProfileSchema,
  strictUpdateAccountProfileSchema,
  updateBusinessProfileSchema,
  updateAccountProfileSchema,
  transactionalAuditInputSchema,
  validateStrictDto,
  sanitizeKnownDto,
  assertNoForbiddenTenantFields,
  idempotencyKeyValidation,
  nonNegativeInrAmountValidation,
  signedInrAmountValidation,
} from "../../../shared/dist/index.js";

function makePrismaP2002(target, modelName) {
  const err = new Error(`Unique constraint failed on the fields: (${String(target)})`);
  err.code = "P2002";
  err.meta = modelName ? { target, modelName } : { target };
  return err;
}

function makeDriverAdapterP2002(fields, constraintName, modelName) {
  const err = new Error("Unique constraint failed via driver adapter");
  err.code = "P2002";
  err.meta = {
    ...(modelName ? { modelName } : {}),
    driverAdapterError: {
      cause: {
        constraint: {
          fields,
          name: constraintName,
        },
      },
    },
  };
  return err;
}

/**
 * Genuine stateful Postgres transaction harness enforcing `25P02` aborted-transaction
 * state and tracking any attempt to query while aborted.
 */
function createStatefulPgTxHarness(initialRows = []) {
  const committedRows = [...initialRows];
  const timeline = [];
  let txState = "IDLE";
  let queriesInsideAbortedTx = 0;

  async function runInTransaction(work) {
    const stagedRows = [...committedRows];
    txState = "ACTIVE";
    timeline.push("tx:start");

    const tx = {
      async insertAuditRow(row) {
        if (txState === "ABORTED") {
          queriesInsideAbortedTx += 1;
          throw Object.assign(
            new Error("current transaction is aborted, commands ignored until end of transaction block"),
            { code: "25P02" }
          );
        }
        const conflict = stagedRows.find((r) => r.idempotencyKey === row.idempotencyKey);
        if (conflict) {
          txState = "ABORTED";
          throw makePrismaP2002(["idempotencyKey"], "AuditLog");
        }
        const inserted = { id: `al_${stagedRows.length + 1}`, ...row };
        stagedRows.push(inserted);
        return inserted;
      },
      async queryInTx() {
        if (txState === "ABORTED") {
          queriesInsideAbortedTx += 1;
          throw Object.assign(
            new Error("current transaction is aborted, commands ignored until end of transaction block"),
            { code: "25P02" }
          );
        }
        return stagedRows.length;
      },
    };

    try {
      const result = await work(tx);
      committedRows.splice(0, committedRows.length, ...stagedRows);
      txState = "COMMITTED";
      timeline.push("tx:commit");
      return result;
    } catch (err) {
      txState = "ROLLED_BACK";
      timeline.push("tx:rollback");
      throw err;
    }
  }

  async function findCommittedOutsideTx(idempotencyKey) {
    if (txState === "ACTIVE" || txState === "ABORTED") {
      queriesInsideAbortedTx += 1;
      throw Object.assign(new Error("Attempted recovery lookup inside non-rolled-back transaction"), {
        code: "25P02",
      });
    }
    timeline.push(`lookup:${txState}`);
    return committedRows.find((r) => r.idempotencyKey === idempotencyKey) ?? null;
  }

  return {
    runInTransaction,
    findCommittedOutsideTx,
    timeline,
    getTxState: () => txState,
    getQueriesInsideAbortedTx: () => queriesInsideAbortedTx,
  };
}

test("Batch 1 Target-Aware Transactional Idempotency", async (t) => {
  await t.test("recovers idempotent AuditLog request OUTSIDE rolled-back tx when sanitized metadata & key match", async () => {
    const existingAudit = {
      id: "al_winning_1",
      workspaceId: "ws_1",
      action: "DELIVERY_CORRECTED",
      resource: "ShipmentDispatchItem",
      resourceId: "sdi_1",
      idempotencyKey: "deliv:corr:ws_1:sdi_1:al_orig:u1",
      metadata: {
        qtyDelta: 3,
        correctionDestination: "CARRIER_IN_TRANSIT",
        targetAuditLogId: "al_orig",
        adjustmentAmount: "125.5",
        clientSecret: "[REDACTED]",
        recordedAt: "2026-12-01T10:00:00.000Z",
      },
    };

    const harness = createStatefulPgTxHarness([existingAudit]);

    const expected = {
      workspaceId: "ws_1",
      action: "DELIVERY_CORRECTED",
      resource: "ShipmentDispatchItem",
      resourceId: "sdi_1",
      idempotencyKey: "deliv:corr:ws_1:sdi_1:al_orig:u1",
      metadata: {
        targetAuditLogId: "al_orig",
        correctionDestination: "CARRIER_IN_TRANSIT",
        qtyDelta: 3,
        adjustmentAmount: new Prisma.Decimal("125.50"),
        clientSecret: "raw-carrier-secret-from-retry",
        recordedAt: new Date("2026-12-01T10:00:00Z"),
        omittedUndefined: undefined,
      },
    };

    const resolver = createAuditLogIdempotencyResolver({
      async findExistingOutsideTx(req) {
        return harness.findCommittedOutsideTx(req.idempotencyKey);
      },
    });

    const result = await withIdempotency({
      expected,
      resolver,
      executeTransaction: () =>
        harness.runInTransaction(async (tx) => {
          return tx.insertAuditRow({
            workspaceId: expected.workspaceId,
            action: expected.action,
            resource: expected.resource,
            resourceId: expected.resourceId,
            idempotencyKey: expected.idempotencyKey,
            metadata: existingAudit.metadata,
          });
        }),
    });

    assert.strictEqual(harness.getQueriesInsideAbortedTx(), 0);
    assert.strictEqual(harness.getTxState(), "ROLLED_BACK");
    assert.deepStrictEqual(harness.timeline, ["tx:start", "tx:rollback", "lookup:ROLLED_BACK"]);
    assert.strictEqual(result.idempotent, true);
    assert.strictEqual(result.targetKind, "AUDIT_LOG");
    assert.strictEqual(result.record.id, "al_winning_1");
  });

  await t.test("rejects missing AuditLog.idempotencyKey, {} vs null, and mismatched logical/payload fields with 409 conflict", async () => {
    const baseRecord = {
      id: "al_1",
      workspaceId: "ws_1",
      action: "DELIVERY_CORRECTED",
      resource: "ShipmentDispatchItem",
      resourceId: "sdi_1",
      idempotencyKey: "deliv:corr:ws_1:sdi_1:al_orig:u1",
      metadata: { qtyDelta: 3, correctionDestination: "CARRIER_IN_TRANSIT" },
    };

    // Missing or null existing.idempotencyKey MUST NEVER silently pass equivalence
    for (const badExistingKey of [undefined, null, ""]) {
      const resolverMissingKey = createAuditLogIdempotencyResolver({
        async findExistingOutsideTx() {
          return { ...baseRecord, idempotencyKey: badExistingKey };
        },
      });
      await assert.rejects(
        () =>
          withIdempotency({
            expected: {
              workspaceId: "ws_1",
              action: "DELIVERY_CORRECTED",
              resource: "ShipmentDispatchItem",
              resourceId: "sdi_1",
              idempotencyKey: baseRecord.idempotencyKey,
              metadata: baseRecord.metadata,
            },
            resolver: resolverMissingKey,
            async executeTransaction() {
              throw makePrismaP2002("AuditLog_idempotencyKey_key", "AuditLog");
            },
          }),
        (err) => err instanceof IdempotencyConflictError && err.statusCode === 409,
        `Missing existing idempotencyKey (${String(badExistingKey)}) must conflict`
      );
    }

    // Empty object {} metadata MUST remain distinct from null/undefined metadata
    const resolverNullMeta = createAuditLogIdempotencyResolver({
      async findExistingOutsideTx() {
        return { ...baseRecord, metadata: null };
      },
    });
    await assert.rejects(
      () =>
        withIdempotency({
          expected: {
            workspaceId: "ws_1",
            action: "DELIVERY_CORRECTED",
            resource: "ShipmentDispatchItem",
            resourceId: "sdi_1",
            idempotencyKey: baseRecord.idempotencyKey,
            metadata: {},
          },
          resolver: resolverNullMeta,
          async executeTransaction() {
            throw makePrismaP2002(["idempotencyKey"], "AuditLog");
          },
        }),
      (err) => err instanceof IdempotencyConflictError && err.statusCode === 409
    );

    const resolver = createAuditLogIdempotencyResolver({
      async findExistingOutsideTx() {
        return baseRecord;
      },
    });

    const mismatchedRequests = [
      {
        label: "different workspaceId",
        expected: {
          workspaceId: "ws_2",
          action: "DELIVERY_CORRECTED",
          resource: "ShipmentDispatchItem",
          resourceId: "sdi_1",
          idempotencyKey: baseRecord.idempotencyKey,
          metadata: baseRecord.metadata,
        },
      },
      {
        label: "different action",
        expected: {
          workspaceId: "ws_1",
          action: "DELIVERY_CONFIRMED",
          resource: "ShipmentDispatchItem",
          resourceId: "sdi_1",
          idempotencyKey: baseRecord.idempotencyKey,
          metadata: baseRecord.metadata,
        },
      },
      {
        label: "different resource",
        expected: {
          workspaceId: "ws_1",
          action: "DELIVERY_CORRECTED",
          resource: "OrderItem",
          resourceId: "sdi_1",
          idempotencyKey: baseRecord.idempotencyKey,
          metadata: baseRecord.metadata,
        },
      },
      {
        label: "different resourceId",
        expected: {
          workspaceId: "ws_1",
          action: "DELIVERY_CORRECTED",
          resource: "ShipmentDispatchItem",
          resourceId: "sdi_2",
          idempotencyKey: baseRecord.idempotencyKey,
          metadata: baseRecord.metadata,
        },
      },
      {
        label: "different payload qtyDelta / correctionDestination",
        expected: {
          workspaceId: "ws_1",
          action: "DELIVERY_CORRECTED",
          resource: "ShipmentDispatchItem",
          resourceId: "sdi_1",
          idempotencyKey: baseRecord.idempotencyKey,
          metadata: { qtyDelta: 2, correctionDestination: "RTO_INITIATED" },
        },
      },
    ];

    for (const testCase of mismatchedRequests) {
      await assert.rejects(
        () =>
          withIdempotency({
            expected: testCase.expected,
            resolver,
            async executeTransaction() {
              throw makePrismaP2002("AuditLog_idempotencyKey_key", "AuditLog");
            },
          }),
        (err) =>
          err instanceof IdempotencyConflictError &&
          err.statusCode === 409 &&
          err.code === "IDEMPOTENCY_KEY_REUSE_CONFLICT",
        `Expected 409 conflict for ${testCase.label}`
      );
    }
  });

  await t.test("never accepts ambiguous bare column targets without exact modelName and blocks cross-table fallback", async () => {
    let lookupCalled = 0;
    const auditResolver = createAuditLogIdempotencyResolver({
      async findExistingOutsideTx() {
        lookupCalled += 1;
        return null;
      },
    });
    const dispatchResolver = createShipmentDispatchItemIdempotencyResolver({
      async findExistingOutsideTx(req) {
        return { ...req };
      },
    });
    const movementResolver = createInventoryMovementIdempotencyResolver({
      async findExistingOutsideTx(req) {
        return { ...req };
      },
    });
    const reservationResolver = createInventoryReservationIdempotencyResolver({
      async findExistingOutsideTx(req) {
        return { ...req };
      },
    });
    const syncJobResolver = createMarketplaceSyncJobIdempotencyResolver({
      async findExistingOutsideTx(req) {
        return { ...req };
      },
    });

    // CRITICAL: bare ["idempotencyKey"] or ["workspaceId", "idempotencyKey"] WITHOUT modelName
    // MUST return false so one table's constraint never masquerades as another!
    assert.strictEqual(
      matchesDeclaredUniqueTarget(makePrismaP2002(["idempotencyKey"]), auditResolver),
      false
    );
    assert.strictEqual(
      matchesDeclaredUniqueTarget(makePrismaP2002(["workspaceId", "idempotencyKey"]), dispatchResolver),
      false
    );
    assert.strictEqual(
      matchesDeclaredUniqueTarget(makePrismaP2002(["idempotencyKey"], "OtherModel"), auditResolver),
      false
    );

    // Table-qualified constraint names match strictly their own resolver even when modelName is omitted
    assert.strictEqual(
      matchesDeclaredUniqueTarget(makePrismaP2002("AuditLog_idempotencyKey_key"), auditResolver),
      true
    );
    assert.strictEqual(
      matchesDeclaredUniqueTarget(makePrismaP2002("AuditLog_idempotencyKey_key"), dispatchResolver),
      false
    );
    assert.strictEqual(
      matchesDeclaredUniqueTarget(
        makeDriverAdapterP2002(["idempotencyKey"], "AuditLog_idempotencyKey_key"),
        auditResolver
      ),
      true
    );
    assert.strictEqual(
      matchesDeclaredUniqueTarget(
        makeDriverAdapterP2002(["idempotencyKey"], "ShipmentDispatchItem_idempotencyKey_key"),
        auditResolver
      ),
      false
    );

    const unrelatedErrors = [
      makePrismaP2002(["shipmentItemId", "dispatchSequence"], "ShipmentDispatchItem"),
      makePrismaP2002(["orderId", "externalLineKey"], "OrderItem"),
      makePrismaP2002("ShipmentDispatchItem_idempotencyKey_key", "ShipmentDispatchItem"),
      makePrismaP2002(["idempotencyKey"], "ShipmentDispatchItem"),
      makePrismaP2002(["idempotencyKey"]), // missing modelName -> ambiguous -> must rethrow
      makePrismaP2002([], "AuditLog"),
    ];

    for (const err of unrelatedErrors) {
      await assert.rejects(
        () =>
          withIdempotency({
            expected: {
              workspaceId: "ws_1",
              action: "DELIVERY_CONFIRMED",
              resource: "ShipmentDispatchItem",
              resourceId: "sdi_1",
              idempotencyKey: "deliv:success:ws_1:sdi_1:IN_TRANSIT:evt_1",
              metadata: { qtyDelta: 1 },
            },
            resolver: auditResolver,
            async executeTransaction() {
              throw err;
            },
          }),
        (caught) => caught === err
      );
    }

    assert.strictEqual(lookupCalled, 0, "AuditLog resolver must never run on ambiguous/unrelated P2002");

    assert.strictEqual(
      matchesDeclaredUniqueTarget(
        makePrismaP2002(["workspaceId", "idempotencyKey"], "ShipmentDispatchItem"),
        dispatchResolver
      ),
      true
    );
    assert.strictEqual(
      matchesDeclaredUniqueTarget(
        makePrismaP2002(["idempotencyKey"], "AuditLog"),
        dispatchResolver
      ),
      false
    );
    assert.strictEqual(
      matchesDeclaredUniqueTarget(
        makePrismaP2002("InventoryMovement_workspaceId_idempotencyKey_key", "InventoryMovement"),
        movementResolver
      ),
      true
    );
    assert.strictEqual(
      matchesDeclaredUniqueTarget(
        makePrismaP2002("InventoryReservation_idempotencyKey_key", "InventoryReservation"),
        reservationResolver
      ),
      true
    );
    assert.strictEqual(
      matchesDeclaredUniqueTarget(
        makePrismaP2002("MarketplaceSyncJob_active_account_job_key", "MarketplaceSyncJob"),
        syncJobResolver
      ),
      true
    );

    const dispatchRes = await withIdempotency({
      expected: {
        workspaceId: "ws_1",
        shipmentItemId: "si_1",
        entryType: "DISPATCH",
        dispatchQty: 4,
        parentDispatchItemId: null,
        idempotencyKey: "sdi:si_1:evt_1",
        reservationAllocationsJson: [{ reservationId: "r1", qty: 4 }],
      },
      resolver: dispatchResolver,
      async executeTransaction() {
        throw makePrismaP2002(["workspaceId", "idempotencyKey"], "ShipmentDispatchItem");
      },
    });
    assert.strictEqual(dispatchRes.idempotent, true);
    assert.strictEqual(dispatchRes.targetKind, "SHIPMENT_DISPATCH_ITEM");
    assert.strictEqual(
      areCanonicalValuesEqual({ a: 1, b: [2, 3] }, { b: [2, 3], a: 1 }),
      true
    );
  });
});

test("Batch 1 Bounded Serializable Retry", async (t) => {
  await t.test("retries P2034, 40001, and 40P01 up to 3 attempts and succeeds", async () => {
    const transientErrors = [
      Object.assign(new Error("write conflict"), { code: "P2034" }),
      Object.assign(new Error("nested serialization failure"), { cause: { code: "40001" } }),
      Object.assign(new Error("meta deadlock"), { meta: { code: "40P01" } }),
    ];

    for (const transientErr of transientErrors) {
      let attempts = 0;
      const recordedDelays = [];
      const result = await withSerializableRetry(
        async (attempt) => {
          attempts = attempt;
          if (attempt < 3) {
            throw transientErr;
          }
          return "ok";
        },
        {
          randomFn: () => 0.5,
          sleepFn: async (ms) => {
            recordedDelays.push(ms);
          },
        }
      );

      assert.strictEqual(result, "ok");
      assert.strictEqual(attempts, 3);
      assert.deepStrictEqual(recordedDelays, [37, 62]);
    }
  });

  await t.test("stops after maximum 3 attempts when transient errors persist", async () => {
    let attempts = 0;
    const sleeps = [];
    const err = Object.assign(new Error("persistent deadlock"), { code: "40P01" });

    await assert.rejects(
      () =>
        withSerializableRetry(
          async (attempt) => {
            attempts = attempt;
            throw err;
          },
          {
            randomFn: () => 0,
            sleepFn: async (ms) => {
              sleeps.push(ms);
            },
          }
        ),
      (caught) => caught === err
    );

    assert.strictEqual(attempts, 3);
    assert.deepStrictEqual(sleeps, [25, 50]);

    await assert.rejects(
      () => withSerializableRetry(async () => "x", { maxAttempts: 4 }),
      RangeError
    );
  });

  await t.test("computes bounded / equal-style jitter intervals accurately (25-49ms and 50-74ms)", () => {
    assert.strictEqual(computeBoundedRetryDelayMs(2, () => 0), 25);
    assert.strictEqual(computeBoundedRetryDelayMs(2, () => 0.9999), 49);
    assert.strictEqual(computeBoundedRetryDelayMs(3, () => 0), 50);
    assert.strictEqual(computeBoundedRetryDelayMs(3, () => 0.9999), 74);
  });

  await t.test("never retries P2002, constraint violations, validation, or domain errors", async () => {
    const nonRetryables = [
      Object.assign(new Error("unique violation"), { code: "P2002" }),
      Object.assign(new Error("fk violation"), { code: "23503" }),
      Object.assign(new Error("check violation"), { code: "23514" }),
      new IdempotencyConflictError("AUDIT_LOG", "mismatch"),
      new Error("domain business rule failure"),
    ];

    for (const err of nonRetryables) {
      assert.strictEqual(isRetryableTransactionError(err), false);
      let attempts = 0;
      let sleeps = 0;
      await assert.rejects(
        () =>
          withSerializableRetry(
            async () => {
              attempts += 1;
              throw err;
            },
            {
              sleepFn: async () => {
                sleeps += 1;
              },
            }
          ),
        (caught) => caught === err
      );
      assert.strictEqual(attempts, 1);
      assert.strictEqual(sleeps, 0);
    }
  });
});

test("Batch 1 Decimal INR & Physical Measurement Helpers", async (t) => {
  await t.test("prevents IEEE-754 float inaccuracy, supports scientific notation strings, and rejects unsafe floats", () => {
    const exactSum = addMoneyInr("0.1", "0.2");
    assert.strictEqual(exactSum instanceof Prisma.Decimal, true);
    assert.strictEqual(exactSum.toString(), "0.3");
    assert.strictEqual(formatMoneyInr(exactSum), "0.30");

    // Scientific notation strings emitted by Prisma.Decimal.toString() work cleanly without float conversion
    const tinySci = toDecimal("1e-7");
    assert.strictEqual(tinySci.equals(new Prisma.Decimal("0.0000001")), true);
    assert.strictEqual(formatMoneyInr(tinySci), "0.00");
    assert.strictEqual(toDecimal("2.5E+3").toString(), "2500");
    assert.strictEqual(toDecimal("-1.25e-2").toString(), "-0.0125");

    assert.throws(() => toDecimal(0.1), InvalidDecimalInputError);
    assert.throws(() => toDecimal(Number.NaN), InvalidDecimalInputError);
    assert.throws(() => toDecimal(Number.POSITIVE_INFINITY), InvalidDecimalInputError);
    assert.throws(() => toDecimal("not-a-number"), InvalidDecimalInputError);
    assert.throws(() => toDecimal("1e"), InvalidDecimalInputError);
    assert.throws(() => toDecimal("NaN"), InvalidDecimalInputError);
  });

  await t.test("preserves exact intermediate precision across chains, enforces signed vs non-negative contracts, and rounds at boundaries", () => {
    // Intermediate calculations preserve unrounded sub-paise precision so chains don't compound rounding error
    const unroundedPairSum = addMoneyInr("10.004", "10.004");
    assert.strictEqual(unroundedPairSum.toString(), "20.008");
    assert.strictEqual(formatMoneyInr(unroundedPairSum), "20.01");

    const unroundedChain = sumMoneyInr(["0.004", "0.004", "0.004"]);
    assert.strictEqual(unroundedChain.toString(), "0.012");
    assert.strictEqual(formatMoneyInr(unroundedChain), "0.01");

    const unroundedSub = subtractMoneyInr("100.000", "33.334");
    assert.strictEqual(unroundedSub.toString(), "66.666");
    assert.strictEqual(roundMoneyInr(unroundedSub).toFixed(2), "66.67");

    const unroundedQty = multiplyMoneyByQty("199.995", 3);
    assert.strictEqual(unroundedQty.toString(), "599.985");
    assert.strictEqual(formatMoneyInr(unroundedQty), "599.99");

    // Non-negative quantity enforcement on multiplyMoneyByQty
    assert.throws(() => multiplyMoneyByQty("10.00", -1), InvalidDecimalInputError);

    // Explicit signed integer quantity delta helper for §9 reversal/refund/adjustment calculations
    const unroundedReversalDelta = multiplySignedMoneyDelta("33.334", -3);
    assert.strictEqual(unroundedReversalDelta.toString(), "-100.002");
    assert.strictEqual(formatMoneyInr(roundSignedMoneyInr(unroundedReversalDelta)), "-100.00");
    assert.throws(() => multiplySignedMoneyDelta("10.00", 1.5), InvalidDecimalInputError);

    assert.strictEqual(roundMoneyInr("10.005").toFixed(2), "10.01");
    assert.strictEqual(roundMoneyInr("10.004").toFixed(2), "10.00");
    assert.strictEqual(roundMoneyInr("-10.005").toFixed(2), "-10.01");

    // Zero normalization: never produces -0.00
    assert.strictEqual(formatMoneyInr("-0.004"), "0.00");
    assert.strictEqual(formatMoneyInr(0), "0.00");

    // Non-negative amounts accept zero and reject negatives
    assert.strictEqual(roundNonNegativeMoneyInr("0").toFixed(2), "0.00");
    assert.throws(() => roundNonNegativeMoneyInr("-0.01"), InvalidDecimalInputError);

    // Signed financial ledger amounts allow deductions (-) and credits (+)
    assert.strictEqual(formatMoneyInr(roundSignedMoneyInr("-149.995")), "-150.00");
    assert.strictEqual(
      formatMoneyInr(sumMoneyInr(["1000.00", "-150.25", "-49.75"])),
      "800.00"
    );
    assert.strictEqual(formatMoneyInr(subtractMoneyInr("500.00", "125.55")), "374.45");
    assert.strictEqual(compareMoneyInr("10.5", "10.50"), 0);
    assert.strictEqual(compareMoneyInr("-5.00", "0"), -1);

    // Physical weightKg scale 3 (non-negative) and dimensions scale 2 (non-negative)
    assert.strictEqual(roundWeightKg("1.2345").toFixed(3), "1.235");
    assert.strictEqual(formatWeightKg("2"), "2.000");
    assert.throws(() => roundWeightKg("-0.001"), InvalidDecimalInputError);
    assert.strictEqual(roundDimensionCm("15.445").toFixed(2), "15.45");
    assert.strictEqual(formatDimensionCm("12.5"), "12.50");
    assert.throws(() => roundDimensionCm("-0.01"), InvalidDecimalInputError);
  });
});

test("Batch 1 Shared DTO Validation Foundations (@oms/shared)", async (t) => {
  await t.test("rejects workspaceId and unauthorized fields with .noUnknown(true)", async () => {
    await assert.rejects(
      () =>
        validateStrictDto(strictUpdateBusinessProfileSchema, {
          name: "Valid Store",
          workspaceId: "ws_spoofed",
          ownerId: "usr_spoofed",
        }),
      (err) => err.name === "ValidationError" && err.message.includes("workspaceId")
    );

    await assert.rejects(
      () =>
        validateStrictDto(strictUpdateAccountProfileSchema, {
          fullName: "Owner Name",
          role: "PLATFORM_ADMIN",
        }),
      (err) => err.name === "ValidationError"
    );

    assert.throws(
      () => assertNoForbiddenTenantFields({ name: "Ok", workspaceId: "ws_injected" }),
      (err) => err.name === "ValidationError" && err.path === "workspaceId"
    );
  });

  await t.test("strips spoofed tenant fields consistently via sanitizeKnownDto", async () => {
    const sanitizedBusiness = await sanitizeKnownDto(updateBusinessProfileSchema, {
      name: "  Surat Hub  ",
      pincode: "395002",
      workspaceId: "ws_spoofed",
      ownerId: "usr_spoofed",
    });

    assert.strictEqual(sanitizedBusiness.name, "Surat Hub");
    assert.strictEqual("workspaceId" in sanitizedBusiness, false);
    assert.strictEqual("ownerId" in sanitizedBusiness, false);

    const sanitizedAccount = await sanitizeKnownDto(updateAccountProfileSchema, {
      fullName: "Mohit",
      role: "PLATFORM_ADMIN",
      status: "ACTIVE",
    });
    assert.strictEqual(sanitizedAccount.fullName, "Mohit");
    assert.strictEqual("role" in sanitizedAccount, false);
    assert.strictEqual("status" in sanitizedAccount, false);
  });

  await t.test("validates Batch 1 shared audit & decimal DTO primitives accurately", async () => {
    const validAudit = await validateStrictDto(transactionalAuditInputSchema, {
      action: "DELIVERY_CONFIRMED",
      resource: "ShipmentDispatchItem",
      resourceId: "sdi_1",
      idempotencyKey: "deliv:success:ws_1:sdi_1:evt_1",
      metadata: { qtyDelta: 2 },
    });
    assert.strictEqual(validAudit.action, "DELIVERY_CONFIRMED");

    await assert.rejects(
      () =>
        validateStrictDto(transactionalAuditInputSchema, {
          action: "DELIVERY_CONFIRMED",
          resource: "ShipmentDispatchItem",
          resourceId: "sdi_1",
          workspaceId: "ws_spoofed",
        }),
      (err) => err.name === "ValidationError"
    );

    assert.strictEqual(
      idempotencyKeyValidation.isValidSync("deliv:corr:ws_1:d1:al1:u1"),
      true
    );
    assert.strictEqual(idempotencyKeyValidation.isValidSync("has space"), false);
    assert.strictEqual(nonNegativeInrAmountValidation.isValidSync("1250.50"), true);
    assert.strictEqual(nonNegativeInrAmountValidation.isValidSync("-1.00"), false);
    assert.strictEqual(nonNegativeInrAmountValidation.isValidSync("12.345"), false);
    assert.strictEqual(signedInrAmountValidation.isValidSync("-499.95"), true);
  });
});
