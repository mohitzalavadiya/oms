# SelloOMS — Amazon SP-API Network Security & Infrastructure Audit

**Audit Date:** 2026-12-12  
**Audit Mode:** Strict Read-Only Inspection & Evidence Assessment  
**Target Repository:** `oms` (`apps/web`, `apps/worker`, `packages/database`, `packages/shared`, `packages/config`)  
**Scope:** Amazon SP-API Developer Profile Security Requirements — Network Security Controls (Firewalls, IDS/IPS, Antivirus/Anti-Malware, Network Segmentation), Incident Response & Escalation, Infrastructure Connectivity, and Supporting Evidence.

---

## 1. Executive Summary

**Overall Readiness Verdict:** **NOT READY** to claim full compliance with Amazon SP-API network-security and incident-notification requirements.

SelloOMS has strong **application-layer security controls** implemented locally in code—including AES-256-GCM + AAD `CredentialVault` encryption, capability-branded `TenantContext` / `PlatformAdminContext`, composite workspace foreign keys, PostgreSQL-backed `AuthRateLimit`, strict `AuditLog` secret redaction, 12-character password complexity/expiry (`365` days), `aal2` MFA enforcement on `requireAuth()`, and non-PII Amazon Orders `v2026-01-01` synchronization.

However, **critical production, perimeter, and operational gaps** remain between local application code and what Amazon's security review requires:

1. **No Verified Production Infrastructure / Perimeter Evidence:** There is no `vercel.json`, no `.github/workflows/*` CI/CD pipeline, and no external provider evidence in the repository for Vercel Firewall/WAF, DDoS mitigation, Supabase Network Restrictions (IP allowlisting), Supabase PITR/backups, or production runtime DB role verification. All live cloud settings are **NOT VERIFIABLE** from the repository alone.
2. **No True Network/Host IDS/IPS:** SelloOMS has application-level rate limiting (`AuthRateLimit`) and `AuditLog` recording, but **zero** network intrusion detection/prevention (IDS/IPS), **zero** automated suspicious-login/API-anomaly alerting, and **no** verified managed WAF/IDS configuration.
3. **Database RLS & Role Exposure:** Migration `20261212120000_enable_rls_public_tables` is **unapplied** in production (per `docs/amazon-approval/13_SECURITY_CONTROL_EVIDENCE_REGISTER.md`), and the new `SecurityIncident` table (created in `20261212130000_security_password_expiry_and_incidents`) is **omitted** from `20261212120000`. Furthermore, Prisma runtime uses the privileged `postgres` role (`rolbypassrls = true`, per `20261212120000` documentation; live production DB role is **NOT VERIFIABLE** in this read-only audit).
4. **Incident Notification Does Not Send Alerts or Emails:** `security-incident.service.ts` and `/api/cron/cleanup-rate-limits` only write `SecurityIncident` and `AuditLog` database records. There is **no** email transport (`nodemailer`, `resend`, SMTP, etc.) or webhook integration to notify the operator or `security@amazon.com` within 24 hours.
5. **Application Enforcement Gaps Found During Regression Check:**
   - `requireWorkspace()` and `requirePlatformAdmin()` delegate to `authenticateSessionTenantContext()` / `authenticateSessionPlatformAdminContext()`, which **do not verify `aal2` MFA** (only `requireAuth()` checks `aal2`), leaving API routes that call `authenticateSessionTenantContext` directly (such as `/api/finance/*`, `/api/integrations/*`) without server-side `aal2` enforcement.
   - `TRUSTED_PROXY_STRATEGY` defaults to `"none"` in `packages/database/src/rate-limit.ts`, causing `extractClientIp()` in production to return `"unknown_source"` and `checkRateLimit()` to run in `degradedMode: true` (skipping DB rate-limit writes) unless explicitly configured.
   - `apps/worker/src/dispatcher.ts` omits `"SHIPMENT_SYNC"` from its `isSupported` guard (line 145), releasing Easy Ship sync jobs as unsupported even though `shipmentSyncExecutor` is wired in `apps/worker/src/index.ts`.
6. **Production Dependency Vulnerabilities:** `npm audit --omit=dev --json` reports **12 vulnerabilities** (`6 high`, `6 moderate`, `0 critical`), including `exceljs` (direct production dependency used at runtime in `packages/shared/src/settlement-import.ts` for parsing seller `.xlsx` files) pulling in `unzipper <=0.12.4` (CWE-22 Zip Slip, CVSS 8.1).

---

## 2. Verified Production Architecture

### 2.1 Component Inventory & Network Trust Boundaries

