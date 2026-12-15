import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { prisma } from "../client";
import {
  createCredentialVault,
  createEnvCredentialCipherProvider,
} from "../security/credential-vault";
import { type TenantContext } from "../transactions/tenant-context";
import {
  AMAZON_EU_SP_API_ENDPOINT,
  AMAZON_INDIA_MARKETPLACE_ID,
  AmazonEasyShipApiError,
  type EasyShipApiCallOptions,
} from "./amazon-easy-ship.service";
import { fetchAmazonLwaAccessToken, parseRetryAfterMs } from "./amazon-orders.service";
import {
  DomainConflictError,
  DomainNotFoundError,
  DomainValidationError,
  requireServiceTenantContext,
} from "./errors";

export const EASY_SHIP_FEED_TYPE = "POST_EASYSHIP_DOCUMENTS";
export const EASY_SHIP_DOCUMENT_RETENTION_MS = 24 * 60 * 60 * 1000; // 24 hours
export const EASY_SHIP_MAX_FEED_POLL_ATTEMPTS = 10;
export const EASY_SHIP_MAX_DOCUMENT_BYTES = 10 * 1024 * 1024; // 10 MiB
export const EASY_SHIP_DOWNLOAD_TIMEOUT_MS = 15_000;

export const ALLOWED_AMAZON_REPORT_DOCUMENT_HOSTS = new Set([
  "tortuga-prod-eu.s3-eu-west-1.amazonaws.com",
  "tortuga-prod-na.s3.amazonaws.com",
  "tortuga-prod-fe.s3-ap-northeast-1.amazonaws.com",
  "d1y6jrbzot736.cloudfront.net",
]);

export type EasyShipDocumentType = "ShippingLabel";

export function assertShippingLabelDocumentType(documentType: string): EasyShipDocumentType {
  if (documentType !== "ShippingLabel") {
    throw new DomainValidationError(
      `Unsupported Easy Ship document type: ${documentType}. Only ShippingLabel is supported.`
    );
  }
  return "ShippingLabel";
}

export interface CreateFeedDocumentResponse {
  readonly feedDocumentId: string;
  readonly url: string;
}

export interface CreateFeedResponse {
  readonly feedId: string;
}

export interface GetFeedResponse {
  readonly feedId: string;
  readonly feedType: string;
  readonly processingStatus: "CANCELLED" | "DONE" | "FATAL" | "IN_PROGRESS" | "IN_QUEUE";
  readonly resultFeedDocumentId?: string;
}

export interface GetFeedDocumentResponse {
  readonly feedDocumentId: string;
  readonly url: string;
  readonly compressionAlgorithm?: "GZIP";
}

export function computeEasyShipDocumentFingerprint(input: {
  workspaceId: string;
  scheduleId: string;
  documentType: EasyShipDocumentType;
}): string {
  return createHash("sha256")
    .update(JSON.stringify(input))
    .digest("hex");
}

