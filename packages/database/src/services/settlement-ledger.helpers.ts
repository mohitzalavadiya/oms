import type {
  BankReconciliationMatchStatus,
  FinancialTransactionStatus,
  FinancialTransactionType,
  Prisma,
} from "@prisma/client";
import {
  FEE_EXPENSE_FINANCIAL_TRANSACTION_TYPES,
  NEGATIVE_FINANCIAL_TRANSACTION_TYPES,
  POSITIVE_FINANCIAL_TRANSACTION_TYPES,
  SETTLEMENT_SUPPORTED_CURRENCY,
  SETTLEMENT_UTR_REGEX,
  TAX_WITHHOLDING_FINANCIAL_TRANSACTION_TYPES,
} from "@oms/shared";
import { DomainValidationError } from "./errors";
import { paiseToDecimal, toPaise } from "./refund.service";

const POSITIVE_TYPE_SET = new Set<string>(POSITIVE_FINANCIAL_TRANSACTION_TYPES);
const NEGATIVE_TYPE_SET = new Set<string>(NEGATIVE_FINANCIAL_TRANSACTION_TYPES);
const TAX_WITHHOLDING_SET = new Set<string>(TAX_WITHHOLDING_FINANCIAL_TRANSACTION_TYPES);
const FEE_EXPENSE_SET = new Set<string>(FEE_EXPENSE_FINANCIAL_TRANSACTION_TYPES);
const EFFECTIVE_STATUS_SET = new Set<FinancialTransactionStatus>(["POSTED", "SETTLED"]);

export { toPaise, paiseToDecimal };

/**
 * Normalizes and validates a bank UTR reference per Phase 3.6 §8 (`^[A-Z0-9]{6,64}$`).
 */
export function normalizeUtrNumber(rawUtr: string): string {
  const normalized = rawUtr.trim().toUpperCase();
  if (!SETTLEMENT_UTR_REGEX.test(normalized)) {
    throw new DomainValidationError(
      "UTR must be 6 to 64 uppercase alphanumeric characters"
    );
  }
  return normalized;
}

/**
 * Enforces Phase 3.6 Decision D3.6-5: strict INR-only fail-closed currency support.
 */
export function assertInrCurrency(currency: string | null | undefined): "INR" {
  const normalized = (currency ?? "").trim().toUpperCase();
  if (normalized !== SETTLEMENT_SUPPORTED_CURRENCY) {
    throw new DomainValidationError(
      `Unsupported settlement currency "${currency ?? ""}"; Phase 3.6 supports INR only`
    );
  }
  return "INR";
}

/**
 * Enforces Phase 3.6 transaction-type sign rules in integer paise:
 * - Zero amounts are always rejected.
 * - Non-reversal rows must match their type's required sign.
 * - Reversal rows (`isReversal === true`) must carry the opposite sign of their type.
 */
export function assertFinancialTransactionSign(params: {
  transactionType: FinancialTransactionType;
  amountPaise: number;
  isReversal?: boolean;
}): void {
  const { transactionType, amountPaise, isReversal = false } = params;
  if (!Number.isSafeInteger(amountPaise) || amountPaise === 0) {
    throw new DomainValidationError("FinancialTransaction amount must be a non-zero integer paise value");
  }

  const isPositiveType = POSITIVE_TYPE_SET.has(transactionType);
  const isNegativeType = NEGATIVE_TYPE_SET.has(transactionType);
  if (!isPositiveType && !isNegativeType) {
    throw new DomainValidationError(`Unsupported FinancialTransactionType: ${transactionType}`);
  }

  if (!isReversal) {
    if (isPositiveType && amountPaise <= 0) {
      throw new DomainValidationError(
        `Transaction type ${transactionType} requires a positive amount (> 0)`
      );
    }
    if (isNegativeType && amountPaise >= 0) {
      throw new DomainValidationError(
        `Transaction type ${transactionType} requires a negative amount (< 0)`
      );
    }
  } else {
    if (isPositiveType && amountPaise >= 0) {
      throw new DomainValidationError(
        `Compensating reversal for ${transactionType} requires a negative amount (< 0)`
      );
    }
    if (isNegativeType && amountPaise <= 0) {
      throw new DomainValidationError(
        `Compensating reversal for ${transactionType} requires a positive amount (> 0)`
      );
    }
  }
}

export interface SettlementBatchTotalsPaise {
  grossCreditsPaise: number;
  totalDeductionsPaise: number;
  expectedPayablePaise: number;
  grossCreditsDecimal: Prisma.Decimal;
  totalDeductionsDecimal: Prisma.Decimal;
  expectedPayableDecimal: Prisma.Decimal;
}

/**
 * Computes `SettlementBatch` totals over `POSTED` and `SETTLED` rows in integer paise
 * (matching `SettlementBatch_totals_reconcile_trg`).
 */
export function computeSettlementBatchTotalsPaise(
  transactions: ReadonlyArray<{
    status: FinancialTransactionStatus;
    amount: Prisma.Decimal | string | number;
  }>
): SettlementBatchTotalsPaise {
  let grossCreditsPaise = 0;
  let totalDeductionsPaise = 0;

  for (const tx of transactions) {
    if (!EFFECTIVE_STATUS_SET.has(tx.status)) continue;
    const paise = toPaise(tx.amount);
    if (paise > 0) {
      grossCreditsPaise += paise;
    } else if (paise < 0) {
      totalDeductionsPaise += paise;
    }
  }

  const expectedPayablePaise = grossCreditsPaise + totalDeductionsPaise;
  return {
    grossCreditsPaise,
    totalDeductionsPaise,
    expectedPayablePaise,
    grossCreditsDecimal: paiseToDecimal(grossCreditsPaise),
    totalDeductionsDecimal: paiseToDecimal(totalDeductionsPaise),
    expectedPayableDecimal: paiseToDecimal(expectedPayablePaise),
  };
}

