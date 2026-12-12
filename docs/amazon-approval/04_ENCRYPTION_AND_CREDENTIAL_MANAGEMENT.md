# SelloOMS — Encryption and Credential Management

## 1. Implemented Local Controls (`packages/database/src/security/credential-vault.ts`)
- **Algorithm:** `AES-256-GCM` (`CredentialEnvelopeV1`, `provider: "env-aes-256-gcm"`).
- **IV & Tag:** 12-byte random IV (`AES_256_GCM_IV_BYTES = 12`) and 16-byte authentication tag (`AES_256_GCM_TAG_BYTES = 16`).
- **AAD:** Authenticated Additional Data (`buildCredentialAadBytes`) binds ciphertext to workspace/credential context.
- **Key Ring:** `loadCredentialKeyRingFromEnv` supports versioned `kid` for key rotation.
- **OAuth State & Replay:** HMAC-signed state + one-time nonce consumed in `AuditLog` inside a serializable transaction (`amazon-oauth.service.ts`).
- **Secret Redaction:** `AuditLog` sanitizers redact tokens and secret keys before persistence.

## 2. Limitations & Production Requirements
- **External KMS:** `RemoteKmsCipherProvider` (`CredentialEnvelopeV2`) is an unimplemented interface only; local encryption uses environment-injected keys (`CREDENTIAL_ENCRYPTION_KEYS`).
- **Production:** Requires high-entropy production keys in Vercel/worker secret stores and a documented key-rotation schedule.