| Component | Classification | Verified Implementation / Location | Network Location & Verification |
|---|---|---|---|
| Public Marketing Site (`sellooms-marketing`) | **Publicly accessible** (separate repo/deployment) | Documented in `docs/amazon-approval/01_APPLICATION_ARCHITECTURE.md`; no DB/Supabase deps | External repo; live deployment **NOT VERIFIABLE** |
| SelloOMS Web App (`apps/web`, Next.js 16.4.6) | **Publicly accessible** (edge) / **Server-side** (SSR, Server Actions, `/api/*`) | `apps/web/next.config.ts`, `apps/web/src/proxy.ts`, 11 `/api/*` routes | Intended for Vercel (`app.sellooms.com`); live Vercel config **NOT VERIFIABLE** |
| Background Worker (`apps/worker`) | **Private/internal** compute process | `apps/worker/src/index.ts`, `runner.ts`, `dispatcher.ts`, `health.ts` (`127.0.0.1` only) | Intended persistent Node.js host; live host/network **NOT VERIFIABLE** |
| Cron Endpoints (`/api/cron/*`) | **Publicly reachable HTTP**, `CRON_SECRET`-authenticated | `/api/cron/cleanup-rate-limits`, `/api/cron/trigger-sync-worker` | Trigger schedule & caller IP restrictions **NOT VERIFIABLE** |
| Supabase PostgreSQL (PgBouncer `6543` + Direct `5432`) | **Third-party managed DB** (intended private/restricted) | `packages/database/prisma/schema.prisma`, `packages/database/src/client.ts` | Live network restrictions & active role **NOT VERIFIABLE** |
| Supabase Auth | **Third-party service** | `@supabase/ssr` in `apps/web/src/lib/supabase/*`, `tenant-context.ts` | Live Auth MFA/password dashboard settings **NOT VERIFIABLE** |
| Supabase Storage (`oms-qc-evidence`, `oms-settlement-imports`) | **Third-party service** (server-side service-role REST access) | `qc-inspection.service.ts`, `settlement-import.service.ts` | Live bucket public/private flags & policies **NOT VERIFIABLE** |
| Amazon LWA & SP-API (`eu-west-1` / `sellingpartnerapi-eu.amazon.com`) | **Third-party service** | `amazon-oauth.service.ts`, `amazon-orders.service.ts`, `amazon-easy-ship*.ts` | Outbound HTTPS from server/worker; live SPP status **NOT VERIFIABLE** |

### 2.2 Architecture Diagram

```mermaid
flowchart LR
    subgraph Internet["Public Internet (Untrusted)"]
        Seller["Seller / Admin Browser"]
        CronCaller["External Cron Scheduler"]
    end

    subgraph Edge["Vercel Edge (External Config NOT VERIFIABLE)"]
        VercelWAF["Vercel Edge TLS / Firewall / WAF (NOT VERIFIABLE)"]
    end

    subgraph AppServer["Server-Side Web Runtime (apps/web - Next.js 16.4.6)"]
        Proxy["proxy.ts (Page Auth + Inactivity Cookie; bypasses /api/*)"]
        WebRoutes["SSR Pages & Server Actions"]
        ApiRoutes["11 /api/* Routes (CRON_SECRET / TenantContext)"]
    end

    subgraph WorkerHost["Private Worker Host (Network Location NOT VERIFIABLE)"]
        Worker["apps/worker (OMS_WORKER_RUNTIME=1, 127.0.0.1 /healthz)"]
    end

    subgraph Supabase["Supabase Platform (External Config NOT VERIFIABLE)"]
        SupaAuth["Supabase Auth (GoTrue)"]
        SupaStorage["Supabase Storage (oms-qc-evidence, oms-settlement-imports)"]
        PgPool["PostgreSQL via PgBouncer :6543 (DATABASE_URL)"]
        PgDirect["PostgreSQL Direct :5432 (DIRECT_URL / LISTEN)"]
    end

    subgraph Amazon["Amazon SP-API (Third-Party)"]
        LWA["api.amazon.com/auth/o2/token"]
        SPAPI["sellingpartnerapi-eu.amazon.com (India A21TJRUUN4KGV)"]
    end

    Seller -->|HTTPS| VercelWAF --> Proxy --> WebRoutes
    Seller -->|HTTPS| VercelWAF --> ApiRoutes
    CronCaller -->|HTTPS + CRON_SECRET| VercelWAF --> ApiRoutes
    ApiRoutes -->|pg_notify oms_sync_wakeup| PgPool
    WebRoutes & ApiRoutes -->|Prisma| PgPool
    WebRoutes & ApiRoutes -->|SSR Auth| SupaAuth
    ApiRoutes -->|SERVICE_ROLE_KEY| SupaStorage
    ApiRoutes -->|OAuth / Feed Stream| LWA & SPAPI
    Worker -->|Prisma| PgPool
    Worker -->|LISTEN oms_sync_wakeup| PgDirect
    Worker -->|CredentialVault Decrypt + HTTPS| LWA & SPAPI
```

