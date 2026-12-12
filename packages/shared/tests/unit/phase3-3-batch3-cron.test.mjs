import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as dbModule from "@oms/database";

const {
  prisma,
  DomainValidationError,
  safeSecretCompare,
  triggerSyncWorkerWakeup,
  handleCronSyncTriggerHttpRequest,
  CRON_SYNC_TRIGGER_BUCKET_KEY,
  CRON_SYNC_TRIGGER_BUCKET_TYPE,
  SYNC_WAKEUP_NOTIFY_CHANNEL,
} = dbModule;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "../../../..");
const triggerRoutePath = path.join(
  rootDir,
  "apps/web/src/app/api/cron/trigger-sync-worker/route.ts"
);
const cleanupRoutePath = path.join(
  rootDir,
  "apps/web/src/app/api/cron/cleanup-rate-limits/route.ts"
);

test("Phase 3.3 Batch 3 — Secured Cron Trigger Unit Suite", async (t) => {
  await t.test("1. triggerSyncWorkerWakeup enforces atomic cooldown, executes pg_notify, and rolls back on notify failure", async () => {
    const origTx = prisma.$transaction;
    let pgNotifyCalls = 0;
    let shouldFailNotify = false;
    let cooldownActive = false;
    let lastSql = "";

    prisma.$transaction = async (fn) => {
      let stagedCooldown = cooldownActive;
      const tx = {
        $queryRaw: async (strings, ...values) => {
          lastSql = Array.isArray(strings) ? strings.join(" ") : String(strings);
          assert.strictEqual(lastSql.includes("pg_try_advisory_lock"), false);
          assert.strictEqual(values.includes(CRON_SYNC_TRIGGER_BUCKET_KEY), true);
          assert.strictEqual(values.includes(CRON_SYNC_TRIGGER_BUCKET_TYPE), true);
          if (stagedCooldown) {
            return [];
          }
          stagedCooldown = true;
          return [{ blockedUntil: new Date(Date.now() + 15_000) }];
        },
        $executeRaw: async (strings, ...values) => {
          const sql = Array.isArray(strings) ? strings.join(" ") : String(strings);
          assert.ok(sql.includes("pg_notify"));
          assert.strictEqual(values[0], SYNC_WAKEUP_NOTIFY_CHANNEL);
          if (shouldFailNotify) {
            throw new Error("Simulated pg_notify failure");
          }
          pgNotifyCalls += 1;
          return 1;
        },
      };
      const res = await fn(tx);
      cooldownActive = stagedCooldown;
      return res;
    };

    try {
      // First trigger succeeds and sends pg_notify
      const first = await triggerSyncWorkerWakeup();
      assert.deepStrictEqual(first, {
        ok: true,
        triggered: true,
        channel: "oms_sync_wakeup",
      });
      assert.strictEqual(pgNotifyCalls, 1);

      // Repeated trigger within cooldown returns COOLDOWN_ACTIVE without pg_notify
      const second = await triggerSyncWorkerWakeup();
      assert.deepStrictEqual(second, {
        ok: true,
        triggered: false,
        skippedReason: "COOLDOWN_ACTIVE",
      });
      assert.strictEqual(pgNotifyCalls, 1);

      // Cooldown expired + failed pg_notify rolls back so immediate retry succeeds
      cooldownActive = false;
      shouldFailNotify = true;
      await assert.rejects(() => triggerSyncWorkerWakeup());
      assert.strictEqual(cooldownActive, false, "Cooldown must roll back if pg_notify fails");

      shouldFailNotify = false;
      const retried = await triggerSyncWorkerWakeup();
      assert.deepStrictEqual(retried, {
        ok: true,
        triggered: true,
        channel: "oms_sync_wakeup",
      });
      assert.strictEqual(pgNotifyCalls, 2);

      // Rejects out-of-bounds cooldownMs
      await assert.rejects(
        () => triggerSyncWorkerWakeup({ cooldownMs: 100 }),
        (err) => err instanceof DomainValidationError
      );
      await assert.rejects(
        () => triggerSyncWorkerWakeup({ cooldownMs: 999_999 }),
        (err) => err instanceof DomainValidationError
      );
    } finally {
      prisma.$transaction = origTx;
    }
  });

  await t.test("2. Route security & HTTP handler behavior (auth, secret hygiene, input isolation, no-store)", async () => {
    const triggerSrc = fs.readFileSync(triggerRoutePath, "utf8");
    assert.ok(triggerSrc.includes('export const dynamic = "force-dynamic"'));
    assert.ok(triggerSrc.includes("handleCronSyncTriggerHttpRequest"));

    const origSecret = process.env.CRON_SECRET;
    const origTx = prisma.$transaction;
    let txCalls = 0;

    prisma.$transaction = async (fn) => {
      txCalls += 1;
      return fn({
        $queryRaw: async () => [{ blockedUntil: new Date(Date.now() + 15_000) }],
        $executeRaw: async () => 1,
      });
    };

    try {
      // Missing / empty CRON_SECRET rejects fail-closed with 401 and no secret details
      delete process.env.CRON_SECRET;
      const resMissing = await handleCronSyncTriggerHttpRequest(
        new Request("http://localhost:3002/api/cron/trigger-sync-worker", { method: "POST" })
      );
      assert.strictEqual(resMissing.status, 401);
      assert.deepStrictEqual(resMissing.body, { error: "Unauthorized" });
      assert.ok(resMissing.headers["Cache-Control"]?.includes("no-store"));

      process.env.CRON_SECRET = "   ";
      const resWhitespace = await handleCronSyncTriggerHttpRequest(
        new Request("http://localhost:3002/api/cron/trigger-sync-worker", {
          headers: { "x-cron-secret": "   " },
        })
      );
      assert.strictEqual(resWhitespace.status, 401);

      // Wrong secret rejects with 401
      const testSecret = "cron_test_secret_0123456789abcdef";
      process.env.CRON_SECRET = testSecret;
      const resWrong = await handleCronSyncTriggerHttpRequest(
        new Request("http://localhost:3002/api/cron/trigger-sync-worker", {
          method: "POST",
          headers: { authorization: "Bearer wrong_secret_value" },
        })
      );
      assert.strictEqual(resWrong.status, 401);
      assert.strictEqual(txCalls, 0);

      // Targeting / override parameters rejected with 400 before touching DB
      const resQueryTarget = await handleCronSyncTriggerHttpRequest(
        new Request("http://localhost:3002/api/cron/trigger-sync-worker?jobId=job_123", {
          headers: { authorization: `Bearer ${testSecret}` },
        })
      );
      assert.strictEqual(resQueryTarget.status, 400);

      const resBodyTarget = await handleCronSyncTriggerHttpRequest(
        new Request("http://localhost:3002/api/cron/trigger-sync-worker", {
          method: "POST",
          headers: {
            "x-cron-secret": testSecret,
            "content-type": "application/json",
          },
          body: JSON.stringify({ workspaceId: "ws_other" }),
        })
      );
      assert.strictEqual(resBodyTarget.status, 400);
      assert.strictEqual(txCalls, 0);

      // Valid Bearer trigger succeeds (200 OK) without leaking secret
      const resBearerOk = await handleCronSyncTriggerHttpRequest(
        new Request("http://localhost:3002/api/cron/trigger-sync-worker", {
          headers: { authorization: `Bearer ${testSecret}` },
        })
      );
      assert.strictEqual(resBearerOk.status, 200);
      assert.strictEqual(resBearerOk.body.ok, true);
      assert.strictEqual(resBearerOk.body.triggered, true);
      assert.strictEqual(resBearerOk.body.channel, "oms_sync_wakeup");
      assert.strictEqual(JSON.stringify(resBearerOk.body).includes(testSecret), false);

      // Valid x-cron-secret POST with empty JSON object succeeds
      const resHeaderOk = await handleCronSyncTriggerHttpRequest(
        new Request("http://localhost:3002/api/cron/trigger-sync-worker", {
          method: "POST",
          headers: {
            "x-cron-secret": testSecret,
            "content-type": "application/json",
          },
          body: "{}",
        })
      );
      assert.strictEqual(resHeaderOk.status, 200);
      assert.strictEqual(txCalls, 2);

      // DB failure returns sanitized 500 without leaking secrets or DSN
      prisma.$transaction = async () => {
        throw new Error("postgresql://user:secret@host:5432/db connection failed");
      };
      const resDbErr = await handleCronSyncTriggerHttpRequest(
        new Request("http://localhost:3002/api/cron/trigger-sync-worker", {
          method: "POST",
          headers: { "x-cron-secret": testSecret },
        })
      );
      assert.strictEqual(resDbErr.status, 500);
      assert.deepStrictEqual(resDbErr.body, { error: "Failed to trigger worker wakeup" });
      assert.strictEqual(JSON.stringify(resDbErr.body).includes("postgresql://"), false);
    } finally {
      prisma.$transaction = origTx;
      if (origSecret === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = origSecret;
    }
  });

  await t.test("3. Trigger-only boundary & existing cleanup-rate-limits route preserved", () => {
    assert.strictEqual(safeSecretCompare("abc", "abc"), true);
    assert.strictEqual(safeSecretCompare("abc", "abd"), false);
    assert.strictEqual(safeSecretCompare(null, "abc"), false);

    const triggerSrc = fs.readFileSync(triggerRoutePath, "utf8");
    assert.strictEqual(triggerSrc.includes("handleCronSyncTriggerHttpRequest"), true);
    assert.strictEqual(/@oms\/worker|worker-internal|runWorkerTick|marketplaceSyncJob|marketplaceCredential/i.test(triggerSrc), false);

    const cleanupSrc = fs.readFileSync(cleanupRoutePath, "utf8");
    assert.strictEqual(cleanupSrc.includes("cleanupExpiredRateLimits"), true);
    assert.strictEqual(cleanupSrc.includes("safeSecretCompare"), true);
  });

  await t.test("4. Finding A: Ambiguous / dual authentication header rejection", async () => {
    const origSecret = process.env.CRON_SECRET;
    const origTx = prisma.$transaction;
    let txCalls = 0;

    prisma.$transaction = async (fn) => {
      txCalls += 1;
      return fn({
        $queryRaw: async () => [{ blockedUntil: new Date(Date.now() + 15_000) }],
        $executeRaw: async () => 1,
      });
    };

    try {
      const secret = "cron_dual_header_secret_0123456789";
      process.env.CRON_SECRET = secret;

      // 1. Valid Bearer header alone succeeds
      const r1 = await handleCronSyncTriggerHttpRequest(
        new Request("http://localhost:3002/api/cron/trigger-sync-worker", {
          headers: { authorization: `Bearer ${secret}` },
        })
      );
      assert.strictEqual(r1.status, 200);

      // 2. Valid x-cron-secret alone succeeds
      const r2 = await handleCronSyncTriggerHttpRequest(
        new Request("http://localhost:3002/api/cron/trigger-sync-worker", {
          headers: { "x-cron-secret": secret },
        })
      );
      assert.strictEqual(r2.status, 200);

      // 3. Invalid Bearer header fails
      const r3 = await handleCronSyncTriggerHttpRequest(
        new Request("http://localhost:3002/api/cron/trigger-sync-worker", {
          headers: { authorization: "Bearer invalid_token" },
        })
      );
      assert.strictEqual(r3.status, 401);

      // 4. Invalid custom header fails
      const r4 = await handleCronSyncTriggerHttpRequest(
        new Request("http://localhost:3002/api/cron/trigger-sync-worker", {
          headers: { "x-cron-secret": "invalid_token" },
        })
      );
      assert.strictEqual(r4.status, 401);

      // 5. Both headers supplied with same valid value fail
      const r5 = await handleCronSyncTriggerHttpRequest(
        new Request("http://localhost:3002/api/cron/trigger-sync-worker", {
          headers: {
            authorization: `Bearer ${secret}`,
            "x-cron-secret": secret,
          },
        })
      );
      assert.strictEqual(r5.status, 401);

      // 6. One valid and one invalid header fail (both directions)
      const r6a = await handleCronSyncTriggerHttpRequest(
        new Request("http://localhost:3002/api/cron/trigger-sync-worker", {
          headers: {
            authorization: `Bearer ${secret}`,
            "x-cron-secret": "wrong",
          },
        })
      );
      const r6b = await handleCronSyncTriggerHttpRequest(
        new Request("http://localhost:3002/api/cron/trigger-sync-worker", {
          headers: {
            authorization: "Bearer wrong",
            "x-cron-secret": secret,
          },
        })
      );
      assert.strictEqual(r6a.status, 401);
      assert.strictEqual(r6b.status, 401);

      // 7. Both invalid headers fail
      const r7 = await handleCronSyncTriggerHttpRequest(
        new Request("http://localhost:3002/api/cron/trigger-sync-worker", {
          headers: {
            authorization: "Bearer wrong1",
            "x-cron-secret": "wrong2",
          },
        })
      );
      assert.strictEqual(r7.status, 401);

      // 8. Missing and whitespace-only credentials fail
      const r8a = await handleCronSyncTriggerHttpRequest(
        new Request("http://localhost:3002/api/cron/trigger-sync-worker")
      );
      const r8b = await handleCronSyncTriggerHttpRequest(
        new Request("http://localhost:3002/api/cron/trigger-sync-worker", {
          headers: { authorization: "Bearer    " },
        })
      );
      const r8c = await handleCronSyncTriggerHttpRequest(
        new Request("http://localhost:3002/api/cron/trigger-sync-worker", {
          headers: { "x-cron-secret": "   " },
        })
      );
      assert.strictEqual(r8a.status, 401);
      assert.strictEqual(r8b.status, 401);
      assert.strictEqual(r8c.status, 401);
      assert.strictEqual(txCalls, 2);
    } finally {
      prisma.$transaction = origTx;
      if (origSecret === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = origSecret;
    }
  });

  await t.test("5. Finding B: Bounded 4096-byte POST body parsing & early stream cancellation", async () => {
    const origSecret = process.env.CRON_SECRET;
    const origTx = prisma.$transaction;
    let txCalls = 0;

    prisma.$transaction = async (fn) => {
      txCalls += 1;
      return fn({
        $queryRaw: async () => [{ blockedUntil: new Date(Date.now() + 15_000) }],
        $executeRaw: async () => 1,
      });
    };

    try {
      const secret = "cron_body_bound_secret_0123456789";
      process.env.CRON_SECRET = secret;
      const authHeaders = { "x-cron-secret": secret };

      // 1. Empty POST body -> 200
      const b1 = await handleCronSyncTriggerHttpRequest(
        new Request("http://localhost:3002/api/cron/trigger-sync-worker", {
          method: "POST",
          headers: authHeaders,
        })
      );
      assert.strictEqual(b1.status, 200);

      // 2. Empty JSON object -> 200
      const b2 = await handleCronSyncTriggerHttpRequest(
        new Request("http://localhost:3002/api/cron/trigger-sync-worker", {
          method: "POST",
          headers: { ...authHeaders, "content-type": "application/json" },
          body: "{}",
        })
      );
      assert.strictEqual(b2.status, 200);

      // 3. Non-empty JSON object -> 400
      const b3 = await handleCronSyncTriggerHttpRequest(
        new Request("http://localhost:3002/api/cron/trigger-sync-worker", {
          method: "POST",
          headers: { ...authHeaders, "content-type": "application/json" },
          body: JSON.stringify({ extra: true }),
        })
      );
      assert.strictEqual(b3.status, 400);
      assert.ok(b3.headers["Cache-Control"]?.includes("no-store"));

      // 4. Array -> 400
      const b4 = await handleCronSyncTriggerHttpRequest(
        new Request("http://localhost:3002/api/cron/trigger-sync-worker", {
          method: "POST",
          headers: authHeaders,
          body: "[]",
        })
      );
      assert.strictEqual(b4.status, 400);

      // 5. String, number, boolean, null JSON primitives -> 400
      for (const primitive of ['"hello"', "123", "true", "false", "null"]) {
        const bp = await handleCronSyncTriggerHttpRequest(
          new Request("http://localhost:3002/api/cron/trigger-sync-worker", {
            method: "POST",
            headers: authHeaders,
            body: primitive,
          })
        );
        assert.strictEqual(bp.status, 400, `Primitive ${primitive} must be rejected`);
      }

      // 6. Malformed JSON -> 400
      const b6 = await handleCronSyncTriggerHttpRequest(
        new Request("http://localhost:3002/api/cron/trigger-sync-worker", {
          method: "POST",
          headers: authHeaders,
          body: "{not-valid-json",
        })
      );
      assert.strictEqual(b6.status, 400);

      // 7. Body exactly 4096 bytes ("{" + 4094 spaces + "}") -> 200
      const exact4096 = `{${" ".repeat(4094)}}`;
      assert.strictEqual(Buffer.byteLength(exact4096, "utf8"), 4096);
      const b7 = await handleCronSyncTriggerHttpRequest(
        new Request("http://localhost:3002/api/cron/trigger-sync-worker", {
          method: "POST",
          headers: authHeaders,
          body: exact4096,
        })
      );
      assert.strictEqual(b7.status, 200);

      // 8. Body exceeding 4096 bytes (4097 bytes) -> 400
      const over4097 = `{${" ".repeat(4095)}}`;
      assert.strictEqual(Buffer.byteLength(over4097, "utf8"), 4097);
      const b8 = await handleCronSyncTriggerHttpRequest(
        new Request("http://localhost:3002/api/cron/trigger-sync-worker", {
          method: "POST",
          headers: authHeaders,
          body: over4097,
        })
      );
      assert.strictEqual(b8.status, 400);

      // 9 & 10. Oversized streamed body without Content-Length AND with understated Content-Length
      for (const extraHeaders of [{}, { "content-length": "10" }]) {
        let chunksPulled = 0;
        let cancelled = false;
        const stream = new ReadableStream({
          pull(controller) {
            chunksPulled += 1;
            if (chunksPulled > 20) {
              controller.close();
              return;
            }
            controller.enqueue(new Uint8Array(1024).fill(0x20));
          },
          cancel() {
            cancelled = true;
          },
        });
        const streamedReq = new Request("http://localhost:3002/api/cron/trigger-sync-worker", {
          method: "POST",
          headers: { ...authHeaders, ...extraHeaders },
          body: stream,
          duplex: "half",
        });
        const bStream = await handleCronSyncTriggerHttpRequest(streamedReq);
        assert.strictEqual(bStream.status, 400);
        assert.strictEqual(cancelled, true, "Oversized stream must be cancelled early");
        assert.ok(chunksPulled <= 6, `Expected early abort at <= 6 chunks, pulled ${chunksPulled}`);
      }

      // 11. Unauthenticated oversized request is rejected (401) before body consumption
      let unauthChunksPulled = 0;
      const unauthStream = new ReadableStream(
        {
          pull(controller) {
            unauthChunksPulled += 1;
            controller.enqueue(new Uint8Array(8192).fill(0x20));
          },
        },
        { highWaterMark: 0 }
      );
      const unauthReq = new Request("http://localhost:3002/api/cron/trigger-sync-worker", {
        method: "POST",
        headers: { "x-cron-secret": "wrong" },
        body: unauthStream,
        duplex: "half",
      });
      const bUnauth = await handleCronSyncTriggerHttpRequest(unauthReq);
      assert.strictEqual(bUnauth.status, 401);
      assert.strictEqual(unauthReq.bodyUsed, false);
      assert.strictEqual(unauthChunksPulled, 0, "Unauthenticated request must not consume body");
      assert.strictEqual(txCalls, 3);
    } finally {
      prisma.$transaction = origTx;
      if (origSecret === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = origSecret;
    }
  });
});
