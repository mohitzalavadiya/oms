import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { prisma } from "../client";
import {
  createCredentialVault,
  createEnvCredentialCipherProvider,
} from "../security/credential-vault";
import { withSerializableRetry } from "../transactions/retry";
import type { TenantContext } from "../transactions/tenant-context";
import {
  DomainConflictError,
  DomainNotFoundError,
  DomainValidationError,
  ProviderUnavailableError,
  recordServiceAuditEvent,
  requireServiceTenantContext,
  translateServiceError,
} from "./errors";

export const AMAZON_INDIA_MARKETPLACE_ID = "A21TJRUUN4KGV";
export const AMAZON_EU_SP_API_ENDPOINT = "https://sellingpartnerapi-eu.amazon.com";
export const AMAZON_LWA_TOKEN_URL = "https://api.amazon.com/auth/o2/token";
export const AMAZON_SELLER_CENTRAL_CONSENT_URL =
  "https://sellercentral.amazon.in/apps/authorize/consent";

const OAUTH_STATE_TTL_SECONDS = 10 * 60;

export interface AmazonOAuthStatePayload {
  v: 1;
  nonce: string;
  actorId: string;
  workspaceId: string;
  marketplaceAccountId: string | null;
  expectedSellingPartnerId?: string | null;
  issuedAt: number;
  expiresAt: number;
}

function getOAuthStateSecret(): string {
  const secret = (
    process.env.AMAZON_OAUTH_STATE_SECRET ??
    process.env.IMPORT_PREVIEW_SECRET ??
    ""
  ).trim();
  if (secret.length < 32) {
    throw new ProviderUnavailableError(
      "AMAZON_OAUTH_STATE_SECRET (min 32 chars) is not configured",
      "AMAZON_OAUTH_CONFIG_ERROR"
    );
  }
  return secret;
}

function getAmazonLwaConfig(): {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  appId: string;
} {
  const clientId = (process.env.AMAZON_LWA_CLIENT_ID ?? "").trim();
  const clientSecret = (process.env.AMAZON_LWA_CLIENT_SECRET ?? "").trim();
  const redirectUri = (process.env.AMAZON_OAUTH_REDIRECT_URI ?? "").trim();
  const appId = (process.env.AMAZON_SP_API_APP_ID ?? "").trim();
  if (!clientId || !clientSecret || !redirectUri || !appId) {
    throw new ProviderUnavailableError(
      "Amazon SP-API / LWA application credentials are not configured",
      "AMAZON_SP_API_NOT_CONFIGURED"
    );
  }
  return { clientId, clientSecret, redirectUri, appId };
}

export function mintAmazonOAuthState(
  input: {
    actorId: string;
    workspaceId: string;
    marketplaceAccountId?: string | null;
    expectedSellingPartnerId?: string | null;
    ttlSeconds?: number;
  },
  nowMs = Date.now()
): { state: string; payload: AmazonOAuthStatePayload } {
  const secret = getOAuthStateSecret();
  const issuedAt = Math.floor(nowMs / 1000);
  const payload: AmazonOAuthStatePayload = {
    v: 1,
    nonce: randomBytes(16).toString("hex"),
    actorId: input.actorId,
    workspaceId: input.workspaceId,
    marketplaceAccountId: input.marketplaceAccountId ?? null,
    ...(input.expectedSellingPartnerId
      ? { expectedSellingPartnerId: input.expectedSellingPartnerId }
      : {}),
    issuedAt,
    expiresAt: issuedAt + (input.ttlSeconds ?? OAUTH_STATE_TTL_SECONDS),
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = createHmac("sha256", secret)
    .update(`amazon-oauth-v1:${encoded}`)
    .digest("base64url");
  return { state: `${encoded}.${sig}`, payload };
}

export function verifyAmazonOAuthStateSignature(
  state: string,
  expected: { actorId: string; workspaceId: string },
  nowMs = Date.now()
): AmazonOAuthStatePayload {
  const secret = getOAuthStateSecret();
  const parts = state.trim().split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new DomainValidationError("Malformed Amazon OAuth state", "OAUTH_STATE_INVALID");
  }
  const [encoded, sig] = parts;
  const expectedSig = createHmac("sha256", secret)
    .update(`amazon-oauth-v1:${encoded}`)
    .digest("base64url");
  const a = Buffer.from(sig, "utf8");
  const b = Buffer.from(expectedSig, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    throw new DomainValidationError(
      "Invalid Amazon OAuth state signature",
      "OAUTH_STATE_INVALID"
    );
  }

  let payload: AmazonOAuthStatePayload;
  try {
    payload = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8")
    ) as AmazonOAuthStatePayload;
  } catch {
    throw new DomainValidationError(
      "Unreadable Amazon OAuth state payload",
      "OAUTH_STATE_INVALID"
    );
  }

  const nowSec = Math.floor(nowMs / 1000);
  if (payload.expiresAt <= nowSec) {
    throw new DomainConflictError(
      "Amazon OAuth state has expired",
      "OAUTH_STATE_EXPIRED"
    );
  }
  if (
    payload.actorId !== expected.actorId ||
    payload.workspaceId !== expected.workspaceId
  ) {
    throw new DomainConflictError(
      "Amazon OAuth state does not match authenticated actor or workspace",
      "OAUTH_STATE_MISMATCH"
    );
  }
  return payload;
}

