import test from "node:test";
import assert from "node:assert/strict";
import * as dbModule from "@oms/database";

const {
  DomainValidationError,
  normalizeUtrNumber,
  assertInrCurrency,
  assertFinancialTransactionSign,
  computeSettlementBatchTotalsPaise,
  computeBatchAndPayoutAllocationBalancesPaise,
  computeOrderReconciliationSummaryPaise,
} = dbModule;

test("Phase 3.6 Batch 1 — Precision, Sign, Batch Totals & Accounting Separation Helpers", async (t) => {
  await t.test("normalizeUtrNumber & assertInrCurrency enforce strict formatting and INR-only rule", () => {
    assert.equal(normalizeUtrNumber("  utr123456ab  "), "UTR123456AB");
    assert.throws(() => normalizeUtrNumber("123"), DomainValidationError);
    assert.throws(() => normalizeUtrNumber("UTR-BAD!"), DomainValidationError);

    assert.equal(assertInrCurrency("inr"), "INR");
    assert.throws(() => assertInrCurrency("USD"), DomainValidationError);
    assert.throws(() => assertInrCurrency(""), DomainValidationError);
  });

  await t.test("assertFinancialTransactionSign enforces positive/negative/reversal sign invariants", () => {
    assertFinancialTransactionSign({ transactionType: "ORDER_SALE", amountPaise: 100000 });
    assertFinancialTransactionSign({ transactionType: "COMMISSION", amountPaise: -12000 });
    assertFinancialTransactionSign({ transactionType: "TAX_WITHHOLDING_TCS", amountPaise: -1000 });
    assertFinancialTransactionSign({ transactionType: "TAX_WITHHOLDING_TDS", amountPaise: -1000 });

    assert.throws(
      () => assertFinancialTransactionSign({ transactionType: "ORDER_SALE", amountPaise: 0 }),
      DomainValidationError
    );
    assert.throws(
      () => assertFinancialTransactionSign({ transactionType: "ORDER_SALE", amountPaise: -500 }),
      DomainValidationError
    );
    assert.throws(
      () => assertFinancialTransactionSign({ transactionType: "COMMISSION", amountPaise: 500 }),
      DomainValidationError
    );

    // Compensating reversals require exact opposite sign
    assertFinancialTransactionSign({
      transactionType: "ORDER_SALE",
      amountPaise: -100000,
      isReversal: true,
    });
    assertFinancialTransactionSign({
      transactionType: "COMMISSION",
      amountPaise: 12000,
      isReversal: true,
    });
    assert.throws(
      () =>
        assertFinancialTransactionSign({
          transactionType: "ORDER_SALE",
          amountPaise: 100000,
          isReversal: true,
        }),
      DomainValidationError
    );
  });

  await t.test("computeSettlementBatchTotalsPaise sums POSTED/SETTLED rows including reversals and excludes PENDING/DUPLICATE/VOID", () => {
    const totals = computeSettlementBatchTotalsPaise([
      { status: "POSTED", amount: "1000.00" },
      { status: "SETTLED", amount: "-120.00" },
      { status: "POSTED", amount: "-1000.00" }, // compensating reversal of 1000.00
      { status: "PENDING", amount: "500.00" },
      { status: "DUPLICATE", amount: "200.00" },
      { status: "VOID", amount: "-50.00" },
    ]);

    assert.equal(totals.grossCreditsPaise, 100000);
    assert.equal(totals.totalDeductionsPaise, -112000);
    assert.equal(totals.expectedPayablePaise, -12000);
    assert.equal(totals.expectedPayableDecimal.toString(), "-120");
  });

  await t.test("computeBatchAndPayoutAllocationBalancesPaise handles positive & negative batches", () => {
    const pos = computeBatchAndPayoutAllocationBalancesPaise({
      batchExpectedPayablePaise: 80000,
      payoutAmountReceivedPaise: 100000,
      batchMatches: [
        { status: "ACTIVE", matchedAmount: "500.00" },
        { status: "REVERSED", matchedAmount: "200.00" },
      ],
      payoutMatches: [{ status: "ACTIVE", matchedAmount: "500.00" }],
    });
    assert.equal(pos.allocatedActivePaise, 50000);
    assert.equal(pos.reversedAllocationPaise, 20000);
    assert.equal(pos.unallocatedBatchPaise, 30000);
    assert.equal(pos.unallocatedPayoutPaise, 50000);

    const neg = computeBatchAndPayoutAllocationBalancesPaise({
      batchExpectedPayablePaise: -48500,
      payoutAmountReceivedPaise: 0,
      batchMatches: [],
      payoutMatches: [],
    });
    assert.equal(neg.unallocatedBatchPaise, 0);
  });

  await t.test("computeOrderReconciliationSummaryPaise separates TCS/TDS from fees and prevents refund double-counting", () => {
    const summary = computeOrderReconciliationSummaryPaise({
      omsGrossAmount: "1000.00",
      omsRefunds: [{ totalRefundAmount: "500.00", recoveredAmount: "0.00" }],
      transactions: [
        { transactionType: "ORDER_SALE", status: "POSTED", amount: "1000.00" },
        { transactionType: "COMMISSION", status: "POSTED", amount: "-120.00" },
        { transactionType: "SHIPPING_FEE", status: "POSTED", amount: "-60.00" },
        { transactionType: "TAX_WITHHOLDING_TCS", status: "POSTED", amount: "-10.00" },
        { transactionType: "TAX_WITHHOLDING_TDS", status: "POSTED", amount: "-10.00" },
        { transactionType: "REFUND_DEDUCTION", status: "SETTLED", amount: "-500.00" },
      ],
    });

    assert.equal(summary.omsGrossPaise, 100000);
    assert.equal(summary.marketplaceCreditsPaise, 100000);
    assert.equal(summary.marketplaceFeeExpensesPaise, 18000);
    assert.equal(summary.recoverableTaxCreditsPaise, 2000);
    assert.equal(summary.marketplaceRefundDeductionsPaise, 50000);
    assert.equal(summary.omsNetRefundObligationPaise, 50000);
    assert.equal(summary.grossVariancePaise, 0);
    assert.equal(summary.refundVariancePaise, 0);
    assert.equal(summary.netMarketplaceCashPaise, 30000);
    // Realized margin before COGS = 100000 - 18000 (fees) - 50000 (refund once) = 32000 (TCS/TDS not treated as expense)
    assert.equal(summary.realizedMarginBeforeCogsPaise, 32000);
  });
});
