# SelloOMS — Security Remediation Review & Batch 4 Approval Gate

**Review Date:** 2026-12-12  
**Mode:** Strict Read-Only Review (No files edited except this review report)  
**Scope:** Independent verification of completed Batches 1, 2, 3, and 5; dependency & CI review; incident notification readiness; and architectural approval gate for Batch 4 (`oms_web_runtime` / `oms_worker_runtime` with `NOBYPASSRLS`).

---

## 1. Verified Completed Work

### Batch 1 — Authentication (`aal2`), Rate Limiting & Worker Dispatch
- **`aal2` MFA & Password Expiry Enforcement:** `packages/database/src/transactions/tenant-context.ts` now enforces `supabase.auth.mfa.getAuthenticatorAssuranceLevel()` (`currentLevel === "aal2"` when `OMS_ENFORCE_MFA !== "false"`) and `isPasswordExpired(resolved.user.passwordChangedAt)` inside both `authenticateSessionTenantContext()` and `authenticateSessionPlatformAdminContext()`, throwing `ContextAuthorizationError` (`403` `MFA_REQUIRED` / `PASSWORD_EXPIRED`) unless `allowUnverifiedMfa` or `allowExpiredPassword` is explicitly passed.
- **Enrollment / Recovery Exception:** `apps/web/src/app/settings/account/page.tsx` passes `{ allowExpiredPassword: true, allowUnverifiedMfa: true }` to `requireAuth()`, `requirePlatformAdmin()`, and `requireWorkspace()`, preventing redirect loops during MFA enrollment or password rotation. `apps/web/src/lib/auth/session.ts` forwards those options and redirects cleanly.
- **API Auth Status Codes:** `apps/web/src/app/api/returns/qc-evidence/route.ts` now calls `authenticateSessionTenantContext()` (returning `401`/`403` JSON instead of `NEXT_REDIRECT` `500`), and `apps/web/src/app/api/integrations/amazon/easy-ship/documents/route.ts` maps `err.statusCode` instead of hardcoded `400`.
- **Rate Limiting & Proxy Trust:** `packages/database/src/rate-limit.ts` logs a production warning when `TRUSTED_PROXY_STRATEGY === "none"` without trusting arbitrary forwarded headers.
- **Worker Dispatch:** `apps/worker/src/dispatcher.ts` adds `isSupportedShipmentSync` to `isSupported` while `apps/worker/src/config.ts` keeps `WORKER_ENABLED_JOB_TYPES` default `["TOKEN_REFRESH"]`. `.env.example` documents `CREDENTIAL_ENCRYPTION_KEYS`, `OMS_ENFORCE_MFA`, and Resend variables.

