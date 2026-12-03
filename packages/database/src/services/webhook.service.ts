import { createHmac, createVerify, X509Certificate } from "node:crypto";
import {
  Prisma,
  type Channel,
  type MarketplaceSyncJob,
  type WebhookEvent,
} from "@prisma/client";
import {
  BATCH6_AUDIT_ACTIONS,
  amazonSnsEnvelopeSchema,
  ingestWebhookSchema,
  retryFailedWebhookEventSchema,
  type AmazonSnsEnvelopeInput,
  type IngestWebhookInput,
  type RetryFailedWebhookEventInput,
} from "@oms/shared";
import { prisma } from "../client";
import { safeSecretCompare } from "../rate-limit";
import { sanitizeStrictAuditMetadata } from "../transactions/audit-strict";
import {
  areCanonicalValuesEqual,
  extractPrismaP2002Details,
  IdempotencyConflictError,
} from "../transactions/idempotency";
import { withSerializableRetry } from "../transactions/retry";
import {
  assertPlatformAdminContext,
  assertTenantContext,
  isPlatformAdminContext,
  resolveSystemAccountContextInternal,
  type PlatformAdminContext,
  type TenantContext,
} from "../transactions/tenant-context";
import {
  DomainConflictError,
  DomainNotFoundError,
  DomainServiceError,
  DomainValidationError,
  recordServiceAuditEvent,
  requireNonEmptyId,
  requireServiceTenantContext,
  translateServiceError,
  validateServiceDto,
} from "./errors";
import { enqueueSyncJobInTx } from "./sync-job.service";

const SNS_HOST_REGEX = /^sns\.([a-z0-9-]+)\.amazonaws\.com$/;
const SNS_CERT_PATH_REGEX = /^\/SimpleNotificationService-[0-9a-f]{32}\.pem$/;
const SNS_TOPIC_ARN_REGEX = /^arn:aws:sns:([a-z0-9-]+):(\d{12}):([A-Za-z0-9_-]{1,256})$/;
const MAX_CERT_BODY_BYTES = 65_536;
const CERT_FETCH_TIMEOUT_MS = 3_000;
const CERT_CACHE_MAX_ENTRIES = 64;
const CERT_CACHE_TTL_MS = 3_600_000;
const FUTURE_TIMESTAMP_SKEW_MS = 5 * 60 * 1_000;

const SENSITIVE_HEADER_KEYS = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "set-cookie",
  "x-api-key",
  "x-auth-token",
  "x-secret",
  "x-hmac-secret",
  "x-flipkart-signature",
  "hmac",
  "hmacsecret",
  "secret",
  "token",
]);

export interface ParsedSnsTopicArn {
  readonly region: string;
  readonly accountId: string;
  readonly topicName: string;
}

export interface ValidatedSnsSigningCertUrl {
  readonly url: URL;
  readonly region: string;
}

export interface SnsCertificateCacheEntry {
  readonly cert: X509Certificate;
  readonly cachedAtMs: number;
}

export interface WebhookProcessorDependencies {
  readonly snsAllowedRegions?: readonly string[];
  readonly snsAllowedTopicArns?: readonly string[];
  readonly fetchSigningCertificatePem?: (url: string) => Promise<string>;
  readonly directSqsProvenanceVerifier?: (input: {
    headers: Record<string, unknown> | null;
    externalEventId: string | null;
    channel: Channel;
  }) => Promise<boolean> | boolean;
  readonly flipkartWebhookContractEnabled?: boolean;
  readonly flipkartSecretResolver?: (input: {
    externalSellerId: string | null;
    headers: Record<string, unknown> | null;
  }) => Promise<string | null> | string | null;
  readonly onProcessResolvedEventInTx?: (params: {
    tx: Prisma.TransactionClient;
    tenantContext: TenantContext;
    accountId: string;
    channel: Channel;
    eventType: string;
    externalEventId: string | null;
    payloadJson: Record<string, unknown>;
    isRetry: boolean;
  }) => Promise<void>;
  readonly nowFn?: () => number;
}

export interface IngestWebhookResult {
  readonly recorded: boolean;
  readonly duplicate: boolean;
  readonly retryRequired: boolean;
  readonly webhookEvent: WebhookEvent;
  readonly syncJob: MarketplaceSyncJob | null;
}

export interface RetryWebhookEventResult {
  readonly retried: boolean;
  readonly alreadyProcessed: boolean;
  readonly webhookEvent: WebhookEvent;
  readonly syncJob: MarketplaceSyncJob | null;
}

