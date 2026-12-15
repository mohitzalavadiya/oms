import { prisma } from "../client";
import {
  createCredentialVault,
  createEnvCredentialCipherProvider,
} from "../security/credential-vault";
import type { TenantContext } from "../transactions/tenant-context";
import {
  AMAZON_EU_SP_API_ENDPOINT,
  AMAZON_INDIA_MARKETPLACE_ID,
  AMAZON_LWA_TOKEN_URL,
  classifyAmazonLwaErrorResponse,
  type FetchLike,
} from "./amazon-oauth.service";
import {
  DomainConflictError,
  DomainNotFoundError,
  DomainValidationError,
  ProviderUnavailableError,
  requireServiceTenantContext,
} from "./errors";
import { cancelOrder, ingestMarketplaceOrder } from "./order.service";

export const AMAZON_ORDERS_API_VERSION = "2026-01-01";
export const AMAZON_DEFAULT_LOOKBACK_DAYS = 30;
export const AMAZON_INCREMENTAL_OVERLAP_MS = 5 * 60 * 1000;
export const AMAZON_NON_PII_INCLUDED_DATA = ["PROCEEDS", "FULFILLMENT", "PAYMENT"] as const;

export class PermanentAmazonSyncError extends Error {
  readonly code: string;
  constructor(message: string, code = "AMAZON_SYNC_PERMANENT_ERROR") {
    super(message);
    this.name = "PermanentAmazonSyncError";
    this.code = code;
  }
}

export class RetryableAmazonSyncError extends ProviderUnavailableError {
  readonly retryAfterMs?: number;
  constructor(message: string, reason = "AMAZON_SP_API_RETRYABLE", retryAfterMs?: number) {
    super(message, reason);
    this.name = "RetryableAmazonSyncError";
    this.retryAfterMs = retryAfterMs;
  }
}

export interface AmazonMoneyV2026 {
  amount?: string;
  currencyCode?: string;
}

export interface AmazonProceedsBreakdownV2026 {
  type?: string;
  subtotal?: AmazonMoneyV2026;
  amount?: AmazonMoneyV2026;
}

export interface AmazonOrderItemV2026 {
  orderItemId: string;
  quantityOrdered: number;
  product?: {
    sellerSku?: string;
    asin?: string;
    title?: string;
  };
  proceeds?: {
    breakdowns?: AmazonProceedsBreakdownV2026[];
  };
}

export interface AmazonPaymentExecutionV2026 {
  paymentMethod?: string;
}

export interface AmazonOrderV2026 {
  orderId?: string;
  amazonOrderId?: string;
  createdTime?: string;
  lastUpdatedTime?: string;
  programs?: string[];
  fulfillment?: {
    fulfillmentStatus?: string;
    fulfillmentChannel?: string;
  };
  proceeds?: {
    grandTotal?: AmazonMoneyV2026;
  };
  payment?: {
    paymentExecutions?: AmazonPaymentExecutionV2026[];
  };
  orderItems?: AmazonOrderItemV2026[];
}

export interface AmazonSearchOrdersResponseV2026 {
  orders?: AmazonOrderV2026[];
  pagination?: {
    nextToken?: string;
  };
}

function getAmazonLwaClientCredentials(): { clientId: string; clientSecret: string } {
  const clientId = (process.env.AMAZON_LWA_CLIENT_ID ?? "").trim();
  const clientSecret = (process.env.AMAZON_LWA_CLIENT_SECRET ?? "").trim();
  if (!clientId || !clientSecret) {
    throw new PermanentAmazonSyncError(
      "Amazon LWA client credentials are not configured",
      "AMAZON_SP_API_NOT_CONFIGURED"
    );
  }
  return { clientId, clientSecret };
}

export function parseRetryAfterMs(headerValue: string | null): number | undefined {
  if (!headerValue) return undefined;
  const seconds = Number(headerValue.trim());
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.round(seconds * 1000);
  }
  const dateMs = Date.parse(headerValue);
  if (Number.isFinite(dateMs)) {
    return Math.max(0, dateMs - Date.now());
  }
  return undefined;
}

