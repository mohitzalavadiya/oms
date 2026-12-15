# SelloOMS — Comprehensive Amazon Production Readiness Audit

**Audit Date:** 2026-12-14  
**Mode:** Strict Inspection-Only Audit (Zero code, schema, migrations, DB, env, or external provider changes)  
**Amazon Case Reference:** Public Developer Registration Case `24329919721` (Under Review)  
**Approved Scope:** Amazon India (`A21TJRUUN4KGV`), EU SP-API (`https://sellingpartnerapi-eu.amazon.com`), **Amazon Easy Ship ONLY**  
**Domains:** `https://app.sellooms.in` (App), `https://www.sellooms.in` (Marketing), `https://sellooms.in` (Root Redirect)

---

## 1. Executive Summary

SelloOMS has a **strong, locally verified application-layer foundation** for Amazon SP-API integration (LWA OAuth with HMAC state & replay protection, `AES-256-GCM` + AAD `CredentialVault`, `WeakSet`-verified `TenantContext`, composite `(workspaceId, id)` FKs, non-PII Orders `v2026-01-01`, Easy Ship `v2022-03-23` + `POST_EASYSHIP_DOCUMENTS` in-memory PDF streaming, `aal2` MFA + 365-day password expiry, and durable Resend 24h incident notification).

However, **Production launch and restricted-role review are NOT READY** due to:
1. **External Amazon Dependency:** Public Developer registration (Case `24329919721`) is under review; Production app client creation is currently unavailable.
2. **Unapplied Database Migrations & Roles:** Migrations `20261212120000`–`150000` and `oms_web_runtime`/`oms_worker_runtime` (`NOBYPASSRLS`) are prepared locally but unapplied.
3. **Unverified External Infrastructure & Operational Controls:** Vercel Firewall/WAF + Log Drain, Supabase Network Restrictions/PITR/Auth Dashboard toggles, Resend DNS (SPF/DKIM/DMARC) + controlled live test, restore drill, and tabletop exercise have not been executed externally.

---

## 2. Current Amazon Registration Status & External Blockers

- **Public Developer Registration (Case `24329919721`):** **EXTERNALLY BLOCKED** (under Amazon review; Production app client creation unavailable).
- **Sandbox App (`amzn1.sp.solution.1e079714-8064-4600-b293-a168fe3ad16d`):** **VERIFIED** (`LWA`, `Sellers v1`, `Easy Ship POST /timeSlot`, `Easy Ship GET /package` returned `HTTP 200`; `Orders v2026-01-01` returned `403` due to Sandbox PII/role limitation).
- **Production App Client, Restricted-Role Review, Appstore Listing:** **EXTERNALLY BLOCKED** until Case `24329919721` is approved.

---

## 3. Existing Architecture & Integration Summary

- **Web (`apps/web`, Next.js 16.4.6):** SSR + API routes (`/api/integrations/amazon/callback`, `/api/integrations/amazon/easy-ship/documents`, `/api/cron/*`), `authenticateSessionTenantContext` (`aal2` MFA + 365-day expiry).
- **Database (`packages/database`, Prisma 6.19.3, Supabase PostgreSQL):** Shared PostgreSQL (`ADR-007`), PgBouncer `:6543`, `TenantContext` + composite FKs, `CredentialVault`, `AuditLog` redaction, `SecurityIncident`.
- **Worker (`apps/worker`):** `OMS_WORKER_RUNTIME=1`, `FOR UPDATE SKIP LOCKED` job claiming, `ORDER_SYNC` (`syncAmazonOrdersForAccount`), `TOKEN_REFRESH`, dormant `SHIPMENT_SYNC` guard.
- **Sandbox Isolation:** `scripts/amazon-sandbox-smoke.mjs` uses `AMAZON_SANDBOX_*` exclusively with zero Prisma/DB imports.

---

## 4. API Operation-to-Role Mapping

