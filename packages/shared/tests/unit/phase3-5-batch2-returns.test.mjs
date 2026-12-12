import test from "node:test";
import assert from "node:assert/strict";
import * as dbModule from "@oms/database";
import {
  PHASE_3_5_AUDIT_ACTIONS,
  createReturnRequestInputSchema,
  createReturnFromRtoInputSchema,
  upsertReturnShipmentInputSchema,
  recordReturnReceiptInputSchema,
  closeShortReceiptInputSchema,
  validateStrictDto,
} from "../../../shared/dist/index.js";
import {
  mintTenantContextViaServerAuth,
  mintPlatformAdminContextViaServerAuth,
} from "./helpers/batch1-auth-fixture.mjs";

const {
  ContextAuthorizationError,
  DomainValidationError,
  createReturnRequest,
  createReturnFromRto,
  upsertReturnShipment,
  recordReturnReceipt,
  closeShortReceipt,
} = dbModule;

test("Phase 3.5 Batch 2 — Audit Actions, Strict DTOs & Context Guards (Offline)", async (t) => {
  await t.test("exposes exact Batch 2 PHASE_3_5_AUDIT_ACTIONS entries", () => {
    assert.strictEqual(PHASE_3_5_AUDIT_ACTIONS.RETURN_REQUEST_CREATED, "RETURN_REQUEST_CREATED");
    assert.strictEqual(PHASE_3_5_AUDIT_ACTIONS.RETURN_CREATED_FROM_RTO, "RETURN_CREATED_FROM_RTO");
    assert.strictEqual(PHASE_3_5_AUDIT_ACTIONS.RETURN_SHIPMENT_UPSERTED, "RETURN_SHIPMENT_UPSERTED");
    assert.strictEqual(PHASE_3_5_AUDIT_ACTIONS.RETURN_RECEIPT_RECORDED, "RETURN_RECEIPT_RECORDED");
    assert.strictEqual(PHASE_3_5_AUDIT_ACTIONS.RETURN_SHORT_RECEIPT_CLOSED, "RETURN_SHORT_RECEIPT_CLOSED");
  });

  await t.test("rejects forbidden tenant fields and invalid quantities in Batch 2 DTO schemas", async () => {
    await assert.rejects(
      () =>
        validateStrictDto(createReturnRequestInputSchema, {
          workspaceId: "ws_spoof",
          orderId: "ord_1",
          items: [{ orderItemId: "oi_1", expectedQty: 1 }],
          idempotencyKey: "k_1",
        }),
      (err) => err?.name === "ValidationError"
    );

    await assert.rejects(
      () =>
        validateStrictDto(createReturnRequestInputSchema, {
          orderId: "ord_1",
          items: [{ orderItemId: "oi_1", expectedQty: 0 }],
          idempotencyKey: "k_1",
        }),
      (err) => err?.name === "ValidationError"
    );

    await assert.rejects(
      () =>
        validateStrictDto(upsertReturnShipmentInputSchema, {
          returnRequestId: "ret_1",
          carrierName: "Delhivery",
          trackingUrl: "not-a-url",
          idempotencyKey: "k_2",
        }),
      (err) => err?.name === "ValidationError"
    );

    await assert.rejects(
      () =>
        validateStrictDto(recordReturnReceiptInputSchema, {
          returnRequestId: "ret_1",
          lines: [{ returnShipmentItemId: "rsi_1", receivedQtyDelta: -1 }],
          idempotencyKey: "k_3",
        }),
      (err) => err?.name === "ValidationError"
    );

    const validRto = await validateStrictDto(createReturnFromRtoInputSchema, {
      shipmentId: "ship_1",
      shipmentItemId: "si_1",
      sourceDeliveryAuditLogId: "aud_1",
      idempotencyKey: "idem_rto_1234",
    });
    assert.strictEqual(validRto.shipmentId, "ship_1");

    const validShort = await validateStrictDto(closeShortReceiptInputSchema, {
      returnRequestId: "ret_1",
      returnShipmentId: "rs_1",
      idempotencyKey: "idem_short_1234",
    });
    assert.strictEqual(validShort.returnShipmentId, "rs_1");
  });

  await t.test("rejects forged, null, and PlatformAdmin contexts across all 5 Batch 2 operations", async () => {
    const adminRes = await mintPlatformAdminContextViaServerAuth(t);
    const adminCtx = adminRes.platformAdminContext;
    const forgedCtx = { workspaceId: "ws_1", actorId: "usr_1", role: "BUSINESS_OWNER" };

    for (const badCtx of [null, undefined, forgedCtx, adminCtx]) {
      await assert.rejects(
        () =>
          createReturnRequest(badCtx, {
            orderId: "ord_1",
            items: [{ orderItemId: "oi_1", expectedQty: 1 }],
            idempotencyKey: "k_1",
          }),
        (err) => err instanceof ContextAuthorizationError
      );
      await assert.rejects(
        () =>
          createReturnFromRto(badCtx, {
            shipmentId: "ship_1",
            shipmentItemId: "si_1",
            sourceDeliveryAuditLogId: "aud_1",
            idempotencyKey: "k_2",
          }),
        (err) => err instanceof ContextAuthorizationError
      );
      await assert.rejects(
        () =>
          upsertReturnShipment(badCtx, {
            returnRequestId: "ret_1",
            carrierName: "DIRECT_HANDOFF",
            items: [{ returnItemId: "ri_1", expectedQty: 1 }],
            idempotencyKey: "k_3",
          }),
        (err) => err instanceof ContextAuthorizationError
      );
      await assert.rejects(
        () =>
          recordReturnReceipt(badCtx, {
            returnRequestId: "ret_1",
            lines: [{ returnShipmentItemId: "rsi_1", receivedQtyDelta: 1 }],
            idempotencyKey: "k_4",
          }),
        (err) => err instanceof ContextAuthorizationError
      );
      await assert.rejects(
        () =>
          closeShortReceipt(badCtx, {
            returnRequestId: "ret_1",
            returnShipmentId: "rs_1",
            idempotencyKey: "k_5",
          }),
        (err) => err instanceof ContextAuthorizationError
      );
    }
  });

  await t.test("rejects duplicate orderItemId and duplicate returnShipmentItemId at service validation", async () => {
    const ownerRes = await mintTenantContextViaServerAuth(t);
    const ctx = ownerRes.tenantContext;

    await assert.rejects(
      () =>
        createReturnRequest(ctx, {
          orderId: "ord_1",
          items: [
            { orderItemId: "oi_1", expectedQty: 1 },
            { orderItemId: "oi_1", expectedQty: 1 },
          ],
          idempotencyKey: "idem_dup_oi_1234",
        }),
      (err) => err instanceof DomainValidationError
    );

    await assert.rejects(
      () =>
        recordReturnReceipt(ctx, {
          returnRequestId: "ret_1",
          lines: [
            { returnShipmentItemId: "rsi_1", receivedQtyDelta: 1 },
            { returnShipmentItemId: "rsi_1", receivedQtyDelta: 1 },
          ],
          idempotencyKey: "idem_dup_rsi_1234",
        }),
      (err) => err instanceof DomainValidationError
    );
  });
});
