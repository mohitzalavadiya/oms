# SelloOMS — Batch 6A Pre-Staging Readiness Audit

**Audit Date:** 2026-12-12  
**Mode:** Strict Read-Only Readiness Audit (No migrations applied, no roles created, no env/DNS/infra modified)  
**Verdict:** **READY FOR STAGING APPROVAL** *(Both Batch 6A blockers remediated locally)*

---

## 1. Migration Review (All 4 Unapplied Migrations)

| Order | Migration | Scope & Dependencies | Idempotency & Rollback Safety |
|---|---|---|---|
| 1 | `20261212120000_enable_rls_public_tables` | Enables RLS (without `FORCE ROW LEVEL SECURITY`) on 42 `public` tables (`_prisma_migrations` + 41 app tables) and revokes `anon`/`authenticated`/`PUBLIC` on existing & future tables/sequences. | Idempotent (`ALTER TABLE ... ENABLE ROW LEVEL SECURITY` & `REVOKE ALL` are repeatable). Safe for existing data. |
| 2 | `20261212130000_security_password_expiry_and_incidents` | Adds nullable `User.passwordChangedAt` (`TIMESTAMP(3)`) and creates `SecurityIncident` + `SecurityIncidentSeverity` / `SecurityIncidentStatus` enums. | Additive, compatible with existing `User` rows (existing `null` timestamps force password rotation via `isPasswordExpired(null) === true`). |
| 3 | `20261212140000_security_incident_notifications` | Adds 12 durable notification & escalation columns (`notificationStatus`, `notificationAttempts`, `escalationStatus`, etc.) to `SecurityIncident`. Depends on `130000`. | Uses `ADD COLUMN IF NOT EXISTS` with safe defaults (`'PENDING'`, `0`). |
| 4 | `20261212150000_batch4_rls_and_runtime_roles` | Enables RLS on `SecurityIncident`, revokes `anon`/`authenticated`/`PUBLIC`, fails closed (`RAISE EXCEPTION`) if `oms_web_runtime` or `oms_worker_runtime` is missing, and creates `oms_web_runtime_all` (42 app tables) + `oms_worker_runtime_all` (23 operational tables including `Inventory*`). Depends on `130000` and Step 1 role provisioning. | Uses `DROP POLICY IF EXISTS` + `CREATE POLICY`. Fail-closed guard guarantees policies are never silently skipped. |

**Table Coverage:** All **43** `public` tables (`42` in `120000` + `SecurityIncident` in `150000`) have RLS enabled and `anon`/`authenticated`/`PUBLIC` revoked.

---

## 2. Runtime Role Review (`20_BATCH4_DB_ROLE_RUNBOOK.md`)

- **`oms_web_runtime` (`NOBYPASSRLS`, `NOSUPERUSER`, `NOCREATEDB`, `NOCREATEROLE`):**
  - Has `SELECT, INSERT, UPDATE, DELETE` on all 42 application tables (`_prisma_migrations` excluded) + `USAGE, SELECT` on sequences.
  - Supports `TenantContext`, `PlatformAdminContext`, `AuthRateLimit` (`$executeRaw`), `pg_notify` (`cron-trigger.service.ts`), and all `apps/web` services over PgBouncer `:6543` (zero `SET LOCAL`).
- **`oms_worker_runtime` (`NOBYPASSRLS`) — Remediated:**
  - `apps/worker` (`ORDER_SYNC`) calls `syncAmazonOrdersForAccount` → `ingestMarketplaceOrder` and `cancelOrder` (`packages/database/src/services/order.service.ts`), which lock and write **`InventoryBalance`**, **`InventoryMovement`**, **`InventoryReservation`**, and **`InventoryShortage`** (`inventory-ledger.service.ts`, `inventory-reservation.service.ts`).
  - Both `20261212150000_batch4_rls_and_runtime_roles/migration.sql` and `20_BATCH4_DB_ROLE_RUNBOOK.md` now include those 4 inventory tables with minimum required worker grants (`InventoryBalance`: `SIU`, `InventoryMovement`: `SI`, `InventoryReservation`/`InventoryShortage`: `SIUD`).
  - Additionally, `apps/worker` `dispatcher.ts` (`AuthRateLimit`? No, worker only reads/writes `MarketplaceSyncJob`, `MarketplaceAccount`, `MarketplaceCredential`, `Order`, `OrderItem`, `Shipment`, `AmazonEasyShipSchedule`, `AmazonEasyShipDocument`, `AuditLog`, plus the 4 `Inventory*` tables above and `User`/`Workspace`/`Product`/`ProductVariant`/`Warehouse`/`MarketplaceListing` reads).
