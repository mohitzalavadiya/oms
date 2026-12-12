Analyzed UpcomingFeature.md:L1-22
Analyzed PROJECT_MASTER_CONTEXT.md:L1-300
Analyzed PROJECT_MASTER_CONTEXT.md:L301-520
Analyzed proxy.ts:L1-145
Analyzed session.ts:L1-233
Used tool: invoke_subagent
Used tool: invoke_subagent
Used tool: invoke_subagent
Analyzed page.tsx:L1-100
Analyzed layout.tsx:L1-23
Analyzed business.ts:L1-87
Analyzed account.ts:L1-129
Analyzed next.config.ts:L1-34
Analyzed route.ts:L1-28
Analyzed AppShell.tsx:L1-46
Analyzed AppHeader.tsx:L1-160
Analyzed AppSidebar.tsx:L1-160
Analyzed WorkspaceMenu.tsx:L1-132
Analyzed auth.ts:L1-160
Analyzed auth.ts:L161-320
Analyzed client.ts:L1-15
Analyzed audit.ts:L1-71
Analyzed server-auth.ts:L1-12
Analyzed auth.ts:L321-499
Analyzed provisioning.ts:L1-169
Analyzed inactivity.ts:L1-160
Analyzed GlobalSearchDialog.tsx:L1-160
Analyzed MobileNavigation.tsx:L1-160
Analyzed provision-platform-admin.ts:L1-160
Analyzed package.json:L1-41
Analyzed AppSidebar.tsx:L161-260
Analyzed utils.ts:L1
Analyzed package.json:L1-44
Analyzed package.json:L1-31
Analyzed EmptyState.tsx:L1-60
Analyzed page.tsx:L1-100
Analyzed page.tsx:L1-100

Inspecting all repository layers now across [PROJECT_MASTER_CONTEXT.md](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/PROJECT_MASTER_CONTEXT.md), [UpcomingFeature.md](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/UpcomingFeature.md), `apps/web`, `packages/database`, and `packages/shared`; waiting on parallel read-only subagent audits of all routes/components, backend services/security, and tests/marketplace readiness before running final safe verification checks.

Received Part 1 of the frontend route and auth infrastructure audit; awaiting the remaining route/component reports alongside the backend service/security and test/marketplace audits.

Received Part 2 of the frontend audit covering all Business Owner routes. Awaiting Part 3 (Admin & shared components) along with the backend/security and test/marketplace audit reports.

Received Part 3 of the frontend audit covering `/admin/*`, shells, shared components, and schema-to-UI enum mismatches. Waiting for the backend/security and test/marketplace subagent audit reports before verifying any remaining details and compiling the final audit.

Analyzed page.tsx:L80-130
Analyzed sync-job.service.ts:L515-590
Ran verify isolationLevel settings across database transactions

Confirmed key backend/security and doc-vs-code findings directly across `admin/page.tsx`, `sync-job.service.ts`, and `retry.ts`. Awaiting the test suite and marketplace readiness report from the remaining subagent.

Ran list all app routes and check port 3002 · Exited with code 1
Viewed migration.sql:735-160
Analyzed migration.sql:L735-805
Analyzed retry.ts:L1-100
Analyzed SearchFilterBar.tsx:L80-153
Ran start @oms/web dev server on port 3002 · Exited with code 1
Analyzed globals.css:L165-195
Analyzed rate-limit.ts:L135-175
Analyzed rate-limit.ts:L275-320
Analyzed rate-limit.ts:L455-495
Used tool: invoke_subagent
Canceled restart @oms/web dev server
Found 4 subagents
Ran read completed subagent reports from transcripts
Ran check local dev server HTTP routes read-only
Analyzed transcript.jsonl:L168-172
Analyzed transcript.jsonl:L240-244
Analyzed transcript.jsonl:L209-213
Ran extract verbatim subagent audit messages
Listed 1 task
Killed task Restart @oms/web dev server
Ran measure extracted subagent output length
Listed 0 tasks
Analyzed output.txt:L1-350
Analyzed output.txt:L351-700
Analyzed output.txt:L701-916
Analyzed output.txt:L645-705
Analyzed UpcomingFeature.md:L1-22
Analyzed PHASE_3_1_OMS_RND_AND_DOMAIN_SPECIFICATION.md:L555-595
Analyzed index.ts:L1-164
Analyzed page.tsx:L65-98

# OMS SaaS — Complete Product, Technical & Development Roadmap Audit

> **Audit Mode & Constraints**: Strictly **READ-ONLY** audit of `c:/Users/hp/OneDrive/Desktop/Mohit/oms`. Zero files, database rows, Supabase Auth records, dependencies, or git state were modified. Test counts and line numbers were verified directly against repository source, compiled build outputs, and unchanged Phase 3.2 closure evidence.

---

## 1. Executive Summary

- **Strong Backend Foundation, Non-Functional Website Product**: After completing and freezing **Phase 3.1** (Research & Domain Specification) and **Phase 3.2** (Batches 1–7 Backend Domain Foundation), the repository has a thoroughly engineered PostgreSQL schema (`22` models, `17` enums, `29` composite FKs, `55` SQL `CHECK` constraints, `7` partial/functional indexes) and **9 capability-guarded domain service modules** (`102` exported domain functions/classes) tested against live PostgreSQL. However, **0 of 9** `@oms/database` domain service modules are imported or invoked anywhere in `apps/web/src/`.
- **What the Website Actually Does Today**: Out of **`49` addressable web routes** (`47` Next.js App Router pages + `2` route handlers), only the Phase 2 authentication pages (`/login`, `/register`, `/forgot-password`, `/reset-password`), PKCE callback (`/auth/callback`), rate-limit cleanup cron (`/api/cron/cleanup-rate-limits`), and blind-overwrite profile mutations (`/settings/business`, `/settings/account`) execute real backend operations. **`40` of `49` routes** (`32` Business Owner + `8` Platform Admin) are UI shells backed by empty React arrays, hardcoded demo strings (`"Surat Merchant Hub"`, `"Mohit Patel"`, `"Enforced (RLS)"`), or `disabled` buttons.
- **Can a Seller Use the OMS End-to-End? No.** Of the **18** end-to-end seller workflow steps audited (onboarding → marketplace credential connection → catalog → inventory → order sync → packing/dispatch → delivery/RTO → returns → settlements → reports → billing), only **account registration, sign-in/recovery, and blind settings overwrite** work in the UI, and **0** operational commerce or marketplace sync flows are usable on the website.
- **Launch & Next-Phase Verdict**: The project **is ready to author the Phase 3.3 Implementation Plan** (`Connection & Credential Security Foundation`) **only after** resolving a small set of prerequisite Phase 2 security/UI hygiene defects (`proxy.ts` `/` exposure & `?preview=true` leak, open redirects in `/auth/callback` & `/login`, `/settings/*` hardcoded demo overwrites, and `claimPendingSyncJobs` cross-tenant worker claim contract) and finalizing Phase 3.3 KMS/AES-256-GCM encryption, webhook ingress, and cron/worker architecture decisions.

### Snapshot Across Verified Denominators

| Audit Dimension | Verified Count / Fraction | Current Verdict |
|---|---|---|
| Domain Models Implemented (`schema.prisma`) | `22 / 30` planned (`4/4` Phase 2, `18/18` Phase 3.2, `0/4` Phase 3.5 Returns, `0/4` Phase 3.6 Finance) | **PARTIALLY COMPLETE** (MVP core schema frozen; post-3.2 modules unbuilt) |
| Applied SQL Migrations (`prisma/migrations`) | `4 / 4` (`db:migrate:status` up to date) | **COMPLETE** (Phase 2 + Phase 3.2) |
| Domain Service Modules (`packages/database/src/services`) | `9 / 9` Phase 3.2 modules (`0` Phase 3.3–3.7 adapters/vaults/workers/returns/finance) | **BACKEND ONLY** (`0` UI consumers) |
| Service Modules Wired to Web UI (`apps/web/src/`) | `0 / 9` (`0%` domain UI wiring) | **NOT IMPLEMENTED** |
| Web Routes (`apps/web/src/app/`, `49` routes) | `6` functional auth/cron + `1` redirect + `2` broken-load/live-write settings + `40` UI placeholders | **PARTIALLY COMPLETE** (Auth only; Ops & Admin are shells) |
| Live Marketplace API / OAuth / CSV Parsers | `0 / 3` channels live (`Amazon`, `Flipkart`, `Meesho`) | **NOT IMPLEMENTED** / **BACKEND ONLY** (SNS math + schemas only) |
| Offline Unit Suite (`packages/shared/tests/unit`) | `12` files: `203` `node --test` items (`173` leaf cases + `30` wrappers) | **REPORTED PASSED** (Phase 3.2 domain logic strong; Phase 2 mirrored) |
| Live PostgreSQL Integration (`packages/shared/tests/integration`) | `8` files: `78` `node --test` items (`70` leaf scenarios + `8` wrappers) | **REPORTED PASSED** (Service/PG concurrency strong; `0` Next/E2E HTTP tests) |
| Next.js HTTP / Server Actions / Browser E2E Suite | `0` automated HTTP/E2E specs; `14` read-only GET SSR probes `PASSED`; Chrome DevTools E2E blocked (`DevToolsActivePort` missing) | **PARTIALLY VERIFIED** / **NOT VERIFIED** (UI interactive runtime) |

---

## 2. Phase 3.1–3.2 Closure Baseline Verification & Mismatch Check

Reconciliation of [PROJECT_MASTER_CONTEXT.md](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/PROJECT_MASTER_CONTEXT.md), [PHASE_3_1_OMS_RND_AND_DOMAIN_SPECIFICATION.md](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/docs/PHASE_3_1_OMS_RND_AND_DOMAIN_SPECIFICATION.md), [PHASE_3_2_IMPLEMENTATION_PLAN.md](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/docs/PHASE_3_2_IMPLEMENTATION_PLAN.md), [UpcomingFeature.md](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/UpcomingFeature.md), and the unchanged Phase 3.2 closure baseline confirms:

1. **Frozen Scope Boundary Reconciled**: Phase 3.1 (including Phase 3.1J) and Phase 3.2 Batches 1–7 are formally `ACCEPTED / FROZEN`. **There is no Batch 8**; [UpcomingFeature.md](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/UpcomingFeature.md#L1-L22) and [PHASE_3_1 §17](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/docs/PHASE_3_1_OMS_RND_AND_DOMAIN_SPECIFICATION.md#L566-L576) transition directly to **Phase 3.3 — Connection and Credential Security**.
2. **Baseline Status Discrepancies Found Between Docs, Code, UI, and Tests**:
   - **Pre-declared Phase 3.5 enum values**: [schema.prisma](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/packages/database/prisma/schema.prisma#L155-L169) and [constants.ts](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/packages/shared/src/constants.ts#L189-L191) already define `MovementSourceType` values `RETURN_RESTOCK`, `RETURN_DAMAGED`, and `RETURN_INSPECTION_REVERSAL`, while all 4 Phase 3.5 Return models (`ReturnRequest`, `ReturnItem`, `ReturnInspection`, `RefundTransaction`) are excluded (`batch2-schema-and-audit.test.mjs`).
   - **`PHASE_3_2_IMPLEMENTATION_PLAN.md` §7 unexecuted test cleanup**: §7 specifies importing compiled `dist/*.js` directly into `phase2-auth.test.mjs`, `rate-limit.test.mjs`, and `tenant-isolation.test.mjs` and retiring [rate-limit-core.mjs](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/packages/database/src/rate-limit-core.mjs). In reality, [rate-limit.test.mjs](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/packages/shared/tests/unit/rate-limit.test.mjs#L23) and [live-integration.test.mjs](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/packages/shared/tests/integration/live-integration.test.mjs#L20) still import `rate-limit-core.mjs`, leaving the compiled TypeScript [rate-limit.ts](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/packages/database/src/rate-limit.ts) unexercised by those tests.
   - **`AuditLog_delivery_target_idx` doc predicate mismatch**: Doc §9 cites `WHERE "action" = 'DELIVERY_CORRECTED'`, whereas [migration.sql](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/packages/database/prisma/migrations/20261201104215_phase3_2_oms_mvp_domain/migration.sql#L767-L769) implements Option B: `WHERE "action" IN ('DELIVERY_CORRECTED', 'CARRIER_HANDOVER_CORRECTED')`.
   - **Test count inflation**: Docs cite `203` offline and `78` integration tests; source inspection shows those represent `node --test` execution items (`173` offline leaves + `30` outer wrappers = `203`; `70` live leaves + `8` outer wrappers = `78`).
   - **False UI claims vs ADRs**: [admin/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/admin/page.tsx#L96-L100) claims `"Tenant Isolation: Enforced (RLS) — PostgreSQL row-level isolation"`, directly contradicting ADR-007 (`No PostgreSQL RLS in MVP`).

---

## 3. Monorepo & Application Inventory

### 3.1 Workspace Structure & Core Modules

| Package / Area | File(s) | Purpose & Actual State |
|---|---|---|
| Root workspace | `package.json`, `turbo.json`, `.env.example` | npm workspaces + Turbo orchestrating `@oms/web`, `@oms/database`, `@oms/shared` |
| Shared contracts | `packages/shared/src/constants.ts`, `validation/index.ts`, `formatting/`, `errors/` | Yup DTO schemas (0 Zod), Indian states, regexes, enum mirrors, formatting utilities |
| Database & Domain | `packages/database/prisma/schema.prisma`, `4` migrations, `src/client.ts`, `src/audit.ts`, `src/rate-limit.ts`, `src/rate-limit-core.mjs`, `src/server-auth.ts` | `22` models, `17` enums, `withSerializableRetry`, capability-verified `WeakSet` contexts (`TenantContext`, `PlatformAdminContext`, internal `SYSTEM_VERIFIED_ACCOUNT`), `appendTransactionalAuditEvent` |
| Domain Services (`9` modules) | [services/index.ts](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/packages/database/src/services/index.ts#L1-L164) | `catalog` (`16`), `inventory-ledger` (`14`), `inventory-reservation` (`8`), `order` (`8`), `shipment` (`12`), `delivery-event` (`12`), `sync-job` (`12`), `webhook` (`9` + `1` class), `admin` (`10`) + `errors.ts` (`6` error classes). **Zero imports from `apps/web/src/`.** |
| Web Middleware & Auth | [proxy.ts](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/proxy.ts), `lib/auth/{session,provisioning,inactivity}.ts`, `lib/supabase/{server,client,admin}.ts`, `actions/{auth,account,business}.ts` | Phase 2 Supabase SSR + 7-day rolling HMAC inactivity cookie + Prisma provisioning + Server Actions (`client.ts` & `admin.ts` unused) |
| Web App Directory | `apps/web/src/app/` | **53 files total**: `49` addressable routes (`47` pages + `2` route handlers), `2` layouts ([layout.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/layout.tsx), [admin/layout.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/admin/layout.tsx)), [globals.css](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/globals.css), `favicon.ico` |

### 3.2 Complete 49-Route Inventory (`apps/web/src/app/`)

| # | Route | File | Type | Backend / DB Connected | Status |
|---|---|---|---|---|---|
| 1 | `/api/cron/cleanup-rate-limits` | [route.ts](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/api/cron/cleanup-rate-limits/route.ts) | Handler (`GET`/`POST`) | `cleanupExpiredRateLimits()` (`@oms/database`), `CRON_SECRET` fail-closed | **COMPLETE** (Auth/Proxy caveat) |
| 2 | `/auth/callback` | [route.ts](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/auth/callback/route.ts) | Handler (`GET`) | `exchangeCodeForSession`, sets `oms_last_active` cookie | **PARTIALLY COMPLETE** (Open redirect L19) |
| 3 | `/login` | [login/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/login/page.tsx) | Client (`"use client"`) | `loginAction` -> `AuthRateLimit`, Supabase Auth, `User`, `AuditLog` | **COMPLETE** (Minor error-param/redirect bugs) |
| 4 | `/register` | [register/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/register/page.tsx) | Client (`"use client"`) | `registerAction` -> Supabase `signUp`, `provisionBusinessOwner` tx | **COMPLETE** (No rate limit; lowercase GSTIN bug) |
| 5 | `/forgot-password` | [forgot-password/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/forgot-password/page.tsx) | Client (`"use client"`) | `forgotPasswordAction` -> `RECOVERY` rate limit, Supabase reset | **COMPLETE** (Omits `PASSWORD_RESET_REQUESTED` audit) |
| 6 | `/reset-password` | [reset-password/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/reset-password/page.tsx) | Client (`"use client"`) | `resetPasswordAction` -> `updateUser`, `signOut(others)`, `AuditLog` | **PARTIALLY COMPLETE** (No mount check/proxy guard) |
| 7 | `/` | [app/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/page.tsx) | Client (`"use client"`) | None (hardcoded `"0 / 3"`, `"0"`, `"0 Units"`) | **UI PLACEHOLDER** (Unprotected in `proxy.ts`!) |
| 8 | `/orders` | [orders/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/orders/page.tsx) | Client (`"use client"`) | None (`useState([])`, disabled `"Export CSV"`) | **UI PLACEHOLDER** |
| 9 | `/orders/[orderId]` | [orders/[orderId]/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/orders/%5BorderId%5D/page.tsx) | Async Server | None (static `"Awaiting Sync"`, `"₹ 0.00"`, disabled buttons) | **UI PLACEHOLDER** |
| 10 | `/products` | [products/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/products/page.tsx) | Client (`"use client"`) | None (`useState([])`, disabled `"Export CSV"`) | **UI PLACEHOLDER** |
| 11 | `/products/new` | [products/new/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/products/new/page.tsx) | Client (`"use client"`) | None (uncontrolled inputs, `"Save"` buttons `disabled`) | **UI PLACEHOLDER** |
| 12 | `/products/[productId]` | [products/[productId]/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/products/%5BproductId%5D/page.tsx) | Async Server | None (hardcoded fake SKU `"₹ 1,499.00"`, `"5208"`, `"8901234567890"`) | **UI PLACEHOLDER** |
| 13 | `/products/[productId]/edit` | [products/[productId]/edit/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/products/%5BproductId%5D/edit/page.tsx) | Client (`"use client"`) | None (hardcoded Kurti defaults, `"Save Changes"` `disabled`) | **UI PLACEHOLDER** |
| 14 | `/inventory` | [inventory/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/inventory/page.tsx) | Client (`"use client"`) | None (`useState([])`, disabled `"Export CSV"`, broken `binLocation`) | **UI PLACEHOLDER** |
| 15 | `/inventory/movements` | [inventory/movements/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/inventory/movements/page.tsx) | Client (`"use client"`) | None (`useState([])`, wrong `movementType` enum) | **UI PLACEHOLDER** |
| 16 | `/fulfilment/picklists` | [fulfilment/picklists/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/fulfilment/picklists/page.tsx) | Client (`"use client"`) | None (no `Picklist` DB model exists) | **UI PLACEHOLDER** |
| 17 | `/fulfilment/picklists/[picklistId]` | [fulfilment/picklists/[picklistId]/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/fulfilment/picklists/%5BpicklistId%5D/page.tsx) | Async Server | None (disabled `"Print Picklist"`, `"Complete Batch"`) | **UI PLACEHOLDER** |
| 18 | `/fulfilment/shipments` | [fulfilment/shipments/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/fulfilment/shipments/page.tsx) | Client (`"use client"`) | None (`useState([])`, hidden status filter, wrong AWB link) | **UI PLACEHOLDER** |
| 19 | `/fulfilment/shipments/[shipmentId]` | [fulfilment/shipments/[shipmentId]/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/fulfilment/shipments/%5BshipmentId%5D/page.tsx) | Async Server | None (static `—` placeholders, disabled buttons) | **UI PLACEHOLDER** |
| 20 | `/returns` | [returns/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/returns/page.tsx) | Client (`"use client"`) | None (no `Return` DB model; misleading `"Reverse Flow Active"`) | **UI PLACEHOLDER** |
| 21 | `/returns/rto` | [returns/rto/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/returns/rto/page.tsx) | Client (`"use client"`) | None (`data={[]}`, hidden status filter, mismatched RTO statuses) | **UI PLACEHOLDER** |
| 22 | `/returns/[returnId]` | [returns/[returnId]/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/returns/%5BreturnId%5D/page.tsx) | Async Server | None (static placeholders, disabled dispute/QC buttons) | **UI PLACEHOLDER** |
| 23 | `/finance/settlements` | [finance/settlements/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/finance/settlements/page.tsx) | Client (`"use client"`) | None (no `Settlement` DB model; hidden status filter) | **UI PLACEHOLDER** |
| 24 | `/finance/settlements/[settlementId]` | [finance/settlements/[settlementId]/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/finance/settlements/%5BsettlementId%5D/page.tsx) | Async Server | None (static `₹0.00` placeholders) | **UI PLACEHOLDER** |
| 25 | `/finance/reconciliation` | [finance/reconciliation/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/finance/reconciliation/page.tsx) | Client (`"use client"`) | None (no Reconciliation DB model; hidden status filter) | **UI PLACEHOLDER** |
| 26 | `/integrations` | [integrations/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/integrations/page.tsx) | Client (`"use client"`) | None (static `APPROVED_CHANNELS`; ignores `MarketplaceAccount`) | **UI PLACEHOLDER** |
| 27 | `/integrations/[channel]` | [integrations/[channel]/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/integrations/%5Bchannel%5D/page.tsx) | Async Server | None (all inputs & save/connect buttons `disabled`) | **UI PLACEHOLDER** |
| 28 | `/integrations/sync-history` | [integrations/sync-history/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/integrations/sync-history/page.tsx) | Client (`"use client"`) | None (0/5 `SyncJobType` match; hardcoded `"100%"` success) | **UI PLACEHOLDER** |
| 29 | `/reports` | [reports/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/reports/page.tsx) | Client (`"use client"`) | None (6 static link cards, disabled Export) | **UI PLACEHOLDER** |
| 30–35 | `/reports/{sales,products,inventory,shipping,returns,profitability}` (`6` routes) | [profitability/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/reports/profitability/page.tsx) (+5 sibling files) | Client (`"use client"`) | None (dead `onSearchChange={() => {}}`; `profitability` renders literal `&amp;`) | **UI PLACEHOLDER** |
| 36 | `/notifications` | [notifications/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/notifications/page.tsx) | Client (`"use client"`) | None (no DB model; contradicts `AppHeader` `"1 Notice"`) | **UI PLACEHOLDER** |
| 37 | `/settings` | [settings/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/settings/page.tsx) | Server Redirect | `redirect("/settings/business")` | **COMPLETE** (Redirect) |
| 38 | `/settings/business` | [settings/business/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/settings/business/page.tsx) | Client (`"use client"`) | **Write-only** `updateBusinessProfileAction` -> DB `Workspace` | **PARTIALLY COMPLETE** (Never loads DB; hardcoded `"Surat Merchant Hub"` overwrites DB on Save!) |
| 39 | `/settings/account` | [settings/account/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/settings/account/page.tsx) | Client (`"use client"`) | **Write-only** `updateAccountProfileAction`, `changePasswordAction`, `logout*` | **PARTIALLY COMPLETE** (Never loads DB; hardcoded `"Mohit Patel"`; omits current-password check) |
| 40–41 | `/settings/billing`, `/settings/billing/history` | [billing/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/settings/billing/page.tsx) (+`history/page.tsx`) | Client (`"use client"`) | None (no billing/subscription DB models) | **UI PLACEHOLDER** |
| 42 | `/admin` | [admin/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/admin/page.tsx) | Client (`"use client"`) | Guarded by `admin/layout.tsx` `requirePlatformAdmin()`, page itself static | **UI PLACEHOLDER** (Claims false `"Enforced (RLS)"`) |
| 43 | `/admin/businesses` | [admin/businesses/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/admin/businesses/page.tsx) | Client (`"use client"`) | None (`data={[]}`; ignores `listBusinessesAdmin`; hidden status filter) | **UI PLACEHOLDER** |
| 44 | `/admin/businesses/[businessId]` | [admin/businesses/[businessId]/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/admin/businesses/%5BbusinessId%5D/page.tsx) | Async Server | None (ignores `getBusinessDetailAdmin`/`setBusinessOwnerStatusAdmin`) | **UI PLACEHOLDER** |
| 45 | `/admin/marketplaces` | [admin/marketplaces/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/admin/marketplaces/page.tsx) | Client (`"use client"`) | None (ignores `listMarketplaceAccountsAdmin`, `governMarketplaceAccountAdmin`) | **UI PLACEHOLDER** |
| 46 | `/admin/jobs` | [admin/jobs/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/admin/jobs/page.tsx) | Client (`"use client"`) | None (ignores `listSyncJobsAdmin`, `cancelSyncJobAdmin`, `requeueSyncJobAdmin`) | **UI PLACEHOLDER** |
| 47 | `/admin/plans` | [admin/plans/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/admin/plans/page.tsx) | Client (`"use client"`) | None (no Plan DB model) | **UI PLACEHOLDER** |
| 48 | `/admin/audit-logs` | [admin/audit-logs/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/admin/audit-logs/page.tsx) | Client (`"use client"`) | None (ignores `listAuditLogsAdmin`; hidden filter; fake `severity`/`result`) | **UI PLACEHOLDER** |
| 49 | `/admin/settings` | [admin/settings/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/admin/settings/page.tsx) | Client (`"use client"`) | None (no platform config DB model) | **UI PLACEHOLDER** |

*(Plus `AppShell` layout files [layout.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/layout.tsx), [admin/layout.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/admin/layout.tsx), [globals.css](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/globals.css), and `favicon.ico` = **53 files**.)*

---

## 4. Feature-by-Feature Completion Matrix

> Allowed Statuses: `COMPLETE`, `PARTIALLY COMPLETE`, `BACKEND ONLY`, `UI PLACEHOLDER`, `NOT IMPLEMENTED`, `NOT VERIFIED`, `DEFERRED BY DESIGN` (and Test/Verification: `PASSED`, `REPORTED PASSED`, `PARTIALLY VERIFIED`, `NOT VERIFIED`, `FAILED`).

| Module | Feature | Backend | UI | Database | Automated tests | E2E verification | Overall status | Evidence | Remaining work |
|---|---|---|---|---|---|---|---|---|---|
| **Auth & Accounts** | Signup, Login, Password Recovery & 7d Inactivity | Supabase SSR + Server Actions + PG `AuthRateLimit` + `AuditLog` (`no rate limit on register`) | Formik forms on `/login`, `/register`, `/forgot-password`, `/reset-password` | `User`, `Workspace`, `AuthRateLimit`, `AuditLog` | `unit`: `phase2-auth`, `rate-limit`, `tenant-isolation`; `int`: `live-integration`, `app-flow` (mostly mirrored) | `HTTP GET` `PASSED` on `/login`, `/register`, `/forgot-password`; Actions & Browser `NOT VERIFIED` | **PARTIALLY COMPLETE** | [auth.ts](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/actions/auth.ts), [proxy.ts](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/proxy.ts), [rate-limit.ts](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/packages/database/src/rate-limit.ts) | Protect `/` & `/reset-password` in `proxy.ts`, fix `/auth/callback` & `/login` open redirect, add register throttling, test real Next actions |
| **Auth & Accounts** | Rate-Limit Cron Pruning & CLI Admin Provisioning | `/api/cron/cleanup-rate-limits` (`CRON_SECRET`) + CLI `provision-platform-admin.ts` | N/A | `AuthRateLimit`, `User` | Direct `cleanupExpiredRateLimits()` tested; cron HTTP & CLI `NOT VERIFIED` | Unauthenticated cron GET `401` `PASSED`; authorized POST `NOT VERIFIED` | **PARTIALLY COMPLETE** | [cleanup-rate-limits/route.ts](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/api/cron/cleanup-rate-limits/route.ts), [provision-platform-admin.ts](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/packages/database/src/scripts/provision-platform-admin.ts) | Exclude `/api/*` from stale-cookie `proxy.ts` redirect; move CLI DB owner check before Supabase mutation; add cron HTTP test |
| **Settings** | Business Profile & Account Management | `updateBusinessProfileAction`, `updateAccountProfileAction`, `changePasswordAction`, `logout*` | `/settings/business`, `/settings/account` + `WorkspaceMenu`/`AppHeader` hardcoded `"Surat Merchant Hub"` / `"Mohit Patel"` | `Workspace`, `User`, `AuditLog` | `tenant-isolation.test.mjs` uses local mocks (`NOT` real actions) | Preview GET `200` `PASSED`; Authenticated save/hydration `NOT VERIFIED` | **PARTIALLY COMPLETE** | [business/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/settings/business/page.tsx), [account/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/settings/account/page.tsx), [WorkspaceMenu.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/components/layout/WorkspaceMenu.tsx) | Fetch real session/workspace in Server Component wrappers, remove hardcoded demo strings, verify `currentPassword`, add `revalidatePath` |
| **Settings** | Plan Quota / Billing & History | **None** | `/settings/billing`, `/settings/billing/history` disabled static cards | **None** | **None** | `NOT VERIFIED` | **DEFERRED BY DESIGN** (UI `UI PLACEHOLDER`) | [billing/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/settings/billing/page.tsx) | Post-MVP subscription/plan entitlement schema, billing provider, UI wiring |
| **Core Catalog** | Products, Variants, Cost History & Channel SKU Map | `catalog.service.ts` (`16` fns) | `/products`, `/products/new`, `/products/[productId]`, `/edit` (`disabled`, fake data) | `Product`, `ProductVariant`, `ProductCostHistory`, `MarketplaceListing` | `batch3-catalog-ledger-reservations`, `batch3-services` (`REPORTED PASSED`) | Preview GET `/products` `PASSED`; CRUD UI `NOT VERIFIED` | **BACKEND ONLY** | [catalog.service.ts](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/packages/database/src/services/catalog.service.ts), [products/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/products/page.tsx) | Add search/pagination/archive/delete & auto-init balance helpers; align fields (`mrp`/`cost` vs `sellingPrice`); wire UI |
| **Inventory** | Balances, Movements Ledger, Reservations & Shortages | `inventory-ledger.service.ts` (`14` fns), `inventory-reservation.service.ts` (`8` fns) | `/inventory`, `/inventory/movements` (`useState([])`, disabled CSV, wrong enums) | `Warehouse`, `InventoryBalance`, `InventoryMovement`, `InventoryReservation`, `InventoryShortage` | `batch3-catalog-ledger-reservations`, `batch3-services`, `batch7-closure` (`REPORTED PASSED`) | Preview GET `/inventory` `PASSED`; UI `NOT VERIFIED` | **BACKEND ONLY** | [inventory-ledger.service.ts](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/packages/database/src/services/inventory-ledger.service.ts), [inventory/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/inventory/page.tsx) | Add `listInventoryBalances` + date/bucket filters; expose damaged bucket & fix `MovementSourceType` enums in UI |
| **Orders** | Order Ingestion (JSON), COD Status, SKU Mapping & Cancel | `order.service.ts` (`8` fns, `F.1`–`F.6`, `F.10`) | `/orders`, `/orders/[orderId]` (`useState([])`, missing `PROCESSING`, disabled btns) | `Order`, `OrderItem`, `AuditLog` | `batch4-orders-shipments`, `batch4-services`, `batch7-closure` (`REPORTED PASSED`) | `/orders` unauth `307`, preview `200` `PASSED`; UI `NOT VERIFIED` | **BACKEND ONLY** | [order.service.ts](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/packages/database/src/services/order.service.ts), [orders/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/orders/page.tsx) | Add search/channel/COD/date filtering + order aggregates; CSV/XLSX parser (Meesho); wire `/orders/*` UI |
| **Fulfilment** | Shipments, Packing, Readiness (`F.8`), Dispatch & Reversal | `shipment.service.ts` (`12` fns, `§7.6` 14-priority projection, `F.7`–`F.9`) | `/fulfilment/shipments/*` (`useState([])`, hidden filter, wrong statuses) & `/fulfilment/picklists/*` | `Shipment`, `ShipmentItem`, `ShipmentDispatchItem` (**no Picklist model**) | `batch4-orders-shipments`, `batch4-services`, `batch7-closure` (`REPORTED PASSED`; `0` legacy F.8 rows) | Preview GET `/fulfilment/shipments` `PASSED`; UI `NOT VERIFIED` | **BACKEND ONLY** | [shipment.service.ts](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/packages/database/src/services/shipment.service.ts), [shipments/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/fulfilment/shipments/page.tsx) | Remove/defer fake Picklist or map to packing batches; add carrier label/manifest gen + list filters; fix UI enums |
| **Delivery & RTO** | Carrier Handover, Delivery Failure/Retry, RTO & Corrections | `delivery-event.service.ts` (`12` fns, `§7.2`, Decisions 1–3) | `/returns/rto` (`data={[]}`, mismatched status tabs, disabled NDR btn) | `Shipment`, `ShipmentItem`, `ShipmentDispatchItem`, `AuditLog` (Option B index) | `batch5-delivery-events`, `batch5-services` (`REPORTED PASSED`) | `NOT VERIFIED` | **BACKEND ONLY** | [delivery-event.service.ts](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/packages/database/src/services/delivery-event.service.ts), [returns/rto/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/returns/rto/page.tsx) | Add workspace-wide RTO/conflict listing queries; connect `/returns/rto` UI & live carrier tracking feeds |
| **Customer Returns** | Customer Returns, QC Inspection & Refunds | **None** | `/returns`, `/returns/[returnId]` (misleading `"Reverse Flow Active"`) | **0 / 4 models** (only 3 `MovementSourceType` enums pre-added) | `batch2` asserts return models excluded (`REPORTED PASSED`) | `NOT VERIFIED` | **DEFERRED BY DESIGN** (Phase 3.5; UI `UI PLACEHOLDER`) | [returns/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/returns/page.tsx) | Implement Phase 3.5 schema (`ReturnRequest`, `ReturnItem`, `ReturnInspection`, `RefundTransaction`), services & UI |
| **Finance** | Marketplace Settlements & 3-Way Bank Reconciliation | **None** | `/finance/settlements/*`, `/finance/reconciliation` | **0 / 4 models** | `batch2` asserts finance models excluded (`REPORTED PASSED`) | `NOT VERIFIED` | **DEFERRED BY DESIGN** (Phase 3.6; UI `UI PLACEHOLDER`) | [settlements/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/finance/settlements/page.tsx) | Implement Phase 3.6 schema (`SettlementBatch`, `FinancialTransaction`, `BankPayout`, `BankReconciliationMatch`), services & UI |
| **Sync & Credentials** | Credential Vault, OAuth Fencing & Sync Job Queue | `sync-job.service.ts` (`12` fns, `SKIP LOCKED`, 7-step OAuth fencing, **no encryption/worker/tenant CRUD**) | `/integrations`, `/integrations/[channel]`, `/integrations/sync-history` (`0/5` job enum match) | `MarketplaceAccount`, `MarketplaceCredential` (opaque string), `MarketplaceSyncJob` | `batch6-sync-webhooks-admin`, `batch6-services` (`REPORTED PASSED`) | Preview GET `/integrations` `PASSED`; UI/Worker `NOT VERIFIED` | **PARTIALLY COMPLETE** (`BACKEND ONLY` foundation; Phase 3.3 needed) | [sync-job.service.ts](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/packages/database/src/services/sync-job.service.ts), [integrations/sync-history/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/integrations/sync-history/page.tsx) | Build Phase 3.3 AES-256-GCM/KMS vault, account CRUD, cross-tenant `claimPendingSyncJobs` worker, scheduler & UI |
| **Webhooks** | SNS Verification, Flipkart Dormant Adapter & Webhook Ingress | `webhook.service.ts` (`flipkart: false`, `directSqs: 403`, `onProcessResolvedEventInTx` unset, **0 HTTP routes**) | `/integrations/sync-history` (static/mismatched) | `WebhookEvent` (with isolation CHECKs & dedup index) | `batch6` mocks `fetchSigningCertificatePem` (`REPORTED PASSED`); live HTTP `NOT VERIFIED` | `NOT VERIFIED` | **BACKEND ONLY** (Partial; no HTTP route) | [webhook.service.ts](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/packages/database/src/services/webhook.service.ts) | Add `/api/webhooks/{amazon,flipkart}` routes, SQS provenance/consumer, Flipkart contract, `onProcessResolvedEventInTx` router |
| **Live Marketplaces** | Amazon SP-API, Flipkart Seller API v3, Meesho CSV/API | **None** (`0` HTTP clients, `0` CSV/XLSX parsers) | `/integrations/[channel]` (disabled) | Models ready | `0` tests | `NOT VERIFIED` | **NOT IMPLEMENTED** (Phases 3.4 & 3.7) | [PHASE_3_1 §13](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/docs/PHASE_3_1_OMS_RND_AND_DOMAIN_SPECIFICATION.md#L440-L470) | Build Flipkart v3 (Phase 3.4), Meesho CSV/XLSX parser/mapper (Phase 3.4), Amazon SP-API post-RDT/DPP (Phase 3.7) |
| **Reports & Alerts** | Domain BI Reports & Operational Notifications | **None** | `/reports/*` (`7` routes, literal `&amp;` bug), `/notifications` (`AppHeader` fake `"1 Notice"`) | **None** | **None** | Preview GET `/reports/profitability` `PASSED`; UI `NOT VERIFIED` | **DEFERRED BY DESIGN** / **UI PLACEHOLDER** | [profitability/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/reports/profitability/page.tsx), [notifications/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/notifications/page.tsx) | Build aggregation queries/materialized views (Phase 3.7) & persisted notification feed or remove contradictory header badge |
| **Platform Admin** | Tenant Registry, Marketplaces, Sync Queue, Audit & Settings | `admin.service.ts` (`10` fns) + `admin/layout.tsx` (`requirePlatformAdmin()`) | `/admin/*` (`8` routes, all static/empty, claims `"Enforced (RLS)"`, no mobile nav) | `User`, `Workspace`, `MarketplaceAccount`, `MarketplaceSyncJob`, `WebhookEvent`, `AuditLog` (**no Plan/Settings models**) | `batch6`, `batch7` (`REPORTED PASSED`) | `/admin?preview=true` HTTP `307 -> /login` `PASSED`; Admin pages `NOT VERIFIED` | **BACKEND ONLY** (UI `UI PLACEHOLDER`) | [admin.service.ts](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/packages/database/src/services/admin.service.ts), [admin/layout.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/admin/layout.tsx), [admin/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/admin/page.tsx) | Wire `admin.service.ts` via Server Components / `actions/admin.ts`, add mobile admin nav + Sign Out, remove false RLS claim |

---

## 5. Detailed Audit of Functional Features (What Works Today)

Only the following flows are genuinely wired from browser form / HTTP entrypoint into Supabase and PostgreSQL:

1. **Business Owner Registration (`/register` → [auth.ts](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/actions/auth.ts#L44-L128))**:
   - Validates input with Yup `registrationSchema`, creates Supabase Auth user, atomically creates `User (BUSINESS_OWNER)` + 1:1 `Workspace` + `AuditLog` (`USER_REGISTERED`, `WORKSPACE_CREATED`) via [provisioning.ts](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/lib/auth/provisioning.ts#L31-L169), sets signed `oms_last_active` cookie, and redirects to `/`.
   - **Gaps**: Uses non-strict schema, has no rate limit, returns duplicate-email Supabase errors (enumeration signal), and CSS-only `uppercase` breaks lowercase GSTIN typing.
2. **Sign In, Session Continuity & Sign Out (`/login`, `WorkspaceMenu`, `AccountSettings`)**:
   - `loginAction` checks PostgreSQL `AuthRateLimit` (`ACCOUNT_IP` 5/15m, `IP` 20/15m) before calling `supabase.auth.signInWithPassword`, resets rate limit on success, enforces `SUSPENDED` block, auto-recovers incomplete provisioning for `BUSINESS_OWNER`, sets `oms_last_active`, and records `USER_LOGGED_IN`. `logoutAction` and `logoutAllDevicesAction` revoke local/global Supabase sessions, clear `oms_last_active`, and audit log (`USER_LOGGED_OUT` / `SESSION_REVOKED_ALL`).
   - **Gaps**: Resets login rate limits *before* rejecting `SUSPENDED` accounts; `auditLog` passes `workspaceId: null` after recovery provisioning; does not redirect `PLATFORM_ADMIN` to `/admin`; `/login` ignores `?error=session_expired` & `?error=auth_callback_failed`; unvalidated `redirectTo` passed to `router.push`.
3. **Password Recovery (`/forgot-password`, `/auth/callback`, `/reset-password`)**:
   - `forgotPasswordAction` enforces source-bound `RECOVERY_SOURCE_ACCOUNT` + `IP` rate limits and triggers Supabase recovery email with generic anti-enumeration copy. `/auth/callback` exchanges PKCE code for session and sets `oms_last_active`. `resetPasswordAction` updates Supabase password, signs out other devices, refreshes `oms_last_active`, and logs `PASSWORD_RESET_COMPLETED`.
   - **Critical Bug**: [auth/callback/route.ts](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/auth/callback/route.ts#L19) builds `` `${origin}${next}` `` without validating leading `/` (allowing `?next=.evil.com` or `?next=@evil.com` open redirect).
4. **Profile & Password Mutations (`/settings/business`, `/settings/account` — Write Only!)**:
   - `updateBusinessProfileAction` calls `requireWorkspace()`, verifies `ownerId`, updates `Workspace` in PostgreSQL, and logs `BUSINESS_PROFILE_UPDATED`. `updateAccountProfileAction` and `changePasswordAction` call `requireAuth()`, update `User` / Supabase password, sign out other sessions, and audit log.
   - **Critical UX/Data-Loss Defect**: Neither `/settings/business` nor `/settings/account` loads real DB values on render! Opening `/settings/business` always populates `"Surat Merchant Hub"`; saving overwrites real database fields with demo placeholders. `changePasswordAction` never verifies `currentPassword`.
5. **Cron Auth Rate-Limit Cleanup ([cleanup-rate-limits/route.ts](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/api/cron/cleanup-rate-limits/route.ts))**:
   - Properly validates `CRON_SECRET` via `timingSafeEqual` on `Authorization: Bearer` / `x-cron-secret` (`401` confirmed live) and calls `cleanupExpiredRateLimits()`. **Caveat**: [proxy.ts](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/proxy.ts#L143) matcher intercepts `/api/*`, so requests bearing stale Supabase cookies redirect `307 -> /login`.

---

## 6. Detailed Audit of Backend Foundations Not Connected to UI

`packages/database/src/services/index.ts` exports **9 complete domain service modules** (`102` exported domain functions/classes) guarded by capability-verified `WeakSet` contexts (`TenantContext`, `PlatformAdminContext`, and internal-only `SYSTEM_VERIFIED_ACCOUNT`). **Zero** of these modules are called from `apps/web/src/`:

1. **Catalog (`catalog.service.ts`, `16` functions)**: Warehouse init, Product/Variant CRUD & listing, versioned `ProductCostHistory` (`F.7` single active row enforced by partial unique index), and `MarketplaceListing` mapping. *UI Gaps*: No search (`title`/`internalSku`/`barcode`), no archive/delete helpers, no offset pagination/counts, doesn't auto-create zero `InventoryBalance` on variant creation, doesn't join inventory/cost on `listProducts`.
2. **Inventory Ledger (`inventory-ledger.service.ts`, `14` functions)**: Atomic `InventoryMovement` + `InventoryBalance` updates (`ON_HAND`, `DAMAGED`, `RESERVED`, `SAFETY_STOCK`), idempotency recovery (`P2002` + `:safety_stock` companion), opening stock, receipts, manual adjustment, damage correction/write-off, safety stock adjust, non-destructive reconciliation. *UI Gaps*: **No `listInventoryBalances` query** exists for `/inventory`, no date/sourceType/search filters on `listInventoryMovements`.
3. **Inventory Reservations & Shortages (`inventory-reservation.service.ts`, `8` functions)**: Batch/single reservation honoring `safetyStockQty`, zero-stock `InventoryShortage` tracking, FIFO release/consumption/shortage resolution, deadlock-free sorted variant locking. *UI Gaps*: `listVariantShortages` is unbounded (`no take`) and omits joined SKU/Order context.
4. **Orders (`order.service.ts`, `8` functions)**: Transactionally atomic `ingestMarketplaceOrder` & batch ingest (unmapped F.4 lines allowed, F.1 COD matrix, F.10 CSV/Flipkart total variance support, automatic inventory reserve/shortage), post-ingest `mapOrderItemSku`, `updateOrderCodStatus`, `cancelOrder`, `cancelOrderItems` (`F.5`/`F.6`). *UI Gaps*: `listOrders` supports only `{ marketplaceAccountId?, orderStatus?, limit? }` — zero text search, channel/payment/COD/date filtering, pagination cursor/offset, or KPI aggregates.
5. **Shipments (`shipment.service.ts`, `12` functions)**: Pure `computeShipmentInternalStatus` (`§7.6` 14-priority table), `F.8` versioned `readinessVersion`/`readyAt` gate, create/allocate/remove/pack/updateMetadata/markReady/dispatch/reverseDispatch (`F.9` LIFO dispatch reversal). *UI Gaps*: `listShipments` lacks `handoverStatus`/AWB/carrier search & pagination; no unpack (`409 UNPACK_NOT_SUPPORTED`); `updateShipmentMetadata` lacks `idempotencyKey`.
6. **Delivery Custody & RTO (`delivery-event.service.ts`, `12` functions)**: Full `§7.2` per-dispatch custody tracking (`recordCarrierHandover`, `correctCarrierHandover`, `recordCarrierReturnToSeller`, `recordDeliveryConfirmed`, `recordDeliveryFailed`, `recordDeliveryRetryAttempted`, `initiateRto`, `recordRtoReceived`, `correctDeliveryConfirmed`), Decision 1–3 ambiguity fail-closed handling. *UI Gaps*: Only single-shipment lookups (`listDeliveryEventsForShipment` unbounded!); zero workspace-wide RTO/NDR or review-required queues.
7. **Sync Jobs & OAuth Fencing (`sync-job.service.ts`, `12` functions)**: Enqueue with single active-job constraint, `SKIP LOCKED` lease claim, heartbeat, complete/fail with secret redaction, exhausted reaper, 7-step OAuth fencing (`acquireTokenRefreshLock` → `completeTokenRefreshPersistence` → `releaseTokenRefreshLock`). *Critical Gap for Worker*: `claimPendingSyncJobs` ([sync-job.service.ts:520-566](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/packages/database/src/services/sync-job.service.ts#L520-L566)) takes `TenantContext` and filters by a single `workspaceId`, so there is **no cross-tenant worker claim entrypoint** deriving `SYSTEM_VERIFIED_ACCOUNT` per job!
8. **Webhooks (`webhook.service.ts`, `9` fns + `BoundedSnsCertificateCache`)**: Amazon SNS X.509 signature + cert URL SSRF validator + `TopicArn` allowlist, tenant ambiguity isolation (`UNRESOLVED_NO_DEDUP`), `syncEnabled=false` → `IGNORED`, dedup, retry. *Runtime Stubs in `defaultWebhookService`* ([webhook.service.ts:1630-1635](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/packages/database/src/services/webhook.service.ts#L1630-L1635)): `flipkartWebhookContractEnabled: false`, no `directSqsProvenanceVerifier`, no `flipkartSecretResolver`, **no `onProcessResolvedEventInTx` processor**, and `getWebhookEventById`/`listWebhookEvents` return unredacted raw `payloadJson`/`headersJson`.
9. **Platform Admin (`admin.service.ts`, `10` functions)**: Workspace search/detail, owner suspend/reactivate, redacted marketplace account directory + suspension/sync governance, sync job list/cancel/requeue, redacted webhook & audit log readers. *UI Gaps*: Zero Next.js Server Actions (`actions/admin.ts`) or UI wiring; `listBusinessesAdmin` uses leading-wildcard `ILIKE '%...%'` without trigram indexes.

---

## 7. Detailed Audit of Website UI Placeholders & Missing UI

Every operational and admin UI view suffers from systemic structural defects preventing any live seller or admin usage:

- **Hardcoded Identity Chrome Across Authenticated Views**: [AppHeader.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/components/layout/AppHeader.tsx#L73-L158) and [WorkspaceMenu.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/components/layout/WorkspaceMenu.tsx#L28-L31) hardcode `"Merchant Workspace"`, `"Surat Merchant Hub"`, `"ws_surat_01"`, `"Mohit Patel"`, avatar `"MP"`, and a permanent unread `"1 Notice: Workspace Ready"` popover — contradicting `/notifications` (`"No unread notifications at this time"`).
- **Zero-Data List & Static Detail Pages**: `/orders`, `/products`, `/inventory`, `/inventory/movements`, `/fulfilment/picklists`, `/fulfilment/shipments`, `/returns`, `/returns/rto`, `/finance/settlements`, `/finance/reconciliation`, `/integrations/sync-history`, `/admin/businesses`, `/admin/audit-logs` initialize empty arrays (`useState([])`) and render disabled export/action buttons (`Export CSV`, `Generate Manifest`, `Scan Return`, `Run Audit Engine`, `Trigger Sync`, `Suspend Workspace`, `Impersonate Workspace`, `Requeue`, etc.).
- **Broken Shared Filter Bar Across `8` Pages**: [SearchFilterBar.tsx:121](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/components/shared/SearchFilterBar.tsx#L121) only renders the status `<Select>` if **both** `statusOptions` and `onStatusChange` are provided; all `8` pages passing `statusOptions` (`/fulfilment/shipments`, `/returns`, `/returns/rto`, `/finance/settlements`, `/finance/reconciliation`, `/integrations/sync-history`, `/admin/businesses`, `/admin/audit-logs`) omit `onStatusChange`, making status dropdowns vanish completely! All `6` `/reports/*` subpages pass `onSearchChange={() => {}}`.
- **Fake/Non-Schema Modules Present in UI**: `/fulfilment/picklists/*` (renders `"Assigned Staff"` picker despite ADR single-owner rule & zero `Picklist` schema), `/admin/plans`, `/admin/settings`, `/settings/billing/*`, `/returns` (`"Reverse Flow Active"` badge with 0 tables), `/finance/*` (0 tables).
- **Missing Essential UI Flows**: No marketplace OAuth connect flow, no Meesho CSV/XLSX import upload/mapping modal, no manual stock receipt/adjustment/damage modal, no order SKU-mapping UI (`mapOrderItemSku`) or COD verification modal, no shipment creation/allocation/packing/ready-to-dispatch/manifest/AWB workflow, no delivery/RTO event recording UI, no `onStatusChange` filters, and **zero mobile navigation or Sign Out button inside `AdminShell`**.

---

## 8. End-to-End Operational Readiness Assessment (Seller Journey)

| Step | Seller Workflow Step | Website UI Available? | Backend / Service Ready? | Actual Live Usability Today |
|---|---|---|---|---|
| 1 | Register business account & workspace | Yes (`/register`) | Yes (`actions/auth.ts`) | **Works** (Minor GSTIN uppercase & throttling gaps) |
| 2 | Log in, manage profile, reset password | Yes (`/login`, `/forgot-password`, `/reset-password`) | Yes | **Works**, except `/settings/business` & `/settings/account` overwrite DB with hardcoded demo defaults if saved without editing |
| 3 | Configure GSTIN, warehouse address, settings | UI broken (`/settings/business`) | DB/Action only (no Warehouse UI) | **Broken/Unsafe** (hardcoded `"Surat Merchant Hub"`; auto-warehouse only internal) |
| 4 | Connect Amazon / Flipkart / Meesho credentials | Shell only (`/integrations/[channel]`, disabled) | `sync-job.service` only (`0` encryption/vault/CRUD) | **Blocked** (`No` vault, `No` OAuth connect, `No` CRUD) |
| 5 | Create Master Products, SKUs & purchase costs | Shell only (`/products/new`, disabled) | Yes (`catalog.service`) | **Blocked** (Not wired to UI) |
| 6 | Map marketplace SKUs / listings to variants | Fake detail page (`/products/[id]`) | Yes (`upsertMarketplaceListing`, `mapMarketplaceListing`) | **Blocked** (Not wired to UI) |
| 7 | Enter opening stock & stock receipts | No UI (`0` modals) | Yes (`inventory-ledger.service`) | **Blocked** (No UI or API action) |
| 8 | View live stock ledger (`ON_HAND`, `RESERVED`, `DAMAGED`, `ATS`) | Shell only (`/inventory`) | Partial (`listInventoryBalances` missing!) | **Blocked** |
| 9 | Automatic webhook / cron order ingestion | Shell only (`/integrations/sync-history`) | Partial (queue/SNS verify exist; **0 workers, 0 webhook routes, 0 SP-API/Flipkart HTTP clients**) | **Blocked** |
| 10 | Upload Meesho CSV/XLSX orders | **Completely Missing** (`Export CSV` disabled) | JSON ingest only (**0 CSV/XLSX parsers**) | **Blocked** |
| 11 | Map unmapped order line SKUs & verify COD | **Missing** (`Confirm Order` disabled on `/orders/[id]`) | Yes (`mapOrderItemSku`, `updateOrderCodStatus`) | **Blocked** |
| 12 | Cancel order or items (auto-release/resolve stock) | **Missing** | Yes (`cancelOrder`, `cancelOrderItems`) | **Blocked** |
| 13 | Create shipment, allocate, pack & mark ready (`F.8`) | Fake `/fulfilment/picklists` & empty `/fulfilment/shipments` | Yes (`shipment.service`) | **Blocked** |
| 14 | Dispatch shipment, print AWB/label, track handover | **Missing** (`Reprint Label` disabled) | Backend dispatch ledger (`0` carrier label/AWB generators) | **Blocked** |
| 15 | Record NDR / failed delivery / RTO & delivery corrections | Shell only (`/returns/rto`, disabled) | Yes (`delivery-event.service`, single-shipment only) | **Blocked** |
| 16 | Process Customer Returns, QC grading & restock | Shell only (`/returns*`) | **No backend / No DB models** (Phase 3.5) | **Blocked** |
| 17 | Reconcile settlements, GST fees & bank payouts | Shell only (`/finance/*`) | **No backend / No DB models** (Phase 3.6) | **Blocked** |
| 18 | Monitor P&L/inventory reports & billing quotas | Shell only (`/reports/*`, `/settings/billing`) | **No backend / No DB models** (Phase 3.7+) | **Blocked** |

**Verdict**: **A real Indian D2C seller cannot operate a single day of commerce on this website.**

---

## 9. Marketplace Integration Readiness Audit

### 9.1 Amazon India (`AMAZON`)
- **Implemented**: Prisma `Channel.AMAZON` + marketplace models; `amazonSnsEnvelopeSchema`; battle-tested SNS X.509 RSA signature verification + `SigningCertURL` SSRF/region/path validation + 64-entry/1h PEM cache + `TopicArn` allowlist (`webhook.service.ts`); `UNRESOLVED_NO_DEDUP` isolation; `DIRECT_SQS` fail-closed hook (`403 DIRECT_SQS_PROVENANCE_UNVERIFIED` until verifier wired).
- **Missing**: AES-256-GCM/KMS credential vault (Phase 3.3); LWA OAuth 2.0 handshake/token refresh HTTP client; Next.js `/api/webhooks/amazon` SNS endpoint (`SubscriptionConfirmation` + `Notification`); SQS poller (`@aws-sdk/client-sqs`); `onProcessResolvedEventInTx` domain router; live Amazon SP-API client (`sellingpartnerapi-eu.amazon.com`), `x-amzn-RateLimit-Limit` throttling, RDT/Restricted Data Token compliance, Returns & Settlements (Phase 3.7).

### 9.2 Flipkart (`FLIPKART`)
- **Implemented**: Prisma `Channel.FLIPKART`; dormant HMAC-SHA256 webhook verifier (`verifyHmacSha256Signature` + `x-flipkart-signature`) and seller extraction inside `webhook.service.ts`, currently hard-disabled in `defaultWebhookService` (`flipkartWebhookContractEnabled: false` -> `503 FLIPKART_WEBHOOK_ADAPTER_UNAVAILABLE`).
- **Missing**: AES-256-GCM/KMS vault (Phase 3.3); Flipkart Seller API v3 OAuth client & live endpoints (`orders`, `listings`, `inventory`, `shipments`/labels/manifests); verified Flipkart RPS quota policy (`UNVERIFIED` in Phase 3.1 §13); Next.js `/api/webhooks/flipkart` HTTP route + `flipkartSecretResolver` + verified live signing spec; background worker runner (Phase 3.4).

### 9.3 Meesho (`MEESHO`)
- **Implemented**: Prisma `Channel.MEESHO`, `CSV_XLSX_IMPORT` enum accepted by `ingestMarketplaceOrder`/`ingestMarketplaceOrdersBatch` (unit/PG-tested on pre-built JSON); webhook ingestion explicitly rejected (`400 UNSUPPORTED_WEBHOOK_CHANNEL`).
- **Missing**: **Actual CSV/XLSX file parser** (`papaparse`, `csv-parse`, `xlsx`, or `exceljs` — 0 installed), upload UI & API/action route, Meesho sub-order export template validator/mapper & row-level error reporter (Phase 3.4); official Meesho API/OAuth/webhook remain externally unverified.

---

## 10. Multi-Tenant Security, Auth, Access Control & Compliance Audit

### Verified Strengths
- Capability-verified `WeakSet` branded contexts (`TenantContext`, `PlatformAdminContext`, unexported `SYSTEM_VERIFIED_ACCOUNT`) across `@oms/database/server-auth` and all 9 service modules; composite FKs `(workspaceId, parentId) ON DELETE RESTRICT` enforcing database-level tenant isolation; strict `appendTransactionalAuditEvent` with circular-reference/Decimal guards & recursive array key redaction; fail-closed cron secret validation; fail-closed webhook SSRF & multi-seller isolation.

### Confirmed Security Vulnerabilities & Gaps
1. **Unauthenticated `/` Dashboard (`CRITICAL`)**: `/` is omitted from `isProtectedPage` ([proxy.ts:55-68](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/proxy.ts#L55-L68)) and [app/page.tsx](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/page.tsx) runs no `requireWorkspace()` check — confirmed live (`HTTP 200`, 71,853 bytes rendered unauthenticated).
2. **`?preview=true` Dev Auth Bypass & Missing Page Guards (`HIGH`)**: `proxy.ts:70-72, 117` skips auth redirect in `NODE_ENV=development` when `?preview=true` is passed (confirmed `/orders?preview=true` `HTTP 200`), and **no Business Owner page/layout** enforces `requireWorkspace()`. If `proxy.ts` is misconfigured/bypassed or `PLATFORM_ADMIN` / `SUSPENDED` navigates to Business Owner pages, the UI shell still renders. (`/admin/*` is saved at layout entry by [admin/layout.tsx:20](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/admin/layout.tsx#L20) `HTTP 307 -> /login`, though sibling admin pages lack independent checks.)
3. **Open Redirect Vectors (`HIGH`)**:
   - [auth/callback/route.ts:19](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/auth/callback/route.ts#L19): `NextResponse.redirect(\`${origin}${next}\`)` lacks single-leading-`/` validation (`?next=.evil.com` or `?next=@evil.com` redirects externally).
   - [login/page.tsx:46](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/login/page.tsx#L46): unvalidated `redirectTo` passed to `router.push`.
4. **Password Change Without Current Password (`MEDIUM`)**: `changePasswordAction` ([account.ts:76-129](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/actions/account.ts#L76-L129)) ignores `currentPassword` verification and fails to refresh `oms_last_active`.
5. **Registration & Login Throttle Edge Gaps (`MEDIUM`)**: `registerAction` has no rate limit and propagates existing-email signup errors; `actions/auth.ts:141, 289` fall back to `"127.0.0.1"` instead of `"unknown_source"` if `headers()` throws; `loginAction` resets cooldown counters before rejecting `SUSPENDED` users.
6. **Non-Constant-Time Cookie Signature in Edge `inactivity.ts` (`LOW–MEDIUM`)**: [inactivity.ts:136](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/lib/auth/inactivity.ts#L136) compares HMAC hex with `!==` (unlike `tenant-context.ts:340` `timingSafeEqual`).
7. **Zero HTTP Security Headers / CSP / CORS (`MEDIUM–HIGH`)**: [next.config.ts](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/next.config.ts) sets no `CSP`, `HSTS`, `X-Frame-Options`, `X-Content-Type-Options`, or `Referrer-Policy`.
8. **Redaction & Raw Return Gaps (`MEDIUM`)**:
   - [audit.ts:19-47](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/packages/database/src/audit.ts#L19-L47) omits `encryptedpayload`, `credentials`, `clientsecret`, etc., and **skips objects nested inside arrays**.
   - [sync-job.service.ts:122](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/packages/database/src/services/sync-job.service.ts#L122) regex misses `x-api-key`/`cookie`/`signature`; [webhook.service.ts:1650-1699](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/packages/database/src/services/webhook.service.ts#L1650-L1699) returns raw `payloadJson`/`headersJson` on tenant reads.
9. **CLI Admin Script Ordering Defect (`MEDIUM`)**: [provision-platform-admin.ts:81-134](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/packages/database/src/scripts/provision-platform-admin.ts#L81-L134) updates Supabase password and `user_metadata.role = "PLATFORM_ADMIN"` *before* verifying the target user isn't an existing `BUSINESS_OWNER`.
10. **PII / Encryption / DPDP Compliance Not Ready (`P0` before Connectors)**: `MarketplaceCredential.encryptedPayload` has no AES-256-GCM/KMS crypto yet; `Order.customerName`/`customerPhone`/`shippingAddressJson` are stored unencrypted/unmasked (`Amazon` SP-API RDT/DPP compliance and Indian DPDP retention/erasure workflows are unbuilt).

---

## 11. Database, Schema, Migrations & Performance Audit

- **Schema & Migrations (`schema.prisma`, `4` migrations)**: Solid relational integrity with `22` models, `17` enums, `29` `ON DELETE RESTRICT` composite FKs, `52 + 3` `CHECK` constraints, `6` partial unique indexes, and `1` functional partial index (`AuditLog_delivery_target_idx`). **Zero destructive DDL.**
- **Indexing & Query Gaps Identified**:
  1. **Redundant B-tree indexes** duplicating `@unique` columns: `User_authUserId_idx`, `User_email_idx`, `Workspace_ownerId_idx`, `AuthRateLimit_bucketKey_idx`.
  2. **Missing hot composite indexes**: `Order (workspaceId, marketplaceAccountId, orderedAt)`, `ProductVariant (workspaceId, isActive, createdAt)`, `OrderItem (workspaceId, orderId)`, `ShipmentItem (workspaceId, shipmentId)`, `AuditLog (workspaceId, action, createdAt)` / `(resource, createdAt)`, and `pg_trgm` GIN indexes for admin/owner `ILIKE '%...%'` text search.
  3. **Unbounded Queries (`no take`)**: `listVariantCostHistory` (`catalog.service.ts:625`), `listOrderItemReservations` (`inventory-reservation.service.ts:2996`), `listVariantShortages` (`3026`), and `listDeliveryEventsForShipment` (`delivery-event.service.ts:1746`). All tenant `list*` services lack cursor/offset pagination and total `count`.
  4. **N+1 / Lock-Duration Overhead**: `ensureAndLockInventoryBalancesInTx` runs per-variant `INSERT ... ON CONFLICT DO NOTHING` loops; `ingestMarketplaceOrdersBatch` opens sequential per-order transactions; `claimPendingSyncJobs` creates `AuditLog` rows sequentially inside the tx; `inventory-ledger` / `inventory-reservation` perform extra preflight read-only transactions before `withSerializableRetry`.
  5. **Serializable Naming vs Reality**: `withSerializableRetry` catches `P2034`/`40001`/`40P01`, yet zero `prisma.$transaction` calls specify `isolationLevel: Serializable` — concurrency relies on PostgreSQL `READ COMMITTED` + explicit `FOR UPDATE` / `SKIP LOCKED`.
  6. **Rate-Limit ORM vs SQL Parity Drift ([rate-limit.ts:141-169, 472-481, 652-667](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/packages/database/src/rate-limit.ts#L141-L169))**: ORM fallback skips `cooldownCount: 0` reset on expired windows; `checkRateLimit` returns stale `remainingAttempts` on expired unblocked windows; `ATOMIC_UPSERT_SQL` extends active cooldowns when `attempts + 1 >= MAX_ATTEMPTS`; `isValidIp` accepts `"localhost"` and malformed IPv6 like `"1234:"` while rejecting `"2001:db8::1:2:3"`.

---

## 12. Dependencies, Configuration & Deployment Readiness Audit

- **Security Advisory Observed During Live Audit (`Next.js 16.4.4`)**: Launching `@oms/web` dev server (`next dev --port 3002`) triggered Next.js's built-in security advisory check (`Reference: https://registry.npmjs.org/-/npm/v1/security/advisories/bulk`):
  > *"Your version of Next.js is affected by a known security vulnerability. **We strongly recommend you upgrade Next.js.** ... `next upgrade --agent=security --internal-nudge-id=52c3257e-4c85-45bd-99e0-bdee571314b2`"*
  *(Not executed in this read-only audit; upgrade decision deferred to Product Owner.)*
- **Package & Monorepo Hygiene Defects**:
  - [apps/web/package.json](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/package.json): unused `"yup": "^1.6.1"`, `"shadcn": "^4.23.0"` in runtime `dependencies` instead of `devDependencies`, `"next-themes": "^0.4.6"` used in `sonner.tsx` without `<ThemeProvider>` in `layout.tsx`, and third-party `"cn": "^0.5.2"` re-exported instead of standard `clsx` + `tailwind-merge`.
  - [packages/database/package.json](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/packages/database/package.json): imports `@supabase/supabase-js` (`provision-platform-admin.ts:1`), `yup` (`errors.ts:2`), and `eslint` without declaring them in its own `package.json` (relies on workspace hoisting from `@oms/web`).
- **Deployment / Runtime Configuration Gaps**:
  - `turbo.json` tracks `$TURBO_DEFAULT$` and package `.env*` rather than repo-root `.env` (`globalEnv`/`globalDependencies` unset).
  - `.env.example` documents `?pgbouncer=true` on port `6543` without serverless `connection_limit=1` / `pool_timeout` guidance.
  - `proxy.ts:21-24` falls back silently to `"https://placeholder.supabase.co"` if Supabase env vars are missing; `actions/auth.ts:320` falls back to `"http://localhost:3002"` if `NEXT_PUBLIC_SITE_URL` is missing.
  - **Missing Infrastructure**: Zero `/api/health` readiness endpoint, zero `/api/webhooks/*` HTTP routes, zero Sentry/OpenTelemetry structured error tracking, zero background worker runtime/container setup.

---

## 13. Test Coverage, Verification Evidence & Quality Audit

*(Execution boundary note: Zero code/test files changed since Phase 3.2 closure baseline; live PostgreSQL/unit suites are reported with exact Phase 3.2 closure results (`REPORTED PASSED`), while live SSR HTTP GET probes ran directly in this audit (`PASSED`). Chrome DevTools browser walkthrough failed to connect due to missing `DevToolsActivePort` (`NOT VERIFIED`).)*

### 13.1 Exact Automated Suite Breakdown

- **Unit Tests (`packages/shared/tests/unit/`, `12` files)**: **203** `node --test` items (**173** leaf cases + **30** outer wrappers), **`0` skips**:
  - Domain Batches 1–7 (`batch1-context-and-audit`: `11` items / `9` leaves; `batch1-idempotency-retry-decimals`: `16`/`12`; `batch2-schema-and-audit`: `9`/`6`; `batch3-catalog-ledger-reservations`: `18`/`14`; `batch4-orders-shipments`: `17`/`12`; `batch5-delivery-events`: `11`/`8`; `batch6-sync-webhooks-admin`: `20`/`16`; `batch7-closure`: `4`/`3`) + `safety-guard`: `24`/`23`.
  - Phase 2 Auth/Throttle (`phase2-auth`: `19`/`16`; `rate-limit`: `31`/`31`; `tenant-isolation`: `23`/`23`) — **Partial Mirage**: `rate-limit.test.mjs` tests `rate-limit-core.mjs` (not `dist/rate-limit.js`), and `phase2-auth`/`tenant-isolation` test inline mirror functions rather than real `@oms/web` Server Actions/guards.
- **Live PostgreSQL Integration (`packages/shared/tests/integration/`, `8` files)**: **78** `node --test` items (**70** leaf scenarios + **8** wrappers), guarded by `safety-guard.mjs` (`OMS_RUN_LIVE_INTEGRATION_TESTS=true`, dev ref `bohmjazeyjtjklmvzqko`):
  - Domain (`batch2-db-constraints`: `5`/`4`; `batch3-services`: `5`/`4`; `batch4-services`: `5`/`4`; `batch5-services`: `9`/`8`; `batch6-services`: `9`/`8`; `batch7-closure`: `6`/`5`) + Auth (`app-flow-verification`: `11`/`10` — **incompatibility bug**: local helper emits 2-part `${ts}.${sig}` cookie instead of real 3-part `${ts}.${uid}.${sig}`; `live-integration`: `28`/`27` — imports `rate-limit-core.mjs`).

### 13.2 Verification Evidence Table (Strict Taxonomy)

| Check / Layer | Scope & Evidence | Verdict |
|---|---|---|
| Schema / Typecheck / Lint / Build | `db:validate`, `db:migrate:status` (`4/4`), `typecheck` (`3/3`), `lint` (`0` errors, `9` warnings in `rate-limit.ts`), `build` (`3/3`) | **REPORTED PASSED** |
| Offline Unit Suite (`npm test`) | `12` files (`203/203` `node --test` items, `173` leaves) on unchanged codebase | **REPORTED PASSED** |
| Sequential Live PG Integration (`run-integration-tests.mjs --fail-fast`) | `8` files (`78/78` `node --test` items, `70` leaves) on `bohmjazeyjtjklmvzqko`, `0` residual rows across 19 domain tables | **REPORTED PASSED** |
| Read-Only Local SSR HTTP Walkthrough (`http://localhost:3002`, `14` URLs) | Verified directly via `Invoke-WebRequest` before clean server stop: `/login` `200`, `/register` `200` (`MohitPatel`), `/forgot-password` `200`, **`/` `200` (`SuratMerchantHub` unauth leak!)**, `/orders` `307 -> /login?redirectTo=%2Forders`, `/orders?preview=true` `200`, `/admin?preview=true` `307 -> /login`, `/api/cron/cleanup-rate-limits` `401` | **PASSED** (HTTP/SSR GET probes only) |
| Live Next.js Auth/Settings Server Actions, Cron Execution & Proxy Guards | Zero integration/HTTP tests call `actions/auth.ts`, `actions/account.ts`, `actions/business.ts`, `/auth/callback`, or `CRON_SECRET` POST end-to-end | **NOT VERIFIED** |
| Interactive Chrome Browser Rendering / JS Hydration / Forms E2E | `browser` subagent blocked on `mcp_chrome_devtools_list_pages` (`ENOENT ... DevToolsActivePort`); `0` Playwright/Cypress tests exist | **NOT VERIFIED** |
| External Marketplace HTTP APIs, OAuth Refresh, SNS Fetch & CSV Upload | `fetchSigningCertificatePem` mocked in tests; Flipkart disabled; Meesho CSV parser absent; F.8 backfill ran against `0` existing `Shipment` rows | **NOT VERIFIED** |

---

## 14. Technical Debt, Bugs, Dead Code & Mismatches

1. **Duplicate Auth/Rate-Limit Implementations**: `rate-limit.ts` (`933` lines) vs `rate-limit-core.mjs` (`822` lines) with ORM vs SQL drift (`cooldownCount`, window `<`/`<=`); `inactivity.ts` Web Crypto copy vs `tenant-context.ts` Node crypto copy; mirror guards in `phase2-auth.test.mjs`, `tenant-isolation.test.mjs`, `app-flow-verification.test.mjs` (`2`-part cookie mismatch).
2. **Global Accessibility Regression**: [globals.css:177-179](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/apps/web/src/app/globals.css#L177-L179) sets `*:focus-visible { outline: none; }`, wiping keyboard focus indicators app-wide. Additional A11y bugs: clickable `<div>` items in `GlobalSearchDialog.tsx` (`also exposes /admin route to Business Owners`), missing `<label htmlFor>` on `/integrations/[channel]`, unkeyboardable collapsed tooltip wrappers (`AppSidebar`, `AdminSidebar`), custom `<button>` tabs without `role="tab"`, duplicate `<Toaster />` (`layout.tsx` + `AppShell`/`AdminShell`), `AdminShell` missing mobile nav + Sign Out.
3. **Literal Entity & Component Bugs**: `/reports/profitability/page.tsx:82` renders `"P&amp;L Engine Active"` literally (`&amp;`); `SearchFilterBar.tsx:121` hides `statusOptions` across `8` pages; `fulfilment/shipments/page.tsx:50` links to `/fulfilment/shipments/${item.awbNumber}` instead of `id`; `inventory/page.tsx:58` links to `/products/${item.id}`; `StatCard.tsx:78-80` renders `trend="neutral"` in green.
4. **Severe Enum & Field Mismatches vs `schema.prisma`**:
   - `OrderStatus`: UI misses `PROCESSING`, uses lowercase.
   - `ShipmentInternalStatus`: UI (`manifested`, `out_for_delivery`, `rto_initiated`, `ndr_raised`, `ATTEMPT_FAILED`, `RECEIVED_AT_WH`) shares almost nothing with schema's 15 lifecycle states (`PENDING`..`READY_TO_DISPATCH`..`MIXED_DELIVERED_AND_RTO`).
   - `SyncJobType`: UI (`ORDER_INGESTION`, `INVENTORY_BROADCAST`, `SETTLEMENT_IMPORT`, `PRICE_CATALOG_SYNC`) matches `0 / 5` schema enum values (`ORDER_SYNC`, `INVENTORY_PUSH`, `LISTING_SYNC`, `SHIPMENT_SYNC`, `TOKEN_REFRESH`).
   - `SyncJobStatus`: UI uses `SUCCESS`, `THROTTLED` instead of `QUEUED`, `COMPLETED`, `CANCELLED`.
   - `MovementSourceType`: UI uses `INBOUND`, `DISPATCH`, `ADJUSTMENT` instead of `13` ledger source types + `stockBucket` + `damagedQty`.
   - Phantom fields: `sellingPrice`, `lowStockThreshold`, `Product` L/W/H, `binLocation`, `Workspace.slug`/`planTier`/`PAN`, `AuditLog.severity`/`result`.
5. **Dead Code / Unused Exports**: `apps/web/src/lib/supabase/client.ts`, `lib/supabase/admin.ts`, `shared/SectionHeading.tsx`, `ui/{breadcrumb,pagination,radio-group,switch,table,textarea}.tsx`, duplicate `components/layout/{PageHeader,ContentContainer}.tsx`, dead `proxy.ts` prefixes (`/shipping`, `/settlements`).

---

## 15. Critical Product Gaps & Launch Blockers

| Priority | Blocker / Gap | Impact |
|---|---|---|
| **P0 (Security & Integrity)** | Unprotected `/` dashboard, `?preview=true` dev bypass + zero Business Owner SSR page guards, `/auth/callback` & `/login` open redirects, `/settings/*` overwriting real DB rows with `"Surat Merchant Hub"`/`"Mohit Patel"`, missing `currentPassword` verification, zero HTTP security headers/CSP | Unauthorized access, phishing redirects, silent tenant profile corruption |
| **P0 (Phase 3.3 Foundation)** | Zero KMS/AES-256-GCM encryption for `MarketplaceCredential`, zero cross-tenant `SyncJobService` worker claim/runner, zero OAuth refresh HTTP orchestration, zero `/api/webhooks/*` ingress routes + downstream `onProcessResolvedEventInTx` router | Impossible to securely store credentials, receive marketplace events, or execute sync jobs |
| **P0 (Core Seller Operations UI)** | `0 / 9` `@oms/database` service modules wired to `apps/web`; missing `listInventoryBalances` + order/shipment/RTO search/pagination queries; zero operational CRUD/workflows across Catalog, Inventory, Orders, Fulfilment, and Admin | Website cannot perform any OMS workflow |
| **P1 (Channel Execution MVP)** | Flipkart v3 HTTP adapters + verified rate-limit/webhook specs; Meesho CSV/XLSX parser/uploader/template mapper; carrier label/AWB/manifest workflow | No live marketplace orders, stock sync, or dispatch operations |
| **P1 (Operational Polish & Test)** | Fix `globals.css` focus outlines, `SearchFilterBar` `onStatusChange`, all enum/schema UI mismatches, `rate-limit-core.mjs` retirement, Next.js `16.4.4` security upgrade, `/api/health`, Sentry/telemetry, Next.js Server Action & Playwright E2E tests | Accessibility failure, UI regressions, untested HTTP boundary |
| **P2 (Post-Ops Extensions)** | Phase 3.5 Customer Returns/QC/Refund schema + services + UI; Phase 3.6 Settlements/Bank Reconciliation schema + parsers + UI | Complete post-delivery & financial loop for sellers |
| **P3 (Scale & Enterprise)** | Phase 3.7 Amazon SP-API (post-RDT/DPP approval) + BI reports + SQS/BullMQ/worker scaling, Admin plans & multi-staff/RBAC (`>1:1` post-MVP) | High-volume multi-channel & SaaS monetization scale |

---

## 16. Target MVP vs. Full SaaS OMS Scope

- **Sellable Practical MVP (Phase 3.3 + Phase 3.4 Complete)**:
  1. Hardened Auth/Settings/Shell (no demo data, real DB hydration, guarded routes, security headers, Next.js security patch).
  2. Encrypted Marketplace Credential Vault (`AES-256-GCM`), `/integrations/*` connection & sync monitor UI, secured cron/worker `SKIP LOCKED` runner, Amazon SNS/Flipkart webhook ingress routes.
  3. **Live Flipkart Seller API v3** integration (OAuth, orders, listings, inventory push, dispatch/labels) **AND Meesho CSV/XLSX Order/Returns/Catalog Import** (solving immediate multi-channel Indian D2C usage without blocking on unverified Meesho APIs).
  4. Fully wired Business Owner UI (`/`, `/products/*`, `/inventory/*`, `/orders/*`, `/fulfilment/shipments/*`, `/returns/rto`, `/integrations/*`, `/settings/*`) + Platform Admin Governance UI (`/admin/*`) + Playwright/HTTP E2E suite.
- **Full Multi-Channel SaaS OMS (Phases 3.5–3.7+)**:
  - Phase 3.5 Customer Returns / QC Inspection / Disposition & Refunds; Phase 3.6 Settlement Ledger & 3-Way Bank Reconciliation + GST Reports; Phase 3.7 Amazon India SP-API (post-RDT/DPP legal/security compliance), analytics reports, Redis/BullMQ or SQS horizontal workers, notification inbox, and SaaS billing/subscriptions.

---

## 17. Recommended Future Development Roadmap

*(Preserves frozen Phase 3.1/3.2 foundation and aligns directly with [UpcomingFeature.md](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/UpcomingFeature.md) & [PHASE_3_1 §17](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/docs/PHASE_3_1_OMS_RND_AND_DOMAIN_SPECIFICATION.md#L566-L576).)*

### Phase 3.2.1 / Pre-3.3 Hardening Gate (Targeted Hygiene & Bug Closure — ~1 week)
- **Goal**: Eliminate confirmed Phase 2/UI security & parity defects before exposing credential entry UIs.
- **Why here**: Connecting credential forms onto an unprotected `/`, open-redirect `/auth/callback`, or demo-overwriting `/settings/*` creates avoidable security & data-loss risks.
- **Prerequisites**: Frozen Phase 3.2 baseline.
- **Decisions required**: Next.js upgrade target (`>=` patched 16.x); keep or disable `?preview=true` behind explicit env flag; remove/reconcile fake `"Enforced (RLS)"` badge & `/fulfilment/picklists` copy.
- **Database/schema changes**: None (`0` migrations; optionally schedule redundant index drop later).
- **Backend work**: Fix `/auth/callback` & `/login` open redirects; add `registerAction` rate limit & `"unknown_source"` fallback; verify `currentPassword` in `changePasswordAction`; add `timingSafeEqual` in `inactivity.ts`; fix `provision-platform-admin.ts` guard order; retire `rate-limit-core.mjs` + fix ORM/SQL cooldown/IPv6 drift; exclude `/api/*` from `proxy.ts` stale-cookie redirect; protect `/`, `/reset-password`; add HTTP security headers/CSP & `/api/health`.
- **Frontend/UI work**: Hydrate real `User`/`Workspace` into `AppShell`, `AppHeader`, `WorkspaceMenu`, `/settings/business`, `/settings/account`; remove `"Surat Merchant Hub"`/`"Mohit Patel"`; restore `:focus-visible` outlines; fix `SearchFilterBar` status select, `profitability` `&amp;`, `GlobalSearchDialog` admin leak & `AdminShell` mobile/logout UX.
- **External integrations / infra**: Upgrade Next.js cleanly.
- **Verification gate**: All `203` unit + `78` integration tests (`rate-limit.test.mjs` moved to `dist/rate-limit.js`) + new HTTP tests for Server Actions, `/api/cron/cleanup-rate-limits`, `/auth/callback`, and `/api/health`.
- **Definition of done**: Unauthenticated GET to `/` redirects `307 -> /login`; real logged-in seller loads/edits profile cleanly; `rate-limit-core.mjs` deleted/aliased cleanly.

---

### Phase 3.3 — Connection & Credential Security Foundation
- **Goal**: Build AES-256-GCM / KMS credential vault, cross-tenant `SyncJobService` worker runner, secured cron/webhook HTTP ingress, account CRUD, and live `/integrations/*` + `/admin/jobs` & `/admin/marketplaces` UIs.
- **Why here**: Every channel adapter depends on encrypted credential storage, OAuth token refresh orchestration, and job execution infrastructure.
- **Prerequisites**: Pre-3.3 hardening gate passed; Phase 3.3 Implementation Plan authored and PO-approved.
- **Architecture / domain / security decisions required**:
  1. Key management strategy (`Envelope Encryption` KMS vs versioned master env KEK with rotation runbook).
  2. Production worker topology (serverless `/api/cron/sync-tick` secured by `CRON_SECRET` vs standalone long-running Node worker process in `apps/worker`).
  3. Cross-tenant job claim contract: add unexported/internal worker claim entrypoint deriving `SYSTEM_VERIFIED_ACCOUNT` per claimed row rather than tenant-scoped `claimPendingSyncJobs`.
  4. Amazon SP-API LWA App registration & SNS `TopicArn` subscription confirmation flow; Flipkart webhook signing specification (`x-flipkart-signature`) verification & `flipkartSecretResolver` contract.
  5. Redaction on tenant `getWebhookEventById`/`listWebhookEvents`.
- **Database/schema changes**: Additive only if needed (e.g., `MarketplaceAccount.tokenExpiresAt` / key rotation audit metadata; optional indexes if cron queries need them; avoid breaking Batches 1–7 contracts).
- **Backend work**: `@oms/database` `crypto` vault module (`encryptCredentialPayload`, `decryptCredentialPayload`, `rotateCredentialKeyVersion`); `MarketplaceAccount` CRUD service (`connect`, `list`, `toggleSync`, `disconnect`) + UI-ready paginated queries; global `SKIP LOCKED` worker claim + dispatcher + LWA OAuth token refresh runner using 7-step OAuth fencing; Next.js `/api/webhooks/amazon` & `/api/webhooks/flipkart` HTTP route handlers + `directSqsProvenanceVerifier` if SQS used; redact `webhook.service` tenant queries.
- **Frontend/UI work**: Wire `/integrations`, `/integrations/[channel]`, `/integrations/sync-history`, `/admin/marketplaces`, `/admin/jobs` to real DB & Server Actions; align `SyncJobType`/`SyncJobStatus` enums.
- **External integrations / infra**: Secret key env provisioning (`CREDENTIALS_MASTER_KEY` / KMS), webhook TLS endpoints, scheduled cron trigger.
- **Testing & E2E verification gate**: Unit tests for encrypt/decrypt/AAD binding (`workspaceId + marketplaceAccountId + keyVersion`), tamper failure, key rotation; live PG tests for multi-tenant worker claims & OAuth token rotation; real local HTTP server SNS/HMAC webhook ingestion tests (`SubscriptionConfirmation` + `Notification`); Playwright E2E for `/integrations/*`.
- **Definition of done**: Seller can store masked/encrypted credentials, trigger/inspect sync jobs, view live `WebhookEvent` & `MarketplaceSyncJob` timelines without exposing plaintext secrets anywhere in logs, UI, or API responses.

---

### Phase 3.4 — Flipkart Seller API v3 Adapter, Meesho CSV/XLSX & Core Operational Workflows
- **Goal**: Make the core OMS genuinely usable end-to-end for Indian sellers via live **Flipkart** API + **Meesho CSV/XLSX** import and fully wired **Catalog, Inventory, Orders, Fulfilment, RTO & Admin** UIs.
- **Why here**: [PHASE_3_1 §13](file:///c:/Users/hp/OneDrive/Desktop/Mohit/oms/docs/PHASE_3_1_OMS_RND_AND_DOMAIN_SPECIFICATION.md#L440-L465) selects Flipkart API + Meesho CSV/XLSX first because Flipkart has public v3 REST docs (subject to RPS verification) while Amazon SP-API requires RDT/DPP security approval and Meesho lacks verified official third-party APIs.
- **Prerequisites**: Phase 3.3 accepted (vault + worker runner + webhook ingress operational).
- **Architecture / domain / security decisions required**:
  1. Verified Flipkart Seller API v3 RPS rate limits & `429` retry/token-bucket policy.
  2. Exact Meesho Seller Panel CSV/XLSX column mapping schema & Excel formula-injection sanitization rule.
  3. Resolution for `/fulfilment/picklists`: convert UI to `Shipment` wave-packing batches on `Shipment` / `ShipmentItem` or defer Picklist table explicitly.
  4. Additional `OrderStatus` display/projection rules (confirming how `Shipment` states roll up onto `Order` list views without violating F.5).
  5. PDF/thermal AWB/label & manifest storage strategy (Flipkart API stream / S3/Supabase Storage).
- **Database/schema changes**: Missing composite/pagination indexes (`Order`, `ProductVariant`, `OrderItem`, `ShipmentItem`, `AuditLog` + `pg_trgm`); drop redundant Phase 2 indexes if desired; optional Meesho import batch tracking metadata (`AuditLog`/job payload).
- **Backend work**: Service query extensions (`listInventoryBalances`, search/filter/cursor pagination & dashboard aggregates across Catalog, Orders, Shipments, Delivery/RTO); `FlipkartAdapter` (OAuth, order sync → `ingestMarketplaceOrdersBatch`, inventory push, listing sync, dispatch/label/manifest `SHIPMENT_SYNC`); `onProcessResolvedEventInTx` webhook domain handlers; Meesho CSV/XLSX parser (`xlsx`/`csv-parse`) + batch upload Server Action; wire `admin.service.ts` Server Actions.
- **Frontend/UI work**: Full interactive wiring for `/`, `/products/*`, `/inventory/*`, `/orders/*`, `/fulfilment/shipments/*`, `/returns/rto`, `/admin/businesses/*`, `/admin/audit-logs`, eliminating all mismatched enums (`Channel`, `OrderStatus`, `ShipmentInternalStatus`, `MovementSourceType`).
- **External integrations / infra**: Flipkart Sandbox/Production Seller credentials, object storage for shipping labels/manifests, file upload size/MIME limits.
- **Testing & E2E verification gate**: Recorded HTTP contract tests (Mock/Sandbox Flipkart v3 & 429 throttle), malformed CSV/XLSX & formula-injection tests, real Playwright E2E full seller journey (Product → Stock → Flipkart/Meesho Order → Pack → Dispatch → Handover/Delivery/RTO → Admin inspect).
- **Definition of done**: A seller can onboard, create SKUs, import stock, sync real/sandbox Flipkart orders + upload Meesho CSV/XLSX orders, reserve/pack/dispatch shipments, track delivery/RTO custody, and reconcile stock on the website.

---

### Phase 3.5 — Customer Returns, QC Inspection & Reverse Inventory Disposition
- **Goal**: Implement customer return tracking, warehouse QC grading (`restocked` / `damaged` / `rejected`), SPF/dispute claims, and reverse inventory movements.
- **Why here**: Completes the physical post-delivery lifecycle once forward orders & shipments are running live.
- **Prerequisites**: Phase 3.4 operational workflows complete.
- **Decisions required**: Return auto-creation rules from marketplace feeds vs manual scan; partial QC reversal bounds; cost attribution linkage to `ReturnInspection.costAllocationsJson`.
- **Database/schema changes**: Add the 4 frozen `PHASE_3_1` Return models (`ReturnRequest`, `ReturnItem`, `ReturnInspection`, `RefundTransaction`), partial unique indexes (`externalReturnId`, `externalRefundId`), `CHECK` constraints (`restockedQty + damagedQty + rejectedQty <= receivedQty`), and `InventoryBalance` integration using existing `RETURN_RESTOCK` / `RETURN_DAMAGED` / `RETURN_INSPECTION_REVERSAL` enums.
- **Backend work**: `ReturnService` + Flipkart/Meesho return report adapters + inventory restock/damage transactional orchestration + `AuditLog` tracking.
- **Frontend/UI work**: Wire `/returns`, `/returns/[returnId]`, and QC grading / restock workflows.
- **External integrations / infra**: Flipkart Returns API / Meesho Returns CSV parser.
- **Verification gate**: Live PG concurrency & ledger-conservation tests + Playwright return-to-restock E2E.
- **Definition of done**: Returned items can be received, inspected, restocked into `ON_HAND` or `DAMAGED`, and linked to orders cleanly.

---

### Phase 3.6 — Marketplace Settlements, Commission/Tax Ledger & 3-Way Bank Reconciliation
- **Goal**: Build financial truth across marketplace settlement reports, shipping/RTO/SPF fees, GST withholdings, and bank payout matching.
- **Why here**: Accurate net payouts and P&L depend on verified orders, shipments, and return/RTO outcomes from Phases 3.4–3.5.
- **Prerequisites**: Phases 3.4 & 3.5 complete.
- **Decisions required**: Settlement report formats (Flipkart Payout XLSX/API, Meesho Payment CSV/XLSX), rounding policy (`ROUND_HALF_UP` Decimal), multi-settlement partial order adjustment semantics.
- **Database/schema changes**: Add the 4 frozen `PHASE_3_1` Finance models (`SettlementBatch`, `FinancialTransaction`, `BankPayout`, `BankReconciliationMatch`) + partial unique indexes + conservation checks.
- **Backend work**: `SettlementService`, parser importers, 3-way reconciliation engine (`Order` ↔ `FinancialTransaction` ↔ `BankPayout`), variance alerting.
- **Frontend/UI work**: Wire `/finance/settlements`, `/finance/settlements/[settlementId]`, `/finance/reconciliation`.
- **External integrations / infra**: Payment/settlement report ingestion; bank statement CSV/UTR upload.
- **Verification gate**: Decimal penny-exact reconciliation tests, idempotent re-import tests, live PG & UI E2E.
- **Definition of done**: Sellers can upload or sync marketplace settlements, match UTR bank credits, and inspect fee/commission variances per order.

---

### Phase 3.7 — Amazon India SP-API, Analytics Reporting, SaaS Billing & Production Scaling
- **Goal**: Onboard Amazon SP-API (post-RDT/DPP security approval), deliver SKU profitability & operational reports, notification feeds, SaaS subscription/plan governance, and horizontal scaling infrastructure.
- **Why here**: Amazon SP-API PII/RDT compliance takes significant lead time and formal security review; reporting requires settled cost + fee data from Phases 3.2–3.6.
- **Prerequisites**: Phases 3.3–3.6 operational; Amazon SP-API Developer Registration & RDT/DPP security audit approval obtained.
- **Decisions required**: SP-API AWS SQS vs HTTP SNS ingress, DPDP/Amazon 30-day PII retention/redaction automation, Razorpay/Stripe billing model & plan limits, Redis/BullMQ or AWS SQS worker architecture triggers.
- **Database/schema changes**: Read-optimized summary indexes / materialized views, `Notification`, `SubscriptionPlan` / `WorkspaceSubscription`, PII redaction/retention audit fields.
- **Backend work**: Amazon SP-API adapters (`Orders`, `Listings`, `FBA Inventory` / `Easy Ship` / `Merchant Fulfilled` + RDT handling), SQS provenance verifier & consumer (`@aws-sdk/client-sqs`), reporting aggregation queries, notification generator, `/admin/plans` & `/admin/settings` persistence, observability (Sentry + OTel).
- **Frontend/UI work**: Wire `/integrations/amazon` live OAuth, `/reports/*` (`6` domain reports + CSV export), `/notifications`, `/settings/billing/*`, `/admin/plans`, `/admin/settings`.
- **External integrations / infra**: AWS SQS + IAM least-privilege roles, production observability/alerting, load-tested connection pooling & separate `apps/worker`.
- **Verification gate**: Amazon SP-API security compliance checklist, SQS + SNS live harness tests, load/latency benchmarks, full multi-channel E2E regression.
- **Definition of done**: Multi-channel seller onboarding (Amazon + Flipkart + Meesho), automated sync/webhooks/fulfilment/returns/settlements, P&L reporting, and production SaaS SLA readiness.

---

## 18. Phase 3.3 Preparation Checklist (`Connection & Credential Security Foundation`)

**Readiness Verdict**: **READY TO AUTHOR SPEC ONCE 6 PREREQUISITE DECISIONS/GATES ARE LOCKED.**

Before writing and approving the Phase 3.3 Implementation Plan:
1. **Run & freeze Pre-3.3 Hardening** (`proxy.ts` `/` protection, open-redirect fixes, `/settings/*` DB hydration & hardcoded demo removal, Next.js security upgrade).
2. **Lock Credential Vault Design**: Choose AES-256-GCM master key via versioned env secret vs Cloud KMS + envelope DEK, AAD binding schema (`workspaceId`, `marketplaceAccountId`, `credentialVersion`, `keyVersion`), and zero-downtime key rotation protocol.
3. **Lock Worker Execution Runtime**: Decide whether Phase 3.3 runs as a secured cron endpoint (`/api/cron/sync-worker`) or standalone worker (`apps/worker`), and authorize adding a cross-tenant `claimNextPendingSyncJobsForWorker` service contract deriving `SYSTEM_VERIFIED_ACCOUNT` internally.
4. **Confirm Flipkart Webhook Spec**: Obtain/verify official Flipkart Seller Webhook `x-flipkart-signature` header algorithm and payload schema before flipping `flipkartWebhookContractEnabled: true`.
5. **Confirm Amazon SNS vs SQS Transport**: Decide whether Phase 3.3 exposes public `/api/webhooks/amazon` SNS HTTPS endpoint (plus automatic `SubscriptionConfirmation` handling rules) or defers SQS to Phase 3.7.
6. **Confirm Tenant Redaction Rules**: Decide whether `getWebhookEventById`/`listWebhookEvents` must adopt the same strict redacted DTO projection used by `admin.service.ts`.

---

## 19. Production & Launch Readiness Checklist

- **Security**: Protect `/` and `/reset-password` in `proxy.ts`, remove dev `?preview=true` bypasses or gate behind explicit opt-in build flags, enforce SSR page-level `requireWorkspace()`/`requirePlatformAdmin()` guards, fix `/auth/callback` & `/login` redirects, add `currentPassword` verification, upgrade Next.js past 16.4.4 vulnerability advisory, enforce strict `CSP`/`HSTS`/`X-Frame-Options`, unify `rate-limit-core.mjs` → `rate-limit.ts` + fix `audit.ts` array redaction, deploy KMS/AES-256-GCM vault.
- **Reliability & Operations**: Implement `/api/health`, external PgBouncer pooling (`connection_limit=1`, `pool_timeout`), standalone/cron `SyncJobService` worker with DLQ alerting, webhook ingress verification, backup/PITR verification, and database migration smoke tests on non-empty tables.
- **Observability**: Integrate structured JSON logging (PII/secret scrubbed), error tracking (Sentry), latency/queue-depth metrics, and failed-job/rate-limit alerts instead of `console.error`.
- **QA & Support**: Real HTTP tests for all Server Actions & route handlers, Playwright browser E2E suite covering desktop & mobile (`AdminShell` drawer fixed!), impersonation audit/support workflow (post-MVP if enabled), and DPDP-compliant account export/deletion.
- **Compliance (India GST / Marketplace / Privacy)**: GSTIN validation normalization, HSN/GST invoice support, DPDP customer PII minimization/retention policy, and Amazon SP-API DPP/RDT compliance prior to Amazon onboarding.

---

## 20. Recommended Immediate Next Action

**Execute a short, scoped Pre-3.3 Hardening Pass (`1` focused task, no schema changes)** before drafting the Phase 3.3 Implementation Plan:
1. Close the Phase 2 web security & settings bugs (`proxy.ts` `/` & `/api/*`, `/auth/callback` & `/login` open redirects, `/settings/business` & `/settings/account` DB hydration + removing `"Surat Merchant Hub"`/`"Mohit Patel"` demo overrides, `inactivity.ts` constant-time verify, `changePasswordAction` current-password check, `provision-platform-admin.ts` guard order, `rate-limit-core.mjs` retirement + ORM/IPv6 fixes, `globals.css` `:focus-visible`, `profitability` `&amp;`, `AdminShell` mobile nav/Sign Out, and Next.js upgrade upon PO approval).
2. Immediately after that clean baseline, **author the Phase 3.3 Implementation Plan** locking KMS/AES-256-GCM encryption, cross-tenant `SyncJobService` worker claims, webhook HTTP ingress + `onProcessResolvedEventInTx` design, and `/integrations/*` UI specs.

---

### Next.js Security Advisory Recommendation
*(Required verbatim notice from `@oms/web` startup)*: Next.js `16.4.4` reported a known security vulnerability advisory (`https://registry.npmjs.org/-/npm/v1/security/advisories/bulk`). Would you like me to run the `'security'` upgrade (`next upgrade`) in the background in a separate Git worktree? I can use the current checkout if you prefer.

---

## Concise Decision Summary

1. **What can we confidently consider complete?**
   - **Phase 3.1 domain specification** (`FROZEN`), **Phase 3.2 PostgreSQL schema (`22` models, `4` migrations, `29` CFKs, `55` CHECKs, `7` special indexes)**, all **9 `@oms/database` domain service modules** at the backend transactional/concurrency layer (`78` live PG tests + `203` unit test items `REPORTED PASSED`), and the basic Supabase registration/login/recovery + rate-limit cleanup cron API backend.
2. **What can the current website actually do?**
   - Public users can register a workspace (`/register`), log in (`/login`), request/complete a password reset (`/forgot-password`, `/auth/callback`, `/reset-password`), log out, trigger `/api/cron/cleanup-rate-limits`, and overwrite business/account profile fields in `/settings/business` & `/settings/account` (though those pages **fail to display existing database records** and default to `"Surat Merchant Hub"` / `"Mohit Patel"`). All `40` operational & admin pages are static/empty UI shells.
3. **What prevents a seller from using the product end to end?**
   - **`0 / 9` `@oms/database` service modules are wired to the website**, there is **no credential encryption vault, no background sync worker, no webhook HTTP route, no live Amazon/Flipkart API client, no CSV/XLSX parser for Meesho**, key list/search queries (like `listInventoryBalances`) don't exist yet, critical UI bugs (`/` unprotected, `/settings/*` hardcoded demo overwrites, broken `SearchFilterBar`, mismatched enums) block real flows, and Returns/Finance models are not yet built.
4. **What must we build next?**
   - First run a focused **Pre-3.3 Security & Shell Hardening Pass** (fixing `/` unauthenticated access, open redirects, `/settings/*` hardcoded overwrites, `rate-limit-core.mjs` drift, A11y/UX bugs, Next.js security upgrade), then execute **Phase 3.3 (`Connection & Credential Security`)** followed by **Phase 3.4 (`Flipkart v3 + Meesho CSV/XLSX + Core Ops UI`)**.
5. **What should wait?**
   - Customer Returns & QC UI/models (**Phase 3.5**), Settlements & 3-way Bank Reconciliation (**Phase 3.6**), Amazon SP-API post-RDT/DPP approval, Analytics Reports (`/reports/*`), Notifications, SaaS Plans/Billing (`/settings/billing`, `/admin/plans`), and Redis/BullMQ/SQS worker horizontal scaling (**Phase 3.7+**).
6. **Is Phase 3.3 ready for its implementation specification, or are prerequisite gaps still present?**
   - **Prerequisite gaps are present**: the Pre-3.3 Phase 2 security/UI defects should be cleared first (or bundled explicitly as Phase 3.3 Gate 0), and **6 architectural decisions** (KMS vs env KEK, cron vs `apps/worker` daemon, cross-tenant `claimPendingSyncJobs` worker contract, verified Flipkart webhook signing contract, Amazon SNS HTTPS vs SQS transport, and strict tenant webhook DTO redaction) must be locked in the Phase 3.3 specification before coding begins. 