export function buildEasyShipDocumentsFeedXml(input: {
  amazonOrderId: string;
  documentType: EasyShipDocumentType;
}): string {
  const escapedOrderId = input.amazonOrderId.replace(/[<>&'"]/g, "");
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<AmazonEnvelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:noNamespaceSchemaLocation="amzn-envelope.xsd">',
    "  <Header>",
    "    <DocumentVersion>1.01</DocumentVersion>",
    "    <MerchantIdentifier>SelloOMS</MerchantIdentifier>",
    "  </Header>",
    "  <MessageType>EasyShipDocument</MessageType>",
    "  <Message>",
    "    <MessageID>1</MessageID>",
    "    <EasyShipDocument>",
    `      <AmazonOrderID>${escapedOrderId}</AmazonOrderID>`,
    `      <DocumentType>${input.documentType}</DocumentType>`,
    "    </EasyShipDocument>",
    "  </Message>",
    "</AmazonEnvelope>",
  ].join("\n");
}

async function callFeedsSpApi<T>(
  method: "GET" | "POST",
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
        `Amazon Feeds API error (${response.status}) on ${method} ${path}`,
        { status: response.status, retryAfterMs, requestId, retryable }
      );
    }

    return (await response.json()) as T;
  } catch (err) {
    if (err instanceof AmazonEasyShipApiError) {
      throw err;
    }
    if (err instanceof Error && err.name === "AbortError") {
      throw new AmazonEasyShipApiError(`Amazon Feeds API timeout after ${timeoutMs}ms on ${method} ${path}`, {
        status: 504,
        retryable: true,
      });
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export async function createFeedDocument(
  ctx: TenantContext,
  accessToken: string,
  options: EasyShipApiCallOptions = {}
): Promise<CreateFeedDocumentResponse> {
  requireServiceTenantContext(ctx);
  const res = await callFeedsSpApi<Partial<CreateFeedDocumentResponse>>(
    "POST",
    "/feeds/2021-06-30/documents",
    accessToken,
    { contentType: "text/xml; charset=UTF-8" },
    options
  );
  if (!res?.feedDocumentId || !res?.url) {
    throw new DomainValidationError("Malformed Amazon createFeedDocument response.");
  }
  return { feedDocumentId: res.feedDocumentId, url: res.url };
}

export async function uploadFeedDocumentContent(
  presignedUrl: string,
  xmlContent: string,
  options: EasyShipApiCallOptions = {}
): Promise<void> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const response = await fetchImpl(presignedUrl, {
    method: "PUT",
    headers: { "content-type": "text/xml; charset=UTF-8" },
    body: xmlContent,
  });
  if (!response.ok) {
    throw new AmazonEasyShipApiError(`Amazon Feed upload failed (${response.status})`, {
      status: response.status,
      retryable: response.status === 429 || response.status >= 500,
    });
  }
}

export async function createEasyShipDocumentsFeed(
  ctx: TenantContext,
  accessToken: string,
  inputFeedDocumentId: string,
  options: EasyShipApiCallOptions = {}
): Promise<CreateFeedResponse> {
  requireServiceTenantContext(ctx);
  const res = await callFeedsSpApi<Partial<CreateFeedResponse>>(
    "POST",
    "/feeds/2021-06-30/feeds",
    accessToken,
    {
      feedType: EASY_SHIP_FEED_TYPE,
      marketplaceIds: [AMAZON_INDIA_MARKETPLACE_ID],
      inputFeedDocumentId,
    },
    options
  );
  if (!res?.feedId) {
    throw new DomainValidationError("Malformed Amazon createFeed response.");
  }
  return { feedId: res.feedId };
}

export async function getFeedStatus(
  ctx: TenantContext,
  accessToken: string,
  feedId: string,
  options: EasyShipApiCallOptions = {}
): Promise<GetFeedResponse> {
  requireServiceTenantContext(ctx);
  const res = await callFeedsSpApi<Partial<GetFeedResponse>>(
    "GET",
    `/feeds/2021-06-30/feeds/${encodeURIComponent(feedId)}`,
    accessToken,
    undefined,
    options
  );
  if (!res?.feedId || !res?.processingStatus) {
    throw new DomainValidationError("Malformed Amazon getFeed response.");
  }
  return res as GetFeedResponse;
}

export async function getFeedDocument(
  ctx: TenantContext,
  accessToken: string,
  feedDocumentId: string,
  options: EasyShipApiCallOptions = {}
): Promise<GetFeedDocumentResponse> {
  requireServiceTenantContext(ctx);
  const res = await callFeedsSpApi<Partial<GetFeedDocumentResponse>>(
    "GET",
    `/feeds/2021-06-30/documents/${encodeURIComponent(feedDocumentId)}`,
    accessToken,
    undefined,
    options
  );
  if (!res?.feedDocumentId || !res?.url) {
    throw new DomainValidationError("Malformed Amazon getFeedDocument response.");
  }
  return {
    feedDocumentId: res.feedDocumentId,
    url: res.url,
    compressionAlgorithm: res.compressionAlgorithm,
  };
}

export function validateSecureAmazonDocumentUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new DomainValidationError("Invalid Amazon document download URL.");
  }
  if (parsed.protocol !== "https:") {
    throw new DomainValidationError("Amazon document download URL must use HTTPS.");
  }
  if (parsed.username || parsed.password) {
    throw new DomainValidationError("Amazon document download URL must not contain credentials.");
  }
  if (parsed.port !== "") {
    throw new DomainValidationError("Amazon document download URL must not specify a custom port.");
  }
  if (!ALLOWED_AMAZON_REPORT_DOCUMENT_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new DomainValidationError(
      `Untrusted Amazon document download host: ${parsed.hostname}`
    );
  }
  return parsed;
}

