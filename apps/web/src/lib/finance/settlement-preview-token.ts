import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";

export interface SettlementPreviewTokenPayload {
  v: 1;
  jti: string;
  actorId: string;
  workspaceId: string;
  marketplaceAccountId: string;
  importProfileId: string;
  profileVersion: number;
  profileConfigHash: string;
  fileSha256: string;
  issuedAt: number;
  expiresAt: number;
}

export class SettlementPreviewTokenError extends Error {
  readonly code:
    | "PREVIEW_TOKEN_CONFIG_ERROR"
    | "PREVIEW_TOKEN_INVALID"
    | "PREVIEW_TOKEN_EXPIRED"
    | "PREVIEW_TOKEN_MISMATCH"
    | "PREVIEW_TOKEN_REUSED";
  readonly status: number;

  constructor(
    code: SettlementPreviewTokenError["code"],
    message: string,
    status = 400
  ) {
    super(message);
    this.name = "SettlementPreviewTokenError";
    this.code = code;
    this.status = status;
  }
}

const DEFAULT_TTL_SECONDS = 15 * 60;
const MAX_CONSUMED_TOKENS = 10_000;
const consumedTokens = new Map<string, number>();

function getSigningSecret(): string {
  const secret = process.env.IMPORT_PREVIEW_SECRET?.trim();
  if (!secret || secret.length < 32) {
    throw new SettlementPreviewTokenError(
      "PREVIEW_TOKEN_CONFIG_ERROR",
      "IMPORT_PREVIEW_SECRET must be configured with at least 32 characters.",
      500
    );
  }
  return secret;
}

function signPayload(encodedPayload: string, secret: string): string {
  return createHmac("sha256", secret)
    .update(`settlement-import-preview-v1:${encodedPayload}`)
    .digest("base64url");
}

function pruneExpiredConsumedTokens(nowSeconds: number): void {
  for (const [jti, expiresAt] of consumedTokens.entries()) {
    if (expiresAt <= nowSeconds) {
      consumedTokens.delete(jti);
    }
  }
  while (consumedTokens.size > MAX_CONSUMED_TOKENS) {
    const oldestKey = consumedTokens.keys().next().value;
    if (oldestKey === undefined) break;
    consumedTokens.delete(oldestKey);
  }
}

export function resetConsumedSettlementPreviewTokensForTests(): void {
  consumedTokens.clear();
}

export function mintSettlementPreviewToken(
  input: {
    actorId: string;
    workspaceId: string;
    marketplaceAccountId: string;
    importProfileId: string;
    profileVersion: number;
    profileConfigHash: string;
    fileSha256: string;
    ttlSeconds?: number;
  },
  nowMs = Date.now()
): string {
  const secret = getSigningSecret();
  const issuedAt = Math.floor(nowMs / 1000);
  const ttl = input.ttlSeconds ?? DEFAULT_TTL_SECONDS;
  const payload: SettlementPreviewTokenPayload = {
    v: 1,
    jti: randomUUID(),
    actorId: input.actorId,
    workspaceId: input.workspaceId,
    marketplaceAccountId: input.marketplaceAccountId,
    importProfileId: input.importProfileId,
    profileVersion: input.profileVersion,
    profileConfigHash: input.profileConfigHash,
    fileSha256: input.fileSha256,
    issuedAt,
    expiresAt: issuedAt + ttl,
  };

  const encodedPayload = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url"
  );
  const signature = signPayload(encodedPayload, secret);
  return `${encodedPayload}.${signature}`;
}

export function verifySettlementPreviewToken(
  token: string,
  expected: {
    actorId: string;
    workspaceId: string;
    marketplaceAccountId: string;
    importProfileId: string;
    fileSha256: string;
  },
  options?: {
    nowMs?: number;
    consume?: boolean;
  }
): SettlementPreviewTokenPayload {
  const secret = getSigningSecret();
  const trimmed = token.trim();
  const parts = trimmed.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new SettlementPreviewTokenError(
      "PREVIEW_TOKEN_INVALID",
      "Malformed settlement preview token."
    );
  }

  const [encodedPayload, signature] = parts;
  const expectedSignature = signPayload(encodedPayload, secret);
  const sigBuf = Buffer.from(signature, "utf8");
  const expectedBuf = Buffer.from(expectedSignature, "utf8");
  if (
    sigBuf.length !== expectedBuf.length ||
    !timingSafeEqual(sigBuf, expectedBuf)
  ) {
    throw new SettlementPreviewTokenError(
      "PREVIEW_TOKEN_INVALID",
      "Invalid settlement preview token signature."
    );
  }

  let payload: SettlementPreviewTokenPayload;
  try {
    payload = JSON.parse(
      Buffer.from(encodedPayload, "base64url").toString("utf8")
    ) as SettlementPreviewTokenPayload;
  } catch {
    throw new SettlementPreviewTokenError(
      "PREVIEW_TOKEN_INVALID",
      "Unreadable settlement preview token payload."
    );
  }

  if (
    !payload ||
    payload.v !== 1 ||
    typeof payload.jti !== "string" ||
    !payload.jti ||
    typeof payload.actorId !== "string" ||
    typeof payload.workspaceId !== "string" ||
    typeof payload.marketplaceAccountId !== "string" ||
    typeof payload.importProfileId !== "string" ||
    typeof payload.profileVersion !== "number" ||
    typeof payload.profileConfigHash !== "string" ||
    typeof payload.fileSha256 !== "string" ||
    typeof payload.expiresAt !== "number"
  ) {
    throw new SettlementPreviewTokenError(
      "PREVIEW_TOKEN_INVALID",
      "Incomplete settlement preview token payload."
    );
  }

  const nowSeconds = Math.floor((options?.nowMs ?? Date.now()) / 1000);
  if (payload.expiresAt <= nowSeconds) {
    throw new SettlementPreviewTokenError(
      "PREVIEW_TOKEN_EXPIRED",
      "Settlement preview token has expired. Please preview the file again."
    );
  }

  if (
    payload.actorId !== expected.actorId ||
    payload.workspaceId !== expected.workspaceId ||
    payload.marketplaceAccountId !== expected.marketplaceAccountId ||
    payload.importProfileId !== expected.importProfileId ||
    payload.fileSha256 !== expected.fileSha256
  ) {
    throw new SettlementPreviewTokenError(
      "PREVIEW_TOKEN_MISMATCH",
      "Settlement preview token does not match the current workspace, account, profile, or file."
    );
  }

  pruneExpiredConsumedTokens(nowSeconds);
  if (consumedTokens.has(payload.jti)) {
    throw new SettlementPreviewTokenError(
      "PREVIEW_TOKEN_REUSED",
      "Settlement preview token has already been consumed. Please preview the file again.",
      409
    );
  }

  if (options?.consume !== false) {
    consumedTokens.set(payload.jti, payload.expiresAt);
  }

  return payload;
}
