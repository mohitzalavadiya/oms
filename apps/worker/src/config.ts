import os from "node:os";
import type { Channel, SyncJobType } from "@prisma/client";
import { enforceDatabaseTls } from "@oms/database";
import { assertCredentialVaultConfigReadyInternal } from "@oms/database/worker-internal";

const VALID_CHANNELS = new Set<Channel>(["AMAZON", "FLIPKART", "MEESHO"]);
const VALID_JOB_TYPES = new Set<SyncJobType>([
  "ORDER_SYNC",
  "INVENTORY_PUSH",
  "LISTING_SYNC",
  "SHIPMENT_SYNC",
  "TOKEN_REFRESH",
]);

export interface WorkerConfig {
  readonly workerId: string;
  readonly databaseUrl: string;
  readonly listenEnabled: boolean;
  readonly wakeupDatabaseUrl: string | null;
  readonly activeKeyVersion: string;
  readonly batchSize: number;
  readonly concurrency: number;
  readonly pollIntervalMs: number;
  readonly reaperIntervalMs: number;
  readonly leaseDurationMs: number;
  readonly oauthLockDurationMs: number;
  readonly heartbeatIntervalMs: number;
  readonly httpTimeoutMs: number;
  readonly shutdownGraceMs: number;
  readonly healthPort: number | null;
  readonly enabledChannels: readonly Channel[];
  readonly enabledJobTypes: readonly SyncJobType[];
}

