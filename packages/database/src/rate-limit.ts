import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { prisma as defaultPrisma } from "./client";

/**
 * ==============================================================================
 * OMS Authentication Rate Limiting & Cooldown Protection Engine
 *
 * Implements production-quality PostgreSQL + Prisma abuse protection:
 * 1. Account + Source Throttling: 5 consecutive failures per account/source
 *    in 15 minutes triggers a 15-minute cooldown (with progressive backoff).
 * 2. Anti-Account-Denial-of-Service: Locks out the specific (account, IP) pair ONLY.
 *    Legitimate account owners logging in from their own IP are NEVER denied access
 *    merely because an external attacker spammed their email address.
 * 3. Degraded Mode on Unknown Source: Requests without verified source IP never
 *    create shared account/IP cooldowns, eliminating unknown-source lockout vectors.
 * 4. IP-Wide Credential Stuffing Throttling: 20 failed attempts from a single IP
 *    across multiple accounts in 15 minutes triggers a 30-minute IP cooldown.
 * 5. Password Recovery Anti-DoS: Throttling is bound per (account, source) and
 *    per-IP, preventing an attacker from denying recovery to legitimate owners.
 * 6. Dedicated 64-Hex Secret: Strictly validated 32-byte (64 hex char) secret
 *    independent of session inactivity cookies.
 * 7. PostgreSQL Atomic Concurrency: Native atomic UPSERT via parameterized SQL
 *    (INSERT ... ON CONFLICT DO UPDATE) eliminating transaction aborts, P2002
 *    deadlocks, and lost update race conditions. Includes clean non-aborted ORM retry fallback.
 * 8. Privacy by Design: Never stores raw emails or raw IP addresses. Identifiers
 *    are keyed HMAC-SHA256 digests.
 * ==============================================================================
 */

// ------------------------------------------------------------------------------
// Policy Thresholds and Window Configurations
// ------------------------------------------------------------------------------
export const RATE_LIMIT_CONFIG = {
  // Control 1: Account + IP Combination
  ACCOUNT_IP: {
    MAX_ATTEMPTS: 5,
    WINDOW_MS: 15 * 60 * 1000, // 15 minutes
    BASE_COOLDOWN_MS: 15 * 60 * 1000, // 15 minutes
    MAX_COOLDOWN_MS: 24 * 60 * 60 * 1000, // 24 hours max
  },
  // Control 2: Single IP across accounts (Credential Stuffing / Spray)
  IP: {
    MAX_ATTEMPTS: 20,
    WINDOW_MS: 15 * 60 * 1000, // 15 minutes
    BASE_COOLDOWN_MS: 30 * 60 * 1000, // 30 minutes
    MAX_COOLDOWN_MS: 24 * 60 * 60 * 1000, // 24 hours max
  },
  // Control 3: Password Recovery Throttling per (Account + Source) - Anti-DoS
  RECOVERY_SOURCE_ACCOUNT: {
    MAX_ATTEMPTS: 3,
    WINDOW_MS: 15 * 60 * 1000, // 15 minutes
    BASE_COOLDOWN_MS: 15 * 60 * 1000, // 15 minutes
    MAX_COOLDOWN_MS: 24 * 60 * 60 * 1000,
  },
  // Control 4: Password Recovery Throttling (Per IP)
  RECOVERY_IP: {
    MAX_ATTEMPTS: 10,
    WINDOW_MS: 15 * 60 * 1000, // 15 minutes
    BASE_COOLDOWN_MS: 30 * 60 * 1000, // 30 minutes
    MAX_COOLDOWN_MS: 24 * 60 * 60 * 1000,
  },
  // Control 5: Registration Throttling (Per IP)
  REGISTER_IP: {
    MAX_ATTEMPTS: 10,
    WINDOW_MS: 15 * 60 * 1000, // 15 minutes
    BASE_COOLDOWN_MS: 30 * 60 * 1000, // 30 minutes
    MAX_COOLDOWN_MS: 24 * 60 * 60 * 1000,
  },
  // Control 6: Authenticated Password Change Verification Throttling (Per Account + IP)
  PASSWORD_CHANGE_ACCOUNT_IP: {
    MAX_ATTEMPTS: 5,
    WINDOW_MS: 15 * 60 * 1000, // 15 minutes
    BASE_COOLDOWN_MS: 15 * 60 * 1000, // 15 minutes
    MAX_COOLDOWN_MS: 24 * 60 * 60 * 1000,
  },
  CLEANUP: {
    RETENTION_MS: 24 * 60 * 60 * 1000, // Keep records for 24h after expiry before pruning
    THROTTLE_INTERVAL_MS: 60 * 60 * 1000, // Opportunistic cleanup at most once per hour
  },
} as const;

export const HEX_64_REGEX = /^[0-9a-fA-F]{64}$/;

/**
 * Constant-time string comparison to prevent timing side-channel disclosure.
 * Strictly verifies that both inputs are non-empty strings and equal in byte length
 * before executing crypto.timingSafeEqual. Zero padding is applied.
 */
export function safeSecretCompare(
  provided: string | null | undefined,
  expected: string | null | undefined
): boolean {
  if (typeof provided !== "string" || typeof expected !== "string") {
    return false;
  }
  const trimmedProvided = provided.trim();
  const trimmedExpected = expected.trim();
  if (trimmedProvided.length === 0 || trimmedExpected.length === 0) {
    return false;
  }
  const bufProvided = Buffer.from(trimmedProvided, "utf8");
  const bufExpected = Buffer.from(trimmedExpected, "utf8");
  if (bufProvided.length !== bufExpected.length) {
    return false;
  }
  return timingSafeEqual(bufProvided, bufExpected);
}

