import { Prisma } from "@prisma/client";
import { sanitizeStrictAuditMetadata } from "./audit-strict";

export type IdempotencyTargetKind =
  | "AUDIT_LOG"
  | "SHIPMENT_DISPATCH_ITEM"
  | "INVENTORY_MOVEMENT"
  | "INVENTORY_RESERVATION"
  | "MARKETPLACE_SYNC_JOB"
  | "WEBHOOK_EVENT";

export const VALID_IDEMPOTENCY_TARGET_KINDS = new Set<IdempotencyTargetKind>([
  "AUDIT_LOG",
  "SHIPMENT_DISPATCH_ITEM",
  "INVENTORY_MOVEMENT",
  "INVENTORY_RESERVATION",
  "MARKETPLACE_SYNC_JOB",
  "WEBHOOK_EVENT",
]);

export class IdempotencyConflictError extends Error {
  readonly code = "IDEMPOTENCY_KEY_REUSE_CONFLICT";
  readonly statusCode = 409;
  readonly targetKind: IdempotencyTargetKind;
  readonly reason: string;

  constructor(targetKind: IdempotencyTargetKind, reason: string) {
    super(`Idempotency key reuse conflict on ${targetKind}: ${reason}`);
    this.name = "IdempotencyConflictError";
    this.targetKind = targetKind;
    this.reason = reason;
  }
}

export class IdempotencyConfigurationError extends Error {
  readonly code = "IDEMPOTENCY_CONFIGURATION_ERROR";

  constructor(message: string) {
    super(message);
    this.name = "IdempotencyConfigurationError";
  }
}

export interface ResolverTargetOptions {
  readonly qualifiedConstraintTargets?: readonly string[];
  readonly modelScopedFieldTargets?: readonly (readonly string[])[];
  /**
   * @deprecated Prefer `qualifiedConstraintTargets` and `modelScopedFieldTargets`.
   */
  readonly expectedTargets?: readonly string[];
}

export interface TargetAwareIdempotencyResolver<TRecord, TExpected> {
  readonly targetKind: IdempotencyTargetKind;
  readonly prismaModelName: string;
  /**
   * Unambiguous constraint/index names qualified with their table prefix
   * (e.g. `AuditLog_idempotencyKey_key`). Matched even if Prisma omits `meta.modelName`.
   */
  readonly qualifiedConstraintTargets: readonly string[];
  /**
   * Unqualified column-level unique targets (e.g. `["idempotencyKey"]` or
   * `["workspaceId", "idempotencyKey"]`). Strictly matched ONLY when
   * `error.meta.modelName === prismaModelName`.
   */
  readonly modelScopedFieldTargets: readonly (readonly string[])[];
  /**
   * @deprecated Kept only for backward compatibility on custom resolvers; entries
   * without `${prismaModelName}_` prefix remain strictly model-scoped.
   */
  readonly expectedTargets?: readonly string[];
  /**
   * Executes a fresh lookup STRICTLY outside any rolled-back transaction.
   */
  findExisting(expected: TExpected): Promise<TRecord | null>;
  /**
   * Verifies full logical request equivalence (workspace, identity, canonical payload).
   */
  isEquivalent(existing: TRecord, expected: TExpected): boolean;
}

export interface IdempotentExecutionResult<TRecord> {
  readonly idempotent: boolean;
  readonly targetKind: IdempotencyTargetKind;
  readonly record: TRecord;
}

export interface RunWithIdempotencyParams<TRecord, TExpected> {
  readonly expected: TExpected;
  readonly resolver: TargetAwareIdempotencyResolver<TRecord, TExpected>;
  /**
   * Executes the transactional write (e.g. `prisma.$transaction(...)`).
   * Must NOT catch and swallow P2002 inside PostgreSQL transactions (`25P02`).
   */
  readonly executeTransaction: () => Promise<TRecord>;
}

interface ExtractedP2002Details {
  modelName: string | null;
  targets: string[];
  constraintName: string | null;
}

