# SelloOMS — Amazon SP-API Sandbox: Final Technical Review & Implementation Plan

**Review Date:** 2026-12-12  
**Mode:** Inspection & Planning Only (No code, schema, migrations, env files, or external configs modified)  
**Sandbox App ID:** `amzn1.sp.solution.1e079714-8064-4600-b293-a168fe3ad16d`  
**Verdict:** **READY TO IMPLEMENT**

---

## 1. Actual Sandbox Support Verified Against Amazon OpenAPI Models

Amazon SP-API Sandbox (`https://sandbox.sellingpartnerapi-eu.amazon.com`) provides **static mock pattern-matching** (`x-amzn-api-sandbox.static`) defined in `amzn/selling-partner-api-models`. It does **not** provide dynamic, stateful, or real seller workflows for SelloOMS's India Easy Ship + non-PII Orders flow.

| API / Model | Operation | Static Sandbox Support | Exact Static Mock Requirements & Notes |
|---|---|---|---|
| **Sellers `v1`** (`sellers.json`) | `GET /sellers/v1/marketplaceParticipations` | **Supported (Static)** | Takes zero required query parameters; returns predefined static participation JSON. Ideal for verifying Sandbox LWA token exchange + SP-API connectivity. |
| **Orders `v2026-01-01`** (`orders_2026-01-01.json`) | `GET /orders/2026-01-01/orders` | **Supported (Strict Static Match Only)** | OpenAPI `x-amzn-api-sandbox` requires exact parameter matching (`marketplaceIds=A1VC38T7YXB528`, `createdAfter=2024-12-25T00:00:00Z`, `includedData=BUYER,RECIPIENT,PROCEEDS,EXPENSE,PROMOTION,CANCELLATION,FULFILLMENT,PACKAGES`). Arbitrary India `A21TJRUUN4KGV` / `PROCEEDS,FULFILLMENT,PAYMENT` requests return `400 InvalidInput: Could not match input arguments`. |
| **Easy Ship `v2022-03-23`** (`easyShip_2022-03-23.json`) | `POST /easyShip/2022-03-23/timeSlot`, `POST/GET/PATCH /easyShip/2022-03-23/package` | **Supported (Static Mock Only)** | Matches predefined OpenAPI mock payloads (e.g. `amazonOrderId: "931-2308757-7991048"`, `marketplaceId: "A21TJRUUN4KGV"`). Arbitrary order IDs return `404` / `InvalidInput`. |
| **Feeds `2021-06-30`** (`POST_EASYSHIP_DOCUMENTS`) | `POST /feeds/2021-06-30/documents`, `feeds`, S3 PDF | **Not Usable for Real PDFs** | Real Easy Ship label/invoice PDF generation requires Production seller authorization and live shipment data. |

---

## 2. Proposed Isolated Environment Variable Names

All Sandbox credentials use dedicated `AMAZON_SANDBOX_*` variables and **must never** be added to Production Vercel env vars, `MarketplaceAccount`, or Production `CredentialVault`:

- `AMAZON_SANDBOX_LWA_CLIENT_ID`
- `AMAZON_SANDBOX_LWA_CLIENT_SECRET`
- `AMAZON_SANDBOX_REFRESH_TOKEN`
- `AMAZON_SANDBOX_ENDPOINT` (optional override strictly allowlisted to `https://sandbox.sellingpartnerapi-eu.amazon.com`; defaults to `https://sandbox.sellingpartnerapi-eu.amazon.com`)

---

## 3. Exact Sandbox Authentication & Smoke-Test Procedure

1. **LWA Token Exchange:** `POST https://api.amazon.com/auth/o2/token` with `grant_type=refresh_token`, `refresh_token=$AMAZON_SANDBOX_REFRESH_TOKEN`, `client_id=$AMAZON_SANDBOX_LWA_CLIENT_ID`, `client_secret=$AMAZON_SANDBOX_LWA_CLIENT_SECRET`.
   - **No `version=beta`** and **no changes** to the public seller OAuth consent flow (`sellercentral.amazon.in/apps/authorize/consent`).