/**
 * Parameterized PostgreSQL Atomic UPSERT:
 * Positional Parameter Mappings:
 * $1: id (TEXT)
 * $2: bucketKey (TEXT)
 * $3: bucketType (TEXT)
 * $4: now (TIMESTAMP(3))
 * $5: windowDurationMs (DOUBLE PRECISION)
 * $6: maxAttempts (INTEGER)
 * $7: baseCooldownMs (DOUBLE PRECISION)
 * $8: cooldownMultiplier (DOUBLE PRECISION, default 2.0)
 * $9: maxCooldownMs (DOUBLE PRECISION, 24h = 86400000.0)
 *
 * Interval Arithmetic & Caps:
 * - Window cutoff: $4 - ($5::double precision * INTERVAL '1 millisecond')
 * - Progressive cooldown: $4 + (LEAST($7::double precision * power($8::double precision, LEAST(GREATEST("AuthRateLimit"."cooldownCount", 0), 10)::double precision), $9::double precision) * INTERVAL '1 millisecond')
 * - Strictly enforces 24-hour maximum via LEAST(..., $9::double precision).
 * - Capping the exponent at 10 guarantees zero numeric overflow or invalid interval ranges on large cooldown counts.
 */
export const ATOMIC_UPSERT_SQL = `
INSERT INTO "AuthRateLimit" (
  "id",
  "bucketKey",
  "bucketType",
  "attempts",
  "windowStartTime",
  "blockedUntil",
  "cooldownCount",
  "lastAttemptAt",
  "createdAt",
  "updatedAt"
) VALUES (
  $1,
  $2,
  $3,
  1,
  $4,
  CASE WHEN 1 >= $6 THEN $4 + ($7::double precision * INTERVAL '1 millisecond') ELSE NULL END,
  CASE WHEN 1 >= $6 THEN 1 ELSE 0 END,
  $4,
  $4,
  $4
)
ON CONFLICT ("bucketKey") DO UPDATE SET
  "attempts" = CASE
    WHEN ("AuthRateLimit"."blockedUntil" IS NULL OR "AuthRateLimit"."blockedUntil" <= $4)
     AND "AuthRateLimit"."windowStartTime" <= ($4 - ($5::double precision * INTERVAL '1 millisecond'))
    THEN 1
    ELSE "AuthRateLimit"."attempts" + 1
  END,
  "windowStartTime" = CASE
    WHEN ("AuthRateLimit"."blockedUntil" IS NULL OR "AuthRateLimit"."blockedUntil" <= $4)
     AND "AuthRateLimit"."windowStartTime" <= ($4 - ($5::double precision * INTERVAL '1 millisecond'))
    THEN $4
    ELSE "AuthRateLimit"."windowStartTime"
  END,
  "cooldownCount" = CASE
    WHEN ("AuthRateLimit"."blockedUntil" IS NULL OR "AuthRateLimit"."blockedUntil" <= $4)
     AND "AuthRateLimit"."windowStartTime" <= ($4 - ($5::double precision * INTERVAL '1 millisecond'))
    THEN CASE WHEN 1 >= $6 THEN 1 ELSE 0 END
    WHEN "AuthRateLimit"."attempts" + 1 >= $6
    THEN "AuthRateLimit"."cooldownCount" + 1
    ELSE "AuthRateLimit"."cooldownCount"
  END,
  "blockedUntil" = CASE
    WHEN ("AuthRateLimit"."blockedUntil" IS NULL OR "AuthRateLimit"."blockedUntil" <= $4)
     AND "AuthRateLimit"."windowStartTime" <= ($4 - ($5::double precision * INTERVAL '1 millisecond'))
    THEN CASE WHEN 1 >= $6 THEN $4 + ($7::double precision * INTERVAL '1 millisecond') ELSE NULL END
    WHEN "AuthRateLimit"."attempts" + 1 >= $6
    THEN $4 + (LEAST(
           $7::double precision * power($8::double precision, LEAST(GREATEST("AuthRateLimit"."cooldownCount", 0), 10)::double precision),
           $9::double precision
         ) * INTERVAL '1 millisecond')
    ELSE "AuthRateLimit"."blockedUntil"
  END,
  "lastAttemptAt" = $4,
  "updatedAt" = $4
RETURNING
  "attempts",
  "blockedUntil",
  "cooldownCount";
`.trim();

export type BucketType =
  | "ACCOUNT_IP"
  | "IP"
  | "RECOVERY_SOURCE_ACCOUNT"
  | "RECOVERY_IP"
  | "RECOVERY_EMAIL"
  | "REGISTER_IP"
  | "PASSWORD_CHANGE_ACCOUNT_IP";

export type TrustedProxyStrategy = "none" | "cloudflare" | "reverse-proxy" | "forwarded";

export interface ExtractClientIpOptions {
  strategy?: TrustedProxyStrategy;
  trustedHops?: number;
}