export async function consumePendingAmazonAuthNonce(
  ctx: TenantContext,
  input: { pendingNonce: string; sellingPartnerId: string }
): Promise<void> {
  const tenantCtx = requireServiceTenantContext(ctx);
  if (!tenantCtx.actorId) {
    throw new Error("Actor ID is required for Amazon OAuth");
  }
  const nonce = input.pendingNonce.trim();
  if (!/^[a-f0-9]{32}$/i.test(nonce)) {
    throw new DomainValidationError("Invalid pending Amazon authorization nonce", "OAUTH_PENDING_NONCE_INVALID");
  }
  try {
    await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        await recordServiceAuditEvent(tx, {
          context: tenantCtx,
          action: "AMAZON_PENDING_OAUTH_CONSUMED",
          resource: "MarketplaceAccount",
          resourceId: tenantCtx.workspaceId!,
          idempotencyKey: `amz:pending:consume:${nonce}`,
          metadata: {
            pendingNonce: nonce,
            sellingPartnerId: input.sellingPartnerId,
          },
        });
      })
    );
  } catch (err) {
    if (
      err instanceof Error &&
      (err.message.includes("Unique constraint") || err.message.includes("P2002"))
    ) {
      throw new DomainConflictError(
        "Pending Amazon authorization has already been consumed",
        "OAUTH_PENDING_NONCE_REUSED"
      );
    }
    translateServiceError(err);
  }
}

export async function initiateAmazonOAuth(
  ctx: TenantContext,
  input: { marketplaceAccountId?: string | null; expectedSellingPartnerId?: string | null } = {}
): Promise<{ authorizationUrl: string; state: string; nonce: string; expiresAt: number }> {
  const tenantCtx = requireServiceTenantContext(ctx);
  if (!tenantCtx.actorId) {
    throw new Error("Actor ID is required for Amazon OAuth");
  }
  const { appId, redirectUri } = getAmazonLwaConfig();
  const { state, payload } = mintAmazonOAuthState({
    actorId: tenantCtx.actorId,
    workspaceId: tenantCtx.workspaceId,
    marketplaceAccountId: input.marketplaceAccountId ?? null,
    expectedSellingPartnerId: input.expectedSellingPartnerId ?? null,
  });

  await prisma.$transaction(async (tx) => {
    await recordServiceAuditEvent(tx, {
      context: tenantCtx,
      action: "AMAZON_OAUTH_STATE_ISSUED",
      resource: "MarketplaceAccount",
      resourceId: input.marketplaceAccountId || tenantCtx.workspaceId!,
      idempotencyKey: `amz:oauth:issue:${tenantCtx.workspaceId}:${payload.nonce}`,
      metadata: {
        nonce: payload.nonce,
        expiresAt: payload.expiresAt,
      },
    });
  });

  const url = new URL(AMAZON_SELLER_CENTRAL_CONSENT_URL);
  url.searchParams.set("application_id", appId);
  url.searchParams.set("state", state);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("version", "beta");

  return {
    authorizationUrl: url.toString(),
    state,
    nonce: payload.nonce,
    expiresAt: payload.expiresAt,
  };
}