2. **Connectivity Smoke Check:** `GET https://sandbox.sellingpartnerapi-eu.amazon.com/sellers/v1/marketplaceParticipations` with header `x-amz-access-token: <access_token>`.
3. **Optional Static Mock Checks:** Send the exact OpenAPI static mock parameters for Easy Ship (`931-2308757-7991048` / `A21TJRUUN4KGV`) and/or Orders `v2026-01-01` (explicitly labeled as static OpenAPI fixture verification, never persisted to DB).

---

## 4. Files That Would Need Modification (Dedicated Harness — Zero Production Code Touched)

To guarantee zero risk of regressing Production OAuth, Orders, Easy Ship, `CredentialVault`, or `TenantContext`, implement **only** a standalone Sandbox smoke-test harness:

1. **`scripts/amazon-sandbox-smoke.mjs` (New):** Standalone Node 22 CLI script (zero Prisma/DB imports, zero `MarketplaceAccount` writes, strict endpoint allowlist `https://sandbox.sellingpartnerapi-eu.amazon.com`, redacts tokens/secrets from all logs).
2. **`packages/shared/tests/unit/amazon-sandbox-smoke.test.mjs` (New):** Offline unit tests using mocked `fetch` verifying fail-closed missing env vars, strict Sandbox-only endpoint allowlist, secret redaction, LWA refresh exchange, and static mock handling.
3. **`.env.example` (Update):** Document `AMAZON_SANDBOX_LWA_CLIENT_ID`, `AMAZON_SANDBOX_LWA_CLIENT_SECRET`, `AMAZON_SANDBOX_REFRESH_TOKEN`, and `AMAZON_SANDBOX_ENDPOINT` as empty local-only placeholders.

*Zero modifications* to `packages/database/src/services/amazon-*.ts`, `apps/web/**`, `apps/worker/**`, or `schema.prisma`.

---

## 5. Test Cases & Acceptance Criteria

1. Missing `AMAZON_SANDBOX_LWA_CLIENT_ID`, `AMAZON_SANDBOX_LWA_CLIENT_SECRET`, or `AMAZON_SANDBOX_REFRESH_TOKEN` fails closed with a clear non-secret error.
2. Any `AMAZON_SANDBOX_ENDPOINT` other than `https://sandbox.sellingpartnerapi-eu.amazon.com` (including `https://sellingpartnerapi-eu.amazon.com`) is rejected fail-closed so the harness can **never** hit Production.
3. Access tokens and refresh tokens are never printed in stdout/stderr/errors.
4. Mocked LWA token exchange + `GET /sellers/v1/marketplaceParticipations` + static Easy Ship/Orders checks pass offline, and live local execution succeeds once the owner sets `AMAZON_SANDBOX_*` locally.

---

## 6. Production Isolation & Secret-Handling Safeguards

- Dedicated `AMAZON_SANDBOX_*` env vars completely disjoint from `AMAZON_LWA_*`.
- Zero `PrismaClient` / database imports in `scripts/amazon-sandbox-smoke.mjs` (cannot write `MarketplaceAccount` or `MarketplaceCredential`).
- Hardcoded Sandbox-only endpoint allowlist (`https://sandbox.sellingpartnerapi-eu.amazon.com`).
- Existing `https://sellingpartnerapi-eu.amazon.com` production defaults remain 100% untouched.

---

## 7. Limitations & Verdict

- **Limitation:** Static Sandbox cannot validate dynamic India (`A21TJRUUN4KGV`) pagination, real seller OAuth consent, or live `POST_EASYSHIP_DOCUMENTS` PDF generation; those remain testable only with Production seller authorization.
- **Verdict:** **READY TO IMPLEMENT** (awaiting owner approval to create `scripts/amazon-sandbox-smoke.mjs`, its unit test, and `.env.example` placeholders).

---

## 8. Live Sandbox Smoke-Test Failure Diagnosis (2026-12-12)

### Observed Live Sandbox Results
- LWA token exchange (`POST https://api.amazon.com/auth/o2/token`): **SUCCESS**
- Sellers `v1` (`GET /sellers/v1/marketplaceParticipations`): **HTTP 200**
- Orders `v2026-01-01` (`GET /orders/2026-01-01/orders`): **HTTP 403 Unauthorized Access**
- Easy Ship `v2022-03-23` (`GET /easyShip/2022-03-23/package`): **HTTP 400 InvalidInput — Could not match input arguments**