function parseCsvEnvList(value: string | undefined): string[] {
  if (!value || value.trim().length === 0) {
    return [];
  }
  return value
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function createAuthError(message: string, reason: string): DomainServiceError {
  return new DomainServiceError("WEBHOOK_AUTH_ERROR", message, 401, reason);
}

function createProviderUnavailableError(message: string, reason: string): DomainServiceError {
  return new DomainServiceError("PROVIDER_UNAVAILABLE", message, 503, reason);
}

function redactHeaderValue(value: unknown, depth = 0): unknown {
  if (depth > 4) {
    return "[TRUNCATED]";
  }
  if (value === null || value === undefined) {
    return null;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactHeaderValue(item, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const normalizedKey = k.toLowerCase();
      if (
        SENSITIVE_HEADER_KEYS.has(normalizedKey) ||
        normalizedKey.includes("secret") ||
        normalizedKey.includes("token") ||
        normalizedKey.includes("password")
      ) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = redactHeaderValue(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}

function sanitizeHeadersForPersistence(
  headers: Record<string, unknown> | null | undefined
): Prisma.InputJsonValue | undefined {
  if (!headers) {
    return undefined;
  }
  const headerRedacted = redactHeaderValue(headers) as Record<string, unknown>;
  return sanitizeStrictAuditMetadata(headerRedacted);
}

function sanitizePayloadForPersistence(
  payload: Record<string, unknown>
): Prisma.InputJsonValue {
  return (sanitizeStrictAuditMetadata(payload) ?? {}) as Prisma.InputJsonValue;
}

/**
 * Parses and validates an AWS SNS TopicArn (`arn:aws:sns:<region>:<12-digits>:<topic>`).
 */
export function parseSnsTopicArn(topicArn: string): ParsedSnsTopicArn {
  if (typeof topicArn !== "string") {
    throw createAuthError("SNS TopicArn must be a string", "WEBHOOK_SNS_INVALID_TOPIC_ARN");
  }
  const match = SNS_TOPIC_ARN_REGEX.exec(topicArn.trim());
  if (!match) {
    throw createAuthError("Malformed AWS SNS TopicArn", "WEBHOOK_SNS_INVALID_TOPIC_ARN");
  }
  return {
    region: match[1]!,
    accountId: match[2]!,
    topicName: match[3]!,
  };
}

/**
 * Pure AWS SNS `SigningCertURL` SSRF and certificate endpoint validator.
 * Rejects non-HTTPS, credentials in URL, non-443 ports, fragments/queries,
 * non-AWS hosts, unconfigured/disallowed AWS regions, and invalid PEM paths.
 */
export function validateSnsSigningCertUrl(
  rawUrl: string,
  allowedRegions: readonly string[]
): ValidatedSnsSigningCertUrl {
  const normalizedRegions = allowedRegions
    .map((r) => r.trim().toLowerCase())
    .filter((r) => r.length > 0);
  if (normalizedRegions.length === 0) {
    throw createProviderUnavailableError(
      "Amazon SNS allowed AWS regions are not configured",
      "WEBHOOK_PROVIDER_UNCONFIGURED"
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw createAuthError("Invalid SNS SigningCertURL", "WEBHOOK_SNS_INVALID_CERT_URL");
  }

  if (parsed.protocol !== "https:") {
    throw createAuthError("SNS SigningCertURL must use HTTPS", "WEBHOOK_SNS_INVALID_CERT_URL");
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw createAuthError(
      "SNS SigningCertURL must not contain credentials",
      "WEBHOOK_SNS_INVALID_CERT_URL"
    );
  }
  if (parsed.port !== "" && parsed.port !== "443") {
    throw createAuthError(
      "SNS SigningCertURL must use default HTTPS port 443",
      "WEBHOOK_SNS_INVALID_CERT_URL"
    );
  }
  if (parsed.hash !== "" || parsed.search !== "") {
    throw createAuthError(
      "SNS SigningCertURL must not include query parameters or fragments",
      "WEBHOOK_SNS_INVALID_CERT_URL"
    );
  }

  const hostMatch = SNS_HOST_REGEX.exec(parsed.hostname.toLowerCase());
  if (!hostMatch) {
    throw createAuthError(
      "SNS SigningCertURL hostname does not match trusted AWS SNS endpoints",
      "WEBHOOK_SNS_INVALID_CERT_URL"
    );
  }

  const certRegion = hostMatch[1]!;
  if (!normalizedRegions.includes(certRegion)) {
    throw createAuthError(
      `SNS SigningCertURL region "${certRegion}" is not in configured allowed AWS regions`,
      "WEBHOOK_SNS_DISALLOWED_REGION"
    );
  }

  if (!SNS_CERT_PATH_REGEX.test(parsed.pathname)) {
    throw createAuthError(
      "SNS SigningCertURL path does not match AWS certificate filename pattern",
      "WEBHOOK_SNS_INVALID_CERT_URL"
    );
  }

  return {
    url: parsed,
    region: certRegion,
  };
}

/**
 * Constructs AWS SNS canonical string-to-sign according to AWS SNS signature specification.
 */
export function buildSnsCanonicalSigningString(envelope: AmazonSnsEnvelopeInput): {
  readonly algorithm: "RSA-SHA1" | "RSA-SHA256";
  readonly signingString: string;
} {
  if (envelope.SignatureVersion !== "1" && envelope.SignatureVersion !== "2") {
    throw createAuthError(
      `Unsupported SNS SignatureVersion "${envelope.SignatureVersion}"`,
      "WEBHOOK_SNS_UNSUPPORTED_SIG_VERSION"
    );
  }
  const algorithm = envelope.SignatureVersion === "1" ? "RSA-SHA1" : "RSA-SHA256";

  const pairs: Array<[string, string]> = [];
  if (envelope.Type === "Notification") {
    pairs.push(["Message", envelope.Message]);
    pairs.push(["MessageId", envelope.MessageId]);
    if (envelope.Subject !== undefined) {
      pairs.push(["Subject", envelope.Subject]);
    }
    pairs.push(["Timestamp", envelope.Timestamp]);
    pairs.push(["TopicArn", envelope.TopicArn]);
    pairs.push(["Type", envelope.Type]);
  } else if (
    envelope.Type === "SubscriptionConfirmation" ||
    envelope.Type === "UnsubscribeConfirmation"
  ) {
    if (!envelope.SubscribeURL || !envelope.Token) {
      throw createAuthError(
        "SNS confirmation envelope missing required SubscribeURL or Token",
        "WEBHOOK_SNS_MALFORMED_ENVELOPE"
      );
    }
    pairs.push(["Message", envelope.Message]);
    pairs.push(["MessageId", envelope.MessageId]);
    pairs.push(["SubscribeURL", envelope.SubscribeURL]);
    pairs.push(["Timestamp", envelope.Timestamp]);
    pairs.push(["Token", envelope.Token]);
    pairs.push(["TopicArn", envelope.TopicArn]);
    pairs.push(["Type", envelope.Type]);
  } else {
    throw createAuthError(
      `Unsupported SNS message Type "${envelope.Type}"`,
      "WEBHOOK_SNS_UNSUPPORTED_TYPE"
    );
  }

  const signingString = pairs.map(([k, v]) => `${k}\n${v}\n`).join("");
  return { algorithm, signingString };
}

/**
 * AWS delivery-compatible SNS timestamp sanity policy: validates ISO timestamp syntax
 * and rejects absurd future clock-skew while permitting delayed authentic SNS retries.
 */
export function validateSnsTimestampPolicy(timestampStr: string, nowMs = Date.now()): void {
  const parsedMs = new Date(timestampStr).getTime();
  if (!Number.isFinite(parsedMs)) {
    throw createAuthError("SNS Timestamp is not a valid ISO-8601 date", "WEBHOOK_SNS_INVALID_TIMESTAMP");
  }
  if (parsedMs > nowMs + FUTURE_TIMESTAMP_SKEW_MS) {
    throw createAuthError(
      "SNS Timestamp exceeds allowed future clock-skew window",
      "WEBHOOK_SNS_FUTURE_TIMESTAMP"
    );
  }
}

/**
 * Pure constant-time HMAC-SHA256 verification helper supporting hex (`64` chars) or
 * base64 digest strings without length-leaking early exits or zero padding.
 */
export function verifyHmacSha256Signature(
  rawPayload: string,
  providedSignature: string | null | undefined,
  secret: string | null | undefined
): boolean {
  if (
    typeof rawPayload !== "string" ||
    typeof providedSignature !== "string" ||
    typeof secret !== "string"
  ) {
    return false;
  }
  const trimmedSig = providedSignature.trim();
  const trimmedSecret = secret.trim();
  if (trimmedSig.length === 0 || trimmedSecret.length === 0) {
    return false;
  }

  const expectedHex = createHmac("sha256", trimmedSecret).update(rawPayload, "utf8").digest("hex");
  const expectedBase64 = createHmac("sha256", trimmedSecret)
    .update(rawPayload, "utf8")
    .digest("base64");

  const strippedHexSig = trimmedSig.startsWith("sha256=") ? trimmedSig.slice(7) : trimmedSig;
  if (/^[0-9a-fA-F]{64}$/.test(strippedHexSig)) {
    return safeSecretCompare(strippedHexSig.toLowerCase(), expectedHex);
  }
  return safeSecretCompare(trimmedSig, expectedBase64);
}

async function fetchSnsCertificatePemDefault(certUrl: string): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CERT_FETCH_TIMEOUT_MS);

  try {
    const response = await fetch(certUrl, {
      method: "GET",
      redirect: "error",
      signal: controller.signal,
    });

    if (!response.ok) {
      throw createAuthError(
        `Failed to fetch SNS signing certificate (HTTP ${response.status})`,
        "WEBHOOK_SNS_CERT_FETCH_FAILED"
      );
    }

    const declaredLength = response.headers.get("content-length");
    if (declaredLength !== null) {
      const len = Number(declaredLength);
      if (Number.isFinite(len) && len > MAX_CERT_BODY_BYTES) {
        throw createAuthError(
          "SNS signing certificate exceeds maximum allowed size of 64 KB",
          "WEBHOOK_SNS_CERT_OVERSIZE"
        );
      }
    }

    if (!response.body) {
      const buf = Buffer.from(await response.arrayBuffer());
      if (buf.byteLength > MAX_CERT_BODY_BYTES) {
        throw createAuthError(
          "SNS signing certificate exceeds maximum allowed size of 64 KB",
          "WEBHOOK_SNS_CERT_OVERSIZE"
        );
      }
      return buf.toString("utf8");
    }

    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > MAX_CERT_BODY_BYTES) {
          await reader.cancel().catch(() => {});
          throw createAuthError(
            "SNS signing certificate exceeds maximum allowed size of 64 KB",
            "WEBHOOK_SNS_CERT_OVERSIZE"
          );
        }
        chunks.push(value);
      }
    }

    return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString("utf8");
  } catch (err) {
    if (err instanceof DomainServiceError) {
      throw err;
    }
    throw createAuthError(
      "SNS signing certificate fetch failed or aborted safely",
      "WEBHOOK_SNS_CERT_FETCH_FAILED"
    );
  } finally {
    clearTimeout(timer);
  }
}

