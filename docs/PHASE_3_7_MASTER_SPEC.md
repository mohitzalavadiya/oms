# OMS Phase 3.7 Master Specification — Amazon SP-API Integration (India)

> **Status:** Batch 1, 2 & 3 Accepted & Frozen (`2026-12-09`); Batch 4 Implemented (Pending Independent Audit)  
> **Implementation Authorization:** Batch 1–3 FROZEN (with Batch 4 callback browser UX-only extension); Batch 4 Implemented (Not Yet Accepted/Frozen)  
> **External Prerequisites:** Amazon SP-API public-app registration, application approval, and live seller authorization remain externally unverified.
> **Authoritative Baseline:** `PROJECT_MASTER_CONTEXT.md`, Frozen Phase 3.1–3.6 Specifications

---

## 1. Current Architecture Findings
- **Credential Vault (`packages/database/src/security/`):** `credential-vault.ts`, `key-ring.ts`, and `aad.ts` implement AES-256-GCM encryption with key-ring rotation and AAD binding (`workspaceId`, `marketplaceAccountId`, `version`). Existing `MarketplaceCredential` supports encrypted JSON payloads without schema changes.
- **Worker & Cron (`apps/worker/`, `apps/web/src/app/api/cron/trigger-sync-worker/route.ts`):** Existing PostgreSQL-backed `MarketplaceSyncJob` queue, exponential backoff, and `cron-trigger.service.ts` handle async marketplace jobs without Redis or BullMQ.
- **Order & Inventory Services (`packages/database/src/services/order.service.ts`):** Workspace-scoped `Order` and `OrderItem` creation, idempotency, and inventory reservation (`Order -> OrderItem -> InventoryBalance`) are established and frozen.
- **Integrations UI (`apps/web/src/app/integrations/`):** `IntegrationsClient.tsx`, `[channel]/ChannelDetailClient.tsx`, and `sync-history/SyncHistoryClient.tsx` already exist for channel connections and sync history.

---

## 2. Verified Amazon SP-API Requirements (India)
- **Marketplace:** India (`amazon.in`), Marketplace ID `A21TJRUUN4KGV` (EMEA routing).
- **Endpoints:** Production `https://sellingpartnerapi-eu.amazon.com`; Sandbox `https://sandbox.sellingpartnerapi-eu.amazon.com`; AWS Region `eu-west-1`.
- **Authentication (LWA OAuth 2.0):** Token endpoint `https://api.amazon.com/auth/o2/token` (`authorization_code` for initial connect, `refresh_token` for ongoing sync). Access tokens are short-lived (1 hour) and passed via `x-amz-access-token`.
- **Orders API (`v2026-01-01`):**
  - `searchOrders` (`POST /orders/2026-01-01/orders/search` or `v2026-01-01` search operation) and `getOrder` (`GET /orders/2026-01-01/orders/{orderId}`) with `includedData` selection and consolidated order-item payloads (no `v0` integration).
  - `MarketplaceIds=A21TJRUUN4KGV`, new `v2026-01-01` fulfillment statuses, fulfillment channels, and pagination tokens with expiry.
- **PII / Role-Based Access (`v2026-01-01`):**
  - Non-PII order synchronization is permitted without PII roles (`D3.7-2`); do not request buyer/recipient PII until Amazon roles are approved. Fail closed if Amazon denies access.
- **Public SP-API Application Prerequisite:**
  - Multi-tenant SaaS requires public SP-API developer registration, application approval/listing, registered OAuth redirect URI, and Seller Central OAuth authorization (private self-authorization is not sufficient).

---

## 3. Explicit Assumptions & Unresolved External Prerequisites
1. **Unverified Until Developer Console Setup:** SP-API Application ID, LWA `client_id` / `client_secret`, and Seller Central OAuth callback URL.
2. **Restricted Role Gate:** PII/shipping-address retrieval via RDT requires Amazon app review approval.
3. **Sandbox Limitation:** Amazon SP-API Sandbox returns static/canned responses and does not mirror live throttling or full order-item edge cases.

---

## 4. Included & Excluded Scope
- **Included (Phase 3.7):**
  - Amazon Seller OAuth connect/disconnect & LWA credential storage in Credential Vault.
  - Connection verification (`getMarketplaceParticipations` / LWA refresh check).
  - Incremental & initial `Orders v0` + `OrderItems` synchronization into `Order` / `OrderItem`.
  - Idempotent order status & cancellation updates.
  - Sync history, rate-limit backoff, and retryable error diagnostics.
- **Excluded (Deferred):**
  - FBA/MFN shipment label generation, inventory feed push, listing/catalog creation, and automated SP-API settlement reports (manual CSV/XLSX in Phase 3.6 remains authoritative).
  - Meesho manual CSV/XLSX and gated Flipkart integrations remain unchanged.

---

