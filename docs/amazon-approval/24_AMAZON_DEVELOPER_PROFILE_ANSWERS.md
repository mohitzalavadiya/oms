# SelloOMS — Amazon SP-API Developer Profile Answers (Copy-Ready Draft)

> **IMPORTANT:** Answers marked **[REQUIRES OWNER ACTION BEFORE SUBMITTING]** must not be submitted until the corresponding external setup in `23_AMAZON_RESUBMISSION_READINESS.md` is completed. Replace all `[OWNER_*]` placeholders with your real solo-operator details.

---

### 1. Business & Developer Structure
- **Entity / Operator Type:** Independent solo software developer and sole operator (Mohit Zalavadiya, India) building SelloOMS (`app.sellooms.in`), a multi-tenant Order Management System SaaS for independent Indian Amazon sellers. SelloOMS has no employees, contractors, or third-party sub-processors accessing Amazon Information.
- **Incident Management Point of Contact:** Mohit Zalavadiya, `[OWNER_SECURITY_EMAIL]`, `[OWNER_PHONE]`.

### 2. Use Case & SP-API Scope
- **Fulfillment Scope:** Amazon India (`A21TJRUUN4KGV`, EU SP-API endpoint `https://sellingpartnerapi-eu.amazon.com`) **Amazon Easy Ship only** (FBA, Self-Ship, Seller Flex, and Drop-off are excluded).
- **Implemented Operations:**
  - Seller authorization via LWA OAuth (`GET /sellers/v1/marketplaceParticipations`).
  - Non-PII order synchronization via Orders API `v2026-01-01` (`searchOrders`, `getOrder`) requesting only `includedData=PROCEEDS,FULFILLMENT,PAYMENT` (no buyer/recipient PII is requested or stored).
  - Easy Ship package scheduling & handover slots (`v2022-03-23`: `listHandoverSlots`, `createScheduledPackage`, `getScheduledPackage`, `updateScheduledPackages`) and Easy Ship shipping labels/invoices via Feeds API `2021-06-30` (`POST_EASYSHIP_DOCUMENTS`).

### 3. Data Storage, PII & Encryption
- **LWA Refresh Tokens:** Encrypted at rest using `AES-256-GCM` (`CredentialVault`) with 12-byte random IV, 16-byte authentication tag, versioned key ring (`CREDENTIAL_ENCRYPTION_KEYS`), and Additional Authenticated Data (AAD) bound to `workspaceId`, `marketplaceAccountId`, and `credentialVersion`. LWA `access_token` values are held in memory only and never persisted.
- **Easy Ship PDFs:** Shipping label/invoice PDFs from `POST_EASYSHIP_DOCUMENTS` are streamed directly to the authenticated seller over HTTPS with `Cache-Control: no-store` and are **not persisted** to database or object storage.
- **Tenant Isolation:** Shared PostgreSQL database (`ADR-007`) enforcing server-derived, `WeakSet`-verified `TenantContext`, mandatory `workspaceId` scoping on all queries/services, and PostgreSQL composite `(workspaceId, id)` foreign keys.
- **Audit Logging:** `AuditLog` automatically redacts tokens, passwords, encryption keys, ciphertexts, and DSNs.

### 4. Password Policy & MFA
- **Password Requirements:** Minimum 12 characters, requiring uppercase, lowercase, numeric digit, and special character (`PASSWORD_REGEX`), with a 365-day maximum password age (`User.passwordChangedAt`, failing closed for accounts missing a timestamp) and automatic invalidation of other active sessions upon password change/reset.
- **Multi-Factor Authentication (MFA):** Mandatory TOTP MFA (`aal2`) enforced server-side across all protected application pages and `/api/*` routes for all accounts (`BUSINESS_OWNER` and `PLATFORM_ADMIN`).
- **[REQUIRES OWNER ACTION BEFORE SUBMITTING]:** Confirm TOTP MFA and 12-character minimum password length are enabled in the Supabase Auth Dashboard and `20261212130000` is applied before submitting.

### 5. Network Security, Segmentation, Firewall/WAF, IDS/IPS & Anti-Malware
- **Application & Network Segmentation:** The public marketing site (`sellooms-marketing`) is deployed in a separate repository with zero database or Supabase access. The SaaS web app (`apps/web`) and background sync worker (`apps/worker`) are separated (`OMS_WORKER_RUNTIME=1`, `127.0.0.1` health endpoint, separate least-privilege `NOBYPASSRLS` PostgreSQL roles `oms_web_runtime` and `oms_worker_runtime` with Row-Level Security enabled on all 43 `public` tables blocking PostgREST `anon`/`authenticated` access).
- **Transport & HTTP Controls:** HTTPS/TLS enforced at edge; global HTTP security headers (`HSTS`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `COOP`, `Permissions-Policy`, baseline `CSP`); PostgreSQL-backed `AuthRateLimit` throttling; timing-safe `CRON_SECRET` authentication.
- **Endpoint Anti-Malware:** Developer workstation protected by Microsoft Defender Antivirus (real-time protection), Windows Defender Firewall, BitLocker full-disk encryption, automatic OS updates, and screen-lock timeout.
- **[REQUIRES OWNER ACTION BEFORE SUBMITTING]:** Confirm Vercel Firewall/WAF + Log Drain (or edge monitoring), Supabase Network Restrictions / PITR backups, and `120000`/`150000` RLS migrations are active and evidenced before submitting.

### 6. Incident Response & 24-Hour Amazon Notification
- **Incident Response Plan:** Maintained by the sole operator (Mohit Zalavadiya), reviewed every **6 months** and after significant infrastructure/application changes, covering database breach, unauthorized access, credential compromise, and data leakage (detection, containment, eradication, recovery, evidence preservation/chain of custody, lessons learned).
- **24-Hour Notification to `security@amazon.com`:** `SecurityIncident` tracks `detectedAt` (`Asia/Kolkata`) and `amazonNotifyDeadlineAt = detectedAt + 24 hours`. Scheduled cron (`/api/cron/cleanup-rate-limits`) dispatches immediate operator alerts and an **independent 20-hour urgent reminder** via Resend HTTPS API with up to 5 durable retries and `DEAD_LETTER` manual fallback. Notifications to `security@amazon.com` record `amazonNotifiedAt` and provider `messageId` evidence only upon confirmed delivery.
- **[REQUIRES OWNER ACTION BEFORE SUBMITTING]:** Confirm Resend sender-domain SPF/DKIM/DMARC verification, one controlled-inbox delivery test, and one logged tabletop walkthrough before submitting.
