# OMS — Phase 3.3 Master Technical Specification: Connection & Credential Security Foundation

> **Document Status**: Authoritative Technical Specification (**SPECIFICATION ONLY — IMPLEMENTATION NOT STARTED / NOT AUTHORIZED**)  
> **Phase**: Phase 3.3 — Connection & Credential Security Foundation  
> **Target Repository**: `c:\Users\hp\OneDrive\Desktop\Mohit\oms`  
> **Authority Precedence Baseline**: Existing Implemented Contracts (`Batches 1–6` Accepted & Frozen; `Batch 7` Consolidated Closure Verified), `PROJECT_MASTER_CONTEXT.md` (v2.12.0), `docs/PHASE_3_1_OMS_RND_AND_DOMAIN_SPECIFICATION.md` (**Phase 3.1J** Frozen), `docs/PHASE_3_2_IMPLEMENTATION_PLAN.md`, and Approved Architecture Decisions `D1–D12`.  
> **Prepared Date**: `2026-12-03`  
> **Safety Guarantee**: Specification-only deliverable. Zero modifications to application code, Prisma schema, migrations, `.env` files, dependencies, tests, or database data.

---

## 1. Objectives, Precedence & Non-Goals

### 1.1 Authority & Precedence Order
All design and future implementation under Phase 3.3 MUST strictly obey this hierarchy:
1. Existing accepted implementation and service contracts in `packages/database` and `packages/shared` (Phase 3.2 Batches 1–6 frozen; Batch 7 closure verified; Pre-3.3 security hardening baseline).
2. `PROJECT_MASTER_CONTEXT.md` (preserved untouched during specification work).
3. Accepted frozen Phase 3.1 domain specification (`docs/PHASE_3_1_OMS_RND_AND_DOMAIN_SPECIFICATION.md`, **Phase 3.1J**).
4. Accepted Phase 3.2 Batch 1–7 specifications and implementation plan (`docs/PHASE_3_2_IMPLEMENTATION_PLAN.md`).
5. Approved Phase 3.3 architecture decisions (**D1–D12**).
6. Historical planning notes or static UI placeholder copy.

### 1.2 Phase 3.3 Objectives
Phase 3.3 establishes the **Connection & Credential Security Foundation** between the frozen Phase 3.2 backend domain services (`SyncJobService`, `WebhookService`, `AdminService`) and future marketplace operational adapters (Phase 3.4 Flipkart Seller API v3.0, Phase 3.7 Amazon SP-API):
1. Implement an **AES-256-GCM Credential Vault** with a versioned environment-managed key ring, per-encryption fresh 12-byte CSPRNG IVs, one canonical AAD byte encoding binding `(workspaceId, marketplaceAccountId, credentialVersion)`, strict fail-closed key configuration across all runtime environments, explicit separation between synchronous local AES-256-GCM encryption and future asynchronous external KMS operations, complete database + backup/PITR key-retirement governance, and a clean cipher-provider abstraction.
2. Scaffold **`apps/worker` (`@oms/worker`)** as a **dedicated, persistent Node.js worker process/container** with an explicit internal worker execution and authorization contract (`@oms/database/worker-internal`), reusing PostgreSQL `FOR UPDATE SKIP LOCKED`, `leaseGeneration` fencing, heartbeats, retries, failures, and expiry.
3. Add **trigger-only secured cron endpoint(s)** under `apps/web/src/app/api/cron/*` using constant-time `CRON_SECRET` verification (`safeSecretCompare`), PgBouncer-safe atomic trigger cooldown (`AuthRateLimit`), PostgreSQL `NOTIFY` best-effort wakeup (`pg_notify`), and zero arbitrary `jobId`/`workspaceId` execution parameters.
4. Build **tenant-scoped Marketplace Connection services** reusing existing `MarketplaceAccount` and `MarketplaceCredential` models to support connect, reconnect/rotate, disconnect, and `syncEnabled` governance for channels whose exact authentication contract and real validation flow are verified and enabled, while keeping **Meesho strictly unavailable**.
5. Connect **`/integrations`, `/integrations/[channel]`, and `/integrations/sync-history`** to real server-derived tenant data, replacing placeholder mocks with honest connection states (`connected`, `disconnected`, `unavailable`, `error`, `suspended`) and strictly secret-redacted workflows.

### 1.3 Non-Goals
- No Phase 3.4 marketplace business workflows (order import, catalog listing push, inventory sync pushes, shipping label/manifest generation, Meesho CSV/XLSX import UI).
- No Phase 3.5 returns/RTO/QC workflows or tables.
- No Phase 3.6 settlement or bank reconciliation workflows or tables.
- No Phase 3.7 full Amazon SP-API sync adapters or Redis/BullMQ migration.
- No serverless worker execution or `runWorkerTick` inside `apps/web`.
- No schema/enum churn or reopening of frozen Phase 3.1/3.2 contracts.
- No new `/admin/*` UI scope or new user roles (`PLATFORM_ADMIN` and `BUSINESS_OWNER` remain locked).

---

## 2. Approved Architecture Decisions (`D1–D12`) & Repository Alignment

| Decision | Fixed Architectural Requirement | Repository Alignment & Notes |
|---|---|---|
| **D1 — Credential Encryption** | AES-256-GCM; versioned env key ring; fresh 12-byte CSPRNG IV per encryption; key version persisted with ciphertext; AAD binds `workspaceId`, `marketplaceAccountId`, `credentialVersion`; keys server-only; never expose plaintext creds/keys in APIs, UI, logs, audit, or errors; preserve decryption across rotation until re-encrypted/revoked/retired; KMS-ready interface. | `MarketplaceCredential` already defines `encryptedPayload String`, `keyVersion String @default("v1")`, and `version Int @default(1)` (`packages/database/prisma/schema.prisma:290-310`). Zero crypto code exists today. |
| **D2 — Marketplace Scope** | Shared infrastructure covers Amazon India, Flipkart, and Meesho; only verified auth/connection contracts activated; Meesho remains unavailable/awaiting integration; never invent endpoints/tokens or claim unverified connections work. | Matches `PHASE_3_1` §13 and `webhook.service.ts:848-853` (`MEESHO` blocked). Existing `[channel]/page.tsx:63-65` disabled `supplier_id` input must be replaced with an honest unavailable view. |
| **D3 — Internal Worker** | Build under existing `apps/worker`; reuse Phase 3.2 job services, `SKIP LOCKED`, leases, fencing generations, heartbeats, retries, failures, expiry; dedicated internal worker execution contract for global processing without removing workspace filters on tenant services and without public cross-tenant execution APIs; dispatch only supported job types; stop on lease loss. | Prior Phase 3.1/3.2 docs deferred `apps/worker` (`0` files exist), and `claimPendingSyncJobs` (`sync-job.service.ts:520-566`) hard-filters by `tenantCtx.workspaceId`. Phase 3.3 D3+D10 supersedes deferral by scaffolding `@oms/worker` and adding an isolated `@oms/database/worker-internal` subpath while leaving tenant-scoped `claimPendingSyncJobs` untouched. |
| **D4 — Cron Execution** | Cron endpoints are trigger-only, not the worker; server-only secret auth with constant-time comparison; safe missing/invalid secret handling; overlap/abuse prevention; idempotent repeated calls; worker independently claims/executes; no public endpoint taking arbitrary `jobId`. | Existing pattern at `apps/web/src/app/api/cron/cleanup-rate-limits/route.ts` uses `safeSecretCompare` (`401` if `CRON_SECRET` missing/invalid) and is bypassed by `apps/web/src/proxy.ts`. |
| **D5 — Webhooks** | No new marketplace webhook integration without verified contracts; preserve Phase 3.2 webhook security/service behavior; marketplace-specific verification/ingestion stays in adapter phases; never trust arbitrary callback URLs or unverified signatures. | `webhook.service.ts` is preserved untouched. `flipkartWebhookContractEnabled` stays `false` (`webhook.service.ts:1634`) and `DIRECT_SQS` stays gated (`lines 910-929`) until adapter phases. |
| **D6 — Integrations UI** | Reuse `/integrations/*` routes; overview, per-channel pages, connect/reconnect/disconnect where supported; states `connected`, `disconnected`, `unavailable`, `error` (plus `suspended` governance state); sync history from existing models; never show saved credential values; never fabricate connection or sync activity; no new `/admin/*` scope. | Existing `/integrations/*` routes have `requireWorkspace()` guards around static client shells with hardcoded `"PENDING"` badges and fabricated `"100%"`/`"0ms"` stat cards (`SyncHistoryClient.tsx:157-180`). |
| **D7 — Database & Domain Boundaries** | Reuse Phase 3.2 models, enums, and services; no duplicate models; no unnecessary schema changes or convenience fields; preserve composite FKs, tenant isolation, audit semantics, lock ordering, and idempotency. | All 18 MVP models already support Phase 3.3 with zero required schema changes (`MarketplaceAccount`, `MarketplaceCredential`, `MarketplaceSyncJob`, `WebhookEvent`, `AuditLog`, `AuthRateLimit`). |
| **D8 — Worker Lifecycle** | Bounded concurrency & batch size; existing lease defaults preserved (`60_000 ms` job lease, `30_000 ms` OAuth lock); graceful shutdown; crash recovery; lease-loss abort; structured secret-redacted logs; safe retry/failure; no unsupported job execution. | Existing `sync-job.service.ts:58-62` defines exact defaults and `redactSyncErrorMessage` (`lines 112-124`). |
| **D9 — Adapter Boundaries** | Actual marketplace order/product imports, inventory stock pushes, and business workflows remain outside Phase 3.3 (belong to Phase 3.4 / 3.7). | Confirmed in `PHASE_3_2_IMPLEMENTATION_PLAN.md:425`. |
| **D10 — Worker Deployment Topology** | Dedicated, persistent Node.js worker process/container running `@oms/worker`; worker independently polls/claims eligible jobs; cron is strictly a secured trigger/wakeup mechanism; **no serverless worker-tick fallback inside `apps/web`**; no long-running marketplace operations inside HTTP requests; provider-agnostic deployment config. | Eliminates any serverless `runWorkerTick` inside Next.js API routes. Cron signals/wakes the worker process without running worker loops or claims inside `apps/web`. |
| **D11 — Marketplace Authentication** | Amazon India and Flipkart share the credential vault foundation; separate 5 verification stages explicitly (docs available -> contract verified -> creds/access available -> auth flow implemented/tested -> seller connection enabled); never invent OAuth endpoints/scopes/onboarding assumptions; keep Amazon SaaS OAuth vs private-app and Flipkart auth mode unresolved until verified; do not block vault/worker build on unavailable live creds; Meesho remains unavailable. | Prevents claiming Amazon or Flipkart flows are verified/ready merely because docs URLs exist in `PHASE_3_1` §13. |
| **D12 — Dormant Adapter Jobs** | `TOKEN_REFRESH` is the only potentially executable Phase 3.3 job type (subject to verified channel auth and distinct OAuth refresh eligibility); `ORDER_SYNC`, `INVENTORY_PUSH`, `LISTING_SYNC`, `SHIPMENT_SYNC` remain dormant (`QUEUED`) until adapter phases; claim filter excludes unsupported types/channels; defensive dispatcher guard must NOT use `failSyncJob({ retryable: false })` or `completeSyncJob`, must NOT consume retries or mutate business status, and must safely release back to `QUEUED` via fenced helper or abort; preserve admin cancel & expiry semantics. | Ensures dormant `ORDER_SYNC` jobs enqueued by webhooks or queued prior to Phase 3.4 are never poisoned or exhausted. |

---

## 3. Repository Architecture & Verified Existing Service Contracts