export class BoundedSnsCertificateCache {
  private readonly entries = new Map<string, SnsCertificateCacheEntry>();

  constructor(
    private readonly maxEntries = CERT_CACHE_MAX_ENTRIES,
    private readonly ttlMs = CERT_CACHE_TTL_MS
  ) {}

  get(url: string, nowMs = Date.now()): X509Certificate | null {
    const entry = this.entries.get(url);
    if (!entry) {
      return null;
    }
    if (nowMs - entry.cachedAtMs >= this.ttlMs) {
      this.entries.delete(url);
      return null;
    }
    // Refresh recency for bounded LRU behavior
    this.entries.delete(url);
    this.entries.set(url, entry);
    return entry.cert;
  }

  set(url: string, cert: X509Certificate, nowMs = Date.now()): void {
    if (this.entries.has(url)) {
      this.entries.delete(url);
    } else if (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey !== undefined) {
        this.entries.delete(oldestKey);
      }
    }
    this.entries.set(url, { cert, cachedAtMs: nowMs });
  }

  size(): number {
    return this.entries.size;
  }
}

function validateAndParseX509Certificate(pemText: string, nowMs: number): X509Certificate {
  if (Buffer.byteLength(pemText, "utf8") > MAX_CERT_BODY_BYTES) {
    throw createAuthError(
      "SNS signing certificate exceeds maximum allowed size of 64 KB",
      "WEBHOOK_SNS_CERT_OVERSIZE"
    );
  }

  let cert: X509Certificate;
  try {
    cert = new X509Certificate(pemText);
  } catch {
    throw createAuthError(
      "SNS signing certificate is not a valid X.509 PEM certificate",
      "WEBHOOK_SNS_INVALID_CERT_PEM"
    );
  }

  const validFromMs = new Date(cert.validFrom).getTime();
  const validToMs = new Date(cert.validTo).getTime();
  if (!Number.isFinite(validFromMs) || !Number.isFinite(validToMs)) {
    throw createAuthError(
      "SNS signing certificate has invalid validity dates",
      "WEBHOOK_SNS_INVALID_CERT_PEM"
    );
  }
  if (nowMs < validFromMs || nowMs > validToMs) {
    throw createAuthError(
      "SNS signing certificate is expired or not yet valid",
      "WEBHOOK_SNS_CERT_EXPIRED"
    );
  }

  return cert;
}

async function verifyAmazonSnsEnvelopeOutsideTx(params: {
  envelope: AmazonSnsEnvelopeInput;
  allowedRegions: readonly string[];
  allowedTopicArns: readonly string[];
  fetchPem: (url: string) => Promise<string>;
  certCache: BoundedSnsCertificateCache;
  nowMs: number;
}): Promise<void> {
  const { envelope, allowedRegions, allowedTopicArns, fetchPem, certCache, nowMs } = params;
  const validatedEnvelope = await validateServiceDto(amazonSnsEnvelopeSchema, envelope);

  const normalizedAllowedRegions = allowedRegions
    .map((r) => r.trim().toLowerCase())
    .filter((r) => r.length > 0);
  const normalizedTopicAllowlist = allowedTopicArns
    .map((t) => t.trim())
    .filter((t) => t.length > 0);

  if (normalizedAllowedRegions.length === 0 || normalizedTopicAllowlist.length === 0) {
    throw createProviderUnavailableError(
      "Amazon SNS webhook verification requires explicit configured allowed regions and TopicArn allowlist",
      "WEBHOOK_PROVIDER_UNCONFIGURED"
    );
  }

  const parsedTopic = parseSnsTopicArn(validatedEnvelope.TopicArn);
  if (!normalizedAllowedRegions.includes(parsedTopic.region.toLowerCase())) {
    throw createAuthError(
      `SNS TopicArn region "${parsedTopic.region}" is not allowed`,
      "WEBHOOK_SNS_DISALLOWED_REGION"
    );
  }
  if (!normalizedTopicAllowlist.includes(validatedEnvelope.TopicArn.trim())) {
    throw createAuthError(
      "SNS TopicArn is not in configured TopicArn allowlist",
      "WEBHOOK_SNS_TOPIC_NOT_ALLOWED"
    );
  }

  const certUrlInfo = validateSnsSigningCertUrl(
    validatedEnvelope.SigningCertURL,
    normalizedAllowedRegions
  );
  if (certUrlInfo.region !== parsedTopic.region.toLowerCase()) {
    throw createAuthError(
      "SNS SigningCertURL region does not match TopicArn region",
      "WEBHOOK_SNS_REGION_MISMATCH"
    );
  }

  validateSnsTimestampPolicy(validatedEnvelope.Timestamp, nowMs);

  const { algorithm, signingString } = buildSnsCanonicalSigningString(
    validatedEnvelope as AmazonSnsEnvelopeInput
  );

  const canonicalCertUrl = certUrlInfo.url.toString();
  let cert = certCache.get(canonicalCertUrl, nowMs);
  if (!cert) {
    const pemText = await fetchPem(canonicalCertUrl);
    cert = validateAndParseX509Certificate(pemText, nowMs);
    certCache.set(canonicalCertUrl, cert, nowMs);
  }

  let signatureValid = false;
  try {
    const verifier = createVerify(algorithm);
    verifier.update(signingString, "utf8");
    verifier.end();
    signatureValid = verifier.verify(cert.publicKey, validatedEnvelope.Signature, "base64");
  } catch {
    signatureValid = false;
  }

  if (!signatureValid) {
    throw createAuthError(
      "Amazon SNS cryptographic signature verification failed",
      "WEBHOOK_SIGNATURE_INVALID"
    );
  }
}