export interface RateLimitCheckResult {
  allowed: boolean;
  retryAfterSeconds?: number;
  blockedUntil?: Date;
  reason?:
    | "ACCOUNT_IP_COOLDOWN"
    | "IP_COOLDOWN"
    | "RECOVERY_SOURCE_ACCOUNT_COOLDOWN"
    | "RECOVERY_IP_COOLDOWN"
    | "REGISTER_IP_COOLDOWN"
    | "PASSWORD_CHANGE_COOLDOWN"
    | "UNTRUSTED_SOURCE";
  remainingAttempts?: number;
  degradedMode?: boolean;
}

export interface RateLimitRecordResult {
  blocked: boolean;
  attempts: number;
  blockedUntil?: Date | null;
  cooldownCount: number;
  degradedMode?: boolean;
}

let lastCleanupExecutionMs = 0;

export function getLastCleanupExecutionMs(): number {
  return lastCleanupExecutionMs;
}

export function setLastCleanupExecutionMs(ms: number): void {
  lastCleanupExecutionMs = ms;
}

// ------------------------------------------------------------------------------
// Secret Retrieval & Keyed Hashing Utilities
// ------------------------------------------------------------------------------

/**
 * Retrieves the secret used for HMAC-SHA256 rate-limit hashing.
 * Strictly requires AUTH_THROTTLE_SECRET as a 64-hexadecimal character string (32 bytes entropy).
 * Does NOT fall back to SESSION_INACTIVITY_SECRET.
 */
export function getThrottleSigningSecret(customSecret?: string): string {
  if (customSecret) {
    const trimmed = customSecret.trim();
    if (HEX_64_REGEX.test(trimmed)) {
      return trimmed;
    }
    throw new Error(
      "AUTH_THROTTLE_SECRET must be configured as a 64-character hexadecimal string (32 bytes entropy)."
    );
  }

  const authSecret = process.env.AUTH_THROTTLE_SECRET;
  if (authSecret) {
    const trimmed = authSecret.trim();
    if (HEX_64_REGEX.test(trimmed)) {
      return trimmed;
    }
    throw new Error(
      "AUTH_THROTTLE_SECRET must be configured as a 64-character hexadecimal string (32 bytes entropy)."
    );
  }

  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "AUTH_THROTTLE_SECRET is required in production and must be a 64-character hexadecimal string (generate with: openssl rand -hex 32)."
    );
  }

  // Safe deterministic dev fallback (64 hex characters / 32 bytes)
  return "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
}

/**
 * Normalizes an email address consistently before generating keyed identifiers.
 * Trims leading/trailing whitespace and converts to lowercase.
 */
export function normalizeEmail(email: string | null | undefined): string {
  if (!email || typeof email !== "string") return "";
  return email.trim().toLowerCase();
}

/**
 * Computes an HMAC-SHA256 hex string using the dedicated throttle secret.
 */
export function computeKeyedHash(data: string, secret?: string): string {
  const activeSecret = getThrottleSigningSecret(secret);
  return createHmac("sha256", activeSecret).update(data).digest("hex");
}

/**
 * Generates an internal cryptographic bucket key.
 * Never exposes or stores raw emails or raw IPs.
 */
export function computeBucketKey(type: BucketType, identifier: string, secret?: string): string {
  const activeSecret = getThrottleSigningSecret(secret);
  return createHmac("sha256", activeSecret).update(`${type}:${identifier}`).digest("hex");
}

// ------------------------------------------------------------------------------
// Trusted Client IP Extraction Strategy
// ------------------------------------------------------------------------------

export function isValidIp(ip: string): boolean {
  if (!ip || typeof ip !== "string") return false;
  return isIP(ip.trim()) !== 0;
}

/**
 * Extracts client IP only through headers that are trustworthy in the configured deployment environment.
 * Conservative configurable strategy:
 * - "none" (default): Do NOT trust proxy headers. Fall back to unknown_source.
 * - "cloudflare": Cloudflare edge proxy terminates TLS and provides sanitized cf-connecting-ip.
 * - "reverse-proxy": Single trusted upstream proxy sets x-real-ip.
 * - "forwarded": Evaluates x-forwarded-for from the right based on TRUSTED_PROXY_HOPS.
 */
let warnedDegradedProxyStrategy = false;

export function extractClientIp(
  headersLike?: Headers | Record<string, string | string[] | undefined> | null,
  options?: ExtractClientIpOptions
): string {
  const strategy: TrustedProxyStrategy = (
    options?.strategy ||
    (process.env.TRUSTED_PROXY_STRATEGY as TrustedProxyStrategy) ||
    "none"
  ).toLowerCase() as TrustedProxyStrategy;

  if (
    strategy === "none" &&
    process.env.NODE_ENV === "production" &&
    !warnedDegradedProxyStrategy
  ) {
    warnedDegradedProxyStrategy = true;
    console.warn(
      "[AuthRateLimit] TRUSTED_PROXY_STRATEGY is 'none' in production; client IP extraction is degraded to 'unknown_source'."
    );
  }

  const trustedHops = options?.trustedHops ?? (
    process.env.TRUSTED_PROXY_HOPS ? parseInt(process.env.TRUSTED_PROXY_HOPS, 10) : 1
  );

  // If no headers provided
  if (!headersLike) {
    return process.env.NODE_ENV === "development" ? "127.0.0.1" : "unknown_source";
  }

  const getHeader = (name: string): string | undefined => {
    if (typeof (headersLike as Headers).get === "function") {
      return (headersLike as Headers).get(name) || undefined;
    }
    const val =
      (headersLike as Record<string, string | string[] | undefined>)[name] ||
      (headersLike as Record<string, string | string[] | undefined>)[name.toLowerCase()];
    if (Array.isArray(val)) return val[0];
    return val;
  };

  if (strategy === "cloudflare") {
    const cfIp = getHeader("cf-connecting-ip");
    if (cfIp && isValidIp(cfIp)) {
      return cfIp.trim();
    }
    return "unknown_source";
  }

  if (strategy === "reverse-proxy") {
    const realIp = getHeader("x-real-ip");
    if (realIp && isValidIp(realIp)) {
      return realIp.trim();
    }
    return "unknown_source";
  }

  if (strategy === "forwarded") {
    const forwarded = getHeader("x-forwarded-for");
    if (forwarded && typeof forwarded === "string") {
      const ips = forwarded.split(",").map((s) => s.trim()).filter(Boolean);
      const targetIndex = ips.length - Math.max(1, trustedHops);
      if (targetIndex >= 0 && ips[targetIndex] && isValidIp(ips[targetIndex])) {
        return ips[targetIndex];
      }
    }
    return "unknown_source";
  }

  // Strategy === "none": Proxy headers are not trusted
  if (process.env.NODE_ENV === "development") {
    return "127.0.0.1";
  }

  return "unknown_source";
}