- **`DIRECT_URL` Migrations:** `prisma migrate deploy` continues to run via `DIRECT_URL` (`postgres`, port `5432`).

---

## 3. Executable Staging Tenant-Isolation Test Cases

1. **Cross-Workspace Read/Write Denial:** Authenticate Workspace A (`aal2` + `TenantContext`), attempt `GET /orders/[wsB_orderId]`, `POST /api/finance/reports/export`, and `getQcEvidenceSignedUrl` targeting Workspace B IDs → verify `403`/`404` and zero Workspace B data returned.
2. **Cross-Workspace FK Rejection (PostgreSQL Engine):** Attempt direct SQL `INSERT` into `"OrderItem"` or `"Shipment"` with Workspace A `workspaceId` and Workspace B `orderId` → verify PostgreSQL composite FK rejects with `23503` (`foreign key violation`).
3. **Unauthenticated & `aal1` Rejection:** Call `POST /api/returns/qc-evidence`, `GET /api/finance/reports/export`, `GET /api/integrations/amazon/easy-ship/documents`, and `POST /api/integrations/meesho/import/preview` unauthenticated (`401`) and with `aal1` session (`403` `MFA_REQUIRED`); verify `/settings/account` loads with `aal1` / expired password without redirect loop.
4. **Platform Admin Verification:** Sign in as `PLATFORM_ADMIN` (`aal2`), verify `/admin` loads and `listAuditLogsAdmin` succeeds; verify `BUSINESS_OWNER` receives redirect/forbidden on `/admin`.
5. **Worker Role Least-Privilege Test:** Connect to staging PostgreSQL as `oms_worker_runtime`; verify `SELECT/INSERT/UPDATE` succeeds on `MarketplaceSyncJob`, `Order`, `InventoryBalance` (once Blocker 2 is fixed), and **fails with `permission denied`** on `BankPayout`, `SettlementImportBatch`, `QCEvidence`, `SecurityIncident`, and `_prisma_migrations`.
6. **Concurrent Pooled Requests:** Fire parallel requests from Workspace A and Workspace B through PgBouncer `:6543` (`oms_web_runtime`); verify zero cross-tenant data leakage.

---

## 4. Controlled Staging Incident Notification Test Plan

*(Use `INCIDENT_ALERT_EMAIL_TO=<operator_test_inbox>` and a staging/test destination; **do NOT send test emails to `security@amazon.com`**.)*

1. **Missing Credentials:** Unset `RESEND_API_KEY`, run `runScheduledAmazonIncidentEscalationCheck()` → verify `notificationStatus = "FAILED"`, `operatorNotifiedAt = null`.
2. **Initial Alert + Independent 20h Reminder:** Create test `SecurityIncident` (`involvesAmazonInformation = true`, `detectedAt = now - 1h`), trigger `/api/cron/cleanup-rate-limits` (`CRON_SECRET`) → verify initial email delivered (`notificationStatus = "SENT"`, `operatorAlertMessageId` populated). Advance `detectedAt` to `now - 20.5h` and trigger cron again → verify **second** `[SelloOMS URGENT 24H ESCALATION]` email is delivered (`escalationStatus = "SENT"`, `escalationAlertMessageId` populated) + `AuditLog` `AMAZON_NOTIFICATION_ESCALATION_TRIGGERED`.
3. **Duplicate Scheduler Execution:** Re-trigger cron immediately → verify `0` additional emails sent.
4. **Retry & `DEAD_LETTER`:** Temporarily set invalid `RESEND_API_KEY`, trigger cron 5 times → verify `escalationAttempts = 5` and `escalationStatus = "DEAD_LETTER"`.

---

## 5. Ordered Staging Cutover Runbook & External Dependencies

