import { CredentialVaultError } from "./aad";

export const KEY_VERSION_REGEX = /^[A-Za-z0-9_-]{1,32}$/;
const HEX_32_BYTE_REGEX = /^[0-9a-fA-F]{64}$/;
const BASE64_ANY_REGEX = /^[A-Za-z0-9+/_-]+={0,2}$/;

export interface VerifiedCredentialKeyRing {
  readonly activeKeyVersion: string;
  readonly keys: ReadonlyMap<string, Buffer>;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function normalizeKeyVersion(value: unknown, fieldName = "keyVersion"): string {
  if (typeof value !== "string") {
    throw new CredentialVaultError(
      "VAULT_MISCONFIGURED",
      `Credential vault ${fieldName} must be a non-empty string`,
      503
    );
  }
  const trimmed = value.trim();
  if (!KEY_VERSION_REGEX.test(trimmed)) {
    throw new CredentialVaultError(
      "VAULT_MISCONFIGURED",
      `Credential vault ${fieldName} does not match allowed version format`,
      503
    );
  }
  return trimmed;
}

/**
 * Decodes a 256-bit (32-byte) symmetric key from 64-char hex or canonical base64/base64url.
 * Never embeds raw key material in thrown error messages.
 */
export function decodeKeyMaterial(rawKey: unknown, keyVersion: string): Buffer {
  if (typeof rawKey !== "string") {
    throw new CredentialVaultError(
      "VAULT_MISCONFIGURED",
      `Encryption key for version "${keyVersion}" must be a string`,
      503
    );
  }
  const trimmed = rawKey.trim();
  if (trimmed.length === 0) {
    throw new CredentialVaultError(
      "VAULT_MISCONFIGURED",
      `Encryption key for version "${keyVersion}" cannot be empty`,
      503
    );
  }

  if (HEX_32_BYTE_REGEX.test(trimmed)) {
    const buf = Buffer.from(trimmed, "hex");
    if (buf.length !== 32) {
      throw new CredentialVaultError(
        "VAULT_MISCONFIGURED",
        `Encryption key for version "${keyVersion}" must decode to exactly 32 bytes`,
        503
      );
    }
    return buf;
  }

  if (BASE64_ANY_REGEX.test(trimmed)) {
    const standardB64 = trimmed.replace(/-/g, "+").replace(/_/g, "/");
    const paddedB64 =
      standardB64.length % 4 === 0
        ? standardB64
        : standardB64 + "=".repeat(4 - (standardB64.length % 4));
    const buf = Buffer.from(paddedB64, "base64");
    const canonicalStandard = buf.toString("base64");
    const canonicalNoPad = canonicalStandard.replace(/=+$/, "");
    const inputNoPad = standardB64.replace(/=+$/, "");
    if (buf.length !== 32 || canonicalNoPad !== inputNoPad) {
      throw new CredentialVaultError(
        "VAULT_MISCONFIGURED",
        `Encryption key for version "${keyVersion}" must be a valid 32-byte base64 or 64-hex key`,
        503
      );
    }
    return buf;
  }

  throw new CredentialVaultError(
    "VAULT_MISCONFIGURED",
    `Encryption key for version "${keyVersion}" has unsupported encoding or invalid length`,
    503
  );
}

/**
 * Validates an explicit or environment-sourced key ring.
 * Fails closed on missing, empty, malformed, wrong-sized, or inconsistent config.
 */
export function validateCredentialKeyRing(input: {
  activeKeyVersion: unknown;
  rawKeys: unknown;
}): VerifiedCredentialKeyRing {
  const activeKeyVersion = normalizeKeyVersion(
    input.activeKeyVersion,
    "CREDENTIAL_ENCRYPTION_ACTIVE_KEY_VERSION"
  );

  let parsedMap: unknown = input.rawKeys;
  if (typeof parsedMap === "string") {
    const trimmedJson = parsedMap.trim();
    if (trimmedJson.length === 0) {
      throw new CredentialVaultError(
        "VAULT_MISCONFIGURED",
        "CREDENTIAL_ENCRYPTION_KEYS cannot be empty",
        503
      );
    }
    try {
      parsedMap = JSON.parse(trimmedJson);
    } catch {
      throw new CredentialVaultError(
        "VAULT_MISCONFIGURED",
        "CREDENTIAL_ENCRYPTION_KEYS must be valid JSON",
        503
      );
    }
  }

  if (!isPlainRecord(parsedMap)) {
    throw new CredentialVaultError(
      "VAULT_MISCONFIGURED",
      "CREDENTIAL_ENCRYPTION_KEYS must be a JSON object mapping key versions to 32-byte keys",
      503
    );
  }

  const entries = Object.entries(parsedMap);
  if (entries.length === 0) {
    throw new CredentialVaultError(
      "VAULT_MISCONFIGURED",
      "CREDENTIAL_ENCRYPTION_KEYS must contain at least one key version",
      503
    );
  }

  const keys = new Map<string, Buffer>();
  for (const [rawVer, rawKey] of entries) {
    const ver = normalizeKeyVersion(rawVer, "key ring version");
    if (keys.has(ver)) {
      throw new CredentialVaultError(
        "VAULT_MISCONFIGURED",
        `Duplicate normalized key version "${ver}" in CREDENTIAL_ENCRYPTION_KEYS`,
        503
      );
    }
    keys.set(ver, decodeKeyMaterial(rawKey, ver));
  }

  if (!keys.has(activeKeyVersion)) {
    throw new CredentialVaultError(
      "VAULT_MISCONFIGURED",
      `Active key version "${activeKeyVersion}" is missing from CREDENTIAL_ENCRYPTION_KEYS`,
      503
    );
  }

  return Object.freeze({
    activeKeyVersion,
    keys,
  });
}

/**
 * Loads and validates the server-only encryption key ring from environment variables.
 * Fails closed in ALL runtime environments (production, staging, development, test).
 * Zero fallback or hardcoded keys exist.
 */
export function loadCredentialKeyRingFromEnv(
  env: Record<string, string | undefined> = process.env
): VerifiedCredentialKeyRing {
  return validateCredentialKeyRing({
    activeKeyVersion: env.CREDENTIAL_ENCRYPTION_ACTIVE_KEY_VERSION,
    rawKeys: env.CREDENTIAL_ENCRYPTION_KEYS,
  });
}