| API & Version | Operation | Business Purpose | Required Amazon Role (Official Docs) | Restricted? | Used by SelloOMS? | Repo Evidence | Unresolved Question |
|---|---|---|---|---|---|---|---|
| **Sellers `v1`** | `GET /sellers/v1/marketplaceParticipations` | Verify India (`A21TJRUUN4KGV`) participation | Sellers / Basic | No | **Yes** | `amazon-oauth.service.ts:439` | None |
| **Orders `v2026-01-01`** | `GET /orders/2026-01-01/orders` (`PROCEEDS,FULFILLMENT,PAYMENT`) | Non-PII order & proceeds sync | `Inventory and Order Tracking` (or `Orders` non-PII) | No | **Yes** | `amazon-orders.service.ts:175` | Confirm exact role name in Case `24329919721` portal |
| **Easy Ship `v2022-03-23`** | `POST /timeSlot`, `POST/GET/PATCH /package` | Handover slots, schedule/reschedule Easy Ship | Easy Ship / `Direct-to-Consumer Shipping` | **Confirm** | **Yes** | `amazon-easy-ship.service.ts:211–368` | Confirm with Amazon whether `Direct-to-Consumer Shipping (Restricted)` is required for non-document Easy Ship calls |
| **Feeds `2021-06-30`** | `POST /documents`, `POST /feeds` (`POST_EASYSHIP_DOCUMENTS`), `GET` feed/doc | Shipping labels & invoices (in-memory PDF stream) | `Direct-to-Consumer Shipping (Restricted)` (and/or `Tax Invoicing (Restricted)` if tax invoice) | **Yes** | **Yes** | `amazon-easy-ship-documents.service.ts:139–272` | Confirm with Amazon whether `Tax Invoicing (Restricted)` is needed for `Invoice` document type |

**Minimum Necessary Role Combination:** `Inventory and Order Tracking` (non-PII Orders `v2026-01-01`) + `Easy Ship` / `Direct-to-Consumer Shipping (Restricted)` (confirming `Tax Invoicing` only if required for `POST_EASYSHIP_DOCUMENTS` `Invoice`).

---

## 5. OAuth & Production Readiness (Area A)

- **VERIFIED (Code):** `initiateAmazonOAuth()` (`amazon-oauth.service.ts:140–192`) uses `https://sellercentral.amazon.in/apps/authorize/consent` with `version=beta` (Draft Public app), 32-byte `nonce`, 10-min TTL, HMAC-SHA256 `state` bound to `actorId`, `workspaceId`, and `marketplaceAccountId`. `completeAmazonOAuthCallback()` enforces `TenantContext` (`aal2` MFA + password expiry), one-time `AuditLog` nonce consumption (`P2002` replay protection), LWA code exchange, and `CredentialVault` encryption.
- **Required Production Env Vars:** `AMAZON_LWA_CLIENT_ID`, `AMAZON_LWA_CLIENT_SECRET`, `AMAZON_SP_API_APP_ID`, `AMAZON_OAUTH_REDIRECT_URI` (`https://app.sellooms.in/api/integrations/amazon/callback`), `AMAZON_OAUTH_STATE_SECRET`, `CREDENTIAL_ENCRYPTION_KEYS`, `CREDENTIAL_ENCRYPTION_ACTIVE_KEY_VERSION`.
- **Sandbox Separation:** `AMAZON_SANDBOX_*` is disjoint from `AMAZON_LWA_*`.

---

## 6. Orders Readiness (Area C)

- **VERIFIED (Code):** `amazon-orders.service.ts` filters strictly to `A21TJRUUN4KGV`, requests non-PII `includedData=PROCEEDS,FULFILLMENT,PAYMENT`, uses 30-day initial lookback + 5-min overlap, bisection pagination, `429` retry, `400`/`401` → `REAUTH_REQUIRED`, and `AuditLog` redaction. Consistent with frozen Phase 3.7 decisions.

---

## 7. Easy Ship Readiness (Area D)

- **VERIFIED (Code):** Implements `listHandoverSlots`, `createScheduledPackage`, `getScheduledPackage`, `updateScheduledPackages` (`v2022-03-23`) and `POST_EASYSHIP_DOCUMENTS` (`2021-06-30`) with `AmazonEasyShipSchedule` durable state machine and in-memory PDF streaming (`Cache-Control: no-store`). Easy Ship-only scope preserved.

---

## 8. Credential & PII Protection (Areas E & F)

- **VERIFIED (Code):** `CredentialVault` (`AES-256-GCM` + 12B IV + 16B tag + AAD bound to `workspaceId`, `marketplaceAccountId`, `version`).
- **PII Minimization:** Orders `v2026-01-01` excludes `BUYER`/`RECIPIENT` PII. Easy Ship PDFs (which may contain shipping-label/invoice PII) are streamed in-memory (`no-store`) and **never persisted** to DB or Storage.
- **Distinction:** Encrypting LWA refresh tokens in `CredentialVault` does **not** encrypt all database columns; tenant isolation relies on `TenantContext` + composite FKs + RLS (`120000`/`150000`, unapplied).

---

## 9. Infrastructure, Security & Questionnaire Claims (Areas G & I)

