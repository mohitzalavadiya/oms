# SelloOMS — Amazon Security Remediation Master Plan (Revised v2)

**Date:** 2026-12-12  
**Status:** **Batches 1–5 & 6A Complete & Verified Locally; Batches 6B–6D BLOCKED on Staging Project/Credentials/External Provider Access (`22_FINAL_PRODUCTION_READINESS_REVIEW.md`)**  
**Input Audits:**  
- `docs/amazon-approval/16_NETWORK_SECURITY_AND_INFRASTRUCTURE_AUDIT.md`  
- `docs/amazon-approval/17_NETWORK_SECURITY_EXECUTIVE_SUMMARY.md`  
**Preservation Scope:** No employee roles, no multiple warehouses, no paid subscriptions/billing, no unapproved marketplace shipping methods (Amazon Easy Ship India `A21TJRUUN4KGV` only), no fake operational data, preserve all frozen Phase 3.1–3.7 behaviors.

---

## 1. Executive Summary

This revised master plan incorporates architectural, operational, and safety reviews across six key areas:

1. **Database Architecture (ADR-007 Preserved):** Retains shared PostgreSQL, server-derived `TenantContext`, workspace-scoped services, composite `(workspaceId, id)` foreign keys, and PgBouncer transaction-pooling compatibility (`NO SET LOCAL`). Evaluates `oms_web_runtime` / `oms_worker_runtime` (`NOBYPASSRLS`) with explicit role separation and clarifies that `NOBYPASSRLS` + `TO <role> USING (true)` locks out PostgREST (`anon`/`authenticated`) while `TenantContext` + composite FKs enforce tenant isolation.
2. **`SHIPMENT_SYNC` Lifecycle Clarification:** Confirms that production Easy Ship scheduling currently executes **synchronously** via `scheduleAmazonEasyShipShipment` (seller UI/API), **not** via queued `SHIPMENT_SYNC` jobs. `apps/worker/src/dispatcher.ts` omits `SHIPMENT_SYNC` from `isSupported` (line 145) while `config.ts` defaults `WORKER_ENABLED_JOB_TYPES` to `["TOKEN_REFRESH"]`. Fixing the guard is low-risk and must **not** auto-enable `SHIPMENT_SYNC` or create duplicate scheduling paths.
3. **`ExcelJS` Replacement Safety:** Verified `exceljs@4.4.0` → `unzipper@0.10.14` is used only in `parseSettlementXlsxBytes` (`packages/shared/src/settlement-import.ts`), which already runs `inspectZipArchiveSafety` in memory (no disk extraction). Recommends adding path-traversal checks to `inspectZipArchiveSafety` and replacing `exceljs` with `read-excel-file` (zero Zip Slip advisories) after compatibility verification, avoiding `xlsx@0.18.5` (known unpatched CVEs).
4. **Incident Notification Architecture:** Designs a solo-operator-achievable, durable notification pipeline (Resend HTTPS API primary, manual `recordAmazonSecurityNotification` fallback on outage) with retry/dead-letter state in `SecurityIncident`. **Defers the `/admin` Incident Management UI** to post-approval as non-blocking for initial Amazon compliance.
5. **Authentication & MFA Closure:** Fixes both the direct `/api/*` `aal2` bypass in `authenticateSessionTenantContext` / `authenticateSessionPlatformAdminContext` **and** the `/settings/account/page.tsx` redirect-loop risk (`requireAuth()` / `requireWorkspace()` / `requirePlatformAdmin()` must opt out of `aal2`/expiry blocks on `/settings/account` only).
6. **Staged Production Cutover:** Splits infrastructure rollout into 6 explicit stages (**6A Local** → **6B Staging Config/Migrations** → **6C Staging Security Tests** → **6D Staging Restore Drill** → **6E Production Change Plan** → **6F Production Execution after explicit approval**).

---

## 2. Database Architecture & ADR-007 Redesign Review

### 2.1 Answering the Seven Mandatory Architecture Questions