// ------------------------------------------------------------------------------
// Cooldown Escalation Logic
// ------------------------------------------------------------------------------

/**
 * Computes progressive cooldown duration based on escalation count:
 * Duration = BaseCooldown * 2^(cooldownCount), capped at MaxCooldown.
 */
export function calculateCooldownMs(
  baseCooldownMs: number,
  cooldownCount: number,
  maxCooldownMs: number
): number {
  const safeExponent = Math.min(Math.max(0, cooldownCount), 10);
  const multiplier = Math.pow(2, safeExponent);
  const calculated = baseCooldownMs * multiplier;
  return Math.min(calculated, maxCooldownMs);
}

// ------------------------------------------------------------------------------
// Core Rate Limiting Operations (PostgreSQL + Prisma)
// ------------------------------------------------------------------------------

export interface AuthRateLimitRecord {
  id?: string;
  bucketKey: string;
  bucketType: string;
  attempts: number;
  windowStartTime: Date;
  blockedUntil: Date | null;
  cooldownCount: number;
  lastAttemptAt?: Date;
}

export interface RateLimitBucketConfig {
  MAX_ATTEMPTS: number;
  WINDOW_MS: number;
  BASE_COOLDOWN_MS: number;
  MAX_COOLDOWN_MS: number;
}

export interface RateLimitPrismaClient {
  authRateLimit: {
    findUnique: (args: { where: { bucketKey: string } }) => Promise<AuthRateLimitRecord | null>;
    create: (args: {
      data: {
        bucketKey: string;
        bucketType: BucketType;
        attempts: number;
        windowStartTime: Date;
        blockedUntil: Date | null;
        cooldownCount: number;
        lastAttemptAt: Date;
      };
    }) => Promise<AuthRateLimitRecord>;
    update: (args: {
      where: { bucketKey: string };
      data: {
        attempts: number;
        windowStartTime?: Date;
        blockedUntil: Date | null;
        cooldownCount: number;
        lastAttemptAt: Date;
      };
    }) => Promise<AuthRateLimitRecord>;
    deleteMany: (args: {
      where:
        | { bucketKey: string }
        | {
            AND: [
              { windowStartTime: { lt: Date } },
              { OR: [{ blockedUntil: null }, { blockedUntil: { lt: Date } }] },
            ];
          };
    }) => Promise<{ count: number }>;
  };
  $queryRawUnsafe?: (query: string, ...values: unknown[]) => Promise<unknown>;
}

export interface RateLimitOptions {
  email?: string;
  clientIp: string;
  type: "LOGIN" | "RECOVERY" | "REGISTER" | "PASSWORD_CHANGE";
  prismaClient?: RateLimitPrismaClient;
  secret?: string;
}

function resolveDbClient(prismaClient?: RateLimitPrismaClient): RateLimitPrismaClient {
  return prismaClient ?? (defaultPrisma as unknown as RateLimitPrismaClient);
}

function isUniqueConstraintError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const candidate = err as { code?: unknown; message?: unknown };
  return (
    candidate.code === "P2002" ||
    (typeof candidate.message === "string" && candidate.message.includes("Unique constraint"))
  );
}

/**
 * Checks whether an incoming authentication or recovery attempt is currently throttled.
 * In unknown-source degraded mode, does not evaluate against shared buckets.
 */