export type FetchLike = typeof globalThis.fetch;

export async function completeAmazonOAuthCallback(
  ctx: TenantContext,
  input: {
    state: string;
    spapiOauthCode: string;
    sellingPartnerId: string;
  },
  fetchFn: FetchLike = globalThis.fetch
): Promise<{ marketplaceAccountId: string; credentialVersion: number }> {
  const tenantCtx = requireServiceTenantContext(ctx);
  if (!tenantCtx.actorId) {
    throw new Error("Actor ID is required for Amazon OAuth");
  }
  const payload = verifyAmazonOAuthStateSignature(input.state, {
    actorId: tenantCtx.actorId,
    workspaceId: tenantCtx.workspaceId,
  });
  if (
    payload.expectedSellingPartnerId &&
    input.sellingPartnerId.trim() !== payload.expectedSellingPartnerId
  ) {
    throw new DomainConflictError(
      "Amazon selling_partner_id does not match pending authorization",
      "OAUTH_SELLER_MISMATCH"
    );
  }
  const { clientId, clientSecret, redirectUri } = getAmazonLwaConfig();
  const vault = createCredentialVault(createEnvCredentialCipherProvider());

  // Durable one-time state consumption in PostgreSQL before exchanging code
  try {
    await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        await recordServiceAuditEvent(tx, {
          context: tenantCtx,
          action: "AMAZON_OAUTH_STATE_CONSUMED",
          resource: "MarketplaceAccount",
          resourceId: payload.marketplaceAccountId || tenantCtx.workspaceId!,
          idempotencyKey: `amz:oauth:consume:${tenantCtx.workspaceId}:${payload.nonce}`,
          metadata: {
            nonce: payload.nonce,
            sellingPartnerId: input.sellingPartnerId,
          },
        });
      })
    );
  } catch (err) {
    if (
      err instanceof Error &&
      (err.message.includes("Unique constraint") || err.message.includes("P2002"))
    ) {
      throw new DomainConflictError(
        "Amazon OAuth state has already been consumed",
        "OAUTH_STATE_REUSED"
      );
    }
    translateServiceError(err);
  }

  const tokenRes = await fetchFn(AMAZON_LWA_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: input.spapiOauthCode,
      redirect_uri: redirectUri,
      client_id: clientId,
      client_secret: clientSecret,
    }).toString(),
  });
  if (!tokenRes.ok) {
    throw new ProviderUnavailableError(
      `Amazon LWA authorization_code exchange failed with status ${tokenRes.status}`,
      "AMAZON_LWA_EXCHANGE_FAILED"
    );
  }
  const tokenJson = (await tokenRes.json()) as {
    refresh_token?: string;
    access_token?: string;
  };
  if (!tokenJson.refresh_token) {
    throw new ProviderUnavailableError(
      "Amazon LWA response did not include a refresh_token",
      "AMAZON_LWA_MISSING_REFRESH_TOKEN"
    );
  }

  try {
    return await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const account = await tx.marketplaceAccount.upsert({
          where: {
            workspaceId_channel_externalSellerId: {
              workspaceId: tenantCtx.workspaceId,
              channel: "AMAZON",
              externalSellerId: input.sellingPartnerId,
            },
          },
          create: {
            workspaceId: tenantCtx.workspaceId,
            channel: "AMAZON",
            externalSellerId: input.sellingPartnerId,
            displayName: `Amazon India (${input.sellingPartnerId})`,
            status: "CONNECTED",
          },
          update: {
            status: "CONNECTED",
          },
        });

        if (
          payload.marketplaceAccountId &&
          account.id !== payload.marketplaceAccountId
        ) {
          throw new DomainConflictError(
            "Amazon OAuth state marketplaceAccountId does not match the resolved MarketplaceAccount",
            "OAUTH_ACCOUNT_MISMATCH"
          );
        }

        const latest = await tx.marketplaceCredential.findFirst({
          where: {
            workspaceId: tenantCtx.workspaceId,
            marketplaceAccountId: account.id,
          },
          orderBy: { version: "desc" },
        });
        const nextVersion = (latest?.version ?? 0) + 1;

        if (latest) {
          await tx.marketplaceCredential.updateMany({
            where: {
              workspaceId: tenantCtx.workspaceId,
              marketplaceAccountId: account.id,
              isActive: true,
            },
            data: { isActive: false, rotatedAt: new Date() },
          });
        }

        const sealed = vault.encryptForCredential({
          workspaceId: tenantCtx.workspaceId,
          marketplaceAccountId: account.id,
          credentialVersion: nextVersion,
          payload: {
            refreshToken: tokenJson.refresh_token,
            sellingPartnerId: input.sellingPartnerId,
            marketplaceId: AMAZON_INDIA_MARKETPLACE_ID,
          },
        });

        await tx.marketplaceCredential.create({
          data: {
            workspaceId: tenantCtx.workspaceId,
            marketplaceAccountId: account.id,
            version: nextVersion,
            encryptedPayload: sealed.encryptedPayload,
            keyVersion: sealed.keyVersion,
            isActive: true,
          },
        });

        await recordServiceAuditEvent(tx, {
          context: tenantCtx,
          action: "AMAZON_OAUTH_CONNECTED",
          resource: "MarketplaceAccount",
          resourceId: account.id,
          idempotencyKey: `amz:oauth:conn:${tenantCtx.workspaceId}:${payload.nonce}`,
          metadata: {
            sellingPartnerId: input.sellingPartnerId,
            marketplaceId: AMAZON_INDIA_MARKETPLACE_ID,
            credentialVersion: nextVersion,
          },
        });

        return {
          marketplaceAccountId: account.id,
          credentialVersion: nextVersion,
        };
      })
    );
  } catch (err) {
    translateServiceError(err);
  }
}

