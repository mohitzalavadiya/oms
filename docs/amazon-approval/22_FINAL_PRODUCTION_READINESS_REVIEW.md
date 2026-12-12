# SelloOMS — Final Production Readiness Review & Batch 6 Closure Report

**Review Date:** 2026-12-12  
**Mode:** Evidence-Backed Readiness Assessment (No fabricated staging/production evidence)  
**Final Verdict:** **NOT READY FOR PRODUCTION**

---

## 1. Batch 6 Sub-Batch Status & Missing Staging Prerequisites

| Sub-Batch | Status | Findings & Exact Blockers |
|---|---|---|
| **Batch 6A (Local Pre-Staging Readiness)** | **COMPLETE** | `db:validate`, `db:generate`, `typecheck` (`4/4`), `lint` (`4/4`), `build` (`5/5`), and `50/50` security/regression tests passed. `exceljs` removed from production (`npm ls exceljs --omit=dev` → `(empty)`). |
| **Batch 6B (Staging Execution)** | **BLOCKED** | No separate staging Supabase project, staging `DIRECT_URL` / `DATABASE_URL`, `.vercel/` link, `vercel`/`supabase`/`psql`/`pg_dump` CLI, `RESEND_API_KEY`, or `CREDENTIAL_ENCRYPTION_KEYS` exist in this environment (`.env` points only to dev project `bohmjazeyjtjklmvzqko`). |
| **Batch 6C (Live Staging Validation)** | **BLOCKED** | Blocked on Batch 6B (requires live staging PostgreSQL, PgBouncer `:6543`, `oms_web_runtime` / `oms_worker_runtime`, and deployed staging app/worker). |
| **Batch 6D (External Evidence & Restore Drill)** | **BLOCKED** | Blocked on owner/external access for Resend DNS (SPF/DKIM/DMARC), Vercel WAF/Log Drain, Supabase Network Restrictions/PITR, and staging/prod backup restore drill. |
| **Batch 6E / 6F (Production Change Plan & Cutover)** | **NOT STARTED (Awaiting 6B–6D + Approval)** | Production changes remain unapproved and untouched. |

### Reconciled RLS Table-Count Inventory (`public` schema = 43 tables)
- `20261212120000_enable_rls_public_tables`: Enables RLS on **42** tables (`41` application tables + `_prisma_migrations`) and revokes `anon`, `authenticated`, `PUBLIC`.
- `20261212130000_security_password_expiry_and_incidents`: Creates `SecurityIncident` (**43rd** table).
- `20261212150000_batch4_rls_and_runtime_roles`: Enables RLS on `SecurityIncident`, revokes `anon`/`authenticated`/`PUBLIC`, fails closed if `oms_web_runtime` or `oms_worker_runtime` is missing, creates `oms_web_runtime_all` on **42** application tables (all except `_prisma_migrations`), and creates `oms_worker_runtime_all` on **23** operational tables (including `InventoryBalance`, `InventoryMovement`, `InventoryReservation`, `InventoryShortage`).

---

## 2. Final Production Readiness Matrix (16 Required Domains)

