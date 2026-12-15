# SelloOMS — Amazon SP-API Developer Profile Resubmission Readiness

**Date:** 2026-12-12  
**Prior Rejection Date:** 2026-12-12  
**Operating Model:** Solo independent developer/operator (Mohit Zalavadiya, India), public multi-tenant SaaS (`app.sellooms.in`), Amazon India (`A21TJRUUN4KGV`), Amazon Easy Ship only.  
**Production Readiness Decision:** **NOT READY FOR PRODUCTION**  
**Amazon Resubmission Decision:** **READY AFTER SPECIFIED OWNER ACTIONS**

---

## 1. Rejection Reason-by-Reason Remediation Matrix

| # | Amazon Rejection Reason (Dec 12, 2026) | Local Code & Policy Status | External / Operational Gap Remaining | Evidence Reference |
|---|---|---|---|---|
| **1** | **Incident reporting to `security@amazon.com` within 24 hours** | **VERIFIED (Local):** `SecurityIncident` (`20261212130000`, `140000`), `calculateAmazonNotificationDeadline` (+24h), `dispatchAmazonSecurityNotification` (`security@amazon.com`, records `amazonNotifiedAt` + `evidenceRef` only on Resend HTTP `2xx`), independent 20h reminder + 5-attempt retry/`DEAD_LETTER` via `/api/cron/cleanup-rate-limits`, and manual outage fallback. | **BLOCKED (External):** Provision `RESEND_API_KEY`, verify sender domain SPF/DKIM/DMARC, run one controlled-inbox delivery test, and apply `130000`/`140000` migrations. | `security-incident.service.ts`, `07_INCIDENT_RESPONSE_PLAN.md`, `security-remediation.test.mjs` |
| **2** | **Network security controls: firewalls, IDS/IPS, anti-malware, network segmentation** | **PASS WITH LIMITATION (Local):** `sellooms-marketing` separated from `oms` + `apps/worker`; `apps/web` security headers (`next.config.ts`), `CRON_SECRET` timing-safe auth, `AuthRateLimit` + `TRUSTED_PROXY_STRATEGY` warning, RLS (`120000` + `150000` across all 43 tables) & `oms_web_runtime`/`oms_worker_runtime` (`NOBYPASSRLS`) prepared (`20_BATCH4_DB_ROLE_RUNBOOK.md`). *Note: `AuditLog`/`AuthRateLimit` are not IDS/IPS.* | **NOT VERIFIED / BLOCKED (External):** Enable/evidence Vercel Firewall/WAF + Log Drain alerting, Supabase Network Restrictions + PITR, apply DB migrations/roles, and capture Windows Defender AV + BitLocker endpoint screenshots. | `11_NETWORK_AND_ENDPOINT_SECURITY.md`, `20_BATCH4_DB_ROLE_RUNBOOK.md`, `22_FINAL_PRODUCTION_READINESS_REVIEW.md` |
| **3** | **Password policy: 12 chars, complexity, MFA, 365-day expiry/rotation** | **VERIFIED (Local) / PASS WITH LIMITATION:** 12+ char min, upper/lower/digit/special (`PASSWORD_REGEX`), 365-day expiry (`isPasswordExpired(null) === true` forces rotation for existing accounts), `signOut({ scope: "others" })` on reset/change, server-wide `aal2` MFA across SSR & `/api/*` (`tenant-context.ts`, `session.ts`) with `/settings/account` opt-out. *Limitation: Password history/minimum age not implemented in-app.* | **NOT VERIFIED (External):** Enable TOTP MFA and 12+ char minimum in Supabase Dashboard Auth settings and apply `130000` (`User.passwordChangedAt`). | `12_PASSWORD_AND_MFA_POLICY.md`, `constants.ts`, `tenant-context.ts`, `security-remediation.test.mjs` |
| **4** | **Incident response roles, 6-month reviews & 24h procedures** | **VERIFIED (Policy):** `07_INCIDENT_RESPONSE_PLAN.md` & `14_SECURITY_REVIEW_AND_TABLETOP_LOG.md` define solo-operator PoC, SEV-1/SEV-2, 4 breach scenarios, containment/eradication/recovery, chain of custody, 6-month + post-major-change reviews, and 24h `security@amazon.com` escalation. | **OWNER ACTION:** Fill `[OWNER_FULL_NAME]`, `[OWNER_SECURITY_EMAIL]`, `[OWNER_PHONE]` in `07_INCIDENT_RESPONSE_PLAN.md` & Developer Profile form, and run first solo tabletop walkthrough. | `07_INCIDENT_RESPONSE_PLAN.md`, `14_SECURITY_REVIEW_AND_TABLETOP_LOG.md` |

---

## 2. Shortest Owner-Action Checklist Before Resubmission

1. **Identity & Contact Consistency:** Fill your real solo-operator Name, Security Email, and Phone in `07_INCIDENT_RESPONSE_PLAN.md` and the Amazon Developer Profile form.
2. **Supabase Auth & DB:** In Supabase Dashboard, enable TOTP MFA and 12+ char password minimum; apply the 4 prepared migrations (`120000`–`150000`) with `20_BATCH4_DB_ROLE_RUNBOOK.md` and enable backups/PITR (and Network Restrictions if on Pro).
3. **Vercel & Resend:** Configure `OMS_ENFORCE_MFA=true`, `TRUSTED_PROXY_STRATEGY=reverse-proxy`, `CREDENTIAL_ENCRYPTION_KEYS`, `RESEND_API_KEY`; verify Resend SPF/DKIM/DMARC; enable Vercel Firewall/WAF (and Log Drain if on Pro) and run one controlled-inbox Resend test.
4. **Endpoint & Tabletop Evidence:** Verify Microsoft Defender AV + Windows Firewall + BitLocker on your developer machine and log one solo tabletop walkthrough in `14_SECURITY_REVIEW_AND_TABLETOP_LOG.md`.

*(Do not submit the Developer Profile until items 1–4 are complete so every answer matches live reality.)*