export async function fetchAmazonLwaAccessToken(
  refreshToken: string,
  fetchFn: FetchLike = globalThis.fetch,
  signal?: AbortSignal
): Promise<string> {
  const { clientId, clientSecret } = getAmazonLwaClientCredentials();
  let res: Awaited<ReturnType<FetchLike>>;
  try {
    res = await fetchFn(AMAZON_LWA_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        client_id: clientId,
        client_secret: clientSecret,
      }).toString(),
      signal,
    });
  } catch (err) {
    if (signal?.aborted) {
      throw new DomainConflictError(
        "Amazon LWA token exchange aborted due to lease loss or shutdown",
        "SYNC_JOB_LEASE_LOST"
      );
    }
    throw new RetryableAmazonSyncError(
      `Amazon LWA network failure: ${err instanceof Error ? err.message : "Request failed"}`,
      "AMAZON_LWA_NETWORK_ERROR"
    );
  }

  if (!res.ok) {
    const classified = await classifyAmazonLwaErrorResponse(res);
    if (classified.kind === "REAUTH_REQUIRED") {
      throw new DomainConflictError(classified.message, "REAUTH_REQUIRED");
    }
    if (classified.kind === "RETRYABLE") {
      throw new RetryableAmazonSyncError(
        classified.message,
        classified.reason,
        classified.retryAfterMs
      );
    }
    throw new PermanentAmazonSyncError(classified.message, classified.code);
  }

  let json: { access_token?: unknown };
  try {
    json = (await res.json()) as { access_token?: unknown };
  } catch {
    throw new RetryableAmazonSyncError(
      "Amazon LWA token response contained invalid JSON",
      "AMAZON_LWA_INVALID_RESPONSE"
    );
  }
  if (!json?.access_token || typeof json.access_token !== "string") {
    throw new RetryableAmazonSyncError(
      "Amazon LWA token response did not include access_token",
      "AMAZON_LWA_MISSING_ACCESS_TOKEN"
    );
  }
  return json.access_token;
}

export async function searchAmazonOrdersV2026(
  input: {
    accessToken: string;
    lastUpdatedAfter: string;
    lastUpdatedBefore?: string;
    paginationToken?: string;
    marketplaceId?: string;
    signal?: AbortSignal;
  },
  fetchFn: FetchLike = globalThis.fetch
): Promise<AmazonSearchOrdersResponseV2026> {
  const url = new URL(`${AMAZON_EU_SP_API_ENDPOINT}/orders/${AMAZON_ORDERS_API_VERSION}/orders`);
  url.searchParams.set("marketplaceIds", input.marketplaceId ?? AMAZON_INDIA_MARKETPLACE_ID);
  url.searchParams.set("lastUpdatedAfter", input.lastUpdatedAfter);
  if (input.lastUpdatedBefore) {
    url.searchParams.set("lastUpdatedBefore", input.lastUpdatedBefore);
  }
  url.searchParams.set("includedData", AMAZON_NON_PII_INCLUDED_DATA.join(","));
  if (input.paginationToken) {
    url.searchParams.set("paginationToken", input.paginationToken);
  }

  const res = await fetchFn(url.toString(), {
    method: "GET",
    headers: {
      "x-amz-access-token": input.accessToken,
      Accept: "application/json",
    },
    signal: input.signal,
  });

  if (res.status === 429) {
    const retryAfterMs = parseRetryAfterMs(res.headers.get("Retry-After"));
    throw new RetryableAmazonSyncError(
      "Amazon SP-API Orders rate limit exceeded (429)",
      "AMAZON_SP_API_THROTTLED",
      retryAfterMs
    );
  }
  if (res.status >= 500) {
    throw new RetryableAmazonSyncError(
      `Amazon SP-API Orders upstream error (${res.status})`,
      "AMAZON_SP_API_SERVER_ERROR"
    );
  }
  if (res.status === 401 || res.status === 403) {
    throw new PermanentAmazonSyncError(
      `Amazon SP-API Orders access denied (${res.status})`,
      "AMAZON_SP_API_ACCESS_DENIED"
    );
  }
  if (!res.ok) {
    throw new PermanentAmazonSyncError(
      `Amazon SP-API Orders request failed with status ${res.status}`,
      "AMAZON_SP_API_BAD_REQUEST"
    );
  }

  const body = (await res.json()) as AmazonSearchOrdersResponseV2026;
  if (!body || typeof body !== "object" || (body.orders !== undefined && !Array.isArray(body.orders))) {
    throw new PermanentAmazonSyncError(
      "Malformed Amazon SP-API Orders v2026-01-01 response",
      "AMAZON_SP_API_MALFORMED_RESPONSE"
    );
  }
  return body;
}

