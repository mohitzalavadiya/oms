import crypto from "node:crypto";
import { prisma } from "../client";
import { safeSecretCompare } from "../rate-limit";
import { DomainValidationError, translateServiceError } from "./errors";

export const CRON_SYNC_TRIGGER_BUCKET_TYPE = "CRON_SYNC_TRIGGER" as const;
export const CRON_SYNC_TRIGGER_BUCKET_KEY = "cron:sync_worker_trigger:v1" as const;
export const SYNC_WAKEUP_NOTIFY_CHANNEL = "oms_sync_wakeup" as const;
export const DEFAULT_CRON_TRIGGER_COOLDOWN_MS = 15_000;

export interface TriggerSyncWorkerWakeupInput {
  readonly cooldownMs?: number;
}

export type TriggerSyncWorkerWakeupResult =
  | {
      readonly ok: true;
      readonly triggered: true;
      readonly channel: typeof SYNC_WAKEUP_NOTIFY_CHANNEL;
    }
  | {
      readonly ok: true;
      readonly triggered: false;
      readonly skippedReason: "COOLDOWN_ACTIVE";
    };

export interface CronHttpHandlerResult {
  readonly status: number;
  readonly body: Record<string, unknown>;
  readonly headers: Record<string, string>;
}

const NO_STORE_HEADERS: Record<string, string> = {
  "Cache-Control": "no-store, no-cache, must-revalidate",
};

export const MAX_CRON_POST_BODY_BYTES = 4096;

const FORBIDDEN_TARGET_KEYS = new Set([
  "jobid",
  "syncjobid",
  "workspaceid",
  "marketplaceaccountid",
  "accountid",
  "jobtype",
  "channel",
  "workerid",
  "override",
  "force",
  "payload",
]);

/**
 * PgBouncer-safe atomic cooldown + wakeup trigger for the persistent sync worker.
 *
 * Strictly trigger-only: NEVER claims, executes, mutates, or targets any
 * `MarketplaceSyncJob` or `MarketplaceCredential`. Uses `AuthRateLimit` atomic
 * conditional UPSERT (`CRON_SYNC_TRIGGER`) + `pg_notify('oms_sync_wakeup', '')`
 * inside one short transaction so a failed `pg_notify` rolls back the cooldown.
 */
export async function triggerSyncWorkerWakeup(
  input: TriggerSyncWorkerWakeupInput = {}
): Promise<TriggerSyncWorkerWakeupResult> {
  const cooldownMs = input.cooldownMs ?? DEFAULT_CRON_TRIGGER_COOLDOWN_MS;
  if (
    typeof cooldownMs !== "number" ||
    !Number.isSafeInteger(cooldownMs) ||
    cooldownMs < 1_000 ||
    cooldownMs > 300_000
  ) {
    throw new DomainValidationError(
      "cooldownMs must be an integer between 1000 and 300000"
    );
  }

  const rowId = `cron_trig_${crypto.randomBytes(12).toString("hex")}`;

  try {
    return await prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{ blockedUntil: Date | null }>>`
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
        )
        VALUES (
          ${rowId},
          ${CRON_SYNC_TRIGGER_BUCKET_KEY},
          ${CRON_SYNC_TRIGGER_BUCKET_TYPE},
          1,
          NOW(),
          NOW() + (${cooldownMs}::double precision * INTERVAL '1 millisecond'),
          0,
          NOW(),
          NOW(),
          NOW()
        )
        ON CONFLICT ("bucketKey") DO UPDATE
        SET "attempts" = "AuthRateLimit"."attempts" + 1,
            "windowStartTime" = NOW(),
            "blockedUntil" = NOW() + (${cooldownMs}::double precision * INTERVAL '1 millisecond'),
            "lastAttemptAt" = NOW(),
            "updatedAt" = NOW()
        WHERE "AuthRateLimit"."blockedUntil" IS NULL
           OR "AuthRateLimit"."blockedUntil" <= NOW()
        RETURNING "blockedUntil";
      `;

      if (rows.length !== 1) {
        return {
          ok: true as const,
          triggered: false as const,
          skippedReason: "COOLDOWN_ACTIVE" as const,
        };
      }

      await tx.$executeRaw`SELECT pg_notify(${SYNC_WAKEUP_NOTIFY_CHANNEL}, '')`;

      return {
        ok: true as const,
        triggered: true as const,
        channel: SYNC_WAKEUP_NOTIFY_CHANNEL,
      };
    });
  } catch (err) {
    translateServiceError(err);
  }
}