export function assertPdfMagicBytes(bytes: Uint8Array): void {
  if (
    bytes.byteLength < 5 ||
    bytes[0] !== 0x25 || // %
    bytes[1] !== 0x50 || // P
    bytes[2] !== 0x44 || // D
    bytes[3] !== 0x46 || // F
    bytes[4] !== 0x2d // -
  ) {
    throw new DomainValidationError("Downloaded Easy Ship document is not a valid PDF (%PDF- signature missing).");
  }
}

export function parseDocumentReportReferenceId(feedResultText: string): string | null {
  const xmlMatch = feedResultText.match(/<DocumentReportReferenceID>\s*([^<\s]+)\s*<\/DocumentReportReferenceID>/i);
  if (xmlMatch?.[1]) {
    return xmlMatch[1].trim();
  }
  try {
    const parsed = JSON.parse(feedResultText) as Record<string, unknown>;
    if (typeof parsed.DocumentReportReferenceID === "string" && parsed.DocumentReportReferenceID.trim()) {
      return parsed.DocumentReportReferenceID.trim();
    }
  } catch {
    // Not JSON
  }
  return null;
}

export function gunzipIfNeeded(
  bytes: Uint8Array,
  compressionAlgorithm?: "GZIP"
): Uint8Array {
  if (bytes.byteLength > EASY_SHIP_MAX_DOCUMENT_BYTES) {
    throw new DomainValidationError("Easy Ship document exceeds maximum allowed size.");
  }
  if (compressionAlgorithm === "GZIP") {
    const decompressed = gunzipSync(bytes, { maxOutputLength: EASY_SHIP_MAX_DOCUMENT_BYTES });
    return new Uint8Array(decompressed);
  }
  return bytes;
}

export async function downloadFeedDocumentBytes(
  presignedUrl: string,
  options: EasyShipApiCallOptions = {}
): Promise<Uint8Array> {
  const safeUrl = validateSecureAmazonDocumentUrl(presignedUrl);
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutSignal = AbortSignal.timeout(EASY_SHIP_DOWNLOAD_TIMEOUT_MS);
  const callerSignal = (options as { signal?: AbortSignal }).signal;
  const signal = callerSignal
    ? AbortSignal.any([callerSignal, timeoutSignal])
    : timeoutSignal;

  const response = await fetchImpl(safeUrl.toString(), {
    method: "GET",
    redirect: "error",
    headers: { "Accept-Encoding": "identity" },
    signal,
  });
  if (!response.ok) {
    throw new AmazonEasyShipApiError(`Amazon Feed document download failed (${response.status})`, {
      status: response.status,
      retryable: response.status === 429 || response.status >= 500,
    });
  }
  const contentEncoding = (response.headers?.get("content-encoding") ?? "").trim().toLowerCase();
  if (contentEncoding && contentEncoding !== "identity") {
    throw new DomainValidationError(`Unexpected HTTP Content-Encoding: ${contentEncoding}`);
  }

  const contentLength = response.headers?.get("content-length");
  if (contentLength && Number(contentLength) > EASY_SHIP_MAX_DOCUMENT_BYTES) {
    throw new DomainValidationError("Easy Ship document exceeds maximum allowed size (10 MiB).");
  }

  const buf = new Uint8Array(await response.arrayBuffer());
  if (buf.byteLength > EASY_SHIP_MAX_DOCUMENT_BYTES) {
    throw new DomainValidationError("Easy Ship document exceeds maximum allowed size (10 MiB).");
  }
  return buf;
}