### 3.1 Existing Credential Persistence
Source: `packages/database/prisma/schema.prisma` (`lines 254-310`) and `packages/database/prisma/migrations/20261201104215_phase3_2_oms_mvp_domain/migration.sql` (`lines 740-742, 772-778`).

- **`MarketplaceAccount`** (`schema.prisma:254-288`):
  - Columns: `id String @id @default(cuid())`, `workspaceId String`, `channel Channel` (`AMAZON | FLIPKART | MEESHO`), `displayName String`, `externalSellerId String`, `externalShopId String?`, `status AccountStatus @default(CONNECTED)` (`CONNECTED | DISCONNECTED | ERROR | SUSPENDED`), `isActive Boolean @default(true)`, `syncEnabled Boolean @default(true)`, `lastSyncedAt DateTime?`, `lastError String?`, `tokenRefreshLockOwner String?`, `tokenRefreshGeneration Int @default(0)`, `tokenRefreshExpiresAt DateTime?`, `metadataJson Json?`, `createdAt`, `updatedAt`.
  - Constraints: `@@unique([workspaceId, id])`, `@@unique([workspaceId, channel, externalSellerId])`, `MarketplaceAccount_workspaceId_fkey` (`onDelete: Restrict`), `MarketplaceAccount_tokenRefreshGen_nonneg_chk CHECK ("tokenRefreshGeneration" >= 0)`.
- **`MarketplaceCredential`** (`schema.prisma:290-310`):
  - Columns: `id String @id @default(cuid())`, `workspaceId String`, `marketplaceAccountId String` (composite FK `(workspaceId, marketplaceAccountId) -> MarketplaceAccount(workspaceId, id)` `onDelete: Restrict`), `version Int @default(1)` (credential lifecycle version), `isActive Boolean @default(true)`, `encryptedPayload String`, `keyVersion String @default("v1")` (encryption key-ring identifier), `expiresAt DateTime?`, `rotatedAt DateTime?`, `revokedAt DateTime?`, `createdAt`, `updatedAt`.
  - Constraints: `@@unique([workspaceId, id])`, `@@unique([marketplaceAccountId, version])`, partial unique index `MarketplaceCredential_active_account_key` (`WHERE "isActive" = true`), `CHECK ("version" >= 1)`, `CHECK (char_length("encryptedPayload") > 0)`, `CHECK (char_length("keyVersion") > 0)`. Currently has no cipher envelope enforcement.
- **Existing Token Refresh Locking & Persistence (`packages/database/src/services/sync-job.service.ts:1163-1480`)**:
  - `acquireTokenRefreshLock(ctx, input)` (`lines 1163-1244`): Validates `TenantContext`, checks `assertAccountEligibleForTokenRefresh` (`lines 233-254` — permits `ACTIVE BUSINESS_OWNER`, `isActive === true`, and `status` in `CONNECTED | ERROR` even when `syncEnabled === false`; rejects `DISCONNECTED | SUSPENDED | isActive=false | suspended owner`), conditionally locks `MarketplaceAccount` where `tokenRefreshLockOwner IS NULL OR tokenRefreshExpiresAt IS NULL OR tokenRefreshExpiresAt <= NOW()`, increments `tokenRefreshGeneration`, sets `tokenRefreshExpiresAt` (`DEFAULT_TOKEN_REFRESH_LOCK_DURATION_MS = 30_000`), commits before external HTTP, and records `OAUTH_REFRESH_LOCK_ACQUIRED`.
  - `completeTokenRefreshPersistence(ctx, input)` (`lines 1254-1403`): Conditionally locks `MarketplaceAccount` matching `(id, workspaceId, tokenRefreshLockOwner, tokenRefreshGeneration, tokenRefreshExpiresAt > NOW())`; aborts (`409 OAUTH_REFRESH_LOCK_LOST`) before touching `MarketplaceCredential` if fenced out; re-checks `assertAccountEligibleForTokenRefresh`; computes `nextVersion = (_max.version ?? 0) + 1`; deactivates prior `isActive: true` credentials (`isActive: false, rotatedAt: now`); inserts new credential; clears `tokenRefreshLockOwner`/`tokenRefreshExpiresAt`/`lastError` (does **not** touch `lastSyncedAt`); audits `OAUTH_CREDENTIAL_ROTATED`; returns `payloadRedacted: true`.
  - `releaseTokenRefreshLock(ctx, input)` (`lines 1410-1480`): Fenced release on `(id, workspaceId, tokenRefreshLockOwner, tokenRefreshGeneration)`, preserving sanitized `lastError` and auditing `OAUTH_REFRESH_LOCK_RELEASED`.

### 3.2 Existing Job Execution & Lifecycle Contracts
Source: `packages/database/src/services/sync-job.service.ts` (`lines 1-1531`), `admin.service.ts` (`lines 849-1059`), `schema.prisma` (`lines 231-245, 728-754`), `migration.sql` (`lines 756-758, 882-884`).

- **Enums & Constraints**: `SyncJobType` (`ORDER_SYNC | INVENTORY_PUSH | LISTING_SYNC | SHIPMENT_SYNC | TOKEN_REFRESH`), `SyncJobStatus` (`QUEUED | RUNNING | COMPLETED | FAILED | CANCELLED`), partial unique index `MarketplaceSyncJob_active_account_job_key` (`WHERE status IN ('QUEUED', 'RUNNING')`), `CHECK (leaseGeneration >= 0)`, `CHECK (attempts >= 0 AND maxAttempts >= 1 AND attempts <= maxAttempts)`.
- **Public Service Signatures (`sync-job.service.ts`, all requiring `requireServiceTenantContext(ctx)`)**:
  - `enqueueSyncJob`, `claimPendingSyncJobs` (`FOR UPDATE OF j SKIP LOCKED`, filtered by `j."workspaceId" = ${tenantCtx.workspaceId}`, `OWNER ACTIVE BUSINESS_OWNER`, `a.isActive = true`, `a.status = 'CONNECTED'`, `a.syncEnabled = true`, `attempts < maxAttempts`), `assertSyncJobExecutable` (`User FOR SHARE -> MarketplaceAccount FOR SHARE -> MarketplaceSyncJob FOR SHARE`, outbound eligibility), `heartbeatSyncJob` (`60_000 ms` default), `completeSyncJob` (outbound eligibility, sets `COMPLETED`, bumps `leaseGeneration + 1`, **updates `MarketplaceAccount.lastSyncedAt`**), `failSyncJob` (fenced without outbound eligibility re-check; retries `15s * 2^(attempts-1)` capped at `300s`, else `FAILED`), `expireExhaustedSyncJobs` (reaps `attempts >= maxAttempts` within `tenantCtx.workspaceId`), `getSyncJobById`, `listSyncJobs`.
- **Admin Job Control (`admin.service.ts:849-1059`)**: `listSyncJobsAdmin`, `cancelSyncJobAdmin` (bumps `leaseGeneration + 1`), `requeueSyncJobAdmin` (`FAILED`/`CANCELLED` -> `QUEUED`, `attempts = 0`, bumps `leaseGeneration + 1`, allowed even when account ineligible per PO Approved Option A).
- **Critical Gaps Identified**:
  1. `claimPendingSyncJobs` and `expireExhaustedSyncJobs` hard-filter by `tenantCtx.workspaceId` and cannot claim globally across tenants.
  2. `claimPendingSyncJobs`, `assertSyncJobExecutable`, `heartbeatSyncJob`, and `completeSyncJob` enforce outbound-sync eligibility (`status === 'CONNECTED' && syncEnabled === true`) and `completeSyncJob` updates `lastSyncedAt` — **making them incompatible with `TOKEN_REFRESH`** (`ERROR` / `syncEnabled = false` accounts must be refreshable per Batch 6 PO policy, and token refresh must NOT update `lastSyncedAt`).

### 3.3 Existing Security, Auth, Cron & SSRF Controls
- **Auth & Capability Boundaries (`tenant-context.ts`, `server-auth.ts`, `session.ts`, `proxy.ts`)**: Unexported `WeakSet`s (`VERIFIED_TENANT_CONTEXTS`, `VERIFIED_PLATFORM_ADMIN_CONTEXTS`) + `Object.freeze()`. `batch6-sync-webhooks-admin.test.mjs:194-262` verifies forbidden internal functions are withheld from `@oms/database` and `@oms/database/server-auth` and direct imports of internal `dist/*` paths fail with `ERR_PACKAGE_PATH_NOT_EXPORTED`.
- **Cron Auth (`cleanup-rate-limits/route.ts`)**: Skipped by `proxy.ts:22`; verifies `CRON_SECRET` via `safeSecretCompare` (`rate-limit.ts:90-108`), returning `401` on missing/invalid secrets.
- **`AuthRateLimit` (`schema.prisma:106-122`)**: Existing table with `bucketKey String @unique`, `bucketType String`, `attempts Int`, `windowStartTime DateTime`, `blockedUntil DateTime?`, `cooldownCount Int`, `lastAttemptAt DateTime`, `createdAt`, `updatedAt`. Note: `cleanupExpiredRateLimits` (`rate-limit.ts:1105-1128`) deletes rows where `windowStartTime < cutoff` AND `(blockedUntil IS NULL OR blockedUntil < cutoff)`.
- **Audit & Diagnostic Redaction (`audit.ts`, `audit-strict.ts`, `admin.service.ts`, `sync-job.service.ts`)**: Redacts sensitive keys (`encryptedpayload`, `credentials`, `accesstoken`, `refreshtoken`, `hmacsecret`, `secret`, `apikey`, etc.) and masks `Bearer ...` / inline key-value tokens.
- **Webhook & SSRF (`webhook.service.ts`)**: Preserves SNS cert URL/region/TopicArn/64KB/3s/`redirect: "error"`/LRU cache checks, `MEESHO` rejection, `flipkartWebhookContractEnabled: false`, and `UNRESOLVED_NO_DEDUP` isolation.

### 3.4 Existing UI Architecture (`/integrations/*`) & Tests
- **Database & Pooler Topology (`schema.prisma:1-5`, `.env.example:70-76`, `client.ts:1-15`, `PROJECT_MASTER_CONTEXT.md:800,816`):** `DATABASE_URL` routes through Supabase Supavisor transaction-mode pooling (`pooler.supabase.com:6543?pgbouncer=true`), while `DIRECT_URL` in `.env.example:75` and `PROJECT_MASTER_CONTEXT.md:816` is formatted as Supabase's session-mode pooler (`pooler.supabase.com:5432`) rather than a guaranteed unpooled direct host. `pg` (`node-postgres`) is not currently installed in `packages/database`; Prisma singleton (`prisma`) uses `DATABASE_URL`. Because PostgreSQL `LISTEN` requires a dedicated, session-pinned connection, `LISTEN` is incompatible with `DATABASE_URL` (`6543`), and the repository's read-only connectivity check (`SELECT 1` in `PROJECT_MASTER_CONTEXT.md:800`) does **not** establish that the configured `DIRECT_URL` session-mode pooler supports persistent `LISTEN`/`NOTIFY` delivery. Meanwhile, `SELECT pg_notify(...)` executes safely through `DATABASE_URL` (`6543`).
- **OAuth Refresh Lock Gap (`sync-job.service.ts:58-59, 1163-1480`)**: `DEFAULT_TOKEN_REFRESH_LOCK_DURATION_MS = 30_000` (30s; schema max `300_000` in `acquireTokenRefreshLockSchema`) and `DEFAULT_JOB_LEASE_DURATION_MS = 60_000` (60s). Frozen `sync-job.service.ts` provides `acquireTokenRefreshLock`, `completeTokenRefreshPersistence`, and `releaseTokenRefreshLock`, with **no OAuth lock renewal/heartbeat method** (`heartbeatTokenRefreshLock` does not exist).
- **Reaper Scope (`sync-job.service.ts:1082-1156`)**: Existing `expireExhaustedSyncJobs` filters only by `workspaceId`, `status = 'RUNNING'`, `leaseExpiresAt <= NOW()`, and `attempts >= maxAttempts` — it does **not** filter by `jobType` or `channel`, so any global reaper must explicitly exclude dormant job types and unverified channels.
- **UI Routes (`apps/web/src/app/integrations/`)**: `page.tsx` + `IntegrationsClient.tsx` (hardcoded `PENDING` badge at line `94`, `"OAuth 2.0 PKCE Handshake"` at line `145`), `[channel]/page.tsx` (disabled inputs, disabled `supplier_id` input on Meesho at lines `63-65`), `sync-history/page.tsx` + `SyncHistoryClient.tsx` (`data={[]}`, hardcoded `"100%"`/`"0ms"`, unbacked `recordsCount`/`triggerSource`, false `"Captures full HTTP request headers"` claim at line `255`).
- **`apps/worker` & Tests**: `apps/worker/` has `0` files. Offline unit tests (`13` files, `214/214` passing) and live PG tests (`8` suites, `78/78` passing under `safety-guard.mjs`) cover Batches 1–7 + Pre-3.3 hardening, with `0` coverage for AES-256-GCM vault, `@oms/worker`, cron HTTP endpoints, or `/integrations/*` connection actions.

