import { Prisma } from "@prisma/client";

export type DecimalInput = Prisma.Decimal | string | bigint | number;

export class InvalidDecimalInputError extends Error {
  readonly code = "INVALID_DECIMAL_INPUT";

  constructor(message: string) {
    super(message);
    this.name = "InvalidDecimalInputError";
  }
}

const EXACT_DECIMAL_STRING_REGEX = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/;

function normalizeZeroDecimal(value: Prisma.Decimal): Prisma.Decimal {
  return value.isZero() ? new Prisma.Decimal(0) : value;
}

/**
 * Safely parses exact monetary/physical values into `Prisma.Decimal` without binary
 * floating-point arithmetic. Accepts `Prisma.Decimal`, exact numeric strings,
 * `bigint`, or safe integer `number` values. Non-integer JS float `number`s
 * (e.g., `0.1 + 0.2`) are rejected to prevent IEEE-754 precision drift.
 */
export function toDecimal(value: DecimalInput, fieldName = "amount"): Prisma.Decimal {
  if (Prisma.Decimal.isDecimal(value)) {
    if (!value.isFinite()) {
      throw new InvalidDecimalInputError(`${fieldName} must be a finite Decimal`);
    }
    return normalizeZeroDecimal(value);
  }

  if (typeof value === "number") {
    if (!Number.isFinite(value) || !Number.isSafeInteger(value)) {
      throw new InvalidDecimalInputError(
        `${fieldName} received non-integer JS number; pass a Decimal or exact decimal string to avoid float drift`
      );
    }
    return normalizeZeroDecimal(new Prisma.Decimal(value));
  }

  if (typeof value === "bigint") {
    return normalizeZeroDecimal(new Prisma.Decimal(value.toString()));
  }

  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!EXACT_DECIMAL_STRING_REGEX.test(trimmed)) {
      throw new InvalidDecimalInputError(
        `${fieldName} "${value}" is not a valid base-10 decimal string`
      );
    }
    const parsed = new Prisma.Decimal(trimmed);
    if (!parsed.isFinite()) {
      throw new InvalidDecimalInputError(`${fieldName} must be finite`);
    }
    return normalizeZeroDecimal(parsed);
  }

  throw new InvalidDecimalInputError(`${fieldName} has unsupported decimal type`);
}

export function roundMoneyInr(value: DecimalInput, fieldName = "amount"): Prisma.Decimal {
  const decimal = toDecimal(value, fieldName);
  return normalizeZeroDecimal(
    decimal.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP)
  );
}

/**
 * Rounds non-negative INR amounts (unit prices, costs, discounts, taxes, totals)
 * to 2 decimals with `ROUND_HALF_UP`. Zero is permitted; negatives are rejected.
 */
export function roundNonNegativeMoneyInr(
  value: DecimalInput,
  fieldName = "amount"
): Prisma.Decimal {
  const rounded = roundMoneyInr(value, fieldName);
  if (rounded.isNegative()) {
    throw new InvalidDecimalInputError(`${fieldName} cannot be negative`);
  }
  return rounded;
}

/**
 * Rounds signed INR ledger entries (Phase 3.1 §9 `FinancialTransaction.amount`:
 * credits positive `+`, deductions negative `-`, or `0`) to 2 decimals `ROUND_HALF_UP`.
 */
export function roundSignedMoneyInr(value: DecimalInput, fieldName = "amount"): Prisma.Decimal {
  return roundMoneyInr(value, fieldName);
}

/**
 * Computes exact unrounded monetary sum (`a + b`) preserving full `Prisma.Decimal` precision.
 * Round with `roundMoneyInr` / `roundSignedMoneyInr` or serialize with `formatMoneyInr` at
 * persistence and response boundaries.
 */
export function addMoneyInr(a: DecimalInput, b: DecimalInput): Prisma.Decimal {
  return normalizeZeroDecimal(toDecimal(a, "a").plus(toDecimal(b, "b")));
}

/**
 * Computes exact unrounded monetary difference (`a - b`) preserving full `Prisma.Decimal` precision.
 */
export function subtractMoneyInr(a: DecimalInput, b: DecimalInput): Prisma.Decimal {
  return normalizeZeroDecimal(toDecimal(a, "a").minus(toDecimal(b, "b")));
}

/**
 * Computes exact unrounded sum across monetary inputs preserving full `Prisma.Decimal` precision.
 */
export function sumMoneyInr(values: readonly DecimalInput[]): Prisma.Decimal {
  let acc = new Prisma.Decimal(0);
  for (let i = 0; i < values.length; i += 1) {
    acc = acc.plus(toDecimal(values[i], `values[${i}]`));
  }
  return normalizeZeroDecimal(acc);
}

/**
 * Computes exact unrounded line amount for non-negative integer quantities without
 * intermediate rounding.
 */
export function multiplyMoneyByQty(unitAmount: DecimalInput, quantity: number): Prisma.Decimal {
  if (!Number.isSafeInteger(quantity) || quantity < 0) {
    throw new InvalidDecimalInputError("quantity must be a non-negative safe integer");
  }
  return normalizeZeroDecimal(toDecimal(unitAmount, "unitAmount").mul(quantity));
}

/**
 * Computes exact unrounded signed monetary delta for safe integer quantities
 * (supporting Phase 3.1 §9 reversal/refund/adjustment deltas) without intermediate rounding.
 */
export function multiplySignedMoneyDelta(
  unitAmount: DecimalInput,
  signedQuantity: number
): Prisma.Decimal {
  if (!Number.isSafeInteger(signedQuantity)) {
    throw new InvalidDecimalInputError("signedQuantity must be a finite safe integer");
  }
  return normalizeZeroDecimal(toDecimal(unitAmount, "unitAmount").mul(signedQuantity));
}

export function compareMoneyInr(a: DecimalInput, b: DecimalInput): -1 | 0 | 1 {
  const cmp = toDecimal(a, "a").comparedTo(toDecimal(b, "b"));
  if (cmp < 0) return -1;
  if (cmp > 0) return 1;
  return 0;
}

/**
 * Serializes a monetary value using fixed 2-decimal INR string representation
 * (never `-0.00`) suitable for JSON payloads and API responses.
 */
export function formatMoneyInr(value: DecimalInput, fieldName = "amount"): string {
  return roundSignedMoneyInr(value, fieldName).toFixed(2);
}

export function roundWeightKg(value: DecimalInput, fieldName = "weightKg"): Prisma.Decimal {
  const decimal = toDecimal(value, fieldName);
  const rounded = normalizeZeroDecimal(
    decimal.toDecimalPlaces(3, Prisma.Decimal.ROUND_HALF_UP)
  );
  if (rounded.isNegative()) {
    throw new InvalidDecimalInputError(`${fieldName} cannot be negative`);
  }
  return rounded;
}

export function formatWeightKg(value: DecimalInput, fieldName = "weightKg"): string {
  return roundWeightKg(value, fieldName).toFixed(3);
}

export function roundDimensionCm(value: DecimalInput, fieldName = "dimensionCm"): Prisma.Decimal {
  return roundNonNegativeMoneyInr(value, fieldName);
}

export function formatDimensionCm(value: DecimalInput, fieldName = "dimensionCm"): string {
  return roundDimensionCm(value, fieldName).toFixed(2);
}