---

## 3. Firewall and Perimeter Security (Part 2)

| Control | Classification | Evidence & Findings |
|---|---|---|
| **Security Headers** | **PASS** (Verified in code) | `apps/web/next.config.ts` (lines 25–33) disables `poweredByHeader` and applies `buildSecurityHeaders()` (`packages/shared/src/security.ts`, lines 51–81) to `/(.*)`: `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY`, `Permissions-Policy`, `X-DNS-Prefetch-Control: off`, `Cross-Origin-Opener-Policy: same-origin`, and baseline `Content-Security-Policy: frame-ancestors 'none'; base-uri 'self'; object-src 'none'`. |
| **CSP Script/Style Protection** | **PARTIAL** (Verified in code) | Baseline CSP omits `script-src` / `style-src` nonce restrictions (explicitly deferred per `packages/shared/src/security.ts` comments). |
| **HTTPS Enforcement (HSTS)** | **PARTIAL** (Verified in code; edge NOT VERIFIABLE) | `Strict-Transport-Security` is emitted only when `NODE_ENV === "production"` and `NEXT_PUBLIC_SITE_URL` is a non-local HTTPS origin (`packages/shared/src/security.ts`, lines 73–78). No HTTP→HTTPS redirect middleware exists in `apps/web/src/proxy.ts`; reliance is on Vercel edge TLS (external). |
| **Rate Limiting & API Abuse** | **PARTIAL** (Implemented; prod config & API gaps) | `AuthRateLimit` (`packages/database/src/rate-limit.ts`) throttles login, registration, password recovery, and password change via atomic PostgreSQL upserts. **Limitations:** (1) `TRUSTED_PROXY_STRATEGY` defaults to `"none"`, placing `checkRateLimit()` into `degradedMode: true` (no DB writes) in prod unless configured; (2) 9 of 11 `/api/*` routes have **no** rate limiting (only `trigger-sync-worker` has a 15s DB cooldown). |
| **Admin Endpoint Protection** | **PASS** (Verified in code) | `/admin/*` is gated in `apps/web/src/proxy.ts` (line 77), `apps/web/src/app/admin/layout.tsx` (line 21 `requirePlatformAdmin()`), and admin action handlers (`apps/web/src/lib/admin/handlers.ts`), enforcing `PLATFORM_ADMIN`, `ACTIVE` status, `workspace === null`, and `PlatformAdminContext` `WeakSet` verification. |
| **Cron Endpoint Authentication** | **PASS** (Verified in code; caller IP NOT VERIFIABLE) | `/api/cron/cleanup-rate-limits` and `/api/cron/trigger-sync-worker` fail closed when `CRON_SECRET` is unset and compare secrets using `crypto.timingSafeEqual` (`safeSecretCompare`). `trigger-sync-worker` rejects query params, non-empty POST bodies, and dual auth headers. |
| **Vercel Firewall / WAF / DDoS / Bot Protection** | **NOT VERIFIABLE** | No `vercel.json` exists in the repository; no Vercel dashboard/CLI configuration or WAF rule exports are present. Platform capability does not prove active configuration. |
| **Unexpected Public DB Exposure** | **FAIL / NOT VERIFIABLE** | PostgREST API access (`anon`/`authenticated`) is only blocked once `20261212120000_enable_rls_public_tables` is applied (currently **unapplied**), and `SecurityIncident` is missing from that migration. Direct PostgreSQL IP restrictions in Supabase are **NOT VERIFIABLE**. |

---

## 4. IDS/IPS and Threat Detection (Part 3)

SelloOMS **does not currently have** network intrusion detection (IDS), network intrusion prevention (IPS), or automated security alerting:

- **Network IDS / IPS:** **FAIL / NOT VERIFIABLE.** No host-based or network-based IDS/IPS (e.g., AWS GuardDuty, Suricata, Cloudflare/Vercel active WAF rules) is configured or evidenced in the repository.
- **Web Application Attack Detection:** **NOT VERIFIABLE.** Depends entirely on Vercel Firewall/WAF (unconfigured/unverified). `apps/web` does not inspect payloads for SQLi/XSS signatures at an edge WAF layer (relies on Prisma parameterized queries and React escaping).
- **Suspicious Login & Repeated Failed Auth Monitoring:** **PARTIAL (Records/Throttles only).** `AuthRateLimit` (`packages/database/src/rate-limit.ts`) records and throttles repeated failed logins (`ACCOUNT_IP`: 5/15m, `IP`: 20/15m), and `loginAction` logs `USER_LOGGED_IN` to `AuditLog`, but **no** alerting, anomaly detection, or operator notification is triggered on brute-force spikes or impossible travel.
- **Credential Abuse / Suspicious API Request / Unusual DB Access Monitoring:** **FAIL.** There is no real-time SIEM, log-streaming pipeline, or anomaly alerting on `AuditLog`, `apps/web` API routes, or PostgreSQL queries. Ordinary `AuditLog` rows and `console.error` / JSON worker logs are passive records, **not** IDS/IPS.
- **Automated Incident Escalation:** **PARTIAL.** `runScheduledAmazonIncidentEscalationCheck()` in `packages/database/src/services/security-incident.service.ts` detects unnotified Amazon incidents within 4 hours of the 24-hour deadline and writes `AMAZON_NOTIFICATION_ESCALATION_TRIGGERED` to `AuditLog`, but **delivers no external alert**.

*Provider Evidence Needed:* To claim managed edge detection/prevention, SelloOMS must configure Vercel Firewall/WAF (e.g., OWASP/managed rulesets, rate-limiting rules) and export/screenshot active rule sets and log-drain/alerting configuration, plus Supabase database log/alerting settings.

---

## 5. Network Segmentation (Part 4)

### 5.1 Four-Layer Isolation Distinction
1. **Network-Level Isolation:** Restricting IP/VPC/subnet reachability between public web, worker, and database ports. **Status:** `sellooms-marketing` is a separate repository/deployment; however, Supabase PostgreSQL IP allowlisting and private worker networking are **NOT VERIFIABLE** (Supabase PostgreSQL endpoints are internet-facing by default unless Network Restrictions are enabled).
2. **Database Role Isolation:** Separating privileges between web runtime, worker runtime, and schema migrations. **Status:** **FAIL.** Both `apps/web` and `apps/worker` connect using the same `DATABASE_URL` environment variable (`prisma/schema.prisma`), with no separate least-privilege PostgreSQL roles for web vs. worker.
3. **PostgreSQL RLS:** Row-level access control enforced by the database engine. **Status:** **PARTIAL / UNAPPLIED.** Migration `20261212120000_enable_rls_public_tables` enables RLS on 42 tables without `FORCE ROW LEVEL SECURITY` and revokes `anon`/`authenticated`/`PUBLIC` privileges, but is **unapplied** and **excludes `SecurityIncident`**.
4. **Application-Level Tenant Isolation:** Server-derived `TenantContext` (`WeakSet` capability), workspace-scoped services, and composite `(workspaceId, id)` foreign keys. **Status:** **PASS** (strong, verified in code and tests), except for the `aal2` MFA enforcement gap noted in Section 9.

### 5.2 Specific Verification of Historical DB Role & Migration Concerns
- **`postgres` with `rolbypassrls = true`:** Documented in `packages/database/prisma/migrations/20261212120000_enable_rls_public_tables/migration.sql` as the reason `FORCE ROW LEVEL SECURITY` was omitted. Live production PostgreSQL `current_user` / `rolbypassrls` cannot be queried in this read-only local audit (**NOT VERIFIABLE** against live prod).
- **Status of `20261212120000_enable_rls_public_tables`:** Exists in repository; **unapplied** per `docs/amazon-approval/13_SECURITY_CONTROL_EVIDENCE_REGISTER.md` (line 10). Also missing `SecurityIncident` from its 42-table list.
- **Environment Separation:** `.env.example` defines `DEV_SUPABASE_PROJECT_REF` as an integration-test safety guard; `docs/amazon-approval/09_BACKUP_AND_DISASTER_RECOVERY.md` states production is not yet deployed.

---

## 6. Supabase & Vercel Security (Parts 5 & 6)