function findP2002Node(err: unknown): Record<string, unknown> | null {
  const seen = new WeakSet<object>();
  const queue: Array<{ node: unknown; depth: number }> = [{ node: err, depth: 0 }];

  while (queue.length > 0) {
    const item = queue.shift();
    if (!item || item.depth > 6) {
      continue;
    }
    const { node, depth } = item;
    if (typeof node !== "object" || node === null) {
      continue;
    }
    if (seen.has(node)) {
      continue;
    }
    seen.add(node);

    const record = node as Record<string, unknown>;
    if (record.code === "P2002") {
      return record;
    }
    if (record.cause !== undefined) {
      queue.push({ node: record.cause, depth: depth + 1 });
    }
  }

  return null;
}

function normalizeTargetTokens(rawTarget: unknown): string[] {
  if (Array.isArray(rawTarget)) {
    return rawTarget
      .filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
      .map((entry) => entry.trim());
  }

  if (typeof rawTarget === "string" && rawTarget.trim().length > 0) {
    const cleaned = rawTarget.trim().replace(/^\(|\)$/g, "");
    if (cleaned.includes(",")) {
      return cleaned
        .split(",")
        .map((part) => part.trim().replace(/^["'`]|["'`]$/g, ""))
        .filter((part) => part.length > 0);
    }
    return [cleaned.replace(/^["'`]|["'`]$/g, "")];
  }

  return [];
}

function normalizeConstraintIdentifier(raw: string): string {
  const strippedOuter = raw.trim().replace(/^["'`]|["'`]$/g, "");
  const dotIdx = strippedOuter.lastIndexOf(".");
  if (dotIdx !== -1) {
    return strippedOuter
      .slice(dotIdx + 1)
      .trim()
      .replace(/^["'`]|["'`]$/g, "");
  }
  return strippedOuter;
}

/**
 * Extracts Prisma `P2002` `error.meta.target`, driver-adapter constraint metadata, and optional `error.meta.modelName`.
 * Returns `null` when the error is not a Prisma `P2002` unique-constraint violation.
 */
export function extractPrismaP2002Details(error: unknown): ExtractedP2002Details | null {
  const p2002 = findP2002Node(error);
  if (!p2002) {
    return null;
  }

  const meta =
    typeof p2002.meta === "object" && p2002.meta !== null
      ? (p2002.meta as Record<string, unknown>)
      : {};

  const modelName =
    typeof meta.modelName === "string" && meta.modelName.trim().length > 0
      ? meta.modelName.trim()
      : null;

  const explicitTargets = normalizeTargetTokens(meta.target);
  const adapterErr = meta.driverAdapterError as Record<string, unknown> | undefined;
  const cause = adapterErr?.cause as Record<string, unknown> | undefined;
  const constraint = cause?.constraint as Record<string, unknown> | undefined;
  const driverFields = normalizeTargetTokens(constraint?.fields);
  const constraintNameTokens = normalizeTargetTokens(constraint?.name);
  const constraintName = constraintNameTokens.length === 1 ? constraintNameTokens[0] : null;

  const targets =
    explicitTargets.length > 0
      ? explicitTargets
      : driverFields.length > 0
        ? driverFields
        : constraintNameTokens;

  return {
    modelName,
    targets,
    constraintName: explicitTargets.length === 0 ? constraintName : null,
  };
}

function resolveEffectiveTargets<TRecord, TExpected>(
  resolver: Pick<
    TargetAwareIdempotencyResolver<TRecord, TExpected>,
    | "prismaModelName"
    | "qualifiedConstraintTargets"
    | "modelScopedFieldTargets"
    | "expectedTargets"
  >
): {
  qualifiedConstraintTargets: string[];
  modelScopedFieldTargets: string[][];
} {
  const qualifiedSet = new Set<string>(
    (resolver.qualifiedConstraintTargets ?? [])
      .map((entry) => normalizeConstraintIdentifier(entry))
      .filter((entry) => entry.length > 0)
  );
  const scopedTuples: string[][] = (resolver.modelScopedFieldTargets ?? [])
    .map((tuple) => tuple.map((field) => field.trim()).filter((field) => field.length > 0))
    .filter((tuple) => tuple.length > 0);

  if (Array.isArray(resolver.expectedTargets)) {
    const qualifiedPrefix = `${resolver.prismaModelName}_`;
    for (const spec of resolver.expectedTargets) {
      const tokens = normalizeTargetTokens(spec);
      if (tokens.length === 0) {
        continue;
      }
      if (tokens.length === 1) {
        const normalizedId = normalizeConstraintIdentifier(tokens[0]);
        if (normalizedId.startsWith(qualifiedPrefix)) {
          qualifiedSet.add(normalizedId);
        } else {
          scopedTuples.push([tokens[0]]);
        }
      } else {
        scopedTuples.push(tokens);
      }
    }
  }

  return {
    qualifiedConstraintTargets: [...qualifiedSet],
    modelScopedFieldTargets: scopedTuples,
  };
}

function buildResolverTargets(
  prismaModelName: string,
  defaults: {
    qualifiedConstraintTargets: readonly string[];
    modelScopedFieldTargets: readonly (readonly string[])[];
  },
  options: ResolverTargetOptions
): {
  qualifiedConstraintTargets: readonly string[];
  modelScopedFieldTargets: readonly (readonly string[])[];
} {
  const hasExplicitNewTargets =
    options.qualifiedConstraintTargets !== undefined ||
    options.modelScopedFieldTargets !== undefined;
  const hasLegacyTargets = options.expectedTargets !== undefined;

  if (hasExplicitNewTargets) {
    return {
      qualifiedConstraintTargets: options.qualifiedConstraintTargets ?? [],
      modelScopedFieldTargets: options.modelScopedFieldTargets ?? [],
    };
  }

  if (hasLegacyTargets) {
    return resolveEffectiveTargets({
      prismaModelName,
      qualifiedConstraintTargets: [],
      modelScopedFieldTargets: [],
      expectedTargets: options.expectedTargets,
    });
  }

  return defaults;
}

/**
 * Checks whether `error` is specifically a Prisma `P2002` matching one of the
 * resolver's declared unique-constraint targets.
 * - Unqualified column targets (`["idempotencyKey"]`, `["workspaceId", "idempotencyKey"]`)
 *   require an exact `error.meta.modelName === resolver.prismaModelName`.
 * - Table-qualified constraint names (e.g. `AuditLog_idempotencyKey_key`) match when
 *   `error.meta.modelName` is omitted or equals `resolver.prismaModelName`.
 */
export function matchesDeclaredUniqueTarget<TRecord, TExpected>(
  error: unknown,
  resolver: Pick<
    TargetAwareIdempotencyResolver<TRecord, TExpected>,
    | "prismaModelName"
    | "qualifiedConstraintTargets"
    | "modelScopedFieldTargets"
    | "expectedTargets"
  >
): boolean {
  const details = extractPrismaP2002Details(error);
  if (!details || (details.targets.length === 0 && details.constraintName === null)) {
    return false;
  }

  if (details.modelName !== null && details.modelName !== resolver.prismaModelName) {
    return false;
  }

  const { qualifiedConstraintTargets, modelScopedFieldTargets } =
    resolveEffectiveTargets(resolver);

  if (details.targets.length === 1) {
    const singleId = normalizeConstraintIdentifier(details.targets[0]);
    if (qualifiedConstraintTargets.includes(singleId)) {
      return true;
    }
  }

  if (
    details.constraintName !== null &&
    qualifiedConstraintTargets.includes(normalizeConstraintIdentifier(details.constraintName))
  ) {
    return true;
  }

  if (details.modelName !== resolver.prismaModelName || details.targets.length === 0) {
    return false;
  }

  const actualNormalized = [...details.targets].sort();

  return modelScopedFieldTargets.some((specTokens) => {
    if (specTokens.length !== actualNormalized.length) {
      return false;
    }
    const sortedSpec = [...specTokens].sort();
    return sortedSpec.every((token, index) => token === actualNormalized[index]);
  });
}

/**
 * Deterministic structural canonical equivalence comparator supporting nested
 * plain objects (any key order), arrays, primitives, Dates, BigInts, and `Prisma.Decimal`.
 */
export function areCanonicalValuesEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) {
    return true;
  }

  if (left === null || right === null || left === undefined || right === undefined) {
    return (left ?? null) === (right ?? null);
  }

  if (left instanceof Date || right instanceof Date) {
    if (!(left instanceof Date) || !(right instanceof Date)) {
      return false;
    }
    return left.getTime() === right.getTime();
  }

  if (Prisma.Decimal.isDecimal(left) || Prisma.Decimal.isDecimal(right)) {
    if (!Prisma.Decimal.isDecimal(left) || !Prisma.Decimal.isDecimal(right)) {
      return false;
    }
    return left.equals(right);
  }

  if (typeof left === "bigint" || typeof right === "bigint") {
    return String(left) === String(right);
  }

  if (typeof left !== typeof right || typeof left !== "object") {
    return false;
  }

  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) {
      return false;
    }
    return left.every((item, idx) => areCanonicalValuesEqual(item, right[idx]));
  }

  const leftObj = left as Record<string, unknown>;
  const rightObj = right as Record<string, unknown>;

  const leftKeys = Object.keys(leftObj)
    .filter((key) => leftObj[key] !== undefined)
    .sort();
  const rightKeys = Object.keys(rightObj)
    .filter((key) => rightObj[key] !== undefined)
    .sort();

  if (leftKeys.length !== rightKeys.length) {
    return false;
  }

  return leftKeys.every(
    (key, idx) =>
      key === rightKeys[idx] && areCanonicalValuesEqual(leftObj[key], rightObj[key])
  );
}

/**
 * Shared target-aware idempotency runner.
 * Separates `$transaction` execution and rollback handling from entity-specific
 * typed resolvers (`findExisting` ALWAYS executes outside the failed transaction).
 */
export async function withIdempotency<TRecord, TExpected>(
  params: RunWithIdempotencyParams<TRecord, TExpected>
): Promise<IdempotentExecutionResult<TRecord>> {
  const { expected, resolver, executeTransaction } = params;

  if (!resolver || !VALID_IDEMPOTENCY_TARGET_KINDS.has(resolver.targetKind)) {
    throw new IdempotencyConfigurationError(
      "withIdempotency requires an explicit, valid targetKind resolver"
    );
  }
  const effectiveTargets = resolveEffectiveTargets(resolver);
  if (
    effectiveTargets.qualifiedConstraintTargets.length === 0 &&
    effectiveTargets.modelScopedFieldTargets.length === 0
  ) {
    throw new IdempotencyConfigurationError(
      `Resolver for ${resolver.targetKind} must declare qualifiedConstraintTargets or modelScopedFieldTargets`
    );
  }
  if (typeof resolver.findExisting !== "function" || typeof resolver.isEquivalent !== "function") {
    throw new IdempotencyConfigurationError(
      `Resolver for ${resolver.targetKind} must provide findExisting and isEquivalent`
    );
  }
  if (typeof executeTransaction !== "function") {
    throw new IdempotencyConfigurationError("executeTransaction must be a function");
  }

  try {
    const record = await executeTransaction();
    return {
      idempotent: false,
      targetKind: resolver.targetKind,
      record,
    };
  } catch (err) {
    if (!matchesDeclaredUniqueTarget(err, resolver)) {
      throw err;
    }

    // Recovery query strictly executes outside the failed/rolled-back transaction.
    const existing = await resolver.findExisting(expected);
    if (!existing) {
      throw err;
    }

    if (!resolver.isEquivalent(existing, expected)) {
      throw new IdempotencyConflictError(
        resolver.targetKind,
        "Existing record does not match expected workspace, record identity, or canonical payload"
      );
    }

    return {
      idempotent: true,
      targetKind: resolver.targetKind,
      record: existing,
    };
  }
}

export interface ExpectedAuditLogIdempotentRequest {
  workspaceId: string | null;
  action: string;
  resource: string;
  resourceId: string;
  idempotencyKey: string;
  metadata?: Record<string, unknown> | null;
}

export interface AuditLogIdempotentRecord {
  id: string;
  workspaceId: string | null;
  action: string;
  resource: string;
  resourceId: string | null;
  idempotencyKey?: string | null;
  metadata?: unknown;
}

function canonicalizeAuditMetadataForComparison(value: unknown): unknown {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    return value;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    return value;
  }
  return sanitizeStrictAuditMetadata(value as Record<string, unknown>) ?? null;
}

/**
 * Typed resolver strictly for `AuditLog`-keyed transitions (`DELIVERY_*`,
 * `CARRIER_*`, `RTO_*`). Live DB lookup by `idempotencyKey` awaits Batch 2
 * `AuditLog.idempotencyKey @unique` schema addition.
 */
export function createAuditLogIdempotencyResolver<
  TRecord extends AuditLogIdempotentRecord = AuditLogIdempotentRecord,
  TExpected extends ExpectedAuditLogIdempotentRequest = ExpectedAuditLogIdempotentRequest,
>(
  options: ResolverTargetOptions & {
    findExistingOutsideTx: (expected: TExpected) => Promise<TRecord | null>;
  }
): TargetAwareIdempotencyResolver<TRecord, TExpected> {
  const targets = buildResolverTargets(
    "AuditLog",
    {
      qualifiedConstraintTargets: ["AuditLog_idempotencyKey_key"],
      modelScopedFieldTargets: [["idempotencyKey"]],
    },
    options
  );
  return {
    targetKind: "AUDIT_LOG",
    prismaModelName: "AuditLog",
    ...targets,
    findExisting: options.findExistingOutsideTx,
    isEquivalent(existing, expected) {
      if (
        typeof expected.idempotencyKey !== "string" ||
        expected.idempotencyKey.trim().length === 0
      ) {
        return false;
      }
      if (
        typeof existing.idempotencyKey !== "string" ||
        existing.idempotencyKey.length === 0 ||
        existing.idempotencyKey !== expected.idempotencyKey
      ) {
        return false;
      }
      if (existing.workspaceId !== expected.workspaceId) return false;
      if (existing.action !== expected.action) return false;
      if (existing.resource !== expected.resource) return false;
      if (existing.resourceId !== expected.resourceId) return false;
      return areCanonicalValuesEqual(
        canonicalizeAuditMetadataForComparison(existing.metadata),
        canonicalizeAuditMetadataForComparison(expected.metadata)
      );
    },
  };
}

export interface ExpectedShipmentDispatchItemRequest {
  workspaceId: string;
  shipmentItemId: string;
  entryType: "DISPATCH" | "REVERSAL";
  dispatchQty: number;
  parentDispatchItemId: string | null;
  idempotencyKey: string;
  reservationAllocationsJson: unknown;
}

export function createShipmentDispatchItemIdempotencyResolver<
  TRecord extends ExpectedShipmentDispatchItemRequest = ExpectedShipmentDispatchItemRequest,
  TExpected extends ExpectedShipmentDispatchItemRequest = ExpectedShipmentDispatchItemRequest,
>(
  options: ResolverTargetOptions & {
    findExistingOutsideTx: (expected: TExpected) => Promise<TRecord | null>;
  }
): TargetAwareIdempotencyResolver<TRecord, TExpected> {
  const targets = buildResolverTargets(
    "ShipmentDispatchItem",
    {
      qualifiedConstraintTargets: [
        "ShipmentDispatchItem_idempotencyKey_key",
        "ShipmentDispatchItem_workspaceId_idempotencyKey_key",
      ],
      modelScopedFieldTargets: [
        ["idempotencyKey"],
        ["workspaceId", "idempotencyKey"],
      ],
    },
    options
  );
  return {
    targetKind: "SHIPMENT_DISPATCH_ITEM",
    prismaModelName: "ShipmentDispatchItem",
    ...targets,
    findExisting: options.findExistingOutsideTx,
    isEquivalent(existing, expected) {
      return (
        existing.workspaceId === expected.workspaceId &&
        existing.shipmentItemId === expected.shipmentItemId &&
        existing.entryType === expected.entryType &&
        existing.dispatchQty === expected.dispatchQty &&
        (existing.parentDispatchItemId ?? null) === (expected.parentDispatchItemId ?? null) &&
        existing.idempotencyKey === expected.idempotencyKey &&
        areCanonicalValuesEqual(
          existing.reservationAllocationsJson,
          expected.reservationAllocationsJson
        )
      );
    },
  };
}

export interface ExpectedInventoryMovementRequest {
  workspaceId: string;
  warehouseId: string;
  productVariantId: string;
  stockBucket: string;
  qtyDelta: number;
  sourceEventType: string;
  sourceEntityType: string;
  sourceEntityId: string;
  sourceEventId: string;
  idempotencyKey: string;
}

export function createInventoryMovementIdempotencyResolver<
  TRecord extends ExpectedInventoryMovementRequest = ExpectedInventoryMovementRequest,
  TExpected extends ExpectedInventoryMovementRequest = ExpectedInventoryMovementRequest,
>(
  options: ResolverTargetOptions & {
    findExistingOutsideTx: (expected: TExpected) => Promise<TRecord | null>;
  }
): TargetAwareIdempotencyResolver<TRecord, TExpected> {
  const targets = buildResolverTargets(
    "InventoryMovement",
    {
      qualifiedConstraintTargets: [
        "InventoryMovement_idempotencyKey_key",
        "InventoryMovement_workspaceId_idempotencyKey_key",
      ],
      modelScopedFieldTargets: [
        ["idempotencyKey"],
        ["workspaceId", "idempotencyKey"],
      ],
    },
    options
  );
  return {
    targetKind: "INVENTORY_MOVEMENT",
    prismaModelName: "InventoryMovement",
    ...targets,
    findExisting: options.findExistingOutsideTx,
    isEquivalent(existing, expected) {
      return (
        existing.workspaceId === expected.workspaceId &&
        existing.warehouseId === expected.warehouseId &&
        existing.productVariantId === expected.productVariantId &&
        existing.stockBucket === expected.stockBucket &&
        existing.qtyDelta === expected.qtyDelta &&
        existing.sourceEventType === expected.sourceEventType &&
        existing.sourceEntityType === expected.sourceEntityType &&
        existing.sourceEntityId === expected.sourceEntityId &&
        existing.sourceEventId === expected.sourceEventId &&
        existing.idempotencyKey === expected.idempotencyKey
      );
    },
  };
}

export interface ExpectedInventoryReservationRequest {
  workspaceId: string;
  orderItemId: string;
  warehouseId: string;
  productVariantId: string;
  reservedQty: number;
  idempotencyKey: string;
}

export function createInventoryReservationIdempotencyResolver<
  TRecord extends ExpectedInventoryReservationRequest = ExpectedInventoryReservationRequest,
  TExpected extends ExpectedInventoryReservationRequest = ExpectedInventoryReservationRequest,
>(
  options: ResolverTargetOptions & {
    findExistingOutsideTx: (expected: TExpected) => Promise<TRecord | null>;
  }
): TargetAwareIdempotencyResolver<TRecord, TExpected> {
  const targets = buildResolverTargets(
    "InventoryReservation",
    {
      qualifiedConstraintTargets: [
        "InventoryReservation_idempotencyKey_key",
        "InventoryReservation_workspaceId_idempotencyKey_key",
      ],
      modelScopedFieldTargets: [
        ["idempotencyKey"],
        ["workspaceId", "idempotencyKey"],
      ],
    },
    options
  );
  return {
    targetKind: "INVENTORY_RESERVATION",
    prismaModelName: "InventoryReservation",
    ...targets,
    findExisting: options.findExistingOutsideTx,
    isEquivalent(existing, expected) {
      return (
        existing.workspaceId === expected.workspaceId &&
        existing.orderItemId === expected.orderItemId &&
        existing.warehouseId === expected.warehouseId &&
        existing.productVariantId === expected.productVariantId &&
        existing.reservedQty === expected.reservedQty &&
        existing.idempotencyKey === expected.idempotencyKey
      );
    },
  };
}

export interface ExpectedMarketplaceSyncJobRequest {
  workspaceId: string;
  marketplaceAccountId: string;
  jobType: string;
  idempotencyKey?: string | null;
  payloadJson?: unknown;
}

export function createMarketplaceSyncJobIdempotencyResolver<
  TRecord extends ExpectedMarketplaceSyncJobRequest = ExpectedMarketplaceSyncJobRequest,
  TExpected extends ExpectedMarketplaceSyncJobRequest = ExpectedMarketplaceSyncJobRequest,
>(
  options: ResolverTargetOptions & {
    findExistingOutsideTx: (expected: TExpected) => Promise<TRecord | null>;
  }
): TargetAwareIdempotencyResolver<TRecord, TExpected> {
  const targets = buildResolverTargets(
    "MarketplaceSyncJob",
    {
      qualifiedConstraintTargets: [
        "MarketplaceSyncJob_idempotencyKey_key",
        "MarketplaceSyncJob_workspaceId_idempotencyKey_key",
        "MarketplaceSyncJob_active_account_job_key",
      ],
      modelScopedFieldTargets: [
        ["idempotencyKey"],
        ["workspaceId", "idempotencyKey"],
        ["marketplaceAccountId", "jobType"],
      ],
    },
    options
  );
  return {
    targetKind: "MARKETPLACE_SYNC_JOB",
    prismaModelName: "MarketplaceSyncJob",
    ...targets,
    findExisting: options.findExistingOutsideTx,
    isEquivalent(existing, expected) {
      return (
        existing.workspaceId === expected.workspaceId &&
        existing.marketplaceAccountId === expected.marketplaceAccountId &&
        existing.jobType === expected.jobType &&
        (existing.idempotencyKey ?? null) === (expected.idempotencyKey ?? null) &&
        areCanonicalValuesEqual(existing.payloadJson ?? null, expected.payloadJson ?? null)
      );
    },
  };
}

export interface ExpectedWebhookEventRequest {
  workspaceId: string | null;
  marketplaceAccountId: string | null;
  channel: string;
  eventType: string;
  externalEventId: string | null;
  dedupKey: string;
  payloadJson?: unknown;
}

export function createWebhookEventIdempotencyResolver<
  TRecord extends ExpectedWebhookEventRequest = ExpectedWebhookEventRequest,
  TExpected extends ExpectedWebhookEventRequest = ExpectedWebhookEventRequest,
>(
  options: ResolverTargetOptions & {
    findExistingOutsideTx: (expected: TExpected) => Promise<TRecord | null>;
  }
): TargetAwareIdempotencyResolver<TRecord, TExpected> {
  const targets = buildResolverTargets(
    "WebhookEvent",
    {
      qualifiedConstraintTargets: [
        "WebhookEvent_dedupKey_key",
        "WebhookEvent_resolved_account_event_key",
      ],
      modelScopedFieldTargets: [
        ["dedupKey"],
        ["marketplaceAccountId", "eventType", "externalEventId"],
      ],
    },
    options
  );
  return {
    targetKind: "WEBHOOK_EVENT",
    prismaModelName: "WebhookEvent",
    ...targets,
    findExisting: options.findExistingOutsideTx,
    isEquivalent(existing, expected) {
      return (
        (existing.workspaceId ?? null) === (expected.workspaceId ?? null) &&
        (existing.marketplaceAccountId ?? null) === (expected.marketplaceAccountId ?? null) &&
        existing.channel === expected.channel &&
        existing.eventType === expected.eventType &&
        (existing.externalEventId ?? null) === (expected.externalEventId ?? null) &&
        areCanonicalValuesEqual(existing.payloadJson ?? null, expected.payloadJson ?? null)
      );
    },
  };
}