export function computeAmazonSyncWindowStart(
  lastSyncedAt: Date | null | undefined,
  now = new Date()
): Date {
  if (lastSyncedAt) {
    return new Date(lastSyncedAt.getTime() - AMAZON_INCREMENTAL_OVERLAP_MS);
  }
  return new Date(now.getTime() - AMAZON_DEFAULT_LOOKBACK_DAYS * 24 * 60 * 60 * 1000);
}

export function isAmazonCancelledStatus(status: string): boolean {
  const normalized = status.trim().toUpperCase();
  return normalized === "CANCELLED" || normalized === "CANCELED";
}

const COD_PAYMENT_METHODS = new Set(["COD", "CASH_ON_DELIVERY"]);
const PREPAID_PAYMENT_METHODS = new Set([
  "PREPAID",
  "CREDIT_CARD",
  "DEBIT_CARD",
  "UPI",
  "NET_BANKING",
  "GIFT_CARD",
  "GIFT_CERTIFICATE",
  "WALLET",
  "INVOICE",
  "OTHER",
]);

export function resolveAmazonPaymentMethod(
  order: AmazonOrderV2026
): "COD" | "PREPAID" {
  const orderId = order.orderId ?? order.amazonOrderId ?? "unknown";
  const executions = order.payment?.paymentExecutions ?? [];
  if (executions.length === 0) {
    throw new DomainValidationError(
      `Amazon order ${orderId} has no paymentExecutions`,
      "AMAZON_PAYMENT_METHOD_UNKNOWN"
    );
  }

  let resolved: "COD" | "PREPAID" | null = null;
  for (const exec of executions) {
    const raw = (exec.paymentMethod ?? "").trim().toUpperCase();
    if (!raw) {
      throw new DomainValidationError(
        `Amazon order ${orderId} has empty paymentMethod in paymentExecutions`,
        "AMAZON_PAYMENT_METHOD_UNKNOWN"
      );
    }
    let mapped: "COD" | "PREPAID";
    if (COD_PAYMENT_METHODS.has(raw)) {
      mapped = "COD";
    } else if (PREPAID_PAYMENT_METHODS.has(raw)) {
      mapped = "PREPAID";
    } else {
      throw new DomainValidationError(
        `Unsupported Amazon paymentMethod "${raw}" on order ${orderId}`,
        "AMAZON_PAYMENT_METHOD_UNKNOWN"
      );
    }
    if (resolved && resolved !== mapped) {
      throw new DomainValidationError(
        `Ambiguous mixed paymentMethods on order ${orderId}`,
        "AMAZON_PAYMENT_METHOD_UNKNOWN"
      );
    }
    resolved = mapped;
  }

  return resolved!;
}

function extractBreakdownAmount(
  breakdowns: AmazonProceedsBreakdownV2026[] | undefined,
  type: string
): AmazonMoneyV2026 | undefined {
  const entry = (breakdowns ?? []).find(
    (b) => (b.type ?? "").trim().toUpperCase() === type
  );
  return entry?.subtotal ?? entry?.amount;
}

export const AMAZON_EASY_SHIP_PROGRAM = "AMAZON_EASY_SHIP";

export interface ResolvedAmazonEasyShipEligibility {
  hasPrograms: boolean;
  amazonPrograms: string[];
  isEasyShipEligible: boolean;
  externalUpdatedAt: Date | null;
}

/**
 * Resolves Easy Ship eligibility strictly from Amazon order-level `programs[]`.
 * Never infers eligibility from fulfillmentChannel, orderStatus, or shipping service.
 */
export function resolveAmazonEasyShipEligibility(
  order: Pick<AmazonOrderV2026, "programs" | "lastUpdatedTime">
): ResolvedAmazonEasyShipEligibility {
  const rawUpdated = typeof order.lastUpdatedTime === "string" ? order.lastUpdatedTime.trim() : "";
  const parsedUpdated = rawUpdated ? new Date(rawUpdated) : null;
  const externalUpdatedAt =
    parsedUpdated && !Number.isNaN(parsedUpdated.getTime()) ? parsedUpdated : null;

  if (!Array.isArray(order.programs)) {
    return {
      hasPrograms: false,
      amazonPrograms: [],
      isEasyShipEligible: false,
      externalUpdatedAt,
    };
  }

  const normalized = Array.from(
    new Set(
      order.programs
        .filter((p): p is string => typeof p === "string")
        .map((p) => p.trim())
        .filter((p) => p.length > 0)
    )
  );

  return {
    hasPrograms: true,
    amazonPrograms: normalized,
    isEasyShipEligible: normalized.includes(AMAZON_EASY_SHIP_PROGRAM),
    externalUpdatedAt,
  };
}