export async function checkRateLimit(options: RateLimitOptions): Promise<RateLimitCheckResult> {
  const db = resolveDbClient(options.prismaClient);
  const now = new Date();
  const secret = options.secret;

  try {
    const clientIp = options.clientIp || "unknown_source";

    // Degraded Mode: Client IP cannot be verified
    if (clientIp === "unknown_source" || !isValidIp(clientIp)) {
      return {
        allowed: true,
        degradedMode: true,
        reason: "UNTRUSTED_SOURCE",
      };
    }

    const ipHash = computeKeyedHash(`ip:${clientIp}`, secret);

    if (options.type === "LOGIN") {
      const email = normalizeEmail(options.email);
      const accountHash = email ? computeKeyedHash(`account:${email}`, secret) : "anonymous";

      // 1. Check Account + IP Bucket
      const accountIpKey = computeBucketKey("ACCOUNT_IP", `${accountHash}:${ipHash}`, secret);
      const accountIpRecord = await db.authRateLimit.findUnique({
        where: { bucketKey: accountIpKey },
      });

      if (accountIpRecord && accountIpRecord.blockedUntil && accountIpRecord.blockedUntil > now) {
        const retryAfterSeconds = Math.max(
          1,
          Math.ceil((accountIpRecord.blockedUntil.getTime() - now.getTime()) / 1000)
        );
        return {
          allowed: false,
          retryAfterSeconds,
          blockedUntil: accountIpRecord.blockedUntil,
          reason: "ACCOUNT_IP_COOLDOWN",
          remainingAttempts: 0,
        };
      }

      // 2. Check IP-wide Bucket
      const ipKey = computeBucketKey("IP", ipHash, secret);
      const ipRecord = await db.authRateLimit.findUnique({
        where: { bucketKey: ipKey },
      });

      if (ipRecord && ipRecord.blockedUntil && ipRecord.blockedUntil > now) {
        const retryAfterSeconds = Math.max(
          1,
          Math.ceil((ipRecord.blockedUntil.getTime() - now.getTime()) / 1000)
        );
        return {
          allowed: false,
          retryAfterSeconds,
          blockedUntil: ipRecord.blockedUntil,
          reason: "IP_COOLDOWN",
          remainingAttempts: 0,
        };
      }

      const isWindowExpired =
        Boolean(accountIpRecord) &&
        now.getTime() - accountIpRecord!.windowStartTime.getTime() >=
          RATE_LIMIT_CONFIG.ACCOUNT_IP.WINDOW_MS;
      const currentAttempts =
        accountIpRecord && !isWindowExpired ? accountIpRecord.attempts : 0;
      const remainingAttempts = Math.max(
        0,
        RATE_LIMIT_CONFIG.ACCOUNT_IP.MAX_ATTEMPTS - currentAttempts
      );

      return {
        allowed: true,
        remainingAttempts,
      };
    } else if (options.type === "RECOVERY") {
      // RECOVERY flow (Source-Bound Anti-DoS)
      const email = normalizeEmail(options.email);
      const accountHash = email ? computeKeyedHash(`account:${email}`, secret) : "anonymous";

      // 1. Check Source-Bound Account Recovery Bucket (Per Account + IP)
      const recoveryAccountKey = computeBucketKey(
        "RECOVERY_SOURCE_ACCOUNT",
        `${accountHash}:${ipHash}`,
        secret
      );
      const accountRecord = await db.authRateLimit.findUnique({
        where: { bucketKey: recoveryAccountKey },
      });

      if (accountRecord && accountRecord.blockedUntil && accountRecord.blockedUntil > now) {
        const retryAfterSeconds = Math.max(
          1,
          Math.ceil((accountRecord.blockedUntil.getTime() - now.getTime()) / 1000)
        );
        return {
          allowed: false,
          retryAfterSeconds,
          blockedUntil: accountRecord.blockedUntil,
          reason: "RECOVERY_SOURCE_ACCOUNT_COOLDOWN",
          remainingAttempts: 0,
        };
      }

      // 2. Check IP-Wide Recovery Bucket
      const recoveryIpKey = computeBucketKey("RECOVERY_IP", ipHash, secret);
      const ipRecord = await db.authRateLimit.findUnique({
        where: { bucketKey: recoveryIpKey },
      });

      if (ipRecord && ipRecord.blockedUntil && ipRecord.blockedUntil > now) {
        const retryAfterSeconds = Math.max(
          1,
          Math.ceil((ipRecord.blockedUntil.getTime() - now.getTime()) / 1000)
        );
        return {
          allowed: false,
          retryAfterSeconds,
          blockedUntil: ipRecord.blockedUntil,
          reason: "RECOVERY_IP_COOLDOWN",
          remainingAttempts: 0,
        };
      }

      return { allowed: true };
    } else if (options.type === "REGISTER") {
      const registerIpKey = computeBucketKey("REGISTER_IP", ipHash, secret);
      const registerIpRecord = await db.authRateLimit.findUnique({
        where: { bucketKey: registerIpKey },
      });

      if (registerIpRecord && registerIpRecord.blockedUntil && registerIpRecord.blockedUntil > now) {
        const retryAfterSeconds = Math.max(
          1,
          Math.ceil((registerIpRecord.blockedUntil.getTime() - now.getTime()) / 1000)
        );
        return {
          allowed: false,
          retryAfterSeconds,
          blockedUntil: registerIpRecord.blockedUntil,
          reason: "REGISTER_IP_COOLDOWN",
          remainingAttempts: 0,
        };
      }

      const isWindowExpired =
        Boolean(registerIpRecord) &&
        now.getTime() - registerIpRecord!.windowStartTime.getTime() >=
          RATE_LIMIT_CONFIG.REGISTER_IP.WINDOW_MS;
      const currentAttempts =
        registerIpRecord && !isWindowExpired ? registerIpRecord.attempts : 0;
      const remainingAttempts = Math.max(
        0,
        RATE_LIMIT_CONFIG.REGISTER_IP.MAX_ATTEMPTS - currentAttempts
      );

      return {
        allowed: true,
        remainingAttempts,
      };
    } else {
      // PASSWORD_CHANGE flow (Per Account + IP)
      const email = normalizeEmail(options.email);
      const accountHash = email ? computeKeyedHash(`account:${email}`, secret) : "anonymous";
      const passwordChangeKey = computeBucketKey(
        "PASSWORD_CHANGE_ACCOUNT_IP",
        `${accountHash}:${ipHash}`,
        secret
      );
      const record = await db.authRateLimit.findUnique({
        where: { bucketKey: passwordChangeKey },
      });

      if (record && record.blockedUntil && record.blockedUntil > now) {
        const retryAfterSeconds = Math.max(
          1,
          Math.ceil((record.blockedUntil.getTime() - now.getTime()) / 1000)
        );
        return {
          allowed: false,
          retryAfterSeconds,
          blockedUntil: record.blockedUntil,
          reason: "PASSWORD_CHANGE_COOLDOWN",
          remainingAttempts: 0,
        };
      }

      const isWindowExpired =
        Boolean(record) &&
        now.getTime() - record!.windowStartTime.getTime() >=
          RATE_LIMIT_CONFIG.PASSWORD_CHANGE_ACCOUNT_IP.WINDOW_MS;
      const currentAttempts = record && !isWindowExpired ? record.attempts : 0;
      const remainingAttempts = Math.max(
        0,
        RATE_LIMIT_CONFIG.PASSWORD_CHANGE_ACCOUNT_IP.MAX_ATTEMPTS - currentAttempts
      );

      return {
        allowed: true,
        remainingAttempts,
      };
    }
  } catch (err) {
    console.error("[RateLimit Check Error - Fallback to Provider]", err);
    return { allowed: true };
  }
}