function isAuthorizedCronRequest(
  request: Request,
  env: Record<string, string | undefined>
): boolean {
  const cronSecret = env.CRON_SECRET;
  if (!cronSecret || cronSecret.trim().length === 0) {
    return false;
  }

  const authHeader = request.headers.get("authorization");
  const customHeader = request.headers.get("x-cron-secret");

  // Reject ambiguous requests supplying both Authorization and x-cron-secret
  if (authHeader !== null && customHeader !== null) {
    return false;
  }

  if (authHeader !== null) {
    if (!authHeader.startsWith("Bearer ")) {
      return false;
    }
    const bearerToken = authHeader.slice(7).trim();
    return safeSecretCompare(bearerToken, cronSecret);
  }

  if (customHeader !== null) {
    return safeSecretCompare(customHeader, cronSecret);
  }

  return false;
}

async function readBoundedPostBodyText(request: Request): Promise<
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false }
> {
  const rawContentLength = request.headers.get("content-length");
  if (rawContentLength !== null) {
    const parsedLength = Number(rawContentLength);
    if (
      !Number.isFinite(parsedLength) ||
      parsedLength < 0 ||
      parsedLength > MAX_CRON_POST_BODY_BYTES
    ) {
      await request.body?.cancel().catch(() => {});
      return { ok: false };
    }
  }

  if (!request.body) {
    return { ok: true, text: "" };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (value && value.byteLength > 0) {
        totalBytes += value.byteLength;
        if (totalBytes > MAX_CRON_POST_BODY_BYTES) {
          await reader.cancel("Body exceeds maximum allowed size").catch(() => {});
          return { ok: false };
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }

  const combined = Buffer.concat(chunks, totalBytes).toString("utf8");
  return { ok: true, text: combined };
}

async function hasDisallowedParameters(request: Request): Promise<boolean> {
  const url = new URL(request.url);
  for (const key of url.searchParams.keys()) {
    if (FORBIDDEN_TARGET_KEYS.has(key.toLowerCase()) || key.trim().length > 0) {
      return true;
    }
  }

  if (request.method === "POST") {
    const bodyResult = await readBoundedPostBodyText(request);
    if (!bodyResult.ok) {
      return true;
    }
    const trimmed = bodyResult.text.trim();
    if (trimmed.length > 0) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (
          typeof parsed !== "object" ||
          parsed === null ||
          Array.isArray(parsed) ||
          Object.keys(parsed as Record<string, unknown>).length > 0
        ) {
          return true;
        }
      } catch {
        return true;
      }
    }
  }

  return false;
}

/**
 * Framework-agnostic HTTP handler for `/api/cron/trigger-sync-worker`.
 * Enforces `CRON_SECRET` via `safeSecretCompare`, rejects targeting/override
 * parameters, applies atomic cooldown + `pg_notify`, and never reveals secrets.
 */
export async function handleCronSyncTriggerHttpRequest(
  request: Request,
  env: Record<string, string | undefined> = process.env
): Promise<CronHttpHandlerResult> {
  if (!isAuthorizedCronRequest(request, env)) {
    return {
      status: 401,
      body: { error: "Unauthorized" },
      headers: { ...NO_STORE_HEADERS },
    };
  }

  if (await hasDisallowedParameters(request)) {
    return {
      status: 400,
      body: { error: "Targeting or override parameters are not permitted" },
      headers: { ...NO_STORE_HEADERS },
    };
  }

  try {
    const result = await triggerSyncWorkerWakeup();
    return {
      status: 200,
      body: {
        ...result,
        timestamp: new Date().toISOString(),
      },
      headers: { ...NO_STORE_HEADERS },
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    console.error("[Cron Sync Trigger Error]", message.slice(0, 200));
    return {
      status: 500,
      body: { error: "Failed to trigger worker wakeup" },
      headers: { ...NO_STORE_HEADERS },
    };
  }
}