---

## 4. Credential Encryption & Decryption Architecture (`CredentialVault`)

### 4.1 Primitive & Parameters (`D1`)
- **Cipher**: `aes-256-gcm` via Node.js native `node:crypto` (`createCipheriv`, `createDecipheriv`, `randomBytes`).
- **Key Length**: Exactly 256 bits (32 bytes per key version).
- **Initialization Vector (IV)**: Fresh cryptographically secure random **12 bytes** (`crypto.randomBytes(12)`) generated per encryption. IV reuse under the same key is strictly prohibited.
- **Authentication Tag**: Full **16 bytes** (128-bit) GCM auth tag (`cipher.getAuthTag()` / `decipher.setAuthTag()`). Truncated tags are prohibited.
- **Error Sanitization**: Errors thrown by `CredentialVault` MUST NEVER include master keys, key-ring JSON, IV/tag/ciphertext bytes, or decrypted credential fields.

### 4.2 Single Canonical AAD Specification (Resolves Blockers 3.1 & 3.7)
There is **exactly one** canonical AAD byte representation used across encryption, decryption, and key rotation:

- **Input validation & normalization** (executed identically by a single shared helper `buildCredentialAadBytes(input)`):
  1. `workspaceId`: must be a string; `.trim()`; must be non-empty (`1..128` chars) and contain no control characters (`[\u0000-\u001F\u007F]`).
  2. `marketplaceAccountId`: must be a string; `.trim()`; must be non-empty (`1..128` chars) and contain no control characters (`[\u0000-\u001F\u007F]`).
  3. `credentialVersion`: must be a finite safe integer (`Number.isSafeInteger(credentialVersion) && credentialVersion >= 1`), matching `MarketplaceCredential.version`.
- **Canonical Byte Format (Fixed Key Order, Compact Canonical JSON, UTF-8)**:
  ```ts
  // Single authoritative serialization — exact key order: s, ws, acct, ver
  const canonicalJson = JSON.stringify({
    s: "oms.marketplace_credential.v1",
    ws: normalizedWorkspaceId,
    acct: normalizedMarketplaceAccountId,
    ver: credentialVersion,
  });
  const aadBytes = Buffer.from(canonicalJson, "utf8");
  ```
- **Invariant**: No competing delimiter-separated or alternative AAD encodings are permitted anywhere in the codebase. Encryption MUST always receive the exact `MarketplaceCredential.version` integer persisted in the same transaction; no ciphertext may ever be committed if its AAD `ver` differs from the persisted row `version`.

### 4.3 Versioned `encryptedPayload` Envelope Format
**Zero Prisma schema changes required (`D7`).** `MarketplaceCredential.encryptedPayload` (`TEXT NOT NULL`) stores a canonical JSON envelope:
```json
{
  "v": 1,
  "provider": "env-aes-256-gcm",
  "alg": "AES-256-GCM",
  "kid": "v1",
  "iv": "<base64url-12-bytes>",
  "tag": "<base64url-16-bytes>",
  "ct": "<base64url-ciphertext>"
}
```
- **Parse & Validation Rules**: Reject non-plain objects or unknown keys; require `v === 1`, `provider === "env-aes-256-gcm"`, `alg === "AES-256-GCM"`, non-empty `kid`, `iv` decoding strictly to `12` bytes, `tag` decoding strictly to `16` bytes, and non-empty `ct`. Assert `envelope.kid === row.keyVersion` before key lookup (`VAULT_KEY_VERSION_MISMATCH`).
- **Synchronous Local Vault vs. Asynchronous Remote KMS Contracts (`D1`, Issue 3):**
  To guarantee zero network calls or unbounded async operations inside PostgreSQL transactions while keeping an external-KMS migration path, the vault separates local synchronous crypto from future asynchronous KMS crypto:
  ```ts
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
  ```
  - **Local `env-aes-256-gcm` (`encryptSync` / `decryptSync`):** Pure synchronous `node:crypto` execution (~microseconds, zero I/O). Invoked inside the short persistence `$transaction` **after** acquiring account locks, deriving `nextVersion`, and building canonical AAD from `nextVersion`.
  - **Future Remote KMS (`encryptAsync` / `decryptAsync`):** MUST execute all remote KMS network calls **strictly outside** any `$transaction`: (1) in Tx 1, acquire `MarketplaceAccount` / OAuth lock and read `expectedVersion = (_max.version ?? 0) + 1`; (2) outside Tx, build canonical AAD with `expectedVersion` and run `encryptAsync`; (3) in Tx 2, re-lock `User -> MarketplaceAccount`, verify OAuth/job lock AND assert `(_max.version ?? 0) + 1 === expectedVersion` (failing closed with `409 CREDENTIAL_VERSION_CONFLICT` if raced), then persist atomically. Stale remote encryption results can never overwrite a newer credential.

### 4.4 Environment Configuration & Fail-Closed Validation (Resolves Blocker 3.8)
Recommended strictly server-only environment variables (never prefixed `NEXT_PUBLIC_`; do not add to `.env` during spec phase):
1. **`CREDENTIAL_ENCRYPTION_ACTIVE_KEY_VERSION`**: Active key identifier matching `/^[A-Za-z0-9_-]{1,32}$/` (e.g., `"v1"`).
2. **`CREDENTIAL_ENCRYPTION_KEYS`**: JSON object mapping key version IDs to encoded 32-byte keys (e.g., `{"v1":"<64-hex-or-44-char-base64>"}`). Every key entry MUST strictly match either 64 hexadecimal characters (`/^[0-9a-fA-F]{64}$/`) OR canonical 32-byte base64/base64url decoding to **exactly 32 bytes**, with non-empty unique version keys.

**Authoritative Startup & Runtime Validation Policy (Zero Fallbacks):**
- Missing, empty, malformed JSON, incorrectly sized (`!= 32` bytes), duplicate-key, or inconsistent (`activeKeyVersion` absent from `CREDENTIAL_ENCRYPTION_KEYS`) configuration **MUST fail closed in EVERY runtime environment** (`production`, `staging`, `development`, `test`).
- **Zero development fallback keys** and **zero hardcoded default keys** are permitted anywhere in source code.
- `@oms/worker` MUST validate the key ring **eagerly at process startup** and exit non-zero (`1`) immediately if invalid (never logging secret values).
- `apps/web` server runtime validates lazily on first vault access (so static `next build` page collection does not crash when build runners lack runtime secrets) and fails closed (`503 CREDENTIAL_VAULT_UNCONFIGURED`) with zero fallback.
- Unit tests use explicit injected in-memory test key rings passed exclusively through package-internal test factories (never exported publicly on `@oms/database`).

### 4.5 Rotation & Transaction Boundary Alignment (Resolves Blocker 3.9)
Because frozen `completeTokenRefreshPersistence` (`sync-job.service.ts:1254-1403`) expects pre-encrypted `encryptedPayload` while computing `nextVersion` inside `$transaction`:
1. **Frozen Batch 6 Preservation**: `completeTokenRefreshPersistence` stays untouched for existing Batch 6 callers/tests.
2. **Connect / Reconnect Flow (`MarketplaceConnectionService`)**:
   - **Outside `$transaction`**: Validate DTO (`strict .noUnknown()`), reject `MEESHO`, run verified external provider credential validation HTTP call (when enabled). **Zero DB locks held during HTTP.**
   - **Inside `withSerializableRetry` `$transaction`**:
     1. Lock `Workspace -> User` (`FOR SHARE OF u`), verify active `BUSINESS_OWNER`.
     2. Upsert/lock `MarketplaceAccount` (`FOR UPDATE` on `(workspaceId, channel, externalSellerId)`).
     3. Query max `version` on `MarketplaceCredential` for `marketplaceAccountId` -> compute exact `nextVersion = (_max.version ?? 0) + 1`.
     4. Construct canonical AAD (`buildCredentialAadBytes({ workspaceId, marketplaceAccountId, credentialVersion: nextVersion })`) and encrypt plaintext JSON synchronously via `LocalCredentialCipherProvider.encryptSync` (`node:crypto` AES-256-GCM; CPU-only, zero network I/O or async waits inside `tx`).
     5. Deactivate any existing active credential (`isActive = false, rotatedAt = now`).
     6. Insert `MarketplaceCredential` (`version: nextVersion, isActive: true, keyVersion, encryptedPayload`).
     7. Update `MarketplaceAccount` (`status: 'CONNECTED', isActive: true, lastError: null`) and write strict `AuditLog` (`MARKETPLACE_ACCOUNT_CONNECTED` or `MARKETPLACE_CREDENTIAL_ROTATED`).
3. **OAuth Token Refresh Flow (7-Step Fenced Rotation):**
   - **Tx 1 (Before HTTP):** Acquire `acquireTokenRefreshLock` (`tokenRefreshLockOwner`, `tokenRefreshGeneration + 1`, `tokenRefreshExpiresAt`) and assert job lease (`assertTokenRefreshJobExecutableInternal`) if triggered by `TOKEN_REFRESH` job. Commit & release DB connection.
   - **Outside `$transaction`:** Execute external OAuth HTTP token refresh with bounded HTTP timeout (`<= 15_000 ms`) and `AbortController` wired to coordinated heartbeat renewal (§9.2). If HTTP fails or aborts -> call `releaseTokenRefreshLock` cleanly.
   - **Tx 2 (After HTTP):** Execute `completeTokenRefreshJobAndCredentialInternal` inside `withSerializableRetry`:
     1. Lock `User FOR SHARE -> MarketplaceAccount FOR UPDATE -> MarketplaceSyncJob FOR UPDATE` (if job-driven) — verifying BOTH OAuth lock `(tokenRefreshLockOwner, tokenRefreshGeneration, tokenRefreshExpiresAt > NOW())` AND job lease `(lockedBy, leaseGeneration, RUNNING, leaseExpiresAt > NOW())` BEFORE touching `MarketplaceCredential`. If either check fails, roll back cleanly (`OAUTH_REFRESH_LOCK_LOST` or `SYNC_JOB_LEASE_LOST`).
     2. Re-check `assertAccountEligibleForTokenRefresh`.
     3. Compute `nextVersion = (_max.version ?? 0) + 1`, build canonical AAD for `nextVersion`, encrypt via `encryptSync` (never async remote KMS inside `tx`), deactivate previous `isActive = true` credential (`rotatedAt = now`), insert new active `MarketplaceCredential`, clear `tokenRefreshLockOwner`/`tokenRefreshExpiresAt`/`lastError` (and transition `ERROR -> CONNECTED`), complete `MarketplaceSyncJob` (`COMPLETED`, `leaseGeneration + 1`, **without** touching `lastSyncedAt`), and write `OAUTH_CREDENTIAL_ROTATED` + `SYNC_JOB_COMPLETED` audit events.

