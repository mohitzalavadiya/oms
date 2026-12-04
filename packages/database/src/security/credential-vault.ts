import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { buildCredentialAadBytes, CredentialVaultError } from "./aad";
import {
  loadCredentialKeyRingFromEnv,
  normalizeKeyVersion,
  type VerifiedCredentialKeyRing,
} from "./key-ring";

export const AES_256_GCM_IV_BYTES = 12;
export const AES_256_GCM_TAG_BYTES = 16;

export interface CredentialEnvelopeV1 {
  readonly v: 1;
  readonly provider: "env-aes-256-gcm";
  readonly alg: "AES-256-GCM";
  readonly kid: string;
  readonly iv: string;
  readonly tag: string;
  readonly ct: string;
}

export interface CredentialEnvelopeV2 {
  readonly v: 2;
  readonly provider: string;
  readonly alg: string;
  readonly kid: string;
  readonly edek: string;
  readonly iv: string;
  readonly tag: string;
  readonly ct: string;
}

/** Synchronous CPU-only local AES-256-GCM contract (safe inside short $transaction). */
export interface LocalCredentialCipherProvider {
  readonly mode: "SYNC_LOCAL";
  readonly providerId: "env-aes-256-gcm";
  readonly activeKeyVersion: string;
  hasKeyVersion(keyVersion: string): boolean;
  encryptSync(plaintext: Buffer, aad: Buffer): CredentialEnvelopeV1;
  decryptSync(envelope: CredentialEnvelopeV1, aad: Buffer): Buffer;
}

/** Future asynchronous external KMS contract (STRICTLY prohibited inside $transaction). */
export interface RemoteKmsCipherProvider {
  readonly mode: "ASYNC_REMOTE_KMS";
  readonly providerId: string;
  readonly activeKeyVersion: string;
  hasKeyVersion(keyVersion: string): boolean;
  encryptAsync(plaintext: Buffer, aad: Buffer): Promise<CredentialEnvelopeV2>;
  decryptAsync(envelope: CredentialEnvelopeV2, aad: Buffer): Promise<Buffer>;
}

const ALLOWED_ENVELOPE_V1_KEYS = new Set(["v", "provider", "alg", "kid", "iv", "tag", "ct"]);
const BASE64URL_REGEX = /^[A-Za-z0-9_-]+$/;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function decodeBase64UrlStrict(
  value: unknown,
  fieldName: string,
  expectedBytes?: number
): Buffer {
  if (typeof value !== "string" || value.length === 0 || !BASE64URL_REGEX.test(value)) {
    throw new CredentialVaultError(
      "VAULT_INVALID_ENVELOPE",
      `Credential envelope field "${fieldName}" must be a non-empty base64url string`,
      500
    );
  }
  const buf = Buffer.from(value, "base64url");
  if (buf.toString("base64url") !== value) {
    throw new CredentialVaultError(
      "VAULT_INVALID_ENVELOPE",
      `Credential envelope field "${fieldName}" is not canonical base64url`,
      500
    );
  }
  if (expectedBytes !== undefined && buf.length !== expectedBytes) {
    throw new CredentialVaultError(
      "VAULT_INVALID_ENVELOPE",
      `Credential envelope field "${fieldName}" must decode to ${expectedBytes} bytes`,
      500
    );
  }
  if (buf.length === 0) {
    throw new CredentialVaultError(
      "VAULT_INVALID_ENVELOPE",
      `Credential envelope field "${fieldName}" cannot decode to zero bytes`,
      500
    );
  }
  return buf;
}