### 6.1 Supabase Security
- **Connection Security & SSL/TLS:** `DATABASE_URL` (PgBouncer `:6543`) and `DIRECT_URL` (`:5432`) are declared in `schema.prisma` and `.env.example`; `client.ts` sets `maxWait: 5_000`, `timeout: 15_000`. Actual `sslmode=require` enforcement and Supabase Network Restrictions are **NOT VERIFIABLE** without live Supabase project access.
- **Storage Buckets:** `oms-qc-evidence` and `oms-settlement-imports` are accessed exclusively server-side via `SUPABASE_SERVICE_ROLE_KEY` REST calls (`qc-inspection.service.ts`, `settlement-import.service.ts`) with zero `getPublicUrl()` calls. Bucket-level private flags and Supabase Storage RLS policies in the dashboard are **NOT VERIFIABLE**.
- **Supabase Auth (MFA & Password Policy):** Enforced in application code (`12+` chars, complexity, 365-day expiry, `aal2` in `requireAuth()`), but matching Supabase Dashboard Auth settings (minimum password length, TOTP MFA enabled) are **NOT VERIFIABLE**.
- **Backups & PITR:** **FAIL / NOT VERIFIABLE.** `docs/amazon-approval/09_BACKUP_AND_DISASTER_RECOVERY.md` explicitly confirms **no production backups or restore tests have been executed**.
- **Amazon Information in DB/Storage:** Orders `v2026-01-01` stores non-PII operational/proceeds data (`PROCEEDS`, `FULFILLMENT`, `PAYMENT`). Easy Ship `POST_EASYSHIP_DOCUMENTS` PDFs (which may contain shipping-label/invoice PII) are streamed in-memory (`Cache-Control: no-store`) and **never persisted** to DB or Storage (`amazon-easy-ship-documents.service.ts`, lines 480–533). LWA refresh tokens are AES-256-GCM + AAD encrypted in `MarketplaceCredential`.

### 6.2 Vercel Security
- **Deployment & Config:** No `vercel.json` or `.github/workflows/*` exists in the repository. `turbo.json` declares build-time env vars (`DEV_SUPABASE_PROJECT_REF`, `SUPABASE_SERVICE_ROLE_KEY`, `DATABASE_URL`, `DIRECT_URL`, `SESSION_INACTIVITY_SECRET`, `AUTH_THROTTLE_SECRET`, `CRON_SECRET`).
- **Firewall / WAF / DDoS / Deployment Protection / Log Drains:** **NOT VERIFIABLE.** Vercel plan tier, active WAF rules, DDoS settings, Deployment Protection, and log drains cannot be verified from the repository.

---

## 7. Worker and Scheduled Job Security (Part 7)

- **Runtime & Import Isolation:** **PASS.** `apps/worker/src/config.ts` fails closed if `OMS_WORKER_RUNTIME !== "1"`, validates `CREDENTIAL_ENCRYPTION_KEYS`, and blocks `WORKER_LISTEN_ENABLED=true` on `:6543` / `pgbouncer=true`. ESLint `no-restricted-imports` blocks `@oms/database/worker-internal` from `apps/web/src/**` and `packages/shared/**`. Health server (`apps/worker/src/health.ts`) binds strictly to `127.0.0.1`.
- **Credential & Payload Hygiene:** **PASS.** Job payloads contain no secrets; `worker-sync.service.ts` uses `REDACTED_CREDENTIAL_SELECT`; `CredentialVault` decrypts LWA refresh tokens in memory only; `createWorkerLogger` and `redactWorkerErrorMessage` strip DSNs, Bearer headers, and secret keys.
- **Database Privilege Isolation:** **FAIL.** Worker shares `DATABASE_URL` (same DB role as web). A compromised web app with `DATABASE_URL` and `CREDENTIAL_ENCRYPTION_KEYS` could read/decrypt `MarketplaceCredential` rows; a compromised worker has full schema access.
- **Cron Security:** **PASS (Auth) / PARTIAL (Trigger).** `/api/cron/cleanup-rate-limits` and `/api/cron/trigger-sync-worker` enforce timing-safe `CRON_SECRET`. `trigger-sync-worker` enforces a 15s DB cooldown before `pg_notify('oms_sync_wakeup', '')`.
- **Defect Found — `SHIPMENT_SYNC` Blocked in Dispatcher:** In `apps/worker/src/dispatcher.ts` (lines 131–148), `isSupported` only checks `isSupportedTokenRefresh || isSupportedOrderSync`, omitting `SHIPMENT_SYNC` even though `index.ts` wires `shipmentSyncExecutor` and lines 456–465 handle `SHIPMENT_SYNC`.

---

## 8. Incident Detection and Alerting (Part 8)