1. **How the database determines the current workspace:** It does **not** use session variables (`SET LOCAL`). Every tenant table carries `workspaceId`, and queries filter explicitly by `tenantCtx.workspaceId` with composite `(workspaceId, id)` foreign keys (`onDelete: Restrict`).
2. **How workspace context is safely established:** `authenticateSessionTenantContext()` (`packages/database/src/transactions/tenant-context.ts`) verifies the live Supabase user (`supabase.auth.getUser()`), HMAC inactivity cookie, and `User`/`Workspace` ownership in PostgreSQL, then mints a frozen `TenantContext` registered in a module-private `WeakSet` (`VERIFIED_TENANT_CONTEXTS`).
3. **How concurrent requests cannot leak context:** Contexts are per-request in-memory JS objects (`WeakSet`-verified) passed explicitly to service functions; zero connection-level or PostgreSQL session state (`SET LOCAL`) is mutated.
4. **How pooled connections behave:** Prisma connects via Supabase PgBouncer transaction pooling (`DATABASE_URL`, port `6543`). Because no session-level `SET` / `SET LOCAL` state is relied upon, pooled connections can be multiplexed safely across requests without cross-tenant leakage.
5. **How Platform Admin operations work:** `authenticateSessionPlatformAdminContext()` validates `role === "PLATFORM_ADMIN"`, `workspace === null`, and mints a `PlatformAdminContext` (`VERIFIED_PLATFORM_ADMIN_CONTEXTS` `WeakSet`) for cross-workspace admin services (`admin.service.ts`, `security-incident.service.ts`).
6. **How worker jobs obtain tenant authorization:** `claimGlobalPendingSyncJobsForWorker()` (`worker-sync.service.ts`) requires `WorkerExecutionContext` (`OMS_WORKER_RUNTIME === "1"`), claims a `MarketplaceSyncJob`, and resolves `TenantContext` from the persisted `MarketplaceAccount` via `resolveSystemAccountContextInternal()` (never from job payload).
7. **How cross-tenant queries are prevented:** Mandatory `requireServiceTenantContext(ctx)` checks at every service entry point, `where: { workspaceId: ctx.workspaceId, ... }` scoping, and PostgreSQL composite `(workspaceId, parentId)` foreign keys that reject cross-tenant links at the DB engine level.

### 2.2 Least-Privilege Database Roles vs. `postgres` (`rolbypassrls = true`)

- **Why `NOBYPASSRLS` alone does not isolate tenants:** Without transaction-local `SET LOCAL` RLS policies (incompatible with `ADR-007` + PgBouncer without rewriting every query), `NOBYPASSRLS` on `oms_web_runtime` / `oms_worker_runtime` does **not** enforce per-workspace row isolation—`TenantContext` + composite FKs continue to do that.
- **What least-privilege runtime roles *do* achieve:**
  1. Eliminates `rolbypassrls = true` and table-owner DDL privileges (`ALTER`, `DROP`, `TRUNCATE`, `CREATE`) from `apps/web` and `apps/worker` runtime connections.
  2. Separates `oms_worker_runtime` privileges from web-only tables (e.g., `oms_worker_runtime` does not need write access to `BankPayout`, `SettlementImportBatch`, `QCEvidence`, `User` passwords).
  3. Keeps `anon`, `authenticated`, and `PUBLIC` completely blocked via RLS (`20261212120000` + `SecurityIncident` additive migration) while granting explicit `FOR ALL TO oms_web_runtime USING (true) WITH CHECK (true)` (and `oms_worker_runtime` on worker-scoped tables).
- **Compatibility with Supabase Auth & Prisma:** Safe. Supabase Auth (`GoTrue`) uses its own internal `supabase_auth_admin` role in the `auth` schema, not `DATABASE_URL`. Prisma `migrate deploy` uses `DIRECT_URL` (`postgres`, port `5432`), while runtime `PrismaClient` uses `DATABASE_URL` (`oms_web_runtime` / `oms_worker_runtime`, port `6543`).
- **Migration & Rollback:** Additive SQL creates roles + grants + server-role RLS policies; rollback is instant by reverting `DATABASE_URL` in Vercel/worker env to the `postgres` pooler string without schema changes.