/**
 * Records a failed authentication attempt atomically in PostgreSQL.
 * In unknown-source degraded mode, does not record attempts to prevent shared lockouts.
 */
export async function recordFailedAttempt(
  options: RateLimitOptions
): Promise<RateLimitRecordResult> {
  const db = resolveDbClient(options.prismaClient);
  const now = new Date();
  const secret = options.secret;

  try {
    const clientIp = options.clientIp || "unknown_source";

    // Degraded Mode: Never record attempts under unknown_source
    if (clientIp === "unknown_source" || !isValidIp(clientIp)) {
      triggerOpportunisticCleanup(db);
      return {
        blocked: false,
        attempts: 0,
        blockedUntil: null,
        cooldownCount: 0,
        degradedMode: true,
      };
    }

    const ipHash = computeKeyedHash(`ip:${clientIp}`, secret);

    if (options.type === "LOGIN") {
      const email = normalizeEmail(options.email);
      const accountHash = email ? computeKeyedHash(`account:${email}`, secret) : "anonymous";
      const accountIpKey = computeBucketKey("ACCOUNT_IP", `${accountHash}:${ipHash}`, secret);

      // 1. Atomically record for ACCOUNT_IP bucket
      const accountIpResult = await recordBucketAttempt({
        db,
        bucketKey: accountIpKey,
        bucketType: "ACCOUNT_IP",
        config: RATE_LIMIT_CONFIG.ACCOUNT_IP,
        now,
      });

      // 2. Atomically record for IP-wide bucket
      const ipKey = computeBucketKey("IP", ipHash, secret);
      await recordBucketAttempt({
        db,
        bucketKey: ipKey,
        bucketType: "IP",
        config: RATE_LIMIT_CONFIG.IP,
        now,
      });

      triggerOpportunisticCleanup(db);
      return accountIpResult;
    } else if (options.type === "RECOVERY") {
      // RECOVERY failure / attempt (Source-Bound Anti-DoS)
      const email = normalizeEmail(options.email);
      const accountHash = email ? computeKeyedHash(`account:${email}`, secret) : "anonymous";
      const recoveryAccountKey = computeBucketKey(
        "RECOVERY_SOURCE_ACCOUNT",
        `${accountHash}:${ipHash}`,
        secret
      );

      const accountResult = await recordBucketAttempt({
        db,
        bucketKey: recoveryAccountKey,
        bucketType: "RECOVERY_SOURCE_ACCOUNT",
        config: RATE_LIMIT_CONFIG.RECOVERY_SOURCE_ACCOUNT,
        now,
      });

      const recoveryIpKey = computeBucketKey("RECOVERY_IP", ipHash, secret);
      await recordBucketAttempt({
        db,
        bucketKey: recoveryIpKey,
        bucketType: "RECOVERY_IP",
        config: RATE_LIMIT_CONFIG.RECOVERY_IP,
        now,
      });

      triggerOpportunisticCleanup(db);
      return accountResult;
    } else if (options.type === "REGISTER") {
      const registerIpKey = computeBucketKey("REGISTER_IP", ipHash, secret);
      const registerResult = await recordBucketAttempt({
        db,
        bucketKey: registerIpKey,
        bucketType: "REGISTER_IP",
        config: RATE_LIMIT_CONFIG.REGISTER_IP,
        now,
      });

      triggerOpportunisticCleanup(db);
      return registerResult;
    } else {
      const email = normalizeEmail(options.email);
      const accountHash = email ? computeKeyedHash(`account:${email}`, secret) : "anonymous";
      const passwordChangeKey = computeBucketKey(
        "PASSWORD_CHANGE_ACCOUNT_IP",
        `${accountHash}:${ipHash}`,
        secret
      );
      const result = await recordBucketAttempt({
        db,
        bucketKey: passwordChangeKey,
        bucketType: "PASSWORD_CHANGE_ACCOUNT_IP",
        config: RATE_LIMIT_CONFIG.PASSWORD_CHANGE_ACCOUNT_IP,
        now,
      });

      triggerOpportunisticCleanup(db);
      return result;
    }
  } catch (err) {
    console.error("[RateLimit Record Failed Attempt Error]", err);
    return {
      blocked: false,
      attempts: 1,
      blockedUntil: null,
      cooldownCount: 0,
    };
  }
}