export interface AllocationBalancesPaise {
  allocatedActivePaise: number;
  reversedAllocationPaise: number;
  unallocatedBatchPaise: number;
  unallocatedPayoutPaise: number;
}

/**
 * Computes active/reversed allocations and unallocated balances for a batch and/or payout.
 */
export function computeBatchAndPayoutAllocationBalancesPaise(params: {
  batchExpectedPayablePaise: number;
  payoutAmountReceivedPaise: number;
  batchMatches: ReadonlyArray<{
    status: BankReconciliationMatchStatus;
    matchedAmount: Prisma.Decimal | string | number;
  }>;
  payoutMatches: ReadonlyArray<{
    status: BankReconciliationMatchStatus;
    matchedAmount: Prisma.Decimal | string | number;
  }>;
}): AllocationBalancesPaise {
  let batchActive = 0;
  let batchReversed = 0;
  for (const m of params.batchMatches) {
    const p = toPaise(m.matchedAmount);
    if (m.status === "ACTIVE") batchActive += p;
    else batchReversed += p;
  }

  let payoutActive = 0;
  for (const m of params.payoutMatches) {
    if (m.status === "ACTIVE") payoutActive += toPaise(m.matchedAmount);
  }

  return {
    allocatedActivePaise: batchActive,
    reversedAllocationPaise: batchReversed,
    unallocatedBatchPaise:
      params.batchExpectedPayablePaise > 0
        ? Math.max(0, params.batchExpectedPayablePaise - batchActive)
        : 0,
    unallocatedPayoutPaise: Math.max(0, params.payoutAmountReceivedPaise - payoutActive),
  };
}

export interface OrderReconciliationSummaryPaise {
  omsGrossPaise: number;
  marketplaceCreditsPaise: number;
  marketplaceFeeExpensesPaise: number;
  recoverableTaxCreditsPaise: number;
  marketplaceRefundDeductionsPaise: number;
  omsNetRefundObligationPaise: number;
  grossVariancePaise: number;
  refundVariancePaise: number;
  netMarketplaceCashPaise: number;
  realizedMarginBeforeCogsPaise: number;
}

/**
 * Computes Phase 3.6 §4 order-level accounting summary in integer paise:
 * - Keeps `TAX_WITHHOLDING_TCS` / `TAX_WITHHOLDING_TDS` separate from P&L fee expenses.
 * - Reconciles `RefundTransaction` with `REFUND_DEDUCTION` / `RTO_DEDUCTION` without double subtraction.
 */
export function computeOrderReconciliationSummaryPaise(params: {
  omsGrossAmount: Prisma.Decimal | string | number;
  omsRefunds: ReadonlyArray<{
    totalRefundAmount: Prisma.Decimal | string | number;
    recoveredAmount: Prisma.Decimal | string | number;
  }>;
  transactions: ReadonlyArray<{
    transactionType: FinancialTransactionType;
    status: FinancialTransactionStatus;
    amount: Prisma.Decimal | string | number;
  }>;
}): OrderReconciliationSummaryPaise {
  const omsGrossPaise = toPaise(params.omsGrossAmount);

  let marketplaceCreditsPaise = 0;
  let marketplaceFeeExpensesPaise = 0;
  let recoverableTaxCreditsPaise = 0;
  let marketplaceRefundDeductionsPaise = 0;
  let netMarketplaceCashPaise = 0;

  for (const tx of params.transactions) {
    if (!EFFECTIVE_STATUS_SET.has(tx.status)) continue;
    const paise = toPaise(tx.amount);
    netMarketplaceCashPaise += paise;

    if (paise > 0) {
      marketplaceCreditsPaise += paise;
    } else if (TAX_WITHHOLDING_SET.has(tx.transactionType)) {
      recoverableTaxCreditsPaise += Math.abs(paise);
    } else if (
      tx.transactionType === "REFUND_DEDUCTION" ||
      tx.transactionType === "RTO_DEDUCTION"
    ) {
      marketplaceRefundDeductionsPaise += Math.abs(paise);
    } else if (FEE_EXPENSE_SET.has(tx.transactionType)) {
      marketplaceFeeExpensesPaise += Math.abs(paise);
    }
  }

  let omsNetRefundObligationPaise = 0;
  for (const r of params.omsRefunds) {
    omsNetRefundObligationPaise += Math.max(
      0,
      toPaise(r.totalRefundAmount) - toPaise(r.recoveredAmount)
    );
  }

  // Zero double-counting: use marketplace refund deductions when present, else OMS obligation
  const effectiveRefundImpactPaise =
    marketplaceRefundDeductionsPaise > 0
      ? marketplaceRefundDeductionsPaise
      : omsNetRefundObligationPaise;

  return {
    omsGrossPaise,
    marketplaceCreditsPaise,
    marketplaceFeeExpensesPaise,
    recoverableTaxCreditsPaise,
    marketplaceRefundDeductionsPaise,
    omsNetRefundObligationPaise,
    grossVariancePaise: marketplaceCreditsPaise - omsGrossPaise,
    refundVariancePaise: marketplaceRefundDeductionsPaise - omsNetRefundObligationPaise,
    netMarketplaceCashPaise,
    realizedMarginBeforeCogsPaise:
      marketplaceCreditsPaise - marketplaceFeeExpensesPaise - effectiveRefundImpactPaise,
  };
}
