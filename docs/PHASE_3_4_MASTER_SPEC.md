# OMS Phase 3.4 Master Specification — Flipkart Seller API v3 Adapter, Meesho CSV/XLSX Operations & Core OMS Workflows

> **Document Status:** Revised Specification (Post-PO Review) — Pending Product Owner Formal Approval  
> **Phase:** 3.4 (Flipkart Seller API v3 Adapter, Meesho CSV/XLSX Operations & Core OMS Workflows)  
> **Date:** 2026-12-04  
> **Authoritative Baseline:** `PROJECT_MASTER_CONTEXT.md` (`v2.19.0`), `docs/PHASE_3_1_OMS_RND_AND_DOMAIN_SPECIFICATION.md` (Phase 3.1J), `docs/PHASE_3_3_MASTER_SPEC.md` (Frozen)  
> **Implementation Status:** **NOT STARTED / NOT AUTHORIZED** (Readiness & Specification Only)

---

## 1. Purpose and Product Outcome

Phase 3.4 transitions the OMS from a verified backend domain & security foundation (Phases 3.1–3.3) into an operational multi-tenant OMS by:

1. **Core OMS UI & Read-Model Wiring:** Connecting existing Seller routes (`/`, `/products/*`, `/inventory/*`, `/orders/*`, `/fulfilment/*`, `/returns/rto`) and Platform Admin routes (`/admin/*`) to real Phase 3.2/3.3 services.
2. **Meesho CSV/XLSX Manual Import Operations:** Delivering a safe, workspace-scoped manual file-import foundation (re-upload digest verification at commit, configurable column-mapping profiles, per-order commit isolation, formula-safe error exports) without assuming unverified Meesho APIs.
3. **Flipkart Seller API v3 Adapter (Gated on External Partner Verification):** Implementing Third-Party Authorization Code OAuth, `TOKEN_REFRESH`, `ORDER_SYNC`, `INVENTORY_PUSH`, `LISTING_SYNC`, and `SHIPMENT_SYNC` — **kept disabled behind `D11` gates until external Partner Portal prerequisites (`P1–P3`) are verified** (with Flipkart webhooks separately gated behind `P4`).

---

## 2. Authoritative Source Hierarchy

1. **Verified Source Code & Prisma Schema** (`packages/database/prisma/schema.prisma`, `packages/database/src/services/*`, `apps/web/src/*`, `apps/worker/src/*`).
2. **`PROJECT_MASTER_CONTEXT.md` (`v2.19.0`)** — accepted/frozen baseline for Phases 3.1, 3.2, and 3.3.
3. **`docs/PHASE_3_1_OMS_RND_AND_DOMAIN_SPECIFICATION.md` (Phase 3.1J)** — frozen domain rules, 14 `ShipmentInternalStatus` values, `§7.0` global lock hierarchy, `§7.6` readiness fallback.
4. **`docs/PHASE_3_3_MASTER_SPEC.md`** — frozen credential vault (`D1–D3`), worker runtime (`D10`), `D11` 5-stage verification gating, dormant job protection (`D12`), and `/integrations/*` UI (`D6`).
5. **This document (`docs/PHASE_3_4_MASTER_SPEC.md`)** — once formally approved by the Product Owner.

---

## 3. Verified Current Repository Baseline

- **Monorepo Packages:** `@oms/config`, `@oms/shared`, `@oms/database`, `@oms/web` (`next@16.4.6`, `react@19.3.0`, `formik@2.4.6`, `yup@1.6.1`, `sonner@2.0.8`), `@oms/worker`.
- **Next.js Server Action Limit (`VERIFIED` in `apps/web/next.config.ts`):** `experimental.serverActions.bodySizeLimit` is **not** configured, so Next.js enforces its default **1 MB** Server Action body limit.
- **Database Schema (`VERIFIED` in `schema.prisma` & `migration.sql:753-754`):** `22` PostgreSQL tables across `4` applied migrations. `AuditLog.action` (`schema.prisma:89`) is `String` (not a Prisma enum). `Order` (`@@unique([marketplaceAccountId, externalOrderId])`), `OrderItem` (`@@unique([orderId, externalLineKey])`), `Shipment` (`externalShipmentId String?` with existing partial unique index `Shipment_orderId_externalShipmentId_key` on `(orderId, externalShipmentId)` where `externalShipmentId IS NOT NULL` from `20261201104215_phase3_2_oms_mvp_domain`; optional cross-order `(workspaceId, externalShipmentId)` uniqueness and `ShipmentItem.externalShipmentItemId` are not present and would require separate PO approval), and `MarketplaceAccount` (`status AccountStatus @default(CONNECTED)`, `metadataJson Json?`).
- **Order Ingestion Contracts (`VERIFIED` in `order.service.ts` & `validation/index.ts`):**
  - `ingestMarketplaceOrder` runs one `executeSingleNormalizedOrderIngest` transaction per order and verifies `MarketplaceAccount` `(id, workspaceId)` ownership (`order.service.ts:512-561`).
  - `ingestMarketplaceOrdersBatch` validates up to `200` orders (`ingestMarketplaceOrderBatchSchema`) upfront and **loops sequentially calling `executeSingleNormalizedOrderIngest`**, rethrowing on the first error (meaning earlier orders in the loop stay committed while later orders are not attempted — it is **not** an all-or-nothing single transaction, nor does it collect per-row partial results).
- **UI Wiring Status (`VERIFIED`):** Only `/integrations/*` and `/settings/{account,business}` import `@oms/database`. All Core OMS routes and `/admin/*` routes are static client shells.

---

## 4. Frozen Constraints and Exclusions

