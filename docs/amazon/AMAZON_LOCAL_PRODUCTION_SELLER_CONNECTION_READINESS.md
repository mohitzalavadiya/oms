# SelloOMS — Amazon Local Real-Seller Connection Readiness Audit

**Audit Date:** 2026-12-12  
**Mode:** Strict Inspection-Only Audit (Zero code, schema, DB, env, or Amazon Developer Central changes)  
**Target Domain:** `https://app.sellooms.in` (Marketing: `https://www.sellooms.in`, Root: `https://sellooms.in`)  
**Approved Fulfillment Scope:** Amazon India (`A21TJRUUN4KGV`), **Amazon Easy Ship ONLY**  
**Final Verdict:** **READY FOR LOCAL SELLER TEST AFTER PRODUCTION APP REGISTRATION**

---

## 1. Executive Summary

SelloOMS's existing OAuth, `CredentialVault`, `TenantContext`, `MarketplaceAccount`, Orders `v2026-01-01`, Easy Ship `v2022-03-23`, and `apps/worker` implementations are **architecturally ready** to connect to a real Amazon India seller account locally once a **Production SP-API app client** is registered in Amazon Developer Central.

No code blockers prevent local real-seller testing, provided:
1. A Production SP-API app client is registered (Sandbox App ID `amzn1.sp.solution.1e079714-8064-4600-b293-a168fe3ad16d` and Sandbox tokens **cannot** authorize real sellers).
2. An HTTPS redirect URI is used (`https://app.sellooms.in/api/integrations/amazon/callback` in production, or a temporary HTTPS tunnel such as Cloudflare Tunnel `https://<tunnel>/api/integrations/amazon/callback` for local testing, since Amazon rejects `http://localhost`).

---

## 2. Exact Existing OAuth Architecture & Source References

- **Initiation (`packages/database/src/services/amazon-oauth.service.ts`):**
  - `initiateAmazonOAuth()` (lines 140–192) requires `TenantContext`, generates a 32-byte random `nonce` with 10-minute TTL, signs HMAC-SHA256 `state` bound to `actorId`, `workspaceId`, and `marketplaceAccountId`, records `AMAZON_OAUTH_STATE_ISSUED` in `AuditLog`, and builds `https://sellercentral.amazon.in/apps/authorize/consent` with `application_id`, `state`, `redirect_uri`, and `version=beta` (line 185).
- **Callback Route (`apps/web/src/app/api/integrations/amazon/callback/route.ts` & `apps/web/src/lib/integrations/amazon-callback-handler.ts`):**
  - `GET /api/integrations/amazon/callback` authenticates `TenantContext` via `authenticateSessionTenantContext` (enforcing `aal2` MFA & password expiry), validates `state`, `spapi_oauth_code`, and `selling_partner_id`, and calls `completeAmazonOAuthCallback()`.
  - Browser navigations redirect to `/integrations/amazon?oauth_error=<ALLOWLISTED_CODE>` on failure; JSON callers receive `400`/`401`/`403`.
- **Token Exchange & Vault (`amazon-oauth.service.ts`, lines 196–365):**
  - Consumes `AMAZON_OAUTH_STATE_CONSUMED` in a serializable PostgreSQL transaction (preventing replay via `AuditLog.idempotencyKey` `@unique`).
  - Exchanges `spapi_oauth_code` at `POST https://api.amazon.com/auth/o2/token` using `AMAZON_LWA_CLIENT_ID`, `AMAZON_LWA_CLIENT_SECRET`, and `AMAZON_OAUTH_REDIRECT_URI`.
  - Upserts `MarketplaceAccount` (`channel: "AMAZON"`, `externalSellerId: sellingPartnerId`), enforces `marketplaceAccountId` identity binding, encrypts `{ refreshToken, sellingPartnerId, marketplaceId: "A21TJRUUN4KGV" }` via `CredentialVault` (`AES-256-GCM` + AAD), and stores `MarketplaceCredential`.