export function parseCredentialEnvelopeV1(raw: string): CredentialEnvelopeV1 {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    throw new CredentialVaultError(
      "VAULT_INVALID_ENVELOPE",
      "Encrypted credential payload must be a non-empty string",
      500
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new CredentialVaultError(
      "VAULT_INVALID_ENVELOPE",
      "Encrypted credential payload is not valid JSON",
      500
    );
  }

  if (!isPlainRecord(parsed)) {
    throw new CredentialVaultError(
      "VAULT_INVALID_ENVELOPE",
      "Encrypted credential envelope must be a plain JSON object",
      500
    );
  }

  const keys = Object.keys(parsed);
  if (
    keys.length !== ALLOWED_ENVELOPE_V1_KEYS.size ||
    keys.some((k) => !ALLOWED_ENVELOPE_V1_KEYS.has(k))
  ) {
    throw new CredentialVaultError(
      "VAULT_INVALID_ENVELOPE",
      "Encrypted credential envelope contains unexpected or missing fields",
      500
    );
  }

  if (parsed.v !== 1 || parsed.provider !== "env-aes-256-gcm" || parsed.alg !== "AES-256-GCM") {
    throw new CredentialVaultError(
      "VAULT_INVALID_ENVELOPE",
      "Unsupported credential envelope version, provider, or algorithm",
      500
    );
  }

  const kid = normalizeKeyVersion(parsed.kid, "envelope.kid");
  decodeBase64UrlStrict(parsed.iv, "iv", AES_256_GCM_IV_BYTES);
  decodeBase64UrlStrict(parsed.tag, "tag", AES_256_GCM_TAG_BYTES);
  decodeBase64UrlStrict(parsed.ct, "ct");

  return {
    v: 1,
    provider: "env-aes-256-gcm",
    alg: "AES-256-GCM",
    kid,
    iv: parsed.iv as string,
    tag: parsed.tag as string,
    ct: parsed.ct as string,
  };
}

export function createLocalCredentialCipherProvider(
  keyRing: VerifiedCredentialKeyRing
): LocalCredentialCipherProvider {
  return {
    mode: "SYNC_LOCAL",
    providerId: "env-aes-256-gcm",
    activeKeyVersion: keyRing.activeKeyVersion,

    hasKeyVersion(keyVersion: string): boolean {
      return keyRing.keys.has(keyVersion);
    },

    encryptSync(plaintext: Buffer, aad: Buffer): CredentialEnvelopeV1 {
      if (!Buffer.isBuffer(plaintext) || plaintext.length === 0) {
        throw new CredentialVaultError(
          "VAULT_INVALID_PLAINTEXT",
          "Plaintext credential buffer cannot be empty",
          400
        );
      }
      if (!Buffer.isBuffer(aad) || aad.length === 0) {
        throw new CredentialVaultError(
          "VAULT_INVALID_AAD",
          "Canonical AAD buffer cannot be empty",
          400
        );
      }

      const activeKey = keyRing.keys.get(keyRing.activeKeyVersion);
      if (!activeKey) {
        throw new CredentialVaultError(
          "VAULT_UNKNOWN_KEY_VERSION",
          `Active encryption key version "${keyRing.activeKeyVersion}" is unavailable`,
          503
        );
      }

      const iv = randomBytes(AES_256_GCM_IV_BYTES);
      const cipher = createCipheriv("aes-256-gcm", activeKey, iv);
      cipher.setAAD(aad);
      const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      const tag = cipher.getAuthTag();

      return {
        v: 1,
        provider: "env-aes-256-gcm",
        alg: "AES-256-GCM",
        kid: keyRing.activeKeyVersion,
        iv: iv.toString("base64url"),
        tag: tag.toString("base64url"),
        ct: ciphertext.toString("base64url"),
      };
    },

    decryptSync(envelope: CredentialEnvelopeV1, aad: Buffer): Buffer {
      if (!Buffer.isBuffer(aad) || aad.length === 0) {
        throw new CredentialVaultError(
          "VAULT_INVALID_AAD",
          "Canonical AAD buffer cannot be empty",
          400
        );
      }

      const key = keyRing.keys.get(envelope.kid);
      if (!key) {
        throw new CredentialVaultError(
          "VAULT_UNKNOWN_KEY_VERSION",
          `Encryption key version "${envelope.kid}" is not loaded in the key ring`,
          503
        );
      }

      const iv = decodeBase64UrlStrict(envelope.iv, "iv", AES_256_GCM_IV_BYTES);
      const tag = decodeBase64UrlStrict(envelope.tag, "tag", AES_256_GCM_TAG_BYTES);
      const ct = decodeBase64UrlStrict(envelope.ct, "ct");

      try {
        const decipher = createDecipheriv("aes-256-gcm", key, iv);
        decipher.setAAD(aad);
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(ct), decipher.final()]);
      } catch {
        throw new CredentialVaultError(
          "VAULT_DECRYPT_FAILED",
          "Credential decryption failed integrity or AAD verification",
          500
        );
      }
    },
  };
}

