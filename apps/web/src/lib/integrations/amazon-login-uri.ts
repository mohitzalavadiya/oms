import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const AMAZON_PENDING_AUTH_COOKIE_NAME = "sellooms_amazon_pending_auth";
export const AMAZON_BROWSER_BIND_COOKIE_NAME = "sellooms_amazon_browser_bind";
export const REGISTERED_AMAZON_REDIRECT_URI =
  "https://app.sellooms.in/api/integrations/amazon/callback";
export const AMAZON_PENDING_AUTH_TTL_SECONDS = 15 * 60;

const ALLOWED_SELLER_CENTRAL_HOST_PATTERN =
  /^sellercentral(-[a-z0-9-]+)?\.amazon\.(in|com|co\.uk|de|fr|it|es|co\.jp|ca|com\.au|sg|ae|sa)$/i;
const SELLING_PARTNER_ID_PATTERN = /^[A-Z0-9_-]{4,64}$/i;
const NONCE_PATTERN = /^[a-f0-9]{32}$/i;

export interface PendingAmazonAuthPayload {
  v: 1;
  jti: string;
  browserBindingHash: string;
  initiatingActorId?: string;
  amazonCallbackUri: string;
  amazonState: string;
  sellingPartnerId: string;
  version?: "beta";
  issuedAt: number;
  expiresAt: number;
}

export type AmazonLoginUriValidationResult =
  | { isAmazonFlow: false }
  | {
      isAmazonFlow: true;
      valid: true;
      params: {
        amazonCallbackUri: string;
        amazonState: string;
        sellingPartnerId: string;
        version?: "beta";
      };
    }
  | {
      isAmazonFlow: true;
      valid: false;
      errorCode: string;
    };

function getPendingCookieSecret(): string {
  const secret = (
    process.env.AMAZON_OAUTH_STATE_SECRET ??
    process.env.IMPORT_PREVIEW_SECRET ??
    ""
  ).trim();
  if (secret.length < 32) {
    throw new Error("AMAZON_OAUTH_STATE_SECRET (min 32 chars) is not configured");
  }
  return secret;
}

export function hashBrowserBindingSecret(secret: string): string {
  return createHash("sha256").update(secret, "utf8").digest("base64url");
}

export function generatePendingBrowserBinding(): {
  browserBindingSecret: string;
  browserBindingHash: string;
} {
  const browserBindingSecret = randomBytes(32).toString("base64url");
  return {
    browserBindingSecret,
    browserBindingHash: hashBrowserBindingSecret(browserBindingSecret),
  };
}

export function verifyPendingBrowserBinding(
  browserBindingSecret: string | undefined | null,
  expectedHash: string
): boolean {
  if (!browserBindingSecret || browserBindingSecret.trim().length < 32 || !expectedHash) {
    return false;
  }
  const actualHash = hashBrowserBindingSecret(browserBindingSecret.trim());
  const actualBuf = Buffer.from(actualHash, "utf8");
  const expectedBuf = Buffer.from(expectedHash, "utf8");
  return actualBuf.length === expectedBuf.length && timingSafeEqual(actualBuf, expectedBuf);
}

export function validateAmazonCallbackUri(rawUri: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUri);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;
  if (parsed.port !== "") return null;
  if (parsed.hash !== "") return null;
  if (!ALLOWED_SELLER_CENTRAL_HOST_PATTERN.test(parsed.hostname)) return null;
  if (!parsed.pathname.startsWith("/apps/authorize/")) return null;
  return parsed.toString();
}