export async function requestEasyShipDocuments(
  ctx: TenantContext,
  input: {
    scheduleId: string;
    documentType: EasyShipDocumentType;
    idempotencyKey: string;
  },
  options: EasyShipApiCallOptions = {}
): Promise<{ documentId: string; state: string; amazonFeedId: string | null }> {
  requireServiceTenantContext(ctx);
  const documentType = assertShippingLabelDocumentType(input.documentType);

  const schedule = await prisma.amazonEasyShipSchedule.findFirst({
    where: { id: input.scheduleId, workspaceId: ctx.workspaceId },
  });
  if (!schedule) {
    throw new DomainNotFoundError("Easy Ship schedule not found in workspace.");
  }
  if (schedule.state !== "SUCCEEDED" || !schedule.scheduledPackageId) {
    throw new DomainConflictError("Easy Ship documents can only be requested for SUCCEEDED schedules.");
  }

  const fingerprint = computeEasyShipDocumentFingerprint({
    workspaceId: ctx.workspaceId,
    scheduleId: schedule.id,
    documentType,
  });

  const doc = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`
      SELECT id FROM "AmazonEasyShipSchedule"
      WHERE id = ${schedule.id} AND "workspaceId" = ${ctx.workspaceId}
      FOR UPDATE
    `;

    const existingActive = await tx.amazonEasyShipDocument.findFirst({
      where: {
        workspaceId: ctx.workspaceId,
        scheduleId: schedule.id,
        documentType,
        isActive: true,
      },
    });

    if (existingActive) {
      if (
        existingActive.state !== "FAILED_PERMANENT" &&
        existingActive.state !== "EXPIRED_DELETED"
      ) {
        return existingActive;
      }
      await tx.amazonEasyShipDocument.updateMany({
        where: {
          id: existingActive.id,
          workspaceId: ctx.workspaceId,
          isActive: true,
          attemptVersion: existingActive.attemptVersion,
        },
        data: {
          isActive: false,
          attemptVersion: { increment: 1 },
        },
      });
    }

    const latest = await tx.amazonEasyShipDocument.findFirst({
      where: {
        workspaceId: ctx.workspaceId,
        scheduleId: schedule.id,
        documentType,
      },
      orderBy: { attemptNumber: "desc" },
      select: { attemptNumber: true },
    });

    const nextAttemptNumber = (latest?.attemptNumber ?? 0) + 1;

    return tx.amazonEasyShipDocument.create({
      data: {
        workspaceId: ctx.workspaceId,
        scheduleId: schedule.id,
        marketplaceAccountId: schedule.marketplaceAccountId,
        documentType,
        attemptNumber: nextAttemptNumber,
        isActive: true,
        attemptVersion: 1,
        idempotencyKey: input.idempotencyKey,
        requestFingerprint: fingerprint,
        state: "CLAIMED",
        expiresAt: new Date(Date.now() + EASY_SHIP_DOCUMENT_RETENTION_MS),
      },
    });
  });

  if (doc.state === "DOCUMENT_AVAILABLE" || doc.state === "FEED_SUBMITTED") {
    return { documentId: doc.id, state: doc.state, amazonFeedId: doc.amazonFeedId };
  }

  const cred = await prisma.marketplaceCredential.findFirst({
    where: {
      workspaceId: ctx.workspaceId,
      marketplaceAccountId: schedule.marketplaceAccountId,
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
    marketplaceAccountId: schedule.marketplaceAccountId,
    version: cred.version,
    keyVersion: cred.keyVersion,
    encryptedPayload: cred.encryptedPayload,
  }) as { refreshToken?: string };
  if (!unsealed.refreshToken) {
    throw new DomainNotFoundError("Decrypted Amazon MarketplaceCredential is missing refreshToken.");
  }

  const accessToken = await fetchAmazonLwaAccessToken(unsealed.refreshToken, options.fetchImpl);
  const feedDoc = await createFeedDocument(ctx, accessToken, options);
  const xml = buildEasyShipDocumentsFeedXml({
    amazonOrderId: schedule.amazonOrderId,
    documentType: input.documentType,
  });
  await uploadFeedDocumentContent(feedDoc.url, xml, options);
  const feed = await createEasyShipDocumentsFeed(ctx, accessToken, feedDoc.feedDocumentId, options);

  await prisma.amazonEasyShipDocument.update({
    where: { id: doc.id },
    data: {
      state: "FEED_SUBMITTED",
      amazonFeedDocumentId: feedDoc.feedDocumentId,
      amazonFeedId: feed.feedId,
      nextPollAt: new Date(Date.now() + 5_000),
    },
  });

  return { documentId: doc.id, state: "FEED_SUBMITTED", amazonFeedId: feed.feedId };
}

