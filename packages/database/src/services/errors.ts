import { Prisma } from "@prisma/client";
import type * as Yup from "yup";
import {
  FORBIDDEN_CLIENT_TENANT_FIELDS,
  assertNoForbiddenTenantFields,
  validateStrictDto,
} from "@oms/shared";
import {
  assertTenantContext,
  ContextAuthorizationError,
  type TenantContext,
} from "../transactions/tenant-context";
import { IdempotencyConflictError } from "../transactions/idempotency";
import {
  appendTransactionalAuditEvent,
  StrictAuditValidationError,
  type AppendTransactionalAuditEventParams,
  type TransactionalAuditClient,
} from "../transactions/audit-strict";
import { InvalidDecimalInputError } from "../transactions/decimals";
import { CredentialVaultError } from "../security/aad";
import { isRetryableTransactionError } from "../transactions/retry";

export type DomainErrorCode =
  | "DOMAIN_VALIDATION_ERROR"
  | "RESOURCE_NOT_FOUND"
  | "DOMAIN_CONFLICT"
  | "INSUFFICIENT_INVENTORY"
  | "INVALID_INVENTORY_INVARIANT"
  | "WEBHOOK_AUTH_ERROR"
  | "PROVIDER_UNAVAILABLE";

/**
 * Base typed error thrown by Batch 3+ domain services with safe, non-leaky messages.
 */
export class DomainServiceError extends Error {
  readonly code: DomainErrorCode;
  readonly statusCode: number;
  readonly reason?: string;

  constructor(
    code: DomainErrorCode,
    message: string,
    statusCode: number,
    reason?: string
  ) {
    super(message);
    this.name = "DomainServiceError";
    this.code = code;
    this.statusCode = statusCode;
    this.reason = reason;
  }
}

export class DomainValidationError extends DomainServiceError {
  constructor(message: string, reason?: string) {
    super("DOMAIN_VALIDATION_ERROR", message, 400, reason);
    this.name = "DomainValidationError";
  }
}

export class DomainNotFoundError extends DomainServiceError {
  constructor(message = "Requested resource was not found", reason?: string) {
    super("RESOURCE_NOT_FOUND", message, 404, reason);
    this.name = "DomainNotFoundError";
  }
}

export class DomainConflictError extends DomainServiceError {
  constructor(message: string, reason?: string) {
    super("DOMAIN_CONFLICT", message, 409, reason);
    this.name = "DomainConflictError";
  }
}

export class InsufficientInventoryError extends DomainServiceError {
  constructor(message: string, reason?: string) {
    super("INSUFFICIENT_INVENTORY", message, 409, reason);
    this.name = "InsufficientInventoryError";
  }
}

export class InvalidInventoryInvariantError extends DomainServiceError {
  constructor(message: string, reason?: string) {
    super("INVALID_INVENTORY_INVARIANT", message, 409, reason);
    this.name = "InvalidInventoryInvariantError";
  }
}

export class ProviderUnavailableError extends DomainServiceError {
  constructor(message: string, reason?: string) {
    super("PROVIDER_UNAVAILABLE", message, 503, reason);
    this.name = "ProviderUnavailableError";
  }
}

/**
 * Validates and unwraps a verified `TenantContext`. Rejects null, forged, or
 * `PlatformAdminContext` inputs cleanly via runtime capability checks.
 */
export function requireServiceTenantContext(ctx: unknown): TenantContext {
  return assertTenantContext(ctx);
}

/**
 * Validates a required identifier parameter without leaking database state.
 */
export function requireNonEmptyId(value: unknown, fieldName: string): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.trim().length > 128) {
    throw new DomainValidationError(`${fieldName} must be a non-empty identifier`);
  }
  return value.trim();
}

function getForbiddenFieldsForSchema(
  schema: Yup.ObjectSchema<Yup.AnyObject>
): readonly string[] {
  const declared = new Set(Object.keys(schema.fields ?? {}));
  return FORBIDDEN_CLIENT_TENANT_FIELDS.filter((field) => !declared.has(field));
}

function checkNestedArrayItems(
  input: unknown,
  nestedArrayField: string,
  itemForbiddenFields: readonly string[]
): void {
  if (typeof input !== "object" || input === null) {
    return;
  }
  const items = (input as Record<string, unknown>)[nestedArrayField];
  if (!Array.isArray(items)) {
    return;
  }
  for (const item of items) {
    assertNoForbiddenTenantFields(item, itemForbiddenFields);
  }
}

/**
 * Enforces runtime DTO validation via `@oms/shared` Yup `.noUnknown(true)` schemas
 * and rejects forbidden client-supplied tenant/identity fields without bypassing on TS types.
 */
