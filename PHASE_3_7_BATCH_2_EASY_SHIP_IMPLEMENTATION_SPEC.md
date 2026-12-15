# SelloOMS — Phase 3.7 Batch 2: Amazon Easy Ship Implementation Specification (Final Design Closure)

**Status:** `NOT READY — SPECIFICATION GAPS` (External Amazon confirmations + proposed additive schema/migration required before implementation)  
**Mode:** Read-Only Specification Freeze (Zero source, test, schema, migration, DB, env, or external changes made)  
**Verified Date:** `2026-12-15`  
**Baseline:** Phase 3.7 Batch 1 (Worker `ORDER_SYNC`, `SHIPMENT_SYNC`, `TOKEN_REFRESH`, LWA `invalid_grant` vs `invalid_client` classification) accepted and frozen.

---

## 1. Eligibility Source of Truth, Consistency & Backfill (`Orders v2026-01-01`)

- **Source of Truth:** Order-level `programs[]` array from `Orders v2026-01-01` (`"AMAZON_EASY_SHIP"`). Never infer from `FULFILLMENT`, `fulfillmentStatus`, `fulfilledBy`, or `order.channel`.
- **Atomic Persistence:** Derive `amazonPrograms` and `isEasyShipEligible = programs.includes("AMAZON_EASY_SHIP")` from the same response and update both atomically in one transaction:
  - `programs: []` (present and empty) -> sets `amazonPrograms = []`, `isEasyShipEligible = false`.
  - `programs` absent/undefined (partial response) -> preserve existing `amazonPrograms` and `isEasyShipEligible` (do not overwrite with `false`).
  - Stale-response guard -> only update eligibility when incoming `lastUpdatedTime >= existingOrder.externalUpdatedAt` (or `externalUpdatedAt` is null).
- **Bounded Backfill:** Refresh legacy Amazon orders (`isEasyShipEligible = false`) via a bounded, idempotent `ORDER_SYNC` window re-sync (`upsert` on `(workspaceId, channel, externalOrderId)` — zero duplicate orders).
- **Server-Side Enforcement:** Every Easy Ship API route (`slots`, `schedule`, `reschedule`, `documents`, `documents/status`, `download`) must independently verify `order.channel === "AMAZON" && order.isEasyShipEligible === true`.

---

## 2. Corrected Role, Feed/Report Type & RDT Matrix

| Operation / Type | API Family / Version | Required Roles | Restricted? | RDT Required? | Status / Open Question |
| --- | --- | --- | --- | --- | --- |
| `listHandoverSlots` | Easy Ship `2022-03-23` | `Direct-to-Consumer Shipping (Restricted)` | **Yes** | No | Implemented; India `A21TJRUUN4KGV` |
| `createScheduledPackage` | Easy Ship `2022-03-23` | `Direct-to-Consumer Shipping (Restricted)` | **Yes** | No | Implemented; 504 reconcile via `getScheduledPackage` |
| `getScheduledPackage` | Easy Ship `2022-03-23` | `Direct-to-Consumer Shipping (Restricted)` | **Yes** | No | Implemented & Sandbox 200 |
| `updateScheduledPackages` | Easy Ship `2022-03-23` | `Direct-to-Consumer Shipping (Restricted)` | **Yes** | No | Implemented; UI/API unwired |
| `POST_EASYSHIP_DOCUMENTS` (Feed) | Feeds `2021-06-30` | `Direct-to-Consumer Shipping (Restricted)`, `Inventory and Order Tracking`, `Tax Invoicing (Restricted)` | **Yes** | No | Confirm with Amazon if `ShippingLabel`-only avoids `Tax Invoicing (Restricted)` |
| `GET_EASYSHIP_DOCUMENTS` (Report) | Reports `2021-06-30` | `Direct-to-Consumer Shipping (Restricted)`, `Tax Invoicing (Restricted)` | **Yes** | **Yes** | Confirm if label-only still requires `Tax Invoicing (Restricted)` |
| `getReport` | Reports `2021-06-30` | At least one role from Reports API set (includes `Direct-to-Consumer Shipping (Restricted)`, `Tax Invoicing (Restricted)`) | **Yes** | No | Not yet implemented |
| `getReportDocument` | Reports `2021-06-30` | At least one role from Reports API set (includes `Direct-to-Consumer Shipping (Restricted)`, `Tax Invoicing (Restricted)`) | **Yes** | **Yes** (`POST /tokens/2021-03-01/restrictedDataToken` on `/reports/2021-06-30/documents/{reportDocumentId}`) | Not yet implemented |

---

## 3. Exact Identifier, Download & Compression Specification