---

## 5. Key Rotation, Backup & Recovery Procedure (Resolves Blocker 3.5 & Issue 5)

### 5.1 Two-Gate Key-Retirement Release Policy (Automated DB Gate + Manual Backup/PITR Gate)
Marking a `MarketplaceCredential` row `isActive = false` (`rotatedAt != null` or `revokedAt != null`) does **NOT** make its `encryptedPayload` independent of the old encryption key. An old key version (`"v1"`) MUST NOT be removed from `CREDENTIAL_ENCRYPTION_KEYS` or destroyed until **BOTH** independent release gates pass:

**Gate A — Automated Database Gate (Application/SQL Verification):**
- Query **all** `MarketplaceCredential` rows regardless of lifecycle state:
  `SELECT COUNT(*) FROM "MarketplaceCredential" WHERE "keyVersion" = $1`
- Must return `0` across every credential state:
  1. **Active credential rows (`isActive = true`)**: `0` rows reference `"v1"` (re-encrypted in-place under lock to `"v2"`).
  2. **Inactive credential rows (`isActive = false AND rotatedAt IS NULL AND revokedAt IS NULL`)**: `0` rows reference `"v1"` (re-encrypted or purged).
  3. **Rotated historical credential rows (`isActive = false AND rotatedAt IS NOT NULL`)**: `0` rows reference `"v1"` (re-encrypted or purged/tombstoned once past retention).
  4. **Revoked credential rows retained in DB (`revokedAt IS NOT NULL`)**: `0` rows reference `"v1"` (purged after retention expiry or overwritten with a non-decryptable revocation tombstone if retained for audit/FK integrity).
- **Hard Block:** The application/key-retirement CLI MUST block retirement if `count > 0` in any state, and MUST **never** treat a `0`-row database count alone as sufficient authorization to delete an old key.

**Gate B — External Backup & PITR Snapshot Gate (Explicit Operational Release Gate):**
- **No Automated Backup Inspection:** The OMS application cannot automatically inspect external PostgreSQL dumps or Supabase PITR snapshots, nor automatically prove snapshot contents or expiration.
- **Mandatory Retention & Sign-Off:** The old key (`"v1"`) MUST remain securely backed up and recoverable in cold key storage until every external backup and PITR snapshot that could contain `"v1"` ciphertext has expired or been safely accounted for.
- **Authorized-Operator Release Gate:** Removing `"v1"` from `CREDENTIAL_ENCRYPTION_KEYS` requires **documented backup-retention evidence** (confirming snapshot retention windows have elapsed since Gate A reached `0`) **AND explicit authorized-operator sign-off** (e.g., an explicit CLI/runbook release flag `--confirm-backup-retention-cleared` backed by recorded operator sign-off; missing or false clearance blocks key retirement).

### 5.2 Distinguish Operational Concepts Clearly
- **Credential Re-Encryption (Master Key Rotation):** Re-seals existing `encryptedPayload` under new `keyVersion` (`"v2"`) using the **same** `MarketplaceCredential.version` (`aad` unchanged; `isActive`, `rotatedAt`, `revokedAt` unchanged) via `LocalCredentialCipherProvider.encryptSync` under `MarketplaceAccount` + `MarketplaceCredential` `FOR UPDATE` locks (skipping rows with active unexpired `tokenRefreshLockOwner`), emitting `CREDENTIAL_ENCRYPTION_KEY_ROTATED`.
- **Credential Rotation (OAuth / Reconnect):** Replaces marketplace tokens/secrets, deactivates old row (`isActive = false, rotatedAt = now`), inserts `version + 1` (`isActive = true`), emitting `OAUTH_CREDENTIAL_ROTATED` / `MARKETPLACE_CREDENTIAL_ROTATED`.
- **Credential Revocation (Disconnect):** Marks active row `isActive = false, revokedAt = now` and account `DISCONNECTED` (`syncEnabled = false`).
- **Retention Expiry / Tombstoning & Key Retirement:** Purging/tombstoning expired historical rows past retention, verifying Gate A (`COUNT(*) = 0` across all credential states) AND completing Gate B (documented backup/PITR retention evidence + explicit authorized-operator sign-off) before removing `"v1"` from active `CREDENTIAL_ENCRYPTION_KEYS`.

### 5.3 Recovery & Compromised Key Response
- **DB PITR Restore**: Restore `"v1"` from cold key archive into `CREDENTIAL_ENCRYPTION_KEYS` before bringing `@oms/worker` or `apps/web` online.
- **Compromised Master Key**: Immediately introduce `"v2"`, re-encrypt unaffected credentials, revoke compromised marketplace OAuth credentials (`status = 'ERROR'` / `revokedAt = now()`), trigger seller reconnection where required, and purge `"v1"`.

---

## 6. Credential Access Authorization & Tenant Isolation

- **Zero Plaintext/Ciphertext Exposure**: `MarketplaceCredential.encryptedPayload` is NEVER selected or returned in Server Components, Client Components, Server Actions, HTTP API responses, `admin.service.ts` DTOs (`AdminRedactedCredentialSummary`), `AuditLog.metadata`, `lastError`, or logs.
- **Allowed Decryption Contexts**:
  1. Verified `TenantContext` (`source = "SESSION"`) for explicit server-side owner connection checks (never returning decrypted secrets).
  2. Verified `TenantContext` (`source = "SYSTEM_VERIFIED_ACCOUNT"`) inside `@oms/worker` / `@oms/database/worker-internal` strictly after job-type-appropriate eligibility & lease verification.
- **`PlatformAdminContext` Restriction**: Platform Admins can view redacted credential metadata (`id`, `version`, `keyVersion`, `isActive`, `expiresAt`, `rotatedAt`, `revokedAt`) and govern accounts/jobs, but **can never decrypt tenant credentials**.
- **Structural Isolation**: Composite FK `(workspaceId, marketplaceAccountId)` (`onDelete: Restrict`) + canonical AAD binding `(workspaceId, marketplaceAccountId, credentialVersion)` blocks cross-tenant row swaps cryptographically and relationally.

---

## 7. Internal Worker Deployment & Lifecycle (`apps/worker`) (`D8`, `D10`)

### 7.1 Dedicated Persistent Worker Topology (`D10`)
- Production architecture runs **`@oms/worker` (`apps/worker`) as a dedicated, persistent Node.js process/container** (provider-agnostic: systemd service, Docker/ECS/Kubernetes worker container, Fly/Railway worker process, etc.).
- `@oms/worker` **independently polls and claims** eligible jobs from PostgreSQL using `FOR UPDATE OF j SKIP LOCKED` and lease fencing.
- **No serverless worker-tick fallback inside `apps/web`:** `apps/web` MUST NOT import `@oms/worker`, MUST NOT run `runWorkerTick` inside Next.js API routes, and MUST NOT execute long-running marketplace HTTP operations inside HTTP request handlers.

### 7.2 Monorepo Package & Startup Contract
- Scaffold `apps/worker/package.json` (`"name": "@oms/worker"`, `"private": true`, deps `"@oms/database": "*"`, `"@oms/shared": "*"`, `"@prisma/client": "^6.4.1"`), `apps/worker/tsconfig.json` (extending `@oms/config/base.json`), and scripts (`build`, `typecheck`, `lint`, `start`: `node dist/index.js`, `dev`).
- Modules in `apps/worker/src/`:
  - `config.ts`: Validates `DATABASE_URL`, optional session-pinned wakeup URL (`WORKER_WAKEUP_DATABASE_URL` or `DIRECT_URL` when `WORKER_LISTEN_ENABLED=true`; defaults cleanly to poll-only if `LISTEN` is disabled), `CREDENTIAL_ENCRYPTION_ACTIVE_KEY_VERSION`, `CREDENTIAL_ENCRYPTION_KEYS` (fail-fast on boot!), `OMS_WORKER_RUNTIME="1"`, `WORKER_ID`, `WORKER_BATCH_SIZE` (`1..25`, default `10`), `WORKER_CONCURRENCY` (`1..10`, default `3`), `WORKER_POLL_INTERVAL_MS` (`>= 1000`, default `5000`), `WORKER_LEASE_DURATION_MS` (default `60_000`), `WORKER_OAUTH_LOCK_DURATION_MS` (default `60_000`, aligned with `acquireTokenRefreshLockSchema` max `300_000`), `WORKER_HEARTBEAT_INTERVAL_MS` (`<= min(lease, oauthLock) / 3`, default `15_000` or `20_000` when both locks are `60_000`), `WORKER_HTTP_TIMEOUT_MS` (default `15_000`), `WORKER_SHUTDOWN_GRACE_MS` (default `25_000`), `WORKER_HEALTH_PORT` (optional local loopback HTTP health/readiness bind, e.g. `127.0.0.1`), and `enabledChannels` / `enabledJobTypes` (explicitly allowing an empty set `[]` while channels await `D11` verification). Never logs connection strings or credentials.
  - `context.ts`, `dispatcher.ts`, `runner.ts`, `reaper.ts`, `wakeup.ts`, `health.ts`, `logger.ts`, `index.ts`.

### 7.3 Startup, Health Checks, Graceful Shutdown & Crash Recovery
1. **Startup**: Validate env + encryption key ring (exit `1` immediately if invalid) -> verify PostgreSQL connectivity (`SELECT 1`) -> start optional internal health probe (`/healthz` checking DB ping + loop liveness, returning `200` or `503` when shutting down) -> start polling loop + exhausted-job reaper.
2. **Selected Wakeup Contract (Session-Pinned `LISTEN` + `DATABASE_URL` `pg_notify`, Correction 1):**
   - **Cron side (`apps/web`):** After passing `AuthRateLimit` cooldown, `/api/cron/trigger-sync-worker` executes `SELECT pg_notify('oms_sync_wakeup', '')` over standard `prisma` (`DATABASE_URL` transaction-mode pooler port `6543`). `pg_notify` works through transaction pooling and carries **zero** job IDs, workspace IDs, or payloads.
   - **Worker side (`@oms/worker`):** Persistent PostgreSQL `LISTEN` strictly requires a **dedicated, session-pinned connection** (direct PostgreSQL or a session-mode pooler endpoint proven to pin a backend session and pass notifications). Because `.env.example:75` configures `DIRECT_URL` as a Supabase session-mode pooler (`pooler.supabase.com:5432`) whose persistent `LISTEN`/`NOTIFY` behavior has **not** yet been runtime-verified in this repository, **runtime/deployment verification is mandatory** before enabling `WORKER_LISTEN_ENABLED=true` on the chosen `WORKER_WAKEUP_DATABASE_URL` / `DIRECT_URL` endpoint. `LISTEN` MUST NEVER use transaction-pooled `DATABASE_URL` (`6543`).
   - **Reconnect, Re-Registration, Error Handling & Polling Fallback:** On `pg.Client` connection error or close, `@oms/worker` logs a redacted operational warning (never printing connection strings or credentials), reconnects with bounded exponential backoff + jitter (`1s -> 30s`), re-executes `LISTEN oms_sync_wakeup` on the new session, and triggers an immediate catch-up poll upon re-registration. `pg_notify` hints are best-effort and can be lost during disconnects or if the endpoint drops notifications; **`WORKER_POLL_INTERVAL_MS` (`5_000 ms`) polling remains the guaranteed recovery/execution mechanism** so missed notifications never stall eligible jobs.
   - *(No private worker HTTP wakeup endpoint is used or specified.)*
