import test from "node:test";
import assert from "node:assert/strict";
import { timingSafeEqual } from "node:crypto";
import {
  RATE_LIMIT_CONFIG,
  HEX_64_REGEX,
  ATOMIC_UPSERT_SQL,
  safeSecretCompare,
  getThrottleSigningSecret,
  normalizeEmail,
  computeKeyedHash,
  computeBucketKey,
  isValidIp,
  extractClientIp,
  calculateCooldownMs,
  checkRateLimit,
  recordFailedAttempt,
  resetRateLimit,
  triggerOpportunisticCleanup,
  cleanupExpiredRateLimits,
  getLastCleanupExecutionMs,
  setLastCleanupExecutionMs,
} from "../../../database/dist/index.js";

/**
 * ==============================================================================
 * OMS Phase 2 Authentication Rate Limiting & Concurrency Test Suite
 *
 * TEST ARCHITECTURE & EVIDENCE DISCLOSURE:
 * 1. Category 1: Pure Logic Tests (Tests 1-13)
 *    Deterministic unit tests verifying normalization, HMAC-SHA256 keyed digests,
 *    dedicated 64-hex secret validation, secret rotation isolation, progressive
 *    cooldown mathematics, trusted proxy header chain evaluation, and constant-time
 *    timing-safe secret comparison.
 *
 * 2. Category 2: Mocked Prisma Table & Transaction Tests (Tests 14-28)
 *    High-fidelity stateful tests using an in-memory Prisma store that simulates:
 *    - Native PostgreSQL atomic UPSERT ($queryRawUnsafe) with index conflict handling.
 *    - Clean ORM retry fallback resolving P2002 unique constraint races without
 *      attempting queries inside an aborted PostgreSQL transaction.
 *    - Unknown-source degraded mode and anti-account-lockout guarantee.
 *    - Source-bound password recovery anti-DoS.
 *    - Opportunistic cleanup throttling and active cooldown preservation.
 *
 * 3. Category 3: PostgreSQL Integration Limitations (Explicit Disclosure)
 *    Live PostgreSQL database concurrency, table-level lock contention, and network
 *    socket latency are NOT asserted by this local Node.js test suite. As mandated
 *    by Section 5 ("Scope restrictions"), live database migrations and live schema
 *    pushes are not executed in this environment. Real PostgreSQL concurrency
 *    safety is established by architectural design: native parameterized
 *    INSERT ... ON CONFLICT DO UPDATE, row-level write locks, and clean ORM retries.
 * ==============================================================================
 */

const TEST_SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"; // Exactly 64 hex chars (32 bytes)
const ROTATED_SECRET = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";

/**
 * High-fidelity Mock Prisma Client simulating PostgreSQL table operations with
 * native atomic UPSERT and ORM retry handling.
 */
