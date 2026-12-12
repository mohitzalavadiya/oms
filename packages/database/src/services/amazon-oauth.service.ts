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

export async function initiateAmazonOAuth(
  ctx: TenantContext,
  input: { marketplaceAccountId?: string | null } = {}
): Promise<{ authorizationUrl: string; nonce: string; expiresAt: number }> {
  const tenantCtx = requireServiceTenantContext(ctx);
  if (!tenantCtx.actorId) {
    throw new Error("Actor ID is required for Amazon OAuth");
  }
  const { appId, redirectUri } = getAmazonLwaConfig();
  const { state, payload } = mintAmazonOAuthState({
    actorId: tenantCtx.actorId,
    workspaceId: tenantCtx.workspaceId,
    marketplaceAccountId: input.marketplaceAccountId ?? null,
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