3. **Bounded Concurrency & PgBouncer Discipline**: Semaphore limits concurrent active jobs (`<= WORKER_CONCURRENCY`, default `3`). Zero transactions remain open across external HTTP calls.
4. **Graceful Shutdown (`SIGINT` / `SIGTERM`)**: Stop claiming new jobs -> mark health probe `503` -> wait up to `WORKER_SHUTDOWN_GRACE_MS` (`25s < 60s` lease) for active jobs to finish `complete` / `fail` -> if timeout expires, abort active `AbortController`s cleanly without forcing corrupt status updates -> disconnect Prisma and exit `0`.
5. **Crash Recovery**: Crashed worker leases expire after `60s`; surviving workers reclaim retryable jobs via `SKIP LOCKED` (`leaseGeneration + 1`, `attempts + 1`), while `reapGlobalExhaustedSyncJobsForWorker` transitions expired `attempts >= maxAttempts` rows to `FAILED`.

---

## 8. Global Worker Authorization Contract (Resolves Blocker 3.2)

### 8.1 Honest Enforcement Boundaries & Limitations
In a single Node.js/TypeScript monorepo, `WeakSet` provenance alone is NOT sufficient if `apps/web` could freely import `@oms/database/worker-internal`. Therefore, isolation is enforced through **five coordinated layers**:
1. **Package Export Segregation (`packages/database/package.json`)**:
   - `@oms/database` (`src/index.ts`) and `@oms/database/server-auth` (`src/server-auth.ts`) remain **100% unchanged**, keeping all Batch 6/7 export tests green.
   - Add `"./worker-internal"` (`src/worker-internal.ts`) exclusively for `@oms/worker`. Direct deep imports into `dist/services/*` or `dist/transactions/*` remain blocked (`ERR_PACKAGE_PATH_NOT_EXPORTED`).
2. **Compile-Time & CI Import Prohibition in `apps/web`**:
   - Configure ESLint `no-restricted-imports` in `apps/web/eslint.config.mjs` banning `@oms/database/worker-internal` and `@oms/worker` across all `apps/web/src/**`.
   - Enforce a static unit test (extending `pre-3-3-hardening.test.mjs` / `batch7-closure.test.mjs`) failing CI if any file in `apps/web/src/**` or `packages/shared/**` imports `@oms/database/worker-internal` or `@oms/worker`.
   - **Documented Limitation**: Node.js `package.json` `"exports"` cannot provide OS-level memory isolation if malicious or misconfigured code inside the same monorepo manually bypasses lint/CI; therefore `apps/web` deployment artifacts MUST omit `@oms/worker` completely and CI import-boundary tests are mandatory.
3. **Runtime Capability Token (`WeakSet` + Process Role Check)**:
   - Unexported `VERIFIED_INTERNAL_WORKER_CONTEXTS = new WeakSet<object>()` + `Object.freeze()` mints `WorkerExecutionContext` (`kind: "INTERNAL_WORKER"`, `workerId`) solely inside `mintInternalWorkerContext` on `@oms/database/worker-internal`, which ALSO asserts `process.env.OMS_WORKER_RUNTIME === "1"` (never set in `apps/web`).
4. **Mutual Context Rejection**:
   - `requireServiceTenantContext` and `assertPlatformAdminContext` strictly **reject** `WorkerExecutionContext` (`CONTEXT_KIND_MISMATCH`).
   - `assertWorkerExecutionContext` strictly **rejects** `TenantContext`, `PlatformAdminContext`, and plain/forged objects.
5. **Per-Job Workspace-Scoped Execution**:
   - `claimGlobalPendingSyncJobsForWorker(workerCtx, input)` executes global `FOR UPDATE OF j SKIP LOCKED` ONLY to select eligible rows across workspaces, immediately calls `resolveSystemAccountContextInternal({ marketplaceAccountId: job.marketplaceAccountId, tx })` per claimed row to mint a genuine DB-derived `SYSTEM_VERIFIED_ACCOUNT` **`TenantContext`**, audits `SYNC_JOB_CLAIMED` under that `TenantContext`, and passes `(job, tenantContext)` to the dispatcher. Every downstream operation remains 100% workspace-scoped. No `bypassTenantCheck` flag or public cross-tenant execution HTTP endpoint is ever permitted.

---

## 9. Job Lifecycle, `TOKEN_REFRESH` Eligibility & Lease Fencing (Resolves Blocker 3.4)

### 9.1 Separate Eligibility Policies: Outbound Sync vs. `TOKEN_REFRESH`
Existing `claimPendingSyncJobs`, `assertSyncJobExecutable`, `heartbeatSyncJob`, and `completeSyncJob` enforce **4-condition outbound-sync eligibility** (`ACTIVE BUSINESS_OWNER`, `isActive === true`, `status === 'CONNECTED'`, `syncEnabled === true`) AND `completeSyncJob` mutates `MarketplaceAccount.lastSyncedAt = new Date()`.

**Therefore, `TOKEN_REFRESH` MUST NOT use `assertSyncJobExecutable`, `heartbeatSyncJob`, or `completeSyncJob`.** Under accepted Phase 3.2 Batch 6 OAuth policy (`sync-job.service.ts:233-254`, `batch6-services.test.mjs:1813-2030`):
- **Outbound Sync Jobs (`ORDER_SYNC`, `INVENTORY_PUSH`, `LISTING_SYNC`, `SHIPMENT_SYNC` — dormant in Phase 3.3):** Require `owner.role === 'BUSINESS_OWNER' && owner.status === 'ACTIVE' && account.isActive === true && account.status === 'CONNECTED' && account.syncEnabled === true`.
- **Token Refresh Jobs (`TOKEN_REFRESH` — only potentially active Phase 3.3 job type):** Require `owner.role === 'BUSINESS_OWNER' && owner.status === 'ACTIVE' && account.isActive === true && account.status IN ('CONNECTED', 'ERROR')` (permitting `status === 'ERROR'` and `syncEnabled === false`, while blocking `DISCONNECTED`, `SUSPENDED`, `isActive === false`, and suspended owner).

### 9.2 Dedicated Internal `TOKEN_REFRESH` Worker Lifecycle (`@oms/database/worker-internal`)
1. **Claim (`claimGlobalPendingSyncJobsForWorker`)**:
   - **Empty Set Safe Short-Circuit (Correction 3):** Because all marketplace channels start disabled until `D11` verification completes, `supportedChannels = []` (or `supportedJobTypes = []`) is a valid operating state. If `supportedChannels.length === 0` or `supportedJobTypes.length === 0`, `claimGlobalPendingSyncJobsForWorker` MUST short-circuit immediately and return `[]` (`0` claimed rows) **before** executing SQL — NEVER generating invalid `IN ()` SQL and NEVER omitting the channel/jobType restriction.
   - When non-empty, SQL `WHERE` clause filters strictly to `j."jobType"::text IN (${Prisma.join(supportedJobTypes)})` and `a."channel"::text IN (${Prisma.join(supportedChannels)})`, applying the job-type-appropriate eligibility predicate:
     - For `TOKEN_REFRESH`: `u."role" = 'BUSINESS_OWNER' AND u."status" = 'ACTIVE' AND a."isActive" = true AND a."status" IN ('CONNECTED', 'ERROR')`.
     - For outbound types (when enabled in future adapter phases): `... AND a."status" = 'CONNECTED' AND a."syncEnabled" = true`.