- **Schema & Service:** `SecurityIncident` (`20261212130000_security_password_expiry_and_incidents`) tracks `incidentCode`, `severity`, `status`, `detectedAt`, `amazonNotifyDeadlineAt` (+24h), and `amazonNotifyEvidenceRef`. `security-incident.service.ts` implements `createSecurityIncident`, `recordAmazonSecurityNotification`, `checkAndEscalateDueAmazonIncidents` (`PlatformAdminContext`), and `runScheduledAmazonIncidentEscalationCheck` (called by `/api/cron/cleanup-rate-limits` with `AuditLog` deduplication).
- **Critical Operational Gap — Zero Alert/Email Delivery:** **FAIL.** A repository-wide inspection confirms **no** email SDK (`nodemailer`, `resend`, `sendgrid`, SMTP) and **no** outbound webhook/Slack/PagerDuty integration exists. `runScheduledAmazonIncidentEscalationCheck` **only inserts an `AuditLog` row** (`AMAZON_NOTIFICATION_ESCALATION_TRIGGERED`); it does not notify the solo operator or send email to `security@amazon.com`. Furthermore, no UI or API route exists in `apps/web` to create or update `SecurityIncident` records.

---

## 9. Existing Security Implementation Regression Check (Part 9)

| Control | Status | Notes |
|---|---|---|
| Credential Vault (`AES-256-GCM` + AAD + key ring) | **PASS** | `packages/database/src/security/credential-vault.ts`, `aad.ts`, `key-ring.ts` intact; `.env.example` should list `CREDENTIAL_ENCRYPTION_KEYS`. |
| `TenantContext` & Composite Workspace FKs | **PASS** | `WeakSet` capability + `Object.freeze` + composite `(workspaceId, id)` FKs intact (note: `AmazonEasyShipDocument` uses single `scheduleId` FK). |
| Mandatory MFA / `aal2` Enforcement | **PARTIAL (Bypass Gap)** | `requireAuth()` enforces `aal2`, but `requireWorkspace()`, `requirePlatformAdmin()`, and `authenticateSessionTenantContext()` / `authenticateSessionPlatformAdminContext()` do **not** check `aal2`. Direct `/api/*` calls using `authenticateSessionTenantContext` bypass `aal2`. |
| 12-Char Password Policy & 365-Day Expiry | **PASS** | `PASSWORD_REGEX`, `isPasswordExpired(null) === true`, `User.passwordChangedAt` set on register & reset. |
| `AuthRateLimit` | **PARTIAL** | Atomic PostgreSQL throttling works, but `TRUSTED_PROXY_STRATEGY` defaults to `"none"` -> `degradedMode: true` in prod unless configured. |
| `AuditLog` Redaction | **PASS** | Strict transactional & best-effort redaction + admin read redaction intact. |
| Amazon OAuth, Orders `v2026-01-01`, Easy Ship | **PASS** | Non-PII `PROCEEDS,FULFILLMENT,PAYMENT` and in-memory Easy Ship PDF streaming intact (except worker `SHIPMENT_SYNC` dispatcher guard). |

---

## 10. Dependency and Vulnerability Review (Part 10)

Executed `npm audit --omit=dev --json` (read-only, 319 production dependencies): **12 vulnerabilities (0 critical, 6 high, 6 moderate)**.

| Package | Severity | Direct / Transitive | Advisory / CWE | Runtime Exposure & Safe Upgrade Path |
|---|---|---|---|---|
| `exceljs` | **High** | **Direct** (`packages/shared/package.json`) | Via `archiver`, `unzipper`, `uuid` | **HIGH RUNTIME EXPOSURE:** Imported in `packages/shared/src/settlement-import.ts` to parse seller-uploaded `.xlsx` files via `/api/finance/settlements/import/*`. `npm audit` suggests `exceljs@1.7.0` (semver-major downgrade/breaking). Consider replacing `exceljs` or isolating/replacing `.xlsx` parser. |
| `unzipper` (`<=0.12.4`) | **High** | Transitive (via `exceljs`) | GHSA-2756-j7rr-9464 (CWE-22 Zip Slip, CVSS 8.1) | Exposed if `exceljs` processes untrusted/malicious `.xlsx` zip entries. |
| `uuid` (`<11.1.1`) | **Moderate** | Transitive (via `exceljs`) | GHSA-w5hq-g745-h8pq (CWE-787, CVSS 7.5) | Buffer bounds issue in v3/v5/v6 when `buf` is provided. |
| `archiver`, `archiver-utils`, `zip-stream`, `glob` (`<=14.0.5`), `rimraf` | **Moderate** | Transitive (via `exceljs`) | GHSA-c6wh-w8c3-cv3g (`glob`, CWE-20/693) | `glob` ignore-pattern bypass; low direct runtime exposure in `exceljs` read path, moderate overall. |
| `prisma` (`6.13.0-dev.1 - 7.10.0`), `@prisma/config`, `deepmerge-ts` (`<8.0.0`), `effect` (`<=3.22.0`) | **High** | `prisma` Direct; others Transitive | GHSA-ggr8-5vv4-36mx (CWE-674), GHSA-7589-6fvf-x4pw (CWE-1333 ReDoS) | **Low production runtime exposure:** `prisma` CLI / `@prisma/config` are build/migration-time tools, not Next.js/worker request-path code. Upgrade `prisma` when ready (`fixAvailable: true`). |

