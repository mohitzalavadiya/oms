import { createHash } from "node:crypto";
import { prisma } from "../client";
import {
  createCredentialVault,
  createEnvCredentialCipherProvider,
} from "../security/credential-vault";
import {
  isWorkerExecutionContext,
  type TenantContext,
  type WorkerExecutionContext,
} from "../transactions/tenant-context";
import {
  DomainConflictError,
  DomainNotFoundError,
  DomainValidationError,
  recordServiceAuditEvent,
  requireServiceTenantContext,
} from "./errors";
import { fetchAmazonLwaAccessToken, parseRetryAfterMs } from "./amazon-orders.service";

export const AMAZON_INDIA_MARKETPLACE_ID = "A21TJRUUN4KGV";
export const AMAZON_EU_SP_API_ENDPOINT = "https://sellingpartnerapi-eu.amazon.com";

export type EasyShipHandoverMethod = "PICKUP" | "DROPOFF";

export interface EasyShipDimensionsCm {
  readonly length: number;
  readonly width: number;
  readonly height: number;
  readonly unit: "cm";
}

export interface EasyShipWeightGrams {
  readonly value: number;
  readonly unit: "g";
}

export interface EasyShipTimeSlot {
  readonly slotId: string;
  readonly startTime?: string;
  readonly endTime?: string;
  readonly handoverMethod?: EasyShipHandoverMethod;
}

export interface EasyShipPackageItemInput {
  readonly orderItemId: string;
  readonly orderItemSerialNumbers?: readonly string[];
}

export interface EasyShipScheduledPackageResponse {
  readonly scheduledPackageId: {
    readonly amazonOrderId: string;
    readonly packageId?: string;
  };
  readonly packageDimensions: EasyShipDimensionsCm;
  readonly packageWeight: EasyShipWeightGrams;
  readonly packageItems?: readonly EasyShipPackageItemInput[];
  readonly packageTimeSlot: EasyShipTimeSlot;
  readonly packageIdentifier?: string;
  readonly invoice?: { readonly invoiceNumber?: string; readonly invoiceDate?: string };
  readonly packageStatus?: string;
  readonly trackingDetails?: { readonly trackingId?: string };
}

export interface EasyShipApiCallOptions {
  readonly fetchImpl?: typeof fetch;
  readonly endpoint?: string;
  readonly timeoutMs?: number;
}

export class AmazonEasyShipApiError extends Error {
  readonly status: number;
  readonly retryAfterMs?: number;
  readonly requestId?: string;
  readonly retryable: boolean;

  constructor(
    message: string,
    opts: { status: number; retryAfterMs?: number; requestId?: string; retryable: boolean }
  ) {
    super(message);
    this.name = "AmazonEasyShipApiError";
    this.status = opts.status;
    this.retryAfterMs = opts.retryAfterMs;
    this.requestId = opts.requestId;
    this.retryable = opts.retryable;
  }
}

export function computeEasyShipRequestFingerprint(input: {
  workspaceId: string;
  shipmentId: string;
  orderId: string;
  marketplaceAccountId: string;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
  weightGrams: number;
  slotId: string;
}): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        workspaceId: input.workspaceId,
        shipmentId: input.shipmentId,
        orderId: input.orderId,
        marketplaceAccountId: input.marketplaceAccountId,
        lengthCm: input.lengthCm,
        widthCm: input.widthCm,
        heightCm: input.heightCm,
        weightGrams: input.weightGrams,
        slotId: input.slotId,
      })
    )
    .digest("hex");
}

export function validateEasyShipMarketplaceId(marketplaceId: string): void {
  if (marketplaceId !== AMAZON_INDIA_MARKETPLACE_ID) {
    throw new DomainValidationError(
      `Unsupported Easy Ship marketplace: ${marketplaceId}. Only India (${AMAZON_INDIA_MARKETPLACE_ID}) is supported.`
    );
  }
}

export const EASY_SHIP_MIN_WEIGHT_GRAMS = 11;
export const EASY_SHIP_MAX_WEIGHT_GRAMS = 22_000;
export const EASY_SHIP_MAX_DIMENSIONS_CM = [70, 70, 45] as const;

/**
 * Converts a weight in kilograms (decimal number or string) to exact integer grams.
 * Rejects non-positive values and fractional grams without floating-point rounding.
 */