function tryParseJsonObject(raw: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

function extractOptionalStringField(
  obj: Record<string, unknown> | null,
  keys: readonly string[]
): string | null {
  if (!obj) {
    return null;
  }
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === "string" && val.trim().length > 0) {
      return val.trim();
    }
  }
  return null;
}

function readHeaderCaseInsensitive(
  headers: Record<string, unknown> | null | undefined,
  headerName: string
): string | null {
  if (!headers) {
    return null;
  }
  const target = headerName.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target && typeof v === "string" && v.trim().length > 0) {
      return v.trim();
    }
  }
  return null;
}

function buildResolvedDedupKey(params: {
  channel: Channel;
  marketplaceAccountId: string;
  eventType: string;
  externalEventId: string | null;
  receivedUuid: string;
}): string {
  const ch = params.channel.toLowerCase();
  if (params.externalEventId) {
    return `${ch}:${params.marketplaceAccountId}:${params.eventType}:${params.externalEventId}`;
  }
  return `${ch}:${params.marketplaceAccountId}:uuid:${params.receivedUuid}`;
}

function isWebhookUniqueViolation(err: unknown): boolean {
  const details = extractPrismaP2002Details(err);
  if (!details) {
    return false;
  }
  if (details.constraintName) {
    return (
      details.constraintName === "WebhookEvent_dedupKey_key" ||
      details.constraintName === "WebhookEvent_resolved_account_event_key"
    );
  }
  return details.modelName === null || details.modelName === "WebhookEvent";
}

function findExistingWebhookOutsideTx(params: {
  marketplaceAccountId: string | null;
  eventType: string;
  externalEventId: string | null;
  dedupKey: string;
}): Promise<WebhookEvent | null> {
  if (params.marketplaceAccountId && params.externalEventId) {
    return prisma.webhookEvent.findFirst({
      where: {
        OR: [
          { dedupKey: params.dedupKey },
          {
            marketplaceAccountId: params.marketplaceAccountId,
            eventType: params.eventType,
            externalEventId: params.externalEventId,
            resolutionStatus: { not: "UNRESOLVED_NO_DEDUP" },
          },
        ],
      },
    });
  }
  return prisma.webhookEvent.findUnique({
    where: { dedupKey: params.dedupKey },
  });
}

async function persistFailedWebhookOutsideTx(params: {
  workspaceId: string;
  marketplaceAccountId: string;
  tenantContext: TenantContext;
  channel: Channel;
  eventType: string;
  externalEventId: string | null;
  dedupKey: string;
  headersJson: Prisma.InputJsonValue | undefined;
  payloadJson: Prisma.InputJsonValue;
  errorMessage: string;
}): Promise<WebhookEvent> {
  try {
    return await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const failed = await tx.webhookEvent.create({
          data: {
            workspaceId: params.workspaceId,
            marketplaceAccountId: params.marketplaceAccountId,
            channel: params.channel,
            eventType: params.eventType,
            externalEventId: params.externalEventId,
            dedupKey: params.dedupKey,
            resolutionStatus: "FAILED",
            signatureVerified: true,
            ...(params.headersJson !== undefined ? { headersJson: params.headersJson } : {}),
            payloadJson: params.payloadJson,
            errorMessage: params.errorMessage.slice(0, 1000),
            processedAt: null,
          },
        });

        await recordServiceAuditEvent(tx, {
          context: params.tenantContext,
          action: BATCH6_AUDIT_ACTIONS.WEBHOOK_EVENT_FAILED,
          resource: "WebhookEvent",
          resourceId: failed.id,
          metadata: {
            marketplaceAccountId: params.marketplaceAccountId,
            channel: params.channel,
            eventType: params.eventType,
            externalEventId: params.externalEventId,
            errorMessage: failed.errorMessage,
          },
        });

        return failed;
      })
    );
  } catch (err) {
    if (!isWebhookUniqueViolation(err)) {
      throw err;
    }
    const existing = await findExistingWebhookOutsideTx({
      marketplaceAccountId: params.marketplaceAccountId,
      eventType: params.eventType,
      externalEventId: params.externalEventId,
      dedupKey: params.dedupKey,
    });
    if (existing) {
      return existing;
    }
    throw err;
  }
}

/**
 * Acquires deterministic lock hierarchy order (`User FOR SHARE -> MarketplaceAccount FOR SHARE|UPDATE`)
 * before reading owner/account eligibility inside webhook ingestion or failed-event retry transactions.
 */
async function lockAccountHierarchyForWebhookInTx(
  tx: Prisma.TransactionClient,
  marketplaceAccountId: string,
  lockAccountForUpdate: boolean
): Promise<void> {
  await tx.$queryRaw<Array<{ id: string }>>`
    SELECT u."id"
    FROM "MarketplaceAccount" a
    INNER JOIN "Workspace" w ON w."id" = a."workspaceId"
    INNER JOIN "User" u ON u."id" = w."ownerId"
    WHERE a."id" = ${marketplaceAccountId}
    FOR SHARE OF u
  `;

  if (lockAccountForUpdate) {
    await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id"
      FROM "MarketplaceAccount"
      WHERE "id" = ${marketplaceAccountId}
      FOR UPDATE
    `;
  } else {
    await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id"
      FROM "MarketplaceAccount"
      WHERE "id" = ${marketplaceAccountId}
      FOR SHARE
    `;
  }
}

/**
 * Package-internal webhook processor factory allowing unit and integration tests to
 * wire controlled certificate fetchers, SNS policies, SQS provenance verifiers, or
 * private secret resolvers without exposing public bypasses on `@oms/database`.
 */