- **Identifier Mapping:** `amazonFeedDocumentId` -> `amazonFeedId` (`createFeed`) -> `resultFeedDocumentId` (`getFeed`) -> XML `<DocumentReportReferenceID>` (`getFeedDocument`) **=== `reportId`** passed to `getReport` -> `reportDocumentId` passed to `createRestrictedDataToken` and `getReportDocument`.
- **Download URL Security & Compression (`getReportDocument` -> `{ url, compressionAlgorithm? }`):**
  1. **Strict URL Validation:** Enforce `https:` protocol only; reject unexpected ports, embedded URL credentials (`username`/`password`), and untrusted hosts. Use an explicit allowlist of exact Amazon report-document hostnames verified against live/sandbox `getReportDocument` responses (no invented wildcard hosts; exact host list confirmed at implementation time).
  2. **Safe Raw-Byte Fetch & Redirect Blocking:** Fetch server-side with `redirect: "error"`, `headers: { "Accept-Encoding": "identity" }` (disabling automatic HTTP client decompression so raw bytes are measured directly), `AbortController` timeout <= 15s, and streaming byte-count enforcement **before** buffering; abort and discard on timeout, cancellation, or stream error.
  3. **Independent 10 MB Limits & Single-Pass Conditional GZIP:** Enforce a hard **10 MB** (`10 * 1024 * 1024` bytes) cap on the raw downloaded stream. Decompress via `gunzipSync(rawBuf, { maxOutputLength: 10 * 1024 * 1024 })` **only** when `compressionAlgorithm === "GZIP"` and `Content-Encoding` is not already `gzip` (preventing double decompression); otherwise treat bytes as uncompressed.
  4. **PDF & Access Controls:** Verify `%PDF-` magic bytes before serving; enforce workspace ownership and active-attempt checks; return `Cache-Control: no-store` and `Content-Disposition: attachment`. Never log or expose presigned URLs, RDTs, LWA tokens, or document bytes in logs or JSON responses.

---

## 4. Mandatory Active Document Attempt Invariant & Re-Request Lifecycle

- **Mandatory Database Invariant (Exactly One Active Attempt):**
  - The migration **must** drop `@@unique([workspaceId, scheduleId, documentType])`, add `@@unique([workspaceId, scheduleId, documentType, attemptNumber])` for immutable history, and create a mandatory PostgreSQL partial unique index:
    `CREATE UNIQUE INDEX "AmazonEasyShipDocument_active_attempt_key" ON "AmazonEasyShipDocument" ("workspaceId", "scheduleId", "documentType") WHERE "isActive" = true;`
  - Service-only checks are **not** an acceptable substitute.
- **Transaction & Concurrency Rules:**
  1. Lock parent `AmazonEasyShipSchedule` (`SELECT ... FOR UPDATE`) to serialize new attempts.
  2. **Same `idempotencyKey`:** Resumes/returns the existing attempt.
  3. **New `idempotencyKey`:** Permitted **only** when the current active attempt is in `EXPIRED_DELETED` or `FAILED_PERMANENT`. Inside the same transaction, set prior `isActive = false` and insert `attemptNumber + 1` with `isActive = true` — without duplicating `AmazonEasyShipSchedule`. Failed transactions roll back atomically.
  4. **Immutable History:** Historical `idempotencyKey`, `requestFingerprint`, `documentType`, `attemptNumber`, `amazonFeedId`, `documentReportReferenceId`, `reportDocumentId`, `expiresAt`, `deletedAt`, and `AuditLog` remain immutable once set.
  5. **Stale Poller Fencing:** Pollers update only via conditional `updateMany` matching `(id, attemptVersion, isActive: true, leaseOwner)` and increment `attemptVersion`.
  6. **Active Download:** `streamEasyShipDocumentForSeller` serves only `isActive: true, state: "DOCUMENT_AVAILABLE", expiresAt > now`.

---

## 5. Package Dimension, Weight Limits & Unit Conversion

- **Database Storage Units (`Shipment`):** `weightKg Decimal? @db.Decimal(10, 3)` (kg), `lengthCm Decimal? @db.Decimal(10, 2)` (cm), `widthCm Decimal? @db.Decimal(10, 2)` (cm), `heightCm Decimal? @db.Decimal(10, 2)` (cm).
- **Easy Ship API `v2022-03-23` Units:** `PackageWeight` (`unit: "g"`, integer grams) and `PackageDimensions` (`unit: "cm"`).
- **Seller Central India Pickup-Scheduling Limits (Verified `2026-12-15`):**
  - **Weight:** Minimum `11 g`, maximum `22 kg` (`22,000 g`), including product and packaging material. *(Note: separate Seller Central packaging guidance mentions `22.5 kg`; do not merge into pickup-scheduling limits.)*
  - **Dimensions:** `> 0` and strictly `< 70 x 70 x 45 cm`, sorted descending (`length >= width >= height`).
  - **Authoritative API:** Live Amazon API validation remains authoritative if it differs from documented pre-validation.