/**
 * Persists `amazonPrograms`, `isEasyShipEligible`, and `externalUpdatedAt` atomically
 * on an Amazon Order, rejecting stale updates and non-Amazon orders.
 */
export async function syncAmazonOrderEasyShipEligibility(
  ctx: TenantContext,
  orderId: string,
  amazonOrder: Pick<AmazonOrderV2026, "programs" | "lastUpdatedTime">
): Promise<{ updated: boolean; reason?: "NON_AMAZON" | "STALE_ORDER" | "NOT_FOUND" | "NO_PROGRAMS" }> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const resolved = resolveAmazonEasyShipEligibility(amazonOrder);

  const existing = await prisma.order.findFirst({
    where: { id: orderId, workspaceId: tenantCtx.workspaceId },
    select: { id: true, marketplace: true, externalUpdatedAt: true },
  });

  if (!existing) {
    return { updated: false, reason: "NOT_FOUND" };
  }
  if (existing.marketplace !== "AMAZON") {
    return { updated: false, reason: "NON_AMAZON" };
  }
  if (
    existing.externalUpdatedAt &&
    resolved.externalUpdatedAt &&
    resolved.externalUpdatedAt.getTime() < existing.externalUpdatedAt.getTime()
  ) {
    return { updated: false, reason: "STALE_ORDER" };
  }

  if (!resolved.hasPrograms) {
    if (resolved.externalUpdatedAt) {
      await prisma.order.updateMany({
        where: { id: orderId, workspaceId: tenantCtx.workspaceId, marketplace: "AMAZON" },
        data: { externalUpdatedAt: resolved.externalUpdatedAt },
      });
    }
    return { updated: false, reason: "NO_PROGRAMS" };
  }

  await prisma.order.updateMany({
    where: { id: orderId, workspaceId: tenantCtx.workspaceId, marketplace: "AMAZON" },
    data: {
      amazonPrograms: resolved.amazonPrograms,
      isEasyShipEligible: resolved.isEasyShipEligible,
      ...(resolved.externalUpdatedAt ? { externalUpdatedAt: resolved.externalUpdatedAt } : {}),
    },
  });

  return { updated: true };
}

/**
 * Bounded, idempotent backfill for legacy Amazon orders whose eligibility has not been established.
 * Never infers eligibility from guessed fulfillment fields.
 */
export async function backfillAmazonOrderEasyShipEligibility(
  ctx: TenantContext,
  input: {
    limit?: number;
    fetchOrderByExternalId: (externalOrderId: string) => Promise<AmazonOrderV2026 | null>;
  }
): Promise<{ scanned: number; updated: number; skipped: number }> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const limit = Math.min(Math.max(input.limit ?? 50, 1), 200);

  const legacyOrders = await prisma.order.findMany({
    where: {
      workspaceId: tenantCtx.workspaceId,
      marketplace: "AMAZON",
      externalUpdatedAt: null,
      amazonPrograms: { isEmpty: true },
    },
    select: { id: true, externalOrderId: true },
    take: limit,
    orderBy: { createdAt: "asc" },
  });

  let updated = 0;
  let skipped = 0;

  for (const row of legacyOrders) {
    const amazonOrder = await input.fetchOrderByExternalId(row.externalOrderId);
    if (!amazonOrder || !Array.isArray(amazonOrder.programs)) {
      skipped += 1;
      continue;
    }
    const res = await syncAmazonOrderEasyShipEligibility(tenantCtx, row.id, amazonOrder);
    if (res.updated) {
      updated += 1;
    } else {
      skipped += 1;
    }
  }

  return { scanned: legacyOrders.length, updated, skipped };
}