- Preserve `PLATFORM_ADMIN` and `BUSINESS_OWNER` roles only (1:1 `User` to `Workspace`).
- Derive `TenantContext` / `PlatformAdminContext` exclusively on the server (`requireWorkspace()` / `requirePlatformAdmin()` / `SYSTEM_VERIFIED_ACCOUNT`); never trust client-supplied `workspaceId` or `actorId`.
- Preserve composite FKs `(workspaceId, parentId)`, `§7.0` global lock ordering, strict transactional `AuditLog` (`audit-strict.ts`), and `withSerializableRetry`.
- Preserve Phase 3.3 `connectOrReconnectMarketplaceAccount(ctx, { channel: "MEESHO" })` returning `400 UNSUPPORTED_MARKETPLACE_CHANNEL` (never bypass `D11`).
- Never expose tokens, `encryptedPayload`, `tokenRefreshLockOwner`, `payloadJson`, or customer PII in browser props, logs, errors, or audit metadata.
- Never use `prisma db push`, invent unverified marketplace contracts, or fabricate connected/sync data.
- **Out of Phase 3.4 Scope:** Phase 3.5 (Customer Returns/QC/Refunds), Phase 3.6 (Settlements/Reconciliation), Phase 3.7 (Amazon SP-API, Reports, Redis/BullMQ), new `/admin/*` routes, or new user roles.

---

## 5. Flipkart Authentication and Onboarding Findings

| Aspect | Classification | Verified / Documented Contract |
|---|---|---|
| **Auth Model Distinction** | **VERIFIED (Official Docs)** | Flipkart distinguishes **Client Credentials** (Self-Access) from **Authorization Code** (Third-Party Application). As a multi-seller SaaS, **Third-Party Authorization Code flow is mandatory**; sellers never share self-access `app_secret`s. |
| **Authorization Redirect** | **DOCUMENTED BUT NOT TESTED** | Redirect seller to Flipkart OAuth authorize URL (`client_id=<app_id>&redirect_uri=<redirect_uri>&response_type=code&scope=Seller_Api&state=<csrf_state>`). Exact path (`oauth-service` vs `oauthservice`) must be confirmed in the Partner Portal. |
| **Token Exchange & Refresh** | **DOCUMENTED BUT NOT TESTED** | Exchange `code` at token endpoint using HTTP Basic (`app_id:app_secret`). Access tokens expire (~60 days documented); renewal uses `refresh_token`. Refresh-token rotation behavior is **UNVERIFIED**. |
| **CSRF / State Binding** | **DESIGN RECOMMENDATION** | Server-generated HMAC/random `state` bound to `(workspaceId, actorId, channel, expiresAt)` stored in an `HttpOnly`, `SameSite=Lax` cookie and verified via `safeSecretCompare` in callback. |
| **Partner App Approval** | **UNVERIFIED (External Prerequisite)** | Requires Third-Party Partner registration, callback URL allowlisting, and Flipkart approval. |
| **Vault & Worker Support** | **VERIFIED (Source Code)** | `MarketplaceAccount` + `MarketplaceCredential` (AES-256-GCM) + `acquireTokenRefreshLock` + `completeTokenRefreshJobAndCredentialInternal` support Flipkart OAuth with **zero schema changes**. |

---

## 6. Flipkart API Capability Matrix

| Domain | Endpoint / Capability | Classification | OMS Mapping & Gaps |
|---|---|---|---|
| **Base URL & Transport** | `https://api.flipkart.net` (HTTPS); Sandbox: `sandbox-api.flipkart.net` | **DOCUMENTED BUT NOT TESTED** | `Authorization: Bearer <access_token>`. |
| **Listings & Catalog** | `POST /listings/v3`, `POST /listings/v3/update` | **DOCUMENTED BUT NOT TESTED** | Maps to `MarketplaceListing` (`externalSku`, `externalListingId`, `externalUrl`). |
| **Inventory & Price Push** | `POST /listings/v3/update/inventory`, `POST /listings/v3/update/price` | **DOCUMENTED BUT NOT TESTED** | Pushes `computeMarketplaceAvailableQty`. Bulk SKU batch limits are **UNVERIFIED**. |
| **Shipments / Orders Search** | `POST /v3/shipments/filter/` | **DOCUMENTED BUT NOT TESTED** | Flipkart splits customer checkouts into **Shipments**. Pagination limits are **UNVERIFIED**. |
| **External Order vs Shipment Identity (`VERIFIED` in `schema.prisma`, `migration.sql:753-754` & `shipment.service.ts:653`)** | `Order.externalOrderId` (`@@unique([marketplaceAccountId, externalOrderId])`), `OrderItem.externalLineKey` (`@@unique([orderId, externalLineKey])`), `Shipment.externalShipmentId` (`String?`, with PostgreSQL partial unique index `Shipment_orderId_externalShipmentId_key` `ON "Shipment" ("orderId", "externalShipmentId") WHERE "externalShipmentId" IS NOT NULL`), `ShipmentItem` (no external shipment-item ID). | **VERIFIED (Source Code & Migration)** | **One Flipkart shipment ≠ one OMS order.** One Flipkart `orderId` maps to `Order.externalOrderId`; each Flipkart `orderItemId` maps to `OrderItem.externalLineKey`; multiple Flipkart `shipmentId`s under one `orderId` map 1-to-many to `Shipment.externalShipmentId`. `createShipment` (`shipment.service.ts:653`) already locks `Order FOR UPDATE` and handles `P2002` idempotent replay/conflict on `["orderId", "externalShipmentId"]`, and PostgreSQL enforces `(orderId, externalShipmentId)` uniqueness across all writers (`createShipment` and `updateShipmentMetadata`). **Remaining Gap:** Cross-order `externalShipmentId` uniqueness (`(workspaceId, externalShipmentId)`) is not DB-indexed and `ShipmentItem` has no `externalShipmentItemId`; if Flipkart requires global shipment-ID uniqueness across orders, an optional partial unique index `(workspaceId, externalShipmentId)` requires separate PO approval. Batch 5 must include a live PG concurrency test for duplicate `(orderId, externalShipmentId)` `createShipment` races. Buyer post-label cancellations invoke `cancelOrder` / `cancelOrderItems` (failing closed `409` per `F.6` if packed). |
| **Labels & Packing** | `POST /v3/shipments/labels` (`shipmentId`, `locationId`, `taxItems`, IMEI/serial) | **DOCUMENTED BUT NOT TESTED** | Maps to `packShipmentItems`, `updateShipmentMetadata` (`labelUrl`), `markShipmentReadyToDispatch`. |
| **Manifest & Dispatch** | Ready-to-Dispatch / Dispatch endpoints | **UNVERIFIED** | Exact v3 dispatch/manifest paths & payload schemas require Partner Portal verification before enabling `SHIPMENT_SYNC`. |