---

## 3. `SHIPMENT_SYNC` Lifecycle Verification

- **Current Production Flow:** Amazon Easy Ship scheduling (`scheduleAmazonEasyShipShipment` in `amazon-easy-ship.service.ts`) is invoked **synchronously** from the seller UI/API, using `AmazonEasyShipSchedule` (`CLAIMED` → `REQUEST_IN_PROGRESS` → `SUCCEEDED` / `FAILED_PERMANENT`). No production UI or service currently enqueues `MarketplaceSyncJob` rows with `jobType = "SHIPMENT_SYNC"`.
- **Dormant Worker Wiring:** `apps/worker/src/index.ts` (lines 52–88) wires `shipmentSyncExecutor`, and `apps/worker/src/dispatcher.ts` (lines 456–465) handles `SHIPMENT_SYNC`, but `dispatcher.ts` (lines 131–145) omits `SHIPMENT_SYNC` from `isSupported`, and `config.ts` defaults `WORKER_ENABLED_JOB_TYPES` to `["TOKEN_REFRESH"]`.
- **Classification & Decision:** **Dormant half-wired path, NOT an active functional outage.**
- **Plan:** Add `isSupportedShipmentSync` to `dispatcher.ts` so the code matches `index.ts` and `config.ts` without silent `WORKER_UNSUPPORTED_JOB_GUARD_ABORT` releases if ever enabled, while **keeping `WORKER_ENABLED_JOB_TYPES` default unchanged (`["TOKEN_REFRESH"]`)** and adding unit tests for `SHIPMENT_SYNC` dispatch, retry, and idempotency. Zero duplicate Easy Ship scheduling is introduced.

---

## 4. `ExcelJS` Replacement & Compatibility Matrix

**Current Usage (`packages/shared/src/settlement-import.ts`):**
`parseSettlementXlsxBytes` (lines 394–470) already runs `inspectZipArchiveSafety` (lines 306–350: magic-byte check, `MAX_XLSX_ZIP_ENTRIES = 500`, `MAX_XLSX_EXPANDED_BYTES = 25 MB`, `vbaproject.bin` macro rejection) and loads the `ArrayBuffer` in memory via `ExcelJS.Workbook().xlsx.load(...)` without writing to disk. However, `exceljs@4.4.0` pulls `unzipper@0.10.14` (`GHSA-2756-j7rr-9464` Zip Slip, CVSS 8.1), failing `npm audit --omit=dev`.

| Capability / Security Check | `exceljs@4.4.0` (Current) | `read-excel-file` (Recommended) | `xlsx@0.18.5` (SheetJS CE) | CSV-Only (Fallback) |
|---|---|---|---|---|
| Settlement `.xlsx` imports | Supported | Supported (`readSheetNames` + `readXlsxFile(buffer)`) | Supported | Breaks `.xlsx` profiles |
| Existing `.xlsx` templates | Supported | Supported (rows, strings, numbers, dates, booleans) | Supported | Unsupported |
| Multiple worksheets check | `workbook.worksheets.length > 1` | `readSheetNames(buffer).length > 1` | `wb.SheetNames.length > 1` | N/A |
| Dates & numeric values | `Date` → ISO; `number` → string | `Date` → ISO; `number` → string | Supported | N/A |
| Formula cell rejection | `ValueType.Formula` check | Note: `read-excel-file` evaluates cached values; pair with XML `<f>` check in `inspectZipArchiveSafety` or sheet XML | Supported | N/A |
| CSV imports | `parseMeeshoCsv` (unchanged) | `parseMeeshoCsv` (unchanged) | Unchanged | Unchanged |
| Malformed / macro / zip bomb | `inspectZipArchiveSafety` + try/catch | `inspectZipArchiveSafety` + try/catch | `inspectZipArchiveSafety` | N/A |
| Zip Slip / path traversal | `unzipper@0.10.14` CVE flagged in audit | **Zero `unzipper`/`archiver` deps** + add `..`/abs-path check in `inspectZipArchiveSafety` | **Unpatched CVEs** (`GHSA-4r6h-8v6p-xvw6`, `GHSA-5pgg-2g8v-p4x9`) | N/A |