## 5. Data Model & Migration Impact
- **No schema changes required for Batch 1–2:** `MarketplaceAccount` (`channel = AMAZON`), `MarketplaceCredential` (encrypted LWA `refreshToken` + `sellingPartnerId`), `MarketplaceSyncJob`, `Order`, `OrderItem`, and `AuditLog` already exist.
- Any future cursor/checkpoint field can use `MarketplaceAccount` metadata or `MarketplaceSyncJob` payload without breaking frozen schemas.

---

## 6. Credential & Authorization Lifecycle
- Seller authorizes via Seller Central OAuth -> server exchanges `spapi_oauth_code` at `https://api.amazon.com/auth/o2/token` -> `refresh_token` is encrypted via `CredentialVault` (AES-256-GCM + AAD) and persisted in `MarketplaceCredential`.
- Short-lived `access_token`s are cached in memory per worker invocation only and **never** persisted to DB, logs, or browser responses.
- Revoked/invalid `refresh_token` (`invalid_grant`) marks `MarketplaceAccount` connection error and halts automatic retries until seller re-authorizes.

---

## 7. Worker & Synchronization Architecture
- `MarketplaceSyncJob` enqueues `AMAZON_ORDERS_SYNC` per `(workspaceId, marketplaceAccountId)`.
- Initial sync uses `CreatedAfter` (bounded lookback window, e.g., 30 days); incremental sync uses `LastUpdatedAfter` with overlap buffer and `NextToken` pagination.
- Concurrency: one active sync job per `(workspaceId, marketplaceAccountId)` enforced by existing partial unique index.

---

## 8. API Endpoint & Adapter Design
- `apps/web/src/app/api/integrations/amazon/callback/route.ts` — OAuth callback (authenticated Business Owner session + state HMAC verification).
- `packages/database/src/integrations/amazon-sp-api.adapter.ts` — pure SP-API HTTP client + LWA token refresher + Orders v0 mapper.

---

## 9. Error Handling, Retries & Idempotency
- HTTP `429` (`QuotaExceeded`) and `5xx`: retry with exponential backoff + jitter respecting `x-amzn-RateLimit-Limit` / `Retry-After`.
- HTTP `400` / `401` / `403` (`invalid_grant`, `Unauthorized`): fail closed, record audit event, mark connection `REAUTH_REQUIRED`.
- Order upsert idempotency: keyed by `(workspaceId, marketplaceAccountId, externalOrderId)` (`AmazonOrderId`).

---

## 10. Tenant Isolation & Security Controls
- Server-derived `TenantContext` (`requireWorkspace()` / `authenticateSessionTenantContext`).
- Never expose `refresh_token`, `client_secret`, or `access_token` to browser, logs, or `AuditLog`.
- OAuth `state` parameter signed with HMAC-SHA256 bound to `(actorId, workspaceId)`.

---

## 11. UI Routes & User Workflows
- Reuse `/integrations/amazon` (`[channel]/ChannelDetailClient.tsx`) for Connect Amazon Seller, Connection Status, Trigger Sync, and Disconnect.
- Reuse `/integrations/sync-history` for job status, counts, and actionable errors.

---

## 12. Test & Verification Strategy
- Unit tests: LWA token refresh, SP-API `Orders v0` -> OMS `Order`/`OrderItem` mapping, `429` backoff, OAuth `state` HMAC verification, secret redaction.
- Integration tests: Credential Vault storage/rotation, idempotent order ingestion, cross-workspace isolation.

---

## 13. External Verification Gates (Mandatory Before Live Sync)
1. SP-API Developer App registered and LWA credentials configured.
2. Seller Central OAuth flow verified on development/sandbox.
3. `A21TJRUUN4KGV` (`sellingpartnerapi-eu.amazon.com`) `Orders v0` response verified.
4. Rate-limit (`429`) and `NextToken` pagination verified.

---

## 14. Batch Breakdown
- **Batch 1 — LWA OAuth, Credential Vault & Connection Verification:** OAuth connect/callback, `MarketplaceCredential` storage, connection health check.
- **Batch 2 — Orders v0 & OrderItems Sync Engine:** Incremental/initial sync worker, `Order`/`OrderItem` mapping, cancellation updates, rate-limit retries.
- **Batch 3 — Integrations UI & End-to-End Verification:** `/integrations/amazon` connect/sync UI, sync history diagnostics, full regression.

---

## 15. Acceptance Criteria
- Zero secret leakage in UI/logs/audits; 100% workspace isolation; idempotent order/item ingestion; all unit + live PostgreSQL suites passing.

---

## 16. Approved Product Owner Decisions
1. **D3.7-1 (APPROVED):** Use Amazon Orders API **`v2026-01-01`** (`searchOrders` and `getOrder` with `includedData` and consolidated order items). Do not build a `v0` integration.
2. **D3.7-2 (APPROVED):** Non-PII order synchronization is permitted without PII permissions; follow `v2026-01-01` role-based access (no `v0` RDT) and fail closed on denied access.
3. **D3.7-3 (APPROVED):** Initial synchronization defaults to the most recent **30 days** (explicit and auditable).