export async function verifyAmazonConnection(
  ctx: TenantContext,
  input: { marketplaceAccountId: string },
  fetchFn: FetchLike = globalThis.fetch
): Promise<{ connected: boolean; marketplaceIds: string[] }> {
  const tenantCtx = requireServiceTenantContext(ctx);
  const { clientId, clientSecret } = getAmazonLwaConfig();
  const vault = createCredentialVault(createEnvCredentialCipherProvider());

  const cred = await prisma.marketplaceCredential.findFirst({
    where: {
      workspaceId: tenantCtx.workspaceId,
      marketplaceAccountId: input.marketplaceAccountId,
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

  const unsealed = vault.decryptCredentialRow({
    workspaceId: tenantCtx.workspaceId,
    marketplaceAccountId: input.marketplaceAccountId,
    version: cred.version,
    keyVersion: cred.keyVersion,
    encryptedPayload: cred.encryptedPayload,
  }) as { refreshToken: string };

  const tokenRes = await fetchFn(AMAZON_LWA_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: unsealed.refreshToken,
      client_id: clientId,
      client_secret: clientSecret,
    }).toString(),
  });
  if (!tokenRes.ok) {
    if (tokenRes.status === 400 || tokenRes.status === 401) {
      throw new DomainConflictError(
        "Amazon LWA refresh token was rejected or revoked; re-authorization required",
        "REAUTH_REQUIRED"
      );
    }
    throw new ProviderUnavailableError(
      `Amazon LWA refresh failed with status ${tokenRes.status}`,
      "AMAZON_LWA_REFRESH_FAILED"
    );
  }

  const { access_token: accessToken } = (await tokenRes.json()) as {
    access_token?: string;
  };
  if (!accessToken) {
    throw new ProviderUnavailableError(
      "Amazon LWA refresh did not return an access_token",
      "AMAZON_LWA_MISSING_ACCESS_TOKEN"
    );
  }

  const spRes = await fetchFn(
    `${AMAZON_EU_SP_API_ENDPOINT}/sellers/v1/marketplaceParticipations`,
    {
      method: "GET",
      headers: {
        "x-amz-access-token": accessToken,
      },
    }
  );
  if (spRes.status === 429) {
    throw new ProviderUnavailableError(
      "Amazon SP-API rate limit exceeded (429)",
      "AMAZON_SP_API_THROTTLED"
    );
  }
  if (!spRes.ok) {
    throw new ProviderUnavailableError(
      `Amazon SP-API verification failed with status ${spRes.status}`,
      "AMAZON_SP_API_VERIFICATION_FAILED"
    );
  }

  const body = (await spRes.json()) as {
    payload?: Array<{ marketplace?: { id?: string } }>;
  };
  const marketplaceIds = (body.payload ?? [])
    .map((p) => p.marketplace?.id)
    .filter((id): id is string => typeof id === "string" && id.length > 0);

  return {
    connected: true,
    marketplaceIds,
  };
}