export async function cleanupExpiredEasyShipDocuments(
  ctx: TenantContext
): Promise<{ expiredCount: number }> {
  requireServiceTenantContext(ctx);
  const now = new Date();
  const result = await prisma.amazonEasyShipDocument.updateMany({
    where: {
      workspaceId: ctx.workspaceId,
      expiresAt: { lte: now },
      state: { not: "EXPIRED_DELETED" },
    },
    data: {
      state: "EXPIRED_DELETED",
      deletedAt: now,
      storageBucket: null,
      storagePath: null,
    },
  });
  return { expiredCount: result.count };
}

export async function pollEasyShipDocumentFeed(
  ctx: TenantContext,
  documentId: string,
  options: EasyShipApiCallOptions = {}
): Promise<{ documentId: string; state: string }> {
  requireServiceTenantContext(ctx);
  const doc = await prisma.amazonEasyShipDocument.findFirst({
    where: { id: documentId, workspaceId: ctx.workspaceId },
  });
  if (!doc) {
    throw new DomainNotFoundError("Easy Ship document not found in workspace.");
  }
  if (doc.state !== "FEED_SUBMITTED" && doc.state !== "FEED_PROCESSING") {
    return { documentId: doc.id, state: doc.state };
  }
  if (!doc.amazonFeedId) {
    throw new DomainConflictError("Easy Ship document is missing amazonFeedId.");
  }
  if (doc.pollAttemptCount >= EASY_SHIP_MAX_FEED_POLL_ATTEMPTS) {
    await prisma.amazonEasyShipDocument.updateMany({
      where: { id: doc.id, attemptVersion: doc.attemptVersion },
      data: { state: "MANUAL_REVIEW_REQUIRED", lastErrorCode: "POLL_EXHAUSTED" },
    });
    return { documentId: doc.id, state: "MANUAL_REVIEW_REQUIRED" };
  }

  const cred = await prisma.marketplaceCredential.findFirst({
    where: {
      workspaceId: ctx.workspaceId,
      marketplaceAccountId: doc.marketplaceAccountId,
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
    marketplaceAccountId: doc.marketplaceAccountId,
    version: cred.version,
    keyVersion: cred.keyVersion,
    encryptedPayload: cred.encryptedPayload,
  }) as { refreshToken?: string };
  if (!unsealed.refreshToken) {
    throw new DomainNotFoundError("Decrypted Amazon MarketplaceCredential is missing refreshToken.");
  }

  const accessToken = await fetchAmazonLwaAccessToken(unsealed.refreshToken, options.fetchImpl);
  const feed = await getFeedStatus(ctx, accessToken, doc.amazonFeedId, options);

  if (feed.processingStatus === "IN_QUEUE" || feed.processingStatus === "IN_PROGRESS") {
    await prisma.amazonEasyShipDocument.updateMany({
      where: { id: doc.id, attemptVersion: doc.attemptVersion },
      data: {
        state: "FEED_PROCESSING",
        pollAttemptCount: doc.pollAttemptCount + 1,
        nextPollAt: new Date(Date.now() + 10_000),
      },
    });
    return { documentId: doc.id, state: "FEED_PROCESSING" };
  }

  if (feed.processingStatus === "FATAL" || feed.processingStatus === "CANCELLED") {
    await prisma.amazonEasyShipDocument.updateMany({
      where: { id: doc.id, attemptVersion: doc.attemptVersion },
      data: { state: "FAILED_PERMANENT", lastErrorCode: `FEED_${feed.processingStatus}` },
    });
    return { documentId: doc.id, state: "FAILED_PERMANENT" };
  }

  if (!feed.resultFeedDocumentId) {
    throw new DomainValidationError("Completed Amazon feed is missing resultFeedDocumentId.");
  }

  await prisma.amazonEasyShipDocument.updateMany({
    where: { id: doc.id, attemptVersion: doc.attemptVersion },
    data: {
      state: "DOCUMENT_AVAILABLE",
      resultFeedDocumentId: feed.resultFeedDocumentId,
    },
  });
  return { documentId: doc.id, state: "DOCUMENT_AVAILABLE" };
}

export async function streamEasyShipDocumentForSeller(
  ctx: TenantContext,
  documentId: string,
  options: EasyShipApiCallOptions = {}
): Promise<{ bytes: Uint8Array; filename: string; contentType: string }> {
  requireServiceTenantContext(ctx);
  const doc = await prisma.amazonEasyShipDocument.findFirst({
    where: { id: documentId, workspaceId: ctx.workspaceId, isActive: true },
  });
  if (!doc) {
    throw new DomainNotFoundError("Active Easy Ship document not found in workspace.");
  }
  assertShippingLabelDocumentType(doc.documentType);
  if (doc.state === "EXPIRED_DELETED" || (doc.expiresAt && doc.expiresAt <= new Date())) {
    throw new DomainConflictError("Easy Ship document has expired and is no longer available.");
  }
  if (doc.state !== "DOCUMENT_AVAILABLE" || !doc.resultFeedDocumentId) {
    throw new DomainConflictError(`Easy Ship document is not ready (state: ${doc.state}).`);
  }

  const cred = await prisma.marketplaceCredential.findFirst({
    where: {
      workspaceId: ctx.workspaceId,
      marketplaceAccountId: doc.marketplaceAccountId,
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
    marketplaceAccountId: doc.marketplaceAccountId,
    version: cred.version,
    keyVersion: cred.keyVersion,
    encryptedPayload: cred.encryptedPayload,
  }) as { refreshToken?: string };
  if (!unsealed.refreshToken) {
    throw new DomainNotFoundError("Decrypted Amazon MarketplaceCredential is missing refreshToken.");
  }

  const accessToken = await fetchAmazonLwaAccessToken(unsealed.refreshToken, options.fetchImpl);
  const docMeta = await getFeedDocument(ctx, accessToken, doc.resultFeedDocumentId, options);
  const rawBytes = await downloadFeedDocumentBytes(docMeta.url, options);
  const bytes = gunzipIfNeeded(rawBytes, docMeta.compressionAlgorithm);
  assertPdfMagicBytes(bytes);

  return {
    bytes,
    filename: `easyship-${doc.documentType.toLowerCase()}-${doc.id}.pdf`,
    contentType: "application/pdf",
  };
}