- **Exact Conversion & Validation:** Convert `Shipment.weightKg` via exact decimal-string scaling (`* 1000` -> `Number.isSafeInteger(grams)`) with **zero** floating-point rounding; reject fractional grams, non-finite values, `<= 0`, missing measurements, `< 11 g`, `> 22,000 g`, or sorted dimensions `>= 70 x 70 x 45 cm`.

---

## 6. Final Proposed Schema Mapping (Not Applied)

1. `Order`: `amazonPrograms String[] @default([])`, `isEasyShipEligible Boolean @default(false)`, `externalUpdatedAt DateTime?`.
2. `AmazonEasyShipDocument` (verified existing poller fields: `attemptVersion Int @default(1)`, `leaseOwner String?`, `leaseExpiresAt DateTime?`):
   - Add `documentReportReferenceId String?`, `reportDocumentId String?`, `attemptNumber Int @default(1)`, `isActive Boolean @default(true)`.
   - Composite FK `(workspaceId, scheduleId)` -> `AmazonEasyShipSchedule(workspaceId, id)`.
   - `@@unique([workspaceId, scheduleId, documentType, attemptNumber])` + partial unique index `WHERE "isActive" = true`.

---

## 7. Remaining External Blockers (Unchanged)

1. Amazon confirmation that `ShippingLabel`-only retrieval cannot expose bundled invoice/warranty content (no PDF splitting workaround).
2. Required Amazon role & RDT confirmation (`Direct-to-Consumer Shipping (Restricted)` vs `Tax Invoicing (Restricted)`).
3. Public Developer Profile approval (Case `24329919721`) and Production SP-API App Client registration.
4. `Direct-to-Consumer Shipping (Restricted)` approval.
5. Product Owner approval of label retention policy (24h `expiresAt` is not an Amazon-mandated deadline).

---

## 8. Implementation Sequence, Tests & Official Sources

1. **Sub-batch 2A (Schema + Migration — Separate Approval):** `Order` eligibility fields + `AmazonEasyShipDocument` report/attempt/mandatory partial-unique-index/composite-FK fields.
2. **Sub-batch 2B (Backend):** `programs[]` eligibility + backfill, exact `11 g`–`22 kg` & `< 70 x 70 x 45 cm` validation, `DocumentReportReferenceID` -> `getReport` -> RDT -> `getReportDocument` (conditional GZIP, 10 MB compressed/decompressed cap, exact allowlisted HTTPS host/no-redirect, `%PDF-` check), single-active-attempt concurrency & stale-poller fencing, `"ShippingLabel"`-only enforcement.
3. **Sub-batch 2C (Seller UI):** Mount `AmazonEasyShipPanel` on `/fulfilment/shipments/[shipmentId]` strictly when `order.channel === "AMAZON" && order.isEasyShipEligible`.
4. **Acceptance Tests:** Partial unique index concurrency, stale-poller rejection, `programs: []` vs absent `programs`, boundary tests below/at/above `11 g`, `22 kg` (`22000 g`), and `70 x 70 x 45 cm`, fractional-gram rejection, URL/SSRF/redirect rejection, compressed/uncompressed 10 MB cap, `"Invoice"` rejection, cross-workspace 404/403, and `Cache-Control: no-store`.

**Official Sources (Verified `2026-12-15`):**
- Seller Central India Easy Ship Pickup Scheduling Limits: `https://sellercentral.amazon.in/help/hub/reference/external/G201972300?locale=en-IN`
- Easy Ship API `v2022-03-23`: `https://developer-docs.amazon.com/sp-api/docs/easyship-api-v2022-03-23-reference`
- Orders API `v2026-01-01`: `https://developer-docs.amazon.com/sp-api/docs/orders-api-v2026-01-01-reference`
- Feeds API `v2021-06-30`: `https://developer-docs.amazon.com/sp-api/docs/feeds-api-v2021-06-30-reference`
- Reports API `v2021-06-30`: `https://developer-docs.amazon.com/sp-api/docs/reports-api-v2021-06-30-reference`
- Tokens API `v2021-03-01`: `https://developer-docs.amazon.com/sp-api/docs/tokens-api-v2021-03-01-reference`

---

**`NOT READY — SPECIFICATION GAPS`**  
*Read-Only Confirmation: Zero source code, tests, Prisma schema, migrations, database records, environment files, credentials, or external provider settings were changed.*