export function validateAmazonLoginUriParams(
  searchParams: Pick<URLSearchParams, "get">
): AmazonLoginUriValidationResult {
  const rawCallback = searchParams.get("amazon_callback_uri");
  const rawState = searchParams.get("amazon_state");
  const rawSellerId = searchParams.get("selling_partner_id");
  const rawVersion = searchParams.get("version");

  const hasAny =
    rawCallback !== null ||
    rawState !== null ||
    rawSellerId !== null ||
    rawVersion !== null;

  if (!hasAny) {
    return { isAmazonFlow: false };
  }

  const amazonCallbackUri = rawCallback ? validateAmazonCallbackUri(rawCallback.trim()) : null;
  if (!amazonCallbackUri) {
    return { isAmazonFlow: true, valid: false, errorCode: "amazon_callback_invalid" };
  }

  const amazonState = (rawState ?? "").trim();
  if (!amazonState || amazonState.length > 1024) {
    return { isAmazonFlow: true, valid: false, errorCode: "amazon_state_invalid" };
  }

  const sellingPartnerId = (rawSellerId ?? "").trim();
  if (!SELLING_PARTNER_ID_PATTERN.test(sellingPartnerId)) {
    return { isAmazonFlow: true, valid: false, errorCode: "amazon_seller_invalid" };
  }

  let version: "beta" | undefined;
  if (rawVersion !== null && rawVersion.trim() !== "") {
    if (rawVersion.trim() !== "beta") {
      return { isAmazonFlow: true, valid: false, errorCode: "amazon_version_invalid" };
    }
    version = "beta";
  }

  return {
    isAmazonFlow: true,
    valid: true,
    params: {
      amazonCallbackUri,
      amazonState,
      sellingPartnerId,
      ...(version ? { version } : {}),
    },
  };
}

export function sealPendingAmazonAuthCookie(
  params: {
    amazonCallbackUri: string;
    amazonState: string;
    sellingPartnerId: string;
    browserBindingHash: string;
    initiatingActorId?: string;
    version?: "beta";
    jti?: string;
  },
  nowMs = Date.now()
): string {
  const secret = getPendingCookieSecret();
  const issuedAt = Math.floor(nowMs / 1000);
  const jti = params.jti ?? randomBytes(16).toString("hex");
  const payload: PendingAmazonAuthPayload = {
    v: 1,
    jti,
    browserBindingHash: params.browserBindingHash,
    ...(params.initiatingActorId ? { initiatingActorId: params.initiatingActorId } : {}),
    amazonCallbackUri: params.amazonCallbackUri,
    amazonState: params.amazonState,
    sellingPartnerId: params.sellingPartnerId,
    ...(params.version === "beta" ? { version: "beta" } : {}),
    issuedAt,
    expiresAt: issuedAt + AMAZON_PENDING_AUTH_TTL_SECONDS,
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = createHmac("sha256", secret)
    .update(`amazon-pending-v1:${encoded}`)
    .digest("base64url");
  return `${encoded}.${sig}`;
}

export function unsealPendingAmazonAuthCookie(
  token: string,
  nowMs = Date.now()
): PendingAmazonAuthPayload | null {
  const parts = token.trim().split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return null;
  }
  let secret: string;
  try {
    secret = getPendingCookieSecret();
  } catch {
    return null;
  }
  const expectedSig = createHmac("sha256", secret)
    .update(`amazon-pending-v1:${parts[0]}`)
    .digest("base64url");
  const actualBuf = Buffer.from(parts[1], "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(
      Buffer.from(parts[0], "base64url").toString("utf8")
    ) as PendingAmazonAuthPayload;
    if (
      parsed.v !== 1 ||
      !NONCE_PATTERN.test(parsed.jti ?? "") ||
      !parsed.browserBindingHash ||
      !validateAmazonCallbackUri(parsed.amazonCallbackUri) ||
      !parsed.amazonState ||
      !SELLING_PARTNER_ID_PATTERN.test(parsed.sellingPartnerId)
    ) {
      return null;
    }
    const nowSec = Math.floor(nowMs / 1000);
    if (parsed.expiresAt <= nowSec) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function buildAmazonCallbackRedirectUrl(
  pending: Pick<PendingAmazonAuthPayload, "amazonCallbackUri" | "amazonState" | "version">,
  appState: string
): string {
  const safeCallback = validateAmazonCallbackUri(pending.amazonCallbackUri);
  if (!safeCallback) {
    throw new Error("Invalid Amazon callback URI");
  }
  const url = new URL(safeCallback);
  url.searchParams.set("amazon_state", pending.amazonState);
  url.searchParams.set("state", appState);
  url.searchParams.set("redirect_uri", REGISTERED_AMAZON_REDIRECT_URI);
  if (pending.version === "beta") {
    url.searchParams.set("version", "beta");
  }
  return url.toString();
}