---

## 7. Flipkart Rate-Limit, Retry and Webhook Verification Matrix

| Area | Classification | Findings & Safe Design |
|---|---|---|
| **Rate Limits & Quotas** | **UNVERIFIED** | Public docs mention `429 Too Many Requests` and per-category caps, without published RPS/RPM numbers or bulk SKU limits. Do **not** invent a default RPS; honor `429` + `Retry-After` via `failSyncJob({ retryable: true })`. |
| **Retryable vs Permanent Errors** | **DOCUMENTED BUT NOT TESTED** | `429`, `5xx`, timeouts → `retryable: true`. Revoked refresh token / `401` → `retryable: false` + set `MarketplaceAccount.status = 'ERROR'` for seller reconnection. |
| **Sandbox Access** | **VERIFIED (Official FAQ)** | Sandbox is **not** automatic on seller registration; requires Developer Access / `API GA` support ticket and test seller tokens. |
| **Webhooks** | **UNVERIFIED** | Exact subscription onboarding, signature header, HMAC/RSA algorithm, and event-ID uniqueness are **UNVERIFIED**. **Flipkart webhooks MUST remain disabled** until independently verified. |

---

## 8. Meesho CSV/XLSX Import Specification

### 8.1 Meesho Manual-Import Account Lifecycle & Atomic Authorization (`VERIFIED` vs `DESIGN`)
- **Preserving `D11` Boundary (`VERIFIED`):** `connectOrReconnectMarketplaceAccount(ctx, { channel: "MEESHO" })` MUST continue throwing `400 DomainValidationError("UNSUPPORTED_MARKETPLACE_CHANNEL")`.
- **Recommended Zero-Schema-Change Representation (`DESIGN RECOMMENDATION`):**
  - Dedicated `ensureMeeshoManualImportProfile(ctx, input)` service creates/updates a `MarketplaceAccount` with `channel = "MEESHO"`, `status = "DISCONNECTED"`, `isActive = true`, `syncEnabled = false`, and `metadataJson = { importMode: "MANUAL_FILE", profileVersion: 1, mappingProfile: { ... } }` validated by a strict `.noUnknown(true)` Yup schema (max `16 KB`, `profileVersion` optimistic concurrency under `User FOR SHARE -> MarketplaceAccount FOR UPDATE`).
  - **Why `status = "DISCONNECTED"` + `syncEnabled = false` is safe (`VERIFIED` in `worker-sync.service.ts` & `sync-job.service.ts`):** Both `claimGlobalPendingSyncJobsForWorker` and `acquireTokenRefreshLock` reject `status === "DISCONNECTED"`, guaranteeing Meesho manual profiles can **never** run `TOKEN_REFRESH` or `MarketplaceSyncJob`s.
  - **Atomic Per-Order Authorization Boundary (`VERIFIED` Gap in `order.service.ts:545-561` vs `admin.service.ts:753-766`):** `ingestMarketplaceOrder` currently runs `tx.marketplaceAccount.findFirst` without locking `User FOR SHARE` or `MarketplaceAccount FOR UPDATE` and without checking `status`, `isActive`, or `metadataJson`, whereas `governMarketplaceAccountAdmin` locks `MarketplaceAccount FOR UPDATE` to suspend/deactivate accounts. Therefore, relying on an unlocked preflight check is unsafe. Batch 2 MUST add an import-specific transactional service `ingestMeeshoManualOrderInTx` / `commitMeeshoOrderImport` that locks **`User (FOR SHARE)` → `MarketplaceAccount (FOR UPDATE)`** inside each order's `$transaction` and atomically verifies: (1) owner `role === "BUSINESS_OWNER"` and `status === "ACTIVE"`, (2) `MarketplaceAccount.workspaceId === tenantCtx.workspaceId`, (3) `channel === "MEESHO"`, (4) `status === "DISCONNECTED"` and `isActive === true`, and (5) `metadataJson.importMode === "MANUAL_FILE"`. This serializes cleanly against concurrent `governMarketplaceAccountAdmin` and `ensureMeeshoManualImportProfile` updates.
  - **UI Truthfulness:** `/integrations` and `/integrations/meesho` inspect `channel === "MEESHO"` + `metadataJson.importMode === "MANUAL_FILE"` and display **"Manual File Import Ready (API Unavailable)"** — never `"Connected"` or `"API Sync Active"`. Archiving sets `isActive = false` without breaking `Order` FK references (`onDelete: Restrict`).
  - **Alternative (Requires PO Approval):** Adding `MANUAL_ONLY` to `AccountStatus` enum or a dedicated `ManualImportProfile` table if `status = "DISCONNECTED"` is considered semantically undesirable.