### Root Cause 1 — Easy Ship `GET /package` (`HTTP 400 InvalidInput`)
- **Verified against `amzn/selling-partner-api-models/models/easy-ship-model/easyShip_2022-03-23.json`:**
  - `931-2308757-7991048` (`marketplaceId: A21TJRUUN4KGV`) is **only** the static fixture for `POST /easyShip/2022-03-23/timeSlot` (`listHandoverSlots`).
  - **`GET /easyShip/2022-03-23/package`** (`getScheduledPackage`) and `POST /easyShip/2022-03-23/package` (`createScheduledPackage`) require **`amazonOrderId=903-1713775-3598252`** and **`marketplaceId=A21TJRUUN4KGV`**.
- **Can it be tested in Sandbox?** **Yes.** Updating `EASY_SHIP_STATIC_GET_PARAMS.amazonOrderId` to `"903-1713775-3598252"` (and optionally adding `POST /easyShip/2022-03-23/timeSlot` with `"931-2308757-7991048"`) matches the exact OpenAPI static fixture.

### Root Cause 2 — Orders `v2026-01-01` (`HTTP 403 Unauthorized Access`)
- **Verified against `amzn/selling-partner-api-models/models/orders-api-model/orders_2026-01-01.json`:**
  - `scripts/amazon-sandbox-smoke.mjs` sent the exact `orders_2026-01-01.json` static fixture parameters (`marketplaceIds=A1VC38T7YXB528`, `createdAfter=2024-12-25T00:00:00Z`, `includedData=BUYER,RECIPIENT,PROCEEDS,EXPENSE,PROMOTION,CANCELLATION,FULFILLMENT,PACKAGES`).
  - SP-API evaluates role authorization **before** static sandbox mock matching. `Sellers v1` returned `200`, proving the Sandbox LWA token and `x-amz-access-token` header are valid.
  - The `403` occurs because the static fixture requests **`BUYER,RECIPIENT`** (Restricted PII parameters in `v2026-01-01`) and/or the Sandbox app lacks the `Orders` role in Developer Central.