**Recommendation:** Keep `inspectZipArchiveSafety` (adding explicit `..` / leading `/` / `\` / drive-letter path-traversal rejection + optional `<f>` formula-tag check), replace `exceljs` with `read-excel-file` (after verifying zero `npm audit` advisories and running `phase3-6-batch2-settlement-import.test.mjs`), and upgrade `prisma` / `@prisma/client` safely without `--force`.

---

## 5. Incident Notification Architecture (Solo-Operator Achievable)

- **Provider Selection:** **Resend HTTPS API** (`fetch("https://api.resend.com/emails")`, zero heavy SDK needed, free tier 3,000 emails/month, 100/day) or **SMTP (`nodemailer`)** as fallback.
- **Sender Domain Verification:** Verify `sellooms.com` (or `alerts.sellooms.com`) SPF, DKIM, and DMARC records before production cutover.
- **Internal Operator Alerts & `security@amazon.com`:**
  - On `createSecurityIncident`: immediately enqueue/send operator alert to `INCIDENT_ALERT_EMAIL_TO`.
  - On 20h threshold (`runScheduledAmazonIncidentEscalationCheck` via `/api/cron/cleanup-rate-limits`): send urgent escalation email to `INCIDENT_ALERT_EMAIL_TO` (deduplicated + retried durably).
  - For `security@amazon.com`: support an explicit operator-triggered `sendAmazonSecurityNotification` action (or CLI script) that sends the formatted 24h incident report, captures the provider `messageId` + timestamp, and persists `amazonNotifiedAt` + `amazonNotifyEvidenceRef` **only after HTTP 2xx from the email provider**.
- **Durable Retry, Dead-Letter & Outage Fallback:** Add `notificationStatus` (`PENDING` | `SENT` | `FAILED` | `DEAD_LETTER`), `notificationAttempts`, `lastNotificationAttemptAt`, `lastNotificationError`, `operatorAlertMessageId` to `SecurityIncident`. Cron retries `PENDING`/`FAILED` incidents up to 5 times with backoff; if provider is down, marks `DEAD_LETTER` and operator sends manually via verified email client and records evidence via `recordAmazonSecurityNotification`.
- **Admin UI Deferral:** **Defer `/admin/incidents` UI** to post-approval. A solo operator can trigger `createSecurityIncident` and `sendAmazonSecurityNotification` via authenticated server script / CLI + automated cron escalation without delaying Amazon compliance.
- **Secret Handling:** `INCIDENT_EMAIL_API_KEY` / `INCIDENT_ALERT_EMAIL_TO` / `INCIDENT_EMAIL_FROM` stored server-side only; redacted in `AuditLog` (`audit.ts` / `audit-strict.ts`).

---

## 6. Authentication, MFA (`aal2`), & API Rate Limiting

### 6.1 Complete Auth Entry-Point Review
1. **`AccountSettingsPage` Redirect-Loop Fix (`apps/web/src/app/settings/account/page.tsx`):** Currently calls `requireAuth()` (line 8), `requirePlatformAdmin()` (line 11), and `requireWorkspace()` (line 25) **without** `{ allowExpiredPassword: true, allowUnverifiedMfa: true }`. Because `requireAuth()` redirects expired/unverified users to `/settings/account?mfaRequired=1` or `?passwordExpired=1`, `/settings/account/page.tsx` **must** pass `{ allowExpiredPassword: true, allowUnverifiedMfa: true }` to `requireAuth()`, `requireWorkspace()`, and `requirePlatformAdmin()` so MFA enrollment, TOTP verification, and password rotation remain accessible.
2. **Direct `/api/*` & Context Minting (`tenant-context.ts`):** Update `authenticateSessionTenantContext()` and `authenticateSessionPlatformAdminContext()` to accept `{ allowExpiredPassword?: boolean; allowUnverifiedMfa?: boolean }` (both defaulting to `false`). When `false`, verify `supabase.auth.mfa.getAuthenticatorAssuranceLevel()` (`currentLevel === "aal2"` when `OMS_ENFORCE_MFA !== "false"`) and `!isPasswordExpired(user.passwordChangedAt)` before minting `TenantContext` / `PlatformAdminContext`.
3. **Preserved Flows:**
   - `/auth/callback` (`apps/web/src/app/auth/callback/route.ts`): exchanges OAuth/recovery code and sets inactivity cookie (unchanged).
   - `/api/integrations/amazon/callback`: requires authenticated `aal2` seller session (`authenticateSessionTenantContext`) + HMAC state + one-time nonce.
   - `/api/cron/*`: authenticated via `CRON_SECRET` (`timingSafeEqual`), unaffected by user `aal2`.
   - `apps/worker`: uses `resolveSystemAccountContextInternal` (`OMS_WORKER_RUNTIME=1`), unaffected by user `aal2`.
   - `/api/returns/qc-evidence`: switch from `requireWorkspace()` (which throws `NEXT_REDIRECT` → 500 JSON) to `authenticateSessionTenantContext()` (returns `401`/`403` JSON).

### 6.2 Rate Limiting & Proxy Trust
- `TRUSTED_PROXY_STRATEGY` (`packages/database/src/rate-limit.ts`): Must **never** trust arbitrary `X-Forwarded-For` when unset. In production (`NODE_ENV === "production"`), log a critical startup warning / fail closed if `TRUSTED_PROXY_STRATEGY === "none"`, and configure `TRUSTED_PROXY_STRATEGY=reverse-proxy` + `TRUSTED_PROXY_HOPS=1` on Vercel.
- Add `AuthRateLimit` / per-workspace-and-IP throttling on `/api/finance/*`, `/api/integrations/meesho/*`, `/api/returns/qc-evidence`, and `/api/integrations/amazon/easy-ship/documents` while preserving `trigger-sync-worker`'s 15s DB cooldown and `/api/integrations/amazon/callback`.

---

## 7. Revised Implementation Batches & Staged Cutover

| Batch | Scope | Dependencies | Rollback |
|---|---|---|---|
| **Batch 1 (Code)** | `aal2` + `isPasswordExpired` in `tenant-context.ts`; `/settings/account/page.tsx` opt-out fix; `/api/returns/qc-evidence` 401 fix; `TRUSTED_PROXY_STRATEGY` + `/api/*` rate limits; `SHIPMENT_SYNC` guard in `dispatcher.ts`; `.env.example` `CREDENTIAL_ENCRYPTION_KEYS` | None | Git revert / `OMS_ENFORCE_MFA="false"` / `WORKER_ENABLED_JOB_TYPES` env |
| **Batch 2 (Code)** | Replace `exceljs` with `read-excel-file` + path-traversal/formula-XML check in `inspectZipArchiveSafety`; upgrade `prisma` / `@prisma/client`; malicious `.xlsx` tests | None | Revert `packages/shared/package.json` & `settlement-import.ts` |
| **Batch 3 (Code + Additive Migration)** | Outbound email delivery (Resend/SMTP) + durable `SecurityIncident` delivery/retry fields + `security@amazon.com` dispatch helper + E2E tests (Admin UI deferred) | Owner email provider decision | Fallback to `recordAmazonSecurityNotification` manual flow |
| **Batch 4 (Additive Migration + SQL)** | Additive RLS migration for `SecurityIncident`; SQL runbook for `oms_web_runtime` & `oms_worker_runtime` (`NOBYPASSRLS`) + server-role RLS policies | Batch 3 migration | Revert `DATABASE_URL` to `postgres`; `REVOKE` script |
| **Batch 5 (CI & Governance)** | `.github/workflows/ci.yml` (`typecheck`, `lint`, `test`, `db:validate`, `npm audit --omit=dev`, secret scan); tabletop & 6-month review schedule | Batches 1–4 | Disable/adjust CI workflow |
| **Batch 6A (Local Tests)** | Run full unit suite, `typecheck`, `lint`, `db:validate`, `build`, `npm audit --omit=dev` locally | Batches 1–5 | N/A |
| **Batch 6B (Staging Migrations & Config)** | Apply migrations via `DIRECT_URL` on staging Supabase; create `oms_web_runtime` / `oms_worker_runtime`; configure staging Vercel WAF, Log Drain, `TRUSTED_PROXY_STRATEGY`, Resend domain | Batch 6A | Staging DB snapshot / revert env vars |
| **Batch 6C (Staging Security Tests)** | Run staging integration tests (`aal2` API rejection, RLS `anon` denial, `pg_roles` check, incident email test, WAF block test) | Batch 6B | Fix & re-test in staging |
| **Batch 6D (Staging Restore Drill)** | Execute non-destructive staging PITR/backup restore + `CredentialVault` decryption verification; log RTO/RPO | Batch 6B | N/A |
| **Batch 6E (Production Change Plan)** | Document exact production cutover checklist, maintenance window, env vars, and rollback steps | Batches 6C–6D | N/A |
| **Batch 6F (Production Execution)** | **Requires explicit Owner approval.** Apply prod migrations, switch runtime roles, enable Vercel WAF + Supabase Network Restrictions + PITR, capture Amazon evidence | Explicit Owner Approval | Vercel instant rollback; revert `DATABASE_URL` to `postgres`; disable strict WAF rule |

---

## 8. Architecture Risks, Regression Requirements & Amazon Evidence

- **Architecture Risks:** (1) `read-excel-file` date/number formatting edge cases on existing seller `.xlsx` templates — mitigated by running `phase3-6-batch2-settlement-import.test.mjs` against real fixture workbooks before merging; (2) `oms_web_runtime` missing a table grant after future migrations — mitigated by staging integration suite (`6C`) + `postgres` `DATABASE_URL` fallback; (3) `/settings/account` redirect loop if opt-out flags are missed — mitigated by dedicated Playwright/SSR unit test.
- **Regression Requirements:** Full `npm test`, `npm run typecheck`, `npm run lint`, `npm run db:validate`, `npm run build`, plus Phase 3.7 OAuth/Orders/Easy Ship/Documents tests and Phase 3.6 Finance/Settlement Import tests must pass 100%.
- **Amazon Evidence Requirements:** Clean `npm audit --omit=dev`; Vercel Firewall/WAF + Log Drain screenshots; Supabase Network Restrictions, `pg_roles` (`rolbypassrls = false`), `pg_tables` (`rowsecurity = true` on all tables), Auth Dashboard (12-char + TOTP), and PITR + Staging Restore Drill log; delivered incident email + tabletop log; operator Defender/BitLocker screenshot.

---

## 9. Decisions Resolved vs. Decisions Requiring Owner Approval

### Resolved in This Revision
- **ADR-007 & RLS Model:** Retain application-level `TenantContext` + composite FKs + PgBouncer transaction pooling; use `oms_web_runtime` / `oms_worker_runtime` (`NOBYPASSRLS`) with `TO <role> USING (true)` policies to lock out PostgREST without `SET LOCAL`.
- **`SHIPMENT_SYNC`:** Dormant worker path; fix `isSupported` guard cleanly while keeping `WORKER_ENABLED_JOB_TYPES` default `["TOKEN_REFRESH"]`.
- **Admin Incident UI:** Deferred post-approval; solo operator uses CLI/server action + automated cron escalation.
- **Batch 6:** Split into 6A–6F with explicit approval gate before 6F.

### Decisions Approved & Recorded (2026-12-12)
1. **Decision 1 — Incident Notification Provider:** **Resend HTTPS API** approved. Verify sender-domain ownership (SPF, DKIM, DMARC — deferred to external cutover), implement durable delivery/retry/dead-letter state, operator alerts, 24h `security@amazon.com` dispatch recording actual provider `messageId`, and documented manual outage fallback.
2. **Decision 2 — XLSX Parser:** **`read-excel-file`** approved as `exceljs` replacement, conditional on preserving `.xlsx`/CSV/multi-sheet-check/date/numeric/settlement-profile compatibility, adding ZIP path-traversal & decompression-limit tests, and achieving 0 high/critical production vulnerabilities.
3. **Decision 3 — Database Roles (Conditional Before Batch 4):** `oms_web_runtime` and `oms_worker_runtime` (`NOBYPASSRLS`) approved in principle, **conditional on the complete database access design below**:
   - **Affected Tables & RLS State:** All 42 tables in `20261212120000_enable_rls_public_tables` plus `SecurityIncident` (and any new tables) have `ENABLE ROW LEVEL SECURITY` with `anon`, `authenticated`, and `PUBLIC` revoked (`REVOKE ALL`).
   - **Effective Policies for Runtime Roles:** Because `ADR-007` forbids transaction-local `SET LOCAL` (incompatible with PgBouncer transaction pooling), **RLS policies are role-scoped, not row-scoped**: `CREATE POLICY ... FOR ALL TO oms_web_runtime USING (true) WITH CHECK (true)` on web-accessible tables, and `TO oms_worker_runtime` only on worker-required tables (`MarketplaceAccount`, `MarketplaceCredential`, `MarketplaceSyncJob`, `WebhookEvent`, `Order`, `OrderItem`, `Shipment`, `ShipmentItem`, `ShipmentDispatchItem`, `AmazonEasyShipSchedule`, `AmazonEasyShipDocument`, `InventoryBalance`, `InventoryMovement`, `InventoryReservation`, `InventoryShortage`, `AuditLog`, `AuthRateLimit`, `User`, `Workspace`, `Warehouse`, `Product`, `ProductVariant`, `MarketplaceListing`). `oms_worker_runtime` receives **no** grants/policies on finance/payout/QC/incident/cost-history tables (`BankPayout`, `SettlementImportBatch`, `FinancialTransaction`, `QCEvidence`, `SecurityIncident`, `ProductCostHistory`).
   - **Why This Satisfies ADR-007 & Tenant Isolation:** `TenantContext` (`WeakSet`-verified, server-derived from Supabase Auth + `User`/`Workspace` ownership) + mandatory `workspaceId` service scoping + composite `(workspaceId, id)` foreign keys enforce per-tenant isolation across concurrent requests and PgBouncer pooled connections without `SET LOCAL`. `PlatformAdminContext` uses `oms_web_runtime` across workspaces; `apps/worker` resolves `TenantContext` from DB `MarketplaceAccount` rows; Prisma migrations continue to run via `DIRECT_URL` (`postgres`, port `5432`).
   - **Important Architectural Note:** Because `USING (true)` is role-scoped rather than row-scoped, `NOBYPASSRLS` + `TO oms_web_runtime USING (true)` **does not** isolate tenants inside PostgreSQL itself—it isolates PostgREST (`anon`/`authenticated`), removes `BYPASSRLS` / DDL ownership from runtime connections, and separates worker vs. web table access while preserving `ADR-007` and PgBouncer safety.
4. **Decision 4 — External Infrastructure & Minimum-Cost Comparison (Purchases Deferred):**
   - **Existing Capabilities (Free Tiers):** Vercel Hobby (HTTPS/TLS, basic DDoS, `CRON_SECRET` cron), Supabase Free (managed PostgreSQL, PgBouncer `:6543`, Auth with TOTP MFA & 12-char password policy, Private Storage buckets), Resend Free (3,000 emails/mo, 100/day).
   - **Gaps on Free Tiers:** Vercel Hobby lacks custom WAF rules & log drains (requires Vercel Pro ~\$20/mo); Supabase Free lacks PITR & Network Restrictions IP allowlisting (requires Supabase Pro ~\$25/mo + IPv4/Network Restrictions); serverless Vercel lacks a static outbound IP (requires Vercel Secure Compute or dedicated VPS for worker ~\$5–\$10/mo).
   - **Minimum-Cost Viable Architecture (Before Upgrades):** Keep Vercel Hobby + Supabase Free + Resend Free for initial staging/verification; evaluate upgrading only Supabase Pro (PITR + daily backups + Network Restrictions) and hosting `apps/worker` on a single low-cost VPS with a static IP (~\$5/mo) before production Amazon resubmission. No purchases or upgrades are authorized yet.