### 8.2 Preview & Commit Lifecycle (Re-Upload, Signed Token & Safe Replay, `5 MB` Upload)
- **Transport Boundary (`VERIFIED`):** Because Next.js Server Actions default to a **1 MB** limit (`apps/web/next.config.ts`), a **5 MB** upload MUST use dedicated authenticated multipart route handlers:
  - `POST /api/integrations/meesho/import/preview`
  - `POST /api/integrations/meesho/import/commit`
  - Both enforce `requireWorkspace()` **before** reading the body, enforce a `<= 5 MB` streaming byte cap (aborting if exceeded even when `Content-Length` is absent/understated), and release in-memory buffers immediately after response.
- **Exact Signed `previewToken` Contract (`DESIGN RECOMMENDATION`, zero token/batch tables):**
  - Format: `v1.<base64url(canonicalJsonPayload)>.<base64url(hmacSha256)>`.
  - Canonical payload (sorted keys): `{ actorId, expiresAt, fileSha256, importOptionsHash, issuedAt, marketplaceAccountId, profileVersion, v: 1, workspaceId }`.
  - Signed with HMAC-SHA256 using dedicated server-only `IMPORT_PREVIEW_SECRET` (minimum 32 bytes / 64 hex chars, never `SUPABASE_SERVICE_ROLE_KEY`), verified via `safeSecretCompare` (`crypto.timingSafeEqual`), 15-minute TTL (`expiresAt > now`).
- **Commit Verification & Safe Replay:**
  1. **Preview:** Parses & validates uploaded file in memory, computes `fileSha256 = sha256(fileBytes)`, binds `(workspaceId, actorId, marketplaceAccountId, fileSha256, profileVersion, importOptionsHash)` into `previewToken`. Client-submitted row counts or normalized orders are **never** accepted.
  2. **Commit:** Client **re-uploads the original file** + `previewToken` + `marketplaceAccountId` + `profileVersion` + `importOptions`. Server derives `workspaceId`/`actorId` from `requireWorkspace()`, recomputes `fileSha256` and `importOptionsHash`, loads current `MarketplaceAccount.metadataJson.profileVersion` from DB, verifies `previewToken` signature/TTL/bindings, rejects any mismatch (`409 IMPORT_PREVIEW_MISMATCH`), and **re-parses and re-validates the entire file from scratch**.
  3. **Safe Replay Within Validity Window:** Re-submitting the identical `(file, previewToken, profileVersion, importOptions)` within the 15-minute TTL is **safe and idempotent** without a single-use token table: per-order ingestion returns `IDEMPOTENT_REPLAY` for previously committed orders, and each commit request writes a distinct `AuditLog(MEESHO_IMPORT_COMMITTED)` entry carrying exact outcome flags: `hasNewOrders: createdCount > 0`, `allEligibleOrdersReplayed: processedOrderCount > 0 && createdCount === 0 && idempotentCount === processedOrderCount && conflictCount === 0 && errorCount === 0`, and `hasNonReplayOutcomes: conflictCount > 0 || errorCount > 0` (so mixed commits with conflicts or failures are never classified as a complete replay).

### 8.3 Multi-Item Order Grouping, Partial Import & Inventory Reservation (`VERIFIED` in `order.service.ts`)
- **Multi-Item Order Grouping (`VERIFIED` in `schema.prisma:621` & `order.service.ts:630-640`):**
  - Multiple CSV/XLSX rows sharing the same `externalOrderId` MUST aggregate into **one** OMS `Order` (`items: OrderItemInput[]`, `1..500` items per order, `OrderItem` unique on `(orderId, externalLineKey)`):
    - **Different valid `externalLineKey` values under one `externalOrderId`:** Aggregate into one `Order.items[]`.
    - **Identical repeated `(externalOrderId, externalLineKey)` with identical item & order fields:** Deterministic duplicate-row deduplication within the file.
    - **Same `(externalOrderId, externalLineKey)` with conflicting item fields:** Row-level conflict (`DUPLICATE_CONFLICTING_LINE_KEY`), rejecting that `externalOrderId` group without aborting other valid orders.
    - **Conflicting order-level fields across rows of the same `externalOrderId`** (e.g., mismatched `orderedAt`, `paymentMethod`, `shippingAmount`, `totalAmount`, `customerName`): Explicit validation error rejecting that `externalOrderId` group.
    - **Missing or ambiguous `externalLineKey`:** If an explicit line-item ID column is mapped, blank values reject that order group; if no distinct line-item ID column exists in the export, `externalLineKey` may only be derived deterministically (e.g. `externalSku` when unique within that `externalOrderId`) per explicit mapping-profile rule — otherwise reject as ambiguous rather than guessing row order.
- **`ingestMarketplaceOrdersBatch` Limitation (`VERIFIED`):** `ingestMarketplaceOrdersBatch` (`order.service.ts:730-785`) loops calling `executeSingleNormalizedOrderIngest` and rethrows on the first failure, aborting later orders while leaving earlier orders committed.
- **Per-Order Partial Commit Design (`DESIGN RECOMMENDATION`):**
  - `commitMeeshoOrderImport(ctx, input)` processes each validated `externalOrderId` group independently in its own `withSerializableRetry` + `$transaction` (under `User FOR SHARE -> MarketplaceAccount FOR UPDATE`), collecting per-order outcomes: `CREATED`, `IDEMPOTENT_REPLAY`, `CONFLICT` (`409 ORDER_REPLAY_CONFLICT`), `INVALID_VARIANT`, `VALIDATION_ERROR`, and `UNMAPPED_SKU_CREATED` (`productVariantId = null`, `F.4`). Valid sibling orders succeed when another order conflicts or fails; retrying the file replays committed orders cleanly (`IDEMPOTENT_REPLAY`).