- **Verified Locally:** `aal2` MFA + 365-day password expiry (`isPasswordExpired(null) === true`), `next.config.ts` security headers, `CRON_SECRET`, `AuthRateLimit`, `read-excel-file` Zip Slip/formula guards (`0` prod runtime CVEs), `.github/workflows/ci.yml`, `SecurityIncident` + Resend 24h/20h durable retry.
- **Not Implemented in-App:** Password history / minimum password age (`User` stores `passwordChangedAt` only).
- **Not Verified / Externally Blocked:** Live DB migrations (`120000`–`150000`), `oms_web_runtime`/`oms_worker_runtime` provisioning, Vercel WAF/Log Drain, Supabase Network Restrictions/PITR/Auth Dashboard toggles, Resend DNS (SPF/DKIM/DMARC), restore drill, tabletop exercise, and endpoint Defender/BitLocker screenshots.

---

## 10. Website & Legal Readiness (Area H)

- **VERIFIED (Reachability):** `https://www.sellooms.in`, `/privacy-policy`, `/terms`, `/contact`, and `/about` all return **HTTP 200**; `sellooms-marketing` repository exists separately on disk.
- **PARTIALLY VERIFIED:** Legal copy consistency with `07_INCIDENT_RESPONSE_PLAN.md` (`[OWNER_*]` PoC placeholders) must be finalized before submission.

---

## 11. Local Real-Seller Connection Readiness (Area I)

- **READY WITH GAPS:** `https://app.sellooms.in/api/integrations/amazon/callback` exists and is tunnel-compatible (stable named HTTPS tunnel, exact hostname match for cookies/`SameSite=Lax`, `aal2` preserved), but cannot be executed until Case `24329919721` is approved and a Production app client is registered.

---

## 12. Findings Register (Summary)

| ID | Area | Status | Severity | Type | Gap / Impact | Blocks |
|---|---|---|---|---|---|---|
| **AMZ-01** | Developer Profile | **EXTERNALLY BLOCKED** | Critical | Amazon Dependency | Case `24329919721` under review; no Prod app client | Prod Reg, Seller Test, Launch |
| **DB-01** | RLS & Roles | **PARTIALLY VERIFIED** | Critical | Technical / Infra | `120000`–`150000` unapplied; runtime roles not provisioned | Launch |
| **INF-01** | Vercel / Supabase | **NOT VERIFIED** | High | Operational / Infra | WAF, Log Drain, Network Restrictions, PITR unverified | Restricted-Role Review, Launch |
| **INC-01** | Resend & Tabletop | **PARTIALLY VERIFIED** | High | Operational | `RESEND_API_KEY`, DNS SPF/DKIM/DMARC, tabletop pending | Restricted-Role Review, Launch |
| **DOC-01** | PoC Placeholders | **PARTIALLY VERIFIED** | Medium | Missing Document | `[OWNER_*]` placeholders in `07_`, `24_`, `25_` | Restricted-Role Review |
| **PWD-01** | Password History | **NOT IMPLEMENTED** | Low | Technical | No `PasswordHistory` table (documented honestly) | Informational |

---

## 13. Prioritized Consolidated Remediation Roadmap

1. **Wait for Amazon Case `24329919721`:** Do **not** alter frozen Phase 3.7 OAuth, Orders, Easy Ship, `CredentialVault`, or `TenantContext` while under review.
2. **Owner External Prep (Safe Now):** Fill `[OWNER_*]` PoC details in `07_`, `24_`, `25_`; enable Supabase Auth 12-char + TOTP MFA; verify Resend SPF/DKIM/DMARC; capture endpoint Defender/BitLocker evidence.
3. **Staging / Prod Cutover (Upon Approval):** Provision `oms_web_runtime`/`oms_worker_runtime` and apply `120000`–`150000` per `20_BATCH4_DB_ROLE_RUNBOOK.md`; configure Vercel WAF/Log Drain & Supabase PITR/Network Restrictions; run restore drill & tabletop.
4. **Production App & Local Seller Test:** Register Production app client, confirm Easy Ship / `POST_EASYSHIP_DOCUMENTS` role mapping with Amazon, and run local named-tunnel seller OAuth + `ORDER_SYNC` + Easy Ship test.

---

## 14. Final Readiness Verdicts

- **Production app registration readiness:** **EXTERNALLY BLOCKED** *(Case `24329919721` under Amazon review)*
- **Restricted-role security review readiness:** **READY WITH GAPS** *(Code/policies ready; external Vercel/Supabase/Resend/tabletop evidence pending)*
- **Local real-seller connection readiness:** **EXTERNALLY BLOCKED** *(Code/tunnel procedure ready; requires Production app client)*
- **Production Orders readiness:** **READY WITH GAPS** *(Code verified locally; live seller `A21TJRUUN4KGV` sync untested)*
- **Production Easy Ship readiness:** **READY WITH GAPS** *(Code & static Sandbox verified; live `POST_EASYSHIP_DOCUMENTS` & scheduling untested)*
- **Overall Amazon Production launch readiness:** **NOT READY** *(Pending Case `24329919721`, DB migrations/roles, external infra/DNS, and live seller verification)*
