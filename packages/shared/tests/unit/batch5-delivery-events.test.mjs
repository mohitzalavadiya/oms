import test from "node:test";
import assert from "node:assert/strict";
import { Prisma } from "@prisma/client";
import * as dbModule from "@oms/database";
import {
  computeShipmentHandoverStatus,
  projectDispatchCustodyFromAuditEvents,
} from "../../../database/dist/services/shipment-helpers.internal.js";
import {
  mintTenantContextViaServerAuth,
  mintPlatformAdminContextViaServerAuth,
} from "./helpers/batch1-auth-fixture.mjs";

const {
  prisma,
  ContextAuthorizationError,
  DomainConflictError,
  DomainValidationError,
  IdempotencyConflictError,
  InvalidInventoryInvariantError,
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
} = dbModule;

function patchMethod(t, target, methodName, replacement) {
  const original = target[methodName];
  assert.strictEqual(typeof original, "function", `Expected method ${methodName}`);
  target[methodName] = replacement;
  t.after(() => {
    target[methodName] = original;
  });
}

test("Batch 5 Public Export Boundary, Internal Helper Isolation & Context Provenance", async (t) => {
  await t.test("exports all Batch 5 public functions and leaks zero internal tx/lock helpers", async () => {
    const expectedExports = [
      "computeShipmentHandoverStatus",
      "recordCarrierHandover",
      "correctCarrierHandover",
      "recordCarrierReturnToSeller",
      "recordDeliveryConfirmed",
      "recordDeliveryFailed",
      "recordDeliveryRetryAttempted",
      "initiateRto",
      "recordRtoReceived",
      "correctDeliveryConfirmed",
      "getShipmentDeliveryCustodySummary",
      "listDeliveryEventsForShipment",
    ];
    for (const name of expectedExports) {
      assert.strictEqual(typeof dbModule[name], "function", `Expected export @oms/database.${name}`);
    }

    const exportedNames = Object.keys(dbModule);
    const leakedInternals = exportedNames.filter(
      (k) =>
        k.endsWith("InTx") ||
        k.includes("projectDispatchCustody") ||
        k.includes("lockCustodyAuditLogs") ||
        k.includes("mintTenantContext") ||
        k.includes("lockShipmentsAndItems") ||
        k.includes("applyShipmentStateAndStatus")
    );
    assert.deepStrictEqual(
      leakedInternals,
      [],
      `Internal helpers must never leak from @oms/database: ${leakedInternals.join(", ")}`
    );

    for (const subpath of [
      "@oms/database/services/delivery-event.service.js",
      "@oms/database/dist/services/delivery-event.service.js",
      "@oms/database/services/shipment-helpers.internal.js",
      "@oms/database/dist/services/shipment-helpers.internal.js",
    ]) {
      await assert.rejects(
        () => import(subpath),
        (err) => err?.code === "ERR_PACKAGE_PATH_NOT_EXPORTED"
      );
    }
  });

  await t.test("rejects forged plain/frozen TenantContext and PlatformAdminContext", async (t) => {
    const { tenantContext: tenantCtx } = await mintTenantContextViaServerAuth(t, {
      workspaceId: "ws_b5_unit_1",
      userId: "actor_b5_unit_1",
    });
    const { adminContext: adminCtx } = await mintPlatformAdminContextViaServerAuth(t, {
      userId: "admin_b5_1",
    });
    const plainForged = {
      kind: "TENANT",
      workspaceId: tenantCtx.workspaceId,
      actorId: tenantCtx.actorId,
      source: "SESSION",
    };
    const frozenForged = Object.freeze({ ...plainForged });

    for (const badCtx of [plainForged, frozenForged, adminCtx]) {
      await assert.rejects(
        () =>
          recordCarrierHandover(badCtx, {
            shipmentId: "ship_1",
            shipmentItemId: "si_1",
            eventId: "ev_1",
            qty: 1,
          }),
        (err) => err instanceof ContextAuthorizationError
      );
      await assert.rejects(
        () =>
          correctCarrierHandover(badCtx, {
            shipmentId: "ship_1",
            targetAuditLogId: "log_1",
            clientUuid: "corr_1",
            qtyDelta: -1,
          }),
        (err) => err instanceof ContextAuthorizationError
      );
      await assert.rejects(
        () =>
          correctDeliveryConfirmed(badCtx, {
            shipmentId: "ship_1",
            targetAuditLogId: "log_2",
            clientUuid: "corr_2",
            qty: 1,
            correctionDestination: "CARRIER_IN_TRANSIT",
          }),
        (err) => err instanceof ContextAuthorizationError
      );
      await assert.rejects(
        () => getShipmentDeliveryCustodySummary(badCtx, "ship_1"),
        (err) => err instanceof ContextAuthorizationError
      );
      await assert.rejects(
        () => listDeliveryEventsForShipment(badCtx, "ship_1"),
        (err) => err instanceof ContextAuthorizationError
      );
    }
  });

  await t.test("rejects invalid DTO fields, forbidden client tenant fields, and malformed qty before DB calls", async (t) => {
    const { tenantContext: tenantCtx } = await mintTenantContextViaServerAuth(t, {
      workspaceId: "ws_b5_unit_2",
      userId: "actor_b5_unit_2",
    });

    let txInvocations = 0;
    patchMethod(t, prisma, "$transaction", async () => {
      txInvocations += 1;
      throw new Error("Should not hit DB for invalid DTO");
    });

    const invalidCases = [
      () =>
        recordCarrierHandover(tenantCtx, {
          shipmentId: "ship_1",
          shipmentItemId: "si_1",
          eventId: "ev_1",
          qty: 0,
        }),
      () =>
        recordCarrierHandover(tenantCtx, {
          shipmentId: "ship_1",
          shipmentItemId: "si_1",
          eventId: "ev_1",
          qty: -2,
        }),
      () =>
        recordCarrierHandover(tenantCtx, {
          shipmentId: "ship_1",
          shipmentItemId: "si_1",
          eventId: "has space",
          qty: 1,
        }),
      () =>
        recordCarrierHandover(tenantCtx, {
          shipmentId: "ship_1",
          shipmentItemId: "si_1",
          eventId: "ev_1",
          qty: 1,
          workspaceId: "forged_ws",
        }),
      () =>
        recordCarrierHandover(tenantCtx, {
          shipmentId: "ship_1",
          shipmentItemId: "si_1",
          eventId: "ev_1",
          qty: 1,
          extraField: "hack",
        }),
      () =>
        correctCarrierHandover(tenantCtx, {
          shipmentId: "ship_1",
          targetAuditLogId: "log_1",
          clientUuid: "c1",
          qtyDelta: 0,
        }),
      () =>
        recordDeliveryConfirmed(tenantCtx, {
          shipmentId: "ship_1",
          shipmentItemId: "si_1",
          eventId: "ev_2",
          qty: 1,
          sourceState: "UNKNOWN_STATE",
        }),
      () =>
        correctDeliveryConfirmed(tenantCtx, {
          shipmentId: "ship_1",
          targetAuditLogId: "log_2",
          clientUuid: "c2",
          qty: 1,
          correctionDestination: "DELIVERED",
        }),
      () =>
        recordDeliveryFailed(tenantCtx, {
          shipmentId: "ship_1",
          shipmentItemId: "si_1",
          eventId: "ev_3",
          qty: 1.5,
          eventAt: "not-a-date",
        }),
      () =>
        recordRtoReceived(tenantCtx, {
          shipmentId: "ship_1",
          shipmentItemId: "si_1",
          eventId: "ev_4",
          qty: 1,
          eventAt: null,
        }),
    ];

    for (const invoke of invalidCases) {
      await assert.rejects(invoke, (err) => err instanceof DomainValidationError);
    }
    assert.strictEqual(txInvocations, 0, "Invalid DTOs must fail before opening DB transaction");
  });
});

