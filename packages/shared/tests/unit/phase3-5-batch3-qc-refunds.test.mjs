import test from "node:test";
import assert from "node:assert/strict";
import { Prisma } from "@prisma/client";
import * as dbModule from "@oms/database";
import { PHASE_3_5_AUDIT_ACTIONS, QC_EVIDENCE_LIMITS } from "../../../shared/dist/index.js";
import { mintPlatformAdminContextViaServerAuth } from "./helpers/batch1-auth-fixture.mjs";

const {
  ContextAuthorizationError,
  DomainConflictError,
  DomainValidationError,
  ProviderUnavailableError,
  computeOrderItemRefundableCeilings,
  resolveApprovedOrderRefundCeilingPaise,
  detectQcEvidenceMimeFromMagicBytes,
  validateQcEvidenceBinary,
  createDefaultSupabaseQcEvidenceStorage,
  recordReturnInspection,
  reverseReturnInspection,
  recordRejectedClaimCustodyOutcome,
  uploadQcEvidence,
  getQcEvidenceSignedUrl,
  recordRefundTransaction,
  updateRefundStatus,
  updateRefundDisputeStatus,
  recordRefundRecovery,
} = dbModule;

test("Phase 3.5 Batch 3 — Pro-Rata Ceilings, Largest-Remainder Rounding & Payment Ceilings (Offline)", async (t) => {
  await t.test("reproduces §6.1 worked numerical example exactly (953.33 + 612.45 = 1565.78)", () => {
    const summary = computeOrderItemRefundableCeilings(
      { totalAmount: new Prisma.Decimal("1872.00") },
      [
        { id: "oi_1", quantity: 2, cancelledQty: 0, lineTotal: new Prisma.Decimal("990.00") },
        { id: "oi_2", quantity: 3, cancelledQty: 1, lineTotal: new Prisma.Decimal("954.00") },
      ]
    );
    assert.strictEqual(summary.fullLineSumPaise, 194400);
    assert.strictEqual(summary.activeLineSumPaise, 162600);
    assert.strictEqual(summary.sharedOrderAdjustmentPaise, -7200);
    assert.strictEqual(summary.activeSharedAdjustmentPaise, -6022);
    assert.strictEqual(summary.itemsByOrderItemId.get("oi_1").ceilingDecimal.toString(), "953.33");
    assert.strictEqual(summary.itemsByOrderItemId.get("oi_2").ceilingDecimal.toString(), "612.45");
    assert.strictEqual(summary.activeOrderCeilingDecimal.toString(), "1565.78");
  });

  await t.test("breaks equal fractional remainders deterministically by OrderItem.id ASC", () => {
    const summary = computeOrderItemRefundableCeilings(
      { totalAmount: new Prisma.Decimal("201.00") },
      [
        { id: "oi_b", quantity: 1, cancelledQty: 0, lineTotal: new Prisma.Decimal("100.00") },
        { id: "oi_a", quantity: 1, cancelledQty: 0, lineTotal: new Prisma.Decimal("100.00") },
      ]
    );
    // +1.00 (100 paise) split across two equal items -> 50 each; test odd 1 paise:
    const odd = computeOrderItemRefundableCeilings(
      { totalAmount: new Prisma.Decimal("200.01") },
      [
        { id: "oi_b", quantity: 1, cancelledQty: 0, lineTotal: new Prisma.Decimal("100.00") },
        { id: "oi_a", quantity: 1, cancelledQty: 0, lineTotal: new Prisma.Decimal("100.00") },
      ]
    );
    assert.strictEqual(summary.activeOrderCeilingDecimal.toString(), "201");
    assert.strictEqual(odd.itemsByOrderItemId.get("oi_a").ceilingDecimal.toString(), "100.01");
    assert.strictEqual(odd.itemsByOrderItemId.get("oi_b").ceilingDecimal.toString(), "100");
  });

  await t.test("enforces D3.5-8 COD ceiling and D3.5-10 Prepaid fail-closed vs contractual/capture ceiling", () => {
    assert.throws(
      () =>
        resolveApprovedOrderRefundCeilingPaise({
          order: {
            paymentMethod: "COD",
            codCollectionStatus: "UNVERIFIED",
            codCollectedAmount: new Prisma.Decimal("500.00"),
            rawPayloadJson: null,
          },
          activeOrderCeilingPaise: 50000,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "COD_COLLECTION_UNVERIFIED"
    );

    const codMin = resolveApprovedOrderRefundCeilingPaise({
      order: {
        paymentMethod: "COD",
        codCollectionStatus: "PARTIALLY_COLLECTED",
        codCollectedAmount: new Prisma.Decimal("350.00"),
        rawPayloadJson: null,
      },
      activeOrderCeilingPaise: 50000,
    });
    assert.strictEqual(codMin, 35000);

    // Manual prepaid without verified capture fails closed
    assert.throws(
      () =>
        resolveApprovedOrderRefundCeilingPaise({
          order: {
            paymentMethod: "PREPAID",
            codCollectionStatus: "NOT_APPLICABLE",
            codCollectedAmount: new Prisma.Decimal("0.00"),
            rawPayloadJson: null,
          },
          activeOrderCeilingPaise: 50000,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "PREPAID_CAPTURE_UNVERIFIED"
    );

    // Marketplace prepaid with verified contractual evidence uses activeOrderCeilingPaise
    const mkt = resolveApprovedOrderRefundCeilingPaise({
      order: {
        paymentMethod: "PREPAID",
        codCollectionStatus: "NOT_APPLICABLE",
        codCollectedAmount: new Prisma.Decimal("0.00"),
        rawPayloadJson: null,
      },
      activeOrderCeilingPaise: 50000,
      marketplaceContractualEvidence: "AMZ_CONTRACT_V1",
    });
    assert.strictEqual(mkt, 50000);
  });
});

test("Phase 3.5 Batch 3 — QC Evidence Magic Bytes, Limits & Context Guards (Offline)", async (t) => {
  await t.test("validates JPEG/PNG/PDF magic bytes, rejects spoofed MIME & >5 MB payloads, and fails closed when storage env missing", async () => {
    const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
    const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);

    assert.strictEqual(detectQcEvidenceMimeFromMagicBytes(jpegBytes), "image/jpeg");
    assert.strictEqual(detectQcEvidenceMimeFromMagicBytes(pngBytes), "image/png");
    assert.strictEqual(detectQcEvidenceMimeFromMagicBytes(pdfBytes), "application/pdf");

    const okRes = validateQcEvidenceBinary({
      bytes: jpegBytes,
      declaredMimeType: "image/jpeg",
      declaredFileSizeBytes: jpegBytes.byteLength,
    });
    assert.strictEqual(okRes.verifiedMimeType, "image/jpeg");
    assert.strictEqual(okRes.sha256Hex.length, 64);

    // Spoofed MIME: PNG bytes declared as image/jpeg
    assert.throws(
      () =>
        validateQcEvidenceBinary({
          bytes: pngBytes,
          declaredMimeType: "image/jpeg",
          declaredFileSizeBytes: pngBytes.byteLength,
        }),
      (err) => err instanceof DomainValidationError && err.reason === "QC_EVIDENCE_MAGIC_BYTE_MISMATCH"
    );

    // Exceeds 5 MB
    const over5Mb = new Uint8Array(QC_EVIDENCE_LIMITS.MAX_FILE_BYTES + 1);
    over5Mb[0] = 0xff;
    over5Mb[1] = 0xd8;
    over5Mb[2] = 0xff;
    assert.throws(
      () =>
        validateQcEvidenceBinary({
          bytes: over5Mb,
          declaredMimeType: "image/jpeg",
          declaredFileSizeBytes: over5Mb.byteLength,
        }),
      (err) => err instanceof DomainValidationError
    );

    // Storage adapter fails closed when env vars absent
    const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const prevKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    try {
      const adapter = createDefaultSupabaseQcEvidenceStorage();
      await assert.rejects(
        () =>
          adapter.uploadObject({
            bucket: "oms-qc-evidence",
            path: "ws/insp/a.jpg",
            bytes: jpegBytes,
            contentType: "image/jpeg",
          }),
        (err) => err instanceof ProviderUnavailableError
      );
    } finally {
      if (prevUrl !== undefined) process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl;
      if (prevKey !== undefined) process.env.SUPABASE_SERVICE_ROLE_KEY = prevKey;
    }

    assert.ok(PHASE_3_5_AUDIT_ACTIONS.RETURN_INSPECTION_RECORDED);
    assert.ok(PHASE_3_5_AUDIT_ACTIONS.REFUND_RECOVERY_RECORDED);
  });

  await t.test("rejects forged/null/PlatformAdmin contexts across all Batch 3 operations", async () => {
    const adminRes = await mintPlatformAdminContextViaServerAuth(t);
    const adminCtx = adminRes.platformAdminContext;
    const forgedCtx = { workspaceId: "ws_1", actorId: "usr_1", role: "BUSINESS_OWNER" };
    const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);

    for (const badCtx of [null, undefined, forgedCtx, adminCtx]) {
      await assert.rejects(
        () =>
          recordReturnInspection(badCtx, {
            returnItemId: "ri_1",
            disposition: "RESTOCK",
            inspectedQty: 1,
            idempotencyKey: "idem_qc_1234",
          }),
        (err) => err instanceof ContextAuthorizationError
      );
      await assert.rejects(
        () =>
          reverseReturnInspection(badCtx, {
            returnInspectionId: "insp_1",
            idempotencyKey: "idem_rev_1234",
          }),
        (err) => err instanceof ContextAuthorizationError
      );
      await assert.rejects(
        () =>
          recordRejectedClaimCustodyOutcome(badCtx, {
            returnInspectionId: "insp_1",
            rejectedCustodyStatus: "RETURNED_TO_BUYER",
            idempotencyKey: "idem_cust_1234",
          }),
        (err) => err instanceof ContextAuthorizationError
      );
      await assert.rejects(
        () =>
          uploadQcEvidence(
            badCtx,
            {
              returnInspectionId: "insp_1",
              mimeType: "image/jpeg",
              fileSizeBytes: 4,
              idempotencyKey: "idem_ev_1234",
            },
            jpegBytes
          ),
        (err) => err instanceof ContextAuthorizationError
      );
      await assert.rejects(
        () => getQcEvidenceSignedUrl(badCtx, { qcEvidenceId: "ev_1" }),
        (err) => err instanceof ContextAuthorizationError
      );
      await assert.rejects(
        () =>
          recordRefundTransaction(badCtx, {
            orderId: "ord_1",
            items: [{ orderItemId: "oi_1", quantity: 1, amount: "10.00" }],
            idempotencyKey: "idem_ref_1234",
          }),
        (err) => err instanceof ContextAuthorizationError
      );
      await assert.rejects(
        () =>
          updateRefundStatus(badCtx, {
            refundTransactionId: "rt_1",
            nextStatus: "APPROVED",
            idempotencyKey: "idem_st_1234",
          }),
        (err) => err instanceof ContextAuthorizationError
      );
      await assert.rejects(
        () =>
          updateRefundDisputeStatus(badCtx, {
            refundTransactionId: "rt_1",
            disputeStatus: "DISPUTED",
            disputedAmount: "10.00",
            idempotencyKey: "idem_disp_1234",
          }),
        (err) => err instanceof ContextAuthorizationError
      );
      await assert.rejects(
        () =>
          recordRefundRecovery(badCtx, {
            refundTransactionId: "rt_1",
            recoveryReference: "REC-1",
            recoveryAmount: "10.00",
            idempotencyKey: "idem_rec_1234",
          }),
        (err) => err instanceof ContextAuthorizationError
      );
    }
  });
});