export class RetryableAmazonTokenRefreshError extends ProviderUnavailableError {
  readonly retryAfterMs?: number;

  constructor(
    message: string,
    reason = "AMAZON_LWA_REFRESH_FAILED",
    retryAfterMs?: number
  ) {
    super(message, reason);
    this.name = "RetryableAmazonTokenRefreshError";
    this.retryAfterMs = retryAfterMs;
  }
}

export class PermanentAmazonTokenRefreshError extends Error {
  readonly code: string;

  constructor(message: string, code = "AMAZON_LWA_PERMANENT_ERROR") {
    super(message);
    this.name = "PermanentAmazonTokenRefreshError";
    this.code = code;
  }
}

export type ClassifiedAmazonLwaFailure =
  | {
      readonly kind: "RETRYABLE";
      readonly retryAfterMs?: number;
      readonly reason: string;
      readonly message: string;
    }
  | {
      readonly kind: "REAUTH_REQUIRED";
      readonly message: string;
    }
  | {
      readonly kind: "PERMANENT";
      readonly code: string;
      readonly message: string;
    };

/**
 * Classifies non-OK Amazon LWA token-endpoint responses using ONLY the bounded
 * OAuth `error` code (never logging or propagating raw response bodies or
 * `error_description`). Distinguishes `invalid_grant` (seller reauth) from
 * `invalid_client` / `unauthorized_client` / `invalid_request` (app/protocol).
 */
export async function classifyAmazonLwaErrorResponse(
  res: Pick<Response, "status" | "headers" | "json">
): Promise<ClassifiedAmazonLwaFailure> {
  if (res.status === 429 || res.status >= 500) {
    const retryAfterMs = parseLwaRetryAfterMs(res.headers.get("retry-after"));
    return {
      kind: "RETRYABLE",
      retryAfterMs,
      reason: res.status === 429 ? "AMAZON_LWA_RATE_LIMITED" : "AMAZON_LWA_REFRESH_FAILED",
      message: `Amazon LWA token refresh failed with status ${res.status}`,
    };
  }

  let errorCode: string | null = null;
  try {
    const body = (await res.json()) as { error?: unknown } | null;
    if (body && typeof body.error === "string") {
      const candidate = body.error.trim().toLowerCase();
      if (/^[a-z0-9_]{1,40}$/.test(candidate)) {
        errorCode = candidate;
      }
    }
  } catch {
    errorCode = null;
  }

  if ((res.status === 400 || res.status === 401) && errorCode === "invalid_grant") {
    return {
      kind: "REAUTH_REQUIRED",
      message:
        "Amazon LWA refresh token was rejected or revoked (invalid_grant); re-authorization required",
    };
  }

  if (errorCode === "invalid_client") {
    return {
      kind: "PERMANENT",
      code: "AMAZON_LWA_INVALID_CLIENT",
      message: "Amazon LWA application credential error (invalid_client)",
    };
  }

  if (errorCode === "unauthorized_client") {
    return {
      kind: "PERMANENT",
      code: "AMAZON_LWA_UNAUTHORIZED_CLIENT",
      message: "Amazon LWA application authorization error (unauthorized_client)",
    };
  }

  if (errorCode === "invalid_request") {
    return {
      kind: "PERMANENT",
      code: "AMAZON_LWA_INVALID_REQUEST",
      message: "Amazon LWA rejected request parameters (invalid_request)",
    };
  }

  if (errorCode) {
    return {
      kind: "PERMANENT",
      code: "AMAZON_LWA_OAUTH_ERROR",
      message: `Amazon LWA token endpoint returned error (${errorCode})`,
    };
  }

  return {
    kind: "PERMANENT",
    code: "AMAZON_LWA_MALFORMED_ERROR_RESPONSE",
    message: `Amazon LWA token endpoint rejected request with status ${res.status} and missing or malformed error code`,
  };
}