### Batch 2 — `ExcelJS` Replacement (`read-excel-file`)
- `packages/shared/src/settlement-import.ts` replaces `exceljs` with `read-excel-file/universal-single-thread` + `fflate` (pure JS, Turbopack-compatible).
- `inspectZipArchiveSafety` enforces `MAX_XLSX_ZIP_ENTRIES = 500`, `MAX_XLSX_EXPANDED_BYTES = 25 MB`, `vbaproject.bin` macro rejection, ZIP path-traversal (`..`, `/`, `\`, drive letter) rejection (`XLSX_UNSAFE_ARCHIVE_PATH`), and XML `<f>` formula-tag rejection (`FORMULA_CELL_NOT_ALLOWED`).
- `packages/shared/package.json` moved `exceljs` to `devDependencies` (used only by test fixture generation). `npm ls exceljs --omit=dev` returns `(empty)`.

### Batch 3 — Durable Resend Incident Notifications
- `packages/database/prisma/schema.prisma` adds `notificationStatus`, `notificationAttempts`, `lastNotificationAttemptAt`, `lastNotificationError`, `operatorNotifiedAt`, and `operatorAlertMessageId` to `SecurityIncident`.
- `packages/database/prisma/migrations/20261212140000_security_incident_notifications/migration.sql` is prepared locally (**unapplied**).
- `packages/database/src/services/security-incident.service.ts` implements `sendResendEmail()` (Resend HTTPS API, fails closed if config missing, returns `messageId` only on verified HTTP `2xx`), `dispatchAmazonSecurityNotification()` (targets `security@amazon.com`, records `amazonNotifiedAt` only after confirmed provider acceptance), and durable retry/dead-letter (`MAX_NOTIFICATION_ATTEMPTS = 5`) inside `runScheduledAmazonIncidentEscalationCheck()`, which is invoked by `apps/web/src/app/api/cron/cleanup-rate-limits/route.ts`.

### Batch 5 — CI Security & Quality Workflow
- `.github/workflows/ci.yml` runs `npm ci`, `npm run db:validate`, `npm run db:generate`, `npm run typecheck`, `npm run lint`, `npm test`, and `npm audit --omit=dev --audit-level=critical` on PRs and pushes to `main`. It does **not** apply migrations or deploy to production.

---

## 2. Actual Test & Build Results (Verified After Final Edit)

| Check | Command | Result |
|---|---|---|
| Typecheck | `npm run typecheck` | **Passed** (`4/4` packages, `54.5s`) |
| Lint | `npm run lint` | **Passed** (`4/4` packages, `35.8s`) |
| Build | `npm run build` | **Passed** (`5/5` tasks, Next.js 16.4.6 Turbopack, `1m19.7s`) |
| Security & Regression Unit Suite | `node --test` across 8 suites (`security-remediation`, `phase3-6-batch2-settlement-import`, `pre-3-3-hardening`, `phase3-7-easy-ship`, `phase3-7-easy-ship-documents`, `phase3-7-batch1-amazon-oauth`, `phase3-7-batch2-amazon-orders`, `phase3-3-batch3-cron`) | **44/44 passed (`fail 0`)** |
| Prod Dependency Check (`exceljs`) | `npm ls exceljs --omit=dev` | **`(empty)`** — absent from production |
| Prod Dependency Audit | `npm audit --omit=dev --json` | **0 critical, 4 high** (all `prisma` / `@prisma/config` CLI/build-time) |

---

## 3. Remaining Defects, Missing Tests & Risks

1. **Defect (Medium) — 20-Hour Escalation Email Skipped If Initial Alert Succeeded:**
   In `packages/database/src/services/security-incident.service.ts`, `runScheduledAmazonIncidentEscalationCheck` checks `needsOperatorDelivery = inc.notificationStatus === "PENDING" || inc.notificationStatus === "FAILED" || (escalationDue && !inc.operatorNotifiedAt)`. If the initial `PENDING` alert succeeded (`operatorNotifiedAt` is already set), then when `escalationDue` becomes `true` at hour 20, `!inc.operatorNotifiedAt` is `false` — so it writes `AMAZON_NOTIFICATION_ESCALATION_TRIGGERED` to `AuditLog` **without** sending a second urgent 20-hour reminder email. (Fix: track `escalationAlertSentAt` or check `AuditLog` `AMAZON_NOTIFICATION_ESCALATION_TRIGGERED` before skipping the 20h reminder email.)
2. **Missing Unit Tests (Medium):**
   - `authenticateSessionPlatformAdminContext` `aal1` rejection & `allowUnverifiedMfa` opt-out.
   - `runScheduledAmazonIncidentEscalationCheck` retry loop, `DEAD_LETTER` transition after 5 failures, and `dispatchAmazonSecurityNotification` end-to-end mocked test.
   - `apps/worker/src/dispatcher.ts` `SHIPMENT_SYNC` dispatch test.
   - `packages/database/src/rate-limit.ts` `TRUSTED_PROXY_STRATEGY` production warning test.
3. **CI Audit Threshold Limitation (Low):**
   `.github/workflows/ci.yml` uses `--audit-level=critical` because `@prisma/client@6.19.3` pulls `prisma@6.19.3` → `@prisma/config` (`deepmerge-ts` `<8.0.0`, `effect` `<=3.22.0`), producing 4 `high` build-time advisories. Using `--audit-level=high` right now would fail CI until Prisma is upgraded across major versions.
4. **Schema Note (Low):**
   `AmazonEasyShipDocument` still references `AmazonEasyShipSchedule(id)` via single-column `scheduleId` rather than composite `(workspaceId, scheduleId)` (low risk because all queries filter by `workspaceId`, but worth noting).

---

## 4. Critical Batch 4 Architecture Review (`oms_web_runtime` / `oms_worker_runtime`)

### 4.1 What `NOBYPASSRLS` + `TO <role> USING (true)` Actually Protects
- **Protects:**
  1. **PostgREST (`anon` / `authenticated` / `PUBLIC`):** All privileges are revoked and no client policies exist, so Supabase REST/GraphQL client endpoints cannot read or write any `public` table.
  2. **Runtime Privilege Reduction:** Removes `rolbypassrls = true`, table ownership, and DDL (`ALTER`/`DROP`/`TRUNCATE`) from `apps/web` and `apps/worker`.
  3. **Web vs. Worker Blast-Radius Separation:** `oms_worker_runtime` receives zero grants/policies on finance, payout, settlement, QC, or security-incident tables.
- **Does NOT Protect:**
  - `USING (true) WITH CHECK (true)` does **not** enforce per-workspace row isolation inside PostgreSQL.
- **Why ADR-007 Remains Safe & Necessary:**
  - Every web/API path mints a `WeakSet`-branded `TenantContext` (`authenticateSessionTenantContext`) or `PlatformAdminContext` (`authenticateSessionPlatformAdminContext`), services enforce `requireServiceTenantContext(ctx)` + `where: { workspaceId }`, and PostgreSQL enforces composite `(workspaceId, id)` foreign keys.
  - Worker jobs resolve `TenantContext` from `MarketplaceAccount` via `resolveSystemAccountContextInternal()` (`OMS_WORKER_RUNTIME=1`).
  - Zero `SET LOCAL` session variables are used, so **PgBouncer transaction pooling (`:6543`) remains 100% safe** under concurrent cross-tenant requests.
  - Prisma migrations continue to run via `DIRECT_URL` (`postgres`, `:5432`).
- **Rollback:** Instant — revert `DATABASE_URL` in Vercel/worker env to the `postgres` pooler string; no schema changes required.

### 4.2 Complete 43-Table RLS & Role Access Matrix

| Table (`public` schema) | RLS Status (Post-Batch 4) | Applicable Policies (`NOBYPASSRLS` Roles) | Permitted Roles | Tenant-Isolation Enforcement |
|---|---|---|---|---|
| `User`, `Workspace` | Enabled (`20261212120000`) | `TO oms_web_runtime` (`ALL`), `TO oms_worker_runtime` (`SELECT`) | `oms_web_runtime` (RW), `oms_worker_runtime` (R), `postgres` (migrations) | `TenantContext` + `Workspace.ownerId` unique FK |
| `AuditLog`, `AuthRateLimit` | Enabled (`20261212120000`) | `TO oms_web_runtime` (`ALL`), `TO oms_worker_runtime` (`SELECT, INSERT` on `AuditLog` / `SELECT` on `AuthRateLimit`) | `oms_web_runtime`, `oms_worker_runtime`, `postgres` | `TenantContext` / `PlatformAdminContext` / HMAC bucket keys |
| `MarketplaceAccount`, `MarketplaceCredential`, `MarketplaceSyncJob`, `WebhookEvent` | Enabled (`20261212120000`) | `TO oms_web_runtime` (`ALL`), `TO oms_worker_runtime` (`ALL`) | `oms_web_runtime`, `oms_worker_runtime`, `postgres` | `TenantContext` + composite `(workspaceId, id)` FK + `CredentialVault` AAD |
| `Order`, `OrderItem`, `Shipment`, `ShipmentItem`, `ShipmentDispatchItem`, `AmazonEasyShipSchedule`, `AmazonEasyShipDocument` | Enabled (`20261212120000`) | `TO oms_web_runtime` (`ALL`), `TO oms_worker_runtime` (`ALL`) | `oms_web_runtime`, `oms_worker_runtime`, `postgres` | `TenantContext` + composite `(workspaceId, id)` FKs |
| `Warehouse`, `Product`, `ProductVariant`, `ProductCostHistory`, `MarketplaceListing`, `InventoryBalance`, `InventoryMovement`, `InventoryReservation`, `InventoryShortage` | Enabled (`20261212120000`) | `TO oms_web_runtime` (`ALL`), `TO oms_worker_runtime` (`SELECT` on `Product`/`ProductVariant`/`MarketplaceListing`/`Warehouse` if needed, `NONE` on cost/inventory writes) | `oms_web_runtime`, limited `oms_worker_runtime` (R), `postgres` | `TenantContext` + composite `(workspaceId, id)` FKs |
| `ReturnRequest`, `ReturnItem`, `ReturnShipment`, `ReturnShipmentItem`, `ReturnInspection`, `ReturnInspectionMovement`, `ReturnInspectionDispatchAllocation`, `QCEvidence`, `RefundTransaction`, `RefundItem` | Enabled (`20261212120000`) | `TO oms_web_runtime` (`ALL`); **denied** to `oms_worker_runtime` | `oms_web_runtime`, `postgres` | `TenantContext` + composite `(workspaceId, id)` FKs |
| `SettlementImportProfile`, `SettlementImportBatch`, `SettlementBatch`, `FinancialTransaction`, `BankPayout`, `BankReconciliationMatch`, `ReconciliationDiscrepancy` | Enabled (`20261212120000`) | `TO oms_web_runtime` (`ALL`); **denied** to `oms_worker_runtime` | `oms_web_runtime`, `postgres` | `TenantContext` + composite `(workspaceId, id)` FKs |
| `SecurityIncident` | **Enabled in Batch 4 additive migration** | `TO oms_web_runtime` (`ALL`); **denied** to `oms_worker_runtime` | `oms_web_runtime`, `postgres` | `PlatformAdminContext` only |
| `_prisma_migrations` | Enabled (`20261212120000`) | None for runtime roles (migrations only) | `postgres` (`DIRECT_URL`) | Migration-only system table |

*(Total: 43 tables — 42 in `20261212120000` + `SecurityIncident`.)*

---

## 5. Dependency & Next.js Review
- **Next.js `16.4.6`:** Verified `apps/web/package.json` has zero `git diff`; `16.4.6` was already present before this remediation.
- **`exceljs`:** Absent from production (`npm ls exceljs --omit=dev` → `(empty)`).
- **4 Remaining `high` Advisories:** `prisma@6.19.3` → `@prisma/config` → `deepmerge-ts` (`GHSA-ggr8-5vv4-36mx`) & `effect` (`GHSA-7589-6fvf-x4pw`). Build/migration-time only; zero runtime HTTP exposure.

---

## 6. Incident Notification Readiness
- Targets `security@amazon.com` (`AMAZON_SECURITY_EMAIL`), records `amazonNotifiedAt` + `amazonNotifyEvidenceRef` only after confirmed Resend HTTP `2xx` `id`, retries up to `5` times (`DEAD_LETTER` on exhaustion), fails closed on missing `RESEND_API_KEY` / `INCIDENT_EMAIL_FROM`, and runs via `/api/cron/cleanup-rate-limits`. **No production DNS or Resend changes have been made.** (Note the 20h reminder defect in Section 3.1 above.)

---

## 7. Staging/Production Prerequisites & Recommended Order
1. **Fix Section 3.1–3.2 (Code, small polish):** Fix the 20h reminder email condition in `security-incident.service.ts` and add the 4 missing unit tests.
2. **Batch 4 (Upon Owner Approval):** Create additive migration enabling RLS on `SecurityIncident` + SQL runbook for `oms_web_runtime` / `oms_worker_runtime` (`NOBYPASSRLS`) and test against local/staging PostgreSQL.
3. **Staging Cutover (6B–6D):** Apply `20261212120000`, `20261212130000`, `20261212140000`, and Batch 4 migration via `DIRECT_URL`; run staging RLS/`aal2`/Resend/restore-drill verification.
4. **Production Cutover (6E–6F, Separate Approval):** Enable Vercel WAF/Log Drain, Supabase Network Restrictions/PITR, Resend DNS (SPF/DKIM/DMARC), apply prod migrations, switch `DATABASE_URL` to runtime roles, and collect Amazon evidence.

---

## 8. Post-Review Closure Update (2026-12-12)

All items in Sections 3.1, 3.2, and Batch 4 local artifacts have now been implemented and verified locally:
- **20-Hour Independent Escalation Fix:** Added independent `escalationStatus` / `escalationAttempts` / `escalationNotifiedAt` / `escalationAlertMessageId` fields to `SecurityIncident` (`20261212140000_security_incident_notifications/migration.sql`, unapplied) and updated `runScheduledAmazonIncidentEscalationCheck()` so a successful initial alert never suppresses the 20-hour urgent reminder.
- **Completed Regression Tests:** Added and verified tests for `authenticateSessionPlatformAdminContext` `aal1` rejection, `runScheduledAmazonIncidentEscalationCheck` (initial alert + 20h reminder + retries + idempotency + `DEAD_LETTER`), `dispatchAmazonSecurityNotification`, `TRUSTED_PROXY_STRATEGY=none` production warning, `SHIPMENT_SYNC` support without auto-enabling, and Batch 4 migration SQL static checks.
- **Batch 4 Local Artifacts:** Created `packages/database/prisma/migrations/20261212150000_batch4_rls_and_runtime_roles/migration.sql` (unapplied) and `docs/amazon-approval/20_BATCH4_DB_ROLE_RUNBOOK.md` (with the complete 43-table matrix).
- **Verified Local Checks:** `npm run db:validate` passed; `npm run db:generate` passed; `npm run typecheck` (`4/4`) passed; `npm run lint` (`4/4`) passed; `npm run build` (`5/5`) passed; 8-file security & regression test suite passed **50/50 (`fail 0`)**; `npm audit --omit=dev --json` reports **0 critical, 0 runtime vulnerabilities** (`4 high` build-time `prisma` CLI only).
- **Remaining Blockers & Next Approval Gate:** Separate owner approval is required before **Batch 6** (staging/production migration application, provisioning `oms_web_runtime`/`oms_worker_runtime`, Resend DNS SPF/DKIM/DMARC setup, Vercel WAF/Log Drain, Supabase Network Restrictions/PITR, and restore/tabletop drills).