function createMockPrismaClient(options = {}) {
  const store = new Map(); // bucketKey -> record
  let txQueue = Promise.resolve();
  const enableRaw = options.enableRaw ?? true;

  const client = {
    authRateLimit: {
      async findUnique({ where }) {
        const record = store.get(where.bucketKey);
        if (!record) return null;
        return { ...record };
      },
      async create({ data }) {
        if (store.has(data.bucketKey)) {
          const err = new Error("Unique constraint failed on the fields: (`bucketKey`)");
          err.code = "P2002";
          throw err;
        }
        const record = {
          id: `cuid_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          bucketKey: data.bucketKey,
          bucketType: data.bucketType,
          attempts: data.attempts ?? 1,
          windowStartTime: data.windowStartTime ? new Date(data.windowStartTime) : new Date(),
          blockedUntil: data.blockedUntil ? new Date(data.blockedUntil) : null,
          cooldownCount: data.cooldownCount ?? 0,
          lastAttemptAt: data.lastAttemptAt ? new Date(data.lastAttemptAt) : new Date(),
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        store.set(data.bucketKey, record);
        return { ...record };
      },
      async update({ where, data }) {
        const existing = store.get(where.bucketKey);
        if (!existing) {
          throw new Error("Record to update not found");
        }
        const updated = {
          ...existing,
          ...data,
          updatedAt: new Date(),
        };
        store.set(where.bucketKey, updated);
        return { ...updated };
      },
      async deleteMany({ where }) {
        let count = 0;
        if (where.bucketKey) {
          if (store.delete(where.bucketKey)) count++;
        } else if (where.AND) {
          const cutoff = where.AND[0]?.windowStartTime?.lt;
          for (const [key, record] of Array.from(store.entries())) {
            const isWindowOld = cutoff ? record.windowStartTime < cutoff : false;
            const isBlockedOld = record.blockedUntil === null || (cutoff && record.blockedUntil < cutoff);
            if (isWindowOld && isBlockedOld) {
              store.delete(key);
              count++;
            }
          }
        }
        return { count };
      },
    },
    async $transaction(fn) {
      const prev = txQueue;
      let resolveNext;
      txQueue = new Promise((res) => { resolveNext = res; });
      await prev;
      try {
        return await fn(client);
      } finally {
        resolveNext();
      }
    },
    _getStore() {
      return store;
    },
  };

  if (enableRaw) {
    client.$queryRawUnsafe = async function (
      sql,
      recordId,
      bucketKey,
      bucketType,
      now,
      windowDurationMs,
      maxAttempts,
      baseCooldownMs,
      cooldownMultiplier,
      maxCooldownMs
    ) {
      // High-fidelity simulation of PostgreSQL atomic INSERT ... ON CONFLICT ("bucketKey") DO UPDATE
      const existing = store.get(bucketKey);
      if (!existing) {
        const blocked = 1 >= maxAttempts;
        const initialBlockedUntil = blocked
          ? new Date(now.getTime() + baseCooldownMs)
          : null;
        const record = {
          id: recordId,
          bucketKey,
          bucketType,
          attempts: 1,
          windowStartTime: new Date(now),
          blockedUntil: initialBlockedUntil,
          cooldownCount: blocked ? 1 : 0,
          lastAttemptAt: new Date(now),
          createdAt: new Date(now),
          updatedAt: new Date(now),
        };
        store.set(bucketKey, record);
        return [{
          attempts: record.attempts,
          blockedUntil: record.blockedUntil,
          cooldownCount: record.cooldownCount,
        }];
      }

      // Conflict update: evaluates against committed row
      const isUnblocked = existing.blockedUntil === null || existing.blockedUntil <= now;
      const windowCutoff = new Date(now.getTime() - windowDurationMs);
      const isWindowOld = existing.windowStartTime <= windowCutoff;

      if (isUnblocked && isWindowOld) {
        const blocked = 1 >= maxAttempts;
        existing.attempts = 1;
        existing.windowStartTime = new Date(now);
        existing.cooldownCount = blocked ? 1 : 0;
        existing.blockedUntil = blocked ? new Date(now.getTime() + baseCooldownMs) : null;
        existing.lastAttemptAt = new Date(now);
        existing.updatedAt = new Date(now);
      } else {
        existing.attempts += 1;
        if (existing.attempts >= maxAttempts) {
          const safeExponent = Math.min(Math.max(0, existing.cooldownCount), 10);
          const cooldownMs = Math.min(
            baseCooldownMs * Math.pow(cooldownMultiplier, safeExponent),
            maxCooldownMs
          );
          existing.blockedUntil = new Date(now.getTime() + cooldownMs);
          existing.cooldownCount += 1;
        }
        existing.lastAttemptAt = new Date(now);
        existing.updatedAt = new Date(now);
      }

      return [{
        attempts: existing.attempts,
        blockedUntil: existing.blockedUntil,
        cooldownCount: existing.cooldownCount,
      }];
    };
  }

  return client;
}

// ==============================================================================
// CATEGORY 1: Pure Logic Tests
// ==============================================================================

test("[Pure Logic] 1. Dedicated Throttle Secret: Requires valid 64-hexadecimal character string", () => {
  assert.ok(HEX_64_REGEX.test(TEST_SECRET), "Test secret must match 64 hex characters");
  assert.strictEqual(getThrottleSigningSecret(TEST_SECRET), TEST_SECRET);
});

test("[Pure Logic] 2. Dedicated Throttle Secret: Fails securely on missing or invalid secret format", () => {
  assert.throws(
    () => getThrottleSigningSecret("short-secret-32-chars-long-12345"),
    /64-character hexadecimal string/
  );
  assert.throws(
    () => getThrottleSigningSecret("zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz"),
    /64-character hexadecimal string/
  );
});

test("[Pure Logic] 3. Dedicated Throttle Secret: Independent of SESSION_INACTIVITY_SECRET with no fallback", () => {
  const origNodeEnv = process.env.NODE_ENV;
  const origThrottle = process.env.AUTH_THROTTLE_SECRET;
  const origSession = process.env.SESSION_INACTIVITY_SECRET;

  try {
    process.env.NODE_ENV = "production";
    delete process.env.AUTH_THROTTLE_SECRET;
    process.env.SESSION_INACTIVITY_SECRET = "some-long-session-inactivity-secret-value-here";

    assert.throws(
      () => getThrottleSigningSecret(),
      /AUTH_THROTTLE_SECRET is required in production/
    );
  } finally {
    process.env.NODE_ENV = origNodeEnv;
    if (origThrottle) process.env.AUTH_THROTTLE_SECRET = origThrottle;
    if (origSession) process.env.SESSION_INACTIVITY_SECRET = origSession;
  }
});

test("[Pure Logic] 4. Secret Rotation: Rotating secret safely isolates new bucket hashes without touching cookies", () => {
  const accountIp = "account123:ip456";
  const bucketKeyOld = computeBucketKey("ACCOUNT_IP", accountIp, TEST_SECRET);
  const bucketKeyNew = computeBucketKey("ACCOUNT_IP", accountIp, ROTATED_SECRET);

  assert.notStrictEqual(bucketKeyOld, bucketKeyNew, "Rotating secret MUST produce completely new bucket keys");
  assert.strictEqual(bucketKeyOld.length, 64);
  assert.strictEqual(bucketKeyNew.length, 64);
});

test("[Pure Logic] 5. Email Normalization: Lowercases and trims email addresses consistently", () => {
  assert.strictEqual(normalizeEmail("  User@Example.COM  "), "user@example.com");
  assert.strictEqual(normalizeEmail("MOHIT.ZALAVADIYA@OMS.IN"), "mohit.zalavadiya@oms.in");
  assert.strictEqual(normalizeEmail(""), "");
  assert.strictEqual(normalizeEmail(null), "");
  assert.strictEqual(normalizeEmail(undefined), "");
});

test("[Pure Logic] 6. Keyed Hashing: Never includes raw emails or raw IP addresses", () => {
  const rawEmail = "victim@company.com";
  const rawIp = "198.51.100.42";
  const emailHash = computeKeyedHash(`account:${rawEmail}`, TEST_SECRET);
  const ipHash = computeKeyedHash(`ip:${rawIp}`, TEST_SECRET);

  assert.strictEqual(emailHash.length, 64);
  assert.strictEqual(ipHash.length, 64);
  assert.doesNotMatch(emailHash, /victim/);
  assert.doesNotMatch(ipHash, /198\.51\.100\.42/);
});

test("[Pure Logic] 7. Trusted Proxy Strategy 'none': Ignores proxy headers and defaults to unknown_source", () => {
  const headers = {
    "cf-connecting-ip": "198.51.100.42",
    "x-real-ip": "203.0.113.10",
    "x-forwarded-for": "192.0.2.1, 10.0.0.1",
  };
  const ip = extractClientIp(headers, { strategy: "none" });
  assert.strictEqual(ip, "unknown_source", "With strategy 'none', proxy headers must be rejected as untrusted");
});

test("[Pure Logic] 8. Trusted Proxy Strategy 'cloudflare': Extracts sanitized cf-connecting-ip", () => {
  const headers = {
    "cf-connecting-ip": "198.51.100.42",
    "x-real-ip": "203.0.113.10",
    "x-forwarded-for": "192.0.2.1",
  };
  const ip = extractClientIp(headers, { strategy: "cloudflare" });
  assert.strictEqual(ip, "198.51.100.42");
});

test("[Pure Logic] 9. Trusted Proxy Strategy 'reverse-proxy': Extracts x-real-ip", () => {
  const headers = {
    "x-real-ip": "203.0.113.50",
    "x-forwarded-for": "192.0.2.1",
  };
  const ip = extractClientIp(headers, { strategy: "reverse-proxy" });
  assert.strictEqual(ip, "203.0.113.50");
});

test("[Pure Logic] 10. Trusted Proxy Strategy 'forwarded': Evaluates rightmost hop and defeats leftmost spoofing", () => {
  const headers = {
    "x-forwarded-for": "198.51.100.99, 203.0.113.10",
  };
  const ip = extractClientIp(headers, { strategy: "forwarded", trustedHops: 1 });
  assert.strictEqual(ip, "203.0.113.10", "Must select rightmost IP added by trusted proxy, NOT spoofed leftmost IP");
});

test("[Pure Logic] 11. Trusted Proxy Strategy: Rejects invalid or malicious IP syntax safely", () => {
  const maliciousHeaders = {
    "cf-connecting-ip": "<script>alert(1)</script>",
    "x-real-ip": "999.999.999.999",
  };
  assert.strictEqual(extractClientIp(maliciousHeaders, { strategy: "cloudflare" }), "unknown_source");
  assert.strictEqual(extractClientIp(maliciousHeaders, { strategy: "reverse-proxy" }), "unknown_source");
});

test("[Pure Logic] 12. Progressive Escalation: Calculates exponential cooldown durations (15m to 24h) capped strictly at 24h", () => {
  const base15m = 15 * 60 * 1000; // 900,000 ms
  const max24h = 24 * 60 * 60 * 1000; // 86,400,000 ms

  assert.strictEqual(calculateCooldownMs(base15m, 0, max24h), 15 * 60 * 1000, "0 escalations = 15m (900,000 ms)");
  assert.strictEqual(calculateCooldownMs(base15m, 1, max24h), 30 * 60 * 1000, "1 escalation = 30m (1,800,000 ms)");
  assert.strictEqual(calculateCooldownMs(base15m, 2, max24h), 60 * 60 * 1000, "2 escalations = 60m (3,600,000 ms)");
  assert.strictEqual(calculateCooldownMs(base15m, 3, max24h), 120 * 60 * 1000, "3 escalations = 120m (7,200,000 ms)");
  assert.strictEqual(calculateCooldownMs(base15m, 4, max24h), 240 * 60 * 1000, "4 escalations = 240m (14,400,000 ms)");
  assert.strictEqual(calculateCooldownMs(base15m, 5, max24h), 480 * 60 * 1000, "5 escalations = 480m (28,800,000 ms)");
  assert.strictEqual(calculateCooldownMs(base15m, 6, max24h), 960 * 60 * 1000, "6 escalations = 960m (57,600,000 ms)");
  assert.strictEqual(calculateCooldownMs(base15m, 7, max24h), max24h, "7 escalations (115.2m calculated) = capped strictly at 24h");
  assert.strictEqual(calculateCooldownMs(base15m, 8, max24h), max24h, "8 escalations = capped strictly at 24h");
  assert.strictEqual(calculateCooldownMs(base15m, 9, max24h), max24h, "9 escalations = capped strictly at 24h");
  assert.strictEqual(calculateCooldownMs(base15m, 10, max24h), max24h, "10 escalations = capped strictly at 24h");
});

test("[Pure Logic] 13. Large Cooldown Exponent Safety: Math.min/Math.max prevents numeric overflow and invalid durations", () => {
  const base15m = 15 * 60 * 1000;
  const max24h = 24 * 60 * 60 * 1000;

  assert.strictEqual(calculateCooldownMs(base15m, 50, max24h), max24h, "cooldownCount = 50 returns 24h without overflow");
  assert.strictEqual(calculateCooldownMs(base15m, 1000, max24h), max24h, "cooldownCount = 1000 returns 24h without Infinity/NaN");
  assert.strictEqual(calculateCooldownMs(base15m, -5, max24h), base15m, "Negative cooldownCount falls back to base 15m");
});

test("[Pure Logic] 14. SQL Interval Syntax & Parameter Order: Verifies type-safe PostgreSQL interval operations and 24h cap", () => {
  // Confirm explicit PostgreSQL interval casts and double precision conversions
  assert.ok(
    ATOMIC_UPSERT_SQL.includes("$4 - ($5::double precision * INTERVAL '1 millisecond')"),
    "Must use explicit double precision * INTERVAL '1 millisecond' for window subtraction"
  );
  assert.ok(
    ATOMIC_UPSERT_SQL.includes("$4 + ($7::double precision * INTERVAL '1 millisecond')"),
    "Must use explicit double precision * INTERVAL '1 millisecond' for initial base cooldown"
  );
  assert.ok(
    ATOMIC_UPSERT_SQL.includes("power($8::double precision, LEAST(GREATEST(\"AuthRateLimit\".\"cooldownCount\", 0), 10)::double precision)"),
    "Must use power(double precision, double precision) with exponent capped at 10 to prevent numeric overflow"
  );
  assert.ok(
    ATOMIC_UPSERT_SQL.includes("LEAST("),
    "Must enforce database-side maximum cap using LEAST"
  );
  assert.ok(
    ATOMIC_UPSERT_SQL.includes("$9::double precision"),
    "Must cap at $9::double precision (max cooldown parameter)"
  );
  assert.ok(
    ATOMIC_UPSERT_SQL.includes("RETURNING"),
    "Must return computed attempts, blockedUntil, and cooldownCount directly from the executed statement"
  );
});

test("[Pure Logic] 15. Constant-Time Secret Comparison: Validates equal-length tokens and rejects malformed inputs without padding", () => {
  const validSecret = "a".repeat(48);

  // Exact match
  assert.strictEqual(safeSecretCompare(validSecret, validSecret), true);
  assert.strictEqual(safeSecretCompare(`  ${validSecret}  `, validSecret), true, "Trims whitespace safely");

  // Rejects different lengths immediately (zero padding applied)
  assert.strictEqual(safeSecretCompare(validSecret.slice(0, 47), validSecret), false, "Different length must return false");
  assert.strictEqual(safeSecretCompare(validSecret + "x", validSecret), false, "Different length must return false");

  // Rejects differing characters of identical length
  const mismatchSecret = validSecret.slice(0, 47) + "b";
  assert.strictEqual(safeSecretCompare(mismatchSecret, validSecret), false, "Same length with differing char must return false");

  // Rejects null, undefined, empty, or whitespace-only inputs
  assert.strictEqual(safeSecretCompare(null, validSecret), false);
  assert.strictEqual(safeSecretCompare(undefined, validSecret), false);
  assert.strictEqual(safeSecretCompare("", validSecret), false);
  assert.strictEqual(safeSecretCompare("   ", validSecret), false);
  assert.strictEqual(safeSecretCompare(validSecret, null), false);
  assert.strictEqual(safeSecretCompare(validSecret, undefined), false);
  assert.strictEqual(safeSecretCompare(validSecret, ""), false);
  assert.strictEqual(safeSecretCompare(validSecret, "   "), false);
  assert.strictEqual(safeSecretCompare(12345, validSecret), false);
  assert.strictEqual(safeSecretCompare({}, validSecret), false);
});

// ==============================================================================
// CATEGORY 2: Mocked Prisma & Atomic Concurrency Tests
// ==============================================================================

test("[Mocked Prisma] 16. Unknown-Source Handling: Enters degraded mode and never checks shared buckets", async () => {
  const db = createMockPrismaClient();

  const check = await checkRateLimit({
    email: "user@example.com",
    clientIp: "unknown_source",
    type: "LOGIN",
    prismaClient: db,
    secret: TEST_SECRET,
  });

  assert.strictEqual(check.allowed, true, "Must allow request in degraded mode");
  assert.strictEqual(check.degradedMode, true, "Must flag degraded mode");
  assert.strictEqual(check.reason, "UNTRUSTED_SOURCE");
});

test("[Mocked Prisma] 17. Unknown-Source Handling: Never writes failed attempts to database", async () => {
  const db = createMockPrismaClient();

  for (let i = 0; i < 10; i++) {
    const rec = await recordFailedAttempt({
      email: "victim@example.com",
      clientIp: "unknown_source",
      type: "LOGIN",
      prismaClient: db,
      secret: TEST_SECRET,
    });
    assert.strictEqual(rec.blocked, false);
    assert.strictEqual(rec.attempts, 0);
    assert.strictEqual(rec.degradedMode, true);
  }

  const store = db._getStore();
  assert.strictEqual(store.size, 0, "Unknown source requests MUST NEVER write throttle records");
});

test("[Mocked Prisma] 18. Unknown-Source Anti-Lockout: Attacker with unknown_source cannot lock legitimate user", async () => {
  const db = createMockPrismaClient();
  const victimEmail = "ceo@gujarat-textiles.com";
  const legitimateIp = "203.0.113.10";

  for (let i = 0; i < 10; i++) {
    await recordFailedAttempt({
      email: victimEmail,
      clientIp: "unknown_source",
      type: "LOGIN",
      prismaClient: db,
      secret: TEST_SECRET,
    });
  }

  const checkOwner = await checkRateLimit({
    email: victimEmail,
    clientIp: legitimateIp,
    type: "LOGIN",
    prismaClient: db,
    secret: TEST_SECRET,
  });

  assert.strictEqual(checkOwner.allowed, true, "Legitimate user MUST NOT be locked out by unknown-source attacker");
  assert.strictEqual(checkOwner.remainingAttempts, 5);
});

test("[Mocked Prisma] 19. Login Rate Limit: Allows requests under 5-attempt threshold", async () => {
  const db = createMockPrismaClient();
  const email = "owner@business.com";
  const clientIp = "203.0.113.10";

  for (let i = 1; i <= 4; i++) {
    const rec = await recordFailedAttempt({ email, clientIp, type: "LOGIN", prismaClient: db, secret: TEST_SECRET });
    assert.strictEqual(rec.blocked, false);
    assert.strictEqual(rec.attempts, i);

    const check = await checkRateLimit({ email, clientIp, type: "LOGIN", prismaClient: db, secret: TEST_SECRET });
    assert.strictEqual(check.allowed, true);
    assert.strictEqual(check.remainingAttempts, 5 - i);
  }
});

test("[Mocked Prisma] 20. Login Rate Limit: 5th failure triggers 15-minute temporary cooldown", async () => {
  const db = createMockPrismaClient();
  const email = "owner@business.com";
  const clientIp = "203.0.113.10";

  for (let i = 0; i < 4; i++) {
    await recordFailedAttempt({ email, clientIp, type: "LOGIN", prismaClient: db, secret: TEST_SECRET });
  }

  const fifth = await recordFailedAttempt({ email, clientIp, type: "LOGIN", prismaClient: db, secret: TEST_SECRET });
  assert.strictEqual(fifth.blocked, true);
  assert.strictEqual(fifth.attempts, 5);
  assert.ok(fifth.blockedUntil instanceof Date);

  const check = await checkRateLimit({ email, clientIp, type: "LOGIN", prismaClient: db, secret: TEST_SECRET });
  assert.strictEqual(check.allowed, false);
  assert.strictEqual(check.reason, "ACCOUNT_IP_COOLDOWN");
  assert.ok(check.retryAfterSeconds > 0 && check.retryAfterSeconds <= 900);
});

test("[Mocked Prisma] 21. Login Anti-DoS: Attacker spamming victim's email locks attacker source ONLY", async () => {
  const db = createMockPrismaClient();
  const victimEmail = "target@business.com";
  const attackerIp = "198.51.100.99";
  const ownerIp = "203.0.113.5";

  for (let i = 0; i < 5; i++) {
    await recordFailedAttempt({ email: victimEmail, clientIp: attackerIp, type: "LOGIN", prismaClient: db, secret: TEST_SECRET });
  }

  const attackerCheck = await checkRateLimit({ email: victimEmail, clientIp: attackerIp, type: "LOGIN", prismaClient: db, secret: TEST_SECRET });
  assert.strictEqual(attackerCheck.allowed, false, "Attacker source must be blocked");

  const ownerCheck = await checkRateLimit({ email: victimEmail, clientIp: ownerIp, type: "LOGIN", prismaClient: db, secret: TEST_SECRET });
  assert.strictEqual(ownerCheck.allowed, true, "Legitimate owner at different IP MUST NOT be locked out");
  assert.strictEqual(ownerCheck.remainingAttempts, 5);
});

test("[Mocked Prisma] 22. IP-Wide Throttling: Blocks an IP that sprays 20 failed attempts across different accounts", async () => {
  const db = createMockPrismaClient();
  const attackerIp = "198.51.100.77";

  for (let i = 1; i <= 20; i++) {
    await recordFailedAttempt({ email: `user_${i}@example.com`, clientIp: attackerIp, type: "LOGIN", prismaClient: db, secret: TEST_SECRET });
  }

  const checkNew = await checkRateLimit({ email: "new_victim@example.com", clientIp: attackerIp, type: "LOGIN", prismaClient: db, secret: TEST_SECRET });
  assert.strictEqual(checkNew.allowed, false);
  assert.strictEqual(checkNew.reason, "IP_COOLDOWN");
});

test("[Mocked Prisma] 23. Counter Reset: Successful login resets failed attempts for the specific account/source", async () => {
  const db = createMockPrismaClient();
  const email = "merchant@oms.in";
  const clientIp = "203.0.113.88";

  for (let i = 0; i < 3; i++) {
    await recordFailedAttempt({ email, clientIp, type: "LOGIN", prismaClient: db, secret: TEST_SECRET });
  }

  await resetRateLimit({ email, clientIp, type: "LOGIN", prismaClient: db, secret: TEST_SECRET });

  const check = await checkRateLimit({ email, clientIp, type: "LOGIN", prismaClient: db, secret: TEST_SECRET });
  assert.strictEqual(check.allowed, true);
  assert.strictEqual(check.remainingAttempts, 5);
});

test("[Mocked Prisma] 24. Password Recovery Anti-DoS: Attacker at IP A cannot block legitimate owner at IP B", async () => {
  const db = createMockPrismaClient();
  const victimEmail = "ceo@enterprise.com";
  const attackerIp = "198.51.100.22";
  const legitimateOwnerIp = "203.0.113.77";

  for (let i = 0; i < 3; i++) {
    await recordFailedAttempt({ email: victimEmail, clientIp: attackerIp, type: "RECOVERY", prismaClient: db, secret: TEST_SECRET });
  }

  const attackerCheck = await checkRateLimit({ email: victimEmail, clientIp: attackerIp, type: "RECOVERY", prismaClient: db, secret: TEST_SECRET });
  assert.strictEqual(attackerCheck.allowed, false);
  assert.strictEqual(attackerCheck.reason, "RECOVERY_SOURCE_ACCOUNT_COOLDOWN");

  const ownerCheck = await checkRateLimit({ email: victimEmail, clientIp: legitimateOwnerIp, type: "RECOVERY", prismaClient: db, secret: TEST_SECRET });
  assert.strictEqual(ownerCheck.allowed, true, "CRITICAL: Legitimate owner MUST NOT be locked out of password recovery by third-party attacker");
});

test("[Mocked Prisma] 25. Password Recovery IP Limit: Throttles an IP that abuses recovery across 10 accounts", async () => {
  const db = createMockPrismaClient();
  const spammerIp = "198.51.100.88";

  for (let i = 1; i <= 10; i++) {
    await recordFailedAttempt({ email: `user_${i}@company.com`, clientIp: spammerIp, type: "RECOVERY", prismaClient: db, secret: TEST_SECRET });
  }

  const checkSpammer = await checkRateLimit({ email: "user_11@company.com", clientIp: spammerIp, type: "RECOVERY", prismaClient: db, secret: TEST_SECRET });
  assert.strictEqual(checkSpammer.allowed, false);
  assert.strictEqual(checkSpammer.reason, "RECOVERY_IP_COOLDOWN");
});

test("[Mocked Prisma] 26. Concurrency: Atomic UPSERT correctly aggregates 5 parallel attempts", async () => {
  const db = createMockPrismaClient({ enableRaw: true });
  const email = "concurrent-upsert@test.com";
  const clientIp = "203.0.113.99";

  await Promise.all([
    recordFailedAttempt({ email, clientIp, type: "LOGIN", prismaClient: db, secret: TEST_SECRET }),
    recordFailedAttempt({ email, clientIp, type: "LOGIN", prismaClient: db, secret: TEST_SECRET }),
    recordFailedAttempt({ email, clientIp, type: "LOGIN", prismaClient: db, secret: TEST_SECRET }),
    recordFailedAttempt({ email, clientIp, type: "LOGIN", prismaClient: db, secret: TEST_SECRET }),
    recordFailedAttempt({ email, clientIp, type: "LOGIN", prismaClient: db, secret: TEST_SECRET }),
  ]);

  const check = await checkRateLimit({ email, clientIp, type: "LOGIN", prismaClient: db, secret: TEST_SECRET });
  assert.strictEqual(check.allowed, false, "Must enter cooldown after 5 concurrent attempts");
});

test("[Mocked Prisma] 27. Production Fallback Safety: Operational raw SQL failure does NOT fall back to ORM read-then-write", async () => {
  const db = createMockPrismaClient({ enableRaw: true });
  const email = "sql-failure@test.com";
  const clientIp = "203.0.113.101";

  // Simulate an operational database error on raw query execution (e.g. connection timeout)
  db.$queryRawUnsafe = async () => {
    throw new Error("PostgreSQL connection terminated unexpectedly");
  };

  let ormFindUniqueCalled = false;
  let ormCreateCalled = false;
  const origFindUnique = db.authRateLimit.findUnique.bind(db.authRateLimit);
  const origCreate = db.authRateLimit.create.bind(db.authRateLimit);
  db.authRateLimit.findUnique = async (...args) => {
    ormFindUniqueCalled = true;
    return origFindUnique(...args);
  };
  db.authRateLimit.create = async (...args) => {
    ormCreateCalled = true;
    return origCreate(...args);
  };

  // When raw SQL fails, recordFailedAttempt should fail open safely and NOT call the unsafe ORM fallback
  const result = await recordFailedAttempt({
    email,
    clientIp,
    type: "LOGIN",
    prismaClient: db,
    secret: TEST_SECRET,
  });

  assert.strictEqual(result.blocked, false, "Must fail safely when raw SQL errors");
  assert.strictEqual(ormFindUniqueCalled, false, "Must NEVER silently execute ORM findUnique fallback in production");
  assert.strictEqual(ormCreateCalled, false, "Must NEVER silently execute ORM create fallback in production");
});

test("[Mocked Prisma] 28. Concurrency: Safe ORM retry loop recovers cleanly on P2002 collision without aborted transaction (Mock Mode)", async () => {
  // Test fallback path with raw SQL disabled to verify the clean retry loop
  const db = createMockPrismaClient({ enableRaw: false });
  const email = "orm-retry@test.com";
  const clientIp = "203.0.113.100";

  let createCalls = 0;
  const origCreate = db.authRateLimit.create.bind(db.authRateLimit);
  db.authRateLimit.create = async (params) => {
    createCalls++;
    if (createCalls === 1) {
      // Simulate another worker having created the row simultaneously
      await origCreate({
        data: {
          ...params.data,
          attempts: 1,
        },
      });
      const err = new Error("Unique constraint failed on the fields: (`bucketKey`)");
      err.code = "P2002";
      throw err;
    }
    return await origCreate(params);
  };

  const result = await recordFailedAttempt({
    email,
    clientIp,
    type: "LOGIN",
    prismaClient: db,
    secret: TEST_SECRET,
  });

  // Verify that P2002 was caught, retry attempt 1 occurred without transaction abort, and attempts = 2
  assert.strictEqual(result.attempts, 2, "Must cleanly recover and increment the existing record to 2");
  assert.strictEqual(result.blocked, false);
});

test("[Mocked Prisma] 29. Opportunistic Cleanup Throttling: Enforces 1-hour interval between cleanup invocations", () => {
  const db = createMockPrismaClient();

  setLastCleanupExecutionMs(0);

  triggerOpportunisticCleanup(db);
  const firstExecution = getLastCleanupExecutionMs();
  assert.ok(firstExecution > 0, "First execution should set timestamp");

  triggerOpportunisticCleanup(db);
  const secondExecution = getLastCleanupExecutionMs();
  assert.strictEqual(secondExecution, firstExecution, "Must NOT run cleanup again within 1 hour");
});

test("[Mocked Prisma] 30. Database Cleanup: Deletes expired records older than 24h retention", async () => {
  const db = createMockPrismaClient();
  const store = db._getStore();

  const now = Date.now();
  const fortyEightHoursAgo = new Date(now - 48 * 60 * 60 * 1000);

  store.set("expired_record", {
    bucketKey: "expired_record",
    bucketType: "ACCOUNT_IP",
    attempts: 5,
    windowStartTime: fortyEightHoursAgo,
    blockedUntil: fortyEightHoursAgo,
  });

  const result = await cleanupExpiredRateLimits(24 * 60 * 60 * 1000, db);
  assert.strictEqual(result.count, 1);
  assert.strictEqual(store.has("expired_record"), false);
});

test("[Mocked Prisma] 31. Database Cleanup: NEVER deletes records with active or future cooldowns", async () => {
  const db = createMockPrismaClient();
  const store = db._getStore();

  const now = Date.now();
  const fortyEightHoursAgo = new Date(now - 48 * 60 * 60 * 1000);
  const futureCooldown = new Date(now + 30 * 60 * 1000);

  store.set("active_cooldown_record", {
    bucketKey: "active_cooldown_record",
    bucketType: "ACCOUNT_IP",
    attempts: 5,
    windowStartTime: fortyEightHoursAgo,
    blockedUntil: futureCooldown,
  });

  const result = await cleanupExpiredRateLimits(24 * 60 * 60 * 1000, db);
  assert.strictEqual(result.count, 0, "Active cooldown must NOT be pruned");
  assert.strictEqual(store.has("active_cooldown_record"), true, "Record with active cooldown must remain preserved");
});

test("[Pure Logic] 32. IPv4/IPv6 Validation: Accepts compressed IPv6 and rejects hostnames or malformed IPv6", () => {
  assert.strictEqual(isValidIp("127.0.0.1"), true);
  assert.strictEqual(isValidIp("::1"), true);
  assert.strictEqual(isValidIp("2001:db8::1:2:3"), true);
  assert.strictEqual(isValidIp("2001:db8:85a3::8a2e:370:7334"), true);
  assert.strictEqual(isValidIp("localhost"), false);
  assert.strictEqual(isValidIp("1234:"), false);
  assert.strictEqual(isValidIp("999.999.999.999"), false);
  assert.strictEqual(isValidIp(""), false);
});

test("[Mocked Prisma] 33. Expired Unblocked Window: checkRateLimit restores full remainingAttempts and ORM resets cooldownCount at exact boundary", async () => {
  const db = createMockPrismaClient({ enableRaw: false });
  const store = db._getStore();
  const email = "window-expiry@example.com";
  const clientIp = "203.0.113.55";

  const emailHash = computeKeyedHash(`account:${normalizeEmail(email)}`, TEST_SECRET);
  const ipHash = computeKeyedHash(`ip:${clientIp}`, TEST_SECRET);
  const accountIpKey = computeBucketKey("ACCOUNT_IP", `${emailHash}:${ipHash}`, TEST_SECRET);

  // Seed bucket that previously escalated cooldownCount=2 and is now unblocked & past window expiry
  const exactExpiredStart = new Date(Date.now() - RATE_LIMIT_CONFIG.ACCOUNT_IP.WINDOW_MS);
  store.set(accountIpKey, {
    id: "seed-1",
    bucketKey: accountIpKey,
    bucketType: "ACCOUNT_IP",
    attempts: 4,
    windowStartTime: exactExpiredStart,
    blockedUntil: new Date(Date.now() - 1000),
    cooldownCount: 2,
    lastAttemptAt: exactExpiredStart,
  });

  const preCheck = await checkRateLimit({
    email,
    clientIp,
    type: "LOGIN",
    prismaClient: db,
    secret: TEST_SECRET,
  });
  assert.strictEqual(preCheck.allowed, true);
  assert.strictEqual(
    preCheck.remainingAttempts,
    RATE_LIMIT_CONFIG.ACCOUNT_IP.MAX_ATTEMPTS,
    "Expired window must not report stale remainingAttempts"
  );

  // Recording next failure at >= WINDOW_MS must reset attempts=1 and cooldownCount=0
  const recorded = await recordFailedAttempt({
    email,
    clientIp,
    type: "LOGIN",
    prismaClient: db,
    secret: TEST_SECRET,
  });
  assert.strictEqual(recorded.attempts, 1);
  assert.strictEqual(recorded.cooldownCount, 0);
  assert.strictEqual(recorded.blocked, false);
});

test("[Mocked Prisma] 34. Registration and Password-Change Throttling: Enforces IP/account cooldowns cleanly", async () => {
  const db = createMockPrismaClient({ enableRaw: true });
  const clientIp = "198.51.100.123";

  for (let i = 0; i < RATE_LIMIT_CONFIG.REGISTER_IP.MAX_ATTEMPTS; i++) {
    await recordFailedAttempt({ clientIp, type: "REGISTER", prismaClient: db, secret: TEST_SECRET });
  }
  const registerCheck = await checkRateLimit({
    clientIp,
    type: "REGISTER",
    prismaClient: db,
    secret: TEST_SECRET,
  });
  assert.strictEqual(registerCheck.allowed, false);
  assert.strictEqual(registerCheck.reason, "REGISTER_IP_COOLDOWN");

  const email = "owner-pw@example.com";
  for (let i = 0; i < RATE_LIMIT_CONFIG.PASSWORD_CHANGE_ACCOUNT_IP.MAX_ATTEMPTS; i++) {
    await recordFailedAttempt({
      email,
      clientIp,
      type: "PASSWORD_CHANGE",
      prismaClient: db,
      secret: TEST_SECRET,
    });
  }
  const pwCheck = await checkRateLimit({
    email,
    clientIp,
    type: "PASSWORD_CHANGE",
    prismaClient: db,
    secret: TEST_SECRET,
  });
  assert.strictEqual(pwCheck.allowed, false);
  assert.strictEqual(pwCheck.reason, "PASSWORD_CHANGE_COOLDOWN");
});