function parseLwaRetryAfterMs(headerValue: string | null): number | undefined {
  if (!headerValue) {
    return undefined;
  }
  const numeric = Number(headerValue);
  if (Number.isFinite(numeric) && numeric >= 0) {
    return Math.round(numeric * 1000);
  }
  const dateMs = Date.parse(headerValue);
  if (Number.isFinite(dateMs)) {
    return Math.max(0, dateMs - Date.now());
  }
  return undefined;
}

export interface RefreshAmazonAccountTokenInput {
  readonly marketplaceAccountId: string;
  readonly signal?: AbortSignal;
}

export interface RefreshAmazonAccountTokenDependencies {
  readonly fetchFn?: FetchLike;
  readonly prismaClient?: Pick<typeof prisma, "marketplaceAccount" | "marketplaceCredential">;
  readonly decryptCredentialRow?: (row: {
    workspaceId: string;
    marketplaceAccountId: string;
    version: number;
    keyVersion: string;
    encryptedPayload: string;
  }) => Record<string, unknown>;
  readonly getClientCredentials?: () => { clientId: string; clientSecret: string };
}

/**
 * Worker-facing Amazon LWA token refresh executor.
 * Decrypts the active encrypted credential via Credential Vault, performs an LWA
 * `refresh_token` exchange, distinguishes permanent revocation (`REAUTH_REQUIRED`)
 * from transient 429/5xx/network failures, and returns ONLY non-secret / vault-ready
 * payload without logging tokens or client secrets.
 */