export function mapAmazonOrderV2026ToOmsInput(
  order: AmazonOrderV2026,
  marketplaceAccountId: string
) {
  const externalOrderId = (order.orderId ?? order.amazonOrderId ?? "").trim();
  const createdTime = (order.createdTime ?? "").trim();
  if (!externalOrderId || !createdTime) {
    throw new DomainValidationError(
      "Amazon order is missing orderId or createdTime",
      "AMAZON_ORDER_INVALID"
    );
  }
  const items = Array.isArray(order.orderItems) ? order.orderItems : [];
  if (items.length === 0) {
    throw new DomainValidationError(
      `Amazon order ${externalOrderId} has no orderItems`,
      "AMAZON_ORDER_ITEMS_MISSING"
    );
  }

  const paymentMethod = resolveAmazonPaymentMethod(order);

  const grandTotal = order.proceeds?.grandTotal;
  if (
    !grandTotal ||
    !grandTotal.currencyCode ||
    grandTotal.amount === undefined ||
    grandTotal.amount === null ||
    String(grandTotal.amount).trim() === ""
  ) {
    throw new DomainValidationError(
      `Amazon order ${externalOrderId} is missing proceeds.grandTotal`,
      "AMAZON_MONETARY_DATA_INCOMPLETE"
    );
  }
  if (grandTotal.currencyCode !== "INR") {
    throw new DomainValidationError(
      `Unsupported Amazon order currency: ${grandTotal.currencyCode}`,
      "UNSUPPORTED_CURRENCY"
    );
  }
  const totalAmount = Number(grandTotal.amount);
  if (!Number.isFinite(totalAmount) || totalAmount < 0) {
    throw new DomainValidationError(
      `Invalid Amazon proceeds.grandTotal amount for ${externalOrderId}`,
      "AMAZON_ORDER_INVALID_AMOUNT"
    );
  }

  const mappedItems = items.map((item) => {
    const qty = Number(item.quantityOrdered);
    if (!item.orderItemId || !Number.isInteger(qty) || qty <= 0) {
      throw new DomainValidationError(
        `Invalid Amazon orderItem ${item.orderItemId ?? "unknown"}`,
        "AMAZON_ORDER_ITEM_INVALID"
      );
    }

    const itemMoney = extractBreakdownAmount(item.proceeds?.breakdowns, "ITEM");
    if (
      !itemMoney ||
      itemMoney.amount === undefined ||
      itemMoney.amount === null ||
      String(itemMoney.amount).trim() === ""
    ) {
      throw new DomainValidationError(
        `Amazon orderItem ${item.orderItemId} is missing ITEM proceeds breakdown`,
        "AMAZON_MONETARY_DATA_INCOMPLETE"
      );
    }
    if (itemMoney.currencyCode && itemMoney.currencyCode !== "INR") {
      throw new DomainValidationError(
        `Unsupported Amazon item currency: ${itemMoney.currencyCode}`,
        "UNSUPPORTED_CURRENCY"
      );
    }
    const itemAmount = Number(itemMoney.amount);
    if (!Number.isFinite(itemAmount) || itemAmount < 0) {
      throw new DomainValidationError(
        `Invalid Amazon ITEM proceeds amount for ${item.orderItemId}`,
        "AMAZON_ORDER_ITEM_INVALID_AMOUNT"
      );
    }

    const unitPrice = Math.round((itemAmount / qty) * 100) / 100;
    const sku = item.product?.sellerSku ?? item.product?.asin ?? item.orderItemId;
    const title = item.product?.title ?? sku;
    return {
      externalLineKey: item.orderItemId,
      externalSku: sku,
      title,
      quantity: qty,
      unitPrice: unitPrice.toFixed(2),
      lineTotal: itemAmount.toFixed(2),
      currency: "INR" as const,
    };
  });

  return {
    marketplaceAccountId,
    externalOrderId,
    orderedAt: new Date(createdTime),
    paymentMethod,
    currency: "INR" as const,
    subtotalAmount: totalAmount.toFixed(2),
    totalAmount: totalAmount.toFixed(2),
    items: mappedItems,
  };
}