export async function validateServiceDto<TSchema extends Yup.ObjectSchema<Yup.AnyObject>>(
  schema: TSchema,
  input: unknown,
  options?: {
    nestedArrayField?: string;
    nestedItemSchema?: Yup.ObjectSchema<Yup.AnyObject>;
  }
): Promise<Yup.InferType<TSchema>> {
  try {
    const topLevelForbidden = getForbiddenFieldsForSchema(schema);
    assertNoForbiddenTenantFields(input, topLevelForbidden);

    if (options?.nestedArrayField && options?.nestedItemSchema) {
      checkNestedArrayItems(
        input,
        options.nestedArrayField,
        getForbiddenFieldsForSchema(options.nestedItemSchema)
      );
    }

    return await validateStrictDto(schema, input);
  } catch (err) {
    if (err instanceof DomainServiceError) {
      throw err;
    }
    const msg = err instanceof Error ? err.message : "Invalid request payload";
    throw new DomainValidationError(msg, "VALIDATION_FAILED");
  }
}

export interface WorkspaceWarehouseRecord {
  id: string;
  workspaceId: string;
  code: string;
  name: string;
  isDefault: boolean;
  isActive: boolean;
}

/**
 * Resolves the single MVP warehouse for the verified workspace inside `tx`.
 * Rejects missing warehouses or cross-workspace `warehouseId` inputs with `404`
 * without revealing whether another workspace owns the supplied ID.
 */
export async function resolveWorkspaceWarehouseInTx(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  expectedWarehouseId?: string
): Promise<WorkspaceWarehouseRecord> {
  const warehouse = await tx.warehouse.findUnique({
    where: { workspaceId },
    select: {
      id: true,
      workspaceId: true,
      code: true,
      name: true,
      isDefault: true,
      isActive: true,
    },
  });

  if (!warehouse) {
    throw new DomainNotFoundError(
      "Workspace warehouse has not been provisioned",
      "WAREHOUSE_NOT_PROVISIONED"
    );
  }

  if (expectedWarehouseId !== undefined && warehouse.id !== expectedWarehouseId) {
    throw new DomainNotFoundError(
      "Warehouse was not found in this workspace",
      "WAREHOUSE_NOT_FOUND"
    );
  }

  if (!warehouse.isActive) {
    throw new DomainConflictError(
      "Workspace warehouse is inactive",
      "WAREHOUSE_INACTIVE"
    );
  }

  return warehouse;
}

function getStructuredPgErrorCode(err: unknown): string | null {
  if (typeof err !== "object" || err === null) {
    return null;
  }
  const record = err as Record<string, unknown>;
  const meta =
    typeof record.meta === "object" && record.meta !== null
      ? (record.meta as Record<string, unknown>)
      : null;
  const cause =
    typeof record.cause === "object" && record.cause !== null
      ? (record.cause as Record<string, unknown>)
      : null;

  if (typeof meta?.code === "string") return meta.code;
  if (typeof cause?.code === "string") return cause.code;
  if (typeof record.code === "string") return record.code;
  return null;
}

/**
 * Maps unhandled low-level database constraint failures to safe domain errors
 * without disclosing raw SQL statements, credentials, or cross-tenant IDs.
 * Preserves retryable transaction codes, idempotency conflicts, context errors,
 * and already-typed domain errors verbatim.
 */
export function translateServiceError(err: unknown): never {
  if (
    err instanceof DomainServiceError ||
    err instanceof ContextAuthorizationError ||
    err instanceof IdempotencyConflictError ||
    err instanceof StrictAuditValidationError ||
    err instanceof InvalidDecimalInputError ||
    err instanceof CredentialVaultError ||
    isRetryableTransactionError(err)
  ) {
    throw err;
  }

  const code = getStructuredPgErrorCode(err);
  const message = err instanceof Error ? err.message : "";

  if (code === "P2002" || code === "23505") {
    throw new DomainConflictError(
      "Operation conflicts with an existing unique record",
      "UNIQUE_CONSTRAINT_CONFLICT"
    );
  }

  if (code === "P2003" || code === "23503") {
    throw new DomainNotFoundError(
      "Referenced resource was not found in this workspace",
      "FOREIGN_KEY_VIOLATION"
    );
  }

  if (code === "23514" || /violates check constraint/i.test(message)) {
    throw new InvalidInventoryInvariantError(
      "Operation violates a database domain invariant",
      "CHECK_CONSTRAINT_VIOLATION"
    );
  }

  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2025") {
    throw new DomainNotFoundError("Requested resource was not found", "RECORD_NOT_FOUND");
  }

  throw err instanceof Error
    ? new DomainServiceError("DOMAIN_CONFLICT", "Operation could not be completed", 500, "INTERNAL_SERVICE_ERROR")
    : new DomainServiceError("DOMAIN_CONFLICT", "Operation could not be completed", 500, "INTERNAL_SERVICE_ERROR");
}

/**
 * Typed bridge for invoking `appendTransactionalAuditEvent` with a Prisma interactive
 * `Prisma.TransactionClient` while preserving runtime client validation inside `audit-strict.ts`.
 */
export async function recordServiceAuditEvent<TRecord = unknown>(
  tx: Prisma.TransactionClient,
  params: AppendTransactionalAuditEventParams
): Promise<TRecord> {
  return appendTransactionalAuditEvent<TRecord>(
    tx as unknown as TransactionalAuditClient,
    params
  );
}