| Step | Action | Downtime / Notes | External Dashboard / Cost |
|---|---|---|---|
| 1 | **Backup:** Take manual staging Supabase DB backup / snapshot. | None | Supabase Free/Pro Dashboard (`$0` staging) |
| 2 | **Provision Roles First:** Run SQL from `20_BATCH4_DB_ROLE_RUNBOOK.md` (updated with 4 `Inventory*` tables) via Supabase SQL Editor (`postgres`) to create `oms_web_runtime` & `oms_worker_runtime` (`NOBYPASSRLS`). | None | Supabase SQL Editor (`$0`) |
| 3 | **Apply Migrations:** Run `prisma migrate deploy` via `DIRECT_URL` (`:5432`) for `120000`, `130000`, `140000`, `150000`. | Brief (<5s) lock on `User` | None |
| 4 | **Configure Staging Env & Resend:** Set `OMS_ENFORCE_MFA=true`, `TRUSTED_PROXY_STRATEGY=reverse-proxy`, `RESEND_API_KEY`, `INCIDENT_EMAIL_FROM`, `INCIDENT_ALERT_EMAIL_TO`, `CREDENTIAL_ENCRYPTION_KEYS`, and switch `DATABASE_URL` (`:6543`) to `oms_web_runtime` / `oms_worker_runtime`. | Redeploy restart | Resend Free (`$0`, 3k/mo); DNS TXT/MX for domain |
| 5 | **Deploy & Verify:** Deploy `apps/web` (Vercel) & `apps/worker`; run health, auth/`aal2`, worker `ORDER_SYNC`, tenant-isolation, and controlled Resend tests. | None | Vercel Hobby (`$0` staging; Pro `~$20/mo` needed later for custom WAF/Log Drains; Supabase Pro `~$25/mo` needed later for PITR/IP restrictions) |
| 6 | **Rollback:** Revert `DATABASE_URL` to `postgres` pooler string and/or Vercel instant deployment rollback. | <1 min | None |

---

## 6. Verification Evidence Classification

- **Verified by executable tests (local):**
  - `npm run db:validate`, `npm run db:generate`, `npm run typecheck` (`4/4`), `npm run lint` (`4/4`), `npm run build` (`5/5`).
  - `50/50` unit & security regression tests (`security-remediation.test.mjs`, `phase3-6-batch2-settlement-import.test.mjs`, `pre-3-3-hardening.test.mjs`, `phase3-7-easy-ship.test.mjs`, `phase3-7-easy-ship-documents.test.mjs`, `phase3-7-batch1-amazon-oauth.test.mjs`, `phase3-7-batch2-amazon-orders.test.mjs`, `phase3-3-batch3-cron.test.mjs`), including mocked `aal1`/`aal2`, mocked Resend 20h escalation/retry/`DEAD_LETTER`, `read-excel-file` Zip Slip/formula checks, and static SQL checks.
  - `npm audit --omit=dev --json`: `0` critical, `0` runtime vulnerabilities (`4` high build-time `prisma` CLI only); `npm ls exceljs --omit=dev`: `(empty)`.
- **Verified by static inspection (local):**
  - All 4 unapplied migrations (`120000`, `130000`, `140000`, `150000`) covering all 43 `public` tables (`42` app tables + `_prisma_migrations`).
  - `oms_worker_runtime` `FOR SHARE` (`User`) and `FOR UPDATE` (`MarketplaceAccount`, `MarketplaceCredential`, `MarketplaceSyncJob`, `AmazonEasyShipSchedule`, `InventoryBalance`) lock-to-grant alignment and exclusion of finance/payout/QC/incident/cost-history tables.
  - Absence of `SET LOCAL` and `FORCE ROW LEVEL SECURITY` in all 4 migrations.
- **Requires a real staging database (untested until Batch 6B/6C):**
  - Executing Step 1 role provisioning, Step 3 `prisma migrate deploy`, and Step 4 grants on live PostgreSQL.
  - Live `pg_roles`, `pg_tables`, `pg_policies`, and `anon`/`authenticated` PostgREST denial checks.
  - Live PgBouncer `:6543` concurrent cross-workspace tests and `oms_worker_runtime` `ORDER_SYNC` execution.
- **Requires external provider / dashboard evidence (untested until Batch 6B/6D/6F):**
  - Staging DB backup/snapshot, Resend SPF/DKIM/DMARC verification & live test email delivery, Vercel env/WAF/Log Drain, and Supabase Network Restrictions/PITR.

---

## 7. Conclusion

**READY FOR STAGING APPROVAL**

Both previously identified Batch 4 blockers have been remediated locally:
1. **Deterministic Cutover Order:** `20261212150000_batch4_rls_and_runtime_roles/migration.sql` fails closed (`RAISE EXCEPTION`) if `oms_web_runtime` or `oms_worker_runtime` is missing, and `20_BATCH4_DB_ROLE_RUNBOOK.md` enforces Step 1 (idempotent role provisioning) → Step 2 (verify `pg_roles`) → Step 3 (`prisma migrate deploy`) → Step 4 (idempotent grants & `pg_policies` verification) → Step 5 (switch `DATABASE_URL`).
2. **Worker Inventory Tables:** `InventoryBalance`, `InventoryMovement`, `InventoryReservation`, and `InventoryShortage` are included with minimum privileges in both `20261212150000` and `20_BATCH4_DB_ROLE_RUNBOOK.md`.