2. **Pre-HTTP Fencing & Coordinated Heartbeat Renewal (`assertTokenRefreshJobExecutableInternal` / `heartbeatTokenRefreshJobAndLockInternal`, Issue 2)**:
   - **Identified Service Gap in Phase 3.2:** Frozen `sync-job.service.ts` defines `DEFAULT_TOKEN_REFRESH_LOCK_DURATION_MS = 30_000` (30s) and `DEFAULT_JOB_LEASE_DURATION_MS = 60_000` (60s), with **no OAuth lock renewal method** (`heartbeatTokenRefreshLock` does not exist). Without renewal or aligned lock duration, an HTTP refresh exceeding 30s would lose the OAuth lock even while the 60s job lease remained active.
   - **Coherent Lifecycle & Narrowest Internal Operation:**
     - When `TOKEN_REFRESH` acquires the OAuth lock (`acquireTokenRefreshLock`), pass `lockDurationMs = WORKER_OAUTH_LOCK_DURATION_MS` (`60_000 ms`, valid within `acquireTokenRefreshLockSchema`'s `1_000..300_000 ms` bounds) and run a **single coordinated heartbeat** (`heartbeatTokenRefreshJobAndLockInternal` in `@oms/database/worker-internal`) every `WORKER_HEARTBEAT_INTERVAL_MS` (`<= min(jobLeaseDurationMs, oauthLockDurationMs) / 3`, i.e., `<= 20_000 ms`, or `<= 10_000 ms` if a 30s OAuth lock is ever used).
     - `heartbeatTokenRefreshJobAndLockInternal` executes inside one short `tx`: locks `User FOR SHARE -> MarketplaceAccount FOR UPDATE -> MarketplaceSyncJob FOR UPDATE` (preserving `User -> MarketplaceAccount -> MarketplaceSyncJob` lock order), verifies `assertAccountEligibleForTokenRefresh`, verifies **both** active job lease `(lockedBy, leaseGeneration, RUNNING, leaseExpiresAt > NOW())` **and** active OAuth lock `(tokenRefreshLockOwner = lockOwner, tokenRefreshGeneration = tokenRefreshGeneration, tokenRefreshExpiresAt > NOW())`, and atomically extends **both** `MarketplaceSyncJob.leaseExpiresAt` and `MarketplaceAccount.tokenRefreshExpiresAt`.
     - **Immediate Loss Cancellation:** Loss of **either** the job lease (`SYNC_JOB_LEASE_LOST`) **or** the OAuth refresh lock (`OAUTH_REFRESH_LOCK_LOST`) **or** account eligibility (`SYSTEM_ACCOUNT_INELIGIBLE` / `ACCOUNT_SUSPENDED`) immediately triggers `abortController.abort()`, cancelling the external OAuth HTTP request and skipping persistence.
3. **OAuth Refresh Lock Correlation & Timeout Handling**:
   - `TOKEN_REFRESH` handler uses deterministic `lockOwner = "worker:${workerId}:job:${job.id}:gen:${job.leaseGeneration}"`, acquires `acquireTokenRefreshLock` (`tx` 1), re-verifies job lease via `assertTokenRefreshJobExecutableInternal` before HTTP, and enforces `WORKER_HTTP_TIMEOUT_MS` (`15_000 ms` default, strictly `< oauthLockDurationMs`) via `AbortController`.
   - If the provider HTTP request times out or outlasts the lock duration: `AbortController` aborts HTTP -> worker attempts fenced `releaseTokenRefreshLock` (`lockOwner, tokenRefreshGeneration`; ignored safely if already expired/stolen -> `OAUTH_REFRESH_LOCK_LOST`) and calls `failSyncJob(..., { retryable: true })` (ignored safely if job lease was already lost -> `SYNC_JOB_LEASE_LOST`). A stale worker can NEVER persist credentials after another worker acquires a newer lock or generation.
4. **Safe Completion Without Updating `lastSyncedAt` (`completeTokenRefreshJobAndCredentialInternal`)**:
   - Inside one serializable-retried `tx`: locks `User FOR SHARE -> MarketplaceAccount FOR UPDATE -> MarketplaceSyncJob FOR UPDATE`; verifies BOTH job lease (`lockedBy`, `leaseGeneration`, `RUNNING`, `leaseExpiresAt > NOW()`) AND OAuth lock (`tokenRefreshLockOwner`, `tokenRefreshGeneration`, `tokenRefreshExpiresAt > NOW()`) AND `assertAccountEligibleForTokenRefresh`; computes `nextVersion`, encrypts payload with canonical AAD, deactivates old credential, inserts new `MarketplaceCredential`, clears `tokenRefreshLockOwner`/`tokenRefreshExpiresAt`/`lastError`, transitions `MarketplaceAccount.status` from `'ERROR'` to `'CONNECTED'` (if `ERROR`), sets `MarketplaceSyncJob.status = 'COMPLETED'`, increments `leaseGeneration + 1`, and writes `OAUTH_CREDENTIAL_ROTATED` + `SYNC_JOB_COMPLETED`.
   - **`MarketplaceAccount.lastSyncedAt` is NEVER modified by `TOKEN_REFRESH`.**

---

## 10. Retry, Failure, Dormant Jobs & Crash-Recovery Policies (`D12`)

### 10.1 Active vs. Dormant Job Types & Lifecycle Distinctions (Issue 1)
- **`TOKEN_REFRESH`**: Only potentially executable Phase 3.3 job type, strictly gated to channels whose authentication contract and token-refresh client are verified and enabled (`enabledTokenRefreshChannels`).
- **`ORDER_SYNC`, `INVENTORY_PUSH`, `LISTING_SYNC`, `SHIPMENT_SYNC`**: **Dormant** until Phases 3.4 / 3.7. Must remain `QUEUED` and MUST NOT be claimed, retried, exhausted, completed, or terminally failed by `@oms/worker`.
- **Mandatory Lifecycle Distinction across All Worker Operations:**
  1. **Unsupported / Dormant Jobs:** Both `claimGlobalPendingSyncJobsForWorker` and `reapGlobalExhaustedSyncJobsForWorker` short-circuit to `[]` when `supportedChannels` or `supportedJobTypes` is empty (never generating `IN ()` or dropping filters), and when non-empty filter strictly via `AND j."jobType"::text IN (${Prisma.join(supportedJobTypes)}) AND a."channel"::text IN (${Prisma.join(supportedChannels)})` joining `MarketplaceSyncJob j -> MarketplaceAccount a`. When no marketplace channels are enabled, `@oms/worker` remains healthy (`/healthz` `200`), continues normal polling without error logs or crash loops, and leaves dormant jobs `QUEUED`. Even after worker crashes or lease expiry, dormant jobs are never marked `FAILED` or exhausted by the Phase 3.3 reaper; any anomalously stuck `RUNNING` dormant row requires explicit admin action (`cancelSyncJobAdmin`/`requeueSyncJobAdmin`) or Phase 3.4/3.7 adapter activation.
  2. **Supported Jobs Genuinely Exhausting Retries (`TOKEN_REFRESH` on verified channels with `attempts >= maxAttempts` and expired lease):** Reaped to `FAILED` by `reapGlobalExhaustedSyncJobsForWorker` (`leaseGeneration + 1`, `SYNC_JOB_EXHAUSTED_REAPED`), freeing `MarketplaceSyncJob_active_account_job_key`.
  3. **Admin-Cancelled Jobs:** Cancelled via `cancelSyncJobAdmin` (`PlatformAdminContext`), setting `CANCELLED`, clearing lock, bumping `leaseGeneration + 1`, and recording `ADMIN_SYNC_JOB_CANCELLED`.

### 10.2 Defensive Guard When an Unsupported/Dormant Job Reaches Dispatcher (`D12`)
1. **Primary Defense:** `claimGlobalPendingSyncJobsForWorker` strictly requires non-empty `supportedJobTypes` & `supportedChannels`, preventing dormant jobs from being claimed.
2. **Defensive Dispatcher Guard (Unexpected Claim):** If an unsupported `(channel, jobType)` ever reaches the dispatcher:
   - **Stop immediately:** Do NOT call any marketplace API, do NOT call `completeSyncJob`, and do **NOT** call `failSyncJob({ retryable: false })` or consume `attempts`.
   - **Emit redacted diagnostic:** Log `WORKER_UNSUPPORTED_JOB_GUARD_ABORT` (`jobId`, `jobType`, `channel`, `leaseGeneration` — zero payload/PII/secrets).
   - **Safe Fenced Release (`releaseUnsupportedJobClaimInternal` in `@oms/database/worker-internal`):** Execute a fenced conditional update inside `tx` (`WHERE id = $1 AND workspaceId = $2 AND lockedBy = $3 AND leaseGeneration = $4 AND status = 'RUNNING' AND leaseExpiresAt > NOW()`), restoring `status = 'QUEUED'`, `lockedBy = NULL`, `leaseExpiresAt = NULL`, `attempts = GREATEST(0, attempts - 1)`, `leaseGeneration = leaseGeneration + 1`, and recording `AuditLog(WORKER_UNSUPPORTED_JOB_RELEASED)` without altering business status or `lastError`.
   - **Fallback on Fence Failure:** If the fenced release matches `0` rows (or fails), abort the worker task immediately without further DB writes; lease expiry + admin inspection/cancellation handle recovery.

### 10.3 Retry & Failure Policy (Supported `TOKEN_REFRESH` Jobs)
- Transient errors (network timeouts, HTTP `429`/`5xx`, DB `40001`/`40P01`): call `failSyncJob(tenantCtx, { ..., retryable: true })` -> backoff `min(300_000, 15_000 * 2^(attempts-1))`.
- Permanent auth/config failure (revoked refresh token, invalid client config, decrypt tamper): call `failSyncJob(tenantCtx, { ..., retryable: false, errorMessage: redacted })` -> `FAILED`; if refresh token revoked by marketplace, transition `MarketplaceAccount.status = 'ERROR'` under lock so UI prompts seller reconnection.
- Preserve existing `cancelSyncJobAdmin`, `requeueSyncJobAdmin`, and `reapGlobalExhaustedSyncJobsForWorker` (`expireExhaustedSyncJobs` semantics).

---

## 11. Cron Trigger Architecture & Abuse Prevention (`D4`, `D10`) (Resolves Blocker 3.3)

### 11.1 Trigger-Only Endpoint (`apps/web/src/app/api/cron/trigger-sync-worker/route.ts`)
- **Role:** Strictly a secured trigger/wakeup endpoint (`POST` and `GET`). **Never claims jobs, never runs `runWorkerTick`, never decrypts credentials, never calls marketplace APIs.**
- **Authentication:** Modeled on [cleanup-rate-limits/route.ts](file:///C:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/api/cron/cleanup-rate-limits/route.ts):
  - Rejects with `401 Unauthorized` if `process.env.CRON_SECRET` is missing or whitespace-empty.
  - Compares `Authorization: Bearer <token>` or `x-cron-secret` exclusively via constant-time `safeSecretCompare`.
- **Input Isolation:** Strictly ignores/rejects any `jobId`, `workspaceId`, `marketplaceAccountId`, or override parameters (returns `400` if targeting parameters are supplied in query/JSON body).

### 11.2 Separation of Trigger Abuse Control, Worker Safety & Sweep Coordination
1. **Trigger Abuse Control (PgBouncer-Safe Atomic Cooldown):**
   - Inspecting `schema.prisma:106-122`, `AuthRateLimit` is an existing table with `bucketKey String @unique`, `bucketType String`, `windowStartTime DateTime`, `blockedUntil DateTime?`, `lastAttemptAt DateTime`, `updatedAt DateTime`.
   - Using `AuthRateLimit` via a dedicated non-auth `bucketType = "CRON_SYNC_TRIGGER"` and deterministic `bucketKey = "cron:sync_worker_trigger:v1"` (noting `cleanupExpiredRateLimits` only prunes rows older than 24h where `blockedUntil < cutoff`, so active cooldowns are never deleted), execute a single atomic statement:
     ```sql
     INSERT INTO "AuthRateLimit" (
       "id", "bucketKey", "bucketType", "attempts",
       "windowStartTime", "blockedUntil", "cooldownCount",
       "lastAttemptAt", "createdAt", "updatedAt"
     )
     VALUES (
       $1, 'cron:sync_worker_trigger:v1', 'CRON_SYNC_TRIGGER', 1,
       NOW(), NOW() + ($2::double precision * INTERVAL '1 millisecond'), 0,
       NOW(), NOW(), NOW()
     )
     ON CONFLICT ("bucketKey") DO UPDATE
     SET "attempts" = "AuthRateLimit"."attempts" + 1,
         "windowStartTime" = NOW(),
         "blockedUntil" = NOW() + ($2::double precision * INTERVAL '1 millisecond'),
         "lastAttemptAt" = NOW(),
         "updatedAt" = NOW()
     WHERE "AuthRateLimit"."blockedUntil" IS NULL
        OR "AuthRateLimit"."blockedUntil" <= NOW()
     RETURNING "blockedUntil";
     ```
   - If `0` rows returned -> cooldown active (`15_000 ms` default) -> return `200 OK { ok: true, triggered: false, skippedReason: "COOLDOWN_ACTIVE" }` cleanly.
   - If `1` row returned -> execute `SELECT pg_notify('oms_sync_wakeup', '');` over the same `prisma` (`DATABASE_URL` `6543`) connection and return `200 OK { ok: true, triggered: true }`. Repeated requests remain completely safe and idempotent.
   - **No session-level `pg_try_advisory_lock` is ever used** (incompatible with PgBouncer transaction pooling on port `6543`).
2. **Worker Execution Safety:** Handled independently inside persistent `@oms/worker` via `FOR UPDATE OF j SKIP LOCKED`, `leaseGeneration` fencing, and `WORKER_CONCURRENCY` bounds. (`SKIP LOCKED` ensures safe non-overlapping row claims across concurrent workers, NOT single-sweep serialization.)
3. **Sweep Coordination:** A single global sweep lock is **not** required because `SKIP LOCKED` + per-job `leaseGeneration` safely coordinates competing workers. Repeated cron trigger calls are completely safe and idempotent.

---

## 12. Marketplace Connection Architecture

New tenant-scoped service `packages/database/src/services/marketplace-connection.service.ts` (exported via `services/index.ts`, requiring `requireServiceTenantContext(ctx)` and `.noUnknown(true)` Yup schemas):
1. `listWorkspaceMarketplaceConnections(ctx)` — Returns workspace `MarketplaceAccount` rows with redacted credential metadata (`id, version, keyVersion, isActive, expiresAt, rotatedAt, revokedAt, createdAt` — never `encryptedPayload`) + channel capability flags from the verified registry.
2. `getWorkspaceMarketplaceConnection(ctx, accountId)` — Workspace-scoped detail + credential version metadata history (zero ciphertext/plaintext) + recent jobs.
3. `connectOrReconnectMarketplaceAccount(ctx, input)` — Rejects `MEESHO` (`400 UNSUPPORTED_MARKETPLACE_CHANNEL`) and any channel whose real auth validation flow is not yet verified/enabled (`503 MARKETPLACE_CONNECTION_UNVERIFIED`). When verified, runs provider validation outside `$transaction`, then atomically locks account, derives `nextVersion`, encrypts via `CredentialVault` (§4.5), deactivates old credential, inserts new `MarketplaceCredential`, updates `MarketplaceAccount`, and writes `AuditLog`.
4. `disconnectMarketplaceAccount(ctx, input)` — Locks `MarketplaceAccount FOR UPDATE`, sets `status = 'DISCONNECTED'`, `syncEnabled = false`, clears refresh lock + bumps `tokenRefreshGeneration`, revokes active credential (`isActive = false, revokedAt = now`), cancels queued jobs (`leaseGeneration + 1`), and audits `MARKETPLACE_ACCOUNT_DISCONNECTED`.
5. `setMarketplaceAccountSyncEnabled(ctx, input)` — Toggles `syncEnabled` only while `isActive === true` and `status === 'CONNECTED'` (rejects suspended/disconnected/error accounts with `409`), auditing `MARKETPLACE_SYNC_TOGGLED`.

---

## 13. Verified vs. Unverified Marketplace Capabilities (`D11`)

Separating the **5 required verification stages** explicitly (documentation availability does NOT verify or enable an authentication contract):

| Stage | Amazon India (`AMAZON`) | Flipkart (`FLIPKART`) | Meesho (`MEESHO`) |
|---|---|---|---|
| **1. Official API Documentation Available** | **Yes** (`developer-docs.amazon.com/sp-api/`, Restricted Role/RDT/DPP initiated) | **Yes** (`seller.flipkart.com/api-docs/FMSAPI.html`, approved first live integration in Phase 3.4) | **No** (official third-party API & webhooks unverified) |
| **2. Exact Authentication Contract Verified** | **UNRESOLVED** (SaaS App Store OAuth redirect vs. seller private LWA credentials + exact India endpoints/scopes unverified) | **UNRESOLVED** (exact current token endpoint, `client_credentials` vs. Partner OAuth mode, and seller permission model unverified; RPS & `eventId` uniqueness also unverified) | **Unavailable / Unverified** |
| **3. Credentials & Developer Access Available** | **Pending** (Restricted Role / DPP approval & sandbox credentials pending) | **Pending** (developer portal access & test seller credentials pending verification) | **None** |
| **4. Real Auth/Validation Flow Implemented & Tested** | **Not Yet Implemented** | **Not Yet Implemented** | **Blocked** |
| **5. Connection Capability Enabled for Sellers** | **Disabled until Stages 2–4 verified** | **Disabled until Stages 2–4 verified** | **Disabled / Unavailable** (planned manual CSV/XLSX in Phase 3.4) |

- **Critical Principle (`D11` & Empty-Channel Safe Operation):** Implementation of **Batch 1 (Credential Vault)**, **Batch 2 (`@oms/worker`)**, **Batch 3 (Secured Cron)**, and **Batch 4/5 shared infrastructure** is **NOT blocked** by unavailable live Amazon/Flipkart credentials. Operating with **zero enabled channels (`supportedChannels = []`)** is a normal initial state: no channel becomes enabled merely because `/integrations/[channel]` or a connection API route exists, and `@oms/worker` stays healthy returning `0` claimed/reaped jobs until Stages 2–4 are verified with real contracts and credentials.

---

## 14. Integrations UI Routes & User Workflows (`D6`)

Reuse exact routes under `apps/web/src/app/integrations/*` (`force-dynamic`, `await requireWorkspace()`, `ShellContextProvider`, `AppShell`, Formik + Yup, `AlertDialog`):
1. **`/integrations` ([page.tsx](file:///C:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/integrations/page.tsx)):** Server-loaded workspace accounts + channel verification flags. Displays honest states: `Connected`, `Disconnected`, `Error`, `Suspended`, and `Unavailable` (`MEESHO`, plus clear `"Awaiting API Verification"` / `"Coming Soon"` state if a channel's auth contract is not yet enabled). Fixes `IntegrationsClient.tsx:94` hardcoded `PENDING` bug and removes unverified `"OAuth 2.0 PKCE Handshake"` claim (`line 145`).
2. **`/integrations/[channel]` ([channel]/page.tsx](file:///C:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/integrations/%5Bchannel%5D/page.tsx)):**
   - **`meesho`:** Unavailable card only (zero inputs, zero connect action, honest note on future Phase 3.4 CSV/XLSX).
   - **`amazon` / `flipkart`:** Displays connected workspace accounts (redacted metadata only: `displayName`, `externalSellerId`, `version`, `keyVersion`, `expiresAt`, `lastSyncedAt`, `syncEnabled`, redacted `lastError`), disconnect (`AlertDialog`), sync toggle, and connect/reconnect form **enabled strictly once channel Stage 2–4 verification completes** (write-only `type="password"` inputs, never prefilled from DB).
3. **`/integrations/sync-history` ([sync-history/page.tsx](file:///C:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/integrations/sync-history/page.tsx)):** Displays workspace-scoped `MarketplaceSyncJob` rows (`id`, `channel`, `displayName`, `jobType`, `status`, `attempts/maxAttempts`, `scheduledAt`, `startedAt`, `completedAt`, derived `completedAt - startedAt` or `"—"`, redacted `lastError`) and real status counts. Removes fabricated `"100%"` / `"0ms"` / `recordsCount` / `triggerSource` / `"Captures full HTTP request headers"` placeholders with **zero schema changes**.

---

## 15. Audit & Observability Requirements (Resolves Blocker 3.10)

### 15.1 Canonical Phase 3.3 Audit Action Taxonomy
Reuse existing `BATCH6_AUDIT_ACTIONS` (`SYNC_JOB_*`, `OAUTH_REFRESH_LOCK_*`, `OAUTH_CREDENTIAL_ROTATED`, `WEBHOOK_EVENT_*`, `ADMIN_*`) verbatim. Add `PHASE_3_3_AUDIT_ACTIONS` in `packages/shared/src/constants.ts` with one canonical name per event:
- `MARKETPLACE_ACCOUNT_CONNECTED`
- `MARKETPLACE_CREDENTIAL_ROTATED`
- `MARKETPLACE_ACCOUNT_DISCONNECTED`
- `MARKETPLACE_SYNC_TOGGLED`
- `CREDENTIAL_ENCRYPTION_KEY_ROTATED`
- `WORKER_UNSUPPORTED_JOB_RELEASED`
- `WORKER_JOB_LEASE_LOST`
- `CRON_SYNC_TRIGGERED`

### 15.2 Mandatory Redaction Rules
Extend `REDACTED_KEYS` (`audit.ts`) and `STRICT_AUDIT_REDACTED_KEYS` (`audit-strict.ts`) with: `encryptionkey`, `masterkey`, `credentialencryptionkeys`, `ciphertext`, `ct`, `iv`, `authtag`, `tag`, `edek`, `lwarefreshtoken`, `appsecret`, `clientsecret`, `cookie`, `setcookie`.
- Never log plaintext credentials, ciphertext/encrypted payloads, encryption keys, access/refresh tokens, client/app secrets, `Authorization` headers, cookies, URL query tokens, raw provider HTTP responses, or seller PII.
- Allowed non-secret diagnostic metadata: `marketplaceAccountId`, `channel`, `keyVersion`, `credentialVersion`, `jobId`, `jobType`, `status`, `leaseGeneration`, `attempts`, `durationMs`.

---

## 16. Threat Model & Security Controls

| Threat Vector | Control |
|---|---|
| **DB Dump / SQL Read Compromise** | AES-256-GCM + fresh 12B IV + 16B tag; 32B keys stored only in server env, separate from DB snapshots. |
| **Ciphertext Cross-Tenant Swap** | Canonical JSON AAD (`s, ws, acct, ver`) fails GCM auth immediately on workspace/account/version mismatch. |
| **Worker Context Escalation** | `@oms/database/worker-internal` subpath + `apps/web` ESLint `no-restricted-imports` + CI static import tests + `WeakSet` + `OMS_WORKER_RUNTIME="1"` + mutual context rejection. |
| **Token Refresh vs. Outbound Sync Bypass** | Separate `assertAccountEligibleForTokenRefresh` vs outbound checks; `TOKEN_REFRESH` never updates `lastSyncedAt`; OAuth lock correlated with job lease. |
| **Stale OAuth / Job Lease Overwrite** | Conditional atomic `UPDATE` fencing on both `leaseGeneration` and `tokenRefreshGeneration`; `AbortController` halts HTTP on heartbeat loss. |
| **Dormant Job Poisoning** | Both `claimGlobalPendingSyncJobsForWorker` and `reapGlobalExhaustedSyncJobsForWorker` SQL exclude dormant types/channels; defensive dispatcher guard releases safely via fenced update without calling `failSyncJob`. |
| **Cron Replay / Abuse** | Fail-closed `401` on missing/invalid `CRON_SECRET`; `safeSecretCompare`; zero `jobId`/`workspaceId` inputs; PgBouncer-safe atomic `AuthRateLimit` cooldown + `pg_notify` hint only. |
| **Incomplete Key Retirement** | Gate A requires `COUNT(*) = 0` across **all** active, inactive, rotated, and retained revoked rows; Gate B requires documented backup/PITR retention clearance + explicit operator sign-off before key removal. |
| **Empty Channel-Set SQL / Loop** | `supportedChannels = []` short-circuits `claim` and `reap` to `[]` (never `IN ()` or dropped `WHERE`), keeps `@oms/worker` healthy with zero error loops, and leaves dormant jobs `QUEUED`. |
| **Secret Leaks in UI / Logs / Audit** | Write-only UI inputs, strict projections omitting `encryptedPayload`, `STRICT_AUDIT_REDACTED_KEYS`, structured logger sanitizer. |

---

## 17. Testing Strategy

- **Offline Unit Tests (`packages/shared/tests/unit/*.test.mjs`)**:
  - **Canonical AAD & Vault:** Exact canonical UTF-8 AAD byte stability, field-order invariance check, invalid/control-char/empty identifier rejection, cross-workspace/cross-account/version substitution failures, synchronous `encryptSync` / `decryptSync` interoperability, future `RemoteKmsCipherProvider` outside-tx + version-conflict (`409 CREDENTIAL_VERSION_CONFLICT`) test, unique 12B IVs, tampered tag/IV/ct/`kid` rejection, missing/short/malformed/mismatched `CREDENTIAL_ENCRYPTION_*` fail-closed across all `NODE_ENV`s with zero hardcoded fallbacks and zero secret leakage in errors.
  - **Key-Retirement Policy Negative Tests:** Explicitly prove the application's retirement gate rejects key removal when (a) any `isActive = true` row references `"v1"`, (b) any `isActive = false` inactive/rotated historical row still references `"v1"`, (c) any retained `revokedAt IS NOT NULL` row still references `"v1"`, or (d) operational `backupRetentionCleared` / operator sign-off flag is `false` or missing. *(Tests verify the application's policy decision under missing/false clearance and do NOT claim to prove external backup contents or snapshot expiration.)*
  - **Worker Boundary, Empty-Channel & Dispatch:** Preserved `@oms/database` + `@oms/database/server-auth` export tests, static CI check guaranteeing `apps/web` & `packages/shared` never import `@oms/database/worker-internal` or `@oms/worker`, `WeakSet` forgery & cross-kind rejection, **empty `supportedChannels = []` short-circuit returning `[]` on both `claim` and `reap` without invalid `IN ()` SQL or worker error loops**, dormant job exclusion across **both** claim AND `reapGlobalExhaustedSyncJobsForWorker` + fenced release guard (zero `failSyncJob`), `TOKEN_REFRESH` eligibility (`ERROR` + `syncEnabled=false` allowed; `lastSyncedAt` untouched), coordinated `heartbeatTokenRefreshJobAndLockInternal` OAuth+job renewal, listener reconnect re-registration, & `AbortController` stop on either lease/lock loss or HTTP timeout.
  - **Cron & Connection:** `/api/cron/trigger-sync-worker` `401` on missing/invalid secret, `200` on valid secret (`pg_notify` invoked), cooldown debounce, `400` on `jobId`/`workspaceId` injection, `MEESHO` fail-closed rejection, strict Yup `.noUnknown()` checks, `pre-3-3-hardening.test.mjs` preservation.
- **Live PostgreSQL Integration Tests (`packages/shared/tests/integration/*.test.mjs`, under `safety-guard.mjs`):**
  - Multi-workspace `SKIP LOCKED` claims without double-claims, empty `supportedChannels = []` claim & reaper returning `[]` cleanly, `TOKEN_REFRESH` on `ERROR` + `syncEnabled=false` preserving `lastSyncedAt`, coordinated `heartbeatTokenRefreshJobAndLockInternal` vs concurrent suspension/disconnect/lock-steal race, dormant job claim & reaper exclusion (including post-crash expired `RUNNING` dormant row left un-exhausted), fenced key-ring rotation (`v1 -> v2` + full `COUNT(*) = 0` check across active/inactive/rotated/revoked rows), runtime verification of `LISTEN` / `pg_notify` on the session-pinned wakeup URL + poll fallback recovery on disconnect, cron `AuthRateLimit` atomic cooldown race, and 22-table zero-residual cleanup.

---

## 18. Master Acceptance Criteria

1. AES-256-GCM vault, single canonical AAD, `LocalCredentialCipherProvider` sync vs. `RemoteKmsCipherProvider` async boundary, zero-fallback env validation, Automated Database Gate (`COUNT(*) = 0` across active/inactive/rotated/revoked rows), and External Backup/PITR Gate (documented retention evidence + explicit operator sign-off; no automated external backup verification claimed) verified.
2. `@oms/worker` builds/lints/typechecks under Turbo, runs as a persistent process (`D10`) with poll recovery (`WORKER_POLL_INTERVAL_MS`) + session-pinned `LISTEN` when verified/enabled, handles `supportedChannels = []` safely without `IN ()` SQL errors or error loops, enforces `@oms/database/worker-internal` boundaries, renews OAuth+job leases coherently, handles `TOKEN_REFRESH` cleanly without touching `lastSyncedAt`, and protects dormant jobs across claim, reaper, and crash recovery (`D12`).
3. `/api/cron/trigger-sync-worker` enforces `CRON_SECRET` (`safeSecretCompare`), rejects targeting params, and uses PgBouncer-safe atomic `AuthRateLimit` cooldown + `pg_notify` without session advisory locks.
4. `MarketplaceConnectionService` and `/integrations/*` UI reflect real workspace data, enforce `requireWorkspace()`, echo zero secrets, show Meesho honestly as Unavailable, and keep unverified channels disabled until Stages 2–4 (`D11`) pass.
5. All Batches 1–7 offline (`214+`) and live PG (`78+`) suites, `pre-3-3-hardening`, `db:validate`, `db:migrate:status`, `typecheck`, `lint`, and `build` pass with zero schema changes.

---

## 19. Operational & Deployment Requirements

- **Server-Only Env Vars (Do Not Modify `.env*` Now):** `DATABASE_URL` (`6543` transaction pooler), `DIRECT_URL` (`5432` session-mode pooler in `.env.example`) / optional `WORKER_WAKEUP_DATABASE_URL` (session-pinned endpoint if `WORKER_LISTEN_ENABLED=true`), `CREDENTIAL_ENCRYPTION_ACTIVE_KEY_VERSION`, `CREDENTIAL_ENCRYPTION_KEYS`, `CRON_SECRET`, `OMS_WORKER_RUNTIME="1"`, `WORKER_ID`, `WORKER_BATCH_SIZE`, `WORKER_CONCURRENCY`, `WORKER_POLL_INTERVAL_MS`, `WORKER_LEASE_DURATION_MS`, `WORKER_OAUTH_LOCK_DURATION_MS`, `WORKER_HEARTBEAT_INTERVAL_MS`, `WORKER_HTTP_TIMEOUT_MS`, `WORKER_SHUTDOWN_GRACE_MS`, optional `WORKER_HEALTH_PORT`, plus verified provider app creds once confirmed.
- **Pooler & `LISTEN` Compatibility:** Short transactions only; zero session advisory locks; zero external HTTP inside `$transaction`; `LISTEN` requires a dedicated, session-pinned connection (never `DATABASE_URL` `6543`) and **must be runtime-verified** against the target deployment endpoint before enabling `WORKER_LISTEN_ENABLED=true` (otherwise run safely in poll-only mode). Never print connection strings or credentials in logs or docs.
- **Provider-Agnostic Persistent Worker Deployment:** `@oms/worker` runs independently via `npm start --workspace=@oms/worker` with health probe and `SIGTERM` graceful drain; key backups stored separately from PostgreSQL backups/PITR.

---

## 20. Risks, Dependencies & Unresolved Prerequisites

1. **Amazon India SP-API Auth Contract (`D11` Prerequisite):** Confirm SaaS App Store OAuth vs. seller private LWA credentials, exact India endpoint/scopes, and Restricted Role / DPP / sandbox credential availability before enabling Amazon connection in Batch 4.
2. **Flipkart Seller API Auth Contract (`D11` Prerequisite):** Confirm exact current token endpoint (`client_credentials` vs. Partner OAuth), seller permissions, and test seller credentials before enabling Flipkart connection in Batch 4.
3. **Session-Pinned `LISTEN` / `NOTIFY` Deployment Verification:** `.env.example` formats `DIRECT_URL` as a Supabase session-mode pooler (`pooler.supabase.com:5432`); runtime verification in the target environment is required before enabling `WORKER_LISTEN_ENABLED=true` (otherwise worker relies safely on polling).
4. **Pre-3.3 Browser Smoke Check:** Interactive authenticated Seller + Admin browser smoke test remains pending live execution.

---

## 21. Explicit Exclusions

- Phase 3.4 (Flipkart order/inventory/listing/shipment sync, Meesho CSV/XLSX, core OMS UI wiring), Phase 3.5 (Returns/RTO/QC), Phase 3.6 (Settlements/Reconciliation), Phase 3.7 (Amazon full sync, Reporting, Redis/BullMQ), serverless `runWorkerTick` inside `apps/web`, PostgreSQL RLS, new `/admin/*` UI scope, and any Prisma schema/migration changes.

---

## 22. Batch-by-Batch Implementation Roadmap (`Batches 1–6`)

### Batch 1 — Credential Vault
- **Dependencies:** Frozen Phase 3.2 Batches 1–7.
- **Files/Modules:** `packages/database/src/security/{credential-vault,key-ring,aad}.ts`, `packages/shared/src/constants.ts`, `packages/database/src/transactions/audit-strict.ts`.
- **Reused Contracts:** `MarketplaceCredential`, `AuditLog`, `appendTransactionalAuditEvent`, `withSerializableRetry`.
- **New Contracts:** `LocalCredentialCipherProvider` (`encryptSync` / `decryptSync`), `RemoteKmsCipherProvider` (`encryptAsync` / `decryptAsync`), `buildCredentialAadBytes`, `CredentialVault` (`encryptForCredential`, `decryptCredentialRow`, `reencryptCredentialInTx`), `validateCredentialKeyRing`.
- **Security & Tests:** Zero-fallback fail-closed config, canonical AAD & interoperability tests, rotation & tamper tests, negative key-retirement tests (active/inactive/rotated/revoked/backup-window); `0` DB/schema impact; rollback reverts additive files.

### Batch 2 — Internal Worker (`@oms/worker`)
- **Dependencies:** Batch 1.
- **Files/Modules:** `apps/worker/{package.json,tsconfig.json,src/*}` (incl. `pg` session-pinned `LISTEN` client + reconnect/poll recovery), `packages/database/src/worker-internal.ts`, `packages/database/package.json` (`"./worker-internal"`), `apps/web/eslint.config.mjs` (`no-restricted-imports`).
- **Reused Contracts:** `resolveSystemAccountContextInternal`, `assertAccountEligibleForTokenRefresh`, `acquireTokenRefreshLock`, `releaseTokenRefreshLock`, `failSyncJob`, `redactSyncErrorMessage`.
- **New Contracts:** `WorkerExecutionContext` (`WeakSet` + `OMS_WORKER_RUNTIME`), `claimGlobalPendingSyncJobsForWorker`, `assertTokenRefreshJobExecutableInternal`, `heartbeatTokenRefreshJobAndLockInternal`, `completeTokenRefreshJobAndCredentialInternal`, `releaseUnsupportedJobClaimInternal`, `reapGlobalExhaustedSyncJobsForWorker`.
- **Security & Tests:** Import-boundary CI tests, empty `supportedChannels = []` short-circuit & healthy-polling tests, dormant-job exclusion across claim & reaper + fenced release tests, `TOKEN_REFRESH` eligibility & non-mutation of `lastSyncedAt`, coordinated OAuth+job renewal & HTTP timeout tests, live PG `SKIP LOCKED` + lease/OAuth-lock loss races; `0` DB/schema impact.

### Batch 3 — Secured Cron
- **Dependencies:** Batch 2.
- **Files/Modules:** `apps/web/src/app/api/cron/trigger-sync-worker/route.ts`.
- **Reused Contracts:** `safeSecretCompare`, `AuthRateLimit` atomic UPSERT pattern (`bucketType = 'CRON_SYNC_TRIGGER'`), `proxy.ts` `/api/*` bypass.
- **New Contracts:** `POST`/`GET` `/api/cron/trigger-sync-worker` trigger-only handler (`PgBouncer`-safe cooldown + `SELECT pg_notify('oms_sync_wakeup', '')`).
- **Security & Tests:** `401` missing/invalid secret tests, parameter-rejection tests, atomic cooldown concurrency tests; `0` DB/schema impact.

### Batch 4 — Marketplace Connection Services
- **Dependencies:** Batches 1 & 2 (channel activation gated on `D11` Stages 2–4 verification).
- **Files/Modules:** `packages/database/src/services/marketplace-connection.service.ts`, `packages/database/src/services/index.ts`, `packages/shared/src/{constants,types/index,validation/index}.ts`, `apps/worker/src/dispatcher.ts`.
- **Reused Contracts:** `requireServiceTenantContext`, `MarketplaceAccount`, `MarketplaceCredential`, `appendTransactionalAuditEvent`.
- **New Contracts:** `listWorkspaceMarketplaceConnections`, `getWorkspaceMarketplaceConnection`, `connectOrReconnectMarketplaceAccount`, `disconnectMarketplaceAccount`, `setMarketplaceAccountSyncEnabled`.
- **Security & Tests:** External HTTP strictly outside `tx`, `MEESHO` blocked, unverified channels disabled, strict `.noUnknown()` & live PG connect/rotate/disconnect tests; `0` DB/schema impact.

### Batch 5 — Integrations UI (`/integrations/*`)
- **Dependencies:** Batch 4.
- **Files/Modules:** `apps/web/src/app/integrations/{page,IntegrationsClient,[channel]/page,sync-history/page,sync-history/SyncHistoryClient}.tsx`, `apps/web/src/actions/integrations.ts`.
- **Reused Contracts:** `requireWorkspace()`, `ShellContextProvider`, `StatusBadge`, `DataTable`, `AlertDialog`, Formik+Yup, `listSyncJobs`.
- **New Contracts:** `connectMarketplaceAction`, `reconnectMarketplaceAction`, `disconnectMarketplaceAction`, `toggleMarketplaceSyncAction`.
- **Security & Tests:** Server-derived `workspaceId`, write-only secret inputs, honest `Meesho` unavailable view, real sync history, `pre-3-3-hardening.test.mjs` pass; `0` DB/schema impact.

### Batch 6 — Final Verification & Acceptance Closure
- **Dependencies:** Batches 1–5.
- **Files/Modules:** `packages/shared/tests/{unit,integration}/phase3-3-closure.test.mjs`.
- **Tests & Gates:** `db:validate`, `db:migrate:status`, `typecheck`, `lint`, `npm test`, `npm run test:integration -- --fail-fast` (`0` residual rows across 22 tables), `npm run build`, `npm audit --omit=dev`, and full non-regression proof for frozen Phase 3.1/3.2.