export async function refreshAmazonAccountTokenForWorker(
  ctx: TenantContext,
  input: RefreshAmazonAccountTokenInput,
  deps: RefreshAmazonAccountTokenDependencies = {}
): Promise<{
  readonly payload: Record<string, unknown>;
  readonly expiresAt: Date | null;
}> {
  const tenantCtx = requireServiceTenantContext(ctx);
  if (!input?.marketplaceAccountId || typeof input.marketplaceAccountId !== "string") {
    throw new DomainValidationError("marketplaceAccountId is required");
  }
  if (input.signal?.aborted) {
    throw new DomainConflictError(
      "Amazon token refresh aborted due to lease loss or shutdown",
      "SYNC_JOB_LEASE_LOST"
    );
  }

  const db = deps.prismaClient ?? prisma;
  const account = await db.marketplaceAccount.findFirst({
    where: {
      workspaceId: tenantCtx.workspaceId,
      id: input.marketplaceAccountId,
      channel: "AMAZON",
    },
    select: {
      id: true,
      status: true,
      externalSellerId: true,
    },
  });

  if (!account) {
    throw new DomainNotFoundError(
      "Amazon MarketplaceAccount not found in workspace",
      "AMAZON_ACCOUNT_NOT_FOUND"
    );
  }
  if (account.status === "DISCONNECTED") {
    throw new DomainConflictError(
      "Amazon MarketplaceAccount is DISCONNECTED",
      "AMAZON_ACCOUNT_NOT_CONNECTED"
    );
  }
  if (account.status !== "CONNECTED") {
    throw new DomainConflictError(
      `Amazon account status "${account.status}" requires re-authorization`,
      "REAUTH_REQUIRED"
    );
  }

  const cred = await db.marketplaceCredential.findFirst({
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

  const decryptFn =
    deps.decryptCredentialRow ??
    ((row) =>
      createCredentialVault(createEnvCredentialCipherProvider()).decryptCredentialRow(row));
  const unsealed = decryptFn({
    workspaceId: tenantCtx.workspaceId,
    marketplaceAccountId: account.id,
    version: cred.version,
    keyVersion: cred.keyVersion,
    encryptedPayload: cred.encryptedPayload,
  }) as {
    refreshToken?: unknown;
    sellingPartnerId?: unknown;
    marketplaceId?: unknown;
  };

  if (typeof unsealed?.refreshToken !== "string" || unsealed.refreshToken.trim().length === 0) {
    throw new DomainValidationError("Amazon credential payload is missing refreshToken");
  }

  const getClientCreds =
    deps.getClientCredentials ??
    (() => {
      const clientId = (process.env.AMAZON_LWA_CLIENT_ID ?? "").trim();
      const clientSecret = (process.env.AMAZON_LWA_CLIENT_SECRET ?? "").trim();
      if (!clientId || !clientSecret) {
        throw new ProviderUnavailableError(
          "Amazon LWA client credentials are not configured",
          "AMAZON_LWA_NOT_CONFIGURED"
        );
      }
      return { clientId, clientSecret };
    });
  const { clientId, clientSecret } = getClientCreds();
  const fetchFn = deps.fetchFn ?? globalThis.fetch;

  let res: Awaited<ReturnType<FetchLike>>;
  try {
    res = await fetchFn(AMAZON_LWA_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: unsealed.refreshToken,
        client_id: clientId,
        client_secret: clientSecret,
      }).toString(),
      signal: input.signal,
    });
  } catch (err) {
    if (input.signal?.aborted) {
      throw new DomainConflictError(
        "Amazon token refresh aborted due to lease loss or shutdown",
        "SYNC_JOB_LEASE_LOST"
      );
    }
    throw new RetryableAmazonTokenRefreshError(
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
      throw new RetryableAmazonTokenRefreshError(
        classified.message,
        classified.reason,
        classified.retryAfterMs
      );
    }
    throw new PermanentAmazonTokenRefreshError(classified.message, classified.code);
  }

  let tokenJson: {
    access_token?: unknown;
    refresh_token?: unknown;
    expires_in?: unknown;
  };
  try {
    tokenJson = (await res.json()) as typeof tokenJson;
  } catch {
    throw new RetryableAmazonTokenRefreshError(
      "Amazon LWA token response contained invalid JSON",
      "AMAZON_LWA_INVALID_RESPONSE"
    );
  }

  if (typeof tokenJson?.access_token !== "string" || tokenJson.access_token.trim().length === 0) {
    throw new RetryableAmazonTokenRefreshError(
      "Amazon LWA token response did not include access_token",
      "AMAZON_LWA_MISSING_ACCESS_TOKEN"
    );
  }

  const nextRefreshToken =
    typeof tokenJson.refresh_token === "string" && tokenJson.refresh_token.trim().length > 0
      ? tokenJson.refresh_token
      : unsealed.refreshToken;

  const expiresInSec =
    typeof tokenJson.expires_in === "number" &&
    Number.isFinite(tokenJson.expires_in) &&
    tokenJson.expires_in > 0
      ? tokenJson.expires_in
      : null;

  return {
    payload: {
      refreshToken: nextRefreshToken,
      sellingPartnerId:
        typeof unsealed.sellingPartnerId === "string" && unsealed.sellingPartnerId.length > 0
          ? unsealed.sellingPartnerId
          : account.externalSellerId,
      marketplaceId:
        typeof unsealed.marketplaceId === "string" && unsealed.marketplaceId.length > 0
          ? unsealed.marketplaceId
          : AMAZON_INDIA_MARKETPLACE_ID,
      lastVerifiedAt: new Date().toISOString(),
    },
    expiresAt: expiresInSec !== null ? new Date(Date.now() + expiresInSec * 1000) : null,
  };
}