export async function syncAmazonOrdersForAccount(
  ctx: TenantContext,
  input: {
    marketplaceAccountId: string;
    maxPages?: number;
    signal?: AbortSignal;
  },
  fetchFn: FetchLike = globalThis.fetch
): Promise<{
  pagesFetched: number;
  chunksCompleted: number;
  ordersProcessed: number;
  cancelledCount: number;
  windowStartIso: string;
}> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const account = await prisma.marketplaceAccount.findFirst({
    where: {
      id: input.marketplaceAccountId,
      workspaceId: tenantCtx.workspaceId,
      channel: "AMAZON",
    },
  });
  if (!account) {
    throw new DomainNotFoundError(
      "Amazon MarketplaceAccount not found in workspace",
      "AMAZON_ACCOUNT_NOT_FOUND"
    );
  }
  if (account.status !== "CONNECTED") {
    throw new DomainConflictError(
      "Amazon MarketplaceAccount is not CONNECTED",
      "AMAZON_ACCOUNT_NOT_CONNECTED"
    );
  }

  const cred = await prisma.marketplaceCredential.findFirst({
    where: {
      workspaceId: tenantCtx.workspaceId,
      marketplaceAccountId: account.id,
      isActive: true,
    },
    orderBy: { version: "desc" },
  });
  if (!cred) {
    throw new DomainNotFoundError(
      "Active Amazon MarketplaceCredential not found in workspace",
      "AMAZON_CREDENTIAL_NOT_FOUND"
    );
  }

  const vault = createCredentialVault(createEnvCredentialCipherProvider());
  const unsealed = vault.decryptCredentialRow({
    workspaceId: tenantCtx.workspaceId,
    marketplaceAccountId: account.id,
    version: cred.version,
    keyVersion: cred.keyVersion,
    encryptedPayload: cred.encryptedPayload,
  }) as { refreshToken: string };

  const accessToken = await fetchAmazonLwaAccessToken(
    unsealed.refreshToken,
    fetchFn,
    input.signal
  );

  const syncStartedAt = new Date();
  const windowStart = computeAmazonSyncWindowStart(account.lastSyncedAt, syncStartedAt);
  const windowStartIso = windowStart.toISOString();
  const maxPagesPerChunk = input.maxPages ?? 100;

  let chunkStart = windowStart;
  let chunkEnd = syncStartedAt;
  let pagesFetched = 0;
  let chunksCompleted = 0;
  let ordersProcessed = 0;
  let cancelledCount = 0;

  while (chunkStart.getTime() < syncStartedAt.getTime()) {
    let paginationToken: string | undefined;
    let pagesInChunk = 0;
    let bisected = false;

    do {
      if (input.signal?.aborted) {
        throw new DomainConflictError(
          "Amazon order sync aborted due to lease loss or shutdown",
          "SYNC_JOB_LEASE_LOST"
        );
      }

      const page = await searchAmazonOrdersV2026(
        {
          accessToken,
          lastUpdatedAfter: chunkStart.toISOString(),
          lastUpdatedBefore: chunkEnd.toISOString(),
          paginationToken,
          signal: input.signal,
        },
        fetchFn
      );
      pagesFetched += 1;
      pagesInChunk += 1;

      for (const order of page.orders ?? []) {
        if (input.signal?.aborted) {
          throw new DomainConflictError(
            "Amazon order sync aborted due to lease loss or shutdown",
            "SYNC_JOB_LEASE_LOST"
          );
        }
        const mapped = mapAmazonOrderV2026ToOmsInput(order, account.id);
        const ingested = await ingestMarketplaceOrder(tenantCtx, mapped);
        await syncAmazonOrderEasyShipEligibility(tenantCtx, ingested.order.id, order);
        ordersProcessed += 1;

        const status = order.fulfillment?.fulfillmentStatus ?? "";
        if (isAmazonCancelledStatus(status)) {
          try {
            await cancelOrder(tenantCtx, {
              orderId: ingested.order.id,
              reason: `Amazon status: ${status}`,
            });
            cancelledCount += 1;
          } catch (err) {
            if (!(err instanceof DomainConflictError)) {
              throw err;
            }
          }
        }
      }

      paginationToken = page.pagination?.nextToken;
      if (paginationToken && pagesInChunk >= maxPagesPerChunk) {
        const midMs = Math.floor((chunkStart.getTime() + chunkEnd.getTime()) / 2);
        if (midMs <= chunkStart.getTime() + 1000) {
          throw new PermanentAmazonSyncError(
            `Cannot bisect Amazon sync window below 1 second without exceeding maxPages (${maxPagesPerChunk})`,
            "AMAZON_SYNC_WINDOW_INDIVISIBLE"
          );
        }
        chunkEnd = new Date(midMs);
        bisected = true;
        break;
      }
    } while (paginationToken);

    if (!bisected) {
      // Chunk completed with no remaining paginationToken: persist forward-progress watermark immediately
      await prisma.marketplaceAccount.updateMany({
        where: { id: account.id, workspaceId: tenantCtx.workspaceId },
        data: { lastSyncedAt: chunkEnd },
      });
      chunksCompleted += 1;
      chunkStart = chunkEnd;
      chunkEnd = syncStartedAt;
    }
  }

  return {
    pagesFetched,
    chunksCompleted,
    ordersProcessed,
    cancelledCount,
    windowStartIso,
  };
}
