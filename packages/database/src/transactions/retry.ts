export const RETRYABLE_TRANSACTION_CODES = new Set(["P2034", "40001", "40P01"]);

const NON_RETRYABLE_CONSTRAINT_CODES = new Set([
  "P2002",
  "P2003",
  "23505",
  "23503",
  "23514",
  "25P02",
]);

export const MAX_SERIALIZABLE_RETRY_ATTEMPTS = 3;
export const RETRY_BASE_DELAY_MS = 25;
export const RETRY_JITTER_WINDOW_MS = 25;

export interface SerializableRetryOptions {
  /**
   * Maximum total attempts including the initial execution (1..3, default 3).
   */
  maxAttempts?: number;
  /**
   * Optional sleep implementation for deterministic offline tests.
   */
  sleepFn?: (ms: number) => Promise<void>;
  /**
   * Optional RNG hook returning [0, 1) for deterministic jitter tests.
   */
  randomFn?: () => number;
  /**
   * Optional observer invoked before each retry delay.
   */
  onRetry?: (info: { attempt: number; delayMs: number; error: unknown }) => void;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function collectStructuredErrorCodes(err: unknown): string[] {
  const codes: string[] = [];
  const seen = new WeakSet<object>();
  const queue: Array<{ node: unknown; depth: number }> = [{ node: err, depth: 0 }];

  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || current.depth > 8) {
      continue;
    }

    const { node, depth } = current;
    if (typeof node !== "object" || node === null) {
      continue;
    }
    if (seen.has(node)) {
      continue;
    }
    seen.add(node);

    const record = node as Record<string, unknown>;
    if (typeof record.code === "string" && record.code.trim().length > 0) {
      codes.push(record.code.trim());
    }

    if (record.meta !== undefined) {
      queue.push({ node: record.meta, depth: depth + 1 });
    }
    if (record.cause !== undefined) {
      queue.push({ node: record.cause, depth: depth + 1 });
    }
    if (record.driverAdapterError !== undefined) {
      queue.push({ node: record.driverAdapterError, depth: depth + 1 });
    }
  }

  return codes;
}

/**
 * Returns true only for approved transient database concurrency errors:
 * Prisma `P2034` and PostgreSQL SQLSTATE `40001` / `40P01`.
 * Explicitly rejects `P2002`, FK/CHECK constraints, validation, and domain errors.
 */
export function isRetryableTransactionError(err: unknown): boolean {
  const codes = collectStructuredErrorCodes(err);
  if (codes.length === 0) {
    return false;
  }

  if (codes.some((code) => NON_RETRYABLE_CONSTRAINT_CODES.has(code))) {
    return false;
  }

  return codes.some((code) => RETRYABLE_TRANSACTION_CODES.has(code));
}

/**
 * Computes bounded / equal-style jitter backoff before attempt `attemptNumber` (`2` or `3`):
 * `delayMs = Math.floor(25 * 2 ** (attemptNumber - 2) + randomFn() * 25)`
 * - Retry 1 (`attemptNumber = 2`): 25–50ms window (`25..49ms`)
 * - Retry 2 (`attemptNumber = 3`): 50–75ms window (`50..74ms`)
 */
export function computeBoundedRetryDelayMs(
  attemptNumber: number,
  randomFn: () => number = Math.random
): number {
  if (!Number.isInteger(attemptNumber) || attemptNumber < 2 || attemptNumber > MAX_SERIALIZABLE_RETRY_ATTEMPTS) {
    throw new RangeError(
      `Invalid retry attemptNumber ${attemptNumber}; expected an integer between 2 and ${MAX_SERIALIZABLE_RETRY_ATTEMPTS}`
    );
  }

  const r = randomFn();
  if (typeof r !== "number" || !Number.isFinite(r) || r < 0 || r >= 1) {
    throw new RangeError("randomFn() must return a finite number in [0, 1)");
  }

  return Math.floor(
    RETRY_BASE_DELAY_MS * 2 ** (attemptNumber - 2) + r * RETRY_JITTER_WINDOW_MS
  );
}

/**
 * Executes a transactional operation with bounded retry on `P2034`, `40001`, and `40P01`.
 * Maximum total attempts is capped at `3` (`1` initial + up to `2` retries).
 * Callbacks MUST be idempotent and MUST NOT perform external HTTP calls or non-transactional side effects.
 */
export async function withSerializableRetry<T>(
  operation: (attempt: number) => Promise<T>,
  options: SerializableRetryOptions = {}
): Promise<T> {
  if (typeof operation !== "function") {
    throw new TypeError("operation callback must be a function");
  }

  const maxAttempts = options.maxAttempts ?? MAX_SERIALIZABLE_RETRY_ATTEMPTS;
  if (
    !Number.isInteger(maxAttempts) ||
    maxAttempts < 1 ||
    maxAttempts > MAX_SERIALIZABLE_RETRY_ATTEMPTS
  ) {
    throw new RangeError(
      `maxAttempts must be an integer between 1 and ${MAX_SERIALIZABLE_RETRY_ATTEMPTS}`
    );
  }

  const sleepFn = options.sleepFn ?? defaultSleep;
  const randomFn = options.randomFn ?? Math.random;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await operation(attempt);
    } catch (err) {
      const canRetry = attempt < maxAttempts && isRetryableTransactionError(err);
      if (!canRetry) {
        throw err;
      }

      const nextAttempt = attempt + 1;
      const delayMs = computeBoundedRetryDelayMs(nextAttempt, randomFn);
      options.onRetry?.({ attempt, delayMs, error: err });
      await sleepFn(delayMs);
    }
  }

  throw new Error("Unreachable retry loop state");
}
