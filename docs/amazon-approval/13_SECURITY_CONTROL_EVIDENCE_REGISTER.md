# SelloOMS — Security Control Evidence Register

| Control | Status | Repository / External Evidence |
|---|---|---|
| 12+ Char & Special-Char Password Policy | Implemented & Tested Locally | `packages/shared/src/constants.ts`, `packages/shared/src/validation/index.ts` |
| 365-Day Password Expiry (incl. `null` fail-closed) | Implemented Locally (Migration Unapplied) | `isPasswordExpired()`, `User.passwordChangedAt`, `20261212130000_security_password_expiry_and_incidents` |
| TOTP MFA (`aal2`) Across SSR & `/api/*` | Implemented & Unit-Tested Locally | `tenant-context.ts`, `session.ts`, `apps/web/src/app/settings/account/page.tsx`, `apps/web/src/actions/account.ts` |
| 24h Amazon Incident Workflow & Resend Delivery | Implemented & Unit-Tested Locally (Migration Unapplied) | `security-incident.service.ts`, `20261212130000`, `20261212140000_security_incident_notifications`, `/api/cron/cleanup-rate-limits` |
| Credential Vault (AES-256-GCM + AAD) | Implemented & Tested Locally | `packages/database/src/security/credential-vault.ts`, `aad.ts`, `key-ring.ts` |
| Safe `.xlsx` Import (`read-excel-file` + Zip Slip / Formula Guards) | Implemented & Tested Locally (`0` prod runtime CVEs) | `packages/shared/src/settlement-import.ts`, `phase3-6-batch2-settlement-import.test.mjs` |
| RLS on All 43 Public Tables & `NOBYPASSRLS` Runtime Roles | Prepared Locally (Migrations Unapplied) | `20261212120000_enable_rls_public_tables`, `20261212150000_batch4_rls_and_runtime_roles`, `20_BATCH4_DB_ROLE_RUNBOOK.md` |
| CI Security & Quality Gate | Implemented Locally | `.github/workflows/ci.yml` |
| Vercel WAF / Log Drain / Supabase Network Restrictions / PITR / Endpoint AV | Required External Configuration (Not Verified) | Pending owner external configuration, DNS (Resend SPF/DKIM/DMARC), and screenshots |