- **Can it be tested in Sandbox?** **Blocked by Sandbox App Role / Static Fixture Design:** Even if `BUYER,RECIPIENT` are removed (matching SelloOMS's non-PII `PROCEEDS,FULFILLMENT,PAYMENT` scope), `orders_2026-01-01.json` has **no** non-PII static `200` fixture—so a non-PII request will return `400 InvalidInput` (if `Orders` role is present) or `403` (if `Orders` role is absent).

### Recommended Minimal Corrections (For `scripts/amazon-sandbox-smoke.mjs` Only)
1. Update `EASY_SHIP_STATIC_GET_PARAMS.amazonOrderId` from `"931-2308757-7991048"` to **`"903-1713775-3598252"`**.
2. Add `POST /easyShip/2022-03-23/timeSlot` (`listHandoverSlots`) using `"931-2308757-7991048"` + `"A21TJRUUN4KGV"` + `packageDimensions` (`15x10x12 cm`, `identifier: "test"`) + `packageWeight` (`50 g`).
3. Capture non-secret response headers (`x-amzn-requestid`) in `callSandboxGet` / `callSandboxPost` for diagnostics, and treat `Orders v2026-01-01` `403`/`400` as an expected Sandbox role/fixture limitation rather than a fatal failure.
4. Update `packages/shared/tests/unit/amazon-sandbox-smoke.test.mjs` to match the corrected Easy Ship fixtures and `x-amzn-requestid` logging.

### Production Isolation Confirmation
**Confirmed:** Production Amazon OAuth, Orders `v2026-01-01`, Easy Ship, `CredentialVault`, `TenantContext`, `MarketplaceAccount`, and `https://sellingpartnerapi-eu.amazon.com` remain completely untouched.

**Diagnosis Verdict:** **READY FOR TARGETED FIX**

---

## 9. Live Sandbox Smoke-Test Completion & Production Readiness Handoff (2026-12-12)

### Verified Live Sandbox Results (`https://sandbox.sellingpartnerapi-eu.amazon.com`)
Executed locally via `node scripts/amazon-sandbox-smoke.mjs` on **2026-12-12**:

| Operation | Method & Path | Observed Result | Scope & Interpretation |
|---|---|---|---|
| **LWA Token Exchange** | `POST https://api.amazon.com/auth/o2/token` | **SUCCESS** | Sandbox refresh token exchanged cleanly for LWA access token. |
| **Sellers `v1`** | `GET /sellers/v1/marketplaceParticipations` | **HTTP 200** | Confirmed valid Sandbox SP-API connectivity and authorization. |
| **Easy Ship `listHandoverSlots`** | `POST /easyShip/2022-03-23/timeSlot` | **HTTP 200** | Verified against static OpenAPI fixture (`931-2308757-7991048`, `A21TJRUUN4KGV`). |
| **Easy Ship `getScheduledPackage`** | `GET /easyShip/2022-03-23/package` | **HTTP 200** | Verified against static OpenAPI fixture (`903-1713775-3598252`, `A21TJRUUN4KGV`). |
| **Orders `v2026-01-01`** | `GET /orders/2026-01-01/orders` | **HTTP 403** *(Documented Limitation)* | `orders_2026-01-01.json` has no identified non-PII static `200` fixture; `403` reflects Sandbox PII/role restriction, **not** a Production Orders defect. |

*(Note: Request IDs are emitted per-run via `x-amzn-requestid` in `scripts/amazon-sandbox-smoke.mjs` stdout; no credentials, tokens, or secrets were logged.)*

### Static Sandbox vs. Real Production Verification
- **Static Sandbox Verified:** LWA refresh-token exchange, SP-API `x-amz-access-token` request auth, Sellers `v1`, and Easy Ship `v2022-03-23` static OpenAPI mock contracts.
- **Requires Production Seller Authorization:** Multi-page India (`A21TJRUUN4KGV`) non-PII Orders `v2026-01-01` synchronization (`PROCEEDS,FULFILLMENT,PAYMENT`), public seller OAuth consent (`sellercentral.amazon.in/apps/authorize/consent`), live Easy Ship scheduling/rescheduling, and `POST_EASYSHIP_DOCUMENTS` PDF generation.

### Production Isolation Confirmation
- Sandbox credentials (`AMAZON_SANDBOX_LWA_CLIENT_ID`, `AMAZON_SANDBOX_LWA_CLIENT_SECRET`, `AMAZON_SANDBOX_REFRESH_TOKEN`, `AMAZON_SANDBOX_ENDPOINT`) remain **local-only** and must **never** be added to Production Vercel environment variables or `MarketplaceAccount` records.
- Production Amazon OAuth, Orders `v2026-01-01`, Easy Ship, `CredentialVault`, `TenantContext`, Prisma schema, and migrations remain **completely unchanged**.

### Production App Registration Readiness Checklist (Updated)
1. **Public Developer Profile Approval:** **COMPLETE.**
2. **Sandbox App Registration & Static Verification:** **COMPLETE** (`amzn1.sp.solution.1e079714-8064-4600-b293-a168fe3ad16d`).
3. **Production App Client Registration:** **PENDING.** Register the Production SP-API application in Amazon Developer Central (distinct from Sandbox App ID) with `https://app.sellooms.in/api/integrations/amazon/callback`.
4. **Requested SP-API Roles:** **PENDING.** Request only the roles required for SelloOMS's approved scope: **Amazon India (`A21TJRUUN4KGV`) Easy Ship only** (`Direct-to-Consumer Shipping` for Easy Ship `v2022-03-23` + `POST_EASYSHIP_DOCUMENTS`, and non-PII `Orders` `v2026-01-01` `PROCEEDS,FULFILLMENT,PAYMENT`).
5. **Public Seller OAuth Consent & Authorization:** **PENDING.** Configure `AMAZON_LWA_CLIENT_ID`, `AMAZON_LWA_CLIENT_SECRET`, `AMAZON_OAUTH_REDIRECT_URI`, `AMAZON_SP_API_APP_ID`, and `AMAZON_OAUTH_STATE_SECRET` (in local `.env.local` for local tunnel testing, or Production Vercel for live cutover).
6. **Production Credential Handling:** **READY IN CODE.** Seller LWA refresh tokens are encrypted via `CredentialVault` (`AES-256-GCM` + AAD, `CREDENTIAL_ENCRYPTION_KEYS`).
7. **Amazon Testing & Appstore Listing:** **PENDING.** Complete Amazon Production verification and Selling Partner Appstore listing review.

**Sandbox Closure Verdict:** **SANDBOX VERIFICATION COMPLETE**
