import { Prisma } from "@prisma/client";
import {
  assertPlatformAdminContext,
  assertTenantContext,
  ContextAuthorizationError,
  isPlatformAdminContext,
  isTenantContext,
  type PlatformAdminContext,
  type TenantContext,
} from "./tenant-context";

/**
 * Transaction-scoped client subset required for strict audit writes.
 * Intentionally never falls back to the global `prisma` singleton so callers
 * must execute strict audits inside their active `$transaction`.
 */
export interface TransactionalAuditClient {
  $transaction?: never;
  $connect?: never;
  $disconnect?: never;
  $extends?: never;
  $on?: never;
  auditLog: {
    create(args: {
      data: {
        workspaceId: string | null;
        actorId: string | null;
        action: string;
        resource: string;
        resourceId: string;
        idempotencyKey?: string | null;
        metadata?: Prisma.InputJsonValue;
        ipAddress?: string | null;
        userAgent?: string | null;
      };
    }): Promise<unknown>;
  };
}

export interface AppendTransactionalAuditEventParams {
  context: TenantContext | PlatformAdminContext;
  /**
   * Optional explicit actor override; must remain consistent with verified context.
   */
  actorId?: string | null;
  action: string;
  resource: string;
  resourceId: string;
  /**
   * Logical idempotency key persisted onto `AuditLog.idempotencyKey` (`@unique`,
   * PostgreSQL constraint `AuditLog_idempotencyKey_key`) when provided.
   */
  idempotencyKey?: string;
  /**
   * When `true`, enforces a non-empty `idempotencyKey` string on the caller contract
   * (e.g., `DELIVERY_*`, `CARRIER_*`, `RTO_*` transitions) before writing `AuditLog`.
   */
  requireIdempotencyKey?: boolean;
  metadata?: Record<string, unknown> | null;
  ipAddress?: string | null;
  userAgent?: string | null;
}

export class StrictAuditValidationError extends Error {
  readonly code = "STRICT_AUDIT_VALIDATION_ERROR";

  constructor(message: string) {
    super(message);
    this.name = "StrictAuditValidationError";
  }
}

const STRICT_AUDIT_REDACTED_KEYS = new Set([
  "password",
  "confirmpassword",
  "newpassword",
  "currentpassword",
  "token",
  "accesstoken",
  "access_token",
  "refreshtoken",
  "refresh_token",
  "secret",
  "clientsecret",
  "client_secret",
  "apikey",
  "api_key",
  "authorization",
  "encryptedpayload",
  "encrypted_payload",
  "credentials",
  "privatekey",
  "private_key",
  "hmacsecret",
  "hmac_secret",
  "encryptionkey",
  "encryption_key",
  "masterkey",
  "master_key",
  "credentialencryptionkeys",
  "credential_encryption_keys",
  "ciphertext",
  "ct",
  "iv",
  "authtag",
  "auth_tag",
  "tag",
  "edek",
  "lwarefreshtoken",
  "lwa_refresh_token",
  "appsecret",
  "app_secret",
  "cookie",
  "setcookie",
  "set_cookie",
]);

function assertNonEmptyField(value: unknown, fieldName: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new StrictAuditValidationError(
      `Strict transactional audit field "${fieldName}" must be a non-empty string`
    );
  }
  return value.trim();
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function sanitizeJsonValue(value: unknown, seen: WeakSet<object>): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new StrictAuditValidationError("Audit metadata numbers must be finite");
    }
    return value;
  }
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (Prisma.Decimal.isDecimal(value)) {
    return value.toString();
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) {
      throw new StrictAuditValidationError("Circular reference detected in audit metadata");
    }
    seen.add(value);
    try {
      return value.map((item) => sanitizeJsonValue(item, seen));
    } finally {
      seen.delete(value);
    }
  }
  if (typeof value === "object") {
    if (seen.has(value)) {
      throw new StrictAuditValidationError("Circular reference detected in audit metadata");
    }
    seen.add(value);
    try {
      const output: Record<string, unknown> = {};
      for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
        if (entry === undefined) {
          continue;
        }
        if (STRICT_AUDIT_REDACTED_KEYS.has(key.toLowerCase())) {
          output[key] = "[REDACTED]";
        } else {
          output[key] = sanitizeJsonValue(entry, seen);
        }
      }
      return output;
    } finally {
      seen.delete(value);
    }
  }

  throw new StrictAuditValidationError(
    `Unsupported value type "${typeof value}" in audit metadata`
  );
}