/**
 * Internal helper: Updates an existing bucket record atomically in Prisma ORM.
 */
async function updateExistingBucket(
  db: RateLimitPrismaClient,
  existing: AuthRateLimitRecord,
  config: RateLimitBucketConfig,
  now: Date
): Promise<RateLimitRecordResult> {
  const windowElapsed = now.getTime() - existing.windowStartTime.getTime();
  const isWindowExpired = windowElapsed >= config.WINDOW_MS;
  const isCurrentlyBlocked = Boolean(existing.blockedUntil && existing.blockedUntil > now);

  if (isWindowExpired && !isCurrentlyBlocked) {
    // Reset window cleanly (exact parity with ATOMIC_UPSERT_SQL window-reset branch)
    const blocked = 1 >= config.MAX_ATTEMPTS;
    const blockedUntil = blocked
      ? new Date(now.getTime() + config.BASE_COOLDOWN_MS)
      : null;
    const cooldownCount = blocked ? 1 : 0;

    const updated = await db.authRateLimit.update({
      where: { bucketKey: existing.bucketKey },
      data: {
        attempts: 1,
        windowStartTime: now,
        blockedUntil,
        cooldownCount,
        lastAttemptAt: now,
      },
    });

    return {
      blocked,
      attempts: updated.attempts,
      blockedUntil: updated.blockedUntil,
      cooldownCount: updated.cooldownCount,
    };
  }

  // Within window: Increment attempts
  const newAttempts = existing.attempts + 1;
  let blockedUntil = existing.blockedUntil;
  let newCooldownCount = existing.cooldownCount;
  let blocked = isCurrentlyBlocked;

  if (newAttempts >= config.MAX_ATTEMPTS) {
    const cooldownMs = calculateCooldownMs(
      config.BASE_COOLDOWN_MS,
      existing.cooldownCount,
      config.MAX_COOLDOWN_MS
    );
    blockedUntil = new Date(now.getTime() + cooldownMs);
    newCooldownCount = existing.cooldownCount + 1;
    blocked = true;
  }

  const updated = await db.authRateLimit.update({
    where: { bucketKey: existing.bucketKey },
    data: {
      attempts: newAttempts,
      blockedUntil,
      cooldownCount: newCooldownCount,
      lastAttemptAt: now,
    },
  });

  return {
    blocked,
    attempts: updated.attempts,
    blockedUntil: updated.blockedUntil,
    cooldownCount: updated.cooldownCount,
  };
}

/**
 * Internal helper: Clean ORM retry path that NEVER reuses an aborted transaction.
 */
async function recordBucketAttemptWithOrm(params: {
  db: RateLimitPrismaClient;
  bucketKey: string;
  bucketType: BucketType;
  config: RateLimitBucketConfig;
  now: Date;
}): Promise<RateLimitRecordResult> {
  const { db, bucketKey, bucketType, config, now } = params;

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const existing = await db.authRateLimit.findUnique({
        where: { bucketKey },
      });

      if (existing) {
        return await updateExistingBucket(db, existing, config, now);
      }

      const blocked = 1 >= config.MAX_ATTEMPTS;
      const blockedUntil = blocked
        ? new Date(now.getTime() + config.BASE_COOLDOWN_MS)
        : null;

      const created = await db.authRateLimit.create({
        data: {
          bucketKey,
          bucketType,
          attempts: 1,
          windowStartTime: now,
          blockedUntil,
          cooldownCount: blocked ? 1 : 0,
          lastAttemptAt: now,
        },
      });

      return {
        blocked,
        attempts: created.attempts,
        blockedUntil: created.blockedUntil,
        cooldownCount: created.cooldownCount,
      };
    } catch (err: unknown) {
      // Race condition: Another request created the bucket between findUnique and create.
      // On unique constraint violation (P2002), loop to attempt 1 in a CLEAN non-aborted statement!
      if (attempt === 0 && isUniqueConstraintError(err)) {
        continue;
      }
      throw err;
    }
  }

  throw new Error("Failed to record rate limit attempt after retry");
}

/**
 * Internal helper: Atomically updates or creates a rate limit bucket in Prisma.
 * Prefers native PostgreSQL parameterized atomic UPSERT (INSERT ... ON CONFLICT DO UPDATE).
 * Falls back to clean non-aborted ORM retry loop when raw query execution is unavailable.
 */