---

## 11. Security Findings Matrix (Part 11)

| ID | Security Requirement | Classification | Risk | Current Implementation & Limitations | Required Corrective Action (Category) | How Amazon Compliance Can Be Evidenced |
|---|---|---|---|---|---|---|
| **NET-01** | Network Firewall / WAF / DDoS | **NOT VERIFIABLE** | **Critical** | No `vercel.json` or WAF evidence in repo; edge protection unverified. | Configure Vercel Firewall/WAF (OWASP + rate-limit rules) and DDoS protection; add `vercel.json` if needed (**Infra / Provider Plan**). | Export Vercel Firewall rules, WAF event logs, and edge TLS settings. |
| **NET-02** | Network & Host IDS/IPS | **FAIL** | **Critical** | No network/host IDS/IPS; `AuthRateLimit` & `AuditLog` only record/throttle locally. | Enable managed WAF/IDS alerting (Vercel Firewall + log drain/SIEM) and endpoint AV/EDR on operator host (**Infra / Operational**). | Managed WAF/IDS alert config, log-drain screenshots, Defender/EDR status. |
| **NET-03** | Database Network Segmentation | **NOT VERIFIABLE** | **Critical** | Supabase PostgreSQL IP allowlisting not verifiable from repo; worker & web share `DATABASE_URL`. | Enable Supabase Network Restrictions (allowlist Vercel/worker IPs), create separate least-privilege DB role for web/worker (**Infra / Code**). | Supabase Network Restrictions screenshot + PostgreSQL `pg_roles` output. |
| **DB-01** | PostgreSQL RLS & Privileged Role | **FAIL** | **Critical** | `20261212120000_enable_rls_public_tables` is unapplied and omits `SecurityIncident`; runtime uses `postgres` (`rolbypassrls=true` per migration doc). | Update RLS migration to include `SecurityIncident`, apply migrations in prod, and verify non-bypass runtime role if feasible (**Code + Infra**). | `pg_tables` `rowsecurity=true` query + `prisma migrate status`. |
| **INC-01** | Automated Incident Alerting & 24h `security@amazon.com` Escalation | **FAIL** | **Critical** | `security-incident.service.ts` only writes DB/AuditLog rows; zero email/webhook delivery; no UI/API to create incidents. | Add transactional email/webhook alerting (e.g., Resend/SES/SMTP) for operator alerts and `security@amazon.com` workflow + admin UI (**Code + Infra**). | Delivered alert/email logs + tested tabletop evidence. |
| **AUTH-01** | Server-Wide Mandatory MFA (`aal2`) | **FAIL** | **High** | `requireAuth()` checks `aal2`, but `authenticateSessionTenantContext` / `authenticateSessionPlatformAdminContext` (used by `/api/*` & `requireWorkspace`) do not. | Enforce `aal2` check inside `authenticateSessionTenantContext` and `authenticateSessionPlatformAdminContext` (when `OMS_ENFORCE_MFA !== "false"`) (**Code**). | Unit + integration tests proving `aal1` API requests fail with 401/403. |
| **RL-01** | Production IP Extraction for Rate Limiting | **PARTIAL** | **High** | `TRUSTED_PROXY_STRATEGY` defaults to `"none"`, causing `degradedMode: true` (skipping DB rate-limit writes) in prod. | Set `TRUSTED_PROXY_STRATEGY` (e.g. `reverse-proxy` / `cloudflare`) in prod env and add rate limiting to sensitive `/api/*` routes (**Infra + Code**). | Prod env var checklist + rate-limit integration test. |
| **DEP-01** | Production Dependency Vulnerabilities (`exceljs` / `unzipper`) | **PARTIAL** | **High** | `npm audit --omit=dev` shows 12 vulns (6 high, 6 mod); `exceljs` (`unzipper` Zip Slip CVSS 8.1) is used at runtime on uploaded `.xlsx` files. | Replace `exceljs` (or isolate/upgrade) and update `prisma` (**Code**). | Clean `npm audit --omit=dev` output in CI. |
| **WRK-01** | Worker `SHIPMENT_SYNC` Dispatcher Guard | **FAIL** | **Medium** | `apps/worker/src/dispatcher.ts` omits `SHIPMENT_SYNC` from `isSupported`, releasing Easy Ship jobs without executing. | Add `job.jobType === "SHIPMENT_SYNC"` to `isSupported` in `dispatcher.ts` (**Code**). | Worker unit test dispatching `SHIPMENT_SYNC`. |
| **BKP-01** | Production Backups, PITR & Key Backup | **FAIL** | **High** | No prod backups or restore tests executed (`09_BACKUP_AND_DISASTER_RECOVERY.md`). | Enable Supabase daily backups + PITR, store `CREDENTIAL_ENCRYPTION_KEYS` backup offline/KMS, run restore drill (**Infra / Operational**). | Supabase backup/PITR screenshot + restore drill log. |
| **CI-01** | Automated CI Security Gates | **FAIL** | **Medium** | No `.github/workflows/*` exists; no automated CI `npm audit`, secret scan, or test gate on PRs. | Add GitHub Actions workflow running `typecheck`, `lint`, `test`, `npm audit`, and secret scanning (**Code / Infra**). | GitHub Actions run logs. |
| **VLT-01** | Credential Vault (AES-256-GCM + AAD) | **PASS** | **Low** | Implemented with 12B IV, 16B tag, versioned `kid` key ring, AAD binding (`credential-vault.ts`). | Add `CREDENTIAL_ENCRYPTION_KEYS` and `CREDENTIAL_ENCRYPTION_ACTIVE_KEY_VERSION` to `.env.example` (**Code**). | Unit tests + key-rotation runbook. |
| **HDR-01** | HTTP Security Headers & Cron Auth | **PASS** | **Low** | `next.config.ts` headers + `CRON_SECRET` timing-safe auth implemented; minor `/api/returns/qc-evidence` 500 on unauth redirect. | Fix `/api/returns/qc-evidence` to use `authenticateSessionTenantContext` (return 401 instead of `NEXT_REDIRECT` 500) (**Code**). | HTTP header scan + API auth test. |