export function createWebhookServiceInternal(deps: WebhookProcessorDependencies = {}) {
  const certCache = new BoundedSnsCertificateCache();
  const fetchPem = deps.fetchSigningCertificatePem ?? fetchSnsCertificatePemDefault;
  const nowFn = deps.nowFn ?? (() => Date.now());

  async function authenticateIncomingWebhook(
    dto: IngestWebhookInput
  ): Promise<{
    channel: Channel;
    eventType: string;
    externalEventId: string | null;
    externalSellerId: string | null;
    payloadRecord: Record<string, unknown>;
  }> {
    const channel = dto.channel as Channel;

    // 1. Meesho webhooks remain strictly unsupported and unverified.
    if (channel === "MEESHO") {
      throw new DomainValidationError(
        "Meesho webhook ingestion is unsupported until the official Meesho webhook contract is verified",
        "UNSUPPORTED_WEBHOOK_CHANNEL"
      );
    }

    // 2. Flipkart webhook ingestion stays unavailable unless an approved verified contract & private secret resolver exist.
    if (channel === "FLIPKART") {
      if (!deps.flipkartWebhookContractEnabled || typeof deps.flipkartSecretResolver !== "function") {
        throw createProviderUnavailableError(
          "Flipkart webhook adapter is unavailable: no approved webhook secret source or verified webhook signing contract exists in Phase 3.2",
          "FLIPKART_WEBHOOK_ADAPTER_UNAVAILABLE"
        );
      }

      if (typeof dto.rawBody !== "string" || dto.rawBody.length === 0) {
        throw createAuthError(
          "Flipkart webhook requires rawBody for HMAC verification",
          "WEBHOOK_MISSING_RAW_BODY"
        );
      }
      const signature = readHeaderCaseInsensitive(dto.headers, "x-flipkart-signature");
      const sellerFromBody = extractOptionalStringField(
        dto.payloadJson ?? tryParseJsonObject(dto.rawBody),
        ["sellerId", "externalSellerId"]
      );
      const sellerHint = dto.externalSellerId?.trim() || sellerFromBody || null;
      const secret = await deps.flipkartSecretResolver({
        externalSellerId: sellerHint,
        headers: dto.headers ?? null,
      });

      if (!secret || !verifyHmacSha256Signature(dto.rawBody, signature, secret)) {
        throw createAuthError(
          "Flipkart webhook HMAC-SHA256 verification failed",
          "WEBHOOK_SIGNATURE_INVALID"
        );
      }

      const parsedPayload = dto.payloadJson ?? tryParseJsonObject(dto.rawBody) ?? { rawBody: dto.rawBody };
      const eventType =
        dto.eventType?.trim() ||
        extractOptionalStringField(parsedPayload, ["eventType", "type"]) ||
        "FLIPKART_EVENT";
      const externalEventId =
        dto.externalEventId?.trim() ||
        extractOptionalStringField(parsedPayload, ["eventId", "id"]) ||
        null;

      return {
        channel,
        eventType,
        externalEventId,
        externalSellerId: sellerHint,
        payloadRecord: parsedPayload,
      };
    }

    // 3. Amazon SNS / SNS-over-SQS / Direct SQS
    const transport = dto.transport ?? (dto.snsEnvelope ? "SNS_HTTP" : "UNSUPPORTED");

    if (transport === "DIRECT_SQS") {
      if (typeof deps.directSqsProvenanceVerifier !== "function") {
        throw new DomainServiceError(
          "WEBHOOK_AUTH_ERROR",
          "Direct SQS message rejected: trusted AWS SQS IAM delivery provenance is not verified",
          403,
          "DIRECT_SQS_PROVENANCE_UNVERIFIED"
        );
      }
      const sqsProvenanceValid = await deps.directSqsProvenanceVerifier({
        headers: dto.headers ?? null,
        externalEventId: dto.externalEventId ?? null,
        channel,
      });
      if (!sqsProvenanceValid) {
        throw createAuthError(
          "Direct SQS delivery provenance verification failed",
          "DIRECT_SQS_PROVENANCE_UNVERIFIED"
        );
      }
      if (!dto.externalEventId || !dto.payloadJson) {
        throw createAuthError(
          "Direct SQS message requires externalEventId and payloadJson",
          "WEBHOOK_SQS_MALFORMED_MESSAGE"
        );
      }
      const eventType =
        dto.eventType?.trim() ||
        extractOptionalStringField(dto.payloadJson, ["NotificationType", "eventType"]) ||
        "SQS_NOTIFICATION";
      const externalSellerId =
        dto.externalSellerId?.trim() ||
        extractOptionalStringField(dto.payloadJson, ["SellerId", "sellerId", "externalSellerId"]) ||
        null;
      return {
        channel,
        eventType,
        externalEventId: dto.externalEventId.trim(),
        externalSellerId,
        payloadRecord: dto.payloadJson,
      };
    }

    if (transport !== "SNS_HTTP" && transport !== "SNS_SQS") {
      throw createAuthError(
        `Unsupported or unauthenticated transport "${transport}" for Amazon webhook`,
        "WEBHOOK_UNSUPPORTED_TRANSPORT"
      );
    }

    if (!dto.snsEnvelope) {
      throw createAuthError(
        "Amazon SNS webhook requires a signed snsEnvelope",
        "WEBHOOK_SNS_ENVELOPE_REQUIRED"
      );
    }

    await verifyAmazonSnsEnvelopeOutsideTx({
      envelope: dto.snsEnvelope,
      allowedRegions: deps.snsAllowedRegions ?? [],
      allowedTopicArns: deps.snsAllowedTopicArns ?? [],
      fetchPem,
      certCache,
      nowMs: nowFn(),
    });

    const parsedInner = tryParseJsonObject(dto.snsEnvelope.Message);
    const derivedEventType =
      dto.eventType?.trim() ||
      extractOptionalStringField(parsedInner, ["NotificationType", "eventType"]) ||
      dto.snsEnvelope.Type;
    const derivedSellerId =
      dto.externalSellerId?.trim() ||
      extractOptionalStringField(parsedInner, [
        "SellerId",
        "sellerId",
        "MerchantId",
        "externalSellerId",
      ]) ||
      null;

    const canonicalPayload: Record<string, unknown> = {
      snsType: dto.snsEnvelope.Type,
      snsMessageId: dto.snsEnvelope.MessageId,
      snsTopicArn: dto.snsEnvelope.TopicArn,
      snsTimestamp: dto.snsEnvelope.Timestamp,
      message: parsedInner ?? dto.snsEnvelope.Message,
    };

    return {
      channel,
      eventType: derivedEventType,
      externalEventId: dto.snsEnvelope.MessageId.trim(),
      externalSellerId: derivedSellerId,
      payloadRecord: canonicalPayload,
    };
  }

  async function ingestWebhookEvent(input: IngestWebhookInput): Promise<IngestWebhookResult> {
    const dto = await validateServiceDto(ingestWebhookSchema, input);

    // Authenticity MUST pass completely before any database persistence occurs.
    const verified = await authenticateIncomingWebhook(dto as IngestWebhookInput);
    const sanitizedHeaders = sanitizeHeadersForPersistence(dto.headers ?? null);
    const sanitizedPayload = sanitizePayloadForPersistence(verified.payloadRecord);

    // Track single-account identity outside TX so domain failure can persist FAILED outside rolled-back TX
    let resolvedAccountRef: {
      accountId: string;
      workspaceId: string;
      tenantContext: TenantContext;
      dedupKey: string;
    } | null = null;

    try {
      const txResult = await withSerializableRetry(() =>
        prisma.$transaction(async (tx) => {
          const matches = verified.externalSellerId
            ? await tx.marketplaceAccount.findMany({
                where: {
                  channel: verified.channel,
                  externalSellerId: verified.externalSellerId,
                },
                select: { id: true },
                take: 2,
              })
            : [];

          // Unresolved (0) OR Ambiguous (>1) seller resolution MUST halt cleanly with ZERO tenant writes.
          if (matches.length !== 1) {
            const errorMsg =
              matches.length === 0
                ? "Marketplace seller account could not be resolved"
                : "Marketplace seller identifier matched multiple accounts and failed closed";

            const unresolved = await tx.webhookEvent.create({
              data: {
                workspaceId: null,
                marketplaceAccountId: null,
                channel: verified.channel,
                eventType: verified.eventType,
                externalEventId: verified.externalEventId,
                dedupKey: `unmerged:${dto.receivedUuid.trim()}`,
                resolutionStatus: "UNRESOLVED_NO_DEDUP",
                signatureVerified: true,
                ...(sanitizedHeaders !== undefined ? { headersJson: sanitizedHeaders } : {}),
                payloadJson: sanitizedPayload,
                errorMessage: errorMsg,
                processedAt: null,
              },
            });

            return {
              recorded: true as const,
              duplicate: false as const,
              retryRequired: false as const,
              webhookEvent: unresolved,
              syncJob: null,
            };
          }

          const matchedAccountId = matches[0]!.id;
          await lockAccountHierarchyForWebhookInTx(
            tx,
            matchedAccountId,
            dto.enqueueOrderSync === true
          );

          const resolvedCtx = await resolveSystemAccountContextInternal({
            marketplaceAccountId: matchedAccountId,
            tx,
          });
          const dedupKey = buildResolvedDedupKey({
            channel: verified.channel,
            marketplaceAccountId: resolvedCtx.account.id,
            eventType: verified.eventType,
            externalEventId: verified.externalEventId,
            receivedUuid: dto.receivedUuid.trim(),
          });

          resolvedAccountRef = {
            accountId: resolvedCtx.account.id,
            workspaceId: resolvedCtx.account.workspaceId,
            tenantContext: resolvedCtx.tenantContext,
            dedupKey,
          };

          // Any non-operational / outbound-ineligible account (owner suspended, account inactive,
          // non-CONNECTED status, or syncEnabled === false) -> IGNORED with isolated audit and 0 jobs.
          if (
            !resolvedCtx.eligibility.isOperationalForWebhook ||
            !resolvedCtx.eligibility.isEligibleForOutboundSync
          ) {
            const ignoredEvent = await tx.webhookEvent.create({
              data: {
                workspaceId: resolvedCtx.account.workspaceId,
                marketplaceAccountId: resolvedCtx.account.id,
                channel: verified.channel,
                eventType: verified.eventType,
                externalEventId: verified.externalEventId,
                dedupKey,
                resolutionStatus: "IGNORED",
                signatureVerified: true,
                ...(sanitizedHeaders !== undefined ? { headersJson: sanitizedHeaders } : {}),
                payloadJson: sanitizedPayload,
                errorMessage:
                  "Webhook ignored: business owner suspended or account inactive, disconnected, or sync-disabled",
                processedAt: new Date(),
              },
            });

            await recordServiceAuditEvent(tx, {
              context: resolvedCtx.tenantContext,
              action: BATCH6_AUDIT_ACTIONS.WEBHOOK_EVENT_IGNORED,
              resource: "WebhookEvent",
              resourceId: ignoredEvent.id,
              metadata: {
                marketplaceAccountId: resolvedCtx.account.id,
                channel: verified.channel,
                eventType: verified.eventType,
                externalEventId: verified.externalEventId,
                ownerStatus: resolvedCtx.account.ownerStatus,
                accountStatus: resolvedCtx.account.status,
                accountIsActive: resolvedCtx.account.isActive,
                syncEnabled: resolvedCtx.account.syncEnabled,
              },
            });

            return {
              recorded: true as const,
              duplicate: false as const,
              retryRequired: false as const,
              webhookEvent: ignoredEvent,
              syncJob: null,
            };
          }

          // Persist WebhookEvent BEFORE running downstream handlers/job enqueue so duplicate deliveries
          // (including redeliveries of existing FAILED events) immediately collide on WebhookEvent unique indexes.
          const resolvedEvent = await tx.webhookEvent.create({
            data: {
              workspaceId: resolvedCtx.account.workspaceId,
              marketplaceAccountId: resolvedCtx.account.id,
              channel: verified.channel,
              eventType: verified.eventType,
              externalEventId: verified.externalEventId,
              dedupKey,
              resolutionStatus: "RESOLVED",
              signatureVerified: true,
              ...(sanitizedHeaders !== undefined ? { headersJson: sanitizedHeaders } : {}),
              payloadJson: sanitizedPayload,
              errorMessage: null,
              processedAt: new Date(),
            },
          });

          if (deps.onProcessResolvedEventInTx) {
            await deps.onProcessResolvedEventInTx({
              tx,
              tenantContext: resolvedCtx.tenantContext,
              accountId: resolvedCtx.account.id,
              channel: verified.channel,
              eventType: verified.eventType,
              externalEventId: verified.externalEventId,
              payloadJson: verified.payloadRecord,
              isRetry: false,
            });
          }

          let syncJob: MarketplaceSyncJob | null = null;
          if (dto.enqueueOrderSync === true && resolvedCtx.eligibility.isEligibleForOutboundSync) {
            const existingActiveSync = await tx.marketplaceSyncJob.findFirst({
              where: {
                marketplaceAccountId: resolvedCtx.account.id,
                jobType: "ORDER_SYNC",
                status: { in: ["QUEUED", "RUNNING"] },
              },
            });
            if (existingActiveSync) {
              syncJob = existingActiveSync;
            } else {
              syncJob = await enqueueSyncJobInTx(tx, resolvedCtx.tenantContext, {
                workspaceId: resolvedCtx.account.workspaceId,
                marketplaceAccountId: resolvedCtx.account.id,
                jobType: "ORDER_SYNC",
                payloadJson: {
                  trigger: "WEBHOOK",
                  channel: verified.channel,
                  eventType: verified.eventType,
                  externalEventId: verified.externalEventId,
                } as Prisma.JsonValue,
                idempotencyKey: `webhook:${dedupKey}:order_sync`.slice(0, 255),
                maxAttempts: 5,
                hasExplicitScheduledAt: false,
                scheduledAt: new Date(),
              });
            }
          }

          await recordServiceAuditEvent(tx, {
            context: resolvedCtx.tenantContext,
            action: BATCH6_AUDIT_ACTIONS.WEBHOOK_EVENT_RECEIVED,
            resource: "WebhookEvent",
            resourceId: resolvedEvent.id,
            metadata: {
              marketplaceAccountId: resolvedCtx.account.id,
              channel: verified.channel,
              eventType: verified.eventType,
              externalEventId: verified.externalEventId,
              ...(syncJob ? { enqueuedSyncJobId: syncJob.id } : {}),
            },
          });

          return {
            recorded: true as const,
            duplicate: false as const,
            retryRequired: false as const,
            webhookEvent: resolvedEvent,
            syncJob,
          };
        })
      );

      return txResult;
    } catch (err) {
      if (isWebhookUniqueViolation(err) && resolvedAccountRef) {
        const accountRef: {
          accountId: string;
          workspaceId: string;
          dedupKey: string;
        } = resolvedAccountRef;
        const existing = await findExistingWebhookOutsideTx({
          marketplaceAccountId: accountRef.accountId,
          eventType: verified.eventType,
          externalEventId: verified.externalEventId,
          dedupKey: accountRef.dedupKey,
        });

        if (existing) {
          if (
            existing.workspaceId !== accountRef.workspaceId ||
            existing.marketplaceAccountId !== accountRef.accountId ||
            existing.channel !== verified.channel ||
            existing.eventType !== verified.eventType ||
            !areCanonicalValuesEqual(
              existing.payloadJson ?? null,
              sanitizedPayload ?? null
            )
          ) {
            throw new IdempotencyConflictError(
              "WEBHOOK_EVENT",
              "Duplicate webhook deduplication key with mismatched workspace, identity, or payload"
            );
          }

          return {
            recorded: false,
            duplicate: true,
            retryRequired: existing.resolutionStatus === "FAILED",
            webhookEvent: existing,
            syncJob: null,
          };
        }
      }

      if (
        resolvedAccountRef &&
        err instanceof DomainServiceError &&
        err.code !== "WEBHOOK_AUTH_ERROR" &&
        err.code !== "PROVIDER_UNAVAILABLE"
      ) {
        const accountRef: {
          accountId: string;
          workspaceId: string;
          tenantContext: TenantContext;
          dedupKey: string;
        } = resolvedAccountRef;
        const failed = await persistFailedWebhookOutsideTx({
          workspaceId: accountRef.workspaceId,
          marketplaceAccountId: accountRef.accountId,
          tenantContext: accountRef.tenantContext,
          channel: verified.channel,
          eventType: verified.eventType,
          externalEventId: verified.externalEventId,
          dedupKey: accountRef.dedupKey,
          headersJson: sanitizedHeaders,
          payloadJson: sanitizedPayload,
          errorMessage: err.message,
        });

        return {
          recorded: failed.resolutionStatus === "FAILED",
          duplicate: false,
          retryRequired: failed.resolutionStatus === "FAILED",
          webhookEvent: failed,
          syncJob: null,
        };
      }

      translateServiceError(err);
    }
  }

  /**
   * Explicitly retries a persisted `FAILED` webhook event under row-level `FOR UPDATE` lock:
   * - Preserves original event `id`, `dedupKey`, `channel`, `eventType`, `externalEventId`, and `payloadJson`
   * - Never inserts a replacement `WebhookEvent` row
   * - Keeps downstream sync-job mutations, status transition, and retry audit strictly in one transaction
   */
  async function retryFailedWebhookEvent(
    ctx: unknown,
    input: RetryFailedWebhookEventInput
  ): Promise<RetryWebhookEventResult> {
    let adminCtx: PlatformAdminContext | null = null;
    let tenantCtx: TenantContext | null = null;

    if (isPlatformAdminContext(ctx)) {
      adminCtx = assertPlatformAdminContext(ctx);
    } else {
      tenantCtx = requireServiceTenantContext(ctx);
    }

    const dto = await validateServiceDto(retryFailedWebhookEventSchema, input);
    const webhookEventId = dto.webhookEventId.trim();
    const auditContext: PlatformAdminContext | TenantContext = adminCtx ?? assertTenantContext(tenantCtx);

    let capturedOriginalRow: { workspaceId: string | null; marketplaceAccountId: string | null } | null = null;

    try {
      return await withSerializableRetry(() =>
        prisma.$transaction(async (tx) => {
          const preflight = await tx.webhookEvent.findFirst({
            where: { id: webhookEventId },
            select: {
              id: true,
              workspaceId: true,
              marketplaceAccountId: true,
            },
          });

          if (!preflight) {
            throw new DomainNotFoundError("Webhook event not found", "WEBHOOK_EVENT_NOT_FOUND");
          }

          if (tenantCtx) {
            if (!preflight.workspaceId || preflight.workspaceId !== tenantCtx.workspaceId) {
              throw new DomainNotFoundError(
                "Webhook event not found in workspace",
                "WEBHOOK_EVENT_NOT_FOUND"
              );
            }
          }

          if (preflight.marketplaceAccountId) {
            await lockAccountHierarchyForWebhookInTx(
              tx,
              preflight.marketplaceAccountId,
              dto.enqueueOrderSync === true
            );
          }

          const lockedRows = await tx.$queryRaw<WebhookEvent[]>`
            SELECT *
            FROM "WebhookEvent"
            WHERE "id" = ${webhookEventId}
            FOR UPDATE
          `;

          if (lockedRows.length !== 1) {
            throw new DomainNotFoundError("Webhook event not found", "WEBHOOK_EVENT_NOT_FOUND");
          }

          const locked = lockedRows[0]!;
          if (tenantCtx) {
            if (!locked.workspaceId || locked.workspaceId !== tenantCtx.workspaceId) {
              throw new DomainNotFoundError(
                "Webhook event not found in workspace",
                "WEBHOOK_EVENT_NOT_FOUND"
              );
            }
          }

          if (
            locked.marketplaceAccountId &&
            locked.marketplaceAccountId !== preflight.marketplaceAccountId
          ) {
            await lockAccountHierarchyForWebhookInTx(
              tx,
              locked.marketplaceAccountId,
              dto.enqueueOrderSync === true
            );
          }

          if (locked.resolutionStatus === "UNRESOLVED_NO_DEDUP") {
            throw new DomainConflictError(
              "Unresolved webhook events without a bound marketplace account cannot be retried",
              "WEBHOOK_UNRESOLVED_CANNOT_RETRY"
            );
          }

          if (locked.resolutionStatus === "RESOLVED" || locked.resolutionStatus === "IGNORED") {
            return {
              retried: false,
              alreadyProcessed: true,
              webhookEvent: locked,
              syncJob: null,
            };
          }

          if (!locked.signatureVerified) {
            throw new DomainConflictError(
              "Unverified webhook events cannot be retried",
              "WEBHOOK_UNVERIFIED_CANNOT_RETRY"
            );
          }

          if (!locked.workspaceId || !locked.marketplaceAccountId) {
            throw new DomainConflictError(
              "Webhook event lacks required workspace or account linkage for retry",
              "WEBHOOK_INVALID_RETRY_STATE"
            );
          }

          capturedOriginalRow = {
            workspaceId: locked.workspaceId,
            marketplaceAccountId: locked.marketplaceAccountId,
          };

          const resolvedCtx = await resolveSystemAccountContextInternal({
            marketplaceAccountId: locked.marketplaceAccountId,
            tx,
          });
          if (resolvedCtx.account.workspaceId !== locked.workspaceId) {
            throw new DomainConflictError(
              "Webhook event workspace does not match resolved marketplace account",
              "WEBHOOK_TENANT_MISMATCH"
            );
          }

          if (
            !resolvedCtx.eligibility.isOperationalForWebhook ||
            !resolvedCtx.eligibility.isEligibleForOutboundSync
          ) {
            const ignored = await tx.webhookEvent.update({
              where: { id: locked.id },
              data: {
                resolutionStatus: "IGNORED",
                processedAt: new Date(),
                errorMessage:
                  "Webhook retry ignored: business owner suspended or account inactive, disconnected, or sync-disabled",
              },
            });

            await recordServiceAuditEvent(tx, {
              context: auditContext,
              action: BATCH6_AUDIT_ACTIONS.WEBHOOK_EVENT_IGNORED,
              resource: "WebhookEvent",
              resourceId: ignored.id,
              idempotencyKey: dto.idempotencyKey
                ? `webhook_retry:${dto.idempotencyKey}`
                : undefined,
              metadata: {
                targetWorkspaceId: ignored.workspaceId,
                marketplaceAccountId: ignored.marketplaceAccountId,
                originalStatus: "FAILED",
                resultingStatus: "IGNORED",
                ownerStatus: resolvedCtx.account.ownerStatus,
                accountStatus: resolvedCtx.account.status,
                accountIsActive: resolvedCtx.account.isActive,
                syncEnabled: resolvedCtx.account.syncEnabled,
                ...(dto.reason ? { reason: dto.reason } : {}),
              },
            });

            return {
              retried: true,
              alreadyProcessed: false,
              webhookEvent: ignored,
              syncJob: null,
            };
          }

          if (deps.onProcessResolvedEventInTx) {
            const payloadObj =
              typeof locked.payloadJson === "object" &&
              locked.payloadJson !== null &&
              !Array.isArray(locked.payloadJson)
                ? (locked.payloadJson as Record<string, unknown>)
                : {};

            await deps.onProcessResolvedEventInTx({
              tx,
              tenantContext: resolvedCtx.tenantContext,
              accountId: resolvedCtx.account.id,
              channel: locked.channel,
              eventType: locked.eventType,
              externalEventId: locked.externalEventId,
              payloadJson: payloadObj,
              isRetry: true,
            });
          }

          let syncJob: MarketplaceSyncJob | null = null;
          if (dto.enqueueOrderSync === true && resolvedCtx.eligibility.isEligibleForOutboundSync) {
            const existingActive = await tx.marketplaceSyncJob.findFirst({
              where: {
                marketplaceAccountId: resolvedCtx.account.id,
                jobType: "ORDER_SYNC",
                status: { in: ["QUEUED", "RUNNING"] },
              },
            });
            if (existingActive) {
              syncJob = existingActive;
            } else {
              syncJob = await enqueueSyncJobInTx(tx, resolvedCtx.tenantContext, {
                workspaceId: resolvedCtx.account.workspaceId,
                marketplaceAccountId: resolvedCtx.account.id,
                jobType: "ORDER_SYNC",
                payloadJson: {
                  trigger: "WEBHOOK_RETRY",
                  webhookEventId: locked.id,
                  channel: locked.channel,
                  eventType: locked.eventType,
                  externalEventId: locked.externalEventId,
                } as Prisma.JsonValue,
                idempotencyKey: `webhook_retry:${locked.id}:${locked.dedupKey}`.slice(0, 255),
                maxAttempts: 5,
                hasExplicitScheduledAt: false,
                scheduledAt: new Date(),
              });
            }
          }

          const updated = await tx.webhookEvent.update({
            where: { id: locked.id },
            data: {
              resolutionStatus: "RESOLVED",
              processedAt: new Date(),
              errorMessage: null,
            },
          });

          await recordServiceAuditEvent(tx, {
            context: auditContext,
            action: BATCH6_AUDIT_ACTIONS.WEBHOOK_EVENT_RETRIED,
            resource: "WebhookEvent",
            resourceId: updated.id,
            idempotencyKey: dto.idempotencyKey
              ? `webhook_retry:${dto.idempotencyKey}`
              : undefined,
            metadata: {
              targetWorkspaceId: updated.workspaceId,
              marketplaceAccountId: updated.marketplaceAccountId,
              originalStatus: "FAILED",
              resultingStatus: "RESOLVED",
              dedupKey: updated.dedupKey,
              ...(syncJob ? { enqueuedSyncJobId: syncJob.id } : {}),
              ...(dto.reason ? { reason: dto.reason } : {}),
            },
          });

          return {
            retried: true,
            alreadyProcessed: false,
            webhookEvent: updated,
            syncJob,
          };
        })
      );
    } catch (err) {
      if (capturedOriginalRow && err instanceof DomainServiceError) {
        await withSerializableRetry(() =>
          prisma.$transaction(async (tx) => {
            const rows = await tx.$queryRaw<WebhookEvent[]>`
              SELECT *
              FROM "WebhookEvent"
              WHERE "id" = ${webhookEventId}
              FOR UPDATE
            `;
            if (rows.length !== 1 || rows[0]!.resolutionStatus !== "FAILED") {
              return;
            }
            const failedRow = rows[0]!;
            await tx.webhookEvent.update({
              where: { id: failedRow.id },
              data: {
                errorMessage: err.message.slice(0, 1000),
              },
            });

            await recordServiceAuditEvent(tx, {
              context: auditContext,
              action: BATCH6_AUDIT_ACTIONS.WEBHOOK_EVENT_RETRY_FAILED,
              resource: "WebhookEvent",
              resourceId: failedRow.id,
              metadata: {
                targetWorkspaceId: failedRow.workspaceId,
                marketplaceAccountId: failedRow.marketplaceAccountId,
                errorMessage: err.message.slice(0, 500),
                ...(dto.reason ? { reason: dto.reason } : {}),
              },
            });
          })
        );
      }

      translateServiceError(err);
    }
  }

  return {
    ingestWebhookEvent,
    retryFailedWebhookEvent,
  };
}