async function recordBucketAttempt(params: {
  db: RateLimitPrismaClient;
  bucketKey: string;
  bucketType: BucketType;
  config: RateLimitBucketConfig;
  now: Date;
}): Promise<RateLimitRecordResult> {
  const { db, bucketKey, bucketType, config, now } = params;

  // Primary Production Path: Native PostgreSQL parameterized atomic UPSERT
  // Concurrency-safe: serialized at row-level lock, evaluates attempts + cooldown atomically.
  if (typeof db.$queryRawUnsafe === "function") {
    try {
      const recordId = `rl_${randomUUID()}`;

      const rows = await db.$queryRawUnsafe(
        ATOMIC_UPSERT_SQL,
        recordId,
        bucketKey,
        bucketType,
        now,
        config.WINDOW_MS,
        config.MAX_ATTEMPTS,
        config.BASE_COOLDOWN_MS,
        2.0, // COOLDOWN_MULTIPLIER
        config.MAX_COOLDOWN_MS
      );

      if (Array.isArray(rows) && rows.length > 0) {
        const row = rows[0] as {
          attempts: number;
          blockedUntil: Date | string | null;
          cooldownCount: number;
        };
        const blockedUntil = row.blockedUntil ? new Date(row.blockedUntil) : null;
        return {
          blocked: Boolean(blockedUntil && blockedUntil > now),
          attempts: Number(row.attempts),
          blockedUntil,
          cooldownCount: Number(row.cooldownCount),
        };
      }
      throw new Error("Atomic UPSERT returned empty result set");
    } catch (rawErr: unknown) {
      // In production, NEVER silently fall back to an unsafe read-then-write ORM implementation.
      // Re-throw so caller logs a sanitized operational error and fails safely.
      console.error("[RateLimit Atomic UPSERT Operational Error]", {
        bucketType,
        message: rawErr instanceof Error ? rawErr.message : "Unknown database error during atomic UPSERT",
      });
      throw rawErr;
    }
  }

  // Isolated Test/Mock Path ONLY:
  // When $queryRawUnsafe is not provided on the mock client (e.g., pure unit tests without raw SQL simulation)
  return await recordBucketAttemptWithOrm(params);
}

/**
 * Resets the rate limit bucket for a successful authentication event.
 * Clears failed attempts and active cooldowns for the specific (Account, IP) combination.
 */
export async function resetRateLimit(options: RateLimitOptions): Promise<void> {
  const db = resolveDbClient(options.prismaClient);
  const secret = options.secret;

  try {
    const clientIp = options.clientIp || "unknown_source";
    if (clientIp === "unknown_source" || !isValidIp(clientIp)) {
      return;
    }

    const ipHash = computeKeyedHash(`ip:${clientIp}`, secret);
    const email = normalizeEmail(options.email);
    const accountHash = email ? computeKeyedHash(`account:${email}`, secret) : "anonymous";

    if (options.type === "LOGIN") {
      const accountIpKey = computeBucketKey("ACCOUNT_IP", `${accountHash}:${ipHash}`, secret);
      await db.authRateLimit.deleteMany({
        where: { bucketKey: accountIpKey },
      });
    } else if (options.type === "RECOVERY") {
      const recoveryAccountKey = computeBucketKey(
        "RECOVERY_SOURCE_ACCOUNT",
        `${accountHash}:${ipHash}`,
        secret
      );
      await db.authRateLimit.deleteMany({
        where: { bucketKey: recoveryAccountKey },
      });
    } else if (options.type === "REGISTER") {
      const registerIpKey = computeBucketKey("REGISTER_IP", ipHash, secret);
      await db.authRateLimit.deleteMany({
        where: { bucketKey: registerIpKey },
      });
    } else {
      const passwordChangeKey = computeBucketKey(
        "PASSWORD_CHANGE_ACCOUNT_IP",
        `${accountHash}:${ipHash}`,
        secret
      );
      await db.authRateLimit.deleteMany({
        where: { bucketKey: passwordChangeKey },
      });
    }
  } catch (err) {
    console.error("[RateLimit Reset Error]", err);
  }
}

/**
 * Opportunistically executes background cleanup of expired records if more than
 * THROTTLE_INTERVAL_MS (1 hour) has elapsed since the last execution.
 */
export function triggerOpportunisticCleanup(prismaClient?: RateLimitPrismaClient): void {
  const db = resolveDbClient(prismaClient);
  if (!db) return;
  const nowMs = Date.now();
  if (nowMs - lastCleanupExecutionMs >= RATE_LIMIT_CONFIG.CLEANUP.THROTTLE_INTERVAL_MS) {
    lastCleanupExecutionMs = nowMs;
    // Bounded fire-and-forget execution
    cleanupExpiredRateLimits(RATE_LIMIT_CONFIG.CLEANUP.RETENTION_MS, db).catch((err) => {
      console.warn("[RateLimit Opportunistic Cleanup Warning]", err);
    });
  }
}

/**
 * Cleans up expired rate-limit records from PostgreSQL to prevent unbounded table growth.
 * Deletes records where both the sliding window and any active cooldown have elapsed
 * by more than the retention threshold (default 24 hours).
 * NEVER deletes records with an active or unexpired cooldown.
 */
export async function cleanupExpiredRateLimits(
  olderThanMs: number = RATE_LIMIT_CONFIG.CLEANUP.RETENTION_MS,
  prismaClient?: RateLimitPrismaClient
): Promise<{ count: number }> {
  const db = resolveDbClient(prismaClient);
  if (!db) return { count: 0 };
  const cutoff = new Date(Date.now() - olderThanMs);

  try {
    const result = await db.authRateLimit.deleteMany({
      where: {
        AND: [
          { windowStartTime: { lt: cutoff } },
          {
            OR: [
              { blockedUntil: null },
              { blockedUntil: { lt: cutoff } },
            ],
          },
        ],
      },
    });

    return { count: result?.count ?? 0 };
  } catch (err) {
    console.error("[RateLimit Cleanup Error]", err);
    return { count: 0 };
  }
}
