export class CredentialVaultError extends Error {
  readonly code:
    | "VAULT_INVALID_AAD"
    | "VAULT_MISCONFIGURED"
    | "VAULT_INVALID_ENVELOPE"
    | "VAULT_KEY_VERSION_MISMATCH"
    | "VAULT_UNKNOWN_KEY_VERSION"
    | "VAULT_DECRYPT_FAILED"
    | "VAULT_INVALID_PLAINTEXT";
  readonly statusCode: number;

  constructor(
    code: CredentialVaultError["code"],
    message: string,
    statusCode = 500
  ) {
    super(message);
    this.name = "CredentialVaultError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface CredentialAadInput {
  readonly workspaceId: string;
  readonly marketplaceAccountId: string;
  readonly credentialVersion: number;
}

const CONTROL_CHAR_REGEX = /[\u0000-\u001F\u007F]/;

function normalizeAadIdentifier(value: unknown, fieldName: string): string {
  if (typeof value !== "string") {
    throw new CredentialVaultError(
      "VAULT_INVALID_AAD",
      `Credential AAD ${fieldName} must be a non-empty string`,
      400
    );
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 128) {
    throw new CredentialVaultError(
      "VAULT_INVALID_AAD",
      `Credential AAD ${fieldName} must be between 1 and 128 characters`,
      400
    );
  }
  if (CONTROL_CHAR_REGEX.test(trimmed)) {
    throw new CredentialVaultError(
      "VAULT_INVALID_AAD",
      `Credential AAD ${fieldName} contains forbidden control characters`,
      400
    );
  }
  return trimmed;
}

/**
 * Single authoritative canonical AAD byte builder shared identically by
 * encryption, decryption, and key-rotation flows.
 */
export function buildCredentialAadBytes(input: CredentialAadInput): Buffer {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new CredentialVaultError(
      "VAULT_INVALID_AAD",
      "Credential AAD input must be a plain object",
      400
    );
  }

  const ws = normalizeAadIdentifier(input.workspaceId, "workspaceId");
  const acct = normalizeAadIdentifier(input.marketplaceAccountId, "marketplaceAccountId");
  const ver = input.credentialVersion;

  if (typeof ver !== "number" || !Number.isSafeInteger(ver) || ver < 1) {
    throw new CredentialVaultError(
      "VAULT_INVALID_AAD",
      "Credential AAD credentialVersion must be a positive safe integer",
      400
    );
  }

  const canonicalJson = JSON.stringify({
    s: "oms.marketplace_credential.v1",
    ws,
    acct,
    ver,
  });
  return Buffer.from(canonicalJson, "utf8");
}