- **Verification & Sync (`amazon-oauth.service.ts`, `amazon-orders.service.ts`, `amazon-easy-ship*.ts`):**
  - `verifyAmazonConnection()` calls `GET https://sellingpartnerapi-eu.amazon.com/sellers/v1/marketplaceParticipations`.
  - `syncAmazonOrdersForAccount()` calls `GET https://sellingpartnerapi-eu.amazon.com/orders/2026-01-01/orders` (`marketplaceIds=A21TJRUUN4KGV`, `includedData=PROCEEDS,FULFILLMENT,PAYMENT`).
  - `scheduleAmazonEasyShipShipment()` and `requestEasyShipDocuments()` use `v2022-03-23` and `POST_EASYSHIP_DOCUMENTS` (`2021-06-30`).

---

## 3. Official Amazon Authorization Requirements

- **Production App Registration Required:** A Public Developer SP-API app client must be registered in Amazon Developer Central before real-seller Production authorization.
- **Public Draft Authorization (`version=beta`):** Per Amazon's [Website Authorization Workflow](https://developer-docs.amazon.com/sp-api/docs/website-authorization-workflow), SelloOMS is a **Public Developer** application using OAuth 2.0. Passing `version=beta` (already present at `amazon-oauth.service.ts:185`) selects the **Draft** application for testing the authorization workflow; omitting `version=beta` selects the **published** application. Testing the Draft authorization workflow is distinct from public Selling Partner Appstore availability (which requires Appstore publication).
- **HTTPS Redirect URI:** Amazon requires `https://` for OAuth Redirect URIs and rejects plain `http://localhost`.

### Evidence-Based SP-API Role Mapping (Easy Ship-Only Scope)

| Operation Used by SelloOMS | Required Role(s) | Restricted? | Official Evidence / Status |
|---|---|---|---|
| `GET /sellers/v1/marketplaceParticipations` | Sellers (Standard) | No | Verified `200` in Sandbox. |
| `GET /orders/2026-01-01/orders` (`PROCEEDS,FULFILLMENT,PAYMENT`) | Orders (non-PII) | No | `BUYER`/`RECIPIENT` PII roles are **not** requested. |
| `POST /easyShip/2022-03-23/timeSlot`, `POST/GET/PATCH /easyShip/2022-03-23/package` | Easy Ship | **Requires Amazon Confirmation** | Do not assume `Direct-to-Consumer Shipping (Restricted)` is required for non-document Easy Ship calls; confirm with Amazon. |
| `POST /feeds/2021-06-30/documents`, `feeds` (`POST_EASYSHIP_DOCUMENTS`), `GET` feed/document | `Direct-to-Consumer Shipping` / Feeds | **Requires Amazon Confirmation** | Confirm with Amazon whether `Direct-to-Consumer Shipping (Restricted)` is required for `POST_EASYSHIP_DOCUMENTS` PDF retrieval. |

**Minimum Recommended Roles:** `Orders` (non-PII) + `Easy Ship` (and `Direct-to-Consumer Shipping (Restricted)` only if confirmed required by Amazon for `POST_EASYSHIP_DOCUMENTS`).

---

## 4. Callback URL & Localhost vs. HTTPS Tunnel Assessment

- **Production Callback:** `https://app.sellooms.in/api/integrations/amazon/callback` — exact route exists (`apps/web/src/app/api/integrations/amazon/callback/route.ts`), handles `GET` parameters, and uses `AMAZON_OAUTH_REDIRECT_URI` consistently in both `initiateAmazonOAuth` and `completeAmazonOAuthCallback`.
- **Local Tunnel Security Procedure:**
  - Prefer a **stable named HTTPS tunnel** (e.g., named Cloudflare Tunnel) rather than a random ephemeral hostname if repeated testing is expected.
  - The callback hostname must match `AMAZON_OAUTH_REDIRECT_URI` and the registered Developer Central URI **exactly**.
  - The local browser must authenticate on the **same** tunnel hostname used for the OAuth callback so session cookies (`Secure`, `SameSite=Lax`) and `oms_last_active` are sent properly.
  - OAuth `state` remains bound to `actorId`, `workspaceId`, and `marketplaceAccountId`; **no MFA (`aal2`), session, or CSRF control may be weakened** for tunnel testing.

