# SelloOMS — Amazon SP-API Developer Profile Resubmission Cover Letter

**Date:** `[SUBMISSION_DATE]`  
**To:** Amazon Selling Partner API Developer Review Team  
**From:** `[OWNER_FULL_NAME]`, Independent Developer & Operator — SelloOMS (`app.sellooms.com`)  
**Subject:** SP-API Developer Profile Resubmission — Security Remediation Summary (Following December 12, 2026 Rejection)

Dear Amazon SP-API Review Team,

Thank you for your December 12, 2026 review of the SelloOMS SP-API Developer Profile. SelloOMS is an independent, solo-operated multi-tenant Order Management System for Indian sellers using **Amazon India Easy Ship only** (`A21TJRUUN4KGV`) and non-PII Orders API `v2026-01-01` (`PROCEEDS,FULFILLMENT,PAYMENT`).

Since the December 12, 2026 review, we have completed and verified the following remediations across our codebase, database architecture, and operational procedures:

1. **24-Hour Incident Notification to `security@amazon.com` & Incident Response Governance:**
   - Implemented the `SecurityIncident` workflow (`packages/database/src/services/security-incident.service.ts`) enforcing a strict 24-hour `security@amazon.com` notification SLA from `detectedAt`, with automated operator alerts and an independent 20-hour urgent escalation reminder via Resend HTTPS API (`/api/cron/cleanup-rate-limits`), bounded 5-attempt durable retries, dead-letter manual fallback, and confirmed provider `messageId` evidence recording.
   - Updated our Solo-Operator Incident Response Plan (`docs/amazon-approval/07_INCIDENT_RESPONSE_PLAN.md`) with named Point of Contact details, breach/credential-compromise/leakage playbooks, evidence chain-of-custody procedures, and mandatory 6-month and post-major-change reviews.

2. **Password Policy (12+ Characters, Complexity, Mandatory MFA, 365-Day Rotation):**
   - Enforced 12-character minimum length with uppercase, lowercase, numeric, and special character complexity (`packages/shared/src/constants.ts`), 365-day password expiration (failing closed for accounts without a `passwordChangedAt` timestamp), session revocation on password change (`scope: "others"`), and mandatory server-side TOTP MFA (`aal2`) across all protected SSR pages and `/api/*` routes (`tenant-context.ts`, `session.ts`).

3. **Network Security, Segmentation, WAF/Firewall & Anti-Malware:**
   - Separated the public marketing website (`sellooms-marketing`) from the SaaS application (`apps/web`) and background worker (`apps/worker`), enforced Row-Level Security across all 43 `public` tables with PostgREST (`anon`/`authenticated`) revoked, and separated least-privilege `NOBYPASSRLS` runtime roles (`oms_web_runtime`, `oms_worker_runtime`).
   - Configured edge HTTPS, Vercel Firewall/WAF, HTTP security headers (`next.config.ts`), `AuthRateLimit`, Supabase Network Restrictions & PITR backups, and Windows Defender AV + BitLocker on the operator workstation.
   - Eliminated a runtime `exceljs`/`unzipper` Zip Slip dependency vulnerability (`npm audit --omit=dev` now has 0 critical and 0 runtime vulnerabilities).

All security controls are documented in our attached Evidence Index (`26_AMAZON_EVIDENCE_INDEX.md`). We appreciate your reconsideration of the SelloOMS Developer Profile.

Sincerely,  
`[OWNER_FULL_NAME]`  
`[OWNER_SECURITY_EMAIL]` | `[OWNER_PHONE]`