| # | Domain | Status | Evidence & Remaining Limitations |
|---|---|---|---|
| 1 | **Authentication & Account Security** | **VERIFIED** (Local) | `authenticateSessionTenantContext` / `authenticateSessionPlatformAdminContext`, HMAC `oms_last_active` 7-day inactivity cookie, `/auth/callback`, `50/50` tests + `build` passed. Live Supabase Auth Dashboard settings remain **NOT VERIFIED**. |
| 2 | **Password & MFA Enforcement** | **PASS WITH LIMITATION** | 12+ char complexity, 365-day expiry (`isPasswordExpired(null) === true`), and `aal2` MFA enforced across SSR & `/api/*` with `/settings/account` opt-out; `50/50` tests passed. Live Supabase Auth Dashboard TOTP/12-char toggle not yet verified externally. |
| 3 | **Tenant Isolation** | **PASS WITH LIMITATION** | `WeakSet`-branded `TenantContext`, `workspaceId` service scoping, and composite `(workspaceId, id)` FKs verified locally (`AmazonEasyShipDocument` uses single `scheduleId` FK; live PgBouncer cross-tenant test pending Batch 6C). |
| 4 | **Database Roles, RLS, Grants & Migrations** | **BLOCKED** | All 4 migrations (`120000`, `130000`, `140000`, `150000`) & `20_BATCH4_DB_ROLE_RUNBOOK.md` are prepared and statically verified, but **unapplied**; live `oms_web_runtime` / `oms_worker_runtime` (`NOBYPASSRLS`) not yet provisioned. |
| 5 | **Web & Worker Runtime Security** | **PASS WITH LIMITATION** | `OMS_WORKER_RUNTIME=1`, ESLint `no-restricted-imports`, `127.0.0.1` `/healthz`, `SHIPMENT_SYNC` dispatcher guard, secret redaction verified locally. Live worker `ORDER_SYNC` under `oms_worker_runtime` pending Batch 6C. |
| 6 | **Marketplace Credentials & Amazon Integration** | **VERIFIED** (Local) | AES-256-GCM + AAD `CredentialVault`, HMAC OAuth state + one-time `AuditLog` nonce, non-PII Orders `v2026-01-01`, Easy Ship India `A21TJRUUN4KGV` only, in-memory PDF streaming. Live prod `CREDENTIAL_ENCRYPTION_KEYS` backup pending Batch 6D. |
| 7 | **Incident Response & Amazon Notification** | **BLOCKED** | `sendResendEmail`, `dispatchAmazonSecurityNotification` (`security@amazon.com`), independent 20h reminder, 5-attempt retry/`DEAD_LETTER`, and `/api/cron/cleanup-rate-limits` wiring verified by mocked tests. Real `RESEND_API_KEY`, verified sender domain (SPF/DKIM/DMARC), and controlled live delivery test pending Batch 6B/6D. |
| 8 | **Dependency & Supply-Chain Security** | **PASS WITH LIMITATION** | `exceljs` removed from production (`npm ls exceljs --omit=dev` → `(empty)`). `npm audit --omit=dev --json`: **0 critical, 0 runtime vulnerabilities** (`4 high` remaining are `prisma@6.19.3` / `@prisma/config` build-time CLI only). |
| 9 | **File Upload & Archive Safety** | **VERIFIED** (Local) | `read-excel-file/universal-single-thread` + `fflate` Zip Slip (`../`), macro (`vbaproject.bin`), zip-bomb (`25 MB` / `500` entries), formula (`<f>`), and magic-byte checks verified (`phase3-6-batch2-settlement-import.test.mjs`). |
| 10 | **API Security & Rate Limiting** | **PASS WITH LIMITATION** | `AuthRateLimit` PostgreSQL throttling, `CRON_SECRET` timing-safe auth, `/api/returns/qc-evidence` `401` fix, and `TRUSTED_PROXY_STRATEGY` production warning verified. Prod env `TRUSTED_PROXY_STRATEGY=reverse-proxy` not yet set; 9 of 11 `/api/*` routes lack per-route rate limits. |
| 11 | **Vercel Infrastructure & Network Controls** | **NOT VERIFIED** | Next.js security headers (`next.config.ts`) verified in code; Vercel Firewall/WAF, DDoS, Deployment Protection, and Log Drains are unconfigured/unverified externally (Hobby vs Pro ~\$20/mo). |
| 12 | **Supabase Security, Backup & Recovery** | **NOT VERIFIED** | Private Storage buckets (`oms-qc-evidence`, `oms-settlement-imports`) verified in code; Supabase Network Restrictions (IP allowlist), daily backups, and PITR unverified externally (Free vs Pro ~\$25/mo). |
| 13 | **Monitoring, Logging & Operational Alerting** | **BLOCKED** | Structured worker JSON logger and `AuditLog` redaction verified; external SIEM/log-drain alerting and live Resend operator alerts not yet configured. |
| 14 | **CI/CD & Deployment Safeguards** | **VERIFIED** (Local) | `.github/workflows/ci.yml` (`db:validate`, `db:generate`, `typecheck`, `lint`, `test`, `npm audit --omit=dev --audit-level=critical`) added; GitHub branch protection rules not yet verified externally. |
| 15 | **Backup Restoration & Rollback** | **BLOCKED** | Rollback procedures documented (`20_BATCH4_DB_ROLE_RUNBOOK.md`); **zero** backup restore drills executed (`09_BACKUP_AND_DISASTER_RECOVERY.md`). |
| 16 | **Outstanding External Dependencies** | **BLOCKED** | Staging Supabase project + credentials, Vercel project link + env vars, Resend API key + DNS (SPF/DKIM/DMARC), endpoint Defender/BitLocker screenshots, and Amazon SPP review. |

---

## 3. Exact Next Actions Required From Owner

1. **Provide Staging Target & Credentials (for Batch 6B/6C):**
   - Designate or create a staging Supabase project (separate from `bohmjazeyjtjklmvzqko` dev) and provide staging `DIRECT_URL` / `DATABASE_URL` / `RESEND_API_KEY` / `INCIDENT_EMAIL_FROM` / `INCIDENT_ALERT_EMAIL_TO` (controlled test inbox) / `CREDENTIAL_ENCRYPTION_KEYS`, or execute Steps 1–5 of `docs/amazon-approval/20_BATCH4_DB_ROLE_RUNBOOK.md` in the staging Supabase SQL Editor.
2. **Resend Sender Domain (for Batch 6D):** Verify `sellooms.com` (or subdomain) SPF, DKIM, and DMARC records in DNS and Resend Dashboard.
3. **Infrastructure Tier Decision (for Prod Readiness):** Confirm budget/approval for Supabase Pro (~\$25/mo for PITR + Network Restrictions), Vercel Pro (~\$20/mo for custom WAF + Log Drains), and worker static-IP hosting (~\$5–\$10/mo).