export function kgToIntegerGrams(weightKg: number | string): number {
  const raw = typeof weightKg === "number" ? weightKg.toString() : String(weightKg).trim();
  if (!/^\d+(\.\d+)?$/.test(raw)) {
    throw new DomainValidationError("Package weight (kg) must be a valid positive decimal number.");
  }
  const [wholePart, fracPart = ""] = raw.split(".");
  if (fracPart.length > 3) {
    throw new DomainValidationError(
      "Package weight (kg) must not contain fractional grams (at most 3 decimal places)."
    );
  }
  const grams = Number(wholePart) * 1000 + Number(fracPart.padEnd(3, "0"));
  if (!Number.isSafeInteger(grams) || grams < EASY_SHIP_MIN_WEIGHT_GRAMS || grams > EASY_SHIP_MAX_WEIGHT_GRAMS) {
    throw new DomainValidationError(
      `Package weight must be between ${EASY_SHIP_MIN_WEIGHT_GRAMS} g and ${EASY_SHIP_MAX_WEIGHT_GRAMS} g (22 kg).`
    );
  }
  return grams;
}

export function validateEasyShipPackageInput(
  dimensions: { lengthCm: number; widthCm: number; heightCm: number },
  weightGrams: number
): { dimensions: EasyShipDimensionsCm; weight: EasyShipWeightGrams } {
  const { lengthCm, widthCm, heightCm } = dimensions;
  if (
    !Number.isFinite(lengthCm) ||
    !Number.isFinite(widthCm) ||
    !Number.isFinite(heightCm) ||
    lengthCm <= 0 ||
    widthCm <= 0 ||
    heightCm <= 0
  ) {
    throw new DomainValidationError("Package dimensions (lengthCm, widthCm, heightCm) must be positive numbers.");
  }
  const sorted = [lengthCm, widthCm, heightCm].sort((a, b) => b - a);
  if (
    sorted[0] >= EASY_SHIP_MAX_DIMENSIONS_CM[0] ||
    sorted[1] >= EASY_SHIP_MAX_DIMENSIONS_CM[1] ||
    sorted[2] >= EASY_SHIP_MAX_DIMENSIONS_CM[2]
  ) {
    throw new DomainValidationError(
      "Package dimensions must be strictly less than 70 x 70 x 45 cm (when sorted descending)."
    );
  }
  if (!Number.isFinite(weightGrams) || !Number.isInteger(weightGrams)) {
    throw new DomainValidationError("Package weightGrams must be a whole integer number of grams.");
  }
  if (weightGrams < EASY_SHIP_MIN_WEIGHT_GRAMS || weightGrams > EASY_SHIP_MAX_WEIGHT_GRAMS) {
    throw new DomainValidationError(
      `Package weight must be between ${EASY_SHIP_MIN_WEIGHT_GRAMS} g and ${EASY_SHIP_MAX_WEIGHT_GRAMS} g (22 kg).`
    );
  }

  return {
    dimensions: { length: sorted[0], width: sorted[1], height: sorted[2], unit: "cm" },
    weight: { value: weightGrams, unit: "g" },
  };
}