export function sanitizeStrictAuditMetadata(
  metadata?: Record<string, unknown> | null
): Prisma.InputJsonValue | undefined {
  if (metadata === undefined || metadata === null) {
    return undefined;
  }
  if (!isPlainRecord(metadata)) {
    throw new StrictAuditValidationError("Strict audit metadata must be a plain object");
  }
  return sanitizeJsonValue(metadata, new WeakSet<object>()) as Prisma.InputJsonValue;
}

/**
 * Writes an audit event inside an active Prisma `$transaction` client (`tx`).
 * Never catches database errors and never returns `null` on failure — any write
 * or unique-constraint failure propagates immediately so PostgreSQL aborts and rolls back.
 *
 * Persists `idempotencyKey` onto `AuditLog.idempotencyKey` (`@unique`) whenever provided.
 */
export async function appendTransactionalAuditEvent<TRecord = unknown>(
  tx: TransactionalAuditClient,
  params: AppendTransactionalAuditEventParams
): Promise<TRecord> {
  if (!tx || !tx.auditLog || typeof tx.auditLog.create !== "function") {
    throw new StrictAuditValidationError(
      "A valid Prisma transaction client (`tx`) exposing `auditLog.create` is required"
    );
  }

  const clientSurface = tx as unknown as Record<string, unknown>;
  if (
    typeof clientSurface.$transaction === "function" ||
    typeof clientSurface.$connect === "function" ||
    typeof clientSurface.$disconnect === "function" ||
    typeof clientSurface.$extends === "function" ||
    typeof clientSurface.$on === "function"
  ) {
    throw new StrictAuditValidationError(
      "Root PrismaClient cannot be passed to appendTransactionalAuditEvent; pass an active `$transaction` client (`tx`)"
    );
  }

  let workspaceId: string | null;
  let resolvedActorId: string | null;

  if (isTenantContext(params.context)) {
    const tenantCtx = assertTenantContext(params.context);
    workspaceId = tenantCtx.workspaceId;
    if (params.actorId !== undefined) {
      if (tenantCtx.source === "SESSION" && params.actorId !== tenantCtx.actorId) {
        throw new ContextAuthorizationError(
          "INVALID_CONTEXT_PROVENANCE",
          "Cannot override session actorId inside transactional audit log",
          403
        );
      }
      resolvedActorId = params.actorId;
    } else {
      resolvedActorId = tenantCtx.actorId;
    }
  } else if (isPlatformAdminContext(params.context)) {
    const adminCtx = assertPlatformAdminContext(params.context);
    workspaceId = null;
    if (params.actorId !== undefined && params.actorId !== adminCtx.actorId) {
      throw new ContextAuthorizationError(
        "INVALID_CONTEXT_PROVENANCE",
        "Cannot override platform admin actorId inside transactional audit log",
        403
      );
    }
    resolvedActorId = adminCtx.actorId;
  } else {
    throw new ContextAuthorizationError(
      "INVALID_CONTEXT_PROVENANCE",
      "Strict transactional audit requires a verified TenantContext or PlatformAdminContext",
      403
    );
  }

  const action = assertNonEmptyField(params.action, "action");
  const resource = assertNonEmptyField(params.resource, "resource");
  const resourceId = assertNonEmptyField(params.resourceId, "resourceId");

  let normalizedIdempotencyKey: string | undefined;
  if (params.requireIdempotencyKey === true || params.idempotencyKey !== undefined) {
    normalizedIdempotencyKey = assertNonEmptyField(params.idempotencyKey, "idempotencyKey");
  }

  const sanitizedMetadata = sanitizeStrictAuditMetadata(params.metadata);

  // Intentionally NO try/catch here: any DB or unique-constraint failure MUST
  // abort the transaction and propagate outside `$transaction` for rollback.
  return (await tx.auditLog.create({
    data: {
      workspaceId,
      actorId: resolvedActorId,
      action,
      resource,
      resourceId,
      ...(normalizedIdempotencyKey !== undefined
        ? { idempotencyKey: normalizedIdempotencyKey }
        : {}),
      ...(sanitizedMetadata !== undefined ? { metadata: sanitizedMetadata } : {}),
      ipAddress: params.ipAddress ?? null,
      userAgent: params.userAgent ?? null,
    },
  })) as TRecord;
}