test("Batch 5 Pure Custody Projection, Decision 1/2 Math & Strict Ledger Fail-Closed Validation", async (t) => {
  const baseDispatch = {
    id: "disp_1",
    workspaceId: "ws_1",
    shipmentId: "ship_1",
    shipmentItemId: "si_1",
    orderItemId: "oi_1",
    entryType: "DISPATCH",
    parentDispatchItemId: null,
    dispatchEventId: "ev_disp_1",
    dispatchSequence: 1,
    dispatchQty: 10,
    dispatchUnitCostSnapshot: new Prisma.Decimal("100.00"),
    currency: "INR",
    reservationAllocationsJson: [],
    idempotencyKey: "k_disp_1",
    dispatchedAt: new Date("2026-12-01T00:00:00.000Z"),
  };

  await t.test("projects §7.2 worked lifecycle: handover -> corrections -> carrier return -> failed -> retry -> delivered -> RTO -> delivery correction", () => {
    const rev1 = {
      ...baseDispatch,
      id: "rev_1",
      entryType: "REVERSAL",
      parentDispatchItemId: "disp_1",
      dispatchSequence: 2,
      dispatchQty: 2,
      idempotencyKey: "k_rev_1",
    };

    // Unreversed qty = 10 - 2 = 8.
    const events = [
      {
        id: "al_1",
        action: "CARRIER_HANDOVER_CONFIRMED",
        resourceId: "disp_1",
        idempotencyKey: "handover:ws_1:disp_1:h1",
        metadata: { qty: 6, qtyDelta: 6 },
        createdAt: new Date("2026-12-01T01:00:00.000Z"),
      },
      {
        id: "al_2",
        action: "CARRIER_HANDOVER_CORRECTED",
        resourceId: "disp_1",
        idempotencyKey: "handover:corr:ws_1:disp_1:al_1:c1",
        metadata: { qty: 2, qtyDelta: -2, targetAuditLogId: "al_1" },
        createdAt: new Date("2026-12-01T02:00:00.000Z"),
      },
      {
        id: "al_3",
        action: "CARRIER_HANDOVER_CORRECTED",
        resourceId: "disp_1",
        idempotencyKey: "handover:corr:ws_1:disp_1:al_1:c2",
        metadata: { qty: 1, qtyDelta: 1, targetAuditLogId: "al_1" },
        createdAt: new Date("2026-12-01T03:00:00.000Z"),
      },
      {
        id: "al_4",
        action: "CARRIER_HANDOVER_CONFIRMED",
        resourceId: "disp_1",
        idempotencyKey: "handover:ws_1:disp_1:h2",
        metadata: { qty: 3, qtyDelta: 3 },
        createdAt: new Date("2026-12-01T04:00:00.000Z"),
      },
      {
        id: "al_5",
        action: "CARRIER_RETURN_TO_SELLER",
        resourceId: "disp_1",
        idempotencyKey: "handover:return:ws_1:disp_1:r1",
        metadata: { qty: 1, qtyDelta: -1 },
        createdAt: new Date("2026-12-01T05:00:00.000Z"),
      },
      // Effective handed over = (6 - 2 + 1) + 3 - 1 = 7; awaitingHandover = 8 - 7 = 1
      {
        id: "al_6",
        action: "DELIVERY_FAILED",
        resourceId: "disp_1",
        idempotencyKey: "deliv:fail:ws_1:disp_1:f1",
        metadata: { qty: 3, qtyDelta: 3 },
        createdAt: new Date("2026-12-01T06:00:00.000Z"),
      },
      {
        id: "al_7",
        action: "DELIVERY_CONFIRMED",
        resourceId: "disp_1",
        idempotencyKey: "deliv:success:ws_1:disp_1:IN_TRANSIT:d1",
        metadata: { qty: 4, qtyDelta: 4, sourceState: "IN_TRANSIT" },
        createdAt: new Date("2026-12-01T07:00:00.000Z"),
      },
      {
        id: "al_8",
        action: "DELIVERY_CONFIRMED",
        resourceId: "disp_1",
        idempotencyKey: "deliv:success:ws_1:disp_1:FAILED:d2",
        metadata: { qty: 2, qtyDelta: 2, sourceState: "FAILED" },
        createdAt: new Date("2026-12-01T08:00:00.000Z"),
      },
      {
        id: "al_9",
        action: "RTO_INITIATED",
        resourceId: "disp_1",
        idempotencyKey: "deliv:rto:ws_1:disp_1:FAILED:rto1",
        metadata: { qty: 1, qtyDelta: 1, sourceState: "FAILED" },
        createdAt: new Date("2026-12-01T09:00:00.000Z"),
      },
      {
        id: "al_10",
        action: "DELIVERY_CORRECTED",
        resourceId: "disp_1",
        idempotencyKey: "deliv:corr:ws_1:disp_1:al_7:dc1",
        metadata: {
          qty: 2,
          qtyDelta: -2,
          targetAuditLogId: "al_7",
          correctionDestination: "CARRIER_IN_TRANSIT",
        },
        createdAt: new Date("2026-12-01T10:00:00.000Z"),
      },
      {
        id: "al_11",
        action: "DELIVERY_CORRECTED",
        resourceId: "disp_1",
        idempotencyKey: "deliv:corr:ws_1:disp_1:al_7:dc2",
        metadata: {
          qty: 1,
          qtyDelta: -1,
          targetAuditLogId: "al_7",
          correctionDestination: "RTO_INITIATED",
        },
        createdAt: new Date("2026-12-01T11:00:00.000Z"),
      },
      {
        id: "al_12",
        action: "RTO_RECEIVED",
        resourceId: "disp_1",
        idempotencyKey: "deliv:rtorecv:ws_1:disp_1:rr1",
        metadata: { qty: 1, qtyDelta: 1 },
        createdAt: new Date("2026-12-01T12:00:00.000Z"),
      },
    ];

    const projected = projectDispatchCustodyFromAuditEvents({
      dispatchRow: baseDispatch,
      priorReversals: [rev1],
      auditEvents: events,
    });

    assert.strictEqual(projected.unreversedQty, 8);
    assert.strictEqual(projected.confirmedHandoverQty, 9);
    assert.strictEqual(projected.handoverCorrectionNetQty, -1);
    assert.strictEqual(projected.returnedToSellerQty, 1);
    assert.strictEqual(projected.effectiveHandedOverQty, 7);
    assert.strictEqual(projected.awaitingHandoverQty, 1);
    assert.strictEqual(projected.deliveredQty, 3); // 4 + 2 - 2 - 1
    assert.strictEqual(projected.deliveryFailedQty, 0); // 3 - 2 - 1
    assert.strictEqual(projected.rtoInitiatedQty, 2); // 1 + 1
    assert.strictEqual(projected.rtoReceivedQty, 1);
    assert.strictEqual(projected.pendingRtoReceiptQty, 1);
    assert.strictEqual(projected.carrierInTransitQty, 2); // 7 - 3 - 0 - 2
    assert.strictEqual(projected.maxReversibleQty, 1);

    assert.strictEqual(projected.handoverTargets.get("al_1")?.effectiveQty, 5);
    assert.strictEqual(projected.deliveryTargets.get("al_7")?.remainingCorrectableQty, 1);
    assert.strictEqual(projected.deliveryTargets.get("al_8")?.remainingCorrectableQty, 2);
  });

  await t.test("fails closed on malformed or negative qty ledger entries", () => {
    assert.throws(
      () =>
        projectDispatchCustodyFromAuditEvents({
          dispatchRow: baseDispatch,
          priorReversals: [],
          auditEvents: [
            {
              id: "bad_1",
              action: "CARRIER_HANDOVER_CONFIRMED",
              resourceId: "disp_1",
              idempotencyKey: "k_bad_1",
              metadata: { qty: -3, qtyDelta: -3 },
              createdAt: new Date(),
            },
          ],
        }),
      (err) => err instanceof InvalidInventoryInvariantError
    );

    assert.throws(
      () =>
        projectDispatchCustodyFromAuditEvents({
          dispatchRow: baseDispatch,
          priorReversals: [],
          auditEvents: [
            {
              id: "ok_1",
              action: "CARRIER_HANDOVER_CONFIRMED",
              resourceId: "disp_1",
              idempotencyKey: "k_ok_1",
              metadata: { qty: 4, qtyDelta: 4 },
              createdAt: new Date(),
            },
            {
              id: "bad_2",
              action: "CARRIER_HANDOVER_CORRECTED",
              resourceId: "disp_1",
              idempotencyKey: "k_bad_2",
              metadata: { qty: 1, qtyDelta: 1, targetAuditLogId: "ok_1" },
              createdAt: new Date(),
            },
          ],
        }),
      (err) => err instanceof InvalidInventoryInvariantError
    );
  });

  await t.test("Decision 2 computeShipmentHandoverStatus covers all handover states accurately", () => {
    assert.strictEqual(
      computeShipmentHandoverStatus({
        sumDispatched: 0,
        sumHandedOver: 0,
        sumRtoReceived: 0,
        hasActiveCarrierReturnHistory: true,
      }),
      "PENDING_HANDOVER"
    );
    assert.strictEqual(
      computeShipmentHandoverStatus({
        sumDispatched: 10,
        sumHandedOver: 10,
        sumRtoReceived: 10,
        hasActiveCarrierReturnHistory: false,
      }),
      "RETURNED_TO_SELLER"
    );
    assert.strictEqual(
      computeShipmentHandoverStatus({
        sumDispatched: 10,
        sumHandedOver: 4,
        sumRtoReceived: 0,
        hasActiveCarrierReturnHistory: true,
      }),
      "PARTIALLY_HANDED_OVER"
    );
    assert.strictEqual(
      computeShipmentHandoverStatus({
        sumDispatched: 10,
        sumHandedOver: 10,
        sumRtoReceived: 4,
        hasActiveCarrierReturnHistory: false,
      }),
      "HANDED_OVER"
    );
    assert.strictEqual(
      computeShipmentHandoverStatus({
        sumDispatched: 10,
        sumHandedOver: 0,
        sumRtoReceived: 0,
        hasActiveCarrierReturnHistory: true,
      }),
      "RETURNED_TO_SELLER"
    );
    assert.strictEqual(
      computeShipmentHandoverStatus({
        sumDispatched: 10,
        sumHandedOver: 0,
        sumRtoReceived: 0,
        hasActiveCarrierReturnHistory: false,
      }),
      "PENDING_HANDOVER"
    );
  });
});