async function callEasyShipSpApi<T>(
  method: "GET" | "POST" | "PATCH",
  path: string,
  accessToken: string,
  body?: unknown,
  options: EasyShipApiCallOptions = {}
): Promise<T> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const endpoint = (options.endpoint ?? AMAZON_EU_SP_API_ENDPOINT).replace(/\/+$/, "");
  const timeoutMs = options.timeoutMs ?? 15_000;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(`${endpoint}${path}`, {
      method,
      headers: {
        "x-amz-access-token": accessToken,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });

    const requestId = response.headers.get("x-amzn-requestid") ?? undefined;
    const retryAfterMs = parseRetryAfterMs(response.headers.get("retry-after"));

    if (!response.ok) {
      const retryable = response.status === 429 || response.status >= 500;
      throw new AmazonEasyShipApiError(
        `Amazon Easy Ship API error (${response.status}) on ${method} ${path}`,
        { status: response.status, retryAfterMs, requestId, retryable }
      );
    }

    return (await response.json()) as T;
  } catch (err) {
    if (err instanceof AmazonEasyShipApiError) {
      throw err;
    }
    if (err instanceof Error && err.name === "AbortError") {
      throw new AmazonEasyShipApiError(`Amazon Easy Ship API timeout after ${timeoutMs}ms on ${method} ${path}`, {
        status: 504,
        retryable: true,
      });
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function assertEasyShipContext(ctx: TenantContext | WorkerExecutionContext): void {
  if (isWorkerExecutionContext(ctx)) {
    return;
  }
  requireServiceTenantContext(ctx);
}

export async function listHandoverSlots(
  ctx: TenantContext | WorkerExecutionContext,
  input: {
    marketplaceId: string;
    amazonOrderId: string;
    accessToken: string;
    lengthCm: number;
    widthCm: number;
    heightCm: number;
    weightGrams: number;
  },
  options: EasyShipApiCallOptions = {}
): Promise<{ amazonOrderId: string; timeSlots: EasyShipTimeSlot[] }> {
  assertEasyShipContext(ctx);
  validateEasyShipMarketplaceId(input.marketplaceId);
  if (!input.amazonOrderId.trim()) {
    throw new DomainValidationError("amazonOrderId is required.");
  }
  const pkg = validateEasyShipPackageInput(
    { lengthCm: input.lengthCm, widthCm: input.widthCm, heightCm: input.heightCm },
    input.weightGrams
  );

  const res = await callEasyShipSpApi<{ amazonOrderId?: string; timeSlots?: EasyShipTimeSlot[] }>(
    "POST",
    "/easyShip/2022-03-23/timeSlot",
    input.accessToken,
    {
      marketplaceId: input.marketplaceId,
      amazonOrderId: input.amazonOrderId,
      packageDimensions: pkg.dimensions,
      packageWeight: pkg.weight,
    },
    options
  );

  if (!res || !Array.isArray(res.timeSlots)) {
    throw new DomainValidationError("Malformed Amazon Easy Ship listHandoverSlots response.");
  }

  return {
    amazonOrderId: res.amazonOrderId ?? input.amazonOrderId,
    timeSlots: res.timeSlots,
  };
}

export async function createScheduledPackage(
  ctx: TenantContext | WorkerExecutionContext,
  input: {
    marketplaceId: string;
    amazonOrderId: string;
    accessToken: string;
    lengthCm: number;
    widthCm: number;
    heightCm: number;
    weightGrams: number;
    packageTimeSlot: EasyShipTimeSlot;
    packageItems?: readonly EasyShipPackageItemInput[];
    packageIdentifier?: string;
  },
  options: EasyShipApiCallOptions = {}
): Promise<EasyShipScheduledPackageResponse> {
  assertEasyShipContext(ctx);
  validateEasyShipMarketplaceId(input.marketplaceId);
  if (!input.amazonOrderId.trim()) {
    throw new DomainValidationError("amazonOrderId is required.");
  }
  if (!input.packageTimeSlot?.slotId?.trim()) {
    throw new DomainValidationError("packageTimeSlot.slotId is required.");
  }
  const pkg = validateEasyShipPackageInput(
    { lengthCm: input.lengthCm, widthCm: input.widthCm, heightCm: input.heightCm },
    input.weightGrams
  );

  return callEasyShipSpApi<EasyShipScheduledPackageResponse>(
    "POST",
    "/easyShip/2022-03-23/package",
    input.accessToken,
    {
      amazonOrderId: input.amazonOrderId,
      marketplaceId: input.marketplaceId,
      packageDetails: {
        packageItems: input.packageItems,
        packageTimeSlot: input.packageTimeSlot,
        packageIdentifier: input.packageIdentifier,
        packageDimensions: pkg.dimensions,
        packageWeight: pkg.weight,
      },
    },
    options
  );
}

export async function getScheduledPackage(
  ctx: TenantContext | WorkerExecutionContext,
  input: {
    marketplaceId: string;
    amazonOrderId: string;
    accessToken: string;
  },
  options: EasyShipApiCallOptions = {}
): Promise<EasyShipScheduledPackageResponse> {
  assertEasyShipContext(ctx);
  validateEasyShipMarketplaceId(input.marketplaceId);
  if (!input.amazonOrderId.trim()) {
    throw new DomainValidationError("amazonOrderId is required.");
  }

  const query = new URLSearchParams({
    amazonOrderId: input.amazonOrderId,
    marketplaceId: input.marketplaceId,
  });

  return callEasyShipSpApi<EasyShipScheduledPackageResponse>(
    "GET",
    `/easyShip/2022-03-23/package?${query.toString()}`,
    input.accessToken,
    undefined,
    options
  );
}

export async function updateScheduledPackages(
  ctx: TenantContext | WorkerExecutionContext,
  input: {
    marketplaceId: string;
    accessToken: string;
    scheduledPackageId: { readonly amazonOrderId: string; readonly packageId?: string };
    packageTimeSlot: EasyShipTimeSlot;
  },
  options: EasyShipApiCallOptions = {}
): Promise<{ scheduledPackages: EasyShipScheduledPackageResponse[] }> {
  assertEasyShipContext(ctx);
  validateEasyShipMarketplaceId(input.marketplaceId);
  if (!input.scheduledPackageId?.amazonOrderId?.trim()) {
    throw new DomainValidationError("scheduledPackageId.amazonOrderId is required.");
  }
  if (!input.packageTimeSlot?.slotId?.trim()) {
    throw new DomainValidationError("packageTimeSlot.slotId is required.");
  }

  return callEasyShipSpApi<{ scheduledPackages: EasyShipScheduledPackageResponse[] }>(
    "PATCH",
    "/easyShip/2022-03-23/package",
    input.accessToken,
    {
      marketplaceId: input.marketplaceId,
      updatePackageDetailsList: [
        {
          scheduledPackageId: input.scheduledPackageId,
          packageTimeSlot: input.packageTimeSlot,
        },
      ],
    },
    options
  );
}

export async function scheduleAmazonEasyShipShipment(
  ctx: TenantContext,
  input: {
    orderId: string;
    shipmentId: string;
    marketplaceAccountId: string;
    lengthCm: number;
    widthCm: number;
    heightCm: number;
    weightGrams: number;
    selectedSlot: EasyShipTimeSlot;
    idempotencyKey: string;
    leaseOwner?: string;
  },
  options: EasyShipApiCallOptions & {
    readonly refreshToken?: string;
    readonly clientId?: string;
    readonly clientSecret?: string;
  }
): Promise<{
  shipmentId: string;
  externalShipmentId: string;
  idempotentReplay: boolean;
}> {
  assertEasyShipContext(ctx);
  validateEasyShipPackageInput(
    { lengthCm: input.lengthCm, widthCm: input.widthCm, heightCm: input.heightCm },
    input.weightGrams
  );

  // 1. Verify workspace-scoped Shipment, Order, and MarketplaceAccount relationships
  const shipment = await prisma.shipment.findFirst({
    where: { id: input.shipmentId, workspaceId: ctx.workspaceId, orderId: input.orderId },
    include: { order: { include: { marketplaceAccount: true } } },
  });
  if (!shipment || !shipment.order) {
    throw new DomainNotFoundError("Shipment or Order not found in workspace.");
  }
  if (shipment.order.channel !== "AMAZON") {
    throw new DomainValidationError("Only Amazon orders are eligible for Amazon Easy Ship.");
  }
  if (shipment.order.marketplaceAccountId !== input.marketplaceAccountId) {
    throw new DomainConflictError("Order does not belong to the specified MarketplaceAccount.");
  }
  if (
    !shipment.order.marketplaceAccount ||
    shipment.order.marketplaceAccount.workspaceId !== ctx.workspaceId ||
    shipment.order.marketplaceAccount.channel !== "AMAZON"
  ) {
    throw new DomainConflictError("MarketplaceAccount is not a valid Amazon account in this workspace.");
  }
  if (shipment.externalShipmentId) {
    throw new DomainConflictError("Shipment is already scheduled with an external shipment ID.");
  }
  if (shipment.internalStatus !== "READY_TO_DISPATCH") {
    throw new DomainConflictError(
      `Shipment status ${shipment.internalStatus} is not ready for Easy Ship scheduling.`
    );
  }

  const requestFingerprint = computeEasyShipRequestFingerprint({
    workspaceId: ctx.workspaceId,
    shipmentId: input.shipmentId,
    orderId: input.orderId,
    marketplaceAccountId: input.marketplaceAccountId,
    lengthCm: input.lengthCm,
    widthCm: input.widthCm,
    heightCm: input.heightCm,
    weightGrams: input.weightGrams,
    slotId: input.selectedSlot.slotId,
  });

  const leaseOwner = input.leaseOwner ?? ctx.actorId;
  const leaseExpiresAt = new Date(Date.now() + 5 * 60_000);

  // 2. Atomic durable claim in AmazonEasyShipSchedule
  const claimResult = await prisma.$transaction(async (tx) => {
    const byKey = await tx.amazonEasyShipSchedule.findUnique({
      where: { workspaceId_idempotencyKey: { workspaceId: ctx.workspaceId, idempotencyKey: input.idempotencyKey } },
    });
    if (byKey) {
      if (byKey.requestFingerprint !== requestFingerprint) {
        throw new DomainConflictError("Idempotency key reused with different scheduling parameters.");
      }
      if (byKey.state === "SUCCEEDED" && byKey.scheduledPackageId) {
        return { kind: "REPLAY" as const, scheduledPackageId: byKey.scheduledPackageId };
      }
      if (byKey.mayHaveReachedAmazon || byKey.state === "RECONCILIATION_REQUIRED") {
        return { kind: "RECONCILE" as const, schedule: byKey };
      }
    }

    const byShipment = await tx.amazonEasyShipSchedule.findUnique({
      where: { workspaceId_shipmentId: { workspaceId: ctx.workspaceId, shipmentId: input.shipmentId } },
    });
    if (byShipment) {
      if (byShipment.state === "SUCCEEDED" && byShipment.scheduledPackageId) {
        return { kind: "REPLAY" as const, scheduledPackageId: byShipment.scheduledPackageId };
      }
      if (byShipment.mayHaveReachedAmazon || byShipment.state === "RECONCILIATION_REQUIRED") {
        return { kind: "RECONCILE" as const, schedule: byShipment };
      }
      if (
        byShipment.state === "CLAIMED" &&
        byShipment.leaseExpiresAt &&
        byShipment.leaseExpiresAt > new Date()
      ) {
        throw new DomainConflictError("Easy Ship scheduling is already in progress for this shipment.");
      }
      const nextVersion = byShipment.attemptVersion + 1;
      const updated = await tx.amazonEasyShipSchedule.updateMany({
        where: { id: byShipment.id, attemptVersion: byShipment.attemptVersion },
        data: {
          idempotencyKey: input.idempotencyKey,
          requestFingerprint,
          state: "CLAIMED",
          attemptVersion: nextVersion,
          leaseOwner,
          leaseExpiresAt,
        },
      });
      if (updated.count === 0) {
        throw new DomainConflictError("Concurrent Easy Ship claim detected.");
      }
      return { kind: "CLAIMED" as const, scheduleId: byShipment.id, attemptVersion: nextVersion };
    }

    const created = await tx.amazonEasyShipSchedule.create({
      data: {
        workspaceId: ctx.workspaceId,
        shipmentId: input.shipmentId,
        orderId: input.orderId,
        marketplaceAccountId: input.marketplaceAccountId,
        idempotencyKey: input.idempotencyKey,
        requestFingerprint,
        state: "CLAIMED",
        attemptVersion: 1,
        leaseOwner,
        leaseExpiresAt,
        mayHaveReachedAmazon: false,
        amazonOrderId: shipment.order.externalOrderId,
        slotId: input.selectedSlot.slotId,
      },
    });
    return { kind: "CLAIMED" as const, scheduleId: created.id, attemptVersion: created.attemptVersion };
  });

  if (claimResult.kind === "REPLAY") {
    return {
      shipmentId: input.shipmentId,
      externalShipmentId: claimResult.scheduledPackageId,
      idempotentReplay: true,
    };
  }

  // 3. Resolve & decrypt LWA refresh token from CredentialVault (never from untrusted job payload)
  let resolvedRefreshToken = options.refreshToken;
  if (!resolvedRefreshToken) {
    const cred = await prisma.marketplaceCredential.findFirst({
      where: {
        workspaceId: ctx.workspaceId,
        marketplaceAccountId: input.marketplaceAccountId,
        isActive: true,
        revokedAt: null,
      },
      orderBy: { version: "desc" },
    });
    if (!cred) {
      throw new DomainNotFoundError("Active Amazon MarketplaceCredential not found in workspace.");
    }
    const vault = createCredentialVault(createEnvCredentialCipherProvider());
    const unsealed = vault.decryptCredentialRow({
      workspaceId: ctx.workspaceId,
      marketplaceAccountId: input.marketplaceAccountId,
      version: cred.version,
      keyVersion: cred.keyVersion,
      encryptedPayload: cred.encryptedPayload,
    }) as { refreshToken?: string };
    if (!unsealed.refreshToken) {
      throw new DomainNotFoundError("Decrypted Amazon MarketplaceCredential is missing refreshToken.");
    }
    resolvedRefreshToken = unsealed.refreshToken;
  }

  const accessToken = await fetchAmazonLwaAccessToken(
    resolvedRefreshToken,
    options.fetchImpl
  );

  if (claimResult.kind === "RECONCILE") {
    if (claimResult.schedule.state === "MANUAL_REVIEW_REQUIRED") {
      throw new DomainConflictError("Easy Ship schedule requires manual review.");
    }
    let recovered: EasyShipScheduledPackageResponse;
    try {
      recovered = await getScheduledPackage(
        ctx,
        {
          marketplaceId: AMAZON_INDIA_MARKETPLACE_ID,
          amazonOrderId: shipment.order.externalOrderId,
          accessToken,
        },
        options
      );
    } catch (err) {
      const nextCount = claimResult.schedule.reconcileAttemptCount + 1;
      const exhausted = nextCount >= 3;
      const delayMs =
        err instanceof AmazonEasyShipApiError && err.retryAfterMs
          ? err.retryAfterMs
          : 60_000;
      await prisma.amazonEasyShipSchedule.updateMany({
        where: { id: claimResult.schedule.id, attemptVersion: claimResult.schedule.attemptVersion },
        data: {
          state: exhausted ? "MANUAL_REVIEW_REQUIRED" : "RECONCILIATION_REQUIRED",
          reconcileAttemptCount: nextCount,
          lastReconcileAt: new Date(),
          nextReconcileAt: exhausted ? null : new Date(Date.now() + delayMs),
          lastErrorCode: err instanceof AmazonEasyShipApiError ? `HTTP_${err.status}` : "RECONCILE_ERROR",
          lastErrorMessage: (err instanceof Error ? err.message : "Unknown error").slice(0, 500),
        },
      });
      throw err;
    }
    const recoveredId = recovered.scheduledPackageId.packageId;
    if (!recoveredId) {
      throw new DomainValidationError("Amazon Easy Ship reconciliation response missing packageId.");
    }
    await prisma.$transaction(async (tx) => {
      await tx.amazonEasyShipSchedule.updateMany({
        where: { id: claimResult.schedule.id, attemptVersion: claimResult.schedule.attemptVersion },
        data: { state: "SUCCEEDED", scheduledPackageId: recoveredId },
      });
      await tx.shipment.update({
        where: { workspaceId_id: { workspaceId: ctx.workspaceId, id: shipment.id } },
        data: {
          externalShipmentId: recoveredId,
          carrierName: "AMAZON_EASY_SHIP",
          awbNumber: recovered.trackingDetails?.trackingId ?? shipment.awbNumber,
        },
      });
    });
    return { shipmentId: shipment.id, externalShipmentId: recoveredId, idempotentReplay: true };
  }

  // 4. Persist REQUEST_IN_PROGRESS + mayHaveReachedAmazon = true BEFORE external HTTP call
  const inProgressUpdate = await prisma.amazonEasyShipSchedule.updateMany({
    where: {
      id: claimResult.scheduleId,
      attemptVersion: claimResult.attemptVersion,
      leaseOwner,
      state: "CLAIMED",
    },
    data: { state: "REQUEST_IN_PROGRESS", mayHaveReachedAmazon: true },
  });
  if (inProgressUpdate.count === 0) {
    throw new DomainConflictError("Stale worker attempt fencing prevented Easy Ship execution.");
  }

  let scheduled: EasyShipScheduledPackageResponse;
  try {
    scheduled = await createScheduledPackage(
      ctx,
      {
        marketplaceId: AMAZON_INDIA_MARKETPLACE_ID,
        amazonOrderId: shipment.order.externalOrderId,
        accessToken,
        lengthCm: input.lengthCm,
        widthCm: input.widthCm,
        heightCm: input.heightCm,
        weightGrams: input.weightGrams,
        packageTimeSlot: input.selectedSlot,
      },
      options
    );
  } catch (err) {
    if (err instanceof AmazonEasyShipApiError && (err.status === 400 || err.status === 401 || err.status === 403)) {
      await prisma.$transaction(async (tx) => {
        await tx.amazonEasyShipSchedule.updateMany({
          where: {
            id: claimResult.scheduleId,
            attemptVersion: claimResult.attemptVersion,
            leaseOwner,
          },
          data: {
            state: "FAILED_PERMANENT",
            lastErrorCode: err.status === 401 ? "REAUTH_REQUIRED" : `HTTP_${err.status}`,
            lastErrorMessage: err.message.slice(0, 500),
          },
        });
        if (err.status === 401) {
          await tx.marketplaceAccount.updateMany({
            where: { id: input.marketplaceAccountId, workspaceId: ctx.workspaceId },
            data: { status: "ERROR" },
          });
        }
      });
      throw err;
    }

    await prisma.amazonEasyShipSchedule.updateMany({
      where: {
        id: claimResult.scheduleId,
        attemptVersion: claimResult.attemptVersion,
        leaseOwner,
      },
      data: {
        state: "RECONCILIATION_REQUIRED",
        mayHaveReachedAmazon: true,
        lastErrorCode: err instanceof AmazonEasyShipApiError ? `HTTP_${err.status}` : "NETWORK_OR_UNKNOWN",
        lastErrorMessage: (err instanceof Error ? err.message : "Unknown error").slice(0, 500),
      },
    });

    // Reconcile uncertain 504 timeout by checking whether Amazon accepted the package
    if (err instanceof AmazonEasyShipApiError && err.status === 504) {
      scheduled = await getScheduledPackage(
        ctx,
        {
          marketplaceId: AMAZON_INDIA_MARKETPLACE_ID,
          amazonOrderId: shipment.order.externalOrderId,
          accessToken,
        },
        options
      );
    } else {
      throw err;
    }
  }

  const externalShipmentId = scheduled.scheduledPackageId.packageId;
  if (!externalShipmentId) {
    throw new DomainValidationError(
      "Amazon Easy Ship response did not include scheduledPackageId.packageId."
    );
  }

  // 5. Persist SUCCEEDED schedule state, Shipment metadata, and AuditLog atomically
  await prisma.$transaction(async (tx) => {
    const finalized = await tx.amazonEasyShipSchedule.updateMany({
      where: {
        id: claimResult.scheduleId,
        attemptVersion: claimResult.attemptVersion,
        leaseOwner,
      },
      data: {
        state: "SUCCEEDED",
        scheduledPackageId: externalShipmentId,
      },
    });
    if (finalized.count === 0) {
      throw new DomainConflictError("Stale worker attempt fencing prevented finalizing Easy Ship schedule.");
    }

    await tx.shipment.update({
      where: { workspaceId_id: { workspaceId: ctx.workspaceId, id: shipment.id } },
      data: {
        externalShipmentId,
        carrierName: "AMAZON_EASY_SHIP",
        awbNumber: scheduled.trackingDetails?.trackingId ?? shipment.awbNumber,
        lengthCm: input.lengthCm,
        widthCm: input.widthCm,
        heightCm: input.heightCm,
        weightKg: Number((input.weightGrams / 1000).toFixed(3)),
      },
    });

    await recordServiceAuditEvent(tx, {
      context: ctx,
      action: "AMAZON_EASY_SHIP_SCHEDULED",
      resource: "Shipment",
      resourceId: shipment.id,
      idempotencyKey: input.idempotencyKey,
      metadata: {
        shipmentId: shipment.id,
        externalShipmentId,
        amazonOrderId: shipment.order.externalOrderId,
        slotId: input.selectedSlot.slotId,
      },
    });
  });

  return {
    shipmentId: shipment.id,
    externalShipmentId,
    idempotentReplay: false,
  };
}