---

## 12. Prioritized Remediation Roadmap

1. **P0 — Blockers Before Production / Amazon Resubmission:**
   - **Code:** Enforce `aal2` MFA inside `authenticateSessionTenantContext` and `authenticateSessionPlatformAdminContext`; add `SecurityIncident` to RLS coverage; add real email/webhook alerting to `security-incident.service.ts` (operator + `security@amazon.com` workflow); fix `SHIPMENT_SYNC` in `apps/worker/src/dispatcher.ts`; replace/remediate `exceljs` (`unzipper` Zip Slip).
   - **Infrastructure:** Deploy to Vercel + Production Supabase; configure Vercel Firewall/WAF + log drains; enable Supabase Network Restrictions + daily backups/PITR; apply `20261212120000` + `20261212130000` migrations; configure `TRUSTED_PROXY_STRATEGY` in prod env; create least-privilege DB role separating web/worker from `postgres` migration role.
2. **P1 — Operational & CI Hardening:**
   - Add `.github/workflows/*` CI security checks (`typecheck`, `lint`, `test`, `npm audit`, secret scan).
   - Add API rate limiting to `/api/finance/*`, `/api/integrations/*`, `/api/returns/*`; fix `/api/returns/qc-evidence` unauthenticated 401 response; add `CREDENTIAL_ENCRYPTION_KEYS` to `.env.example`.
   - Execute and log a real backup restore drill and incident tabletop exercise.

---

## 13. Required Amazon Evidence Checklist

- [ ] Vercel Firewall / WAF active ruleset & DDoS configuration screenshots/exports.
- [ ] Managed IDS/IPS / log-drain alerting configuration + endpoint AV/EDR/BitLocker evidence.
- [ ] Supabase Network Restrictions (IP allowlist) screenshot + active DB role (`pg_roles`) output showing least-privilege / non-bypass runtime role.
- [ ] Applied RLS migration proof (`pg_tables` `rowsecurity = true` for all public tables including `SecurityIncident`).
- [ ] Supabase Auth Dashboard screenshot confirming 12+ char password minimum and TOTP MFA enabled.
- [ ] Supabase Backup & PITR configuration screenshot + completed restore drill log.
- [ ] Tested incident alert & `security@amazon.com` 24-hour notification delivery evidence.
- [ ] Clean production `npm audit --omit=dev` report.

---

## 14. Explicit Limitations & Assumptions

- This audit was **strictly read-only** against the local workspace (`c:\Users\hp\OneDrive\Desktop\Mohit\oms`).
- No `.env` secret values were read or printed, and no live calls were made to Vercel, Supabase, GitHub, or Amazon SP-API.
- Any control requiring live cloud inspection (Vercel WAF, Supabase Network Restrictions, production DB `current_user`/`rolbypassrls`, Storage bucket ACLs, Auth Dashboard settings) is explicitly marked **NOT VERIFIABLE**.