- **Inventory Reservation Semantics (`VERIFIED` in `order.service.ts:543-650` & `inventory-reservation.service.ts:1487-1540`):**
  - **Phase 3.4 Rule:** Meesho manual import **creates `Order` and `OrderItem` rows only** (unmapped SKUs get `productVariantId = null` per `F.4`), leaving inventory reservation to the explicit seller workflow (`reserveInventoryForOrderItemsBatch` via `/orders` / `/orders/[orderId]`).
  - **Why auto-reservation is NOT performed inline:** `ingestMarketplaceOrder` does not reserve inventory, and `reserveInventoryForOrderItemsBatch` runs in a separate `$transaction` (`InventoryBalance (productVariantId ASC) -> OrderItem (id ASC)`). Combining them without a dedicated PO-approved transactional service would risk committed orders with failed reservations and would require an explicit PO decision on `shortageDelta > 0` during file import.

### 8.4 Audit & Mapping-Profile Persistence (`VERIFIED` in `schema.prisma:89`)
- **`AuditLog.action` Contract (`VERIFIED`):** `AuditLog.action` is `String` (`schema.prisma:89`), so adding `MEESHO_IMPORT_COMMITTED` and `MEESHO_MAPPING_PROFILE_UPDATED` to `packages/shared/src/constants.ts` requires **zero schema migrations**.
- Audit metadata records `{ marketplaceAccountId, fileSha256, profileVersion, totalRows, processedOrderCount, createdCount, idempotentCount, conflictCount, errorCount, hasNewOrders, allEligibleOrdersReplayed, hasNonReplayOutcomes }` via `appendTransactionalAuditEvent` / `recordServiceAuditEvent` — zero customer PII or raw file bytes.

### 8.5 XLSX & CSV Security (`DESIGN RECOMMENDATION`)
- **CSV:** UTF-8 / UTF-8 BOM validation, reject NUL bytes and control characters, RFC-4180 strict quoting, max `5 MB`, max `5,000` data rows, max `100` columns.
- **XLSX:** Magic-byte check (`PK\x03\x04`), reject `.xls`/`.xlsm`/macros/VBA, max **100 ZIP entries**, max **25 MB expanded XML size**, max **20:1 compression ratio** (decompression-bomb rejection), max **10 worksheets** (explicitly parse selected sheet only), max **250,000 cells**, reject external links (`externalLink`), reject formula cells without safe cached scalar or reject all formula cells (`=`) unless explicitly configured as literal text, and **require pinned/audited XLSX parser dependency approval** before implementation.
- **Formula-Safe Exports:** Prefix string cells starting with `=`, `+`, `-`, `@`, `\t`, or `\r` with `'` in CSV error reports/pick-sheets, and write explicit text cell types (`t: "s"`) in any XLSX export.

### 8.6 Canonical Field Mapping (`VERIFIED` vs `UNRESOLVED`)
- **Verified `ingestMarketplaceOrder` DTO (`validation/index.ts:617-676`):**
  - `currency` defaults to `"INR"` (only `"INR"` permitted).
  - `quantity`: positive safe integer `>= 1`; `unitPrice`, `lineTotal`, `subtotalAmount`, `discountAmount`, `taxAmount`, `shippingAmount`, `totalAmount`, `codCollectedAmount`: non-negative INR `Decimal(12, 2)` strings (no float math). If a source file provides only `lineTotal` (or only `unitPrice`), conversion uses exact `Decimal` division/multiplication (`lineTotal = unitPrice * quantity`, with remainder/rounding explicitly flagged if non-exact).
  - `orderedAt`: valid `Date`/ISO string (Indian `DD/MM/YYYY` & `DD-MM-YYYY` normalized in `Asia/Kolkata` `+05:30` before ISO conversion).
  - `paymentMethod`: `"PREPAID"` (`codCollectionStatus = "NOT_APPLICABLE"`, `codCollectedAmount = "0.00"`) or `"COD"` (`UNVERIFIED` / `PARTIALLY_COLLECTED` / `COLLECTED` per `F.1`).
  - `customerName` (nullable) & `shippingAddressJson` (optional plain record) are **optional** in `ingestMarketplaceOrderSchema`.
  - Unknown marketplace status values are **rejected at preview** unless mapped by the user's profile; actual Meesho headers and status strings remain **UNRESOLVED** pending PO sample files (`P5`).

---

## 9. Core OMS Workflow and Route-to-Service Matrix

