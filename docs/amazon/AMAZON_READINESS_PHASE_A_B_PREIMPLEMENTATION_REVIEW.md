# SelloOMS — Amazon Readiness Phase A/B Pre-Implementation Review

**Review Date:** 2026-12-14  
**Mode:** Strict Read-Only Review (Zero edits to existing files, DB, roles, env, DNS, or provider settings)

---

## 1. Exact Owner Placeholders

| Placeholder | Locations | Meaning & Required Information |
|---|---|---|
| `[OWNER_FULL_NAME]` | `07_INCIDENT_RESPONSE_PLAN.md:6`, `24_AMAZON_DEVELOPER_PROFILE_ANSWERS.md:9,36`, `25_AMAZON_RESUBMISSION_COVER_LETTER.md:5,29` | Legal full name of the solo developer/operator acting as Incident Management PoC. |
| `[OWNER_SECURITY_EMAIL]` | `07_INCIDENT_RESPONSE_PLAN.md:6`, `24_AMAZON_DEVELOPER_PROFILE_ANSWERS.md:9`, `25_AMAZON_RESUBMISSION_COVER_LETTER.md:30` | Monitored security contact email (e.g., `security@sellooms.in` or owner's primary monitored email) for Amazon & incident alerts. |
| `[OWNER_PHONE]` | `07_INCIDENT_RESPONSE_PLAN.md:6`, `24_AMAZON_DEVELOPER_PROFILE_ANSWERS.md:9`, `25_AMAZON_RESUBMISSION_COVER_LETTER.md:30` | Direct 24/7 phone number for SEV-1 / Amazon Information incident escalation. |
| `[SUBMISSION_DATE]` | `25_AMAZON_RESUBMISSION_COVER_LETTER.md:3` | Actual ISO/calendar date when the cover letter or follow-up response is submitted. |

*(Note: `25_AMAZON_RESUBMISSION_COVER_LETTER.md:5` also still references `app.sellooms.com` and should be updated to `app.sellooms.in` when filling placeholders.)*

---

## 2. Security Control Evidence Matrix (Enabled vs. Documented/Recommended)

| Control | Actual Status | Evidence |
|---|---|---|
| 12+ char password + complexity + 365-day expiry (`null` fail-closed) | **Enabled in Code** (`User.passwordChangedAt` migration `130000` unapplied) | `constants.ts`, `validation/index.ts`, `tenant-context.ts` |
| Mandatory TOTP MFA (`aal2`) across SSR & `/api/*` | **Enabled in Code** (Supabase Auth Dashboard toggle unverified) | `tenant-context.ts`, `session.ts`, `settings/account/page.tsx` |
| `CredentialVault` (AES-256-GCM + AAD) | **Enabled in Code** (`CREDENTIAL_ENCRYPTION_KEYS` env required) | `credential-vault.ts`, `aad.ts`, `key-ring.ts` |
| `SecurityIncident` + Resend 24h/20h durable retry | **Enabled in Code** (`130000`/`140000` unapplied; `RESEND_API_KEY` & DNS pending) | `security-incident.service.ts`, `/api/cron/cleanup-rate-limits` |
| RLS on all 43 `public` tables + `oms_web_runtime`/`oms_worker_runtime` (`NOBYPASSRLS`) | **Prepared Locally Only (Unapplied)** | `120000`, `150000`, `20_BATCH4_DB_ROLE_RUNBOOK.md` |
| Vercel WAF/Log Drain, Supabase Network Restrictions/PITR, Endpoint Defender/BitLocker | **Documented / Recommended Only (Not Verified)** | Pending external configuration & screenshots |

---

## 3. External Configuration Checklist (No Secrets Exposed)

### Supabase Checklist
- [ ] **Auth Settings:** Enable TOTP MFA; set minimum password length to `12`.
- [ ] **Storage Buckets:** Confirm `oms-qc-evidence` and `oms-settlement-imports` are **Private**.
- [ ] **Backups & Network:** Enable daily backups + PITR (Pro plan) and Network Restrictions IP allowlist (when static egress IPs are ready).
- [ ] **Database Roles & Migrations:** Execute `20_BATCH4_DB_ROLE_RUNBOOK.md` Steps 1–5 (`DIRECT_URL` `:5432`).

### Vercel Checklist
- [ ] **Env Vars (Server-Only):** Set `OMS_ENFORCE_MFA=true`, `TRUSTED_PROXY_STRATEGY=reverse-proxy`, `TRUSTED_PROXY_HOPS=1`, `CRON_SECRET`, `SESSION_INACTIVITY_SECRET`, `AUTH_THROTTLE_SECRET`, `CREDENTIAL_ENCRYPTION_KEYS`, `CREDENTIAL_ENCRYPTION_ACTIVE_KEY_VERSION`, `RESEND_API_KEY`, `INCIDENT_EMAIL_FROM`, `INCIDENT_ALERT_EMAIL_TO`, and `DATABASE_URL` (`oms_web_runtime` via `:6543`).
- [ ] **Security & Monitoring:** Enable Deployment Protection, HTTPS/TLS, Vercel Firewall/WAF, and Log Drain (Pro plan).

### Resend DNS Checklist
- [ ] Add Resend **DKIM** (`TXT`), **SPF** (`TXT`/`MX` on send subdomain), and **DMARC** (`TXT` `_dmarc.sellooms.in`) DNS records; verify **Verified** status in Resend Dashboard and run one controlled-inbox delivery test.

---

## 4. Detailed Migration & Database-Role Review (`20261212120000`–`150000`)

- **SQL Correctness & Ordering:** `120000` (42 tables RLS + `anon`/`authenticated`/`PUBLIC` revoke) → `130000` (`User.passwordChangedAt` + `SecurityIncident`) → `140000` (12 notification/escalation columns) → `150000` (`SecurityIncident` RLS + fail-closed `RAISE EXCEPTION` if `oms_web_runtime` or `oms_worker_runtime` missing + `oms_web_runtime_all` on 42 app tables + `oms_worker_runtime_all` on 23 operational tables including `InventoryBalance`, `InventoryMovement`, `InventoryReservation`, `InventoryShortage`).
- **Least-Privilege & Exclusions:** `oms_worker_runtime` (`NOBYPASSRLS`) has zero access to `BankPayout`, `SettlementImportBatch`, `FinancialTransaction`, `QCEvidence`, `SecurityIncident`, `ProductCostHistory`, and `_prisma_migrations`.
- **PgBouncer & Rollback:** Zero `SET LOCAL` or `FORCE ROW LEVEL SECURITY` -> 100% compatible with PgBouncer `:6543` transaction pooling. Instant rollback by reverting `DATABASE_URL` to `postgres` pooler string.

---

## 5. ADR-007 Compatibility Assessment

**Fully Compatible.** `USING (true)` provides **role-level** isolation (blocking PostgREST `anon`/`authenticated` and separating worker from finance/QC/incident tables), while `ADR-007` (`TenantContext` `WeakSet` + mandatory `workspaceId` scoping + composite `(workspaceId, id)` FKs) remains the **workspace-level** tenant boundary.

---

## 6. Safe-Now vs. Approval-Dependent Actions

### Safe Now (While Case `24329919721` Is Under Review)
1. Fill `[OWNER_*]` placeholders in `07_`, `24_`, `25_` (and fix `app.sellooms.com` -> `app.sellooms.in` in `25_`).
2. Enable Supabase Auth 12-char + TOTP MFA and verify Private Storage buckets.
3. Verify Resend DNS (SPF/DKIM/DMARC) and capture Windows Defender AV + BitLocker screenshots.
4. Execute solo tabletop walkthrough and log in `14_SECURITY_REVIEW_AND_TABLETOP_LOG.md`.

### Approval-Dependent (Wait for Explicit Owner / Amazon Approval)
1. Provision `oms_web_runtime`/`oms_worker_runtime` and apply `120000`–`150000` in staging/production (`20_BATCH4_DB_ROLE_RUNBOOK.md`).
2. Upgrade Vercel/Supabase plans (WAF/Log Drain/PITR/Network Restrictions) and run staging/prod restore drill.
3. Register Production SP-API app client (blocked until Case `24329919721` approval) and run local named-tunnel real-seller test.

---

## 7. Consolidated Remediation Sequence

1. **Phase A (Safe Now):** Fill `[OWNER_*]` PoC details, configure Supabase Auth TOTP/12-char, verify Resend DNS, capture endpoint AV/BitLocker evidence, log tabletop.
2. **Phase B (Staging/Prod Infra Cutover):** Provision `oms_web_runtime`/`oms_worker_runtime` → `prisma migrate deploy` (`DIRECT_URL`) → apply `GRANT`s → switch `DATABASE_URL` (`:6543`) → enable Vercel WAF/Log Drain & Supabase PITR/Network Restrictions → run restore drill & controlled Resend test.
3. **Phase C (Post-Case `24329919721` Approval):** Register Production SP-API app client → confirm Easy Ship / `POST_EASYSHIP_DOCUMENTS` roles → execute local named-tunnel real-seller OAuth + `ORDER_SYNC` + Easy Ship verification.
