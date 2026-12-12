import test from "node:test";
import assert from "node:assert/strict";
import * as shared from "@oms/shared";
import * as dbModule from "@oms/database";

const {
  recordBankPayoutInputSchema,
  attachBankPayoutEvidenceInputSchema,
  verifyBankPayoutInputSchema,
  allocateBankPayoutInputSchema,
  reverseBankReconciliationMatchInputSchema,
  reconcileSettlementBatchInputSchema,
  reverseFinancialTransactionInputSchema,
  updateDiscrepancyStatusInputSchema,
  reopenDiscrepancyInputSchema,
} = shared;

const { normalizeUtrNumber } = dbModule;

test("normalizeUtrNumber uppercases and enforces alphanumeric 6-64 chars", () => {
  assert.equal(normalizeUtrNumber("  utr1234abcd  "), "UTR1234ABCD");
  assert.equal(normalizeUtrNumber("hdfc0009988"), "HDFC0009988");
  assert.throws(() => normalizeUtrNumber("utr 1234"), /6 to 64 uppercase alphanumeric/);
});

test("Batch 3 Yup schemas enforce INR-only, positive amounts, and strict transitions", async () => {
  const validPayout = await recordBankPayoutInputSchema.validate({
    marketplaceAccountId: "ma_1",
    utrNumber: "UTR123456",
    amountReceived: "1500.50",
    currency: "INR",
    receivedAt: new Date("2026-12-08T00:00:00Z"),
    idempotencyKey: "idem-1",
  });
  assert.equal(validPayout.currency, "INR");

  await assert.rejects(() =>
    recordBankPayoutInputSchema.validate({
      marketplaceAccountId: "ma_1",
      utrNumber: "UTR123456",
      amountReceived: "1500.50",
      currency: "USD",
      receivedAt: new Date("2026-12-08T00:00:00Z"),
      idempotencyKey: "idem-1",
    })
  );

  await assert.rejects(() =>
    recordBankPayoutInputSchema.validate({
      marketplaceAccountId: "ma_1",
      utrNumber: "UTR123456",
      amountReceived: "-100.00",
      currency: "INR",
      receivedAt: new Date("2026-12-08T00:00:00Z"),
      idempotencyKey: "idem-1",
    })
  );

  await attachBankPayoutEvidenceInputSchema.validate({
    bankPayoutId: "bp_1",
    evidenceBucket: "oms-settlement-imports",
    evidencePath: "ws_1/payouts/utr.pdf",
    idempotencyKey: "idem-ev-1",
  });

  await verifyBankPayoutInputSchema.validate({
    bankPayoutId: "bp_1",
    idempotencyKey: "idem-ver-1",
  });

  await allocateBankPayoutInputSchema.validate({
    bankPayoutId: "bp_1",
    allocations: [{ settlementBatchId: "sb_1", matchedAmount: "500.00" }],
    idempotencyKey: "idem-alloc-1",
  });

  await reverseBankReconciliationMatchInputSchema.validate({
    matchId: "brm_1",
    reversalReason: "Allocated to wrong batch",
    idempotencyKey: "idem-rev-1",
  });

  await reconcileSettlementBatchInputSchema.validate({
    marketplaceAccountId: "ma_1",
    settlementBatchId: "sb_1",
    idempotencyKey: "idem-rec-1",
  });

  await reverseFinancialTransactionInputSchema.validate({
    financialTransactionId: "ft_1",
    reason: "Duplicate commission charge",
    idempotencyKey: "idem-ft-rev-1",
  });

  await updateDiscrepancyStatusInputSchema.validate({
    discrepancyId: "disc_1",
    status: "RESOLVED",
    resolutionNotes: "Verified credit note",
    idempotencyKey: "idem-disc-1",
  });

  await reopenDiscrepancyInputSchema.validate({
    discrepancyId: "disc_1",
    reopenReason: "New evidence arrived",
    idempotencyKey: "idem-reopen-1",
  });
});