| Domain / Route(s) | Existing Verified Service Methods (`packages/database/src/services/index.ts`) | Missing Work |
|---|---|---|
| **Dashboard (`/`)** | None | Add `getWorkspaceDashboardSummary(ctx)` + wire `/`. |
| **Catalog (`/products/*`)** | `catalog.service.ts`: `createProduct`, `updateProduct`, `getProductById`, `listProducts`, `createProductVariant`, `updateProductVariant`, `getProductVariantById`, `listProductVariants`, `updateVariantCost`, `getActiveVariantCost`, `listVariantCostHistory`, `upsertMarketplaceListing`, `mapMarketplaceListing`, `listMarketplaceListings` | Wire Server Actions + RSC loaders. |
| **Inventory (`/inventory/*`)** | `inventory-ledger.service.ts`: `importOpeningStock`, `recordStockReceipt`, `recordManualStockAdjustment`, `recordDamageCorrection`, `recordDamageWriteoff`, `adjustSafetyStock`, `getInventoryBalance`, `listInventoryMovements`; `inventory-reservation.service.ts`: `resolveShortagesFifo`, `listVariantShortages` | Add `listWorkspaceInventoryBalances(ctx)` + wire Server Actions & pages. |
| **Orders (`/orders/*`)** | `order.service.ts`: `ingestMarketplaceOrder`, `ingestMarketplaceOrdersBatch`, `getOrderById`, `listOrders`, `mapOrderItemSku`, `updateOrderCodStatus`, `cancelOrder`, `cancelOrderItems`; `inventory-reservation.service.ts`: `reserveInventoryForOrderItemsBatch` | Wire `/orders/*` + Meesho import UI. |
| **Shipments & Picklists (`/fulfilment/*`)** | `shipment.service.ts`: `createShipment`, `getShipmentById`, `listShipments`, `allocateShipmentItems`, `removeShipmentItem`, `packShipmentItems`, `updateShipmentMetadata`, `markShipmentReadyToDispatch`, `dispatchShipment`, `reverseShipmentDispatch` | Wire `/fulfilment/shipments/*`; map `/fulfilment/picklists` to grouped `Shipment` pick-batches (`PENDING`..`READY_TO_DISPATCH`) + formula-safe CSV export (no `Picklist` table). |
| **RTO Signals (`/returns/rto`, `/returns/*`)** | `delivery-event.service.ts`: `recordCarrierHandover`, `correctCarrierHandover`, `recordCarrierReturnToSeller`, `recordDeliveryConfirmed`, `recordDeliveryFailed`, `recordDeliveryRetryAttempted`, `initiateRto`, `recordRtoReceived`, `correctDeliveryConfirmed`, `getShipmentDeliveryCustodySummary`, `listDeliveryEventsForShipment` | Wire `/returns/rto` to `listShipments` + `delivery-event.service.ts` RTO actions. Keep `/returns` & `/returns/[returnId]` customer Return/QC/Refund workflows **Deferred to Phase 3.5**. |
| **Admin (`/admin/*`)** | `admin.service.ts`: `listBusinessesAdmin`, `getBusinessDetailAdmin`, `setBusinessOwnerStatusAdmin`, `listMarketplaceAccountsAdmin`, `governMarketplaceAccountAdmin`, `listSyncJobsAdmin`, `cancelSyncJobAdmin`, `requeueSyncJobAdmin`, `listWebhookEventsAdmin`, `listAuditLogsAdmin` | Wire all 8 existing `/admin/*` pages (`requirePlatformAdmin()`). |

---

## 10. Domain and State-Transition Compatibility

Preserves frozen `F.1–F.10`, `OrderStatus` (`PENDING` / `CANCELLED` only), all 14 `ShipmentInternalStatus` values, `F.8` 3-field readiness, and `DeliveryEventService` handover/RTO custody rules.

---

## 11. Tenant Isolation, Security and Audit Requirements

- Seller paths enforce `requireWorkspace()` + `session.tenantContext`; Admin paths enforce `requirePlatformAdmin()` + `session.adminContext`.
- Flipkart OAuth callback validates signed `state` cookie (`(workspaceId, actorId)`), runs token exchange outside `$transaction`, and persists via `CredentialVault` under `User FOR SHARE -> MarketplaceAccount FOR UPDATE`.
- Meesho upload routes enforce `requireWorkspace()` prior to body read, `<= 5 MB` streaming cap, `previewToken` digest verification, and PII-free `AuditLog` entries.

---

## 12. Schema, Index and Storage Gap Assessment

| Item | Existing Support | Gap / Approval Required |
|---|---|---|
| **Meesho CSV/XLSX `5 MB` Upload** | Server Actions limited to `1 MB` (`next.config.ts`) | **App-only:** Use authenticated multipart route handlers (`/api/integrations/meesho/import/{preview,commit}`) — `0` schema changes. |
| **Meesho Mapping Profile & Audit** | `MarketplaceAccount.metadataJson` + `AuditLog.action` (`String`) | **App-only:** Strict schema-validated `metadataJson` + `MEESHO_IMPORT_COMMITTED` constant — `0` schema changes. |
| **XLSX Parser Package** | None installed (`apps/web/package.json`) | **Dependency Approval Required (`P6`):** Approve pinned XLSX library (e.g. `exceljs` or `xlsx`) for `.xlsx`; `.csv` requires `0` new dependencies. |
| **Flipkart Split-Shipment Identity** | `Shipment_orderId_externalShipmentId_key` already exists in PostgreSQL (`migration.sql:753-754`) + `createShipment` locks `Order FOR UPDATE` (`shipment.service.ts:653`). | **App-only for per-order shipments.** Cross-order `externalShipmentId` uniqueness (`(workspaceId, externalShipmentId)`) or `ShipmentItem.externalShipmentItemId` would require separate PO migration approval if needed. |
| **Read Models (`Dashboard`, `Inventory`)** | Indexes exist on `Order`, `Shipment`, `InventoryBalance` | **App-only:** New read-only query helpers in `@oms/database` — `0` schema changes. |

---

## 13. Worker and `MarketplaceSyncJob` Integration Design