test("Batch 5 Idempotency P2002 Recovery, Conflict Detection & Out-of-Tx Review Audits", async (t) => {
  await t.test("recovers on AuditLog P2002 outside tx without volatile eventAt drift and rejects key reuse conflict", async (t) => {
    const { tenantContext: tenantCtx } = await mintTenantContextViaServerAuth(t, {
      workspaceId: "ws_b5_idemp",
      userId: "actor_b5_idemp",
    });

    const expectedKey = "deliv:success:ws_b5_idemp:disp_1:IN_TRANSIT:ev_same";
    const committedRecord = {
      id: "log_winning_1",
      workspaceId: tenantCtx.workspaceId,
      actorId: tenantCtx.actorId,
      action: "DELIVERY_CONFIRMED",
      resource: "ShipmentDispatchItem",
      resourceId: "disp_1",
      idempotencyKey: expectedKey,
      metadata: {
        shipmentId: "ship_1",
        shipmentItemId: "si_1",
        dispatchItemId: "disp_1",
        qty: 3,
        qtyDelta: 3,
        eventId: "ev_same",
        sourceState: "IN_TRANSIT",
      },
      createdAt: new Date("2026-12-01T12:00:00.000Z"),
    };

    const p2002Err = new Prisma.PrismaClientKnownRequestError(
      "Unique constraint failed on AuditLog_idempotencyKey_key",
      {
        code: "P2002",
        clientVersion: "test",
        meta: { target: "AuditLog_idempotencyKey_key" },
      }
    );

    let findUniqueCall = 0;
    patchMethod(t, prisma, "$transaction", async () => {
      throw p2002Err;
    });
    patchMethod(t, prisma.auditLog, "findUnique", async () => {
      findUniqueCall += 1;
      return committedRecord;
    });
    patchMethod(t, prisma.shipment, "findFirst", async () => ({
      id: "ship_1",
      workspaceId: tenantCtx.workspaceId,
      items: [],
      dispatchItems: [],
    }));
    patchMethod(t, prisma.shipmentDispatchItem, "findMany", async () => []);
    patchMethod(t, prisma.auditLog, "findMany", async () => []);

    const replay = await recordDeliveryConfirmed(tenantCtx, {
      shipmentId: "ship_1",
      shipmentItemId: "si_1",
      dispatchItemId: "disp_1",
      eventId: "ev_same",
      qty: 3,
      sourceState: "IN_TRANSIT",
    });

    assert.strictEqual(replay.idempotent, true);
    assert.strictEqual(replay.auditEvent.id, "log_winning_1");
    assert.strictEqual(findUniqueCall, 1);

    // Same idempotencyKey with altered qty MUST fail closed with 409 IdempotencyConflictError
    await assert.rejects(
      () =>
        recordDeliveryConfirmed(tenantCtx, {
          shipmentId: "ship_1",
          shipmentItemId: "si_1",
          dispatchItemId: "disp_1",
          eventId: "ev_same",
          qty: 4,
          sourceState: "IN_TRANSIT",
        }),
      (err) => err instanceof IdempotencyConflictError && err.statusCode === 409
    );
  });

  await t.test("Decision 3: omitted dispatchItemId with >1 DISPATCH rows persists DELIVERY_ATTRIBUTION_REVIEW_REQUIRED without idempotencyKey and fails closed if review audit fails", async (t) => {
    const { tenantContext: tenantCtx } = await mintTenantContextViaServerAuth(t, {
      workspaceId: "ws_b5_attr",
      userId: "actor_b5_attr",
    });

    patchMethod(t, prisma.shipment, "findFirst", async () => ({ id: "ship_attr" }));
    patchMethod(t, prisma.shipmentItem, "findFirst", async () => ({ id: "si_attr" }));
    patchMethod(t, prisma.shipmentDispatchItem, "findMany", async () => [
      { id: "disp_a" },
      { id: "disp_b" },
    ]);

    const capturedReviews = [];
    patchMethod(t, prisma, "$transaction", async (fn) => {
      const reviewTx = {
        auditLog: {
          create: async ({ data }) => {
            capturedReviews.push(data);
            return { id: "rev_log_1", ...data };
          },
        },
      };
      return fn(reviewTx);
    });

    await assert.rejects(
      () =>
        recordDeliveryFailed(tenantCtx, {
          shipmentId: "ship_attr",
          shipmentItemId: "si_attr",
          eventId: "ev_ambig_1",
          qty: 1,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "AMBIGUOUS_DISPATCH_ATTRIBUTION"
    );

    assert.strictEqual(capturedReviews.length, 1);
    assert.strictEqual(capturedReviews[0].action, "DELIVERY_ATTRIBUTION_REVIEW_REQUIRED");
    assert.strictEqual(capturedReviews[0].resource, "ShipmentItem");
    assert.strictEqual(capturedReviews[0].resourceId, "si_attr");
    assert.strictEqual(capturedReviews[0].idempotencyKey, undefined);

    // If writing the required review audit fails, propagate loudly (never swallow or emit false review success).
    patchMethod(t, prisma, "$transaction", async () => {
      throw new Error("Simulated review audit persistence failure");
    });

    await assert.rejects(
      () =>
        recordDeliveryFailed(tenantCtx, {
          shipmentId: "ship_attr",
          shipmentItemId: "si_attr",
          eventId: "ev_ambig_2",
          qty: 1,
        }),
      (err) => err instanceof Error && /Simulated review audit|operation could not be completed/i.test(err.message)
    );
  });
});