function parseBoundedInt(
  raw: string | undefined,
  defaultValue: number,
  min: number,
  max: number,
  name: string
): number {
  if (raw === undefined || raw.trim() === "") {
    return defaultValue;
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`);
  }
  return parsed;
}

function parseCsvEnumList<T extends string>(
  raw: string | undefined,
  defaultList: readonly T[],
  allowed: ReadonlySet<T>,
  name: string
): readonly T[] {
  if (raw === undefined) {
    return defaultList;
  }
  const trimmed = raw.trim();
  if (trimmed === "") {
    return [];
  }
  const items = [...new Set(trimmed.split(",").map((s) => s.trim()).filter(Boolean))];
  for (const item of items) {
    if (!allowed.has(item as T)) {
      throw new Error(`${name} contains unsupported value "${item}"`);
    }
  }
  return items as T[];
}

function isTransactionPoolerUrl(urlString: string): boolean {
  try {
    const parsed = new URL(urlString);
    return (
      parsed.port === "6543" ||
      parsed.searchParams.get("pgbouncer") === "true"
    );
  } catch {
    return false;
  }
}

export function loadWorkerConfig(
  env: Record<string, string | undefined> = process.env
): WorkerConfig {
  if (env.OMS_WORKER_RUNTIME !== "1") {
    throw new Error("Worker startup refused: OMS_WORKER_RUNTIME must be set to '1'");
  }

  const rawWorkerDatabaseUrl = env.WORKER_DATABASE_URL?.trim();
  if (!rawWorkerDatabaseUrl) {
    throw new Error("Worker startup refused: WORKER_DATABASE_URL is required");
  }
  const databaseUrl = enforceDatabaseTls(rawWorkerDatabaseUrl, undefined, env);

  // Fail-fast encryption key ring validation at boot (never exposes key material)
  const { activeKeyVersion } = assertCredentialVaultConfigReadyInternal(env);

  const workerId =
    env.WORKER_ID?.trim() || `worker-${os.hostname()}-${process.pid}`;
  if (workerId.length > 128) {
    throw new Error("WORKER_ID must not exceed 128 characters");
  }

  const batchSize = parseBoundedInt(env.WORKER_BATCH_SIZE, 10, 1, 25, "WORKER_BATCH_SIZE");
  const concurrency = parseBoundedInt(env.WORKER_CONCURRENCY, 3, 1, 10, "WORKER_CONCURRENCY");
  const pollIntervalMs = parseBoundedInt(
    env.WORKER_POLL_INTERVAL_MS,
    5_000,
    1_000,
    300_000,
    "WORKER_POLL_INTERVAL_MS"
  );
  const reaperIntervalMs = parseBoundedInt(
    env.WORKER_REAPER_INTERVAL_MS,
    15_000,
    5_000,
    300_000,
    "WORKER_REAPER_INTERVAL_MS"
  );
  const leaseDurationMs = parseBoundedInt(
    env.WORKER_LEASE_DURATION_MS,
    60_000,
    5_000,
    300_000,
    "WORKER_LEASE_DURATION_MS"
  );
  const oauthLockDurationMs = parseBoundedInt(
    env.WORKER_OAUTH_LOCK_DURATION_MS,
    60_000,
    5_000,
    300_000,
    "WORKER_OAUTH_LOCK_DURATION_MS"
  );

  const maxHeartbeatMs = Math.floor(Math.min(leaseDurationMs, oauthLockDurationMs) / 3);
  const heartbeatIntervalMs = parseBoundedInt(
    env.WORKER_HEARTBEAT_INTERVAL_MS,
    Math.min(15_000, maxHeartbeatMs),
    1_000,
    maxHeartbeatMs,
    "WORKER_HEARTBEAT_INTERVAL_MS"
  );

  const maxHttpTimeoutMs = Math.max(1_000, oauthLockDurationMs - 1_000);
  const httpTimeoutMs = parseBoundedInt(
    env.WORKER_HTTP_TIMEOUT_MS,
    Math.min(15_000, maxHttpTimeoutMs),
    1_000,
    maxHttpTimeoutMs,
    "WORKER_HTTP_TIMEOUT_MS"
  );

  const maxShutdownGraceMs = Math.max(1_000, leaseDurationMs - 1_000);
  const shutdownGraceMs = parseBoundedInt(
    env.WORKER_SHUTDOWN_GRACE_MS,
    Math.min(25_000, maxShutdownGraceMs),
    1_000,
    maxShutdownGraceMs,
    "WORKER_SHUTDOWN_GRACE_MS"
  );

  const healthPort =
    env.WORKER_HEALTH_PORT !== undefined && env.WORKER_HEALTH_PORT.trim() !== ""
      ? parseBoundedInt(env.WORKER_HEALTH_PORT, 0, 1, 65535, "WORKER_HEALTH_PORT")
      : null;

  const listenEnabled = env.WORKER_LISTEN_ENABLED === "true";
  let wakeupDatabaseUrl: string | null = null;
  if (listenEnabled) {
    const candidate = env.WORKER_WAKEUP_DATABASE_URL?.trim() || null;
    if (!candidate) {
      throw new Error(
        "WORKER_LISTEN_ENABLED=true requires session-pinned WORKER_WAKEUP_DATABASE_URL"
      );
    }
    if (isTransactionPoolerUrl(candidate)) {
      throw new Error(
        "WORKER_LISTEN_ENABLED=true cannot use a transaction-pooled (6543 / pgbouncer=true) URL"
      );
    }
    wakeupDatabaseUrl = enforceDatabaseTls(candidate, undefined, env);
  }

  // Phase 3.3 D11/D12 default: channels empty until verified; only TOKEN_REFRESH active in Phase 3.3
  const enabledChannels = parseCsvEnumList<Channel>(
    env.WORKER_ENABLED_CHANNELS,
    [],
    VALID_CHANNELS,
    "WORKER_ENABLED_CHANNELS"
  );
  const enabledJobTypes = parseCsvEnumList<SyncJobType>(
    env.WORKER_ENABLED_JOB_TYPES,
    ["TOKEN_REFRESH"],
    VALID_JOB_TYPES,
    "WORKER_ENABLED_JOB_TYPES"
  );

  return Object.freeze({
    workerId,
    databaseUrl,
    listenEnabled,
    wakeupDatabaseUrl,
    activeKeyVersion,
    batchSize,
    concurrency,
    pollIntervalMs,
    reaperIntervalMs,
    leaseDurationMs,
    oauthLockDurationMs,
    heartbeatIntervalMs,
    httpTimeoutMs,
    shutdownGraceMs,
    healthPort,
    enabledChannels,
    enabledJobTypes,
  });
}