- **Generic `TOKEN_REFRESH` (Already Implemented):** `claimGlobalPendingSyncJobsForWorker` (`SKIP LOCKED`), `acquireTokenRefreshLock`, `heartbeatTokenRefreshJobAndLockInternal` (`AbortController` on lease/OAuth loss), `completeTokenRefreshJobAndCredentialInternal` (AES-256-GCM rotation, `lastSyncedAt` untouched, `ERROR -> CONNECTED`).
- **Flipkart-Specific Adapters (Gated until `P1–P3` verified):**
  - Token refresh HTTP adapter (`grant_type=refresh_token`, Basic `app_id:app_secret` outside `$transaction`).
  - `ORDER_SYNC` (`POST /v3/shipments/filter/` → `Order` + split-`Shipment` reconciliation), `INVENTORY_PUSH` (`POST /listings/v3/update/inventory`), `LISTING_SYNC` (`POST /listings/v3` / `update`), `SHIPMENT_SYNC` (labels/dispatch once `P3` verified).
- **Dormant Job & Channel Gating (`D11`/`D12`):** `FLIPKART` stays excluded from `supportedChannels` until `P1–P3` pass; `MEESHO` is never claimed or executed by `@oms/worker`.

---

## 14. UI and Server Action Design

- Seller Server Actions (`products.ts`, `inventory.ts`, `orders.ts`, `shipments.ts`, `meesho-import.ts`) + Multipart Upload Routes (`/api/integrations/meesho/import/{preview,commit}`) + Admin Server Actions (`admin.ts`).
- `/integrations/meesho` displays **"API Unavailable"** alongside **"Manual Order Import (CSV/XLSX)"** once Batch 2 is implemented; `/fulfilment/picklists` displays grouped `Shipment` pick-batches.

---

## 15. Testing and E2E Strategy

- **Unit Tests:** Read-model & Server Action handlers, Meesho CSV/XLSX parser (ZIP bomb/ratio/cell-count/formula-cell/encoding/digest-mismatch/formula-safe export), Flipkart mocked HTTP/OAuth state tests.
- **Live PostgreSQL Tests (`packages/shared/scripts/run-integration-tests.mjs`, `packages/shared/tests/integration/safety-guard.mjs`, and manifest registration in `packages/shared/tests/unit/safety-guard.test.mjs`, `0` residual rows):** Cross-tenant read isolation, Meesho per-order partial commit + idempotent replay + `CONFLICT` isolation, Admin governance actions, and (only after `P1–P3` pass and Batch 5 is authorized) Flipkart sandbox tests (with webhook-specific tests separately gated on `P4`).
- **Browser E2E:** Authenticated Business Owner walkthrough across Batches 1–3 routes (plus `/integrations/meesho`); Admin walkthrough uses **only** an already authorized Admin session if provided (never provisions a Platform Admin account — marks Admin browser E2E as blocked if unavailable).

---

## 16. External Prerequisites and Unresolved Questions

- **P1 (`UNVERIFIED`):** Flipkart Third-Party Partner App approval, `app_id`/`app_secret`, `redirect_uri` *(required with `P2–P3` to activate Batch 5 Flipkart adapter)*.
- **P2 (`UNVERIFIED`):** Flipkart sandbox portal access & test seller tokens *(required with `P1, P3` for Batch 5 Flipkart sandbox tests)*.
- **P3 (`UNVERIFIED`):** Exact Flipkart OAuth URL path (`oauth-service` vs `oauthservice`), refresh-token rotation, per-endpoint rate limits, bulk SKU limits, and v3 dispatch/manifest paths *(required with `P1–P2` to activate Batch 5 Flipkart adapter)*.
- **P4 (`UNVERIFIED`):** Flipkart webhook subscription, signature algorithm/header, and event-ID uniqueness *(gates Flipkart webhooks only; does not block Batch 5 polling/adapter workflows once `P1–P3` pass)*.
- **P5 (`UNVERIFIED`):** Redacted Meesho Seller Panel sample CSV/XLSX exports (headers & status values) *(optional for preset templates; does **not** block Batch 2 configurable CSV import)*.
- **P6 (`PENDING APPROVAL`):** Product Owner approval of pinned XLSX parser dependency *(gates `.xlsx` parsing in Batch 2; `.csv` requires zero new dependencies)*.

---

## 17. Dependency-Aware Implementation Batches

1. **Batch 1 — Core Read Models, Dashboard, Catalog & Inventory Wiring** *(No external prerequisites; `0` DB migrations)*: `getWorkspaceDashboardSummary`, `listWorkspaceInventoryBalances`, `/`, `/products/*`, `/inventory/*`.
2. **Batch 2 — Meesho Manual-Import Foundation (CSV + Gated XLSX)** *(Independent of Batch 5 Flipkart; `.xlsx` requires **P6**)*: `ensureMeeshoManualImportProfile`, `commitMeeshoOrderImport`, `/api/integrations/meesho/import/{preview,commit}`, mapping UI, formula-safe error export.
3. **Batch 3 — Orders, Shipments, Picklists & RTO Wiring** *(Depends on Batch 1; independent of Batch 5 Flipkart)*: `/orders/*`, `/fulfilment/shipments/*`, `/fulfilment/picklists`, `/returns/rto`.
4. **Batch 4 — Existing Platform Admin UI Wiring** *(Independent of Batches 1–3 & 5)*: `/admin/*` → `admin.service.ts` (never provisions admin accounts).
5. **Batch 5 — Gated Flipkart Seller API v3 OAuth & Worker Adapter** *(Strictly blocked until **P1, P2, P3** verified; webhooks blocked until **P4**)*: Third-Party OAuth + `TOKEN_REFRESH` + `ORDER_SYNC` / `INVENTORY_PUSH` / `LISTING_SYNC` / `SHIPMENT_SYNC` + real sandbox tests.
6. **Batch 6 — Final Consolidated Closure** *(Depends on Batches 1–4; includes Batch 5 only if `P1–P3` are verified and Batch 5 has been separately authorized and implemented)*: Consolidated unit tests, sequential live PostgreSQL integration suites (`0` residual rows), security & tenant-isolation checks, `typecheck`, `lint`, `build`, and Seller E2E (+ Admin E2E using an already authorized session if available; never provisions an Admin account). When `P1–P3` remain unverified, Batch 6 closes completed Batches 1–4 and explicitly records Batch 5 as externally blocked/deferred without falsely claiming Flipkart adapter completion or live sandbox acceptance.