export function createEnvCredentialCipherProvider(
  env: Record<string, string | undefined> = process.env
): LocalCredentialCipherProvider {
  const keyRing = loadCredentialKeyRingFromEnv(env);
  return createLocalCredentialCipherProvider(keyRing);
}

export interface EncryptCredentialPayloadInput {
  readonly workspaceId: string;
  readonly marketplaceAccountId: string;
  readonly credentialVersion: number;
  readonly payload: Record<string, unknown>;
}

export interface DecryptCredentialRowInput {
  readonly workspaceId: string;
  readonly marketplaceAccountId: string;
  readonly version: number;
  readonly keyVersion: string;
  readonly encryptedPayload: string;
}

export interface CredentialVault {
  readonly activeKeyVersion: string;
  hasKeyVersion(keyVersion: string): boolean;
  encryptForCredential(input: EncryptCredentialPayloadInput): {
    readonly encryptedPayload: string;
    readonly keyVersion: string;
  };
  decryptCredentialRow(input: DecryptCredentialRowInput): Record<string, unknown>;
}

export function createCredentialVault(
  cipherProvider: LocalCredentialCipherProvider
): CredentialVault {
  return {
    activeKeyVersion: cipherProvider.activeKeyVersion,

    hasKeyVersion(keyVersion: string): boolean {
      return cipherProvider.hasKeyVersion(keyVersion);
    },

    encryptForCredential(input: EncryptCredentialPayloadInput) {
      if (!isPlainRecord(input.payload) || Object.keys(input.payload).length === 0) {
        throw new CredentialVaultError(
          "VAULT_INVALID_PLAINTEXT",
          "Credential payload must be a non-empty plain JSON object",
          400
        );
      }

      const aad = buildCredentialAadBytes({
        workspaceId: input.workspaceId,
        marketplaceAccountId: input.marketplaceAccountId,
        credentialVersion: input.credentialVersion,
      });

      const plaintext = Buffer.from(JSON.stringify(input.payload), "utf8");
      const envelope = cipherProvider.encryptSync(plaintext, aad);

      return {
        encryptedPayload: JSON.stringify(envelope),
        keyVersion: envelope.kid,
      };
    },

    decryptCredentialRow(input: DecryptCredentialRowInput): Record<string, unknown> {
      const envelope = parseCredentialEnvelopeV1(input.encryptedPayload);
      const rowKeyVersion = normalizeKeyVersion(input.keyVersion, "row.keyVersion");

      if (envelope.kid !== rowKeyVersion) {
        throw new CredentialVaultError(
          "VAULT_KEY_VERSION_MISMATCH",
          "Stored credential keyVersion does not match encrypted envelope key identifier",
          500
        );
      }

      const aad = buildCredentialAadBytes({
        workspaceId: input.workspaceId,
        marketplaceAccountId: input.marketplaceAccountId,
        credentialVersion: input.version,
      });

      const decryptedBuf = cipherProvider.decryptSync(envelope, aad);
      let parsed: unknown;
      try {
        parsed = JSON.parse(decryptedBuf.toString("utf8"));
      } catch {
        throw new CredentialVaultError(
          "VAULT_DECRYPT_FAILED",
          "Decrypted credential payload is not valid JSON",
          500
        );
      }

      if (!isPlainRecord(parsed)) {
        throw new CredentialVaultError(
          "VAULT_DECRYPT_FAILED",
          "Decrypted credential payload must be a JSON object",
          500
        );
      }

      return parsed;
    },
  };
}