---

## 5. Required Production Credentials & Sandbox Separation

- **Production Env Vars (Server-Only, `.env.local` for local test):**
  - `AMAZON_LWA_CLIENT_ID`, `AMAZON_LWA_CLIENT_SECRET`, `AMAZON_SP_API_APP_ID`, `AMAZON_OAUTH_REDIRECT_URI`, `AMAZON_OAUTH_STATE_SECRET` (>=32 chars; fallback `IMPORT_PREVIEW_SECRET`), `CREDENTIAL_ENCRYPTION_KEYS`, `CREDENTIAL_ENCRYPTION_ACTIVE_KEY_VERSION`.
- **Sandbox Separation (Evidence-Based):** `scripts/amazon-sandbox-smoke.mjs` reads `AMAZON_SANDBOX_*` exclusively and has zero Prisma/DB/Vault imports, while Production services read `AMAZON_LWA_*` exclusively. However, **configuration mistakes remain possible** (e.g., an operator accidentally pasting Sandbox credentials into `AMAZON_LWA_*` in `.env.local`).

---

## 6. Real Seller Connection, Tenant Isolation & Security Assessment

- **Tenant Isolation:** `TenantContext` (`WeakSet` + `Object.freeze`), `MarketplaceAccount` (`@@unique([workspaceId, channel, externalSellerId])`), `CredentialVault` AAD (`workspaceId`, `marketplaceAccountId`, `version`), and `AuditLog` secret redaction are all intact.
- **No Sandbox Assumptions:** `amazon-oauth.service.ts`, `amazon-orders.service.ts`, and `amazon-easy-ship*.ts` default to `https://sellingpartnerapi-eu.amazon.com` and `A21TJRUUN4KGV`.

---

## 7. Blockers, Risks & Sequence of Owner Actions

### Blockers
1. **Production App Client Not Yet Registered:** Must register the Production SP-API app client in Amazon Developer Central.
2. **HTTPS Tunnel Needed for Localhost:** Amazon rejects `http://localhost` redirect URIs.

### Sequence of Owner Actions
1. **Before Production App Registration:** Confirm `https://app.sellooms.in/api/integrations/amazon/callback` is the intended Production redirect URI and decide whether to add a temporary Cloudflare Tunnel URI for local Draft testing.
2. **Register Production App:** Create the Production SP-API app in Developer Central with `Orders` + `Direct-to-Consumer Shipping` roles.
3. **After Production App Registration (Safe Local Test Procedure):**
   - Start local web server (`npm run dev --workspace=@oms/web`) + `cloudflared tunnel --url http://localhost:3002`.
   - Set `AMAZON_LWA_CLIENT_ID`, `AMAZON_LWA_CLIENT_SECRET`, `AMAZON_SP_API_APP_ID`, `AMAZON_OAUTH_REDIRECT_URI`, `AMAZON_OAUTH_STATE_SECRET`, and `CREDENTIAL_ENCRYPTION_KEYS` in `.env.local` (never commit).
   - Sign in as local test `BUSINESS_OWNER` (`aal2`), click **Connect Amazon** on `/integrations/amazon`, complete self-authorization on `sellercentral.amazon.in`, verify `CONNECTED` status, and run `verifyAmazonConnection` + a single `ORDER_SYNC` test.

---

## 8. Explicit Limitations
- Live Production OAuth, real seller `A21TJRUUN4KGV` Orders `v2026-01-01` sync, and live Easy Ship `POST_EASYSHIP_DOCUMENTS` PDF generation have **not** been tested against Amazon Production yet (awaiting Production app registration).

**Final Verdict:** **READY FOR LOCAL SELLER TEST AFTER PRODUCTION APP REGISTRATION**