---

## 18. Acceptance Criteria and Definition of Done

- **Independent Batches 1–4 Closure:** Batches 1–4 deliver real PostgreSQL-backed Seller & Admin workflows with zero fake data, zero schema drift, and full tenant isolation, and may complete Batch 6 verification and acceptance independently of Flipkart Partner approval.
- **Meesho Manual Import (Batch 2):** Enforces re-upload SHA-256 digest binding, ZIP/cell/formula security, per-order partial commit isolation, `MEESHO_IMPORT_COMMITTED` outcome flags, and zero automated Meesho API/worker execution.
- **Gated Flipkart Adapter (Batch 5):** Remains disabled until `P1–P3` pass and Batch 5 is separately authorized and verified with real sandbox integration tests (with webhooks separately gated on `P4`). If blocked, Batch 6 records Batch 5 as externally blocked/deferred.
- **Verification Gates:** Consolidated unit tests, sequential live PostgreSQL integration suites (`0` residual rows), `typecheck`, `lint`, `db:validate`, `db:migrate:status`, `build`, and authorized E2E smoke checks pass for all implemented batches.

---

## 19. Risks and Rollback Strategy

- **Unverified Flipkart Contracts:** Isolated behind `D11` (`connectionEnabled: false`) in Batch 5 so Batches 1–4 proceed unblocked.
- **Rollback:** All Batches 1–4 require `0` schema migrations and can be reverted cleanly at the application layer.

---

## 20. Official References (Accessed `2026-12-04`)

1. `https://seller.flipkart.com/api-docs/FMSAPI.html` — *DOCUMENTED BUT NOT TESTED*
2. `https://seller.flipkart.com/api-docs/index.html` — *DOCUMENTED BUT NOT TESTED*
3. `https://seller.flipkart.com/api-docs/FAQ.html` — *VERIFIED / DOCUMENTED* (sandbox non-automatic; exact quotas & webhook signatures *UNVERIFIED*)
4. Meesho Supplier API & Webhooks — *UNVERIFIED / UNAVAILABLE* (`2026-12-04`)

---

## 21. Decision & Gap Register

| Category | Item | Reference / Impact |
|---|---|---|
| **Confirmed Existing Capability** | `AuditLog.action` is `String`; `Order` (`marketplaceAccountId, externalOrderId`), `OrderItem` (`orderId, externalLineKey`), and `Shipment` (`Shipment_orderId_externalShipmentId_key` + `Order FOR UPDATE` in `createShipment`) enforce uniqueness; `ingestMarketplaceOrder` creates `Order`/`OrderItem` only (no auto-reservation); `MarketplaceCredential` + `TOKEN_REFRESH` worker support OAuth; `delivery-event.service.ts` supports RTO; `admin.service.ts` covers all 8 `/admin/*` routes. | `schema.prisma`, `migration.sql:753-754`, `order.service.ts`, `shipment.service.ts`, `worker-sync.service.ts`, `delivery-event.service.ts`, `admin.service.ts` |
| **Proposed App-Only Change** | Add `getWorkspaceDashboardSummary` & `listWorkspaceInventoryBalances`; add `ensureMeeshoManualImportProfile` (`DISCONNECTED` + `metadataJson.importMode = "MANUAL_FILE"`) & `commitMeeshoOrderImport` (locking `User FOR SHARE -> MarketplaceAccount FOR UPDATE` per order, multi-item grouping, order-only creation); add `/api/integrations/meesho/import/{preview,commit}` (`<= 5 MB`, `IMPORT_PREVIEW_SECRET` HMAC token); map `/fulfilment/picklists` to grouped `Shipment` batches. | `0` schema migrations; requires PO spec approval |
| **Proposed Schema / Dependency Change Requiring Approval** | (1) Pin/approve XLSX parser dependency (`exceljs` or `xlsx`) for `.xlsx` imports (**P6**); (2) Optional cross-order partial unique index `(workspaceId, externalShipmentId)` on `Shipment`, `MANUAL_ONLY` `AccountStatus` enum value, or combined ingest+reserve service if PO wants auto-reservation during import. | **Requires explicit PO approval before implementation** |
| **External Prerequisite** | **P1–P3:** Flipkart Third-Party Partner App approval/credentials, sandbox access, and exact OAuth/rate-limit/dispatch contracts (gates Batch 5 Flipkart adapter activation and sandbox testing). **P4:** Flipkart webhook subscription/signature/event-ID contract (gates Flipkart webhook activation/testing only). **P5:** Optional redacted Meesho Seller Panel sample CSV/XLSX exports for preset templates (not required for Batch 2 configurable CSV import). **P6:** Separate Product Owner approval of pinned XLSX parser dependency (gates `.xlsx` parsing in Batch 2). | Gates Batch 5 (Flipkart) / webhooks (`P4`) / `.xlsx` (`P6`) / optional presets (`P5`) |
| **Deferred Item** | Customer Return/QC/Refund domain (`/returns`, `/returns/[returnId]`, Phase 3.5); Settlement ledger & bank reconciliation (`/finance/*`, Phase 3.6); Amazon SP-API & Reports (`/reports/*`, Phase 3.7); dedicated `Picklist` / `MarketplaceImportBatch` tables. | Explicitly excluded from Phase 3.4 |
