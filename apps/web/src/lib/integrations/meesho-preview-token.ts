import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import {
  MEESHO_MANUAL_IMPORT_LIMITS,
  canonicalizeImportOptionsJson,
  type MeeshoColumnMapping,
  type MeeshoImportOptions,
} from "@oms/shared";

export class PreviewTokenError extends Error {
  readonly code: string;

  constructor(message: string, code = "INVALID_PREVIEW_TOKEN") {
    super(message);
    this.name = "PreviewTokenError";
    this.code = code;
  }
}

export interface MeeshoPreviewTokenPayload {
  actorId: string;
  expiresAt: number;
  fileSha256: string;
  importOptionsHash: string;
  issuedAt: number;
  marketplaceAccountId: string;
  profileVersion: number;
  v: 1;
  workspaceId: string;
}

export interface MintMeeshoPreviewTokenInput {
  actorId: string;
  workspaceId: string;
  marketplaceAccountId: string;
  fileSha256: string;
  profileVersion: number;
  importOptionsHash: string;
  nowMs?: number;
  ttlMs?: number;
}

export interface VerifyMeeshoPreviewTokenInput {
  token: string;
  actorId: string;
  workspaceId: string;
  marketplaceAccountId: string;
  fileSha256: string;
  profileVersion: number;
  importOptionsHash: string;
  nowMs?: number;
}

const MIN_SECRET_LENGTH = 32;

function requireImportPreviewSecret(): string {
  const secret = process.env.IMPORT_PREVIEW_SECRET;
  if (!secret || secret.trim().length < MIN_SECRET_LENGTH) {
    throw new PreviewTokenError(
      "IMPORT_PREVIEW_SECRET is missing or does not meet the minimum 32-character requirement.",
      "PREVIEW_SECRET_UNCONFIGURED"
    );
  }
  return secret;
}

function timingSafeCompareStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export function computeImportOptionsHash(
  mappingProfile: MeeshoColumnMapping,
  importOptions: MeeshoImportOptions
): string {
  const canonical = canonicalizeImportOptionsJson(mappingProfile, importOptions);
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

function serializeCanonicalPayload(payload: MeeshoPreviewTokenPayload): string {
  return JSON.stringify({
    actorId: payload.actorId,
    expiresAt: payload.expiresAt,
    fileSha256: payload.fileSha256,
    importOptionsHash: payload.importOptionsHash,
    issuedAt: payload.issuedAt,
    marketplaceAccountId: payload.marketplaceAccountId,
    profileVersion: payload.profileVersion,
    v: 1,
    workspaceId: payload.workspaceId,
  });
}

function signPayloadEncoded(encodedPayload: string, secret: string): string {
  return createHmac("sha256", secret)
    .update(encodedPayload, "utf8")
    .digest("base64url");
}

export function mintMeeshoPreviewToken(
  input: MintMeeshoPreviewTokenInput
): { token: string; payload: MeeshoPreviewTokenPayload } {
  const secret = requireImportPreviewSecret();
  const issuedAt = input.nowMs ?? Date.now();
  const ttlMs = input.ttlMs ?? MEESHO_MANUAL_IMPORT_LIMITS.PREVIEW_TOKEN_TTL_MS;
  const payload: MeeshoPreviewTokenPayload = {
    actorId: input.actorId,
    expiresAt: issuedAt + ttlMs,
    fileSha256: input.fileSha256,
    importOptionsHash: input.importOptionsHash,
    issuedAt,
    marketplaceAccountId: input.marketplaceAccountId,
    profileVersion: input.profileVersion,
    v: 1,
    workspaceId: input.workspaceId,
  };

  const encodedPayload = Buffer.from(
    serializeCanonicalPayload(payload),
    "utf8"
  ).toString("base64url");
  const sig = signPayloadEncoded(encodedPayload, secret);
  return {
    token: `v1.${encodedPayload}.${sig}`,
    payload,
  };
}

export function verifyMeeshoPreviewToken(
  input: VerifyMeeshoPreviewTokenInput
): MeeshoPreviewTokenPayload {
  const secret = requireImportPreviewSecret();
  if (!input.token || typeof input.token !== "string") {
    throw new PreviewTokenError("Preview token is required.", "INVALID_PREVIEW_TOKEN");
  }

  const parts = input.token.split(".");
  if (parts.length !== 3 || parts[0] !== "v1" || !parts[1] || !parts[2]) {
    throw new PreviewTokenError("Malformed preview token.", "INVALID_PREVIEW_TOKEN");
  }

  const [, encodedPayload, providedSig] = parts;
  const expectedSig = signPayloadEncoded(encodedPayload, secret);
  if (!timingSafeCompareStrings(providedSig, expectedSig)) {
    throw new PreviewTokenError(
      "Preview token signature verification failed.",
      "INVALID_PREVIEW_TOKEN"
    );
  }

  let parsed: unknown;
  try {
    const json = Buffer.from(encodedPayload, "base64url").toString("utf8");
    parsed = JSON.parse(json);
  } catch {
    throw new PreviewTokenError("Preview token payload is corrupt.", "INVALID_PREVIEW_TOKEN");
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new PreviewTokenError("Preview token payload is invalid.", "INVALID_PREVIEW_TOKEN");
  }

  const payload = parsed as Partial<MeeshoPreviewTokenPayload>;
  if (
    payload.v !== 1 ||
    typeof payload.actorId !== "string" ||
    typeof payload.workspaceId !== "string" ||
    typeof payload.marketplaceAccountId !== "string" ||
    typeof payload.fileSha256 !== "string" ||
    typeof payload.importOptionsHash !== "string" ||
    typeof payload.profileVersion !== "number" ||
    typeof payload.issuedAt !== "number" ||
    typeof payload.expiresAt !== "number"
  ) {
    throw new PreviewTokenError("Preview token payload is incomplete.", "INVALID_PREVIEW_TOKEN");
  }

  const now = input.nowMs ?? Date.now();
  if (payload.expiresAt <= now) {
    throw new PreviewTokenError(
      "Preview token has expired. Please upload and preview the CSV again.",
      "PREVIEW_TOKEN_EXPIRED"
    );
  }

  if (
    payload.actorId !== input.actorId ||
    payload.workspaceId !== input.workspaceId ||
    payload.marketplaceAccountId !== input.marketplaceAccountId ||
    payload.fileSha256 !== input.fileSha256 ||
    payload.profileVersion !== input.profileVersion ||
    payload.importOptionsHash !== input.importOptionsHash
  ) {
    throw new PreviewTokenError(
      "Preview token does not match the current file, profile version, mapping options, or workspace session.",
      "IMPORT_PREVIEW_MISMATCH"
    );
  }

  return payload as MeeshoPreviewTokenPayload;
}