/**
 * Default production WebhookService processor reading ONLY explicit server config (`env`)
 * with zero unauthenticated fallbacks or unverified provider defaults.
 */
const defaultWebhookService = createWebhookServiceInternal({
  snsAllowedRegions: parseCsvEnvList(process.env.OMS_AWS_SNS_ALLOWED_REGIONS),
  snsAllowedTopicArns: parseCsvEnvList(process.env.OMS_AWS_SNS_ALLOWED_TOPIC_ARNS),
  // Direct SQS provenance verifier & Flipkart secret resolver remain unavailable until verified adapters/Phase 3.3 vault exist.
  flipkartWebhookContractEnabled: false,
});

export async function ingestWebhookEvent(
  input: IngestWebhookInput
): Promise<IngestWebhookResult> {
  return defaultWebhookService.ingestWebhookEvent(input);
}

export async function retryFailedWebhookEvent(
  ctx: unknown,
  input: RetryFailedWebhookEventInput
): Promise<RetryWebhookEventResult> {
  return defaultWebhookService.retryFailedWebhookEvent(ctx, input);
}

export async function getWebhookEventById(
  ctx: unknown,
  webhookEventId: string
): Promise<WebhookEvent> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const id = requireNonEmptyId(webhookEventId, "webhookEventId");

  const event = await prisma.webhookEvent.findFirst({
    where: {
      id,
      workspaceId: tenantCtx.workspaceId,
    },
  });
  if (!event) {
    throw new DomainNotFoundError(
      "Webhook event not found in workspace",
      "WEBHOOK_EVENT_NOT_FOUND"
    );
  }
  return event;
}

export async function listWebhookEvents(
  ctx: unknown,
  options: {
    marketplaceAccountId?: string;
    channel?: Channel;
    limit?: number;
  } = {}
): Promise<WebhookEvent[]> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const accountId =
    options.marketplaceAccountId !== undefined
      ? requireNonEmptyId(options.marketplaceAccountId, "marketplaceAccountId")
      : undefined;
  const take =
    options.limit !== undefined
      ? Math.max(1, Math.min(100, Math.trunc(options.limit)))
      : 50;

  return prisma.webhookEvent.findMany({
    where: {
      workspaceId: tenantCtx.workspaceId,
      ...(accountId ? { marketplaceAccountId: accountId } : {}),
      ...(options.channel ? { channel: options.channel } : {}),
    },
    orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
    take,
  });
}
